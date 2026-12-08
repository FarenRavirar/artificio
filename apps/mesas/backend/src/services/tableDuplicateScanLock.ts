import { sql, type Transaction } from 'kysely';
import type { Database } from '../db/types.js';
import { TABLE_DUPLICATE_SCAN_LOCK_KEY } from './tableDuplicateDetection.js';

// Mesmo advisory lock do scan de duplicatas. Quem lê decisão antes de gravar candidato, ou grava
// decisão, passa por aqui: sem ele, decisão e scan se intercalam (o scan apaga e reinsere candidatos).
// xact: solta sozinho no commit ou rollback da transação do chamador.
export async function lockTableDuplicateScan(trx: Transaction<Database>): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${TABLE_DUPLICATE_SCAN_LOCK_KEY}, 0))`.execute(trx);
}
