import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Mock } from 'vitest';
import { db } from '../db/index.js';
import { triggerTableDuplicateScan } from '../services/duplicateScanTrigger.js';
import {
  createImportRun,
  scheduleImportRun,
  failInterruptedImportRuns,
  parseCpuDuty,
  pauseAfterMessageMs,
  ANALYSIS_FAILED_MESSAGE,
  INTERRUPTED_RUN_MESSAGE,
  type ImportParseResult,
  type ImportRunMetrics,
  type ImportRunProgress,
} from './importRunRunner.js';

vi.mock('../db/index.js', () => ({
  db: {
    insertInto: vi.fn(),
    updateTable: vi.fn(),
  },
}));

vi.mock('../services/duplicateScanTrigger', () => ({
  triggerTableDuplicateScan: vi.fn(async () => undefined),
}));

const mockDb = db as unknown as { insertInto: Mock; updateTable: Mock };

const ZERO: ImportParseResult = { total: 0, parsed: 0, discarded: 0, ignored: 0, errors: 0 };
const METRICS: ImportRunMetrics = {
  totalMessages: 2,
  draftsCreated: 5,
  draftsUpdated: 1,
  messagesIgnored: 3,
  messagesFailed: 0,
};

// Registros de SET/INSERT para asserção; execute/executeTakeFirst são controláveis por teste.
const sets: Record<string, unknown>[] = [];
const inserted: Record<string, unknown>[] = [];
const wheres: unknown[][] = [];
const execute = vi.fn();
const executeTakeFirst = vi.fn();

type UpdateChain = { set: Mock; where: Mock; execute: Mock; executeTakeFirst: Mock };

function updateChain(): UpdateChain {
  const chain: UpdateChain = {
    set: vi.fn((values: Record<string, unknown>) => {
      sets.push(values);
      return chain;
    }),
    where: vi.fn((...args: unknown[]) => {
      wheres.push(args);
      return chain;
    }),
    execute,
    executeTakeFirst,
  };
  return chain;
}

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('importRunRunner', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sets.length = 0;
    inserted.length = 0;
    wheres.length = 0;
    execute.mockResolvedValue(undefined);
    executeTakeFirst.mockResolvedValue({ numUpdatedRows: BigInt(0) });
    mockDb.updateTable.mockImplementation(() => updateChain());
    mockDb.insertInto.mockImplementation(() => ({
      values: vi.fn((values: Record<string, unknown>) => {
        inserted.push(values);
        return {
          returning: () => ({
            executeTakeFirstOrThrow: vi.fn().mockResolvedValue({ id: 'run-1' }),
          }),
        };
      }),
    }));
  });

  describe('createImportRun', () => {
    it('cria a linha com status running e parse_total, e devolve o id', async () => {
      const id = await createImportRun({ parseTotal: 1200, userId: 'user-1' });

      expect(id).toBe('run-1');
      expect(inserted[0]).toMatchObject({
        status: 'running',
        parse_total: 1200,
        created_by: 'user-1',
        source_kind: 'discord_chat_exporter_json',
      });
    });

    it('propaga erro do insert (quem chama responde 500)', async () => {
      mockDb.insertInto.mockImplementationOnce(() => ({
        values: () => ({
          returning: () => ({
            executeTakeFirstOrThrow: vi.fn().mockRejectedValue(new Error('db caiu')),
          }),
        }),
      }));

      await expect(createImportRun({ parseTotal: 1 })).rejects.toThrow('db caiu');
    });
  });

  describe('scheduleImportRun', () => {
    it('grava progresso, marca done com totais e métricas do import, e dispara o scan de duplicatas', async () => {
      const parse = vi.fn(async (onProgress: (p: ImportRunProgress) => Promise<void>) => {
        await onProgress({ done: 1, total: 2, discarded: 0, ignored: 0, errors: 0 });
        return { total: 2, parsed: 1, discarded: 1, ignored: 0, errors: 0 };
      });

      await scheduleImportRun('run-1', parse, METRICS);

      expect(sets[0]).toMatchObject({ parse_done: 1, parse_discarded: 0 });
      expect(sets[1]).toMatchObject({
        status: 'done',
        parse_done: 2,
        parse_discarded: 1,
        total_messages: 2,
        drafts_created: 5,
        drafts_updated: 1,
        messages_ignored: 3,
        messages_failed: 0,
        note: null,
      });
      expect(sets[1].ended_at).toBeInstanceOf(Date);
      expect(triggerTableDuplicateScan).toHaveBeenCalledWith('json-import');
    });

    it('uma rodada deixa uma única linha: insere uma vez e a análise só atualiza essa linha', async () => {
      const runId = await createImportRun({ parseTotal: 0 });
      await scheduleImportRun(runId, async () => ZERO, METRICS);

      expect(mockDb.insertInto).toHaveBeenCalledTimes(1);
      expect(sets.at(-1)).toMatchObject({ status: 'done', drafts_created: 5, total_messages: 2 });
    });

    it('não dispara o scan quando nada foi criado nem descartado', async () => {
      await scheduleImportRun('run-1', async () => ZERO, METRICS);

      expect(sets.at(-1)).toMatchObject({ status: 'done' });
      expect(triggerTableDuplicateScan).not.toHaveBeenCalled();
    });

    it('o scan de duplicatas roda antes do status done (polling só vê done com o scan commitado)', async () => {
      let statusesAtScan: unknown[] = [];
      vi.mocked(triggerTableDuplicateScan).mockImplementationOnce(async () => {
        statusesAtScan = sets.map((s) => s.status);
      });

      await scheduleImportRun('run-1', async () => ({ total: 1, parsed: 1, discarded: 0, ignored: 0, errors: 0 }), METRICS);

      expect(statusesAtScan).not.toContain('done');
      expect(sets.at(-1)).toMatchObject({ status: 'done' });
    });

    it('falha ao gravar done e depois sucesso: tenta de novo com backoff, sem reexecutar a análise', async () => {
      execute.mockRejectedValueOnce(new Error('db oscilou'));
      const sleeps: number[] = [];
      const parse = vi.fn(async () => ZERO);

      await expect(scheduleImportRun('run-1', parse, METRICS, { sleep: async (ms) => { sleeps.push(ms); } })).resolves.toBeUndefined();

      expect(sets.filter((s) => s.status === 'done')).toHaveLength(2);
      expect(sleeps).toEqual([500]);
      expect(parse).toHaveBeenCalledTimes(1);
    });

    it('falha em todas as 3 tentativas de done: só loga, não lança e não grava failed', async () => {
      execute.mockRejectedValue(new Error('db caiu'));
      const sleeps: number[] = [];
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

      try {
        await expect(scheduleImportRun('run-1', async () => ZERO, METRICS, { sleep: async (ms) => { sleeps.push(ms); } })).resolves.toBeUndefined();
      } finally {
        errorSpy.mockRestore();
        execute.mockResolvedValue(undefined);
      }

      expect(sets.filter((s) => s.status === 'done')).toHaveLength(3);
      expect(sets.some((s) => s.status === 'failed')).toBe(false);
      expect(sleeps).toEqual([500, 1000]);
    });

    it('falha de escrita de progresso não derruba a análise', async () => {
      execute.mockRejectedValueOnce(new Error('escrita de progresso falhou'));
      const parse = vi.fn(async (onProgress: (p: ImportRunProgress) => Promise<void>) => {
        await onProgress({ done: 1, total: 1, discarded: 0, ignored: 0, errors: 0 });
        return { total: 1, parsed: 1, discarded: 0, ignored: 0, errors: 0 };
      });

      await expect(scheduleImportRun('run-1', parse, METRICS)).resolves.toBeUndefined();

      expect(sets.at(-1)).toMatchObject({ status: 'done', drafts_created: 5 });
    });

    it('em erro grava failed com mensagem fixa, mantém as métricas e não lança', async () => {
      const rawError = 'x'.repeat(500);
      const parse = vi.fn(async () => {
        throw new Error(rawError);
      });

      await expect(scheduleImportRun('run-1', parse, METRICS)).resolves.toBeUndefined();

      const failed = sets.at(-1) as Record<string, unknown>;
      expect(failed).toMatchObject({
        status: 'failed',
        error_message: ANALYSIS_FAILED_MESSAGE,
        total_messages: 2,
        drafts_created: 5,
      });
      expect(ANALYSIS_FAILED_MESSAGE).toBe('Falha na análise das mensagens.');
      expect(String(failed.error_message)).not.toContain(rawError);
      expect(triggerTableDuplicateScan).not.toHaveBeenCalled();
    });

    it('runs em fila: o segundo só começa depois que o primeiro termina', async () => {
      let release: () => void = () => undefined;
      const first = vi.fn(() => new Promise<ImportParseResult>((resolve) => {
        release = () => resolve(ZERO);
      }));
      const second = vi.fn(async () => ZERO);

      const p1 = scheduleImportRun('run-a', first, METRICS);
      const p2 = scheduleImportRun('run-b', second, METRICS);
      await flush();

      expect(first).toHaveBeenCalledTimes(1);
      expect(second).not.toHaveBeenCalled();

      release();
      await Promise.all([p1, p2]);
      expect(second).toHaveBeenCalledTimes(1);
    });
  });

  describe('ritmo da análise (IMPORT_PARSE_CPU_DUTY)', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    // Relógio manual: cada mensagem "gasta" stepMs de trabalho; sleep é gravado e não avança o relógio.
    function fakeClock(stepMs: number) {
      let t = 0;
      const sleeps: number[] = [];
      return {
        now: () => t,
        sleep: async (ms: number) => {
          sleeps.push(ms);
        },
        sleeps,
        parseWith: (messages: number) => async (onProgress: (p: ImportRunProgress) => Promise<void>) => {
          for (let i = 1; i <= messages; i++) {
            t += stepMs;
            await onProgress({ done: i, total: messages, discarded: 0, ignored: 0, errors: 0 });
          }
          return { total: messages, parsed: messages, discarded: 0, ignored: 0, errors: 0 };
        },
      };
    }

    it('espera elapsed × (1/duty − 1) após cada mensagem, sem esperar depois da última', async () => {
      const clock = fakeClock(100);
      await scheduleImportRun('run-1', clock.parseWith(3), METRICS, { duty: 0.5, now: clock.now, sleep: clock.sleep });

      expect(clock.sleeps).toEqual([100, 100]);
      expect(sets.at(-1)).toMatchObject({ status: 'done' });
    });

    it('duty 0,25 espera três vezes o trabalho da mensagem', async () => {
      const clock = fakeClock(100);
      await scheduleImportRun('run-1', clock.parseWith(3), METRICS, { duty: 0.25, now: clock.now, sleep: clock.sleep });

      expect(clock.sleeps).toEqual([300, 300]);
    });

    it('duty 1 não espera (espera zero)', async () => {
      const clock = fakeClock(100);
      await scheduleImportRun('run-1', clock.parseWith(3), METRICS, { duty: 1, now: clock.now, sleep: clock.sleep });

      expect(clock.sleeps).toEqual([0, 0]);
    });

    it('teto de 5 s por mensagem', async () => {
      const clock = fakeClock(60_000);
      await scheduleImportRun('run-1', clock.parseWith(3), METRICS, { duty: 0.5, now: clock.now, sleep: clock.sleep });

      expect(clock.sleeps).toEqual([5000, 5000]);
    });

    it('uma única mensagem não espera', async () => {
      const clock = fakeClock(100);
      await scheduleImportRun('run-1', clock.parseWith(1), METRICS, { duty: 0.5, now: clock.now, sleep: clock.sleep });

      expect(clock.sleeps).toEqual([]);
    });

    it.each([
      ['0.25', 300],
      ['0.1', 900],
      [' 0.25 ', 300],
    ])('IMPORT_PARSE_CPU_DUTY=%j é aceito e gera pausa de %d ms', async (raw, expectedPause) => {
      vi.stubEnv('IMPORT_PARSE_CPU_DUTY', raw);
      const clock = fakeClock(100);
      await scheduleImportRun('run-1', clock.parseWith(2), METRICS, { now: clock.now, sleep: clock.sleep });

      expect(clock.sleeps).toEqual([expectedPause]);
    });

    it.each(['abc', '0.05', '1.5', '0', '', '   '])('IMPORT_PARSE_CPU_DUTY=%j inválido cai no default 0,5 sem lançar', async (raw) => {
      vi.stubEnv('IMPORT_PARSE_CPU_DUTY', raw);
      const clock = fakeClock(100);
      await expect(scheduleImportRun('run-1', clock.parseWith(2), METRICS, { now: clock.now, sleep: clock.sleep })).resolves.toBeUndefined();

      expect(clock.sleeps).toEqual([100]);
      expect(sets.at(-1)).toMatchObject({ status: 'done' });
    });

    it('sem variável de ambiente usa o default 0,5', async () => {
      const original = process.env.IMPORT_PARSE_CPU_DUTY;
      delete process.env.IMPORT_PARSE_CPU_DUTY;
      try {
        const clock = fakeClock(100);
        await scheduleImportRun('run-1', clock.parseWith(2), METRICS, { now: clock.now, sleep: clock.sleep });

        expect(clock.sleeps).toEqual([100]);
      } finally {
        if (original !== undefined) process.env.IMPORT_PARSE_CPU_DUTY = original;
      }
    });
  });

  describe('parseCpuDuty e pauseAfterMessageMs', () => {
    it.each([
      [undefined, 0.5],
      ['', 0.5],
      ['abc', 0.5],
      ['0.05', 0.5],
      ['1.5', 0.5],
      ['0.1', 0.1],
      ['1', 1],
      [' 0.25 ', 0.25],
    ])('parseCpuDuty(%j) = %d', (raw, expected) => {
      expect(parseCpuDuty(raw)).toBe(expected);
    });

    it.each([
      [100, 0.5, 100],
      [100, 1, 0],
      [100, 0.25, 300],
      [0, 0.5, 0],
      [60_000, 0.5, 5000],
    ])('pauseAfterMessageMs(%d, %d) = %d', (elapsed, duty, expected) => {
      expect(pauseAfterMessageMs(elapsed, duty)).toBe(expected);
    });
  });

  describe('failInterruptedImportRuns', () => {
    it('marca running como failed com a mensagem de reinício e devolve a contagem', async () => {
      executeTakeFirst.mockResolvedValueOnce({ numUpdatedRows: BigInt(2) });
      const bootedAt = new Date('2026-12-09T12:00:00Z');

      await expect(failInterruptedImportRuns(bootedAt)).resolves.toBe(2);

      expect(sets[0]).toMatchObject({
        status: 'failed',
        error_message: INTERRUPTED_RUN_MESSAGE,
      });
    });

    it('só marca runs com started_at anterior ao corte do boot (run criado depois segue normal)', async () => {
      const bootedAt = new Date('2026-12-09T12:00:00Z');

      await failInterruptedImportRuns(bootedAt);

      expect(wheres).toContainEqual(['status', '=', 'running']);
      expect(wheres).toContainEqual(['started_at', '<', bootedAt]);
    });

    it('propaga erro do UPDATE (o boot só loga)', async () => {
      executeTakeFirst.mockRejectedValueOnce(new Error('db caiu'));

      await expect(failInterruptedImportRuns(new Date())).rejects.toThrow('db caiu');
    });
  });
});
