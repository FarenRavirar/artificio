import jwt from "jsonwebtoken";
import type { User } from "@artificio/auth";
import type { AccountsEnv } from "./env.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function signAccessToken(user: User, env: AccountsEnv) {
  return jwt.sign(
    {
      sub: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      role_version: user.roleVersion,
      avatar: user.avatar ?? null,
    },
    env.JWT_SECRET,
    { algorithm: "HS256", expiresIn: "15m" },
  );
}

/**
 * Refresh com `jti` (migration_013): o id vai no claim `jti` e é gravado em
 * `refresh_sessions`. Sem sessão ativa com esse id, o refresh não vale.
 */
export function signRefreshToken(user: User, env: AccountsEnv, jti: string) {
  return jwt.sign(
    {
      sub: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      role_version: user.roleVersion,
      avatar: user.avatar ?? null,
      typ: "refresh",
    },
    env.JWT_REFRESH_SECRET,
    { algorithm: "HS256", expiresIn: "7d", jwtid: jti },
  );
}

export function verifyRefreshToken(
  token: string,
  env: AccountsEnv,
): { user: User; jti: string } | null {
  try {
    const payload = jwt.verify(token, env.JWT_REFRESH_SECRET, {
      algorithms: ["HS256"],
    });
    if (!payload || typeof payload !== "object") return null;
    const claims = payload as Partial<User> & {
      role_version?: unknown;
      sub?: unknown;
      typ?: unknown;
    };
    if (
      claims.typ !== "refresh" ||
      typeof claims.sub !== "string" ||
      typeof claims.email !== "string" ||
      typeof claims.name !== "string" ||
      (claims.role !== "user" && claims.role !== "moderator" && claims.role !== "admin")
    ) {
      return null;
    }
    // Refresh emitido antes da migration_013 não tem jti: não vale mais (força login).
    if (typeof payload.jti !== "string" || !UUID_RE.test(payload.jti)) return null;
    return {
      jti: payload.jti,
      user: {
        id: claims.sub,
        email: claims.email,
        name: claims.name,
        role: claims.role,
        roleVersion:
          typeof claims.role_version === "number" && Number.isSafeInteger(claims.role_version)
            ? claims.role_version
            : undefined,
        avatar: typeof claims.avatar === "string" ? claims.avatar : null,
      },
    };
  } catch {
    return null;
  }
}
