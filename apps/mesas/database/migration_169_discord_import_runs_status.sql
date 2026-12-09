-- @class: online-safe
-- @requires-backup: false
-- @author: spec-048
-- @created: 2026-12-09
-- @description: discord_import_runs ganha status e progresso da analise assincrona (running/done/failed)

-- Rodadas antigas nascem 'done' pelo DEFAULT: ja foram analisadas (ou nunca tiveram analise).
-- Nada e removido; so colunas novas com DEFAULT.

BEGIN;

ALTER TABLE discord_import_runs ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'done';
ALTER TABLE discord_import_runs ADD COLUMN IF NOT EXISTS parse_total INTEGER NOT NULL DEFAULT 0;
ALTER TABLE discord_import_runs ADD COLUMN IF NOT EXISTS parse_done INTEGER NOT NULL DEFAULT 0;
ALTER TABLE discord_import_runs ADD COLUMN IF NOT EXISTS parse_discarded INTEGER NOT NULL DEFAULT 0;
ALTER TABLE discord_import_runs ADD COLUMN IF NOT EXISTS parse_ignored INTEGER NOT NULL DEFAULT 0;
ALTER TABLE discord_import_runs ADD COLUMN IF NOT EXISTS parse_errors INTEGER NOT NULL DEFAULT 0;
ALTER TABLE discord_import_runs ADD COLUMN IF NOT EXISTS error_message TEXT;
ALTER TABLE discord_import_runs ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- ADD CONSTRAINT nao aceita IF NOT EXISTS (deploy-flow.md §3): DO $$ checando pg_constraint.
-- NOT VALID evita varrer a tabela; as linhas existentes ja sao 'done', so vale para o futuro.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'discord_import_runs_status_check'
      AND conrelid = 'discord_import_runs'::regclass
  ) THEN
    ALTER TABLE discord_import_runs ADD CONSTRAINT discord_import_runs_status_check
      CHECK (status IN ('running', 'done', 'failed')) NOT VALID;
  END IF;
END $$;

-- Validacao: falha alto se alguma coluna nao nasceu.
DO $$
DECLARE
  expected TEXT[] := ARRAY['status', 'parse_total', 'parse_done', 'parse_discarded',
                           'parse_ignored', 'parse_errors', 'error_message', 'updated_at'];
  col TEXT;
BEGIN
  FOREACH col IN ARRAY expected LOOP
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_name = 'discord_import_runs' AND column_name = col
    ) THEN
      RAISE EXCEPTION 'Migration 169 failed: discord_import_runs.% not created', col;
    END IF;
  END LOOP;
END $$;

COMMIT;
