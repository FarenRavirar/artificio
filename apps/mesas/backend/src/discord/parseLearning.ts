import crypto from 'node:crypto';
import { z } from 'zod';
import { db } from '../db/index.js';
import type { DiscordParseShadowAction } from '../db/types.js';
import type { ImportTableDraft } from './types.js';
import { persistDuplicateCandidatesForCase } from './parseRetrieval.js';
import { recordParseLayerShadowDecisions } from './parseEval.js';
import { stripSeparatorLines } from './parseDiscordAnnouncement.js';

export const PARSE_LEARNING_PARSER_VERSION = '058-fase3-v1';

const parseFinalActionSchema = z.enum(['draft', 'needs_review', 'discard', 'ignore', 'synced', 'rejected', 'error']);
const parseFeedbackTypeSchema = z.enum([
  'field_correction',
  'status_change',
  'discard',
  'undiscard',
  'duplicate',
  'not_duplicate',
  'ignore',
  'publish',
]);
const nullableIdSchema = z.string().min(1).nullable();

export const parseCaseContractSchema = z.object({
  discord_message_id: nullableIdSchema,
  import_message_id: nullableIdSchema,
  draft_id: nullableIdSchema,
  import_run_id: nullableIdSchema,
  guild_id: z.string().nullable(),
  channel_id: z.string().nullable(),
  author_id: z.string().nullable(),
  raw_hash: z.string().min(1),
  normalized_hash: z.string().min(1),
  normalized_text: z.string(),
  features_json: z.record(z.string(), z.unknown()),
  deterministic_result_json: z.unknown().nullable(),
  retrieval_context_json: z.unknown().nullable(),
  llm_context_hash: z.string().nullable(),
  final_result_json: z.unknown().nullable(),
  final_action: parseFinalActionSchema,
  parser_version: z.string().min(1),
  prompt_version: z.string().nullable(),
  model: z.string().nullable(),
});

export const parseFeedbackContractSchema = z.object({
  parse_case_id: nullableIdSchema,
  draft_id: nullableIdSchema,
  feedback_type: parseFeedbackTypeSchema,
  field: z.string().nullable(),
  before_value: z.unknown().nullable(),
  after_value: z.unknown().nullable(),
  reason: z.string().nullable(),
  scope_json: z.record(z.string(), z.unknown()),
  admin_user_id: nullableIdSchema,
});

export type ParseFinalAction = z.infer<typeof parseFinalActionSchema>;
export type ParseFeedbackType = z.infer<typeof parseFeedbackTypeSchema>;
export type ParseCaseContract = z.infer<typeof parseCaseContractSchema>;
export type ParseFeedbackContract = z.infer<typeof parseFeedbackContractSchema>;

interface ParseLearningMessage {
  id: string;
  discord_guild_id?: string | null;
  discord_channel_id?: string | null;
  discord_author_id?: string | null;
  content_raw?: unknown;
  attachments?: unknown;
  embeds?: unknown;
  source_kind?: unknown;
  discord_thread_name?: unknown;
}

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

/** Coerção segura p/ string — evita '[object Object]' de String() em payload externo unknown. */
function toSafeString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export function normalizeParseLearningText(rawText: unknown): string {
  // DEB-058-XX: linhas separadoras (▬▬▬, ━━━) removidas ANTES do collapse de
  // \s+ — depois do collapse elas virariam ruído colado no meio do texto
  // único-linha e contaminariam normalized_text/hash/features/retrieval.
  return stripSeparatorLines(toSafeString(rawText))
    .normalize('NFKD')
    .replace(/\p{Mark}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function parseJsonArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string') return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function extractStringValue(source: unknown, keys: string[]): string | null {
  if (!source || typeof source !== 'object') return null;
  const record = source as Record<string, unknown>;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  }
  return null;
}

function extractObjectField(source: unknown, field: string): unknown {
  return source && typeof source === 'object' && !Array.isArray(source)
    ? (source as Record<string, unknown>)[field]
    : null;
}

const TRAILING_PUNCT = new Set(['.', ',', ';', ':']);

/** Remove pontuação de fechamento no fim da URL sem regex de quantificador+âncora (Sonar S5852). */
function stripTrailingPunct(url: string): string {
  let end = url.length;
  while (end > 0 && TRAILING_PUNCT.has(url[end - 1])) end -= 1;
  return url.slice(0, end);
}

function extractUrlsFromText(rawText: string): string[] {
  return [...new Set(
    (rawText.match(/https?:\/\/[^\s)>\]]+/gi) ?? [])
      .map((url) => stripTrailingPunct(url).toLowerCase()),
  )].sort((a, b) => a.localeCompare(b));
}

function buildFeatures(message: ParseLearningMessage, normalizedText: string): Record<string, unknown> {
  const attachments = parseJsonArray(message.attachments);
  const embeds = parseJsonArray(message.embeds);
  const rawText = toSafeString(message.content_raw);
  const textUrls = extractUrlsFromText(rawText);
  const attachmentUrls = attachments
    .map((attachment) => extractStringValue(attachment, ['url', 'proxy_url', 'attachment_url']))
    .filter((url): url is string => Boolean(url))
    .map((url) => url.toLowerCase())
    .sort((a, b) => a.localeCompare(b));
  const embedUrls = embeds
    .flatMap((embed) => [
      extractStringValue(embed, ['url']),
      extractStringValue(extractObjectField(embed, 'image'), ['url']),
      extractStringValue(extractObjectField(embed, 'thumbnail'), ['url']),
    ])
    .filter((url): url is string => Boolean(url))
    .map((url) => url.toLowerCase())
    .sort((a, b) => a.localeCompare(b));
  const formUrls = [...new Set([...textUrls, ...embedUrls].filter((url) => /forms\.gle|docs\.google\.com\/forms/i.test(url)))].sort((a, b) => a.localeCompare(b));
  return {
    source_kind: message.source_kind,
    thread_name_present: Boolean(message.discord_thread_name),
    text_length: rawText.length,
    normalized_text_length: normalizedText.length,
    attachments_count: attachments.length,
    embeds_count: embeds.length,
    has_form_url: formUrls.length > 0,
    has_price_signal: /\b(r\$|reais?|gratuit[ao]|sem custo|valor|paga)\b/i.test(rawText),
    text_urls: textUrls,
    form_urls: formUrls,
    attachment_urls: attachmentUrls,
    embed_urls: embedUrls,
  };
}

export function buildParseCaseContract(input: {
  message: ParseLearningMessage;
  discordMessageId?: string | null;
  draftId?: string | null;
  importMessageId?: string | null;
  importRunId?: string | null;
  deterministicResult?: unknown;
  finalResult?: unknown;
  finalAction: ParseFinalAction;
  promptVersion?: string | null;
  model?: string | null;
}): ParseCaseContract {
  const rawText = toSafeString(input.message.content_raw);
  const normalizedText = normalizeParseLearningText(rawText);
  const features = buildFeatures(input.message, normalizedText);
  // Hash inclui sinais estruturais (URLs de anexo/embed/form) p/ evitar colisão
  // em mensagens attachment-only ou texto igual com anexos diferentes — antes,
  // dedup pescava esses casos como duplicata forte incorretamente.
  const structuralSignature = JSON.stringify({
    attachment_urls: features.attachment_urls ?? [],
    embed_urls: features.embed_urls ?? [],
    form_urls: features.form_urls ?? [],
  });
  const contract: ParseCaseContract = {
    discord_message_id: input.discordMessageId === undefined ? input.message.id : input.discordMessageId,
    import_message_id: input.importMessageId ?? null,
    draft_id: input.draftId ?? null,
    import_run_id: input.importRunId ?? null,
    guild_id: input.message.discord_guild_id ?? null,
    channel_id: input.message.discord_channel_id ?? null,
    author_id: input.message.discord_author_id ?? null,
    raw_hash: sha256(`${rawText}\u0000${structuralSignature}`),
    normalized_hash: sha256(`${normalizedText}\u0000${structuralSignature}`),
    normalized_text: normalizedText,
    features_json: features,
    deterministic_result_json: input.deterministicResult ?? null,
    retrieval_context_json: null,
    llm_context_hash: null,
    final_result_json: input.finalResult ?? null,
    final_action: input.finalAction,
    parser_version: PARSE_LEARNING_PARSER_VERSION,
    prompt_version: input.promptVersion ?? null,
    model: input.model ?? null,
  };
  return parseCaseContractSchema.parse(contract);
}

export async function recordParseCase(input: Parameters<typeof buildParseCaseContract>[0]): Promise<string | null> {
  try {
    const contract = buildParseCaseContract(input);
    const builder = db.insertInto('discord_parse_cases');
    if (!builder || typeof (builder as { values?: unknown }).values !== 'function') return null;
    const inserted = await builder
      .values(contract)
      .returning('id')
      .executeTakeFirst();
    const insertedId = inserted?.id ?? null;
    if (insertedId) {
      await persistDuplicateCandidatesForCase(insertedId);
      void recordParseLayerShadowDecisions({
        parseCaseId: insertedId,
        draftId: contract.draft_id,
        deterministicResult: contract.deterministic_result_json,
        finalResult: contract.final_result_json,
        finalAction: contract.final_action,
      });
    }
    return insertedId;
  } catch (error: unknown) {
    console.error('[recordParseCase]', error instanceof Error ? error.message : 'unknown error');
    return null;
  }
}

/**
 * Registra o caso de um rascunho gravado fora de processDiscordMessageToDraft (fetch, parse
 * unitário, sync sem caso). O scan de duplicatas faz innerJoin a partir de discord_parse_cases:
 * rascunho sem esta linha fica fora da comparação. Reparse grava linha nova com o mesmo
 * draft_id; scan e candidatos usam a mais recente.
 */
export function recordDraftParseCase(input: Parameters<typeof recordParseCase>[0] & { draftId: string }): Promise<string | null> {
  return recordParseCase(input);
}

// Caso de parse do rascunho (scan parte de discord_parse_cases). Só grava se não houver nenhum:
// reparse já grava o seu. Devolve null se a gravação falhou.
export async function ensureDraftParseCase(
  draft: { id: string; status: string },
  payload: ImportTableDraft,
  messageRow: Record<string, unknown>,
  messageFk: string,
): Promise<string | null> {
  const parseCase = await db
    .selectFrom('discord_parse_cases')
    .select(['id'])
    .where('draft_id', '=', draft.id)
    .orderBy('created_at', 'desc')
    .limit(1)
    .executeTakeFirst();
  if (parseCase) return parseCase.id;
  const isInbox = messageFk === 'import_message_id';
  return recordDraftParseCase({
    // messageRow é da tabela genérica config.messageTable; recordParseCase só lê campos de identificação e texto.
    message: messageRow as unknown as Parameters<typeof recordDraftParseCase>[0]['message'],
    draftId: draft.id,
    // Inbox: o id da mensagem é de import_messages; sem zerar discord_message_id, ele iria para a coluna do Discord.
    discordMessageId: isInbox ? null : undefined,
    importMessageId: isInbox ? String(messageRow.id) : undefined,
    deterministicResult: payload,
    finalResult: payload,
    finalAction: parseActionFromDraftStatus(draft.status),
  });
}

async function findLatestParseCaseIdForDraft(draftId: string): Promise<string | null> {
  const row = await db
    .selectFrom('discord_parse_cases')
    .select('id')
    .where('draft_id', '=', draftId)
    .orderBy('created_at', 'desc')
    .limit(1)
    .executeTakeFirst();
  return row?.id ?? null;
}

export async function recordParseFeedback(input: {
  draftId?: string | null;
  parseCaseId?: string | null;
  feedbackType: ParseFeedbackType;
  field?: string | null;
  beforeValue?: unknown;
  afterValue?: unknown;
  reason?: string | null;
  scope?: Record<string, unknown>;
  adminUserId?: string | null;
}): Promise<void> {
  try {
    const parseCaseId = input.parseCaseId ?? (input.draftId ? await findLatestParseCaseIdForDraft(input.draftId) : null);
    const contract = parseFeedbackContractSchema.parse({
      parse_case_id: parseCaseId,
      draft_id: input.draftId ?? null,
      feedback_type: input.feedbackType,
      field: input.field ?? null,
      before_value: input.beforeValue ?? null,
      after_value: input.afterValue ?? null,
      reason: input.reason ?? null,
      scope_json: input.scope ?? {},
      admin_user_id: input.adminUserId ?? null,
    });

    const builder = db.insertInto('discord_parse_feedback');
    if (!builder || typeof (builder as { values?: unknown }).values !== 'function') return;
    await builder.values({
      ...contract,
      before_value: toJsonb(contract.before_value),
      after_value: toJsonb(contract.after_value),
    }).execute();
    await closeParseShadowOutcome(parseCaseId, input);
  } catch (error: unknown) {
    console.error('[recordParseFeedback]', error instanceof Error ? error.message : 'unknown error');
  }
}

function feedbackTypeToShadowAction(feedbackType: ParseFeedbackType): DiscordParseShadowAction | null {
  switch (feedbackType) {
    case 'duplicate':
      return 'duplicate';
    case 'not_duplicate':
      return 'not_duplicate';
    case 'discard':
      return 'discard';
    case 'ignore':
      return 'ignore';
    case 'publish':
      return 'publish';
    default:
      return null;
  }
}

async function closeParseShadowOutcome(
  parseCaseId: string | null,
  input: {
    feedbackType: ParseFeedbackType;
    field?: string | null;
    afterValue?: unknown;
  },
): Promise<void> {
  if (!parseCaseId) return;
  const actualAction = feedbackTypeToShadowAction(input.feedbackType);
  if (!actualAction) return;

  await db
    .updateTable('discord_parse_shadow_decisions')
    .set({
      actual_action: actualAction,
      actual_payload: buildShadowActualPayload(input.field, input.afterValue),
      actual_at: new Date(),
    })
    .where('parse_case_id', '=', parseCaseId)
    .where('actual_action', 'is', null)
    .execute()
    .catch((error: unknown) => {
      console.error('[recordParseFeedback shadow]', error instanceof Error ? error.message : 'unknown error');
    });
}

function buildShadowActualPayload(field: string | null | undefined, afterValue: unknown): string | null {
  return toJsonb(field ? { [field]: afterValue ?? null } : afterValue ?? null);
}

// Colunas JSONB: o driver só serializa objetos. String pura ('draft') não é JSON válido e o
// INSERT/UPDATE falhava (22P02); o catch de cada chamador engolia o erro e o registro sumia.
function toJsonb(value: unknown): string | null {
  return value === null || value === undefined ? null : JSON.stringify(value);
}

export async function recordParseFeedbackForCorrections(input: {
  draftId: string;
  diff: Record<string, { before: unknown; after: unknown }>;
  reason?: string | null;
  adminUserId?: string | null;
  scope?: Record<string, unknown>;
}): Promise<void> {
  for (const [field, change] of Object.entries(input.diff)) {
    await recordParseFeedback({
      draftId: input.draftId,
      feedbackType: 'field_correction',
      field,
      beforeValue: change.before,
      afterValue: change.after,
      reason: input.reason ?? null,
      scope: input.scope,
      adminUserId: input.adminUserId ?? null,
    });
  }
}

export function parseActionFromDraftStatus(status: string): ParseFinalAction {
  if (status === 'rejected') return 'rejected';
  if (status === 'synced') return 'synced';
  if (status === 'needs_review') return 'needs_review';
  return 'draft';
}

export function parseActionFromNormalizedStatus(status: string): ParseFinalAction {
  return status === 'needs_review' ? 'needs_review' : 'draft';
}

export function extractDraftScope(payload: unknown): Record<string, unknown> {
  const source =
    payload && typeof payload === 'object' && 'source' in payload
      ? (payload as { source?: Record<string, unknown> | null }).source
      : null;
  return {
    guild_id: source?.guild_id ?? null,
    channel_id: source?.channel_id ?? null,
    message_id: source?.message_id ?? null,
  };
}
