import type {
  DiscordSource,
  DiscordDiscoveredGuild,
  DiscordDiscoveredChannel,
  DiscordMessage,
  DiscordDraft,
  DiscordSettings,
  DiscordBotTokenSettings,
  DiscordSourceChannelType,
  DiscordImportMessageStatus,
  DiscordImportDraftStatus,
  DiscordIntegrationMetrics,
  DiscordFetchWindow,
  DiscordMessageContentDiagnostic,
  IngestResult,
  SyncReadyResult,
  DuplicateCandidate,
  DuplicateCandidateDecision,
  AiAutomationConfig,
  LlmActivity,
  CompletenessAuditResult,
  CorrectionFeedbackResult,
  LearningFeedbackResult,
} from '../types';
import { z } from 'zod';
import { authenticatedFetch } from '../../../services/apiClient';

const BASE = '/api/v1/admin/discord';

async function apiFetch<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await authenticatedFetch(`${BASE}${path}`, options || {});
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`Resposta inesperada do servidor (HTTP ${res.status}).`);
  }
  if (!res.ok) throw new Error(typeof data === 'object' && data !== null && 'error' in data ? String((data as Record<string, unknown>).error) : `HTTP ${res.status}`);
  return (data as Record<string, unknown>).data as T;
}

const discordBotTokenSettingsSchema = z.object({
  is_set: z.boolean(),
  preview: z.string().nullable(),
  updated_at: z.string().nullable(),
});

const discordSettingsSchema = z.object({
  bot_token: discordBotTokenSettingsSchema,
});

const discordDiscoveredGuildSchema = z.object({
  id: z.string(),
  name: z.string(),
  icon: z.string().nullable(),
  approximate_member_count: z.number().nullable(),
});

const discordDiscoveredChannelSchema = z.object({
  id: z.string(),
  guild_id: z.string(),
  name: z.string(),
  type: z.number(),
  kind: z.enum(['text', 'announcement', 'forum']).default('text'),
  position: z.number().nullable(),
  parent_id: z.string().nullable(),
  parent_name: z.string().nullable(),
});

const discordSourceSchema = z.object({
  id: z.string(),
  guild_id: z.string(),
  channel_id: z.string(),
  channel_name: z.string().nullable(),
  channel_type: z.enum(['text', 'announcement', 'forum']).default('text'),
  enabled: z.boolean(),
  auto_sync_enabled: z.boolean(),
  last_message_id: z.string().nullable(),
  last_synced_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

const discordJsonArraySchema = z.preprocess((value) => {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (Array.isArray(record.items)) return record.items;
    if (Array.isArray(record.data)) return record.data;
    return Object.values(record);
  }
  return [];
}, z.array(z.unknown()));

const discordMessageSchema = z.object({
  id: z.string(),
  source_id: z.string(),
  discord_message_id: z.string(),
  discord_channel_id: z.string(),
  discord_guild_id: z.string(),
  discord_parent_channel_id: z.string().nullable().default(null),
  discord_thread_id: z.string().nullable().default(null),
  discord_thread_name: z.string().nullable().default(null),
  discord_author_id: z.string().nullable(),
  discord_author_name: z.string().nullable(),
  discord_message_url: z.string().nullable(),
  content_raw: z.string(),
  attachments: discordJsonArraySchema.default([]),
  embeds: discordJsonArraySchema.default([]),
  message_created_at: z.string().nullable(),
  message_edited_at: z.string().nullable(),
  content_hash: z.string(),
  source_kind: z.enum(['discord_bot', 'discord_chat_exporter_json', 'manual_paste']),
  status: z.enum(['pending', 'parsed', 'needs_review', 'synced', 'ignored', 'error']),
  parse_error: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

function parseDiscordSettings(value: unknown): DiscordSettings {
  const parsed = discordSettingsSchema.safeParse(value);
  if (!parsed.success) {
    return { bot_token: { is_set: false, preview: null, updated_at: null } };
  }
  return parsed.data;
}

function parseDiscordBotTokenSettings(value: unknown): DiscordBotTokenSettings {
  const parsed = discordBotTokenSettingsSchema.safeParse(value);
  if (!parsed.success) {
    return { is_set: false, preview: null, updated_at: null };
  }
  return parsed.data;
}

function parseDiscordDiscoveredGuilds(value: unknown): DiscordDiscoveredGuild[] {
  const parsed = z.array(discordDiscoveredGuildSchema).safeParse(value);
  if (!parsed.success) throw new Error('Lista de guilds Discord em formato inesperado.');
  return parsed.data;
}

function parseDiscordDiscoveredChannels(value: unknown): DiscordDiscoveredChannel[] {
  const parsed = z.array(discordDiscoveredChannelSchema).safeParse(value);
  if (!parsed.success) throw new Error('Lista de canais Discord em formato inesperado.');
  return parsed.data;
}

function parseDiscordSources(value: unknown): DiscordSource[] {
  const parsed = z.array(discordSourceSchema).safeParse(value);
  if (!parsed.success) throw new Error('Lista de fontes Discord em formato inesperado.');
  return parsed.data;
}

function parseDiscordMessages(value: unknown): DiscordMessage[] {
  const parsed = z.array(discordMessageSchema).safeParse(value);
  if (!parsed.success) throw new Error('Lista de mensagens Discord em formato inesperado.');
  return parsed.data;
}

function parseDiscordMessage(value: unknown): DiscordMessage {
  const parsed = discordMessageSchema.safeParse(value);
  if (!parsed.success) throw new Error('Mensagem Discord em formato inesperado.');
  return parsed.data;
}

// Fase 5 (spec 058) — candidatos de duplicata.
const duplicateCandidateSchema = z.object({
  id: z.string(),
  score: z.number(),
  match_kind: z.enum(['exact', 'probable']),
  signals: z.record(z.string(), z.unknown()).catch({}),
  status: z.enum(['candidate', 'confirmed_duplicate', 'rejected_duplicate', 'update_existing']),
  reviewed_by: z.string().nullable(),
  reviewed_at: z.string().nullable(),
  created_at: z.string(),
  candidate_case_id: z.string(),
  candidate_draft_id: z.string().nullable(),
  candidate_normalized_text: z.string().catch(''),
  candidate_final_action: z.string().catch('unknown'),
  candidate_draft_status: z.enum(['draft', 'ready', 'needs_review', 'synced', 'rejected']).nullable(),
  candidate_draft_data: z.record(z.string(), z.unknown()).nullable().catch(null),
});

function parseDuplicateCandidates(value: unknown): DuplicateCandidate[] {
  const parsed = z.array(duplicateCandidateSchema).safeParse(value);
  if (!parsed.success) throw new Error('Lista de candidatos de duplicata em formato inesperado.');
  return parsed.data;
}

// Badge da lista de rascunhos: falha de formato lança aqui, para o .catch do chamador cair no fallback.
const draftDuplicateCountsSchema = z.array(z.object({ draft_id: z.string(), count: z.number() }));

function parseDraftDuplicateCounts(value: unknown): Array<{ draft_id: string; count: number }> {
  const parsed = draftDuplicateCountsSchema.safeParse(value);
  if (!parsed.success) throw new Error('Contagem de duplicatas de rascunho em formato inesperado.');
  return parsed.data;
}

function parseDuplicateCandidate(value: unknown): DuplicateCandidate {
  const parsed = duplicateCandidateSchema.safeParse(value);
  if (!parsed.success) throw new Error('Candidato de duplicata em formato inesperado.');
  return parsed.data;
}

const importResultSchema = z.object({
  total: z.number(),
  inserted: z.number(),
  updated: z.number(),
  ignored: z.number(),
  failed: z.number(),
  auto_parse: z.object({
    total: z.number(),
    parsed: z.number(),
    discarded: z.number(),
    ignored: z.number(),
    errors: z.number(),
  }).nullable().default(null),
  // 202: análise em segundo plano; acompanhar com getImportRun. Ausente/null quando não há o que analisar.
  run: z.object({ id: z.string(), status: z.literal('running') }).nullish(),
});

const previewResultSchema = z.object({
  guild: z.object({ id: z.string(), name: z.string() }),
  channel: z.object({ id: z.string(), name: z.string() }),
  dateRange: z.object({ after: z.string().nullish(), before: z.string().nullish() }).nullable(),
  exportedAt: z.string().nullable(),
  messageCount: z.number(),
  totalAttachments: z.number(),
  totalEmbeds: z.number(),
});

function parseImportResult(data: unknown) {
  const parsed = importResultSchema.safeParse(data);
  if (!parsed.success) throw new Error('Resposta de importação em formato inesperado.');
  return parsed.data;
}

// GET /import-json/runs/:id — progresso da análise assíncrona (colunas NOT NULL no banco, status com CHECK).
const importJsonRunSchema = z.object({
  id: z.string(),
  status: z.enum(['running', 'done', 'failed']),
  parse_total: z.number().int().nonnegative(),
  parse_done: z.number().int().nonnegative(),
  discarded: z.number().int().nonnegative(),
  ignored: z.number().int().nonnegative(),
  errors: z.number().int().nonnegative(),
  // Rascunhos gerados pela análise (parse_done − discarded − ignored − errors). Não confundir com drafts_created.
  parsed: z.number().int().nonnegative(),
  error_message: z.string().nullable(),
});
export type ImportRun = z.infer<typeof importJsonRunSchema>;
function parseImportRun(data: unknown): ImportRun {
  const parsed = importJsonRunSchema.safeParse(data);
  if (!parsed.success) throw new Error('Resposta de rodada de importação em formato inesperado.');
  return parsed.data;
}

// DEB-058-02: /import-json/reparse existia sem caller no frontend — mensagens
// que ficassem pending (dedup de reimport, timeout, restart mid-request) não
// tinham como ser reprocessadas pela UI.
const reparseResultSchema = z.object({
  total: z.number().int().nonnegative(),
  reparsed: z.number().int().nonnegative(),
  discarded: z.number().int().nonnegative(),
  ignored: z.number().int().nonnegative(),
  errors: z.number().int().nonnegative(),
  truncated: z.boolean(),
});
export type ReparsePendingResult = z.infer<typeof reparseResultSchema>;
function parseReparseResult(data: unknown): ReparsePendingResult {
  const parsed = reparseResultSchema.safeParse(data);
  if (!parsed.success) throw new Error('Resposta de reparse em formato inesperado.');
  return parsed.data;
}

// Envelope das ações em lote: só `updated` é consumido (contador). Validado, não cast cego.
const batchResultSchema = z.object({ updated: z.number().int().nonnegative() });
function parseBatchResult(data: unknown): { updated: number } {
  const parsed = batchResultSchema.safeParse(data);
  return { updated: parsed.success ? parsed.data.updated : 0 };
}

// Envelope da limpeza de descartados: `deleted` é consumido (contador). Falha alto
// se o payload sair do contrato — silenciar como 0 esconderia a regressão e a UI
// mostraria "0 apagado(s)" como sucesso (CodeRabbit).
const deletedResultSchema = z.object({ deleted: z.number().int().nonnegative() });
// Exclusão de mensagens devolve TAMBÉM os drafts que caíram por CASCADE
// (migration_115:64). O número entra no aviso ao admin — apagar 3 mensagens e
// levar 3 rascunhos junto precisa ser dito, não descoberto depois.
const deletedMessagesSchema = z.object({
  deleted: z.number().int().nonnegative(),
  draftsRemoved: z.number().int().nonnegative(),
});
function parseDeletedMessagesResult(data: unknown): { deleted: number; draftsRemoved: number } {
  const parsed = deletedMessagesSchema.safeParse(data);
  if (!parsed.success) throw new Error('Resposta de exclusão em formato inesperado.');
  return parsed.data;
}

// Entra em render, então normalização tipada obrigatória (AGENTS.md).
export type RoleMappingKind = 'system' | 'style' | 'setting' | 'era' | 'letter';

const roleMappingSchema = z.object({
  id: z.string(),
  guild_id: z.string(),
  discord_id: z.string(),
  source_type: z.enum(['role', 'emoji']),
  kind: z.enum(['system', 'style', 'setting', 'era', 'letter']),
  target_system_id: z.string().nullable(),
  target_text: z.string().nullable(),
  source: z.enum(['inferred', 'manual']),
  occurrences: z.number(),
  confirmed_at: z.string().nullable(),
  last_seen_text: z.string().nullable(),
  last_seen_at: z.string().nullable(),
  target_system_name: z.string().nullable().optional(),
});

export type RoleMapping = z.infer<typeof roleMappingSchema>;

// Só o que o seletor precisa. A rota devolve a árvore do catálogo; ler apenas `id`/`name`
// mantém a normalização barata e não acopla o painel ao formato completo.
const systemOptionSchema = z.object({ id: z.string(), name: z.string() });
export type SystemOption = z.infer<typeof systemOptionSchema>;

function parseSystemOptions(data: unknown): SystemOption[] {
  const bruto = (data as { data?: unknown } | null)?.data ?? data;
  if (!Array.isArray(bruto)) return [];
  // `safeParse` por item: um nó malformado no catálogo não pode esvaziar o seletor
  // inteiro e fazer o admin concluir que não há sistema nenhum cadastrado.
  return bruto.flatMap((n) => {
    const r = systemOptionSchema.safeParse(n);
    return r.success ? [r.data] : [];
  });
}

// SEM envelope `{ data }` aqui: `apiFetch` já devolve `data.data`, então exigir o
// envelope de novo fazia TODA carga da fila estourar "formato inesperado" — a tela nunca
// teria funcionado. Mesmo formato do `parseDeletedResult` logo abaixo, que estava certo.
// Achado do CodeRabbit.
function parseRoleMappings(data: unknown): RoleMapping[] {
  const parsed = z.array(roleMappingSchema).safeParse(data);
  // Lista vazia em caso de shape inesperado esconderia regressão como "nada a
  // revisar" — e a fila de revisão silenciosamente vazia é o pior desfecho aqui.
  if (!parsed.success) throw new Error('Lista de mapeamentos em formato inesperado.');
  return parsed.data;
}

function parseRoleMapping(data: unknown): RoleMapping {
  const parsed = roleMappingSchema.safeParse(data);
  if (!parsed.success) throw new Error('Mapeamento em formato inesperado.');
  return parsed.data;
}

function parseDeletedResult(data: unknown): { deleted: number } {
  const parsed = deletedResultSchema.safeParse(data);
  if (!parsed.success) throw new Error('Resposta de limpeza em formato inesperado.');
  return parsed.data;
}

// Métricas de integração (entra em render → normalização tipada obrigatória).
const importRunSchema = z.object({
  id: z.string(),
  source_kind: z.string().default('desconhecido'),
  started_at: z.string(),
  ended_at: z.string().nullable().default(null),
  total_messages: z.number().default(0),
  drafts_created: z.number().default(0),
  drafts_updated: z.number().default(0),
  messages_ignored: z.number().default(0),
  messages_failed: z.number().default(0),
  note: z.string().nullable().default(null),
  created_by: z.string().nullable().default(null),
});
const integrationMetricsSchema = z.object({
  runs: z.array(importRunSchema).catch([]),
  totals: z.object({
    corrections: z.number().default(0),
    drafts: z.number().default(0),
    ready: z.number().default(0),
    needs_review: z.number().default(0),
    synced: z.number().default(0),
    rejected: z.number().default(0),
  }).catch({ corrections: 0, drafts: 0, ready: 0, needs_review: 0, synced: 0, rejected: 0 }),
  top_corrected_fields: z.array(z.object({ field: z.string(), count: z.number() })).catch([]),
});
function parseIntegrationMetrics(data: unknown): DiscordIntegrationMetrics {
  const parsed = integrationMetricsSchema.safeParse(data);
  if (!parsed.success) {
    return { runs: [], totals: { corrections: 0, drafts: 0, ready: 0, needs_review: 0, synced: 0, rejected: 0 }, top_corrected_fields: [] };
  }
  return parsed.data;
}

const aiAutomationConfigSchema = z.object({
  mode: z.enum(['off', 'shadow', 'suggest', 'auto']).default('off'),
  killSwitch: z.boolean().default(false),
  lowConfidenceThreshold: z.number().default(0.5),
  autoApprovalThreshold: z.number().default(0.98),
  model: z.string().default('deepseek-chat'),
  provider: z.string().default('deepseek'),
  autoApprovalEnabled: z.boolean().default(false),
});
function parseAiAutomationConfig(data: unknown): AiAutomationConfig {
  const parsed = aiAutomationConfigSchema.safeParse(data);
  if (!parsed.success) {
    return {
      mode: 'off',
      killSwitch: false,
      lowConfidenceThreshold: 0.5,
      autoApprovalThreshold: 0.98,
      model: 'deepseek-chat',
      provider: 'deepseek',
      autoApprovalEnabled: false,
    };
  }
  return parsed.data;
}

const llmActivitySchema = z.object({
  window_hours: z.number().default(24),
  total: z.number().default(0),
  extraction: z.number().default(0),
  completeness_audit: z.number().default(0),
  by_status: z.record(z.string(), z.number()).catch({}),
});
function parseLlmActivity(data: unknown): LlmActivity {
  const parsed = llmActivitySchema.safeParse(data);
  return parsed.success ? parsed.data : { window_hours: 24, total: 0, extraction: 0, completeness_audit: 0, by_status: {} };
}

const completenessAuditSchema = z.object({
  candidates: z.array(z.object({
    field: z.string(),
    value: z.unknown().optional(),
    evidence: z.string(),
    confidence: z.number().optional(),
    issue_type: z.enum(['missing', 'incorrect']).optional(),
  })).catch([]),
});

const learningFeedbackResultSchema = z.object({
  correction_id: z.string(),
  status: z.enum(['pending', 'processing', 'completed', 'failed']),
  attempts: z.number(),
  error: z.string().nullable(),
});
const correctionFeedbackResultSchema = z.object({
  draft_id: z.string(),
  fields_corrected: z.number(),
  diff: z.record(z.string(), z.object({ before: z.unknown(), after: z.unknown() })),
  learning: learningFeedbackResultSchema,
});
const retryLearningFeedbackSchema = z.object({ results: z.array(learningFeedbackResultSchema) });

function parseCorrectionFeedback(data: unknown): CorrectionFeedbackResult {
  const parsed = correctionFeedbackResultSchema.safeParse(data);
  if (!parsed.success) throw new Error('Resposta de correção em formato inesperado.');
  return parsed.data;
}

function parseRetryLearningFeedback(data: unknown): { results: LearningFeedbackResult[] } {
  const parsed = retryLearningFeedbackSchema.safeParse(data);
  if (!parsed.success) throw new Error('Resposta de retry do aprendizado em formato inesperado.');
  return parsed.data;
}
function parseCompletenessAudit(data: unknown): CompletenessAuditResult {
  const parsed = completenessAuditSchema.safeParse(data);
  if (!parsed.success) throw new Error('Resposta da auditoria em formato inesperado.');
  return parsed.data;
}

function parsePreviewResult(data: unknown) {
  const parsed = previewResultSchema.safeParse(data);
  if (!parsed.success) throw new Error('Resposta de preview em formato inesperado.');
  return parsed.data;
}

// REV-016: helper DRY — elimina duplicação entre previewFile e importFile
async function fileApiFetch<T>(
  url: string,
  file: File,
  parser: (data: unknown) => T,
  errorLabel: string,
  fields?: Record<string, string>,
): Promise<T> {
  const formData = new FormData();
  formData.append('file', file);
  for (const [key, value] of Object.entries(fields ?? {})) {
    formData.append(key, value);
  }
  const res = await authenticatedFetch(`${BASE}${url}`, {
    method: 'POST',
    body: formData,
  });
  if (!res.ok) {
    const text = await res.text();
    let errData: unknown;
    try { errData = JSON.parse(text); } catch { /* ignorar */ }
    throw new Error(typeof errData === 'object' && errData !== null && 'error' in errData
      ? String((errData as Record<string, unknown>).error)
      : `Erro ao ${errorLabel} (HTTP ${res.status}).`);
  }
  const data = await res.json();
  return parser((data as Record<string, unknown>).data);
}

export const discordSyncApi = {

  getDiscordSettings: async () =>
    parseDiscordSettings(await apiFetch<unknown>('/settings')),

  saveDiscordBotToken: async (body: { token: string }) =>
    parseDiscordBotTokenSettings(await apiFetch<unknown>('/settings/bot-token', { method: 'PUT', body: JSON.stringify(body) })),

  deleteDiscordBotToken: () =>
    apiFetch<void>('/settings/bot-token', { method: 'DELETE' }),

  discoverGuilds: async (botToken?: string) =>
    parseDiscordDiscoveredGuilds(await apiFetch<unknown>('/discovery/guilds', botToken ? { headers: { 'x-discord-bot-token': botToken } } : undefined)),

  discoverChannels: async (guildId: string, botToken?: string) =>
    parseDiscordDiscoveredChannels(await apiFetch<unknown>(`/discovery/guilds/${guildId}/channels`, botToken ? { headers: { 'x-discord-bot-token': botToken } } : undefined)),

  getSources: async () =>
    parseDiscordSources(await apiFetch<unknown>('/sources')),

  createSource: (body: { guild_id: string; channel_id: string; channel_name?: string; channel_type?: DiscordSourceChannelType; enabled?: boolean }) =>
    apiFetch<DiscordSource>('/sources', { method: 'POST', body: JSON.stringify(body) }),

  updateSource: (id: string, body: { channel_name?: string; enabled?: boolean; auto_sync_enabled?: boolean }) =>
    apiFetch<DiscordSource>(`/sources/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),

  deleteSource: (id: string) =>
    apiFetch<{ message: string }>(`/sources/${id}`, { method: 'DELETE' }),

  fetchMessages: (body: { source_id: string; limit?: number; before_message_id?: string } & DiscordFetchWindow) =>
    apiFetch<IngestResult>('/fetch', { method: 'POST', body: JSON.stringify(body) }),

  getMessages: async (params?: { source_id?: string; status?: DiscordImportMessageStatus; limit?: number; offset?: number } & DiscordFetchWindow, options?: { signal?: AbortSignal }) => {
    const qs = new URLSearchParams();
    if (params?.source_id) qs.set('source_id', params.source_id);
    if (params?.status) qs.set('status', params.status);
    if (params?.since) qs.set('since', params.since);
    if (params?.until) qs.set('until', params.until);
    if (params?.limit != null) qs.set('limit', String(params.limit));
    if (params?.offset != null) qs.set('offset', String(params.offset));
    return parseDiscordMessages(await apiFetch<unknown>(`/messages?${qs}`, { signal: options?.signal }));
  },

  updateMessage: async (id: string, body: { status: DiscordImportMessageStatus }) =>
    parseDiscordMessage(await apiFetch<unknown>(`/messages/${id}`, { method: 'PATCH', body: JSON.stringify(body) })),

  updateMessagesBatch: async (ids: string[], status: DiscordImportMessageStatus) =>
    parseBatchResult(await apiFetch<unknown>('/messages/batch', { method: 'PATCH', body: JSON.stringify({ ids, status }) })),

  // ── Mapeamentos de role/emoji (spec 099) ─────────────────────────────────
  // Servidores usam role como tag ("Sistema: <@&123>") e o export do Discord
  // não carrega o nome dela. O parser observa e propõe; aqui o admin confirma.
  listRoleMappings: async (params?: { guild_id?: string; escopo?: 'pendentes' | 'confirmados' | 'todos' }) => {
    const qs = new URLSearchParams();
    if (params?.guild_id) qs.set('guild_id', params.guild_id);
    if (params?.escopo) qs.set('escopo', params.escopo);
    return parseRoleMappings(await apiFetch<unknown>(`/role-mappings?${qs}`));
  },

  updateRoleMapping: async (
    id: string,
    body: {
      kind?: RoleMappingKind;
      target_system_id?: string | null;
      target_text?: string | null;
      confirmar?: boolean;
    },
  ) => parseRoleMapping(await apiFetch<unknown>(`/role-mappings/${id}`, { method: 'PATCH', body: JSON.stringify(body) })),

  /**
   * Sistemas do catálogo para o seletor do painel de mapeamentos.
   *
   * Sem isto a tela mandava o NOME do sistema em `target_text`, e o backend recusava com
   * 400 — a constraint da migration exige `target_system_id` para `kind='system'`, que é
   * exatamente o caso central da feature (`Sistema: <@&id>`). Achado do Codex (P1).
   *
   * `authenticatedFetch` direto porque `apiFetch` fixa o BASE do discord-sync, e o
   * catálogo vive em `/api/v1/systems`. Diferente de `useSystemsSearch`, aqui NÃO se
   * filtra por raiz: o admin pode querer vincular a role a uma edição específica
   * ("D&D 5.2"), não só ao sistema-pai.
   */
  searchSystems: async (query: string, signal?: AbortSignal): Promise<SystemOption[]> => {
    const params = new URLSearchParams({ search: query, limit: '20' });
    const res = await authenticatedFetch(`/api/v1/systems?${params.toString()}`, { signal });
    if (!res.ok) throw new Error('Falha ao buscar sistemas.');
    return parseSystemOptions(await res.json());
  },

  deleteRoleMapping: async (id: string) =>
    parseDeletedResult(await apiFetch<unknown>(`/role-mappings/${id}`, { method: 'DELETE' })),

  // Apaga DEFINITIVAMENTE. É a única forma de reimportar o mesmo JSON: o
  // importador não reabre mensagem que já conhece (guarda de `content_hash`).
  deleteMessagesBatch: async (ids: string[]) =>
    parseDeletedMessagesResult(
      await apiFetch<unknown>('/messages/batch', { method: 'DELETE', body: JSON.stringify({ ids }) }),
    ),

  parseMessage: (id: string) =>
    apiFetch<DiscordDraft>(`/messages/${id}/parse`, { method: 'POST' }),

  diagnoseMessageContent: (id: string) =>
    apiFetch<DiscordMessageContentDiagnostic>(`/messages/${id}/diagnose-content`, { method: 'POST' }),

  getDrafts: (params?: { status?: DiscordImportDraftStatus; limit?: number; offset?: number; origin?: 'discord' | 'inbox' | 'all' }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set('status', params.status);
    if (params?.limit != null) qs.set('limit', String(params.limit));
    if (params?.offset != null) qs.set('offset', String(params.offset));
    if (params?.origin) qs.set('origin', params.origin);
    return apiFetch<DiscordDraft[]>(`/drafts?${qs}`);
  },

  getDraft: (id: string) =>
    apiFetch<DiscordDraft>(`/drafts/${id}`),

  updateDraftsBatch: async (ids: string[], status: 'draft' | 'needs_review' | 'rejected') =>
    parseBatchResult(await apiFetch<unknown>('/drafts/batch', { method: 'PATCH', body: JSON.stringify({ ids, status }) })),

  // Apaga definitivamente todos os drafts descartados (status='rejected').
  purgeRejectedDrafts: async (origin: 'discord' | 'inbox' | 'all' = 'all') =>
    parseDeletedResult(await apiFetch<unknown>(`/drafts/rejected?origin=${origin}`, { method: 'DELETE' })),

  updateDraft: (id: string, body: { normalized_payload?: Record<string, unknown>; status?: DiscordImportDraftStatus; review_notes?: string }) =>
    apiFetch<DiscordDraft>(`/drafts/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),

  submitCorrection: async (id: string, body: { corrections: Record<string, unknown>; reason?: string; before?: Record<string, unknown>; confirmed_fields?: string[] }) =>
    parseCorrectionFeedback(await apiFetch<unknown>(`/drafts/${id}/correction`, { method: 'POST', body: JSON.stringify(body) })),

  retryLearningFeedback: async (id: string) =>
    parseRetryLearningFeedback(await apiFetch<unknown>(`/drafts/${id}/correction/retry-learning`, { method: 'POST' })),

  syncDraft: (id: string) =>
    apiFetch<{ tableId: string; created: boolean }>(`/drafts/${id}/sync`, { method: 'POST' }),

  reparseDraft: (id: string) =>
    apiFetch<DiscordDraft>(`/drafts/${id}/reparse`, { method: 'POST' }),

  // Fase 5 (spec 093/D5a): restaura um descartado reexecutando a normalização.
  restoreDraft: (id: string) =>
    apiFetch<DiscordDraft>(`/drafts/${id}/restore`, { method: 'POST' }),

  auditCompleteness: async (id: string) =>
    parseCompletenessAudit(await apiFetch<unknown>(`/drafts/${id}/audit-completeness`, { method: 'POST' })),

  // Botão pequeno por campo (pedido do mantenedor 2026-07-07), ao lado do
  // badge "Parser" — reaudita só o campo indicado via DeepSeek.
  auditField: async (id: string, field: string) =>
    parseCompletenessAudit(await apiFetch<unknown>(`/drafts/${id}/audit-field/${encodeURIComponent(field)}`, { method: 'POST' })),

  refreshDraftImage: (id: string) =>
    apiFetch<{ draftId: string; tableId: string | null; status: string; url: string | null; error: string | null }>(`/drafts/${id}/refresh-image`, { method: 'POST' }),

  listDuplicateCandidates: async (draftId: string) =>
    parseDuplicateCandidates(await apiFetch<unknown>(`/drafts/${draftId}/duplicates`)),

  listDraftDuplicateCounts: async () =>
    parseDraftDuplicateCounts(await apiFetch<unknown>('/drafts/duplicate-counts')),

  resolveDuplicateCandidate: async (candidateId: string, status: DuplicateCandidateDecision) =>
    parseDuplicateCandidate(await apiFetch<unknown>(`/duplicate-candidates/${candidateId}`, { method: 'PATCH', body: JSON.stringify({ status }) })),

  syncReady: () =>
    apiFetch<SyncReadyResult>('/sync-ready', { method: 'POST' }),

  reingestForce: (sourceId: string, body?: DiscordFetchWindow) =>
    apiFetch<IngestResult & { deleted: number }>(`/sources/${sourceId}/reingest-force`, { method: 'POST', body: JSON.stringify(body ?? {}) }),

  parseBatch: () =>
    apiFetch<{ processed: number; succeeded: number; discarded: number; ignored: number; failed: number }>('/messages/parse-batch', { method: 'POST' }),

  importJson: async (json: unknown, acceptPaidTables = true, requireExplicitContact = false) => {
    const body = json && typeof json === 'object' && !Array.isArray(json)
      ? { ...(json as Record<string, unknown>), autoParse: true, acceptPaidTables, requireExplicitContact }
      : { json, autoParse: true, acceptPaidTables, requireExplicitContact };
    const data = await apiFetch<unknown>('/import-json', { method: 'POST', body: JSON.stringify(body) });
    return parseImportResult(data);
  },

  previewJson: async (json: unknown) => {
    const data = await apiFetch<unknown>('/import-json/preview', { method: 'POST', body: JSON.stringify(json) });
    return parsePreviewResult(data);
  },

  getIntegrationMetrics: async () =>
    parseIntegrationMetrics(await apiFetch<unknown>('/metrics')),

  getAiAutomationConfig: async () =>
    parseAiAutomationConfig(await apiFetch<unknown>('/automation/config')),

  getLlmActivity: async () =>
    parseLlmActivity(await apiFetch<unknown>('/automation/llm-activity')),

  previewFile: async (file: File) =>
    fileApiFetch('/import-json/preview/file', file, parsePreviewResult, 'analisar arquivo'),

  importFile: async (file: File, acceptPaidTables = true, requireExplicitContact = false) =>
    fileApiFetch('/import-json/file', file, parseImportResult, 'importar arquivo', {
      autoParse: 'true',
      acceptPaidTables: String(acceptPaidTables),
      requireExplicitContact: String(requireExplicitContact),
    }),

  getImportRun: async (id: string) =>
    parseImportRun(await apiFetch<unknown>(`/import-json/runs/${encodeURIComponent(id)}`)),

  reparsePending: async (acceptPaidTables = true, requireExplicitContact = false) => {
    const data = await apiFetch<unknown>('/import-json/reparse', { method: 'POST', body: JSON.stringify({ acceptPaidTables, requireExplicitContact }) });
    return parseReparseResult(data);
  },
};
