import express from 'express';
import request from 'supertest';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import adminDiscordSyncRoutes from '../adminDiscordSync.js';
import { db } from '../../db/index.js';

// Chain de Kysely fake: métodos devolvem o próprio builder; execute* devolvem `result` / `first`.
function chain(result: unknown, first?: unknown) {
  const builder: Record<string, unknown> = {};
  for (const method of ['selectFrom', 'selectAll', 'select', 'where', 'orderBy', 'limit', 'offset']) {
    builder[method] = vi.fn(() => builder);
  }
  builder.execute = vi.fn(async () => result);
  builder.executeTakeFirst = vi.fn(async () => first);
  return builder;
}

// O 1º argumento de select que é função é a subquery de message_source_kind.
function subqueryFactoryOf(builder: Record<string, unknown>) {
  const selectCalls = vi.mocked(builder.select as ReturnType<typeof vi.fn>).mock.calls;
  return selectCalls.find(([arg]) => typeof arg === 'function')?.[0] as ((eb: unknown) => unknown) | undefined;
}

// Roda a subquery contra um eb fake e devolve o que ela produziu.
function runSubquery(factory: (eb: unknown) => unknown) {
  const sub = chain(null);
  sub.whereRef = vi.fn(() => sub);
  sub.as = vi.fn(() => 'subquery-alias');
  const eb = { selectFrom: vi.fn(() => sub) };
  return { out: factory(eb), eb, sub };
}

vi.mock('../../db/index.js', async () => (await import('../../testHelpers/adminDiscordRouteFakes.js')).dbFake);
vi.mock('../../middleware/auth.js', async () => (await import('../../testHelpers/adminDiscordRouteFakes.js')).authFake);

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

    const factory = subqueryFactoryOf(builder);
    expect(factory).toBeDefined();

    const { out, eb, sub } = runSubquery(factory as (eb: unknown) => unknown);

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

describe('GET /api/v1/admin/discord/drafts/:id expõe message_source_kind', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('detalhe do rascunho colado inclui a mesma subquery de origem (senão o selo volta a Bot)', async () => {
    const draft = { id: 'draft-1', discord_message_id: null, import_message_id: null };
    const builder = chain(null, draft);
    vi.mocked(db.selectFrom).mockReturnValue(builder as never);

    const res = await request(app).get('/api/v1/admin/discord/drafts/draft-1');

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ ...draft, content_raw: null });
    const factory = subqueryFactoryOf(builder);
    expect(factory).toBeDefined();
    expect(runSubquery(factory as (eb: unknown) => unknown).out).toBe('subquery-alias');
  });

  it('rascunho inexistente responde 404', async () => {
    vi.mocked(db.selectFrom).mockReturnValue(chain(null, undefined) as never);

    const res = await request(app).get('/api/v1/admin/discord/drafts/draft-x');

    expect(res.status).toBe(404);
  });
});
