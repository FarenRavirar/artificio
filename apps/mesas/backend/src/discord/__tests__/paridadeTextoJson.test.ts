import { describe, expect, it, vi } from 'vitest';

// Spec 108 §7.6.2: o mesmo anúncio, por texto colado e por JSON, produz os mesmos campos.
// Escopo de servidor (guild/canal/mensagem) é o único que muda; aliases e roles vêm
// vazios nos dois casos (mocks abaixo), então nada de escopo altera o parse aqui.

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
import { textToRawMessage } from '../../inbox/adapters/textToRawMessage.js';
import type { ImportRawMessage } from '../types.js';

const ANUNCIO = 'Título: Mesa de Paridade\nSistema: D&D 5e\nVagas: 4\nDia e horário: Sexta às 20:00h';
const AUTOR = 'Autor Um';
const CRIADA_EM = new Date('2026-12-01T20:00:00.000Z');

// Mesma mensagem no formato do JSON do exportador (com servidor e canal reais).
function rawDoJson(content: string): ImportRawMessage {
  return {
    source_kind: 'discord_chat_exporter_json',
    discord_message_id: 'msg-paridade',
    discord_channel_id: 'chan-paridade',
    discord_guild_id: 'guild-paridade',
    discord_author_id: null,
    discord_author_name: AUTOR,
    discord_message_url: 'https://example.invalid/msg',
    content_raw: content,
    attachments: [],
    embeds: [],
    message_created_at: CRIADA_EM,
    message_edited_at: null,
    discord_thread_name: '',
  } as unknown as ImportRawMessage;
}

// Escopo de servidor: só estes campos do raw diferem entre texto e JSON. O texto não tem ids reais.
const CAMPOS_DE_ESCOPO = ['source_kind', 'discord_message_id', 'discord_channel_id', 'discord_guild_id', 'discord_message_url'] as const;
const CAMPOS_DE_ESCOPO_NO_SOURCE = ['guild_id', 'channel_id', 'message_id', 'message_url'] as const;

// Tira do rascunho só o escopo de servidor de `source`; o resto precisa bater por igual.
function semEscopoDeServidor(draft: unknown): unknown {
  if (!draft || typeof draft !== 'object') return draft;
  const { source, ...resto } = draft as Record<string, unknown>;
  const fonte = { ...(source as Record<string, unknown>) };
  for (const campo of CAMPOS_DE_ESCOPO_NO_SOURCE) delete fonte[campo];
  return { ...resto, source: fonte };
}

describe('paridade texto x JSON (spec 108 §7.6.2)', () => {
  it('mesmo anúncio produz os mesmos campos de mesa e de rascunho', async () => {
    const texto = textToRawMessage(ANUNCIO, undefined, AUTOR);
    // O adaptador de texto usa "agora" como data; a paridade compara com a mesma data do JSON.
    const rawTexto = { ...texto, message_created_at: CRIADA_EM } as ImportRawMessage;

    const porTexto = await parseDiscordRawMessage(rawTexto, { observar: false });
    const porJson = await parseDiscordRawMessage(rawDoJson(ANUNCIO), { observar: false });

    expect(porTexto).not.toBeNull();
    expect(porJson).not.toBeNull();
    expect(porTexto?.parsed.table).toEqual(porJson?.parsed.table);
    // No rascunho, só `source` carrega escopo de servidor (guild, canal, id e URL da mensagem).
    expect(semEscopoDeServidor(porTexto?.normalized.draft)).toEqual(semEscopoDeServidor(porJson?.normalized.draft));
    expect(porTexto?.parsed.table.title).toBe('Mesa de Paridade');
  });

  it('o escopo de servidor que difere é só o listado em CAMPOS_DE_ESCOPO', () => {
    const texto = textToRawMessage(ANUNCIO, undefined, AUTOR) as unknown as Record<string, unknown>;
    const json = rawDoJson(ANUNCIO) as unknown as Record<string, unknown>;
    const diferentes = Object.keys(json).filter((k) => JSON.stringify(json[k]) !== JSON.stringify(texto[k]));
    expect(diferentes.filter((k) => !(CAMPOS_DE_ESCOPO as readonly string[]).includes(k))).toEqual(['message_created_at']);
  });
});
