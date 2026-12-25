import { describe, expect, it, vi, beforeEach } from 'vitest';

vi.mock('../shared', () => ({
  loadSystemsForParser: vi.fn().mockResolvedValue([]),
  loadVttPlatformsForParser: vi.fn().mockResolvedValue([]),
  loadCommunicationPlatformsForParser: vi.fn().mockResolvedValue([]),
  loadScenariosForParser: vi.fn().mockResolvedValue([]),
}));
vi.mock('../learningRules', () => ({
  loadActiveLabelAliases: vi.fn().mockResolvedValue({}),
}));
vi.mock('../roleMappings', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../roleMappings.js')>()),
  carregarMapeamentos: vi.fn().mockResolvedValue(new Map()),
  registrarObservacoes: vi.fn().mockResolvedValue(undefined),
}));

import { parseDiscordRawMessage } from '../parseDiscordRawMessage.js';
import { registrarObservacoes } from '../roleMappings.js';
import type { ImportRawMessage } from '../types.js';

function rawComTexto(content: string): ImportRawMessage {
  return {
    source_kind: 'manual_paste',
    discord_message_id: 'msg-1',
    discord_channel_id: 'chan-1',
    discord_guild_id: 'guild-1',
    discord_author_id: null,
    discord_author_name: null,
    discord_message_url: null,
    content_raw: content,
    attachments: [],
    embeds: [],
    message_created_at: null,
    message_edited_at: null,
    discord_thread_name: '',
  } as unknown as ImportRawMessage;
}

const ANUNCIO = 'Título: Mesa de Teste\nSistema: D&D 5e\nVagas: 4 <@&123>';

describe('parseDiscordRawMessage (spec 108 R1)', () => {
  beforeEach(() => {
    vi.mocked(registrarObservacoes).mockClear();
  });

  it('observar:true registra observação de roles do anúncio', async () => {
    const result = await parseDiscordRawMessage(rawComTexto(ANUNCIO), { observar: true });

    expect(result).not.toBeNull();
    expect(result?.parsed.table.title).toBe('Mesa de Teste');
    expect(registrarObservacoes).toHaveBeenCalledWith('guild-1', expect.any(Array), 'msg-1');
  });

  it('observar:false não chama registrarObservacoes e devolve o mesmo parse', async () => {
    const result = await parseDiscordRawMessage(rawComTexto(ANUNCIO), { observar: false });

    expect(registrarObservacoes).not.toHaveBeenCalled();
    expect(result?.parsed.table.title).toBe('Mesa de Teste');
    expect(result?.normalized.draft.table.title).toBe('Mesa de Teste');
  });

  it('texto vazio devolve null', async () => {
    const result = await parseDiscordRawMessage(rawComTexto('   '), { observar: true });

    expect(result).toBeNull();
  });

  it('falha ao registrar observação não derruba o parse', async () => {
    vi.mocked(registrarObservacoes).mockRejectedValueOnce(new Error('db fora'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const result = await parseDiscordRawMessage(rawComTexto(ANUNCIO), { observar: true });

    expect(result?.parsed.table.title).toBe('Mesa de Teste');
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
