import { randomUUID } from "node:crypto";
import { sql, type Kysely } from "kysely";
import type { Database } from "./db.js";

// TTL do refresh. Precisa casar com `expiresIn: "7d"` de `signRefreshToken` e com
// o `maxAge` do cookie `artificio_refresh` (cookies.ts).
export const REFRESH_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Cria uma sessão de refresh ativa e devolve o `jti` a ser assinado no token. */
export async function createRefreshSession(
  db: Kysely<Database>,
  userId: string,
): Promise<{ jti: string; expiresAt: Date }> {
  const jti = randomUUID();
  const expiresAt = new Date(Date.now() + REFRESH_TTL_MS);
  await db
    .insertInto("refresh_sessions")
    .values({ jti, user_id: userId, expires_at: expiresAt })
    .execute();
  return { jti, expiresAt };
}

/**
 * Revoga um `jti` ativo. Idempotente: chamar de novo não muda nada.
 * Usado pelo logout e pela troca de avatar, que reemite o par de cookies.
 */
export async function revokeRefreshSession(db: Kysely<Database>, jti: string): Promise<void> {
  await db
    .updateTable("refresh_sessions")
    .set({ revoked_at: sql<Date>`now()` })
    .where("jti", "=", jti)
    .where("revoked_at", "is", null)
    .execute();
}

/**
 * Consome o `jti` na rotação do refresh. O UPDATE condicional é a reivindicação:
 * dois refresh concorrentes com o mesmo `jti` não podem vencer os dois.
 *
 * - `claimed`: jti ativo, do usuário, não expirado; agora revogado.
 * - `reuse`: jti do usuário já revogado; quem apresentou pode ser cópia roubada.
 * - `invalid`: desconhecido, expirado ou de outro usuário.
 */
export async function claimRefreshSession(
  db: Kysely<Database>,
  jti: string,
  userId: string,
): Promise<"claimed" | "reuse" | "invalid"> {
  const claimed = await db
    .updateTable("refresh_sessions")
    .set({ revoked_at: sql<Date>`now()` })
    .where("jti", "=", jti)
    .where("user_id", "=", userId)
    .where("revoked_at", "is", null)
    .where("expires_at", ">", sql<Date>`now()`)
    .returning("jti")
    .executeTakeFirst();
  if (claimed) return "claimed";

  const row = await db
    .selectFrom("refresh_sessions")
    .select(["user_id", "revoked_at"])
    .where("jti", "=", jti)
    .executeTakeFirst();
  if (row && row.user_id === userId && row.revoked_at !== null) return "reuse";
  return "invalid";
}

/** Derruba todas as sessões de refresh ativas do usuário (reuso detectado). */
export async function revokeAllUserSessions(db: Kysely<Database>, userId: string): Promise<void> {
  await db
    .updateTable("refresh_sessions")
    .set({ revoked_at: sql<Date>`now()` })
    .where("user_id", "=", userId)
    .where("revoked_at", "is", null)
    .execute();
}
