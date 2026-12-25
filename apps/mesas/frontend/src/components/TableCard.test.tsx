// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { TableCardComponent } from './TableCard';
import type { TableCard } from '../types/tables';

vi.mock('../contexts/useAuth', () => ({ useAuth: () => ({ isAuthenticated: false }) }));
vi.mock('../utils/auth', () => ({ startSsoLogin: vi.fn() }));

const table: TableCard = {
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
  gm_slug: 'mestre-teste',
  gm_avatar_url: null,
  gm_display_name: 'Mestre Teste',
  gm_bio_long: null,
  is_ddal: false,
  is_covil: false,
  created_at: '2026-08-21T00:00:00.000Z',
};

describe('TableCardComponent — semântica de links', () => {
  it('mantém links do card e do mestre como irmãos, sem âncora ou botão aninhado', () => {
    const queryClient = new QueryClient();
    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <TableCardComponent table={table} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(container.querySelector('a a')).toBeNull();
    expect(container.querySelector('a button')).toBeNull();
    // O link do título é o link do card (spec 108 §3: `h3` é o link esticado).
    expect(container.querySelector('article h3 > a[href="/mesas/mesa-teste"]')).not.toBeNull();
    expect(container.querySelector('a[href="/mestre/mestre-teste"]')).not.toBeNull();
  });

  it('mantém o link externo da plataforma VTT interativo sobre o link de fundo', () => {
    const queryClient = new QueryClient();
    const tableWithVtt: TableCard = {
      ...table,
      vtt_platform: {
        id: '11111111-1111-4111-8111-111111111111',
        slug: 'foundry-vtt',
        name: 'Foundry VTT',
        logo_filename: 'foundry.svg',
        website_url: 'https://foundryvtt.com/',
      },
    };
    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <TableCardComponent table={tableWithVtt} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const vttLink = container.querySelector<HTMLAnchorElement>('a[href="https://foundryvtt.com/"]');
    expect(vttLink).not.toBeNull();
    expect(vttLink).toHaveClass('pointer-events-auto');
    expect(vttLink).toHaveAttribute('target', '_blank');
    expect(vttLink).toHaveAttribute('rel', 'noopener noreferrer');
  });

  // O link do título é o único elemento acessível do card; o nome acessível tem
  // que acompanhar o estado visível (WCAG 2.5.3).
  it('nomeia o link do card pelo estado: "Ver mesa" ou "Mesa lotada"', () => {
    const queryClient = new QueryClient();
    const { container, rerender } = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <TableCardComponent table={table} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(container.querySelector('article h3 > a')).toHaveAttribute(
      'aria-label',
      'Ver mesa: Mesa teste',
    );

    const fullTable: TableCard = { ...table, slots_open: 0 };
    rerender(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <TableCardComponent table={fullTable} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(container.querySelector('article h3 > a')).toHaveAttribute(
      'aria-label',
      'Mesa lotada: Mesa teste',
    );
  });

  it('o link do título estica sobre o card inteiro (after:absolute) e tem foco visível', () => {
    const queryClient = new QueryClient();
    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <TableCardComponent table={table} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const cardLink = container.querySelector('article h3 > a[href="/mesas/mesa-teste"]');
    expect(cardLink).toHaveClass('after:absolute', 'after:inset-0');
    expect(cardLink?.className).toContain('[&:focus-visible]:after:outline-[3px]');
  });

  it('não mostra botão de favoritar nem CTA por card (spec 108 §2)', () => {
    const queryClient = new QueryClient();
    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <TableCardComponent table={table} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(container.querySelector('button')).toBeNull();
    expect(container.textContent).not.toContain('Entrar na mesa');
    expect(container.textContent).not.toContain('Ver detalhes');
  });
});

// Spec 108 §3: vagas em texto, horário a combinar, capa ausente ou quebrada.
describe('TableCardComponent — vagas, horário e capa (spec 108)', () => {
  function renderCard(card: TableCard, coverSizes?: string) {
    const queryClient = new QueryClient();
    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <TableCardComponent table={card} coverSizes={coverSizes} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    return container;
  }

  it('mostra "N de M vagas", "Última vaga" e "Lotada" conforme as vagas abertas', () => {
    expect(renderCard({ ...table, slots_open: 4, slots_total: 5 }).textContent).toContain('4 de 5 vagas');
    expect(renderCard({ ...table, slots_open: 1, slots_total: 5 }).textContent).toContain('Última vaga');
    expect(renderCard({ ...table, slots_open: 0, slots_total: 5 }).textContent).toContain('Lotada');
  });

  it('mostra "Horário a combinar" quando a mesa não tem schedule', () => {
    const container = renderCard({ ...table, next_schedule: null });
    expect(container.textContent).toContain('Horário a combinar');
  });

  it('usa o nome do sistema como fundo quando não há capa', () => {
    const container = renderCard({ ...table, cover_url: null });
    expect(container.querySelector('article img')).toBeNull();
    expect(container.textContent).toContain('Dungeons & Dragons');
  });

  it('a capa usa o `sizes` que a grade passa, e o do catálogo quando não passa', () => {
    const capa = 'https://res.cloudinary.com/dnln0btbo/image/upload/v1788537783/mesas_rpg/abc123.jpg';
    const daGrade = '(min-width: 1200px) 370px, 100vw';
    expect(renderCard({ ...table, cover_url: capa }, daGrade).querySelector('article img')?.getAttribute('sizes')).toBe(daGrade);
    expect(renderCard({ ...table, cover_url: capa }).querySelector('article img')?.getAttribute('sizes')).toContain('280px');
  });

  it('troca a capa quebrada pelo fundo com o nome do sistema', () => {
    const container = renderCard({ ...table, cover_url: 'https://cdn.example.com/capa.jpg' });
    const img = container.querySelector('article img');
    expect(img).not.toBeNull();
    fireEvent.error(img!);
    expect(container.querySelector('article img')).toBeNull();
    expect(container.textContent).toContain('Dungeons & Dragons');
  });
});

// R24/A27 (spec 096): faixa etária visível no card do catálogo. Faixas reais
// ganham o selo 🔞; 'livre' aparece como marcador discreto "Livre", sem o selo
// de restrição (decisão do mantenedor, 2026-08-24); ausente (null) ou valor
// fora do enum fica em silêncio.
describe('TableCardComponent — faixa etária (R24/A27)', () => {
  function renderCard(card: TableCard) {
    const queryClient = new QueryClient();
    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <TableCardComponent table={card} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    return container;
  }

  it('exibe o selo quando a mesa tem faixa etária real (+16)', () => {
    const container = renderCard({ ...table, age_rating: '+16' });
    expect(container.querySelector('article')).not.toBeNull();
    expect(container.textContent).toContain('+16');
    expect(container.textContent).toContain('🔞');
  });

  it('exibe o marcador "Livre" para mesa livre, sem o selo de restrição', () => {
    // Decisão do mantenedor (2026-08-24): ao escolher Livre, tem que aparecer
    // no card — mas discreto, sem o 🔞 (A27: "não ganha selo ruidoso").
    const container = renderCard({ ...table, age_rating: 'livre' });
    expect(container.textContent).toContain('Mesa teste');
    expect(container.textContent).toContain('Livre');
    expect(container.textContent).not.toContain('🔞');
  });

  it('não quebra e não exibe marcador quando a faixa é ausente (null)', () => {
    const container = renderCard({ ...table, age_rating: null });
    expect(container.textContent).toContain('Mesa teste');
    expect(container.textContent).not.toContain('🔞');
    expect(container.textContent).not.toContain('Livre');
  });

  it('não exibe marcador para valor fora do enum (lista positiva)', () => {
    // Valor inesperado (ex.: 'Livre' capitalizado vindo de backend antigo)
    // fica em silêncio — nunca vira selo com texto estranho.
    const container = renderCard({
      ...table,
      age_rating: 'Livre' as unknown as NonNullable<TableCard['age_rating']>,
    });
    expect(container.textContent).toContain('Mesa teste');
    expect(container.textContent).not.toContain('Livre');
    expect(container.textContent).not.toContain('🔞');
  });
});

// T4.0u (spec 096): o card decide "Horário Personalizado" (R20) pelo status da
// TABELA (schedule_day_status='to_define') que o backend compõe no
// next_schedule, junto do texto livre gravado em table_schedules.notes.
describe('TableCardComponent — horário personalizado (T4.0u)', () => {
  function renderCard(card: TableCard) {
    const queryClient = new QueryClient();
    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <TableCardComponent table={card} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    return container;
  }

  it('exibe "Horário Personalizado" sem a nota do mestre quando status é to_define (spec 108 §2)', () => {
    const container = renderCard({
      ...table,
      next_schedule: {
        day_of_week: 'sexta',
        start_time: '20:00:00',
        frequency: 'semanal',
        schedule_day_status: 'to_define',
        notes: 'Sessões combinadas direto com o grupo',
      },
    });
    expect(container.textContent).toContain('Horário Personalizado');
    expect(container.textContent).not.toContain('Sessões combinadas direto com o grupo');
    // O dia/horário placeholder da linha (day_of_week/start_time são NOT NULL)
    // nunca vira rótulo quando a agenda é personalizada.
    expect(container.textContent).not.toContain('Sex · 20:00');
  });

  it('exibe "Horário Personalizado" sem subtítulo quando status é to_define sem notes', () => {
    const container = renderCard({
      ...table,
      next_schedule: {
        day_of_week: 'sexta',
        start_time: '20:00:00',
        frequency: 'semanal',
        schedule_day_status: 'to_define',
        notes: null,
      },
    });
    expect(container.textContent).toContain('Horário Personalizado');
    expect(container.textContent).not.toContain('Sex · 20:00');
  });

  it('exibe dia e horário normalmente quando o status é defined', () => {
    const container = renderCard({
      ...table,
      next_schedule: {
        day_of_week: 'sexta',
        start_time: '20:00:00',
        frequency: 'semanal',
        schedule_day_status: 'defined',
        notes: null,
      },
    });
    expect(container.textContent).toContain('Sex · 20:00');
    expect(container.textContent).not.toContain('Horário Personalizado');
  });

  it('mantém o comportamento antigo quando o payload não traz o status novo (retrocompatibilidade)', () => {
    const container = renderCard({
      ...table,
      next_schedule: { day_of_week: 'sexta', start_time: '20:00:00', frequency: 'semanal' },
    });
    expect(container.textContent).toContain('Sex · 20:00');
    expect(container.textContent).not.toContain('Horário Personalizado');
  });

  // B2 (revisão adversarial Fase 4): a lista de mesas não tem normalizador
  // (useFetchTables/catalogService devolvem `json.data` cru) — o guard de tipo
  // no card garante que payload fora do contrato não quebra a renderização.
  it('não quebra quando o payload traz dia/horário fora do contrato (B2)', () => {
    const container = renderCard({
      ...table,
      next_schedule: {
        day_of_week: null,
        start_time: '20:00:00',
        frequency: 'semanal',
      } as unknown as TableCard['next_schedule'],
    });
    // Sem crash e sem bloco de agenda: o card inteiro continua de pé.
    expect(container.textContent).toContain('Mesa teste');
    expect(container.textContent).not.toContain('20:00');
  });

  it('ignora notes fora do contrato no ramo to_define (B2)', () => {
    const container = renderCard({
      ...table,
      next_schedule: {
        day_of_week: 'sexta',
        start_time: '20:00:00',
        frequency: 'semanal',
        schedule_day_status: 'to_define',
        notes: { hostil: true } as unknown as string,
      },
    });
    // `notes` não-string nunca vira child do React (objeto quebraria o render).
    expect(container.textContent).toContain('Horário Personalizado');
    expect(container.textContent).not.toContain('hostil');
  });
});

// Spec 108 §3 (T11): preço com vírgula, dia com acento e vagas com cor fixa (o card é escuro nos dois temas).
describe('TableCardComponent — preço, dia e vagas (spec 108 T11)', () => {
  function renderCard(card: TableCard) {
    const queryClient = new QueryClient();
    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <TableCardComponent table={card} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    return container;
  }

  it('formata o preço com vírgula e sem espaço antes de "/sessão"', () => {
    const container = renderCard({ ...table, price_type: 'paga', price_value: 12.5 });
    expect(container.textContent).toContain('R$ 12,50/sessão');
    expect(renderCard({ ...table, price_type: 'paga', price_value: 40 }).textContent).toContain('R$ 40/sessão');
  });

  it('omite o preço quando price_value não é numérico (sem "R$ NaN")', () => {
    const text = renderCard({ ...table, price_type: 'paga', price_value: 'abc' as unknown as number }).textContent;
    expect(text).not.toContain('NaN');
    expect(text).not.toContain('/sessão');
  });

  it('abrevia o dia com acento e separa do horário com "·"', () => {
    const container = renderCard({
      ...table,
      next_schedule: { day_of_week: 'sábado', start_time: '18:30:00', frequency: 'semanal', schedule_day_status: 'defined' },
    });
    expect(container.textContent).toContain('Sáb · 18:30');
  });

  it('"Última vaga" usa o token de alerta, não o laranja da marca', () => {
    const container = renderCard({ ...table, slots_open: 1, slots_total: 5 });
    const vagas = Array.from(container.querySelectorAll('span')).find((el) => el.textContent === 'Última vaga');
    expect(vagas?.className).toContain('text-[var(--state-danger-fg)]');
    expect(vagas?.className).not.toContain('text-[var(--danger-soft)]');
    expect(vagas?.className).not.toContain('--fg)');
  });

  it('selo "Lotada" fixa a cor do texto por token de superfície (o override .text-white do claro dava 3,9:1)', () => {
    const container = renderCard({ ...table, slots_open: 0, slots_total: 5 });
    const selo = Array.from(container.querySelectorAll('span')).find((el) => el.textContent === 'Lotada' && el.className.includes('bg-red-600'));
    expect(selo?.className).toContain('text-[var(--artificio-light-surface)]');
    expect(selo?.className).not.toContain('text-white');
  });

  it('o hover não usa a cor da marca', () => {
    const container = renderCard(table);
    const article = container.querySelector('article');
    expect(article?.className).not.toContain('artificio-orange');
  });
});
