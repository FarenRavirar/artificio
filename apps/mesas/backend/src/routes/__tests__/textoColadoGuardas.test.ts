import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import fetchRouter from '../discord/fetch.js';
import sourcesRouter from '../discord/sources.js';
import { TEXTO_COLADO_SOURCE_ID } from '../../discord/textoColado.js';
import { ingestForumMessages, ingestMessages } from '../../discord/index.js';
import { limparBanco, linhas } from '../../testHelpers/fakeDbTexto.js';

// Spec 108 T3 (guardas): a origem sintética "Texto colado (admin)" nunca vai à API do
// Discord, não é apagada por reingestão nem por edição/remoção de fonte.
vi.mock('../../db/index.js', async () => ({ db: (await import('../../testHelpers/fakeDbTexto.js')).fakeDb }));

vi.mock('../../middleware/auth.js', () => ({
  requireAdmin: [(req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.user = { userId: 'admin-test', role: 'admin' };
    next();
  }],
}));

vi.mock('../../discord/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../discord/index.js')>()),
  ingestMessages: vi.fn(async () => ({ inserted: 0 })),
  ingestForumMessages: vi.fn(async () => ({ inserted: 0 })),
}));

vi.mock('../../services/duplicateScanTrigger.js', () => ({
  triggerTableDuplicateScan: vi.fn(async () => undefined),
}));

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/', fetchRouter);
  app.use('/sources', sourcesRouter);
  return app;
}

function semearOrigemColada() {
  linhas('discord_import_sources').push({
    id: TEXTO_COLADO_SOURCE_ID,
    guild_id: 'texto-colado',
    channel_id: 'texto-colado-admin',
    channel_name: 'Texto colado (admin)',
    channel_type: 'text',
    enabled: false,
    auto_sync_enabled: false,
  });
  linhas('discord_import_messages').push({
    id: 'msg-colada-1',
    source_id: TEXTO_COLADO_SOURCE_ID,
    source_kind: 'manual_paste',
    status: 'pending',
    discord_message_id: 'texto-colado:abc',
  });
}

beforeEach(() => {
  limparBanco();
  vi.clearAllMocks();
  semearOrigemColada();
});

describe('origem Texto colado (admin): nenhuma rota do Discord a usa', () => {
  it('reingest-force responde 409 sem apagar as colagens nem chamar a API do Discord', async () => {
    const res = await request(makeApp()).post(`/sources/${TEXTO_COLADO_SOURCE_ID}/reingest-force`).send({});

    expect(res.status).toBe(409);
    expect(linhas('discord_import_messages')).toHaveLength(1);
    expect(ingestMessages).not.toHaveBeenCalled();
    expect(ingestForumMessages).not.toHaveBeenCalled();
  });

  it('fetch responde 404 (origem desligada e sintética) sem chamar a API do Discord', async () => {
    const res = await request(makeApp()).post('/fetch').send({ source_id: TEXTO_COLADO_SOURCE_ID });

    expect(res.status).toBe(404);
    expect(ingestMessages).not.toHaveBeenCalled();
    expect(ingestForumMessages).not.toHaveBeenCalled();
    expect(linhas('discord_import_messages')).toHaveLength(1);
  });

  it('PATCH da origem responde 409 e não altera a linha', async () => {
    const res = await request(makeApp())
      .patch(`/sources/${TEXTO_COLADO_SOURCE_ID}`)
      .send({ channel_name: 'outro nome' });

    expect(res.status).toBe(409);
    expect(linhas('discord_import_sources')[0]?.channel_name).toBe('Texto colado (admin)');
  });

  it('DELETE da origem responde 409 e preserva as colagens e a origem', async () => {
    const res = await request(makeApp()).delete(`/sources/${TEXTO_COLADO_SOURCE_ID}`);

    expect(res.status).toBe(409);
    expect(linhas('discord_import_sources')).toHaveLength(1);
    expect(linhas('discord_import_messages')).toHaveLength(1);
  });

});
