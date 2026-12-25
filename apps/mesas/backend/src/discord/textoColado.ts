import { db } from '../db/index.js';

// Origem global "Texto colado (admin)" (migration_170). Id e channel_id são fixos e
// nunca existem no Discord: nenhuma rota pode usar esta origem para chamar a API do
// Discord nem para apagar mensagens por fonte (o CASCADE levaria os rascunhos).
export const TEXTO_COLADO_SOURCE_ID = 'a1a10108-0000-4000-8000-000000000001';
export const TEXTO_COLADO_CHANNEL_ID = 'texto-colado-admin';

export function isTextoColadoSource(source: { id: string; channel_id: string }): boolean {
  return source.id === TEXTO_COLADO_SOURCE_ID || source.channel_id === TEXTO_COLADO_CHANNEL_ID;
}

/** Subquery: ids de mensagens de texto colado (source_kind manual_paste) na fila discord_import_messages. */
export function textoColadoMessageIds() {
  return db.selectFrom('discord_import_messages').select('id').where('source_kind', '=', 'manual_paste');
}

/** Rascunho cuja mensagem de origem veio do texto colado (não do Discord nem do JSON). */
export async function isTextoColadoMessage(messageId: string | null | undefined): Promise<boolean> {
  if (!messageId) return false;
  const row = await db
    .selectFrom('discord_import_messages')
    .select('source_kind')
    .where('id', '=', messageId)
    .executeTakeFirst();
  return row?.source_kind === 'manual_paste';
}

/** Rascunho de texto colado, pelo id do próprio rascunho. */
export async function isTextoColadoDraft(draftId: string): Promise<boolean> {
  const row = await db
    .selectFrom('discord_import_table_drafts')
    .select('discord_message_id')
    .where('id', '=', draftId)
    .executeTakeFirst();
  return isTextoColadoMessage(row?.discord_message_id);
}
