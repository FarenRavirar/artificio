import { ColumnType, Generated, Insertable, Selectable, Updateable } from 'kysely';
import type { ChangelogEntry } from '@artificio/changelog';
import type { ContactChannel } from '../utils/contactUrls.js';

export type UserRole = 'visitor' | 'player' | 'gm' | 'admin';
export type SystemNodeType = 'system' | 'edition' | 'variant';
export type AuthProvider = 'google' | 'discord';
export type ExperienceLevelPlayer = 'iniciante' | 'intermediario' | 'veterano';
export type PreferredTime = 'manha' | 'tarde' | 'noite';
export type PricingPreference = 'free' | 'paid' | 'both';
export type UserSystemType = 'favorite' | 'gm';

export interface UsersTable {
  id: Generated<string>;
  google_id: string;
  email: string;
  username: string | null;
  location: string | null;
  role: Generated<UserRole>;
  refresh_token: string | null;
  privacy_public: Generated<boolean>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export type User = Selectable<UsersTable>;
export type NewUser = Insertable<UsersTable>;
export type UserUpdate = Updateable<UsersTable>;

export interface AuthProvidersTable {
  id: Generated<string>;
  user_id: string;
  provider: AuthProvider;
  provider_user_id: string;
  provider_data: unknown | null;
  created_at: Generated<Date>;
}

export type AuthProvider_Record = Selectable<AuthProvidersTable>;
export type NewAuthProvider = Insertable<AuthProvidersTable>;
export type AuthProviderUpdate = Updateable<AuthProvidersTable>;

export interface ProfilesTable {
  id: Generated<string>;
  user_id: string;
  display_name: string;
  bio: string | null;
  avatar_url: string | null;
  /** JSONB: idem `gm_profiles.avatar_crop_data` — escrita serializada (ver `db/jsonb.ts`). */
  avatar_crop_data: ColumnType<{ x: number; y: number; width: number; height: number } | null, string | null, string | null>;
  avatar_width: number | null;
  avatar_height: number | null;
  languages: Generated<string[]>;
  tags: Generated<string[]>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export type Profile = Selectable<ProfilesTable>;
export type NewProfile = Insertable<ProfilesTable>;

export interface UserPreferencesTable {
  id: Generated<string>;
  user_id: string;
  systems: Generated<string[]>;
  tags: Generated<string[]>;
  languages: Generated<string[]>;
  platforms: Generated<string[]>;
  weekdays: Generated<number[]>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export type UserPreference = Selectable<UserPreferencesTable>;
export type NewUserPreference = Insertable<UserPreferencesTable>;
export type UserPreferenceUpdate = Updateable<UserPreferencesTable>;

export interface PlayerProfilesTable {
  user_id: string;
  experience_level: ExperienceLevelPlayer | null;
  playstyle: unknown | null; // JSONB: { combat: number, roleplay: number, exploration: number, strategy: number }
  preferred_days: string[] | null;
  preferred_time: PreferredTime | null;
  pricing_preference: PricingPreference | null;
  updated_at: Generated<Date>;
}

export type PlayerProfile = Selectable<PlayerProfilesTable>;
export type NewPlayerProfile = Insertable<PlayerProfilesTable>;
export type PlayerProfileUpdate = Updateable<PlayerProfilesTable>;

export interface UserSystemsTable {
  id: Generated<string>;
  user_id: string;
  system_id: string;
  type: UserSystemType;
  created_at: Generated<Date>;
}

export type UserSystem = Selectable<UserSystemsTable>;
export type NewUserSystem = Insertable<UserSystemsTable>;
export type UserSystemUpdate = Updateable<UserSystemsTable>;

export interface GmProfilesTable {
  id: Generated<string>;
  user_id: string;
  slug: string;
  nickname: string | null;
  bio_long: string | null;
  avatar_url: string | null;
  /**
   * JSONB: sai do banco parseado, entra serializado. O `ColumnType` obriga o
   * `JSON.stringify` na escrita — mesmo padrão de `notification_outbox.snapshot`.
   * Com o tipo antigo (objeto cru dos dois lados) esquecer de serializar
   * compilava e o driver `pg` mandava `[object Object]` ao Postgres.
   */
  avatar_crop_data: ColumnType<{ x: number; y: number; width: number; height: number } | null, string | null, string | null>;
  avatar_width: number | null;
  avatar_height: number | null;
  banner_url: string | null;
  banner_crop_data: ColumnType<{ x: number; y: number; width: number; height: number } | null, string | null, string | null>;
  banner_width: number | null;
  banner_height: number | null;
  languages: Generated<string[]>;
  specialties: Generated<string[]>;
  badges: Generated<string[]>;
  tables_count: Generated<number>;
  avg_rating: number | null;
  reviews_count: Generated<number>;
  // Discord
  discord_connected: Generated<boolean>;
  discord_username: string | null;
  discord_id: string | null;
  // Selo Covil (controlado por admin)
  covil_verified: Generated<boolean>;
  covil_verified_at: Date | null;
  covil_verified_by: string | null;
  // Experiência e monetização
  experience_years: number | null;
  average_price: number | null;
  // Estilo de mestria (JSONB)
  gm_style: ColumnType<unknown, string | null, string | null>; // { narrative, tactical, sandbox, railroad }
  tools: ColumnType<unknown, string | null, string | null>; // string[] - ["Foundry VTT", "Discord"]
  game_format: ColumnType<unknown, string | null, string | null>; // { session_length, frequency, group_size }
  // Perfil público v2
  tagline: string | null;
  promo_badge_text: string | null;
  selling_points: ColumnType<unknown, string | undefined, string | undefined>; // Array<{ icon, title, description, highlight? }>
  closed_group_enabled: Generated<boolean>;
  closed_group_systems: Generated<string[]>; // UUID[]
  closed_group_description: string | null;
  closed_group_min_price_cents: number | null;
  preferred_vtt_platforms: Generated<string[]>; // UUID[] - VTT platforms que o mestre usa/prefere
  /** UUID[] - communication_platforms do mestre (Discord, Meet, Teams). Par
      simétrico de `preferred_vtt_platforms` (migration_166). */
  preferred_communication_platforms: Generated<string[]>;
  contact_methods: ColumnType<unknown, string | undefined, string | undefined>; // Array<{ channel, value, label?, discord_server_url? }>
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export type GmProfile = Selectable<GmProfilesTable>;
export type NewGmProfile = Insertable<GmProfilesTable>;
export type GmProfileUpdate = Updateable<GmProfilesTable>;

export interface SystemsTable {
  id: Generated<string>;
  name: string;
  name_pt: string | null;
  slug: string;
  description: string | null;
  parent_id: string | null;
  node_type: Generated<SystemNodeType>;
  depth: Generated<number>;
  path_slug: string | null;
  logo_filename: string | null;
  website_url: string | null;
  catalog_source: Generated<'central' | 'beta'>;
  catalog_status: Generated<'active' | 'archived' | 'merged'>;
  merged_into_id: string | null;
  central_version: number | null;
  central_synced_at: Date | null;
  created_at: Generated<Date>;
}

export interface SystemAliasesTable {
  id: Generated<string>;
  system_id: string;
  alias: string;
  alias_slug: string;
  is_official: Generated<boolean>;
  created_at: Generated<Date>;
}

export interface TagsTable {
  id: Generated<string>;
  name: string;
  slug: string;
  created_at: Generated<Date>;
}

export interface PlatformsTable {
  id: Generated<string>;
  name: string;
  slug: string;
  created_at: Generated<Date>;
}

export interface ScenariosTable {
  id: Generated<string>;
  name: string;
  name_pt: string | null;
  slug: string;
  description: string | null; // Migration 107
  subgenres: Generated<string[]>;
  created_at: Generated<Date>;
}

export type Scenario = Selectable<ScenariosTable>;
export type NewScenario = Insertable<ScenariosTable>;
export type ScenarioUpdate = Updateable<ScenariosTable>;

// Scenario Aliases (Migration 107)
export interface ScenarioAliasesTable {
  id: Generated<string>;
  scenario_id: string;
  alias: string;
  alias_slug: string;
  is_official: Generated<boolean>;
  created_at: Generated<Date>;
}

export type ScenarioAlias = Selectable<ScenarioAliasesTable>;
export type NewScenarioAlias = Insertable<ScenarioAliasesTable>;
export type ScenarioAliasUpdate = Updateable<ScenarioAliasesTable>;


export type TableStatus = 'draft' | 'active' | 'full' | 'cancelled' | 'ended' | 'pending_review';
export type TableType = 'campanha' | 'one-shot' | 'oneshot-serie' | 'aberta';
export type TableAudience = 'livre' | 'adultos';
export type TableModality = 'online' | 'presencial' | 'hibrida';
export type PriceType = 'gratuita' | 'paga';
export type PriceFrequency = 'sessao' | 'mes' | 'campanha';
export type ExperienceLevel = 'todos' | 'iniciante' | 'intermediario' | 'veterano';
export type PublisherRole = 'gm' | 'announcer';
export type TableContactChannel = 'whatsapp' | 'discord' | 'phone' | 'email' | 'facebook' | 'instagram' | 'form';
export type TableOrigin = 'manual' | 'imported';


export interface TablesTable {
  id: Generated<string>;
  slug: string;
  gm_id: string | null;
  system_id: string | null;
  scenario_id: string | null;
  custom_scenario: string | null;
  title: string;
  description: string | null;
  cover_url: string | null;
  status: Generated<TableStatus>;
  type: TableType;
  audience: Generated<TableAudience>;
  age_rating: 'livre' | '+10' | '+12' | '+14' | '+16' | '+18' | null;
  modality: Generated<TableModality>;
  // VTT Platform (Migration 006)
  vtt_platform_id: string | null; // Referência à vtt_platforms
  game_platform_custom: string | null; // Texto livre quando seleciona "Personalizado"
  game_platform_legacy: string | null; // Backup do campo antigo
  game_platform: string | null; // DEPRECATED: Manter por compatibilidade temporária
  communication_platform_id: string | null; // Referência à communication_platforms (Migration 105)
  communication_platform: string | null; // DEPRECATED: fallback legado de texto livre
  price_type: Generated<PriceType>;
  price_value: number | null;
  price_value_monthly: number | null; // Valor individual por sessão no pacote mensal (opcional, mesa paga)
  accepts_donations: Generated<boolean>; // Doações (exclusivo de mesa gratuita; regra de schema no Zod)
  suggested_donation_value: number | null; // Valor sugerido por sessão (opcional; exige accepts_donations)
  price_frequency: PriceFrequency | null;
  slots_total: Generated<number>;
  slots_filled: Generated<number>;
  slots_open: Generated<number>; // REQ-02: Vagas abertas para recrutamento
  language: Generated<string>;
  experience_level: Generated<ExperienceLevel>;
  // Espelha o enum Postgres `table_level`, cujos 4 rotulos foram medidos em
  // producao (pg_enum): iniciante, intermediario, avancado, todos. 'todos' e
  // o proprio DEFAULT da coluna e faltava aqui, o que fazia o valor default do
  // banco nao compilar no TS.
  table_level: 'iniciante' | 'intermediario' | 'avancado' | 'todos' | null;
  starts_at: Date | null;
  schedule_day_status: Generated<ScheduleDefinitionStatus>;
  schedule_time_status: Generated<ScheduleDefinitionStatus>;
  schedule_day_hint: DayOfWeek | null;
  schedule_time_hint: string | null;
  city: string | null;
  state: string | null;
  content_warnings: Generated<string[]>;
  safety_tools: Generated<string[]>;
  source_url: string | null;
  source_id: string | null;
  origin: Generated<TableOrigin>;
  featured: Generated<boolean>;
  publisher_role: Generated<PublisherRole>;
  actual_gm_name: string | null;
  gm_omitted: Generated<boolean>;
  is_ddal: Generated<boolean>;
  ddal_code: string | null;
  ddal_name: string | null;
  ddal_tier: number | null;
  ddal_season: string | null;
  ddal_duration: string | null;
  ddal_format: string | null;
  ddal_org_code: string | null;
  ddal_setting: string | null;
  ddal_rules_notes: string | null;
  is_covil: Generated<boolean>;
  // T7.2 (spec 096): `imported_expires_at` foi removida daqui — a coluna não
  // existe no banco desde a migration_99 (`DROP COLUMN IF EXISTS`), medido em
  // produção pelo `information_schema`. Declará-la no tipo do Kysely deixava um
  // SELECT/INSERT sobre ela compilar e falhar só em runtime.
  rules_notes: string | null;
  banner_url: string | null;
  banner_crop_data: { x: number; y: number; width: number; height: number } | null;
  banner_width: number | null;
  banner_height: number | null;
  master_display_name: string | null;
  campaign_length: string | null;
  level_range: string | null;
  billing_text: string | null;
  session_zero_free: Generated<boolean>;
  synopsis: string | null;
  style_text: string | null;
  listing_excerpt: string | null;
  technical_requirements: string | null;
  requires_pc: Generated<boolean>;
  requires_camera: Generated<boolean>;
  requires_microphone: Generated<boolean>;
  setting_name: string | null;
  setting_styles: string[] | null;
  style_tags: string[] | null;
  synopsis_narrative: string | null;
  benefits_text: string | null;
  features: unknown; // JSONB: string[]
  table_gm_bio: string | null;
  archived_at: Date | null;
  // migration_156: autoria do encerramento, para a tela "Mesa Encerrada".
  // NULL nas mesas encerradas antes de 2026-08-11 — o dado nunca foi gravado.
  archived_by: string | null;
  closed_reason: TableClosedReason | null;
  published_at: Date | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

/**
 * Motivo do encerramento (`migration_156`, CHECK `tables_closed_reason_check`).
 * `auto_expired` cobre importada vencida por tempo; hoje essa expiração é
 * calculada na leitura (`isPublicTable`) e não persistida, então o valor existe
 * para quando houver rotina que a materialize.
 */
export type TableClosedReason = 'gm' | 'admin' | 'auto_expired';

export interface TableContactsTable {
  id: Generated<string>;
  table_id: string;
  channel: TableContactChannel;
  value: string;
  label: string | null;
  discord_server_url: string | null;
  sort_order: Generated<number>;
  created_at: Generated<Date>;
}

export type DayOfWeek = 'segunda' | 'terça' | 'quarta' | 'quinta' | 'sexta' | 'sábado' | 'domingo';
export type ScheduleFrequency = 'semanal' | 'quinzenal' | 'mensal' | 'avulsa';
export type ScheduleDefinitionStatus = 'defined' | 'to_define';

export interface TableSchedulesTable {
  id: Generated<string>;
  table_id: string;
  day_of_week: DayOfWeek;
  start_time: string; // TIME stored as string "HH:MM:SS"
  end_time: string | null;
  frequency: ScheduleFrequency;
  slots_per_session: number | null;
  is_ongoing: Generated<boolean>;
  notes: string | null;
  sort_order: Generated<number>;
  created_at: Generated<Date>;
}

export type TableSchedule = Selectable<TableSchedulesTable>;
export type NewTableSchedule = Insertable<TableSchedulesTable>;
export type TableScheduleUpdate = Updateable<TableSchedulesTable>;

export interface SettingStyleSuggestionsTable {
  id: Generated<string>;
  setting_name: string;
  suggested_styles: string[];
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export type SettingStyleSuggestion = Selectable<SettingStyleSuggestionsTable>;
export type NewSettingStyleSuggestion = Insertable<SettingStyleSuggestionsTable>;
export type SettingStyleSuggestionUpdate = Updateable<SettingStyleSuggestionsTable>;



export type SuggestionStatus = 'pending' | 'approved' | 'rejected';

export interface SystemSuggestionsTable {
  id: Generated<string>;
  user_id: string;
  name: string;
  name_pt: string | null;
  node_type: SystemNodeType;
  parent_id: string | null;
  batch_id: string | null;
  batch_index: number | null;
  parent_suggestion_index: number | null;
  description: string | null;
  aliases: string[] | null;
  status: Generated<SuggestionStatus>;
  reviewed_by: string | null;
  reviewed_at: Date | null;
  rejection_reason: string | null;
  user_notified: Generated<boolean>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  // Migration 123 - auditoria de resolucao (Spec 018)
  resolution_type: SuggestionResolutionType | null;
  resolved_system_id: string | null;
  created_system_id: string | null;
  created_alias_id: string | null;
  resolution_notes: string | null;
  resolution_payload: Generated<unknown>; // JSONB
  resolved_at: Date | null;
}

export type SuggestionResolutionType =
  | 'create_system'
  | 'create_child'
  | 'create_chain'
  | 'create_alias'
  | 'merge_existing'
  | 'reject';

export type SystemSuggestion = Selectable<SystemSuggestionsTable>;
export type NewSystemSuggestion = Insertable<SystemSuggestionsTable>;
export type SystemSuggestionUpdate = Updateable<SystemSuggestionsTable>;

export interface ScenarioSuggestionsTable {
  id: Generated<string>;
  user_id: string;
  name: string;
  name_pt: string | null;
  description: string | null;
  aliases: string[] | null;
  subgenres: Generated<string[]>; // Migration 107
  status: Generated<SuggestionStatus>;
  reviewed_by: string | null;
  reviewed_at: Date | null;
  rejection_reason: string | null;
  user_notified: Generated<boolean>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export type ScenarioSuggestion = Selectable<ScenarioSuggestionsTable>;
export type NewScenarioSuggestion = Insertable<ScenarioSuggestionsTable>;
export type ScenarioSuggestionUpdate = Updateable<ScenarioSuggestionsTable>;

// Migration 125: Feedback de desenvolvimento (Spec 022)
export type DevFeedbackKind = 'bug' | 'suggestion';
export type DevFeedbackStatus =
  | 'new' | 'triaged' | 'in_progress' | 'resolved' | 'wont_fix' | 'duplicate';

export interface DevFeedbackTable {
  id: Generated<string>;
  user_id: string | null;
  reporter_role: string | null;
  contact_email: string | null;
  kind: DevFeedbackKind;
  title: string;
  description: string;
  page_url: string | null;
  route_path: string | null;
  page_title: string | null;
  environment: string | null;
  user_agent: string | null;
  viewport: string | null;
  console_errors: ColumnType<unknown[], string, string>;
  network_errors: ColumnType<unknown[], string, string>;
  screenshot_url: string | null;
  status: Generated<DevFeedbackStatus>;
  admin_notes: string | null;
  reviewed_by: string | null;
  reviewed_at: Date | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  // Migration 126 (Spec 024): triagem
  archived_at: Date | null;
  screenshot_public_id: string | null;
  merged_into: string | null;
  merged_sources: ColumnType<unknown[], string | undefined, string>;
  // Migration 168 (spec 106): alerta de fila parada, um por report
  stale_alerted_at: Date | null;
}

export type DevFeedback =Selectable<DevFeedbackTable>;
export type NewDevFeedback = Insertable<DevFeedbackTable>;
export type DevFeedbackUpdate = Updateable<DevFeedbackTable>;

export type NotificationType =
  | 'suggestion_approved' | 'suggestion_rejected' | 'suggestion_edited' | 'system'
  | 'system_suggestion' | 'scenario_suggestion' | 'table_published' | 'member_joined'
  | 'dev_feedback';

export interface NotificationsTable {
  id: Generated<string>;
  user_id: string;
  type: NotificationType;
  title: string;
  message: string;
  link: string | null;
  action_url: string | null; // Migration 106
  metadata: Generated<unknown>; // Migration 106 - JSONB
  read: Generated<boolean>;
  created_at: Generated<Date>;
}

export type Notification = Selectable<NotificationsTable>;
export type NewNotification = Insertable<NotificationsTable>;

/**
 * T7.4b (spec 096, migration_163): fila local de eventos a entregar ao par
 * consolidado do `accounts.` (`POST /internal/v1/notifications/events`). Mesmo
 * desenho que o `downloads` já roda em produção desde a spec 090.
 *
 * A linha entra na MESMA transação da ação de mérito — por isso o aviso não se
 * perde — e o envio HTTP roda fora dela, por isso uma falha de notificação não
 * derruba mais a aprovação da sugestão (eram 7 INSERTs dentro de `trx`).
 */
export interface MesasNotificationOutboxTable {
  id: Generated<string>;
  /** Idempotência do produtor: reenvio no retry vira no-op no `accounts.`. */
  event_id: string;
  event_type: string;
  event_version: Generated<number>;
  subject_type: string;
  subject_id: string;
  canonical_path: string;
  /**
   * JSONB: sai do banco já parseado, entra como string serializada. O
   * `ColumnType` obriga o `JSON.stringify` na escrita — com `unknown` dos dois
   * lados, esquecer de serializar compilava e só falhava no driver. Mesmo padrão
   * de `activity_log.metadata` e `dev_feedback.console_errors`.
   */
  snapshot: ColumnType<Record<string, unknown>, string, string>;
  /** Array de `user_id` resolvido na transação. Idem: parseado na leitura. */
  recipients: ColumnType<string[], string, string>;
  created_at: Generated<Date>;
  delivered_at: Date | null;
  attempt_count: Generated<number>;
  last_error: string | null;
  /** Lease de processamento: impede dois sweeps de entregarem a mesma linha. */
  claimed_until: Date | null;
  /**
   * Backoff: momento a partir do qual a entrada volta a ser elegivel ao sweep.
   * `null` = elegivel agora. Falha de ambiente (5xx/429/rede) adia aqui em vez
   * de gastar `attempt_count`, que so descarta defeito de payload (400/422).
   */
  next_attempt_at: Date | null;
  /**
   * Falhas de ambiente acumuladas. Alimenta so o backoff — o claim nao filtra
   * por ele, entao indisponibilidade longa atrasa a entrega sem nunca descartar.
   */
  transient_count: Generated<number>;
  /**
   * Somente migracao de historico legado: preenchido, a entrega pede ao ingest
   * que o recibo nasca ja lido. `null` no fluxo normal.
   */
  read_at: Date | null;
}

export type MesasNotificationOutbox = Selectable<MesasNotificationOutboxTable>;
export type NotificationUpdate = Updateable<NotificationsTable>;

export interface ActivityLogTable {
  id: Generated<string>;
  actor_id: string | null;
  actor_role: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  entity_label: string | null;
  target_user_id: string | null;
  summary: string;
  metadata: ColumnType<Record<string, unknown>, string, string>;
  created_at: Generated<Date>;
}

export interface UserLinksTable {
  id: Generated<string>;
  user_id: string;
  url: string;
  type: string;
  title: string | null;
  description: string | null;
  embed_url: string | null;
  thumbnail_url: string | null;
  metadata_status: Generated<'pending' | 'success' | 'failed' | 'stale'>;
  metadata_fetched_at: Date | null;
  metadata_last_accessed_at: Generated<Date>;
  metadata_fail_count: Generated<number>;
  metadata_next_retry_at: Date | null;
  sort_order: Generated<number>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export type UserLinks = Selectable<UserLinksTable>;

export interface TableFavoritesTable {
  id: Generated<string>;
  user_id: string;
  table_id: string;
  created_at: Generated<Date>;
}

export type TableFavorites = Selectable<TableFavoritesTable>;

export type TableReportReason = 'golpe' | 'conteudo_inadequado' | 'spam' | 'informacao_falsa' | 'outro';
export type TableReportStatus = 'new' | 'reviewed' | 'dismissed';

export interface TableReportsTable {
  id: Generated<string>;
  table_id: string;
  reporter_user_id: string | null;
  reason: TableReportReason;
  details: string | null;
  status: Generated<TableReportStatus>;
  created_at: Generated<Date>;
}

export type TableReports = Selectable<TableReportsTable>;
export type NewTableReport = Insertable<TableReportsTable>;

export const GM_REVIEW_TAGS = [
  'pontual',
  'bom_narrador',
  'justo_com_regras',
  'cria_bom_ambiente',
  'flexivel_horarios',
  'responde_rapido',
  'organizado',
  'recomendaria',
] as const;
export type GmReviewTag = typeof GM_REVIEW_TAGS[number];

export interface GmReviewsTable {
  id: Generated<string>;
  gm_user_id: string;
  author_user_id: string;
  rating: number;
  tags: string[];
  comment: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export type GmReviews = Selectable<GmReviewsTable>;
export type NewGmReview = Insertable<GmReviewsTable>;

export type NewUserLink = Insertable<UserLinksTable>;
export type UserLinkUpdate = Updateable<UserLinksTable>;

// VTT Platforms (Migration 006)
export interface VttPlatformsTable {
  id: Generated<string>;
  name: string;
  slug: string;
  logo_filename: string | null;
  website_url: string | null;
  is_active: Generated<boolean>;
  sort_order: Generated<number>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  // Requisitos implicados pela plataforma (migration_162, spec 096 R3):
  // alimentam a auto-marcação "com o porquê" no editor de anúncio.
  implies_pc: Generated<boolean>;
  implies_microphone: Generated<boolean>;
  implies_camera: Generated<boolean>;
}

export type VttPlatform = Selectable<VttPlatformsTable>;
export type NewVttPlatform = Insertable<VttPlatformsTable>;
export type VttPlatformUpdate = Updateable<VttPlatformsTable>;

// GM Preferred VTT Platforms (Migration 109) - Tabela de junção
export interface GmPreferredVttPlatformsTable {
  id: Generated<string>;
  gm_profile_id: string;
  vtt_platform_id: string;
  created_at: Generated<Date>;
}

export type GmPreferredVttPlatform = Selectable<GmPreferredVttPlatformsTable>;
export type NewGmPreferredVttPlatform = Insertable<GmPreferredVttPlatformsTable>;

// Communication Platforms (Migration 105)
export interface CommunicationPlatformsTable {
  id: Generated<string>;
  name: string;
  slug: string;
  website_url: string | null;
  is_active: Generated<boolean>;
  sort_order: Generated<number>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  // Requisitos implicados pela plataforma (migration_162, spec 096 R3):
  // alimentam a auto-marcação "com o porquê" no editor de anúncio.
  implies_pc: Generated<boolean>;
  implies_microphone: Generated<boolean>;
  implies_camera: Generated<boolean>;
}

export type CommunicationPlatform = Selectable<CommunicationPlatformsTable>;
export type NewCommunicationPlatform = Insertable<CommunicationPlatformsTable>;
export type CommunicationPlatformUpdate = Updateable<CommunicationPlatformsTable>;

// VTT Platform Aliases (spec 093 / D2 — espelha scenario_aliases)
export interface VttPlatformAliasesTable {
  id: Generated<string>;
  vtt_platform_id: string;
  alias: string;
  alias_slug: string;
  is_official: Generated<boolean>;
  created_at: Generated<Date>;
}

export type VttPlatformAlias = Selectable<VttPlatformAliasesTable>;
export type NewVttPlatformAlias = Insertable<VttPlatformAliasesTable>;
export type VttPlatformAliasUpdate = Updateable<VttPlatformAliasesTable>;

// Communication Platform Aliases (spec 093 / D2 — espelha scenario_aliases)
export interface CommunicationPlatformAliasesTable {
  id: Generated<string>;
  communication_platform_id: string;
  alias: string;
  alias_slug: string;
  is_official: Generated<boolean>;
  created_at: Generated<Date>;
}

export type CommunicationPlatformAlias = Selectable<CommunicationPlatformAliasesTable>;
export type NewCommunicationPlatformAlias = Insertable<CommunicationPlatformAliasesTable>;
export type CommunicationPlatformAliasUpdate = Updateable<CommunicationPlatformAliasesTable>;

export type VttSuggestionStatus = 'pending' | 'approved' | 'rejected';

export interface VttPlatformSuggestionsTable {
  id: Generated<string>;
  suggested_name: string;
  suggested_by_user_id: string;
  table_id: string | null;
  status: Generated<VttSuggestionStatus>;
  admin_notes: string | null;
  created_at: Generated<Date>;
  reviewed_at: Date | null;
  reviewed_by_user_id: string | null;
}

export type VttPlatformSuggestion = Selectable<VttPlatformSuggestionsTable>;
export type NewVttPlatformSuggestion = Insertable<VttPlatformSuggestionsTable>;
export type VttPlatformSuggestionUpdate = Updateable<VttPlatformSuggestionsTable>;

// Migration 115: Pipeline de importação Discord/Covil
/** DB/Kysely: coluna discord_import_messages.source_kind. 'manual_paste' = texto colado (spec 108, origem sintética). */
export type DiscordImportSourceKind = 'discord_bot' | 'discord_chat_exporter_json' | 'manual_paste';
export type DiscordSourceChannelType = 'text' | 'announcement' | 'forum';
export type DiscordImportMessageStatus = 'pending' | 'parsed' | 'needs_review' | 'synced' | 'ignored' | 'error';
export type DiscordImportDraftStatus = 'draft' | 'ready' | 'needs_review' | 'synced' | 'rejected';
export type DiscordImageUploadStatus =
  | 'pending'
  | 'success'
  | 'expired_url'
  | 'network'
  | 'cloudinary'
  | 'permanent_fail';

export interface DiscordImportSourcesTable {
  id: Generated<string>;
  guild_id: string;
  channel_id: string;
  channel_name: string | null;
  channel_type: Generated<DiscordSourceChannelType>;
  enabled: Generated<boolean>;
  auto_sync_enabled: Generated<boolean>;
  last_message_id: string | null;
  last_synced_at: Date | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export type DiscordImportSource = Selectable<DiscordImportSourcesTable>;
export type NewDiscordImportSource = Insertable<DiscordImportSourcesTable>;
export type DiscordImportSourceUpdate = Updateable<DiscordImportSourcesTable>;

export interface DiscordImportMessagesTable {
  id: Generated<string>;
  source_id: string;
  discord_message_id: string;
  discord_channel_id: string;
  discord_guild_id: string;
  discord_parent_channel_id: string | null;
  discord_thread_id: string | null;
  discord_thread_name: string | null;
  discord_author_id: string | null;
  discord_author_name: string | null;
  discord_message_url: string | null;
  content_raw: string;
  attachments: Generated<unknown[]>;
  embeds: Generated<unknown[]>;
  message_created_at: Date | null;
  message_edited_at: Date | null;
  content_hash: string;
  source_kind: Generated<DiscordImportSourceKind>;
  status: Generated<DiscordImportMessageStatus>;
  parse_error: string | null;
  reference: { messageId: string; channelId?: string; guildId?: string } | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export type DiscordImportMessage = Selectable<DiscordImportMessagesTable>;
export type NewDiscordImportMessage = Insertable<DiscordImportMessagesTable>;
export type DiscordImportMessageUpdate = Updateable<DiscordImportMessagesTable>;

export interface DiscordImportTableDraftsTable {
  id: Generated<string>;
  discord_message_id: string | null;
  import_message_id: string | null;
  table_id: string | null;
  parsed_payload: unknown;
  normalized_payload: unknown | null;
  confidence: number | null;
  status: Generated<DiscordImportDraftStatus>;
  review_notes: string | null;
  image_upload_status: DiscordImageUploadStatus | null;
  image_upload_attempts: Generated<number>;
  image_upload_last_error: string | null;
  image_upload_last_at: Date | null;
  cover_public_id: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export type DiscordImportTableDraft = Selectable<DiscordImportTableDraftsTable>;
export type NewDiscordImportTableDraft = Insertable<DiscordImportTableDraftsTable>;
export type DiscordImportTableDraftUpdate = Updateable<DiscordImportTableDraftsTable>;

// Migration 128: Inbox de importação de mesas
export interface ImportMessagesTable {
  id: Generated<string>;
  source_type: Generated<string>;
  raw_text: string | null;
  content_raw: string;
  thread_name: string | null;
  metadata: Generated<unknown | null>;
  content_hash: string;
  status: Generated<string>;
  parse_error: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export type ImportMessage = Selectable<ImportMessagesTable>;
export type NewImportMessage = Insertable<ImportMessagesTable>;
export type ImportMessageUpdate = Updateable<ImportMessagesTable>;

// Migration 129: Corpus de treino do inbox
export interface ImportCorrectionsTable {
  id: Generated<string>;
  draft_id: string;
  import_message_id: string | null;
  raw_text: string | null;
  parsed_before: unknown;
  human_corrected: unknown;
  diff: unknown;
  reason: string | null;
  corrected_by: string | null;
  confirmed_fields: ColumnType<unknown, unknown, unknown>;
  learning_status: Generated<'pending' | 'processing' | 'completed' | 'failed'>;
  learning_attempts: Generated<number>;
  learning_error: string | null;
  learning_processed_at: Date | null;
  learning_updated_at: Generated<Date>;
  created_at: Generated<Date>;
}

export type ImportCorrection = Selectable<ImportCorrectionsTable>;
export type NewImportCorrection = Insertable<ImportCorrectionsTable>;
export type ImportCorrectionUpdate = Updateable<ImportCorrectionsTable>;

// Migration 133 (D087): learning-store determinístico — correções humanas viram
// cache campo+token consultado antes da IA (economia de token).
export interface DiscordFieldLearningTable {
  id: Generated<string>;
  field: string;
  input_token: string;
  output_value: unknown;
  guild_id: string | null;
  key_type: Generated<string>;
  hits: Generated<number>;
  rejections: Generated<number>;
  applied_count: Generated<number>;
  active: Generated<boolean>;
  last_applied_at: Date | null;
  last_corrected_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export type DiscordFieldLearning = Selectable<DiscordFieldLearningTable>;
export type NewDiscordFieldLearning = Insertable<DiscordFieldLearningTable>;
export type DiscordFieldLearningUpdate = Updateable<DiscordFieldLearningTable>;

// Migration 136 (Spec 058): casos de parse versionados + feedback imutavel.
export interface DiscordParseCasesTable {
  id: Generated<string>;
  discord_message_id: string | null;
  import_message_id: string | null;
  draft_id: string | null;
  import_run_id: string | null;
  guild_id: string | null;
  channel_id: string | null;
  author_id: string | null;
  raw_hash: string;
  normalized_hash: string;
  normalized_text: string;
  features_json: unknown;
  deterministic_result_json: unknown;
  retrieval_context_json: unknown;
  llm_context_hash: string | null;
  final_result_json: unknown;
  final_action: string;
  parser_version: string;
  prompt_version: string | null;
  model: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export type DiscordParseCase = Selectable<DiscordParseCasesTable>;
export type NewDiscordParseCase = Insertable<DiscordParseCasesTable>;
export type DiscordParseCaseUpdate = Updateable<DiscordParseCasesTable>;

/** O que um id opaco do Discord significa. Ver migration_165. */
export type DiscordRoleMappingKind = 'system' | 'style' | 'setting' | 'era' | 'letter';
export type DiscordRoleMappingSource = 'inferred' | 'manual';

/**
 * Traduz id de role/emoji do Discord para dado do catálogo (spec 099).
 *
 * Servidores usam role como tag ("Sistema: <@&123>") e emoji como capitular
 * ("<:emoji_15:…>ra uma vez"). O export do Chat Exporter não carrega o nome de
 * nenhum dos dois — medido em 2026-09-02 nos três arquivos reais —, então sem
 * este mapa o dado se perde.
 */
export interface DiscordRoleMappingsTable {
  id: Generated<string>;
  guild_id: string;
  /** Id CRU, só dígitos — nunca o token `<@&…>`. */
  discord_id: string;
  source_type: 'role' | 'emoji';
  kind: DiscordRoleMappingKind;
  target_system_id: string | null;
  /** Nome do estilo/ambientação/época, ou a LETRA quando `kind = 'letter'`. */
  target_text: string | null;
  source: Generated<DiscordRoleMappingSource>;
  occurrences: Generated<number>;
  /** Inferido só entra no parse depois de confirmado aqui. */
  confirmed_at: Date | null;
  confirmed_by: string | null;
  /** Evidência que o mantenedor lê na tela de revisão. */
  last_seen_text: string | null;
  last_seen_at: Date | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

/**
 * Mensagens ja contabilizadas em `discord_role_mappings.occurrences`.
 *
 * Existe para que reparsear o MESMO anuncio nao incremente o contador de novo — a
 * fila de revisao ordena por ele, entao uma co-ocorrencia unica reparseada tres
 * vezes se disfarcaria de padrao. Achado do Codex (P2).
 */
export interface DiscordRoleMappingObservationsTable {
  mapping_id: string;
  /** Id da mensagem NO DISCORD: sobrevive a apagar/reimportar a linha local. */
  discord_message_id: string;
  observed_at: Generated<Date>;
}

export type DiscordRoleMapping = Selectable<DiscordRoleMappingsTable>;
export type NewDiscordRoleMapping = Insertable<DiscordRoleMappingsTable>;
export type DiscordRoleMappingUpdate = Updateable<DiscordRoleMappingsTable>;

export interface DiscordParseFeedbackTable {
  id: Generated<string>;
  parse_case_id: string | null;
  draft_id: string | null;
  feedback_type: string;
  field: string | null;
  before_value: unknown;
  after_value: unknown;
  reason: string | null;
  scope_json: unknown;
  admin_user_id: string | null;
  correction_id: string | null;
  created_at: Generated<Date>;
}

export type DiscordParseFeedback = Selectable<DiscordParseFeedbackTable>;
export type NewDiscordParseFeedback = Insertable<DiscordParseFeedbackTable>;

// Migration 137 (Spec 058): candidatos de duplicata em shadow.
export type DiscordDuplicateCandidateStatus =
  | 'candidate'
  | 'confirmed_duplicate'
  | 'rejected_duplicate'
  | 'update_existing';

export interface DiscordDuplicateCandidatesTable {
  id: Generated<string>;
  parse_case_id: string;
  candidate_case_id: string;
  // NUMERIC(5,4): pg (OID 1700) devolve string quando não há parser registrado.
  score: ColumnType<string, number, number>;
  signals_json: ColumnType<unknown, unknown, unknown>;
  status: Generated<DiscordDuplicateCandidateStatus>;
  reviewed_by: string | null;
  reviewed_at: Date | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export type DiscordDuplicateCandidate = Selectable<DiscordDuplicateCandidatesTable>;
export type NewDiscordDuplicateCandidate = Insertable<DiscordDuplicateCandidatesTable>;
export type DiscordDuplicateCandidateUpdate = Updateable<DiscordDuplicateCandidatesTable>;

// Migration 145 (Spec 077): dedupe de mesa ativa x mesa ativa/draft.
export interface TableDuplicateCandidatesTable {
  id: Generated<string>;
  table_id: string;
  candidate_table_id: string | null;
  candidate_parse_case_id: string | null;
  score: ColumnType<string, number, number>;
  signals_json: ColumnType<unknown, unknown, unknown>;
  status: Generated<DiscordDuplicateCandidateStatus>;
  reviewed_by: string | null;
  reviewed_at: Date | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

// Migration 138 (Spec 058): regras ampliadas de aprendizado.
export type DiscordLearningRuleType =
  | 'field_value'
  | 'label_alias'
  | 'classification'
  | 'discard_rule'
  | 'duplicate_rule'
  | 'negative_rule';
export type DiscordLearningRuleScopeType = 'global' | 'guild' | 'channel' | 'profile' | 'author' | 'composite';
export type DiscordLearningRuleStatus = 'candidate' | 'active' | 'suppressed' | 'retired';
export type DiscordLearningRuleSource = 'human' | 'confirmed_ai' | 'migration_seed';
export type DiscordLearningRuleApplicationOutcome = 'applied' | 'conflict' | 'rejected_by_guard' | 'rejected_by_human' | 'shadow';

export interface DiscordLearningRulesTable {
  id: Generated<string>;
  rule_type: DiscordLearningRuleType;
  field: string | null;
  input_pattern: string | null;
  input_token: string | null;
  output_value: ColumnType<unknown, unknown, unknown>;
  scope_type: Generated<DiscordLearningRuleScopeType>;
  scope_json: ColumnType<unknown, unknown, unknown>;
  scope_hash: string;
  // NUMERIC(5,4): pg devolve string; consumidor deve Number() antes de usar.
  confidence: ColumnType<string, number | undefined, number>;
  hits: Generated<number>;
  rejections: Generated<number>;
  applied_count: Generated<number>;
  status: Generated<DiscordLearningRuleStatus>;
  source: Generated<DiscordLearningRuleSource>;
  created_from_feedback_id: string | null;
  last_applied_at: Date | null;
  last_rejected_at: Date | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export type DiscordLearningRule = Selectable<DiscordLearningRulesTable>;
export type NewDiscordLearningRule = Insertable<DiscordLearningRulesTable>;
export type DiscordLearningRuleUpdate = Updateable<DiscordLearningRulesTable>;

export interface DiscordLearningRuleApplicationsTable {
  id: Generated<string>;
  rule_id: string;
  parse_case_id: string | null;
  draft_id: string | null;
  field: string | null;
  before_value: ColumnType<unknown, unknown, unknown>;
  after_value: ColumnType<unknown, unknown, unknown>;
  outcome: Generated<DiscordLearningRuleApplicationOutcome>;
  reason: string | null;
  created_at: Generated<Date>;
}

export type DiscordLearningRuleApplication = Selectable<DiscordLearningRuleApplicationsTable>;
export type NewDiscordLearningRuleApplication = Insertable<DiscordLearningRuleApplicationsTable>;

// Migration 139 (Spec 058): auditoria/cache de decisoes LLM.
export type DiscordLlmDecisionStatus =
  | 'success'
  | 'invalid_response'
  | 'http_error'
  | 'timeout'
  | 'error'
  | 'cache_hit';

export interface DiscordLlmDecisionsTable {
  id: Generated<string>;
  parse_case_id: string | null;
  provider: Generated<string>;
  model: string;
  prompt_version: string;
  context_pack_hash: string;
  request_json: ColumnType<unknown, unknown, unknown>;
  response_json: ColumnType<unknown, unknown, unknown>;
  validated_result_json: ColumnType<unknown, unknown, unknown>;
  latency_ms: number | null;
  token_estimate: number | null;
  status: DiscordLlmDecisionStatus;
  error: string | null;
  created_at: Generated<Date>;
}

export type DiscordLlmDecision = Selectable<DiscordLlmDecisionsTable>;
export type NewDiscordLlmDecision = Insertable<DiscordLlmDecisionsTable>;

// Migration 140 (Spec 058): shadow por camada para eval parser/learning/DeepSeek.
export type DiscordParseShadowPredictionLayer = 'parser' | 'learning' | 'deepseek';
export type DiscordParseShadowAction =
  | 'draft'
  | 'needs_review'
  | 'discard'
  | 'ignore'
  | 'duplicate'
  | 'not_duplicate'
  | 'synced'
  | 'rejected'
  | 'publish'
  | 'error';

export interface DiscordParseShadowDecisionsTable {
  id: Generated<string>;
  parse_case_id: string | null;
  draft_id: string | null;
  prediction_layer: DiscordParseShadowPredictionLayer;
  predicted_action: Exclude<DiscordParseShadowAction, 'not_duplicate' | 'publish'>;
  predicted_payload: ColumnType<unknown, unknown, unknown>;
  confidence: ColumnType<string | null, number | null | undefined, number | null>;
  reason_codes: string[] | null;
  actual_action: DiscordParseShadowAction | null;
  actual_payload: ColumnType<unknown, unknown, unknown>;
  actual_at: Date | null;
  created_at: Generated<Date>;
}

export type DiscordParseShadowDecision = Selectable<DiscordParseShadowDecisionsTable>;
export type NewDiscordParseShadowDecision = Insertable<DiscordParseShadowDecisionsTable>;

// Migration 131: Métricas (T-G6) + Shadow mode (T-G7) — Spec 048
export interface DiscordImportRunsTable {
  id: Generated<string>;
  source_kind: Generated<string>;
  started_at: Generated<Date>;
  ended_at: Date | null;
  total_messages: Generated<number>;
  drafts_created: Generated<number>;
  drafts_updated: Generated<number>;
  messages_ignored: Generated<number>;
  messages_failed: Generated<number>;
  note: string | null;
  created_by: string | null;
  // Migration 169: análise assíncrona da rodada (status + progresso)
  status: Generated<'running' | 'done' | 'failed'>;
  parse_total: Generated<number>;
  parse_done: Generated<number>;
  parse_discarded: Generated<number>;
  parse_ignored: Generated<number>;
  parse_errors: Generated<number>;
  error_message: string | null;
  updated_at: Generated<Date>;
}

export type DiscordImportRun = Selectable<DiscordImportRunsTable>;
export type NewDiscordImportRun = Insertable<DiscordImportRunsTable>;

// (continua migration 131)
export interface DiscordShadowDecisionsTable {
  id: Generated<string>;
  draft_id: string;
  confidence: number | null;
  confidence_tier: string | null;
  would_auto_approve: Generated<boolean>;
  auto_approve_reason: string | null;
  missing_fields: string[] | null;
  actual_outcome: string | null;
  actual_at: Date | null;
  created_at: Generated<Date>;
}

export type DiscordShadowDecision = Selectable<DiscordShadowDecisionsTable>;
export type NewDiscordShadowDecision = Insertable<DiscordShadowDecisionsTable>;

// Migration 116: Configuracoes cifradas do modulo Discord
export interface DiscordSettingsTable {
  id: Generated<string>;
  guild_id: string | null;
  key: string;
  value: string;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export type DiscordSetting = Selectable<DiscordSettingsTable>;
export type NewDiscordSetting = Insertable<DiscordSettingsTable>;
export type DiscordSettingUpdate = Updateable<DiscordSettingsTable>;

export interface Database {
  users: UsersTable;
  auth_providers: AuthProvidersTable;
  profiles: ProfilesTable;
  user_preferences: UserPreferencesTable;
  player_profiles: PlayerProfilesTable;
  user_systems: UserSystemsTable;
  gm_profiles: GmProfilesTable;
  systems: SystemsTable;
  system_aliases: SystemAliasesTable;
  system_suggestions: SystemSuggestionsTable;
  scenario_suggestions: ScenarioSuggestionsTable;
  notifications: NotificationsTable;
  mesas_notification_outbox: MesasNotificationOutboxTable;
  activity_log: ActivityLogTable;
  tags: TagsTable;
  platforms: PlatformsTable;
  scenarios: ScenariosTable;
  scenario_aliases: ScenarioAliasesTable; // Migration 107
  tables: TablesTable;
  table_contacts: TableContactsTable;
  table_schedules: TableSchedulesTable;
  setting_style_suggestions: SettingStyleSuggestionsTable;

  user_links: UserLinksTable;
  table_favorites: TableFavoritesTable;
  table_reports: TableReportsTable;
  gm_reviews: GmReviewsTable;
  table_metrics: TableMetricsTable;
  gm_profile_metrics: GmProfileMetricsTable;
  gm_profile_view_events: GmProfileViewEventsTable;
  gm_profile_contact_events: GmProfileContactEventsTable; // Migration 167 (spec 105 M3)
  gm_slug_redirects: GmSlugRedirectsTable; // Migration 168 (spec 106 R3)
  client_errors: ClientErrorsTable; // Migration 168 (spec 106 R19)
  table_metric_events: TableMetricEventsTable;
  table_click_events: TableClickEventsTable; // Migration 007: A/B testing

  // Benchmarks dinâmicos (Migration 113)
  benchmark_snapshots: BenchmarkSnapshotsTable;

  // VTT Platforms (Migration 006)
  vtt_platforms: VttPlatformsTable;
  vtt_platform_aliases: VttPlatformAliasesTable; // spec 093 / D2
  vtt_platform_suggestions: VttPlatformSuggestionsTable;
  gm_preferred_vtt_platforms: GmPreferredVttPlatformsTable; // Migration 109

  // Communication Platforms (Migration 105)
  communication_platforms: CommunicationPlatformsTable;
  communication_platform_aliases: CommunicationPlatformAliasesTable; // spec 093 / D2

  // Migration 17: Sistema de Changelog/Atualizações
  update_log: UpdateLogTable;

  // Migration 115: Pipeline de importação Discord/Covil
  discord_import_sources: DiscordImportSourcesTable;
  discord_import_messages: DiscordImportMessagesTable;
  discord_import_table_drafts: DiscordImportTableDraftsTable;

  // Migration 128: Inbox de importação de mesas (multi-origem)
  import_messages: ImportMessagesTable;

  // Migration 129: Corpus de treino do inbox
  import_corrections: ImportCorrectionsTable;

  // Migration 131: Métricas + Shadow mode (Spec 048 T-G6/T-G7)
  discord_import_runs: DiscordImportRunsTable;
  discord_shadow_decisions: DiscordShadowDecisionsTable;

  // Migration 133: Learning-store determinístico (Spec 052 D087)
  discord_field_learning: DiscordFieldLearningTable;

  // Migration 136: Parser learning durável (Spec 058)
  discord_parse_cases: DiscordParseCasesTable;
  discord_role_mappings: DiscordRoleMappingsTable;
  discord_role_mapping_observations: DiscordRoleMappingObservationsTable;
  discord_parse_feedback: DiscordParseFeedbackTable;
  discord_duplicate_candidates: DiscordDuplicateCandidatesTable;
  table_duplicate_candidates: TableDuplicateCandidatesTable;
  discord_learning_rules: DiscordLearningRulesTable;
  discord_learning_rule_applications: DiscordLearningRuleApplicationsTable;
  discord_llm_decisions: DiscordLlmDecisionsTable;
  discord_parse_shadow_decisions: DiscordParseShadowDecisionsTable;

  // Migration 116: Configuracoes cifradas do modulo Discord
  discord_settings: DiscordSettingsTable;

  // Migration 125: Feedback de desenvolvimento (Spec 022)
  dev_feedback: DevFeedbackTable;
}

// Migration 16: Métricas de engajamento de mesas
export interface TableMetricsTable {
  id: Generated<number>;
  table_id: string;
  views_count: Generated<number>;
  clicks_count: Generated<number>;
  contacts_count: Generated<number>;
  favorites_count: Generated<number>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export type TableMetrics = Selectable<TableMetricsTable>;
export type NewTableMetrics = Insertable<TableMetricsTable>;
export type TableMetricsUpdate = Updateable<TableMetricsTable>;

// Migration 113: Snapshots de benchmark dinâmico
export interface BenchmarkSnapshotsTable {
  id: Generated<number>;
  calculated_at: Generated<Date>;
  segment: Generated<string>;
  metric: string;
  p25: string | number;
  p50: string | number;
  p75: string | number;
  sample_size: number;
}

export type BenchmarkSnapshot = Selectable<BenchmarkSnapshotsTable>;
export type NewBenchmarkSnapshot = Insertable<BenchmarkSnapshotsTable>;
export type BenchmarkSnapshotUpdate = Updateable<BenchmarkSnapshotsTable>;

// Migration 108: Métricas de visualização do perfil público do mestre
export interface GmProfileMetricsTable {
  id: Generated<number>;
  gm_profile_id: string;
  views_count: Generated<number>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export type GmProfileMetrics = Selectable<GmProfileMetricsTable>;
export type NewGmProfileMetrics = Insertable<GmProfileMetricsTable>;
export type GmProfileMetricsUpdate = Updateable<GmProfileMetricsTable>;

// Migration 108: Eventos de visualização do perfil público (dedupe por sessão)
export interface GmProfileViewEventsTable {
  id: Generated<number>;
  gm_profile_id: string;
  session_id: string;
  viewed_at: Generated<Date>;
}

export type GmProfileViewEvent = Selectable<GmProfileViewEventsTable>;
export type NewGmProfileViewEvent = Insertable<GmProfileViewEventsTable>;
export type GmProfileViewEventUpdate = Updateable<GmProfileViewEventsTable>;

/** Clique em método de contato do perfil público do mestre. Sem IP e sem fingerprint. */
export interface GmProfileContactEventsTable {
  id: Generated<number>;
  gm_profile_id: string;
  channel: ContactChannel; // os 7 de CONTACT_CHANNELS (utils/contactUrls.ts)
  clicked_at: Generated<Date>;
}

/** Slug antigo de mestre → perfil atual (spec 106 R3). Destino é sempre o slug corrente de `gm_id`. */
export interface GmSlugRedirectsTable {
  old_slug: string;
  gm_id: string;
  created_at: Generated<Date>;
}

/** Erro de cliente, um por `fingerprint` (spec 106 R19). Sem IP, header nem query string. */
export interface ClientErrorsTable {
  id: Generated<string>;
  fingerprint: string;
  first_seen: Generated<Date>;
  last_seen: Generated<Date>;
  occurrences: Generated<number>;
  user_id: string | null;
  route_pattern: Generated<string>;
  path: Generated<string>;
  message: Generated<string>;
  stack: Generated<string>;
  component_stack: Generated<string>;
  user_agent: Generated<string>;
  build: Generated<string>;
}

export type ClientError = Selectable<ClientErrorsTable>;

// Migration 07: Eventos de métricas para anti-abuso
export type TableMetricAction = 'view' | 'click' | 'contact' | 'favorite';

export interface TableMetricEventsTable {
  id: Generated<string>;
  table_id: string;
  action: TableMetricAction;
  fingerprint_hash: string | null; // anulado após 48 h (migration_167, spec 105)
  created_at: Generated<Date>;
}

export type TableMetricEvent = Selectable<TableMetricEventsTable>;
export type NewTableMetricEvent = Insertable<TableMetricEventsTable>;
export type TableMetricEventUpdate = Updateable<TableMetricEventsTable>;

// Migration 007: Click events para A/B testing
export interface TableClickEventsTable {
  id: Generated<string>;
  table_id: string;
  variant: string | null; // tipo de clique: 'refactored_v4' | 'cta_entrar' | 'link_vtt' (spec 105)
  clicked_at: Generated<Date>;
}

export type TableClickEvent = Selectable<TableClickEventsTable>;
export type NewTableClickEvent = Insertable<TableClickEventsTable>;
export type TableClickEventUpdate = Updateable<TableClickEventsTable>;

// Migration 17: Sistema de Changelog/Atualizações
export type UpdateLogType = ChangelogEntry['type'];

export interface UpdateLogTable {
  id: Generated<string>;
  title: string;
  body: string;
  type: UpdateLogType;
  published: Generated<boolean>;
  created_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export type UpdateLog = Selectable<UpdateLogTable>;
export type NewUpdateLog = Insertable<UpdateLogTable>;
export type UpdateLogUpdate = Updateable<UpdateLogTable>;
