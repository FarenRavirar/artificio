// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { TableSchedules } from './TableSchedules';
import type { TableViewModel } from '../types/tableView.types';

function makeVm(schedules: Array<Record<string, unknown>>): TableViewModel {
  return {
    cta: { label: 'Entrar', disabled: false, variant: 'primary', action: 'scroll-contact' },
    urgency: { label: '2 vagas disponíveis', tone: 'low', icon: '✓' },
    visibility: { showPrice: false, showSchedules: true, showMaster: true, showFullDetails: true, compact: false },
    id: 't1',
    slug: 'mesa-teste',
    title: 'Mesa Teste',
    schedules,
    contacts: [],
    language: 'pt-BR',
  } as unknown as TableViewModel;
}

describe('TableSchedules — horário sem segundos', () => {
  it('mostra início e fim em HH:MM quando o banco devolve HH:MM:SS', () => {
    render(
      <TableSchedules
        vm={makeVm([{ id: 's1', day_of_week: 'sábado', start_time: '19:00:00', end_time: '23:00:00', frequency: 'semanal' }])}
      />,
    );
    expect(screen.getByText('19:00 - 23:00')).toBeTruthy();
    expect(screen.queryByText(/:00:00/)).toBeNull();
  });

  it('mostra só o início em HH:MM quando end_time é null', () => {
    render(
      <TableSchedules
        vm={makeVm([{ id: 's1', day_of_week: 'sábado', start_time: '19:00:00', end_time: null, frequency: 'semanal' }])}
      />,
    );
    expect(screen.getByText('19:00')).toBeTruthy();
  });
});
