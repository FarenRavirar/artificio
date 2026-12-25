import { db } from '../db/index.js';
import { enqueueNotification } from '../services/notificationOutbox.js';
import { deliverPendingNotifications } from '../services/notificationOutboxDelivery.js';
import { Insertable, sql, type Transaction } from 'kysely';
import { TablesTable, TableContactsTable, TableSchedulesTable, DayOfWeek, ScheduleFrequency, TableContactChannel, Database, DiscordDuplicateCandidateStatus } from '../db/types.js';
import { TableRepository } from '../repositories/tableRepository.js';
import { TableService } from '../services/tableService.js';
import type { DiscordImageUploadStatus, ImportTableDraft } from './types.js';
import { uploadDiscordImageToCloudinary } from './uploadDiscordImage.js';
import { getDiscordBotToken } from './config.js';
import { ensureDraftParseCase, extractDraftScope, recordParseFeedback } from './parseLearning.js';
import { isResolvableUrl } from '../utils/contactUrls.js';
import { isValidEmail } from '../utils/validation.js';
import { sanitizeNullableUserMarkdown } from '../utils/userMarkdown.js';
import { destroyAssetResult } from '@artificio/media';
import { separateTableSourceId } from './separateTableSourceId.js';
import { z } from 'zod';
import { resolveAnnouncerGm } from '../utils/announcerGm.js';

export class DraftNotFoundError extends Error {
  constructor(draftId: string) {
    super(`Draft ${draftId} não encontrado.`);
    this.name = 'DraftNotFoundError';
  }
}

export class DraftStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DraftStateError';
  }
}

// Mensagem de origem já virou mesa arquivada: nada é sobrescrito nem desarquivado antes da decisão do admin.
export class ArchivedTableDecisionError extends DraftStateError {
  constructor(public readonly tableId: string, tableTitle: string) {
    super(`A mensagem desta mesa já virou a mesa arquivada "${tableTitle}". A mesa e o rascunho não foram alterados. Decida em Duplicatas: "Confirmar duplicata" descarta o rascunho; "Atualizar existente" aplica o conteúdo na mesa arquivada (ela continua arquivada); "Não é duplicata" cria uma mesa nova separada, e a arquivada não muda.`);
    this.name = 'ArchivedTableDecisionError';
  }
}

/** Decisão do admin sobre reimportação de mesa arquivada, com o caso de parse que ela decidiu. */
export type SyncReimportDecision =
  | { mode: 'separate'; parseCaseId: string }
  // tableId: a mesa arquivada que o admin viu. O sync recusa se o alvo encontrado agora for outra mesa.
  | { mode: 'update'; parseCaseId: string; tableId: string };

export interface SyncDraftOptions {
  /** Só a decisão "Atualizar existente" passa true: única forma de sincronizar sobre mesa arquivada. */
  acceptArchivedUpdate?: boolean;
  /** Decisão recém-gravada pelo admin: o sync age sobre ela, não sobre o estado relido. */
  reimportDecision?: SyncReimportDecision;
}

export const VALID_DAYS: DayOfWeek[] = ['segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado', 'domingo'];
export const VALID_FREQ: ScheduleFrequency[] = ['semanal', 'quinzenal', 'mensal', 'avulsa'];
export const VALID_CHANNELS: TableContactChannel[] = ['whatsapp', 'discord', 'phone', 'email', 'facebook', 'instagram', 'form'];
export const VALID_TABLE_TYPES = ['campanha', 'one-shot', 'oneshot-serie', 'aberta'];
export const VALID_MODALITIES = ['online', 'presencial', 'hibrida'];
export const VALID_PRICE_TYPES = ['gratuita', 'paga'];

export function isDayOfWeek(v: unknown): v is DayOfWeek {
  return typeof v === 'string' && (VALID_DAYS as string[]).includes(v);
}

export function isScheduleFrequency(v: unknown): v is ScheduleFrequency {
  return typeof v === 'string' && (VALID_FREQ as string[]).includes(v);
}

export function isTableContactChannel(v: unknown): v is TableContactChannel {
  return typeof v === 'string' && (VALID_CHANNELS as string[]).includes(v);
}

export function hasText(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}

// DEB-058-06 (2026-07-08): renomeado de hasPositiveNumber (v > 0) pra
// hasNonNegativeNumber (v >= 0) — "Vagas: 0" é mesa fechada/em andamento
// (estado legítimo, spec 017 Fase E), não campo faltando. v>0 rejeitava esse
// caso; só null/undefined/negativo/não-número devem contar como ausente.
// Frontend já tratava 0 como válido (parseOptionalNonNegativeInt), só o
// backend divergia — achado ao unificar getMissingFields (parse) com esta
// função (sync) em normalizeDiscordTableDraft.ts.
export function hasNonNegativeNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0;
}

const TIME_REGEX = /^\d{2}:\d{2}(:\d{2})?$/;

export function isValidTime(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  const m = TIME_REGEX.exec(v.trim());
  if (!m) return false;
  const [h, min] = m[0].split(':').map(Number);
  return h >= 0 && h <= 23 && min >= 0 && min <= 59;
}

export function normalizeTime(raw: string): string | null {
  const match = raw.match(/\b(\d{1,2})[hH:](\d{0,2})\b/);
  if (!match) return null;
  const h = match[1].padStart(2, '0');
  const m = (match[2] || '00').padStart(2, '0');
  const result = `${h}:${m}`;
  return isValidTime(result) ? result : null;
}

const draftTableSchema = z.object({
  title: z.unknown(),
  system_name: z.unknown(),
  system_id: z.unknown(),
  raw_system_hint: z.unknown(),
  _system_source_hint: z.unknown(),
  _system_candidates: z.unknown(),
  type: z.unknown(),
  modality: z.unknown(),
  price_type: z.unknown(),
  price_value: z.unknown(),
  slots_total: z.unknown(),
  slots_open: z.unknown(),
  day_of_week: z.unknown(),
  start_time: z.unknown(),
  frequency: z.unknown(),
  description: z.unknown(),
  rules_notes: z.unknown(),
  contact_discord: z.unknown(),
  contact_url: z.unknown(),
  host_discord_id: z.unknown(),
  cover_url: z.unknown(),
  cover_url_source: z.unknown(),
  cover_quality: z.unknown(),
  _slots_ambiguity: z.unknown(),
  _homebrew_suspect: z.unknown(),
  _notes: z.unknown(),
}).partial().loose();

const importTableDraftSchema = z.object({
  source: z.record(z.string(), z.unknown()),
  table: draftTableSchema,
  confidence: z.number(),
  missing_fields: z.array(z.string()),
}).partial().loose();

export function normalizeImportTableDraft(raw: unknown): ImportTableDraft {
  if (raw === null || raw === undefined) {
    throw new DraftStateError('Payload JSONB está nulo.');
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new DraftStateError('Payload JSONB não é um objeto.');
  }
  const result = importTableDraftSchema.safeParse(raw);
  if (!result.success) {
    throw new DraftStateError(`Payload JSONB malformado: ${result.error.issues.map((i) => i.message).join('; ')}`);
  }
  return result.data as unknown as ImportTableDraft;
}

const recordSchema = z.record(z.string(), z.unknown());

export function normalizeDraftPayload(raw: unknown): Record<string, unknown> {
  if (raw === null || raw === undefined) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result = recordSchema.safeParse(raw);
  if (!result.success) return {};
  return result.data;
}

// Pick<...,'table'> (achado CodeRabbit PR #135): a função só lê draft.table;
// assinatura estreita permite normalizeDiscordTableDraft chamar sem cast e
// sem inventar source/confidence — se um dia precisar de outro campo, o
// compilador aponta os chamadores em vez de cast mascarar.
export function validateDraftForSync(draft: Pick<ImportTableDraft, 'table'>): string[] {
  const missing: string[] = [];
  const t = draft.table;

  if (!hasText(t.title)) missing.push('title');
  if (!hasText(t.description)) missing.push('description');
  if (!hasText(t.system_id)) missing.push('system_id');
  if (!hasText(t.type) || !VALID_TABLE_TYPES.includes(t.type)) missing.push('type');
  if (!hasText(t.modality) || !VALID_MODALITIES.includes(t.modality)) missing.push('modality');
  if (!hasText(t.price_type) || !VALID_PRICE_TYPES.includes(t.price_type)) missing.push('price_type');
  if (!hasNonNegativeNumber(t.slots_total) && !hasNonNegativeNumber(t.slots_open)) missing.push('slots_total');
  if (!hasText(t.contact_url) && !hasText(t.contact_discord) && !hasText(t.host_discord_id)) {
    missing.push('contact_url/contact_discord');
  }
  // "to_define"/vazio são válidos (sentinela "a definir", achado do mantenedor
  // 2026-07-13 — ver extractSchedules/buildTableDraftFields). Só falta de
  // verdade quando não é o sentinela E também não bate no formato esperado.
  if (t.day_of_week !== 'to_define' && !isDayOfWeek(t.day_of_week)) missing.push('day_of_week');
  const timeIsToDefine = t.start_time == null || (typeof t.start_time === 'string' && t.start_time.trim() === '');
  if (!timeIsToDefine && !isValidTime(t.start_time)) missing.push('start_time');

  return missing;
}

// Local-part e domínio como sequência de segmentos SEM `.` unidos por `.` (em vez
// de `[^\s@]+@[^\s@]+\.[^\s@]+`, onde os dois `[^\s@]+` gulosos se sobrepõem e o
// motor backtracka exponencialmente em texto longo sem `@`/`.` válido).
const EMAIL_PATTERN = /[^\s@.]+(?:\.[^\s@.]+)*@[^\s@.]+(?:\.[^\s@.]+)+/;
const BR_PHONE_PATTERN = /\(?\d{2}\)?\s?9?\d{4}-?\d{4}/;

/**
 * Fase F (spec 058): categoriza URL/texto de contato no enum real de `TableContactChannel`
 * (whatsapp | discord | phone | email | facebook | instagram | form), em vez de tudo que não
 * é Discord cair em `'form'` genérico.
 */
// Domínios facebook/instagram também são reconhecidos em services/linkService.ts
// (detectLinkType) para outro enum (LinkType). Duplicado por serem enums/propósitos
// diferentes (canal de contato de mesa vs link de perfil) — se adicionar domínio
// alternativo aqui (ex.: fb.watch), replicar lá também.
function classifyContactChannel(rawUrl: string): TableContactChannel {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'mailto:') return 'email';
    if (parsed.protocol === 'tel:') return 'phone';
    const host = parsed.hostname;
    if (host === 'discord.com' || host.endsWith('.discord.com') || host === 'discord.gg' || host.endsWith('.discord.gg')) {
      return 'discord';
    }
    if (host === 'wa.me' || host.endsWith('.wa.me') || host === 'api.whatsapp.com' || host === 'chat.whatsapp.com') {
      return 'whatsapp';
    }
    if (host === 'facebook.com' || host.endsWith('.facebook.com') || host === 'fb.com' || host.endsWith('.fb.com')) {
      return 'facebook';
    }
    if (host === 'instagram.com' || host.endsWith('.instagram.com')) {
      return 'instagram';
    }
    return 'form';
  } catch {
    if (EMAIL_PATTERN.test(rawUrl)) return 'email';
    if (BR_PHONE_PATTERN.test(rawUrl)) return 'phone';
    return 'form';
  }
}

/**
 * O valor classificado nesse canal leva de fato a algum lugar?
 *
 * Cada canal tem destino próprio, então o critério de alcançabilidade muda:
 * `form`/`facebook`/`instagram` abrem uma URL e exigem host resolvível;
 * `email` e `phone` não são URL nenhuma e têm validação própria; `discord` e
 * `whatsapp` aceitam identificador/número solto, que é o formato nativo deles.
 *
 * Sem essa separação, exigir host HTTPS de todos os canais convertia
 * `mailto:`, telefone brasileiro e `tel:` em contato Discord — o parser
 * classificava certo e o guard desfazia logo depois.
 */
function isReachableContactValue(channel: TableContactChannel, rawValue: string): boolean {
  switch (channel) {
    case 'discord':
    case 'whatsapp':
      return true;
    case 'email':
      return isValidEmail(rawValue.replace(/^mailto:/i, ''));
    case 'phone':
      return BR_PHONE_PATTERN.test(rawValue) || /^tel:/i.test(rawValue);
    default:
      return isResolvableUrl(rawValue);
  }
}

export function extractContacts(
  draft: ImportTableDraft
): Array<Omit<Insertable<TableContactsTable>, 'table_id'>> {
  const contacts: Array<Omit<Insertable<TableContactsTable>, 'table_id'>> = [];

  if (draft.table.contact_discord) {
    // Snowflake ID cru (fallback de autor) ou mention <@id> (extraída do texto)
    // não são legíveis na UI sem rótulo — value vira o link/menção, label vira
    // o texto exibido (achado do mantenedor 2026-07-07: nome de exibição != contato).
    const label = /^(\d{17,20}|<@!?\d{17,20}>)$/.test(draft.table.contact_discord) ? 'Perfil Discord' : null;
    contacts.push({ channel: 'discord', value: draft.table.contact_discord, label, discord_server_url: null });
  }

  if (draft.table.contact_url) {
    const rawUrl = draft.table.contact_url;
    const channel = classifyContactChannel(rawUrl);

    // Regra do mantenedor (2026-08-03): link de contato só vale se for link
    // válido. `contact_url` vem de parser de texto livre do Discord, onde o
    // nick do mestre acaba caindo no campo de URL — foi assim que 3 mesas em
    // produção ganharam `form: uwill`, que vira `https://uwill/` e morre em
    // erro de DNS. Sem destino alcançável o valor não é link: vira contato
    // Discord, único canal onde identificador solto é localizável.
    //
    // Cada canal tem seu critério de alcançabilidade: exigir host HTTPS de
    // todos convertia `mailto:`, telefone BR e `tel:` em Discord, apagando
    // contatos que o parser tinha classificado certo.
    const isUsableLink = isReachableContactValue(channel, rawUrl);

    // Dedup por valor, não por par canal+valor: o mesmo nick chegando por
    // `contact_discord` e por `contact_url` gerava duas entradas (`discord:x` +
    // `form:x`), porque canais diferentes não colidiam na comparação antiga.
    const alreadyPresent = contacts.some((c) => c.value === rawUrl);

    if (!alreadyPresent) {
      if (isUsableLink) {
        contacts.push({ channel, value: rawUrl, label: 'Ticket / Inscrição', discord_server_url: null });
      } else {
        // Não é link: trata como usuário do Discord, o único destino em que um
        // identificador solto é alcançável.
        contacts.push({ channel: 'discord', value: rawUrl, label: null, discord_server_url: null });
      }
    }
  }

  // Fase G (spec 058): "o usuario do discord se tiver nada" — sem contact_url/contact_discord
  // explícito extraído, o autor Discord da mensagem original (host_discord_id) vira contato
  // de fallback, em vez do draft ficar sem nenhum canal de contato.
  if (contacts.length === 0 && draft.table.host_discord_id) {
    contacts.push({ channel: 'discord', value: draft.table.host_discord_id, label: 'Autor da mensagem (Discord)', discord_server_url: null });
  }

  return contacts;
}

export function extractSchedules(
  draft: ImportTableDraft
): Array<Omit<Insertable<TableSchedulesTable>, 'table_id'>> {
  const { day_of_week, start_time, frequency } = draft.table;

  // Achado do mantenedor (2026-07-13): dia/horário "a definir" (mesmo
  // sentinela do form manual, 'to_define'/string vazia — ver SessionRepeater.tsx)
  // descartava a sessão inteira em silêncio aqui — VALID_DAYS/isDayOfWeek não
  // reconheciam o sentinela e a função retornava [] igual a "sem agenda
  // nenhuma", sem gravar o estado "a definir" em lugar nenhum. table_schedules
  // é NOT NULL em day_of_week/start_time (migration_01) — mesmo design do form
  // manual: dia/horário "a definir" nunca vira linha em table_schedules, o
  // estado vive só em tables.schedule_day_status/schedule_time_status/*_hint
  // (migration_124), setado em buildTableDraftFields. Aqui só decide se cria
  // sessão real ou não; o sentinela em si é tratado lá.
  if (day_of_week === 'to_define' || !start_time || start_time.trim() === '') return [];
  if (!isDayOfWeek(day_of_week)) return [];

  const normalized = normalizeTime(start_time);
  if (!normalized) return [];

  return [
    {
      day_of_week,
      start_time: normalized,
      end_time: null,
      frequency: isScheduleFrequency(frequency) ? frequency : 'semanal',
      slots_per_session: null,
      notes: null,
    },
  ];
}

export function buildTableData(
  draft: ImportTableDraft,
  source: { sourceId: string; sourceUrl: string | null; gmName: string | null },
  slug: string,
  coverUrl: string | null
): Insertable<TablesTable> {
  return {
    ...buildTableDraftFields(draft, source.gmName, coverUrl),
    slug,
    gm_id: null,
    audience: 'livre',
    language: 'pt-BR',
    publisher_role: 'announcer',
    origin: 'imported',
    source_id: source.sourceId,
    source_url: source.sourceUrl ?? null,
    status: 'draft',
    is_ddal: false,
  };
}

// Legado (achado do mantenedor 2026-07-08): pipeline Discord gravou age_rating
// no formato invertido `18+` (enum Postgres real é `+18`) em drafts antigos —
// payload já persistido continua estourando o sync mesmo após o fix do parser.
// Normaliza `NN+` para `+NN`; valor não reconhecido vira null (não trava sync,
// campo é opcional).
const VALID_AGE_RATINGS = new Set(['livre', '+10', '+12', '+14', '+16', '+18']);
function normalizeAgeRating(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (VALID_AGE_RATINGS.has(trimmed)) return trimmed;
  const inverted = /^(\d{2})\+$/.exec(trimmed);
  if (inverted && VALID_AGE_RATINGS.has(`+${inverted[1]}`)) return `+${inverted[1]}`;
  return null;
}

// CHECK check_slots_valid (Postgres): slots_open >= 0 AND slots_open <= slots_total.
// `slots_filled` (coluna legada, fora do modelo desde a spec 106 T8.2) fica no default 0.
// Parser pode extrair valores ambíguos onde
// slots_open > slots_total (ex.: "vagas 5/3" mal interpretado) — sem clamp
// o insert quebrava 500 direto do Postgres em vez de dado consistente
// (achado do mantenedor 2026-07-08, mesma classe do bug age_rating/gm_name).
function normalizeSlots(
  rawTotal: number | null | undefined,
  rawOpen: number | null | undefined,
): { slots_total: number; slots_open: number } {
  const total = Math.max(0, rawTotal ?? rawOpen ?? 0);
  const open = Math.min(Math.max(0, rawOpen ?? rawTotal ?? 0), total);
  return { slots_total: total, slots_open: open };
}

// Mesma regra do userMarkdownSchema (validators/tableValidators.ts): sanitiza e branco vira null.
// Este caminho persiste fora do zod, então precisa aplicar sozinho. O valor do rascunho chega como unknown
// (o schema do sync aceita tudo): número/booleano viram texto, como o node-postgres já fazia com a coluna TEXT;
// o resto (objeto, lista) não é texto e vira null, em vez de estourar em .replace() dentro do sanitizador.
function draftMarkdownText(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return null;
}

function sanitizeDraftMarkdown(value: unknown): string | null {
  const sanitized = sanitizeNullableUserMarkdown(draftMarkdownText(value));
  return sanitized === null || sanitized.trim() === '' ? null : sanitized;
}

export function buildTableDraftFields(
  draft: ImportTableDraft,
  gmName: string | null,
  coverUrl: string | null,
): Omit<Insertable<TablesTable>,
  'slug' | 'gm_id' | 'audience' | 'language' | 'publisher_role' | 'origin' | 'source_id' | 'source_url' | 'status' | 'is_ddal'
> {
  const t = draft.table;
  if (!t.title) throw new DraftStateError('Título obrigatório para sync.');

  return {
    system_id: t.system_id ?? null,
    scenario_id: t.scenario_id ?? null,
    title: t.title,
    // Normaliza branco-puro → null (mesma classe do bug OG 2026-08-22): este
    // caminho persiste direto via Kysely, fora do zod, então a regra do
    // userMarkdownSchema não cobre o sync do Discord. `hasText` devolve a
    // string ORIGINAL quando há conteúdo (não trima texto legítimo) e rejeita
    // só-whitespace, que viraria `og:description` vazio na cadeia de seleção.
    description: sanitizeDraftMarkdown(t.description),
    rules_notes: sanitizeDraftMarkdown(t.rules_notes),
    type: t.type ?? 'campanha',
    age_rating: normalizeAgeRating(t.age_rating) as Insertable<TablesTable>['age_rating'],
    modality: t.modality ?? 'online',
    vtt_platform_id: t.vtt_platform_id ?? null,
    communication_platform_id: t.communication_platform_id ?? null,
    price_type: t.price_type ?? 'gratuita',
    price_value: t.price_value ?? null,
    price_frequency: t.price_type === 'paga' ? 'sessao' : null,
    // Fase 6 (spec 096, T6.3/Falha 7): mesmos guardas de modalidade que o
    // parser aplica — o valor mensal só entra em mesa paga e a doação só em
    // mesa gratuita (contrato do pricingConsistencySchema). buildTableDraftFields
    // persiste fora do zod (Kysely direto), então a defesa vive aqui.
    price_value_monthly: t.price_type === 'paga' ? (t.price_value_monthly ?? null) : null,
    accepts_donations: t.price_type !== 'paga' ? (t.accepts_donations ?? false) : false,
    suggested_donation_value:
      t.price_type !== 'paga' && t.accepts_donations ? (t.suggested_donation_value ?? null) : null,
    ...normalizeSlots(t.slots_total, t.slots_open),
    experience_level: t.experience_level ?? 'todos',
    table_level: t.table_level ?? null,
    setting_name: t.setting_name ?? null,
    setting_styles: t.setting_styles ?? null,
    requires_pc: t.requires_pc ?? false,
    requires_camera: t.requires_camera ?? false,
    requires_microphone: t.requires_microphone ?? false,
    session_zero_free: t.session_zero_free ?? false,
    // Spec 108 §7.5: nome válido vence e desliga a marca. Sem nome nem marca o guard do sync já barrou.
    ...(resolveAnnouncerGm(gmName, draft.table.gm_omitted === true) ?? { actual_gm_name: null, gm_omitted: false }),
    // Bug reportado pelo mantenedor 2026-07-08: mesa sincronizada do Discord
    // nascia marcada como "Covil do Lich" sem checagem de origem — draft não
    // carrega esse dado, badge deve ser opt-in manual do admin (PUT
    // /api/v1/admin/tables/:id aceita is_covil), nunca default automático.
    is_covil: false,
    cover_url: coverUrl,
    banner_url: coverUrl,
    // Achado do mantenedor (2026-07-13): draft "a definir" (dia/horário) nunca
    // propagava esse estado pra tables — colunas ficavam no default 'defined'
    // mesmo quando o draft dizia explicitamente "a definir", divergindo da
    // mesa manual (SessionRepeater.tsx grava o mesmo sentinela e o form
    // principal já seta essas colunas). hint só é setado quando HÁ um palpite
    // e o status correspondente é 'defined' (CHECK tables_schedule_tbd_hint_check
    // proíbe hint não-nulo quando status='to_define').
    schedule_day_status: t.day_of_week === 'to_define' ? 'to_define' : 'defined',
    schedule_time_status: (!t.start_time || t.start_time.trim() === '') ? 'to_define' : 'defined',
    schedule_day_hint: isDayOfWeek(t.day_of_week) ? t.day_of_week : null,
    schedule_time_hint: (t.start_time && t.start_time.trim() !== '') ? normalizeTime(t.start_time) : null,
  };
}

export function readCoverSource(payload: ImportTableDraft): string | null {
  return typeof payload.table.cover_url_source === 'string' && payload.table.cover_url_source.trim()
    ? payload.table.cover_url_source.trim()
    : null;
}

export function withCoverUrl(payload: ImportTableDraft, coverUrl: string | null): ImportTableDraft {
  return {
    ...payload,
    table: {
      ...payload.table,
      cover_url: coverUrl,
    },
  };
}

// Cloudinary entrega `.../<public_id>.<ext>` (com ou sem transformação na frente). Public_id por hash
// (overwrite:false) pode vir com outra versão na URL, então o teste é pelo segmento, não pela URL inteira.
export function urlReferencesPublicId(url: string | null | undefined, publicId: string): boolean {
  if (!url || !publicId) return false;
  return url.includes(`/${publicId}.`) || url.includes(`/${publicId}?`) || url.endsWith(`/${publicId}`);
}

// Capa que esta rodada enviou é a mesma que a mesa vencedora usa? Então não pode ser destruída.
export function isSameCoverAsset(winnerCoverUrl: string | null, upload: { url: string | null; public_id: string | null }): boolean {
  if (winnerCoverUrl && upload.url && winnerCoverUrl === upload.url) return true;
  return upload.public_id !== null && urlReferencesPublicId(winnerCoverUrl, upload.public_id);
}

// Mesma chave para o claim (PATCH de decisão) e para a escrita que consome a decisão.
export function reimportClaimLockKey(draftId: string, tableId: string): string {
  return `mesas:reimport-claim:${draftId}:${tableId}`;
}

export async function lockReimportClaim(trx: Transaction<Database>, draftId: string, tableId: string): Promise<void> {
  const key = reimportClaimLockKey(draftId, tableId);
  await trx
    .selectNoFrom(sql`pg_advisory_xact_lock(hashtextextended(${key}, 0))`.as('lock'))
    .execute();
}

// Marca de claim em andamento (signals_json). Gravada pelo claim de "Atualizar existente" e removida na mesma
// transação que escreve a mesa. Sem ela, sync comum e release não distinguem decisão em curso de decisão concluída.
export const CLAIM_PENDING_KEY = 'claim_pending';

export function isClaimPending(signals: unknown): boolean {
  return (signals as Record<string, unknown> | null)?.[CLAIM_PENDING_KEY] === true;
}

/**
 * Revalida, sob o lock do claim, que a decisão "Atualizar existente" ainda vale para esta mesa arquivada.
 * Com parseCaseId (PATCH), exige o claim em andamento que o próprio PATCH gravou. Sem ele (decisão já
 * concluída), exige que nenhum claim esteja pendente. Lança antes de qualquer escrita.
 */
export async function assertArchivedUpdateStillDecided(
  trx: Transaction<Database>,
  draftId: string,
  tableId: string,
  parseCaseId?: string,
): Promise<void> {
  const row = await trx
    .selectFrom('table_duplicate_candidates as candidate')
    .innerJoin('discord_parse_cases as parse_case', 'parse_case.id', 'candidate.candidate_parse_case_id')
    .select(['candidate.signals_json'])
    .where('parse_case.draft_id', '=', draftId)
    .where('candidate.table_id', '=', tableId)
    .where('candidate.status', '=', 'update_existing')
    .where(sql<boolean>`candidate.signals_json ->> 'kind' = 'reimport_archived'`)
    .$if(parseCaseId !== undefined, (qb) => qb.where('candidate.candidate_parse_case_id', '=', parseCaseId as string))
    .executeTakeFirst();
  const stillValid = row !== undefined && (parseCaseId !== undefined ? isClaimPending(row.signals_json) : !isClaimPending(row.signals_json));
  if (!stillValid) {
    throw new DraftStateError('A decisão de atualizar a mesa arquivada deixou de valer durante a sincronização. Nada foi alterado; decida de novo.');
  }
}

// Conclui o claim na mesma transação que escreveu a mesa: tira a marca de pendente.
export async function completeReimportClaim(trx: Transaction<Database>, draftId: string, tableId: string): Promise<void> {
  await trx
    .updateTable('table_duplicate_candidates')
    .set({ signals_json: sql`signals_json - ${CLAIM_PENDING_KEY}`, updated_at: new Date() })
    .where('table_id', '=', tableId)
    .where('candidate_parse_case_id', 'in', trx.selectFrom('discord_parse_cases').select('id').where('draft_id', '=', draftId))
    .where(sql<boolean>`signals_json ->> ${CLAIM_PENDING_KEY} = 'true'`)
    .execute();
}

// public_id de capa é sha256 dos bytes: outra mesa ou outro rascunho com a mesma imagem usa o mesmo asset.
// Quem decide destruir consulta isto antes. Procura em QUALQUER mesa (capa ou banner) e em QUALQUER rascunho
// vivo (status <> 'rejected'): handle igual ou capa no payload. O próprio rascunho (ownDraftId) não conta.
// Prefixo '/<public_id>' é conservador: pode dar falso positivo (não destrói, vaza o asset), nunca falso negativo.
export async function isCoverAssetInUse(publicId: string, ownDraftId: string): Promise<boolean> {
  const needle = `/${publicId}`;
  const result = await sql<{ in_use: boolean }>`
    SELECT (
      EXISTS (
        SELECT 1 FROM tables t
         WHERE strpos(coalesce(t.cover_url, ''), ${needle}) > 0 OR strpos(coalesce(t.banner_url, ''), ${needle}) > 0
      )
      OR EXISTS (
        SELECT 1 FROM discord_import_table_drafts d
         WHERE d.id <> ${ownDraftId}
           AND d.status <> 'rejected'
           AND (d.cover_public_id = ${publicId}
                OR strpos(coalesce(d.normalized_payload -> 'table' ->> 'cover_url', ''), ${needle}) > 0)
      )
    ) AS in_use`.execute(db);
  return result.rows[0]?.in_use === true;
}

// Capa da corrida perdida que não virou da mesa: o handle fica no rascunho até a destruição dar certo.
// Se algum outro uso vivo do asset existe (mesa ou rascunho), só solta o handle deste rascunho, sem destruir.
export async function destroyUnusedCover(draftId: string, publicId: string): Promise<boolean> {
  const inUse = await isCoverAssetInUse(publicId, draftId);
  if (!inUse && !(await destroyAssetResult(publicId))) {
    console.warn('[discord-sync] capa não usada não destruída; handle mantido para retentativa', { draftId });
    return false;
  }
  await db
    .updateTable('discord_import_table_drafts')
    .set({ cover_public_id: null, updated_at: new Date() })
    .where('id', '=', draftId)
    .where('cover_public_id', '=', publicId)
    .execute();
  return true;
}

// Rascunhos sincronizados que ainda guardam handle de capa não usada (falha de destruição): alvo da retentativa.
export async function listSyncedDraftsWithUnusedCover(): Promise<Array<{ id: string; cover_public_id: string }>> {
  const rows = await db
    .selectFrom('discord_import_table_drafts')
    .select(['id', 'cover_public_id'])
    .where('status', '=', 'synced')
    .where('table_id', 'is not', null)
    .where('cover_public_id', 'is not', null)
    .execute();
  return rows.filter((r): r is { id: string; cover_public_id: string } => typeof r.cover_public_id === 'string');
}

export async function notifyAdminsAboutImageFailure(tableId: string, title: string, status: DiscordImageUploadStatus, error: string | null): Promise<void> {
  const admins = await db
    .selectFrom('users')
    .select('id')
    .where('role', '=', 'admin')
    .execute();

  if (admins.length === 0) return;

  // T7.4b (spec 096): enfileira no outbox em vez de gravar em `notifications`.
  await enqueueNotification({
    eventType: 'mesas.system.notice',
    subjectType: 'table',
    subjectId: tableId,
    canonicalPath: '/gestao',
    body: `A mesa "${title}" foi sincronizada sem imagem porque o upload da imagem falhou.`,
    snapshot: {
      legacy_type: 'system',
      title: 'Mesa publicada sem imagem',
      message: `A mesa "${title}" foi sincronizada sem imagem porque o upload da imagem falhou.`,
      table_id: tableId,
      image_upload_status: status,
      error,
    },
    recipients: admins.map((admin) => admin.id),
  });

  void deliverPendingNotifications().catch((error: unknown) => {
    console.error('[syncHelpers] Falha na entrega pós-commit do outbox:', error);
  });
}

export async function uploadCoverForDraft(draftId: string, payload: ImportTableDraft, currentAttempts: number): Promise<{
  payload: ImportTableDraft;
  coverUrl: string | null;
  coverPublicId: string | null;
  status: DiscordImageUploadStatus | null;
  attempts: number;
  error: string | null;
}> {
  const existingCover = typeof payload.table.cover_url === 'string' && payload.table.cover_url.trim()
    ? payload.table.cover_url.trim()
    : null;
  if (existingCover) {
    return { payload, coverUrl: existingCover, coverPublicId: null, status: null, attempts: currentAttempts, error: null };
  }

  const sourceUrl = readCoverSource(payload);
  if (!sourceUrl) {
    return { payload, coverUrl: null, coverPublicId: null, status: null, attempts: currentAttempts, error: null };
  }

  const attempts = currentAttempts + 1;
  const botToken = await getDiscordBotToken().catch(() => null);
  const result = await uploadDiscordImageToCloudinary(sourceUrl, { botToken });
  if (result.status === 'success') {
    return {
      payload: withCoverUrl(payload, result.url),
      coverUrl: result.url,
      coverPublicId: result.public_id,
      status: 'success',
      attempts,
      error: null,
    };
  }

  console.warn('[discord-image-upload] upload failed', { draftId, status: result.status, error: result.error });
  return {
    payload: withCoverUrl(payload, null),
    coverUrl: null,
    coverPublicId: null,
    status: result.status,
    attempts,
    error: result.error,
  };
}

export async function updateDraftImageUploadState(
  draftId: string,
  payload: ImportTableDraft,
  status: DiscordImageUploadStatus,
  attempts: number,
  error: string | null,
  coverPublicId?: string | null,
): Promise<void> {
  const setValues: Record<string, unknown> = {
    normalized_payload: payload,
    image_upload_status: status,
    image_upload_attempts: attempts,
    image_upload_last_error: error,
    image_upload_last_at: new Date(),
    updated_at: new Date(),
  };
  if (coverPublicId !== undefined) {
    setValues.cover_public_id = coverPublicId;
  }
  await db
    .updateTable('discord_import_table_drafts')
    .set(setValues as never)
    .where('id', '=', draftId)
    .execute();
}

export interface SyncDraftCoreConfig {
  messageFk: string;
  sourceName: string;
  messageTable: keyof Database;
  requireFk: boolean;
  getSourceId: (message: Record<string, unknown>) => string;
  getSourceUrl: (message: Record<string, unknown>) => string | null;
  getGmName: (payload: ImportTableDraft) => string | null;
  ValidationError: new (missingFields: string[]) => Error;
}

/**
 * Descarte de rascunhos (lote do admin e decisão de duplicata): status rejected e fechamento do
 * shadow na mesma transação; feedback 'discard' depois, um por rascunho. Não toca em sincronizado
 * nem em já rejeitado.
 */
export async function rejectDraftsWithFeedback(draftIds: string[], adminUserId: string | null, reason: string) {
  // Codex P2 (T-G7) + CodeRabbit: atualizar drafts e fechar o outcome shadow na MESMA transação —
  // se o fechamento shadow falhar, faz rollback do lote inteiro (evita actual_outcome inconsistente).
  const drafts = await db.transaction().execute(async (trx) => {
    const updated = await trx
      .updateTable('discord_import_table_drafts')
      .set({ status: 'rejected', updated_at: new Date() })
      .where('id', 'in', draftIds)
      .where('status', 'not in', ['synced', 'rejected'])
      .returningAll()
      .execute();

    if (updated.length > 0) {
      await trx
        .updateTable('discord_shadow_decisions')
        .set({ actual_outcome: 'rejected', actual_at: new Date() })
        .where('draft_id', 'in', updated.map((d) => d.id))
        .where('actual_outcome', 'is', null)
        .execute();
    }

    return updated;
  });

  // Cada feedback é uma linha independente, e recordParseFeedback captura o próprio erro: sem ordem a manter.
  await Promise.all(drafts.map((draft) => recordParseFeedback({
    draftId: draft.id,
    feedbackType: 'discard',
    beforeValue: 'draft',
    afterValue: 'rejected',
    reason,
    scope: extractDraftScope(normalizeDraftPayload(draft.normalized_payload ?? draft.parsed_payload)),
    adminUserId,
  })));
  return drafts;
}

interface DraftReimportDecisionRow {
  status: DiscordDuplicateCandidateStatus;
  parseCaseId: string;
  claimPending: boolean;
  updatedAt: Date;
}

// Claim pendente mais velho que isso é tido como abandonado (processo caiu entre o claim e a escrita).
export const STALE_CLAIM_MS = 10 * 60 * 1000;

// Devolve a 'candidate' um claim abandonado. Sob o mesmo lock do claim e com UPDATE condicional
// (ainda pendente e ainda velho): um claim vivo ou já concluído não é tocado. Devolve true se reverteu.
function releaseStaleReimportClaim(draftId: string, tableId: string): Promise<boolean> {
  return db.transaction().execute(async (trx) => {
    await lockReimportClaim(trx, draftId, tableId);
    const result = await trx
      .updateTable('table_duplicate_candidates')
      .set({
        status: 'candidate',
        reviewed_by: null,
        reviewed_at: null,
        updated_at: new Date(),
        signals_json: sql`signals_json - ${CLAIM_PENDING_KEY}`,
      })
      .where('table_id', '=', tableId)
      .where('candidate_parse_case_id', 'in', trx.selectFrom('discord_parse_cases').select('id').where('draft_id', '=', draftId))
      .where('status', '=', 'update_existing')
      .where(sql<boolean>`signals_json ->> ${CLAIM_PENDING_KEY} = 'true'`)
      .where('updated_at', '<', new Date(Date.now() - STALE_CLAIM_MS))
      .executeTakeFirst();
    return Number(result.numUpdatedRows) > 0;
  });
}

// Decisão já gravada pelo admin para o par mesa x rascunho, em qualquer caso de parse do rascunho:
// reparse grava caso novo e não pode apagar a decisão anterior. Com parseCaseId, só aquele caso.
// Por padrão só vale decisão de reimportação de mesa arquivada: decisão genérica do scan (mesmo par) não
// autoriza descartar nem atualizar. anyKind só no caminho de mesa ativa, que só cria mesa separada.
// Só conta decisão humana (reviewed_at preenchido): irmão fechado automaticamente vem com reviewed_at NULL
// e não é decisão. NULLS LAST sozinho não bastaria, porque o filtro é o que impede a leitura.
async function findDraftReimportDecision(
  draftId: string,
  tableId: string,
  parseCaseId?: string,
  anyKind = false,
): Promise<DraftReimportDecisionRow | null> {
  let query = db
    .selectFrom('table_duplicate_candidates as candidate')
    .innerJoin('discord_parse_cases as parse_case', 'parse_case.id', 'candidate.candidate_parse_case_id')
    .select(['candidate.status', 'candidate.candidate_parse_case_id as parse_case_id', 'candidate.signals_json', 'candidate.updated_at'])
    .where('parse_case.draft_id', '=', draftId)
    .where('candidate.table_id', '=', tableId)
    .where('candidate.status', '<>', 'candidate')
    .where('candidate.reviewed_at', 'is not', null);
  if (!anyKind) query = query.where(sql<boolean>`candidate.signals_json ->> 'kind' = 'reimport_archived'`);
  if (parseCaseId) query = query.where('candidate.candidate_parse_case_id', '=', parseCaseId);
  const row = await query.orderBy('candidate.reviewed_at', 'desc').limit(1).executeTakeFirst();
  return row
    ? { status: row.status, parseCaseId: row.parse_case_id as string, claimPending: isClaimPending(row.signals_json), updatedAt: row.updated_at }
    : null;
}

// Decisão de reimportação de mesa arquivada: linha em table_duplicate_candidates (draft x mesa arquivada),
// com kind marcado para a decisão do admin aplicar o efeito certo. Não sobrescreve decisão já tomada.
// Lê o status depois do upsert. Devolve 'update' ("Atualizar existente") ou 'separate' ("Não é duplicata":
// o sync cria mesa nova, a arquivada não muda). Qualquer outra decisão (ou ausência) lança erro.
// `table` com source_id !== sourceId é a própria mesa nova: não cria outra por cima dela.
// Claim de "Atualizar existente" pendente, sem decisão explícita: sync comum não consome. Claim velho (processo
// caiu no meio) volta a candidato pendente comum, e o admin pode decidir de novo. Claim recente: recusa.
async function settlePendingClaimForSync(
  draftId: string,
  table: { id: string; title: string },
  decision: DraftReimportDecisionRow,
): Promise<void> {
  const stale = Date.now() - decision.updatedAt.getTime() > STALE_CLAIM_MS;
  if (!stale || !(await releaseStaleReimportClaim(draftId, table.id))) {
    throw new DraftStateError(`A decisão desta reimportação de "${table.title}" ainda está sendo aplicada. Nada foi alterado; sincronize de novo em instantes.`);
  }
}

// Grava (ou reabre, se estava fechado pelo irmão) o candidato de reimportação do caso de parse deste rascunho,
// e devolve a linha como ficou. Sem caso de parse gravável, recusa antes de qualquer escrita de candidato.
async function upsertReimportCandidate(
  draft: { id: string; status: string },
  table: { id: string; title: string },
  payload: ImportTableDraft,
  messageRow: Record<string, unknown>,
  messageFk: string,
  isSeparate: boolean,
): Promise<DraftReimportDecisionRow | null> {
  const parseCaseId = await ensureDraftParseCase(draft, payload, messageRow, messageFk);
  if (!parseCaseId) {
    throw new DraftStateError(`A mensagem desta mesa já virou a mesa arquivada "${table.title}". Nada foi alterado, e o caso não pôde ser registrado. Sincronize de novo.`);
  }

  const signals = { kind: 'reimport_archived', draft_id: draft.id, separate_table: isSeparate };
  // Unique (table_id, candidate_parse_case_id): linha genérica do scan no mesmo par é tomada pela reimportação
  // (vira candidate, sem a decisão genérica). Linha de reimportação já decidida fica como está.
  await db
    .insertInto('table_duplicate_candidates')
    .values({ table_id: table.id, candidate_parse_case_id: parseCaseId, score: 1, signals_json: signals })
    .onConflict((oc) => oc.columns(['table_id', 'candidate_parse_case_id']).where('candidate_parse_case_id', 'is not', null)
      .doUpdateSet({ signals_json: signals, status: 'candidate', reviewed_by: null, reviewed_at: null, updated_at: new Date() })
      // reviewed_at NULL = fechado automaticamente pelo irmão (não é decisão): volta a pendente para o admin decidir.
      .where(sql<boolean>`(table_duplicate_candidates.signals_json ->> 'kind') IS DISTINCT FROM 'reimport_archived' OR table_duplicate_candidates.status = 'candidate' OR table_duplicate_candidates.reviewed_at IS NULL`))
    .execute();

  const row = await db
    .selectFrom('table_duplicate_candidates')
    .select(['status', 'signals_json', 'updated_at'])
    .where('table_id', '=', table.id)
    .where('candidate_parse_case_id', '=', parseCaseId)
    .executeTakeFirst();
  return row ? { status: row.status, parseCaseId, claimPending: isClaimPending(row.signals_json), updatedAt: row.updated_at } : null;
}

async function recordArchivedReimportDecision(
  draft: { id: string; status: string },
  payload: ImportTableDraft,
  messageRow: Record<string, unknown>,
  table: { id: string; title: string; source_id: string | null },
  sourceId: string,
  messageFk: string,
  explicit?: SyncReimportDecision,
): Promise<'update' | 'separate'> {
  // separate_table: a arquivada é a mesa nova criada por "Não é duplicata" (não a original). Avisa o admin no painel.
  const isSeparate = table.source_id !== sourceId;

  // Decisão já gravada vence sobre o caso mais novo: reparse cria caso sem decisão e não pode reabrir o aviso.
  let decision = await findDraftReimportDecision(draft.id, table.id, explicit?.parseCaseId);
  if (!decision && explicit) {
    throw new DraftStateError(`A decisão desta reimportação de "${table.title}" não está registrada. Nada foi alterado.`);
  }
  if (decision?.claimPending && !explicit) {
    await settlePendingClaimForSync(draft.id, table, decision);
    decision = null;
  }
  decision ??= await upsertReimportCandidate(draft, table, payload, messageRow, messageFk, isSeparate);

  switch (decision?.status) {
    case 'update_existing':
      return 'update';
    case 'confirmed_duplicate':
      await rejectDraftsWithFeedback([draft.id], null, 'archived_duplicate');
      throw new DraftStateError(`A mensagem desta mesa já virou a mesa arquivada "${table.title}". A decisão "Confirmar duplicata" já foi registrada: o rascunho foi descartado. Nada foi alterado na mesa.`);
    case 'rejected_duplicate':
      if (table.source_id !== sourceId) {
        throw new DraftStateError(`A mesa nova desta mensagem ("${table.title}") está arquivada. Desarquive-a para sincronizar, ou decida "Atualizar existente" para aplicar nela. Nada foi alterado.`);
      }
      return 'separate';
    default:
      // Mesa nova arquivada: "Não é duplicata" não cria outra (ver case 'rejected_duplicate'); o aviso não pode prometer isso.
      if (isSeparate) {
        throw new DraftStateError(`A mesa nova desta mensagem ("${table.title}") está arquivada. Desarquive-a para sincronizar, ou decida "Atualizar existente" para aplicar nela. Nada foi alterado.`);
      }
      throw new ArchivedTableDecisionError(table.id, table.title);
  }
}

// Lançado dentro da transação de UPDATE quando a mesa foi arquivada entre a checagem e o UPDATE:
// o rollback desfaz tudo que a transação faria antes da checagem.
class ArchivedRaceError extends Error {}

interface FinalizeSyncedDraftInput {
  draftId: string;
  tableId: string;
  payload: ImportTableDraft;
  imageUpload: { status: DiscordImageUploadStatus | null; attempts: number; error: string | null };
  /** Corrida perdida com capa não usada: o handle fica no rascunho até a destruição (job ou pós-commit). */
  keepCoverHandle: boolean;
  messageTable: keyof Database;
  messageId: string;
}

// Finalização do rascunho, da mensagem de origem e do shadow, dentro da transação que escreveu a mesa.
async function finalizeSyncedDraft(trx: Transaction<Database>, input: FinalizeSyncedDraftInput): Promise<void> {
  await trx
    .updateTable('discord_import_table_drafts')
    .set({
      status: 'synced',
      table_id: input.tableId,
      normalized_payload: input.payload,
      image_upload_status: input.imageUpload.status,
      image_upload_attempts: input.imageUpload.attempts,
      image_upload_last_error: input.imageUpload.error,
      image_upload_last_at: input.imageUpload.status ? new Date() : null,
      // WS1: imagem já consumida pela mesa, sai do escopo de órfãs. Corrida perdida: handle fica até a destruição.
      ...(input.keepCoverHandle ? {} : { cover_public_id: null }),
      updated_at: new Date(),
    })
    .where('id', '=', input.draftId)
    .execute();

  await trx
    .updateTable(input.messageTable)
    .set({ status: 'synced', updated_at: new Date() } as never)
    .where(sql.ref('id'), '=', input.messageId)
    .execute();

  // Codex P2 (T-G7): fecha o outcome real da decisão shadow (no-op p/ inbox, sem linha shadow).
  await trx
    .updateTable('discord_shadow_decisions')
    .set({ actual_outcome: 'synced', actual_at: new Date() })
    .where('draft_id', '=', input.draftId)
    .where('actual_outcome', 'is', null)
    .execute();
}

export async function syncDraftToTable(
  draftId: string,
  config: SyncDraftCoreConfig,
  options: SyncDraftOptions = {},
): Promise<{ tableId: string; created: boolean }> {
  const draft = await db
    .selectFrom('discord_import_table_drafts')
    .selectAll()
    .where('id', '=', draftId)
    .executeTakeFirst();

  if (!draft) throw new DraftNotFoundError(draftId);
  if (draft.status === 'synced') {
    if (!draft.table_id) throw new DraftStateError(`Draft ${draftId} marcado como synced mas sem table_id.`);
    return { tableId: draft.table_id, created: false };
  }
  if (draft.status === 'rejected')     throw new DraftStateError(`Draft ${draftId} foi rejeitado e não pode ser sincronizado.`);
  if (draft.status !== 'ready')     throw new DraftStateError(`Draft ${draftId} precisa estar com status ready antes de sincronizar.`);

  if (config.requireFk) {
    const fkValue = (draft as Record<string, unknown>)[config.messageFk];
    if (!fkValue) {
      throw new DraftStateError(`Draft ${draftId} não é de ${config.sourceName} (${config.messageFk} nulo).`);
    }
  }

  const messageId = (draft as Record<string, unknown>)[config.messageFk] as string;
  // messageTable é dinâmico (keyof Database resolvido em runtime pelo caller via config),
  // então Kysely não consegue inferir estaticamente as colunas da tabela aqui — cast pontual
  // do query builder, não de `db`, mantendo o restante da cadeia tipado.
  const message = await db
    .selectFrom(config.messageTable)
    .selectAll()
    .where(sql.ref('id'), '=', messageId)
    .executeTakeFirst();

  const messageRow = message as Record<string, unknown> | undefined;
  if (!messageRow) throw new DraftStateError(`Mensagem referenciada pelo draft ${draftId} não encontrada.`);

  let payload = normalizeImportTableDraft(draft.normalized_payload ?? draft.parsed_payload);
  if (!payload?.table) throw new DraftStateError(`Draft ${draftId} sem payload válido para sincronização.`);

  const missingFields = validateDraftForSync(payload);
  if (missingFields.length > 0) {
    throw new config.ValidationError(missingFields);
  }

  const gmName = config.getGmName(payload);

  // CHECK tables_announcer_requires_name (Postgres): publisher_role='announcer'
  // (sempre, nesse pipeline) exige actual_gm_name não-nulo com >=2 chars após
  // trim. gmName vem de raw_gm_name (texto ou edição do editor), que não é validado antes. Sem esse
  // check, insert quebrava com 500 do Postgres em vez de 422 com mensagem
  // clara (achado do mantenedor 2026-07-08, mesma classe do bug age_rating).
  // Conta code points como o `char_length` do Postgres: "𝑻".length é 2 em JS e 1 no banco.
  // Spec 108 §7.5: sem nome válido, só passa com a marca explícita `gm_omitted` (opção do editor).
  if (!resolveAnnouncerGm(gmName, payload.table.gm_omitted === true)) {
    throw new config.ValidationError(['gm_name']);
  }

  const contacts = extractContacts(payload);
  const schedules = extractSchedules(payload);

  const sourceId = config.getSourceId(messageRow);
  const sourceUrl = config.getSourceUrl(messageRow);

  // Mesa nova de "Não é duplicata" tem source_id derivado da mensagem (separateTableSourceId) e vence a
  // arquivada na consulta: re-sync cai na nova, nunca na arquivada nem numa terceira. Uma consulta só.
  const separateSourceId = separateTableSourceId(sourceId);
  const existingTable = await db
    .selectFrom('tables')
    .select(['id', 'title', 'archived_at', 'source_id'])
    .where('source_id', 'in', [sourceId, separateSourceId])
    .orderBy(sql<boolean>`source_id = ${separateSourceId}`, 'desc')
    .limit(1)
    .executeTakeFirst();

  // "Atualizar existente" foi decidido para uma mesa específica: se o alvo achado agora é outra (ou não existe),
  // recusa antes de qualquer escrita. Re-sync sem decisão não passa por aqui e segue preferindo a mesa separada.
  if (options.reimportDecision?.mode === 'update' && existingTable?.id !== options.reimportDecision.tableId) {
    throw new DraftStateError('A mesa alvo desta decisão mudou (a mensagem agora aponta para outra mesa). Nada foi alterado; decida de novo.');
  }

  // Mesa arquivada da mesma mensagem: aviso + decisão do admin, sem UPDATE silencioso.
  // Antes do upload da capa: a recusa não altera o rascunho nem gasta upload no Cloudinary.
  let acceptArchived = options.acceptArchivedUpdate === true || options.reimportDecision?.mode === 'update';
  let createSeparate = false;
  if (existingTable?.archived_at && !acceptArchived) {
    const explicitSeparate = options.reimportDecision?.mode === 'separate' ? options.reimportDecision : undefined;
    const outcome = await recordArchivedReimportDecision(draft, payload, messageRow, existingTable, sourceId, config.messageFk, explicitSeparate);
    if (outcome === 'separate') createSeparate = true;
    // Só chega aqui com a decisão "Atualizar existente" já gravada pelo admin.
    else acceptArchived = true;
  } else if (existingTable && !acceptArchived && existingTable.source_id === sourceId) {
    // Original ativa com "Não é duplicata" já gravado para este rascunho (sync posterior, ou original desarquivada):
    // a original não é sobrescrita; a mesa nova separada é criada. Lê qualquer tipo de decisão: só cria mesa separada.
    const decided = await findDraftReimportDecision(draft.id, existingTable.id, undefined, true);
    if (decided?.status === 'rejected_duplicate') createSeparate = true;
  }

  const imageUpload = await uploadCoverForDraft(draftId, payload, draft.image_upload_attempts ?? 0);
  payload = imageUpload.payload;
  const coverUrl = imageUpload.coverUrl;

  // REV-026: persiste o cover_public_id ANTES da etapa de sync, que ainda pode
  // falhar. Sem isso, uma falha entre o upload e a transação final deixaria o
  // asset Cloudinary órfão sem handle — o cron de limpeza (TTL 30d) não o
  // encontraria. A transação final zera cover_public_id ao consumir a imagem.
  if (imageUpload.coverPublicId) {
    await updateDraftImageUploadState(
      draftId,
      payload,
      imageUpload.status ?? 'success',
      imageUpload.attempts,
      imageUpload.error,
      imageUpload.coverPublicId,
    );
  }

  let tableId: string;
  let created: boolean;
  // Só a corrida perdida deixa a capa desta rodada sem uso (update e criação consomem a capa na mesa).
  let unusedCoverPublicId: string | null = null;

  if (existingTable && !createSeparate) {
    tableId = existingTable.id;
    created = false;

    try {
      // Mesa, contatos, horários, rascunho, mensagem e claim: uma transação só. Se algo lançar, nada foi gravado.
      await db.transaction().execute(async (trx) => {
        if (!payload.table.title) throw new config.ValidationError(['title']);
        await lockReimportClaim(trx, draftId, tableId);
        // Mesa arquivada só é atualizada com a decisão ainda válida, revalidada sob o mesmo lock do claim.
        if (acceptArchived) await assertArchivedUpdateStillDecided(trx, draftId, tableId, options.reimportDecision?.parseCaseId);
        // Achado do mantenedor (2026-07-13): ressincronizar um draft já vinculado
        // a uma mesa PUBLICADA (status !== 'draft') resetava ela pra 'draft'
        // incondicionalmente — mesa some da listagem pública sem aviso. Status
        // só é forçado pra 'draft' se JÁ FOR 'draft' no momento do UPDATE em si
        // (CASE no SQL, não um snapshot lido antes da transação) — evita
        // sobrescrever com valor obsoleto uma transição concorrente de status
        // que tenha ocorrido entre o SELECT e este UPDATE (achado bot review
        // 2026-07-13).
        // Guarda archived_at: mesa arquivada entre a checagem acima e este UPDATE não é sobrescrita sem decisão.
        const updated = await trx
          .updateTable('tables')
          .set({
            ...buildTableDraftFields(payload, gmName, coverUrl),
            // Coluna legada: o INSERT usa o DEFAULT 0, mas o UPDATE preservaria um `slots_filled`
            // antigo acima do novo `slots_total` e o CHECK `slots_filled_valid` barraria o sync.
            slots_filled: 0,
            status: sql`CASE WHEN status = 'draft' THEN 'draft' ELSE status END`,
            updated_at: new Date(),
          })
          .where('id', '=', tableId)
          .$if(!acceptArchived, (qb) => qb.where('archived_at', 'is', null))
          .executeTakeFirst();
        // Zero linhas = a mesa foi arquivada na corrida: lança antes dos DELETEs de contatos/horários (rollback).
        if (Number(updated.numUpdatedRows) === 0) throw new ArchivedRaceError();

        await trx.deleteFrom('table_contacts').where('table_id', '=', tableId).execute();
        const uniqueContacts = contacts.filter(
          (c, i, arr) => arr.findIndex((x) => x.channel === c.channel && x.value === c.value) === i
        );
        if (uniqueContacts.length > 0) {
          await trx
            .insertInto('table_contacts')
            .values(uniqueContacts.map((c, i) => ({ ...c, table_id: tableId, sort_order: i })))
            .execute();
        }

        await trx.deleteFrom('table_schedules').where('table_id', '=', tableId).execute();
        if (schedules.length > 0) {
          await trx
            .insertInto('table_schedules')
            .values(schedules.map((s, i) => ({ ...s, table_id: tableId, sort_order: i })))
            .execute();
        }

        await completeReimportClaim(trx, draftId, tableId);
        await finalizeSyncedDraft(trx, {
          draftId,
          tableId,
          payload,
          imageUpload,
          keepCoverHandle: false,
          messageTable: config.messageTable,
          messageId: String(messageRow.id),
        });
      });
    } catch (error: unknown) {
      if (!(error instanceof ArchivedRaceError)) throw error;
      await recordArchivedReimportDecision(draft, payload, messageRow, existingTable, sourceId, config.messageFk);
      // Decisão "Atualizar existente" já existia: o UPDATE não pode ser repetido sem nova chamada.
      throw new DraftStateError(`A mesa "${existingTable.title}" foi arquivada durante a sincronização. Nada foi alterado; sincronize de novo.`);
    }
  } else {
    if (!payload.table.title) throw new config.ValidationError(['title']);
    const slug = TableService.generateSlug(payload.table.title);
    const tableData = buildTableData(payload, {
      sourceId: createSeparate ? separateSourceId : sourceId,
      sourceUrl,
      gmName,
    }, slug, coverUrl);
    // Duas sincronizações da mesma mensagem (duplo clique, dois admins) passariam pelo lookup vazio e criariam
    // duas mesas: source_id não é único. O lock por mensagem serializa a criação; quem espera refaz o lookup e
    // vincula a mesa que a outra criou (mesmo efeito do retry sequencial). A inserção roda nesta mesma transação,
    // então o lock só solta no commit, com a mesa visível. Upload já foi feito acima.
    // Mesma transação do lock: a mesa criada (ou a vencedora da corrida) e a finalização do rascunho saem juntas.
    const placed = await db.transaction().execute(async (trx) => {
      const lockKey = `mesas:table-sync:${sourceId}`;
      await trx
        .selectNoFrom(sql`pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`.as('lock'))
        .execute();
      const raced = await trx
        .selectFrom('tables')
        .select(['id', 'archived_at', 'cover_url'])
        .where('source_id', 'in', createSeparate ? [separateSourceId] : [sourceId, separateSourceId])
        .executeTakeFirst();
      let result: { id: string; created: boolean; coverUrl: string | null };
      if (raced) {
        if (raced.archived_at) throw new DraftStateError(`A mesa desta mensagem foi arquivada durante a sincronização. Nada foi alterado; sincronize de novo.`);
        result = { id: raced.id, created: false, coverUrl: raced.cover_url ?? null };
      } else {
        // Mesma transação do lock: sem conexão extra enquanto o lock é segurado (pool não pode travar).
        const inserted = await TableRepository.createTableWithRelations(tableData, contacts, schedules, trx);
        result = { id: inserted.id, created: true, coverUrl };
      }
      // Corrida perdida: a mesa já mostra a capa de quem criou. A capa desta rodada só é destruída se for outro asset;
      // se for o mesmo (hash igual, overwrite:false), é a capa da mesa e o handle sai do rascunho.
      const unusedCover = !result.created && imageUpload.coverPublicId !== null && !isSameCoverAsset(result.coverUrl, {
        url: imageUpload.coverUrl,
        public_id: imageUpload.coverPublicId,
      })
        ? imageUpload.coverPublicId
        : null;
      await finalizeSyncedDraft(trx, {
        draftId,
        tableId: result.id,
        payload: result.created ? payload : withCoverUrl(payload, result.coverUrl),
        imageUpload,
        keepCoverHandle: unusedCover !== null,
        messageTable: config.messageTable,
        messageId: String(messageRow.id),
      });
      return { ...result, unusedCover };
    });
    tableId = placed.id;
    created = placed.created;
    if (!created) {
      // Mesa de quem ganhou a corrida: o rascunho fica com a capa dela.
      payload = withCoverUrl(payload, placed.coverUrl);
      unusedCoverPublicId = placed.unusedCover;
    }
  }

  // Pós-commit: nada daqui desfaz o que a transação gravou. Falha só registra; o handle fica para a retentativa do job.
  if (unusedCoverPublicId) {
    await destroyUnusedCover(draftId, unusedCoverPublicId).catch((error: unknown) => {
      console.error('[discord-sync] falha ao destruir capa não usada; handle mantido', { draftId, error });
    });
  }

  if (imageUpload.status && imageUpload.status !== 'success') {
    await notifyAdminsAboutImageFailure(tableId, payload.table.title ?? 'Mesa sem título', imageUpload.status, imageUpload.error).catch((error: unknown) => {
      console.error('[discord-sync] notificação de falha de imagem não enviada', { draftId, error });
    });
  }

  await recordParseFeedback({
    draftId,
    feedbackType: 'publish',
    beforeValue: draft.status,
    afterValue: 'synced',
    reason: created ? 'sync_created_table' : 'sync_updated_table',
    scope: extractDraftScope(payload),
    adminUserId: null,
  });

  return { tableId, created };
}
