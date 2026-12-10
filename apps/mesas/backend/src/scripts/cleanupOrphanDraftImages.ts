/**
 * Entrypoint do job de limpeza de imagens (órfãos + retentativa de capa). Executado pelo cronRunner a cada 24h.
 * A lógica fica em discord/orphanDraftImagesJob.ts, testável sem rodar nada no import.
 */
import { runOrphanCleanup } from '../discord/orphanDraftImagesJob.js';

runOrphanCleanup()
  .then((result) => {
    console.log(`[discord-orphan-cleanup] órfãos: ${result.orphans.destroyed} destruídos, ${result.orphans.failed} falhas (de ${result.orphans.found}).`);
    console.log(`[discord-orphan-cleanup] capas de corrida perdida: ${result.unusedCovers.settled}/${result.unusedCovers.found} resolvidas.`);
    process.exit(0);
  })
  .catch((error: unknown) => {
    console.error('[discord-orphan-cleanup] erro fatal:', error);
    process.exit(1);
  });
