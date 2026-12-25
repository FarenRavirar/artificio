-- @class: online-safe
-- @requires-backup: false
-- @author: spec-108
-- @created: 2026-12-24
-- @description: origem global desligada "Texto colado (admin)" em discord_import_sources, para o import por texto gravar na fila discord_import_messages (source_kind manual_paste)

-- Só INSERT. Origem fixa (id e channel_id conhecidos pelo backend em discord/textoColado.ts):
-- enabled=false e auto_sync_enabled=false, então o syncDiscordChannels e o /fetch nunca a usam.
-- channel_id sintético nunca existe no Discord; o backend bloqueia qualquer chamada à API com ele.
-- Rollback: DELETE FROM discord_import_sources WHERE id = 'a1a10108-0000-4000-8000-000000000001'
-- (só se nenhuma mensagem apontar para ela).

BEGIN;

INSERT INTO discord_import_sources (
  id, guild_id, channel_id, channel_name, enabled, auto_sync_enabled, channel_type
) VALUES (
  'a1a10108-0000-4000-8000-000000000001'::uuid,
  'texto-colado',
  'texto-colado-admin',
  'Texto colado (admin)',
  FALSE,
  FALSE,
  'text'
)
ON CONFLICT DO NOTHING;

-- Validacao: falha alto se a origem nao existir ou estiver ligada.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM discord_import_sources
    WHERE id = 'a1a10108-0000-4000-8000-000000000001'::uuid
      AND channel_id = 'texto-colado-admin'
      AND enabled = FALSE
      AND auto_sync_enabled = FALSE
  ) THEN
    RAISE EXCEPTION 'Migration 170 failed: origem Texto colado (admin) ausente ou ligada';
  END IF;
END $$;

COMMIT;
