import { afterAll, describe, expect, it } from "vitest";
import { Kysely, PostgresDialect, sql } from "kysely";
import { Pool } from "pg";
import type { Database } from "./db.js";
import {
  claimRefreshSession,
  createRefreshSession,
  revokeAllUserSessions,
  revokeRefreshSession,
} from "./refreshSessions.js";

// Integração contra PostgreSQL real. Pula sem `COMMUNITY_TEST_DATABASE_URL`, no
// mesmo padrão dos outros testes de integração do accounts. Precisa do banco com
// as migrations 001 a 013 aplicadas (incluindo refresh_sessions).
//
// Para rodar: COMMUNITY_TEST_DATABASE_URL=postgres://... pnpm --filter @artificio/accounts test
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

describe.skipIf(!db)("refresh_sessions contra PostgreSQL real (migration_013)", () => {
  it("claim consome o jti uma vez e a segunda apresentação é reuso", async () => {
    const userId = await criarUsuario();
    const { jti } = await createRefreshSession(db!, userId);

    expect(await claimRefreshSession(db!, jti, userId)).toBe("claimed");
    expect(await claimRefreshSession(db!, jti, userId)).toBe("reuse");
  });

  it("dois claims concorrentes com o mesmo jti: só um vence", async () => {
    const userId = await criarUsuario();
    const { jti } = await createRefreshSession(db!, userId);

    const resultados = await Promise.all([
      claimRefreshSession(db!, jti, userId),
      claimRefreshSession(db!, jti, userId),
    ]);

    expect(resultados.filter((r) => r === "claimed")).toHaveLength(1);
  });

  it("jti expirado é inválido mesmo sem revogação", async () => {
    const userId = await criarUsuario();
    const jti = crypto.randomUUID();
    await db!
      .insertInto("refresh_sessions")
      .values({ jti, user_id: userId, expires_at: sql<Date>`now() - interval '1 minute'` } as never)
      .execute();

    expect(await claimRefreshSession(db!, jti, userId)).toBe("invalid");
  });

  it("revokeAllUserSessions derruba as sessões ativas do usuário", async () => {
    const userId = await criarUsuario();
    const a = await createRefreshSession(db!, userId);
    const b = await createRefreshSession(db!, userId);

    await revokeAllUserSessions(db!, userId);

    expect(await claimRefreshSession(db!, a.jti, userId)).toBe("reuse");
    expect(await claimRefreshSession(db!, b.jti, userId)).toBe("reuse");
  });

  it("revokeRefreshSession é idempotente", async () => {
    const userId = await criarUsuario();
    const { jti } = await createRefreshSession(db!, userId);

    await revokeRefreshSession(db!, jti);
    await revokeRefreshSession(db!, jti);

    expect(await claimRefreshSession(db!, jti, userId)).toBe("reuse");
  });
});
