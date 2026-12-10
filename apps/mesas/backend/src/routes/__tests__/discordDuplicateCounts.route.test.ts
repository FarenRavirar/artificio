import express from 'express';
import request from 'supertest';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import adminDiscordSyncRoutes from '../adminDiscordSync.js';
import { db } from '../../db/index.js';
import { scanTableDuplicateCandidates } from '../../services/tableDuplicateDetection.js';
import { syncDiscordDraftToTable } from '../../discord/index.js';

vi.mock('../../services/tableDuplicateDetection.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  scanTableDuplicateCandidates: vi.fn(),
}));

vi.mock('../../discord/index.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  syncDiscordDraftToTable: vi.fn(),
}));

vi.mock('../../services/tableDuplicateScanLock.js', () => ({
  lockTableDuplicateScan: vi.fn(async () => undefined),
}));

// Chain de Kysely fake: métodos devolvem o próprio builder; execute* devolvem `result` / `first`.
function chain(result: unknown, first?: unknown) {
  const builder: Record<string, unknown> = {};
  for (const method of ['selectFrom', 'selectAll', 'innerJoin', 'leftJoin', 'select', 'set', 'where', 'groupBy', 'orderBy', 'limit', 'forUpdate']) {
    builder[method] = vi.fn(() => builder);
  }
  builder.execute = vi.fn(async () => result);
  builder.executeTakeFirst = vi.fn(async () => first);
  return builder;
}

vi.mock('../../db/index.js', () => ({
  db: { selectFrom: vi.fn(), updateTable: vi.fn(), insertInto: vi.fn(), transaction: vi.fn() },
}));

vi.mock('../../middleware/auth.js', () => ({
  authMiddleware: (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
  requireAdmin: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.user = { userId: 'admin-test', role: 'admin', name: 'Admin Teste' };
    next();
  },
}));

const app = express();
app.use(express.json());
app.use('/api/v1/admin/discord', adminDiscordSyncRoutes);

describe('GET /api/v1/admin/discord/drafts/duplicate-counts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('chega ao handler de contagem e não ao GET /drafts/:id', async () => {
    vi.mocked(db.selectFrom).mockReturnValue(chain([{ draft_id: 'draft-1', count: '2' }]) as never);

    const res = await request(app).get('/api/v1/admin/discord/drafts/duplicate-counts');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ data: [{ draft_id: 'draft-1', count: 2 }] });
  });
});

describe('PATCH /api/v1/admin/discord/duplicate-candidates/:id', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('candidato que sumiu entre leitura e update (linha travada não existe mais) responde 409 e não grava nada', async () => {
    const candidate = { id: 'c1', parse_case_id: 'p1', candidate_case_id: 'p2', status: 'candidate' };
    vi.mocked(db.selectFrom).mockReturnValue(chain(undefined, candidate) as never);
    const trx = {
      // Linha travada (status='candidate') não encontrada: o candidato já foi decidido ou reescrito pelo scan.
      selectFrom: vi.fn(() => chain(undefined, undefined)),
      updateTable: vi.fn(() => chain(undefined, { numUpdatedRows: BigInt(0) })),
      insertInto: vi.fn(() => chain(undefined)),
    };
    vi.mocked(db.transaction).mockReturnValue({ execute: (fn: (t: unknown) => Promise<unknown>) => fn(trx) } as never);

    const res = await request(app)
      .patch('/api/v1/admin/discord/duplicate-candidates/c1')
      .send({ status: 'rejected_duplicate' });

    expect(res.status).toBe(409);
    expect(trx.selectFrom).toHaveBeenCalledWith('discord_duplicate_candidates');
    expect(trx.updateTable).not.toHaveBeenCalled();
    expect(trx.insertInto).not.toHaveBeenCalled();
  });
});

describe('POST /api/v1/admin/discord/drafts/:id/sync: resposta só sai depois do scan de duplicatas', () => {
  it('o scan termina antes do res.json, então quem recebe a resposta já vê o par', async () => {
    vi.mocked(scanTableDuplicateCandidates).mockClear();
    let releaseScan!: () => void;
    const scanGate = new Promise<void>((resolve) => { releaseScan = resolve; });
    let markScanStarted!: () => void;
    const scanStarted = new Promise<void>((resolve) => { markScanStarted = resolve; });
    let scanDone = false;
    vi.mocked(scanTableDuplicateCandidates).mockImplementation(async () => {
      markScanStarted();
      await scanGate;
      scanDone = true;
      return { tablePairs: 1, draftPairs: 0 };
    });
    vi.mocked(syncDiscordDraftToTable).mockResolvedValue({ status: 'synced' } as never);
    vi.mocked(db.selectFrom).mockReturnValue(chain(undefined, { id: 'd1', discord_message_id: 'm1' }) as never);

    let responded = false;
    const pending = request(app).post('/api/v1/admin/discord/drafts/d1/sync').then((res) => {
      responded = true;
      return res;
    });
    try {
      await scanStarted;
      expect(scanTableDuplicateCandidates).toHaveBeenCalledTimes(1);
      expect(responded).toBe(false);
    } finally {
      releaseScan();
    }

    const res = await pending;
    expect(res.status).toBe(200);
    expect(scanDone).toBe(true);
  });
});
