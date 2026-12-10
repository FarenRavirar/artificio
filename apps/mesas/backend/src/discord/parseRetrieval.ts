import { sql } from 'kysely';
import { db } from '../db/index.js';
import type { DiscordParseCase } from '../db/types.js';
import { draftPairKey, loadDecidedDraftPairKeys } from '../services/tableDuplicateDetection.js';
import { lockTableDuplicateScan } from '../services/tableDuplicateScanLock.js';

export type RetrievedExampleGroup =
  | 'duplicate_candidates'
  | 'similar_cases'
  | 'positive_examples'
  | 'negative_examples'
  | 'corrected_examples';

export interface DuplicateSignals {
  raw_hash_exact: boolean;
  normalized_hash_exact: boolean;
  same_form_url: boolean;
  shared_form_urls: string[];
  shared_attachment_urls: string[];
  same_guild: boolean;
  same_channel: boolean;
  same_author: boolean;
  same_system_hint: boolean;
  text_similarity: number;
}

export interface RetrievedParseCase {
  id: string;
  draft_id: string | null;
  final_action: string;
  raw_hash: string;
  normalized_hash: string;
  normalized_text: string;
  guild_id: string | null;
  channel_id: string | null;
  author_id: string | null;
  features_json: unknown;
  final_result_json: unknown;
  text_similarity: number;
  has_field_correction: boolean;
  has_publish_feedback: boolean;
  has_discard_feedback: boolean;
}

export interface ScoredParseCase extends RetrievedParseCase {
  score: number;
  signals: DuplicateSignals;
}

export interface RetrievalContext {
  duplicate_candidates: ScoredParseCase[];
  similar_cases: ScoredParseCase[];
  positive_examples: ScoredParseCase[];
  negative_examples: ScoredParseCase[];
  corrected_examples: ScoredParseCase[];
}

type RetrievalCurrentCase = Pick<DiscordParseCase,
  'id'
  | 'draft_id'
  | 'discord_message_id'
  | 'import_message_id'
  | 'final_result_json'
  | 'features_json'
  | 'normalized_text'
  | 'raw_hash'
  | 'normalized_hash'
  | 'guild_id'
  | 'channel_id'
  | 'author_id'
>;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

const TRAILING_PUNCT = new Set(['.', ',', ';', ':']);

/** Remove pontuação de fechamento no fim da URL sem regex de quantificador+âncora (Sonar S5852). */
function stripTrailingPunct(url: string): string {
  let end = url.length;
  while (end > 0 && TRAILING_PUNCT.has(url[end - 1])) end -= 1;
  return url.slice(0, end);
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.length > 0);
}

function extractFinalResultRecord(caseRow: Pick<DiscordParseCase, 'final_result_json'> | RetrievedParseCase): Record<string, unknown> {
  const finalResult = asRecord(caseRow.final_result_json);
  const payload = asRecord(finalResult.payload);
  const normalized = asRecord(finalResult.normalized);
  return Object.keys(payload).length > 0 ? payload : normalized;
}

export function extractSystemHint(caseRow: Pick<DiscordParseCase, 'final_result_json'> | RetrievedParseCase): string | null {
  const result = extractFinalResultRecord(caseRow);
  const system = result.system_name ?? result.system ?? result.systemId ?? result.system_id;
  return typeof system === 'string' && system.trim().length > 0 ? system.trim().toLowerCase() : null;
}

export function extractStructuralUrls(caseRow: Pick<DiscordParseCase, 'features_json' | 'normalized_text'>): {
  form_urls: string[];
  attachment_urls: string[];
} {
  const features = asRecord(caseRow.features_json);
  const formUrls = new Set(asStringArray(features.form_urls));
  const attachmentUrls = new Set(asStringArray(features.attachment_urls));
  const urlMatches = caseRow.normalized_text.match(/https?:\/\/[^\s)>\]]+/g) ?? [];
  for (const url of urlMatches) {
    const cleanUrl = stripTrailingPunct(url);
    if (/forms\.gle|docs\.google\.com\/forms/i.test(cleanUrl)) {
      formUrls.add(cleanUrl);
    }
  }
  return {
    form_urls: [...formUrls].sort((a, b) => a.localeCompare(b)),
    attachment_urls: [...attachmentUrls].sort((a, b) => a.localeCompare(b)),
  };
}

function intersection(left: string[], right: string[]): string[] {
  const rightSet = new Set(right);
  return left.filter((item) => rightSet.has(item));
}

function clampScore(value: number): number {
  return Math.max(0, Math.min(1, Number(value.toFixed(4))));
}

export function buildDuplicateSignals(current: RetrievalCurrentCase, candidate: RetrievedParseCase): DuplicateSignals {
  const currentUrls = extractStructuralUrls(current);
  const candidateUrls = extractStructuralUrls(candidate);
  const sharedFormUrls = intersection(currentUrls.form_urls, candidateUrls.form_urls);
  const sharedAttachmentUrls = intersection(currentUrls.attachment_urls, candidateUrls.attachment_urls);
  const currentSystem = extractSystemHint(current);
  const candidateSystem = extractSystemHint(candidate);

  return {
    raw_hash_exact: current.raw_hash === candidate.raw_hash,
    normalized_hash_exact: current.normalized_hash === candidate.normalized_hash,
    same_form_url: sharedFormUrls.length > 0,
    shared_form_urls: sharedFormUrls,
    shared_attachment_urls: sharedAttachmentUrls,
    same_guild: Boolean(current.guild_id && current.guild_id === candidate.guild_id),
    same_channel: Boolean(current.channel_id && current.channel_id === candidate.channel_id),
    same_author: Boolean(current.author_id && current.author_id === candidate.author_id),
    same_system_hint: Boolean(currentSystem && currentSystem === candidateSystem),
    text_similarity: clampScore(candidate.text_similarity),
  };
}

export function scoreDuplicateCandidate(signals: DuplicateSignals): number {
  // Hash exato só vira duplicata forte se houver outro sinal — protege
  // attachment-only/embed-only quando o texto dá hash de string vazia.
  const hasCorroboratingSignal =
    signals.same_form_url
    || signals.shared_attachment_urls.length > 0
    || signals.same_channel
    || signals.same_author
    || signals.same_system_hint;
  if (signals.raw_hash_exact && hasCorroboratingSignal) return 1;
  if (signals.normalized_hash_exact && hasCorroboratingSignal) return 0.97;
  if (signals.raw_hash_exact) return 0.6;
  if (signals.normalized_hash_exact) return 0.55;

  let score = signals.text_similarity * 0.62;
  if (signals.same_form_url) score += 0.22;
  if (signals.shared_attachment_urls.length > 0) score += 0.08;
  if (signals.same_system_hint) score += 0.08;
  if (signals.same_channel) score += 0.06;
  else if (signals.same_guild) score += 0.03;
  if (signals.same_author) score += 0.03;

  return clampScore(score);
}

export function buildRetrievalContext(current: RetrievalCurrentCase, rows: RetrievedParseCase[]): RetrievalContext {
  const scored = rows
    .map((row) => {
      const signals = buildDuplicateSignals(current, row);
      return { ...row, signals, score: scoreDuplicateCandidate(signals) };
    })
    .sort((left, right) => right.score - left.score || right.text_similarity - left.text_similarity);

  return {
    duplicate_candidates: scored.filter((row) => row.score >= 0.75),
    similar_cases: scored.filter((row) => row.score >= 0.35),
    positive_examples: scored.filter((row) => row.final_action === 'synced' || row.has_publish_feedback),
    negative_examples: scored.filter((row) => ['discard', 'rejected', 'ignore'].includes(row.final_action) || row.has_discard_feedback),
    corrected_examples: scored.filter((row) => row.has_field_correction),
  };
}

export async function loadRetrievalContextForCurrent(current: RetrievalCurrentCase, limit = 20): Promise<RetrievalContext> {
  const currentUrls = extractStructuralUrls(current);
  const formUrlPredicates = currentUrls.form_urls.map((url) => {
    const likePattern = `%${url}%`;
    return sql<boolean>`candidate.normalized_text LIKE ${likePattern}`;
  });
  const formUrlSeparator = sql` OR `;
  const joinedFormUrlPredicates = sql.join(formUrlPredicates, formUrlSeparator);
  const formUrlPredicate = formUrlPredicates.length > 0
    ? sql<boolean>`(${joinedFormUrlPredicates})`
    : null;
  // Predicado de URL de formulário, avaliado dentro de `base` (uma vez por linha, junto com a similaridade).
  const urlHit = formUrlPredicate ?? sql<boolean>`false`;

  // Uma passada só: `similarity()` é avaliada UMA vez por linha, no CTE materializado `base`. Sem o
  // MATERIALIZED o Postgres pode colar a expressão de volta no WHERE, no ORDER BY e no SELECT (cada
  // chamada refaz o trigram dos dois textos). Medido em 2026-12-09: ~4 avaliações por linha antes.
  // O índice trigram não corta aqui: o plano do operador `%` com limiar 0,15 é Seq Scan.
  // Colunas estreitas no CTE (sem JSON e sem texto) para caber no work_mem; o resto é lido só
  // para as `limit` linhas finais.
  // Transação curta só para os SET LOCAL valerem para esta query. Paralelismo desligado: o duty do runner
  // mede tempo de parede do app, e com 2 workers o banco passa de um núcleo. statement_timeout: query presa
  // não ocupa CPU indefinidamente (erro propaga como erro normal; quem chama já trata).
  const rows = await db.transaction().execute(async (trx) => {
    await sql`SET LOCAL max_parallel_workers_per_gather = 0`.execute(trx);
    await sql`SET LOCAL statement_timeout = '30s'`.execute(trx);
    const result = await sql<RetrievedParseCase>`
    WITH base AS MATERIALIZED (
      SELECT
        candidate.id,
        candidate.draft_id,
        candidate.discord_message_id,
        candidate.import_message_id,
        candidate.raw_hash,
        candidate.normalized_hash,
        candidate.guild_id,
        candidate.channel_id,
        candidate.author_id,
        candidate.created_at,
        similarity(candidate.normalized_text, ${current.normalized_text})::float AS text_similarity,
        ${urlHit} AS url_hit
      FROM discord_parse_cases candidate
    ),
    top AS (
      SELECT base.* FROM base
      WHERE base.id <> ${current.id}
        -- Parâmetro em IS NULL precisa de tipo explícito: sem ::uuid o Postgres não infere (42P18) e a query inteira falha.
        AND (base.draft_id IS NULL OR ${current.draft_id}::uuid IS NULL OR base.draft_id <> ${current.draft_id})
        AND (base.discord_message_id IS NULL OR ${current.discord_message_id}::uuid IS NULL OR base.discord_message_id <> ${current.discord_message_id})
        AND (base.import_message_id IS NULL OR ${current.import_message_id}::uuid IS NULL OR base.import_message_id <> ${current.import_message_id})
        AND (
          base.raw_hash = ${current.raw_hash}
          OR base.normalized_hash = ${current.normalized_hash}
          OR base.text_similarity >= 0.28
          OR (
            base.guild_id IS NOT NULL
            AND base.guild_id = ${current.guild_id}
            AND base.created_at >= NOW() - INTERVAL '30 days'
            AND (
              base.channel_id = ${current.channel_id}
              OR base.author_id = ${current.author_id}
              OR base.text_similarity >= 0.15
            )
          )
          OR base.url_hit
        )
      ORDER BY
        CASE
          WHEN base.raw_hash = ${current.raw_hash} THEN 1
          WHEN base.normalized_hash = ${current.normalized_hash} THEN 2
          ELSE 3
        END,
        base.text_similarity DESC,
        base.created_at DESC
      LIMIT ${limit}
    )
    SELECT
      candidate.id,
      candidate.draft_id,
      candidate.final_action,
      candidate.raw_hash,
      candidate.normalized_hash,
      candidate.normalized_text,
      candidate.guild_id,
      candidate.channel_id,
      candidate.author_id,
      candidate.features_json,
      candidate.final_result_json,
      top.text_similarity,
      EXISTS (
        SELECT 1 FROM discord_parse_feedback feedback
        WHERE feedback.parse_case_id = candidate.id
          AND feedback.feedback_type = 'field_correction'
      ) AS has_field_correction,
      EXISTS (
        SELECT 1 FROM discord_parse_feedback feedback
        WHERE feedback.parse_case_id = candidate.id
          AND feedback.feedback_type = 'publish'
      ) AS has_publish_feedback,
      EXISTS (
        SELECT 1 FROM discord_parse_feedback feedback
        WHERE feedback.parse_case_id = candidate.id
          AND feedback.feedback_type = 'discard'
      ) AS has_discard_feedback
    FROM top
    JOIN discord_parse_cases candidate ON candidate.id = top.id
    ORDER BY
      CASE
        WHEN top.raw_hash = ${current.raw_hash} THEN 1
        WHEN top.normalized_hash = ${current.normalized_hash} THEN 2
        ELSE 3
      END,
      top.text_similarity DESC,
      top.created_at DESC
    `.execute(trx);
    return result.rows;
  });

  return buildRetrievalContext(current, rows);
}

export async function loadRetrievalContext(parseCaseId: string, limit = 20): Promise<RetrievalContext | null> {
  const current = await db
    .selectFrom('discord_parse_cases')
    .selectAll()
    .where('id', '=', parseCaseId)
    .executeTakeFirst();
  if (!current) return null;

  return loadRetrievalContextForCurrent(current, limit);
}

export async function persistDuplicateCandidatesForCase(parseCaseId: string): Promise<void> {
  try {
    const context = await loadRetrievalContext(parseCaseId);
    if (!context) return;

    const candidateIds = context.duplicate_candidates.slice(0, 10).map((candidate) => candidate.id);
    const candidateRows = candidateIds.length > 0
      ? await db.selectFrom('discord_parse_cases').select(['id', 'draft_id']).where('id', 'in', candidateIds).execute()
      : [];
    const draftOfCase = new Map(candidateRows.map((row) => [row.id, row.draft_id]));

    // Reparse grava parse_case novo para o mesmo rascunho: o UNIQUE por case não barra o par já
    // decidido. Pula candidato cujo par de rascunhos já tem decisão (qualquer case, qualquer sentido).
    // Leitura de decisões e insert na mesma transação, sob o lock do scan: decisão que entra
    // entre a leitura e o insert não pode ser reaberta por este caso.
    await db.transaction().execute(async (trx) => {
      await lockTableDuplicateScan(trx);
      const caseRow = await trx.selectFrom('discord_parse_cases').select('draft_id').where('id', '=', parseCaseId).executeTakeFirst();
      const decidedKeys = await loadDecidedDraftPairKeys(trx);

      // Um insert em lote (no máximo 10 linhas, parse_case_id distintos) em vez de um por candidato:
      // o onConflict lê o sinal de hash exato de cada linha via excluded, então o resultado é o mesmo.
      const rows = context.duplicate_candidates.slice(0, 10)
        .filter((candidate) => {
          const candidateDraftId = draftOfCase.get(candidate.id) ?? null;
          return !(caseRow?.draft_id && candidateDraftId && decidedKeys.has(draftPairKey(caseRow.draft_id, candidateDraftId)));
        })
        .map((candidate) => ({
          parse_case_id: parseCaseId,
          candidate_case_id: candidate.id,
          score: candidate.score,
          signals_json: candidate.signals,
        }));
      if (rows.length === 0) return;
      await trx
        .insertInto('discord_duplicate_candidates')
        .values(rows)
        .onConflict((oc) =>
          oc.columns(['parse_case_id', 'candidate_case_id']).doUpdateSet((eb) => ({
            score: eb.ref('excluded.score'),
            // Linha do scan de rascunhos mantém 'draft_scan' (participação do scan) e ganha 'parser_exact'
            // (evidência do parser). Sem a primeira o scan não a reconhece; sem a segunda o scan a sobrescreve.
            signals_json: sql`excluded.signals_json || (case when discord_duplicate_candidates.signals_json->>'source' = 'draft_scan' then '{"source":"draft_scan","parser_exact":true}'::jsonb else '{}'::jsonb end)`,
            updated_at: new Date(),
          }))
            // Linha do scan de rascunhos (source 'draft_scan') só é trocada por sinal de hash exato (da linha proposta).
            .where(sql<boolean>`discord_duplicate_candidates.signals_json->>'source' is distinct from 'draft_scan' or coalesce((excluded.signals_json->>'raw_hash_exact')::boolean, false) or coalesce((excluded.signals_json->>'normalized_hash_exact')::boolean, false)`),
        )
        .execute();
    });
  } catch (error: unknown) {
    console.error('[persistDuplicateCandidatesForCase]', error instanceof Error ? error.message : 'unknown error');
  }
}
