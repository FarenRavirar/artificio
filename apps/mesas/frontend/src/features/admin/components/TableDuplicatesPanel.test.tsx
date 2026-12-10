import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { TableDuplicatesPanel } from './TableDuplicatesPanel';
import { listTableDuplicateCandidates, type TableDuplicateCandidate } from '../api/tableDuplicatesApi';

vi.mock('../api/tableDuplicatesApi', () => ({
  listTableDuplicateCandidates: vi.fn(),
  resolveTableDuplicateCandidate: vi.fn(),
  scanTableDuplicateCandidates: vi.fn(),
  TableDuplicateConflictError: class extends Error {},
}));

vi.mock('react-hot-toast', () => ({
  default: { success: vi.fn(), error: vi.fn() },
}));

const listMock = vi.mocked(listTableDuplicateCandidates);

function candidate(overrides: Partial<TableDuplicateCandidate>): TableDuplicateCandidate {
  return {
    id: 'c1',
    score: 0.9,
    signals_json: {},
    status: 'candidate',
    table_id: 't1',
    table_slug: 'mesa-publicada',
    table_title: 'Mesa publicada',
    table_archived_at: null,
    table_status: 'active',
    candidate_table_id: 't2',
    candidate_table_slug: 'mesa-rascunho',
    candidate_table_title: 'Mesa rascunho',
    candidate_table_archived_at: null,
    candidate_table_status: 'draft',
    candidate_parse_case_id: null,
    candidate_draft_id: null,
    candidate_draft_payload: null,
    candidate_draft_parsed_payload: null,
    ...overrides,
  };
}

describe('TableDuplicatesPanel — mesa não publicada', () => {
  beforeEach(() => {
    listMock.mockReset();
  });

  it('mostra mesa em rascunho sem link para /mesas/<slug> e com o selo "não publicada"', async () => {
    listMock.mockResolvedValue([candidate({})]);
    render(<TableDuplicatesPanel />);

    await waitFor(() => expect(screen.getByText('Mesa rascunho')).toBeInTheDocument());
    expect(screen.getByText('Mesa rascunho').closest('a')).toBeNull();
    expect(screen.getAllByText('não publicada')).toHaveLength(1);
    // Mesa publicada continua linkada.
    expect(screen.getByText('Mesa publicada').closest('a')).toHaveAttribute('href', '/mesas/mesa-publicada');
  });

  it('linka a mesa de origem quando ela está em rascunho e a outra não', async () => {
    listMock.mockResolvedValue([candidate({ table_status: 'draft', candidate_table_status: 'active' })]);
    render(<TableDuplicatesPanel />);

    await waitFor(() => expect(screen.getByText('Mesa publicada')).toBeInTheDocument());
    expect(screen.getByText('Mesa publicada').closest('a')).toBeNull();
    expect(screen.getByText('Mesa rascunho').closest('a')).toHaveAttribute('href', '/mesas/mesa-rascunho');
    expect(screen.getAllByText('não publicada')).toHaveLength(1);
  });

  it('sem status (resposta antiga) mantém o link, como antes', async () => {
    listMock.mockResolvedValue([candidate({ table_status: undefined, candidate_table_status: undefined })]);
    render(<TableDuplicatesPanel />);

    await waitFor(() => expect(screen.getByText('Mesa rascunho')).toBeInTheDocument());
    expect(screen.getByText('Mesa rascunho').closest('a')).toHaveAttribute('href', '/mesas/mesa-rascunho');
    expect(screen.queryByText('não publicada')).toBeNull();
  });

  it('mostra o status em português, sem o valor cru em inglês', async () => {
    listMock.mockResolvedValue([candidate({})]);
    render(<TableDuplicatesPanel />);

    await waitFor(() => expect(screen.getByText('Aguardando revisão')).toBeInTheDocument());
    expect(screen.queryByText('candidate')).toBeNull();
  });
});
