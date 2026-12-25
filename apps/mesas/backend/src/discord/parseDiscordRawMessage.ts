import type { DiscordRoleMapping } from '../db/types.js';
import { extractBodyFromEmbeds, parseDiscordAnnouncement } from './parseDiscordAnnouncement.js';
import type { MatchEntry, SystemEntry } from './parseDiscordAnnouncement.js';
import { normalizeDiscordTableDraft } from './normalizeDiscordTableDraft.js';
import { loadActiveLabelAliases } from './learningRules.js';
import { carregarMapeamentos, observarIdsDoAnuncio, registrarObservacoes } from './roleMappings.js';
import {
  loadSystemsForParser,
  loadVttPlatformsForParser,
  loadCommunicationPlatformsForParser,
  loadScenariosForParser,
} from './shared.js';
import type { ImportRawMessage } from './types.js';

/** Catálogos de VTT/comunicação/cenário já carregados (batch). Ausente = carrega aqui. */
export type ParserPlatformCatalogs = { vttPlatforms?: MatchEntry[]; communicationPlatforms?: MatchEntry[]; scenarios?: MatchEntry[] };

export type ParseDiscordRawOptions = {
  systems?: SystemEntry[];
  catalogs?: ParserPlatformCatalogs;
  replyContext?: string;
  /**
   * true: registra o que cada id de role/emoji parece significar na fila de revisão
   * (spec 099). false: editor público — não grava observação nenhuma.
   */
  observar: boolean;
};

export type ParsedDiscordRaw = {
  parsed: NonNullable<ReturnType<typeof parseDiscordAnnouncement>>;
  normalized: ReturnType<typeof normalizeDiscordTableDraft>;
  systems: SystemEntry[];
};

/**
 * Motor único de preparo + parse + normalização de um anúncio (spec 108, R1).
 * Usado pelo runner do JSON (routes/discord/utils.ts), pelo reparse e pelo import
 * de texto (routes/inbox) e pelo editor público (parseTextForPreview). Nenhum outro
 * ponto chama `parseDiscordAnnouncement` diretamente.
 */
export async function parseDiscordRawMessage(
  raw: ImportRawMessage,
  opts: ParseDiscordRawOptions,
): Promise<ParsedDiscordRaw | null> {
  const sys = opts.systems ?? await loadSystemsForParser();
  const catalogs = opts.catalogs;
  const [vttPlatforms, communicationPlatforms, scenarios] = await Promise.all([
    catalogs?.vttPlatforms ?? loadVttPlatformsForParser(),
    catalogs?.communicationPlatforms ?? loadCommunicationPlatformsForParser(),
    catalogs?.scenarios ?? loadScenariosForParser(),
  ]);
  // DEB-052-02: rótulos aprendidos de correção humana (label_alias) — estende
  // a allowlist fixa sem precisar codificar cada variação. Achado CodeRabbit
  // (PR #144): escopo de leitura tinha que bater com o de gravação
  // (`recordLabelAliasFromCorrection` grava com guild+channel+author vindos de
  // `source`, igual `learningScope` de `enrichDraftWithLlm`) — só `guild_id`
  // aqui fazia o scope_hash nunca casar, aliases aprendidos nunca eram
  // encontrados. Texto colado chega com guild/channel/author vazios: o escopo
  // vira só o global, o mesmo que o learning-store consulta para regras globais.
  const labelAliases = await loadActiveLabelAliases({
    guild_id: raw.discord_guild_id || null,
    channel_id: raw.discord_channel_id || null,
    author_id: raw.discord_author_id || null,
  });
  // Spec 099 — role/emoji como tag. Duas coisas acontecem aqui, e são
  // independentes de propósito:
  //
  // 1. OBSERVAR: registra o que cada id parece significar, a partir do rótulo
  //    da linha e do texto ao lado. Isso alimenta a fila de revisão; nada entra
  //    no draft por conta disso. Falha aqui não pode derrubar o parse — é
  //    aprendizado, não requisito —, daí o catch silencioso. Só com `observar`.
  // 2. APLICAR: traduz os ids já CONFIRMADOS antes da extração, para que
  //    `Sistema: <@&123>` seja lido como `Sistema: D&D 2024`.
  const guildId = raw.discord_guild_id || null;
  const [roleMappings] = await Promise.all([
    // Sem mapeamento o parse degrada para o comportamento antigo (id some do
    // texto); com exceção, ele morreria. Recurso opcional não derruba o
    // caminho principal.
    carregarMapeamentos(guildId).catch((err: unknown) => {
      console.warn('[roleMappings] falha ao carregar (parse segue sem tradução):', err);
      return new Map<string, DiscordRoleMapping>();
    }),
    opts.observar
      // Observa `content_raw` E os embeds, SOMADOS — não um ou outro. O parser escolhe uma
      // fonte porque precisa de UM corpo; a observação não escolhe nada, ela só aprende
      // ids, e todo id visto é evidência. Com `||`, mensagem que tem as duas coisas (corpo
      // de uma linha + campos no embed, arranjo comum em fórum) nunca ensinava as roles do
      // embed, e elas não chegavam à fila de revisão. `registrarObservacoes` já deduplica
      // por id, então id repetido nas duas fontes continua virando uma linha só. Achado do
      // CodeRabbit.
      ? registrarObservacoes(
        guildId,
        observarIdsDoAnuncio(
          [raw.content_raw?.trim() ?? '', extractBodyFromEmbeds(raw.embeds ?? [])]
            .filter(Boolean)
            .join('\n'),
        ),
        // Id da mensagem: sem ele o contador de ocorrencias nao distingue anuncio novo
        // de reprocessamento do MESMO anuncio, e a fila de revisao ordena por ele.
        // Achado do Codex (P2).
        raw.discord_message_id ?? null,
      ).catch((err: unknown) => {
        console.warn('[roleMappings] falha ao registrar observação (parse segue):', err);
      })
      : Promise.resolve(),
  ]);

  const parsed = parseDiscordAnnouncement(raw, sys, opts.replyContext, { vtt: vttPlatforms, communication: communicationPlatforms, scenarios }, labelAliases, roleMappings);
  if (!parsed) return null;
  const normalized = normalizeDiscordTableDraft(parsed, sys);
  return { parsed, normalized, systems: sys };
}
