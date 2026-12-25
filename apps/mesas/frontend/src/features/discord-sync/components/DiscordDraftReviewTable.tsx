import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import toast from 'react-hot-toast';
import { useConfirm } from '@artificio/ui';
import type { DiscordDraft, DiscordImportDraftStatus, DraftApiOperations } from '../types';
import { discordSyncApi } from '../api/discordSyncApi';
import { DiscordDraftPreview } from './DiscordDraftPreview';
import { isRecord } from '../draftFormUtils';
import { uploadImageAttrs } from '../../../utils/tableImage';
import { listTableDuplicateCandidates } from '../../admin/api/tableDuplicatesApi';

// REV-038: alias p/ a união repetida do filtro de origem.
type OriginFilter = 'discord' | 'inbox' | 'all';

interface Props {
  readonly api?: DraftApiOperations;
  /** API alternativa para drafts de origem Inbox (sync/reparse/get). Se omitida, usa a api default (discordSyncApi). */
  readonly inboxApi?: DraftApiOperations;
  readonly listDrafts?: (params?: { status?: DiscordImportDraftStatus; limit?: number; offset?: number; origin?: OriginFilter }) => Promise<DiscordDraft[]>;
  readonly syncReadyAction?: () => Promise<{ synced: number; failed: number; errors: string[] }>;
  readonly showSyncReady?: boolean;
  /** Callback antes de sincronizar draft (ex.: registerCorrection do inbox). Retorna resultado p/ toast. */
  readonly onBeforeSync?: (draft: DiscordDraft) => Promise<{ tableId: string; created: boolean } | null>;
  /** Ação de rejeição em lote (endpoint unificado). Injetável p/ mock/cliente custom; default = discordSyncApi. */
  readonly updateDraftsBatch?: (ids: string[], status: 'draft' | 'needs_review' | 'rejected') => Promise<{ updated: number }>;
  /** Limpeza definitiva dos descartados (status='rejected'). Injetável p/ mock; default = discordSyncApi. */
  readonly purgeRejectedDrafts?: (origin: OriginFilter) => Promise<{ deleted: number }>;
  /** Aba travada em um status fixo (ex.: 'rejected' na aba Descartados). Fixa o filtro de status e esconde o seletor. */
  readonly lockedStatus?: DiscordImportDraftStatus;
}

const DRAFT_STATUS_LABELS: Record<DiscordImportDraftStatus, string> = {
  draft: 'Rascunho',
  ready: 'Pronto',
  needs_review: 'Revisar',
  synced: 'Sincronizado',
  rejected: 'Rejeitado',
};

// Origem operacional da fila central (R4): Bot, Exporter ou texto colado.
type DraftOrigin = 'bot' | 'exporter' | 'text';

function readSourceKind(draft: DiscordDraft): string | null {
  const source = isRecord(draft.parsed_payload?.source)
    ? draft.parsed_payload.source
    : isRecord(draft.normalized_payload?.source)
      ? draft.normalized_payload.source
      : null;
  const value = source?.source_kind ?? source?.source_type;
  return typeof value === 'string' ? value : null;
}

function draftOrigin(draft: DiscordDraft): DraftOrigin {
  if (draft.import_message_id && !draft.discord_message_id) return 'text';
  // Texto colado tem discord_message_id (fila discord_import_messages); a origem vem do backend.
  if (draft.message_source_kind === 'manual_paste') return 'text';
  const sourceKind = readSourceKind(draft);
  if (sourceKind?.includes('chat_exporter')) return 'exporter';
  return 'bot';
}
const ORIGIN_LABELS: Record<DraftOrigin, string> = { bot: 'Bot', exporter: 'Exporter', text: 'Texto' };
const ORIGIN_COLORS: Record<DraftOrigin, string> = {
  bot: 'bg-blue-700/30 text-blue-300',
  exporter: 'bg-cyan-700/30 text-cyan-200',
  text: 'bg-purple-700/30 text-purple-300',
};

// T-G1: cor por tier de confiança (thresholds sincronizados com classifyConfidence em parseDiscordAnnouncement.ts)
function confidenceColor(score: number): string {
  if (score >= 0.85) return 'text-green-400';
  if (score >= 0.65) return 'text-lime-400';
  if (score >= 0.4) return 'text-yellow-400';
  return 'text-red-400';
}

const DRAFT_STATUS_COLORS: Record<DiscordImportDraftStatus, string> = {
  draft: 'bg-white/10 text-white/50',
  ready: 'bg-green-700/40 text-green-300',
  needs_review: 'bg-orange-700/40 text-orange-300',
  synced: 'bg-blue-700/40 text-blue-300',
  rejected: 'bg-red-700/40 text-red-300',
};

function readDraftTable(draft: DiscordDraft): Record<string, unknown> {
  const normalizedTable = isRecord(draft.normalized_payload?.table) ? draft.normalized_payload.table : null;
  if (normalizedTable) return normalizedTable;
  return isRecord(draft.parsed_payload?.table) ? draft.parsed_payload.table : {};
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

// PATCH, reparse e sync devolvem o rascunho sem os campos só de leitura (content_raw, message_source_kind).
// Sem preservá-los, o selo de origem volta para "Bot" e o preview perde o texto original.
function mergeReadOnlyFields(updated: DiscordDraft, prev: DiscordDraft): DiscordDraft {
  if (prev.id !== updated.id) return updated;
  return {
    ...updated,
    content_raw: updated.content_raw !== undefined ? updated.content_raw : prev.content_raw,
    message_source_kind: updated.message_source_kind !== undefined ? updated.message_source_kind : prev.message_source_kind,
  };
}

export function DiscordDraftReviewTable({ api, inboxApi, listDrafts: listDraftsProp, syncReadyAction, showSyncReady = true, onBeforeSync, updateDraftsBatch, purgeRejectedDrafts, lockedStatus }: Props) {
  const { confirm } = useConfirm();
  const navigate = useNavigate();
  const draftApi = api ?? discordSyncApi;
  const batchReject = updateDraftsBatch ?? discordSyncApi.updateDraftsBatch;
  const purgeRejected = purgeRejectedDrafts ?? discordSyncApi.purgeRejectedDrafts;
  // Para drafts de Inbox, usa inboxApi se fornecida; senão fallback para draftApi (compat retroativa).
  const resolveApi = (draft: DiscordDraft): DraftApiOperations =>
    !draft.discord_message_id && inboxApi ? inboxApi : draftApi;
  const [drafts, setDrafts] = useState<DiscordDraft[]>([]);
  const [duplicateCounts, setDuplicateCounts] = useState<Map<string, number>>(new Map());
  const duplicateRefreshSeqRef = useRef(0);
  const [loading, setLoading] = useState(false);
  // Fase 5 (spec 093): aba travada em status fixo (ex.: 'rejected' na aba
  // Descartados) fixa o filtro e esconde o seletor — sem lockedStatus, o
  // comportamento atual (seletor visível, filtro livre) se mantém.
  const [statusFilter, setStatusFilter] = useState<DiscordImportDraftStatus | ''>(lockedStatus ?? '');
  const [originFilter, setOriginFilter] = useState<OriginFilter>('all');
  // Achado do mantenedor 2026-07-08: filtro "só com contato explícito" saiu
  // daqui (era só ocultação visual pós-import) e virou opção real na tela de
  // importação (DiscordJsonImportPanel) — mesa sem contato nunca vira draft,
  // então não precisa mais filtrar visualmente aqui.
  const visibleDrafts = drafts;
  const [selectedDraft, setSelectedDraft] = useState<DiscordDraft | null>(null);
  // Aba pedida ao abrir o preview pelo badge de duplicata; zera ao fechar.
  const [previewInitialTab, setPreviewInitialTab] = useState<'duplicates' | undefined>(undefined);
  const [syncingAll, setSyncingAll] = useState(false);
  // Multi-seleção p/ ação em lote (rejeitar).
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [rejectingAll, setRejectingAll] = useState(false);
  const [purging, setPurging] = useState(false);
  // Ids com restauração em voo — desabilita o botão "Restaurar" da linha p/ evitar
  // duplo-clique em chamadas idempotentes não garantidas.
  const [restoringIds, setRestoringIds] = useState<Set<string>>(new Set());

  // Só os badges de duplicata. Chamada após import/sync/reparse/edição (handleDraftUpdate), porque
  // o scan no backend já commitou antes da resposta; a lista de rascunhos não é refeita.
  const refreshDuplicateCounts = useCallback(async () => {
    // Chamadas sobrepostas: só a mais recente aplica, para resposta velha não sobrescrever a nova.
    const seq = ++duplicateRefreshSeqRef.current;
    // Badge é enriquecimento: falha da rota nova nunca pode esconder a fila principal de rascunhos
    // (Spec 077, rollout antes da migration em beta).
    const [duplicateCandidates, draftPairCounts] = await Promise.all([
      listTableDuplicateCandidates().catch(() => []),
      discordSyncApi.listDraftDuplicateCounts().catch(() => []),
    ]);
    if (seq !== duplicateRefreshSeqRef.current) return;
    const counts = new Map<string, number>();
    for (const candidate of duplicateCandidates) {
      if (candidate.status !== 'candidate' || !candidate.candidate_draft_id) continue;
      counts.set(candidate.candidate_draft_id, (counts.get(candidate.candidate_draft_id) ?? 0) + 1);
    }
    for (const row of draftPairCounts) {
      counts.set(row.draft_id, (counts.get(row.draft_id) ?? 0) + row.count);
    }
    setDuplicateCounts(counts);
  }, []);

  const loadDrafts = useCallback(async () => {
    setLoading(true);
    setSelectedIds(new Set());
    try {
      const fetchFn = listDraftsProp ?? ((params) => discordSyncApi.getDrafts(params));
      // Selos não seguram a fila: a lista renderiza assim que chega, e a contagem de duplicatas
      // atualiza os badges depois (refreshDuplicateCounts não rejeita: cada fonte tem .catch).
      void refreshDuplicateCounts();
      const data = await fetchFn({ status: statusFilter || undefined, limit: 100, origin: originFilter });
      setDrafts(Array.isArray(data) ? data : []);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erro ao carregar drafts.');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, originFilter, listDraftsProp, refreshDuplicateCounts]);

  useEffect(() => {
    void (async () => { await loadDrafts(); })();
  }, [loadDrafts]);

  useEffect(() => {
    const requestedDraftId = new URLSearchParams(window.location.search).get('draft');
    if (!requestedDraftId) return;
    const requestedDraft = drafts.find((draft) => draft.id === requestedDraftId);
    if (!requestedDraft) return;
    const timer = setTimeout(() => {
      setSelectedDraft(requestedDraft);
      // Achado bot review PR #159: sem remover o param, qualquer novo `drafts`
      // (poll, refresh pós-decisão) reabre o modal do mesmo draft de novo.
      const url = new URL(window.location.href);
      url.searchParams.delete('draft');
      window.history.replaceState(null, '', url);
    }, 0);
    return () => clearTimeout(timer);
  }, [drafts]);

  const handleSyncReady = async () => {
    const confirmed = await confirm({
      title: 'Sincronizar drafts prontos',
      message: 'Sincronizar todos os drafts com status "pronto" como mesas reais?',
      variant: 'warning',
      confirmText: 'Sincronizar',
    });
    if (!confirmed) return;
    setSyncingAll(true);
    try {
      // Se houver onBeforeSync, aplica correction-tracking draft a draft antes do sync
      if (onBeforeSync) {
        const readyDrafts = visibleDrafts.filter(isReady);
        let synced = 0;
        let failed = 0;
        const errors: string[] = [];
        for (const draft of readyDrafts) {
          try {
            await onBeforeSync(draft);
            await resolveApi(draft).syncDraft(draft.id);
            synced++;
          } catch (err) {
            failed++;
            errors.push(err instanceof Error ? err.message : String(err));
          }
        }
        toast.success(`${synced} sincronizadas, ${failed} falhas.`);
        if (errors.length > 0) {
          console.warn('[DiscordDraftReviewTable] erros de sync em lote:', errors);
        }
      } else {
        const action = syncReadyAction ?? discordSyncApi.syncReady;
        const result = await action();
        toast.success(`${result.synced} sincronizadas, ${result.failed} falhas.`);
        if (result.errors.length > 0) {
          console.warn('[DiscordDraftReviewTable] erros de sync:', result.errors);
        }
      }
      loadDrafts();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erro ao sincronizar em lote.');
    } finally {
      setSyncingAll(false);
    }
  };

  const toggleSelected = (id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  // Rejeitáveis = drafts ainda não sincronizados/rejeitados (rejeitar synced não faz sentido).
  const rejectableDrafts = visibleDrafts.filter(d => d.status !== 'synced' && d.status !== 'rejected');
  // Seleção efetiva = só ids ainda visíveis/rejeitáveis (um draft pode ter saído da fila pelo preview).
  const selectedRejectable = rejectableDrafts.filter(d => selectedIds.has(d.id));
  const allSelected = rejectableDrafts.length > 0 && selectedRejectable.length === rejectableDrafts.length;

  const toggleSelectAll = () => {
    setSelectedIds(prev => {
      if (rejectableDrafts.every(d => prev.has(d.id)) && rejectableDrafts.length > 0) {
        return new Set();
      }
      return new Set(rejectableDrafts.map(d => d.id));
    });
  };

  const rejectDraftIds = useCallback(async (ids: string[], confirmMsg: string) => {
    if (ids.length === 0) return;
    const confirmed = await confirm({
      title: 'Rejeitar rascunhos',
      message: confirmMsg,
      variant: 'danger',
      confirmText: 'Rejeitar',
    });
    if (!confirmed) return;
    setRejectingAll(true);
    try {
      // Tabela unificada (Discord+Inbox) → 1 chamada batch cobre as duas origens.
      const result = await batchReject(ids, 'rejected');
      toast.success(`${result.updated} rejeitado(s).`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erro ao rejeitar em lote.');
    } finally {
      setRejectingAll(false);
      loadDrafts();
    }
  }, [loadDrafts, batchReject, confirm]);

  const handleRejectAll = () =>
    rejectDraftIds(
      rejectableDrafts.map(d => d.id),
      `Limpar todos os ${rejectableDrafts.length} rascunho(s)? Eles serão rejeitados.`,
    );

  // Há descartados visíveis? Só controla a VISIBILIDADE do botão na aba Rascunhos.
  // Não exibimos a contagem: a página carrega no máx. 100 linhas, mas o purge é
  // server-side e remove TODOS os 'rejected' da origem — um número derivado da
  // página enganaria sobre o escopo real da remoção destrutiva.
  // Na aba Descartados (lockedStatus='rejected'), a limpeza é o propósito da tela:
  // o botão fica sempre visível, independente da página carregada.
  const hasRejected = drafts.some(d => d.status === 'rejected');

  const handlePurgeRejected = async () => {
    const confirmed = await confirm({
      title: 'Limpar descartados',
      message: 'Apagar definitivamente todos os rascunhos descartados (rejeitados)? Esta ação não pode ser desfeita.',
      variant: 'danger',
      confirmText: 'Apagar',
    });
    if (!confirmed) return;
    setPurging(true);
    try {
      const result = await purgeRejected(originFilter);
      toast.success(`${result.deleted} descartado(s) apagado(s).`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erro ao limpar descartados.');
    } finally {
      setPurging(false);
      loadDrafts();
    }
  };

  // Fase 5 (spec 093, R13): restaurar um descartado reexecuta a normalização no
  // backend (POST /drafts/:id/restore) — destino derivado (ready/needs_review),
  // não fixado. Após sucesso, o draft sai da aba (recarrega) e some da lista
  // travada em rejected.
  const handleRestoreDraft = async (draft: DiscordDraft) => {
    const apiForDraft = resolveApi(draft);
    if (!apiForDraft.restoreDraft) {
      toast.error('Restauração não suportada para esta origem.');
      return;
    }
    setRestoringIds(prev => new Set(prev).add(draft.id));
    try {
      await apiForDraft.restoreDraft(draft.id);
      toast.success('Rascunho restaurado.');
      loadDrafts();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erro ao restaurar rascunho.');
    } finally {
      setRestoringIds(prev => {
        const next = new Set(prev);
        next.delete(draft.id);
        return next;
      });
    }
  };

  // Achado do mantenedor (2026-07-16): função recriada a cada render virava
  // dependência instável do useEffect de fetch de content_raw em
  // DiscordDraftPreview.tsx, causando loop de GET /drafts/:id e 429.
  // Achado Codex (PR #170): setSelectedDraft(updated) incondicional reabria o
  // modal de preview se o mantenedor tivesse fechado (selectedDraft=null)
  // enquanto o update async ainda estava em voo. Updater funcional só aplica
  // se algum draft segue selecionado, preservando null.
  const handleDraftUpdate = useCallback((updated: DiscordDraft) => {
    setDrafts(prev => prev.map(d => (d.id === updated.id ? mergeReadOnlyFields(updated, d) : d)));
    setSelectedDraft(prev => (prev ? mergeReadOnlyFields(updated, prev) : null));
    // Sync/reparse/edição do preview mudam o par de duplicatas: badge recarregado.
    void refreshDuplicateCounts();
  }, [refreshDuplicateCounts]);

  // T-F1-06: o backend agora garante (CHECK CONSTRAINT) que status='ready' implica
  // missing_fields=[]. A UI usa o mesmo gate para nunca prometer um sync que o
  // backend negaria (spec 016 §9 item 4, anti-regressão de E166).
  const draftMissing = (draft: DiscordDraft): string[] => {
    const payload = draft.normalized_payload;
    if (!payload) return [];
    const raw = (payload as { missing_fields?: unknown }).missing_fields;
    if (!Array.isArray(raw)) return [];
    return raw.filter((item): item is string => typeof item === 'string');
  };
  const isReady = (draft: DiscordDraft) =>
    draft.status === 'ready' && draftMissing(draft).length === 0;
  const readyCount = visibleDrafts.filter(isReady).length;

  return (
    <div>
      <div className="flex items-center gap-3 mb-4 flex-wrap">
        <select
          value={originFilter}
          onChange={e => setOriginFilter(e.target.value as OriginFilter)}
          className="app-select"
          aria-label="Filtrar por origem"
        >
          <option value="all">Todas origens</option>
          <option value="discord">Discord</option>
          <option value="inbox">Inbox</option>
        </select>

        {!lockedStatus && (
          <select
            value={statusFilter}
            onChange={e => setStatusFilter(e.target.value as DiscordImportDraftStatus | '')}
            className="app-select"
            aria-label="Filtrar por status"
          >
            <option value="">Todos os status</option>
            {(Object.keys(DRAFT_STATUS_LABELS) as DiscordImportDraftStatus[]).map(s => (
              <option key={s} value={s}>{DRAFT_STATUS_LABELS[s]}</option>
            ))}
          </select>
        )}

        <button
          onClick={loadDrafts}
          className="px-3 py-2 bg-white/10 hover:bg-white/20 text-white text-sm rounded-lg transition-colors"
        >
          Recarregar
        </button>

        {(hasRejected || lockedStatus === 'rejected') && (
          <button
            onClick={handlePurgeRejected}
            disabled={purging}
            className="px-3 py-2 bg-red-700/80 hover:bg-red-700 text-white text-sm rounded-lg transition-colors disabled:opacity-50"
          >
            {purging ? 'Limpando...' : 'Limpar descartados'}
          </button>
        )}

        {showSyncReady && readyCount > 0 && (
          <button
            onClick={handleSyncReady}
            disabled={syncingAll}
            className="ml-auto px-4 py-2 bg-green-600 hover:bg-green-700 text-white text-sm rounded-lg transition-colors disabled:opacity-50"
          >
            {syncingAll ? 'Sincronizando...' : `Sincronizar todos prontos (${readyCount})`}
          </button>
        )}
      </div>

      {/* Barra de seleção em lote */}
      {rejectableDrafts.length > 0 && (
        <div className="flex items-center gap-3 mb-3 flex-wrap">
          <label className="flex items-center gap-2 text-white/60 text-sm cursor-pointer select-none">
            <input
              type="checkbox"
              checked={allSelected}
              onChange={toggleSelectAll}
              aria-label="Selecionar todos os rascunhos"
              className="h-4 w-4 accent-blue-600"
            />
            Selecionar todos ({rejectableDrafts.length})
          </label>
          {selectedRejectable.length > 0 && (
            <>
              <span className="text-white/40 text-sm">{selectedRejectable.length} selecionado(s)</span>
              <button
                onClick={() => rejectDraftIds(
                  selectedRejectable.map(d => d.id),
                  `Rejeitar ${selectedRejectable.length} rascunho(s) selecionado(s)?`,
                )}
                disabled={rejectingAll}
                className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white text-sm rounded-lg transition-colors disabled:opacity-50"
              >
                {rejectingAll ? 'Rejeitando...' : `Rejeitar selecionados (${selectedRejectable.length})`}
              </button>
            </>
          )}
          <button
            onClick={handleRejectAll}
            disabled={rejectingAll}
            className="ml-auto px-4 py-2 bg-red-700/80 hover:bg-red-700 text-white text-sm rounded-lg transition-colors disabled:opacity-50"
          >
            {rejectingAll ? 'Limpando...' : `Limpar todos (${rejectableDrafts.length})`}
          </button>
        </div>
      )}

      {loading ? (
        <p className="text-white/40 text-sm py-4 text-center">Carregando...</p>
      ) : visibleDrafts.length === 0 ? (
        <p className="text-white/40 text-sm py-4 text-center">Nenhum draft encontrado.</p>
      ) : (
        <div className="space-y-2">
          {visibleDrafts.map(draft => {
            const table = readDraftTable(draft);
            const title = readString(table.title) ?? '—';
            const system = readString(table.system_name);
            // DEB-058-XX: cover_url_source é URL crua do Discord CDN (expira em
            // minutos) — usá-la como thumbnail resulta em imagem sempre quebrada
            // quando o upload pro Cloudinary ainda não confirmou.
            const coverUrl = readString(table.cover_url);
            const coverQuality = readString(table.cover_quality);

            return (
              <div
                key={draft.id}
                // Achado do mantenedor (2026-07-16): sem flex-wrap, badge extra
                // (ex.: "possível duplicata") empurrava os botões Revisar/Rejeitar
                // pra fora da linha em telas estreitas — pareciam ter sumido,
                // mas eram cortados pelo overflow do flex row sem quebra.
                className="bg-white/5 border border-white/10 rounded-lg px-4 py-3 flex flex-wrap items-center gap-3 hover:bg-white/[0.08] transition-colors"
              >
                {draft.status !== 'synced' && draft.status !== 'rejected' && (
                  <input
                    type="checkbox"
                    checked={selectedIds.has(draft.id)}
                    onChange={() => toggleSelected(draft.id)}
                    onClick={e => e.stopPropagation()}
                    aria-label={`Selecionar rascunho ${readString(readDraftTable(draft).title) ?? draft.id}`}
                    className="h-4 w-4 shrink-0 accent-blue-600"
                  />
                )}
                {/* Achado Codex (PR #171): badge de duplicata clicável precisa ficar
                    FORA do wrapper clicável (era <div role="button"> pra evitar
                    <button> aninhado quando o badge vivia dentro) — como sibling,
                    o wrapper volta a ser <button> nativo de verdade (acessibilidade
                    real, sem role sintético) e não há mais bubbling de keydown
                    entre badge e wrapper. */}
                <button
                  type="button"
                  className="flex flex-1 min-w-0 items-center gap-3 text-left cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-400"
                  aria-label={`Abrir preview do rascunho ${title}`}
                  onClick={() => { setPreviewInitialTab(undefined); setSelectedDraft(draft); }}
                >
                <span className="h-10 w-10 shrink-0 overflow-hidden rounded-md border border-white/10 bg-white/5">
                  {coverUrl ? (
                    <img
                      {...uploadImageAttrs(coverUrl, '40px', { kind: 'table_banner' })}
                      alt=""
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <span className="block h-full w-full bg-white/5" />
                  )}
                </span>
                <span className="flex-1 min-w-0">
                  <span className="flex items-center gap-2 mb-0.5">
                    <span className={`px-2 py-0.5 text-xs rounded-full ${ORIGIN_COLORS[draftOrigin(draft)]}`}>
                      {ORIGIN_LABELS[draftOrigin(draft)]}
                    </span>
                    {(() => {
                      const effectiveStatus: DiscordImportDraftStatus =
                        draft.status === 'ready' && !isReady(draft) ? 'needs_review' : draft.status;
                      return (
                        <span className={`px-2 py-0.5 text-xs rounded-full ${DRAFT_STATUS_COLORS[effectiveStatus]}`}>
                          {DRAFT_STATUS_LABELS[effectiveStatus]}
                        </span>
                      );
                    })()}
                    {draft.confidence != null && (
                      <span className={`text-xs ${typeof draft.confidence === 'number' ? confidenceColor(draft.confidence) : 'text-white/30'}`}>
                        {(Number(draft.confidence) * 100).toFixed(0)}%
                      </span>
                    )}
                    {/* DEB-048-29: anúncio ambíguo p/ sistema autoral */}
                    {draftMissing(draft).includes('system_name:homebrew_suspect') && (
                      <span className="px-2 py-0.5 text-xs rounded-full bg-amber-500/20 text-amber-300" title="Possível sistema autoral — revisar e decidir">
                        ⚠ autoral?
                      </span>
                    )}
                  </span>
                  <span className="block text-white font-medium text-sm truncate">{title}</span>
                  <span className="flex items-center gap-2">
                    {system && <span className="text-white/40 text-xs truncate">{system}</span>}
                    {coverQuality === 'low' && <span className="text-amber-300 text-xs">capa baixa</span>}
                  </span>
                </span>
                </button>
                {(duplicateCounts.get(draft.id) ?? 0) > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      // Achado Codex (PR #171): o badge conta mesa×draft e draft×draft; a aba
                      // Duplicatas do preview lista os dois (mesa só leitura). Sem api de
                      // duplicata (rascunho do inbox), cai no painel de mesas, como antes.
                      const draftOps = resolveApi(draft);
                      if (draftOps.listDuplicateCandidates && draftOps.resolveDuplicateCandidate) {
                        setPreviewInitialTab('duplicates');
                        setSelectedDraft(draft);
                        return;
                      }
                      navigate('/gestao/mesas/duplicatas');
                    }}
                    className="shrink-0 rounded-full bg-red-500/20 hover:bg-red-500/30 px-2 py-0.5 text-xs text-red-200 transition-colors"
                    title="Este rascunho tem possíveis duplicatas — ver na aba Duplicatas"
                  >
                    possível duplicata ({duplicateCounts.get(draft.id)})
                  </button>
                )}
                {draft.status !== 'synced' && draft.status !== 'rejected' && (
                  <span className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      onClick={() => { setPreviewInitialTab(undefined); setSelectedDraft(draft); }}
                      className="px-2 py-1 bg-white/10 hover:bg-white/20 text-white text-xs rounded-md transition-colors"
                    >
                      Revisar
                    </button>
                    <button
                      type="button"
                      onClick={() => rejectDraftIds([draft.id], `Rejeitar o rascunho "${title}"?`)}
                      disabled={rejectingAll}
                      className="px-2 py-1 bg-red-700/80 hover:bg-red-700 text-white text-xs rounded-md transition-colors disabled:opacity-50"
                    >
                      Rejeitar
                    </button>
                  </span>
                )}
                {/* Fase 5 (spec 093, R13): atalho de linha p/ restaurar um descartado.
                    Só aparece p/ rejected (o fluxo normal já não mostra ações aqui);
                    o destino é derivado no backend (ready/needs_review). */}
                {draft.status === 'rejected' && (
                  <button
                    type="button"
                    onClick={() => handleRestoreDraft(draft)}
                    disabled={restoringIds.has(draft.id)}
                    className="px-2 py-1 bg-green-700/80 hover:bg-green-700 text-white text-xs rounded-md transition-colors disabled:opacity-50"
                  >
                    {restoringIds.has(draft.id) ? 'Restaurando...' : 'Restaurar'}
                  </button>
                )}
                <span className="text-white/30 text-xs shrink-0 text-right">
                  <span className="block">{new Date(draft.created_at).toLocaleDateString('pt-BR')}</span>
                  {draft.table_id && <span className="block text-blue-400/60">mesa vinculada</span>}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {selectedDraft && (
        <DiscordDraftPreview
          draft={selectedDraft}
          onUpdate={handleDraftUpdate}
          onClose={() => {
            setSelectedDraft(null);
            setPreviewInitialTab(undefined);
          }}
          api={resolveApi(selectedDraft)}
          initialTab={previewInitialTab}
          onBeforeSync={onBeforeSync}
          onDuplicateResolved={() => { void refreshDuplicateCounts(); }}
          onOpenTableDuplicates={() => navigate('/gestao/mesas/duplicatas')}
        />
      )}
    </div>
  );
}
