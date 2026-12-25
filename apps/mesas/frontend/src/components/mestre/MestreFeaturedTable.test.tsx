import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { MestreFeaturedTable } from './MestreFeaturedTable';
import type { TableCard } from '../../types/tables';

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
  price_type: 'paga',
  price_value: null,
  slots_total: 5,
  slots_open: 4,
  language: 'pt-BR',
  experience_level: 'intermediario',
  featured: true,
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

function renderFeatured(card: TableCard) {
  const { container } = render(
    <MemoryRouter>
      <MestreFeaturedTable table={card} />
    </MemoryRouter>,
  );
  return container;
}

// Mesmo formato do card: vírgula decimal e sem ".0" em valor inteiro.
describe('MestreFeaturedTable — preço', () => {
  it('formata valor com centavos com vírgula', () => {
    const text = renderFeatured({ ...table, price_value: 12.5 }).querySelector('.mestre-featured-table-price')?.textContent;
    expect(text).toContain('R$ 12,50');
    expect(text).not.toContain('12.5');
  });

  it('formata valor inteiro sem centavos', () => {
    const text = renderFeatured({ ...table, price_value: 40 }).querySelector('.mestre-featured-table-price')?.textContent;
    expect(text).toContain('R$ 40');
    expect(text).not.toContain('40,00');
  });

  it('não mostra preço quando price_value é nulo ou não numérico', () => {
    expect(renderFeatured({ ...table, price_value: null }).querySelector('.mestre-featured-table-price')).toBeNull();
    const text = renderFeatured({ ...table, price_value: 'abc' as unknown as number }).textContent;
    expect(text).not.toContain('NaN');
    expect(text).not.toContain('R$');
  });
});
