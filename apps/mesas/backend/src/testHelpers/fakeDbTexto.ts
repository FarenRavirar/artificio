import { randomUUID } from 'node:crypto';

// Banco em memória para testes de rota com o motor real (spec 108 §7.6 aceite 4).
// Só o banco é dublê: parser, normalização, dedup e sync rodam de verdade.
// Cobre o subconjunto do Kysely usado pelo caminho de texto colado; operador não
// suportado vale como verdadeiro (lenient), então o teste precisa checar o efeito.

type Row = Record<string, unknown>;
type Cond = [string, string, unknown];

const tables: Record<string, Row[]> = {};

function rowsOf(table: string): Row[] {
  tables[table] ??= [];
  return tables[table];
}

function matches(row: Row, conds: Cond[]): boolean {
  return conds.every(([col, op, val]) => {
    const v = row[col];
    if (op === '=' || op === 'is') return v === val;
    if (op === '<>' || op === '!=' || op === 'is not') return v !== val;
    if (op === 'in') return Array.isArray(val) && val.includes(v);
    if (op === 'not in') return !(Array.isArray(val) && val.includes(v));
    return true;
  });
}

function builder(table: string) {
  const conds: Cond[] = [];
  let mode: 'select' | 'insert' | 'update' | 'delete' = 'select';
  let payload: Row | null = null;
  let limitN: number | undefined;

  const run = (first: boolean): unknown => {
    if (mode === 'insert') {
      const row: Row = { id: randomUUID(), created_at: new Date(), ...payload };
      rowsOf(table).push(row);
      return first ? row : [row];
    }
    const hit = rowsOf(table).filter((r) => matches(r, conds));
    if (mode === 'update') {
      for (const r of hit) Object.assign(r, payload);
      return first ? hit[0] : hit;
    }
    if (mode === 'delete') {
      tables[table] = rowsOf(table).filter((r) => !hit.includes(r));
      return { numDeletedRows: BigInt(hit.length) };
    }
    const out = limitN === undefined ? hit : hit.slice(0, limitN);
    return first ? out[0] : out;
  };

  const b: Record<string, unknown> = {
    select: () => b,
    selectAll: () => b,
    orderBy: () => b,
    offset: () => b,
    innerJoin: () => b,
    leftJoin: () => b,
    groupBy: () => b,
    returning: () => b,
    returningAll: () => b,
    where(col: unknown, op?: string, val?: unknown) {
      if (typeof col === 'string') conds.push([col, op ?? '=', val]);
      return b;
    },
    limit(n: number) {
      limitN = n;
      return b;
    },
    values(v: Row) {
      mode = 'insert';
      payload = v;
      return b;
    },
    set(v: Row) {
      mode = 'update';
      payload = v;
      return b;
    },
    onConflict(cb?: (oc: unknown) => unknown) {
      if (cb) cb(new Proxy({}, { get: () => () => b }));
      return b;
    },
    execute: async () => run(false),
    executeTakeFirst: async () => run(true),
    executeTakeFirstOrThrow: async () => {
      const r = run(true);
      if (!r) throw new Error(`fakeDb: ${table} sem linha`);
      return r;
    },
  };
  return { b, setMode: (m: 'delete') => { mode = m; } };
}

export const fakeDb = {
  selectFrom: (table: string) => builder(table).b,
  insertInto: (table: string) => builder(table).b,
  updateTable: (table: string) => builder(table).b,
  deleteFrom: (table: string) => {
    const { b, setMode } = builder(table);
    setMode('delete');
    return b;
  },
  transaction: () => ({
    execute: async (cb: (trx: unknown) => unknown) => cb(fakeDb),
  }),
};

/** Lê as linhas gravadas em uma tabela (asserções do teste). */
export function linhas(table: string): Row[] {
  return rowsOf(table);
}

/** Esvazia todas as tabelas entre os testes. */
export function limparBanco(): void {
  for (const k of Object.keys(tables)) delete tables[k];
}
