import { db } from '../db/index.js';
import { triggerTableDuplicateScan } from '../services/duplicateScanTrigger.js';

// Análise assíncrona de uma rodada de import JSON. A rota responde 202 com o id;
// este módulo roda a análise depois, em fila em memória (UM run por vez).

export interface ImportRunProgress {
  done: number;
  total: number;
  discarded: number;
  ignored: number;
  errors: number;
}

export interface ImportParseResult {
  total: number;
  parsed: number;
  discarded: number;
  ignored: number;
  errors: number;
}

export type ImportParseFn = (onProgress: (progress: ImportRunProgress) => Promise<void>) => Promise<ImportParseResult>;

// Métricas T-G6 da rodada: mesmos significados do recordImportRun do caminho síncrono.
// A linha é única por import: quem registra é este runner, ao terminar (ou falhar).
export interface ImportRunMetrics {
  totalMessages: number;
  draftsCreated: number;
  draftsUpdated: number;
  messagesIgnored: number;
  messagesFailed: number;
}

// Texto bruto de erro do Postgres não entra em error_message (vai só para o console).
export const ANALYSIS_FAILED_MESSAGE = 'Falha na análise das mensagens.';
export const INTERRUPTED_RUN_MESSAGE = 'Interrompido por reinício do servidor; use Reanalisar pendentes.';

// sourceKind: origem da rodada ('discord_chat_exporter_json' no JSON; 'manual_paste' no texto colado). Coluna TEXT sem CHECK (migration_131).
export async function createImportRun(input: { parseTotal: number; userId?: string; sourceKind?: string }): Promise<string> {
  const row = await db.insertInto('discord_import_runs')
    .values({
      source_kind: input.sourceKind ?? 'discord_chat_exporter_json',
      status: 'running',
      parse_total: input.parseTotal,
      ended_at: null,
      error_message: null,
      created_by: input.userId ?? null,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

async function writeProgress(runId: string, progress: ImportRunProgress): Promise<void> {
  await db.updateTable('discord_import_runs')
    .set({
      parse_done: progress.done,
      parse_discarded: progress.discarded,
      parse_ignored: progress.ignored,
      parse_errors: progress.errors,
      updated_at: new Date(),
    })
    .where('id', '=', runId)
    .execute();
}

function metricFields(metrics: ImportRunMetrics) {
  return {
    total_messages: metrics.totalMessages,
    drafts_created: metrics.draftsCreated,
    drafts_updated: metrics.draftsUpdated,
    messages_ignored: metrics.messagesIgnored,
    messages_failed: metrics.messagesFailed,
    note: null,
  };
}

// CPU do mesas-db chegou a ~100% durante a análise de import (medido em 2026-12-09; o container não
// tem limite de CPU, host com 4 núcleos). Após cada mensagem a análise espera, para não monopolizar o banco.
export const IMPORT_PARSE_CPU_DUTY_DEFAULT = 0.5;
const MAX_PAUSE_MS = 5000;

export interface ImportPacing {
  duty: number;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

// Valor fora de 0,1–1 (ou não numérico) cai no default em vez de falhar o import.
export function parseCpuDuty(raw: string | undefined): number {
  const value = raw === undefined || raw.trim() === '' ? Number.NaN : Number(raw);
  return Number.isFinite(value) && value >= 0.1 && value <= 1 ? value : IMPORT_PARSE_CPU_DUTY_DEFAULT;
}

// Com duty d, a análise ocupa no máximo d do tempo: espera elapsed × (1/d − 1), teto de 5 s.
export function pauseAfterMessageMs(elapsedMs: number, duty: number): number {
  return Math.min(MAX_PAUSE_MS, Math.max(0, elapsedMs * (1 / duty - 1)));
}

const defaultSleep = (ms: number): Promise<void> => (ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve());

// Status terminal: 3 tentativas com backoff; no fim só loga. Não relança e não reexecuta a análise.
export const TERMINAL_WRITE_ATTEMPTS = 3;
const TERMINAL_WRITE_BACKOFF_MS = 500;

async function writeTerminalWithRetry(label: string, write: () => Promise<unknown>, pacing: ImportPacing): Promise<void> {
  for (let attempt = 1; attempt <= TERMINAL_WRITE_ATTEMPTS; attempt++) {
    try {
      await write();
      return;
    } catch (err) {
      console.error(`[importRun] status ${label} não gravado (tentativa ${attempt})`, err instanceof Error ? err.message : 'unknown error');
      if (attempt < TERMINAL_WRITE_ATTEMPTS) await pacing.sleep(TERMINAL_WRITE_BACKOFF_MS * attempt);
    }
  }
}

async function executeRun(runId: string, parse: ImportParseFn, metrics: ImportRunMetrics, pacing: ImportPacing): Promise<void> {
  let result: ImportParseResult;
  try {
    // `mark` marca o fim do último callback: o tempo entre marcas é o trabalho de uma mensagem (sem escrita de progresso nem a espera).
    let mark = pacing.now();
    result = await parse(async (progress) => {
      const elapsedMs = pacing.now() - mark;
      // Progresso é best-effort: falha de escrita não derruba a análise.
      try {
        await writeProgress(runId, progress);
      } catch (err) {
        console.error('[importRun] progresso não gravado', err instanceof Error ? err.message : 'unknown error');
      }
      // Última mensagem não espera: o run termina já.
      if (progress.done < progress.total) await pacing.sleep(pauseAfterMessageMs(elapsedMs, pacing.duty));
      mark = pacing.now();
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'unknown error';
    console.error('[importRun] análise falhou', message);
    await writeTerminalWithRetry('failed', () => db.updateTable('discord_import_runs')
      .set({
        status: 'failed',
        ended_at: new Date(),
        updated_at: new Date(),
        ...metricFields(metrics),
        error_message: ANALYSIS_FAILED_MESSAGE,
      })
      .where('id', '=', runId)
      .execute(), pacing);
    return;
  }
  // Scan antes do 'done': o polling só vê 'done' com a lista de duplicatas já atualizada.
  // Descarte também conta (rascunho existente sai do conjunto do scan), igual ao import síncrono.
  // triggerTableDuplicateScan não lança: runScanUntilIdle já tem onRejected que só loga (duplicateScanTrigger.ts:17-23).
  if (result.parsed + result.discarded > 0) await triggerTableDuplicateScan('json-import');
  await writeTerminalWithRetry('done', () => db.updateTable('discord_import_runs')
    .set({
      status: 'done',
      ended_at: new Date(),
      updated_at: new Date(),
      ...metricFields(metrics),
      parse_done: result.total,
      parse_discarded: result.discarded,
      parse_ignored: result.ignored,
      parse_errors: result.errors,
    })
    .where('id', '=', runId)
    .execute(), pacing);
}

// Fila encadeada: cada run começa só quando o anterior termina. `executeRun` nunca rejeita,
// então a cadeia nunca quebra.
let queue: Promise<void> = Promise.resolve();

// `pacing` é injetável (testes); o duty vem de IMPORT_PARSE_CPU_DUTY, lido a cada rodada.
export function scheduleImportRun(
  runId: string,
  parse: ImportParseFn,
  metrics: ImportRunMetrics,
  pacing: Partial<ImportPacing> = {},
): Promise<void> {
  const full: ImportPacing = {
    duty: parseCpuDuty(process.env.IMPORT_PARSE_CPU_DUTY),
    now: Date.now,
    sleep: defaultSleep,
    ...pacing,
  };
  queue = queue.then(() => executeRun(runId, parse, metrics, full));
  return queue;
}

// Boot: run `running` criado antes de `before` (instante do boot) ficou órfão quando o processo caiu; marca como failed.
// Run criado depois do boot é deste processo e segue normal.
export async function failInterruptedImportRuns(before: Date): Promise<number> {
  const result = await db.updateTable('discord_import_runs')
    .set({
      status: 'failed',
      ended_at: new Date(),
      updated_at: new Date(),
      error_message: INTERRUPTED_RUN_MESSAGE,
    })
    .where('status', '=', 'running')
    .where('started_at', '<', before)
    .executeTakeFirst();
  return Number(result.numUpdatedRows);
}
