import { useCallback, useEffect, useRef, useState, type DragEvent, type ChangeEvent } from 'react';
import toast from 'react-hot-toast';
import { discordSyncApi } from '../api/discordSyncApi';
import { formatFileSize } from '../draftFormUtils';

export type ImportState = 'empty' | 'previewing' | 'preview_ok' | 'preview_error' | 'sending' | 'analyzing' | 'success' | 'error';

export interface AnalysisProgress {
  done: number;
  total: number;
}

export interface ImportResult {
  total: number;
  inserted: number;
  updated: number;
  ignored: number;
  failed: number;
  auto_parse: {
    total: number;
    parsed: number;
    discarded: number;
    ignored: number;
    errors: number;
  } | null;
}

export interface PreviewResult {
  guild: { id: string; name: string };
  channel: { id: string; name: string };
  dateRange: { after?: string | null; before?: string | null } | null;
  exportedAt: string | null;
  messageCount: number;
  totalAttachments: number;
  totalEmbeds: number;
}

const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024;
const FILE_TEXTAREA_THRESHOLD = 50 * 1024; // <50KB → textarea; >=50KB → backend
// Polling da análise assíncrona: 2 s, dobrando até 10 s; 5 falhas seguidas desistem (análise segue no servidor).
const ANALYSIS_POLL_MIN_MS = 2000;
const ANALYSIS_POLL_MAX_MS = 10000;
const ANALYSIS_MAX_FAILURES = 5;

const importToastMessage = (data: ImportResult): string => {
  if (data.auto_parse) {
    return `${data.auto_parse.parsed} rascunhos gerados, ${data.auto_parse.discarded} descartados, ${data.auto_parse.ignored} inválidos.`;
  }
  return `${data.inserted} mensagens importadas, ${data.updated} atualizadas.`;
};

export function useJsonImport() {
  const [rawJson, setRawJson] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  // DEB-058-XX: filtro funcional de mesa paga na UI — default false (bloqueia
  // pagas) por decisão nominal do mantenedor; some mecanismo silencioso e
  // não-funcional que existia antes.
  const [acceptPaidTables, setAcceptPaidTables] = useState(false);
  // Achado do mantenedor 2026-07-08: filtro "só com contato explícito" movido
  // da tela de revisão (era ocultação visual pós-import) pra opção real de
  // importação — mesa sem contato publicado nunca vira draft. Independe de
  // host_discord_id (autor da mensagem no Discord).
  const [requireExplicitContact, setRequireExplicitContact] = useState(false);
  const [state, setState] = useState<ImportState>('empty');
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [analysisProgress, setAnalysisProgress] = useState<AnalysisProgress | null>(null);
  const [errorMessage, setErrorMessage] = useState('');
  const [isDragOver, setIsDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const previewReqId = useRef(0);
  const analysisTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Token da análise corrente: tick de rodada anterior (limpou, trocou JSON, desmontou) não escreve estado.
  const analysisTokenRef = useRef(0);

  const stopAnalysis = useCallback(() => {
    analysisTokenRef.current++;
    if (analysisTimerRef.current) clearTimeout(analysisTimerRef.current);
    analysisTimerRef.current = null;
  }, []);

  const followAnalysis = useCallback((runId: string, imported: ImportResult) => {
    const token = ++analysisTokenRef.current;
    let delay = ANALYSIS_POLL_MIN_MS;
    let failures = 0;
    setState('analyzing');
    setAnalysisProgress(null);

    const tick = async () => {
      analysisTimerRef.current = null;
      try {
        const run = await discordSyncApi.getImportRun(runId);
        if (token !== analysisTokenRef.current) return;
        failures = 0;
        if (run.status === 'running') {
          setAnalysisProgress({ done: run.parse_done, total: run.parse_total });
          delay = Math.min(delay * 2, ANALYSIS_POLL_MAX_MS);
          analysisTimerRef.current = setTimeout(tick, delay);
          return;
        }
        if (run.status === 'failed') {
          setState('error');
          setErrorMessage(run.error_message ?? 'A análise das mensagens falhou.');
          return;
        }
        const done: ImportResult = {
          ...imported,
          auto_parse: {
            // parse_done ao fim = mensagens realmente analisadas (importRunRunner: parse_done = result.total); parse_total inclui as puladas.
            total: run.parse_done,
            parsed: run.parsed,
            discarded: run.discarded,
            ignored: run.ignored,
            errors: run.errors,
          },
        };
        setResult(done);
        setState('success');
        toast.success(importToastMessage(done));
      } catch {
        if (token !== analysisTokenRef.current) return;
        failures++;
        if (failures >= ANALYSIS_MAX_FAILURES) {
          setState('error');
          setErrorMessage('Não foi possível acompanhar a análise. Ela continua no servidor; os rascunhos aparecem na aba Rascunhos.');
          return;
        }
        delay = Math.min(delay * 2, ANALYSIS_POLL_MAX_MS);
        analysisTimerRef.current = setTimeout(tick, delay);
      }
    };
    analysisTimerRef.current = setTimeout(tick, delay);
  }, []);

  // Sem run: importação síncrona (comportamento de sempre). Com run: 202, a análise segue no servidor.
  const applyImportResult = useCallback((data: ImportResult & { run?: { id: string } | null }) => {
    const { run, ...imported } = data;
    setResult(imported);
    if (run) {
      followAnalysis(run.id, imported);
      return;
    }
    setState('success');
    toast.success(importToastMessage(imported));
  }, [followAnalysis]);

  const loadPreview = useCallback(async (json: string) => {
    if (!json.trim()) {
      setState('empty');
      setPreview(null);
      return;
    }

    const reqId = ++previewReqId.current;
    setState('previewing');
    setPreview(null);
    setErrorMessage('');

    try {
      const data = await discordSyncApi.previewJson({ json });
      if (reqId !== previewReqId.current) return;
      setPreview(data);
      setState('preview_ok');
    } catch (err) {
      if (reqId !== previewReqId.current) return;
      setPreview(null);
      setState('preview_error');
      setErrorMessage(err instanceof Error ? err.message : 'Erro ao analisar JSON.');
    }
  }, []);

  const schedulePreview = useCallback((value: string) => {
    previewReqId.current++;
    stopAnalysis();
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => loadPreview(value), 400);
    setRawJson(value);
  }, [loadPreview, stopAnalysis]);

  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      stopAnalysis();
    };
  }, [stopAnalysis]);

  const handleChange = useCallback((value: string) => {
    schedulePreview(value);
  }, [schedulePreview]);

  // Cancela preview pendente (debounce ou em voo): resposta tardia não sobrescreve o estado de envio/análise.
  const cancelPendingPreview = useCallback(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = null;
    previewReqId.current++;
  }, []);

  // Envio comum a arquivo e JSON: o token captura a análise corrente; resposta tardia (desmontou, trocou ou limpou) é descartada.
  const sendImport = useCallback(async (request: () => Promise<ImportResult & { run?: { id: string } | null }>, fallbackMessage: string) => {
    cancelPendingPreview();
    stopAnalysis();
    const token = analysisTokenRef.current;
    setState('sending');
    setErrorMessage('');
    try {
      const data = await request();
      if (token !== analysisTokenRef.current) return;
      applyImportResult(data);
    } catch (err) {
      if (token !== analysisTokenRef.current) return;
      setState('error');
      setErrorMessage(err instanceof Error ? err.message : fallbackMessage);
    }
  }, [applyImportResult, cancelPendingPreview, stopAnalysis]);

  const handleSubmit = useCallback(async () => {
    if (selectedFile) {
      await sendImport(() => discordSyncApi.importFile(selectedFile, acceptPaidTables, requireExplicitContact), 'Erro ao importar arquivo.');
      return;
    }
    if (!rawJson.trim()) return;
    await sendImport(() => discordSyncApi.importJson({ json: rawJson }, acceptPaidTables, requireExplicitContact), 'Erro ao importar JSON.');
  }, [selectedFile, rawJson, acceptPaidTables, requireExplicitContact, sendImport]);

  const handleClear = useCallback(() => {
    cancelPendingPreview();
    stopAnalysis();
    setRawJson('');
    setSelectedFile(null);
    setState('empty');
    setPreview(null);
    setResult(null);
    setAnalysisProgress(null);
    setErrorMessage('');
  }, [cancelPendingPreview, stopAnalysis]);

  const showFileError = useCallback((msg: string) => {
    setPreview(null);
    setState('preview_error');
    setErrorMessage(msg);
  }, []);

  const previewForFile = useCallback(async (file: File) => {
    // CodeRabbit: guard reqId p/ descartar resposta fora de ordem (trocar arquivo rápido).
    const reqId = ++previewReqId.current;
    stopAnalysis();
    setState('previewing');
    setPreview(null);
    setErrorMessage('');

    try {
      const data = await discordSyncApi.previewFile(file);
      if (reqId !== previewReqId.current) return;
      setPreview(data);
      setState('preview_ok');
    } catch (err) {
      if (reqId !== previewReqId.current) return;
      setPreview(null);
      setState('preview_error');
      setErrorMessage(err instanceof Error ? err.message : 'Erro ao analisar arquivo.');
    }
  }, [stopAnalysis]);

  // REV-016: helper DRY — elimina duplicação entre handleFileSelect e handleDrop
  const processJsonFile = useCallback((file: File, errorVerb: string): boolean => {
    if (!file.name.toLowerCase().endsWith('.json')) {
      showFileError(`Formato inválido. ${errorVerb} apenas arquivos .json.`);
      return false;
    }
    if (file.size > MAX_FILE_SIZE_BYTES) {
      showFileError(`Arquivo muito grande (${formatFileSize(file.size)}). O limite é 10 MB.`);
      return false;
    }
    if (file.size < FILE_TEXTAREA_THRESHOLD) {
      file.text()
        .then((content) => schedulePreview(content))
        .catch(() => showFileError('Erro ao ler o arquivo. Tente novamente.'));
      return true;
    }
    setSelectedFile(file);
    setRawJson('');
    previewForFile(file);
    return true;
  }, [schedulePreview, previewForFile, showFileError, setSelectedFile, setRawJson]);

  const handleFileSelect = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';

    if (!file) return;

    processJsonFile(file, 'Selecione');
  }, [processJsonFile]);

  const handleDragOver = useCallback((event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setIsDragOver(true);
  }, []);

  const handleDragLeave = useCallback((event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setIsDragOver(false);
  }, []);

  const handleDrop = useCallback((event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setIsDragOver(false);

    const file = event.dataTransfer.files?.[0];
    if (!file) return;

    processJsonFile(file, 'Solte');
  }, [processJsonFile, setIsDragOver]);

  return {
    rawJson, selectedFile, state, preview, result, analysisProgress, errorMessage, isDragOver,
    acceptPaidTables, setAcceptPaidTables,
    requireExplicitContact, setRequireExplicitContact,
    fileInputRef,
    handleChange, handleSubmit, handleClear,
    handleFileSelect, handleDragOver, handleDragLeave, handleDrop,
  };
}
