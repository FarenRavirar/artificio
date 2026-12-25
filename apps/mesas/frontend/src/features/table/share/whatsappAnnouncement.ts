import type { TableDetail, TableSchedule, ScheduleDefinitionStatus } from '../../../types/tables';
import { authGet } from '../../../services/apiClient';
import { formatPriceBR, packageSavingsPercent, priceFrequencyLabel, toPriceNumber } from '../../../utils/formatPrice';

export type WhatsAppAnnouncementOptions = {
  publicOrigin?: string;
};

/**
 * Normaliza payload externo (API) para TableDetail antes de usar em spread/.length.
 * Achado CodeRabbit (PR #138, 2026-07-08): cast direto `as TableDetail` não garante
 * shape de array em campos como schedules/content_warnings/safety_tools.
 */
/**
 * Mesa elegível pra anúncio WhatsApp: publicada e não arquivada.
 * Extraído pra evitar divergir entre TableActionPanel (owner/público) e
 * CopyAnnouncementButton (achado CodeRabbit, PR #138, 2026-07-08).
 */
export function isTableAnnounceable(table: Pick<TableDetail, 'status' | 'archived_at'> | null | undefined): boolean {
  return !!table && table.status === 'active' && !table.archived_at;
}

export function normalizeTableDetailPayload(payload: unknown): TableDetail | null {
  if (!payload || typeof payload !== 'object') return null;

  const raw = payload as Record<string, unknown>;
  if (typeof raw.slug !== 'string' || typeof raw.title !== 'string') return null;

  return {
    ...raw,
    schedules: Array.isArray(raw.schedules) ? (raw.schedules as TableSchedule[]) : undefined,
    content_warnings: Array.isArray(raw.content_warnings) ? (raw.content_warnings as string[]) : [],
    safety_tools: Array.isArray(raw.safety_tools) ? (raw.safety_tools as string[]) : [],
    setting_styles: Array.isArray(raw.setting_styles) ? (raw.setting_styles as string[]) : null,
  } as TableDetail;
}

/**
 * Busca detalhe de mesa por slug e normaliza pra TableDetail. Compartilhado
 * entre TableCardDashboard.loadAnnouncementTable e
 * ConteudoSection.handleCopyAnnouncement (achado CodeRabbit, PR #138,
 * 2026-07-08 — fetch+extração+normalização duplicados nos dois pontos).
 */
export async function fetchTableDetailBySlug(slug: string): Promise<TableDetail> {
  const response = await authGet(`/api/v1/tables/${encodeURIComponent(slug)}`);
  if (!response.ok) {
    throw new Error('Erro ao carregar mesa');
  }

  const payload: unknown = await response.json();
  const data = payload && typeof payload === 'object' && 'data' in payload
    ? (payload as { data?: unknown }).data
    : null;

  const detail = normalizeTableDetailPayload(data);
  if (!detail) {
    throw new Error('Mesa inválida');
  }

  return detail;
}

const COMMUNITY_LINK = 'https://chat.whatsapp.com/CZZJy5XOYhxAC8pXXOJM7m';
const GUIDE_LINK = 'https://artificiorpg.com/blog/como-anunciar-mesa-de-rpg/';

/**
 * Remove qualquer caractere `<`/`>` residual até fixpoint — corta a raiz de
 * sanitização multi-char incompleta (achado CodeQL, PR #139, 2026-07-08):
 * regex ampla deixava tag nao-fechada tipo `<script` intacta.
 */
function stripAngleBrackets(value: string): string {
  let result = '';
  let insideTag = false;

  for (const char of value) {
    if (char === '<') {
      insideTag = true;
      continue;
    }

    if (insideTag) {
      insideTag = char !== '>';
      continue;
    }

    result += char;
  }

  return result;
}

function convertMarkdownLinks(value: string): string {
  let result = '';
  let cursor = 0;

  while (cursor < value.length) {
    const labelStart = value.indexOf('[', cursor);
    if (labelStart === -1) {
      result += value.slice(cursor);
      break;
    }

    const labelEnd = value.indexOf('](', labelStart + 1);
    if (labelEnd === -1) {
      result += value.slice(cursor);
      break;
    }

    const urlStart = labelEnd + 2;
    const urlEnd = value.indexOf(')', urlStart);
    const url = urlEnd === -1 ? '' : value.slice(urlStart, urlEnd);
    if (!url.startsWith('http://') && !url.startsWith('https://')) {
      result += value.slice(cursor, urlStart);
      cursor = urlStart;
      continue;
    }

    result += value.slice(cursor, labelStart);
    result += `${value.slice(labelStart + 1, labelEnd)}: ${url}`;
    cursor = urlEnd + 1;
  }

  return result;
}

function collapseBlankLines(value: string): string {
  const lines = value.split('\n');
  const collapsed: string[] = [];
  let blankCount = 0;

  for (const line of lines) {
    if (line === '') {
      blankCount += 1;
      if (blankCount <= 2) collapsed.push(line);
      continue;
    }

    blankCount = 0;
    collapsed.push(line);
  }

  return collapsed.join('\n');
}

function cleanText(value: unknown): string {
  if (typeof value !== 'string') return '';

  const withoutHtml = stripAngleBrackets(
    value
      .replaceAll(/<br ?\/?>/gi, '\n')
      .replaceAll(/<\/p>/gi, '\n\n'),
  );

  return collapseBlankLines(convertMarkdownLinks(withoutHtml)
    .replaceAll(/`{1,3}/g, '')
    .replaceAll(/^ {0,3}#{1,6} /gm, '')
    .replaceAll(/^ {0,3}> ?/gm, '')
    .replaceAll(/^ *[-*+] /gm, '')
    .replaceAll('\r\n', '\n')
    .replaceAll(/[ \t]+/g, ' '))
    .trim();
}

function joinNonEmpty(values: Array<string | null | undefined>, separator = ' · '): string {
  return values.map(cleanText).filter(Boolean).join(separator);
}

function formatType(value: string | null | undefined): string {
  const labels: Record<string, string> = {
    campanha: 'Campanha',
    'one-shot': 'One-shot',
    'oneshot-serie': 'Série de one-shots',
    aberta: 'Mesa aberta',
  };

  return value ? (labels[value] ?? cleanText(value)) : '';
}

function formatPriceType(value: TableDetail['price_type'] | null | undefined): string {
  if (value === 'gratuita') return 'Gratuita';
  if (value === 'paga') return 'Comissionada';
  return '';
}

function formatAgeRating(value: TableDetail['age_rating']): string {
  if (value === 'livre') return 'Livre';
  return value ?? '';
}

function formatModality(table: TableDetail): string {
  if (table.modality === 'online') return 'Online';

  const location = joinNonEmpty([table.city, table.state], '/');
  if (table.modality === 'presencial') return joinNonEmpty(['Presencial', location]);
  if (table.modality === 'hibrida') return joinNonEmpty(['Híbrida', location]);
  return '';
}

function formatScheduleTime(schedule: TableSchedule): string {
  const start = schedule.start_time?.slice(0, 5) ?? '';
  const end = schedule.end_time?.slice(0, 5) ?? '';
  if (start && end) return `${start}-${end}`;
  return start || end;
}

/**
 * Rotulo de UM eixo da agenda (dia ou horario) quando a mesa nao tem linhas em
 * `table_schedules`. Os eixos sao independentes: da pra ter dia 'to_define'
 * com horario 'defined' e vice-versa (`editorMapping.deriveSchedule`).
 *
 * Status ausente devolve '' — nao ha o que afirmar sobre o eixo, e inventar
 * rotulo seria pior que a linha curta.
 */
function axisLabel(
  status: ScheduleDefinitionStatus | undefined,
  hint: string,
  rotuloIndefinido: string,
): string {
  if (status === 'to_define') return rotuloIndefinido;
  if (status === 'defined') return hint;
  return '';
}

function formatSchedules(table: TableDetail): string {
  const schedules = [...(table.schedules ?? [])].sort((a, b) => a.sort_order - b.sort_order);

  if (schedules.length > 0) {
    return schedules
      .map((schedule) => joinNonEmpty([
        schedule.day_of_week,
        formatScheduleTime(schedule),
        schedule.frequency,
        schedule.notes,
      ]))
      .filter(Boolean)
      .join('; ');
  }

  // Sem linhas em `table_schedules`, a agenda vive nas colunas do topo da mesa.
  // Os dois eixos sao INDEPENDENTES (editorMapping.deriveSchedule): da pra ter
  // dia 'to_define' com horario 'defined' e vice-versa.
  //
  // Achado do mantenedor (2026-08-31): quando QUALQUER eixo era 'to_define' a
  // linha saia vazia ("Data e Hora:" e nada) — inclusive com o horario
  // definido, porque o hint do eixo indefinido e sempre null e o outro eixo
  // dependia de um hint que o editor NUNCA grava (medido: zero ocorrencias de
  // schedule_day_hint/schedule_time_hint em features/table-editor; so o
  // importador do Discord os preenche). O anuncio ficava mudo sobre a agenda
  // em vez de dizer o que ja estava decidido.
  //
  // Cada eixo passa a render o rotulo explicito de "a definir", no mesmo texto
  // que a pagina publica ja mostra (TableSchedules), e o hint vira fallback
  // opcional do eixo definido em vez de requisito.
  // Cada eixo casa o status EXPLICITAMENTE, sem `else` de fallback: os dois
  // campos sao opcionais no tipo, e a rota de LISTA seleciona
  // `schedule_day_status` sem os hints nem `schedule_time_status`
  // (`tables.ts:163` vs. `tables.ts:599-602`, que traz os quatro). Com `else`,
  // `undefined` caia no ramo do hint como se fosse 'defined' — hoje devolve
  // string vazia do mesmo jeito, mas por coincidencia da forma do dado, nao
  // por garantia: um status novo no enum passaria a ser tratado como definido
  // em silencio (achado de review, PR #300).
  const day = axisLabel(table.schedule_day_status, cleanText(table.schedule_day_hint), 'Dia a definir');
  // `slice(0, 5)`: o hint vem como TIME do Postgres ("20:00:00") e o anuncio
  // mostra so HH:MM. So se aplica ao valor real, nunca ao rotulo.
  const time = axisLabel(
    table.schedule_time_status,
    cleanText(table.schedule_time_hint).slice(0, 5),
    'Horário a definir',
  );
  return joinNonEmpty([day, time]);
}

function formatSlots(table: TableDetail): string {
  const available = table.slots_open ?? table.slots_total;
  return Number.isFinite(available) ? String(Math.max(available, 0)) : '';
}

function formatPlatforms(table: TableDetail): string {
  return joinNonEmpty([
    table.vtt_platform?.name,
    table.game_platform_custom,
    table.communication_platform,
  ]);
}

function formatDuration(table: TableDetail): string {
  return joinNonEmpty([
    table.campaign_length,
    formatType(table.type),
    table.ddal_duration,
  ]);
}

function buildPublicTableUrl(table: TableDetail, publicOrigin?: string): string {
  const origin = (publicOrigin ?? '').replace(/\/+$/, '');
  const path = `/mesas/${encodeURIComponent(table.slug)}`;
  return origin ? `${origin}${path}` : path;
}

/**
 * Bloco de cobrança do anúncio: preço avulso, pacote mensal, frequência,
 * sessão zero e doações. Extraído de buildAboutTable para manter a função
 * principal dentro do limite de complexidade cognitiva (achado SonarQube) sem
 * mudar o texto gerado — os testes do anúncio seguem como contrato.
 */
// Pacote mensal: linha guardada por price_type para nunca vazar preço mensal em
// mesa gratuita. Igual ao avulso não se anuncia.
function packageLine(price: number | undefined, monthly: number | undefined): string {
  if (monthly === undefined || monthly === price) return '';
  const savings = price === undefined ? null : packageSavingsPercent(price, monthly);
  const discount = savings !== null && savings > 0 ? ` (economize ~${savings}%)` : '';
  return `Pacote mensal: R$ ${formatPriceBR(monthly)} / sessão${discount}`;
}

function buildPriceBlock(table: TableDetail): string {
  // Doações são exclusivas de mesa gratuita (regra de schema no backend); o
  // anúncio guarda por price_type para nunca vazar linha de doação em mesa paga.
  const donationValue = toPriceNumber(table.suggested_donation_value);
  const donations = table.price_type === 'gratuita' && table.accepts_donations === true
    ? joinNonEmpty([
        'Aceita doações',
        donationValue === undefined ? '' : `Valor sugerido: R$ ${formatPriceBR(donationValue)}/sessão`,
      ], '\n')
    : '';

  // Valor avulso e pacote só em mesa paga: mesa gratuita com preço residual de
  // dado legado inconsistente não pode anunciar preço (achado Codex PR #283,
  // segunda rodada; invariante do pricingConsistencySchema no backend).
  const isPaid = table.price_type === 'paga';
  const price = isPaid ? toPriceNumber(table.price_value) : undefined;
  const monthly = isPaid ? toPriceNumber(table.price_value_monthly) : undefined;
  const frequency = isPaid ? priceFrequencyLabel(table.price_frequency) : null;

  return joinNonEmpty([
    table.billing_text,
    price === undefined ? '' : `Valor: R$ ${formatPriceBR(price)} / sessão`,
    packageLine(price, monthly),
    frequency ? `Cobrança: ${frequency}` : '',
    table.session_zero_free ? 'Sessão zero gratuita' : '',
    donations,
  ], '\n');
}

function buildAboutTable(table: TableDetail, synopsisSource: string): string {
  const blocks: string[] = [];

  if (table.description && cleanText(table.description) !== synopsisSource) {
    blocks.push(cleanText(table.description));
  }

  const setting = joinNonEmpty([
    table.setting_name,
    table.scenario_name,
    ...(table.setting_styles ?? []),
  ]);

  const ddal = [
    ['Código DDAL', table.ddal_code],
    ['Nome DDAL', table.ddal_name],
    ['Tier DDAL', table.ddal_tier == null ? '' : String(table.ddal_tier)],
    ['Temporada DDAL', table.ddal_season],
    ['Duração DDAL', table.ddal_duration],
    ['Formato DDAL', table.ddal_format],
    ['Organização DDAL', table.ddal_org_code],
    ['Cenário DDAL', table.ddal_setting],
    ['Regras DDAL', table.ddal_rules_notes],
  ]
    .map(([label, value]) => {
      const cleaned = cleanText(value);
      return cleaned ? `${label}: ${cleaned}` : '';
    })
    .filter(Boolean)
    .join('\n');

  const price = buildPriceBlock(table);

  const requirements = joinNonEmpty([
    table.technical_requirements,
    table.requires_pc ? 'Requer PC' : '',
    table.requires_camera ? 'Requer câmera' : '',
    table.requires_microphone ? 'Requer microfone' : '',
  ], '\n');

  const safety = joinNonEmpty([
    table.content_warnings?.length ? `Avisos: ${table.content_warnings.join(', ')}` : '',
    table.safety_tools?.length ? `Ferramentas de segurança: ${table.safety_tools.join(', ')}` : '',
  ], '\n');

  // Achado do mantenedor (2026-07-16): "todos" (experience_level) saía cru,
  // sem rótulo, no anúncio final — sem contexto, parecia lixo/campo errado.
  const experience = joinNonEmpty([
    table.level_range ? `Nível: ${table.level_range}` : '',
    table.experience_level ? `Experiência: ${table.experience_level}` : '',
  ], '\n');

  blocks.push(
    cleanText(table.benefits_text),
    cleanText(table.style_text),
    setting ? `Cenário e estilo: ${setting}` : '',
    experience,
    ddal,
    price,
    requirements,
    safety,
  );

  return blocks.filter(Boolean).join('\n\n');
}

/**
 * Bloco de seção opcional: título em negrito (WhatsApp: `*texto*`) + conteúdo.
 * Achado do mantenedor 2026-07-08: seção sem conteúdo (ex.: "Sobre o Mestre"
 * sem bio) não pode sair vazia no anúncio — omite o bloco inteiro nesse caso.
 */
function buildSection(heading: string, body: string): string[] {
  if (!body) return [];
  return ['', `*${heading}*`, body];
}

export function buildWhatsAppTableAnnouncement(
  table: TableDetail,
  options: WhatsAppAnnouncementOptions = {},
): string {
  const title = cleanText(table.title);
  const systemName = cleanText(table.system_name);
  const tableType = formatType(table.type);
  const priceType = formatPriceType(table.price_type);
  const header = joinNonEmpty([systemName, title, tableType, priceType], ' - ');
  const synopsis = cleanText(table.synopsis_narrative) || cleanText(table.synopsis) || cleanText(table.description);
  // Spec 108 §7.5: em mesa de anunciante a bio do perfil é de quem publicou; só vale a da mesa.
  const isAnnouncer = table.publisher_role === 'announcer';
  const aboutMaster = cleanText(table.table_gm_bio) || (isAnnouncer ? '' : cleanText(table.gm_bio_long));
  // Mesa de anunciante: o mestre é `actual_gm_name`; sem ele a linha é omitida, nunca o nome de quem publicou.
  const masterLine = isAnnouncer
    ? cleanText(table.actual_gm_name)
    : cleanText(table.master_display_name) || cleanText(table.gm_display_name) || cleanText(table.actual_gm_name);
  const aboutTable = buildAboutTable(table, synopsis);
  const publicUrl = buildPublicTableUrl(table, options.publicOrigin);

  const lines = [
    `📢*${header}*📢`,
    '',
    `▬ Título: ${title}`,
    `▬ Sistema: ${systemName}`,
    `▬ Data e Hora: ${formatSchedules(table)}`,
    `▬ Nº de Vagas: ${formatSlots(table)}`,
    `▬ Faixa Etária: ${formatAgeRating(table.age_rating)}`,
    `▬ Local do Jogo: ${formatModality(table)}`,
    `▬ Plataformas: ${formatPlatforms(table)}`,
    ...(isAnnouncer && !masterLine ? [] : [`▬ Mestre: ${masterLine}`]),
    `▬ Estilo: ${joinNonEmpty([table.style_text, table.setting_name, ...(table.setting_styles ?? [])])}`,
    `▬ Duração: ${formatDuration(table)}`,
    `▬ Mesa: ${priceType}`,
    ...buildSection('📖 Sinopse:', synopsis),
    '',
    '▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬',
    ...buildSection('🎭 Sobre o Mestre:', aboutMaster),
    ...buildSection('⚔️ Sobre a Mesa:', aboutTable),
    ...buildSection('📌 Inscrições:', publicUrl),
    '',
    `*Anúncios de Mesas de RPG:*`,
    `Para mais anúncios de vagas em mesas, acesse: ${COMMUNITY_LINK}`,
    '',
    'Temos um Post para aprofundar os mestres a realizar uma excelente de sua mesa e ajudar a filtrar e recrutar jogadores:',
    GUIDE_LINK,
  ];

  return lines.join('\n').replaceAll(/\b(?:undefined|null|NaN)\b/g, '').replaceAll(/[ \t]+\n/g, '\n').replaceAll(/\n{3,}/g, '\n\n').trim();
}

export async function copyTextToClipboard(text: string): Promise<void> {
  if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
    throw new TypeError('Clipboard unavailable');
  }

  await navigator.clipboard.writeText(text);
}
