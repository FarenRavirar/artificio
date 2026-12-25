import { normalizeImageFrame } from '@artificio/media/image-kinds';
import { normalizeAgeRating } from './ageRating.js';
import { toWhatsAppUrl } from './contactUrls.js';
import type { TableContact, TableDetail } from './types.js';
import type { TableViewModel, TableCertifications, CTAConfig, UrgencyConfig, VisibilityConfig } from './viewModel.types.js';

/**
 * Gera configuração de CTA baseado no estado da mesa e contatos disponíveis
 */
function generateCTAConfig(table: TableDetail, slotsLeft: number, contacts: TableContact[]): CTAConfig {
  // CORREÇÃO: Bloquear CTA para mesas desativadas/encerradas
  if (table.status === 'cancelled') {
    return {
      label: 'Mesa desativada',
      disabled: true,
      variant: 'disabled',
      action: 'none',
    };
  }

  if (table.status === 'ended') {
    return {
      label: 'Mesa encerrada',
      disabled: true,
      variant: 'disabled',
      action: 'none',
    };
  }

  const isFull = slotsLeft <= 0;

  if (isFull) {
    return {
      label: 'Mesa lotada',
      disabled: true,
      variant: 'disabled',
      action: 'none',
    };
  }

  // Ordenar contatos por sort_order (menor = maior prioridade)
  const sortedContacts = [...contacts].sort((a, b) => (a.sort_order ?? 999) - (b.sort_order ?? 999));
  const primaryContact = sortedContacts[0];

  // Se há apenas 1 contato dominante, CTA direto
  if (primaryContact && sortedContacts.length === 1) {
    if (primaryContact.channel === 'discord' && primaryContact.discord_server_url) {
      return {
        label: '💬 Entrar no Discord',
        disabled: false,
        variant: 'primary',
        action: 'external-link',
        actionUrl: primaryContact.discord_server_url,
        channel: 'discord',
      };
    }
    if (primaryContact.channel === 'whatsapp') {
      // `toWhatsAppUrl` do próprio pacote, e não um helper local: o helper
      // ignorava o `+` de código de país explícito, e `+14155552671` (EUA)
      // virava `wa.me/5514155552671` — abrindo conversa com OUTRA PESSOA.
      // Número que ele não valida devolve `null`, e aí o CTA correto é o
      // seletor de contato, não um link que não abre. Achado do CodeRabbit na
      // PR #319.
      const url = toWhatsAppUrl(primaryContact.value);
      if (url) {
        return {
          label: '💬 Enviar WhatsApp',
          disabled: false,
          variant: 'primary',
          action: 'external-link',
          actionUrl: url,
          channel: 'whatsapp',
        };
      }
    }
  }

  // Múltiplos contatos ou canal não suportado: fallback para seletor
  return {
    label: '🎲 Escolher como entrar',
    disabled: false,
    variant: 'primary',
    action: 'scroll-contact',
  };
}

/**
 * Gera configuração de urgência baseado em vagas restantes
 */
function generateUrgencyConfig(table: TableDetail, slotsLeft: number): UrgencyConfig {
  // CORREÇÃO: Urgência específica para status
  if (table.status === 'cancelled') {
    return {
      label: '⏸️ Mesa desativada',
      tone: 'none',
      icon: '⏸️',
    };
  }

  if (table.status === 'ended') {
    return {
      label: '🏁 Mesa encerrada',
      tone: 'none',
      icon: '🏁',
    };
  }

  if (slotsLeft === 0) {
    return {
      label: '❌ Mesa lotada',
      tone: 'critical',
      icon: '❌',
    };
  }

  if (slotsLeft <= 2) {
    return {
      label: `🔥 Últimas ${slotsLeft} ${slotsLeft === 1 ? 'vaga' : 'vagas'}`,
      tone: 'high',
      icon: '🔥',
    };
  }

  if (slotsLeft <= 5) {
    return {
      label: `⚠️ ${slotsLeft} vagas restantes`,
      tone: 'medium',
      icon: '⚠️',
    };
  }

  return {
    label: `${slotsLeft} vagas disponíveis`,
    tone: 'low',
    icon: '✓',
  };
}

/**
 * Gera configuração de visibilidade baseado no contexto
 */
function generateVisibilityConfig(table: TableDetail): VisibilityConfig {
  return {
    showPrice: !!table.price_value,
    showSchedules: (table.schedules?.length ?? 0) > 0
      || table.schedule_day_status === 'to_define'
      || table.schedule_time_status === 'to_define',
    // Spec 108 §7.5: em mesa de anunciante o mestre é `actual_gm_name`; a sobrescrita da mesa e o perfil de quem publicou não valem.
    showMaster: !!table.table_gm_bio || !!(table.publisher_role === 'announcer' ? table.actual_gm_name : table.master_display_name),
    showFullDetails: true, // Pode ser controlado por variant no futuro
    compact: false, // Pode ser controlado por variant no futuro
  };
}

/**
 * NUMERIC do Postgres chega como string quando o driver não tem parser
 * registrado para o OID 1700 (apps/mesas/backend/src/db/types.ts:903). O
 * contrato TS declara `number`, então o valor real em runtime pode ser
 * `"50.00"` — e checks como `typeof v === 'number'` (TableActionPanel)
 * falhavam, escondendo pacote mensal e doação sugerida na página da mesa.
 * Achado Codex (PR #283): normalizar na fronteira do view model.
 * Estrito por tipo (achado Codex PR #283, segunda rodada): aceita number
 * finito ou string não-branca que parseia para number finito. Boolean,
 * string vazia/só espaços e demais tipos devolvem undefined — Number()
 * direto coagiria `true`→1 e `''`→0, fabricando preço onde não existe.
 */
export function normalizeNumeric(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

/**
 * Transforma TableDetail (API) em TableViewModel (UI)
 * Centraliza lógica de transformação e defaults
 */
export function mapTableToView(table: TableDetail): TableViewModel {
  // A API nomeia o banner de mesa com prefixo `cover_`; o normalizador do
  // contrato espera `banner_`. Traduzimos aqui para não existir uma segunda
  // implementação da mesma validação.
  const coverFrame = normalizeImageFrame(
    {
      banner_crop_data: table.cover_crop_data,
      banner_width: table.cover_width,
      banner_height: table.cover_height,
    },
    'banner',
  );

  // Spec 106 T8.2: vagas são `slots_total` (teto) e `slots_open` (para entrar).
  // slots_open = vagas abertas para recrutamento (controlado pelo mestre)
  const slotsLeft = table.slots_open ?? table.slots_total ?? 0;

  // Estrutura de certificações
  const certifications: TableCertifications = {};

  if (table.is_ddal) {
    certifications.ddal = {
      code: table.ddal_code ?? undefined,
      name: table.ddal_name ?? undefined,
      tier: table.ddal_tier ?? undefined,
      season: table.ddal_season ?? undefined,
      duration: table.ddal_duration ?? undefined,
      format: table.ddal_format ?? undefined,
      orgCode: table.ddal_org_code ?? undefined,
      setting: table.ddal_setting ?? undefined,
      rulesNotes: table.ddal_rules_notes ?? undefined,
    };
  }

  if (table.is_covil) {
    certifications.covil = {
      isMember: true,
    };
  }

  return {
    // =============================
    // DECISION ENGINE (configs)
    // =============================
    cta: generateCTAConfig(table, slotsLeft, table.contacts ?? []),
    urgency: generateUrgencyConfig(table, slotsLeft),
    visibility: generateVisibilityConfig(table),

    // =============================
    // DADOS
    // =============================

    // Identificação
    id: table.id,
    slug: table.slug,
    title: table.title,
    subtitle: table.listing_excerpt ?? table.description?.slice(0, 120),

    // Decisão rápida
    system: table.system_name ?? 'Sistema livre',
    systemLogoFilename: table.system_logo_filename ?? undefined,
    systemWebsiteUrl: table.system_website_url ?? undefined,
    experience: table.experience_level,
    modality: table.modality,
    // R24/A27 (spec 096): faixa etária normalizada para o enum do produto. O
    // que EXIBIR continua sendo decisão da UI (ageRatingLabel): faixa
    // restritiva vira selo 🔞, 'livre' é preservado e renderizado como "Livre"
    // — marcador discreto, decisão do mantenedor em 2026-08-24 — e ausente ou
    // fora do enum não aparece. O mapper só garante que valor inesperado
    // ('Livre' capitalizado de um backend antigo) não entre no VM tipado
    // (achado Codex, PR #285).
    ageRating: normalizeAgeRating(table.age_rating),

    // Vagas
    slotsLeft,
    slotsTotal: table.slots_total,
    slotsOpen: table.slots_open, // CORREÇÃO DT-09: Adicionar slots_open ao ViewModel
    isFull: slotsLeft <= 0,

    // Preço
    price: normalizeNumeric(table.price_value),
    priceFrequency: table.price_frequency ?? undefined,
    priceMonthly: normalizeNumeric(table.price_value_monthly),
    priceType: table.price_type,
    acceptsDonations: table.accepts_donations,
    suggestedDonationValue: normalizeNumeric(table.suggested_donation_value),

    // Certificações
    certifications,
    scenario: table.scenario_name ?? undefined,

    // Mestre
    // Spec 108 §7.5: mesa de anunciante mostra só `actual_gm_name`; sem ele, nada (nunca quem publicou).
    masterName: table.publisher_role === 'announcer'
      ? table.actual_gm_name ?? undefined
      : table.master_display_name ?? table.gm_display_name ?? undefined,
    masterSlug: table.gm_slug ?? undefined,
    masterAvatar: table.gm_avatar_url ?? undefined,
    // CORREÇÃO A-MED-01 / C-MED-02: Fallback entre bio específica da mesa e bio global do perfil
    // Prioridade: table_gm_bio (bio específica desta mesa) > gm_bio_long (bio global do perfil)
    masterBio: table.table_gm_bio ?? table.gm_bio_long ?? undefined,
    masterVttPlatforms: table.gm_vtt_platforms ?? undefined,

    // Horários
    schedules: table.schedules ?? [],
    scheduleDayStatus: table.schedule_day_status,
    scheduleTimeStatus: table.schedule_time_status,
    scheduleDayHint: table.schedule_day_hint,
    scheduleTimeHint: table.schedule_time_hint,

    // Plataformas
    vttPlatform: table.vtt_platform ? {
      id: table.vtt_platform.id,
      name: table.vtt_platform.name,
      slug: table.vtt_platform.slug,
      logo_filename: table.vtt_platform.logo_filename,
      website_url: table.vtt_platform.website_url,
    } : undefined,
    gamePlatformCustom: table.game_platform_custom ?? undefined,
    communicationPlatform: table.communication_platform ?? undefined, // CORREÇÃO C06

    // Conteúdo
    description: table.description ?? undefined,
    narrative: table.synopsis_narrative ?? undefined,
    benefits: table.benefits_text ?? undefined,
    styleText: table.style_text ?? undefined,

    // Segurança
    contentWarnings: table.content_warnings ?? [],
    safetyTools: table.safety_tools ?? [],

    // Técnico
    campaignLength: table.campaign_length ?? undefined,
    levelRange: table.level_range ?? undefined,
    billingText: table.billing_text ?? undefined,
    sessionZeroFree: table.session_zero_free ?? false,
    technicalRequirements: table.technical_requirements ?? undefined,
    // T7.2b (spec 096): `rules_notes` da mesa, que o editor grava e a página
    // nunca exibiu. `certifications.ddal.rulesNotes` acima continua sendo o
    // `ddal_rules_notes` — são campos diferentes com nomes parecidos.
    tableRules: table.rules_notes ?? undefined,
    requiresPC: table.requires_pc ?? false,
    requiresCamera: table.requires_camera ?? false,
    requiresMicrophone: table.requires_microphone ?? false,

    // Cenário e estilos
    settingName: table.setting_name ?? undefined,
    settingStyles: table.setting_styles ?? undefined,

    // Metadados
    coverUrl: table.cover_url ?? undefined,
    // JSONB da API é `unknown` até validar: retângulo malformado produziria
    // `NaN% NaN%`, que o navegador descarta — devolvendo o recorte central que
    // o enquadramento existe para substituir.
    coverCropData: coverFrame.crop,
    coverWidth: coverFrame.width,
    coverHeight: coverFrame.height,
    status: table.status,
    archived: !!table.archived_at,
    origin: table.origin,
    publisherRole: table.publisher_role,
    actualGmName: table.actual_gm_name ?? undefined,

    // Contatos
    contacts: table.contacts ?? [],

    // Localização
    city: table.city ?? undefined,
    state: table.state ?? undefined,
    language: table.language,
    startsAt: table.starts_at ?? undefined,
  };
}
