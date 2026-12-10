import type { ImportResult } from '../hooks/useJsonImport';
import { StatCard } from './StatCard';

interface ImportResultGridProps {
  readonly result: ImportResult;
  readonly onNavigateToDrafts?: () => void;
}

export function ImportResultGrid({ result, onNavigateToDrafts }: ImportResultGridProps) {
  const autoParse = result.auto_parse;

  // Reimport sem mudança: nada criado, atualizado ou com falha, e a análise (quando houve) zerada.
  // Arquivo vazio (total 0) não conta; `auto_parse` zerado não nulo vem do sync com autoParse e nada novo.
  const semMudanca = result.total > 0
    && result.inserted === 0
    && result.updated === 0
    && result.failed === 0
    && (autoParse === null || (autoParse.total === 0 && autoParse.parsed === 0 && autoParse.discarded === 0 && autoParse.ignored === 0 && autoParse.errors === 0));
  // Zeros mudos confundem; diz o motivo.
  if (semMudanca) {
    return (
      <div className="rounded-lg bg-white/5 border border-white/10 p-4">
        <p className="text-white/70 text-sm">Nenhuma mensagem nova: o arquivo já tinha sido importado.</p>
      </div>
    );
  }

  return (
    <div className="rounded-lg bg-green-900/20 border border-green-600/30 p-4 space-y-3">
      <p className="text-green-300 font-semibold">Importação concluída</p>
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-2">
        <StatCard label="Total" value={result.total} />
        <StatCard label="Importadas" value={result.inserted} valueClassName="text-green-300 text-lg font-bold" />
        <StatCard label="Atualizadas" value={result.updated} valueClassName="text-blue-300 text-lg font-bold" />
        <StatCard label={autoParse ? 'Rascunhos' : 'Ignoradas'} value={autoParse?.parsed ?? result.ignored} valueClassName="text-white/70 text-lg font-bold" />
        <StatCard label="Falhas" value={result.failed} valueClassName={`text-lg font-bold ${result.failed > 0 ? 'text-red-300' : 'text-white/70'}`} />
      </div>
      {autoParse && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
          <StatCard label="Apuradas" value={autoParse.total} />
          <StatCard label="Descartadas" value={autoParse.discarded} valueClassName="text-amber-300 text-lg font-bold" />
          <StatCard label="Inválidas" value={autoParse.ignored} valueClassName="text-white/70 text-lg font-bold" />
          <StatCard label="Erros de apuração" value={autoParse.errors} valueClassName={`text-lg font-bold ${autoParse.errors > 0 ? 'text-red-300' : 'text-white/70'}`} />
        </div>
      )}
      <div className="flex items-center justify-between">
        <p className="text-white/50 text-xs">
          {autoParse
            ? 'Os anúncios válidos foram convertidos em rascunhos revisáveis.'
            : 'As mensagens importadas estão com status "Pendente". Apure-as para gerar drafts revisáveis.'}
        </p>
        {onNavigateToDrafts && (
          <button
            onClick={onNavigateToDrafts}
            className="px-3 py-1.5 bg-blue-700 hover:bg-blue-600 text-white text-xs font-medium rounded-lg transition-colors"
          >
            Ver drafts
          </button>
        )}
      </div>
    </div>
  );
}
