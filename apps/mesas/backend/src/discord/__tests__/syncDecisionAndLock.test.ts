import type { Mock } from 'vitest';

vi.mock('../../db', () => ({ db: { selectFrom: vi.fn(), updateTable: vi.fn(), insertInto: vi.fn(), transaction: vi.fn() } }));
vi.mock('../../repositories/tableRepository.js', () => ({
  TableRepository: { createTableWithRelations: vi.fn(async () => ({ id: 'table-new' })) },
}));
vi.mock('../parseLearning.js', () => ({
  recordDraftParseCase: vi.fn(async () => 'case-x'),
  recordParseFeedback: vi.fn(async () => undefined),
  extractDraftScope: vi.fn(() => ({})),
  parseActionFromDraftStatus: vi.fn(() => 'created'),
}));

import { db } from '../../db/index.js';
import { TableRepository } from '../../repositories/tableRepository.js';
import { recordDraftParseCase } from '../parseLearning.js';
import { ArchivedTableDecisionError, DraftStateError } from '../syncHelpers.js';
import { separateTableSourceId } from '../separateTableSourceId.js';
import { syncDiscordDraftToTable } from '../syncDiscordDraftToTable.js';
import { syncImportDraftToTable } from '../../inbox/syncImportDraftToTable.js';

// Chain fake: qualquer método devolve o próprio builder; executeTakeFirst devolve `value`.
function row(value: unknown) {
  const chain: Record<string, unknown> = {};
  for (const method of ['select', 'selectAll', 'where', 'innerJoin', 'orderBy', 'limit', 'values', 'onConflict', 'set', 'returning', 'returningAll']) {
    chain[method] = vi.fn(() => chain);
  }
  chain.executeTakeFirst = vi.fn(async () => value);
  chain.execute = vi.fn(async () => []);
  return chain as Record<string, Mock>;
}

function insertCapture() {
  const values: unknown[] = [];
  const chain: Record<string, unknown> = {};
  chain.values = (v: unknown) => { values.push(v); return chain; };
  chain.onConflict = () => chain;
  chain.execute = async () => [];
  return { chain, values };
}

const payload = {
  table: {
    title: 'Maldição de Strahd', description: 'Texto', system_id: 'sys', type: 'campanha', modality: 'online',
    price_type: 'gratuita', slots_total: 4, host_discord_id: '1', day_of_week: 'to_define', start_time: null,
  },
  source: { author_name: 'Napion' },
  missing_fields: [],
};

const SEPARATE_ID = separateTableSourceId('m1');

function draftRow(extra: Record<string, unknown> = {}) {
  return row({ id: 'd1', status: 'ready', discord_message_id: 'm1', normalized_payload: payload, image_upload_attempts: 0, ...extra });
}

// Transação: trx com as operações que o sync usa; `overrides` troca uma delas (ex.: lookup concorrente).
function trxWith(overrides: Record<string, unknown> = {}) {
  const trx = {
    updateTable: vi.fn(() => row(undefined)),
    insertInto: vi.fn(() => row(undefined)),
    deleteFrom: vi.fn(() => row(undefined)),
    selectNoFrom: vi.fn(() => row(undefined)),
    selectFrom: vi.fn(() => row(undefined)),
    ...overrides,
  };
  vi.mocked(db.transaction).mockReturnValue({ execute: async (fn: (t: unknown) => Promise<unknown>) => fn(trx) } as never);
  return trx;
}

const archivedOriginal = () => row({ id: 'table-archived', title: 'Maldição de Strahd', archived_at: new Date('2026-06-01'), source_id: 'm1' });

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
