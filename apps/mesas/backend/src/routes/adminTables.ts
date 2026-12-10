import { Router, Request, Response } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { db } from '../db/index.js';
import { authMiddleware } from '../middleware/auth.js';
import { TableRepository } from '../repositories/tableRepository.js';
import { autoArchiveStaleTables, AUTO_ARCHIVE_AFTER_DAYS } from '../services/tableArchiving.js';
import { logActivity } from '../services/activityLogger.js';
import { triggerMetaScrapeOnPublish } from '../services/metaScrapeClient.js';
import type { TableDuplicateCandidatesTable, TableStatus, TablesTable } from '../db/types.js';
import { sql, type Selectable, type Updateable } from 'kysely';
import { z } from 'zod';
import { DRAFT_QUEUE_STATUSES, scanTableDuplicateCandidates } from '../services/tableDuplicateDetection.js';
import { triggerTableDuplicateScan } from '../services/duplicateScanTrigger.js';
import { syncDiscordDraftToTable, DiscordDraftSyncValidationError } from '../discord/syncDiscordDraftToTable.js';
import { syncImportDraftToTable, DraftSyncValidationError } from '../inbox/syncImportDraftToTable.js';
import { CLAIM_PENDING_KEY, DraftStateError, lockReimportClaim, rejectDraftsWithFeedback } from '../discord/syncHelpers.js';

const router = Router();

function requireAdminRole(req: Request, res: Response): boolean {
  if (req.user?.role === 'admin') return true;
  res.status(403).json({ error: 'Acesso restrito a administradores.' });
  return false;
}

// POST /api/v1/admin/tables/auto-archive — rotina de auto-arquivamento (D-MESAS1).
// PROD-only por decisão de produto (beta/local não auto-arquivam por idade, p/ não
// bagunçar teste/hydrate). Autenticada por SEGREDO de cron (header x-cron-secret =
// env MESAS_CRON_SECRET) — chamada por workflow agendado, sem sessão. Idempotente.
router.post('/tables/auto-archive', async (req: Request, res: Response) => {
  const nodeEnv = (process.env.NODE_ENV || '').toLowerCase();
  const isProd = nodeEnv === 'production' || nodeEnv === 'prod';
  if (!isProd) {
    return res.status(403).json({ error: 'Auto-arquivamento só roda em produção.' });
  }

  const cronSecret = process.env.MESAS_CRON_SECRET;
  if (!cronSecret) {
    return res.status(503).json({ error: 'MESAS_CRON_SECRET não configurado.' });
  }
  // Comparação em tempo constante (anti-timing-attack). timingSafeEqual exige buffers
  // de mesmo tamanho — checa o comprimento antes (diferença de tamanho já invalida).
  const provided = Buffer.from(req.header('x-cron-secret') || '', 'utf8');
  const expected = Buffer.from(cronSecret, 'utf8');
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
    return res.status(401).json({ error: 'Segredo de cron inválido.' });
  }

  try {
    const archived = await autoArchiveStaleTables();
    void logActivity({
      actorId: null,
      actorRole: null,
      action: 'table.archived',
      entityType: 'table',
      entityId: null,
      summary: `Auto-arquivamento: ${archived.length} mesa(s) publicada(s) há mais de ${AUTO_ARCHIVE_AFTER_DAYS} dias arquivada(s).`,
      metadata: { count: archived.length, slugs: archived.map((t) => t.slug), after_days: AUTO_ARCHIVE_AFTER_DAYS },
    });
    return res.json({ data: { count: archived.length, tables: archived } });
  } catch (error: unknown) {
    console.error('[POST /admin/tables/auto-archive]', error);
    return res.status(500).json({ error: 'Erro no auto-arquivamento.' });
  }
});

// POST /api/v1/admin/tables/batch — ações administrativas em lote (T2.5/R15).
// action: 'archive' | 'unarchive' | 'delete'. Idempotente por id.
router.post('/tables/batch', authMiddleware, async (req: Request, res: Response) => {
  const userRole = req.user?.role;
  if (userRole !== 'admin') {
    return res.status(403).json({ error: 'Acesso restrito a administradores.' });
  }

  const rawIds = (req.body?.ids ?? []) as unknown;
  const action = req.body?.action as unknown;
  const ids = Array.isArray(rawIds) ? rawIds.filter((id): id is string => typeof id === 'string') : [];
  const validActions = ['archive', 'unarchive', 'delete'];

  if (ids.length === 0) {
    return res.status(400).json({ error: 'Nenhuma mesa selecionada.' });
  }
  if (typeof action !== 'string' || !validActions.includes(action)) {
    return res.status(400).json({ error: `Ação inválida. Valores: ${validActions.join(', ')}` });
  }

  try {
    if (action === 'delete') {
      let updated = 0;
      for (const id of ids) {
        await TableRepository.deleteTableWithRelations(id);
        updated += 1;
      }
      void logActivity({
        actorId: req.user?.userId ?? null,
        actorRole: userRole ?? null,
        action: 'table.deleted',
        entityType: 'table',
        entityId: null,
        summary: `Exclusão em lote: ${updated} mesa(s).`,
        metadata: { count: updated, ids },
      });
      return res.json({ data: { updated } });
    }

    // Autoria do encerramento (migration_156). Rota exclusiva de admin, então
    // `closed_reason` é sempre 'admin' — diferente de `gmPanel.ts`, onde a
    // mesma ação pode partir do dono da mesa. Desarquivar limpa os dois campos.
    const result = await db
      .updateTable('tables')
      .set(
        action === 'archive'
          ? {
              archived_at: new Date(),
              archived_by: req.user?.userId ?? null,
              closed_reason: 'admin',
            }
          : { archived_at: null, archived_by: null, closed_reason: null },
      )
      .where('id', 'in', ids)
      .returning('id')
      .execute();
    void logActivity({
      actorId: req.user?.userId ?? null,
      actorRole: userRole ?? null,
      action: action === 'archive' ? 'table.archived' : 'table.unarchived',
      entityType: 'table',
      entityId: null,
      summary: `${action === 'archive' ? 'Arquivamento' : 'Desarquivamento'} em lote: ${result.length} mesa(s).`,
      metadata: { count: result.length, ids },
    });
    // Arquivar/desarquivar muda o alvo do scan (mesa arquivada entra como alvo de rascunho).
    await triggerTableDuplicateScan('tables-batch');
    return res.json({ data: { updated: result.length } });
  } catch (error: unknown) {
    console.error('[POST /admin/tables/batch]', error);
    return res.status(500).json({ error: 'Erro na ação em lote de mesas.' });
  }
});

// Spec 077: scanner. Nunca decide, mescla ou apaga mesa sozinho (PATCH só muda o status
// do candidato). Compara mesas com status 'draft', 'active' ou 'full', mais arquivadas
// (arquivada entra como alvo; par arquivada×arquivada não entra) e rascunho×mesa. Ver scanTableDuplicateCandidates.
// Esta lista não filtra por status: mesa 'draft' já aparece aqui depois do scan.
router.post('/tables/duplicates/scan', authMiddleware, async (req: Request, res: Response) => {
  if (!requireAdminRole(req, res)) return;
  try {
    const result = await scanTableDuplicateCandidates();
    return res.json({ data: result });
  } catch (error: unknown) {
    console.error('[POST /admin/tables/duplicates/scan]', error);
    return res.status(500).json({ error: 'Erro ao verificar mesas duplicadas.' });
  }
});

// table_status / candidate_table_status: o painel não linka mesa 'draft' (não tem página pública) e mostra o selo.
router.get('/tables/duplicates', authMiddleware, async (req: Request, res: Response) => {
  if (!requireAdminRole(req, res)) return;
  try {
    const rows = await db
      .selectFrom('table_duplicate_candidates as candidate')
      .innerJoin('tables as active_table', 'active_table.id', 'candidate.table_id')
      .leftJoin('tables as other_table', 'other_table.id', 'candidate.candidate_table_id')
      .leftJoin('discord_parse_cases as parse_case', 'parse_case.id', 'candidate.candidate_parse_case_id')
      .leftJoin('discord_import_table_drafts as draft', 'draft.id', 'parse_case.draft_id')
      // Pendente de rascunho que saiu da fila (rejeitado, sincronizado) não aparece: mesma regra do scan.
      // Decisão já tomada fica como histórico.
      .where((eb) => eb.or([
        eb('candidate.status', '<>', 'candidate'),
        eb('candidate.candidate_parse_case_id', 'is', null),
        eb('draft.status', 'in', DRAFT_QUEUE_STATUSES),
      ]))
      .select([
        'candidate.id', 'candidate.score', 'candidate.signals_json', 'candidate.status',
        'candidate.reviewed_by', 'candidate.reviewed_at', 'candidate.created_at',
        'active_table.id as table_id', 'active_table.slug as table_slug', 'active_table.title as table_title', 'active_table.archived_at as table_archived_at', 'active_table.status as table_status',
        'other_table.id as candidate_table_id', 'other_table.slug as candidate_table_slug', 'other_table.title as candidate_table_title', 'other_table.archived_at as candidate_table_archived_at', 'other_table.status as candidate_table_status',
        'parse_case.id as candidate_parse_case_id', 'draft.id as candidate_draft_id',
        'draft.normalized_payload as candidate_draft_payload', 'draft.parsed_payload as candidate_draft_parsed_payload',
      ])
      .orderBy('candidate.status', 'asc')
      .orderBy('candidate.score', 'desc')
      .execute();

    return res.json({ data: rows.map((row) => ({ ...row, score: Number(row.score) })) });
  } catch (error: unknown) {
    console.error('[GET /admin/tables/duplicates]', error);
    return res.status(500).json({ error: 'Erro ao listar mesas duplicadas.' });
  }
});

// expected_kind: o tipo que o admin viu ao decidir ("reimport_archived", ou null para candidato genérico).
// Ausente = não confere. Diferente do kind atual = 409, e o claim também não grava nada.
const duplicateDecisionSchema = z.object({
  status: z.enum(['confirmed_duplicate', 'rejected_duplicate', 'update_existing']),
  expected_kind: z.enum(['reimport_archived']).nullable().optional(),
});

type DuplicateCandidate = Selectable<TableDuplicateCandidatesTable>;
type DuplicateDecision = z.infer<typeof duplicateDecisionSchema>['status'];

// Kind atual do candidato, no mesmo formato do expected_kind: 'reimport_archived' ou null (genérico).
function currentCandidateKind(candidate: DuplicateCandidate): 'reimport_archived' | null {
  const signals = candidate.signals_json as Record<string, unknown> | null;
  return signals?.kind === 'reimport_archived' ? 'reimport_archived' : null;
}

// Reimportação de mensagem já arquivada (kind marcado pelo sync): a decisão tem efeito real.
// Demais candidatos: só status. "Confirmar duplicata" neles NÃO descarta o rascunho (decisão do mantenedor,
// 2026-12-08, depois do smoke no beta: manter como está; o descarte é manual).
function isReimportArchivedCandidate(candidate: DuplicateCandidate): boolean {
  return currentCandidateKind(candidate) === 'reimport_archived';
}

// Kind bruto (string ou null) para o filtro SQL do claim: o UPDATE só casa se o kind ainda é o lido.
function rawCandidateKind(candidate: DuplicateCandidate): string | null {
  const kind = (candidate.signals_json as Record<string, unknown> | null)?.kind;
  return typeof kind === 'string' ? kind : null;
}

async function isParseCaseDraftInQueue(parseCaseId: string): Promise<boolean> {
  const row = await db
    .selectFrom('discord_parse_cases as pc')
    .innerJoin('discord_import_table_drafts as draft', 'draft.id', 'pc.draft_id')
    .select('pc.id')
    .where('pc.id', '=', parseCaseId)
    .where('draft.status', 'in', DRAFT_QUEUE_STATUSES)
    .executeTakeFirst();
  return row !== undefined;
}

// Achado bot review PR #159: filtrar por status='candidate' na própria
// transação evita decisão concorrente duplicada (TOCTOU entre o SELECT
// acima e este UPDATE); 409 sinaliza "já resolvido" sem criar feedback.
// Reivindica antes de qualquer efeito: quem perde a corrida recebe 409 com nada aplicado.
// Feedback entra na mesma transação, para a reversão conseguir apagá-lo pelo id devolvido.
// Reimportação: um só caso de parse decide por (rascunho, mesa arquivada). O lock dura até o commit desta
// transação; a checagem de irmãos já decididos vem depois dele, então quem espera vê a decisão do outro.
// Devolve 'sibling_decided' quando outro caso do mesmo rascunho já decidiu esta mesa arquivada.
function claimCandidateDecision(
  candidate: DuplicateCandidate,
  decision: DuplicateDecision,
  adminUserId: string | null,
): Promise<{ row: DuplicateCandidate; feedbackId: string | null } | null | 'sibling_decided'> {
  return db.transaction().execute(async (trx): Promise<{ row: DuplicateCandidate; feedbackId: string | null } | null | 'sibling_decided'> => {
    const reimport = candidate.candidate_parse_case_id !== null && isReimportArchivedCandidate(candidate);
    if (candidate.candidate_parse_case_id && reimport) {
      const pair = await trx
        .selectFrom('discord_parse_cases')
        .select('draft_id')
        .where('id', '=', candidate.candidate_parse_case_id)
        .executeTakeFirst();
      if (pair?.draft_id) {
        await lockReimportClaim(trx, pair.draft_id, candidate.table_id);
        // Só decisão humana conta (reviewed_at): irmão fechado automaticamente não bloqueia a decisão deste caso.
        const decidedSibling = await trx
          .selectFrom('table_duplicate_candidates as sibling')
          .innerJoin('discord_parse_cases as sibling_case', 'sibling_case.id', 'sibling.candidate_parse_case_id')
          .select('sibling.id')
          .where('sibling_case.draft_id', '=', pair.draft_id)
          .where('sibling.table_id', '=', candidate.table_id)
          .where('sibling.id', '<>', candidate.id)
          .where('sibling.status', '<>', 'candidate')
          .where('sibling.reviewed_at', 'is not', null)
          .where(sql<boolean>`sibling.signals_json ->> 'kind' = 'reimport_archived'`)
          .executeTakeFirst();
        if (decidedSibling) return 'sibling_decided';
      }
    }

    // Filtra também pelo kind lido: se o candidato mudou de tipo desde a leitura, o UPDATE não casa (409).
    // Decisão "Atualizar existente" grava a marca de claim em andamento; quem a remove é a escrita na mesa.
    const pendingClaim = reimport && decision === 'update_existing';
    const row = await trx
      .updateTable('table_duplicate_candidates')
      .set({
        status: decision,
        reviewed_by: adminUserId,
        reviewed_at: new Date(),
        updated_at: new Date(),
        ...(pendingClaim ? { signals_json: sql`signals_json || ${JSON.stringify({ [CLAIM_PENDING_KEY]: true })}::jsonb` } : {}),
      })
      .where('id', '=', candidate.id)
      .where('status', '=', 'candidate')
      .where(sql<boolean>`signals_json ->> 'kind' IS NOT DISTINCT FROM ${rawCandidateKind(candidate)}`)
      .returningAll()
      .executeTakeFirst();
    if (!row) return null;

    let feedbackId: string | null = null;
    if (candidate.candidate_parse_case_id) {
      const feedback = await trx
        .insertInto('discord_parse_feedback')
        .values({
          parse_case_id: candidate.candidate_parse_case_id,
          draft_id: null,
          feedback_type: decision === 'rejected_duplicate' ? 'not_duplicate' : 'duplicate',
          field: null,
          before_value: { table_id: candidate.table_id, previous_status: candidate.status },
          after_value: { table_id: candidate.table_id, status: decision },
          reason: null,
          scope_json: { table_duplicate_candidate_id: candidate.id },
          admin_user_id: adminUserId,
        })
        .returning('id')
        .executeTakeFirst();
      feedbackId = feedback?.id ?? null;
    }
    return { row, feedbackId };
  });
}

// Desfaz a reivindicação quando um efeito falha: candidato volta a 'candidate' e o feedback sai.
// Não é uma transação única porque o sync faz upload no Cloudinary e abre transações próprias.
// Só solta se ainda há o que desfazer: claim pendente (a escrita na mesa remove a marca ao commitar) e rascunho
// não sincronizado (decisão "Não é duplicata" e "Confirmar" não usam a marca; depois do sync o rascunho já é
// synced e a decisão vale). Mesmo lock da escrita, então os dois não se intercalam. O feedback sai só se reverteu.
export async function releaseCandidateDecision(candidate: DuplicateCandidate, decision: DuplicateDecision, feedbackId: string | null): Promise<boolean> {
  const pendingClaim = decision === 'update_existing' && isReimportArchivedCandidate(candidate);
  const reverted = await db.transaction().execute(async (trx) => {
    if (pendingClaim) {
      const pair = await trx.selectFrom('discord_parse_cases').select('draft_id').where('id', '=', candidate.candidate_parse_case_id as string).executeTakeFirst();
      if (pair?.draft_id) await lockReimportClaim(trx, pair.draft_id, candidate.table_id);
    }
    const results = await trx
      .updateTable('table_duplicate_candidates')
      .set({
        status: 'candidate',
        reviewed_by: candidate.reviewed_by,
        reviewed_at: candidate.reviewed_at,
        updated_at: new Date(),
        ...(pendingClaim ? { signals_json: sql`signals_json - ${CLAIM_PENDING_KEY}` } : {}),
      })
      .where('id', '=', candidate.id)
      .where('status', '=', decision)
      .where(sql<boolean>`(NOT ${pendingClaim} OR (signals_json ->> ${CLAIM_PENDING_KEY}) = 'true')`)
      .where(sql<boolean>`(NOT EXISTS (
        SELECT 1 FROM discord_parse_cases pc JOIN discord_import_table_drafts d ON d.id = pc.draft_id
         WHERE pc.id = table_duplicate_candidates.candidate_parse_case_id AND d.status = 'synced'))`)
      .execute();
    return results.some((r) => Number(r.numUpdatedRows) > 0);
  });
  if (reverted && feedbackId) await db.deleteFrom('discord_parse_feedback').where('id', '=', feedbackId).execute();
  return reverted;
}

// Efeito real da reimportação: "Confirmar duplicata" descarta o rascunho pelo fluxo de rejeição
// compartilhado; "Atualizar existente" aplica o conteúdo na mesa arquivada (sem desarquivar);
// "Não é duplicata" publica o rascunho como mesa nova separada (sync sem acceptArchivedUpdate, que
// lê a decisão 'rejected_duplicate' já gravada e cria a mesa nova; a arquivada não muda).
// Devolve o id do rascunho decidido (a rota usa para rejeitar os irmãos depois do sucesso).
async function applyReimportDecision(
  parseCaseId: string,
  decision: DuplicateDecision,
  adminUserId: string | null,
  adminDisplayName: string | undefined,
  archivedTableId: string,
): Promise<string> {
  const target = await db
    .selectFrom('discord_parse_cases as pc')
    .innerJoin('discord_import_table_drafts as draft', 'draft.id', 'pc.draft_id')
    .select(['draft.id as draft_id', 'draft.discord_message_id'])
    .where('pc.id', '=', parseCaseId)
    .executeTakeFirst();
  if (!target) throw new DraftStateError('Rascunho desta decisão não existe mais.');

  // A decisão vai explícita ao sync (modo e caso decidido): um sync posterior não relê estado para decidir de novo.
  // "Atualizar existente" leva também a mesa que o admin viu: o sync recusa se o alvo achado for outra.
  if (decision === 'confirmed_duplicate') {
    await rejectDraftsWithFeedback([target.draft_id], adminUserId, 'duplicate_decision');
  } else if (decision === 'update_existing') {
    const options = { acceptArchivedUpdate: true, reimportDecision: { mode: 'update' as const, parseCaseId, tableId: archivedTableId } };
    if (target.discord_message_id) await syncDiscordDraftToTable(target.draft_id, options);
    else await syncImportDraftToTable(target.draft_id, adminDisplayName, options);
  } else {
    const options = { reimportDecision: { mode: 'separate' as const, parseCaseId } };
    if (target.discord_message_id) await syncDiscordDraftToTable(target.draft_id, options);
    else await syncImportDraftToTable(target.draft_id, adminDisplayName, options);
  }
  return target.draft_id;
}

// Depois do efeito com sucesso, os outros casos do mesmo rascunho que ainda estavam pendentes para esta mesa
// arquivada saem da fila como rejeitados: a decisão já foi tomada no rascunho, e a fila não pode oferecer outra.
async function rejectSiblingReimportCandidates(archivedTableId: string, draftId: string, decidedId: string): Promise<void> {
  await db
    .updateTable('table_duplicate_candidates')
    .set({ status: 'rejected_duplicate', updated_at: new Date() })
    .where('id', '<>', decidedId)
    .where('table_id', '=', archivedTableId)
    .where('status', '=', 'candidate')
    .where(sql<boolean>`signals_json ->> 'kind' = 'reimport_archived'`)
    .where('candidate_parse_case_id', 'in', db.selectFrom('discord_parse_cases').select('id').where('draft_id', '=', draftId))
    .execute();
}

function isDecisionValidationError(error: unknown): error is Error {
  return error instanceof DraftStateError || error instanceof DiscordDraftSyncValidationError || error instanceof DraftSyncValidationError;
}

// Pré-checagens antes do claim: kind que o admin viu ainda vale, e rascunho ainda está na fila.
// Devolve a resposta de erro, ou null quando a decisão pode seguir.
async function precheckCandidate(
  existing: DuplicateCandidate,
  expectedKind: 'reimport_archived' | null | undefined,
): Promise<{ status: number; error: string } | null> {
  // O admin decidiu sobre outro tipo de candidato (o sync pode ter trocado o kind): não aplica nada.
  if (expectedKind !== undefined && expectedKind !== currentCandidateKind(existing)) {
    return { status: 409, error: 'O tipo deste candidato mudou desde que foi aberto. Atualize a lista.' };
  }
  // Rascunho que saiu da fila: a lista já não mostra o candidato; decidir daria 422 no efeito.
  if (existing.status === 'candidate' && existing.candidate_parse_case_id && !(await isParseCaseDraftInQueue(existing.candidate_parse_case_id))) {
    return { status: 409, error: 'Rascunho desta duplicata já saiu da fila.' };
  }
  return null;
}

// Efeito da decisão sobre o rascunho (só reimportação de mesa arquivada). Se o efeito falha, libera o claim e
// devolve a mensagem de validação (422); outras falhas propagam (500). Devolve null quando o efeito foi aplicado.
async function applyCandidateEffect(
  existing: DuplicateCandidate,
  decision: DuplicateDecision,
  feedbackId: string | null,
  adminUserId: string | null,
  adminName: string | undefined,
): Promise<string | null> {
  const parseCaseId = existing.candidate_parse_case_id;
  if (!parseCaseId || !isReimportArchivedCandidate(existing)) return null;
  let draftId: string;
  try {
    draftId = await applyReimportDecision(parseCaseId, decision, adminUserId, adminName, existing.table_id);
  } catch (error: unknown) {
    await releaseCandidateDecision(existing, decision, feedbackId);
    if (isDecisionValidationError(error)) return error.message;
    throw error;
  }
  await rejectSiblingReimportCandidates(existing.table_id, draftId, existing.id);
  return null;
}

router.patch('/table-duplicate-candidates/:id', authMiddleware, async (req: Request, res: Response) => {
  if (!requireAdminRole(req, res)) return;
  const parsed = duplicateDecisionSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Payload inválido.' });

  try {
    const existing = await db
      .selectFrom('table_duplicate_candidates')
      .selectAll()
      .where('id', '=', req.params.id)
      .executeTakeFirst();
    if (!existing) return res.status(404).json({ error: 'Candidato de duplicata não encontrado.' });
    const precheck = await precheckCandidate(existing, parsed.data.expected_kind);
    if (precheck) return res.status(precheck.status).json({ error: precheck.error });

    const decision = parsed.data.status;
    const adminUserId = req.user?.userId ?? null;
    const claim = await claimCandidateDecision(existing, decision, adminUserId);
    if (claim === 'sibling_decided') {
      return res.status(409).json({ error: 'Este rascunho já tem uma decisão para esta mesa arquivada. Atualize a lista.' });
    }
    if (!claim) return res.status(409).json({ error: 'Candidato já foi resolvido.' });

    const effectError = await applyCandidateEffect(existing, decision, claim.feedbackId, adminUserId, req.user?.name);
    if (effectError) return res.status(422).json({ error: effectError });

    await triggerTableDuplicateScan('table-duplicate-decision');
    return res.json({ data: { ...claim.row, score: Number(claim.row.score) } });
  } catch (error: unknown) {
    console.error('[PATCH /admin/table-duplicate-candidates/:id]', error);
    return res.status(500).json({ error: 'Erro ao resolver candidato de duplicata.' });
  }
});

const VALID_STATUSES: TableStatus[] = ['active', 'full', 'cancelled', 'ended'];

/**
 * Traduz o corpo do PUT administrativo em `updateData`, ou na mensagem de 400.
 *
 * Função pura, extraída do handler (Sonar: complexidade cognitiva 17 > 15). O
 * handler ficou com o fluxo — autorizar, montar, gravar, responder — e a
 * validação virou algo que se testa sem HTTP.
 *
 * Achado real (review PR #289, inline): `Boolean(valor)` transforma QUALQUER
 * string não-vazia em `true` — `"false"` inclusive. Um cliente fora do painel
 * (curl, script de automação, form que serializa booleano como texto) pedindo
 * para DESMARCAR acabava marcando, silenciosamente e sem erro. O `is_covil`
 * tinha o mesmo defeito, anterior a esta spec: a causa é a coerção, não o campo,
 * então os dois passam pelo mesmo guard.
 *
 * T7.2c (spec 096): `featured` tinha leitor, filtro (`tables.ts:204`), peso na
 * ordenação do catálogo (`tables.ts:256`), ordenação no perfil do mestre
 * (`gm.ts:266`) e selo no CSS — e NENHUM escritor. Capacidade completa sem ponto
 * de entrada: nenhuma mesa podia ser destacada.
 */
export function parseAdminTableUpdate(body: {
  status?: unknown;
  is_covil?: unknown;
  featured?: unknown;
}): { updateData: Updateable<TablesTable> } | { error: string } {
  const updateData: Updateable<TablesTable> = {};

  if (body.status !== undefined) {
    if (typeof body.status !== 'string' || !VALID_STATUSES.includes(body.status as TableStatus)) {
      return { error: `Status inválido. Valores: ${VALID_STATUSES.join(', ')}` };
    }
    updateData.status = body.status as TableStatus;
  }

  for (const field of ['is_covil', 'featured'] as const) {
    const value = body[field];
    if (value === undefined) continue;
    if (typeof value !== 'boolean') {
      return { error: `${field} deve ser booleano (true ou false).` };
    }
    updateData[field] = value;
  }

  if (Object.keys(updateData).length === 0) {
    return { error: 'Nenhum dado para atualizar.' };
  }

  return { updateData };
}

// PUT /api/v1/admin/tables/:id — Ações administrativas (status, covil, etc.)
router.put('/tables/:id', authMiddleware, async (req: Request, res: Response) => {
  const userRole = req.user?.role;
  const { id } = req.params;
  const { status, is_covil, featured } = req.body as {
    status?: unknown;
    is_covil?: unknown;
    featured?: unknown;
  };

  if (userRole !== 'admin') {
    return res.status(403).json({ error: 'Acesso restrito a administradores.' });
  }

  try {
    const parsed = parseAdminTableUpdate({ status, is_covil, featured });
    if ('error' in parsed) {
      return res.status(400).json({ error: parsed.error });
    }
    const updateData = parsed.updateData;

    // 1a publicacao via ativacao admin grava published_at (mesma ancora do fluxo GM,
    // gmPanel). Sem isso, ativar um rascunho/importado antigo deixaria o auto-arquivamento
    // (D-MESAS1) arquivá-lo de imediato por created_at em vez de 30 dias após publicar.
    let previousStatus: string | null = null;
    if (updateData.status === 'active') {
      const current = await db
        .selectFrom('tables')
        .select(['published_at', 'status'])
        .where('id', '=', id)
        .executeTakeFirst();
      previousStatus = current?.status ?? null;
      if (current && !current.published_at) {
        updateData.published_at = new Date();
      }
    }

    const [result] = await db
      .updateTable('tables')
      .set(updateData)
      .where('id', '=', id)
      .returning(['id', 'slug', 'title', 'status', 'is_covil', 'featured'])
      .execute();

    // Achado Codex (PR #157): PUT /admin/tables/:id (acoes administrativas de
    // status) tambem publica mesa e nao disparava o scrape automatico de OG.
    if (result && updateData.status) {
      triggerMetaScrapeOnPublish(result.slug, result.status, previousStatus);
    }

    return res.json({ data: result });
  } catch (error: unknown) {
    console.error('[PUT /admin/tables/:id]', error);
    return res.status(500).json({ error: 'Erro ao atualizar mesa.' });
  }
});

// GET /api/v1/admin/tables — Lista mesas de qualquer status (spec 060).
// Sem isto, mesa importada via Discord sync (gm_id: null, status: 'draft')
// fica invisível: GET /api/v1/tables filtra active-only, GET /gm/tables
// filtra por gm_id do usuário logado — nenhum dos dois serve mesa órfã.
router.get('/tables', authMiddleware, async (req: Request, res: Response) => {
  const userRole = req.user?.role;
  const { status } = req.query;

  if (userRole !== 'admin') {
    return res.status(403).json({ error: 'Acesso restrito a administradores.' });
  }

  try {
    let query = db
      .selectFrom('tables')
      .select(['id', 'slug', 'title', 'status', 'gm_id', 'origin', 'created_at', 'is_covil', 'featured'])
      .orderBy('created_at', 'desc');

    if (typeof status === 'string' && status) {
      query = query.where('status', '=', status as TableStatus);
    }

    const tables = await query.execute();
    return res.json({ data: tables });
  } catch (error: unknown) {
    console.error('[GET /admin/tables]', error);
    return res.status(500).json({ error: 'Erro ao buscar mesas.' });
  }
});

// GET /api/v1/admin/tables/:id — Detalhe de mesa sem exigir gm_id (spec 060).
router.get('/tables/:id', authMiddleware, async (req: Request, res: Response) => {
  const userRole = req.user?.role;
  const { id } = req.params;

  if (userRole !== 'admin') {
    return res.status(403).json({ error: 'Acesso restrito a administradores.' });
  }

  try {
    const table = await TableRepository.findById(id);
    if (!table) {
      return res.status(404).json({ error: 'Mesa não encontrada.' });
    }

    const contacts = await TableRepository.findContactsByTableId(id);
    const schedules = await TableRepository.findSchedulesByTableId(id);

    return res.json({ data: { ...table, contacts, schedules } });
  } catch (error: unknown) {
    console.error('[GET /admin/tables/:id]', error);
    return res.status(500).json({ error: 'Erro ao buscar mesa.' });
  }
});

// DELETE /api/v1/admin/tables/:id — Exclusão administrativa de mesa
router.delete('/tables/:id', authMiddleware, async (req: Request, res: Response) => {
  const userRole = req.user?.role;
  const { id } = req.params;

  if (userRole !== 'admin') {
    return res.status(403).json({ error: 'Acesso restrito a administradores.' });
  }

  try {
    const existingTable = await db
      .selectFrom('tables')
      .select(['id', 'title'])
      .where('id', '=', id)
      .executeTakeFirst();

    if (!existingTable) {
      return res.status(404).json({ error: 'Mesa não encontrada.' });
    }

    await TableRepository.deleteTableWithRelations(id);

    return res.json({ data: { message: `Mesa administrativa "${existingTable.title}" excluída.` } });
  } catch (error: unknown) {
    console.error('[DELETE /admin/tables/:id]', error);
    return res.status(500).json({ error: 'Erro ao excluir mesa.' });
  }
});

export default router;
