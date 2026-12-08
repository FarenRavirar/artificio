import express from 'express';
import request from 'supertest';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import adminTablesRoutes from '../adminTables.js';
import { db } from '../../db/index.js';
import { syncDiscordDraftToTable } from '../../discord/syncDiscordDraftToTable.js';
import { syncImportDraftToTable } from '../../inbox/syncImportDraftToTable.js';

// Chain fake de Kysely: métodos devolvem o próprio builder; execute* devolvem os valores dados.
function chain(first?: unknown, rows: unknown = []) {
  const builder: Record<string, unknown> = {};
  for (const method of ['selectAll', 'select', 'innerJoin', 'where', 'set', 'returningAll', 'values', 'onConflict', 'orderBy', 'limit']) {
    builder[method] = vi.fn(() => builder);
  }
  builder.execute = vi.fn(async () => rows);
  builder.executeTakeFirst = vi.fn(async () => first);
  return builder;
}

vi.mock('../../db/index.js', () => ({
  db: { selectFrom: vi.fn(), updateTable: vi.fn(), insertInto: vi.fn(), transaction: vi.fn() },
}));

vi.mock('../../middleware/auth.js', () => ({
  authMiddleware: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.user = { userId: 'admin-test', role: 'admin', name: 'Admin Teste' };
    next();
  },
  requireAdmin: (req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
}));

vi.mock('../../discord/syncDiscordDraftToTable.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  syncDiscordDraftToTable: vi.fn(),
}));

vi.mock('../../inbox/syncImportDraftToTable.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  syncImportDraftToTable: vi.fn(),
}));

const app = express();
app.use(express.json());
app.use('/api/v1/admin', adminTablesRoutes);

const reimportCandidate = {
  id: 'cand-1',
  status: 'candidate',
  table_id: 'table-archived',
  candidate_table_id: null,
  candidate_parse_case_id: 'case-1',
  score: 1,
  signals_json: { kind: 'reimport_archived', draft_id: 'draft-1' },
};

// Trx usada pela transação do PATCH: UPDATE do candidato (returningAll) e INSERT do feedback.
function setupTransaction(updatedRow: unknown) {
  const trx = {
    updateTable: vi.fn(() => chain(updatedRow)),
    insertInto: vi.fn(() => chain()),
  };
  vi.mocked(db.transaction).mockReturnValue({ execute: (fn: (t: unknown) => Promise<unknown>) => fn(trx) } as never);
  return trx;
}

function mockCandidateAndDraft(draft: { draft_id: string; discord_message_id: string | null }) {
  vi.mocked(db.selectFrom)
    .mockReturnValueOnce(chain(reimportCandidate) as never)   // table_duplicate_candidates
    .mockReturnValueOnce(chain(draft) as never);              // discord_parse_cases x drafts
}

describe('PATCH /api/v1/admin/table-duplicate-candidates/:id (reimportação de mesa arquivada)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('"Confirmar duplicata" descarta o rascunho e não toca na mesa arquivada', async () => {
    mockCandidateAndDraft({ draft_id: 'draft-1', discord_message_id: 'm1' });
    const updateCalls: string[] = [];
    vi.mocked(db.updateTable).mockImplementation(((table: string) => { updateCalls.push(table); return chain(); }) as never);
    const trx = setupTransaction({ ...reimportCandidate, status: 'confirmed_duplicate', score: 1 });

    const res = await request(app)
      .patch('/api/v1/admin/table-duplicate-candidates/cand-1')
      .send({ status: 'confirmed_duplicate' });

    expect(res.status).toBe(200);
    expect(updateCalls).toEqual(['discord_import_table_drafts']);
    expect(updateCalls).not.toContain('tables');
    expect(syncDiscordDraftToTable).not.toHaveBeenCalled();
    expect(trx.updateTable).toHaveBeenCalledWith('table_duplicate_candidates');
  });

  it('"Atualizar existente" aplica a reimportação na mesa arquivada, com a opção explícita', async () => {
    mockCandidateAndDraft({ draft_id: 'draft-1', discord_message_id: 'm1' });
    vi.mocked(syncDiscordDraftToTable).mockResolvedValue({ tableId: 'table-archived', created: false });
    setupTransaction({ ...reimportCandidate, status: 'update_existing' });

    const res = await request(app)
      .patch('/api/v1/admin/table-duplicate-candidates/cand-1')
      .send({ status: 'update_existing' });

    expect(res.status).toBe(200);
    expect(syncDiscordDraftToTable).toHaveBeenCalledWith('draft-1', { acceptArchivedUpdate: true });
    expect(syncImportDraftToTable).not.toHaveBeenCalled();
  });

  it('"Atualizar existente" em rascunho do inbox usa o sync do inbox, com a mesma opção', async () => {
    mockCandidateAndDraft({ draft_id: 'draft-1', discord_message_id: null });
    vi.mocked(syncImportDraftToTable).mockResolvedValue({ tableId: 'table-archived', created: false });
    setupTransaction({ ...reimportCandidate, status: 'update_existing' });

    const res = await request(app)
      .patch('/api/v1/admin/table-duplicate-candidates/cand-1')
      .send({ status: 'update_existing' });

    expect(res.status).toBe(200);
    expect(syncImportDraftToTable).toHaveBeenCalledWith('draft-1', undefined, { acceptArchivedUpdate: true });
    expect(syncDiscordDraftToTable).not.toHaveBeenCalled();
  });

  it('"Atualizar existente" que falha (ex.: rascunho não está ready) devolve 422 e não grava a decisão', async () => {
    mockCandidateAndDraft({ draft_id: 'draft-1', discord_message_id: 'm1' });
    const { DraftStateError } = await import('../../discord/syncHelpers.js');
    vi.mocked(syncDiscordDraftToTable).mockRejectedValue(new DraftStateError('Draft draft-1 precisa estar com status ready antes de sincronizar.'));
    const trx = setupTransaction(null);

    const res = await request(app)
      .patch('/api/v1/admin/table-duplicate-candidates/cand-1')
      .send({ status: 'update_existing' });

    expect(res.status).toBe(422);
    expect(res.body.error).toContain('status ready');
    expect(trx.updateTable).not.toHaveBeenCalled();
  });

  it('"Não é duplicata" só registra: rascunho e mesa ficam como estão', async () => {
    mockCandidateAndDraft({ draft_id: 'draft-1', discord_message_id: 'm1' });
    const updateCalls: string[] = [];
    vi.mocked(db.updateTable).mockImplementation(((table: string) => { updateCalls.push(table); return chain(); }) as never);
    setupTransaction({ ...reimportCandidate, status: 'rejected_duplicate' });

    const res = await request(app)
      .patch('/api/v1/admin/table-duplicate-candidates/cand-1')
      .send({ status: 'rejected_duplicate' });

    expect(res.status).toBe(200);
    expect(updateCalls).toEqual([]);
    expect(syncDiscordDraftToTable).not.toHaveBeenCalled();
    expect(syncImportDraftToTable).not.toHaveBeenCalled();
  });
});
