import type {
  InboxDraft,
  InboxDraftSummary,
  InboxDraftStatus,
  InboxImportStart,
  InboxPreviewResult,
  InboxCorrectionResult,
  InboxSyncResult,
  InboxMetrics,
} from '../types';
import { z } from 'zod';
import { authenticatedFetch } from '../../../services/apiClient';

const BASE = '/api/v1/admin/import';

async function apiFetch<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await authenticatedFetch(`${BASE}${path}`, options || {});
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let data: unknown;
  try {
    data = JSON.parse(text) as unknown;
  } catch {
    throw new Error(`Resposta inesperada do servidor (HTTP ${res.status}).`);
  }
  if (!res.ok) throw new Error(typeof data === 'object' && data !== null && 'error' in data ? String((data as Record<string, unknown>).error) : `HTTP ${res.status}`);
  return (data as Record<string, unknown>).data as T;
}

const inboxImportStartSchema = z.object({
  segments_found: z.number(),
  run: z.object({ id: z.string(), status: z.literal('running') }),
});

const inboxPreviewResultSchema = z.object({
  segments_found: z.number(),
  rows: z.array(z.object({
    hash: z.string(),
    title: z.string().nullable(),
    system: z.string().nullable(),
    gm: z.string().nullable(),
    situacao: z.enum(['importavel', 'ja_importado', 'recusado']),
    motivo: z.string().nullable(),
  })),
});

const inboxDraftSummarySchema = z.object({
  id: z.string(),
  source_type: z.string(),
  raw_text: z.string(),
  status: z.enum(['draft', 'ready', 'needs_review', 'synced', 'rejected']),
  confidence: z.coerce.number().nullable(),
  title: z.string().nullable(),
  created_at: z.string(),
});

const inboxDraftSchema = z.object({
  id: z.string(),
  discord_message_id: z.string().nullable(),
  import_message_id: z.string().nullable(),
  table_id: z.string().nullable(),
  parsed_payload: z.unknown(),
  normalized_payload: z.unknown(),
  confidence: z.coerce.number().nullable(),
  status: z.enum(['draft', 'ready', 'needs_review', 'synced', 'rejected']),
  review_notes: z.string().nullable(),
  image_upload_status: z.string().nullable(),
  image_upload_attempts: z.number(),
  image_upload_last_error: z.string().nullable(),
  image_upload_last_at: z.string().nullable(),
  raw_text: z.string().optional(),
  created_at: z.string(),
  updated_at: z.string(),
});

const inboxLearningFeedbackSchema = z.object({
  correction_id: z.string(),
  status: z.enum(['pending', 'processing', 'completed', 'failed']),
  attempts: z.number(),
  error: z.string().nullable(),
});

const inboxCorrectionResultSchema = z.object({
  draft_id: z.string(),
  fields_corrected: z.number(),
  diff: z.record(z.string(), z.object({
    before: z.unknown(),
    after: z.unknown(),
  })),
  learning: inboxLearningFeedbackSchema,
});

const inboxRetryLearningFeedbackSchema = z.object({
  results: z.array(inboxLearningFeedbackSchema),
});

const inboxSyncResultSchema = z.object({
  tableId: z.string(),
  created: z.boolean(),
});

const inboxMetricsSchema = z.object({
  total_corrections: z.number(),
  most_corrected_fields: z.array(z.object({
    field: z.string(),
    count: z.number(),
  })),
});

function parseInboxImportStart(value: unknown): InboxImportStart {
  const parsed = inboxImportStartSchema.safeParse(value);
  if (!parsed.success) throw new Error('Resposta de importação em formato inesperado.');
  return parsed.data;
}

function parseInboxDraftSummaries(value: unknown): InboxDraftSummary[] {
  const parsed = z.array(inboxDraftSummarySchema).safeParse(value);
  if (!parsed.success) throw new Error('Lista de drafts em formato inesperado.');
  return parsed.data;
}

function parseInboxDraft(value: unknown): InboxDraft {
  const parsed = inboxDraftSchema.safeParse(value);
  if (!parsed.success) throw new Error('Draft em formato inesperado.');
  return parsed.data;
}

function parseInboxCorrectionResult(value: unknown): InboxCorrectionResult {
  const parsed = inboxCorrectionResultSchema.safeParse(value);
  if (!parsed.success) throw new Error('Resultado de correção em formato inesperado.');
  return parsed.data;
}

function parseInboxRetryLearningFeedback(value: unknown): { results: InboxCorrectionResult['learning'][] } {
  const parsed = inboxRetryLearningFeedbackSchema.safeParse(value);
  if (!parsed.success) throw new Error('Resultado de retry do aprendizado em formato inesperado.');
  return parsed.data;
}

function parseInboxSyncResult(value: unknown): InboxSyncResult {
  const parsed = inboxSyncResultSchema.safeParse(value);
  if (!parsed.success) throw new Error('Resultado de sincronização em formato inesperado.');
  return parsed.data;
}

function parseInboxMetrics(value: unknown): InboxMetrics {
  const parsed = inboxMetricsSchema.safeParse(value);
  if (!parsed.success) throw new Error('Métricas em formato inesperado.');
  return parsed.data;
}

export const inboxApi = {
  /** Prévia sem gravar nada (spec 108 R4). */
  previewText: async (
    text: string,
    titleHint: string | undefined,
    options: { acceptPaidTables?: boolean; requireExplicitContact?: boolean } = {},
  ): Promise<InboxPreviewResult> => {
    const parsed = inboxPreviewResultSchema.safeParse(await apiFetch<unknown>('/import-text/preview', {
      method: 'POST',
      body: JSON.stringify({ text, title_hint: titleHint, ...options }),
    }));
    if (!parsed.success) throw new Error('Prévia em formato inesperado.');
    return parsed.data;
  },

  /** Grava só os blocos marcados (hashes da prévia). 202: acompanhar a rodada em GET /import-json/runs/:id. */
  importText: async (
    text: string,
    titleHint: string | undefined,
    options: { acceptPaidTables?: boolean; requireExplicitContact?: boolean; selectedHashes: string[] },
  ): Promise<InboxImportStart> => {
    const { selectedHashes, ...flags } = options;
    return parseInboxImportStart(await apiFetch<unknown>('/import-text', {
      method: 'POST',
      body: JSON.stringify({ text, title_hint: titleHint, ...flags, selected_hashes: selectedHashes }),
    }));
  },

  listDrafts: async (params?: { status?: InboxDraftStatus; limit?: number; offset?: number; origin?: string }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set('status', params.status);
    if (params?.limit != null) qs.set('limit', String(params.limit));
    if (params?.offset != null) qs.set('offset', String(params.offset));
    if (params?.origin) qs.set('origin', params.origin);
    const qsStr = qs.toString();
    const url = qsStr ? `/drafts?${qsStr}` : '/drafts';
    return parseInboxDraftSummaries(await apiFetch<unknown>(url));
  },

  getDraft: async (id: string): Promise<InboxDraft> =>
    parseInboxDraft(await apiFetch<unknown>(`/drafts/${id}`)),

  updateDraft: async (id: string, body: { normalized_payload?: Record<string, unknown>; status?: InboxDraftStatus; review_notes?: string }): Promise<InboxDraft> =>
    parseInboxDraft(await apiFetch<unknown>(`/drafts/${id}`, { method: 'PATCH', body: JSON.stringify(body) })),

  reparseDraft: async (id: string): Promise<InboxDraft> =>
    parseInboxDraft(await apiFetch<unknown>(`/drafts/${id}/reparse`, { method: 'POST' })),

  // Fase 5 (spec 093/D5a): restaura um descartado reexecutando a normalização.
  restoreDraft: async (id: string): Promise<InboxDraft> =>
    parseInboxDraft(await apiFetch<unknown>(`/drafts/${id}/restore`, { method: 'POST' })),

  registerCorrection: async (id: string, corrections: Record<string, unknown>, reason?: string, options?: { before?: Record<string, unknown>; confirmed_fields?: string[] }): Promise<InboxCorrectionResult> =>
    parseInboxCorrectionResult(await apiFetch<unknown>(`/drafts/${id}/correction`, {
      method: 'POST',
      body: JSON.stringify({ corrections, reason, before: options?.before, confirmed_fields: options?.confirmed_fields }),
    })),

  retryLearningFeedback: async (id: string): Promise<{ results: InboxCorrectionResult['learning'][] }> =>
    parseInboxRetryLearningFeedback(await apiFetch<unknown>(`/drafts/${id}/correction/retry-learning`, { method: 'POST' })),

  syncDraft: async (id: string): Promise<InboxSyncResult> =>
    parseInboxSyncResult(await apiFetch<unknown>(`/drafts/${id}/sync`, { method: 'POST' })),

  getMetrics: async (): Promise<InboxMetrics> =>
    parseInboxMetrics(await apiFetch<unknown>('/metrics')),
};
