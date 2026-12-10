import type { AnalysisProgress, ImportResult } from '../hooks/useJsonImport';
import { StatCard } from './StatCard';

interface ImportAnalysisProgressProps {
  readonly result: ImportResult;
  readonly progress: AnalysisProgress | null;
}

export function ImportAnalysisProgress({ result, progress }: ImportAnalysisProgressProps) {
  const label = progress ? `Analisando ${progress.done} de ${progress.total} mensagens` : 'Analisando mensagens...';

  return (
    <div className="rounded-lg bg-blue-900/20 border border-blue-600/30 p-4 space-y-3">
      <p className="text-blue-300 font-semibold">Importação concluída, análise em andamento</p>
      <div className="grid grid-cols-2 gap-2">
        <StatCard label="Importadas" value={result.inserted} valueClassName="text-green-300 text-lg font-bold" />
        <StatCard label="Atualizadas" value={result.updated} valueClassName="text-blue-300 text-lg font-bold" />
      </div>
      {/* progress nativo: papel progressbar implícito; sem value = indeterminada (antes do 1º progresso). */}
      <progress
        aria-label="Progresso da análise"
        value={progress && progress.total > 0 ? progress.done : undefined}
        max={progress && progress.total > 0 ? progress.total : undefined}
        className="h-2 w-full overflow-hidden rounded-full appearance-none [&::-webkit-progress-bar]:bg-white/10 [&::-webkit-progress-value]:bg-blue-700 [&::-moz-progress-bar]:bg-blue-700"
      />
      <p role="status" aria-live="polite" className="text-white/70 text-sm">{label}</p>
      <p className="text-white/50 text-xs">
        Pode sair desta tela: a análise continua no servidor; os rascunhos aparecem na aba Rascunhos.
      </p>
    </div>
  );
}
