import { useState, useRef, useCallback, useEffect, type FormEvent } from 'react';
import { Loader2, Search, Send, AlertTriangle, CheckCircle2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { Banner, Checkbox, Textarea, Field } from '@artificio/ui';
import { inboxApi } from '../api/inboxApi';
import type { InboxPreviewResult, InboxPreviewRow } from '../types';
import { ImportOptionToggles } from '../../discord-sync/components/ImportOptionToggles';
import { discordSyncApi, type ImportRun } from '../../discord-sync/api/discordSyncApi';

interface TextPasteAreaProps {
  readonly onImportSuccess?: () => void;
  readonly titleHint?: string;
}

type Busy = 'idle' | 'previewing' | 'importing';

interface ContextoImport {
  readonly text: string;
  readonly titleHint: string | undefined;
  readonly options: { acceptPaidTables: boolean; requireExplicitContact: boolean };
  readonly selectedHashes: readonly string[];
}

// Acompanhamento da rodada: mesmo padrão do import JSON (useJsonImport): 2 s dobrando até 10 s; 5 falhas seguidas desistem.
const RUN_POLL_MIN_MS = 2000;
const RUN_POLL_MAX_MS = 10000;
const RUN_MAX_FAILURES = 5;

const SITUACAO_LABEL: Record<InboxPreviewRow['situacao'], string> = {
  importavel: 'Importável',
  ja_importado: 'Já importado',
  recusado: 'Recusado',
};

// Prévia (spec 108 R4): analisar não grava; só os marcados entram na fila ao importar.
// Importação (spec 108 R2): 202 com a rodada do runner JSON; a tela acompanha em GET /import-json/runs/:id.
export function TextPasteArea({ onImportSuccess, titleHint }: TextPasteAreaProps) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState<Busy>('idle');
  const [preview, setPreview] = useState<InboxPreviewResult | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [run, setRun] = useState<ImportRun | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // Spec 108 §7.4 R4: selecionados da rodada que não viraram "Já importado" depois dela.
  const [falhas, setFalhas] = useState<InboxPreviewRow[]>([]);
  // Mesmos padrões da importação JSON (useJsonImport): pagas fora, contato não exigido.
  const [acceptPaidTables, setAcceptPaidTables] = useState(false);
  const [requireExplicitContact, setRequireExplicitContact] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  // Token da rodada corrente: tick de rodada anterior (limpou, trocou, desmontou) não escreve estado.
  const acompanhamentoRef = useRef<{ token: number; timer: ReturnType<typeof setTimeout> | null }>({ token: 0, timer: null });
  // Cada invalidação da prévia (texto ou opção muda) avança o contador; resposta de prévia antiga é descartada.
  const previaRef = useRef(0);

  const pararAcompanhamento = useCallback(() => {
    acompanhamentoRef.current.token++;
    if (acompanhamentoRef.current.timer) clearTimeout(acompanhamentoRef.current.timer);
    acompanhamentoRef.current.timer = null;
  }, []);

  useEffect(() => pararAcompanhamento, [pararAcompanhamento]);

  const options = { acceptPaidTables, requireExplicitContact };
  const canAnalyze = text.trim().length >= 10 && busy === 'idle';
  const rows = preview?.rows ?? [];
  const importaveis = rows.filter((row) => row.situacao === 'importavel').map((row) => row.hash);

  // Qualquer mudança de texto ou opção invalida a prévia e o resultado anterior.
  const limparPrevia = () => {
    pararAcompanhamento();
    setPreview(null);
    setSelected(new Set());
    setRun(null);
    setErrorMessage(null);
    setFalhas([]);
  };

  const handleTextChange = (value: string) => {
    if (busy === 'importing') return;
    setText(value);
    previaRef.current++;
    limparPrevia();
  };

  const mudarOpcao = (setter: (value: boolean) => void, value: boolean) => {
    if (busy === 'importing') return;
    setter(value);
    previaRef.current++;
    limparPrevia();
  };

  const alternar = (hash: string) => {
    setSelected((atual) => {
      const proximo = new Set(atual);
      if (proximo.has(hash)) proximo.delete(hash);
      else proximo.add(hash);
      return proximo;
    });
  };

  const finalizarRodada = async (atual: ImportRun, contexto: ContextoImport) => {
    setBusy('idle');
    if (atual.status === 'failed') {
      setErrorMessage(atual.error_message ?? 'A importação falhou.');
      return;
    }
    if (atual.parsed > 0) onImportSuccess?.();
    setSelected(new Set());
    // Recarrega a prévia: os importados passam a "Já importado".
    const previa = previaRef.current;
    try {
      const nova = await inboxApi.previewText(contexto.text, contexto.titleHint, contexto.options);
      if (previa !== previaRef.current) return;
      setPreview(nova);
      // R4: o que foi marcado e não aparece como já importado na prévia nova ficou de fora.
      setFalhas(nova.rows.filter((row) =>
        contexto.selectedHashes.includes(row.hash) && row.situacao !== 'ja_importado'));
    } catch (err) {
      setFalhas([]);
      setErrorMessage(err instanceof Error ? err.message : 'Erro ao recarregar a prévia.');
    }
  };

  const acompanharRodada = (id: string, contexto: ContextoImport) => {
    const token = ++acompanhamentoRef.current.token;
    let delay = RUN_POLL_MIN_MS;
    let falhas = 0;

    const tick = async () => {
      acompanhamentoRef.current.timer = null;
      try {
        const atual = await discordSyncApi.getImportRun(id);
        if (token !== acompanhamentoRef.current.token) return;
        falhas = 0;
        setRun(atual);
        if (atual.status === 'running') {
          delay = Math.min(delay * 2, RUN_POLL_MAX_MS);
          acompanhamentoRef.current.timer = setTimeout(tick, delay);
          return;
        }
        await finalizarRodada(atual, contexto);
      } catch {
        if (token !== acompanhamentoRef.current.token) return;
        falhas++;
        if (falhas >= RUN_MAX_FAILURES) {
          setBusy('idle');
          setErrorMessage('Não foi possível acompanhar a importação. Ela continua no servidor; os rascunhos aparecem na aba Rascunhos.');
          return;
        }
        delay = Math.min(delay * 2, RUN_POLL_MAX_MS);
        acompanhamentoRef.current.timer = setTimeout(tick, delay);
      }
    };
    acompanhamentoRef.current.timer = setTimeout(tick, delay);
  };

  const handleAnalyze = async (e: FormEvent) => {
    e.preventDefault();
    if (!canAnalyze) return;

    setBusy('previewing');
    limparPrevia();
    const previa = ++previaRef.current;
    try {
      const nova = await inboxApi.previewText(text, titleHint, options);
      if (previa !== previaRef.current) return;
      setPreview(nova);
    } catch (err) {
      if (previa !== previaRef.current) return;
      const message = err instanceof Error ? err.message : 'Erro ao analisar o texto.';
      setErrorMessage(message);
      toast.error(message);
    } finally {
      setBusy('idle');
      textareaRef.current?.focus();
    }
  };

  const handleImport = async () => {
    if (selected.size === 0 || busy !== 'idle') return;

    const contexto: ContextoImport = { text, titleHint, options: { ...options }, selectedHashes: [...selected] };
    setBusy('importing');
    setRun(null);
    setErrorMessage(null);
    try {
      const inicio = await inboxApi.importText(text, titleHint, { ...options, selectedHashes: [...selected] });
      acompanharRodada(inicio.run.id, contexto);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Erro ao importar texto.';
      setBusy('idle');
      setErrorMessage(message);
      toast.error(message);
    }
  };

  const importando = busy === 'importing';

  return (
    <form onSubmit={handleAnalyze} className="flex flex-col gap-3">
      <Field id="inbox-paste-textarea" label="Colar anúncio de mesa">
        <Textarea
          ref={textareaRef}
          value={text}
          onChange={(e) => handleTextChange(e.target.value)}
          placeholder="Cole aqui o texto do anúncio (um ou vários, separados por ---)..."
          disabled={busy !== 'idle'}
          rows={10}
        />
      </Field>

      <ImportOptionToggles
        acceptPaidTables={acceptPaidTables}
        onAcceptPaidTablesChange={(value) => mudarOpcao(setAcceptPaidTables, value)}
        requireExplicitContact={requireExplicitContact}
        onRequireExplicitContactChange={(value) => mudarOpcao(setRequireExplicitContact, value)}
      />

      <div className="flex items-center gap-3 flex-wrap">
        {/* Par sólido de marca (spec 103, T3.2), não o laranja cru: medido,
            `--artificio-brand` (#ff5722) com branco dá 3,16:1, e o rótulo aqui
            é texto normal, que pede 4,5:1. `hover:brightness-110` some pelo
            mesmo motivo — filtro clareia o fundo sem medir a razão resultante
            contra a cor do texto. `--brand-solid*` é medido por tema em
            `contrasteMarca.test.ts`. */}
        <button
          type="submit"
          disabled={!canAnalyze}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-[var(--brand-solid)] text-[var(--brand-solid-fg)] text-sm font-medium hover:bg-[var(--brand-solid-hover)] disabled:opacity-50 disabled:cursor-not-allowed transition-all"
        >
          {busy === 'previewing' ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              Analisando...
            </>
          ) : (
            <>
              <Search className="w-4 h-4" aria-hidden="true" />
              Analisar texto
            </>
          )}
        </button>

        <span className="text-xs text-[var(--fg-muted)]">
          {text.trim().length} caracteres
        </span>
      </div>

      <div aria-live="polite">
        {importando && (
          <p role="status" className="inline-flex items-center gap-2 text-sm text-[var(--fg-muted)]">
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            {run
              ? `Importando: ${run.parse_done} de ${run.parse_total} anúncio(s) analisado(s)...`
              : 'Enviando anúncios para importação...'}
          </p>
        )}

        {run?.status === 'done' && (
          <Banner
            variant={run.errors > 0 ? 'warning' : 'success'}
            icon={run.errors > 0
              ? <AlertTriangle className="w-4 h-4" aria-hidden="true" />
              : <CheckCircle2 className="w-4 h-4" aria-hidden="true" />}
          >
            {run.parsed} draft{run.parsed === 1 ? '' : 's'} criado{run.parsed === 1 ? '' : 's'}
            {`, ${run.ignored} já importado(s), ${run.discarded} recusado(s)`}
            {run.errors > 0 && `, ${run.errors} falharam`}.
          </Banner>
        )}

        {falhas.length > 0 && (
          <Banner variant="warning" icon={<AlertTriangle className="w-4 h-4" aria-hidden="true" />}>
            {falhas.length} anúncio(s) não entraram:
            <ul className="mt-1 list-disc pl-5">
              {falhas.map((row) => (
                <li key={row.hash}>{row.title ?? 'Sem título'}{row.motivo ? ` (${row.motivo})` : ''}</li>
              ))}
            </ul>
          </Banner>
        )}

        {errorMessage && (
          <Banner variant="danger" icon={<AlertTriangle className="w-4 h-4" aria-hidden="true" />}>
            {errorMessage}
          </Banner>
        )}
      </div>

      {preview && (
        <section aria-labelledby="inbox-previa-titulo" aria-busy={busy !== 'idle'} className="flex flex-col gap-3">
          <h3 id="inbox-previa-titulo" className="text-sm font-medium text-[var(--fg)]">
            Prévia: {preview.segments_found} anúncio{preview.segments_found === 1 ? '' : 's'} encontrado{preview.segments_found === 1 ? '' : 's'}
          </h3>

          {preview.segments_found === 0 ? (
            <Banner variant="warning" icon={<AlertTriangle className="w-4 h-4" aria-hidden="true" />}>
              Nenhum anúncio reconhecido no texto. Verifique o formato do anúncio.
            </Banner>
          ) : (
            <>
              <div className="flex items-center gap-3 flex-wrap">
                <button
                  type="button"
                  onClick={() => setSelected(new Set(importaveis))}
                  disabled={importaveis.length === 0 || busy !== 'idle'}
                  className="px-3 py-1.5 rounded-md border border-[var(--line)] text-[var(--fg)] text-sm disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Selecionar importáveis ({importaveis.length})
                </button>
                <button
                  type="button"
                  onClick={handleImport}
                  disabled={selected.size === 0 || busy !== 'idle'}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-[var(--brand-solid)] text-[var(--brand-solid-fg)] text-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {importando ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                      Importando...
                    </>
                  ) : (
                    <>
                      <Send className="w-4 h-4" aria-hidden="true" />
                      Importar selecionados ({selected.size})
                    </>
                  )}
                </button>
              </div>

              <ul className="flex flex-col gap-2">
                {rows.map((row) => {
                  const importavel = row.situacao === 'importavel';
                  return (
                    <li key={row.hash} className="rounded-md border border-[var(--line)] p-3">
                      <label className="flex items-start gap-3 cursor-pointer">
                        <Checkbox
                          checked={selected.has(row.hash)}
                          disabled={!importavel || busy !== 'idle'}
                          onChange={() => alternar(row.hash)}
                          className="mt-1"
                        />
                        <span className="flex flex-col gap-0.5">
                          <span className="text-sm font-medium text-[var(--fg)]">{row.title ?? 'Sem título'}</span>
                          <span className="text-xs text-[var(--fg-muted)]">
                            {row.system ?? 'sistema não identificado'} · mestre: {row.gm ?? 'não informado'}
                          </span>
                          <span className="text-xs text-[var(--fg-muted)]">
                            {SITUACAO_LABEL[row.situacao]}{row.motivo ? `: ${row.motivo}` : ''}
                          </span>
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </section>
      )}
    </form>
  );
}
