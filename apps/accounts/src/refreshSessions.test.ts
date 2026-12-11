import { describe, expect, it } from "vitest";
import type { Kysely } from "kysely";
import type { Database, RefreshSessionRow } from "./db.js";
import {
  claimRefreshSession,
  createRefreshSession,
  purgeExpiredRefreshSessions,
  replaceRefreshSession,
  REUSE_WINDOW_MS,
  revokeAllUserSessions,
  revokeRefreshSession,
  rotateRefreshSession,
} from "./refreshSessions.js";

// Fake in-memory do subconjunto de Kysely usado por refreshSessions.ts:
// insertInto/values, updateTable/set/where/returning, selectFrom/select/where,
// selectNoFrom (lock), deleteFrom/where, transaction/execute (com rollback do
// estado se o callback lançar). Valores `sql\`now()\`` viram o instante atual.
// `log` registra a ordem das operações (ex.: o lock tem de vir antes do UPDATE).
// Não prova o SQL real: isso fica no teste de integração
// (refreshSessions.integration.test.ts), que precisa de COMMUNITY_TEST_DATABASE_URL.
type Row = Omit<RefreshSessionRow, "created_at"> & { created_at: Date };
type Op = "=" | "is" | ">" | "<";
type Filter = { col: keyof Row; op: Op; value: unknown };

const isNowMarker = (v: unknown) => typeof v === "object" && v !== null && !(v instanceof Date);
const resolve = (v: unknown): unknown => (isNowMarker(v) ? new Date() : v);

function fakeSessionDb(initial: Row[] = []) {
  let rows = initial.map((r) => ({ ...r }));
  const log: string[] = [];

  const matches = (row: Row, filters: Filter[]) =>
    filters.every((f) => {
      const cell = row[f.col];
      const want = resolve(f.value);
      if (f.op === "=") return cell === want;
      if (f.op === "is") return cell === null;
      if (f.op === ">") return (cell as Date).getTime() > (want as Date).getTime();
      if (f.op === "<") return (cell as Date).getTime() < (want as Date).getTime();
      return false;
    });

  const builder = (table: string) => {
    expect(table).toBe("refresh_sessions");
    const filters: Filter[] = [];
    let setValues: Partial<Row> | null = null;
    let selected: unknown[] | null = null;
    let returning = false;
    const q = {
      where(col: keyof Row, op: Op, value: unknown) {
        filters.push({ col, op, value });
        return q;
      },
      set(values: Partial<Row>) {
        setValues = values;
        return q;
      },
      select(cols: unknown[]) {
        selected = cols;
        return q;
      },
      returning(_col: keyof Row) {
        returning = true;
        return q;
      },
      async execute() {
        if (setValues) {
          log.push("update");
          for (const row of rows) {
            if (matches(row, filters)) {
              Object.assign(row, Object.fromEntries(Object.entries(setValues).map(([k, v]) => [k, resolve(v)])));
            }
          }
          return [];
        }
        return rows.filter((r) => matches(r, filters));
      },
      async executeTakeFirst() {
        if (setValues) {
          log.push("update");
          const hit = rows.find((r) => matches(r, filters));
          if (!hit) return undefined;
          Object.assign(hit, Object.fromEntries(Object.entries(setValues).map(([k, v]) => [k, resolve(v)])));
          return returning ? { jti: hit.jti } : undefined;
        }
        const hit = rows.find((r) => matches(r, filters));
        if (!hit || !selected) return hit ? { ...hit } : undefined;
        // Expressão aliasada (ex.: `now() as db_now`) vira o instante atual do fake.
        return Object.fromEntries(
          selected.map((c) =>
            typeof c === "string"
              ? [c, hit[c as keyof Row]]
              : [(c as { alias: string }).alias, new Date()],
          ),
        );
      },
    };
    return q;
  };

  const db = {
    insertInto(table: string) {
      expect(table).toBe("refresh_sessions");
      return {
        values(v: Omit<Row, "created_at" | "revoked_at" | "replaced_by"> & { replaced_by?: string | null }) {
          return {
            async execute() {
              log.push("insert");
              rows.push({ replaced_by: null, ...v, created_at: new Date(), revoked_at: null });
              return [];
            },
          };
        },
      };
    },
    updateTable: builder,
    selectFrom: builder,
    selectNoFrom() {
      return {
        async execute() {
          log.push("lock");
          return [];
        },
      };
    },
    deleteFrom(table: string) {
      expect(table).toBe("refresh_sessions");
      const filters: Filter[] = [];
      const q = {
        where(col: keyof Row, op: Op, value: unknown) {
          filters.push({ col, op, value });
          return q;
        },
        async execute() {
          log.push("delete");
          rows = rows.filter((r) => !matches(r, filters));
          return [];
        },
      };
      return q;
    },
    transaction() {
      return {
        async execute<T>(cb: (trx: unknown) => Promise<T>): Promise<T> {
          const snapshot = rows.map((r) => ({ ...r }));
          try {
            return await cb(db);
          } catch (error) {
            rows = snapshot;
            throw error;
          }
        },
      };
    },
  };

  return {
    db: db as unknown as Kysely<Database>,
    get rows() {
      return rows;
    },
    log,
  };
}

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const JTI = "7d3c1e2a-4b5f-4c8d-9e0f-1a2b3c4d5e6f";
const SUCESSOR = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const NETO = "d0000000-0000-4000-8000-00000000000d";
const LATER = new Date(Date.now() + 3600_000);
const PAST = new Date(Date.now() - 3600_000);

function active(over: Partial<Row> = {}): Row {
  return { jti: JTI, user_id: USER, created_at: new Date(), expires_at: LATER, revoked_at: null, replaced_by: null, ...over };
}

const agora = () => Date.now();
const ha = (ms: number) => new Date(agora() - ms);

describe("refresh_sessions — criação e revogação", () => {
  it("createRefreshSession grava sessão ativa com jti UUID e validade de 7 dias", async () => {
    const fake = fakeSessionDb();

    const created = await createRefreshSession(fake.db, USER);

    expect(created.jti).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(fake.rows).toHaveLength(1);
    expect(fake.rows[0]).toMatchObject({ jti: created.jti, user_id: USER, revoked_at: null });
    const dias = (created.expiresAt.getTime() - Date.now()) / (24 * 3600_000);
    expect(dias).toBeGreaterThan(6.99);
    expect(dias).toBeLessThanOrEqual(7);
  });

  it("revokeRefreshSession é idempotente e não reabre sessão", async () => {
    const fake = fakeSessionDb([active()]);

    await revokeRefreshSession(fake.db, USER, JTI);
    const primeira = fake.rows[0]!.revoked_at;
    await revokeRefreshSession(fake.db, USER, JTI);

    expect(primeira).toBeInstanceOf(Date);
    expect(fake.rows[0]!.revoked_at).toBe(primeira);
  });

  it("logout revoga também o sucessor da rotação que ganhou a corrida (cadeia replaced_by)", async () => {
    // J0 foi rotacionado para J1 antes do logout chegar: o logout de J0 precisa derrubar J1.
    const fake = fakeSessionDb([
      active({ revoked_at: ha(1_000), replaced_by: SUCESSOR }),
      active({ jti: SUCESSOR }),
    ]);

    await revokeRefreshSession(fake.db, USER, JTI);

    expect(fake.rows[1]!.revoked_at).toBeInstanceOf(Date);
    expect(fake.rows[1]!.replaced_by).toBeNull();
  });

  it("logout percorre cadeias de mais de um sucessor", async () => {
    const fake = fakeSessionDb([
      active({ revoked_at: ha(5_000), replaced_by: SUCESSOR }),
      active({ jti: SUCESSOR, revoked_at: ha(2_000), replaced_by: NETO }),
      active({ jti: NETO }),
    ]);

    await revokeRefreshSession(fake.db, USER, JTI);

    expect(fake.rows.every((r) => r.revoked_at !== null)).toBe(true);
  });

  it("logout não revoga sucessor de outro usuário (o filtro user_id vale na cadeia)", async () => {
    const fake = fakeSessionDb([
      active({ revoked_at: ha(1_000), replaced_by: SUCESSOR }),
      active({ jti: SUCESSOR, user_id: OTHER }),
    ]);

    await revokeRefreshSession(fake.db, USER, JTI);

    expect(fake.rows[1]!.revoked_at).toBeNull();
  });

  it("logout pega o lock do usuário antes de qualquer UPDATE", async () => {
    const fake = fakeSessionDb([active()]);

    await revokeRefreshSession(fake.db, USER, JTI);

    expect(fake.log[0]).toBe("lock");
  });

  it("revokeAllUserSessions derruba só as sessões ativas do usuário", async () => {
    const fake = fakeSessionDb([
      active({ jti: "a0000000-0000-4000-8000-000000000001" }),
      active({ jti: "a0000000-0000-4000-8000-000000000002" }),
      active({ jti: "b0000000-0000-4000-8000-000000000003", user_id: OTHER }),
    ]);

    await revokeAllUserSessions(fake.db, USER);

    expect(fake.rows.map((r) => r.revoked_at !== null)).toEqual([true, true, false]);
  });

  it("revokeAllUserSessions toma o lock do usuário antes do UPDATE (sucessor concorrente)", async () => {
    const fake = fakeSessionDb([active()]);

    await revokeAllUserSessions(fake.db, USER);

    expect(fake.log).toEqual(["lock", "update"]);
  });
});

describe("claimRefreshSession — classificação", () => {
  it("jti ativo do usuário é reivindicado e recebe o substituto", async () => {
    const fake = fakeSessionDb([active()]);

    expect(await claimRefreshSession(fake.db, JTI, USER, SUCESSOR)).toBe("claimed");
    expect(fake.rows[0]).toMatchObject({ revoked_at: expect.any(Date), replaced_by: SUCESSOR });
  });

  it("corrida dentro da janela: reuso de jti já substituído é benigno e não muda nada", async () => {
    const fake = fakeSessionDb([active({ revoked_at: ha(2_000), replaced_by: SUCESSOR })]);

    expect(await claimRefreshSession(fake.db, JTI, USER, "c0000000-0000-4000-8000-000000000009")).toBe("benign");
    expect(fake.rows[0]!.replaced_by).toBe(SUCESSOR);
  });

  it("reuso fora da janela é reuso (derruba a cadeia)", async () => {
    const fake = fakeSessionDb([active({ revoked_at: ha(REUSE_WINDOW_MS + 5_000), replaced_by: SUCESSOR })]);

    expect(await claimRefreshSession(fake.db, JTI, USER, "c0000000-0000-4000-8000-000000000009")).toBe("reuse");
  });

  it("revogado por logout (sem substituto) é reuso mesmo dentro da janela", async () => {
    const fake = fakeSessionDb([active({ revoked_at: ha(1_000), replaced_by: null })]);

    expect(await claimRefreshSession(fake.db, JTI, USER, SUCESSOR)).toBe("reuse");
  });

  it("jti desconhecido é inválido, não reuso", async () => {
    const fake = fakeSessionDb([]);

    expect(await claimRefreshSession(fake.db, JTI, USER, SUCESSOR)).toBe("invalid");
  });

  it("jti expirado e não revogado é inválido e não é reivindicado", async () => {
    const fake = fakeSessionDb([active({ expires_at: PAST })]);

    expect(await claimRefreshSession(fake.db, JTI, USER, SUCESSOR)).toBe("invalid");
    expect(fake.rows[0]!.revoked_at).toBeNull();
  });

  it("jti de outro usuário é inválido e não revoga nada", async () => {
    const fake = fakeSessionDb([active({ user_id: OTHER })]);

    expect(await claimRefreshSession(fake.db, JTI, USER, SUCESSOR)).toBe("invalid");
    expect(fake.rows[0]!.revoked_at).toBeNull();
  });
});

describe("rotateRefreshSession — transação única (P2) e corrida (P1)", () => {
  const usuario = { id: USER, name: "Pessoa" };
  const carregar = async () => usuario;

  it("rotação: consome o jti, cria o substituto e devolve o usuário", async () => {
    const fake = fakeSessionDb([active()]);

    const out = await rotateRefreshSession(fake.db, { jti: JTI, userId: USER, loadUser: carregar });

    expect(out.kind).toBe("rotated");
    if (out.kind !== "rotated") throw new Error("esperado rotated");
    expect(out.user).toEqual(usuario);
    expect(fake.rows).toHaveLength(2);
    expect(fake.rows[0]).toMatchObject({ jti: JTI, replaced_by: out.jti });
    expect(fake.rows[1]).toMatchObject({ jti: out.jti, user_id: USER, revoked_at: null });
  });

  it("rotação pega o lock do usuário antes do claim", async () => {
    const fake = fakeSessionDb([active()]);

    await rotateRefreshSession(fake.db, { jti: JTI, userId: USER, loadUser: carregar });

    expect(fake.log[0]).toBe("lock");
  });

  it("falha depois do claim (leitura do usuário lança): rollback, jti continua ativo, sem sucessor", async () => {
    const fake = fakeSessionDb([active()]);
    const quebra = async () => {
      throw new Error("db transitório");
    };

    await expect(
      rotateRefreshSession(fake.db, { jti: JTI, userId: USER, loadUser: quebra }),
    ).rejects.toThrow("db transitório");

    expect(fake.rows).toHaveLength(1);
    expect(fake.rows[0]).toMatchObject({ jti: JTI, revoked_at: null, replaced_by: null });
  });

  it("falha na criação do substituto: rollback também desfaz o claim", async () => {
    const fake = fakeSessionDb([active()]);
    // Simula falha do INSERT do sucessor trocando o insertInto por um que lança.
    const db = fake.db as unknown as { insertInto: () => unknown };
    const original = db.insertInto;
    db.insertInto = () => ({
      values: () => ({ execute: async () => { throw new Error("insert falhou"); } }),
    });

    await expect(
      rotateRefreshSession(fake.db, { jti: JTI, userId: USER, loadUser: carregar }),
    ).rejects.toThrow("insert falhou");
    db.insertInto = original;

    expect(fake.rows[0]).toMatchObject({ revoked_at: null, replaced_by: null });
    expect(fake.rows).toHaveLength(1);
  });

  it("corrida dentro da janela: benign, carrega o usuário, sem revogar a cadeia nem criar sucessor", async () => {
    const fake = fakeSessionDb([active({ revoked_at: ha(2_000), replaced_by: SUCESSOR })]);

    const out = await rotateRefreshSession(fake.db, { jti: JTI, userId: USER, loadUser: carregar });

    expect(out).toEqual({ kind: "benign", user: usuario });
    expect(fake.rows).toHaveLength(1);
    expect(fake.rows.every((r) => r.revoked_at !== null)).toBe(true);
    expect(fake.rows[0]!.replaced_by).toBe(SUCESSOR);
  });

  it("reuso fora da janela: reuse e derruba todas as sessões ativas do usuário", async () => {
    const fake = fakeSessionDb([
      active({ revoked_at: ha(REUSE_WINDOW_MS + 5_000), replaced_by: SUCESSOR }),
      active({ jti: "e0000000-0000-4000-8000-000000000005", revoked_at: null }),
    ]);

    const out = await rotateRefreshSession(fake.db, { jti: JTI, userId: USER, loadUser: carregar });

    expect(out).toEqual({ kind: "reuse" });
    expect(fake.rows.every((r) => r.revoked_at !== null)).toBe(true);
  });

  it("usuário ausente depois do claim: no_user, claim mantido (jti consumido)", async () => {
    const fake = fakeSessionDb([active()]);

    const out = await rotateRefreshSession(fake.db, {
      jti: JTI,
      userId: USER,
      loadUser: async () => null,
    });

    expect(out).toEqual({ kind: "no_user" });
    expect(fake.rows[0]!.revoked_at).not.toBeNull();
    expect(fake.rows).toHaveLength(1);
  });
});

describe("replaceRefreshSession — troca de cookie (avatar)", () => {
  it("sessão ativa: revoga o anterior com replaced_by e cria o novo na mesma transação", async () => {
    const fake = fakeSessionDb([active()]);

    const novo = await replaceRefreshSession(fake.db, JTI, USER);

    expect(novo).not.toBeNull();
    expect(fake.rows[0]).toMatchObject({ jti: JTI, replaced_by: novo!.jti });
    expect(fake.rows[0]!.revoked_at).toBeInstanceOf(Date);
    expect(fake.rows[1]).toMatchObject({ jti: novo!.jti, user_id: USER, revoked_at: null });
    expect(fake.log[0]).toBe("lock");
  });

  it("sem jti anterior: devolve null e não insere sessão (logout não reabre)", async () => {
    const fake = fakeSessionDb([]);

    expect(await replaceRefreshSession(fake.db, null, USER)).toBeNull();
    expect(fake.rows).toHaveLength(0);
  });

  it("anterior revogado (logout): devolve null e não cria sucessor", async () => {
    const fake = fakeSessionDb([active({ revoked_at: ha(60_000), replaced_by: null })]);

    expect(await replaceRefreshSession(fake.db, JTI, USER)).toBeNull();
    expect(fake.rows).toHaveLength(1);
    expect(fake.log).not.toContain("insert");
  });

  it("anterior expirado: devolve null e não cria sucessor", async () => {
    const fake = fakeSessionDb([active({ expires_at: PAST })]);

    expect(await replaceRefreshSession(fake.db, JTI, USER)).toBeNull();
    expect(fake.rows).toHaveLength(1);
  });

  it("anterior de outro usuário: devolve null e não revoga nada", async () => {
    const fake = fakeSessionDb([active({ user_id: OTHER })]);

    expect(await replaceRefreshSession(fake.db, JTI, USER)).toBeNull();
    expect(fake.rows).toHaveLength(1);
    expect(fake.rows[0]!.revoked_at).toBeNull();
  });

  it("falha ao criar o novo: o anterior continua ativo (rollback)", async () => {
    const fake = fakeSessionDb([active()]);
    const db = fake.db as unknown as { insertInto: () => unknown };
    const original = db.insertInto;
    db.insertInto = () => ({
      values: () => ({ execute: async () => { throw new Error("insert falhou"); } }),
    });

    await expect(replaceRefreshSession(fake.db, JTI, USER)).rejects.toThrow("insert falhou");
    db.insertInto = original;

    expect(fake.rows[0]).toMatchObject({ revoked_at: null, replaced_by: null });
  });
});

describe("purgeExpiredRefreshSessions — limpeza", () => {
  it("remove expiradas (revogadas ou não) e mantém ativas e revogadas ainda no prazo", async () => {
    const fake = fakeSessionDb([
      active({ jti: "a0000000-0000-4000-8000-000000000001", expires_at: PAST }),
      active({ jti: "a0000000-0000-4000-8000-000000000002", expires_at: PAST, revoked_at: ha(9_000_000) }),
      active({ jti: "a0000000-0000-4000-8000-000000000003", revoked_at: ha(60_000), replaced_by: null }),
      active({ jti: "a0000000-0000-4000-8000-000000000004" }),
    ]);

    await purgeExpiredRefreshSessions(fake.db);

    expect(fake.rows.map((r) => r.jti)).toEqual([
      "a0000000-0000-4000-8000-000000000003",
      "a0000000-0000-4000-8000-000000000004",
    ]);
  });

  it("sem linhas expiradas não apaga nada", async () => {
    const fake = fakeSessionDb([active()]);

    await purgeExpiredRefreshSessions(fake.db);

    expect(fake.rows).toHaveLength(1);
  });
});
