import express from 'express';
import request from 'supertest';
import type { Mock } from 'vitest';
import importRouter from './import.js';
import { db } from '../../db/index.js';
import { importDiscordChatExporterJson, parseUploadedJsonBuffer } from '../../discord/chatExporterImportService.js';
import { createImportRun, scheduleImportRun } from '../../discord/importRunRunner.js';
import { reparseOneMessage, recordImportRun } from './utils.js';
import { triggerTableDuplicateScan } from '../../services/duplicateScanTrigger.js';

vi.mock('../../db', () => ({
  db: {
    selectFrom: vi.fn(),
  },
}));

vi.mock('../../discord/chatExporterImportService', () => ({
  importDiscordChatExporterJson: vi.fn(),
  extractJsonPayload: vi.fn((body: unknown) => ({ payload: body })),
  parseUploadedJsonBuffer: vi.fn(),
}));

vi.mock('../../discord/shared', () => ({
  loadSystemsForParser: vi.fn().mockResolvedValue([]),
  loadVttPlatformsForParser: vi.fn().mockResolvedValue([]),
  loadCommunicationPlatformsForParser: vi.fn().mockResolvedValue([]),
  loadScenariosForParser: vi.fn().mockResolvedValue([]),
}));

vi.mock('./utils', async (importOriginal) => ({
  // Leitores de opção (readAcceptPaidTables/readRequireExplicitContact) ficam reais: o teste lê o contrato.
  ...(await importOriginal<typeof import('./utils.js')>()),
  validateReparseMessageIds: vi.fn(() => undefined),
  buildContentIndex: vi.fn(() => new Map()),
  reparseOneMessage: vi.fn(),
  recordImportRun: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../services/duplicateScanTrigger', () => ({
  triggerTableDuplicateScan: vi.fn(async () => undefined),
}));

vi.mock('../../discord/importRunRunner', () => ({
  createImportRun: vi.fn(async () => 'run-1'),
  scheduleImportRun: vi.fn(async () => undefined),
  failInterruptedImportRuns: vi.fn(async () => 0),
}));

vi.mock('./preview', () => ({
  uploadJsonFile: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    (req as unknown as { file: unknown }).file = { buffer: Buffer.from('{}') };
    next();
  },
}));

vi.mock('../../middleware/auth', () => ({
  requireAdmin: [(req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.user = { userId: 'admin-test', role: 'admin' };
    next();
  }],
}));

const mockDb = db as unknown as { selectFrom: Mock };
const mockImport = importDiscordChatExporterJson as unknown as Mock;
const mockReparseOne = reparseOneMessage as unknown as Mock;

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/import-json', importRouter);
  return app;
}

function chain(overrides: Record<string, Mock> = {}) {
  const methods = ['select', 'selectAll', 'where', 'orderBy', 'limit'];
  const result: Record<string, Mock> = {};
  for (const method of methods) result[method] = vi.fn().mockReturnThis();
  return Object.assign(result, overrides);
}

function fakeMessage(id: string) {
  return { discord_message_id: id, discord_channel_id: 'chan-1', status: 'pending', content_raw: 'x' };
}

describe('POST /import-json auto-parse batching (DEB-058-XX)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockReparseOne.mockResolvedValue('parsed');
  });

  it('processes more than 500 importedMessages across multiple batches instead of truncating', async () => {
    const importedMessages = Array.from({ length: 1200 }, (_, i) => ({
      channelId: 'chan-1',
      messageId: `msg-${i}`,
    }));
    mockImport.mockResolvedValue({
      total: 1200, inserted: 1200, updated: 0, ignored: 0, failed: 0, importedMessages,
    });

    // 3 chamadas ao selectFrom esperadas: lotes de 500, 500, 200.
    const batchSizes = [500, 500, 200];
    mockDb.selectFrom.mockImplementation(() => chain({
      execute: vi.fn().mockResolvedValue(
        Array.from({ length: batchSizes[mockDb.selectFrom.mock.calls.length - 1] }, (_, i) => fakeMessage(`m-${i}`)),
      ),
    }));

    const response = await request(makeApp())
      .post('/import-json')
      .send({ autoParse: true, guild: {}, channel: {}, messages: [] });

    // Análise vai para segundo plano: responde 202 antes de processar.
    expect(response.status).toBe(202);
    expect(response.body.data.auto_parse).toBeNull();
    expect(response.body.data.run).toEqual({ id: 'run-1', status: 'running' });
    expect(createImportRun).toHaveBeenCalledWith({ parseTotal: 1200, userId: 'admin-test' });
    expect(scheduleImportRun).toHaveBeenCalledWith('run-1', expect.any(Function), {
      totalMessages: 1200, draftsCreated: 1200, draftsUpdated: 0, messagesIgnored: 0, messagesFailed: 0,
    });
    expect(recordImportRun).not.toHaveBeenCalled();
    expect(mockDb.selectFrom).not.toHaveBeenCalled();

    // A análise agendada processa os 3 lotes e reporta progresso até o total.
    const parse = (scheduleImportRun as unknown as Mock).mock.calls[0][1] as (cb: (p: unknown) => Promise<void>) => Promise<{ total: number; parsed: number }>;
    const onProgress = vi.fn(async (_progress: unknown) => undefined);
    const out = await parse(onProgress);
    expect(mockDb.selectFrom).toHaveBeenCalledTimes(3);
    expect(out.total).toBe(1200);
    expect(out.parsed).toBe(1200);
    expect(onProgress.mock.calls.at(-1)?.[0]).toEqual({ done: 1200, total: 1200, discarded: 0, ignored: 0, errors: 0 });
  });

  it('responde 200 sem run quando autoParse não vem marcado', async () => {
    mockImport.mockResolvedValue({
      total: 2, inserted: 2, updated: 0, ignored: 0, failed: 0,
      importedMessages: [{ channelId: 'c', messageId: 'a' }, { channelId: 'c', messageId: 'b' }],
    });

    const response = await request(makeApp())
      .post('/import-json')
      .send({ guild: {}, channel: {}, messages: [] });

    expect(response.status).toBe(200);
    expect(response.body.data.run).toBeUndefined();
    expect(response.body.data.auto_parse).toBeNull();
    expect(createImportRun).not.toHaveBeenCalled();
    expect(scheduleImportRun).not.toHaveBeenCalled();
  });

  it('responde 200 síncrono quando autoParse vem sem mensagens importadas', async () => {
    mockImport.mockResolvedValue({ total: 0, inserted: 0, updated: 0, ignored: 0, failed: 0, importedMessages: [] });

    const response = await request(makeApp())
      .post('/import-json')
      .send({ autoParse: true, guild: {}, channel: {}, messages: [] });

    expect(response.status).toBe(200);
    expect(response.body.data.auto_parse).toEqual({ total: 0, parsed: 0, discarded: 0, ignored: 0, errors: 0 });
    expect(createImportRun).not.toHaveBeenCalled();
  });

  it('se não consegue criar a rodada, responde 200 com o import, sem análise agendada e registra a métrica', async () => {
    mockImport.mockResolvedValue({
      total: 1, inserted: 1, updated: 0, ignored: 0, failed: 0,
      importedMessages: [{ channelId: 'c', messageId: 'a' }],
    });
    (createImportRun as unknown as Mock).mockRejectedValueOnce(new Error('db caiu'));

    const response = await request(makeApp())
      .post('/import-json')
      .send({ autoParse: true, guild: {}, channel: {}, messages: [] });

    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({ total: 1, inserted: 1, auto_parse: null, run: null });
    expect(scheduleImportRun).not.toHaveBeenCalled();
    expect(recordImportRun).toHaveBeenCalledTimes(1);
  });
});

describe('POST /import-json/file com análise assíncrona', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockReparseOne.mockResolvedValue('parsed');
  });

  it('responde 202 com run e agenda a análise; sem autoParse responde 200', async () => {
    const parsed = { ok: true };
    (parseUploadedJsonBuffer as unknown as Mock).mockReturnValue({ parsed, truncationWarning: undefined });
    mockImport.mockResolvedValue({
      total: 1, inserted: 1, updated: 0, ignored: 0, failed: 0,
      importedMessages: [{ channelId: 'chan-1', messageId: 'msg-1' }],
    });

    const accepted = await request(makeApp())
      .post('/import-json/file')
      .send({ autoParse: true });

    expect(accepted.status).toBe(202);
    expect(accepted.body.data.run).toEqual({ id: 'run-1', status: 'running' });
    expect(scheduleImportRun).toHaveBeenCalledTimes(1);
    // Uma linha por import: o 202 não registra métrica própria (o runner grava na mesma linha).
    expect(recordImportRun).not.toHaveBeenCalled();

    const sync = await request(makeApp())
      .post('/import-json/file')
      .send({ autoParse: false });

    expect(sync.status).toBe(200);
    expect(sync.body.data.run).toBeUndefined();
    expect(recordImportRun).toHaveBeenCalledTimes(1);
  });
});

describe('GET /import-json/runs/:id', () => {
  const RUN_ID = '6f1c2b0e-3d4a-4b5c-8d9e-0f1a2b3c4d5e';

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('200 com o progresso no envelope data', async () => {
    mockDb.selectFrom.mockImplementation(() => chain({
      executeTakeFirst: vi.fn().mockResolvedValue({
        id: RUN_ID, status: 'running', parse_total: 10, parse_done: 4,
        parse_discarded: 1, parse_ignored: 2, parse_errors: 0, drafts_created: 1, error_message: null,
      }),
    }));

    const response = await request(makeApp()).get(`/import-json/runs/${RUN_ID}`);

    expect(response.status).toBe(200);
    expect(response.body.data).toEqual({
      id: RUN_ID, status: 'running', parse_total: 10, parse_done: 4,
      discarded: 1, ignored: 2, errors: 0, parsed: 1, drafts_created: 1, error_message: null,
    });
  });

  it('devolve parsed = parse_done − descartadas − ignoradas − erros', async () => {
    mockDb.selectFrom.mockImplementation(() => chain({
      executeTakeFirst: vi.fn().mockResolvedValue({
        id: RUN_ID, status: 'done', parse_total: 10, parse_done: 10,
        parse_discarded: 3, parse_ignored: 2, parse_errors: 1, drafts_created: 9, error_message: null,
      }),
    }));

    const response = await request(makeApp()).get(`/import-json/runs/${RUN_ID}`);

    expect(response.status).toBe(200);
    expect(response.body.data.parsed).toBe(4);
    expect(response.body.data.drafts_created).toBe(9);
  });

  it('parsed nunca fica negativo quando os contadores excedem parse_done', async () => {
    mockDb.selectFrom.mockImplementation(() => chain({
      executeTakeFirst: vi.fn().mockResolvedValue({
        id: RUN_ID, status: 'running', parse_total: 10, parse_done: 2,
        parse_discarded: 3, parse_ignored: 2, parse_errors: 1, drafts_created: 0, error_message: null,
      }),
    }));

    const response = await request(makeApp()).get(`/import-json/runs/${RUN_ID}`);

    expect(response.body.data.parsed).toBe(0);
  });

  it('404 quando a rodada não existe', async () => {
    mockDb.selectFrom.mockImplementation(() => chain({
      executeTakeFirst: vi.fn().mockResolvedValue(undefined),
    }));

    const response = await request(makeApp()).get(`/import-json/runs/${RUN_ID}`);

    expect(response.status).toBe(404);
  });

  it('400 quando o id não é uuid, sem consultar o banco', async () => {
    const response = await request(makeApp()).get('/import-json/runs/nao-e-uuid');

    expect(response.status).toBe(400);
    expect(mockDb.selectFrom).not.toHaveBeenCalled();
  });
});

describe('POST /import-json/reparse batching (DEB-058-XX)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockReparseOne.mockResolvedValue('parsed');
  });

  it('loops without messageIds until a batch returns fewer than 500 rows', async () => {
    const responses = [
      Array.from({ length: 500 }, (_, i) => fakeMessage(`a-${i}`)),
      Array.from({ length: 300 }, (_, i) => fakeMessage(`b-${i}`)),
    ];
    let call = 0;
    mockDb.selectFrom.mockImplementation(() => chain({
      execute: vi.fn().mockResolvedValue(responses[call++] ?? []),
    }));

    const response = await request(makeApp())
      .post('/import-json/reparse')
      .send({});

    expect(response.status).toBe(200);
    expect(mockDb.selectFrom).toHaveBeenCalledTimes(2);
    expect(response.body.data.total).toBe(800);
    expect(response.body.data.reparsed).toBe(800);
    expect(response.body.data.truncated).toBe(false);
  });

  it('dispara o scan de duplicatas quando o reparse só descarta (rascunho existente sai do conjunto)', async () => {
    mockReparseOne.mockResolvedValue('discarded');
    const responses = [[fakeMessage('d-1')], []];
    let call = 0;
    mockDb.selectFrom.mockImplementation(() => chain({
      execute: vi.fn().mockResolvedValue(responses[call++] ?? []),
    }));

    const response = await request(makeApp())
      .post('/import-json/reparse')
      .send({});

    expect(response.body.data.discarded).toBe(1);
    expect(response.body.data.reparsed).toBe(0);
    expect(triggerTableDuplicateScan).toHaveBeenCalledWith('reparse');
  });

  it('não dispara scan quando o reparse só ignora mensagem', async () => {
    mockReparseOne.mockResolvedValue('ignored');
    const responses = [[fakeMessage('i-1')], []];
    let call = 0;
    mockDb.selectFrom.mockImplementation(() => chain({
      execute: vi.fn().mockResolvedValue(responses[call++] ?? []),
    }));

    const response = await request(makeApp())
      .post('/import-json/reparse')
      .send({});

    expect(response.body.data.ignored).toBe(1);
    expect(triggerTableDuplicateScan).not.toHaveBeenCalled();
  });

  it('stops at the safety cap and reports truncated=true when pending never drops below batch size', async () => {
    mockDb.selectFrom.mockImplementation(() => chain({
      execute: vi.fn().mockResolvedValue(Array.from({ length: 500 }, (_, i) => fakeMessage(`c-${i}`))),
    }));

    const response = await request(makeApp())
      .post('/import-json/reparse')
      .send({});

    expect(response.status).toBe(200);
    expect(mockDb.selectFrom).toHaveBeenCalledTimes(20);
    expect(response.body.data.total).toBe(10000);
    expect(response.body.data.truncated).toBe(true);
  });
});
