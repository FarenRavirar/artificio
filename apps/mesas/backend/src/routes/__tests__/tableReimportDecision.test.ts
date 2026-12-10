import express from 'express';
import request from 'supertest';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import adminTablesRoutes from '../adminTables.js';
import { db } from '../../db/index.js';
import { syncDiscordDraftToTable } from '../../discord/syncDiscordDraftToTable.js';
import { syncImportDraftToTable } from '../../inbox/syncImportDraftToTable.js';
import { triggerTableDuplicateScan } from '../../services/duplicateScanTrigger.js';
import { fakeChain as chain } from '../../__tests__/fixtures/kyselyFakes.js';
import { DRAFT_QUEUE_STATUSES } from '../../services/tableDuplicateDetection.js';

type FakeChain = ReturnType<typeof chain>;

vi.mock('../../db/index.js', () => ({
  db: { selectFrom: vi.fn(), updateTable: vi.fn(), insertInto: vi.fn(), deleteFrom: vi.fn(), transaction: vi.fn() },
}));

vi.mock('../../middleware/auth.js', () => ({
  authMiddleware: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.user = { userId: 'admin-test', role: 'admin', name: 'Admin Teste' };
    next();
  },
  requireAdmin: (req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
}));

vi.mock('../../services/duplicateScanTrigger.js', () => ({
  triggerTableDuplicateScan: vi.fn(async () => undefined),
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
  reviewed_by: null,
  reviewed_at: null,
};

// Trx da reivindicação: lock (selectNoFrom), pai do caso (selectFrom 1), irmão já decidido (selectFrom 2),
// UPDATE do candidato (returningAll) e INSERT do feedback (returning id).
// Cada updateTable fica guardado por tabela, para o teste inspecionar set()/where().
function setupTransaction(opts: { candidateRow: unknown; feedbackId?: string; sibling?: unknown }) {
  const updates: Record<string, FakeChain[]> = {};
  const trx = {
    selectNoFrom: vi.fn(() => chain()),
    selectFrom: vi.fn()
      .mockReturnValueOnce(chain({ draft_id: 'draft-1' }))
      .mockReturnValue(chain(opts.sibling)),
    updateTable: vi.fn((table: string) => {
      // execute() sem returning devolve o resultado do UPDATE: release só apaga o feedback se reverteu (numUpdatedRows > 0).
      const builder = chain(table === 'table_duplicate_candidates' ? opts.candidateRow : undefined, [{ numUpdatedRows: BigInt(1) }]);
      (updates[table] ??= []).push(builder);
      return builder;
    }),
    insertInto: vi.fn(() => chain(opts.feedbackId ? { id: opts.feedbackId } : undefined)),
  };
  vi.mocked(db.transaction).mockReturnValue({ execute: (fn: (t: unknown) => Promise<unknown>) => fn(trx) } as never);
  return { trx, updates };
}

// Sequência de selectFrom da rota: 1) candidato, 2) guarda (rascunho ainda na fila), 3) alvo (parse case x rascunho).
function mockCandidateAndTarget(target: { draft_id: string; discord_message_id: string | null }) {
  const targetBuilder = chain(target);
  vi.mocked(db.selectFrom)
    .mockReturnValueOnce(chain(reimportCandidate) as never)
    .mockReturnValueOnce(chain({ id: 'case-1' }) as never)
    .mockReturnValueOnce(targetBuilder as never);
  return targetBuilder;
}

describe('PATCH /api/v1/admin/table-duplicate-candidates/:id (reimportação de mesa arquivada)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(db.selectFrom).mockImplementation(() => chain() as never);
    vi.mocked(db.updateTable).mockImplementation(() => chain() as never);
    vi.mocked(db.deleteFrom).mockImplementation(() => chain() as never);
  });

  it('"Confirmar duplicata" descarta o rascunho alvo pelo fluxo de rejeição e não toca na mesa arquivada', async () => {
    const targetBuilder = mockCandidateAndTarget({ draft_id: 'draft-1', discord_message_id: 'm1' });
    const { trx, updates } = setupTransaction({
      candidateRow: { ...reimportCandidate, status: 'confirmed_duplicate' },
      feedbackId: 'fb-1',
    });

    const res = await request(app)
      .patch('/api/v1/admin/table-duplicate-candidates/cand-1')
      .send({ status: 'confirmed_duplicate' });

    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('confirmed_duplicate');
    // Alvo: parse case da decisão, e não outro.
    expect(targetBuilder.where).toHaveBeenCalledWith('pc.id', '=', 'case-1');
    // Decisão gravada como 'confirmed_duplicate' na linha do candidato.
    expect(trx.updateTable).toHaveBeenCalledWith('table_duplicate_candidates');
    expect(updates.table_duplicate_candidates[0].set).toHaveBeenCalledWith(expect.objectContaining({ status: 'confirmed_duplicate' }));
    // Rascunho alvo: status rejected, filtrado pelo id do rascunho (não pela mesa).
    expect(updates.discord_import_table_drafts[0].set).toHaveBeenCalledWith(expect.objectContaining({ status: 'rejected' }));
    expect(updates.discord_import_table_drafts[0].where).toHaveBeenCalledWith('id', 'in', ['draft-1']);
    // Mesa arquivada intocada.
    expect(db.updateTable).not.toHaveBeenCalledWith('tables');
    expect(syncDiscordDraftToTable).not.toHaveBeenCalled();
    expect(triggerTableDuplicateScan).toHaveBeenCalledTimes(1);
  });

  it('"Atualizar existente" aplica a reimportação na mesa arquivada, com a opção explícita', async () => {
    mockCandidateAndTarget({ draft_id: 'draft-1', discord_message_id: 'm1' });
    vi.mocked(syncDiscordDraftToTable).mockResolvedValue({ tableId: 'table-archived', created: false });
    const { updates } = setupTransaction({ candidateRow: { ...reimportCandidate, status: 'update_existing' } });

    const res = await request(app)
      .patch('/api/v1/admin/table-duplicate-candidates/cand-1')
      .send({ status: 'update_existing' });

    expect(res.status).toBe(200);
    expect(updates.table_duplicate_candidates[0].set).toHaveBeenCalledWith(expect.objectContaining({ status: 'update_existing' }));
    // A mesa que o admin viu (candidate.table_id) vai explícita ao sync: o sync recusa se achar outra.
    expect(syncDiscordDraftToTable).toHaveBeenCalledWith('draft-1', {
      acceptArchivedUpdate: true,
      reimportDecision: { mode: 'update', parseCaseId: 'case-1', tableId: 'table-archived' },
    });
    expect(syncImportDraftToTable).not.toHaveBeenCalled();
    expect(triggerTableDuplicateScan).toHaveBeenCalledTimes(1);
  });

  it('"Atualizar existente" com a mesma reimportação já decidida em outro caso do rascunho: 409, sem efeito', async () => {
    mockCandidateAndTarget({ draft_id: 'draft-1', discord_message_id: 'm1' });
    const { trx } = setupTransaction({
      candidateRow: { ...reimportCandidate, status: 'update_existing' },
      sibling: { id: 'cand-other' },
    });

    const res = await request(app)
      .patch('/api/v1/admin/table-duplicate-candidates/cand-1')
      .send({ status: 'update_existing' });

    expect(res.status).toBe(409);
    // Trava por (rascunho, mesa arquivada) antes da checagem de irmãos; nenhuma reivindicação, nenhum efeito.
    expect(trx.selectNoFrom).toHaveBeenCalledTimes(1);
    expect(trx.updateTable).not.toHaveBeenCalled();
    expect(syncDiscordDraftToTable).not.toHaveBeenCalled();
    expect(syncImportDraftToTable).not.toHaveBeenCalled();
  });

  it('decisão aplicada: os outros casos pendentes do mesmo rascunho para a mesma mesa arquivada saem como rejeitados', async () => {
    mockCandidateAndTarget({ draft_id: 'draft-1', discord_message_id: 'm1' });
    vi.mocked(syncDiscordDraftToTable).mockResolvedValue({ tableId: 'table-archived', created: false });
    setupTransaction({ candidateRow: { ...reimportCandidate, status: 'update_existing' } });
    const siblingUpdate = chain();
    vi.mocked(db.updateTable).mockImplementation((table: unknown) => (table === 'table_duplicate_candidates' ? siblingUpdate : chain()) as never);

    const res = await request(app)
      .patch('/api/v1/admin/table-duplicate-candidates/cand-1')
      .send({ status: 'update_existing' });

    expect(res.status).toBe(200);
    expect(siblingUpdate.set).toHaveBeenCalledWith(expect.objectContaining({ status: 'rejected_duplicate' }));
    expect(siblingUpdate.where).toHaveBeenCalledWith('id', '<>', 'cand-1');
    expect(siblingUpdate.where).toHaveBeenCalledWith('status', '=', 'candidate');
  });

  it('"Atualizar existente" em rascunho do inbox usa o sync do inbox com o nome do admin', async () => {
    mockCandidateAndTarget({ draft_id: 'draft-1', discord_message_id: null });
    vi.mocked(syncImportDraftToTable).mockResolvedValue({ tableId: 'table-archived', created: false });
    setupTransaction({ candidateRow: { ...reimportCandidate, status: 'update_existing' } });

    const res = await request(app)
      .patch('/api/v1/admin/table-duplicate-candidates/cand-1')
      .send({ status: 'update_existing' });

    expect(res.status).toBe(200);
    expect(syncImportDraftToTable).toHaveBeenCalledWith('draft-1', 'Admin Teste', {
      acceptArchivedUpdate: true,
      reimportDecision: { mode: 'update', parseCaseId: 'case-1', tableId: 'table-archived' },
    });
    expect(syncDiscordDraftToTable).not.toHaveBeenCalled();
  });

  it('efeito que falha: devolve 422, volta o candidato para candidate e apaga o feedback inserido', async () => {
    mockCandidateAndTarget({ draft_id: 'draft-1', discord_message_id: 'm1' });
    const { DraftStateError } = await import('../../discord/syncHelpers.js');
    vi.mocked(syncDiscordDraftToTable).mockRejectedValue(new DraftStateError('Draft draft-1 precisa estar com status ready antes de sincronizar.'));
    const { updates } = setupTransaction({ candidateRow: { ...reimportCandidate, status: 'update_existing' }, feedbackId: 'fb-1' });

    const res = await request(app)
      .patch('/api/v1/admin/table-duplicate-candidates/cand-1')
      .send({ status: 'update_existing' });

    expect(res.status).toBe(422);
    expect(res.body.error).toContain('status ready');
    // Reversão: candidato volta a 'candidate' (só se ainda estava na decisão tentada) e o feedback sai.
    // Escritas em table_duplicate_candidates dentro da trx: [0] é o claim, [1] é o release.
    const releaseUpdate = updates.table_duplicate_candidates?.[1] as FakeChain;
    expect(releaseUpdate).toBeDefined();
    expect(releaseUpdate.set).toHaveBeenCalledWith(expect.objectContaining({ status: 'candidate' }));
    expect(releaseUpdate.where).toHaveBeenCalledWith('status', '=', 'update_existing');
    expect(db.deleteFrom).toHaveBeenCalledWith('discord_parse_feedback');
    const deleteBuilder = vi.mocked(db.deleteFrom).mock.results[0]?.value as FakeChain;
    expect(deleteBuilder.where).toHaveBeenCalledWith('id', '=', 'fb-1');
    expect(triggerTableDuplicateScan).not.toHaveBeenCalled();
  });

  it('candidato já resolvido: 409 na reivindicação, sem nenhum efeito', async () => {
    const selectSpy = vi.mocked(db.selectFrom)
      .mockReturnValueOnce(chain(reimportCandidate) as never)
      .mockReturnValueOnce(chain({ id: 'case-1' }) as never);
    const { trx } = setupTransaction({ candidateRow: undefined });

    const res = await request(app)
      .patch('/api/v1/admin/table-duplicate-candidates/cand-1')
      .send({ status: 'update_existing' });

    expect(res.status).toBe(409);
    expect(res.body.error).toBe('Candidato já foi resolvido.');
    expect(selectSpy).toHaveBeenCalledTimes(2);
    expect(trx.insertInto).not.toHaveBeenCalled();
    expect(db.updateTable).not.toHaveBeenCalled();
    expect(db.deleteFrom).not.toHaveBeenCalled();
    expect(syncDiscordDraftToTable).not.toHaveBeenCalled();
    expect(syncImportDraftToTable).not.toHaveBeenCalled();
    expect(triggerTableDuplicateScan).not.toHaveBeenCalled();
  });

  it('"Não é duplicata" publica o rascunho como mesa nova: grava rejected_duplicate, feedback not_duplicate e sync sem acceptArchivedUpdate', async () => {
    mockCandidateAndTarget({ draft_id: 'draft-1', discord_message_id: 'm1' });
    vi.mocked(syncDiscordDraftToTable).mockResolvedValue({ tableId: 'table-new', created: true });
    const { trx, updates } = setupTransaction({
      candidateRow: { ...reimportCandidate, status: 'rejected_duplicate' },
      feedbackId: 'fb-1',
    });

    const res = await request(app)
      .patch('/api/v1/admin/table-duplicate-candidates/cand-1')
      .send({ status: 'rejected_duplicate' });

    expect(res.status).toBe(200);
    expect(updates.table_duplicate_candidates[0].set).toHaveBeenCalledWith(expect.objectContaining({ status: 'rejected_duplicate' }));
    const feedbackInsert = trx.insertInto.mock.results[0]?.value as FakeChain;
    expect(trx.insertInto).toHaveBeenCalledWith('discord_parse_feedback');
    expect(feedbackInsert.values).toHaveBeenCalledWith(expect.objectContaining({
      parse_case_id: 'case-1',
      feedback_type: 'not_duplicate',
      scope_json: { table_duplicate_candidate_id: 'cand-1' },
    }));
    // Sync normal (sem acceptArchivedUpdate): a decisão gravada, explícita, faz o sync criar a mesa nova.
    expect(syncDiscordDraftToTable).toHaveBeenCalledWith('draft-1', { reimportDecision: { mode: 'separate', parseCaseId: 'case-1' } });
    expect(syncImportDraftToTable).not.toHaveBeenCalled();
    // A mesa arquivada não é escrita pela rota.
    expect(db.updateTable).not.toHaveBeenCalledWith('tables');
    expect(triggerTableDuplicateScan).toHaveBeenCalledTimes(1);
  });

  it('"Não é duplicata" em rascunho do inbox usa o sync do inbox com o nome do admin', async () => {
    mockCandidateAndTarget({ draft_id: 'draft-1', discord_message_id: null });
    vi.mocked(syncImportDraftToTable).mockResolvedValue({ tableId: 'table-new', created: true });
    setupTransaction({ candidateRow: { ...reimportCandidate, status: 'rejected_duplicate' }, feedbackId: 'fb-1' });

    const res = await request(app)
      .patch('/api/v1/admin/table-duplicate-candidates/cand-1')
      .send({ status: 'rejected_duplicate' });

    expect(res.status).toBe(200);
    expect(syncImportDraftToTable).toHaveBeenCalledWith('draft-1', 'Admin Teste', { reimportDecision: { mode: 'separate', parseCaseId: 'case-1' } });
    expect(syncDiscordDraftToTable).not.toHaveBeenCalled();
  });

  it('rascunho que saiu da fila: 409 sem reivindicar nem aplicar efeito (em vez de 422 no sync)', async () => {
    vi.mocked(db.selectFrom)
      .mockReturnValueOnce(chain(reimportCandidate) as never)
      // Guarda: o rascunho do candidato não está mais na fila (ex.: rejeitado em lote).
      .mockReturnValueOnce(chain(undefined) as never);
    const { trx } = setupTransaction({ candidateRow: { ...reimportCandidate, status: 'update_existing' }, feedbackId: 'fb-1' });

    const res = await request(app)
      .patch('/api/v1/admin/table-duplicate-candidates/cand-1')
      .send({ status: 'update_existing' });

    expect(res.status).toBe(409);
    expect(res.body.error).toBe('Rascunho desta duplicata já saiu da fila.');
    expect(db.transaction).not.toHaveBeenCalled();
    expect(trx.updateTable).not.toHaveBeenCalled();
    expect(syncDiscordDraftToTable).not.toHaveBeenCalled();
    expect(syncImportDraftToTable).not.toHaveBeenCalled();
    expect(triggerTableDuplicateScan).not.toHaveBeenCalled();
  });

  it('lista filtra candidato de rascunho pelo status do rascunho na fila (candidato sem rascunho passa)', async () => {
    const listBuilder = chain(undefined, []);
    vi.mocked(db.selectFrom).mockReturnValueOnce(listBuilder as never);

    const res = await request(app).get('/api/v1/admin/tables/duplicates');

    expect(res.status).toBe(200);
    const predicate = listBuilder.where.mock.calls.map((args) => args[0]).find((arg) => typeof arg === 'function') as (eb: unknown) => unknown;
    expect(predicate).toBeDefined();
    // eb falso: registra cada comparação e devolve a árvore do or().
    const eb = Object.assign((...args: unknown[]) => ({ args }), { or: (exprs: unknown[]) => ({ or: exprs }) });
    expect(predicate(eb)).toEqual({
      or: [
        { args: ['candidate.status', '<>', 'candidate'] },
        { args: ['candidate.candidate_parse_case_id', 'is', null] },
        { args: ['draft.status', 'in', DRAFT_QUEUE_STATUSES] },
      ],
    });
  });

  it('"Não é duplicata" com falha na publicação: 422 com o motivo, candidato volta a candidate e feedback sai', async () => {
    mockCandidateAndTarget({ draft_id: 'draft-1', discord_message_id: 'm1' });
    const { DraftStateError } = await import('../../discord/syncHelpers.js');
    vi.mocked(syncDiscordDraftToTable).mockRejectedValue(new DraftStateError('Título obrigatório para sync.'));
    const { updates } = setupTransaction({ candidateRow: { ...reimportCandidate, status: 'rejected_duplicate' }, feedbackId: 'fb-1' });

    const res = await request(app)
      .patch('/api/v1/admin/table-duplicate-candidates/cand-1')
      .send({ status: 'rejected_duplicate' });

    expect(res.status).toBe(422);
    expect(res.body.error).toBe('Título obrigatório para sync.');
    const releaseUpdate = updates.table_duplicate_candidates?.[1] as FakeChain;
    expect(releaseUpdate.set).toHaveBeenCalledWith(expect.objectContaining({ status: 'candidate' }));
    expect(releaseUpdate.where).toHaveBeenCalledWith('status', '=', 'rejected_duplicate');
    expect(db.deleteFrom).toHaveBeenCalledWith('discord_parse_feedback');
    expect(triggerTableDuplicateScan).not.toHaveBeenCalled();
  });
});
