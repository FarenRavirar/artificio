import { describe, expect, it } from "vitest";
import type { Kysely } from "kysely";
import type { Database, RefreshSessionRow } from "./db.js";
import {
  claimRefreshSession,
  createRefreshSession,
  revokeAllUserSessions,
  revokeRefreshSession,
} from "./refreshSessions.js";

// Fake in-memory do subconjunto de Kysely usado por refreshSessions.ts:
// insertInto/values, updateTable/set/where/returning, selectFrom/select/where.
// Valores `sql\`now()\`` viram o instante atual. Não prova o SQL real: isso fica
// no teste de integração (refreshSessions.integration.test.ts), que precisa de
// COMMUNITY_TEST_DATABASE_URL.
// Linha como o fake a guarda: created_at é sempre preenchido (Generated só afeta o insert).
type Row = Omit<RefreshSessionRow, "created_at"> & { created_at: Date };

type Op = "=" | "is" | ">";
type Filter = { col: keyof Row; op: Op; value: unknown };

const isNowMarker = (v: unknown) => typeof v === "object" && v !== null && !(v instanceof Date);
const resolve = (v: unknown): unknown => (isNowMarker(v) ? new Date() : v);

function fakeSessionDb(initial: Row[] = []) {
  const rows = initial.map((r) => ({ ...r }));

  const matches = (row: Row, filters: Filter[]) =>
    filters.every((f) => {
      const cell = row[f.col];
      const want = resolve(f.value);
      if (f.op === "=") return cell === want;
      if (f.op === "is") return cell === null;
      if (f.op === ">") return (cell as Date).getTime() > (want as Date).getTime();
      return false;
    });

  const builder = (table: string) => {
    expect(table).toBe("refresh_sessions");
    const filters: Filter[] = [];
    let setValues: Partial<Row> | null = null;
    let selected: (keyof Row)[] | null = null;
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
      select(cols: (keyof Row)[]) {
        selected = cols;
        return q;
      },
      returning(_col: keyof Row) {
        returning = true;
        return q;
      },
      async execute() {
        if (setValues) {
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
          const hit = rows.find((r) => matches(r, filters));
          if (!hit) return undefined;
          Object.assign(hit, Object.fromEntries(Object.entries(setValues).map(([k, v]) => [k, resolve(v)])));
          return returning ? { jti: hit.jti } : undefined;
        }
        const hit = rows.find((r) => matches(r, filters));
        if (!hit || !selected) return hit ? { ...hit } : undefined;
        return Object.fromEntries(selected.map((c) => [c, hit[c]]));
      },
    };
    return q;
  };

  const db = {
    insertInto(table: string) {
      expect(table).toBe("refresh_sessions");
      return {
        values(v: Omit<Row, "created_at" | "revoked_at">) {
          return {
            async execute() {
              rows.push({ ...v, created_at: new Date(), revoked_at: null });
              return [];
            },
          };
        },
      };
    },
    updateTable: builder,
    selectFrom: builder,
  };

  return { db: db as unknown as Kysely<Database>, rows };
}

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const JTI = "7d3c1e2a-4b5f-4c8d-9e0f-1a2b3c4d5e6f";
const LATER = new Date(Date.now() + 3600_000);
const PAST = new Date(Date.now() - 3600_000);

function active(over: Partial<Row> = {}): Row {
  return { jti: JTI, user_id: USER, created_at: new Date(), expires_at: LATER, revoked_at: null, ...over };
}

describe("refresh_sessions — criação e revogação", () => {
  it("createRefreshSession grava sessão ativa com jti UUID e validade de 7 dias", async () => {
    const { db, rows } = fakeSessionDb();

    const created = await createRefreshSession(db, USER);

    expect(created.jti).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ jti: created.jti, user_id: USER, revoked_at: null });
    const dias = (created.expiresAt.getTime() - Date.now()) / (24 * 3600_000);
    expect(dias).toBeGreaterThan(6.99);
    expect(dias).toBeLessThanOrEqual(7);
  });

  it("revokeRefreshSession é idempotente e não reabre sessão", async () => {
    const { db, rows } = fakeSessionDb([active()]);

    await revokeRefreshSession(db, JTI);
    const primeiraRevogacao = rows[0]!.revoked_at;
    await revokeRefreshSession(db, JTI);

    expect(primeiraRevogacao).toBeInstanceOf(Date);
    expect(rows[0]!.revoked_at).toBe(primeiraRevogacao);
  });

  it("revokeAllUserSessions derruba só as sessões ativas do usuário", async () => {
    const { db, rows } = fakeSessionDb([
      active({ jti: "a0000000-0000-4000-8000-000000000001" }),
      active({ jti: "a0000000-0000-4000-8000-000000000002" }),
      active({ jti: "b0000000-0000-4000-8000-000000000003", user_id: OTHER }),
    ]);

    await revokeAllUserSessions(db, USER);

    expect(rows.map((r) => r.revoked_at !== null)).toEqual([true, true, false]);
  });
});

describe("refresh_sessions — rotação (claimRefreshSession)", () => {
  it("jti ativo do usuário é reivindicado uma vez", async () => {
    const { db, rows } = fakeSessionDb([active()]);

    expect(await claimRefreshSession(db, JTI, USER)).toBe("claimed");
    expect(rows[0]!.revoked_at).toBeInstanceOf(Date);
  });

  it("segundo uso do mesmo jti é reuso (cópia do refresh)", async () => {
    const { db } = fakeSessionDb([active()]);

    expect(await claimRefreshSession(db, JTI, USER)).toBe("claimed");
    expect(await claimRefreshSession(db, JTI, USER)).toBe("reuse");
  });

  it("jti desconhecido é inválido, não reuso", async () => {
    const { db } = fakeSessionDb([]);

    expect(await claimRefreshSession(db, JTI, USER)).toBe("invalid");
  });

  it("jti expirado e não revogado é inválido e não é reivindicado", async () => {
    const { db, rows } = fakeSessionDb([active({ expires_at: PAST })]);

    expect(await claimRefreshSession(db, JTI, USER)).toBe("invalid");
    expect(rows[0]!.revoked_at).toBeNull();
  });

  it("jti de outro usuário é inválido e não revoga nada", async () => {
    const { db, rows } = fakeSessionDb([active({ user_id: OTHER })]);

    expect(await claimRefreshSession(db, JTI, USER)).toBe("invalid");
    expect(rows[0]!.revoked_at).toBeNull();
  });
});
