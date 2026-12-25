import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import importRouter from '../inbox/import.js';
import { createImportRun, scheduleImportRun, type ImportParseResult, type ImportRunProgress } from '../../discord/importRunRunner.js';
import { limparBanco, linhas } from '../../testHelpers/fakeDbTexto.js';

// Spec 108 §7.6 aceite 4: rota de texto com o parser REAL. Só o banco é dublê (fakeDbTexto).
vi.mock('../../db/index.js', async () => ({ db: (await import('../../testHelpers/fakeDbTexto.js')).fakeDb }));

vi.mock('../../middleware/auth.js', () => ({
  requireAdmin: [(req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.user = { userId: 'admin-test', role: 'admin' };
    next();
  }],
}));

// Runner dublê: a rota só cria a rodada e agenda o parse. O teste executa o parse capturado.
vi.mock('../../discord/importRunRunner.js', () => ({
  createImportRun: vi.fn(async () => 'run-1'),
  scheduleImportRun: vi.fn(async () => undefined),
}));

const FIXTURE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../inbox/__tests__/fixtures/texto-colado-sete-anuncios.txt',
);

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/import-text', importRouter);
  return app;
}

type ParseFn = (onProgress: (p: ImportRunProgress) => Promise<void>) => Promise<ImportParseResult>;

// Como a tela: prévia primeiro, depois importa todos os blocos da prévia (spec 108 R4).
// Responde 202 e roda o parse agendado no runner, como o runner faria depois da resposta.
async function importar(body: { text: string; acceptPaidTables?: boolean; requireExplicitContact?: boolean }) {
  const previa = await request(makeApp()).post('/import-text/preview').send(body);
  const selected_hashes = (previa.body.data.rows as Array<{ hash: string }>).map((r) => r.hash);
  const res = await request(makeApp()).post('/import-text').send({ ...body, selected_hashes });
  if (res.status !== 202) return { res, resultado: null };
  const parse = (scheduleImportRun as unknown as Mock).mock.calls[0]?.[1] as ParseFn;
  const resultado = await parse(async () => undefined);
  return { res, resultado };
}

// Formato "» Campo:" do export de texto (fixture 3 e 5 da fila); sem cabeçalho de autor.
const ANUNCIO_PAGO = [
  '» Título: MESA PAGA EXEMPLO',
  '▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬',
  '» Sistema: D&D 5e',
  '» Dias e horários da mesa: Sextas às 20:00h',
  '» Vagas disponíveis: 4',
  '» Valor: R$ 40 por sessão',
  '» Contato: https://example.invalid/contato-pago',
].join('\n');

const ANUNCIO_SEM_CONTATO = [
  '» Título: MESA SEM CONTATO EXEMPLO',
  '▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬',
  '» Sistema: D&D 5e',
  '» Dias e horários da mesa: Sextas às 20:00h',
  '» Vagas disponíveis: 4',
].join('\n');

beforeEach(() => {
  limparBanco();
  vi.clearAllMocks();
});

describe('POST /import-text — texto colado usa o motor real (spec 108 R2, §7.6 aceite 4)', () => {
  it('sete anúncios da fixture: 202 com run, 7 blocos e 4 rascunhos (3 de sistema próprio ficam de fora)', async () => {
    const text = readFileSync(FIXTURE, 'utf-8');
    const { res, resultado } = await importar({ text });

    expect(res.status).toBe(202);
    expect(res.body.data.segments_found).toBe(7);
    expect(res.body.data.run).toEqual({ id: 'run-1', status: 'running' });
    expect(createImportRun).toHaveBeenCalledWith(expect.objectContaining({ parseTotal: 7, sourceKind: 'manual_paste' }));
    expect(resultado).toEqual({ total: 7, parsed: 4, discarded: 3, ignored: 0, errors: 0 });
    // Os rascunhos nascem da fila discord_import_messages com a origem de texto colado.
    expect(linhas('discord_import_messages')).toHaveLength(7);
    expect(linhas('discord_import_messages').every((m) => m.source_kind === 'manual_paste')).toBe(true);
  });

  it('progresso chega a cada bloco e fecha em total/total', async () => {
    const text = readFileSync(FIXTURE, 'utf-8');
    await importar({ text });
    const progress = vi.fn(async () => undefined);
    await (scheduleImportRun as unknown as Mock).mock.calls[0]?.[1](progress);

    expect(progress).toHaveBeenCalledTimes(7);
    expect(progress).toHaveBeenLastCalledWith(expect.objectContaining({ done: 7, total: 7 }));
  });

  it('recolar o mesmo texto não duplica mensagens nem rascunhos e conta como já importado', async () => {
    const text = readFileSync(FIXTURE, 'utf-8');
    await importar({ text });
    const msgs = linhas('discord_import_messages').length;
    const drafts = linhas('discord_import_table_drafts').length;

    vi.clearAllMocks();
    const { res, resultado } = await importar({ text });

    expect(res.status).toBe(202);
    // Os 4 com rascunho viram já importados; os 3 recusados continuam recusados.
    expect(resultado).toEqual({ total: 7, parsed: 0, discarded: 3, ignored: 4, errors: 0 });
    expect(linhas('discord_import_messages')).toHaveLength(msgs);
    expect(linhas('discord_import_table_drafts')).toHaveLength(drafts);
  });

  it('texto já importado na fila antiga (import_messages com rascunho) conta como já importado e não cria rascunho', async () => {
    const previa = await request(makeApp()).post('/import-text/preview').send({ text: ANUNCIO_SEM_CONTATO });
    const hash = previa.body.data.rows[0].hash as string;
    linhas('import_messages').push({ id: 'legacy-1', content_hash: hash });
    linhas('discord_import_table_drafts').push({ id: 'draft-legacy', import_message_id: 'legacy-1' });
    const rascunhos = linhas('discord_import_table_drafts').length;

    const outra = await request(makeApp()).post('/import-text/preview').send({ text: ANUNCIO_SEM_CONTATO });
    expect(outra.body.data.rows[0].situacao).toBe('ja_importado');

    const { res, resultado } = await importar({ text: ANUNCIO_SEM_CONTATO });
    expect(res.status).toBe(202);
    expect(resultado?.parsed).toBe(0);
    expect(linhas('discord_import_messages')).toHaveLength(0);
    expect(linhas('discord_import_table_drafts')).toHaveLength(rascunhos);
  });

  it('mesa paga é recusada sem acceptPaidTables e entra com acceptPaidTables=true', async () => {
    const recusada = await importar({ text: ANUNCIO_PAGO, acceptPaidTables: false });
    expect(recusada.resultado?.parsed).toBe(0);
    expect(recusada.resultado?.discarded).toBe(1);

    limparBanco();
    vi.clearAllMocks();
    const aceita = await importar({ text: ANUNCIO_PAGO, acceptPaidTables: true });
    expect(aceita.resultado?.parsed).toBe(1);
  });

  it('com requireExplicitContact, anúncio sem link de contato é descartado; com link entra', async () => {
    const descartado = await importar({ text: ANUNCIO_SEM_CONTATO, requireExplicitContact: true });
    expect(descartado.resultado?.parsed).toBe(0);
    expect(descartado.resultado?.discarded).toBe(1);

    limparBanco();
    vi.clearAllMocks();
    const entra = await importar({ text: ANUNCIO_PAGO, acceptPaidTables: true, requireExplicitContact: true });
    expect(entra.resultado?.parsed).toBe(1);
  });

  it('falha ao criar a rodada responde 500 e não agenda análise', async () => {
    vi.mocked(createImportRun).mockRejectedValueOnce(new Error('db caiu'));
    const text = readFileSync(FIXTURE, 'utf-8');
    const previa = await request(makeApp()).post('/import-text/preview').send({ text });
    const selected_hashes = (previa.body.data.rows as Array<{ hash: string }>).map((r) => r.hash);

    const res = await request(makeApp()).post('/import-text').send({ text, selected_hashes });

    expect(res.status).toBe(500);
    expect(scheduleImportRun).not.toHaveBeenCalled();
  });

  it('rejeita texto curto demais com 400', async () => {
    const res = await request(makeApp()).post('/import-text').send({ text: 'curto' });
    expect(res.status).toBe(400);
  });
});
