import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { DuplicatesTab } from './DuplicatesTab';
import { listTableDuplicateCandidates, type TableDuplicateCandidate } from '../../admin/api/tableDuplicatesApi';

vi.mock('../../admin/api/tableDuplicatesApi', () => ({
  listTableDuplicateCandidates: vi.fn(),
}));

vi.mock('react-hot-toast', () => ({
  default: { success: vi.fn(), error: vi.fn() },
}));

const listMock = vi.mocked(listTableDuplicateCandidates);

function tableCandidate(overrides: Partial<TableDuplicateCandidate>): TableDuplicateCandidate {
  return {
    id: 'cand-1',
    score: 0.9,
    signals_json: {},
    status: 'candidate',
    table_id: 'table-1',
    table_slug: 'mesa-1',
    table_title: 'Mesa de exemplo',
    table_archived_at: null,
    candidate_table_id: null,
    candidate_table_slug: null,
    candidate_table_title: null,
    candidate_table_archived_at: null,
    candidate_parse_case_id: 'case-1',
    candidate_draft_id: 'draft-1',
    candidate_draft_payload: null,
    candidate_draft_parsed_payload: null,
    ...overrides,
  };
}

describe('DuplicatesTab: pares com mesa (só leitura)', () => {
  beforeEach(() => {
    listMock.mockReset();
  });

  it('mostra só os pares deste rascunho e indica mesa arquivada', async () => {
    listMock.mockResolvedValue([
      tableCandidate({ id: 'mine', candidate_draft_id: 'draft-1', table_title: 'Mesa do rascunho', table_archived_at: '2026-11-01T00:00:00.000Z' }),
      tableCandidate({ id: 'other', candidate_draft_id: 'draft-2', table_title: 'Outra mesa' }),
    ]);
    render(
      <DuplicatesTab
        draftId="draft-1"
        listDuplicateCandidates={vi.fn().mockResolvedValue([])}
        resolveDuplicateCandidate={vi.fn()}
      />,
    );
    await waitFor(() => expect(screen.getByText('Mesa do rascunho')).toBeInTheDocument());
    expect(screen.getByText('arquivada')).toBeInTheDocument();
    expect(screen.queryByText('Outra mesa')).not.toBeInTheDocument();
  });

  it('mesa em rascunho recebe o selo "não publicada"', async () => {
    listMock.mockResolvedValue([tableCandidate({ table_title: 'Mesa de rascunho', table_status: 'draft', candidate_draft_id: 'draft-1' })]);
    render(
      <DuplicatesTab
        draftId="draft-1"
        listDuplicateCandidates={vi.fn().mockResolvedValue([])}
        resolveDuplicateCandidate={vi.fn()}
      />,
    );
    expect(await screen.findByText('Mesa de rascunho')).toBeInTheDocument();
    expect(screen.getByText('não publicada')).toBeInTheDocument();
  });

  it('erro na busca de candidatos não esconde os pares com mesa', async () => {
    listMock.mockResolvedValue([tableCandidate({ table_title: 'Mesa visível', candidate_draft_id: 'draft-1' })]);
    render(
      <DuplicatesTab
        draftId="draft-1"
        listDuplicateCandidates={vi.fn().mockRejectedValue(new Error('falha nos candidatos'))}
        resolveDuplicateCandidate={vi.fn()}
      />,
    );
    expect(await screen.findByText('Mesa visível')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('falha nos candidatos');
    expect(screen.queryByText('Nenhum candidato de duplicata encontrado para este draft.')).not.toBeInTheDocument();
  });

  it('não mostra "nenhum candidato" enquanto a busca de mesas está em voo', async () => {
    listMock.mockReturnValue(new Promise<TableDuplicateCandidate[]>(() => {}));
    render(
      <DuplicatesTab
        draftId="draft-1"
        listDuplicateCandidates={vi.fn().mockResolvedValue([])}
        resolveDuplicateCandidate={vi.fn()}
      />,
    );
    expect(await screen.findByText('Buscando pares com mesa...')).toBeInTheDocument();
    expect(screen.queryByText('Nenhum candidato de duplicata encontrado para este draft.')).not.toBeInTheDocument();
  });

  it('erro na busca de mesas vira alerta e não mostra "nenhum candidato"', async () => {
    listMock.mockRejectedValue(new Error('falha nas mesas'));
    render(
      <DuplicatesTab
        draftId="draft-1"
        listDuplicateCandidates={vi.fn().mockResolvedValue([])}
        resolveDuplicateCandidate={vi.fn()}
      />,
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('falha nas mesas');
    expect(screen.queryByText('Nenhum candidato de duplicata encontrado para este draft.')).not.toBeInTheDocument();
  });

  it('"Decidir em Possíveis duplicatas" chama o callback do pai, sem link que recarregue a página', async () => {
    listMock.mockResolvedValue([tableCandidate({ table_title: 'Mesa pendente', candidate_draft_id: 'draft-1' })]);
    const onOpenTableDuplicates = vi.fn();
    render(
      <DuplicatesTab
        draftId="draft-1"
        listDuplicateCandidates={vi.fn().mockResolvedValue([])}
        resolveDuplicateCandidate={vi.fn()}
        onOpenTableDuplicates={onOpenTableDuplicates}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Decidir em Possíveis duplicatas' }));
    expect(onOpenTableDuplicates).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('link', { name: 'Decidir em Possíveis duplicatas' })).not.toBeInTheDocument();
  });
});
