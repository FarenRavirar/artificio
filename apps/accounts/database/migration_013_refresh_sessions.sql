-- @class: online-safe
-- @requires-backup: false
-- @author: sessao-26-12-11_1-accounts-revoga-refresh
-- @created: 2026-12-11
-- @description: Tabela refresh_sessions: cada refresh token carrega um jti que é gravado aqui; logout e rotação revogam o jti, e o refresh só aceita jti ativo
-- @rollback: DROP INDEX IF EXISTS refresh_sessions_user_id_idx; DROP INDEX IF EXISTS refresh_sessions_expires_at_idx; DROP TABLE IF EXISTS refresh_sessions;

-- Lacuna medida (2026-12-11): `/api/auth/logout` só limpa cookies, e `/api/auth/refresh`
-- valida o refresh apenas pela assinatura, então um refresh copiado antes do logout
-- reemite sessão por até 7 dias (`tokens.ts` expiresIn "7d").
--
-- Esta tabela torna o refresh revogável no servidor. Não há tabela de sessão de
-- acesso: o access token segue stateless (15 min), e os consumidores do
-- packages/auth não consultam esta tabela.
--
-- online-safe: só CREATE TABLE/INDEX IF NOT EXISTS, sem DROP/TRUNCATE/DELETE de
-- dados. Idempotente (roda 2x sem erro).

CREATE TABLE IF NOT EXISTS refresh_sessions (
  jti UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ NULL,
  -- jti que substituiu esta sessão na rotação. Reuso dentro da janela de corrida
  -- (REUSE_WINDOW_MS, refreshSessions.ts) só é benigno quando há substituto; logout
  -- deixa NULL e reuso após logout continua derrubando a cadeia.
  replaced_by UUID NULL
);

CREATE INDEX IF NOT EXISTS refresh_sessions_user_id_idx ON refresh_sessions (user_id);
CREATE INDEX IF NOT EXISTS refresh_sessions_expires_at_idx ON refresh_sessions (expires_at);

-- Validação: falha alto se a tabela não existir ou se faltar coluna.
DO $$
BEGIN
  IF (
    SELECT count(*) FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'refresh_sessions'
      AND column_name IN ('jti', 'user_id', 'created_at', 'expires_at', 'revoked_at', 'replaced_by')
  ) <> 6 THEN
    RAISE EXCEPTION 'Migration failed: refresh_sessions incompleta';
  END IF;
END $$;
