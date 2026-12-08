import type { Mock } from 'vitest';

// getExecutor: isCoverAssetInUse executa SQL cru (sql`...`.execute(db)); o executor devolve "capa sem outro uso".
vi.mock('../../db', () => ({
  db: {
    selectFrom: vi.fn(),
    updateTable: vi.fn(),
    insertInto: vi.fn(),
    transaction: vi.fn(),
    getExecutor: vi.fn(() => ({
      transformQuery: (node: unknown) => node,
      compileQuery: () => ({ sql: '', parameters: [] }),
      executeQuery: vi.fn(async () => ({ rows: [{ in_use: false }] })),
    })),
  },
}));
vi.mock('../../repositories/tableRepository.js', () => ({
  TableRepository: { createTableWithRelations: vi.fn(async () => ({ id: 'table-new' })) },
}));
// ensureDraftParseCase é substituída: a versão real chama recordDraftParseCase pelo binding interno do módulo,
// que este mock não alcança. A consulta de caso existente é a mesma (uma selectFrom na fila do db mockado).
vi.mock('../parseLearning.js', () => ({
  ensureDraftParseCase: vi.fn(async (
    draft: { id: string; status: string },
    payload: unknown,
    messageRow: Record<string, unknown>,
    messageFk: string,
  ) => {
    const existing = await (db.selectFrom as Mock)('discord_parse_cases')
      .select(['id']).where('draft_id', '=', draft.id).orderBy('created_at', 'desc').limit(1).executeTakeFirst();
    if (existing) return (existing as { id: string }).id;
    // Mapeamento de id da mensagem (Discord x inbox) espelhado de parseLearning.ensureDraftParseCase.
    const isInbox = messageFk === 'import_message_id';
    return recordDraftParseCase({
      message: messageRow as never,
      draftId: draft.id,
      discordMessageId: isInbox ? null : undefined,
      importMessageId: isInbox ? String(messageRow.id) : undefined,
      deterministicResult: payload as never,
      finalResult: payload as never,
      finalAction: 'draft',
    });
  }),
  recordDraftParseCase: vi.fn(async () => 'case-x'),
  recordParseFeedback: vi.fn(async () => undefined),
  extractDraftScope: vi.fn(() => ({})),
  parseActionFromDraftStatus: vi.fn(() => 'created'),
}));

vi.mock('../uploadDiscordImage.js', () => ({
  uploadDiscordImageToCloudinary: vi.fn(async () => ({ status: 'success', url: 'https://res.test/loser.jpg', public_id: 'loser-pub', error: null })),
}));
vi.mock('@artificio/media', () => ({ destroyAssetResult: vi.fn(async () => true) }));

import { db } from '../../db/index.js';
import { destroyAssetResult } from '@artificio/media';
import { TableRepository } from '../../repositories/tableRepository.js';
import { recordDraftParseCase } from '../parseLearning.js';
import { ArchivedTableDecisionError, DraftStateError } from '../syncHelpers.js';
import { syncDiscordDraftToTable } from '../syncDiscordDraftToTable.js';
import { syncImportDraftToTable } from '../../inbox/syncImportDraftToTable.js';
import { insertCapture } from '../../__tests__/fixtures/kyselyFakes.js';
import { SEPARATE_ID, archivedOriginal, draftRow, payload, row, trxWith } from './fixtures/syncFixtures.js';

describe('decisão de reimportação persistida (item 1)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('"Não é duplicata" gravado + original desarquivada: sync posterior cria mesa nova e não escreve na original', async () => {
    (db.selectFrom as Mock)
      .mockReturnValueOnce(draftRow())
      .mockReturnValueOnce(row({ id: 'm1' }))
      .mockReturnValueOnce(row({ id: 'table-original', title: 'Maldição de Strahd', archived_at: null, source_id: 'm1' }))
      .mockReturnValueOnce(row({ status: 'rejected_duplicate', parse_case_id: 'case-1' }));
    const trx = trxWith();

    const result = await syncDiscordDraftToTable('d1');

    expect(result).toEqual({ tableId: 'table-new', created: true });
    expect(TableRepository.createTableWithRelations).toHaveBeenCalledWith(
      expect.objectContaining({ source_id: SEPARATE_ID }),
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );
    expect(db.updateTable).not.toHaveBeenCalledWith('tables');
    expect(trx.updateTable).not.toHaveBeenCalledWith('tables');
    // Inserção na transação do lock (sem conexão extra): último argumento é o trx da criação.
    expect(vi.mocked(TableRepository.createTableWithRelations).mock.calls[0]?.[3]).toBe(trx);
  });

  it('reparse com caso novo sem decisão: a decisão do caso anterior vale, sem consulta restrita ao caso mais novo', async () => {
    const decisionLookup = row({ status: 'rejected_duplicate', parse_case_id: 'case-old' });
    (db.selectFrom as Mock)
      .mockReturnValueOnce(draftRow())
      .mockReturnValueOnce(row({ id: 'm1' }))
      .mockReturnValueOnce(archivedOriginal())
      .mockReturnValueOnce(decisionLookup);
    trxWith();

    await syncDiscordDraftToTable('d1');

    expect(decisionLookup.where).toHaveBeenCalledWith('parse_case.draft_id', '=', 'd1');
    expect(decisionLookup.where).not.toHaveBeenCalledWith('candidate.candidate_parse_case_id', '=', expect.anything());
    expect(db.insertInto).not.toHaveBeenCalled();
    expect(TableRepository.createTableWithRelations).toHaveBeenCalledWith(
      expect.objectContaining({ source_id: SEPARATE_ID }),
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );
  });

  it('decisão explícita sem registro no caso decidido: recusa sem efeito', async () => {
    const explicitLookup = row(undefined);
    (db.selectFrom as Mock)
      .mockReturnValueOnce(draftRow())
      .mockReturnValueOnce(row({ id: 'm1' }))
      .mockReturnValueOnce(archivedOriginal())
      .mockReturnValueOnce(explicitLookup);
    trxWith();

    const error = await syncDiscordDraftToTable('d1', { reimportDecision: { mode: 'separate', parseCaseId: 'case-9' } })
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(DraftStateError);
    expect((error as Error).message).toContain('não está registrada');
    expect(explicitLookup.where).toHaveBeenCalledWith('candidate.candidate_parse_case_id', '=', 'case-9');
    expect(db.insertInto).not.toHaveBeenCalled();
    expect(db.transaction).not.toHaveBeenCalled();
    expect(TableRepository.createTableWithRelations).not.toHaveBeenCalled();
  });

  it('decisão explícita "separate" registrada no caso decidido: cria a mesa nova separada', async () => {
    (db.selectFrom as Mock)
      .mockReturnValueOnce(draftRow())
      .mockReturnValueOnce(row({ id: 'm1' }))
      .mockReturnValueOnce(archivedOriginal())
      .mockReturnValueOnce(row({ status: 'rejected_duplicate', parse_case_id: 'case-9' }));
    trxWith();

    const result = await syncDiscordDraftToTable('d1', { reimportDecision: { mode: 'separate', parseCaseId: 'case-9' } });

    expect(result).toEqual({ tableId: 'table-new', created: true });
    expect(TableRepository.createTableWithRelations).toHaveBeenCalledWith(
      expect.objectContaining({ source_id: SEPARATE_ID }),
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );
  });
});

describe('criação concorrente da mesma mensagem (item 2)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('trava a mensagem antes do lookup; quem perde reutiliza a mesa criada pela outra sincronização', async () => {
    (db.selectFrom as Mock)
      .mockReturnValueOnce(draftRow())
      .mockReturnValueOnce(row({ id: 'm1' }))
      .mockReturnValueOnce(row(undefined));
    const trx = trxWith({ selectFrom: vi.fn(() => row({ id: 'table-raced', archived_at: null })) });

    const result = await syncDiscordDraftToTable('d1');

    expect(result).toEqual({ tableId: 'table-raced', created: false });
    expect(TableRepository.createTableWithRelations).not.toHaveBeenCalled();
    expect(trx.selectNoFrom).toHaveBeenCalledTimes(1);
    expect(trx.selectNoFrom.mock.invocationCallOrder[0]).toBeLessThan(trx.selectFrom.mock.invocationCallOrder[0]);
    expect(trx.updateTable).toHaveBeenCalledWith('discord_import_table_drafts');
  });

  it('mesa criada pela outra sincronização já arquivada: recusa e pede nova sincronização, sem criar outra', async () => {
    (db.selectFrom as Mock)
      .mockReturnValueOnce(draftRow())
      .mockReturnValueOnce(row({ id: 'm1' }))
      .mockReturnValueOnce(row(undefined));
    trxWith({ selectFrom: vi.fn(() => row({ id: 'table-raced', archived_at: new Date('2026-06-02') })) });

    const error = await syncDiscordDraftToTable('d1').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(DraftStateError);
    expect((error as Error).message).toContain('sincronize de novo');
    expect(TableRepository.createTableWithRelations).not.toHaveBeenCalled();
  });
});

// Texto de todas as cláusulas where/set de um builder fake, incluindo SQL cru (sql`...`) já como nó.
const sqlText = (calls: unknown[][]) => JSON.stringify(calls.flat().map((a) =>
  a && typeof a === 'object' && 'toOperationNode' in a ? (a as { toOperationNode: () => unknown }).toOperationNode() : a));

describe('decisão de reimportação: só decisão de reimportação vale (item 1)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('decisão genérica do scan no mesmo par não autoriza atualizar: a leitura filtra kind reimport_archived e o caso vira candidato pendente', async () => {
    const decisionLookup = row(undefined);
    (db.selectFrom as Mock)
      .mockReturnValueOnce(draftRow())
      .mockReturnValueOnce(row({ id: 'm1' }))
      .mockReturnValueOnce(archivedOriginal())
      .mockReturnValueOnce(decisionLookup)
      .mockReturnValueOnce(row(undefined))
      .mockReturnValueOnce(row({ status: 'candidate' }));
    (db.insertInto as Mock).mockImplementation(() => insertCapture().chain);
    trxWith();

    const error = await syncDiscordDraftToTable('d1').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ArchivedTableDecisionError);
    expect(sqlText(decisionLookup.where.mock.calls)).toContain('reimport_archived');
    expect(db.insertInto).toHaveBeenCalledWith('table_duplicate_candidates');
    expect(TableRepository.createTableWithRelations).not.toHaveBeenCalled();
    expect(db.updateTable).not.toHaveBeenCalledWith('tables');
  });
});

describe('"Atualizar existente" recusa alvo diferente do decidido (item 5)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    ['outra mesa encontrada', row({ id: 'table-other', title: 'Outra', archived_at: null, source_id: 'm1' })],
    ['nenhuma mesa encontrada', row(undefined)],
  ])('%s: recusa antes de qualquer escrita e de qualquer upload', async (_label, targetLookup) => {
    (db.selectFrom as Mock)
      .mockReturnValueOnce(draftRow())
      .mockReturnValueOnce(row({ id: 'm1' }))
      .mockReturnValueOnce(targetLookup);
    trxWith();

    const error = await syncDiscordDraftToTable('d1', {
      acceptArchivedUpdate: true,
      reimportDecision: { mode: 'update', parseCaseId: 'case-1', tableId: 'table-archived' },
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(DraftStateError);
    expect((error as Error).message).toContain('mudou');
    expect(db.transaction).not.toHaveBeenCalled();
    expect(db.updateTable).not.toHaveBeenCalled();
    expect(TableRepository.createTableWithRelations).not.toHaveBeenCalled();
  });
});

describe('claim pendente de "Atualizar existente": claim preso (item 1)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const pendingClaimRow = (ageMs: number) => row({
    status: 'update_existing',
    parse_case_id: 'case-1',
    signals_json: { kind: 'reimport_archived', claim_pending: true },
    updated_at: new Date(Date.now() - ageMs),
  });

  it('claim recente: sync comum recusa e não reverte nada', async () => {
    (db.selectFrom as Mock)
      .mockReturnValueOnce(draftRow())
      .mockReturnValueOnce(row({ id: 'm1' }))
      .mockReturnValueOnce(archivedOriginal())
      .mockReturnValueOnce(pendingClaimRow(60_000));
    trxWith();

    const error = await syncDiscordDraftToTable('d1').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(DraftStateError);
    expect((error as Error).message).toContain('ainda está sendo aplicada');
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it('claim velho (processo caiu): devolve a candidate sob o lock e segue como pendente comum', async () => {
    (db.selectFrom as Mock)
      .mockReturnValueOnce(draftRow())
      .mockReturnValueOnce(row({ id: 'm1' }))
      .mockReturnValueOnce(archivedOriginal())
      .mockReturnValueOnce(pendingClaimRow(20 * 60_000))
      .mockReturnValueOnce(row(undefined))
      .mockReturnValueOnce(row({ status: 'candidate' }));
    (db.insertInto as Mock).mockImplementation(() => insertCapture().chain);
    const trx = trxWith({ updateTable: vi.fn(() => row({ numUpdatedRows: BigInt(1) })) });

    const error = await syncDiscordDraftToTable('d1').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ArchivedTableDecisionError);
    expect(trx.selectNoFrom).toHaveBeenCalled();
    expect(trx.updateTable).toHaveBeenCalledWith('table_duplicate_candidates');
    expect(TableRepository.createTableWithRelations).not.toHaveBeenCalled();
  });
});

describe('corrida perdida na criação: capa (item 2)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('o rascunho recebe a capa da mesa vencedora; a capa desta rodada é destruída e o handle só sai depois', async () => {
    const withCoverSource = { ...payload, table: { ...payload.table, cover_url_source: 'https://cdn.discordapp.test/a.png' } };
    (db.selectFrom as Mock)
      .mockReturnValueOnce(draftRow({ normalized_payload: withCoverSource }))
      .mockReturnValueOnce(row({ id: 'm1' }))
      .mockReturnValueOnce(row(undefined))
      // getDiscordBotToken (upload) consome uma consulta antes do destroyUnusedCover.
      .mockReturnValueOnce(row(undefined));
    (db.updateTable as Mock).mockImplementation(() => row(undefined));
    const draftSet = row(undefined);
    trxWith({
      selectFrom: vi.fn(() => row({ id: 'table-raced', archived_at: null, cover_url: 'https://res.test/winner.jpg' })),
      updateTable: vi.fn(() => draftSet),
    });

    const result = await syncDiscordDraftToTable('d1');

    expect(result).toEqual({ tableId: 'table-raced', created: false });
    expect(TableRepository.createTableWithRelations).not.toHaveBeenCalled();
    const finalSet = draftSet.set.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(finalSet.normalized_payload).toMatchObject({ table: { cover_url: 'https://res.test/winner.jpg' } });
    // Handle não é zerado na transação final: a capa da rodada ainda precisa ser destruída.
    expect(finalSet).not.toHaveProperty('cover_public_id');
    expect(destroyAssetResult).toHaveBeenCalledWith('loser-pub');
    expect(db.updateTable).toHaveBeenCalledWith('discord_import_table_drafts');
  });

  it('corrida com o mesmo asset (hash igual, overwrite:false): não destrói a capa da vencedora e zera o handle', async () => {
    const withCoverSource = { ...payload, table: { ...payload.table, cover_url_source: 'https://cdn.discordapp.test/a.png' } };
    (db.selectFrom as Mock)
      .mockReturnValueOnce(draftRow({ normalized_payload: withCoverSource }))
      .mockReturnValueOnce(row({ id: 'm1' }))
      .mockReturnValueOnce(row(undefined))
      .mockReturnValueOnce(row(undefined));
    (db.updateTable as Mock).mockImplementation(() => row(undefined));
    const draftSet = row(undefined);
    trxWith({
      selectFrom: vi.fn(() => row({ id: 'table-raced', archived_at: null, cover_url: 'https://res.test/v1/loser-pub.jpg' })),
      updateTable: vi.fn(() => draftSet),
    });

    const result = await syncDiscordDraftToTable('d1');

    expect(result).toEqual({ tableId: 'table-raced', created: false });
    const finalSet = draftSet.set.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(finalSet).toHaveProperty('cover_public_id', null);
    expect(destroyAssetResult).not.toHaveBeenCalled();
  });
});

describe('caso de parse do rascunho do inbox (item 3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('grava import_message_id com o id da mensagem inbox e discord_message_id nulo', async () => {
    (db.selectFrom as Mock)
      .mockReturnValueOnce(row({ id: 'd1', status: 'ready', discord_message_id: null, import_message_id: 'imp-1', normalized_payload: payload, image_upload_attempts: 0 }))
      .mockReturnValueOnce(row({ id: 'imp-1' }))
      .mockReturnValueOnce(row({ id: 'table-archived', title: 'Maldição de Strahd', archived_at: new Date('2026-06-01'), source_id: 'imp-1' }))
      .mockReturnValueOnce(row(undefined))
      .mockReturnValueOnce(row(undefined))
      .mockReturnValueOnce(row({ status: 'candidate' }));
    (db.insertInto as Mock).mockImplementation(() => insertCapture().chain);

    const error = await syncImportDraftToTable('d1').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ArchivedTableDecisionError);
    expect(recordDraftParseCase).toHaveBeenCalledWith(expect.objectContaining({
      draftId: 'd1',
      discordMessageId: null,
      importMessageId: 'imp-1',
    }));
  });
});
