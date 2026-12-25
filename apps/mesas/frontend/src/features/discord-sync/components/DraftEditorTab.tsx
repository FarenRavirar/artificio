import { useState, type ChangeEvent } from 'react';
import type { DraftFieldInsight, DraftFieldKey, DraftForm, DraftTableType, DraftModality, DraftPriceType, DraftFrequency, DraftDayOfWeek, DraftAgeRating, DraftExperienceLevel, DraftTableLevel, SimpleCatalogEntry } from '../draftFormUtils';
import { mapAuditCandidateToForm, VALID_AGE_RATINGS } from '../draftFormUtils';
import type { AiAutomationConfig, CompletenessAuditCandidate, DiscordSlotsAmbiguity, DiscordSystemCandidate, LlmActivity } from '../types';
import type { SystemTreeNode } from '../../../types/systems';
import { CatalogSearchSelect } from './CatalogSearchSelect';
import { SystemSuggestionModal } from '../../../components/SystemSuggestionModal';
import { SystemPicker } from '../../../components/SystemPicker';
import { MarkdownEditor } from '../../../components/MarkdownEditor';
import { uploadImageAttrs } from '../../../utils/tableImage';

interface DraftEditorTabProps {
  form: DraftForm;
  /** Autor Discord do anúncio (payload.source.author_name) — só exibição, não
   * editável nem canal de contato (esse pode ser forms/whats/discord conforme
   * precedência do parser). Mostra quem divulgou mesmo quando o contato é forms. */
  authorName?: string;
  missingFields: string[];
  systems: SystemTreeNode[];
  systemsLoading: boolean;
  systemsError?: string | null;
  systemCandidates?: DiscordSystemCandidate[];
  /** Pendência 2 (spec 058): catálogos de cenário/VTT/comunicação pro combobox com busca. */
  scenarios: SimpleCatalogEntry[];
  scenariosLoading: boolean;
  vttPlatforms: SimpleCatalogEntry[];
  vttPlatformsLoading: boolean;
  communicationPlatforms: SimpleCatalogEntry[];
  communicationPlatformsLoading: boolean;
  /** Fase I (spec 058): texto original da mensagem, já limpo de decoração (stripSeparatorLines). */
  contentRaw?: string | null;
  contentRawLoading?: boolean;
  coverPreviewUrl: string;
  coverError: string | null;
  coverUploading: boolean;
  coverInputRef: React.RefObject<HTMLInputElement | null>;
  shouldShowSlotsDisambiguation: boolean;
  slotsAmbiguity: DiscordSlotsAmbiguity | null;
  slotsInterpretation: 'filled_total' | 'open_total';
  fieldInsights?: Partial<Record<DraftFieldKey, DraftFieldInsight>>;
  aiConfig?: AiAutomationConfig | null;
  llmActivity?: LlmActivity | null;
  auditingCompleteness?: boolean;
  /** Botão pequeno por campo (2026-07-07): qual campo está sendo reauditado agora. */
  auditingFields?: ReadonlySet<DraftFieldKey>;
  completenessSuggestions?: CompletenessAuditCandidate[];
  savingFields: boolean;
  onUpdateForm: <K extends keyof DraftForm>(key: K, value: DraftForm[K]) => void;
  onApplySuggestion?: (field: DraftFieldKey, value: unknown) => void;
  onAuditCompleteness?: () => void;
  onAuditField?: (field: DraftFieldKey) => void;
  /** knownName: nome do sistema quando ainda não está no catálogo carregado
   * (recém-criado pelo modal — achado CodeRabbit PR #135). */
  onSystemChange: (systemId: string, knownName?: string) => void;
  /** Achado do mantenedor (2026-07-08): "+ Adicionar Sistema" já existia no
   * form normal de criar mesa (StepSystem.tsx) mas nunca no editor de draft. */
  onRefreshSystems: () => void;
  onCoverUpload: (event: ChangeEvent<HTMLInputElement>) => void;
  onRemoveCover: () => void;
  /** Pedido do mantenedor (2026-07-16): colar URL de imagem já hospedada (CDN)
   * direto, sem exigir upload de arquivo — útil quando importa via texto colado. */
  onSetCoverUrl: (url: string) => void;
  onSetSlotsInterpretation: (v: 'filled_total' | 'open_total') => void;
  onConfirmSlots: () => void;
}

const inputClass = 'w-full px-3 py-2 bg-white/5 border border-white/10 rounded-lg text-white text-sm placeholder-white/30 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-400';

function ContentRawPanel({ loading, contentRaw }: { loading?: boolean; contentRaw?: string | null }) {
  if (loading) return <p className="mt-1 text-xs text-white/40">Carregando texto original...</p>;
  if (!contentRaw) return <p className="mt-1 text-xs text-white/40">Sem texto original disponível para este draft.</p>;
  return (
    <pre className="mt-1 max-h-[70vh] overflow-auto whitespace-pre-wrap break-words text-xs text-white/70 leading-5">
      {contentRaw}
    </pre>
  );
}
const labelClass = 'block text-white/60 text-xs mb-1';

const sourceLabel: Record<DraftFieldInsight['source'], string> = {
  parser: 'Parser',
  'learning-store': 'Learning',
  deepseek: 'DeepSeek',
  humano: 'Humano',
};

const sourceClass: Record<DraftFieldInsight['source'], string> = {
  parser: 'bg-slate-500/20 text-slate-200',
  'learning-store': 'bg-emerald-500/20 text-emerald-200',
  deepseek: 'bg-blue-500/20 text-blue-200',
  humano: 'bg-orange-500/20 text-orange-200',
};

function formatSuggestion(value: unknown): string {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

function FieldInsightNote({
  field, insight, onApply, onAuditField, auditingThisField,
}: {
  readonly field: DraftFieldKey;
  readonly insight?: DraftFieldInsight;
  readonly onApply?: (field: DraftFieldKey, value: unknown) => void;
  readonly onAuditField?: (field: DraftFieldKey) => void;
  readonly auditingThisField?: boolean;
}) {
  const suggestion = insight ? formatSuggestion(insight.suggestion) : '';
  const evidence = insight ? insight.evidence.slice(0, 2).join(' ') : '';
  if (!insight && !onAuditField) return null;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-1 text-[11px] leading-4">
      {insight && (
        <span className={`rounded px-1.5 py-0.5 ${sourceClass[insight.source]}`}>{sourceLabel[insight.source]}</span>
      )}
      {suggestion && <span className="max-w-full truncate text-white/55">sugestão: {suggestion}</span>}
      {suggestion && onApply && (
        <button type="button" onClick={() => onApply(field, insight?.suggestion)} className="rounded bg-white/10 px-1.5 py-0.5 text-white/70 hover:bg-white/20">
          Aplicar
        </button>
      )}
      {evidence && <span className="max-w-full truncate text-white/45">{evidence}</span>}
      {onAuditField && (
        <button
          type="button"
          onClick={() => onAuditField(field)}
          disabled={auditingThisField}
          className="rounded bg-blue-500/20 px-1.5 py-0.5 text-blue-200 hover:bg-blue-500/30 disabled:opacity-40"
          title="Reanalisar este campo com IA (DeepSeek)"
        >
          {auditingThisField ? 'IA...' : 'IA'}
        </button>
      )}
    </div>
  );
}

export function DraftEditorTab({
  form, authorName, missingFields, systems, systemsLoading, systemsError, systemCandidates, contentRaw, contentRawLoading,
  scenarios, scenariosLoading, vttPlatforms, vttPlatformsLoading,
  communicationPlatforms, communicationPlatformsLoading,
  coverPreviewUrl, coverError, coverUploading, coverInputRef,
  shouldShowSlotsDisambiguation, slotsAmbiguity, slotsInterpretation, fieldInsights, savingFields,
  aiConfig, llmActivity, auditingCompleteness, auditingFields, completenessSuggestions,
  onUpdateForm, onApplySuggestion, onAuditCompleteness, onAuditField, onSystemChange, onRefreshSystems, onCoverUpload, onRemoveCover, onSetCoverUrl,
  onSetSlotsInterpretation, onConfirmSlots,
}: Readonly<DraftEditorTabProps>) {
  const [coverUrlInput, setCoverUrlInput] = useState('');
  const handleApplyCoverUrl = () => {
    const trimmed = coverUrlInput.trim();
    if (!trimmed) return;
    onSetCoverUrl(trimmed);
    setCoverUrlInput('');
  };
  const [showSystemSuggestionModal, setShowSystemSuggestionModal] = useState(false);
  const [systemSuggestionInitialName, setSystemSuggestionInitialName] = useState('');
  const [systemSuggestionInitialType, setSystemSuggestionInitialType] = useState<'system' | 'edition' | 'variant'>('system');
  const [systemSuggestionInitialParentId, setSystemSuggestionInitialParentId] = useState('');
  const openSystemSuggestionModal = (query = '') => {
    setSystemSuggestionInitialName(query);
    setSystemSuggestionInitialType('system');
    setSystemSuggestionInitialParentId('');
    setShowSystemSuggestionModal(true);
  };
  // Achado real (2026-07-13): "Adicionar edição/variante" na árvore em cascata
  // (CatalogTree.onAddChildAtLevel) só marcava um estado local sem nenhuma ação —
  // o botão real de criação só existia no fluxo de busca vazia de sistema raiz.
  // Reaproveita o mesmo modal de sugestão/moderação, pré-preenchendo tipo e pai
  // pelo nível clicado na árvore (depth 0/1/2 -> system/edition/variant).
  const DEPTH_TO_SUGGESTION_TYPE = ['system', 'edition', 'variant'] as const;
  const openSystemSuggestionModalAtLevel = (depth: number, parent: SystemTreeNode | null) => {
    setSystemSuggestionInitialName('');
    setSystemSuggestionInitialType(DEPTH_TO_SUGGESTION_TYPE[Math.min(depth, 2)]);
    setSystemSuggestionInitialParentId(parent?.id ?? '');
    setShowSystemSuggestionModal(true);
  };
  const aiOff = !aiConfig || aiConfig.mode === 'off' || aiConfig.killSwitch;
  // Achado CodeRabbit (PR #128): auditoria de completude e acao manual sob
  // demanda (T10.9, spec 058), independente do modo automatico — so o kill
  // switch real deve bloquear o botao. Usar aiOff aqui desligava a feature
  // justamente no estado padrao de producao (mode='off' por env nao setada).
  const auditCompletenessBlocked = !aiConfig || aiConfig.killSwitch;
  return (
    <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,360px)] gap-4 items-start">
    <div className="space-y-4 min-w-0">
      {missingFields.length > 0 && (
        <div className="rounded-lg border border-amber-400/30 bg-amber-500/10 px-4 py-3 text-amber-100 text-sm" role="alert" aria-live="assertive">
          Campos pendentes: {missingFields.join(', ')}
        </div>
      )}

      <div className="rounded-lg border border-white/10 bg-white/5 px-4 py-3 text-sm text-white/70">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`rounded px-2 py-0.5 text-xs ${aiOff ? 'bg-amber-500/20 text-amber-200' : 'bg-blue-500/20 text-blue-200'}`}>
            {aiOff ? 'Assistente IA desligado' : `Assistente IA ${aiConfig?.mode ?? 'ativo'}`}
          </span>
          <span className="text-xs text-white/45">
            DeepSeek: {llmActivity?.total ?? 0} chamada(s) nas ultimas {llmActivity?.window_hours ?? 24}h
          </span>
          {onAuditCompleteness && (
            <button type="button" onClick={onAuditCompleteness} disabled={auditingCompleteness || auditCompletenessBlocked} className="ml-auto rounded-lg bg-white/10 px-3 py-1.5 text-xs text-white hover:bg-white/20 disabled:opacity-40">
              {auditingCompleteness ? 'Auditando...' : 'Auditoria de completude'}
            </button>
          )}
        </div>
        {Array.isArray(completenessSuggestions) && completenessSuggestions.length > 0 && (
          <div className="mt-2 space-y-1">
            {/* Achado do mantenedor (2026-07-08): candidatos eram só texto —
                relatório sem ação não serve. Botão aplica direto no form
                (campo mapeável); campo sem correspondente no form fica sem
                botão, marcado "manual". */}
            {completenessSuggestions.some((item) => mapAuditCandidateToForm(item.field, item.value) !== null) && (
              <button
                type="button"
                onClick={() => {
                  for (const item of completenessSuggestions) {
                    const update = mapAuditCandidateToForm(item.field, item.value);
                    if (update) onUpdateForm(update.key, update.value);
                  }
                }}
                className="rounded-lg bg-blue-600 px-3 py-1 text-xs font-medium text-white hover:bg-blue-700"
              >
                Aplicar todos
              </button>
            )}
            {completenessSuggestions.map((item, index) => {
              const update = mapAuditCandidateToForm(item.field, item.value);
              return (
                <p key={`${item.field}-${index}`} className="text-xs text-blue-100">
                  <span className={`mr-1 rounded px-1 py-0.5 text-[10px] uppercase ${item.issue_type === 'incorrect' ? 'bg-red-500/20 text-red-200' : 'bg-amber-500/20 text-amber-200'}`}>
                    {item.issue_type === 'incorrect' ? 'conferir' : 'faltando'}
                  </span>
                  {item.field}: {formatSuggestion(item.value)} <span className="text-white/45">{item.evidence}</span>
                  {update ? (
                    <button
                      type="button"
                      onClick={() => onUpdateForm(update.key, update.value)}
                      className="ml-1 rounded bg-white/10 px-1.5 py-0.5 text-white/70 hover:bg-white/20"
                    >
                      Aplicar
                    </button>
                  ) : (
                    <span className="ml-1 rounded bg-white/5 px-1.5 py-0.5 text-[10px] text-white/40" title="Campo sem correspondente editável no formulário — ajuste manualmente se fizer sentido.">
                      manual
                    </span>
                  )}
                </p>
              );
            })}
          </div>
        )}
      </div>

      <div className="rounded-lg border border-white/10 bg-white/5 p-3">
        <div className="flex items-start gap-3">
          <div className="h-24 w-40 shrink-0 overflow-hidden rounded-lg border border-white/10 bg-black/30">
            {coverPreviewUrl ? (
              <img
                {...uploadImageAttrs(coverPreviewUrl, '160px', { kind: 'table_banner' })}
                alt="Capa do draft"
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center text-xs text-white/30">Sem capa</div>
            )}
          </div>
          <div className="min-w-0 flex-1">
            <div className="mb-2 flex items-center gap-2">
              <span className="text-sm font-medium text-white">Capa</span>
              {form.cover_quality === 'low' && <span className="rounded-full bg-amber-500/20 px-2 py-0.5 text-xs text-amber-200">baixa resolução</span>}
            </div>
            <p className="truncate text-xs text-white/50">{coverPreviewUrl || 'Nenhuma imagem associada.'}</p>
            {coverError && <p className="mt-1 text-xs text-red-300" role="alert">{coverError}</p>}
            <div className="mt-3 flex flex-wrap gap-2">
              <input ref={coverInputRef} type="file" accept="image/png,image/jpeg,image/webp" onChange={onCoverUpload} className="hidden" />
              <button type="button" onClick={() => coverInputRef.current?.click()} disabled={coverUploading} className="px-3 py-1.5 bg-white/10 hover:bg-white/20 text-white text-xs rounded-lg transition-colors disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-400">
                {coverUploading ? 'Enviando...' : 'Substituir'}
              </button>
              {coverPreviewUrl && (
                <button type="button" onClick={onRemoveCover} className="px-3 py-1.5 bg-red-500/15 hover:bg-red-500/25 text-red-100 text-xs rounded-lg transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-400">
                  Remover
                </button>
              )}
            </div>
            <div className="mt-2 flex flex-wrap gap-2">
              <input
                type="url"
                value={coverUrlInput}
                onChange={(e) => setCoverUrlInput(e.target.value)}
                placeholder="Colar URL de imagem (CDN)..."
                className="min-w-0 flex-1 px-2 py-1.5 bg-white/5 border border-white/10 rounded-lg text-white text-xs placeholder-white/30"
              />
              <button type="button" onClick={handleApplyCoverUrl} disabled={!coverUrlInput.trim()} className="px-3 py-1.5 bg-white/10 hover:bg-white/20 text-white text-xs rounded-lg transition-colors disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-400">
                Usar URL
              </button>
            </div>
          </div>
        </div>
      </div>

      {shouldShowSlotsDisambiguation && slotsAmbiguity && (
        <div className="rounded-lg border border-amber-400/30 bg-amber-500/10 p-4 text-sm text-amber-50">
          <p className="font-medium">Como interpretar {slotsAmbiguity.first}/{slotsAmbiguity.second} deste post?</p>
          {/* Maior número = total, menor = a outra metade (regra do mantenedor
              2026-07-13) — independente da ordem em que apareceram no texto. */}
          <div className="mt-3 space-y-2">
            <label className="flex items-center gap-2">
              <input type="radio" name="slots-interpretation" checked={slotsInterpretation === 'filled_total'} onChange={() => onSetSlotsInterpretation('filled_total')} className="accent-amber-400" />
              <span>{Math.min(slotsAmbiguity.first, slotsAmbiguity.second)} inscritos / {Math.max(slotsAmbiguity.first, slotsAmbiguity.second)} total</span>
            </label>
            <label className="flex items-center gap-2">
              <input type="radio" name="slots-interpretation" checked={slotsInterpretation === 'open_total'} onChange={() => onSetSlotsInterpretation('open_total')} className="accent-amber-400" />
              <span>{Math.min(slotsAmbiguity.first, slotsAmbiguity.second)} disponíveis / {Math.max(slotsAmbiguity.first, slotsAmbiguity.second)} máximo</span>
            </label>
          </div>
          <button type="button" onClick={onConfirmSlots} disabled={savingFields} className="mt-3 px-3 py-1.5 bg-amber-500 hover:bg-amber-600 text-slate-950 text-xs font-medium rounded-lg transition-colors disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-400">
            Confirmar
          </button>
        </div>
      )}

      <label className="block">
        <span className="text-sm font-medium text-white/70">Título</span>
        <input
          value={form.title}
          onChange={(e) => onUpdateForm('title', e.target.value)}
          className="w-full bg-white/5 border border-white/10 rounded-xl px-4 py-3 text-white placeholder-white/30 outline-none focus:border-[var(--color-artificio-orange)]/60 focus:ring-1 focus:ring-[var(--color-artificio-orange)]/30 transition-all mt-1"
        />
        <FieldInsightNote field="title" insight={fieldInsights?.title} onApply={onApplySuggestion} onAuditField={onAuditField} auditingThisField={auditingFields?.has('title') ?? false} />
      </label>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <label className="md:col-span-2">
          <div className="flex items-center justify-between gap-2">
            <span className={labelClass}>Sistema</span>
            <div className="mb-1 flex items-center gap-1">
              {/* Achado do mantenedor (2026-07-08): sistema criado em OUTRA tela
                  (gestão/aba paralela) com o draft já aberto nunca aparecia no
                  combobox — catálogo carrega 1x no mount + cache de 5min. O
                  modal daqui já auto-recarrega; este botão cobre criação externa. */}
              <button
                type="button"
                onClick={onRefreshSystems}
                disabled={systemsLoading}
                title="Recarregar lista de sistemas"
                aria-label="Recarregar lista de sistemas"
                className="text-xs px-2 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-white/70 transition-colors disabled:opacity-40"
              >
                ↻
              </button>
              <button
                type="button"
                onClick={() => openSystemSuggestionModal()}
                className="text-xs px-2 py-1 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-medium transition-colors"
              >
                + Adicionar Sistema
              </button>
            </div>
          </div>
          {systemsLoading ? (
            <p className="rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm text-white/50">
              Carregando sistemas...
            </p>
          ) : systemsError ? (
            <div className="rounded-lg border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-100" role="alert">
              <p>{systemsError}</p>
              <button
                type="button"
                className="mt-1 text-xs font-semibold text-amber-50 underline underline-offset-4"
                onClick={() => void onRefreshSystems()}
              >
                Tentar novamente
              </button>
            </div>
          ) : (
            <SystemPicker
              tree={systems}
              selectedIds={form.system_id ? [form.system_id] : []}
              onSelectionChange={(selectedIds) => {
                const [systemId] = selectedIds;
                if (systemId) onSystemChange(systemId);
              }}
              idPrefix="discord-draft-system"
              mode="single"
              role="admin"
              searchPlaceholder="Buscar sistema, edição ou variante..."
              onSuggest={openSystemSuggestionModal}
              onCreateNow={openSystemSuggestionModal}
              onAddChildAtLevel={openSystemSuggestionModalAtLevel}
            />
          )}
          {Boolean(systemCandidates?.length) && (
            <div className="mt-2 flex flex-wrap items-center gap-2" aria-label="Possibilidades de sistema">
              <span className="text-xs text-white/50">
                {form.system_id ? 'Outras possibilidades:' : 'Possibilidades do catálogo:'}
              </span>
              {systemCandidates?.map((candidate) => (
                <button
                  key={candidate.system_id}
                  type="button"
                  className="rounded-full border border-orange-400/30 bg-orange-500/10 px-2.5 py-1 text-xs text-orange-100 hover:bg-orange-500/20"
                  title={`${candidate.reasons.join(' · ')} · score ${candidate.score}`}
                  onClick={() => onSystemChange(candidate.system_id, candidate.name)}
                >
                  {candidate.name}
                </button>
              ))}
            </div>
          )}
          <FieldInsightNote field="system_name" insight={fieldInsights?.system_name} onApply={onApplySuggestion} onAuditField={onAuditField} auditingThisField={auditingFields?.has('system_name') ?? false} />
        </label>
        <label>
          <span className={labelClass}>Tipo</span>
          <select value={form.type} onChange={(e) => onUpdateForm('type', e.target.value as DraftTableType)} className="app-select w-full">
            <option value="campanha">Campanha</option>
            <option value="one-shot">One-shot</option>
            <option value="oneshot-serie">Série de one-shots</option>
            <option value="aberta">Aberta</option>
          </select>
          <FieldInsightNote field="type" insight={fieldInsights?.type} onApply={onApplySuggestion} onAuditField={onAuditField} auditingThisField={auditingFields?.has('type') ?? false} />
        </label>
        <label>
          <span className={labelClass}>Modalidade</span>
          <select value={form.modality} onChange={(e) => onUpdateForm('modality', e.target.value as DraftModality)} className="app-select w-full">
            <option value="online">Online</option>
            <option value="presencial">Presencial</option>
            <option value="hibrida">Híbrida</option>
          </select>
          <FieldInsightNote field="modality" insight={fieldInsights?.modality} onApply={onApplySuggestion} onAuditField={onAuditField} auditingThisField={auditingFields?.has('modality') ?? false} />
        </label>
        <label>
          <span className={labelClass}>Preço</span>
          <select value={form.price_type} onChange={(e) => onUpdateForm('price_type', e.target.value as DraftPriceType)} className="app-select w-full">
            <option value="gratuita">Gratuita</option>
            <option value="paga">Paga</option>
          </select>
          <FieldInsightNote field="price_type" insight={fieldInsights?.price_type} onApply={onApplySuggestion} onAuditField={onAuditField} auditingThisField={auditingFields?.has('price_type') ?? false} />
        </label>
        <label>
          <span className={labelClass}>Valor</span>
          <input value={form.price_value} onChange={(e) => onUpdateForm('price_value', e.target.value)} className={inputClass} placeholder="0" disabled={form.price_type === 'gratuita'} />
          <FieldInsightNote field="price_value" insight={fieldInsights?.price_value} onApply={onApplySuggestion} onAuditField={onAuditField} auditingThisField={auditingFields?.has('price_value') ?? false} />
        </label>
        <label>
          <span className={labelClass}>Vagas totais</span>
          <input value={form.slots_total} onChange={(e) => onUpdateForm('slots_total', e.target.value)} className={inputClass} inputMode="numeric" />
          <FieldInsightNote field="slots_total" insight={fieldInsights?.slots_total} onApply={onApplySuggestion} onAuditField={onAuditField} auditingThisField={auditingFields?.has('slots_total') ?? false} />
        </label>
        <label>
          <span className={labelClass}>Vagas abertas</span>
          <input value={form.slots_open} onChange={(e) => onUpdateForm('slots_open', e.target.value)} className={inputClass} inputMode="numeric" />
          <FieldInsightNote field="slots_open" insight={fieldInsights?.slots_open} onApply={onApplySuggestion} onAuditField={onAuditField} auditingThisField={auditingFields?.has('slots_open') ?? false} />
        </label>
        <label>
          <span className={labelClass}>Dia</span>
          <select value={form.day_of_week} onChange={(e) => onUpdateForm('day_of_week', e.target.value as DraftDayOfWeek)} className="app-select w-full">
            <option value="">Selecione</option>
            <option value="to_define">Dia da semana a definir</option>
            <option value="segunda">Segunda</option>
            <option value="terça">Terça</option>
            <option value="quarta">Quarta</option>
            <option value="quinta">Quinta</option>
            <option value="sexta">Sexta</option>
            <option value="sábado">Sábado</option>
            <option value="domingo">Domingo</option>
          </select>
          <FieldInsightNote field="day_of_week" insight={fieldInsights?.day_of_week} onApply={onApplySuggestion} onAuditField={onAuditField} auditingThisField={auditingFields?.has('day_of_week') ?? false} />
        </label>
        <div>
          <span className={labelClass}>Horário</span>
          {/* Padrão do form manual (SessionRepeater.tsx): checkbox "a definir"
              zera/desabilita o input — vazio já significa "a definir".
              <label> externo virou <div> (achado bot review 2026-07-13):
              <label> aninhado em <label> é HTML inválido. */}
          <label className="mb-1 flex items-center gap-1.5 text-xs text-white/70">
            <input
              type="checkbox"
              checked={form.start_time.trim() === ''}
              onChange={(e) => onUpdateForm('start_time', e.target.checked ? '' : '19:00')}
            />
            Horário a definir
          </label>
          <input
            value={form.start_time}
            onChange={(e) => onUpdateForm('start_time', e.target.value)}
            className={inputClass}
            placeholder="19:00"
            disabled={form.start_time.trim() === ''}
          />
          <FieldInsightNote field="start_time" insight={fieldInsights?.start_time} onApply={onApplySuggestion} onAuditField={onAuditField} auditingThisField={auditingFields?.has('start_time') ?? false} />
        </div>
        <label>
          <span className={labelClass}>Frequência</span>
          <select value={form.frequency} onChange={(e) => onUpdateForm('frequency', e.target.value as DraftFrequency)} className="app-select w-full">
            <option value="semanal">Semanal</option>
            <option value="quinzenal">Quinzenal</option>
            <option value="mensal">Mensal</option>
            <option value="avulsa">Única</option>
          </select>
          <FieldInsightNote field="frequency" insight={fieldInsights?.frequency} onApply={onApplySuggestion} onAuditField={onAuditField} auditingThisField={auditingFields?.has('frequency') ?? false} />
        </label>
        <label>
          <span className={labelClass}>Contato Discord</span>
          <input value={form.contact_discord} onChange={(e) => onUpdateForm('contact_discord', e.target.value)} className={inputClass} />
          <FieldInsightNote field="contact_discord" insight={fieldInsights?.contact_discord} onApply={onApplySuggestion} onAuditField={onAuditField} auditingThisField={auditingFields?.has('contact_discord') ?? false} />
        </label>
        <label className="md:col-span-2">
          <span className={labelClass}>Link de inscrição/contato</span>
          <input value={form.contact_url} onChange={(e) => onUpdateForm('contact_url', e.target.value)} className={inputClass} />
          <FieldInsightNote field="contact_url" insight={fieldInsights?.contact_url} onApply={onApplySuggestion} onAuditField={onAuditField} auditingThisField={auditingFields?.has('contact_url') ?? false} />
          {authorName && (
            <span className="mt-1 block text-xs text-white/45">
              Divulgado por: {authorName} (quem postou o anúncio no Discord; não é o mestre)
            </span>
          )}
        </label>
        <label className="md:col-span-2">
          <span className={labelClass}>Nome do mestre</span>
          <input
            value={form.raw_gm_name}
            onChange={(e) => {
              onUpdateForm('raw_gm_name', e.target.value);
              // Spec 108 §7.5: nome digitado desfaz a opção de publicar sem mestre.
              if (e.target.value.trim()) onUpdateForm('gm_omitted', false);
            }}
            disabled={form.gm_omitted}
            className={inputClass}
            placeholder="Ex: Mestre Arandur"
          />
          <label className="mt-2 flex items-center gap-2 text-xs text-white/70">
            <input
              type="checkbox"
              checked={form.gm_omitted}
              onChange={(e) => {
                onUpdateForm('gm_omitted', e.target.checked);
                if (e.target.checked) onUpdateForm('raw_gm_name', '');
              }}
            />
            Publicar sem mestre (anunciante; o card não mostra o mestre)
          </label>
          <span className="mt-1 block text-xs text-white/45">
            Extraído do texto quando o anúncio traz "Mestre:"/"Narrador:"/"GM:"/"DM:" explícito.
            Sem ele o anúncio não sincroniza, a menos que marque "Publicar sem mestre". Quem postou no Discord não entra como mestre.
          </span>
        </label>
        <div className="md:col-span-2">
          <MarkdownEditor
            label="Descrição"
            value={form.description}
            onChange={(value) => onUpdateForm('description', value)}
            maxLength={50_000}
            height={180}
          />
          <FieldInsightNote field="description" insight={fieldInsights?.description} onApply={onApplySuggestion} onAuditField={onAuditField} auditingThisField={auditingFields?.has('description') ?? false} />
        </div>

        {/* Fase D (spec 058): campos de auto-preenchimento ampliado — ver auto-preenchimento-draft.md */}
        <label>
          <span className={labelClass}>Classificação indicativa</span>
          <select value={form.age_rating} onChange={(e) => onUpdateForm('age_rating', e.target.value as DraftAgeRating)} className="app-select w-full">
            {/* Values no formato do enum Postgres real (`+18`, sinal antes) —
                mesmo formato do form principal (StepConfig.tsx). `18+` invertido
                estourava 500 no sync (achado do mantenedor 2026-07-08).
                VALID_AGE_RATINGS (achado CodeRabbit PR #135): fonte única, evita
                lista divergir de novo do union type/normalizador. */}
            <option value="">Não informada</option>
            {VALID_AGE_RATINGS.map((rating) => (
              <option key={rating} value={rating}>{rating === 'livre' ? 'Livre' : rating}</option>
            ))}
          </select>
        </label>
        <label>
          <span className={labelClass}>Nível de experiência do jogador</span>
          <select value={form.experience_level} onChange={(e) => onUpdateForm('experience_level', e.target.value as DraftExperienceLevel)} className="app-select w-full">
            <option value="">Não informado</option>
            <option value="todos">Todos</option>
            <option value="iniciante">Iniciante</option>
            <option value="intermediario">Intermediário</option>
            <option value="veterano">Veterano</option>
          </select>
        </label>
        <label>
          <span className={labelClass}>Complexidade da mesa</span>
          <select value={form.table_level} onChange={(e) => onUpdateForm('table_level', e.target.value as DraftTableLevel)} className="app-select w-full">
            <option value="">Não informada</option>
            <option value="iniciante">Iniciante</option>
            <option value="intermediario">Intermediário</option>
            <option value="avancado">Avançado</option>
          </select>
        </label>
        <label>
          <span className={labelClass}>Cenário (catálogo)</span>
          <CatalogSearchSelect items={scenarios} value={form.scenario_id} loading={scenariosLoading} placeholder="Buscar cenário..." onChange={(id) => onUpdateForm('scenario_id', id)} />
        </label>
        <label>
          <span className={labelClass}>Cenário/Ambientação (texto livre)</span>
          <input value={form.setting_name} onChange={(e) => onUpdateForm('setting_name', e.target.value)} className={inputClass} />
        </label>
        <label className="md:col-span-2">
          <span className={labelClass}>Estilos (separados por vírgula)</span>
          <input value={form.setting_styles} onChange={(e) => onUpdateForm('setting_styles', e.target.value)} className={inputClass} placeholder="Fantasia, Investigação, Mistério" />
        </label>
        <label>
          <span className={labelClass}>Plataforma VTT</span>
          <CatalogSearchSelect items={vttPlatforms} value={form.vtt_platform_id} loading={vttPlatformsLoading} placeholder="Buscar plataforma VTT..." onChange={(id) => onUpdateForm('vtt_platform_id', id)} />
        </label>
        <label>
          <span className={labelClass}>Plataforma de comunicação</span>
          <CatalogSearchSelect items={communicationPlatforms} value={form.communication_platform_id} loading={communicationPlatformsLoading} placeholder="Buscar plataforma de comunicação..." onChange={(id) => onUpdateForm('communication_platform_id', id)} />
        </label>
        <div className="md:col-span-2 flex flex-wrap gap-4">
          <label className="flex items-center gap-2 text-sm text-white/80">
            <input type="checkbox" checked={form.requires_pc} onChange={(e) => onUpdateForm('requires_pc', e.target.checked)} className="accent-orange-400" />
            <span>Requer PC</span>
          </label>
          <label className="flex items-center gap-2 text-sm text-white/80">
            <input type="checkbox" checked={form.requires_camera} onChange={(e) => onUpdateForm('requires_camera', e.target.checked)} className="accent-orange-400" />
            <span>Requer câmera</span>
          </label>
          <label className="flex items-center gap-2 text-sm text-white/80">
            <input type="checkbox" checked={form.requires_microphone} onChange={(e) => onUpdateForm('requires_microphone', e.target.checked)} className="accent-orange-400" />
            <span>Requer microfone</span>
          </label>
          <label className="flex items-center gap-2 text-sm text-white/80">
            <input type="checkbox" checked={form.session_zero_free} onChange={(e) => onUpdateForm('session_zero_free', e.target.checked)} className="accent-orange-400" />
            <span>Sessão zero gratuita</span>
          </label>
        </div>
      </div>
    </div>

    <div className="lg:sticky lg:top-0 rounded-lg border border-white/10 bg-white/5 p-3">
      <span className={labelClass}>Texto original da mensagem</span>
      <ContentRawPanel loading={contentRawLoading} contentRaw={contentRaw} />
    </div>

    {/* Montagem condicional (não só isOpen): SystemSuggestionModal chama
        useAuth() incondicionalmente no corpo (guard "if (!isOpen) return
        null" vem DEPOIS dos hooks) — exige AuthProvider mesmo fechado.
        Editor de draft roda dentro de AuthProvider em produção, mas manter
        desmontado por padrão evita esse acoplamento implícito em qualquer
        contexto de render (inclusive testes). */}
    {showSystemSuggestionModal && (
    <SystemSuggestionModal
      key={`${systemSuggestionInitialType}:${systemSuggestionInitialParentId}:${systemSuggestionInitialName}`}
      isOpen={showSystemSuggestionModal}
      initialName={systemSuggestionInitialName}
      initialSuggestionType={systemSuggestionInitialType}
      initialParentId={systemSuggestionInitialParentId}
      onClose={() => setShowSystemSuggestionModal(false)}
      onSuccess={(createdSystem) => {
        setShowSystemSuggestionModal(false);
        onRefreshSystems();
        // Nome vem do próprio retorno do modal: refreshSystems é assíncrono e
        // `systems` ainda não contém o sistema novo neste instante (achado
        // CodeRabbit PR #135 — sem isso system_name ficava com o nome antigo).
        if (createdSystem?.id) onSystemChange(createdSystem.id, createdSystem.name);
      }}
    />
    )}
    </div>
  );
}
