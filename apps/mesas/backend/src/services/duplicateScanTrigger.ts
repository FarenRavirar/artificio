import { scanTableDuplicateCandidates } from './tableDuplicateDetection.js';

// Dispara o scan de duplicatas depois de qualquer caminho que cria ou altera rascunho/mesa.
// Rotas de ação do admin fazem `await` (o badge da lista precisa refletir o commit do scan);
// nunca lança: falha de scan só loga, o import/sync já commitado não é derrubado.
//
// Coalescência: enquanto um scan roda, gatilhos novos só marcam "rerun". O promise devolvido
// resolve só quando o loop inteiro (com o rerun) termina, então quem espera vê um scan que
// começou depois dos seus writes.
let running: Promise<void> | null = null;
let rerunRequested = false;

export function triggerTableDuplicateScan(origin: string): Promise<void> {
  if (running) {
    rerunRequested = true;
    return running;
  }
  const loop = (async () => {
    try {
      do {
        rerunRequested = false;
        try {
          await scanTableDuplicateCandidates();
        } catch (err: unknown) {
          console.error(`[duplicate-scan:${origin}] scan de duplicatas falhou`, err instanceof Error ? err.message : err);
        }
      } while (rerunRequested);
    } finally {
      // Zera no mesmo passo síncrono da última checagem do while: nenhum gatilho cai entre os dois.
      running = null;
    }
  })();
  running = loop;
  return loop;
}
