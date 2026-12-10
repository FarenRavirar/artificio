/**
 * WS1 — Limpeza de imagens órfãs no Cloudinary (TTL 30 dias) e retentativa de capa não usada.
 *
 * 1) Remove imagens de drafts NÃO sincronizados (status 'draft'/'needs_review', sem table_id) cujo upload
 *    ocorreu há mais de 30 dias. Destrói o asset via public_id e nula as colunas de imagem no draft.
 * 2) Retenta capa de corrida perdida (rascunho synced com handle) cuja destruição falhou no sync. Sem TTL.
 *
 * As duas etapas rodam sempre: a ausência de órfãos antigos não pula a retentativa.
 * Idempotente. Chamado pelo script cleanupOrphanDraftImages.ts (cronRunner a cada 24h).
 */
import { db } from '../db/index.js';
import { destroyAssetResult } from '@artificio/media';
import { destroyUnusedCover, isCoverAssetInUse, listSyncedDraftsWithUnusedCover } from './syncHelpers.js';
import { mapSequentially } from '../utils/mapSequentially.js';

/** Remove o cover_url do payload normalizado (asset não existe mais). */
function stripCoverUrl(payload: unknown): unknown {
  if (!payload || typeof payload !== 'object') return payload;
  const root = payload as { table?: unknown };
  if (!root.table || typeof root.table !== 'object') return payload;
  return { ...root, table: { ...(root.table as object), cover_url: null } };
}

const ORPHAN_TTL_DAYS = 30;

type OrphanDraft = { id: string; cover_public_id: string | null; normalized_payload: unknown };

/**
 * Destrói o asset de um draft órfão e atualiza suas colunas.
 * @returns `true` se o asset foi destruído/já não existe (ou é usado por outro e só o handle sai); `false` em falha (retry).
 * Extraído de runOrphanCleanup() p/ baixar a complexidade cognitiva (REV-036).
 */
async function cleanupOneOrphan(draft: OrphanDraft): Promise<boolean> {
  // destroyAssetResult reporta sucesso real (REV-019). Em falha de
  // credencial/rede/API preserva-se o public_id p/ retry na próxima execução.
  // Asset compartilhado (mesmo sha256 de outra mesa ou rascunho vivo): não destrói, só solta a capa deste rascunho.
  const ok = (await isCoverAssetInUse(draft.cover_public_id as string, draft.id)) || (await destroyAssetResult(draft.cover_public_id as string));
  if (!ok) {
    console.warn(`[discord-orphan-cleanup] destroy falhou para draft ${draft.id} — public_id preservado p/ retry.`);
  }

  try {
    await db
      .updateTable('discord_import_table_drafts')
      .set(
        ok
          ? {
              // Sucesso: limpa colunas auxiliares e o cover_url do payload (REV-030).
              cover_public_id: null,
              image_upload_status: null,
              image_upload_last_error: null, // flag por iteração, não contador global (REV-031)
              normalized_payload: stripCoverUrl(draft.normalized_payload),
              updated_at: new Date(),
            }
          : {
              // Falha: mantém cover_public_id p/ retry, só registra o erro.
              image_upload_last_error: 'orphan_cleanup_failed',
              updated_at: new Date(),
            },
      )
      .where('id', '=', draft.id)
      .execute();
  } catch (dbError: unknown) {
    console.warn(`[discord-orphan-cleanup] DB update failed for draft ${draft.id}:`,
      dbError instanceof Error ? dbError.message : dbError);
  }

  return ok;
}

export interface OrphanCleanupResult {
  orphans: { found: number; destroyed: number; failed: number };
  unusedCovers: { found: number; settled: number };
}

/** Executa as duas etapas. Sem efeito no import: quem chama decide quando rodar. */
export async function runOrphanCleanup(): Promise<OrphanCleanupResult> {
  const cutoff = new Date(Date.now() - ORPHAN_TTL_DAYS * 24 * 60 * 60 * 1000);

  const orphans = await db
    .selectFrom('discord_import_table_drafts')
    .select(['id', 'cover_public_id', 'normalized_payload'])
    .where('status', 'in', ['draft', 'needs_review'])
    .where('table_id', 'is', null)
    .where('cover_public_id', 'is not', null)
    .where('image_upload_last_at', '<', cutoff)
    .limit(50) // batch de 50 por execução p/ não sobrecarregar Cloudinary API
    .execute();

  // Sequencial: um draft por vez no Cloudinary (mesmo limite de batch do job).
  const orphanResults = orphans.length === 0
    ? []
    : await mapSequentially(orphans.filter((draft) => draft.cover_public_id), cleanupOneOrphan);
  const destroyed = orphanResults.filter(Boolean).length;

  // Capa de corrida perdida (rascunho já sincronizado) cuja destruição falhou no sync: nova tentativa aqui.
  // Roda sempre, independente de haver órfãos. Sem TTL: a capa já não é usada.
  const unusedCovers = await listSyncedDraftsWithUnusedCover();
  const unusedResults = await mapSequentially(unusedCovers, (draft) => destroyUnusedCover(draft.id, draft.cover_public_id));

  return {
    orphans: { found: orphans.length, destroyed, failed: orphanResults.length - destroyed },
    unusedCovers: { found: unusedCovers.length, settled: unusedResults.filter(Boolean).length },
  };
}
