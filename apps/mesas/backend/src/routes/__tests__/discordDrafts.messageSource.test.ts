import express from 'express';
import request from 'supertest';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import adminDiscordSyncRoutes from '../adminDiscordSync.js';
import { db } from '../../db/index.js';

// Chain de Kysely fake: métodos devolvem o próprio builder; execute devolve `result`.
function chain(result: unknown) {
  const builder: Record<string, unknown> = {};
  for (const method of ['selectFrom', 'selectAll', 'select', 'where', 'orderBy', 'limit', 'offset']) {
    builder[method] = vi.fn(() => builder);
  }
  builder.execute = vi.fn(async () => result);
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

describe('GET /api/v1/admin/discord/drafts expõe message_source_kind', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('devolve a linha com message_source_kind (happy path: texto colado)', async () => {
    const rows = [{ id: 'draft-1', discord_message_id: 'msg-1', message_source_kind: 'manual_paste' }];
    const builder = chain(rows);
    vi.mocked(db.selectFrom).mockReturnValue(builder as never);

    const res = await request(app).get('/api/v1/admin/discord/drafts?origin=all');

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual(rows);
  });

  it('subquery de origem usa o alias message_source_kind e liga pelo discord_message_id do rascunho', async () => {
    const builder = chain([]);
    vi.mocked(db.selectFrom).mockReturnValue(builder as never);

    await request(app).get('/api/v1/admin/discord/drafts?origin=all');

    // O 2º select recebe a função que monta a subquery.
    const selectCalls = vi.mocked(builder.select as ReturnType<typeof vi.fn>).mock.calls;
    const subqueryFactory = selectCalls.find(([arg]) => typeof arg === 'function')?.[0] as (eb: unknown) => unknown;
    expect(subqueryFactory).toBeDefined();

    const sub = chain(null);
    sub.whereRef = vi.fn(() => sub);
    sub.as = vi.fn(() => 'subquery-alias');
    const eb = { selectFrom: vi.fn(() => sub) };
    const out = subqueryFactory(eb);

    expect(eb.selectFrom).toHaveBeenCalledWith('discord_import_messages');
    expect(sub.select).toHaveBeenCalledWith('discord_import_messages.source_kind');
    expect(sub.whereRef).toHaveBeenCalledWith(
      'discord_import_messages.id',
      '=',
      'discord_import_table_drafts.discord_message_id',
    );
    expect(sub.as).toHaveBeenCalledWith('message_source_kind');
    expect(out).toBe('subquery-alias');
  });
});
