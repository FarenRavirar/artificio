import express from 'express';
import request from 'supertest';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import importRouter from './import.js';
import { IMPORT_TEXT_MAX_CHARS } from './utils.js';
import { parseDiscordRawMessage } from '../../discord/parseDiscordRawMessage.js';

// Prévia (spec 108 R4): nenhuma escrita. Qualquer insert/update/delete no db faz a rota responder 500.
vi.mock('../../db/index.js', () => {
  const chain: unknown = new Proxy(function chainFn() {}, {
    get: (_target, prop) => (prop === 'executeTakeFirst' ? async () => undefined : () => chain),
    apply: () => chain,
  });
  const escrita = () => {
    throw new Error('escrita no banco durante a prévia');
  };
  return {
    db: { selectFrom: () => chain, insertInto: escrita, updateTable: escrita, deleteFrom: escrita },
  };
});

vi.mock('../../middleware/auth.js', () => ({
  requireAdmin: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

vi.mock('../../discord/shared.js', () => ({
  loadSystemsForParser: vi.fn(async () => []),
  loadVttPlatformsForParser: vi.fn(async () => []),
  loadCommunicationPlatformsForParser: vi.fn(async () => []),
  loadScenariosForParser: vi.fn(async () => []),
}));

vi.mock('../../discord/parseDiscordRawMessage.js', () => ({
  parseDiscordRawMessage: vi.fn(),
}));

vi.mock('../../services/duplicateScanTrigger.js', () => ({
  triggerTableDuplicateScan: vi.fn(async () => undefined),
}));

const TEXTO = 'Título: Mesa de teste\nSistema: D&D 5e\nMestre: Fulano\nPreço: Grátis';

function resultadoDoParser(table: Record<string, unknown>) {
  return {
    parsed: { table },
    normalized: { draft: { table }, status: 'ready' },
    systems: [],
  } as never;
}

function app() {
  const a = express();
  a.use(express.json());
  a.use('/import-text', importRouter);
  return a;
}

describe('POST /import-text/preview (spec 108 R4)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('analisa sem gravar e usa observar:false', async () => {
    vi.mocked(parseDiscordRawMessage).mockResolvedValue(resultadoDoParser({
      title: 'Mesa de teste', system_name: 'D&D 5e', raw_gm_name: 'Fulano', price_type: 'gratis', contact_url: 'https://x.test',
    }));

    const res = await request(app()).post('/import-text/preview').send({ text: TEXTO, acceptPaidTables: false });

    expect(res.status).toBe(200);
    expect(res.body.data.segments_found).toBe(1);
    expect(res.body.data.rows[0]).toMatchObject({
      title: 'Mesa de teste', system: 'D&D 5e', gm: 'Fulano', situacao: 'importavel', motivo: null,
    });
    expect(parseDiscordRawMessage).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ observar: false }));
  });

  it('marca como recusada a mesa paga quando a opção está desligada', async () => {
    vi.mocked(parseDiscordRawMessage).mockResolvedValue(resultadoDoParser({
      title: 'Mesa paga', system_name: 'D&D 5e', raw_gm_name: null, price_type: 'paga', contact_url: 'https://x.test',
    }));

    const res = await request(app()).post('/import-text/preview').send({ text: TEXTO, acceptPaidTables: false });

    expect(res.body.data.rows[0]).toMatchObject({ situacao: 'recusado', motivo: 'mesa paga' });
  });

  it('diz que não há anúncio reconhecido quando o parser não devolve nada', async () => {
    vi.mocked(parseDiscordRawMessage).mockResolvedValue(null);

    const res = await request(app()).post('/import-text/preview').send({ text: 'texto qualquer sem anúncio' });

    expect(res.status).toBe(200);
    expect(res.body.data.rows[0]).toMatchObject({ situacao: 'recusado', motivo: 'sem anúncio reconhecido' });
  });

  it('rejeita texto vazio sem tocar no parser', async () => {
    const res = await request(app()).post('/import-text/preview').send({ text: '' });

    expect(res.status).toBe(400);
    expect(parseDiscordRawMessage).not.toHaveBeenCalled();
  });

  it('rejeita texto acima do teto sem tocar no parser', async () => {
    const res = await request(app()).post('/import-text/preview').send({ text: 'a'.repeat(IMPORT_TEXT_MAX_CHARS + 1) });

    expect(res.status).toBe(400);
    expect(parseDiscordRawMessage).not.toHaveBeenCalled();
  });
});
