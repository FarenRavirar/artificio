import jwt from "jsonwebtoken";
import { describe, expect, it } from "vitest";
import type { AccountsEnv } from "./env.js";
import { signRefreshToken, verifyRefreshToken } from "./tokens.js";

const env = {
  JWT_REFRESH_SECRET: "refresh-secret-refresh-secret-refresh",
} as AccountsEnv;

const JTI = "7d3c1e2a-4b5f-4c8d-9e0f-1a2b3c4d5e6f";

const moderator = {
  id: "moderator-1",
  email: "moderator@example.com",
  name: "Moderação",
  role: "moderator" as const,
  roleVersion: 7,
  avatar: null,
};

describe("refresh tokens", () => {
  it("accepts moderator, preserves role version and returns the jti", () => {
    const token = signRefreshToken(moderator, env, JTI);

    expect(verifyRefreshToken(token, env)).toMatchObject({
      jti: JTI,
      user: { id: "moderator-1", role: "moderator", roleVersion: 7 },
    });
  });

  it("rejects a refresh without jti (emitido antes da migration_013)", () => {
    const legado = jwt.sign(
      { sub: "moderator-1", email: moderator.email, name: moderator.name, role: "moderator", typ: "refresh" },
      env.JWT_REFRESH_SECRET,
      { algorithm: "HS256", expiresIn: "7d" },
    );

    expect(verifyRefreshToken(legado, env)).toBeNull();
  });

  it("rejects a jti that is not a UUID", () => {
    const token = signRefreshToken(moderator, env, "nao-e-uuid");

    expect(verifyRefreshToken(token, env)).toBeNull();
  });

  it("rejects a token signed with another secret", () => {
    const token = jwt.sign(
      { sub: "moderator-1", email: moderator.email, name: moderator.name, role: "moderator", typ: "refresh", jti: JTI },
      "outro-segredo-outro-segredo-outro",
      { algorithm: "HS256", expiresIn: "7d" },
    );

    expect(verifyRefreshToken(token, env)).toBeNull();
  });

  it("rejects an access token used as refresh (typ ausente)", () => {
    const token = jwt.sign(
      { sub: "moderator-1", email: moderator.email, name: moderator.name, role: "moderator", jti: JTI },
      env.JWT_REFRESH_SECRET,
      { algorithm: "HS256", expiresIn: "7d" },
    );

    expect(verifyRefreshToken(token, env)).toBeNull();
  });
});
