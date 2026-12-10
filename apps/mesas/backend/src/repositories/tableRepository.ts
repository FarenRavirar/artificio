import { db } from '../db/index.js';
import { Insertable, Updateable, Transaction } from 'kysely';
import { TablesTable, TableContactsTable, TableSchedulesTable, Database } from '../db/types.js';
import { sql } from 'kysely';
import { hydrateTableSystemFields } from '../services/systemCatalogProvider.js';

/**
 * `slots_filled` é coluna legada (spec 106 T8.2): vagas são `slots_total` e `slots_open`. O
 * `selectAll('t')` a devolveria ao editor e ao painel admin com valor velho que contradiz
 * `slots_open`; sai da leitura até o `DROP COLUMN` (T8.9).
 */
export function withoutLegacySlots<T extends { slots_filled: number }>(table: T): Omit<T, 'slots_filled'> {
  const rest: Omit<T, 'slots_filled'> & { slots_filled?: number } = { ...table };
  delete rest.slots_filled;
  return rest;
}

export class TableRepository {
  // Achado Codex (PR #145): system_id agora referencia o catalogo central
  // (migration_144 dropou a FK local systems); leftJoin('systems' LOCAL)
  // retornava sempre NULL para system_name/system_path em mesas criadas/
  // editadas pelo fluxo novo. Join local removido; hidratacao via
  // hydrateTableSystemFields (catalogo central) depois da query.
  private static baseTableQuery() {
    return db
      .selectFrom('tables as t')
      .leftJoin('scenarios as sc', 'sc.id', 't.scenario_id')
      .leftJoin('communication_platforms as cp', 'cp.id', 't.communication_platform_id')
      .selectAll('t')
      .select([
        sql<string | null>`sc.name`.as('scenario_name'),
        sql<string | null>`sc.slug`.as('scenario_path'),
        sql<string | null>`COALESCE(cp.name, t.communication_platform)`.as('communication_platform'),
      ]);
  }

  /**
   * Busca mesa por ID e GM
   */
  static async findByIdAndGm(tableId: string, gmProfileId: string) {
    const table = await this.baseTableQuery()
      .where('t.id', '=', tableId)
      .where('t.gm_id', '=', gmProfileId)
      .executeTakeFirst();
    if (!table) return table;
    const [hydrated] = await hydrateTableSystemFields([table]);
    return withoutLegacySlots(hydrated);
  }

  /**
   * Busca mesa por ID, sem exigir gm_id — uso admin-only (mesa importada
   * tem gm_id: null e nunca bate com findByIdAndGm). Caller precisa
   * garantir role==='admin' antes de chamar (spec 060).
   */
  static async findById(tableId: string) {
    const table = await this.baseTableQuery()
      .where('t.id', '=', tableId)
      .executeTakeFirst();
    if (!table) return table;
    const [hydrated] = await hydrateTableSystemFields([table]);
    return withoutLegacySlots(hydrated);
  }

  /**
   * Busca contatos da mesa
   */
  static async findContactsByTableId(tableId: string) {
    return await db
      .selectFrom('table_contacts')
      .select(['channel', 'value', 'label', 'discord_server_url', 'sort_order'])
      .where('table_id', '=', tableId)
      .orderBy('sort_order', 'asc')
      .execute();
  }

  /**
   * Busca schedules da mesa
   */
  static async findSchedulesByTableId(tableId: string) {
    return await db
      .selectFrom('table_schedules')
      .selectAll()
      .where('table_id', '=', tableId)
      .orderBy('sort_order', 'asc')
      .execute();
  }

  /**
   * Insere mesa com contatos e schedules em transação. Com `outerTrx`, insere na transação do chamador
   * (quem já segura um lock precisa que a inserção não abra outra conexão e espere por ele).
   */
  static async createTableWithRelations(
    tableData: Insertable<TablesTable>,
    contacts: Array<Omit<Insertable<TableContactsTable>, 'table_id'>>,
    schedules?: Array<Omit<Insertable<TableSchedulesTable>, 'table_id'>>,
    outerTrx?: Transaction<Database>
  ) {
    const run = async (trx: Transaction<Database>) => {
      const [insertedTable] = await trx
        .insertInto('tables')
        .values(tableData)
        .returning([
          'id',
          'slug',
          'title',
          'status',
          'publisher_role',
          'actual_gm_name',
          'is_ddal',
          'is_covil',
          'ddal_code',
          'ddal_name',
          'ddal_tier',
          'created_at',
        ])
        .execute();

      if (contacts && contacts.length > 0) {
        await trx
          .insertInto('table_contacts')
          .values(
            contacts.map((contact, index) => ({
              table_id: insertedTable.id,
              ...contact,
              sort_order: contact.sort_order ?? index,
            }))
          )
          .execute();
      }

      if (schedules && schedules.length > 0) {
        await trx
          .insertInto('table_schedules')
          .values(
            schedules.map((schedule, index) => ({
              table_id: insertedTable.id,
              ...schedule,
              sort_order: schedule.sort_order ?? index,
            }))
          )
          .execute();
      }

      return insertedTable;
    };
    return outerTrx ? await run(outerTrx) : await db.transaction().execute(run);
  }

  /**
   * Atualiza mesa com contatos e schedules
   */
  static async updateTableWithRelations(
    tableId: string,
    gmProfileId: string | null,
    tableData: Updateable<TablesTable>,
    contacts?: Array<Omit<Insertable<TableContactsTable>, 'table_id'>>,
    schedules?: Array<Omit<Insertable<TableSchedulesTable>, 'table_id'>>
  ) {
    return await db.transaction().execute(async (trx) => {
      // gmProfileId null = admin editando mesa órfã (gm_id: null, spec 060) —
      // caller (gmPanel.ts PUT /tables/:id) já validou role==='admin' antes de
      // chegar aqui; sem esse bypass o WHERE gm_id nunca bate em mesa importada.
      let query = trx
        .updateTable('tables')
        .set(tableData)
        .where('id', '=', tableId);
      if (gmProfileId !== null) {
        query = query.where('gm_id', '=', gmProfileId);
      }
      const [updatedTable] = await query
        .returning(['id', 'slug', 'title', 'status', 'updated_at'])
        .execute();

      if (!updatedTable) return null;

      if (contacts !== undefined) {
        await trx.deleteFrom('table_contacts').where('table_id', '=', tableId).execute();
        
        if (contacts.length > 0) {
          await trx
            .insertInto('table_contacts')
            .values(
              contacts.map((contact, index) => ({
                table_id: tableId,
                ...contact,
                sort_order: contact.sort_order ?? index,
              }))
            )
            .execute();
        }
      }

      if (schedules !== undefined) {
        await trx.deleteFrom('table_schedules').where('table_id', '=', tableId).execute();
        
        if (schedules.length > 0) {
          await trx
            .insertInto('table_schedules')
            .values(
              schedules.map((schedule, index) => ({
                table_id: tableId,
                ...schedule,
                sort_order: index,
              }))
            )
            .execute();
        }
      }

      return updatedTable;
    });
  }

  /**
   * Deleta mesa com relações
   */
  static async deleteTableWithRelations(tableId: string) {
    return await db.transaction().execute(async (trx) => {
      await trx.deleteFrom('table_schedules').where('table_id', '=', tableId).execute();
      await trx.deleteFrom('table_contacts').where('table_id', '=', tableId).execute();
      await trx.deleteFrom('tables').where('id', '=', tableId).execute();
    });
  }
}
