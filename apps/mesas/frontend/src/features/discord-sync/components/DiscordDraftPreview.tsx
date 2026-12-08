import { useCallback, useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { useConfirm } from '@artificio/ui';
import type { DiscordDraft, DiscordImportDraftStatus, DraftApiOperations } from '../types';
import { STATUS_OPTIONS } from '../constants';
import { useDraftForm } from '../useDraftForm';
import { DraftEditorTab } from './DraftEditorTab';
import { DuplicatesTab } from './DuplicatesTab';
import { CopyAnnouncementButton } from '../../table/components/CopyAnnouncementButton';
import { copyTextToClipboard, isTableAnnounceable, normalizeTableDetailPayload } from '../../table/share/whatsappAnnouncement';
import { isImportedTableExpired } from '../../../utils/tableVisibility';
import type { TableDetail } from '../../../types/tables';
import { authGet, authPut } from '../../../services/apiClient';
import { getMesasPublicOrigin } from '../../../utils/auth';

// T-G1: cor por tier de confiança
function confidenceColor(score: number): string {
  if (score >= 0.85) return 'text-green-400';
  if (score >= 0.65) return 'text-lime-400';
  if (score >= 0.4) return 'text-yellow-400';
  return 'text-red-400';
}

// Achado Sonar (PR #131): ternario aninhado extraido pra funcao nomeada.
function buildSyncTitle(canSync: boolean, dirty: boolean, missingFields: string[]): string | undefined {
  if (canSync) return undefined;
  if (dirty) return 'Salve as alterações primeiro.';
  if (missingFields.length > 0) return `Campos obrigatórios pendentes: ${missingFields.join(', ')}.`;
  return 'Preencha todos os campos obrigatórios e deixe o draft como ready.';
}

interface Props {
  readonly draft: DiscordDraft;
  readonly onUpdate: (updated: DiscordDraft) => void;
  readonly onClose: () => void;
  readonly api: DraftApiOperations;
  readonly onBeforeSync?: (draft: DiscordDraft) => Promise<{ tableId: string; created: boolean } | null>;
  /** Nome do admin logado; só em rascunho do inbox, onde ele vira o mestre no sync. */
  readonly adminName?: string;
  /** Aba aberta no mount (badge de duplicata abre direto em 'duplicates'). */
  readonly initialTab?: 'duplicates';
  /** Decisão de duplicata registrada na aba: o pai recarrega o badge da lista. */
  readonly onDuplicateResolved?: () => void;
  /** Navega para Possíveis duplicatas; a guarda de alterações não salvas roda antes, aqui. */
  readonly onOpenTableDuplicates?: () => void;
}

// Mesa vinculada ao draft: detalhe, publicação e elegibilidade do "Copiar anúncio".
function useLinkedTable(tableId: DiscordDraft['table_id']) {
  const [publishing, setPublishing] = useState(false);
  const [publishedSlug, setPublishedSlug] = useState<string | null>(null);
  const [tableDetail, setTableDetail] = useState<TableDetail | null>(null);

  // Busca o registro completo da mesa vinculada pela rota ADMIN. Diferente da
  // rota pública `/api/v1/tables/:slug`, a admin devolve o detalhe sem aplicar o
  // filtro de visibilidade (archived_at + expiração de importado) — é exatamente
  // o que o predicado do "Copiar anúncio" (R2) precisa avaliar por conta própria.
  const loadTableDetail = useCallback(async (id: string): Promise<TableDetail | null> => {
    try {
      const response = await authGet(`/api/v1/admin/tables/${id}`);
      if (!response.ok) return null;
      const payload: unknown = await response.json().catch(() => null);
      const data = payload && typeof payload === 'object' && 'data' in payload
        ? (payload as { data?: unknown }).data
        : null;
      return normalizeTableDetailPayload(data);
    } catch {
      return null;
    }
  }, []);

  // Publica direto a mesa vinculada (spec 060: PUT /admin/tables/:id não
  // exige gm_id, funciona pra mesa importada). Achado do mantenedor
  // 2026-07-08: link pra outra tela não serve -- publicar tem que ser um
  // botão aqui mesmo, no padrão dos outros (Reparsar/Salvar campos/etc).
  // Achado CodeRabbit (PR #138): sem estado local pós-sucesso, botão continuava
  // "Publicar mesa" e permitia novo PUT redundante — publishedSlug esconde o botão.
  // Achado do mantenedor 2026-07-08 (2ª rodada): botão devia virar "Ver Mesa
  // Publicada" com link real, e nascer assim se a mesa já estava publicada
  // antes de abrir o preview — GET /admin/tables/:id (mesmo endpoint que
  // ignora gm_id) resolve slug+status atual ao montar o componente.
  const handlePublishTable = useCallback(async () => {
    if (!tableId) return;
    setPublishing(true);
    try {
      const response = await authPut(`/api/v1/admin/tables/${tableId}`, { status: 'active' });
      if (!response.ok) {
        const errorPayload: unknown = await response.json().catch(() => null);
        const errorMessage = errorPayload
          && typeof errorPayload === 'object'
          && typeof (errorPayload as Record<string, unknown>).error === 'string'
            ? (errorPayload as { error: string }).error
            : 'Erro ao publicar mesa.';
        toast.error(errorMessage);
        return;
      }
      const payload: unknown = await response.json().catch(() => null);
      const data = payload && typeof payload === 'object' && 'data' in payload
        ? (payload as { data?: unknown }).data
        : null;
      const slug = data && typeof data === 'object' && typeof (data as Record<string, unknown>).slug === 'string'
        ? (data as { slug: string }).slug
        : null;
      toast.success('Mesa publicada.');
      setPublishedSlug(slug);
      // Re-busca o registro completo: o PUT devolve só {id,slug,title,status}, e
      // o predicado do "Copiar anúncio" precisa de archived_at/origin/created_at/
      // starts_at. Sem isso, mesa importada recém-publicada (mas expirada) ganharia
      // botão com link que a rota pública responde 410.
      const detail = await loadTableDetail(tableId);
      if (detail) setTableDetail(detail);
    } catch {
      toast.error('Erro ao publicar mesa. Tente novamente.');
    } finally {
      setPublishing(false);
    }
  }, [tableId, loadTableDetail]);

  useEffect(() => {
    if (!tableId) return;
    let cancelled = false;
    authGet(`/api/v1/admin/tables/${tableId}`)
      .then((response) => (response.ok ? response.json() : null))
      .then((payload: unknown) => {
        if (cancelled || !payload) return;
        const data = payload && typeof payload === 'object' && 'data' in payload
          ? (payload as { data?: unknown }).data
          : null;
        if (!data || typeof data !== 'object') return;
        const record = data as Record<string, unknown>;
        if (record.status === 'active' && typeof record.slug === 'string') {
          setPublishedSlug(record.slug);
        }
        // Registro completo normalizado alimenta o predicado do "Copiar anúncio"
        // (archived_at + expiração de importado) e o próprio botão.
        const detail = normalizeTableDetailPayload(data);
        if (detail) setTableDetail(detail);
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [tableId]);

  // R2/D1 (spec 093): o "Copiar anúncio" só existe quando a mesa vinculada está
  // publicada de fato — active, não arquivada e (se importada) não expirada.
  // `publishedSlug` sozinho é fraco (vem de `status === 'active'` na rota admin,
  // sem archived_at nem expiração). `isTableAnnounceable` cobre status+archived_at,
  // mas não expiração; `isImportedTableExpired` espelha o backend (utils/tableVisibility).
  const canCopyAnnouncement = tableDetail !== null
    && isTableAnnounceable(tableDetail)
    && !isImportedTableExpired(tableDetail);

  return { publishing, publishedSlug, tableDetail, canCopyAnnouncement, handlePublishTable };
}

function draftStatusLabel(canSync: boolean, status: DiscordDraft['status']): string {
  if (canSync) return 'Pronto';
  if (status === 'synced') return 'Sincronizado';
  if (status === 'rejected') return 'Rejeitado';
  return 'Revisar';
}

type DraftController = ReturnType<typeof useDraftForm>;

function DraftStatusBar({ draft, h }: Readonly<{ draft: DiscordDraft; h: DraftController }>) {
  // DEB-048-29: badge "autoral?" — anúncio ambíguo p/ sistema próprio. Revisor decide
  // Sincronizar (manter) ou rejeitar (descartar).
  const isHomebrewSuspect = h.payloadMissingFields.includes('system_name:homebrew_suspect');
  const statusLabel = draftStatusLabel(h.canSync, draft.status);

  return (
    <div className="px-5 py-3 border-b border-white/10 flex items-center gap-3">
      {h.editingStatus ? (
        <>
          <select value={h.newStatus} onChange={(e) => h.setNewStatus(e.target.value as DiscordImportDraftStatus)} className="app-select py-1">
            {STATUS_OPTIONS.map((status) => (
              <option key={status} value={status}>{status}</option>
            ))}
          </select>
          <input
            placeholder="Notas de revisão..."
            value={h.reviewNotes}
            onChange={(e) => h.setReviewNotes(e.target.value)}
            className="flex-1 px-2 py-1 bg-white/5 border border-white/10 rounded-lg text-white text-sm placeholder-white/30"
          />
          <button onClick={h.handleSaveStatus} disabled={h.savingStatus} className="px-3 py-1 bg-green-600 hover:bg-green-700 text-white text-sm rounded-lg disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-400">
            {h.savingStatus ? '...' : 'Salvar'}
          </button>
          <button onClick={() => h.setEditingStatus(false)} className="px-3 py-1 bg-white/10 hover:bg-white/20 text-white text-sm rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-400">
            Cancelar
          </button>
        </>
      ) : (
        <>
          <span className="text-white/60 text-sm">Status:</span>
          <span className="text-white text-sm font-medium">{statusLabel}</span>
          {draft.status === 'ready' && !h.canSync && (
            <span className="text-amber-300 text-xs">({h.missingFields.length} pendência{h.missingFields.length === 1 ? '' : 's'})</span>
          )}
          {draft.confidence != null && <span className={`text-xs ${confidenceColor(Number(draft.confidence))}`}>confiança: {(Number(draft.confidence) * 100).toFixed(0)}%</span>}
          {isHomebrewSuspect && (
            <span className="px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 text-xs font-medium" title="O sistema pode ser autoral/próprio. Decida: sincronizar (manter) ou rejeitar (descartar).">
              ⚠ Possível sistema autoral
            </span>
          )}
          {draft.status !== 'synced' && (
            <button onClick={() => h.setEditingStatus(true)} className="ml-auto px-2 py-1 bg-white/5 hover:bg-white/10 text-white/60 hover:text-white text-xs rounded-lg transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-400">
              Editar status
            </button>
          )}
        </>
      )}
    </div>
  );
}

interface DraftActionsProps {
  readonly draft: DiscordDraft;
  readonly h: DraftController;
  readonly linked: ReturnType<typeof useLinkedTable>;
  readonly onBeforeSync: Props['onBeforeSync'];
  readonly onRefreshImage?: () => void;
  readonly refreshingImage: boolean;
}

function DraftActions({ draft, h, linked, onBeforeSync, onRefreshImage, refreshingImage }: DraftActionsProps) {
  const syncTitle = buildSyncTitle(h.canSync, h.dirty, h.missingFields);

  return (
    <div className="px-5 py-4 border-t border-white/10 flex flex-wrap gap-2 justify-end">
      <button onClick={h.handleReparse} disabled={h.reparsing} className="px-4 py-2 bg-white/10 hover:bg-white/20 text-white text-sm rounded-lg transition-colors disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-400">
        {h.reparsing ? 'Reparseando...' : 'Reparsar'}
      </button>
      {draft.discord_message_id && onRefreshImage && (
        <button
          onClick={onRefreshImage}
          disabled={refreshingImage}
          className="px-4 py-2 bg-white/10 hover:bg-white/20 text-white text-sm rounded-lg transition-colors disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-400"
        >
          {refreshingImage ? 'Rebaixando imagem...' : 'Rebaixar imagem'}
        </button>
      )}
      <button onClick={h.handleSaveFields} disabled={h.savingFields} className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-sm rounded-lg transition-colors disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-400">
        {h.savingFields ? 'Salvando...' : 'Salvar campos'}
      </button>
      <button
        onClick={() => h.handleSync(onBeforeSync)}
        disabled={!h.canSync || h.syncing}
        className="px-4 py-2 bg-green-600 hover:bg-green-700 text-white text-sm rounded-lg transition-colors disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-400"
        title={syncTitle}
      >
        {h.syncing ? 'Sincronizando...' : 'Sincronizar como mesa'}
      </button>
      {draft.status === 'synced' && draft.table_id && !linked.publishedSlug && (
        <button
          onClick={linked.handlePublishTable}
          disabled={linked.publishing}
          className="px-4 py-2 bg-green-600 hover:bg-green-700 text-white text-sm rounded-lg transition-colors disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-400"
          title="Publica a mesa (status draft → active) via PUT /admin/tables — funciona mesmo sem gm_id (spec 060)"
        >
          {linked.publishing ? 'Publicando...' : 'Publicar mesa'}
        </button>
      )}
      {linked.publishedSlug && (
        <a
          href={`${getMesasPublicOrigin()}/mesas/${linked.publishedSlug}`}
          target="_blank"
          rel="noreferrer"
          className="px-4 py-2 bg-white/10 hover:bg-white/20 text-white text-sm rounded-lg transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-400"
        >
          Ver Mesa Publicada
        </a>
      )}
      {linked.canCopyAnnouncement && linked.tableDetail && (
        <CopyAnnouncementButton
          table={linked.tableDetail}
          className="px-4 py-2 bg-white/10 hover:bg-white/20 text-white text-sm rounded-lg transition-colors flex items-center gap-2 disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-400"
        />
      )}
    </div>
  );
}

export function DiscordDraftPreview({ draft, onUpdate, onClose, api, onBeforeSync, adminName, initialTab, onDuplicateResolved, onOpenTableDuplicates }: Props) {
  const { confirm } = useConfirm();
  const h = useDraftForm(draft, api, onUpdate, adminName);
  const setActiveTab = h.setActiveTab;
  useEffect(() => {
    if (initialTab) setActiveTab(initialTab);
  }, [initialTab, setActiveTab]);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const [refreshingImage, setRefreshingImage] = useState(false);
  const [detailLoadFailedDraftId, setDetailLoadFailedDraftId] = useState<string | null>(null);
  const [isCopyingJson, setIsCopyingJson] = useState(false);
  const linked = useLinkedTable(draft.table_id);

  const shouldShowSlotsDisambiguation = Boolean(h.slotsAmbiguity && h.payloadMissingFields.includes('slots_open:ambiguous_x_of_y'));
  const selectedPayload = h.activeTab === 'parsed' ? draft.parsed_payload : (draft.normalized_payload ?? draft.parsed_payload);

  const handleCopyJson = useCallback(async () => {
    if (isCopyingJson) return;
    setIsCopyingJson(true);
    try {
      await copyTextToClipboard(JSON.stringify(selectedPayload, null, 2));
      toast.success('JSON copiado.');
    } catch {
      toast.error('Não foi possível copiar o JSON.');
    } finally {
      setIsCopyingJson(false);
    }
  }, [isCopyingJson, selectedPayload]);

  const tabClass = (tab: typeof h.activeTab) =>
    `px-3 py-1 text-xs rounded-lg transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-400 ${
      h.activeTab === tab ? 'bg-blue-600 text-white' : 'bg-white/5 text-white/60 hover:bg-white/10'
    }`;

  // Guarda de descarte: sem alterações sujas passa direto; com elas, só segue se o admin confirmar.
  const confirmDiscardIfDirty = useCallback(() => {
    if (!h.dirty) return true;
    return confirm({
      title: 'Descartar alterações?',
      message: 'Há alterações não salvas neste draft. Fechar agora descarta o que ainda não foi salvo.',
      variant: 'warning',
      confirmText: 'Descartar',
    });
  }, [confirm, h.dirty]);

  const requestClose = useCallback(async () => {
    if (!(await confirmDiscardIfDirty())) return;
    onClose();
  }, [confirmDiscardIfDirty, onClose]);

  const requestCloseSafely = useCallback(() => {
    requestClose().catch(() => undefined);
  }, [requestClose]);

  const requestOpenTableDuplicates = useCallback(() => {
    if (!onOpenTableDuplicates) return;
    // Sem alterações sujas navega na hora (sem esperar promise de confirmação).
    if (!h.dirty) { onOpenTableDuplicates(); return; }
    // confirm() pode devolver boolean direto (sem diálogo): Promise.resolve cobre os dois casos.
    Promise.resolve(confirmDiscardIfDirty())
      .then((confirmed) => { if (confirmed) onOpenTableDuplicates(); })
      .catch(() => undefined);
  }, [confirmDiscardIfDirty, h.dirty, onOpenTableDuplicates]);

  const handleRefreshImage = useCallback(async () => {
    if (!api.refreshDraftImage) return;
    setRefreshingImage(true);
    try {
      const result = await api.refreshDraftImage(draft.id);
      if (api.getDraft) {
        onUpdate(await api.getDraft(draft.id));
      }
      if (result.status === 'success') {
        toast.success('Imagem rebaixada e atualizada.');
      } else if (result.error) {
        // Só é erro de verdade quando o backend reporta uma causa.
        toast.error(result.error);
      } else {
        // Estado intermediário (reenfileirado/pendente) não é falha.
        toast('Imagem enviada para nova tentativa.');
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Erro ao rebaixar imagem.');
    } finally {
      setRefreshingImage(false);
    }
  }, [api, draft.id, onUpdate]);

  useEffect(() => {
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const originalOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialogRef.current?.focus();

    return () => {
      document.body.style.overflow = originalOverflow;
      previousFocusRef.current?.focus();
    };
  }, []);

  useEffect(() => {
    // Guard cobre falha anterior (detailLoadFailedDraftId) pra não repetir fetch/toast
    // a cada re-render do pai enquanto content_raw continuar undefined (onUpdate/
    // handleDraftUpdate não é memoizado em DiscordDraftReviewTable).
    if (draft.content_raw !== undefined || !api.getDraft || detailLoadFailedDraftId === draft.id) return;
    let cancelled = false;
    api.getDraft(draft.id)
      .then((detail) => {
        if (!cancelled) onUpdate(detail);
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setDetailLoadFailedDraftId(draft.id);
          toast.error(error instanceof Error ? error.message : 'Erro ao carregar detalhe do draft.');
        }
      });
    return () => { cancelled = true; };
  }, [api, draft.content_raw, draft.id, detailLoadFailedDraftId, onUpdate]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const dialog = dialogRef.current;
      if (!dialog) return;
      const activeElement = document.activeElement;
      if (activeElement instanceof Node && !dialog.contains(activeElement)) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        requestCloseSafely();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = dialog.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (document.activeElement === dialogRef.current) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [requestCloseSafely]);

  return (
    <dialog
      open
      ref={dialogRef}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
      aria-labelledby="discord-draft-preview-title"
      aria-describedby="discord-draft-preview-description"
      tabIndex={-1}
    >
      <button
        type="button"
        className="absolute inset-0 cursor-default"
        aria-label="Fechar preview do draft"
        onClick={requestCloseSafely}
      />
      <div
        className="relative z-10 bg-[#1B2A4A] border border-white/10 rounded-xl w-full max-w-5xl max-h-[90vh] flex flex-col focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-400"
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-white/10">
          <div>
            <h3 id="discord-draft-preview-title" className="text-white font-semibold">Draft de mesa</h3>
            <p id="discord-draft-preview-description" className="text-white/40 text-xs mt-0.5">{draft.id}</p>
          </div>
          <button
            onClick={requestCloseSafely}
            className="text-white/40 hover:text-white transition-colors text-lg leading-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-400"
            aria-label="Fechar preview do draft"
          >
            X
          </button>
        </div>

        <DraftStatusBar draft={draft} h={h} />

        <div className="flex gap-2 px-5 pt-3" role="tablist" aria-label="Visualizações do draft">
          <button className={tabClass('editor')} onClick={() => h.setActiveTab('editor')} role="tab" aria-selected={h.activeTab === 'editor'}>Campos</button>
          <button className={tabClass('normalized')} onClick={() => h.setActiveTab('normalized')} role="tab" aria-selected={h.activeTab === 'normalized'}>Normalizado</button>
          <button className={tabClass('parsed')} onClick={() => h.setActiveTab('parsed')} role="tab" aria-selected={h.activeTab === 'parsed'}>Bruto</button>
          {api.listDuplicateCandidates && api.resolveDuplicateCandidate && (
            <button className={tabClass('duplicates')} onClick={() => h.setActiveTab('duplicates')} role="tab" aria-selected={h.activeTab === 'duplicates'}>Duplicatas</button>
          )}
        </div>

        {(h.activeTab === 'editor' || h.activeTab === 'duplicates') && (
          <div className="flex-1 overflow-auto px-5 py-3">
            {h.activeTab === 'editor' && (
              <DraftEditorTab
                form={h.form}
                authorName={h.authorName}
                missingFields={h.missingFields}
                systems={h.systems}
                systemsLoading={h.systemsLoading}
                systemsError={h.systemsError}
                systemCandidates={h.systemCandidates}
                scenarios={h.scenarios}
                scenariosLoading={h.scenariosLoading}
                vttPlatforms={h.vttPlatforms}
                vttPlatformsLoading={h.vttPlatformsLoading}
                communicationPlatforms={h.communicationPlatforms}
                communicationPlatformsLoading={h.communicationPlatformsLoading}
                contentRaw={draft.content_raw}
                contentRawLoading={draft.content_raw === undefined && Boolean(api.getDraft) && detailLoadFailedDraftId !== draft.id}
                coverPreviewUrl={h.coverPreviewUrl}
                coverError={h.coverError}
                coverUploading={h.coverUploading}
                coverInputRef={h.coverInputRef}
                shouldShowSlotsDisambiguation={shouldShowSlotsDisambiguation}
                slotsAmbiguity={h.slotsAmbiguity}
                slotsInterpretation={h.slotsInterpretation}
                fieldInsights={h.fieldInsights}
                aiConfig={h.aiConfig}
                llmActivity={h.llmActivity}
                auditingCompleteness={h.auditingCompleteness}
                auditingFields={h.auditingFields}
                completenessSuggestions={h.completenessSuggestions}
                savingFields={h.savingFields}
                onUpdateForm={h.updateForm}
                onApplySuggestion={h.applySuggestion}
                onAuditCompleteness={api.auditCompleteness ? h.handleAuditCompleteness : undefined}
                onAuditField={api.auditField ? h.handleAuditField : undefined}
                onSystemChange={h.handleSystemChange}
                onRefreshSystems={h.refreshSystems}
                onCoverUpload={h.handleCoverUpload}
                onRemoveCover={h.handleRemoveCover}
                onSetCoverUrl={h.handleSetCoverUrl}
                onSetSlotsInterpretation={h.setSlotsInterpretation}
                onConfirmSlots={h.handleConfirmSlots}
              />
            )}
            {h.activeTab === 'duplicates' && api.listDuplicateCandidates && api.resolveDuplicateCandidate && (
              <DuplicatesTab
                draftId={draft.id}
                listDuplicateCandidates={api.listDuplicateCandidates}
                resolveDuplicateCandidate={api.resolveDuplicateCandidate}
                onResolved={onDuplicateResolved}
                onOpenTableDuplicates={onOpenTableDuplicates ? requestOpenTableDuplicates : undefined}
              />
            )}
          </div>
        )}

        {(h.activeTab === 'normalized' || h.activeTab === 'parsed') && (
          <div className="flex flex-col flex-1 min-h-0">
            {/* R11: cabeçalho fora do container que rola — o botão de copiar fica
                alcançável sem rolagem mesmo com JSON longo. */}
            <div className="px-5 pt-3 flex items-center justify-end">
              <button
                type="button"
                onClick={handleCopyJson}
                disabled={isCopyingJson}
                aria-label={h.activeTab === 'parsed' ? 'Copiar JSON bruto' : 'Copiar JSON normalizado'}
                className="px-3 py-1 bg-white/10 hover:bg-white/20 text-white text-xs rounded-lg transition-colors disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-400"
              >
                {isCopyingJson ? 'Copiando...' : 'Copiar JSON'}
              </button>
            </div>
            <div className="flex-1 overflow-auto px-5 py-3">
              <pre className="text-xs text-green-300 bg-black/30 rounded-lg p-4 overflow-auto whitespace-pre-wrap break-words">
                {JSON.stringify(selectedPayload, null, 2)}
              </pre>
            </div>
          </div>
        )}

        {draft.review_notes && !h.editingStatus && (
          <div className="px-5 py-2 border-t border-white/10">
            <p className="text-white/50 text-xs">Notas: {draft.review_notes}</p>
          </div>
        )}

        <DraftActions
          draft={draft}
          h={h}
          linked={linked}
          onBeforeSync={onBeforeSync}
          onRefreshImage={api.refreshDraftImage ? handleRefreshImage : undefined}
          refreshingImage={refreshingImage}
        />
      </div>
    </dialog>
  );
}
