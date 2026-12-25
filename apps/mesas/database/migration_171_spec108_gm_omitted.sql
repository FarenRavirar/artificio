-- @class: manual-risk
-- @requires-backup: true
-- @author: spec-108
-- @created: 2026-12-24
-- @description: marca gm_omitted em tables (mesa de anunciante sem mestre, opção explícita) e recria tables_announcer_requires_name aceitando essa marca

-- Só ADD COLUMN e troca de CHECK por um mais frouxo: linhas existentes continuam válidas.
-- DROP CONSTRAINT IF EXISTS + ADD CONSTRAINT (não o template DO $$ de checagem por nome):
-- a constraint antiga tem o mesmo nome e seria pulada em silêncio, mantendo a regra velha.
-- Rollback: ALTER TABLE tables DROP CONSTRAINT tables_announcer_requires_name; restaurar o CHECK
-- de migration_04; ALTER TABLE tables DROP COLUMN gm_omitted (só depois de nenhuma linha depender dele).

BEGIN;

ALTER TABLE tables
  ADD COLUMN IF NOT EXISTS gm_omitted BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE tables DROP CONSTRAINT IF EXISTS tables_announcer_requires_name;

ALTER TABLE tables
  ADD CONSTRAINT tables_announcer_requires_name
  CHECK (
    publisher_role <> 'announcer'
    OR gm_omitted
    OR (actual_gm_name IS NOT NULL AND char_length(btrim(actual_gm_name)) >= 2)
  );

-- Validação: a constraint nova tem que aceitar a marca e continuar exigindo nome sem ela.
DO $$
DECLARE
  def TEXT;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO def
  FROM pg_constraint
  WHERE conname = 'tables_announcer_requires_name'
    AND conrelid = 'tables'::regclass;
  IF def IS NULL OR def NOT LIKE '%gm_omitted%' THEN
    RAISE EXCEPTION 'Migration 171 failed: tables_announcer_requires_name sem gm_omitted';
  END IF;
END $$;

COMMIT;
