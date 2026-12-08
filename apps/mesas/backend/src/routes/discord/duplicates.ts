import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { sql, type ExpressionBuilder, type Kysely, type Transaction } from 'kysely';
import { db } from '../../db/index.js';
import type { Database, DiscordDuplicateCandidateStatus } from '../../db/types.js';
import { requireAdmin } from '../../middleware/auth.js';
import { parseFeedbackContractSchema } from '../../discord/parseLearning.js';
import { lockTableDuplicateScan } from '../../services/tableDuplicateScanLock.js';
import { DRAFT_QUEUE_STATUSES } from '../../services/tableDuplicateDetection.js';

const router = Router();

// Fase 5 (spec 058) — decisão humana sobre candidatos de duplicata em shadow.
// Estado derivado (não persistido): 'exact' | 'probable' vem do score/signals do
// candidato; estado de decisão humana ('confirmed_duplicate'/'rejected_duplicate'/
// 'update_existing') é o que fica em discord_duplicate_candidates.status.
type DuplicateMatchKind = 'exact' | 'probable';

function classifyMatchKind(score: number, signals: unknown): DuplicateMatchKind {
  const raw = signals && typeof signals === 'object' ? (signals as Record<string, unknown>) : {};
  const rawHashExact = raw.raw_hash_exact === true;
  const normalizedHashExact = raw.normalized_hash_exact === true;
  return score >= 0.9 || rawHashExact || normalizedHashExact ? 'exact' : 'probable';
}

type DuplicateCandidateViewRow = {
  id: string;
  score: number | string;
  signals_json: unknown;
  status: DiscordDuplicateCandidateStatus;
  reviewed_by: string | null;
  reviewed_at: Date | string | null;
  created_at: Date | string;
  candidate_case_id: string;
  candidate_draft_id: string | null;
  candidate_normalized_text: string | null;
  candidate_final_action: string | null;
  candidate_draft_status: string | null;
  candidate_draft_data: unknown;
};

function mapDuplicateCandidate(row: DuplicateCandidateViewRow) {
  return {
    id: row.id,
    score: Number(row.score),
    match_kind: classifyMatchKind(Number(row.score), row.signals_json),
    signals: row.signals_json,
    status: row.status,
    reviewed_by: row.reviewed_by,
    reviewed_at: row.reviewed_at,
    created_at: row.created_at,
    candidate_case_id: row.candidate_case_id,
    candidate_draft_id: row.candidate_draft_id,
    candidate_normalized_text: row.candidate_normalized_text ?? '',
    candidate_final_action: row.candidate_final_action ?? 'unknown',
    candidate_draft_status: row.candidate_draft_status,
    candidate_draft_data: row.candidate_draft_data,
  };
}

function selectDuplicateCandidateView(conn: Kysely<Database> | Transaction<Database> = db) {
  return conn
    .selectFrom('discord_duplicate_candidates as dc')
    .innerJoin('discord_parse_cases as candidate', 'candidate.id', 'dc.candidate_case_id')
    .leftJoin('discord_import_table_drafts as candidate_draft', 'candidate_draft.id', 'candidate.draft_id')
    .select([
      'dc.id',
      'dc.score',
      'dc.signals_json',
      'dc.status',
      'dc.reviewed_by',
      'dc.reviewed_at',
      'dc.created_at',
      'candidate.id as candidate_case_id',
      'candidate.draft_id as candidate_draft_id',
      'candidate.normalized_text as candidate_normalized_text',
      'candidate.final_action as candidate_final_action',
      'candidate_draft.status as candidate_draft_status',
      'candidate_draft.normalized_payload as candidate_draft_data',
    ]);
}

// Filtro único de pendente, usado pela contagem e pela lista (mesmos aliases: parse_draft e
// candidate_draft). Rascunho que saiu da fila (dos dois lados do par) tira o par das duas; candidato
// sem rascunho e par cujo outro lado segue na fila continuam.
const PENDING_PAIR_IN_QUEUE = sql<boolean>`(parse_draft.status in (${sql.join(DRAFT_QUEUE_STATUSES)})
  and (candidate_draft.id is null or candidate_draft.status in (${sql.join(DRAFT_QUEUE_STATUSES)})))`;

// ─── GET /drafts/duplicate-counts ──────────────────────────────────────────────
// Badge da lista de rascunhos: pares pendentes por rascunho, contados pelo mesmo parse_case
// mais recente que GET /drafts/:id/duplicates usa (senão o badge diverge da aba). COUNT
// DISTINCT do outro rascunho: o mesmo par ligado por dois parse_cases conta uma vez.
// Registrada no router de /drafts ANTES do draftsRouter (GET /:id), que engoliria o path.
router.get('/duplicate-counts', requireAdmin, async (_req: Request, res: Response) => {
  try {
    const rows = await db
      .selectFrom('discord_duplicate_candidates as dc')
      .innerJoin('discord_parse_cases as parse_case', 'parse_case.id', 'dc.parse_case_id')
      .innerJoin('discord_parse_cases as candidate_case', 'candidate_case.id', 'dc.candidate_case_id')
      .innerJoin('discord_import_table_drafts as parse_draft', 'parse_draft.id', 'parse_case.draft_id')
      .leftJoin('discord_import_table_drafts as candidate_draft', 'candidate_draft.id', 'candidate_case.draft_id')
      .select(['parse_case.draft_id'])
      .select(sql<string>`count(distinct coalesce(candidate_case.draft_id::text, candidate_case.id::text))`.as('count'))
      .where('dc.status', '=', 'candidate')
      .where('parse_case.draft_id', 'is not', null)
      .where(PENDING_PAIR_IN_QUEUE)
      .where('parse_case.id', '=', (eb) => eb
        .selectFrom('discord_parse_cases as latest')
        .select('latest.id')
        .whereRef('latest.draft_id', '=', 'parse_case.draft_id')
        .orderBy('latest.created_at', 'desc')
        .limit(1))
      .groupBy('parse_case.draft_id')
      .execute();
    return res.json({ data: rows.map((row) => ({ draft_id: row.draft_id, count: Number(row.count) })) });
  } catch (error: unknown) {
    console.error('[GET /admin/discord/drafts/duplicate-counts]', error);
    return res.status(500).json({ error: 'Erro ao contar duplicatas de rascunho.' });
  }
});

// ─── GET /drafts/:id/duplicates ────────────────────────────────────────────────
// Candidatos de duplicata para o parse_case mais recente vinculado ao draft.

router.get('/:id/duplicates', requireAdmin, async (req: Request, res: Response) => {
  try {
    const parseCase = await db
      .selectFrom('discord_parse_cases')
      .select(['id'])
      .where('draft_id', '=', req.params.id)
      .orderBy('created_at', 'desc')
      .limit(1)
      .executeTakeFirst();
    if (!parseCase) return res.json({ data: [] });

    // Pendente segue o mesmo filtro de fila da contagem; decidido (status <> 'candidate') continua listado.
    const candidates = await selectDuplicateCandidateView()
      .innerJoin('discord_parse_cases as parse_case', 'parse_case.id', 'dc.parse_case_id')
      .innerJoin('discord_import_table_drafts as parse_draft', 'parse_draft.id', 'parse_case.draft_id')
      .where('dc.parse_case_id', '=', parseCase.id)
      .where(sql<boolean>`(dc.status <> 'candidate' or ${PENDING_PAIR_IN_QUEUE})`)
      .orderBy('dc.score', 'desc')
      .execute();

    const data = candidates.map(mapDuplicateCandidate);

    return res.json({ data });
  } catch (error: unknown) {
    console.error('[GET /admin/discord/drafts/:id/duplicates]', error);
    return res.status(500).json({ error: 'Erro ao buscar candidatos de duplicata.' });
  }
});

// ─── PATCH /duplicate-candidates/:id ───────────────────────────────────────────
// Decisão humana: confirma duplicata, rejeita ou marca para atualizar existente.
// Nunca some com o rascunho sozinho — quem decide o destino do draft é o admin
// via rota própria de status; aqui só resolve o candidato e alimenta aprendizado.

const resolveDecisionSchema = z.object({
  status: z.enum(['confirmed_duplicate', 'rejected_duplicate', 'update_existing'] satisfies DiscordDuplicateCandidateStatus[]),
});

const duplicatesRouter = Router();

duplicatesRouter.patch('/:id', requireAdmin, async (req: Request, res: Response) => {
  try {
    const parsed = resolveDecisionSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Payload inválido.' });

    const candidate = await db
      .selectFrom('discord_duplicate_candidates')
      .selectAll()
      .where('id', '=', req.params.id)
      .executeTakeFirst();
    if (!candidate) return res.status(404).json({ error: 'Candidato de duplicata não encontrado.' });

    const reviewedBy = req.user?.userId ?? null;
    const outcome = await db.transaction().execute(async (trx) => {
      // Mesmo lock do scan: a linha lida abaixo não muda até o commit.
      await lockTableDuplicateScan(trx);
      // Sem linha = o scan apagou/reinsere candidatos a cada gatilho, ou já foi decidido: 409, nada muda.
      const locked = await trx
        .selectFrom('discord_duplicate_candidates')
        .select((eb) => [
          'id', 'parse_case_id', 'candidate_case_id', 'status',
          // Rascunho de cada lado (null se o case não tiver draft): decide o escopo do update abaixo.
          eb.selectFrom('discord_parse_cases as pa').select('pa.draft_id')
            .whereRef('pa.id', '=', 'discord_duplicate_candidates.parse_case_id').as('parse_draft_id'),
          eb.selectFrom('discord_parse_cases as pb').select('pb.draft_id')
            .whereRef('pb.id', '=', 'discord_duplicate_candidates.candidate_case_id').as('candidate_draft_id'),
        ])
        .where('id', '=', candidate.id)
        .where('status', '=', 'candidate')
        .forUpdate()
        .executeTakeFirst();
      if (!locked) return 'stale' as const;

      // Os dois sentidos (A-B e B-A) recebem a mesma decisão; senão o scan reinsere o sentido oposto.
      // Com draft nos dois lados, a decisão vale para todos os pares de cases desses dois rascunhos
      // (inclusive cases históricos de reparse), não só o case mostrado; sem draft, só o par exato.
      // 0 linhas = o scan apagou/reinsere candidatos a cada gatilho: o id sumiu entre leitura e update.
      const sameDraftPair = (eb: ExpressionBuilder<Database, 'discord_duplicate_candidates'>, from: string, to: string) =>
        eb.and([
          eb('parse_case_id', 'in', eb.selectFrom('discord_parse_cases').select('id').where('draft_id', '=', from)),
          eb('candidate_case_id', 'in', eb.selectFrom('discord_parse_cases').select('id').where('draft_id', '=', to)),
        ]);
      const updated = await trx
        .updateTable('discord_duplicate_candidates')
        .set({
          status: parsed.data.status,
          reviewed_by: reviewedBy,
          reviewed_at: new Date(),
          updated_at: new Date(),
        })
        .where((eb) => eb.or([
          eb('id', '=', locked.id),
          eb.and([
            eb('parse_case_id', '=', locked.candidate_case_id),
            eb('candidate_case_id', '=', locked.parse_case_id),
          ]),
          ...(locked.parse_draft_id && locked.candidate_draft_id
            ? [
                sameDraftPair(eb, locked.parse_draft_id, locked.candidate_draft_id),
                sameDraftPair(eb, locked.candidate_draft_id, locked.parse_draft_id),
              ]
            : []),
        ]))
        .where('status', '=', 'candidate')
        .executeTakeFirst();
      if (Number(updated.numUpdatedRows) === 0) return 'stale' as const;

      const feedback = parseFeedbackContractSchema.parse({
        parse_case_id: locked.parse_case_id,
        draft_id: null,
        feedback_type: parsed.data.status === 'rejected_duplicate' ? 'not_duplicate' : 'duplicate',
        field: null,
        before_value: { candidate_case_id: locked.candidate_case_id, previous_status: locked.status },
        after_value: { candidate_case_id: locked.candidate_case_id, status: parsed.data.status },
        reason: null,
        scope_json: { duplicate_candidate_id: candidate.id },
        admin_user_id: reviewedBy,
      });

      await trx
        .insertInto('discord_parse_feedback')
        .values(feedback)
        .execute();
      return 'ok' as const;
    });
    if (outcome === 'stale') {
      return res.status(409).json({ error: 'Candidato mudou (scan de duplicatas rodou). Recarregue a lista.' });
    }

    const updated = await selectDuplicateCandidateView()
      .where('dc.id', '=', candidate.id)
      .executeTakeFirst();
    if (!updated) return res.status(404).json({ error: 'Candidato de duplicata não encontrado.' });

    return res.json({ data: mapDuplicateCandidate(updated) });
  } catch (error: unknown) {
    console.error('[PATCH /admin/discord/duplicate-candidates/:id]', error);
    return res.status(500).json({ error: 'Erro ao resolver candidato de duplicata.' });
  }
});

export { duplicatesRouter };
export default router;
