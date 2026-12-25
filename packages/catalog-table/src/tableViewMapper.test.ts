import { describe, it, expect } from 'vitest';
import { normalizeNumeric, mapTableToView } from './tableViewMapper.js';
import type { TableDetail } from './types.js';

// normalizeNumeric é a fronteira que converte NUMERIC do pg (string sem parser
// para o OID 1700) no view model da página da mesa. Estrito por tipo: boolean,
// string vazia/só espaços e demais tipos devolvem undefined — Number() direto
// coagiria true→1 e ''→0, fabricando preço onde não existe (achado Codex
// PR #283, segunda rodada).
describe('normalizeNumeric — fronteira NUMERIC do view model', () => {
  it('aceita number finito', () => {
    expect(normalizeNumeric(50)).toBe(50);
    expect(normalizeNumeric(39.9)).toBe(39.9);
  });

  it('aceita string não-branca que parseia para number finito (formato do pg)', () => {
    expect(normalizeNumeric('50.00')).toBe(50);
    expect(normalizeNumeric('39.90')).toBe(39.9);
  });

  it('devolve undefined para null/undefined', () => {
    expect(normalizeNumeric(null)).toBeUndefined();
    expect(normalizeNumeric(undefined)).toBeUndefined();
  });

  it('devolve undefined para boolean (true coagiria para 1)', () => {
    expect(normalizeNumeric(true)).toBeUndefined();
    expect(normalizeNumeric(false)).toBeUndefined();
  });

  it('devolve undefined para string vazia ou só espaços (coagiriam para 0)', () => {
    expect(normalizeNumeric('')).toBeUndefined();
    expect(normalizeNumeric('   ')).toBeUndefined();
  });

  it('devolve undefined para valores não numéricos e não finitos', () => {
    expect(normalizeNumeric('abc')).toBeUndefined();
    expect(normalizeNumeric(NaN)).toBeUndefined();
    expect(normalizeNumeric(Infinity)).toBeUndefined();
    expect(normalizeNumeric({})).toBeUndefined();
    expect(normalizeNumeric(['50'])).toBeUndefined();
  });
});

/**
 * Fixture mínima de TableDetail para os testes de mapeamento. Apenas os
 * campos obrigatórios do contrato (types/tables.ts); o resto entra por
 * override em cada caso.
 */
function makeTableDetail(overrides: Partial<TableDetail> = {}): TableDetail {
  return {
    id: 'table-1',
    slug: 'mesa-teste',
    title: 'Mesa teste',
    description: null,
    cover_url: null,
    status: 'active',
    type: 'campanha',
    audience: 'livre',
    modality: 'online',
    price_type: 'gratuita',
    price_value: null,
    slots_total: 5,
    slots_open: 4,
    language: 'pt-BR',
    experience_level: 'intermediario',
    featured: false,
    publisher_role: 'gm',
    actual_gm_name: null,
    contacts: [],
    system_name: 'Dungeons & Dragons',
    system_slug: 'dungeons-dragons',
    gm_slug: null,
    gm_avatar_url: null,
    gm_display_name: 'Mestre Teste',
    gm_bio_long: null,
    is_ddal: false,
    is_covil: false,
    created_at: '2026-08-21T00:00:00.000Z',
    price_frequency: null,
    price_value_monthly: null,
    accepts_donations: false,
    suggested_donation_value: null,
    starts_at: null,
    city: null,
    state: null,
    content_warnings: [],
    safety_tools: [],
    table_gm_bio: null,
    ...overrides,
  };
}

// R24/A27 (spec 096): a faixa etária é normalizada para o enum do produto na
// entrada do ViewModel; a decisão de EXIBIR é dos componentes. 'livre' É
// exibido, como marcador discreto "Livre" (decisão do mantenedor, 2026-08-24);
// o que não aparece é ausente/fora do enum. O VM carrega o dado para os dois
// lados decidirem igual.
describe('mapTableToView — ageRating (R24/A27)', () => {
  it('mapeia faixa etária real da API para o ViewModel', () => {
    const vm = mapTableToView(makeTableDetail({ age_rating: '+16' }));
    expect(vm.ageRating).toBe('+16');
  });

  it('preserva "livre" no ViewModel (a UI o renderiza como "Livre")', () => {
    const vm = mapTableToView(makeTableDetail({ age_rating: 'livre' }));
    expect(vm.ageRating).toBe('livre');
  });

  it('mapeia faixa ausente (null) como undefined, sem quebrar', () => {
    const vm = mapTableToView(makeTableDetail({ age_rating: null }));
    expect(vm.ageRating).toBeUndefined();
  });
});

// T7.2b (spec 096): `rules_notes` (regras da própria mesa) e `ddal_rules_notes`
// (nota da certificação DDAL) são campos diferentes com nomes parecidos — o VM
// os mantém em lugares distintos para que um nunca sobrescreva o outro.
describe('mapTableToView — tableRules (T7.2b)', () => {
  it('leva rules_notes para vm.tableRules', () => {
    const vm = mapTableToView(makeTableDetail({ rules_notes: 'Sem PVP.' }));
    expect(vm.tableRules).toBe('Sem PVP.');
  });

  it('mapeia rules_notes ausente como undefined', () => {
    const vm = mapTableToView(makeTableDetail({ rules_notes: null }));
    expect(vm.tableRules).toBeUndefined();
  });

  it('mantém ddal_rules_notes na certificação, separado de tableRules', () => {
    const vm = mapTableToView(
      makeTableDetail({
        is_ddal: true,
        ddal_rules_notes: 'Nota DDAL',
        rules_notes: 'Regras da mesa',
      }),
    );
    expect(vm.certifications.ddal?.rulesNotes).toBe('Nota DDAL');
    expect(vm.tableRules).toBe('Regras da mesa');
  });
});

// O CTA de WhatsApp não tinha teste nenhum, e foi por isso que o defeito do
// código de país sobreviveu: o helper local prefixava `55` em QUALQUER número,
// então `+14155552671` (EUA) abria conversa com outra pessoa. Achado do
// CodeRabbit na PR #319.
describe('CTA de WhatsApp — código de país e número inválido', () => {
  const comWhatsApp = (value: string) =>
    mapTableToView(
      makeTableDetail({
        contacts: [{ channel: 'whatsapp', value, label: null, discord_server_url: null, sort_order: 0 }],
      }),
    ).cta;

  it('respeita o código de país explícito em vez de prefixar 55', () => {
    const cta = comWhatsApp('+14155552671');
    expect(cta.actionUrl).toBe('https://wa.me/14155552671');
    expect(cta.actionUrl).not.toContain('5514155552671');
  });

  it('prefixa 55 em número local brasileiro, que é o que o mestre digita', () => {
    expect(comWhatsApp('(11) 99999-9999').actionUrl).toBe('https://wa.me/5511999999999');
  });

  it('número inválido cai no seletor de contato, não em link quebrado', () => {
    // Antes devolvia `https://123` como `actionUrl` — link que não abre.
    const cta = comWhatsApp('123');
    expect(cta.label).toBe('🎲 Escolher como entrar');
    expect(cta.action).toBe('scroll-contact');
  });
});

// Spec 108 §7.5: mesa de anunciante (`publisher_role='announcer'`) mostra o mestre do
// anúncio (`actual_gm_name`). Quem publicou (`gm_display_name`, `master_display_name`) nunca vira mestre.
describe('mapTableToView — mestre em mesa de anunciante (spec 108 §7.5)', () => {
  it('usa actual_gm_name como masterName e mostra a linha do mestre', () => {
    const vm = mapTableToView(
      makeTableDetail({ publisher_role: 'announcer', actual_gm_name: 'Mestre Real', gm_display_name: 'Quem Publicou' }),
    );
    expect(vm.masterName).toBe('Mestre Real');
    expect(vm.visibility.showMaster).toBe(true);
  });

  it('sem actual_gm_name não mostra o nome de quem publicou', () => {
    const vm = mapTableToView(
      makeTableDetail({ publisher_role: 'announcer', actual_gm_name: null, gm_display_name: 'Quem Publicou', master_display_name: 'Sobrescrita' }),
    );
    expect(vm.masterName).toBeUndefined();
    expect(vm.visibility.showMaster).toBe(false);
  });

  it('mesa de mestre (gm) segue usando a sobrescrita e o nome do perfil', () => {
    const vm = mapTableToView(makeTableDetail({ publisher_role: 'gm', master_display_name: 'Sobrescrita' }));
    expect(vm.masterName).toBe('Sobrescrita');
    expect(vm.visibility.showMaster).toBe(true);
  });
});
