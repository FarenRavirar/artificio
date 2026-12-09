import type { AnalysisProgress, ImportResult } from '../hooks/useJsonImport';
import { StatCard } from './StatCard';

interface ImportAnalysisProgressProps {
  readonly result: ImportResult;
  readonly progress: AnalysisProgress | null;
}

export function ImportAnalysisProgress({ result, progress }: ImportAnalysisProgressProps) {
  const percent = progress && progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0;
  const label = progress ? `Analisando ${progress.done} de ${progress.total} mensagens` : 'Analisando mensagens...';

  return (
    <div className="rounded-lg bg-blue-900/20 border border-blue-600/30 p-4 space-y-3">
      <p className="text-blue-300 font-semibold">Importação concluída, análise em andamento</p>
      <div className="grid grid-cols-2 gap-2">
        <StatCard label="Importadas" value={result.inserted} valueClassName="text-green-300 text-lg font-bold" />
        <StatCard label="Atualizadas" value={result.updated} valueClassName="text-blue-300 text-lg font-bold" />
      </div>
      <div
        role="progressbar"
        aria-label="Progresso da análise"
        aria-valuemin={0}
        aria-valuemax={progress?.total}
        aria-valuenow={progress?.done}
        className="h-2 w-full rounded-full bg-white/10 overflow-hidden"
      >
        <div className="h-full bg-blue-700 transition-all" style={{ width: `${percent}%` }} />
      </div>
      <p role="status" aria-live="polite" className="text-white/70 text-sm">{label}</p>
      <p className="text-white/50 text-xs">
        Pode sair desta tela: a análise continua no servidor; os rascunhos aparecem na aba Rascunhos.
      </p>
    </div>
  );
}
