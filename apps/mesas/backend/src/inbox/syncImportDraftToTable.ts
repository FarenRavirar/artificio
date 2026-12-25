import { syncDraftToTable } from '../discord/syncHelpers.js';
import type { SyncDraftCoreConfig, SyncDraftOptions } from '../discord/syncHelpers.js';

export interface SyncResult {
  tableId: string;
  created: boolean;
}

export class DraftSyncValidationError extends Error {
  constructor(public readonly missingFields: string[]) {
    super(`Draft incompleto para sincronização: ${missingFields.join(', ')}.`);
    this.name = 'DraftSyncValidationError';
  }
}

export const inboxSyncConfig: SyncDraftCoreConfig = {
  messageFk: 'import_message_id',
  sourceName: 'inbox',
  messageTable: 'import_messages',
  requireFk: true,
  getSourceId: (message) => message.id as string,
  getSourceUrl: () => null,
  // Spec 108 R5 (§7.5): o nome do mestre é só o do rascunho (raw_gm_name, já com a
  // edição do editor). Nunca o admin logado nem o autor da
  // mensagem (author_name): quem publica o anúncio não é o mestre dele.
  getGmName: (payload) => payload.table.raw_gm_name ?? null,
  ValidationError: DraftSyncValidationError,
};

export async function syncImportDraftToTable(
  draftId: string,
  options: SyncDraftOptions = {},
): Promise<SyncResult> {
  return syncDraftToTable(draftId, inboxSyncConfig, options);
}
