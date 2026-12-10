import { isValidTime, normalizeTime, extractContacts, validateDraftForSync, buildTableData, buildTableDraftFields, extractSchedules } from '../syncHelpers.js';
import type { ImportTableDraft, DiscordTableDraftTable } from '../types.js';

// Achado de revisão: o caminho Discord persiste fora do zod; description/rules_notes precisam do mesmo sanitizador.
describe('buildTableDraftFields — Markdown do usuário sanitizado (achado de revisão)', () => {
  const draftWith = (table: Partial<DiscordTableDraftTable>) => ({ table: { title: 'Mesa', ...table } }) as unknown as ImportTableDraft;

  it('sanitiza description e rules_notes com o mesmo sanitizador do schema de mesa', () => {
    const fields = buildTableDraftFields(
      draftWith({ description: 'Texto <img src=x onerror=alert(1)>', rules_notes: '<script>alert(1)</script>Regras' }),
      null,
      null,
    );
    expect(fields.description).toContain('Texto');
    expect(fields.description).not.toMatch(/onerror|alert\(/i);
    expect(fields.rules_notes).toContain('Regras');
    expect(fields.rules_notes).not.toMatch(/script|alert\(/i);
  });

  it('branco e só espaço viram null em description e rules_notes', () => {
    const fields = buildTableDraftFields(draftWith({ description: '  \n ', rules_notes: '   ' }), null, null);
    expect(fields.description).toBeNull();
    expect(fields.rules_notes).toBeNull();
  });

  it('ausente continua null', () => {
    const fields = buildTableDraftFields(draftWith({}), null, null);
    expect(fields.description).toBeNull();
    expect(fields.rules_notes).toBeNull();
  });
});

function makeDraftTable(overrides: Partial<DiscordTableDraftTable> = {}): DiscordTableDraftTable {
  return {
    title: 'Mesa Teste',
    system_name: null,
    system_id: 'sys-1',
    raw_system_hint: null,
    type: 'campanha',
    modality: 'online',
    price_type: 'gratuita',
    price_value: null,
    price_value_monthly: null,
    accepts_donations: false,
    suggested_donation_value: null,
    slots_total: 4,
    slots_open: 4,
    day_of_week: 'sabado',
    start_time: '19:00',
    frequency: null,
    description: 'descricao',
    rules_notes: null,
    contact_discord: null,
    contact_discord_explicit: false,
    contact_url: null,
    host_discord_id: null,
    raw_gm_name: null,
    scenario_id: null,
    raw_scenario_hint: null,
    vtt_platform_id: null,
    communication_platform_id: null,
    age_rating: null,
    setting_name: null,
    setting_styles: null,
    experience_level: null,
    table_level: null,
    requires_pc: null,
    requires_camera: null,
    requires_microphone: null,
    session_zero_free: null,
    cover_url: null,
    cover_url_source: null,
    cover_quality: null,
    _slots_ambiguity: null,
    _homebrew_suspect: null,
    _notes: [],
    ...overrides,
  };
}

function makeDraft(overrides: Partial<DiscordTableDraftTable> = {}): ImportTableDraft {
  return {
    source: {} as ImportTableDraft['source'],
    table: makeDraftTable(overrides),
    confidence: 1,
    confidence_tier: 'high' as ImportTableDraft['confidence_tier'],
    missing_fields: [],
  };
}

describe('isValidTime', () => {
  it('accepts valid HH:MM from 00:00 to 23:59', () => {
    expect(isValidTime('00:00')).toBe(true);
    expect(isValidTime('08:30')).toBe(true);
    expect(isValidTime('19:00')).toBe(true);
    expect(isValidTime('23:59')).toBe(true);
  });

  it('accepts valid HH:MM:SS', () => {
    expect(isValidTime('19:00:00')).toBe(true);
    expect(isValidTime('23:59:59')).toBe(true);
  });

  it('rejects impossible hours (24:00, 99:99)', () => {
    expect(isValidTime('24:00')).toBe(false);
    expect(isValidTime('99:99')).toBe(false);
    expect(isValidTime('25:30')).toBe(false);
  });

  it('rejects impossible minutes', () => {
    expect(isValidTime('12:60')).toBe(false);
    expect(isValidTime('12:99')).toBe(false);
  });

  it('rejects invalid formats', () => {
    expect(isValidTime('')).toBe(false);
    expect(isValidTime('abc')).toBe(false);
    expect(isValidTime('20h')).toBe(false);
    expect(isValidTime(19)).toBe(false);
    expect(isValidTime(null)).toBe(false);
    expect(isValidTime(undefined)).toBe(false);
  });
});

describe('normalizeTime', () => {
  it('normalizes "19h" → "19:00"', () => {
    expect(normalizeTime('19h')).toBe('19:00');
  });

  it('normalizes "20h30" → "20:30"', () => {
    expect(normalizeTime('20h30')).toBe('20:30');
  });

  it('returns "19:00" unchanged (already valid)', () => {
    expect(normalizeTime('19:00')).toBe('19:00');
  });

  it('returns null for invalid hour (99h → 99:00 rejected by isValidTime)', () => {
    expect(normalizeTime('99h')).toBeNull();
  });

  it('returns null for invalid hour (25h30 → 25:30 rejected by isValidTime)', () => {
    expect(normalizeTime('25h30')).toBeNull();
  });

  it('returns null for invalid minute (12h99 → 12:99 rejected by isValidTime)', () => {
    expect(normalizeTime('12h99')).toBeNull();
  });

  it('returns null for non-time text', () => {
    expect(normalizeTime('noite')).toBeNull();
    expect(normalizeTime('')).toBeNull();
  });
});

// ─── Fase G/F (spec 058): fallback de contato via host_discord_id + categorização real ───

describe('extractContacts', () => {
  it('fallback pro host_discord_id quando não há contact_url nem contact_discord (Fase G)', () => {
    const draft = makeDraft({ host_discord_id: 'author-123' });
    const contacts = extractContacts(draft);

    expect(contacts).toHaveLength(1);
    expect(contacts[0]).toMatchObject({ channel: 'discord', value: 'author-123' });
  });

  it('não usa fallback quando já há contact_discord explícito', () => {
    const draft = makeDraft({ contact_discord: 'explicit-discord', host_discord_id: 'author-123' });
    const contacts = extractContacts(draft);

    expect(contacts).toHaveLength(1);
    expect(contacts[0]).toMatchObject({ channel: 'discord', value: 'explicit-discord' });
  });

  it('retorna vazio quando não há nenhum sinal de contato (nem host_discord_id)', () => {
    const draft = makeDraft({});
    expect(extractContacts(draft)).toHaveLength(0);
  });

  it.each([
    ['https://wa.me/5511999999999', 'whatsapp', 'WhatsApp, não form (Fase F)'],
    ['https://discord.gg/abc123', 'discord', 'Discord'],
    ['https://forms.gle/abc123', 'form', 'outro link qualquer (fallback genérico mantido)'],
  ])('categoriza link de %s como channel %s (%s)', (contactUrl, expectedChannel) => {
    const draft = makeDraft({ contact_url: contactUrl });
    const contacts = extractContacts(draft);

    expect(contacts.some((c) => c.channel === expectedChannel)).toBe(true);
  });

  // ─── Regra do mantenedor 2026-08-03: link de contato exige link válido ───

  it('não duplica o mesmo nick vindo por contact_discord e contact_url', () => {
    // Estado real de 3 mesas ativas em produção (uwill, .zero9899, kauarang):
    // a dedup antiga comparava canal E valor, então `discord:uwill` não colidia
    // com `form:uwill` e o par entrava junto — um dos botões levava a
    // `https://uwill/`, erro de DNS.
    const draft = makeDraft({ contact_discord: 'uwill', contact_url: 'uwill' });
    const contacts = extractContacts(draft);

    expect(contacts).toHaveLength(1);
    expect(contacts[0]).toMatchObject({ channel: 'discord', value: 'uwill' });
  });

  it('texto sem host alcançável vira contato Discord, não formulário', () => {
    const draft = makeDraft({ contact_url: 'kauarang' });
    const contacts = extractContacts(draft);

    expect(contacts).toHaveLength(1);
    expect(contacts[0]).toMatchObject({ channel: 'discord', value: 'kauarang' });
  });

  it('link real continua entrando como formulário com o rótulo de inscrição', () => {
    const draft = makeDraft({ contact_url: 'https://forms.gle/abc123' });
    const contacts = extractContacts(draft);

    expect(contacts).toHaveLength(1);
    expect(contacts[0]).toMatchObject({
      channel: 'form',
      value: 'https://forms.gle/abc123',
      label: 'Ticket / Inscrição',
    });
  });

  it.each([
    ['contato@exemplo.com', 'email'],
    ['mailto:contato@exemplo.com', 'email'],
    ['(11) 99999-9999', 'phone'],
    ['tel:+5511999999999', 'phone'],
  ])('mantém %s no canal %s em vez de converter em discord', (contactUrl, expectedChannel) => {
    // Exigir host HTTPS de todo canal convertia e-mail e telefone em Discord:
    // o parser classificava certo e o guard de link desfazia logo depois.
    const draft = makeDraft({ contact_url: contactUrl });
    const contacts = extractContacts(draft);

    expect(contacts).toHaveLength(1);
    expect(contacts[0]).toMatchObject({ channel: expectedChannel, value: contactUrl });
  });

  it('mestre com Discord e formulário real mantém os dois canais', () => {
    const draft = makeDraft({ contact_discord: 'uwill', contact_url: 'https://forms.gle/abc123' });
    const contacts = extractContacts(draft);

    expect(contacts).toHaveLength(2);
    expect(contacts.map((c) => c.channel).sort()).toEqual(['discord', 'form']);
  });
});

describe('buildTableData — Fase E (spec 058): campos novos da Fase B/C propagados pra mesa publicada', () => {
  it('propaga todos os campos novos do draft pro insert da mesa (sem perda silenciosa)', () => {
    const draft = makeDraft({
      scenario_id: 'scenario-1',
      // '18+' legado (formato invertido pré-fix 2026-07-08, fora do tipo atual
      // de propósito) — o insert deve normalizar pro enum Postgres real '+18'.
      age_rating: '18+' as unknown as ImportTableDraft['table']['age_rating'],
      vtt_platform_id: 'foundry',
      communication_platform_id: 'discord-plat',
      experience_level: 'veterano',
      table_level: 'avancado',
      setting_name: 'Golarion',
      setting_styles: ['Fantasia', 'Mistério'],
      requires_pc: true,
      requires_camera: true,
      requires_microphone: true,
      session_zero_free: true,
    });

    const tableData = buildTableData(draft, { sourceId: 'src-1', sourceUrl: null, gmName: 'GM' }, 'slug-1', null);

    expect(tableData).toMatchObject({
      scenario_id: 'scenario-1',
      age_rating: '+18',
      vtt_platform_id: 'foundry',
      communication_platform_id: 'discord-plat',
      experience_level: 'veterano',
      table_level: 'avancado',
      setting_name: 'Golarion',
      setting_styles: ['Fantasia', 'Mistério'],
      requires_pc: true,
      requires_camera: true,
      requires_microphone: true,
      session_zero_free: true,
    });
  });

  it('usa defaults seguros (false/null/todos) quando campos novos não vieram preenchidos', () => {
    const draft = makeDraft({});
    const tableData = buildTableData(draft, { sourceId: 'src-1', sourceUrl: null, gmName: 'GM' }, 'slug-1', null);

    expect(tableData).toMatchObject({
      scenario_id: null,
      age_rating: null,
      vtt_platform_id: null,
      communication_platform_id: null,
      experience_level: 'todos',
      table_level: null,
      setting_name: null,
      setting_styles: null,
      requires_pc: false,
      requires_camera: false,
      requires_microphone: false,
      session_zero_free: false,
    });
  });
});

// Achado do mantenedor (2026-07-13): draft "a definir" (dia/horário, mesmo
// sentinela 'to_define'/vazio do form manual SessionRepeater.tsx) descartava
// a sessão inteira em silêncio em extractSchedules e travava 422 em
// validateDraftForSync — precisa funcionar fim a fim, não só na UI.
describe('extractSchedules — dia/horário "a definir" (achado 2026-07-13)', () => {
  it('não cria sessão quando day_of_week é "to_define" (mesmo com horário válido)', () => {
    const draft = makeDraft({ day_of_week: 'to_define', start_time: '19:00' });
    expect(extractSchedules(draft)).toEqual([]);
  });

  it('não cria sessão quando start_time está vazio (mesmo com dia válido)', () => {
    const draft = makeDraft({ day_of_week: 'sabado', start_time: '' });
    expect(extractSchedules(draft)).toEqual([]);
  });

  it('continua criando sessão normal quando dia e horário são válidos', () => {
    const draft = makeDraft({ day_of_week: 'sábado', start_time: '19:00' });
    const schedules = extractSchedules(draft);
    expect(schedules).toHaveLength(1);
    expect(schedules[0]).toMatchObject({ day_of_week: 'sábado', start_time: '19:00' });
  });
});

describe('validateDraftForSync — dia/horário "a definir" não bloqueia sync (achado 2026-07-13)', () => {
  it('não bloqueia sync quando day_of_week é "to_define"', () => {
    const draft = makeDraft({ day_of_week: 'to_define' as ImportTableDraft['table']['day_of_week'] });
    const missing = validateDraftForSync(draft);
    expect(missing).not.toContain('day_of_week');
  });

  it('não bloqueia sync quando start_time está vazio', () => {
    const draft = makeDraft({ start_time: '' });
    const missing = validateDraftForSync(draft);
    expect(missing).not.toContain('start_time');
  });

  it('continua bloqueando sync quando dia é valor inválido (nem enum nem to_define)', () => {
    const draft = makeDraft({ day_of_week: 'dia-invalido' as ImportTableDraft['table']['day_of_week'] });
    const missing = validateDraftForSync(draft);
    expect(missing).toContain('day_of_week');
  });
});

describe('buildTableData — schedule_day_status/schedule_time_status propagam "a definir" (achado 2026-07-13)', () => {
  it('marca schedule_day_status/schedule_time_status como to_define quando draft é "a definir"', () => {
    const draft = makeDraft({ day_of_week: 'to_define', start_time: '' });
    const tableData = buildTableData(draft, { sourceId: 'src-1', sourceUrl: null, gmName: 'GM' }, 'slug-1', null);

    expect(tableData).toMatchObject({
      schedule_day_status: 'to_define',
      schedule_time_status: 'to_define',
      schedule_day_hint: null,
      schedule_time_hint: null,
    });
  });

  it('marca schedule_day_status/schedule_time_status como defined + hint quando draft tem dia/horário reais', () => {
    const draft = makeDraft({ day_of_week: 'sábado', start_time: '19:00' });
    const tableData = buildTableData(draft, { sourceId: 'src-1', sourceUrl: null, gmName: 'GM' }, 'slug-1', null);

    expect(tableData).toMatchObject({
      schedule_day_status: 'defined',
      schedule_time_status: 'defined',
      schedule_day_hint: 'sábado',
      schedule_time_hint: '19:00',
    });
  });
});

describe('validateDraftForSync — Fase G (host_discord_id conta como contato válido)', () => {
  it('não bloqueia sync quando só há host_discord_id (sem contact_url/contact_discord)', () => {
    const draft = makeDraft({ host_discord_id: 'author-123' });
    const missing = validateDraftForSync(draft);

    expect(missing).not.toContain('contact_url/contact_discord');
  });

  it('bloqueia sync quando não há contact_url, contact_discord nem host_discord_id', () => {
    const draft = makeDraft({});
    const missing = validateDraftForSync(draft);

    expect(missing).toContain('contact_url/contact_discord');
  });
});

// Spec 106 T8.2: o UPDATE da ressincronização zera a coluna legada `slots_filled`. O INSERT usa
// o DEFAULT 0, mas o UPDATE preservaria um valor antigo acima do novo `slots_total` e o CHECK
// `slots_filled_valid` barraria o sync. Sem harness de banco para `syncDraftToTable`, o teste
// prende a forma do `.set(...)`.
describe('syncDraftToTable — UPDATE zera slots_filled legado', () => {
  it('slots_filled: 0 vem depois do spread de buildTableDraftFields no UPDATE', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync(new URL('../syncHelpers.ts', import.meta.url), 'utf8');
    const update = source.slice(source.indexOf(".updateTable('tables')"));
    const spread = update.indexOf('...buildTableDraftFields(');
    expect(spread).toBeGreaterThanOrEqual(0);
    expect(update.indexOf('slots_filled: 0')).toBeGreaterThan(spread);
  });
});
