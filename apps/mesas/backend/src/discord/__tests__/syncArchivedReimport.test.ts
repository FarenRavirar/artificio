import type { Mock } from 'vitest';

vi.mock('../../db', () => ({ db: { selectFrom: vi.fn(), updateTable: vi.fn(), insertInto: vi.fn(), transaction: vi.fn() } }));

import { db } from '../../db/index.js';
import { ArchivedTableDecisionError, DraftStateError } from '../syncHelpers.js';
import { syncDiscordDraftToTable } from '../syncDiscordDraftToTable.js';

function row(value: unknown) {
  const chain = { select: () => chain, selectAll: () => chain, where: () => chain, innerJoin: () => chain, orderBy: () => chain, limit: () => chain, executeTakeFirst: async () => value };
  return chain;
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
      .mockReturnValueOnce(row({ id: 'table-archived', title: 'Maldição de Strahd', archived_at: new Date('2026-06-01') }))
      .mockReturnValueOnce(row({ id: 'case-1' }))
      // Status da decisão lido depois do upsert: sem decisão ainda, segue o aviso.
      .mockReturnValueOnce(row({ status: 'candidate' }));
    (db.insertInto as Mock).mockImplementation(() => capture.chain);

    const error = await syncDiscordDraftToTable('d1').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ArchivedTableDecisionError);
    expect(error).toBeInstanceOf(DraftStateError);
    expect((error as Error).message).toContain('Maldição de Strahd');
    expect((error as Error).message).toContain('A mesa e o rascunho não foram alterados');
    // Nenhuma escrita em tables nem em drafts: o UPDATE silencioso não roda mais.
    expect(db.updateTable).not.toHaveBeenCalled();
    expect(db.transaction).not.toHaveBeenCalled();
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
      .mockReturnValueOnce(row({ id: 'table-active', title: 'Maldição de Strahd', archived_at: null }));
    (db.transaction as Mock).mockReturnValue({ execute: async () => { throw new Error('transação alcançada'); } });

    const error = await syncDiscordDraftToTable('d1').catch((e: unknown) => e);

    // Chegou à transação de UPDATE da mesa (o mock a interrompe), sem passar pelo aviso.
    expect(db.transaction).toHaveBeenCalled();
    expect((error as Error).message).toBe('transação alcançada');
    expect(error).not.toBeInstanceOf(ArchivedTableDecisionError);
    expect(db.insertInto).not.toHaveBeenCalled();
  });

  it('decisão "Não é duplicata" já gravada: erro claro, sem pedir decisão de novo', async () => {
    const capture = insertCapture();
    (db.selectFrom as Mock)
      .mockReturnValueOnce(row({ id: 'd1', status: 'ready', discord_message_id: 'm1', normalized_payload: payload }))
      .mockReturnValueOnce(row({ id: 'm1' }))
      .mockReturnValueOnce(row({ id: 'table-archived', title: 'Maldição de Strahd', archived_at: new Date('2026-06-01') }))
      .mockReturnValueOnce(row({ id: 'case-1' }))
      .mockReturnValueOnce(row({ status: 'rejected_duplicate' }));
    (db.insertInto as Mock).mockImplementation(() => capture.chain);

    const error = await syncDiscordDraftToTable('d1').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(DraftStateError);
    expect(error).not.toBeInstanceOf(ArchivedTableDecisionError);
    expect((error as Error).message).toContain('"Não é duplicata" já foi registrada');
    expect((error as Error).message).not.toContain('Decida em Duplicatas');
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it('rascunho sem caso de parse: cria o caso; se não consegue gravar, DraftStateError sem prometer decisão', async () => {
    const capture = insertCapture();
    (db.selectFrom as Mock)
      .mockReturnValueOnce(row({ id: 'd1', status: 'ready', discord_message_id: 'm1', normalized_payload: payload }))
      .mockReturnValueOnce(row({ id: 'm1' }))
      .mockReturnValueOnce(row({ id: 'table-archived', title: 'Maldição de Strahd', archived_at: new Date('2026-06-01') }))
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
