import { vi, type Mock } from 'vitest';

// Chain fake de Kysely: métodos devolvem o próprio builder (vi.fn, para inspecionar argumentos);
// executeTakeFirst devolve `first`, execute devolve `rows`.
export function fakeChain(first?: unknown, rows: unknown = []): Record<string, Mock> {
  const builder = {} as Record<string, Mock>;
  for (const method of ['select', 'selectAll', 'where', 'innerJoin', 'leftJoin', 'orderBy', 'limit', 'values', 'onConflict', 'set', 'returning', 'returningAll', 'forUpdate']) {
    builder[method] = vi.fn(() => builder);
  }
  builder.execute = vi.fn(async () => rows);
  builder.executeTakeFirst = vi.fn(async () => first);
  return builder;
}

// Captura o que foi passado para values(); execute resolve vazio.
export function insertCapture() {
  const values: unknown[] = [];
  const chain: Record<string, unknown> = {};
  chain.values = (v: unknown) => { values.push(v); return chain; };
  chain.onConflict = () => chain;
  chain.execute = async () => [];
  return { chain, values };
}
