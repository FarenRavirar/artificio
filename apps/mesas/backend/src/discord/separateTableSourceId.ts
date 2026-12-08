import crypto from 'node:crypto';

// source_id da mesa nova criada por "Não é duplicata" sobre mesa arquivada da mesma mensagem.
// tables.source_id não é único (migration_01) e a arquivada já guarda o id da mensagem; a nova
// usa um UUID derivado dele (v5-like, determinístico), então não colide e re-sync a encontra.
export function separateTableSourceId(messageId: string): string {
  const bytes = crypto.createHash('sha256').update(`mesas:reimport-separate:${messageId}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
