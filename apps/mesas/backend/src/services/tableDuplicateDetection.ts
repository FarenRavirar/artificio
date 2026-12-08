import { sql, type Kysely, type Transaction } from 'kysely';
import { db } from '../db/index.js';
import type { Database } from '../db/types.js';
import { mapSequentially } from '../utils/mapSequentially.js';
import { normalizeDraftPayload } from '../discord/syncHelpers.js';
import { separateTableSourceId } from '../discord/separateTableSourceId.js';

export type DuplicateSignals = {
  title_similarity: number;
  description_similarity: number;
  same_source_url: boolean;
  same_system: boolean;
  same_title_and_gm: boolean;
  // Mesmo mestre + descrição quase idêntica (corpo com tamanho mínimo), título reescrito.
  same_gm_description: boolean;
  // Mesmo mestre + título com erro de digitação (uma letra trocada/sobrando por palavra).
  same_gm_title_typo: boolean;
};

export type DuplicateComparable = {
  id: string;
  title: string;
  description: string;
  systemId: string | null;
  sourceUrl: string | null;
  // Chaves de GM (id:<uuid> ou name:<nome normalizado>). Compara por qualquer chave em comum.
  gmKeys?: string[];
};

export type ScoredDuplicatePair = {
  score: number;
  signals: DuplicateSignals;
};

function normalizeText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('pt-BR')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function trigrams(value: string): Set<string> {
  const normalized = `  ${normalizeText(value)} `;
  const result = new Set<string>();
  for (let index = 0; index <= normalized.length - 3; index += 1) {
    result.add(normalized.slice(index, index + 3));
  }
  return result;
}

export function textSimilarity(left: string, right: string): number {
  if (!normalizeText(left) || !normalizeText(right)) return 0;
  const a = trigrams(left);
  const b = trigrams(right);
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  return (2 * shared) / (a.size + b.size);
}

// Artigo inicial em português ("A Maldição" == "Maldição"). Só a/o/as/os, sem número:
// "Mesa 1" e "Mesa 2" continuam diferentes e nunca entram pela regra de título+GM.
export function titleKey(title: string): string {
  return normalizeText(title).replace(/^(a|o|as|os) /, '');
}

export function gmNameKey(name: string | null | undefined): string | null {
  const key = normalizeText(name ?? '');
  return key ? `name:${key}` : null;
}

// Marcador de série: número ou romano ("Mesa 2", "Parte II", "Parte I"), em qualquer posição do título normalizado.
const SERIES_NUMBER_RE = /^(\d+|i|ii|iii|iv|v|vi|vii|viii|ix|x)$/;
// Letra solta ("Turma A") só conta no FIM, nos dois títulos. "Dungeons e Dragons" tem "e" no meio: não é série.
const SERIES_LETTER_RE = /^[a-z]$/;

// Títulos iguais exceto pelos marcadores (e os marcadores diferem) = série. Aplica-se ao score base.
// titleKey nos dois lados antes de comparar: "A Maldição da Lua 1" e "Maldição da Lua 2" são série.
// Sem marcador, "Parte I" e "Parte II" ou "Turma A" e "Turma B" não seriam vistas como série.
export function isNumberedSeries(leftTitle: string, rightTitle: string): boolean {
  const a = titleKey(leftTitle).split(' ');
  const b = titleKey(rightTitle).split(' ');
  const lastA = a[a.length - 1] ?? '';
  const lastB = b[b.length - 1] ?? '';
  if (SERIES_LETTER_RE.test(lastA) && SERIES_LETTER_RE.test(lastB) && lastA !== lastB
    && a.slice(0, -1).join(' ') === b.slice(0, -1).join(' ')) return true;
  const isMarker = (token: string) => SERIES_NUMBER_RE.test(token);
  if (a.filter(isMarker).join(' ') === b.filter(isMarker).join(' ')) return false;
  return a.filter((t) => !isMarker(t)).join(' ') === b.filter((t) => !isMarker(t)).join(' ');
}

// Mesma chave de GM em comum (id:, name:) — o mesmo mestre, a mesma regra do scorer e da pré-seleção SQL.
function sharesGm(left: DuplicateComparable, right: DuplicateComparable): boolean {
  const rightGm = new Set(right.gmKeys ?? []);
  return (left.gmKeys ?? []).some((gm) => rightGm.has(gm));
}

function sameTitleAndGm(left: DuplicateComparable, right: DuplicateComparable): boolean {
  const key = titleKey(left.title);
  if (key.length < 3 || key !== titleKey(right.title)) return false;
  return sharesGm(left, right);
}

// Descrição de repost quase idêntica, do mesmo mestre. Corpo com 40+ caracteres: "Vagas: 4. Gratuita."
// sozinho é genérico e casa com qualquer mesa. Medido com o parser: a description traz o título na
// primeira linha ("SMOKE357 Aventura Teste\n<corpo>"); tira essa linha, senão o título diferente
// derruba a similaridade do corpo igual (0,79 com título, 1,0 sem).
const SAME_GM_DESCRIPTION_MIN_SIMILARITY = 0.9;
const SAME_GM_DESCRIPTION_MIN_LENGTH = 40;

function descriptionBody(item: DuplicateComparable): string {
  const [first = '', ...rest] = item.description.split('\n');
  return normalizeText(first) === normalizeText(item.title) ? rest.join('\n') : item.description;
}

function sameGmSimilarDescription(left: DuplicateComparable, right: DuplicateComparable): boolean {
  if (!sharesGm(left, right)) return false;
  const bodyLeft = descriptionBody(left);
  const bodyRight = descriptionBody(right);
  if (normalizeText(bodyLeft).length < SAME_GM_DESCRIPTION_MIN_LENGTH) return false;
  if (normalizeText(bodyRight).length < SAME_GM_DESCRIPTION_MIN_LENGTH) return false;
  return textSimilarity(bodyLeft, bodyRight) >= SAME_GM_DESCRIPTION_MIN_SIMILARITY;
}

// Duas palavras (só letras, 4+) a uma letra de distância: troca, inserção ou remoção.
// Palavra com dígito ou curta não entra: "Parte I"/"Parte II" e "Turma A"/"Turma B" são série.
function isSingleTypo(a: string, b: string): boolean {
  if (!/^[a-z]{4,}$/.test(a) || !/^[a-z]{4,}$/.test(b)) return false;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1);
  const [shorter, longer] = a.length < b.length ? [a, b] : [b, a];
  return longer.slice(i + 1) === shorter.slice(i);
}

// Mesmo mestre e título com erro de digitação: mesma quantidade de palavras, cada uma igual ou erro de
// uma letra, de 1 a 2 palavras diferentes. "SMOKE357 Aventura Teste" x "SMOKE357 Aventra Tste".
function sameGmTitleTypo(left: DuplicateComparable, right: DuplicateComparable): boolean {
  if (!sharesGm(left, right)) return false;
  const a = titleKey(left.title).split(' ');
  const b = titleKey(right.title).split(' ');
  if (a.length !== b.length) return false;
  let differing = 0;
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] === b[index]) continue;
    if (!isSingleTypo(a[index]!, b[index]!)) return false;
    differing += 1;
  }
  return differing >= 1 && differing <= 2;
}

// sourceUrlIsIdentity: as duas pontas são mesas (não rascunho). Mesma source_url entre mesas é identidade
// de link; em rascunho ela é o link de contato, compartilhado por série, então o teto de série sempre vale.
export function scoreTableDuplicate(
  left: DuplicateComparable,
  right: DuplicateComparable,
  options: { sourceUrlIsIdentity?: boolean } = {},
): ScoredDuplicatePair {
  const titleSimilarity = textSimilarity(left.title, right.title);
  const descriptionSimilarity = textSimilarity(left.description, right.description);
  const sameSourceUrl = Boolean(left.sourceUrl && right.sourceUrl && left.sourceUrl === right.sourceUrl);
  const sameSystem = Boolean(left.systemId && right.systemId && left.systemId === right.systemId);
  const sameTitleGm = sameTitleAndGm(left, right);
  const sameGmDescription = sameGmSimilarDescription(left, right);
  const sameGmTypo = sameGmTitleTypo(left, right);

  let score = titleSimilarity * 0.52 + descriptionSimilarity * 0.36;
  // Achado bot review PR #159: mesma source_url é sinal quase-definitivo
  // (mesmo formulário/link de inscrição); peso original (+0.30) não bastava
  // pra cruzar o limiar de 0.75 usado no scanner quando título/descrição
  // divergem. +0.75 fixo garante que URL idêntica sozinha já qualifica.
  if (sameSourceUrl) score = Math.max(score + 0.30, 0.75);
  // Mesmo título (após artigo) e mesmo GM qualificam mesmo com descrição vazia ou
  // reescrita: repost do mesmo anúncio. Piso, sem mexer nos pesos.
  if (sameTitleGm) score = Math.max(score, 0.75);
  // Mesmo mestre com descrição quase idêntica ou título com erro de digitação: piso 0.75 (aviso). A série
  // cai no teto abaixo, então estes pisos nunca a levam ao limiar.
  if (sameGmDescription || sameGmTypo) score = Math.max(score, 0.75);
  if (sameSystem) score += 0.08;
  // Série numerada (Mesa 1 / Mesa 2; Parte I / Parte II; Turma A / Turma B) é sessão distinta, não duplicata:
  // nenhum sinal a leva ao limiar. Exceção: mesma source_url entre duas mesas (medido em prod: séries têm source_url NULL).
  const keepsSourceUrlIdentity = Boolean(options.sourceUrlIsIdentity && sameSourceUrl);
  if (!keepsSourceUrlIdentity && isNumberedSeries(left.title, right.title)) score = Math.min(score, 0.74);

  return {
    score: Math.min(1, Math.max(0, score)),
    signals: {
      title_similarity: titleSimilarity,
      description_similarity: descriptionSimilarity,
      same_source_url: sameSourceUrl,
      same_system: sameSystem,
      same_title_and_gm: sameTitleGm,
      same_gm_description: sameGmDescription,
      same_gm_title_typo: sameGmTypo,
    },
  };
}

function readString(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

type ActiveTableRow = {
  id: string;
  title: string;
  description: string | null;
  system_id: string | null;
  source_url: string | null;
  source_id?: string | null;
  gm_id: string | null;
  actual_gm_name: string | null;
  master_display_name: string | null;
  publisher_role: string | null;
  archived: boolean;
};

// Mesa nova criada por "Não é duplicata" e a original da mesma mensagem (separateTableSourceId): par já
// decidido pelo admin. Vale com a original arquivada ou desarquivada; o scan não o reabre como pendente.
function isSeparateOfOriginal(left: ActiveTableRow, right: ActiveTableRow): boolean {
  const isSeparate = (original: ActiveTableRow, separate: ActiveTableRow) =>
    original.source_id != null && separate.source_id === separateTableSourceId(original.source_id);
  return isSeparate(left, right) || isSeparate(right, left);
}

// Divulgador (publisher_role='announcer') publica pelo painel com gm_id e nome de perfil dele: essas
// chaves não identificam o mestre. Só actual_gm_name (o mestre explícito, obrigatório para announcer,
// CHECK tables_announcer_requires_name) entra. Mesma fonte que o sync usa (getGmName).
function tableGmKeys(table: Pick<ActiveTableRow, 'gm_id' | 'actual_gm_name' | 'master_display_name' | 'publisher_role'>): string[] {
  if (table.publisher_role === 'announcer') {
    return [gmNameKey(table.actual_gm_name)].filter((key): key is string => key !== null);
  }
  return [table.gm_id ? `id:${table.gm_id}` : null, gmNameKey(table.actual_gm_name), gmNameKey(table.master_display_name)]
    .filter((key): key is string => key !== null);
}

function toComparable(table: ActiveTableRow): DuplicateComparable {
  return {
    id: table.id,
    title: table.title,
    description: table.description ?? '',
    systemId: table.system_id,
    sourceUrl: table.source_url,
    gmKeys: tableGmKeys(table),
  };
}

// Achado bot review PR #159: pré-seleção via pg_trgm (extension já habilitada,
// migration_17_setting_and_styles.sql) evita trazer todas as mesas ativas pro
// Node e escorar full-scan O(N²) em memória — Postgres filtra pares prováveis
// (título com trigram similarity, mesma source_url ou mesmo mestre) antes de
// scoreTableDuplicate rodar. Score final/sinais continuam calculados no Node,
// preservando o limiar de 0.75 e a ordenação canônica de id já existentes.
async function preselectActiveTablePairs(trx: Transaction<Database>): Promise<Array<{ left: ActiveTableRow; right: ActiveTableRow }>> {
  const rows = await sql<{
    left_id: string; left_title: string; left_description: string | null; left_system_id: string | null; left_source_url: string | null; left_source_id: string | null;
    left_gm_id: string | null; left_actual_gm_name: string | null; left_master_display_name: string | null; left_publisher_role: string | null; left_archived: boolean;
    right_id: string; right_title: string; right_description: string | null; right_system_id: string | null; right_source_url: string | null; right_source_id: string | null;
    right_gm_id: string | null; right_actual_gm_name: string | null; right_master_display_name: string | null; right_publisher_role: string | null; right_archived: boolean;
  }>`
    WITH norm_names AS (
      -- Título e nomes de GM normalizados uma vez por linha (não por par). Mesma chave do scorer (normalizeText):
      -- NFD sem marcas combinantes, minúsculas, e não-alfanumérico vira espaço. translate() com lista fixa deixava "Å", "ñ" etc.
      SELECT t.*,
        regexp_replace(normalize(lower(t.title), NFD), '[\\u0300-\\u036f]', '', 'g') AS norm,
        btrim(regexp_replace(regexp_replace(normalize(lower(t.actual_gm_name), NFD), '[\\u0300-\\u036f]', '', 'g'), '[^a-z0-9]+', ' ', 'g')) AS gm_actual_norm,
        btrim(regexp_replace(regexp_replace(normalize(lower(t.master_display_name), NFD), '[\\u0300-\\u036f]', '', 'g'), '[^a-z0-9]+', ' ', 'g')) AS gm_master_norm
      FROM tables t
      -- 'draft' = mesa sincronizada ainda não publicada (default do sync); 'full' = publicada lotada, ainda visível.
      -- Arquivada entra com qualquer status (arquivar não muda status; medido em prod: 1 arquivada 'cancelled').
      WHERE t.status IN ('draft', 'active', 'full') OR t.archived_at IS NOT NULL
    ),
    normalized AS (
      -- Lista de chaves de GM igual à do scorer (tableGmKeys): announcer só conta pelo mestre explícito (actual_gm_name),
      -- porque gm_id e master_display_name dele são o perfil de quem publica. Com chave em comum, o par entra
      -- mesmo com título e descrição muito diferentes: o scorer decide (repost com título reescrito).
      SELECT n.*, ARRAY_REMOVE(ARRAY[
        CASE WHEN n.publisher_role IS DISTINCT FROM 'announcer' AND n.gm_id IS NOT NULL THEN 'id:' || n.gm_id::text END,
        CASE WHEN n.gm_actual_norm <> '' THEN 'name:' || n.gm_actual_norm END,
        CASE WHEN n.publisher_role IS DISTINCT FROM 'announcer' AND n.gm_master_norm <> '' THEN 'name:' || n.gm_master_norm END
      ], NULL) AS gm_keys
      FROM norm_names n
    )
    SELECT
      a.id AS left_id, a.title AS left_title, a.description AS left_description, a.system_id AS left_system_id, a.source_url AS left_source_url, a.source_id AS left_source_id,
      a.gm_id AS left_gm_id, a.actual_gm_name AS left_actual_gm_name, a.master_display_name AS left_master_display_name, a.publisher_role AS left_publisher_role, a.archived_at IS NOT NULL AS left_archived,
      b.id AS right_id, b.title AS right_title, b.description AS right_description, b.system_id AS right_system_id, b.source_url AS right_source_url, b.source_id AS right_source_id,
      b.gm_id AS right_gm_id, b.actual_gm_name AS right_actual_gm_name, b.master_display_name AS right_master_display_name, b.publisher_role AS right_publisher_role, b.archived_at IS NOT NULL AS right_archived
    FROM normalized a
    JOIN normalized b ON a.id < b.id
    WHERE NOT (a.archived_at IS NOT NULL AND b.archived_at IS NOT NULL)
      -- Sem similaridade de descrição: com título < 0.3, score base máx. = 0.52*0.3 + 0.36 + 0.08 < 0.75.
      -- Pisos do scorer que não dependem de título parecido entram por chave de GM em comum (a.gm_keys && b.gm_keys):
      -- sameTitleGm com título < 0.3, descrição quase idêntica e erro de digitação de mesmo mestre.
      -- Medido em prod: filtro por descrição levava ~6,8 s; sem ele ~0,15 s, mesmo conjunto de candidatos.
      -- norm: sem acento, como o scorer (normalizeText); unaccent exigiria migration.
      AND (
        similarity(a.norm, b.norm) >= 0.3
        OR (a.source_url IS NOT NULL AND a.source_url <> '' AND a.source_url = b.source_url)
        OR a.gm_keys && b.gm_keys
      )
  `.execute(trx);

  return rows.rows.map((row) => ({
    left: {
      id: row.left_id, title: row.left_title, description: row.left_description, system_id: row.left_system_id, source_url: row.left_source_url, source_id: row.left_source_id,
      gm_id: row.left_gm_id, actual_gm_name: row.left_actual_gm_name, master_display_name: row.left_master_display_name, publisher_role: row.left_publisher_role, archived: row.left_archived,
    },
    right: {
      id: row.right_id, title: row.right_title, description: row.right_description, system_id: row.right_system_id, source_url: row.right_source_url, source_id: row.right_source_id,
      gm_id: row.right_gm_id, actual_gm_name: row.right_actual_gm_name, master_display_name: row.right_master_display_name, publisher_role: row.right_publisher_role, archived: row.right_archived,
    },
  }));
}

type TableCandidateInsert = {
  table_id: string;
  candidate_table_id: string;
  score: number;
  signals_json: DuplicateSignals;
};

type DraftCandidateInsert = {
  table_id: string;
  candidate_parse_case_id: string;
  score: number;
  signals_json: DuplicateSignals;
};

// SonarCloud PR #159: builders isolam cada fluxo de comparação. Scanner fica
// responsável só por orquestração/persistência, mantendo threshold e sinais.
export function buildTableCandidates(
  pairs: Array<{ left: ActiveTableRow; right: ActiveTableRow }>,
): TableCandidateInsert[] {
  const candidates: TableCandidateInsert[] = [];

  for (const { left, right } of pairs) {
    if (left.archived && right.archived) continue;
    if (isSeparateOfOriginal(left, right)) continue;
    const scored = scoreTableDuplicate(toComparable(left), toComparable(right), { sourceUrlIsIdentity: true });
    if (scored.score >= 0.75) {
      const [tableId, candidateTableId] = left.id < right.id ? [left.id, right.id] : [right.id, left.id];
      candidates.push({ table_id: tableId, candidate_table_id: candidateTableId, score: scored.score, signals_json: scored.signals });
    }
  }

  return candidates;
}

// Rascunho x rascunho vai para discord_duplicate_candidates (buildDraftPairCandidates), não para
// table_duplicate_candidates, que só tem slot para mesa ou parse_case de rascunho.
type DraftRow = {
  parse_case_id: string;
  draft_id: string | null;
  normalized_payload: unknown;
  parsed_payload: unknown;
  // Mensagem de origem: id interno (discord_import_messages.id / import_message_id), que é o table.source_id
  // da mesa sincronizada dela. No Discord a FK do rascunho é discord_message_id, com esse mesmo id interno
  // (syncDiscordDraftToTable: messageFk). Medido em prod: 174 rascunhos sincronizados batem com table.source_id.
  discord_message_id?: string | null;
  import_message_id?: string | null;
};

// Comparável de um rascunho; null se não tiver título (nada a comparar).
function draftComparable(draftRow: DraftRow): DuplicateComparable | null {
  const payload = normalizeDraftPayload(draftRow.normalized_payload ?? draftRow.parsed_payload);
  const tablePayload = payload.table;
  if (!tablePayload || typeof tablePayload !== 'object' || Array.isArray(tablePayload)) return null;
  const draftTable = tablePayload as Record<string, unknown>;
  const title = readString(draftTable, 'title');
  if (!title) return null;
  // Mesma fonte de nome de GM que o sync usa (syncHelpers getGmName: raw_gm_name ?? author_name).
  // Uma chave só: divulgador com mestres diferentes não pode casar pelo autor.
  const rawSource = (payload as Record<string, unknown>).source;
  const authorName = rawSource && typeof rawSource === 'object' ? readString(rawSource as Record<string, unknown>, 'author_name') : null;
  const gmKey = gmNameKey(readString(draftTable, 'raw_gm_name') ?? authorName);
  return {
    id: draftRow.draft_id ?? draftRow.parse_case_id,
    title,
    description: readString(draftTable, 'description') ?? '',
    systemId: readString(draftTable, 'system_id'),
    sourceUrl: readString(draftTable, 'contact_url') ?? readString(draftTable, 'source_url'),
    gmKeys: gmKey ? [gmKey] : [],
  };
}

// Mesa x rascunho decidido, por draft (não por parse_case): reparse grava case novo do mesmo rascunho.
export function tableDraftKey(tableId: string, draftId: string): string {
  return `${tableId}|${draftId}`;
}

export async function loadDecidedTableDraftKeys(conn: Kysely<Database> | Transaction<Database> = db): Promise<Set<string>> {
  const rows = await conn
    .selectFrom('table_duplicate_candidates as tdc')
    .innerJoin('discord_parse_cases as pc', 'pc.id', 'tdc.candidate_parse_case_id')
    .select(['tdc.table_id', 'pc.draft_id'])
    .where('tdc.status', '!=', 'candidate')
    .where('pc.draft_id', 'is not', null)
    .execute();
  return new Set(rows.map((row) => tableDraftKey(row.table_id, row.draft_id as string)));
}

// Mesa criada a partir da mesma mensagem do rascunho: a sincronizada (source_id = id da mensagem) ou a separada
// ("Não é duplicata", source_id derivado do mesmo id). Outra mensagem nunca casa aqui.
function isOwnMessageTable(draftRow: DraftRow, tableSourceId: string): boolean {
  for (const messageId of [draftRow.discord_message_id, draftRow.import_message_id]) {
    if (!messageId) continue;
    if (tableSourceId === messageId || tableSourceId === separateTableSourceId(messageId)) return true;
  }
  return false;
}

// decidedKeys: pares mesa x rascunho que o admin já decidiu (tableDraftKey). Não voltam como pendentes.
export function buildDraftCandidates(
  draftRows: DraftRow[],
  activeTables: ActiveTableRow[],
  decidedKeys: ReadonlySet<string> = new Set(),
): DraftCandidateInsert[] {
  const candidates: DraftCandidateInsert[] = [];

  for (const draftRow of draftRows) {
    const comparable = draftComparable(draftRow);
    if (!comparable) continue;

    for (const table of activeTables) {
      if (draftRow.draft_id && decidedKeys.has(tableDraftKey(table.id, draftRow.draft_id))) continue;
      // Mesa da mesma mensagem é o próprio rascunho re-importado (sync acha por source_id e atualiza, não duplica).
      // Com 'draft' no conjunto, a mesa sincronizada ainda não publicada casaria consigo mesma. A separada
      // ("Não é duplicata") também é da mesma mensagem: o par já foi decidido, como em isSeparateOfOriginal.
      if (table.source_id && isOwnMessageTable(draftRow, table.source_id)) continue;
      const scored = scoreTableDuplicate(comparable, toComparable(table));
      if (scored.score >= 0.75) {
        candidates.push({
          table_id: table.id,
          candidate_parse_case_id: draftRow.parse_case_id,
          score: scored.score,
          signals_json: scored.signals,
        });
      }
    }
  }

  return candidates;
}

// Rascunho x rascunho (pendentes) vai para discord_duplicate_candidates, que aceita par de
// parse_case sem migration. Gravado nos dois sentidos para o painel de cada rascunho listar o outro.
type DraftPairInsert = {
  parse_case_id: string;
  candidate_case_id: string;
  score: number;
  signals_json: DuplicateSignals & { source: 'draft_scan' };
};

// Par de rascunhos sem ordem: a decisão do admin vale nos dois sentidos e sobrevive a parse_case novo.
export function draftPairKey(draftIdA: string, draftIdB: string): string {
  return draftIdA < draftIdB ? `${draftIdA}|${draftIdB}` : `${draftIdB}|${draftIdA}`;
}

// Pares de rascunho com decisão humana (status <> 'candidate'), em qualquer sentido e de qualquer
// parse_case do mesmo rascunho. Chave por draft: sobrevive a reparse, que cria parse_case novo.
export async function loadDecidedDraftPairKeys(conn: Kysely<Database> | Transaction<Database> = db): Promise<Set<string>> {
  const rows = await conn
    .selectFrom('discord_duplicate_candidates as dc')
    .innerJoin('discord_parse_cases as pa', 'pa.id', 'dc.parse_case_id')
    .innerJoin('discord_parse_cases as pb', 'pb.id', 'dc.candidate_case_id')
    .select(['pa.draft_id as a', 'pb.draft_id as b'])
    .where('dc.status', '!=', 'candidate')
    .execute();
  return new Set(rows.flatMap((row) => (row.a && row.b ? [draftPairKey(row.a, row.b)] : [])));
}

// decidedKeys: pares de rascunho que o admin já decidiu (draftPairKey). Não voltam como candidato.
export function buildDraftPairCandidates(draftRows: DraftRow[], decidedKeys: ReadonlySet<string> = new Set()): DraftPairInsert[] {
  const comparables = draftRows
    .map((row) => ({ caseId: row.parse_case_id, draftId: row.draft_id, comparable: draftComparable(row) }))
    .filter((item): item is { caseId: string; draftId: string | null; comparable: DuplicateComparable } => item.comparable !== null);
  const out: DraftPairInsert[] = [];
  for (let i = 0; i < comparables.length; i++) {
    for (let j = i + 1; j < comparables.length; j++) {
      const a = comparables[i]!;
      const b = comparables[j]!;
      if (a.draftId && b.draftId && decidedKeys.has(draftPairKey(a.draftId, b.draftId))) continue;
      const scored = scoreTableDuplicate(a.comparable, b.comparable);
      if (scored.score < 0.75) continue;
      const signals = { ...scored.signals, source: 'draft_scan' as const };
      out.push(
        { parse_case_id: a.caseId, candidate_case_id: b.caseId, score: scored.score, signals_json: signals },
        { parse_case_id: b.caseId, candidate_case_id: a.caseId, score: scored.score, signals_json: signals },
      );
    }
  }
  return out;
}

// Postgres recusa statement com mais de 65535 parâmetros; lote fixo mantém um INSERT de scan grande
// abaixo desse teto (5 colunas x 1000 linhas = 5000). Lotes rodam em sequência, na mesma transação.
export const INSERT_BATCH_SIZE = 1000;

export function chunkRows<T>(rows: T[], size = INSERT_BATCH_SIZE): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < rows.length; index += size) chunks.push(rows.slice(index, index + size));
  return chunks;
}

// Uma única execução por vez: o advisory lock serializa scans concorrentes (import, sync, botão).
// Leituras acontecem dentro da transação, depois do lock, então o último scan sempre vê o estado
// atual e um scan antigo que termina depois não reinsere um conjunto velho.
export const TABLE_DUPLICATE_SCAN_LOCK_KEY = 'table_duplicate_scan';

// Rascunho na fila = status que o scan e a lista tratam como pendente. Definição única: lista, PATCH,
// badge e scan consultam esta constante. Rascunho que sai (rejeitado, sincronizado, descartado) tira
// os candidatos dele da fila; restaurado antes do scan, eles voltam.
export const DRAFT_QUEUE_STATUSES = ['draft', 'ready', 'needs_review'] as const;

// Linha de candidato cujo rascunho (via parse_case) está na fila. Referencia table_duplicate_candidates
// sem alias: usar só em statement que a tem como tabela principal (DELETE do scan).
export const TABLE_CANDIDATE_DRAFT_IN_QUEUE = sql<boolean>`exists (
  select 1 from discord_parse_cases as queue_pc
  join discord_import_table_drafts as queue_draft on queue_draft.id = queue_pc.draft_id
  where queue_pc.id = table_duplicate_candidates.candidate_parse_case_id
    and queue_draft.status in (${sql.join(DRAFT_QUEUE_STATUSES)}))`;

// Par de rascunhos com os dois lados na fila. Referencia discord_duplicate_candidates sem alias.
const DISCORD_PAIR_BOTH_IN_QUEUE = sql<boolean>`exists (
  select 1 from discord_parse_cases as qa join discord_import_table_drafts as qa_draft on qa_draft.id = qa.draft_id
  where qa.id = discord_duplicate_candidates.parse_case_id and qa_draft.status in (${sql.join(DRAFT_QUEUE_STATUSES)}))
  and exists (
  select 1 from discord_parse_cases as qb join discord_import_table_drafts as qb_draft on qb_draft.id = qb.draft_id
  where qb.id = discord_duplicate_candidates.candidate_case_id and qb_draft.status in (${sql.join(DRAFT_QUEUE_STATUSES)}))`;

// Evidência do parser (hash exato) numa linha que o scan também gerou. Marca própria, separada de source:
// source='draft_scan' diz quem participa; parser_exact diz quem tem a evidência. Sem migration (JSONB).
const PARSER_EXACT_EVIDENCE = sql<boolean>`coalesce(discord_duplicate_candidates.signals_json->>'parser_exact', '') = 'true'`;

export async function scanTableDuplicateCandidates(): Promise<{ tablePairs: number; draftPairs: number }> {
  return db.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${TABLE_DUPLICATE_SCAN_LOCK_KEY}, 0))`.execute(trx);

    const pairs = await preselectActiveTablePairs(trx);
    const tableCandidates = buildTableCandidates(pairs);

    // Arquivadas entram como alvo contra rascunho (reimportação de mesa já auto-arquivada). 'draft' também:
    // mesa sincronizada e ainda não publicada é alvo de rascunho novo (smoke no beta: repostagem escapava).
    const activeTableRows = await trx
      .selectFrom('tables')
      .select(['id', 'title', 'description', 'system_id', 'source_url', 'source_id', 'gm_id', 'actual_gm_name', 'master_display_name', 'publisher_role', 'archived_at'])
      .where((eb) => eb.or([eb('status', 'in', ['draft', 'active', 'full']), eb('archived_at', 'is not', null)]))
      .execute();
    const activeTables: ActiveTableRow[] = activeTableRows.map((row) => ({ ...row, archived: row.archived_at !== null }));

    const draftRows = await trx
      .selectFrom('discord_parse_cases as parse_case')
      .innerJoin('discord_import_table_drafts as draft', 'draft.id', 'parse_case.draft_id')
      .select(['parse_case.id as parse_case_id', 'parse_case.draft_id', 'draft.normalized_payload', 'draft.parsed_payload', 'draft.discord_message_id', 'draft.import_message_id'])
      .where('draft.status', 'in', DRAFT_QUEUE_STATUSES)
      .distinctOn('parse_case.draft_id')
      .orderBy('parse_case.draft_id')
      .orderBy('parse_case.created_at', 'desc')
      .execute();

    const decidedKeys = await loadDecidedDraftPairKeys(trx);
    const decidedTableDraftKeys = await loadDecidedTableDraftKeys(trx);

    const draftCandidates = buildDraftCandidates(draftRows, activeTables, decidedTableDraftKeys);
    const draftPairs = buildDraftPairCandidates(draftRows, decidedKeys);

    // Id preservado: o upsert só atualiza linha status='candidate' (decisão nunca é tocada) e o DELETE
    // remove só o que saiu do conjunto. Assim um PATCH do admin não cai em 409 por troca de id a cada scan.
    // Lotes sequenciais: o INSERT de cada lote é um statement próprio dentro da mesma transação.
    const tableBatchRows = await mapSequentially(chunkRows(tableCandidates), (batch) => trx.insertInto('table_duplicate_candidates').values(batch)
      .onConflict((oc) => oc.columns(['table_id', 'candidate_table_id']).where('candidate_table_id', 'is not', null)
        .doUpdateSet((eb) => ({ score: eb.ref('excluded.score'), signals_json: eb.ref('excluded.signals_json'), updated_at: new Date() }))
        .where('table_duplicate_candidates.status', '=', 'candidate'))
      .returning('id').execute());
    const draftBatchRows = await mapSequentially(chunkRows(draftCandidates), (batch) => trx.insertInto('table_duplicate_candidates').values(batch)
      .onConflict((oc) => oc.columns(['table_id', 'candidate_parse_case_id']).where('candidate_parse_case_id', 'is not', null)
        .doUpdateSet((eb) => ({ score: eb.ref('excluded.score'), signals_json: eb.ref('excluded.signals_json'), updated_at: new Date() }))
        // Linha de reimportação de mesa arquivada (kind) tem dono próprio: o scan não a reescreve nem apaga.
        .where(sql<boolean>`table_duplicate_candidates.status = 'candidate' and coalesce(table_duplicate_candidates.signals_json->>'kind', '') <> 'reimport_archived'`))
      .returning('id').execute());
    const keptTableIds: string[] = [...tableBatchRows, ...draftBatchRows].flat().map((row) => row.id);
    // Reimportação de arquivada (kind) só sai com o rascunho: enquanto ele está na fila, o scan não a apaga
    // (o scan não a regenera). Rascunho que saiu da fila tem a linha removida aqui, como qualquer candidato velho.
    let staleTableRows = trx.deleteFrom('table_duplicate_candidates')
      .where('status', '=', 'candidate')
      .where(sql<boolean>`not (coalesce(signals_json->>'kind', '') = 'reimport_archived' and ${TABLE_CANDIDATE_DRAFT_IN_QUEUE})`);
    // Um parâmetro array em vez de `in (...)`: sem teto de parâmetros por lista.
    if (keptTableIds.length > 0) staleTableRows = staleTableRows.where(sql<boolean>`id <> all(${keptTableIds}::uuid[])`);
    await staleTableRows.execute();

    // Só mexe no que este scan gerou (source=draft_scan). Linha com evidência de hash exato do parser
    // (parser_exact) não é sobrescrita; some só quando um dos rascunhos sai da fila.
    const pairBatchRows = await mapSequentially(chunkRows(draftPairs), (batch) => trx.insertInto('discord_duplicate_candidates').values(batch)
      .onConflict((oc) => oc.columns(['parse_case_id', 'candidate_case_id'])
        .doUpdateSet((eb) => ({ score: eb.ref('excluded.score'), signals_json: eb.ref('excluded.signals_json'), updated_at: new Date() }))
        .where(sql<boolean>`discord_duplicate_candidates.status = 'candidate' and discord_duplicate_candidates.signals_json->>'source' = 'draft_scan' and not ${PARSER_EXACT_EVIDENCE}`))
      .returning('id').execute());
    const keptPairIds: string[] = pairBatchRows.flat().map((row) => row.id);
    let stalePairRows = trx.deleteFrom('discord_duplicate_candidates')
      .where('status', '=', 'candidate')
      .where(sql<boolean>`signals_json->>'source' = 'draft_scan' and not (${PARSER_EXACT_EVIDENCE} and ${DISCORD_PAIR_BOTH_IN_QUEUE})`);
    if (keptPairIds.length > 0) stalePairRows = stalePairRows.where(sql<boolean>`id <> all(${keptPairIds}::uuid[])`);
    await stalePairRows.execute();

    return { tablePairs: tableCandidates.length, draftPairs: draftCandidates.length };
  });
}
