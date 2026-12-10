import type { CoverQuality, ImportRawMessage, DiscordSlotsAmbiguity, ImportTableDraft, DiscordTableDraftTable, TableDraftType, TableDraftModality, TableDraftPriceType, TableDraftFrequency, TableDraftAgeRating, TableDraftExperienceLevel, TableDraftTableLevel } from './types.js';
import { aplicarMapeamentos } from './roleMappings.js';
import { trimTrailingUrlWrappers } from '../utils/contactUrls.js';
import type { DiscordRoleMapping } from '../db/types.js';
// T7.1b (spec 096): as quatro funções vinham de uma cópia local de 561 linhas
// (`services/systemSuggestionCandidates.ts`) idêntica ao pacote — este arquivo
// já importava `normalizeSettingStyles` do pacote na linha de baixo, ou seja,
// duas fontes para a mesma biblioteca. A cópia foi apagada.
import {
  normalizeSystemName,
  scoreSystemCandidates,
  similarity,
  normalizeSettingStyles,
} from '@artificio/catalog-matching';

export interface SystemEntry {
  id: string;
  name: string;
  name_pt: string | null;
  aliases: string[];
  slug?: string | null;
  path_slug?: string | null;
  node_type?: string;
  parent_id?: string | null;
}

interface SystemMatchResult {
  system: SystemEntry;
  notes: string[];
}

/**
 * Fase A (spec 058): entrada genérica de matching contra banco de referência
 * (nome + aliases), sem os conceitos específicos de sistema (name_pt, versão/edição).
 * `SystemEntry` continua sendo o tipo usado pra sistema (mais rico); `MatchEntry` é o
 * shape mínimo reusado por VTT/plataforma de comunicação, que só têm nome/slug no banco.
 */
export interface MatchEntry {
  id: string;
  name: string;
  aliases: string[];
}

// Extrai texto dos embeds Discord quando content_raw está vazio
/** Texto util dentro dos embeds. Exportada para que a OBSERVACAO de roles
 * (`routes/discord/utils.ts`) veja o mesmo conteudo que o parser ve — anuncio
 * de forum vive no embed, e sem isto ele nunca ensinaria role nenhuma. */
/** `nome: valor` de UM campo de embed, ou `null` se o campo nao tiver os dois. */
function textoDoCampoDeEmbed(field: unknown): string | null {
  if (typeof field !== 'object' || field === null) return null;
  const f = field as Record<string, unknown>;
  if (typeof f.name !== 'string' || typeof f.value !== 'string') return null;
  return `${f.name}: ${f.value}`;
}

/** Trechos uteis de UM embed: a description, depois cada campo. */
function textosDeUmEmbed(embed: unknown): string[] {
  if (typeof embed !== 'object' || embed === null) return [];
  const e = embed as Record<string, unknown>;
  const partes: string[] = [];
  if (typeof e.description === 'string' && e.description.trim()) partes.push(e.description.trim());
  if (Array.isArray(e.fields)) {
    for (const field of e.fields) {
      const texto = textoDoCampoDeEmbed(field);
      if (texto) partes.push(texto);
    }
  }
  return partes;
}

export function extractBodyFromEmbeds(embeds: unknown[]): string {
  if (!embeds || embeds.length === 0) return '';
  return embeds.flatMap(textosDeUmEmbed).join('\n');
}

function readStringField(value: Record<string, unknown>, key: string): string | null {
  const field = value[key];
  return typeof field === 'string' && field.trim() ? field.trim() : null;
}

function readNumberField(value: Record<string, unknown>, key: string): number | null {
  const field = value[key];
  return typeof field === 'number' && Number.isFinite(field) ? field : null;
}

interface CoverCandidate {
  url: string;
  width: number;
  height: number;
  size: number;
}

/** Extrai um candidato a capa de um attachment, ou null se não for imagem válida. */
function readCoverCandidate(attachment: unknown): CoverCandidate | null {
  if (typeof attachment !== 'object' || attachment === null) return null;
  const record = attachment as Record<string, unknown>;

  // Tentar content_type primeiro (formato bot-fetch) — compat retroativa
  const contentType = readStringField(record, 'content_type')?.toLowerCase() ?? '';
  // Fallback: extensão do filename (ChatExporter usa `filename`; bot-fetch, `fileName`)
  const fileName = (readStringField(record, 'filename') ?? readStringField(record, 'fileName'))?.toLowerCase() ?? '';

  // É imagem? Checar content_type OU extensão
  const isImageByContentType = contentType.startsWith('image/') && contentType !== 'image/svg+xml';
  const isImageByExt = /\.(png|jpe?g|webp|gif)(\?|$)/i.test(fileName);

  if (!isImageByContentType && !isImageByExt) return null;
  if (contentType === 'image/svg+xml' || fileName.endsWith('.svg')) return null;

  const url = readStringField(record, 'url');
  if (!url) return null;

  return {
    url,
    width: readNumberField(record, 'width') ?? 0,
    height: readNumberField(record, 'height') ?? 0,
    size: readNumberField(record, 'size') ?? readNumberField(record, 'fileSizeBytes') ?? 0,
  };
}

function extractCoverFromAttachments(attachments: unknown[]): { url: string; quality: CoverQuality } | null {
  const candidates: CoverCandidate[] = [];
  for (const attachment of attachments) {
    const candidate = readCoverCandidate(attachment);
    if (candidate) candidates.push(candidate);
  }
  if (candidates.length === 0) return null;

  // Banner: priorizar o mais "deitado" (maior razão largura/altura). Anúncios com
  // 2+ imagens (capa retrato + banner paisagem) devem usar o banner. Empate/sem
  // dimensão → mantém a ordem original (primeira imagem do post). Razão 1 (quadrado)
  // ou <1 (retrato) perde para qualquer paisagem (>1).
  const aspect = (c: CoverCandidate) => (c.width > 0 && c.height > 0 ? c.width / c.height : 0);
  // initial value explícito (candidates.length > 0 garantido acima) — REV-040.
  const cover = candidates.reduce((best, c) => (aspect(c) > aspect(best) ? c : best), candidates[0]);

  // ChatExporter/bot-fetch: width >= 800 && size >= 50000 → 'standard'; senão 'low'.
  const quality: CoverQuality = cover.width >= 800 && cover.size >= 50000 ? 'standard' : 'low';
  return { url: cover.url, quality };
}

/** Formata bytes em string legível (MB/KB/B), ou desconhecido se ausente. */
function formatAttachmentSize(bytes: number | null): string {
  if (!bytes) return 'tamanho desconhecido';
  if (bytes >= 1_048_576) return `${(bytes / 1_048_576).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

const COVER_IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif']);

/** Gera notas para anexos não-imagem (vídeo, arquivo grande, .txt, etc.). */
function buildAttachmentNotes(attachments: unknown[]): string[] {
  const notes: string[] = [];
  for (const att of attachments) {
    if (typeof att !== 'object' || att === null) continue;
    const a = att as Record<string, unknown>;
    const fileName = readStringField(a, 'fileName') ?? readStringField(a, 'filename');
    const url = readStringField(a, 'url');
    if (!fileName || !url) continue;

    const ext = (fileName.split('.').pop() ?? '').toLowerCase();
    // Já tratado como cover? Pular
    if (COVER_IMAGE_EXTENSIONS.has(ext)) continue;

    const sizeStr = formatAttachmentSize(readNumberField(a, 'fileSizeBytes'));
    notes.push(`Anexo: ${fileName} (${sizeStr}) — ${url}`);
  }
  return notes;
}

function buildRawEvidence(
  text: string,
  attachments: unknown[],
  embeds: unknown[],
): NonNullable<DiscordTableDraftTable['_raw_evidence']> | null {
  const roleMentions = Array.from(new Set(Array.from(text.matchAll(/<@&(\d+)>/g), (m) => `<@&${m[1]}>`)));
  const userMentions = Array.from(new Set(Array.from(text.matchAll(/<@!?(\d+)>/g), (m) => `<@${m[1]}>`)));
  const attachmentEvidence = attachments.flatMap((att) => {
    if (typeof att !== 'object' || att === null) return [];
    const a = att as Record<string, unknown>;
    const url = readStringField(a, 'url');
    if (!url) return [];
    return [{
      file_name: readStringField(a, 'fileName') ?? readStringField(a, 'filename'),
      url,
    }];
  });
  const embedEvidence = embeds.flatMap((embed) => {
    if (typeof embed !== 'object' || embed === null) return [];
    const e = embed as Record<string, unknown>;
    const title = readStringField(e, 'title');
    const url = readStringField(e, 'url');
    if (!title && !url) return [];
    return [{ title, url }];
  });

  const evidence: NonNullable<DiscordTableDraftTable['_raw_evidence']> = {};
  if (roleMentions.length > 0) evidence.role_mentions = roleMentions;
  if (userMentions.length > 0) evidence.user_mentions = userMentions;
  if (attachmentEvidence.length > 0) evidence.attachments = attachmentEvidence;
  if (embedEvidence.length > 0) evidence.embeds = embedEvidence;
  return Object.keys(evidence).length > 0 ? evidence : null;
}

// Remove sufixo ™ / ® de strings
function cleanTrademark(s: string): string {
  return s.replace(/[™®]/g, '').trim();
}

// Normaliza string para comparação: remove acentos, lowercase, colapsa espaços.
// Exportado (PR #301) para `llmAssist` conferir se a `evidence` devolvida pelo
// modelo existe mesmo na bio — é a mesma pergunta que o parser já fazia sobre
// nome de sistema, e duplicar a normalização faria as duas divergirem com o tempo.
export function normalize(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Detecta o sistema a partir do texto usando a lista de sistemas do banco.
 * Testa: name, name_pt e todos os aliases de cada entrada.
 * Retorna o primeiro match encontrado.
 */
function stripVersionSuffix(value: string): { stripped: string; version: string | null } {
  // Ancora a versão no fim por um único espaço — evita `(.*?)\s+` (backtracking,
  // `.` sobrepõe `\s`). A alternação antiga `(\d+...e?)|(\d+e)` era redundante.
  // `['’]?\d{0,2}` no fim cobre edição estilo "5e'24"/"5e'24" (apóstrofo + ano
  // curto de 2 dígitos) — achado real: "D&D 5e'24" (D:\teste [part 2].json)
  // não batia porque a string terminava em `'24`, não em dígito puro.
  const trimmed = value.trim();
  const match = /\s(\d+(?:\.\d+)?e?)['’]?\d{0,2}$/i.exec(trimmed);
  if (!match) return { stripped: value, version: null };
  const stripped = trimmed.slice(0, match.index).trim();
  const version = trimmed.slice(match.index).trim();
  if (!stripped) return { stripped: value, version: null };
  return { stripped, version };
}

/**
 * Fase A (spec 058): motor genérico de matching contra banco de referência (nome +
 * aliases), reusado por sistema/VTT/comunicação. `getNames(entry)` extrai os candidatos
 * de nome com prioridade (sistema tem name+name_pt+aliases; VTT/comunicação só nome).
 */
type CandidateName = { value: string | null; priority: number };

// Achado do mantenedor (2026-07-17): "Roll 20" (texto livre, com espaço) não
// batia com "Roll20" (nome/alias do catálogo, sem espaço) — candidateMatchesText
// exige boundary de espaço/pontuação nas duas pontas do candidato, então
// "roll20" nunca é substring de "roll 20" (2 tokens). Bug de comparação, não
// falta de alias — texto humano cola/separa letra+dígito de forma imprevisível
// ("Roll20"/"Roll 20"/"D&D5e"/"D&D 5e"), então a correção certa é colapsar o
// espaço SÓ na fronteira letra↔dígito (nunca entre duas palavras inteiras,
// senão "Discord e Roll20" viraria "discorderoll20" e criaria falso positivo).
function collapseLetterDigitSpace(normalized: string): string {
  return normalized.replace(/([a-z])\s+(\d)/g, '$1$2').replace(/(\d)\s+([a-z])/g, '$1$2');
}

function candidateMatchesText(normCandidate: string, normText: string): boolean {
  const escaped = normCandidate.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`(?:^|[\\s,;:])${escaped}(?:[\\s,;:]|$)`);
  const versionedPattern = new RegExp(`^${escaped}\\s*\\d`);
  if (normText === normCandidate || pattern.test(` ${normText} `) || versionedPattern.test(normText)) return true;

  const collapsedCandidate = collapseLetterDigitSpace(normCandidate);
  const collapsedText = collapseLetterDigitSpace(normText);
  if (collapsedCandidate === normCandidate && collapsedText === normText) return false;
  const escapedCollapsed = collapsedCandidate.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const collapsedPattern = new RegExp(`(?:^|[\\s,;:])${escapedCollapsed}(?:[\\s,;:]|$)`);
  return collapsedText === collapsedCandidate || collapsedPattern.test(` ${collapsedText} `);
}

type CandidateMatch<T> = { entry: T; candidate: string; priority: number; exact: boolean };
type CandidateFound = Omit<CandidateMatch<unknown>, 'entry'>;

function collectEntryMatches(
  candidates: CandidateName[],
  normText: string,
  allowShortAliases: boolean,
): CandidateFound[] {
  const found: CandidateFound[] = [];
  for (const candidate of candidates) {
    if (!candidate.value) continue;
    const normCandidate = normalize(candidate.value);
    // Aliases curtos e genericos como "D&D" aparecem em sistemas derivados
    // no banco; usar isso como match automatico gera falsos positivos.
    if (!allowShortAliases && normCandidate.length < 4 && candidate.priority < 3) continue;
    if (normCandidate.length < 2) continue;
    if (!candidateMatchesText(normCandidate, normText)) continue;
    found.push({ candidate: normCandidate, priority: candidate.priority, exact: normText === normCandidate });
  }
  return found;
}

/** Fase A (spec 058): motor genérico de matching contra banco de referência (nome +
 * aliases), reusado por sistema/VTT/comunicação. `getNames(entry)` extrai os candidatos
 * de nome com prioridade (sistema tem name+name_pt+aliases; VTT/comunicação só nome). */
function findEntryMatch<T>(
  text: string,
  entries: T[],
  getNames: (entry: T) => CandidateName[],
  allowShortAliases = false,
): T | null {
  const normText = normalize(text);
  if (!normText) return null;

  const matches: CandidateMatch<T>[] = [];
  for (const entry of entries) {
    for (const found of collectEntryMatches(getNames(entry), normText, allowShortAliases)) {
      matches.push({ entry, ...found });
    }
  }

  if (matches.length === 0) return null;
  matches.sort((a, b) => {
    if (a.exact !== b.exact) return a.exact ? -1 : 1;
    if (a.priority !== b.priority) return b.priority - a.priority;
    return b.candidate.length - a.candidate.length;
  });
  return matches[0].entry;
}

function sharesSystemBase(left: ReturnType<typeof normalizeSystemName>, right: ReturnType<typeof normalizeSystemName>): boolean {
  if (left.base && left.base === right.base) return true;
  return left.matchKeys.some((key) => right.matchKeys.includes(key));
}

function normalizeSystemHint(text: string): ReturnType<typeof normalizeSystemName> {
  const restoredDecimal = text.replace(/\b(\d{1,2})\s+(\d{1,2})(e|ed)?\b/gi, (_match, major, minor, suffix = '') => (
    `${major}.${minor}${suffix}`
  ));
  return normalizeSystemName(restoredDecimal);
}

function normalizeSystemRepresentation(text: string): ReturnType<typeof normalizeSystemName> {
  // Slugs do catálogo codificam 3.5e como "3-5e". Sem restaurar o ponto,
  // o tokenizador lê base "3" + edição "5e" e empata com a edição 5e real.
  return normalizeSystemName(text.replace(/\b(\d{1,2})-(\d{1,2}e?)\b/gi, '$1.$2'));
}

function hasCompactVersionSuffix(
  canonical: ReturnType<typeof normalizeSystemName>,
  hint: ReturnType<typeof normalizeSystemName>,
): boolean {
  const base = canonical.normalized.replaceAll(' ', '');
  const complete = hint.normalized.replaceAll(' ', '');
  return Boolean(base) && new RegExp(String.raw`^${base}\d+(?:e|ed)?$`).test(complete);
}

function tokenSequenceIndex(needle: string[], haystack: string[]): number {
  if (needle.length === 0 || needle.length > haystack.length) return -1;
  for (let start = 0; start <= haystack.length - needle.length; start += 1) {
    if (needle.every((token, offset) => haystack[start + offset] === token)) return start;
  }
  return -1;
}

function sequenceMatchScore(baseScore: number, needle: string[], haystack: string[]): number {
  const index = tokenSequenceIndex(needle, haystack);
  if (index < 0) return 0;
  const lengthBonus = Math.min(8, needle.length * 2);
  const positionBonus = Math.max(0, 10 - index);
  return baseScore + lengthBonus + positionBonus;
}

function isAcronymLike(value: ReturnType<typeof normalizeSystemName>): boolean {
  const semanticTokens = value.baseTokens.filter((token) => token !== 'and');
  return semanticTokens.length > 1 && semanticTokens.every((token) => token.length === 1);
}

function isSystemRoot(system: SystemEntry): boolean {
  return (system.parent_id === null || system.parent_id === undefined)
    && !['edition', 'variant'].includes(system.node_type ?? 'system');
}

function scoreRootName(
  hint: ReturnType<typeof normalizeSystemName>,
  name: string,
): number {
  const canonical = normalizeSystemName(name);
  if (canonical.normalized === hint.normalized) return 120;
  if (sharesSystemBase(canonical, hint)) return 100;
  if (hasCompactVersionSuffix(canonical, hint)) return 90;
  return sequenceMatchScore(90, canonical.baseTokens, hint.baseTokens);
}

function scoreSystemRoot(hint: ReturnType<typeof normalizeSystemName>, system: SystemEntry): number {
  let score = 0;
  for (const name of [system.name, system.name_pt].filter((value): value is string => Boolean(value))) {
    score = Math.max(score, scoreRootName(hint, name));
  }
  const canonicalName = normalizeSystemName(system.name);
  for (const alias of system.aliases) {
    const normalizedAlias = normalizeSystemName(alias);
    if (isAcronymLike(normalizedAlias) && !sharesSystemBase(normalizedAlias, canonicalName)) continue;
    if (['rpg', 'ttrpg', 'system', 'sistema', 'jogo'].includes(normalizedAlias.base)) continue;
    if (normalizedAlias.normalized === hint.normalized) score = Math.max(score, 80);
    else if (sharesSystemBase(normalizedAlias, hint)) score = Math.max(score, 70);
    else score = Math.max(score, sequenceMatchScore(60, normalizedAlias.baseTokens, hint.baseTokens));
  }
  return score;
}

function findRootSystem(text: string, systems: SystemEntry[]): SystemEntry | null {
  const hint = normalizeSystemHint(text);
  const ranked = systems
    .filter(isSystemRoot)
    .map((system) => ({ system, score: scoreSystemRoot(hint, system) }))
    .filter((candidate) => candidate.score > 0)
    .sort((left, right) => right.score - left.score || left.system.name.localeCompare(right.system.name));
  if (!ranked[0] || ranked[1]?.score === ranked[0].score) return null;
  return ranked[0].system;
}

/**
 * Ano curto do texto batendo o ano cheio do candidato: "5e'24" traz "24" na
 * base do hint, e o no do catalogo se chama "2024".
 */
function matchShortYears(
  candidate: ReturnType<typeof normalizeSystemName>,
  hint: ReturnType<typeof normalizeSystemName>,
): string[] {
  return candidate.editionTokens.filter((token) => (
    /^(?:19|20)\d{2}$/.test(token) && hint.baseTokens.includes(token.slice(-2))
  ));
}

/**
 * Candidato tem edicao que o texto nao confirma. Extraido de
 * `scoreSystemDescendant` para manter a funcao dentro do limite de
 * complexidade cognitiva do Sonar (era 19 > 15), sem mudar o resultado.
 */
function hasIncompatibleEdition(
  candidate: ReturnType<typeof normalizeSystemName>,
  hintEditions: ReadonlySet<string>,
  shortYearMatches: readonly string[],
  hasEditionSignal: boolean,
): boolean {
  if (candidate.editionTokens.length === 0) return false;
  if (!hasEditionSignal) return true;
  return !candidate.editionTokens.every((token) => (
    hintEditions.has(token) || shortYearMatches.includes(token)
  ));
}

/**
 * Pontuacao por NOME: a base do no aparecendo no texto.
 *
 * O segundo ramo e o passo 3 da busca humana (sistema -> edicao -> variante):
 * o no da variante pode se chamar so "Remaster"/"Anniversary", palavras que o
 * normalizador tira da BASE do texto por serem qualificador de edicao —
 * "Pathfinder 2e Remaster" tem base ["pathfinder"], e o nome do no nunca casava
 * por sequencia. `editionWords` preserva o que saiu, entao o nome do no volta a
 * ser comparavel contra o texto completo.
 *
 * Sem isto, 20 nos do catalogo eram inalcancaveis (medido 2026-08-31: 17
 * variantes + 3 edicoes): a travessia parava na edicao e o mestre escolhia a
 * variante na mao. Pontua abaixo do casamento por edicao (110/120) porque e
 * sinal de nome, nao de versao.
 */
function scoreByName(
  candidate: ReturnType<typeof normalizeSystemName>,
  hint: ReturnType<typeof normalizeSystemName>,
): number {
  if (candidate.baseTokens.length === 0) return 0;
  const bySequence = sequenceMatchScore(90, candidate.baseTokens, hint.baseTokens);
  const byEditionWord = hint.editionWords.length > 0
    && sequenceMatchScore(1, candidate.baseTokens, hint.editionWords) > 0
    ? 100
    : 0;
  return Math.max(bySequence, byEditionWord);
}

/**
 * Pontuacao por EDICAO: quanto os tokens de versao do no batem os do texto.
 * Extraida de `scoreSystemDescendant` para manter a funcao dentro do limite de
 * complexidade cognitiva do Sonar (era 18 > 15), sem mudar o resultado.
 */
function scoreByEdition(
  candidate: ReturnType<typeof normalizeSystemName>,
  hint: ReturnType<typeof normalizeSystemName>,
  shortYearMatches: readonly string[],
  system: SystemEntry,
): number {
  const availableEditionSignals = hint.editionTokens.length + shortYearMatches.length;
  const exactSet = candidate.editionTokens.length === availableEditionSignals;
  const firstTokenIndex = Math.min(...candidate.editionTokens.map((token) => {
    const exactIndex = hint.editionTokens.indexOf(token);
    return exactIndex >= 0 ? exactIndex : hint.editionTokens.length + hint.baseTokens.indexOf(token.slice(-2));
  }));
  const orderBonus = Math.max(0, 5 - firstTokenIndex);
  const nodeBonus = system.node_type === 'edition' ? 5 : 0;
  return (exactSet ? 120 : 110) + nodeBonus + orderBonus;
}


function scoreSystemDescendant(text: string, system: SystemEntry): number {
  const hint = normalizeSystemHint(text);
  const representations = [
    system.name,
    system.name_pt,
    ...system.aliases,
  ].filter((value): value is string => Boolean(value));
  let score = 0;
  for (const representation of representations) {
    const candidate = normalizeSystemRepresentation(representation);
    const hintEditions = new Set(hint.editionTokens);
    const shortYearMatches = matchShortYears(candidate, hint);
    const hasEditionSignal = hint.editionTokens.length > 0 || shortYearMatches.length > 0;
    // Um alias como "D&D 5.5" não pode pontuar pela base "D&D" contra
    // "D&D 5e". A edição faz parte do mesmo sinal.
    if (hasIncompatibleEdition(candidate, hintEditions, shortYearMatches, hasEditionSignal)) continue;
    if (candidate.normalized && candidate.normalized === hint.normalized) {
      score = Math.max(score, 140);
      continue;
    }
    // Nome do no batendo a base do texto — inclui o passo 3 da busca humana
    // (sistema -> edicao -> variante). Detalhe em `scoreByName`.
    score = Math.max(score, scoreByName(candidate, hint));
    if (candidate.editionTokens.length === 0 || !hasEditionSignal) continue;
    score = Math.max(score, scoreByEdition(candidate, hint, shortYearMatches, system));
  }
  return score;
}

function collectSystemDescendants(parentId: string, systems: SystemEntry[]): SystemEntry[] {
  const result: SystemEntry[] = [];
  const queue = systems.filter((system) => system.parent_id === parentId);
  const visited = new Set<string>();
  while (queue.length > 0) {
    const node = queue.shift()!;
    if (visited.has(node.id)) continue;
    visited.add(node.id);
    result.push(node);
    queue.push(...systems.filter((system) => system.parent_id === node.id));
  }
  return result;
}

function localSystemNames(system: SystemEntry): Set<string> {
  return new Set([system.name, system.name_pt, ...system.aliases]
    .filter((value): value is string => Boolean(value))
    .map((value) => normalizeSystemRepresentation(value).normalized)
    .filter(Boolean));
}

function findUniqueExactEditionAlias(text: string, systems: SystemEntry[]): SystemEntry | null {
  const normalizedHint = normalizeSystemHint(text).normalized;
  if (!normalizedHint) return null;
  const byId = new Map(systems.map((system) => [system.id, system]));
  const matches = systems.filter((system) => {
    if (system.node_type !== 'edition' || !system.parent_id) return false;
    const parent = byId.get(system.parent_id);
    if (!parent || !isSystemRoot(parent)) return false;
    return system.aliases.some((alias) => normalizeSystemRepresentation(alias).normalized === normalizedHint);
  });
  if (matches.length !== 1) return null;
  return systems.some((system) => system.id !== matches[0].id && localSystemNames(system).has(normalizedHint))
    ? null
    : matches[0];
}

function findSystemMatch(text: string, systems: SystemEntry[]): SystemEntry | null {
  // Um alias exato da edição (ex.: "V5") já contém semanticamente sistema +
  // edição. A exceção é restrita a edição filha direta e alias único; variante
  // continua proibida de pular o nível intermediário.
  const exactEditionAlias = findUniqueExactEditionAlias(text, systems);
  if (exactEditionAlias) return exactEditionAlias;
  const root = findRootSystem(text, systems);
  if (!root) return null;
  let current = root;
  const visited = new Set<string>();
  while (!visited.has(current.id)) {
    visited.add(current.id);
    const children = systems
      .filter((system) => system.parent_id === current.id)
      .map((system) => ({ system, score: scoreSystemDescendant(text, system) }))
      .filter((candidate) => candidate.score > 0)
      .sort((left, right) => right.score - left.score || left.system.name.localeCompare(right.system.name));
    if (!children[0]) {
      break;
    }
    if (children[1]?.score === children[0].score) break;
    const winningNames = localSystemNames(children[0].system);
    const duplicatedAtDeeperLevel = collectSystemDescendants(current.id, systems)
      .filter((system) => system.parent_id !== current.id)
      .some((system) => scoreSystemDescendant(text, system) > 0
        && [...localSystemNames(system)].some((name) => winningNames.has(name)));
    if (duplicatedAtDeeperLevel) break;
    current = children[0].system;
  }
  return current;
}

function isAncestorOf(
  candidateId: string,
  selected: SystemEntry,
  byId: ReadonlyMap<string, SystemEntry>,
): boolean {
  let current = selected;
  const visited = new Set<string>();
  while (current.parent_id && !visited.has(current.id)) {
    visited.add(current.id);
    if (current.parent_id === candidateId) return true;
    const parent = byId.get(current.parent_id);
    if (!parent) return false;
    current = parent;
  }
  return false;
}

function isExactSystemMatch(text: string, system: SystemEntry): boolean {
  const target = normalize(text);
  if ([system.name, system.name_pt, ...system.aliases]
    .some((candidate) => candidate != null && normalize(candidate) === target)) return true;

  const hint = normalizeSystemHint(text);
  const canonicalNameMatch = [system.name, system.name_pt]
    .filter((candidate): candidate is string => Boolean(candidate))
    .some((candidate) => {
      const canonical = normalizeSystemName(candidate);
      const sharedKey = canonical.base === hint.base
        || canonical.matchKeys.some((key) => hint.matchKeys.includes(key));
      if (!sharedKey) return false;
      if (canonical.editionTokens.length !== hint.editionTokens.length) return false;
      const hintEditions = new Set(hint.editionTokens);
      return canonical.editionTokens.every((token) => hintEditions.has(token));
    });
  if (canonicalNameMatch) return true;

  // Folhas podem se chamar somente "5ª Edição"/"5e". A raiz já foi
  // escolhida antes de chegar aqui; nesta etapa basta confirmar a edição da
  // folha, sem exigir que ela repita o nome da raiz.
  if (system.parent_id === null || system.parent_id === undefined || hint.editionTokens.length === 0) {
    return false;
  }
  const hintEditions = new Set(hint.editionTokens);
  return [system.name, system.name_pt, ...system.aliases]
    .filter((candidate): candidate is string => Boolean(candidate))
    .map((candidate) => normalizeSystemRepresentation(candidate).editionTokens)
    .some((editions) => editions.length === hint.editionTokens.length
      && editions.every((token) => hintEditions.has(token)));
}

const PLATFORM_FUZZY_MIN_SIMILARITY = 0.75;

// Achado do mantenedor (2026-07-16): "owbear" (typo real de "Owlbear", falta
// "l") não batia em nenhum alias hardcoded — texto livre de anúncio tem erro
// de digitação com frequência ilimitada, alias exato nunca cobre tudo. Fuzzy
// só entra como fallback (match exato sempre vence) e só compara contra
// tokens curtos da linha de plataformas (não o body inteiro — texto livre
// longo geraria falsos positivos com limiar de similaridade).
function findPlatformMatchFuzzy(text: string, entries: MatchEntry[]): MatchEntry | null {
  const tokens = normalize(text).split(/[\s,;/]+/).filter((t) => t.length >= 4);
  if (tokens.length === 0) return null;

  let best: { entry: MatchEntry; score: number } | null = null;
  for (const entry of entries) {
    const names = [entry.name, ...entry.aliases].map(normalize).filter(Boolean);
    for (const token of tokens) {
      for (const name of names) {
        const score = similarity(token, name);
        if (score >= PLATFORM_FUZZY_MIN_SIMILARITY && (!best || score > best.score)) {
          best = { entry, score };
        }
      }
    }
  }
  return best?.entry ?? null;
}

/**
 * Verbo/preposição que marca uso de ferramenta — o sinal que separa
 * "**jogamos no** Owlbear Rodeo" de "a party enfrenta um **owlbear**".
 *
 * Relato do mantenedor (2026-08-11): a informação que distingue os dois usos
 * ESTÁ no texto, então extrair errado é defeito do parser, não limitação do
 * anúncio. Recortar as linhas com esse sinal é o que permite varrer o corpo
 * atrás de VTT sem transformar bestiário em plataforma.
 */
const PLATFORM_CONTEXT_LINE_RE =
  /\b(?:usa(?:mos|remos|r|ndo)?|utiliza(?:mos|remos|r|ndo)?|roda(?:mos|m|r|ndo)?|joga(?:mos|m|r|ndo)?|ser[aá]\s+(?:n[oa]|em)|acontece(?:m|r[aá]o?)?|ocorre(?:m|r[aá]o?)?|mapas?|combates?|ficha[s]?|vtt|plataforma|virtual\s+tabletop|sess(?:[aã]o|[oõ]es))\b/i;

/**
 * Linhas do anúncio que falam de ferramenta/plataforma, unidas por `\n`.
 *
 * Devolve string vazia quando nenhuma linha qualifica — `findEntryMatch` sobre
 * vazio não casa nada, que é o comportamento correto: sem contexto de uso, uma
 * menção solta ao nome não é evidência de que a mesa roda naquela plataforma.
 */
function extractPlatformContextLines(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((line) => PLATFORM_CONTEXT_LINE_RE.test(line))
    .join('\n');
}

/** Fase A (spec 058): matching de VTT/plataforma de comunicação — só nome+aliases, sem edição/versão.
 * `fuzzyText` é opcional e só deve vir preenchido com um valor de label isolado
 * (ex.: linha "Plataformas:") — nunca com `fullText`. Achado Codex (PR #171):
 * rodar fuzzy contra o corpo inteiro do anúncio gera falso positivo (qualquer
 * token ≥4 chars da sinopse/regras pode bater 0.75 de similaridade por acaso). */
function findPlatformMatch(text: string, entries: MatchEntry[], fuzzyText?: string | null): MatchEntry | null {
  const exact = findEntryMatch(
    text,
    entries,
    (entry) => [
      { value: entry.name, priority: 3 },
      ...entry.aliases.map((alias) => ({ value: alias, priority: 1 })),
    ],
    true,
  );
  if (exact) return exact;
  return fuzzyText ? findPlatformMatchFuzzy(fuzzyText, entries) : null;
}

function matchSystem(text: string, systems: SystemEntry[]): SystemMatchResult | null {
  // Texto completo primeiro: uma edição/variante exata deve vencer o sistema
  // pai. A ordem antiga removia "5e/2e/2024" antes e tornava o filho invisível.
  const direct = findSystemMatch(text, systems);
  if (direct && isExactSystemMatch(text, direct)) return { system: direct, notes: [] };
  // Nomes dos nós filhos são deliberadamente locais ("5ª Edição", "2024"),
  // então o texto completo raramente é igualdade literal. Se a travessia da
  // árvore chegou a um filho por sinais explícitos, stripping não pode subir
  // de volta ao pai.
  if (direct?.parent_id && scoreSystemDescendant(text, direct) > 0) {
    return { system: direct, notes: [] };
  }

  const { stripped, version } = stripVersionSuffix(text);
  if (version && stripped !== text) {
    const strippedMatch = findSystemMatch(stripped, systems);
    if (strippedMatch) {
      return { system: strippedMatch, notes: [`version_mismatch:${version}`] };
    }
  }
  if (direct) return { system: direct, notes: [] };

  return null;
}

function buildSystemCandidates(
  hint: string | null,
  systems: SystemEntry[],
  selectedId: string | null,
): NonNullable<DiscordTableDraftTable['_system_candidates']> {
  if (!hint || systems.length === 0) return [];
  const aliases = systems.flatMap((system) =>
    system.aliases.map((alias) => ({ system_id: system.id, alias })),
  );
  const scored = scoreSystemCandidates(
    hint,
    systems.map((system) => ({
      id: system.id,
      name: system.name,
      name_pt: system.name_pt,
      slug: system.slug ?? null,
      path_slug: system.path_slug ?? null,
      node_type: system.node_type ?? 'system',
      parent_id: system.parent_id ?? null,
    })),
    aliases,
    selectedId ? systems.length : 6,
  );
  const byId = new Map(systems.map((system) => [system.id, system]));
  const selected = selectedId ? byId.get(selectedId) : null;
  const hierarchyChildren = selected
    ? systems
      .filter((system) => system.parent_id === selected.id)
      .map((system) => ({
        system_id: system.id,
        name: system.name,
        score: 0.49,
        reasons: ['hierarchy_child'],
      }))
    : [];
  const seen = new Set<string>();
  return [...scored.candidates, ...hierarchyChildren]
    .filter((candidate) => candidate.system_id !== selectedId)
    .filter((candidate) => {
      if (seen.has(candidate.system_id)) return false;
      seen.add(candidate.system_id);
      return true;
    })
    .filter((candidate) => {
      if (!selected) return true;
      const system = byId.get(candidate.system_id);
      if (!system) return false;
      return isAncestorOf(system.id, selected, byId)
        || system.parent_id === selected.id;
    })
    .slice(0, 5)
    .map((candidate) => ({
      system_id: candidate.system_id,
      name: candidate.name,
      score: candidate.score,
      reasons: candidate.reasons,
    }));
}

// URL completa (http/https) em qualquer ponto da string — usada por
// splitThreadName pra não confundir o ":" de "https://" com o separador
// "sistema: título" (achado mantenedor 2026-07-13: linha com heading +
// link de anexo do Discord na mesma linha corrompia o título com a URL).
const RE_INLINE_URL = /https?:\/\/\S+/i;
const RE_INLINE_URL_GLOBAL = /https?:\/\/\S+/gi;

// Tenta extrair "sistema: titulo" do nome do thread
// Achado do mantenedor (2026-07-10): quando não há thread_name real, o título
// cai aqui via `body.split('\n')[0]` (1ª linha do anúncio) — sem passar por
// normalizeTitle/normalizeTitleCapitalization, título em CAPS LOCK sobrevivia.
/**
 * Snowflake do Discord: inteiro de 17-20 dígitos. O piso de 17 evita recusar
 * título legitimamente numérico ("1974", "2001", "40000" de Warhammer 40k) —
 * nenhum chega perto dessa largura.
 */
const DISCORD_SNOWFLAKE_ONLY_RE = /^\d{17,20}$/;

/**
 * Esvazia o valor quando ele é só um ID do Discord.
 *
 * Título vazio é o resultado correto: sem nome, o draft cai em revisão pedindo
 * o nome real, em vez de nascer com um número que ninguém reconhece como mesa.
 */
function dropSnowflakeTitle(value: string): string {
  return DISCORD_SNOWFLAKE_ONLY_RE.test(value.trim()) ? '' : value;
}

function splitThreadName(threadName: string): { systemHint: string | null; title: string } {
  const urlMatch = RE_INLINE_URL.exec(threadName);
  // Separador ":" só é buscado na porção ANTES da primeira URL inline — o ":" de
  // "https://" nunca deve ser tratado como separador de "sistema: título".
  const searchScope = urlMatch ? threadName.slice(0, urlMatch.index) : threadName;
  const colonIdx = searchScope.indexOf(':');
  // Menção crua no nome do thread (relato do mantenedor 2026-08-11): este
  // caminho chama `stripDecorativeMarkup` direto, sem passar por
  // `normalizeTitle`, então a guarda de snowflake de lá não alcança aqui — a
  // WHITELIST descartava `<`/`@`/`>` e o ID do mestre virava o título da mesa.
  const dropSnowflake = dropSnowflakeTitle;
  // Remove TODAS as URLs inline (não só a primeira) — múltiplos links de anexo
  // na mesma linha não podem sobreviver nem no beforeColon nem no afterColon
  // (achado bot review 2026-07-13: RE_INLINE_URL.exec só pegava o 1º match).
  // Menções/canais/timestamps saem ANTES da decoração: depois da WHITELIST o
  // ID já está nu e indistinguível de número escrito pelo autor.
  const textWithoutUrl = threadName.replace(RE_INLINE_URL_GLOBAL, '').replace(RAW_DISCORD_TOKEN_RE, ' ');
  if (colonIdx > 0 && colonIdx < searchScope.length - 2) {
    const beforeColon = dropSnowflake(
      cleanTrademark(stripDecorativeMarkup(threadName.slice(0, colonIdx).replace(RAW_DISCORD_TOKEN_RE, ' ').trim())),
    );
    const afterColon = dropSnowflake(cleanTrademark(stripDecorativeMarkup(textWithoutUrl.slice(colonIdx + 1).trim())));
    if (beforeColon.length > 0 && afterColon.length > 0) {
      return { systemHint: beforeColon, title: normalizeTitleCapitalization(afterColon) };
    }
  }
  const fallbackTitle = dropSnowflake(cleanTrademark(stripDecorativeMarkup(textWithoutUrl)));
  return { systemHint: null, title: fallbackTitle ? normalizeTitleCapitalization(fallbackTitle) : fallbackTitle };
}

// Extrai modalidade do texto
function extractModality(text: string): TableDraftModality | null {
  const lower = text.toLowerCase();
  if (/\bpresencial\b/.test(lower)) return 'presencial';
  if (/\bh[íi]brida?\b|\bonline\s*e\s*presencial\b/.test(lower)) return 'hibrida';
  if (/\bonline\b/.test(lower)) return 'online';
  return null;
}

// Extrai tipo de campanha do texto. Cascata: vocabulário direto (one-shot/
// campanha/aberta) primeiro; sem esse sinal, indícios indiretos reais de
// campanha em andamento (duração multi-sessão citada, "em andamento",
// "recrutamento" pra mesa já rodando) — nunca inventa um tipo sem NENHUM
// sinal, direto ou indireto.
function extractType(text: string): TableDraftType | null {
  const lower = text.toLowerCase();
  if (/\bone[\s-]?shot\b/.test(lower)) return 'one-shot';
  if (/\bcampanha\b/.test(lower)) return 'campanha';
  if (/\baberta\b|\bdrop[\s-]?in\b/.test(lower)) return 'aberta';
  // Sinal indireto: "em andamento"/"já iniciada" (mesa rodando, não é one-shot
  // isolado) ou número de sessões citado como estimativa de duração (só
  // campanha tem "N sessões" como plano — one-shot é 1 sessão só, não teria
  // essa métrica). Caso real: "Daggerheart: As Witherlands" (D:\teste.json)
  // não cita "campanha" em nenhum lugar, só "Vagas: 1/6 - Em andamento".
  if (/\bem\s+andamento\b|\bj[aá]\s+(?:iniciada|come[çc]ou|em\s+andamento)\b/.test(lower)) return 'campanha';
  if (/\b\d+\s*[aà~–—-]\s*\d+\s+sess[õo]es\b/.test(lower)) return 'campanha';
  if (/\b\d+\+?\s+sess[õo]es\b/.test(lower)) return 'campanha';
  return null;
}

/**
 * Extrai preço do texto. Não é caça-palavra-chave: segue uma cascata de
 * evidência por FORÇA de sinal (label explícito > texto livre > ausência) e
 * detecta CONFLITO real (menção de cobrança + menção de gratuidade sem relação
 * de sessão-zero/período promocional) em vez de decidir por chute — nesse caso
 * devolve `null` e marca `ambiguous: true`, o que reduz a confiança do draft
 * (calcConfidence) e entra em `missing_fields` para revisão humana.
 *
 * "Sessão 0/zero gratuita" e "1ª semana grátis, depois R$X" são padrões de
 * PERÍODO PROMOCIONAL — a mesa é PAGA com uma isenção pontual, não GRATUITA.
 * Esse recorte é removido do texto antes de avaliar o sinal geral de
 * gratuidade/cobrança, senão a palavra "gratuita" solta mascara o preço real.
 */
const PROMO_FREE_PERIOD_RE_LIST = [
  /\bsess[aã]o\s*(?:0|zero)\s+(?:[ée]\s+)?gr[aá]tis\b/gi,
  /\bsess[aã]o\s*(?:0|zero)\s+gratuita\b/gi,
  /\b(?:primeir[ao]|1[ªa])\s+(?:sess[aã]o|semana|aula)\s+(?:[ée]\s+)?gr[aá]tis\b/gi,
  /\b(?:primeir[ao]|1[ªa])\s+(?:sess[aã]o|semana|aula)\s+gratuita\b/gi,
];
// Label explícito de gratuidade ("Valor: gratuito/sem custo/...") e negação de
// cobrança ("não é paga", "sem pagamento", "sem mensalidade" soltos no texto,
// não só colados no label "valor") — precisam sair do texto ANTES de avaliar
// hasPaidSignal, senão "pagamento"/"mensalidade" dentro da própria frase livre
// (sem "valor:" na frente) casam com PAID_SIGNAL_RE e o par vira falso
// conflito/ambíguo (achado ao corrigir review dos bots na PR #128 — P2 sobre
// "Valor: gratuito"/"sem pagamento"/"não é paga" virando ambíguo).
const FREE_PRICE_LABEL_RE = /\bvalor\s*:?\s{0,3}(?:gratuit[oa]s?|free|sem\s+(?:custo|valor|pagamento|mensalidade))\b/gi;
const NEGATED_PAID_RE = /\bn[aã]o\s+[ée]\s+pag[ao]\b|\bsem\s+(?:custo|pagamento|mensalidade)\b/gi;
const FREE_SIGNAL_RE = /\bgratuit[oa]s?\b|\bfree\b|\bsem\s+(?:custo|valor|pagamento|mensalidade)\b|\bn[aã]o\s+[ée]\s+pag[ao]\b/;
const PAID_SIGNAL_RE = /\b(?:mesa\s+)?pag[ao]\b|\bvalor\s*:|\bpagamento\b|\bmensalidade\b|\bvalor\s+a\s+combinar\b|\ba\s+combinar\b/;

function stripPromoFreePeriods(value: string): string {
  return PROMO_FREE_PERIOD_RE_LIST.reduce((acc, pattern) => acc.replace(pattern, ''), value);
}

function stripFreePricePhrases(value: string): string {
  return value.replace(FREE_PRICE_LABEL_RE, '').replace(NEGATED_PAID_RE, '');
}

function extractPrice(
  text: string,
  labelAliases: string[] = [],
): { priceType: TableDraftPriceType | null; priceValue: number | null; ambiguous: boolean } {
  // Nível 1 — valor numérico explícito: "R$ 30", "30 reais", ou label "Valor: 30,00"
  // (sem exigir R$/reais — anúncios reais citam só o número após o rótulo).
  // Sinal mais forte que existe: número > 0 citado como preço é sempre PAGA,
  // mesmo que o mesmo anúncio também mencione "sessão 0 gratuita" (isenção
  // pontual, não o preço da mesa). Markdown (`**Valor**:`) é removido antes do
  // regex de label — senão `**` entre a palavra e o `:` quebra o match.
  const cleaned = text.replaceAll('*', '');
  const learnedLabelValue = labelAliases.length > 0 ? extractLabelValue(text, labelAliases) : null;
  const priceMatch = (learnedLabelValue ? /(\d{1,9}(?:[,.]\d{1,2})?)\b/.exec(learnedLabelValue) : null)
    ?? /R\$\s{0,3}(\d{1,9}(?:[,.]\d{1,2})?)\b/i.exec(cleaned)
    ?? /(\d{1,9}(?:[,.]\d{1,2})?)\b\s{0,3}(?:R\$|reais)/i.exec(cleaned)
    ?? /\bvalor\s*:?\s{0,3}(\d{1,9}(?:[,.]\d{1,2})?)\b/i.exec(cleaned);
  if (priceMatch) {
    const value = parseFloat(priceMatch[1].replace(',', '.'));
    if (!Number.isNaN(value) && value > 0) {
      return { priceType: 'paga', priceValue: value, ambiguous: false };
    }
  }

  const lower = cleaned.toLowerCase();
  const withoutPromoFreePeriod = stripPromoFreePeriods(lower);

  const hasFreeSignal = FREE_SIGNAL_RE.test(withoutPromoFreePeriod);
  // Nível 2 — cobrança sem valor numérico: "mesa paga", "valor a combinar",
  // "pagamento via pix", "mensalidade". "Por sessão" sozinho é ambíguo demais
  // (aparece em frases sem relação a preço) — exige contexto de valor/pagamento.
  const hasPaidSignal = PAID_SIGNAL_RE.test(stripFreePricePhrases(withoutPromoFreePeriod));

  if (hasFreeSignal && hasPaidSignal) {
    // Conflito real: texto cita gratuidade E cobrança fora do padrão reconhecido
    // de período promocional. Não decide sozinho — vira needs_review.
    return { priceType: null, priceValue: null, ambiguous: true };
  }
  if (hasPaidSignal) {
    return { priceType: 'paga', priceValue: null, ambiguous: false };
  }
  if (hasFreeSignal) {
    return { priceType: 'gratuita', priceValue: null, ambiguous: false };
  }
  return { priceType: null, priceValue: null, ambiguous: false };
}

// ─── Fase 6 (spec 096, T6.3/Falha 7) — mensal e doações ────────────────────
// extractPrice capta UM número só; mensal/doação citados no mesmo anúncio
// morriam na descrição. "Mensal: 40"/"R$ 40/mês"/"75 mensal" →
// price_value_monthly; "Doações: R$ 10" → accepts_donations +
// suggested_donation_value. A frase de doação com número é REMOVIDA do texto
// que alimenta extractPrice — sem isso "Doações: R$ 10" virava mesa PAGA de
// 10 reais (o valor citado é do doador, não o preço da mesa).

/** "R$ 40/mês", "R$ 40 por mês", "Mensal: 40", "Mensalidade: R$ 40". */
const MONTHLY_PRICE_RE_LIST: readonly RegExp[] = [
  /\b(?:mensal|mensalidade)\s*:?\s{0,3}R?\$?\s{0,3}(\d{1,9}(?:[,.]\d{1,2})?)\b/i,
  /\bR\$\s{0,3}(\d{1,9}(?:[,.]\d{1,2})?)\s{0,3}\/\s{0,3}(?:por\s+)?m[eê]s\b/i,
  /\bR\$\s{0,3}(\d{1,9}(?:[,.]\d{1,2})?)\s{1,3}(?:por\s+)?m[eê]s\b/i,
];

/** "75 mensal" (template real da comunidade: "Mesa: Paga (75 Mensal…)" — sem R$). */
const BARE_MONTHLY_PRICE_RE = /\b(\d{1,9}(?:[,.]\d{1,2})?)\s{1,3}(?:por\s+)?mensal\b/i;

/** "40/mês" sem R$ ("Valor: 40/mês"). A barra é o que separa de data ("25/08"). */
const SLASH_MONTHLY_PRICE_RE = /\b(\d{1,9}(?:[,.]\d{1,2})?)\s{0,3}\/\s{0,3}(?:por\s+)?m[eê]s\b/i;

const MONTHLY_PRICE_PATTERNS: readonly RegExp[] = [
  ...MONTHLY_PRICE_RE_LIST,
  BARE_MONTHLY_PRICE_RE,
  SLASH_MONTHLY_PRICE_RE,
];

function extractMonthlyPrice(text: string): number | null {
  const cleaned = text.replaceAll('*', '');
  for (const pattern of MONTHLY_PRICE_PATTERNS) {
    const match = pattern.exec(cleaned);
    if (!match) continue;
    const value = Number.parseFloat(match[1].replace(',', '.'));
    if (!Number.isFinite(value) || value <= 0) continue;
    return value;
  }
  return null;
}

/**
 * Remove a expressão mensal do texto antes do extractPrice, pelo mesmo motivo
 * de stripDonationPricePhrases: extractPrice captura o primeiro "R$ N" que
 * encontra e ignora o sufixo, então "Valor: R$ 40/mês" preenchia price_value=40
 * (por sessão) E price_value_monthly=40 — o mesmo número contado duas vezes,
 * com sentidos diferentes, exibido como se a mesa cobrasse os dois.
 * Reusa MONTHLY_PRICE_PATTERNS para não haver duas definições do que é "mensal".
 */
function stripMonthlyPricePhrases(value: string): string {
  return MONTHLY_PRICE_PATTERNS.reduce(
    (acc, pattern) => acc.replace(new RegExp(pattern.source, 'gi'), ''),
    value,
  );
}

// Singular E plural, com e sem acento: "doação"/"doacao"/"doações"/"doacoes".
// O padrão anterior (`doa[cç][oõ]es?`) exigia o "e" e só casava o PLURAL — com
// "Doação: R$ 10" no singular a frase não era removida do priceBody e os R$ 10
// do doador viravam o preço da mesa (mesa gratuita saía como paga).
const DONATION_WORD = String.raw`doa[cç](?:[aã]o|[oõ]es)`;
const DONATION_VALUE_RE = new RegExp(
  String.raw`\b${DONATION_WORD}\s*:?\s{0,3}R?\$?\s{0,3}(\d{1,9}(?:[,.]\d{1,2})?)\b`,
  'i',
);
const DONATION_SIGNAL_RE = new RegExp(
  String.raw`\b${DONATION_WORD}\b|\bcontribui[cç][aã]o\s+(?:volunt[aá]ria|livre)\b`,
  'i',
);

/** Remove "Doações: R$ 10" do texto antes do extractPrice (ver cabeçalho acima). */
function stripDonationPricePhrases(value: string): string {
  return value.replace(
    new RegExp(
      String.raw`\b${DONATION_WORD}\s*:?\s{0,3}R?\$?\s{0,3}\d{1,9}(?:[,.]\d{1,2})?\b`,
      'gi',
    ),
    '',
  );
}

/**
 * Frase que NEGA doação ("não aceitamos doações", "sem doações", "nada de
 * contribuição voluntária"). Sai do texto antes de avaliar o sinal, mesmo
 * recorte que extractPrice já faz com NEGATED_PAID_RE — sem isso a mera
 * presença da palavra marcava accepts_donations=true e o mestre publicava
 * aceitando contribuição justamente onde o anúncio dizia o contrário
 * (achado de review, PR #288).
 */
const NEGATED_DONATION_RE = new RegExp(
  String.raw`\b(?:n[aã]o|nao)\s+(?:\w+\s+){0,2}(?:${DONATION_WORD}|contribui[cç][aã]o)\b`
  + String.raw`|\bsem\s+(?:${DONATION_WORD}|contribui[cç][aã]o)\b`
  + String.raw`|\bnada\s+de\s+(?:${DONATION_WORD}|contribui[cç][aã]o)\b`,
  'gi',
);

function stripNegatedDonationPhrases(value: string): string {
  return value.replace(NEGATED_DONATION_RE, '');
}

function extractDonation(text: string): { accepts: boolean; suggested: number | null } {
  const cleaned = stripNegatedDonationPhrases(text.replaceAll('*', ''));
  const valueMatch = DONATION_VALUE_RE.exec(cleaned);
  const suggestedRaw = valueMatch ? Number.parseFloat(valueMatch[1].replace(',', '.')) : null;
  const suggested =
    suggestedRaw !== null && Number.isFinite(suggestedRaw) && suggestedRaw > 0 ? suggestedRaw : null;
  const accepts = valueMatch !== null || DONATION_SIGNAL_RE.test(cleaned);
  return { accepts, suggested };
}

// Extrai número de vagas do texto
type SlotsResult = { total: number | null; open: number | null; ambiguity: DiscordSlotsAmbiguity | null };

// Regex compiladas uma vez (sem /g → exec é stateless). Os padrões com lista de
// bullets usam `[\s▬•\-–—]*` (sem `\s*` antes) para evitar backtracking super-linear.
// Quantificadores de espaço LIMITADOS (\s{0,3}/\s{1,3}) — eliminam backtracking
// super-linear (S5852). A alternação de RE_SLOT_LABELED usa "vagas(?: dispon…)?"
// para não ter prefixo "vagas" sobreposto a "vagas disponíveis".
// Fragmentos reutilizáveis das regex de vaga (DRY — mudança de espaço/limite num
// lugar só). `D` = captura de dígito ATÔMICA via `(?!\d)`: impede backtracking do
// `\d+` (elimina super-linear S5852) sem perder a captura do número inteiro.
const D = String.raw`(\d+)(?!\d)`;          // dígitos atômicos
const SP0 = String.raw`\s{0,3}`;            // 0–3 espaços
const SP1 = String.raw`\s{1,3}`;            // 1–3 espaços
const SEP = String.raw`[:=]`;               // separador rótulo:valor
// Achado real (dado D:/teste.json, 2026-07-13): bullets reais em anúncios são
// diversos demais pra listar caractere a caractere (▬, », 〔, ┆, emoji, etc)
// — \p{S}/\p{P} (símbolo/pontuação Unicode) cobre a família toda; regra
// própria (?!(\d|https?)) evita engolir número/URL que caia logo após um
// separador tipo ":". Regex que usa BULLETS precisa da flag 'u' (\p{} exige).
const BULLETS = String.raw`[\s\p{S}\p{P}\p{Emoji_Presentation}\p{Extended_Pictographic}]{0,8}`; // bullets/decoração no começo da linha
const LINE = String.raw`(?:^|\n)`;          // início de linha

const RE_SLOT_VIA_FORMS = new RegExp(`${D}${SP1}vaga${SP1}via${SP1}forms`, 'i');
const RE_SLOT_X_DE_Y = new RegExp(`${D}${SP1}de${SP1}${D}`, 'i');
// Camada D (T1.4b, R9): "N <qualificador> de M" — o qualificador decide o sentido
// ("N abertas de M" = N é o total de ABERTAS; "N ocupadas de M" = N é o total de
// PREENCHIDAS). Achado real (anúncio Kingmaker, message_id 1539593774265671751):
// "1 disponível de 4 jogadores" não casa na forma "X de Y" (o regex exige número
// colado ao "de") nem em estratégia alguma da cascata — virava {null,null}.
// Vocabulário compartilhado com classifySlotPairLine (AGENTS.md §Compartilhado
// por padrão): uma lista única. Vogais acentuadas alternadas ([ií], [oa]) porque
// classifySlotPairLine testa texto já normalizado (sem acento) e estas regex
// testam o texto cru (com acento).
const SLOT_OPEN_QUALIFIERS = String.raw`dispon[ií]ve(?:l|is)|abertas?|livres?|restantes?|sobrando`;
const SLOT_FILLED_QUALIFIERS = String.raw`ocupad[oa]s?|preenchid[oa]s?|inscritos?`;
const RE_SLOT_X_OPEN_DE_Y = new RegExp(`${D}${SP1}(${SLOT_OPEN_QUALIFIERS})${SP1}de${SP1}${D}`, 'i');
const RE_SLOT_X_FILLED_DE_Y = new RegExp(`${D}${SP1}(${SLOT_FILLED_QUALIFIERS})${SP1}de${SP1}${D}`, 'i');
// Lookahead negativo `(?!${SP0}/${SP0}\d)` em ambas: sem ele, "Vagas
// Disponíveis: 1/4" casava só o "1" e ignorava o "/4" (mesma classe de bug já
// documentada abaixo pro caso "grupo de 5 pessoas" vs slotsGroupSize) — a
// forma "N/M" precisa cair em slotsLabeledNumericPair, não ser resolvida aqui
// como valor único (achado real, dado D:/teste.json, 2026-07-13).
const RE_SLOT_TOTAL = new RegExp(`vagas?${SP1}(?:totais|total)${SP0}${SEP}${SP0}${D}(?!${SP0}/${SP0}\\d)`, 'i');
const RE_SLOT_OPEN = new RegExp(`vagas?${SP1}(?:dispon[ií]veis|dispon[ií]vel|abertas|aberta)${SP0}${SEP}${SP0}${D}(?!${SP0}/${SP0}\\d)`, 'i');
// "1 vaga / grupo de 5 pessoas": vaga(s) aberta(s) seguida de tamanho do grupo (total).
const RE_SLOT_GROUP_SIZE = new RegExp(`${D}${SP1}vagas?${SP0}/${SP0}grupo${SP1}de${SP1}${D}${SP1}pessoas?`, 'i');
const RE_SLOT_LABELED = new RegExp(`${LINE}${BULLETS}(?:vagas(?:${SP1}dispon[ií]veis)?|jogadores)${SP0}${SEP}${SP0}${D}(?!${SP0}/)`, 'iu');
const RE_SLOT_SLASH_VAGAS = new RegExp(`${D}${SP0}/${SP0}${D}${SP0}vagas?`, 'i');
const RE_SLOT_N_VAGAS = new RegExp(`${D}${SP0}vagas?`, 'i');
const RE_SLOT_VAGAS_LABEL = new RegExp(`vagas?(?:${SP0}disponíveis?)?${SP0}${SEP}${SP0}${D}`, 'i');

function slotsViaForms(cleaned: string): SlotsResult | null {
  const m = RE_SLOT_VIA_FORMS.exec(cleaned);
  if (!m) return null;
  const n = Number.parseInt(m[1], 10);
  return (n >= 0 && n <= 20) ? { total: n, open: n, ambiguity: null } : null;
}

function slotsXdeY(cleaned: string): SlotsResult | null {
  // Camada D (T1.4b): "N <qualificador> de M". O qualificador decide o sentido:
  // aberto → N é o total de ABERTAS (open = N); preenchido → N é o total de
  // PREENCHIDAS (open = M - N). Sem qualificador, cai na forma histórica abaixo.
  const qOpen = RE_SLOT_X_OPEN_DE_Y.exec(cleaned);
  if (qOpen) {
    const open = Number.parseInt(qOpen[1], 10);
    const total = Number.parseInt(qOpen[3], 10);
    return (open <= total && total >= 1 && total <= 20)
      ? { total, open, ambiguity: null }
      : null;
  }
  const qFilled = RE_SLOT_X_FILLED_DE_Y.exec(cleaned);
  if (qFilled) {
    const filled = Number.parseInt(qFilled[1], 10);
    const total = Number.parseInt(qFilled[3], 10);
    return (filled <= total && total >= 1 && total <= 20)
      ? { total, open: Math.max(0, total - filled), ambiguity: null }
      : null;
  }
  // "X de Y" (ex: "3 de 5 vagas"). Guard: X ≤ Y, 1 ≤ Y ≤ 20 (evita data/nível).
  const m = RE_SLOT_X_DE_Y.exec(cleaned);
  if (!m) return null;
  const first = Number.parseInt(m[1], 10);
  const second = Number.parseInt(m[2], 10);
  return (first <= second && second >= 1 && second <= 20)
    ? { total: second, open: Math.max(0, second - first), ambiguity: null }
    : null;
}

function slotsTotalOpen(cleaned: string): SlotsResult | null {
  const t = RE_SLOT_TOTAL.exec(cleaned);
  const o = RE_SLOT_OPEN.exec(cleaned);
  if (!t && !o) return null;
  const total = t ? Number.parseInt(t[1], 10) : null;
  const open = o ? Number.parseInt(o[1], 10) : total;
  return { total, open, ambiguity: null };
}

type SlotPairMeaning = 'open' | 'filled' | 'generic';
type SlotPairQualifierPosition = 'before' | 'after' | 'conflicting';

function slotsFromNumericPair(
  first: number,
  second: number,
  meaning: SlotPairMeaning,
  qualifierPosition: SlotPairQualifierPosition = 'before',
): SlotsResult {
  const ambiguous = (): SlotsResult => ({
    total: Math.max(first, second),
    open: null,
    ambiguity: { first, second, source: 'x_slash_y' },
  });
  if (meaning === 'generic' || qualifierPosition === 'conflicting') return ambiguous();

  const total = qualifierPosition === 'before' ? second : first;
  const count = qualifierPosition === 'before' ? first : second;
  if (total < 1 || count < 0 || count > total) return ambiguous();
  return meaning === 'open'
    ? { total, open: count, ambiguity: null }
    : { total, open: total - count, ambiguity: null };
}

function classifySlotPairLine(
  line: string,
  pairIndex: number,
  pairLength: number,
): { meaning: SlotPairMeaning; position: SlotPairQualifierPosition } {
  const before = normalize(line.slice(0, pairIndex));
  const after = normalize(line.slice(pairIndex + pairLength));
  // Vocabulário compartilhado com a Camada D (slotsXdeY) — ver constantes
  // SLOT_OPEN_QUALIFIERS/SLOT_FILLED_QUALIFIERS acima. Normalize() remove acento,
  // então as alternâncias [ií]/[oa] só casam a vogal sem acento aqui.
  const openSignal = new RegExp(`\\b(?:${SLOT_OPEN_QUALIFIERS})\\b`);
  const filledSignal = new RegExp(`\\b(?:${SLOT_FILLED_QUALIFIERS})\\b`);
  const beforeOpen = openSignal.test(before);
  const afterOpen = openSignal.test(after);
  const beforeFilled = filledSignal.test(before);
  const afterFilled = filledSignal.test(after);
  const hasOpen = beforeOpen || afterOpen;
  const hasFilled = beforeFilled || afterFilled;
  if (!hasOpen && !hasFilled) return { meaning: 'generic', position: 'before' };
  if (hasOpen && hasFilled) return { meaning: 'generic', position: 'conflicting' };
  const onBothSides = (beforeOpen && afterOpen) || (beforeFilled && afterFilled);
  let position: SlotPairQualifierPosition = 'after';
  if (onBothSides) position = 'conflicting';
  else if (beforeOpen || beforeFilled) position = 'before';
  return { meaning: hasOpen ? 'open' : 'filled', position };
}

// Camada B (T1.3): o token vagas?|lugares?|jogadores? precisa estar PRÓXIMO do
// par — a linha 1008 antiga aceitava qualquer linha que mencionasse "jogador",
// e prosa narrativa de 300 chars virava candidata. Janela medida contra o
// corpus (discord-announcements-real.txt): maior distância legítima = 22 chars
// ("mínimo 4 jogadores" após "1/6", real.txt:672); o falso positivo
// "nível 3/4 … os jogadores" fica a 47 chars (real.txt:867). Janela de 40.
const SLOT_TOKEN_WINDOW = 40;
function slotTokenNearPair(line: string, pair: RegExpExecArray): boolean {
  const token = /(?:vagas?|lugares?|jogadores?)/i;
  const before = line.slice(Math.max(0, pair.index - SLOT_TOKEN_WINDOW), pair.index);
  const after = line.slice(pair.index + pair[0].length, pair.index + pair[0].length + SLOT_TOKEN_WINDOW);
  return token.test(before) || token.test(after);
}

// Camada A (T1.2, R7): decide se o par "/" é na verdade uma data.
// Achado real (anúncio Kingmaker, message_id 1539593774265671751): "…ter jogo já
// dia 25/08, os jogadores…" entregava slots_total:25. Sinais 1, 2 e 4 do
// plan.md §Fase 1; o sinal 3 (faixa plausível) foi descartado — rejeitava
// "Participantes: 30/24 restando 6 vagas" e "4/1 Vagas Abertas".
function isDatePair(line: string, pair: RegExpExecArray): boolean {
  // Sinal 4: forma completa DD/MM/AAAA ou DD/MM/AA — o regex do par casa "25/08"
  // de "25/08/2026"; olhar o caractere seguinte evita o par falso.
  const after = line.slice(pair.index + pair[0].length);
  if (/^\s*\/\s*\d{2,4}(?!\d)/.test(after)) return true;

  // Sinal 2: zero à esquerda no segundo número ("08" de "25/08"). É indício de
  // data, mas NÃO decide sozinho: "3/08" é grafia plausível de vaga (auditoria).
  const leadingZeroSecond = /^0\d/.test(pair[2]);

  // Sinal 1: contexto textual imediato de data antes do par (dia, data, sessão,
  // início, nome de mês). Janela pequena — linha inteira pegaria "início" a 65
  // chars de "3/4" (nível, real.txt:867) e rejeitaria par legítimo.
  const immediate = line.slice(0, pair.index).slice(-40);
  const hasDateCtx = /\b(?:dias?|datas?|sess(?:[aã]o|[oõ]es)|in[ií]cio|janeiro|fevereiro|mar[cç]o|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)\b/i.test(immediate);

  // Sinal 2b (achado de review, PR #278): data sem zero à esquerda — "Dia 25/8"
  // tem contexto mas falha o sinal 2, e virava slots_total:25. O que separa data
  // de vaga aqui é o PRIMEIRO número: dia do mês vai até 31, e uma mesa com 25
  // vagas não existe (o teto de vagas do domínio é 20, guard de slotsXdeY).
  // Deliberadamente NÃO se usa faixa do segundo número (13–31), como a sugestão
  // do review propunha: "Participantes: 30/24 restando 6 vagas"
  // (real.txt:179) é vaga legítima com segundo número 24, e
  // "20:00 - 22:00/23:00" (real.txt:307) fica logo abaixo de "Dias e horários",
  // isto é, tem contexto de data e cairia na faixa — a regra acertaria o
  // resultado pelo motivo errado.
  const firstLooksLikeDayOfMonth = Number.parseInt(pair[1], 10) > 20
    && Number.parseInt(pair[1], 10) <= 31;
  const secondLooksLikeMonth = Number.parseInt(pair[2], 10) >= 1
    && Number.parseInt(pair[2], 10) <= 12;

  return hasDateCtx && (leadingZeroSecond || (firstLooksLikeDayOfMonth && secondLooksLikeMonth));
}

function slotsLabeledNumericPair(text: string): SlotsResult | null {
  // Matcher estrutural por linha: anúncios reais fecham Markdown depois do
  // separador, omitem ":", usam Nº/N° e até põem o par antes de "Vagas".
  // Vincular label + par na mesma linha evita depender dessa decoração.
  //
  // Camada C (T1.4, R8): coletar todos os candidatos e escolher por precedência
  // (semântico > genérico), empate no primeiro — em vez de `return` na primeira
  // linha que casa (com dois pares "/", o primeiro vencia independente do sinal).
  let best: {
    first: number;
    second: number;
    meaning: SlotPairMeaning;
    position: SlotPairQualifierPosition;
    rank: number;
  } | null = null;

  for (const line of text.split(/\r?\n/)) {
    const pair = /(\d{1,3})[^\S\r\n]{0,3}\/[^\S\r\n]{0,3}(\d{1,3})/.exec(line);
    if (!pair) continue;
    if (!slotTokenNearPair(line, pair)) continue;
    if (isDatePair(line, pair)) continue;
    const first = Number.parseInt(pair[1], 10);
    const second = Number.parseInt(pair[2], 10);
    if (first > 100 || second > 100) continue;
    const semantic = classifySlotPairLine(line, pair.index, pair[0].length);
    const rank = semantic.meaning === 'generic' ? 0 : 1;
    if (!best || rank > best.rank) {
      best = { first, second, meaning: semantic.meaning, position: semantic.position, rank };
    }
  }
  if (!best) return null;
  return slotsFromNumericPair(best.first, best.second, best.meaning, best.position);
}

function slotsGroupSize(cleaned: string): SlotsResult | null {
  // "1 vaga / grupo de 5 pessoas": open = vagas abertas, total = tamanho do grupo.
  const m = RE_SLOT_GROUP_SIZE.exec(cleaned);
  if (!m) return null;
  const open = Number.parseInt(m[1], 10);
  const total = Number.parseInt(m[2], 10);
  return (total >= 1 && total <= 20 && open >= 0 && open <= total)
    ? { total, open, ambiguity: null }
    : null;
}

// Fase 6 (spec 096, T6.3/Falha 3): "Vagas: 4 (2 abertas)" — o número do
// parêntese é o TOTAL de ABERTAS (ou de ocupadas), e a cascata antiga parava
// no "4" do rótulo (slotsLabeled/slotsViaLabel), publicando total=abertas=4.
// Qualificadores compartilhados com as demais camadas (SLOT_OPEN_QUALIFIERS/
// SLOT_FILLED_QUALIFIERS) — mesma semântica: "abertas/disponíveis" = N é o
// total de abertas; "ocupadas/preenchidas" = N é o total de preenchidas
// (open = total - N).
const RE_SLOT_PAREN_OPEN = new RegExp(String.raw`${D}${SP0}\(${SP0}${D}${SP1}(?:${SLOT_OPEN_QUALIFIERS})`, 'i');
const RE_SLOT_PAREN_FILLED = new RegExp(String.raw`${D}${SP0}\(${SP0}${D}${SP1}(?:${SLOT_FILLED_QUALIFIERS})`, 'i');

function slotsParenthetical(cleaned: string): SlotsResult | null {
  const openMatch = RE_SLOT_PAREN_OPEN.exec(cleaned);
  if (openMatch) {
    const total = Number.parseInt(openMatch[1], 10);
    const open = Number.parseInt(openMatch[2], 10);
    return (open <= total && total >= 1 && total <= 20)
      ? { total, open, ambiguity: null }
      : null;
  }
  const filledMatch = RE_SLOT_PAREN_FILLED.exec(cleaned);
  if (filledMatch) {
    const total = Number.parseInt(filledMatch[1], 10);
    const filled = Number.parseInt(filledMatch[2], 10);
    return (filled <= total && total >= 1 && total <= 20)
      ? { total, open: total - filled, ambiguity: null }
      : null;
  }
  return null;
}

function slotsLabeled(cleaned: string): SlotsResult | null {
  const m = RE_SLOT_LABELED.exec(cleaned);
  if (!m) return null;
  const n = Number.parseInt(m[1], 10);
  return { total: n, open: n, ambiguity: null };
}

function slotsSlashVagas(text: string): SlotsResult | null {
  const m = RE_SLOT_SLASH_VAGAS.exec(text);
  if (!m) return null;
  const first = Number.parseInt(m[1], 10);
  const second = Number.parseInt(m[2], 10);
  return slotsFromNumericPair(first, second, 'generic');
}

function slotsNVagas(text: string): SlotsResult | null {
  const m = RE_SLOT_N_VAGAS.exec(text) ?? RE_SLOT_VAGAS_LABEL.exec(text);
  if (!m) return null;
  const n = Number.parseInt(m[1], 10);
  return { total: n, open: n, ambiguity: null };
}

// Achado do mantenedor (2026-07-16): "Vagas disponíveis: 3" sem nenhuma
// menção a total vira {total:null, open:3} em toda a cascata abaixo — draft
// ficava pendente de slots_total mesmo com vaga aberta clara. Convenção real
// de mesa de RPG sem grupo declarado: 5 jogadores. Só entra quando total
// nunca foi decidido (null) E open foi (evita mascarar ambiguidade real).
const DEFAULT_SLOTS_TOTAL_WHEN_ONLY_OPEN = 5;

function extractSlots(
  text: string,
  labelAliases?: { open?: string[]; total?: string[] },
): SlotsResult {
  const cleaned = text.replaceAll('*', '');
  // Ordem: padrões explícitos primeiro; "mesa em andamento" (sem padrão explícito)
  // cai no fallback null/null (idêntico ao default) — DEB-048-16.
  const result = slotsViaForms(cleaned)
    ?? slotsXdeY(cleaned)
    // slotsGroupSize ANTES de slotsTotalOpen: "vagas disponíveis: 1 vaga /
    // grupo de 5 pessoas" bate no RE_SLOT_OPEN de slotsTotalOpen primeiro
    // (retorna {total:null, open:1} e a cascata para, "grupo de 5" nunca é
    // lido) — achado em teste real ponta a ponta, 2026-07-07.
    ?? slotsGroupSize(cleaned)
    // Fase 6 (spec 096, T6.3/Falha 3): parenthetical ANTES dos extratores que
    // param no primeiro número do rótulo — "Vagas: 4 (2 abertas)" caía em
    // slotsLabeled com total=open=4.
    ?? slotsParenthetical(cleaned)
    ?? slotsLabeledNumericPair(text)
    ?? slotsTotalOpen(cleaned)
    ?? slotsLabeled(cleaned)
    ?? slotsSlashVagas(text)
    ?? slotsNVagas(text)
    ?? slotsViaLabel(text, labelAliases)
    ?? { total: null, open: null, ambiguity: null };

  if (result.total == null && result.open != null && result.ambiguity == null) {
    // Achado Codex (2026-07-16, PR #170): default fixo de 5 abaixo de `open`
    // publicava total menor que as vagas abertas anunciadas (ex.: "vagas
    // disponíveis: 8" virava total:5), e normalizeSlots clampava slots_open
    // pro total depois, escondendo vagas reais. Só usa o default quando ele
    // já cobre o open lido; senão o open é o próprio total (sem preenchidas
    // conhecidas, mesa inteira ainda aberta).
    const total = result.open <= DEFAULT_SLOTS_TOTAL_WHEN_ONLY_OPEN
      ? DEFAULT_SLOTS_TOTAL_WHEN_ONLY_OPEN
      : result.open;
    return { ...result, total };
  }
  return result;
}

// TC.8/DEB-052-01: fallback por rótulo — pega o valor de labels do template da
// comunidade (decorados são limpos por cleanLabelLine) e extrai o número. Cobre
// variações que as regexes ancoradas em linha perdiam ("» Vagas disponíveis: 5").
function slotsViaLabel(
  text: string,
  labelAliases?: { open?: string[]; total?: string[] },
): SlotsResult | null {
  // Rótulo decide a semântica. Sem qualificador, X/Y permanece ambíguo.
  const openLabelValue = extractLabelValue(text, [
    'vagas disponiveis', 'vagas disponíveis', 'vagas abertas', ...(labelAliases?.open ?? []),
  ]);
  const filledLabelValue = extractLabelValue(text, [
    'vagas ocupadas', 'vagas preenchidas', 'jogadores inscritos', 'jogadores atuais',
  ]);
  const value = openLabelValue ?? filledLabelValue ?? extractLabelValue(text, [
    'vagas', 'vagas totais', 'nº de vagas', 'n de vagas',
    'numero de vagas', 'número de vagas', 'lugares', 'jogadores', ...(labelAliases?.total ?? []),
  ]);
  if (!value) return null;
  const slash = /(\d+)\s{0,3}\/\s{0,3}(\d+)/.exec(value);
  if (slash) {
    const first = Number.parseInt(slash[1], 10);
    const second = Number.parseInt(slash[2], 10);
    if (!Number.isFinite(first) || !Number.isFinite(second)) return null;
    let meaning: SlotPairMeaning = 'generic';
    if (openLabelValue) meaning = 'open';
    else if (filledLabelValue) meaning = 'filled';
    return slotsFromNumericPair(first, second, meaning);
  }
  const single = /(\d{1,3})/.exec(value);
  if (!single) return null;
  const n = Number.parseInt(single[1], 10);
  if (!Number.isFinite(n) || n <= 0) return null;
  // número único sob rótulo "disponíveis" = vagas abertas (total desconhecido)
  if (openLabelValue) return { total: null, open: n, ambiguity: null };
  if (filledLabelValue) return { total: null, open: null, ambiguity: null };
  return { total: n, open: n, ambiguity: null };
}

// Extrai dia da semana do texto
// Achado do mantenedor (2026-07-16): "Dias e horários da mesa: A decidir com
// os jogadores!" marcava start_time como "a definir" (ausência silenciosa já
// tratada como sentinela — ver extractSchedules), mas day_of_week ficava
// `null`, que a UI trata como pendência real de seleção, não como "a
// definir" já resolvido. `to_define` é o sentinela real do form (ver
// draftFormUtils.ts DraftDayOfWeek/VALID_DAYS) — precisa ser setado
// explicitamente, `null` sozinho não basta.
// Achado Sonar (PR #170): 1 regex com 4 alternativas estourava complexidade
// (59 > 20 permitido) — split em array testado com .some(), sem alternância
// aninhada, mesma cobertura.
const DAY_TO_DEFINE_PATTERNS = [
  /\b(?:a\s+)?(?:decidir|combinar|definir)\s+com\s+os?\s+jogadores?\b/,
  // `(?:\s+da\s+semana)?` cobre o caso real "dia da semana a definir"
  // (anúncio "Ameaça sob Otari", 2026-08-31): o interposto entre "dia" e "a
  // definir" fazia os padrões falharem e o dia caía em `null`, perdendo o
  // sentinela que o mestre JÁ tinha declarado no texto.
  // `(?:\s+da\s+(?:semana|mesa))?` + `:?` cobre o rótulo do modelo de anúncio
  // mais usado: "Dias e horários DA MESA: A decidir, mande mensagem!" (draft
  // 85f669da, 2026-09-02). O padrão anterior exigia "dias ... a decidir" sem
  // nada entre eles, então o "da mesa:" interposto derrubava o casamento e o
  // dia caía em `null` — a UI passava a pedir seleção de um dado que o mestre
  // JÁ havia declarado como indefinido.
  //
  // A forma `\s*(?:e\s+…)?\s*:?\s*` era ReDoS REAL, nao alerta teorico: os tres `\s*`
  // separados por opcionais repartem a mesma sequencia de espacos de N maneiras, e o
  // motor testa todas antes de desistir. Medido em 2026-09-02 com "dias" + 5 mil
  // espacos + "X": 27 SEGUNDOS de CPU. O texto vem de anuncio do Discord — entrada
  // externa —, entao o custo e de quem quiser paga-lo. A forma abaixo e deterministica
  // (`[\s:]*` como classe unica, e o `\s+` do opcional consumindo o proprio separador):
  // 0,28 ms com 50 mil caracteres. Achado do Sonar.
  // Dividido em DOIS padroes (o Sonar mediu complexidade 29 num so, limite 20). A
  // lista ja e avaliada em `some`, entao duas entradas equivalem exatamente a uma com
  // o ramo opcional — verificado em 13 frases reais, zero divergencia. Sem o `e
  // horarios` opcional embutido, cada um fica legivel de ler de cima a baixo.
  /\bdias?(?:\s+da\s+(?:semana|mesa))?[\s:]*a\s+(?:decidir|combinar|definir)\b/,
  /\bdias?\s+e\s+hor[aá]rios?(?:\s+da\s+mesa)?[\s:]*a\s+(?:decidir|combinar|definir)\b/,
  /\bhor[aá]rios?\s+a\s+(?:decidir|combinar|definir)\b/,
  /\bdia(?:\s+da\s+semana)?\s+a\s+(?:decidir|combinar|definir)\b/,
  // "Sem dia fixo": forma negativa do mesmo sentinela, frequente nos anúncios
  // reais (fixture discord-announcements-real.txt:177 — "Sem dia Fixo porém
  // sempre as 19h"). Sem isto o dia virava `null`, que a UI trata como
  // pendência de seleção em vez de "a definir" já resolvido.
  //
  // Só "dia": estes padrões decidem o DIA, e "sem horário fixo" não diz nada
  // sobre ele — incluí-lo aqui marcava dia indefinido em anúncio que só falava
  // do horário (achado de review, PR #300). O horário indefinido já é coberto
  // pelo padrão de `horário a definir` acima, no eixo correto.
  /\bsem\s+dia\s+fixo\b/,
  // Achado real (2026-07-16, anúncio "A Censura"): label "Data e hora: a
  // definir" — sem "dia(s)"/"horário(s)" no valor em si (o rótulo já diz
  // isso), os 4 padrões acima nunca batiam. `[:：]?` opcional cobre o rótulo
  // colado ("hora: a definir"). Só ativa quando "data" aparece perto de "a
  // decidir/definir/combinar" (evita falso positivo em frase livre tipo "vou
  // definir a data depois de fechar elenco").
  // Achado de review (catastrophic backtracking, PR #172): `\s*[:：]?\s*`
  // com opcional em ambos os lados do grupo opcional gerava caminhos de
  // backtrack redundantes. Reescrito com grupo único determinístico —
  // mesma cobertura ("data: a definir", "data a definir", "data e horário a
  // definir"), sem sobreposição de quantificadores.
  /\bdatas?(?:\s+e\s+hor[aá]rios?|\s+e\s+horas?)?(?:\s*[:：]|\s)\s*a\s+(?:decidir|combinar|definir)\b/,
];

// Linha de agenda ("Dias e horários da mesa:", "Data & Hora:", "Dia/Horário:"), já sem
// markdown. "Data de início:" fica de fora de propósito: não diz o dia da sessão.
const SCHEDULE_LABEL_HEADS = new Set(['dia', 'dias', 'data', 'datas']);
const SCHEDULE_LABEL_WORDS = new Set([
  'da', 'das', 'de', 'do', 'dos', 'e', 's', 'semana', 'mesa', 'jogo', 'sessão', 'sessões', 'sessao',
  'hora', 'horas', 'horário', 'horários', 'horario', 'horarios',
]);
const WEEKDAY_WORD = /(?<!\p{L})(?:segunda|ter[çc]a|quarta|quinta|sexta|s[áa]bado|domingo)s?(?!\p{L})/iu;
const SAYS_TO_DEFINE = /(?<!\p{L})[aàá]\s+(?:definir|decidir|combinar|discutir)(?!\p{L})/iu;
// "A definir" exige o anúncio dizer isso: data, abreviação ou texto que não sabemos ler
// ficam sem dia (pendência de revisão). Inferir por ausência de dia errava esses casos.
const DAY_UNDEFINED_PATTERNS = [
  SAYS_TO_DEFINE,
  /(?<!\p{L})(?:ser|serem)\s+(?:definid|decidid|combinad)/iu,
  /(?<!\p{L})(?:flex[ií]ve(?:l|is)|livres?|diversos|qualquer|indefinidos?)(?!\p{L})/iu,
];
// Outro campo do anúncio ("Data Limite: ..."); o ":" de "20:00" não conta.
const FIELD_LINE = /\p{L}\s*:/u;

const TIME_WORD = /(?<!\p{L})hor(?:a|[áa]rio)/iu;
const DAY_WORD = /(?<!\p{L})(?:dias?|datas?|semana)(?!\p{L})/iu;

// Orações que falam do dia: "horário a definir" ou "qualquer horário" não dizem nada
// sobre ele; "dias e horários a definir" diz.
function dayClauses(value: string): string[] {
  return value.split(/[,;.()]/).filter((clause) => !TIME_WORD.test(clause) || DAY_WORD.test(clause));
}

// Os padrões supõem espaços colapsados: `\s*` repetido sobre texto externo já custou
// 27 s de CPU neste arquivo.
function collapseSpaces(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function declaresDayUndefined(value: string): boolean {
  return dayClauses(collapseSpaces(value)).some((clause) => DAY_UNDEFINED_PATTERNS.some((re) => re.test(clause)));
}

function isScheduleLabel(label: string): boolean {
  const [head, ...rest] = label.toLowerCase().split(/[^\p{L}]+/u).filter(Boolean);
  return SCHEDULE_LABEL_HEADS.has(head) && rest.every((word) => SCHEDULE_LABEL_WORDS.has(word));
}

// "Dias e horários:" / "Semanalmente" / "Quinta-feira às 20h": o dia vem nas linhas
// seguintes. "A definir" sobre o dia, na própria linha do rótulo, encerra o assunto.
function withContinuationDay(inline: string, following: string[]): string {
  if (WEEKDAY_WORD.test(inline) || dayClauses(inline).some((clause) => SAYS_TO_DEFINE.test(clause))) return inline;
  const nextField = following.findIndex((line) => FIELD_LINE.test(line));
  const found = following
    .slice(0, nextField < 0 ? 2 : Math.min(nextField, 2))
    .find((line) => line.length <= 60 && (WEEKDAY_WORD.test(line) || (!inline && declaresDayUndefined(line))));
  return found ? `${inline} ${found}`.trim() : inline;
}

function scheduleLineValues(text: string): string[] {
  // NFKC: rótulo em "negrito" Unicode (𝐃𝐢𝐚) vira letra comum.
  const lines = text
    .split('\n')
    .map((line) => collapseSpaces(line.normalize('NFKC').replace(/[*_~`|]/g, '')))
    .filter(Boolean);
  return lines.flatMap((line, index) => {
    const colon = line.indexOf(':');
    if (colon < 0 || !isScheduleLabel(line.slice(0, colon))) return [];
    const value = withContinuationDay(line.slice(colon + 1).trim(), lines.slice(index + 1));
    return value ? [value] : [];
  });
}

function extractDayOfWeek(text: string, labelAliases: string[] = []): string | null {
  const days: Record<string, string> = {
    segunda: 'segunda', 'segunda-feira': 'segunda',
    terça: 'terça', 'terça-feira': 'terça', terca: 'terça',
    quarta: 'quarta', 'quarta-feira': 'quarta',
    quinta: 'quinta', 'quinta-feira': 'quinta',
    sexta: 'sexta', 'sexta-feira': 'sexta',
    sábado: 'sábado', sabado: 'sábado',
    domingo: 'domingo',
  };
  const learnedLabelValue = labelAliases.length > 0 ? extractLabelValue(text, labelAliases) : null;
  // Rótulo aprendido, ou linha de agenda que traz o dia ou o declara indefinido, manda
  // no resto do corpo. Linha ilegível ("Data: 12/10") cai na busca no corpo inteiro.
  const candidates = learnedLabelValue ? [learnedLabelValue] : scheduleLineValues(text);
  const withDay = candidates.filter((value) => WEEKDAY_WORD.test(value));
  if (withDay.length === 0 && candidates.some(declaresDayUndefined)) return 'to_define';
  const scope = learnedLabelValue ?? (withDay.length > 0 ? withDay.join('\n') : text);
  const lower = scope.toLowerCase();
  for (const [key, value] of Object.entries(days)) {
    if (lower.includes(key)) return value;
  }
  if (DAY_TO_DEFINE_PATTERNS.some((re) => re.test(lower))) return 'to_define';
  return null;
}

/**
 * Padroes de horario, do mais especifico ao mais generico. O primeiro que casa
 * vence, e a ordem importa: "16h as 20h" tem que sair 16:00 pelo padrao de
 * relogio, nao 16:00 pelo de intervalo (mesmo valor, mas o de relogio tambem
 * captura minuto).
 *
 * `minute: false` marca padrao que so captura a hora — o minuto vira '00'.
 */
const START_TIME_PATTERNS: readonly { readonly re: RegExp; readonly minute: boolean }[] = [
  // "19h", "19:00", "20h30"
  { re: /\b(\d{1,2})[hH:](\d{0,2})\b/, minute: true },
  // "as 20h30"
  { re: /\bàs\s{1,3}(\d{1,2})h(\d{0,2})/i, minute: true },
  // Intervalo por extenso: "8 às 11 horas da manhã", "das 19 às 23 horas".
  // Captura a PRIMEIRA hora (o inicio, que e o que `start_time` significa).
  // `(?:^|[^\dh:])` no lugar de `\b` evita casar o 0 de 20:00, ja tratado
  // pelo padrao de relogio.
  //
  // Conector limitado a "as"/"às": sao marcadores de HORARIO. Com "a" e "ate"
  // na lista, "Sessoes de 3 a 5 horas de duracao" casava e virava 03:00 —
  // duracao persistida como horario definido, ainda tirando o campo dos avisos
  // de revisao (achado Codex P1, PR #300). Os anuncios reais que usam "ate" como
  // conector de horario trazem a hora em formato de relogio ("19h00 ate 23h30",
  // "de 13h ate 16:30") e ja saem pelo padrao acima, medido na fixture.
  { re: /(?:^|[^\dh:])(\d{1,2})\s{0,3}(?:às|as)\s{1,3}\d{1,2}\s{0,3}(?:h\b|horas?\b)/i, minute: false },
  // Hora avulsa por extenso, SEMPRE precedida do marcador temporal "as"/"às".
  // O marcador e obrigatorio: sem ele, "Sessoes de 3 horas" (duracao) casaria
  // e viraria start_time 03:00, inventando um horario que o anuncio nao tem e
  // tirando o campo dos avisos de revisao do importador (achado Codex P1, PR
  // #300). Sem `\b` antes do marcador — acento nao e caractere de palavra, e
  // `\bàs` nunca casa.
  { re: /(?:^|[^\p{L}])(?:às|as)\s{1,3}(\d{1,2})\s{1,3}horas?\b/iu, minute: false },
];

// Extrai horário do texto: "19h", "19:00", "às 20h30", "das 19 às 23 horas"
function extractStartTime(text: string, labelAliases: string[] = []): string | null {
  const learnedLabelValue = labelAliases.length > 0 ? extractLabelValue(text, labelAliases) : null;
  const target = learnedLabelValue ?? text;

  for (const { re, minute } of START_TIME_PATTERNS) {
    // `matchAll` (regex global) em vez de `exec`: um numero fora de 0-23 nao
    // pode descartar o horario valido que vem depois no mesmo texto. "sessao
    // 99h nao, 20h sim" abortava em 99 e devolvia null, perdendo o 20h (achado
    // de review, PR #300). Agora o candidato invalido e pulado e a busca segue.
    for (const match of target.matchAll(new RegExp(re.source, `${re.flags}g`))) {
      const h = match[1].padStart(2, '0');
      // Hora fora de 0-23 nao e horario: "24 horas de campanha", "30 horas de
      // gravacao".
      if (Number.parseInt(h, 10) > 23) continue;
      const m = ((minute ? match[2] : '') || '00').padStart(2, '0');
      return `${h}:${m}`;
    }
  }
  return null;
}

/**
 * Extrai dia da semana e horário de TODOS os timestamps Discord <t:UNIX:FORMATO>
 * válidos no texto (fuso América/São Paulo, não UTC). Campo `day_of_week`/
 * `start_time` do form é singular (1 mesa = 1 horário recorrente); quando o
 * texto cita 2+ timestamps com dia OU horário diferentes (caso real —
 * "Ravenloft: Curse of Strahd" em `D:\teste.json` cita Terça 20:00 quinzenal
 * E Sábado 18:00 quinzenal, dias alternados da mesma campanha), não escolhe o
 * primeiro silenciosamente: marca `ambiguous: true` pra revisão humana decidir
 * qual usar (ou registrar os dois manualmente), igual ao padrão de
 * `_slots_ambiguity`/`_price_ambiguity`.
 */
function extractDiscordTimestamp(text: string): { dayOfWeek: string; startTime: string; ambiguous: boolean } | null {
  const pattern = /<t:(\d+):([a-zA-Z]+)>/g;
  const formatter = new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    weekday: 'long',
    hour: '2-digit',
    minute: '2-digit',
  });
  const found: { dayOfWeek: string; startTime: string }[] = [];
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(text)) !== null) {
    const unix = Number.parseInt(match[1], 10);
    if (!Number.isFinite(unix) || unix <= 0) continue;
    const date = new Date(unix * 1000);
    if (Number.isNaN(date.getTime())) continue;

    const parts = formatter.formatToParts(date);
    const weekday = parts.find(p => p.type === 'weekday')?.value ?? null;
    const hour = parts.find(p => p.type === 'hour')?.value ?? '00';
    const minute = parts.find(p => p.type === 'minute')?.value ?? '00';
    if (!weekday) continue;
    // Intl 'long' devolve "segunda-feira"; o canônico do projeto (extractDayOfWeek)
    // é a forma curta "segunda". Normalizar removendo o sufixo "-feira".
    const dayOfWeek = weekday.toLowerCase().replace(/-feira$/, '');
    found.push({ dayOfWeek, startTime: `${hour}:${minute}` });
  }

  if (found.length === 0) return null;
  const distinct = new Set(found.map((f) => `${f.dayOfWeek}|${f.startTime}`));
  return { ...found[0], ambiguous: distinct.size > 1 };
}

function deriveFrequency(type: TableDraftType | null, dayOfWeek: string | null): 'semanal' | null {
  if (type === 'campanha' && dayOfWeek) return 'semanal';
  return null;
}

/**
 * Fase C (spec 058): cadência explícita citada no texto — prioridade sobre o
 * fallback `deriveFrequency`.
 *
 * Relato do mantenedor (2026-08-11, draft "Digimon RPG - Neon Hounds"): o
 * anúncio diz "Sessões quinzenais / de 15 em 15 dias" e a cadência não foi
 * reconhecida. Dois furos medidos na regex anterior:
 *
 *   - **plural**: `quinzenal(?:mente)?` não casa "quinzena**is**". O mesmo valia
 *     para "semanais" e "mensais" — texto de anúncio concorda com "sessões",
 *     então o plural é a forma comum, não a exceção;
 *   - **"de 15 em 15 dias"**: só `a cada 15 dias` estava previsto.
 *
 * O plural entra como `(?:is|es)?` depois da raiz e `-mente` continua no ramo
 * próprio: "quinzenalmente" não pluraliza, então juntar os dois sufixos num
 * grupo só aceitaria "quinzenalmenteis".
 */
function extractExplicitFrequency(text: string): TableDraftFrequency | null {
  const lower = text.toLowerCase();
  if (
    /\bquinzena(?:l(?:mente)?|is)\b|\ba\s+cada\s+(?:duas|2)\s+semanas\b|\b(?:a\s+cada|de)\s+15\s+em\s+15\s+dias\b|\ba\s+cada\s+15\s+dias\b/.test(
      lower,
    )
  ) {
    return 'quinzenal';
  }
  if (/\bmensa(?:l(?:mente)?|is)\b/.test(lower)) return 'mensal';
  if (/\bavulsa?s?\b|\bsess[aã]o\s+[uú]nica\b/.test(lower)) return 'avulsa';
  if (/\bsemana(?:l(?:mente)?|is)\b|\btod[ao]\s+semana\b/.test(lower)) return 'semanal';
  return null;
}

/** Fase C (spec 058): classificação indicativa — enum fixo, regex livre no corpo. */
function extractAgeRating(text: string): TableDraftAgeRating | null {
  const lower = text.toLowerCase();
  // Retorno no formato do enum Postgres real: `+18` (sinal ANTES) — `18+`
  // estourava 500 no sync (achado do mantenedor 2026-07-08).
  // Achado do mantenedor (2026-07-16): "Faixa Etária: 20+" não casava nenhum
  // padrão (enum só vai até +18) e ficava null — qualquer N ≥ 18 com sinal
  // "+"/"maiores de" é tratado como +18 (teto do enum, não existe faixa
  // adulta mais restritiva que isso no catálogo).
  // Achado Sonar (PR #170): alternância única com 3 ramos estourava
  // complexidade de regex (22 > 20 permitido) — 3 testes separados no mesmo
  // número (1[89]|[2-9]\d), sem alternância aninhada, mantêm a leitura igual.
  const AGE_18_PLUS_NUM = '(?:1[89]|[2-9]\\d)';
  if (
    new RegExp(`\\+\\s?${AGE_18_PLUS_NUM}\\b`).test(lower) ||
    new RegExp(`\\b${AGE_18_PLUS_NUM}\\s?\\+`).test(lower) ||
    new RegExp(`\\bmaiores\\s{1,3}de\\s{1,3}${AGE_18_PLUS_NUM}\\b`).test(lower)
  ) return '+18';
  if (/\+\s?16\b|\b16\s?\+|\bmaiores\s{1,3}de\s{1,3}16\b/.test(lower)) return '+16';
  if (/\+\s?14\b|\b14\s?\+|\bmaiores\s{1,3}de\s{1,3}14\b/.test(lower)) return '+14';
  if (/\+\s?12\b|\b12\s?\+|\bmaiores\s{1,3}de\s{1,3}12\b/.test(lower)) return '+12';
  if (/\+\s?10\b|\b10\s?\+|\bmaiores\s{1,3}de\s{1,3}10\b/.test(lower)) return '+10';
  if (/\bclassifica[cç][aã]o\s{1,3}livre\b/.test(lower)) return 'livre';
  if (/\blivre\s{1,3}para\s{1,3}todos\b/.test(lower)) return 'livre';
  return null;
}

function extractExperienceLevel(text: string): TableDraftExperienceLevel | null {
  const lower = normalize(text);
  const hasNewPlayerSignal = ['iniciante', 'iniciantes', 'novato', 'novatos', 'primeira mesa', 'primeiro rpg']
    .some((signal) => lower.includes(signal));
  const acceptsNewPlayers = [
    'bem vindo',
    'bem vinda',
    'bem vindos',
    'bem vindas',
    'aceito',
    'aceita',
    'aceitos',
    'aceitas',
    'permitido',
    'permitida',
    'permitidos',
    'permitidas',
    'sem experiencia',
    'nao precisa experiencia',
  ].some((signal) => lower.includes(signal));
  if (hasNewPlayerSignal && acceptsNewPlayers) {
    return 'iniciante';
  }
  if (['todos os niveis', 'qualquer nivel', 'todos bem vindos'].some((signal) => lower.includes(signal))) return 'todos';
  if (['veterano', 'veterana', 'veteranos', 'veteranas', 'experiente', 'experientes', 'experiencia obrigatoria', 'nao recomendado para iniciante', 'nao recomendada para iniciante'].some((signal) => lower.includes(signal))) {
    return 'veterano';
  }
  if (['intermediario', 'intermediaria', 'intermediarios', 'intermediarias', 'alguma experiencia', 'experiencia media'].some((signal) => lower.includes(signal))) return 'intermediario';
  return null;
}

function extractTableLevel(text: string): TableDraftTableLevel | null {
  const lower = normalize(text);
  if (['mesa iniciante', 'mesa para iniciante', 'mesa para iniciantes', 'aventura iniciante', 'aventura para iniciante', 'aventura para iniciantes', 'campanha iniciante', 'campanha para iniciante', 'campanha para iniciantes', 'complexidade: iniciante', 'complexidade iniciante'].some((signal) => lower.includes(signal))) {
    return 'iniciante';
  }
  if (['complexidade: avancado', 'complexidade avancado', 'complexidade: avancada', 'complexidade avancada', 'complexidade: alta', 'complexidade alta', 'mesa avancado', 'mesa avancada', 'mesa desafiadora', 'mesa dificil', 'aventura avancada', 'aventura desafiadora', 'aventura dificil', 'campanha avancada', 'campanha desafiadora', 'campanha dificil'].some((signal) => lower.includes(signal))) {
    return 'avancado';
  }
  if (['complexidade: intermediario', 'complexidade intermediario', 'complexidade: intermediaria', 'complexidade intermediaria', 'mesa intermediaria', 'mesa intermediario', 'aventura intermediaria', 'aventura intermediario', 'campanha intermediaria', 'campanha intermediario'].some((signal) => lower.includes(signal))) {
    return 'intermediario';
  }
  return null;
}

type RequirementExtraction = { value: boolean | null; ambiguous: boolean };

/**
 * Extrai requisito técnico via TEXTO como tri-state: "necessário ter PC" vira
 * `true`; "PC recomendável, não obrigatório" vira `false`; sem menção textual
 * fica `null` (decidido depois por inferência estrutural de VTT/plataforma —
 * ver extractTechnicalRequirements/parseDiscordAnnouncement, achado do
 * mantenedor 2026-07-16: citar "Discord"/VTT sozinho não bastava aqui, mas
 * VTT/Discord detectados por catálogo agora inferem PC/microfone quando o
 * texto não decidiu nada).
 *
 * Frases negativas/opcionais são removidas antes de procurar sinal positivo,
 * evitando que "não é necessário ter PC" também case o trecho interno
 * "necessário ter PC". Se o anúncio traz sinais positivos e negativos
 * distintos pro mesmo item, não decide: `ambiguous=true` leva o draft à revisão.
 */
function extractTechnicalRequirement(
  text: string,
  subjectPattern: string,
  qualityPattern?: string,
): RequirementExtraction {
  const source = normalize(text);
  const negativePatterns = [
    new RegExp(String.raw`\bnao\s+(?:(?:e|sendo)\s+)?(?:necessari[oa]|obrigatori[oa]|exigid[oa])\s+(?:ter|possuir|usar)?\s*(?:um|uma)?\s*(?:${subjectPattern})\b`, 'gi'),
    // Fase 6 (spec 096, T6.3/Falha 5): negação com coordenação — "não é
    // necessário ter PC e microfone" distribui o verbo sobre a lista, e a
    // negativa direta acima não alcança o segundo item. Janela de 32 chars
    // após o verbo (mesmo teto dos demais padrões com contexto), sem cruzar
    // fim de sentença.
    new RegExp(String.raw`\bnao\s+(?:(?:e|sendo)\s+)?(?:necessari[oa]|obrigatori[oa]|exigid[oa])\s+(?:ter|possuir|usar)\b[^.\n;]{0,32}\b(?:${subjectPattern})\b`, 'gi'),
    new RegExp(String.raw`\bnao\s+precisa(?:m)?\s+(?:ter|possuir|usar)?\s*(?:um|uma)?\s*(?:${subjectPattern})\b`, 'gi'),
    new RegExp(String.raw`\b(?:${subjectPattern})\b[^.\n;]{0,32}\b(?:opcional|dispensavel|nao\s+obrigatori[oa])\b`, 'gi'),
    new RegExp(String.raw`\b(?:recomendavel|recomendo|desejavel|preferencia\s+por)\b[^.\n;]{0,32}\b(?:${subjectPattern})\b`, 'gi'),
  ];

  let positiveScope = source;
  let hasNegative = false;
  for (const pattern of negativePatterns) {
    positiveScope = positiveScope.replace(pattern, () => {
      hasNegative = true;
      return ' ';
    });
  }

  const positivePatterns = [
    new RegExp(String.raw`\b(?:necessari[oa]|obrigatori[oa]|exigid[oa])\s+(?:ter|possuir|usar)?\s*(?:um|uma)?\s*(?:${subjectPattern})\b`, 'i'),
    // Fase 6 (spec 096, T6.3/Falha 5): coordenação — "necessário ter PC e
    // microfone" distribui o verbo de obrigação sobre a lista e o padrão
    // direto acima só alcança o primeiro item. Espelho do padrão de negação
    // correspondente (mesma janela), para os dois lados concordarem sobre o
    // mesmo trecho.
    new RegExp(String.raw`\b(?:necessari[oa]|obrigatori[oa]|exigid[oa])\s+(?:ter|possuir|usar)\b[^.\n;]{0,32}\b(?:${subjectPattern})\b`, 'i'),
    new RegExp(String.raw`\b(?:${subjectPattern})\b[^.\n;]{0,24}\b(?:necessari[oa]|obrigatori[oa]|exigid[oa])\b`, 'i'),
    new RegExp(String.raw`\b(?:precisa|precisam|deve|devem|tem\s+que|ter\s+que)\s+(?:ter|possuir|usar)?\s*(?:um|uma)?\s*(?:${subjectPattern})\b`, 'i'),
    new RegExp(String.raw`\b(?:requisito|exigencia)\b[^.\n;]{0,32}\b(?:${subjectPattern})\b`, 'i'),
    new RegExp(String.raw`\b(?:somente|apenas)\s+(?:via|por|com)?\s*(?:um|uma)?\s*(?:${subjectPattern})\b`, 'i'),
    ...(qualityPattern
      ? [new RegExp(String.raw`\b(?:${subjectPattern})\b[^.\n;]{0,16}\b(?:${qualityPattern})\b`, 'i')]
      : []),
  ];
  const hasPositive = positivePatterns.some((pattern) => pattern.test(positiveScope));

  if (hasPositive && hasNegative) return { value: null, ambiguous: true };
  if (hasPositive) return { value: true, ambiguous: false };
  if (hasNegative) return { value: false, ambiguous: false };
  return { value: null, ambiguous: false };
}

function extractTechnicalRequirements(text: string): {
  pc: RequirementExtraction;
  camera: RequirementExtraction;
  microphone: RequirementExtraction;
} {
  return {
    pc: extractTechnicalRequirement(text, 'pc|computador|notebook'),
    camera: extractTechnicalRequirement(text, 'camera|webcam', 'ligad[ao]|abert[ao]|ativad[ao]|funcionando'),
    microphone: extractTechnicalRequirement(text, 'mic|microfone', String.raw`bom|audivel|ligad[ao]|ativad[ao]|funcionando|com\s+qualidade`),
  };
}

/** Fase C (spec 058): normaliza lista de texto livre separada por `/`, `,`, "e"/"ou"
 * e separadores de bullet ("•", "·", "&", "x" como "versus").
 * R19 (spec 093): a forma canônica (capitalização + preposição + pontuação) vem de
 * normalizeSettingStyles — mesma regra dos demais pontos de escrita do campo.
 * R20 (spec 093): remove menções cruas de role/usuário/canal do Discord ("<@&...>")
 * — o parser não resolve menções para o nome, então elas viravam lixo no estoque
 * (medido em prod: 2 mesas com "<@&id>" dentro de setting_styles).
 * O "&" exige espaço dos DOIS lados: como `\s*&\s*`, ele partia nome composto —
 * medido: "D&D" virava ["D","D"] e "Hack&Slash" virava ["Hack","Slash"], gravando
 * lixo em setting_styles. Com `\s+&\s+`, "Dark Fantasy & Terror" continua separando.
 * Achado real (review PR #280, codex, P2). */
function splitFreeTextList(value: string): string[] | null {
  const cleaned = value
    .replace(/<[@#][!&]?\d+>/g, '') // menção crua de role/usuário/canal
    .replace(/\s{2,}/g, ' ')
    .trim();
  const parts = cleaned
    // SEM `\s*` nas bordas: o `.trim()` da linha seguinte já remove o espaço
    // residual de cada parte, então quantificador de whitespace aqui era redundante
    // — e era ele o backtracking. Qualquer forma com `\s*`/`\s+` no início da
    // alternância deixa o motor reposicionar dentro de uma corrida de espaços.
    // Medido sobre "terror" + 20 mil espaços + "exploracao": forma original ~749 ms,
    // a 1ª correção (dois grupos) ainda ~787 ms — quadrática também —, esta 0,1 ms.
    // Separador é pontuação pura ou palavra delimitada por espaço dos dois lados,
    // o que preserva "D&D" e ainda separa " & ". 11 casos de fronteira medidos,
    // saída idêntica. (Sonar, regex/performance, review PR #280 — reincidente.)
    //
    // Sem teste de linearidade porque ele não seria honesto por este caminho: o
    // `.replace(/\s{2,}/g, ' ')` acima colapsa a corrida ANTES do split, então o
    // caso patológico não chega aqui via parser. Cobrir exigiria exportar esta
    // função só para o teste; a defesa real é o replace, não uma asserção de tempo.
    .split(/[/,•·]|\s(?:&|e|ou|x)\s/i)
    .map((p) => p.trim())
    .filter(Boolean);
  return normalizeSettingStyles(parts);
}


// Dominios reais de contato/inscricao vistos no corpus (D:\teste.json).
//
// `mesaquest.com.br` foi REMOVIDO desta lista em 2026-08-24, por decisão do
// mantenedor: é plataforma concorrente de anúncio de mesas, não canal de
// inscrição do Artifício. Tratar como "contato conhecido" fazia o parser
// eleger o link da concorrência como `contact_url` preferido — inclusive
// acima de um Google Forms no mesmo anúncio (era o caso fixado no teste
// "Ravenloft/Heróis de Thylea", spec 058 T9.17, agora invertido). Passou a
// integrar `NON_RECRUITMENT_HOST_RE`.
const KNOWN_CONTACT_URL_PATTERNS = [
  /discord(?:app)?\.com\/invite\//i,
  /discord\.gg\//i,
  /forms\.gle\//i,
  /docs\.google\.com\/forms\//i,
  /typeform\.com\//i,
  /wa\.me\//i,
  /chat\.whatsapp\.com\//i,
  /t\.me\//i,
  /linktr\.ee\//i,
];

function isKnownContactUrl(url: string): boolean {
  return KNOWN_CONTACT_URL_PATTERNS.some((pattern) => pattern.test(url));
}

function extractRawHttpUrls(text: string): string[] {
  const urls: string[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    const httpIndex = text.indexOf('http://', cursor);
    const httpsIndex = text.indexOf('https://', cursor);
    const indexes = [httpIndex, httpsIndex].filter((index) => index >= 0);
    if (indexes.length === 0) break;
    const start = Math.min(...indexes);
    let end = start;
    while (end < text.length && !isUrlDelimiter(text[end])) {
      end += 1;
    }
    urls.push(text.slice(start, end));
    cursor = end;
  }
  return urls;
}

function isUrlDelimiter(char: string): boolean {
  return char === '<' || char === '>' || char === '"' || char === "'" || char.trim() === '';
}

const CONTACT_CONTEXT_LINE_RE = /\b(contato|inscri[cç][aã]?[õo]?[eos]*|candidatura|interesse|ticket|link\s+de\s+contato)\b/i;

/**
 * true se a URL aparece numa linha com sinal textual de contato/inscrição
 * ("Contato:", "Inscrição:", "Link de candidatura: <url>"). Usado pro
 * fallback de `extractContactUrl` distinguir URL genuína de contato de link
 * incidental (setting page, playlist, review) que só por estar solta no
 * texto acabava virando contact_url — achado CodeRabbit PR #144.
 */
function urlHasContactContext(text: string, url: string): boolean {
  return text.split(/\r?\n/).some((line) => line.includes(url) && CONTACT_CONTEXT_LINE_RE.test(line));
}

/**
 * Extrai URL de contato (discord invite, forms, MesaQuest, etc.). Cascata: com
 * 2+ URLs no texto, prioriza domínio de contato/inscrição CONHECIDO sobre
 * qualquer outra (site institucional, link de "diferenciais", playlist) — sem
 * isso, a primeira URL do texto vence só por ordem de aparição, que pode ser
 * um link de referência em vez do canal de inscrição real (caso real: "Heróis
 * de Thylea" em D:\teste.json cita site institucional, link de reviews E link
 * de candidatura no mesmo anúncio, em ordens variadas). Com 0 ou 1 URL
 * conhecida, comportamento é o mesmo de antes (pega a única disponível).
 *
 * `confident: false` sinaliza fallback sem domínio conhecido NEM contexto de
 * linha de contato — URL genuinamente incerta (pode ser link não relacionado
 * a contato), que o caller deve marcar pra revisão em vez de aceitar como
 * `ready` (achado CodeRabbit PR #144: qualquer URL sintaticamente válida
 * virava contact_url mesmo sem nenhum sinal de que era canal de inscrição).
 */
function extractContactUrl(text: string, labelAliases: string[] = []): { url: string; confident: boolean } | null {
  // Descarta mídia ANTES de eleger o contato (relato do mantenedor 2026-08-11:
  // imagem de embed do Pinterest virou `contact_url` do draft "Blue Lock").
  // Filtrar aqui, e não só marcar `contact_url:suspicious` depois, é o que
  // impede a URL errada de ocupar o campo: com a imagem eliminada da lista, o
  // fallback `allMatches[0]` passa a escolher a próxima URL — que pode ser o
  // formulário real — em vez de perder a vaga para o embed.
  const allMatches = extractRawHttpUrls(text)
    .map(trimTrailingUrlWrappers)
    .filter((url) => !isSuspiciousUrl(url));
  if (allMatches.length === 0) return null;
  const learnedLabelValue = labelAliases.length > 0 ? extractLabelValue(text, labelAliases) : null;
  // Mesmo filtro de mídia do `allMatches` acima: sem ele o ramo de label
  // aprendido devolvia a primeira URL da linha ainda que fosse imagem/vídeo, e
  // pior — com `confident: true`, que pula a marcação de revisão. Label
  // aprendido é sinal de onde olhar, não licença para aceitar qualquer URL.
  const learnedUrl = learnedLabelValue
    ? extractRawHttpUrls(learnedLabelValue)
      .map(trimTrailingUrlWrappers)
      .find((url) => !isSuspiciousUrl(url)) ?? null
    : null;
  if (learnedUrl) return { url: learnedUrl, confident: true };
  const known = allMatches.find(isKnownContactUrl);
  if (known) return { url: known, confident: true };
  const withContext = allMatches.find((url) => urlHasContactContext(text, url));
  if (withContext) return { url: withContext, confident: true };
  return { url: allMatches[0], confident: false };
}

// Fase 6 (spec 096, T6.3/Falha 4): contato por @username do Discord ("Contato:
// Discord @ricardo") — antes só menção `<@id>` era lida e o @username virava
// vazio. O @username é identificador localizável (extractContacts já trata o
// canal discord como valor solto). O padrão exige fronteira antes do @
// (início de linha, espaço, ':' ou '('): email como "fulano@x.com" tem o @ no
// meio do token e continua fora — não vira contato Discord falso.
const DISCORD_USERNAME_PATTERN = /(?:^|[\s:(])(@[\w.]{2,32})\b/;

function extractContactDiscord(text: string): string | null {
  const mentionPattern = /<#\d+>|<@!?\d+>/;
  // TODAS as linhas de contato, não só a primeira (achado de review, PR #288):
  // anúncio com "Contato: WhatsApp ..." seguido de "Contato: Discord @ricardo"
  // parava na linha do WhatsApp — que não tem identificador Discord — e devolvia
  // null, perdendo o contato da linha seguinte. Duas passadas para preservar a
  // precedência: menção `<@id>` de QUALQUER linha vence o @username de outra,
  // por ser o formato que resolve em qualquer servidor.
  const contactLines = text
    .split(/\r?\n/)
    .filter((line) => /\b(contato|ticket|interesse|inscri[cç][aã]o)\b/i.test(line));
  if (contactLines.length === 0) return null;
  for (const line of contactLines) {
    const mentionMatch = mentionPattern.exec(line);
    if (mentionMatch) return mentionMatch[0];
  }
  for (const line of contactLines) {
    const usernameMatch = DISCORD_USERNAME_PATTERN.exec(line);
    if (usernameMatch) return usernameMatch[1];
  }
  return null;
}

// Requisito 4 (spec 079, achado real 2026-07-16): "93 992155816 no Whatsapp",
// "62994292879 no Whatsapp" — número BR (DDD 2 dígitos + 8/9 dígitos, com
// espaço/traço opcional entre grupos) seguido da palavra "whatsapp"/"zap"
// perto. Sem isso o dado ficava só na descrição e o draft marcava contato
// pendente mesmo com telefone explícito no texto. Reaproveita `contact_url`
// (link wa.me clicável) em vez de campo novo — sem mudança de schema.
// Achado de review (catastrophic backtracking, PR #172): `\s?-?\s?` repetido
// (espaço opcional + traço opcional + espaço opcional, 2x) gerava caminhos de
// backtrack sobrepostos; "whats\s?app|whatsapp" e "zap\s?zap|zap" eram
// alternativas redundantes (a primeira já cobre a segunda). Conector opcional
// vira um grupo único "[\s-]?"; alternativas de app consolidadas sem overlap.
const WHATSAPP_PHONE_RE = /(\d{2}[\s-]?9?\d{4}[\s-]?\d{4})\s*(?:no|via|pelo)?\s*(?:whats\s?app|zap(?:\s?zap)?)\b/i;

function extractContactPhoneUrl(text: string): string | null {
  const match = WHATSAPP_PHONE_RE.exec(text);
  if (!match) return null;
  const digits = match[1].replace(/\D/g, '');
  // DDD (2) + 8 ou 9 dígitos = 10 ou 11 total. Fora disso não é número BR válido.
  if (digits.length < 10 || digits.length > 11) return null;
  return `https://wa.me/55${digits}`;
}

function cleanLabelLine(line: string): string {
  // DEB-052-01: remover markdown ANTES da decoração (a ordem inversa deixava
  // `▬` órfão em `**▬ label`); classe de bullets ampliada (`»«►▶●…`) + emoji de
  // liderança comuns no template da comunidade, que antes travavam o match de
  // labels já conhecidos (sistema/vagas/data).
  // Heading markdown (`#`..`######`) também precisa cair aqui: `## Sinopse`
  // sem isso nunca normaliza pra `sinopse`, e extractLabelValue cai no
  // fallback de body inteiro sem stop de continuação (achado ao corrigir
  // review dos bots na PR #128 — descrição engolindo cabeçalho seguinte).
  return line
    .replace(/^#{1,6}\s+/, '')
    .replace(/\*\*/g, '')
    .replace(/__/g, '')
    .replace(/^[\s▬•\-–—»«►▶◄●○◆◇■□▪▫☆★✦✧➤➥➔→·|]+/u, '')
    .replace(/^[\p{Extended_Pictographic}️\s]+/u, '')
    .replace(/^[\s▬•\-–—»«►▶◄●○◆◇■□▪▫☆★✦✧➤➥➔→·|]+/u, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeLabelKey(value: string): string {
  return normalize(value).replace(/\s+/g, ' ').trim();
}

export function splitLabelLine(line: string): { key: string; value: string } | null {
  const cleaned = cleanLabelLine(line);
  // [^:：] no prefixo evita sobreposição com o separador (sem backtracking).
  const match = /^([^:：]{1,48})\s{0,3}[:：]\s{0,3}(.*)$/.exec(cleaned);
  if (!match) return null;
  const key = normalizeLabelKey(match[1]);
  // DEB-052-01: URLs ("https://…") casam o split como falso label `https`/`http`.
  if (key === 'http' || key === 'https') return null;
  return { key, value: match[2].trim() };
}

function extractHostDiscordId(text: string): string | null {
  const mentionPattern = /<@!?(\d+)>/;
  const hostLabels = new Set(['mestre', 'gm', 'narrador', 'dm']);
  const lines = text.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const parsed = splitLabelLine(lines[i]);
    const cleanedKey = parsed?.key ?? normalizeLabelKey(cleanLabelLine(lines[i]).replace(/[:：].*$/, ''));
    if (!hostLabels.has(cleanedKey)) continue;

    const sameLineMatch = mentionPattern.exec(lines[i]);
    if (sameLineMatch) return sameLineMatch[1];

    for (let j = i + 1; j < lines.length; j++) {
      const next = lines[j];
      if (splitLabelLine(next)) break;
      const nextMatch = mentionPattern.exec(next);
      if (nextMatch) return nextMatch[1];
      if (!next.trim()) break;
    }
  }

  return null;
}

// Requisito 7 (spec 079): nome do mestre como TEXTO, não menção Discord.
// Reaproveita `extractLabelValue` (mesma engine dos demais campos) — não
// duplica lógica de parsing de label. Valor puramente de menção (`<@id>`
// sozinho) ou vazio após limpar a menção não conta como nome de texto — isso
// já é coberto por `extractHostDiscordId`.
/**
 * Sinais de que a linha JA NAO e o nome do mestre: chamada de inscricao, link de
 * formulario, ou o rodape que a maioria dos anuncios traz depois do separador.
 *
 * Existe porque `stripSeparatorLines` remove os `▬▬▬` ANTES da extracao, entao a
 * barreira visual que separava "Mestre: <@id>" do rodape desaparece e
 * `collectLabelContinuation` agrega o rodape inteiro como continuacao do nome.
 *
 * Incidente real (mesa `alem-de-celestia-mtk69wt3`, producao, 2026-09-02): o campo
 * "Mestre responsavel" na pagina publica exibia
 * "Caso tenha interesse em participar, peco que preencha este formulario com atencao:
 * https://forms.gle/... A sessao 0 ... sera neste Sabado as 18h." — duas linhas de
 * instrucao no lugar de um nome, porque o valor real de `Mestre:` era so a mencao.
 */
// Lista, e nao uma regex unica: o Sonar mediu complexidade 24 (limite 20) na forma
// monolitica, e a metrica so refletia o que ja incomodava na leitura — dez sentinelas
// sem relacao entre si separadas por `|`, onde acrescentar a proxima exige contar
// barras. Sao alternativas independentes avaliadas em `some`, entao o comportamento e
// identico ao do `|`. Achado do Sonar.
const GM_NAME_STOP_PATTERNS: readonly RegExp[] = [
  /https?:\/\//i,
  /forms\.gle/i,
  /discord\.gg/i,
  /\bcaso (?:tenha|voc[eê]|voc[eê]s|haja)\b/i,
  /\binteresse em participar\b/i,
  /\bpreencha\b/i,
  /\bformul[aá]rio\b/i,
  /\binscri[cç][aã]o\b/i,
  // Com e sem acento: o anuncio real traz as duas grafias.
  /\bsess[aã]o (?:zero|0)\b/i,
];

const ehLinhaDeParada = (linha: string): boolean =>
  GM_NAME_STOP_PATTERNS.some((re) => re.test(linha));

function extractHostName(text: string): string | null {
  const raw = extractLabelValue(text, ['mestre', 'gm', 'narrador', 'dm']);
  if (!raw) return null;

  // Corta na PRIMEIRA linha que deixa de ser nome. Linha a linha, e nao pelo texto
  // inteiro, para nao descartar um nome legitimo so porque o rodape veio colado —
  // "Mestre: Mariana" seguido do convite continua devolvendo "Mariana".
  const linhas = raw.split(/\r?\n/);
  const corte = linhas.findIndex(ehLinhaDeParada);
  const nome = (corte === -1 ? linhas : linhas.slice(0, corte)).join(' ');

  const withoutMention = nome.replace(/<@!?\d+>/g, '').replace(/\s+/g, ' ').trim();
  if (!withoutMention) return null;

  // Nome de mestre e curto. Acima disto e texto que escapou do corte acima, e um
  // paragrafo no lugar do nome e pior que nome ausente: `host_discord_id` ja cobre a
  // identidade, e a pagina publica exibe o campo cru para o leitor.
  if (withoutMention.length > 120) return null;

  return withoutMention;
}

export const BARE_LABEL_STOP_KEYS = new Set([
  'sistema',
  'jogo',
  'rpg',
  'mesa',
  'titulo',
  'nome da mesa',
  'aventura',
  'vagas',
  'vagas disponiveis',
  'vagas abertas',
  'dias e horarios da mesa',
  'horario',
  'data',
  // Achado de review (Codex, PR #172): normalizeLooseText só consulta este
  // Set (não FALLBACK_DESCRIPTION_KNOWN_LABEL_KEYS, que já tinha os aliases
  // compostos) — sem eles, "Sistema: D&D Data e Hora: Segunda às 20h" numa
  // linha só não quebrava antes de "Data e Hora", e o valor de Sistema
  // engolia o label seguinte inteiro.
  'data e hora',
  'data e horario',
  'dias e horarios',
  'valor',
  'preco',
  'plataforma',
  'plataformas',
  'local do jogo',
  'faixa etaria',
  'classificacao',
  'ambientacao',
  'cenario',
  'estilo',
  'contato',
  'inscricao',
  'mestre',
  'gm',
  'narrador',
  'dm',
]);

function isBareLabelStopLine(line: string): boolean {
  const trimmed = line.trim();
  if (/^#{1,6}\s+\S/.test(trimmed)) return true;
  const cleaned = cleanLabelLine(trimmed).replace(/^#{1,6}\s+/, '').trim();
  return cleaned.length > 0 && BARE_LABEL_STOP_KEYS.has(normalizeLabelKey(cleaned));
}

function shouldStopLabelContinuation(line: string): boolean {
  if (splitLabelLine(line)) return true;
  if (isBareLabelStopLine(line)) return true;
  const lower = line.toLowerCase();
  return lower.startsWith('http://') || lower.startsWith('https://');
}

// Coleta linhas de continuação de um rótulo. Por padrão para na 1ª linha vazia
// (com valor já coletado) ou novo rótulo — certo pra campo curto (Sistema,
// Vagas, Plataforma). `multiParagraph` atravessa linhas vazias (parágrafos)
// e só para em novo rótulo real ou fim do texto — necessário pra "Sinopse"/
// "Descrição", que são naturalmente multi-parágrafo (linha vazia separa
// parágrafo, não marca fim do campo).
function collectLabelContinuation(lines: string[], startIdx: number, firstValue: string, multiParagraph = false, singleLine = false): string[] {
  // singleLine (só rótulo de sistema): valor de texto na mesma linha termina nela ("Sistema: D&D 5e" + linha de
  // baixo não é o sistema). Medido em prod: sem isso o corpo do anúncio virava system_name. Os demais rótulos
  // mantêm a continuação de origin/dev: cortar título, cenário ou estilos sem revisão perde informação.
  // Sem letra ou dígito (decoração, menção <@id>/<@&id>/<#id>) o comportamento antigo fica igual.
  const firstText = (firstValue ?? '').replace(/<[@#][!&]?\d+>/g, '');
  if (singleLine && /[\p{L}\p{N}]/u.test(firstText) && !multiParagraph) return [firstValue as string];
  const values: string[] = [];
  if (firstValue) values.push(firstValue);

  for (let j = startIdx; j < lines.length; j++) {
    const next = lines[j].trim();
    if (!next) {
      if (multiParagraph) {
        // preserva a quebra de parágrafo no valor final, mas só se já há
        // conteúdo (evita linha em branco solta no início do valor)
        if (values.length > 0) values.push('');
        continue;
      }
      if (values.length > 0) break;
      continue;
    }
    if (shouldStopLabelContinuation(next)) break;
    values.push(next);
  }
  // remove linhas vazias no fim (podem sobrar se o texto termina em branco)
  while (values.at(-1) === '') values.pop();
  return values;
}

function extractLabelValue(
  text: string,
  labels: string[],
  opts?: { keepParenthetical?: boolean; multiParagraph?: boolean; singleLine?: boolean },
): string | null {
  const wanted = new Set(labels.map(normalizeLabelKey));
  const lines = text.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const parsed = splitLabelLine(lines[i]);
    let firstValue: string | null | undefined = parsed?.value;
    let continuationStart = i + 1;

    if (!parsed || !wanted.has(parsed.key)) {
      // DEB-058-04: formato "label sozinho na linha, valor na linha seguinte" (sem
      // ':'), comum em anúncios copiados de WordPress/site. Só ativa quando a linha
      // INTEIRA normaliza pra um dos labels conhecidos — não quebra texto livre.
      const wholeLineKey = normalizeLabelKey(cleanLabelLine(lines[i]));
      if (!wanted.has(wholeLineKey)) continue;
      firstValue = null;
      continuationStart = i + 1;
    }

    const values = collectLabelContinuation(lines, continuationStart, firstValue ?? '', opts?.multiParagraph, opts?.singleLine);

    // keepParenthetical: o parêntese carrega o sinal de autoria ("(Sistema próprio
    // usando D&D...)") que o gate DEB-048-27 precisa. Matching/título usa o corte.
    const joined = values.join('\n');
    // Corta o parêntese de autoria sem regex (evita backtracking S5852).
    const parenIdx = joined.indexOf('(');
    const value = (opts?.keepParenthetical || parenIdx < 0 ? joined : joined.slice(0, parenIdx)).trim();
    if (!value) continue;
    return value;
  }

  return null;
}

// DEB-058-XX: mensagens reais do Discord usam linhas inteiras de caracteres
// decorativos repetidos como separador visual de seção (ex.: uma linha só
// com "▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬", ou "━━━━", "═══"). Não são
// pontuação solta dentro de frase — são a LINHA inteira. Remove a linha
// inteira (preserva as demais linhas intactas, com pontuação/emoji de
// frase normal) ANTES do parser extrair qualquer campo e antes de virar
// normalized_text/hash/features em discord_parse_cases (parseLearning.ts).
const SEPARATOR_LINE_CHARS = '▬▭►▶»«━─┃┅┄╍✦═⎯⸻·•~=_\\-*#';
const SEPARATOR_LINE_RE = new RegExp(`^[${SEPARATOR_LINE_CHARS}\\s]{3,}$`);
// Marcador decorativo solto NO INÍCIO de uma linha-de-campo (ex.: "▬ Sistema:
// X", "» Título: Y", "-# nota") — não é linha 100% decorativa (tem dado
// depois), mas o símbolo em si não carrega informação. Remove só o prefixo.
// `#` fica de fora deste marcador (mesmo estando em SEPARATOR_LINE_CHARS pra
// linha 100% decorativa acima): heading markdown (`## Sinopse`, `### Titulo`)
// é estrutura, não decoração solta — precisa sobreviver até
// isBareLabelStopLine reconhecer o próximo cabeçalho como fim de continuação
// multi-parágrafo (achado ao corrigir review dos bots na PR #128 —
// descrição engolindo o cabeçalho/seção seguinte).
const LEADING_MARKER_CHARS = SEPARATOR_LINE_CHARS.replace('#', '');
const LEADING_MARKER_RE = new RegExp(`^[${LEADING_MARKER_CHARS}]+\\s*`);
// Bloco de 4+ repetições consecutivas do MESMO símbolo decorativo, em
// QUALQUER posição da linha (ex.: "» Título: X ▬▬▬▬▬▬▬▬▬▬▬" — separador colado
// depois do dado, não numa linha própria). Texto natural nunca repete o mesmo
// símbolo decorativo 4x seguidas, então é seguro remover sem regex catastrófico
// (backreference simples, sem alternação aninhada).
const INLINE_SEPARATOR_RUN_RE = new RegExp(`([${SEPARATOR_LINE_CHARS}])\\1{3,}`, 'g');
// Símbolos PURAMENTE gráficos (glifos de caixa/seta/marcador do Discord) —
// diferente de `#`/`*`/`-`/`_`/`=`/`~` (que têm uso legítimo isolado em texto
// normal: hashtag, hífen composto, asterisco de nota, fórmula), estes nunca
// aparecem soltos em português natural. Seguro remover em QUALQUER
// quantidade/posição (ex.: "Imagem ▬" no fim de linha, "▬" solto no meio).
const PURE_GRAPHIC_MARKS_RE = /[▬▭►▶»«━─┃┅┄╍✦═⎯⸻]+/g;
// Roda ANTES de qualquer extração de campo (título/sistema/mentions/host) —
// só toca linha 100% decorativa, o marcador solto no início, blocos de
// repetição inline e glifos puramente gráficos. NÃO mexe em mentions <@id>
// nem em markdown de ênfase (**/~~/`), pois extractHostFromMentions,
// extractRoleAndUserMentions etc. ainda precisam ler esses tokens crus do body.
// Rótulo de ANEXO que sobra como linha própria depois de o separador cair.
// No modelo de anúncio mais usado a última linha é "▬ Imagem ▬": o `▬` já era
// removido acima, mas a palavra ficava e ia para a description do draft, onde
// lê como se fizesse parte do texto do anúncio. Só casa a linha INTEIRA (com
// dois-pontos opcional) — "Imagem" no meio de uma frase é conteúdo legítimo e
// não é tocado. Achado do mantenedor (2026-09-02, draft 85f669da).
// `[ \t:]*` como classe UNICA no lugar de `[ \t]*:?[ \t]*`: a forma anterior era
// ReDoS real, nao alerta teorico — os dois `[ \t]*` separados pelo `:?` repartem a
// mesma sequencia de espacos de N maneiras e o motor testa todas antes de desistir.
// Medido em 2026-09-02 com "imagem" + 48 mil espacos + "X": 2,3 SEGUNDOS de CPU;
// a forma abaixo faz 1 ms com 200 mil caracteres. O texto vem de anuncio do Discord
// (entrada externa), entao o custo e de quem quiser paga-lo. A classe unica tambem
// passa a aceitar "imagem::", que continua sendo linha decorativa sem conteudo — o
// proposito do padrao. Achado do Sonar.
const ATTACHMENT_LABEL_LINE_RE = /^[ \t]*(?:imagem|imagens|imagem da mesa|banner|capa|arte|thumbnail|anexo|anexos)[ \t:]*$/i;
// Mesma regra aplicada a texto multi-linha (a description não passa por
// `stripSeparatorLines`, que trabalha linha a linha). `m` para `^`/`$` casarem
// por linha; o `\n?` final absorve a quebra que sobraria.
// Mesmo ReDoS da de cima, e pior: 5,2 SEGUNDOS com 48 mil caracteres. So explode
// com espaco e tab MISTURADOS (`"\t "` repetido) — com espacos puros ela media 0 ms,
// e por isso quase passou por falso-positivo numa medicao fraca. `(?:[^\S\n]|:)*`
// consome separador e dois-pontos numa alternancia unica, sem reparticao ambigua:
// 3 ms com 200 mil caracteres. Achado do Sonar.
const ATTACHMENT_LABEL_BLOCK_RE =
  /^[^\S\n]*(?:imagens?|imagem da mesa|banner|capa|arte|thumbnail|anexos?)(?:[^\S\n]|:)*$\n?/gim;

export function stripSeparatorLines(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((line) => !SEPARATOR_LINE_RE.test(line.trim()) || line.trim().length === 0)
    .map((line) => {
      const trimmed = line.trimStart();
      const withoutMarker = trimmed
        .replace(LEADING_MARKER_RE, '')
        .replace(INLINE_SEPARATOR_RUN_RE, '')
        .replace(PURE_GRAPHIC_MARKS_RE, '');
      const leadingSpace = line.slice(0, line.length - trimmed.length);
      return `${leadingSpace}${withoutMarker}`.replace(/[^\S\n]+$/, '');
    })
    // Rótulo de anexo vira linha vazia (não é removida da lista): apagar a linha
    // deslocaria o índice das demais, e outras extrações contam com a posição
    // relativa entre linhas do modelo de anúncio.
    .map((line) => (ATTACHMENT_LABEL_LINE_RE.test(line.trim()) ? '' : line))
    .join('\n');
}

// Markdown de ênfase Discord só quando aparece como PAR real ao redor de texto.
// Não remover `_`/`*`/crase globalmente: isso corrompe slugs/URLs/tokens válidos
// como `inscricao_mesa`, `d_and_d` e links com underscore.
const PAIRED_EMPHASIS_MARKDOWN_RE = /(\*\*|__|~~|`)(\S(?:[\s\S]*?\S)?)\1/g;
const EDGE_EMPHASIS_MARKDOWN_RE = /(^|[\s([{])([*_`~]{1,2})(?=\S)|(?<=\S)([*_`~]{1,2})(?=([\s)\]}.,;:!?]|$))/g;
// Mentions Discord cruas (<@id>, <@&roleId>, <@!id>) viram ID numérico sem
// nome legível quando persistidas em description — não são úteis pra quem lê
// o anúncio da mesa. Preservados à parte em _raw_evidence (role/user_mentions)
// pra quem precisar auditar; aqui só limpa o texto final visível (description),
// DEPOIS que host/mentions/contato já foram extraídos do body cru.
const RAW_DISCORD_TOKEN_RE = /<@[!&]?\d+>|<#\d+>|<t:\d+:[tTdDfFR]>/g;

function shouldRemoveContactUrl(rawUrl: string, contactUrl: string | null): boolean {
  const url = trimTrailingUrlWrappers(rawUrl);
  return url === contactUrl || isKnownContactUrl(url);
}

function removeKnownRawUrls(line: string, contactUrl: string | null): string {
  let cleaned = line;
  for (const raw of extractRawHttpUrls(line)) {
    if (!shouldRemoveContactUrl(raw, contactUrl)) continue;
    const url = trimTrailingUrlWrappers(raw);
    cleaned = cleaned.replace(raw, raw.slice(url.length));
  }
  return cleaned;
}

function removeKnownMarkdownContactLinks(line: string, contactUrl: string | null): string {
  let output = '';
  let cursor = 0;
  while (cursor < line.length) {
    const labelStart = line.indexOf('[', cursor);
    if (labelStart < 0) {
      output += line.slice(cursor);
      break;
    }
    const labelEnd = line.indexOf('](', labelStart);
    if (labelEnd < 0) {
      output += line.slice(cursor);
      break;
    }
    const urlStart = labelEnd + 2;
    const urlEnd = line.indexOf(')', urlStart);
    if (urlEnd < 0) {
      output += line.slice(cursor);
      break;
    }
    const rawUrl = line.slice(urlStart, urlEnd);
    if (!rawUrl.startsWith('http://') && !rawUrl.startsWith('https://')) {
      output += line.slice(cursor, urlEnd + 1);
      cursor = urlEnd + 1;
      continue;
    }
    output += line.slice(cursor, labelStart);
    if (!shouldRemoveContactUrl(rawUrl, contactUrl)) {
      output += line.slice(labelStart, urlEnd + 1);
    }
    cursor = urlEnd + 1;
  }
  return output;
}

function removeKnownContactUrlsFromDescription(text: string, contactUrl: string | null): string {
  return text
    .split(/\r?\n/)
    .map((line) => {
      const originalTrimmed = line.trim();
      const withoutMarkdownLinks = removeKnownMarkdownContactLinks(line, contactUrl);
      const withoutUrls = removeKnownRawUrls(withoutMarkdownLinks, contactUrl);
      const withoutBrokenMarkdown = withoutUrls !== withoutMarkdownLinks
        ? withoutUrls
          .replace(/\[[^\]]+\]\(\s*[)\]]*\)?/g, '')
          .replace(/\s+\[[^\]]+\]$/g, '')
        : withoutUrls;
      const trimmed = withoutBrokenMarkdown.trim();
      const parsed = splitLabelLine(trimmed);
      if (trimmed !== originalTrimmed && parsed && parsed.value.trim().length === 0) return '';
      return /^[)\].,;:]+$/.test(trimmed) ? '' : trimmed;
    })
    .filter((line) => line.length > 0)
    .join('\n');
}

// Labels que o parser já extrai pra campo próprio em algum lugar (título,
// sistema, dia/horário/vagas/preço/tipo/modalidade via regex sobre fullText,
// plataformas, estilo, cenário, contato/host). Linha `label: valor` reconhecida
// aqui é removida da description por já virar dado estruturado em outro campo.
// Achado do mantenedor (2026-07-10): "Nível atual: Nível 13" (sem campo próprio
// no form) estava sendo removido pela versão anterior (que removia QUALQUER
// `label: valor`), perdendo a informação sem ela sobrar em lugar nenhum. Só
// remove o que tem destino confirmado; label desconhecido fica na description.
const FALLBACK_DESCRIPTION_KNOWN_LABEL_KEYS = new Set([
  'mesa', 'titulo', 'título', 'nome da mesa', 'aventura',
  'sistema', 'jogo', 'rpg', 'sistema de jogo', 'sistema utilizado',
  'plataforma', 'plataformas', 'local do jogo',
  'estilo', 'indicado', 'tema', 'temas', 'tema(s)',
  'ambientacao', 'ambientação', 'cenario', 'cenário',
  'dia', 'dia local', 'horario', 'horário', 'data', 'data e horario', 'data e horário',
  'vagas', 'vagas abertas', 'vagas disponiveis', 'vagas disponíveis', 'numero de vagas', 'número de vagas',
  'preco', 'preço', 'valor', 'tipo', 'modalidade', 'frequencia', 'frequência',
  'contato', 'discord', 'link', 'inscricao', 'inscrição', 'candidatura',
  'mestre', 'gm', 'narrador', 'dm', 'classificacao', 'classificação', 'classificacao indicativa', 'classificação indicativa', 'faixa etaria', 'faixa etária',
].map(normalizeLabelKey));

function buildFallbackDescription(body: string): string | null {
  // T11.1 (fix real, achado ao validar contra os 3 datasets D:\teste*.json):
  // a versão anterior só removia linha se a chave estivesse na allowlist
  // BARE_LABEL_STOP_KEYS (pensada pra "label sozinho, sem valor, marca fim
  // de continuação") — deixava vazar QUALQUER label:valor real fora dessa
  // lista pequena (ex.: "Nível:", "Local:", "Data & Horário:", "Vagas
  // Disponíveis:" normalizam pra chaves que não estão na allowlist e
  // sobreviviam inteiras dentro da description). Fix T11.1: passou a remover
  // qualquer linha que `splitLabelLine` reconheça como par `label: valor` COM
  // VALOR NÃO VAZIO — mas isso também descartava labels reais sem campo
  // próprio (ex. "Nível atual"), perdendo informação. Fix 2026-07-10: só
  // remove quando a chave está em FALLBACK_DESCRIPTION_KNOWN_LABEL_KEYS
  // (campo com destino confirmado); label reconhecido mas não mapeado
  // permanece na description, preservando o dado. Sub-título narrativo real
  // (ex.: "A Expedição:" seguido do texto na linha seguinte, caso real "The
  // Witherwild") também bate a sintaxe `chave:` com valor vazio — só rótulo
  // de campo de verdade vem com o valor colado na mesma linha.
  const cleaned = body
    .split(/\r?\n/)
    .filter((line) => {
      const trimmed = line.trim();
      if (!trimmed) return true;
      const parsed = splitLabelLine(trimmed);
      if (parsed && parsed.value.trim().length > 0) {
        return !FALLBACK_DESCRIPTION_KNOWN_LABEL_KEYS.has(parsed.key);
      }
      return !isBareLabelStopLine(trimmed);
    })
    .join('\n')
    .trim();
  return cleaned || null;
}

// Achado do mantenedor (2026-07-10): description final preservava markdown
// estrutural cru — heading (`### O Sistema:`) e blockquote (`> *frase*`) do
// Discord sobrevivendo ao texto exibido. `stripDecorativeMarkup` já sabe
// limpar isso mas só era usado em título/system hint. Aqui só o PREFIXO de
// linha (heading `#{1,6}` ou blockquote `>`) é removido — preserva `#`/`>`
// soltos no meio de frase (hashtag, "maior que") e toda pontuação de frase
// normal, que a versão de título não precisa preservar.
const LINE_PREFIX_MARKDOWN_RE = /^[^\S\n]{0,3}(?:#{1,6}|>)[^\S\n]*/gm;

// Achado 2026-07-15: caractere nulo (0x00) em texto colado do Discord
// sobrevive em string JS mas quebra serialização JSONB no Postgres
// ("invalid input syntax for type json") em qualquer insert/update
// subsequente do draft. Remove na entrada do parser, antes de extrair
// qualquer campo (title/description/hints).
// eslint-disable-next-line no-control-regex -- remoção intencional do byte nulo
const NULL_BYTE_RE = /\x00/g;

export function stripNullBytes(text: string): string {
  return text.replace(NULL_BYTE_RE, '');
}

/**
 * Emoji customizado do Discord: `<:nome:id>` ou `<a:nome:id>` (animado).
 * Documentado em https://discord.com/developers/docs/reference#message-formatting
 *
 * Achado do mantenedor (2026-09-02, draft 85f669da): o parser não conhecia este
 * formato, e ele vazava inteiro para o título e a descrição do draft — o título
 * saía como ":emoji 19:1544085548493439017 o Reinado da Rainha-Dragão".
 * `stripDecorativeMarkup` não resolvia: a whitelist dele preserva `:` e dígitos,
 * então o marcador virava texto em vez de sumir.
 */
const LONG_SPACE_RUN_RE = /[^\S\r\n]{40,}/g;
const CUSTOM_EMOJI_RE = /<(a?):([\w~]+):(\d{15,25})>/g;

/**
 * Emoji de LETRA vira a letra correspondente, em vez de sumir.
 *
 * Servidores usam emoji de letra como capitular decorativa, e a letra é parte
 * da palavra: no mesmo draft, `<:emoji_15:…>ra uma vez` era "Era uma vez" e
 * `<:emoji_16:…>ransformada` era "Transformada". Removendo o emoji sem repor a
 * letra, o texto publicado perde a inicial de cada parágrafo.
 *
 * A dedução vem do NOME do emoji, nunca do id (que é por servidor): cobre os
 * formatos que o Discord e os packs populares usam — `regional_indicator_e`,
 * `letter_e`, `blue_letter_e`, `e_`. Nome que não casa vira remoção simples;
 * `emoji_15` é exatamente esse caso, e nenhuma heurística de nome recupera a
 * letra dele — só o pack de origem saberia.
 */
const LETTER_EMOJI_NAME_RE = /^(?:regional_indicator_|letter_|[a-z]+_letter_)?([a-z])_?$/i;

function letraDeEmoji(nome: string): string | null {
  const m = LETTER_EMOJI_NAME_RE.exec(nome);
  return m ? m[1].toUpperCase() : null;
}

/**
 * Regional Indicator (🇦-🇿) é emoji de letra do próprio Unicode: pares formam
 * bandeiras, mas isolados são usados como capitular. U+1F1E6 é 'A'.
 */
function stripRegionalIndicators(text: string): string {
  // Um `replace` só, alternando PAR antes de indicador solto: a regex tenta o par
  // primeiro, então "🇧🇷" cai no primeiro ramo e volta intacto, enquanto um indicador
  // isolado cai no segundo e vira letra.
  //
  // Sem isto o código contradizia o comentário acima e convertia bandeira também —
  // "mesa 🇧🇷" saía como "mesa BR". Achado do CodeRabbit.
  return text.replace(
    /[\u{1F1E6}-\u{1F1FF}]{2}|[\u{1F1E6}-\u{1F1FF}]/gu,
    (trecho) =>
      [...trecho].length === 2
        ? trecho
        : String.fromCodePoint(65 + ((trecho.codePointAt(0) ?? 0) - 0x1f1e6)),
  );
}

/**
 * Converte emoji de letra na letra e remove o resto dos emojis customizados.
 * Roda na ENTRADA do parser, antes de qualquer extração de campo.
 */
export function normalizeDiscordEmojis(text: string): string {
  return stripRegionalIndicators(
    text.replace(CUSTOM_EMOJI_RE, (_todo, _animado, nome: string) => letraDeEmoji(nome) ?? ''),
  );
}

// Corrida longa de espaços vira um só: vários regex do parser são quadráticos nela
// (20 mil espaços custavam perto de 1 s por anúncio), e o texto é externo.
function normalizeAnnouncementText(text: string): string {
  return normalizeDiscordEmojis(text).replace(LONG_SPACE_RUN_RE, ' ');
}

// Achado Codex (PR #168): stripNullBytes só cobre string_raw — embeds/
// attachments do Discord (objetos/arrays aninhados) também podem carregar
// 0x00 em campos de texto (description, field.value, filename) e quebram o
// mesmo jsonb::INSERT. Sanitiza recursivamente qualquer valor antes de virar
// JSON persistido.
export function sanitizeJsonValue<T>(value: T): T {
  if (typeof value === 'string') {
    return stripNullBytes(value) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeJsonValue(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      result[key] = sanitizeJsonValue(val);
    }
    return result as T;
  }
  return value;
}

export function cleanDescriptionText(text: string): string {
  return text
    // Rótulo de anexo em linha própria ("Imagem" no fim do modelo de anúncio):
    // não é conteúdo, mas ia para a description e lia como parte do texto do
    // mestre. Aqui e não em `stripSeparatorLines` porque a description NÃO passa
    // por lá. Só a linha inteira casa — "Imagem de capa" no meio de uma frase é
    // texto legítimo. Achado do mantenedor (2026-09-02, draft 85f669da).
    .replace(ATTACHMENT_LABEL_BLOCK_RE, '\n')
    .replace(RAW_DISCORD_TOKEN_RE, '')
    .replace(LINE_PREFIX_MARKDOWN_RE, '')
    .replace(/\s*\[(?:form|forms|formul[aá]rio|inscri[cç][aã]o|link)\]\s*/gi, ' ')
    .replace(PAIRED_EMPHASIS_MARKDOWN_RE, '$2')
    .replace(EDGE_EMPHASIS_MARKDOWN_RE, '$1')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/[^\S\n]+\n/g, '\n')
    .replace(/\n[^\S\n]+/g, '\n')
    .trim();
}

// DEB-058-XX: campos extraídos (título/sistema) carregam decoração do Discord
// (heading `#`/`-#`, negrito `**`, separadores `▬»━─`, emoji, zero-width/controle)
// que sobrevivia ao parse e ia direto pro draft/learning. Mantém letras (com
// acento)/números/espaço + pontuação presa a palavras de título real
// (apóstrofo, hífen, `&`, `:`); remove decoração solta. Roda ANTES do parser
// consumir o valor e antes de qualquer registro em discord_parse_cases.
// Faixas de controle C0 (\u0000-\u0008, \u000B, \u000C, \u000E-\u001F) filtradas por codigo
// de caractere (nao regex): no-control-regex proibe intervalo de controle em character class
// de regex literal, entao a checagem vira funcao pura em vez de casar via regex.
function isC0ControlChar(code: number): boolean {
  return code <= 0x08 || code === 0x0b || code === 0x0c || (code >= 0x0e && code <= 0x1f);
}

function stripC0ControlChars(value: string): string {
  let result = '';
  for (const ch of value) {
    if (!isC0ControlChar(ch.codePointAt(0) ?? -1)) result += ch;
  }
  return result;
}

function stripDecorativeMarkup(value: string): string {
  const ZERO_WIDTH_AND_CONTROL = /[\u200B-\u200F\u202A-\u202E\uFEFF\uFFFD]/g;
  const DECORATIVE_MARKS = /[#*_~`\u25AC\u25AD\u25BA\u25B6\u00BB\u00AB\u2501\u2500\u2503\u2505\u2504\u254D\u2726]+/g;
  const WHITELIST = /[^\p{L}\p{N}\s'&:-]/gu;

  return stripC0ControlChars(value)
    .normalize('NFC')
    // zero-width/BOM/replacement chars (controle C0 ja removido acima)
    .replace(ZERO_WIDTH_AND_CONTROL, '')
    // emoji e símbolos pictográficos (fora do alfabeto latino+acentos)
    .replace(/\p{Extended_Pictographic}/gu, '')
    // markdown/decoração Discord: headings, ênfase, separadores, marcadores
    .replace(DECORATIVE_MARKS, ' ')
    // whitelist final: letras/acentos/números/espaço + apóstrofo/hífen/&/: presos a palavra
    .replace(WHITELIST, ' ')
    // colapsa espaço/tab repetido mas preserva quebra de linha (getAnnouncementSystemHint
    // e outros callers dependem de `\n` pra pegar só a 1ª linha do valor extraído).
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .trim();
}

// Palavras curtas PT-BR que ficam minúsculas em title case (exceto na 1ª posição).
const TITLE_CASE_LOWERCASE_WORDS = new Set(['de', 'da', 'do', 'das', 'dos', 'e', 'em', 'no', 'na', 'nos', 'nas', 'a', 'o', 'as', 'os', 'para', 'com']);

// Achado do mantenedor (2026-07-10): títulos em CAPS LOCK ("GRADIENTE
// DESCENDENTE 4") sobrevivem crus do Discord. Caso real ("teste.json"): título
// vem PARCIALMENTE em caixa-alta ("GRADIENTE DESCENDENTE 4 - Variáveis
// Implícitas" — 1ª parte gritada, 2ª já em title case correto), então checar
// a proporção de maiúsculas do título INTEIRO (1ª versão) diluía o sinal e
// deixava a parte gritada intacta. Fix: avalia CADA PALAVRA isoladamente —
// palavra com 4+ letras 100% maiúscula (sem dígito, sem minúscula) vira title
// case; palavra que já tem minúscula ou tem dígito (2D6, D20, D&D, 5e'14)
// fica intocada, preservando siglas curtas soltas tipo "RPG" (3 letras).
// Achado CodeRabbit (PR #144): stopword após pontuação de cláusula (":", ".",
// "!", "?", "-") é início de nova cláusula, não meio de frase — "Vampiro: A
// Máscara" tinha o "A" rebaixado pra minúsculo por só checar `index > 0`, sem
// considerar que a palavra anterior fechava uma cláusula com ":".
const CLAUSE_END_RE = /[:.!?-]$/;

function normalizeTitleCapitalization(value: string): string {
  const words = value.split(' ');
  return words
    .map((word, index) => {
      if (!word) return word;
      const letters = word.replace(/[^\p{L}]/gu, '');
      if (!letters) return word;
      // token com dígito (2D6, D20, 5e'14) ou já contém minúscula real (D&D) — preserva
      if (/\d/.test(word) || /\p{Ll}/u.test(word)) return word;
      const upperLetters = word.replace(/[^\p{Lu}]/gu, '');
      if (upperLetters.length !== letters.length) return word;
      // sigla curta solta (RPG, GM) fica intocada — só normaliza palavra de
      // 4+ letras (limite empírico pra não confundir sigla real com stopword
      // gritada); stopword PT-BR curta (DE/DA/DO/E/A/O) sempre vira minúscula
      // mesmo com <4 letras, pois artigo/preposição não é sigla — exceto no
      // início de cláusula (índice 0 OU depois de pontuação de frase).
      const lower = word.toLocaleLowerCase('pt-BR');
      const isStopword = TITLE_CASE_LOWERCASE_WORDS.has(lower);
      if (letters.length < 4 && !isStopword) return word;
      const isClauseStart = index === 0 || CLAUSE_END_RE.test(words[index - 1] ?? '');
      if (!isClauseStart && isStopword) return lower;
      return lower.charAt(0).toLocaleUpperCase('pt-BR') + lower.slice(1);
    })
    .join(' ');
}

/**
 * Título que é só um snowflake do Discord — resíduo de menção crua, não nome.
 *
 * Relato do mantenedor (2026-08-11): o draft de "Pokémon Mystery Dungeon"
 * gravou `title: "369323334355255297"`, o mesmo valor de `host_discord_id` e de
 * `_raw_evidence.user_mentions: ["<@369323334355255297>"]`. O anúncio começa
 * com a menção ao mestre; `stripDecorativeMarkup` remove `<`, `@` e `>` pela
 * WHITELIST e o número sobrevive sozinho, sem nada a jusante que o recuse.
 *
 * `RAW_DISCORD_TOKEN_RE` já existe e trata esse caso — mas só em `description`
 * (ver comentário na definição dela), depois que host/menções foram extraídos.
 * Título nunca passou por essa limpeza.
 *
 * Definição de `DISCORD_SNOWFLAKE_ONLY_RE`/`dropSnowflakeTitle` fica no topo do
 * módulo, junto de `splitThreadName`, porque os dois caminhos de título
 * precisam da mesma guarda.
 */
function normalizeTitle(value: string | null): string | null {
  if (!value) return null;
  // Remove menção/canal/timestamp cru ANTES da decoração: senão a WHITELIST de
  // `stripDecorativeMarkup` descarta os delimitadores e deixa o ID nu, que já
  // não dá para distinguir de um número escrito pelo autor.
  const withoutRawTokens = value.replace(RAW_DISCORD_TOKEN_RE, ' ');
  const cleaned = stripDecorativeMarkup(withoutRawTokens.replace(/^["“”']|["“”']$/g, '').trim());
  const trademarkCleaned = cleanTrademark(cleaned);
  if (!trademarkCleaned) return null;
  // Rede de segurança para o ID que escapa por outro caminho (menção já
  // desmontada antes de chegar aqui, autor colando o ID solto).
  if (DISCORD_SNOWFLAKE_ONLY_RE.test(trademarkCleaned)) return null;
  return normalizeTitleCapitalization(trademarkCleaned);
}

// Penalidade fixa por sinal de ambiguidade detectado durante o parse — um
// campo "preenchido" que na verdade veio de heurística conflitante não deve
// contar como sinal pleno de confiança. Cada ambiguidade citada em `_notes`/
// `_slots_ambiguity`/`_price_ambiguity`/`_homebrew_suspect` desconta um passo
// fixo; nunca deixa o draft bater 100% quando há alguma.
const AMBIGUITY_PENALTY = 0.15;

// Calcula confiança com base nos campos preenchidos, descontada por ambiguidade
// real detectada no parse (não é só "campo != null" — um valor extraído por
// heurística conflitante não é sinal pleno de confiança).
function calcConfidence(table: DiscordTableDraftTable): number {
  const fields: Array<keyof DiscordTableDraftTable> = [
    'title', 'system_name', 'type', 'modality', 'price_type',
    'slots_total', 'day_of_week', 'start_time', 'description',
  ];
  const filled = fields.filter((f) => table[f] != null).length;
  const base = filled / fields.length;

  const ambiguityCount = [
    table._slots_ambiguity != null,
    table._price_ambiguity === true,
    table._schedule_ambiguity === true,
    table._homebrew_suspect === true,
  ].filter(Boolean).length;

  const penalized = Math.max(0, base - ambiguityCount * AMBIGUITY_PENALTY);
  return Math.round(penalized * 100) / 100;
}

// T-G1: tiers de confiança para gates comportamentais (thresholds sincronizados com confidenceColor no frontend)
export type ConfidenceTier = 'muito_alta' | 'alta' | 'media' | 'baixa';

export function classifyConfidence(score: number): ConfidenceTier {
  if (score >= 0.85) return 'muito_alta';
  if (score >= 0.65) return 'alta';
  if (score >= 0.4) return 'media';
  return 'baixa';
}

// T-G2: sinais de ambiguidade adicionais.
// Achado do mantenedor (2026-07-10): antes marcava QUALQUER URL fora da
// allowlist curta (KNOWN_CONTACT_URL_PATTERNS, ~10 domínios) como suspeita —
// site pessoal de GM real ("dm.yanbraga.com/join"), extraído com confiança
// alta do próprio anúncio, sempre bloqueava o draft de virar 'ready' (422
// "contact_url:suspicious"). Fix: só é suspeito quando a URL está malformada
// (sem esquema http/https, sem domínio válido) — allowlist deixa de ser gate
// de bloqueio e vira só um sinal de prioridade/confiança em outros lugares
// que ainda usem isKnownContactUrl diretamente.
/**
 * Extensões de arquivo que nunca são canal de inscrição. Uma imagem, vídeo ou
 * PDF pode ser **material** da mesa; não é onde o jogador se candidata.
 */
const NON_CONTACT_FILE_EXTENSION_RE =
  /\.(jpe?g|png|gif|webp|avif|bmp|svg|mp4|webm|mov|mp3|wav|ogg|pdf|zip|rar)$/i;

/**
 * Hosts que, quando aparecem como `contact_url`, são **certamente** o link
 * errado. Não é allowlist invertida de "domínio bom" — é evidência positiva de
 * que aquela URL não é onde o jogador se candidata.
 *
 * São dois motivos distintos, e a lista carrega os dois:
 *
 * 1. **Mídia/consumo** (Pinterest, YouTube, Spotify, Imgur, Tenor…). Relato do
 *    mantenedor (2026-08-11): o draft "Blue Lock - Awakening" gravou
 *    `contact_url: https://i.pinimg.com/736x/.../48084b3c....jpg` — a imagem do
 *    embed do anúncio — e o campo passou como "link válido". Mesmo caso já visto
 *    com YouTube e Spotify. A URL é bem formada, então a validação de forma a
 *    aprovava; o defeito é que ela nunca perguntou *para que serve*.
 *
 * 2. **Plataforma concorrente de anúncio de mesas** (`mesaquest.com.br` e
 *    `startplaying.games`, acrescentados em 2026-08-24 por decisão do
 *    mantenedor). O link existe e é clicável, mas leva o jogador para fora do
 *    Artifício — não é canal de recrutamento *desta* plataforma. No caso do
 *    MesaQuest o domínio estava até então na lista OPOSTA
 *    (`KNOWN_CONTACT_URL_PATTERNS`), então o parser o elegia como contato
 *    preferido, acima até de um Google Forms no mesmo anúncio.
 *
 * O efeito prático que motivou a inclusão: com "Importar só mesas com contato
 * confirmado" (`requireExplicitContact`) ligado, uma URL aqui listada deixa de
 * contar como contato — o anúncio cujo único link é de mídia ou da concorrência
 * não entra como se tivesse canal de inscrição. Sem o filtro, o parser tratava
 * "tem URL" como "tem recrutamento".
 */
const NON_RECRUITMENT_HOST_RE =
  /(^|\.)(pinimg\.com|pinterest\.[a-z.]+|youtube\.com|youtu\.be|spotify\.com|open\.spotify\.com|soundcloud\.com|imgur\.com|i\.redd\.it|redd\.it|tenor\.com|giphy\.com|cdn\.discordapp\.com|media\.discordapp\.net|twimg\.com|mesaquest\.com\.br|startplaying\.games)$/i;

/**
 * true quando a URL não serve como canal de inscrição.
 *
 * Duas camadas, e a ordem importa:
 *
 * 1. **Forma** — sem esquema http/https ou sem hostname válido. Era a única
 *    checagem até 2026-08-11.
 * 2. **Função** — host que não recruta (mídia ou plataforma concorrente) ou
 *    caminho que aponta para arquivo. Acrescentada pelo relato do "Blue Lock":
 *    URL sintaticamente perfeita e semanticamente impossível como inscrição.
 *
 * Continua **não** sendo allowlist de domínio: site pessoal de GM real
 * (`dm.yanbraga.com/join`) segue passando, que foi o achado de 2026-07-10 e o
 * motivo de a allowlist curta ter saído de gate. O filtro novo recusa por
 * evidência positiva de que aquilo é mídia, não por ausência de credencial.
 */
export function isSuspiciousUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return true;
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i.test(parsed.hostname)) {
      return true;
    }
    if (NON_RECRUITMENT_HOST_RE.test(parsed.hostname)) return true;
    // Só o pathname: `?utm=x.png` na query não faz de um formulário uma imagem.
    return NON_CONTACT_FILE_EXTENSION_RE.test(parsed.pathname);
  } catch {
    return true;
  }
}

// DEB-048-27/29: sistema autoral. A plataforma só lista sistemas conhecidos.
// Dois níveis de sinal (DEB-048-29):
//  - STRONG (nítido) → DESCARTAR: "sistema próprio", "autoral", "homebrew", "caseiro".
//  - WEAK (ambíguo)  → REVISÃO com flag "autoral?": "baseado/inspirado/adaptado em".
const RE_HOMEBREW_STRONG = /\b(sistema\s+)?(pr[óo]prio|autoral|homebrew|caseiro)\b/i;
const RE_HOMEBREW_WEAK = /\b(inspirad[oa]|basead[oa]|adaptad[oa])\s+(em|n[oa]|de|d[oa])\b/i;

/** DEB-048-29: classificação de autoria a partir do hint de sistema. */
export type HomebrewClass = 'discard' | 'review' | 'none';

/** Extrai o hint de sistema (campo "Sistema:" ou parte antes do ":" do thread).
 * Só a 1ª linha do valor — `extractLabelValue` agrega linhas de continuação
 * (descrição), e o nome do sistema é a primeira; evita falso-descarte por
 * menção solta de "próprio/autoral" no corpo.
 * @param labelAliasesSystem DEB-052-02: rótulos extras aprendidos pro campo
 * `system_name` (achado CodeRabbit PR #144) — sem isso, um anúncio com rótulo
 * de sistema não-fixo (ex. "Jogo do dia:") nunca acha o hint aqui, e um
 * sistema autoral/próprio anunciado sob esse rótulo escapa do descarte. */
function getAnnouncementSystemHint(message: ImportRawMessage, labelAliasesSystem?: string[]): string | null {
  const threadName = normalizeAnnouncementText(stripNullBytes(message.discord_thread_name ?? ''));
  // `normalizeDiscordEmojis` ANTES da extração: emoji de letra vira a letra e o resto
  // some, em vez de virar `:emoji 19:154...` no hint de sistema.
  // Sem `aplicarMapeamentos` aqui de propósito: esta função só extrai o HINT para decidir
  // descarte por sistema autoral, e não recebe `roleMappings`. Uma role de sistema não
  // traduzida vira hint nulo, que é o comportamento seguro — não descarta nada por engano.
  const rawBody = normalizeAnnouncementText(stripNullBytes(message.content_raw ?? ''));
  // O fallback de embed passa pela MESMA normalizacao que `content_raw`. Antes
  // entrava cru: um anuncio publicado so como embed (bot de divulgacao) chegava
  // aqui com `<:emoji_15:1154>` no lugar da letra capitular e com byte nulo
  // intacto, entao o rotulo "Sistema:" nao casava e o hint saia nulo — um sistema
  // autoral escapava do descarte pelo FORMATO do anuncio, nao pelo conteudo.
  // `parseDiscordAnnouncement` (L3032) ja aplicava `stripNullBytes` aos dois
  // caminhos; aqui so um deles era tratado. Achado do CodeRabbit.
  const corpoEmbeds = normalizeAnnouncementText(stripNullBytes(extractBodyFromEmbeds(message.embeds ?? [])));
  const body = stripSeparatorLines(rawBody.trim() || corpoEmbeds);
  if (!body.trim()) return null;
  const explicitSystem = normalizeTitle(extractLabelValue(body, [
    'sistema', 'jogo', 'rpg', 'sistema de jogo', 'sistema utilizado', ...(labelAliasesSystem ?? []),
  ], { keepParenthetical: true, singleLine: true }));
  const threadParts = splitThreadName(threadName || body.split('\n')[0] || 'Mesa sem título');
  const hint = explicitSystem ?? threadParts.systemHint;
  return hint ? hint.split(/[\r\n]/)[0].trim() || null : null;
}

/** DEB-048-27: true se o sistema do anúncio é autoral/próprio (→ descartar). */
export function classifyHomebrew(message: ImportRawMessage, labelAliasesSystem?: string[]): HomebrewClass {
  const hint = getAnnouncementSystemHint(message, labelAliasesSystem);
  if (hint == null) return 'none';
  if (RE_HOMEBREW_STRONG.test(hint)) return 'discard';
  if (RE_HOMEBREW_WEAK.test(hint)) return 'review';
  return 'none';
}

/** DEB-048-27: true só p/ descarte nítido (STRONG). Mantido p/ retrocompat
 * (processDiscordMessageToDraft conta 'discarded'). Ambíguo NÃO descarta. */
export function isHomebrewSystem(message: ImportRawMessage): boolean {
  return classifyHomebrew(message) === 'discard';
}

/**
 * Parseia uma mensagem Discord importada e retorna um ImportTableDraft.
 *
 * @param message    Mensagem bruta do banco discord_import_messages
 * @param systems    Lista de sistemas+aliases carregada do banco (systems + system_aliases).
 *                   Deve incluir o array `aliases` por sistema (nome + name_pt + alias strings).
 *                   Se omitida, a detecção de sistema não será feita.
 * @param labelAliases DEB-052-02: rótulos extras aprendidos por campo (via
 *                   correção humana, `loadActiveLabelAliases`), somados à
 *                   allowlist fixa antes de `extractLabelValue`. Sem isso,
 *                   cada variação de rótulo humano ("sistema utilizado:")
 *                   precisaria virar exceção codificada.
 */
export function parseDiscordAnnouncement(
  message: ImportRawMessage,
  systems: SystemEntry[] = [],
  replyContext?: string,
  /** Fase A/B/C (spec 058): bancos de referência opcionais pra VTT/comunicação. */
  platforms?: { vtt?: MatchEntry[]; communication?: MatchEntry[]; scenarios?: MatchEntry[] },
  labelAliases?: Record<string, string[]>,
  /**
   * Mapeamentos CONFIRMADOS de role/emoji do servidor (spec 099). Entram como
   * parâmetro, e não por consulta aqui dentro, porque esta função é síncrona e
   * pura — quem chama carrega uma vez por lote e reusa. Ver `roleMappings.ts`.
   */
  roleMappings?: Map<string, DiscordRoleMapping>,
): ImportTableDraft | null {
  // Achado 2026-07-15: mensagem do Discord com caractere nulo (byte 0x00,
  // provável de colagem/emoji corrompido) sobrevivia até virar description/
  // title no draft e quebrava toda serialização JSONB subsequente (correction,
  // learning feedback) com "invalid input syntax for type json" — Postgres
  // aceita 0x00 dentro de string JSON escapada, mas rejeita ao extrair/
  // re-inserir como texto. Sanitiza na entrada, antes de qualquer extração.
  // ORDEM: mapeamento ANTES de `normalizeDiscordEmojis`.
  //
  // `normalizeDiscordEmojis` apaga todo emoji custom que não seja letra (vira `''`).
  // Normalizar primeiro destruía o id de um emoji CONFIRMADO como tag antes de o mapa
  // poder traduzi-lo: `<:emoji_15:123>` sumia e o mapeamento nunca casava. Vale igual
  // para a capitular — o id precisa chegar inteiro em `aplicarMapeamentos`.
  // Achado do Codex (P2); os testes cobriam `aplicarMapeamentos` isolada, nunca a ordem.
  //
  // Fóruns Discord frequentemente põem o conteúdo em embeds em vez de `content`, e o
  // embed passa pelo mesmo tratamento: tem as mesmas roles que o corpo teria.
  //
  // O fallback compara os textos JÁ tratados, não os crus: `content_raw` com apenas um
  // emoji custom não é vazio, mas vira '' na normalização — decidir pelo cru faria o
  // anúncio virar draft de string vazia em vez de usar o embed (regressão coberta em
  // `roleMappingsOrdem.test.ts`).
  //
  // Depois do mapa a normalização segue necessária para o que NÃO tem mapeamento: emoji
  // de letra vira a letra (senão o parágrafo perde a inicial) e o resto some, em vez de
  // virar `:emoji 19:154...` no título. Achado do mantenedor (draft 85f669da).
  const tratar = (t: string) =>
    normalizeAnnouncementText(roleMappings ? aplicarMapeamentos(t, roleMappings) : t).trim();

  // O thread name passa pelo MESMO tratamento do corpo: servidores põem a role de
  // sistema no título do tópico ("<@&123>: Curse of Strahd"), e sem traduzir aqui o
  // `splitThreadName` recebia o id cru e o hint de sistema saía vazio. Achado do
  // CodeRabbit.
  const threadName = tratar(stripNullBytes(message.discord_thread_name ?? ''));

  // `stripNullBytes` nos DOIS caminhos: o embed é tão externo quanto o `content_raw`, e
  // sanitizar só um deixava o `\x00` chegar ao draft justamente no caso de fórum, onde o
  // embed é a única fonte de texto. Postgres recusa `\x00` em `text`. Achado do CodeRabbit.
  const corpoNormalizado =
    tratar(stripNullBytes(message.content_raw ?? '')) ||
    tratar(stripNullBytes(extractBodyFromEmbeds(message.embeds ?? [])));

  // DEB-058-XX: linhas separadoras de seção (▬▬▬, ━━━, ═══) removidas ANTES de qualquer
  // extração de campo — nunca contaminam título/sistema/descrição/vagas.
  //
  // A partir daqui toda a extração funciona sem saber que houve tradução — inclusive o
  // casamento com o catálogo. Servidores que usam role como tag (PlayRay, Império) não
  // expõem o nome em lugar nenhum do export, então sem isto o dado se perdia. Spec 099.
  const body = stripSeparatorLines(corpoNormalizado);
  // T-F1-05: sem corpo nem texto em embeds não há matéria-prima. Mesmo starters
  // de fórum agora retornam null em vez de fabricar draft a partir só do thread
  // name. Drafts vazios eram a maior fonte de needs_review imutável (spec 016
  // §4 CR-1, anti-regressão de E166).
  if (!body.trim()) {
    return null;
  }
  // DEB-048-27/29: autoria. STRONG (nítido) → descarta. WEAK (ambíguo) → segue
  // como draft, mas marcado _homebrew_suspect → needs_review + badge "autoral?".
  const homebrew = classifyHomebrew(message, labelAliases?.system_name);
  if (homebrew === 'discard') {
    return null;
  }
  const fullText = `${threadName}\n${body}`.trim();

  // Título e dica de sistema (a partir do nome do thread)
  const threadParts = splitThreadName(threadName || body.split('\n')[0] || 'Mesa sem título');
  // Achado real (spec 079, anúncio "Vampiro A Máscara Dark Ages"): template usa
  // "Mesa:" com DOIS sentidos diferentes conforme o autor — nome da mesa
  // ("Mesa: Curse of Strahd") OU modalidade de cobrança ("Mesa: Paga (75
  // Mensal...)"). Sem essa guarda, o segundo sentido vazava como título
  // ("Paga"). Só descarta quando o valor claramente descreve preço/gratuidade,
  // não quando é nome real.
  const MESA_PRICE_VALUE_RE = /^(?:paga|gr[aá]tis|gratuita|r\$)\b/i;
  // "Título da Campanha:" é variante real (relato do mantenedor 2026-08-11,
  // anúncio "Pokémon Mystery Dungeon"). `extractLabelValue` compara a chave
  // INTEIRA por igualdade — mesmo defeito do bug 5 da sessão 26-07-10, em que
  // "Sistema de Jogo:" nunca batia com 'sistema'. Sem a variante, o título caía
  // no fallback do thread-name e o anúncio ficou com a menção crua ao mestre.
  const rawExplicitTitle = extractLabelValue(body, [
    'mesa', 'titulo', 'título', 'nome da mesa', 'aventura',
    'titulo da campanha', 'título da campanha', 'nome da campanha',
    ...(labelAliases?.title ?? []),
  ]);
  const explicitTitle = normalizeTitle(
    rawExplicitTitle && MESA_PRICE_VALUE_RE.test(rawExplicitTitle) ? null : rawExplicitTitle,
  );
  const explicitSystem = normalizeTitle(extractLabelValue(body, [
    'sistema', 'jogo', 'rpg', 'sistema de jogo', 'sistema utilizado', ...(labelAliases?.system_name ?? []),
  ], { singleLine: true }));
  const systemHint = explicitSystem ?? threadParts.systemHint;
  const title = explicitTitle ?? threadParts.title;

  // Detecção de sistema via banco de dados
  let matchedSystem: SystemMatchResult | null = null;
  if (systems.length > 0) {
    // Tenta primeiro na parte antes do ":" (systemHint) — mais preciso
    if (systemHint) matchedSystem = matchSystem(systemHint, systems);
    // Fallback só quando não há hint forte no nome da thread. Se existe
    // "Sistema: Titulo", buscar no titulo completo gera falso positivo
    // como "Mad Mage" -> sistema "Mage".
    if (!matchedSystem && !systemHint) matchedSystem = matchSystem(fullText, systems);
  }

  const systemName = matchedSystem?.system.name ?? systemHint ?? null;
  const systemId = matchedSystem?.system.id ?? null;
  // Preserva o hint bruto quando não há correspondência: usado para criar
  // system_suggestion automática e para o revisor ver o que veio do Discord.
  const rawSystemHint = (!matchedSystem && systemHint) ? systemHint : null;
  const systemCandidates = buildSystemCandidates(systemHint, systems, systemId);

  // Campos extraídos do corpo
  const modality = extractModality(body) ?? 'online';
  const type = extractType(fullText) ?? (threadName ? 'campanha' : null);
  // Fase 6 (spec 096, T6.3/Falha 7): doação E mensal saem ANTES do extractPrice
  // — nenhum dos dois é o preço POR SESSÃO ("Doações: R$ 10" é do doador,
  // "R$ 40/mês" é a mensalidade). Sem isso o mesmo número era contado duas
  // vezes: price_value e price_value_monthly com 40. Os valores continuam
  // extraídos do `body` íntegro logo abaixo, cada um pela sua função.
  const priceBody = stripMonthlyPricePhrases(stripDonationPricePhrases(body));
  const extractedPrice = extractPrice(priceBody, [
    ...(labelAliases?.price_type ?? []),
    ...(labelAliases?.price_value ?? []),
  ]);
  const monthlyPrice = extractMonthlyPrice(body);
  const donation = extractDonation(body);
  // Valor mensal explícito é mesa PAGA — sem isso o price_type ficava null e o
  // price_value_monthly seria rejeitado pelo contrato (refine exige
  // price_type='paga' quando há valor mensal). Só decide quando o extractPrice
  // NÃO decidiu nada (null E sem ambiguidade): nunca sobrescreve gratuidade
  // explícita nem conflito já sinalizado.
  let { priceType } = extractedPrice;
  const { priceValue, ambiguous: priceAmbiguous } = extractedPrice;
  if (monthlyPrice !== null && priceType === null && !priceAmbiguous) {
    priceType = 'paga';
  }
  const { total: slotsTotal, open: slotsOpen, ambiguity: slotsAmbiguity } = extractSlots(body, {
    open: labelAliases?.slots_open,
    total: labelAliases?.slots_total,
  });
  // T-C1: Discord timestamp (preferível a texto incidental)
  const discordTs = extractDiscordTimestamp(body);
  const dayOfWeek = discordTs?.dayOfWeek ?? extractDayOfWeek(body, labelAliases?.day_of_week);
  const startTime = discordTs?.startTime ?? extractStartTime(body, labelAliases?.start_time);
  const scheduleAmbiguous = discordTs?.ambiguous === true;

  // T-C2: Google Forms URL (prioridade sobre URLs genéricas)
  const rawUrls = extractRawHttpUrls(body).map(trimTrailingUrlWrappers);
  const googleFormsUrl = rawUrls.find((url) => {
    const lowerUrl = url.toLowerCase();
    return lowerUrl.startsWith('https://forms.gle/') || lowerUrl.startsWith('http://forms.gle/');
  })
    ?? rawUrls.find((url) => {
      const lowerUrl = url.toLowerCase();
      return lowerUrl.startsWith('https://docs.google.com/forms/') || lowerUrl.startsWith('http://docs.google.com/forms/');
    })
    ?? null;
  const rawContactUrlMatch = extractContactUrl(body, labelAliases?.contact_url);
  const explicitContactDiscord = extractContactDiscord(body);
  // Requisito 4: telefone/WhatsApp só entra quando não há forms/menção Discord
  // explícita nem URL CONFIRMADA — sinal mais fraco, nunca sobrepõe canal já
  // confirmado. Achado de review (Codex, PR #172): bloquear WhatsApp mesmo com
  // rawContactUrlMatch.confident===false publicava URL incidental não
  // confirmada ("93 992155816 no Whatsapp" + link solto no texto) em vez do
  // telefone explícito, que é o sinal mais forte dos dois nesse caso.
  const hasConfidentUrlMatch = rawContactUrlMatch != null && rawContactUrlMatch.confident;
  const whatsappUrl = (!googleFormsUrl && !hasConfidentUrlMatch && !explicitContactDiscord)
    ? extractContactPhoneUrl(body)
    : null;
  const contactUrl = googleFormsUrl ?? whatsappUrl ?? rawContactUrlMatch?.url ?? null;
  // Google Forms sempre confiável (detecção por domínio dedicado); WhatsApp
  // extraído por regex de número é igualmente confiável (número BR completo,
  // sem ambiguidade); URL genérica sem domínio conhecido nem contexto de linha
  // de contato fica incerta.
  const contactUrlConfident = googleFormsUrl != null || whatsappUrl != null || (rawContactUrlMatch?.confident ?? true);

  let hostDiscordId = extractHostDiscordId(body);
  const hostName = extractHostName(body);

  // DEB-048-26: contato = AUTOR do Discord quando não há contato explícito.
  // Quem publicou o anúncio é o contato padrão. Precedência: forms/url/menção
  // explícita > autor (fallback). Substitui a heurística T-C3 por frase-gatilho.
  // Correção (achado do mantenedor, 2026-07-07): discord_author_name é o NICKNAME
  // de exibição do servidor (não é @username nem é pesquisável/mencionável fora
  // dele) — usar o ID (snowflake, sempre resolve via menção <@id> em qualquer
  // servidor) como valor de contato, nunca o nome. Nome só serve de label.
  const authorContact = message.discord_author_id ?? null;
  const contactDiscord = explicitContactDiscord
    ?? (contactUrl ? null : authorContact);
  if (!explicitContactDiscord && !contactUrl && message.discord_author_id) {
    hostDiscordId = hostDiscordId ?? message.discord_author_id;
  }
  const cover = extractCoverFromAttachments(message.attachments ?? []);
  const attachmentNotes = buildAttachmentNotes(message.attachments ?? []);
  const rawEvidence = buildRawEvidence(body, message.attachments ?? [], message.embeds ?? []);
  // DEB-058-XX: description é o texto mais visível na UI de revisão — mentions
  // crus (<@id>) e markdown de ênfase (**/~~/`) sobrevivendo aqui não ajudam
  // quem lê o anúncio. rawEvidence (linha acima) já capturou os mentions do
  // body original antes desta limpeza — nada se perde, só o texto exibido melhora.
  // "Sinopse da História"/"Sinopse da historia" é variante real (achado em
  // "Além do Escuro Norte", D:\teste [part 2].json) — normalizeLabelKey exige
  // igualdade exata, então só "sinopse" nao batia e o fallback devolvia o
  // body INTEIRO (Sistema/Estilo/Data/Plataformas/Regras dentro da descrição).
  const rawDescription = extractLabelValue(
    body,
    [
      'descricao', 'descrição', 'sinopse', 'sinopse da historia', 'sinopse da história', 'proposta',
      ...(labelAliases?.description ?? []),
    ],
    { multiParagraph: true },
  ) ?? buildFallbackDescription(body);
  const descriptionSource = rawDescription ? removeKnownContactUrlsFromDescription(rawDescription, contactUrl) : null;
  const description = descriptionSource ? cleanDescriptionText(descriptionSource) || null : null;

  // Achado do mantenedor (2026-07-17, draft real "Ātman: Nowhere kings"):
  // campo "Regras da mesa" (rules_notes) já existe na tabela `tables` e no
  // form manual de onboarding (StepConfig.tsx), mas nunca foi extraído do
  // texto colado/Discord — anúncio com "### Regras da mesa:" + lista numerada
  // se perdia no draft de import. Mesmo padrão de extração multi-parágrafo
  // da description, labels distintos (não é sinônimo de descrição/sinopse).
  const rawRulesNotes = extractLabelValue(
    body,
    ['regras da mesa', 'regras', 'regras do jogo', ...(labelAliases?.rules_notes ?? [])],
    { multiParagraph: true },
  );
  const rulesNotes = rawRulesNotes ? cleanDescriptionText(rawRulesNotes) || null : null;

  // Fase C (spec 058): cadência explícita no texto ("semanal"/"quinzenal"/"mensal"/
  // "avulsa") tem prioridade sobre o fallback de deriveFrequency. Achado da simulação
  // real: quando cadência é citada mas `type` está null, também confirma type=campanha
  // (regra: só campanha tem cadência recorrente).
  const explicitFrequency = extractExplicitFrequency(fullText);
  const resolvedType = type ?? (explicitFrequency ? 'campanha' : null);

  // Fase C: VTT/plataforma de comunicação — mesmo motor de matching do sistema.
  // Achado do mantenedor (2026-07-14): "Plataforma(s)" e "Local do Jogo" são labels
  // DISTINTOS no template real da comunidade ("Local do Jogo: Servidor próprio no
  // Discord" + "Plataformas: Roll20 com a extensão BetterR20" no mesmo anúncio) —
  // tratá-los como sinônimo fazia extractLabelValue parar no 1º que aparecesse no
  // texto (Local do Jogo), descartando o valor real de VTT (Roll20) sem nunca
  // chegar a comparar contra o catálogo. "Local do jogo" só serve de fallback
  // quando não há label "Plataforma(s)" dedicado.
  // `local` puro entra por ULTIMO, depois de `local do jogo` (relato do
  // mantenedor 2026-09-01, draft "Lua Branca"): o anuncio traz
  // "Local: Discord + Owlbear Rodeo" e a VTT ficava `null` porque nenhum dos
  // dois caminhos alcancava a linha — nao ha label `Plataforma(s)`, o rotulo
  // e `Local` e nao `Local do jogo`, e a linha tambem nao casa
  // `PLATFORM_CONTEXT_LINE_RE` (medido: `false`), que exige verbo de uso.
  //
  // Entra por ultimo de proposito, preservando a precedencia da PR anterior:
  // quando existe `Plataforma(s)` dedicado, ele continua vencendo, e o anuncio
  // que separa "Local do Jogo: Servidor proprio no Discord" de "Plataformas:
  // Roll20" segue lendo a VTT certa.
  //
  // Mesa presencial ("Local: Bar do Ze") nao vira falso positivo: o valor ainda
  // passa por `findPlatformMatch` contra o catalogo, que nao casa endereco.
  const platformsLabelValue = extractLabelValue(body, ['plataforma', 'plataformas'])
    ?? extractLabelValue(body, ['local do jogo'])
    ?? extractLabelValue(body, ['local']);
  // Relato do mantenedor (2026-08-11, draft "Digimon RPG - Neon Hounds"): a VTT
  // ficou `null` com `_vtt_source_hint: "Discord"`. O anúncio traz
  // "Plataforma: Discord" numa linha e cita a VTT em outra (prosa: "mapas rodam
  // no Owlbear Rodeo") — `platformsLabelValue` captura só a primeira linha, e a
  // VTT nunca chegava a ser comparada com o catálogo. Os casos que já
  // funcionavam ("Plataformas: Discord, owbear") têm as duas na MESMA linha,
  // que é por isso que o defeito não aparecia nos testes existentes.
  //
  // O fallback varre as linhas que FALAM de plataforma (verbo de uso + a
  // menção), não o corpo inteiro, e só com match exato — `fuzzyText` fica
  // `null` de propósito: fuzzy contra `fullText` é o falso positivo barrado
  // pelo Codex na PR #171 (token ≥4 chars da sinopse batendo 0.75 por acaso).
  //
  // O recorte por linha resolve o caso que o corpo inteiro erraria: "a party
  // enfrenta um owlbear na floresta" cita o alias exato como CRIATURA, e
  // `Owlbear Rodeo` é VTT. A informação que distingue os dois está no texto —
  // "usamos/rodamos/jogamos em X" versus narrativa — então é o parser que
  // precisa lê-la, não o revisor que precisa corrigir depois.
  // Sem label dedicado o primeiro ramo caía em `fullText` — é por aí que a
  // criatura da sinopse virava VTT. As duas fontes agora exigem contexto: label
  // "Plataforma(s)"/"Local do jogo", ou linha com sinal de uso de ferramenta.
  const vttFromLabel = platforms?.vtt?.length && platformsLabelValue
    ? findPlatformMatch(platformsLabelValue, platforms.vtt, platformsLabelValue)
    : null;
  // O trecho que originou o match precisa acompanhar o match: `_vtt_source_hint`
  // alimenta o learning token→entidade (achado de 2026-07-17), e gravar
  // "Discord" — o label — como hint de uma VTT casada no corpo ensinaria a
  // associação errada. Quando o contexto resolve, o hint é a linha do contexto.
  const vttContextLines = extractPlatformContextLines(body);
  const vttFromContext = !vttFromLabel && platforms?.vtt?.length
    ? findPlatformMatch(vttContextLines, platforms.vtt, null)
    : null;
  const vttMatch = vttFromLabel ?? vttFromContext;
  const vttSourceHint = vttFromLabel ? platformsLabelValue : (vttFromContext ? vttContextLines : platformsLabelValue);
  const communicationMatch = platforms?.communication?.length
    ? findPlatformMatch(platformsLabelValue ?? fullText, platforms.communication, platformsLabelValue)
    : null;
  // Achado do mantenedor (2026-07-17, IMPERATIVO): correção manual de
  // vtt_platform_id/communication_platform_id no draft nunca ensinava nada
  // ao sistema — só system_entity tinha hint bruto persistido pro learning
  // token→entidade aprender. platformsLabelValue é o texto isolado da linha
  // "Plataforma(s)"/"Local do jogo" (nunca fullText inteiro — evitaria ruído
  // no aprendizado); sem label dedicado, não há hint seguro, aprendizado
  // fica indisponível pra esse caso (mesma limitação que já existe pra
  // outros campos sem hint capturável).

  // Fase C: classificação indicativa (enum fixo, regex livre no corpo inteiro).
  const ageRating = extractAgeRating(fullText);
  const experienceLevel = extractExperienceLevel(fullText);

  const tableLevel = extractTableLevel(fullText);
  // Fase C: cenário/ambientação e estilos — sempre extraídos juntos (mesmo componente
  // de UI, SettingStylesField). Sem banco de referência — texto livre normalizado.
  const settingStylesLabelValue = extractLabelValue(body, ['estilo', 'indicado', 'tema', 'temas', 'tema(s)']);
  const settingStyles = settingStylesLabelValue ? splitFreeTextList(settingStylesLabelValue) : null;
  // Achado do mantenedor (2026-07-16): "Época: atual" no anúncio (Duskwood)
  // não caía em nenhum label conhecido — "época" é sinônimo real de
  // ambientação/cenário no template da comunidade (define quando/onde a
  // história se passa), faltava na lista.
  const settingName = extractLabelValue(body, ['ambientacao', 'ambientação', 'cenario', 'cenário', 'epoca', 'época']);
  const scenarioMatch = settingName && platforms?.scenarios?.length
    ? findPlatformMatch(settingName, platforms.scenarios)
    : null;
  const rawScenarioHint = settingName && !scenarioMatch ? settingName : null;
  // Achado Codex (PR #173, P2): raw_scenario_hint só preenche quando NÃO
  // casou — correção de cenário errado-mas-casado (parser achou entrada
  // errada do catálogo) nunca tinha hint pro learning aprender, porque
  // scenarioMatch existia e zerava rawScenarioHint. Hint separado, sempre
  // preenchido quando há texto de cenário (igual _vtt_source_hint/
  // _communication_source_hint), independente de ter casado ou não.
  const scenarioSourceHint = settingName;

  // Achado do mantenedor (2026-07-16): a regra antiga (só texto explícito tipo
  // "necessário ter PC" contava) deixava passar caso óbvio — anúncio com VTT
  // (Roll20/Foundry/etc) citava só "Ter um computador para usar o roll20" e o
  // parser não marcava requires_pc; Discord como plataforma de voz nunca
  // marcava requires_microphone mesmo sendo pré-requisito estrutural de VC.
  // VTT/plataforma detectados (vttMatch/communicationMatch, já resolvidos
  // acima) agora inferem o requisito por si só — texto explícito continua
  // tendo prioridade (positivo/negativo/ambíguo do texto nunca é sobrescrito).
  const technicalRequirements = extractTechnicalRequirements(fullText);
  const isDiscordCommunication = communicationMatch?.name?.toLowerCase() === 'discord';
  const requiresPc = technicalRequirements.pc.value ?? (vttMatch ? true : null);
  const requiresCamera = technicalRequirements.camera.value;
  const requiresMicrophone = technicalRequirements.microphone.value ?? (isDiscordCommunication ? true : null);

  // Fase C: sessão zero gratuita — menção explícita.
  const sessionZeroFree = /\bsess[aã]o\s+zero\s+gratuita\b|\bsess[aã]o\s+zero\s+gr[aá]tis\b/i.test(fullText) ? true : null;

  const missingFields: string[] = [];
  if (!systemId) {
    // Distingue "hint encontrado mas não reconhecido" de "sem pista alguma"
    missingFields.push(rawSystemHint ? 'system_name:unmatched_hint' : 'system_name');
  }
  if (!dayOfWeek) missingFields.push('day_of_week');
  if (!startTime) missingFields.push('start_time');
  if (slotsTotal == null && slotsOpen == null) missingFields.push('slots_total');
  if (!contactUrl && !contactDiscord) missingFields.push('contact_url');
  if (!description) missingFields.push('description');
  if (priceAmbiguous) missingFields.push('price_type:ambiguous');
  if (scheduleAmbiguous) missingFields.push('day_of_week:multiple_schedules');
  if (technicalRequirements.pc.ambiguous) missingFields.push('requires_pc:ambiguous');
  if (technicalRequirements.camera.ambiguous) missingFields.push('requires_camera:ambiguous');
  if (technicalRequirements.microphone.ambiguous) missingFields.push('requires_microphone:ambiguous');

  // T-G2: ambiguidades adicionais
  if (contactUrl && isSuspiciousUrl(contactUrl)) {
    missingFields.push('contact_url:suspicious');
  }
  // Achado CodeRabbit (PR #144): domínio desconhecido sem contexto de linha de
  // contato (não é "Contato:"/"Inscrição:", só a única URL solta no anúncio)
  // pode ser link não relacionado (site institucional, playlist, review) —
  // marca pra revisão em vez de aceitar como contact_url confiável.
  if (contactUrl && !contactUrlConfident) {
    missingFields.push('contact_url:unconfirmed');
  }

  const table: DiscordTableDraftTable = {
    // Último fallback usava `threadName` CRU, sem passar por `splitThreadName`
    // nem `normalizeTitle` — foi por aqui que o snowflake do mestre chegou ao
    // título no relato de 2026-08-11, mesmo com as duas guardas a montante.
    // `normalizeTitle` (e não só `dropSnowflakeTitle`) porque menção de canal
    // `<#id>` e timestamp `<t:...>` também são token cru sem nome legível:
    // `RAW_DISCORD_TOKEN_RE` cobre os três, o snowflake nu é a rede final.
    // `null` é melhor que um ID: o draft cai em revisão pedindo o nome real,
    // em vez de nascer com um número que ninguém reconhece como mesa.
    title: title || normalizeTitle(threadName) || null,
    system_name: systemName,
    system_id: systemId,
    raw_system_hint: rawSystemHint,
    _system_source_hint: systemHint,
    _system_candidates: systemCandidates.length > 0 ? systemCandidates : null,
    type: resolvedType,
    modality,
    price_type: priceType,
    price_value: priceValue,
    // Fase 6 (spec 096, T6.3/Falha 7): mensal e doações — doação é exclusiva
    // de mesa gratuita (mesmo contrato do validator), então mesa paga nunca
    // carrega accepts_donations, mesmo que o texto cite "doações" junto de um
    // valor avulso/mensal.
    price_value_monthly: monthlyPrice,
    accepts_donations: priceType !== 'paga' ? donation.accepts : false,
    suggested_donation_value: priceType !== 'paga' && donation.accepts ? donation.suggested : null,
    slots_total: slotsTotal,
    slots_open: slotsOpen,
    day_of_week: dayOfWeek,
    start_time: startTime,
    frequency: explicitFrequency ?? deriveFrequency(resolvedType, dayOfWeek),
    description,
    rules_notes: rulesNotes,
    contact_discord: contactDiscord,
    contact_discord_explicit: explicitContactDiscord !== null,
    contact_url: contactUrl,
    host_discord_id: hostDiscordId,
    raw_gm_name: hostName,
    scenario_id: scenarioMatch?.id ?? null,
    raw_scenario_hint: rawScenarioHint,
    _scenario_source_hint: scenarioSourceHint,
    vtt_platform_id: vttMatch?.id ?? null,
    _vtt_source_hint: vttSourceHint,
    communication_platform_id: communicationMatch?.id ?? null,
    _communication_source_hint: platformsLabelValue,
    age_rating: ageRating,
    setting_name: settingName,
    setting_styles: settingStyles,
    experience_level: experienceLevel,
    table_level: tableLevel,
    requires_pc: requiresPc,
    requires_camera: requiresCamera,
    requires_microphone: requiresMicrophone,
    session_zero_free: sessionZeroFree,
    cover_url: null,
    cover_url_source: cover?.url ?? null,
    cover_quality: cover?.quality ?? null,
    _slots_ambiguity: slotsAmbiguity,
    _price_ambiguity: priceAmbiguous,
    _schedule_ambiguity: scheduleAmbiguous,
    _homebrew_suspect: homebrew === 'review' ? true : null,
    _raw_evidence: rawEvidence,
    _notes: [
      ...(matchedSystem?.notes ?? []),
      ...(rawEvidence?.role_mentions?.map((mention) => `Role mencionada: ${mention}`) ?? []),
      ...attachmentNotes,
      ...(rawEvidence?.embeds?.map((embed) => `Embed: ${embed.title ?? embed.url ?? 'sem titulo'}`) ?? []),
      ...(priceAmbiguous ? ['Preço ambíguo: texto cita gratuidade e cobrança sem padrão de período promocional reconhecido — revisar manualmente.'] : []),
      ...(scheduleAmbiguous ? ['Múltiplos horários detectados: texto cita 2+ dias/horários diferentes — revisar manualmente qual usar.'] : []),
      ...(technicalRequirements.pc.ambiguous ? ['Requisito de PC contraditório — revisar manualmente.'] : []),
      ...(technicalRequirements.camera.ambiguous ? ['Requisito de câmera contraditório — revisar manualmente.'] : []),
      ...(technicalRequirements.microphone.ambiguous ? ['Requisito de microfone contraditório — revisar manualmente.'] : []),
      // Defesa: normaliza/trunca o snippet aqui, mesmo que o caller já corte.
      ...(() => {
        const snippet = replyContext?.replace(/\s+/g, ' ').trim().slice(0, 80);
        return snippet ? [`Em resposta a: ${snippet}`] : [];
      })(),
    ],
  };

  return {
    source: {
      guild_id: message.discord_guild_id,
      channel_id: message.discord_channel_id,
      message_id: message.discord_message_id,
      message_url: message.discord_message_url ?? '',
      author_id: message.discord_author_id ?? undefined,
      author_name: message.discord_author_name ?? undefined,
    },
    table,
    confidence: calcConfidence(table),
    confidence_tier: classifyConfidence(calcConfidence(table)),
    missing_fields: missingFields,
  };
}
