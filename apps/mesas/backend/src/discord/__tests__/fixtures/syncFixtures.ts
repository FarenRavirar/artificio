import { vi } from 'vitest';
import { db } from '../../../db/index.js';
import { fakeChain } from '../../../__tests__/fixtures/kyselyFakes.js';
import { separateTableSourceId } from '../../separateTableSourceId.js';

// Fixtures compartilhadas pelos testes de sync (decisão de reimportação, arquivadas).
// Os vi.mock ficam em cada arquivo de teste: o hoisting do vitest só vale para o arquivo que os declara.

export const row = (value: unknown) => fakeChain(value);

export const payload = {
  table: {
    title: 'Maldição de Strahd', description: 'Texto', system_id: 'sys', type: 'campanha', modality: 'online',
    price_type: 'gratuita', slots_total: 4, host_discord_id: '1', day_of_week: 'to_define', start_time: null,
    raw_gm_name: 'Napion',
  },
  source: { author_name: 'Napion' },
  missing_fields: [],
};

export const SEPARATE_ID = separateTableSourceId('m1');

export function draftRow(extra: Record<string, unknown> = {}) {
  return row({ id: 'd1', status: 'ready', discord_message_id: 'm1', normalized_payload: payload, image_upload_attempts: 0, ...extra });
}

// Mesa arquivada com a origem (source_id) da mensagem m1.
export const archivedOriginal = () => row({ id: 'table-archived', title: 'Maldição de Strahd', archived_at: new Date('2026-06-01'), source_id: 'm1' });

// Transação: trx com as operações que o sync usa; `overrides` troca uma delas (ex.: lookup concorrente).
export function trxWith(overrides: Record<string, unknown> = {}) {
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
