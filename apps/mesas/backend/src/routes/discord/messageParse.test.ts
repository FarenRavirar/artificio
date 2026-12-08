import express from 'express';
import request from 'supertest';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import messageParseRouter from './messageParse.js';
import { db } from '../../db/index.js';
import { parseDiscordMessage } from './utils.js';
import { recordDraftParseCase } from '../../discord/parseLearning.js';
import { triggerTableDuplicateScan } from '../../services/duplicateScanTrigger.js';

// Chain de Kysely fake: métodos devolvem o próprio builder; executeTakeFirst devolve `first`, execute devolve `rows`.
function q(first?: unknown, rows: unknown = []) {
  const builder: Record<string, unknown> = {};
  for (const method of ['selectAll', 'select', 'where', 'set', 'values', 'returningAll']) {
    builder[method] = vi.fn(() => builder);
  }
  builder.executeTakeFirst = vi.fn(async () => first);
  builder.execute = vi.fn(async () => rows);
  return builder;
}

vi.mock('../../db/index.js', () => ({
  db: { selectFrom: vi.fn(), insertInto: vi.fn(), updateTable: vi.fn() },
}));

vi.mock('../../middleware/auth.js', () => ({
  requireAdmin: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.user = { userId: 'admin-test', role: 'admin' };
    next();
  },
}));

vi.mock('./utils.js', () => ({
  parseDiscordMessage: vi.fn(),
  ensureSystemSuggestionForDraft: vi.fn(async () => undefined),
}));

vi.mock('../../services/duplicateScanTrigger.js', () => ({
  triggerTableDuplicateScan: vi.fn(async () => undefined),
}));

vi.mock('../../discord/parseLearning.js', () => ({
  parseActionFromNormalizedStatus: vi.fn(() => 'draft'),
  recordDraftParseCase: vi.fn(async () => 'case-1'),
}));

const app = express();
app.use(express.json());
app.use('/admin/discord/messages', messageParseRouter);

const message = { id: 'm1', status: 'pending', discord_message_id: 'snow-1', discord_thread_name: 'Mesa' };

describe('POST /admin/discord/messages/:id/parse: caso de parse ligado ao rascunho', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(parseDiscordMessage).mockResolvedValue({
      parsed: { table: {} },
      normalized: { draft: { confidence: 0.9 }, status: 'draft' },
    } as never);
  });

  it('rascunho novo: grava o caso com o id do rascunho, antes do scan de duplicatas', async () => {
    vi.mocked(db.selectFrom)
      .mockReturnValueOnce(q(message) as never)
      .mockReturnValueOnce(q(undefined) as never);
    vi.mocked(db.insertInto).mockReturnValueOnce(q(undefined, [{ id: 'draft-1' }]) as never);
    vi.mocked(db.updateTable).mockReturnValueOnce(q() as never);

    const res = await request(app).post('/admin/discord/messages/m1/parse');

    expect(res.status).toBe(200);
    expect(recordDraftParseCase).toHaveBeenCalledWith(expect.objectContaining({
      draftId: 'draft-1',
      message: expect.objectContaining({ id: 'm1' }),
    }));
    const parseOrder = vi.mocked(recordDraftParseCase).mock.invocationCallOrder[0];
    const scanOrder = vi.mocked(triggerTableDuplicateScan).mock.invocationCallOrder[0];
    expect(parseOrder).toBeLessThan(scanOrder);
  });

  it('falha ao gravar o caso: não responde 200 e o scan roda mesmo assim', async () => {
    vi.mocked(recordDraftParseCase).mockResolvedValueOnce(null);
    vi.mocked(db.selectFrom)
      .mockReturnValueOnce(q(message) as never)
      .mockReturnValueOnce(q(undefined) as never);
    vi.mocked(db.insertInto).mockReturnValueOnce(q(undefined, [{ id: 'draft-2' }]) as never);
    vi.mocked(db.updateTable).mockReturnValueOnce(q() as never);

    const res = await request(app).post('/admin/discord/messages/m1/parse');

    expect(res.status).toBe(500);
    expect(triggerTableDuplicateScan).toHaveBeenCalledWith('parse');
  });

  it('rascunho existente: reparse grava o caso com o mesmo draft_id atualizado', async () => {
    vi.mocked(db.selectFrom)
      .mockReturnValueOnce(q(message) as never)
      .mockReturnValueOnce(q({ id: 'draft-9', status: 'needs_review' }) as never);
    vi.mocked(db.updateTable)
      .mockReturnValueOnce(q(undefined, [{ id: 'draft-9' }]) as never)
      .mockReturnValueOnce(q() as never);

    const res = await request(app).post('/admin/discord/messages/m1/parse');

    expect(res.status).toBe(200);
    expect(recordDraftParseCase).toHaveBeenCalledWith(expect.objectContaining({ draftId: 'draft-9' }));
    expect(triggerTableDuplicateScan).toHaveBeenCalledWith('parse');
  });
});
