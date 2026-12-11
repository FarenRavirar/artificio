import { afterAll, describe, expect, it } from "vitest";
import { Kysely, PostgresDialect, sql } from "kysely";
import { Pool } from "pg";
import type { Database } from "./db.js";
import {
  claimRefreshSession,
  createRefreshSession,
  REUSE_WINDOW_MS,
  replaceRefreshSession,
  purgeExpiredRefreshSessions,
  revokeRefreshSession,
  rotateRefreshSession,
} from "./refreshSessions.js";

// Integração contra PostgreSQL real. Pula sem `COMMUNITY_TEST_DATABASE_URL`, no
// mesmo padrão dos outros testes de integração do accounts. Precisa do banco com
// as migrations 001 a 013 aplicadas (refresh_sessions com replaced_by).
//
// Para rodar: COMMUNITY_TEST_DATABASE_URL=postgres://... pnpm --filter @artificio/accounts test
//
// Estado: NÃO RODADO neste ambiente (sem Postgres local). Os casos foram escritos
// contra o SQL de refreshSessions.ts e devem ser executados antes do merge.
const databaseUrl = process.env.COMMUNITY_TEST_DATABASE_URL;
const db = databaseUrl
  ? new Kysely<Database>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: databaseUrl }) }) })
  : undefined;

afterAll(async () => {
  await db?.destroy();
});

async function criarUsuario(): Promise<string> {
  const sub = `smoke-${crypto.randomUUID()}`;
  const row = await db!
    .insertInto("users")
    .values({ google_sub: sub, email: `${sub}@example.invalid`, name: "Teste", role: "user", avatar_source: "google" } as never)
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}

const usuarioDe = (id: string) => ({ id, name: "Teste" });

describe.skipIf(!db)("refresh_sessions contra PostgreSQL real (migration_013)", () => {
  it("claim consome o jti e grava replaced_by; o segundo uso dentro da janela é benign", async () => {
    const userId = await criarUsuario();
    const { jti } = await createRefreshSession(db!, userId);
    const sucessor = crypto.randomUUID();

    expect(await claimRefreshSession(db!, jti, userId, sucessor)).toBe("claimed");
    expect(await claimRefreshSession(db!, jti, userId, crypto.randomUUID())).toBe("benign");
  });

  it("dois claims concorrentes com o mesmo jti: um claimed, o outro benign", async () => {
    const userId = await criarUsuario();
    const { jti } = await createRefreshSession(db!, userId);

    const resultados = await Promise.all([
      claimRefreshSession(db!, jti, userId, crypto.randomUUID()),
      claimRefreshSession(db!, jti, userId, crypto.randomUUID()),
    ]);

    expect(resultados.filter((r) => r === "claimed")).toHaveLength(1);
    expect(resultados.filter((r) => r === "benign")).toHaveLength(1);
  });

  it("reuso fora da janela é reuse (revoked_at antigo, com substituto)", async () => {
    const userId = await criarUsuario();
    const { jti } = await createRefreshSession(db!, userId);
    await claimRefreshSession(db!, jti, userId, crypto.randomUUID());
    await sql`UPDATE refresh_sessions SET revoked_at = now() - make_interval(secs => ${REUSE_WINDOW_MS / 1000 + 5}) WHERE jti = ${jti}`.execute(db!);

    expect(await claimRefreshSession(db!, jti, userId, crypto.randomUUID())).toBe("reuse");
  });

  it("revogado por logout (sem replaced_by) é reuse mesmo dentro da janela", async () => {
    const userId = await criarUsuario();
    const { jti } = await createRefreshSession(db!, userId);
    await revokeRefreshSession(db!, userId, jti);

    expect(await claimRefreshSession(db!, jti, userId, crypto.randomUUID())).toBe("reuse");
  });

  it("logout depois de rotação que ganhou a corrida derruba o sucessor (cadeia replaced_by)", async () => {
    const userId = await criarUsuario();
    const { jti } = await createRefreshSession(db!, userId);
    const rotacao = await rotateRefreshSession(db!, { jti, userId, loadUser: async (_c, id) => usuarioDe(id) });
    if (rotacao.kind !== "rotated") throw new Error("esperado rotated");

    await revokeRefreshSession(db!, userId, jti);

    const sucessor = await db!.selectFrom("refresh_sessions").select("revoked_at").where("jti", "=", rotacao.jti).executeTakeFirstOrThrow();
    expect(sucessor.revoked_at).not.toBeNull();
  });

  it("replaceRefreshSession depois do logout não cria sessão (devolve null)", async () => {
    const userId = await criarUsuario();
    const { jti } = await createRefreshSession(db!, userId);
    await revokeRefreshSession(db!, userId, jti);

    expect(await replaceRefreshSession(db!, jti, userId)).toBeNull();
  });

  it("purgeExpiredRefreshSessions apaga expirada e mantém revogada ainda no prazo", async () => {
    const userId = await criarUsuario();
    const expirada = crypto.randomUUID();
    const revogada = crypto.randomUUID();
    await db!
      .insertInto("refresh_sessions")
      .values([
        { jti: expirada, user_id: userId, expires_at: sql<Date>`now() - interval '1 minute'` },
        { jti: revogada, user_id: userId, expires_at: sql<Date>`now() + interval '1 day'`, revoked_at: sql<Date>`now()` },
      ] as never)
      .execute();

    await purgeExpiredRefreshSessions(db!);

    const restantes = await db!.selectFrom("refresh_sessions").select("jti").where("user_id", "=", userId).execute();
    expect(restantes.map((r) => r.jti)).toEqual([revogada]);
  });

  it("jti expirado é inválido mesmo sem revogação", async () => {
    const userId = await criarUsuario();
    const jti = crypto.randomUUID();
    await db!
      .insertInto("refresh_sessions")
      .values({ jti, user_id: userId, expires_at: sql<Date>`now() - interval '1 minute'` } as never)
      .execute();

    expect(await claimRefreshSession(db!, jti, userId, crypto.randomUUID())).toBe("invalid");
  });

  it("rotateRefreshSession: sucesso cria o substituto e marca replaced_by na mesma transação", async () => {
    const userId = await criarUsuario();
    const { jti } = await createRefreshSession(db!, userId);

    const out = await rotateRefreshSession(db!, { jti, userId, loadUser: async (_c, id) => usuarioDe(id) });

    expect(out.kind).toBe("rotated");
    if (out.kind !== "rotated") throw new Error("esperado rotated");
    const antigo = await db!.selectFrom("refresh_sessions").select(["replaced_by", "revoked_at"]).where("jti", "=", jti).executeTakeFirstOrThrow();
    expect(antigo.replaced_by).toBe(out.jti);
    expect(antigo.revoked_at).not.toBeNull();
  });

  it("rotateRefreshSession: falha depois do claim faz rollback real (P2): jti volta a ativo, sem sucessor", async () => {
    const userId = await criarUsuario();
    const { jti } = await createRefreshSession(db!, userId);

    await expect(
      rotateRefreshSession(db!, {
        jti,
        userId,
        loadUser: async () => {
          throw new Error("falha transitória");
        },
      }),
    ).rejects.toThrow("falha transitória");

    const linha = await db!.selectFrom("refresh_sessions").select(["revoked_at", "replaced_by"]).where("jti", "=", jti).executeTakeFirstOrThrow();
    expect(linha.revoked_at).toBeNull();
    expect(linha.replaced_by).toBeNull();
  });

  it("rotateRefreshSession: corrida benign não cria sucessor nem revoga a cadeia", async () => {
    const userId = await criarUsuario();
    const { jti } = await createRefreshSession(db!, userId);
    await rotateRefreshSession(db!, { jti, userId, loadUser: async (_c, id) => usuarioDe(id) });
    const outras = await db!.selectFrom("refresh_sessions").select("jti").where("user_id", "=", userId).execute();

    const out = await rotateRefreshSession(db!, { jti, userId, loadUser: async (_c, id) => usuarioDe(id) });

    expect(out.kind).toBe("benign");
    const depois = await db!.selectFrom("refresh_sessions").select("jti").where("user_id", "=", userId).execute();
    expect(depois).toHaveLength(outras.length);
  });

  it("replaceRefreshSession: anterior revogado com replaced_by, novo criado, na mesma transação", async () => {
    const userId = await criarUsuario();
    const { jti } = await createRefreshSession(db!, userId);

    const novo = await replaceRefreshSession(db!, jti, userId);
    if (!novo) throw new Error("esperado sessão substituta");

    const antigo = await db!.selectFrom("refresh_sessions").select(["replaced_by", "revoked_at"]).where("jti", "=", jti).executeTakeFirstOrThrow();
    expect(antigo.replaced_by).toBe(novo.jti);
    expect(antigo.revoked_at).not.toBeNull();
  });
});
