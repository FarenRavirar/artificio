import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import {
  listTableDuplicateCandidates,
  resolveTableDuplicateCandidate,
  scanTableDuplicateCandidates,
  TableDuplicateConflictError,
  type TableDuplicateCandidate,
  type TableDuplicateDecision,
} from '../api/tableDuplicatesApi';
import { tableDuplicateStatusLabel } from '../utils/tableDuplicateStatus';

function readDraftTitle(candidate: TableDuplicateCandidate): string {
  const payload = candidate.candidate_draft_payload ?? candidate.candidate_draft_parsed_payload;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return 'Rascunho';
  const table = (payload as Record<string, unknown>).table;
  if (!table || typeof table !== 'object' || Array.isArray(table)) return 'Rascunho';
  const title = (table as Record<string, unknown>).title;
  return typeof title === 'string' && title.trim() ? title : 'Rascunho';
}

// Reimportação de mesa arquivada (kind marcado pelo sync). 'original': a arquivada é a mesa de origem, e
// "Não é duplicata" cria mesa nova separada. 'separate': a arquivada já é a mesa nova criada antes, e
// "Não é duplicata" não cria outra (o admin precisa desarquivá-la ou atualizar).
function reimportKind(candidate: TableDuplicateCandidate): 'original' | 'separate' | null {
  const signals = candidate.signals_json;
  if (!signals || typeof signals !== 'object' || Array.isArray(signals)) return null;
  const record = signals as Record<string, unknown>;
  if (record.kind !== 'reimport_archived') return null;
  return record.separate_table === true ? 'separate' : 'original';
}

const NOT_DUPLICATE_HINT = 'Cria uma mesa nova separada com o rascunho; a mesa arquivada não muda.';
const NOT_DUPLICATE_SEPARATE_HINT = 'A mesa nova já está arquivada: "Não é duplicata" não cria outra. Desarquive-a, ou use "Atualizar existente".';

const decisions: Array<{ status: TableDuplicateDecision; label: string }> = [
  { status: 'confirmed_duplicate', label: 'Confirmar duplicata' },
  { status: 'rejected_duplicate', label: 'Não é duplicata' },
  { status: 'update_existing', label: 'Atualizar existente' },
];

export function TableDuplicatesPanel() {
  const [candidates, setCandidates] = useState<TableDuplicateCandidate[]>([]);
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [resolvingId, setResolvingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setCandidates(await listTableDuplicateCandidates());
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Erro ao carregar duplicatas.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // SonarCloud PR #159: catch explícito evita promise solta sem operador void;
    // load já mostra toast e fecha loading, fallback cobre rejeição inesperada.
    const timer = setTimeout(() => { load().catch(() => undefined); }, 0);
    return () => clearTimeout(timer);
  }, [load]);

  const scan = async () => {
    setScanning(true);
    try {
      const result = await scanTableDuplicateCandidates();
      toast.success(`${result.tablePairs} par(es) mesa×mesa; ${result.draftPairs} draft×mesa.`);
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Erro ao verificar duplicatas.');
    } finally {
      setScanning(false);
    }
  };

  const resolve = async (candidate: TableDuplicateCandidate, status: TableDuplicateDecision) => {
    setResolvingId(candidate.id);
    try {
      // Envia o kind que a tela mostra: o servidor recusa (409) se ele mudou desde a leitura.
      await resolveTableDuplicateCandidate(candidate.id, status, reimportKind(candidate) ? 'reimport_archived' : null);
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Erro ao registrar decisão.');
      // 409: a lista na tela está defasada; recarrega para mostrar o estado atual.
      if (error instanceof TableDuplicateConflictError) await load();
    } finally {
      setResolvingId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-white/60">Comparação sob demanda. Nenhuma mesa é alterada ou apagada automaticamente.</p>
        <button type="button" onClick={scan} disabled={scanning || loading} className="rounded-lg bg-orange-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50">
          {scanning ? 'Verificando…' : 'Checar duplicatas'}
        </button>
      </div>

      {loading && <p className="py-6 text-center text-sm text-white/50">Carregando…</p>}
      {!loading && candidates.length === 0 && <p className="py-6 text-center text-sm text-white/50">Nenhum candidato. Rode a verificação.</p>}

      {candidates.map((candidate) => {
        const isDraftPair = Boolean(candidate.candidate_draft_id);
        const kind = reimportKind(candidate);
        return (
          <article key={candidate.id} className="rounded-xl border border-white/10 bg-white/5 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <span className="rounded-full bg-amber-500/20 px-2 py-1 text-xs text-amber-200">{Math.round(candidate.score * 100)}% provável</span>
                <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
                  {candidate.table_status === 'draft' ? (
                    <span className="text-orange-300">{candidate.table_title}</span>
                  ) : (
                    <a className="text-orange-300 underline" href={`/mesas/${candidate.table_slug}`} target="_blank" rel="noreferrer">{candidate.table_title}</a>
                  )}
                  {candidate.table_status === 'draft' && <span className="rounded-full bg-cyan-500/20 px-2 py-0.5 text-xs text-cyan-200">não publicada</span>}
                  {candidate.table_archived_at && <span className="rounded-full bg-white/10 px-2 py-0.5 text-xs text-white/60">arquivada</span>}
                  {/* Achado bot review PR #159: /gestao/catalogo?tableId= não é rota tratada; deep link real é /painel?edit=. */}
                  <a className="text-white/50 underline" href={`/painel?edit=${candidate.table_id}`}>editar</a>
                  <span className="text-white/30">×</span>
                  {isDraftPair ? (
                    <a className="text-cyan-300 underline" href={`/gestao/mesas/rascunhos?draft=${candidate.candidate_draft_id}`}>{readDraftTitle(candidate)}</a>
                  ) : (
                    <>
                      {candidate.candidate_table_status === 'draft' ? (
                        <span className="text-orange-300">{candidate.candidate_table_title}</span>
                      ) : (
                        <a className="text-orange-300 underline" href={`/mesas/${candidate.candidate_table_slug}`} target="_blank" rel="noreferrer">{candidate.candidate_table_title}</a>
                      )}
                      {candidate.candidate_table_status === 'draft' && <span className="rounded-full bg-cyan-500/20 px-2 py-0.5 text-xs text-cyan-200">não publicada</span>}
                      {candidate.candidate_table_archived_at && <span className="rounded-full bg-white/10 px-2 py-0.5 text-xs text-white/60">arquivada</span>}
                      <a className="text-white/50 underline" href={`/painel?edit=${candidate.candidate_table_id}`}>editar</a>
                    </>
                  )}
                </div>
              </div>
              <span className="text-xs text-white/50">{tableDuplicateStatusLabel[candidate.status]}</span>
            </div>

            {candidate.status === 'candidate' && (
              <div className="mt-4 space-y-2">
                {kind === 'original' && (
                  <p className="text-xs text-amber-200">
                    Esta mensagem já virou a mesa arquivada. &quot;Não é duplicata&quot;: {NOT_DUPLICATE_HINT} &quot;Atualizar existente&quot; aplica o conteúdo nela, sem desarquivar.
                  </p>
                )}
                {kind === 'separate' && <p className="text-xs text-amber-200">{NOT_DUPLICATE_SEPARATE_HINT}</p>}
                <div className="flex flex-wrap gap-2">
                  {decisions.map((decision) => {
                    const hint = decision.status === 'rejected_duplicate' && kind === 'original' ? NOT_DUPLICATE_HINT : undefined;
                    return (
                      <button key={decision.status} type="button" title={hint} disabled={resolvingId !== null || loading} onClick={() => resolve(candidate, decision.status)} className="rounded-lg border border-white/15 px-3 py-2 text-xs text-white hover:bg-white/10 disabled:opacity-50">
                        {decision.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </article>
        );
      })}
    </div>
  );
}
