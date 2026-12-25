import crypto from 'node:crypto';
import { stripNullBytes } from '../../discord/parseDiscordAnnouncement.js';
import type { ImportRawMessage } from '../types.js';

// authorName: nome do cabeçalho "Autor — HH:MM" do bloco (segmentAnnouncementBlocks).
// Só o nome: o horário do cabeçalho nunca vira data da mensagem. discord_author_id
// fica null (texto colado não tem id), então o contato por autor não é ativado.
export function textToRawMessage(rawText: string, threadName?: string, authorName?: string | null): ImportRawMessage {
  return {
    source_kind: 'manual_paste',
    discord_message_id: crypto.randomUUID(),
    discord_channel_id: '',
    discord_guild_id: '',
    discord_author_id: null,
    discord_author_name: authorName ?? null,
    discord_message_url: null,
    // Achado 2026-07-16: mesma sanitização dos demais adapters de ingestão —
    // colagem manual também pode trazer 0x00 (copy/paste corrompido).
    content_raw: stripNullBytes(rawText.normalize('NFKC').trim()),
    attachments: [],
    embeds: [],
    message_created_at: new Date(),
    message_edited_at: null,
    discord_thread_name: threadName ?? '',
  };
}
