import type { Mock } from 'vitest';

vi.mock('../../db', () => ({ db: { selectFrom: vi.fn(), updateTable: vi.fn(), insertInto: vi.fn(), transaction: vi.fn() } }));
vi.mock('../../repositories/tableRepository.js', () => ({
  TableRepository: { createTableWithRelations: vi.fn(async () => ({ id: 'table-new' })) },
}));

import { db } from '../../db/index.js';
import { TableRepository } from '../../repositories/tableRepository.js';
import { ArchivedTableDecisionError, DraftStateError } from '../syncHelpers.js';
import { separateTableSourceId } from '../separateTableSourceId.js';
import { syncDiscordDraftToTable } from '../syncDiscordDraftToTable.js';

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

// Transação do UPDATE do rascunho (fim do sync): chain genérica, sem falhar.
function okTransaction() {
  const trx = {
    updateTable: vi.fn(() => row(undefined)),
    insertInto: vi.fn(() => row(undefined)),
    deleteFrom: vi.fn(() => row(undefined)),
    // Lock por mensagem (selectNoFrom) e lookup refeito dentro da criação: sem mesa concorrente.
    selectNoFrom: vi.fn(() => row(undefined)),
    selectFrom: vi.fn(() => row(undefined)),
  };
  vi.mocked(db.transaction).mockReturnValue({ execute: async (fn: (t: unknown) => Promise<unknown>) => fn(trx) } as never);
  return trx;
}

// Mesa arquivada com a mesma origem (source_id) da mensagem reimportada.
describe('reimportação de mensagem de mesa arquivada', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('gera o aviso (ArchivedTableDecisionError), não altera a mesa e registra o caso em Duplicatas', async () => {
    const capture = insertCapture();
    (db.selectFrom as Mock)
      .mockReturnValueOnce(row({ id: 'd1', status: 'ready', discord_message_id: 'm1', normalized_payload: payload }))
      .mockReturnValueOnce(row({ id: 'm1' }))
      .mockReturnValueOnce(row({ id: 'table-archived', title: 'Maldição de Strahd', archived_at: new Date('2026-06-01'), source_id: 'm1' }))
      // Decisão já gravada para o par mesa x rascunho: nenhuma (o aviso é novo).
      .mockReturnValueOnce(row(undefined))
      .mockReturnValueOnce(row({ id: 'case-1' }))
      // Status da decisão lido depois do upsert: sem decisão ainda, segue o aviso.
      .mockReturnValueOnce(row({ status: 'candidate' }));
    (db.insertInto as Mock).mockImplementation(() => capture.chain);

    const error = await syncDiscordDraftToTable('d1').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ArchivedTableDecisionError);
    expect(error).toBeInstanceOf(DraftStateError);
    expect((error as Error).message).toContain('Maldição de Strahd');
    expect((error as Error).message).toContain('A mesa e o rascunho não foram alterados');
    expect((error as Error).message).toContain('cria uma mesa nova separada');
    // Nenhuma escrita em tables nem em drafts: o UPDATE silencioso não roda mais.
    expect(db.updateTable).not.toHaveBeenCalled();
    expect(db.transaction).not.toHaveBeenCalled();
    expect(TableRepository.createTableWithRelations).not.toHaveBeenCalled();
    // Aviso: linha de decisão draft x mesa arquivada, marcada como reimportação.
    expect(db.insertInto).toHaveBeenCalledWith('table_duplicate_candidates');
    expect(capture.values[0]).toMatchObject({
      table_id: 'table-archived',
      candidate_parse_case_id: 'case-1',
      signals_json: { kind: 'reimport_archived', draft_id: 'd1' },
    });
  });

  it('mesa ativa com a mesma origem não gera aviso de decisão', async () => {
    (db.selectFrom as Mock)
      .mockReturnValueOnce(row({ id: 'd1', status: 'ready', discord_message_id: 'm1', normalized_payload: payload }))
      .mockReturnValueOnce(row({ id: 'm1' }))
      .mockReturnValueOnce(row({ id: 'table-active', title: 'Maldição de Strahd', archived_at: null, source_id: 'm1' }))
      // Sem "Não é duplicata" gravado para o rascunho: a original segue o UPDATE normal.
      .mockReturnValueOnce(row(undefined));
    (db.transaction as Mock).mockReturnValue({ execute: async () => { throw new Error('transação alcançada'); } });

    const error = await syncDiscordDraftToTable('d1').catch((e: unknown) => e);

    // Chegou à transação de UPDATE da mesa (o mock a interrompe), sem passar pelo aviso.
    expect(db.transaction).toHaveBeenCalled();
    expect((error as Error).message).toBe('transação alcançada');
    expect(error).not.toBeInstanceOf(ArchivedTableDecisionError);
    expect(db.insertInto).not.toHaveBeenCalled();
  });

  it('"Não é duplicata" gravado: cria a mesa nova com source_id próprio; a arquivada não é escrita', async () => {
    const lookup = row({ id: 'table-archived', title: 'Maldição de Strahd', archived_at: new Date('2026-06-01'), source_id: 'm1' });
    (db.selectFrom as Mock)
      .mockReturnValueOnce(row({ id: 'd1', status: 'ready', discord_message_id: 'm1', normalized_payload: payload }))
      .mockReturnValueOnce(row({ id: 'm1' }))
      .mockReturnValueOnce(lookup)
      // Decisão gravada num caso do rascunho: vale sem criar caso nem aviso novo.
      .mockReturnValueOnce(row({ status: 'rejected_duplicate', parse_case_id: 'case-1' }));
    (db.insertInto as Mock).mockImplementation(() => row(undefined));
    const trx = okTransaction();

    const result = await syncDiscordDraftToTable('d1');

    expect(result).toEqual({ tableId: 'table-new', created: true });
    expect(TableRepository.createTableWithRelations).toHaveBeenCalledWith(
      expect.objectContaining({ source_id: SEPARATE_ID, status: 'draft', origin: 'imported' }),
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );
    // A arquivada não entra em UPDATE; o rascunho vira synced apontando para a mesa nova.
    expect(db.updateTable).not.toHaveBeenCalledWith('tables');
    expect(trx.updateTable).toHaveBeenCalledWith('discord_import_table_drafts');
  });

  it('mesa nova já arquivada: aviso sem prometer mesa nova (DraftStateError) e marca separate_table no caso', async () => {
    const capture = insertCapture();
    (db.selectFrom as Mock)
      .mockReturnValueOnce(row({ id: 'd1', status: 'ready', discord_message_id: 'm1', normalized_payload: payload }))
      .mockReturnValueOnce(row({ id: 'm1' }))
      .mockReturnValueOnce(row({ id: 'table-new', title: 'Maldição de Strahd', archived_at: new Date('2026-06-02'), source_id: SEPARATE_ID }))
      .mockReturnValueOnce(row(undefined))
      .mockReturnValueOnce(row({ id: 'case-3' }))
      .mockReturnValueOnce(row({ status: 'candidate' }));
    (db.insertInto as Mock).mockImplementation(() => capture.chain);

    const error = await syncDiscordDraftToTable('d1').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(DraftStateError);
    expect(error).not.toBeInstanceOf(ArchivedTableDecisionError);
    expect((error as Error).message).toContain('Desarquive-a');
    expect(capture.values[0]).toMatchObject({ signals_json: { kind: 'reimport_archived', separate_table: true } });
    expect(TableRepository.createTableWithRelations).not.toHaveBeenCalled();
  });

  it('re-sync: a consulta de mesa procura a identidade nova antes da arquivada', async () => {
    (db.selectFrom as Mock)
      .mockReturnValueOnce(row({ id: 'd1', status: 'ready', discord_message_id: 'm1', normalized_payload: payload }))
      .mockReturnValueOnce(row({ id: 'm1' }))
      .mockReturnValueOnce(row({ id: 'table-new', title: 'Maldição de Strahd', archived_at: null, source_id: SEPARATE_ID }));
    (db.transaction as Mock).mockReturnValue({ execute: async () => { throw new Error('transação alcançada'); } });

    const error = await syncDiscordDraftToTable('d1').catch((e: unknown) => e);

    // Mesa nova não arquivada: segue o UPDATE normal dela, sem aviso nem nova mesa.
    expect((error as Error).message).toBe('transação alcançada');
    expect(TableRepository.createTableWithRelations).not.toHaveBeenCalled();
    expect(db.insertInto).not.toHaveBeenCalled();
    const lookupSelect = vi.mocked(db.selectFrom).mock.results[2]?.value as Record<string, Mock>;
    expect(lookupSelect.where).toHaveBeenCalledWith('source_id', 'in', ['m1', SEPARATE_ID]);
  });

  it('re-sync com a mesa nova arquivada e decisão "Não é duplicata": não cria terceira mesa', async () => {
    const capture = insertCapture();
    (db.selectFrom as Mock)
      .mockReturnValueOnce(row({ id: 'd1', status: 'ready', discord_message_id: 'm1', normalized_payload: payload }))
      .mockReturnValueOnce(row({ id: 'm1' }))
      .mockReturnValueOnce(row({ id: 'table-new', title: 'Maldição de Strahd', archived_at: new Date('2026-06-02'), source_id: SEPARATE_ID }))
      .mockReturnValueOnce(row({ status: 'rejected_duplicate', parse_case_id: 'case-2' }));
    (db.insertInto as Mock).mockImplementation(() => capture.chain);

    const error = await syncDiscordDraftToTable('d1').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(DraftStateError);
    expect((error as Error).message).toContain('Desarquive-a');
    expect(TableRepository.createTableWithRelations).not.toHaveBeenCalled();
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it('rascunho sem caso de parse: cria o caso; se não consegue gravar, DraftStateError sem prometer decisão', async () => {
    const capture = insertCapture();
    (db.selectFrom as Mock)
      .mockReturnValueOnce(row({ id: 'd1', status: 'ready', discord_message_id: 'm1', normalized_payload: payload }))
      .mockReturnValueOnce(row({ id: 'm1' }))
      .mockReturnValueOnce(row({ id: 'table-archived', title: 'Maldição de Strahd', archived_at: new Date('2026-06-01'), source_id: 'm1' }))
      .mockReturnValueOnce(row(undefined))
      .mockReturnValueOnce(row(undefined));
    // Insert do caso falha (chain sem returning): recordParseCase devolve null.
    (db.insertInto as Mock).mockImplementation(() => capture.chain);

    const error = await syncDiscordDraftToTable('d1').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(DraftStateError);
    expect(error).not.toBeInstanceOf(ArchivedTableDecisionError);
    expect((error as Error).message).toContain('não pôde ser registrado');
    expect((error as Error).message).not.toContain('Decida em Duplicatas');
    // Nenhuma linha de decisão (candidato) foi inserida, e a mesa não foi alterada.
    expect(db.insertInto).not.toHaveBeenCalledWith('table_duplicate_candidates');
    expect(db.updateTable).not.toHaveBeenCalled();
  });
});

describe('separateTableSourceId', () => {
  it('é determinístico, UUID válido e nunca igual ao id da mensagem', () => {
    const id = separateTableSourceId('6f1d2c3a-0000-4000-8000-000000000001');
    expect(id).toBe(separateTableSourceId('6f1d2c3a-0000-4000-8000-000000000001'));
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(id).not.toBe('6f1d2c3a-0000-4000-8000-000000000001');
  });

  it('mensagens diferentes geram identidades diferentes', () => {
    expect(separateTableSourceId('m1')).not.toBe(separateTableSourceId('m2'));
  });
});
