import { useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import type { DuplicateCandidate, DuplicateCandidateDecision } from '../types';
import { listTableDuplicateCandidates, type TableDuplicateCandidate } from '../../admin/api/tableDuplicatesApi';

interface DuplicatesTabProps {
  readonly draftId: string;
  readonly listDuplicateCandidates: (draftId: string) => Promise<DuplicateCandidate[]>;
  readonly resolveDuplicateCandidate: (candidateId: string, status: DuplicateCandidateDecision) => Promise<DuplicateCandidate>;
  /** Avisa o pai após decisão registrada, para recarregar o badge de duplicatas da lista. */
  readonly onResolved?: () => void;
  /** Abre Possíveis duplicatas. O pai guarda alterações não salvas antes de navegar. */
  readonly onOpenTableDuplicates?: () => void;
}

const matchKindLabel: Record<DuplicateCandidate['match_kind'], string> = {
  exact: 'Duplicata exata',
  probable: 'Provável duplicata',
};

const statusLabel: Record<DuplicateCandidate['status'], string> = {
  candidate: 'Aguardando revisão',
  confirmed_duplicate: 'Confirmada como duplicata',
  rejected_duplicate: 'Rejeitada (não é duplicata)',
  update_existing: 'Marcada p/ atualizar existente',
};

const tableStatusLabel: Record<TableDuplicateCandidate['status'], string> = {
  candidate: 'Aguardando revisão',
  confirmed_duplicate: 'Confirmada como duplicata',
  rejected_duplicate: 'Rejeitada (não é duplicata)',
  update_existing: 'Marcada p/ atualizar existente',
};

function signalBadges(signals: Record<string, unknown>): string[] {
  const labels: Array<[string, string]> = [
    ['raw_hash_exact', 'texto idêntico'],
    ['normalized_hash_exact', 'texto normalizado igual'],
    ['same_form_url', 'mesmo link de inscrição'],
    ['same_channel', 'mesmo canal'],
    ['same_author', 'mesmo autor'],
    ['same_system_hint', 'mesmo sistema'],
    ['same_title_and_gm', 'mesmo título e GM'],
  ];
  return labels.filter(([key]) => signals[key] === true).map(([, label]) => label);
}

// Duas fontes: pares rascunho x rascunho/parser (decisão aqui) e pares com mesa (só leitura;
// a decisão é tomada em /gestao/mesas/duplicatas, mesmo badge da lista de rascunhos).
export function DuplicatesTab({ draftId, listDuplicateCandidates, resolveDuplicateCandidate, onResolved, onOpenTableDuplicates }: DuplicatesTabProps) {
  const [state, setState] = useState<{
    draftId: string;
    candidates: DuplicateCandidate[] | null;
    error: string | null;
  }>({ draftId, candidates: null, error: null });
  // items null = busca de mesas em voo ou com erro; os dois estados são separados para o empty state.
  const [tableState, setTableState] = useState<{
    draftId: string;
    items: TableDuplicateCandidate[] | null;
    error: string | null;
  }>({ draftId, items: null, error: null });
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  // Recarga pós-decisão: só a mais recente aplica, para resposta velha não restaurar botões de um par já decidido.
  const reloadSeqRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    listDuplicateCandidates(draftId)
      .then((data) => {
        if (cancelled) return;
        setState({ draftId, candidates: data, error: null });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setState({
          draftId,
          candidates: null,
          error: err instanceof Error ? err.message : 'Erro ao buscar candidatos de duplicata.',
        });
      });
    return () => { cancelled = true; };
  }, [draftId, listDuplicateCandidates]);

  useEffect(() => {
    let cancelled = false;
    listTableDuplicateCandidates()
      .then((data) => {
        if (cancelled) return;
        setTableState({ draftId, items: data.filter((c) => c.candidate_draft_id === draftId), error: null });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setTableState({
          draftId,
          items: null,
          error: err instanceof Error ? err.message : 'Erro ao buscar pares com mesa.',
        });
      });
    return () => { cancelled = true; };
  }, [draftId]);

  const handleResolve = async (candidateId: string, status: DuplicateCandidateDecision) => {
    setResolvingId(candidateId);
    try {
      const updated = await resolveDuplicateCandidate(candidateId, status);
      setState((prev) => ({
        ...prev,
        candidates: (prev.candidates ?? []).map((c) => (c.id === candidateId ? updated : c)),
      }));
      toast.success('Decisão registrada.');
      onResolved?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erro ao registrar decisão.');
      setResolvingId((current) => (current === candidateId ? null : current));
      return;
    }
    // Backend grava a decisão em todas as linhas do mesmo par de rascunhos: recarrega para irmãs não ficarem com botões.
    const seq = ++reloadSeqRef.current;
    try {
      const fresh = await listDuplicateCandidates(draftId);
      if (seq !== reloadSeqRef.current) return;
      setState((prev) => (prev.draftId === draftId ? { ...prev, candidates: fresh, error: null } : prev));
    } catch {
      if (seq !== reloadSeqRef.current) return;
      toast.error('Decisão registrada, mas a lista de candidatos não recarregou. Recarregue a página.');
    } finally {
      setResolvingId((current) => (current === candidateId ? null : current));
    }
  };

  const tableItems = tableState.draftId === draftId && tableState.items ? tableState.items : [];
  const tableLoading = tableState.draftId !== draftId || (tableState.items === null && tableState.error === null);
  const tableError = tableState.draftId === draftId ? tableState.error : null;
  const candidates = state.draftId === draftId ? state.candidates : null;
  const candidatesError = state.draftId === draftId ? state.error : null;
  const candidatesLoading = state.draftId !== draftId || (state.candidates === null && state.error === null);
  const tableSection = (
    <>
      {tableLoading && <p className="text-white/50 text-sm">Buscando pares com mesa...</p>}
      {tableError && <p className="text-red-300 text-sm" role="alert">{tableError}</p>}
      {tableItems.length > 0 && (
        <div className="space-y-2">
          {tableItems.map((candidate) => (
            <div key={candidate.id} className="rounded-lg border border-white/10 bg-white/5 p-3">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="text-orange-300">{candidate.table_title}</span>
                {candidate.table_status === 'draft' && <span className="rounded-full bg-cyan-500/20 px-2 py-0.5 text-xs text-cyan-200">não publicada</span>}
                {candidate.table_archived_at && <span className="rounded-full bg-white/10 px-2 py-0.5 text-xs text-white/60">arquivada</span>}
                <span className="text-white/50 text-xs">score: {(candidate.score * 100).toFixed(0)}%</span>
                <span className="text-white/50 text-xs">{tableStatusLabel[candidate.status]}</span>
              </div>
              {candidate.status === 'candidate' && (
                onOpenTableDuplicates
                  ? <button type="button" className="mt-2 inline-block text-xs text-cyan-300 underline" onClick={onOpenTableDuplicates}>Decidir em Possíveis duplicatas</button>
                  : <a className="mt-2 inline-block text-xs text-cyan-300 underline" href="/gestao/mesas/duplicatas">Decidir em Possíveis duplicatas</a>

              )}
            </div>
          ))}
        </div>
      )}
    </>
  );

  // Estado vazio só com as duas buscas concluídas com sucesso e sem resultado.
  const showEmpty = !candidatesLoading && !candidatesError && !tableLoading && !tableError
    && (candidates ?? []).length === 0 && tableItems.length === 0;

  return (
    <div className="space-y-3">
      {tableSection}
      {candidatesLoading && <p className="text-white/50 text-sm">Buscando candidatos de duplicata...</p>}
      {candidatesError && <p className="text-red-300 text-sm" role="alert">{candidatesError}</p>}
      {showEmpty && <p className="text-white/50 text-sm">Nenhum candidato de duplicata encontrado para este draft.</p>}
      {(candidates ?? []).map((candidate) => {
        const badges = signalBadges(candidate.signals);
        const isPending = candidate.status === 'candidate';
        return (
          <div key={candidate.id} className="rounded-lg border border-white/10 bg-white/5 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${candidate.match_kind === 'exact' ? 'bg-red-500/20 text-red-200' : 'bg-amber-500/20 text-amber-200'}`}>
                {matchKindLabel[candidate.match_kind]}
              </span>
              <span className="text-white/50 text-xs">score: {(candidate.score * 100).toFixed(0)}%</span>
              <span className="text-white/50 text-xs">{statusLabel[candidate.status]}</span>
              {candidate.candidate_draft_status && (
                <span className="text-white/40 text-xs">draft candidato: {candidate.candidate_draft_status}</span>
              )}
            </div>

            {badges.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1">
                {badges.map((badge) => (
                  <span key={badge} className="px-2 py-0.5 rounded bg-white/10 text-white/60 text-xs">{badge}</span>
                ))}
              </div>
            )}

            <p className="mt-2 text-xs text-white/60 line-clamp-3">{candidate.candidate_normalized_text}</p>

            {isPending && (
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => handleResolve(candidate.id, 'confirmed_duplicate')}
                  disabled={resolvingId === candidate.id}
                  className="px-3 py-1.5 bg-red-500/20 hover:bg-red-500/30 text-red-100 text-xs rounded-lg transition-colors disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-400"
                >
                  É duplicata
                </button>
                <button
                  type="button"
                  onClick={() => handleResolve(candidate.id, 'update_existing')}
                  disabled={resolvingId === candidate.id}
                  className="px-3 py-1.5 bg-amber-500/20 hover:bg-amber-500/30 text-amber-100 text-xs rounded-lg transition-colors disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-400"
                >
                  Atualizar existente
                </button>
                <button
                  type="button"
                  onClick={() => handleResolve(candidate.id, 'rejected_duplicate')}
                  disabled={resolvingId === candidate.id}
                  className="px-3 py-1.5 bg-white/10 hover:bg-white/20 text-white/70 text-xs rounded-lg transition-colors disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-400"
                >
                  Não é duplicata
                </button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
