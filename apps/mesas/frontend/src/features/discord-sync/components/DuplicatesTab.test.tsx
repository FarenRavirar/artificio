// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import toast from 'react-hot-toast';
import { DuplicatesTab } from './DuplicatesTab';
import type { DuplicateCandidate } from '../types';

vi.mock('../../admin/api/tableDuplicatesApi', () => ({
  listTableDuplicateCandidates: vi.fn().mockResolvedValue([]),
}));

vi.mock('react-hot-toast', () => ({
  default: { success: vi.fn(), error: vi.fn() },
}));

const baseCandidate: DuplicateCandidate = {
  id: 'dup-1',
  score: 0.93,
  match_kind: 'exact',
  signals: { raw_hash_exact: true, same_channel: true },
  status: 'candidate',
  reviewed_by: null,
  reviewed_at: null,
  created_at: '2026-07-01T00:00:00Z',
  candidate_case_id: 'case-2',
  candidate_draft_id: 'draft-2',
  candidate_normalized_text: 'mesa igual ja importada',
  candidate_final_action: 'draft',
  candidate_draft_status: 'draft',
  candidate_draft_data: null,
};

describe('DuplicatesTab', () => {
  it('lista candidatos e sinais de duplicata', async () => {
    render(
      <DuplicatesTab
        draftId="draft-1"
        listDuplicateCandidates={vi.fn().mockResolvedValue([baseCandidate])}
        resolveDuplicateCandidate={vi.fn()}
      />,
    );

    expect(await screen.findByText('Duplicata exata')).toBeInTheDocument();
    expect(screen.getByText('score: 93%')).toBeInTheDocument();
    expect(screen.getByText('texto idêntico')).toBeInTheDocument();
    expect(screen.getByText('mesmo canal')).toBeInTheDocument();
    expect(screen.getByText('mesa igual ja importada')).toBeInTheDocument();
  });

  it('registra decisão humana e atualiza o status local', async () => {
    const decided = {
      ...baseCandidate,
      status: 'rejected_duplicate' as const,
      reviewed_by: 'admin-test',
      reviewed_at: '2026-07-01T01:00:00Z',
    };
    const resolveDuplicateCandidate = vi.fn().mockResolvedValue(decided);

    render(
      <DuplicatesTab
        draftId="draft-1"
        listDuplicateCandidates={vi.fn().mockResolvedValueOnce([baseCandidate]).mockResolvedValue([decided])}
        resolveDuplicateCandidate={resolveDuplicateCandidate}
      />,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Não é duplicata' }));

    await waitFor(() => {
      expect(resolveDuplicateCandidate).toHaveBeenCalledWith('dup-1', 'rejected_duplicate');
      expect(toast.success).toHaveBeenCalledWith('Decisão registrada.');
    });
    expect(screen.getByText('Rejeitada (não é duplicata)')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Não é duplicata' })).not.toBeInTheDocument();
  });

  it('recarrega candidatos após decidir para linhas irmãs do mesmo par não ficarem com botões', async () => {
    const sibling = { ...baseCandidate, id: 'dup-2' };
    const decidedFirst = { ...baseCandidate, status: 'rejected_duplicate' as const };
    const decidedSibling = { ...sibling, status: 'rejected_duplicate' as const };
    const listDuplicateCandidates = vi.fn()
      .mockResolvedValueOnce([baseCandidate, sibling])
      .mockResolvedValue([decidedFirst, decidedSibling]);
    const resolveDuplicateCandidate = vi.fn().mockResolvedValue(decidedFirst);

    render(
      <DuplicatesTab
        draftId="draft-1"
        listDuplicateCandidates={listDuplicateCandidates}
        resolveDuplicateCandidate={resolveDuplicateCandidate}
      />,
    );

    const buttons = await screen.findAllByRole('button', { name: 'Não é duplicata' });
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[0]);

    await waitFor(() => expect(listDuplicateCandidates).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Não é duplicata' })).not.toBeInTheDocument());
    expect(screen.getAllByText('Rejeitada (não é duplicata)')).toHaveLength(2);
  });

  it('mostra estado vazio quando nao ha candidatos', async () => {
    render(
      <DuplicatesTab
        draftId="draft-1"
        listDuplicateCandidates={vi.fn().mockResolvedValue([])}
        resolveDuplicateCandidate={vi.fn()}
      />,
    );

    expect(await screen.findByText('Nenhum candidato de duplicata encontrado para este draft.')).toBeInTheDocument();
  });

  it('limpa candidatos antigos e volta para loading quando draftId muda', async () => {
    // Spec 088 — o tipo precisa da anotacao explicita porque a atribuicao
    // acontece dentro do callback do `Promise`, que o TS nao sabe que ja
    // rodou: sem ela o narrowing reduz a variavel a `null` e a chamada la
    // embaixo vira `never has no call signatures`.
    let resolveSecondRequest: ((value: DuplicateCandidate[]) => void) | null = null;
    const listDuplicateCandidates = vi.fn()
      .mockResolvedValueOnce([baseCandidate])
      .mockImplementationOnce(() => new Promise<DuplicateCandidate[]>((resolve) => {
        resolveSecondRequest = resolve;
      }));

    const { rerender } = render(
      <DuplicatesTab
        draftId="draft-1"
        listDuplicateCandidates={listDuplicateCandidates}
        resolveDuplicateCandidate={vi.fn()}
      />,
    );

    expect(await screen.findByText('mesa igual ja importada')).toBeInTheDocument();

    rerender(
      <DuplicatesTab
        draftId="draft-2"
        listDuplicateCandidates={listDuplicateCandidates}
        resolveDuplicateCandidate={vi.fn()}
      />,
    );

    expect(screen.getByText('Buscando candidatos de duplicata...')).toBeInTheDocument();
    expect(screen.queryByText('mesa igual ja importada')).not.toBeInTheDocument();

    // O `?.` de antes escondia um risco: se a segunda requisicao nunca
    // tivesse sido disparada, `resolveSecondRequest` seria `null`, a chamada
    // viraria no-op e o teste passaria sem exercitar nada. Assertar primeiro
    // transforma isso em falha visivel — e o `expect` tambem quebra o
    // narrowing que reduzia a variavel a `never`.
    expect(resolveSecondRequest).not.toBeNull();
    (resolveSecondRequest as unknown as (value: DuplicateCandidate[]) => void)([]);
    expect(await screen.findByText('Nenhum candidato de duplicata encontrado para este draft.')).toBeInTheDocument();
  });

  it('avisa o pai (onResolved) depois de decisão registrada', async () => {
    const onResolved = vi.fn();
    render(
      <DuplicatesTab
        draftId="draft-1"
        listDuplicateCandidates={vi.fn().mockResolvedValue([baseCandidate])}
        resolveDuplicateCandidate={vi.fn().mockResolvedValue({ ...baseCandidate, status: 'rejected_duplicate' })}
        onResolved={onResolved}
      />,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Não é duplicata' }));

    await waitFor(() => expect(onResolved).toHaveBeenCalledTimes(1));
  });
});
