import { describe, it, expect, vi, beforeEach } from 'vitest';
import { loadRetrievalContextForCurrent } from '../parseRetrieval.js';

// Kysely real sobre um pool falso: o SQL gerado é o de produção, e o teste lê o texto e os parâmetros enviados.
const captured = vi.hoisted(() => ({
  queries: [] as { text: string; values: unknown[] }[],
  rows: [] as unknown[],
  fail: null as Error | null,
  failWhen: null as { includes: string; error: Error } | null,
}));

vi.mock('../../db/index.js', async () => {
  const { Kysely, PostgresDialect } = await import('kysely');
  const client = {
    query: async (text: string, values: unknown[]) => {
      captured.queries.push({ text, values });
      if (captured.fail) throw captured.fail;
      if (captured.failWhen && text.includes(captured.failWhen.includes)) throw captured.failWhen.error;
      return { rows: captured.rows, command: 'SELECT', rowCount: captured.rows.length, oid: 0, fields: [] };
    },
    release: () => undefined,
  };
  const pool = { connect: async () => client, end: async () => undefined };
  return { db: new Kysely({ dialect: new PostgresDialect({ pool: pool as never }) }) };
});

const CURRENT = {
  id: '11111111-1111-4111-8111-111111111111',
  draft_id: null,
  discord_message_id: null,
  import_message_id: null,
  final_result_json: {},
  features_json: {},
  normalized_text: 'mesa de teste com texto suficiente para similaridade',
  raw_hash: 'raw-atual',
  normalized_hash: 'norm-atual',
  guild_id: 'guild-1',
  channel_id: 'chan-1',
  author_id: 'autor-1',
};

function candidateRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'cand-1',
    draft_id: null,
    final_action: 'synced',
    raw_hash: 'outro-raw',
    normalized_hash: 'outro-norm',
    normalized_text: 'mesa de teste com texto parecido',
    guild_id: 'guild-1',
    channel_id: 'chan-1',
    author_id: 'autor-2',
    features_json: {},
    final_result_json: {},
    text_similarity: 0.9,
    has_field_correction: false,
    has_publish_feedback: true,
    has_discard_feedback: false,
    ...overrides,
  };
}

// A query principal é a que tem o CTE base; begin/SET LOCAL/commit também passam pelo cliente.
function mainQuery(): { text: string; values: unknown[] } {
  const found = captured.queries.find((q) => q.text.includes('WITH base AS MATERIALIZED'));
  if (!found) throw new Error('query principal não enviada');
  return found;
}

describe('loadRetrievalContextForCurrent (SQL)', () => {
  beforeEach(() => {
    captured.queries.length = 0;
    captured.rows = [];
    captured.fail = null;
    captured.failWhen = null;
  });

  it('roda a query numa transação, com SET LOCAL de paralelismo e statement_timeout antes dela', async () => {
    await loadRetrievalContextForCurrent(CURRENT);

    const texts = captured.queries.map((q) => q.text.trim().toLowerCase());
    const at = (predicate: (t: string) => boolean) => texts.findIndex(predicate);
    const begin = at((t) => t === 'begin');
    const parallel = at((t) => t === 'set local max_parallel_workers_per_gather = 0');
    const timeout = at((t) => t === "set local statement_timeout = '30s'");
    const main = at((t) => t.includes('with base as materialized'));
    const commit = at((t) => t === 'commit');

    expect(begin).toBeGreaterThanOrEqual(0);
    expect(parallel).toBeGreaterThan(begin);
    expect(timeout).toBeGreaterThan(parallel);
    expect(main).toBeGreaterThan(timeout);
    expect(commit).toBeGreaterThan(main);
  });

  it('statement_timeout estourado propaga como erro normal e a transação dá rollback', async () => {
    captured.failWhen = {
      includes: 'WITH base AS MATERIALIZED',
      error: new Error('canceling statement due to statement timeout'),
    };

    await expect(loadRetrievalContextForCurrent(CURRENT)).rejects.toThrow('canceling statement due to statement timeout');
    expect(captured.queries.map((q) => q.text.trim().toLowerCase())).toContain('rollback');
  });

  it('avalia similarity() uma vez por linha: o CTE base é materializado e a expressão aparece uma só vez no SQL', async () => {
    await loadRetrievalContextForCurrent(CURRENT);

    const text = mainQuery().text;
    expect(text).toContain('AS MATERIALIZED');
    expect(text.match(/similarity\(/g)).toHaveLength(1);
  });

  it('passa o limite como parâmetro e não concatena o texto do caso no SQL', async () => {
    await loadRetrievalContextForCurrent(CURRENT, 7);

    const { text, values } = mainQuery();
    expect(values).toContain(7);
    expect(values).toContain(CURRENT.normalized_text);
    expect(text).not.toContain(CURRENT.normalized_text);
  });

  it('monta o contexto a partir das linhas devolvidas (contrato de saída)', async () => {
    captured.rows = [candidateRow()];

    const context = await loadRetrievalContextForCurrent(CURRENT);

    expect(context.similar_cases.map((row) => row.id)).toEqual(['cand-1']);
    expect(context.similar_cases[0].text_similarity).toBe(0.9);
    expect(context.positive_examples.map((row) => row.id)).toEqual(['cand-1']);
    expect(context.negative_examples).toEqual([]);
    expect(context.corrected_examples).toEqual([]);
  });

  it('sem linhas devolve contexto vazio em todos os grupos', async () => {
    const context = await loadRetrievalContextForCurrent(CURRENT);

    expect(context).toEqual({
      duplicate_candidates: [],
      similar_cases: [],
      positive_examples: [],
      negative_examples: [],
      corrected_examples: [],
    });
  });

  it('propaga erro do banco para quem chama decidir', async () => {
    captured.fail = new Error('db caiu');

    await expect(loadRetrievalContextForCurrent(CURRENT)).rejects.toThrow('db caiu');
  });
});
