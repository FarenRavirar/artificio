import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { db } from '../../db/index.js';
import { DraftNotFoundError, DraftStateError } from '../../discord/syncHelpers.js';
import { normalizeDraftPayload } from '../../discord/index.js';
import { parseDiscordRawMessage } from '../../discord/parseDiscordRawMessage.js';
import { stripSeparatorLines } from '../../discord/parseDiscordAnnouncement.js';
import { requireAdmin } from '../../middleware/auth.js';
import { textToRawMessage } from '../../inbox/adapters/textToRawMessage.js';
import { segmentAnnouncementBlocks } from '../../inbox/segmentation.js';
import { syncImportDraftToTable, DraftSyncValidationError } from '../../inbox/syncImportDraftToTable.js';
import { handlePatchDraft, restoreDraft, reparseOneMessage, readAcceptPaidTables, readRequireExplicitContact } from '../discord/utils.js';
import { isTextoColadoDraft, isTextoColadoMessage } from '../../discord/textoColado.js';
import { syncDiscordDraftToTable, DiscordDraftSyncValidationError } from '../../discord/syncDiscordDraftToTable.js';
import { sql } from 'kysely';
import { triggerTableDuplicateScan } from '../../services/duplicateScanTrigger.js';
import { toNumberOrNull, listDraftsSchema } from './utils.js';
import type { DiscordImportDraftStatus } from '../../db/types.js';

const router = Router();

// ─── GET /drafts ──────────────────────────────────────────────────────────────

router.get('/', requireAdmin, async (req: Request, res: Response) => {
  try {
    const parsed = listDraftsSchema.safeParse(req.query);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Parâmetros inválidos.', details: z.flattenError(parsed.error) });
    }
    const { status, limit = '50', offset = '0', origin } = parsed.data;

    // Inbox = rascunho legado (import_messages) + texto colado (discord_import_messages, manual_paste).
    let query = db
      .selectFrom('discord_import_table_drafts')
      .leftJoin('import_messages', 'import_messages.id', 'discord_import_table_drafts.import_message_id')
      .leftJoin('discord_import_messages', 'discord_import_messages.id', 'discord_import_table_drafts.discord_message_id')
      .where((eb) => eb.or([
        eb('discord_import_table_drafts.import_message_id', 'is not', null),
        eb('discord_import_messages.source_kind', '=', 'manual_paste'),
      ]))
      .select([
        'discord_import_table_drafts.id',
        'discord_import_table_drafts.status',
        'discord_import_table_drafts.confidence',
        'discord_import_table_drafts.normalized_payload',
        'discord_import_table_drafts.created_at',
        sql<string>`COALESCE(import_messages.source_type, discord_import_messages.source_kind)`.as('source_type'),
        sql<string | null>`COALESCE(import_messages.raw_text, discord_import_messages.content_raw)`.as('raw_text'),
      ])
      .orderBy('discord_import_table_drafts.created_at', 'desc')
      .limit(Math.min(Number(limit) || 50, 100))
      .offset(Number(offset) || 0);

    if (status) {
      query = query.where('discord_import_table_drafts.status', '=', status as DiscordImportDraftStatus);
    }
    if (origin) {
      query = query.where(sql<string>`COALESCE(import_messages.source_type, discord_import_messages.source_kind)`, '=', origin);
    }

    const rows = await query.execute();

    const drafts = rows.map((row) => {
      const payload = normalizeDraftPayload(row.normalized_payload);
      const table = normalizeDraftPayload(payload?.table);
      return {
        id: row.id,
        source_type: row.source_type,
        raw_text: row.raw_text,
        status: row.status,
        confidence: toNumberOrNull(row.confidence),
        title: table.title ?? null,
        created_at: row.created_at,
      };
    });

    return res.json({ data: drafts });
  } catch (error: unknown) {
    console.error('[GET /api/v1/admin/import/drafts]', error);
    return res.status(500).json({ error: 'Erro ao listar drafts do inbox.' });
  }
});

// ─── POST /drafts/:id/sync ────────────────────────────────────────────────────

router.post('/:id/sync', requireAdmin, async (req: Request, res: Response) => {
  try {
    const draftId = req.params.id;
    if (!draftId || typeof draftId !== 'string') {
      return res.status(400).json({ error: 'ID do draft obrigatório.' });
    }

    // Texto colado sincroniza pelo motor da fila do Discord; legado (import_messages) pelo inbox.
    const colado = await isTextoColadoDraft(draftId);
    const result = colado ? await syncDiscordDraftToTable(draftId) : await syncImportDraftToTable(draftId);
    await triggerTableDuplicateScan('inbox-sync');
    return res.json({ data: result });
  } catch (error: unknown) {
    if (error instanceof DraftNotFoundError) {
      return res.status(404).json({ error: error.message });
    }
    if (error instanceof DraftSyncValidationError || error instanceof DiscordDraftSyncValidationError) {
      return res.status(422).json({ error: error.message, missing_fields: error.missingFields });
    }
    if (error instanceof DraftStateError) {
      return res.status(422).json({ error: error.message });
    }
    console.error('[POST /api/v1/admin/import/drafts/:id/sync]', error);
    const message = error instanceof Error ? error.message : 'Erro ao sincronizar draft.';
    return res.status(500).json({ error: message });
  }
});

// ─── GET /drafts/:id ──────────────────────────────────────────────────────────

router.get('/:id', requireAdmin, async (req: Request, res: Response) => {
  try {
    const row = await db
      .selectFrom('discord_import_table_drafts')
      .leftJoin('import_messages', 'import_messages.id', 'discord_import_table_drafts.import_message_id')
      .leftJoin('discord_import_messages', 'discord_import_messages.id', 'discord_import_table_drafts.discord_message_id')
      .select([
        'discord_import_table_drafts.id',
        'discord_import_table_drafts.discord_message_id',
        'discord_import_table_drafts.import_message_id',
        'discord_import_table_drafts.table_id',
        'discord_import_table_drafts.parsed_payload',
        'discord_import_table_drafts.normalized_payload',
        'discord_import_table_drafts.confidence',
        'discord_import_table_drafts.status',
        'discord_import_table_drafts.review_notes',
        'discord_import_table_drafts.image_upload_status',
        'discord_import_table_drafts.image_upload_attempts',
        'discord_import_table_drafts.image_upload_last_error',
        'discord_import_table_drafts.image_upload_last_at',
        'discord_import_table_drafts.created_at',
        'discord_import_table_drafts.updated_at',
        sql<string | null>`COALESCE(import_messages.content_raw, discord_import_messages.content_raw)`.as('content_raw'),
        sql<string | null>`COALESCE(import_messages.raw_text, discord_import_messages.content_raw)`.as('raw_text'),
        'discord_import_messages.source_kind',
      ])
      .where('discord_import_table_drafts.id', '=', req.params.id)
      .executeTakeFirst();

    if (!row) return res.status(404).json({ error: 'Draft não encontrado.' });
    if (!row.import_message_id && row.source_kind !== 'manual_paste') {
      return res.status(422).json({ error: 'Draft de Discord não acessível via Inbox.' });
    }

    const mergedRawContent = row.content_raw || row.raw_text;

    return res.json({
      data: {
        ...row,
        raw_text: row.raw_text,
        // Fase I (spec 058): contrato unificado com o draft de Discord — mesmo
        // campo `content_raw` no payload, pro editor não precisar saber a origem.
        content_raw: mergedRawContent ? stripSeparatorLines(mergedRawContent) : null,
        confidence: toNumberOrNull(row.confidence),
      },
    });
  } catch (error: unknown) {
    console.error('[GET /api/v1/admin/import/drafts/:id]', error);
    return res.status(500).json({ error: 'Erro ao buscar draft.' });
  }
});

// ─── PATCH /drafts/:id ────────────────────────────────────────────────────────

router.patch('/:id', requireAdmin, async (req: Request, res: Response) => {
  try {
    const colado = await isTextoColadoDraft(req.params.id);
    const result = await handlePatchDraft(req, {
      preTransitionChecks: (current, _data) => {
        const importMsgId = current.import_message_id as string | null;
        if (!importMsgId && !colado) {
          return { status: 422, body: { error: 'Draft de Discord não pode ser editado via Inbox.' } };
        }
        if (current.status === 'synced') {
          return { status: 422, body: { error: 'Draft já sincronizado não pode ser alterado.' } };
        }
        // D5b (spec 093): o guard de `rejected` vive em handlePatchDraft
        // (utils.ts), que os dois PATCH compartilham — não se repete aqui.
        return null;
      },
      postTransitionChecks: (_current, data) => {
        if (data.normalized_payload) {
          const table = (data.normalized_payload as Record<string, unknown>).table as Record<string, unknown> | undefined;
          if (table?.status === 'published') {
            return { status: 422, body: { error: 'Não é permitido publicar mesa diretamente. Use status "draft".' } };
          }
        }
        return null;
      },
    });

    if (result.status === 200) {
      // Título/GM editados mudam o par de duplicatas: o scan precisa ver o estado novo.
      await triggerTableDuplicateScan('inbox-patch');
      const body = result.body as { data: Record<string, unknown> };
      return res.json({ data: { ...body.data, confidence: toNumberOrNull(body.data.confidence) } });
    }
    return res.status(result.status).json(result.body);
  } catch (error: unknown) {
    console.error('[PATCH /api/v1/admin/import/drafts/:id]', error);
    return res.status(500).json({ error: 'Erro ao atualizar draft.' });
  }
});

// ─── POST /drafts/:id/reparse ─────────────────────────────────────────────────

router.post('/:id/reparse', requireAdmin, async (req: Request, res: Response) => {
  try {
    const draft = await db
      .selectFrom('discord_import_table_drafts')
      .selectAll()
      .where('id', '=', req.params.id)
      .executeTakeFirst();

    if (!draft) return res.status(404).json({ error: 'Draft não encontrado.' });
    if (draft.status === 'synced') {
      return res.status(422).json({ error: 'Draft já sincronizado. Não pode ser reparseado.' });
    }
    // D5c (spec 093): reparse sobre descartado (rejected) sobrescreve o estado sem
    // gate — segundo caminho de des-descartar, silencioso, que contradiz o guard de
    // correção. Reparsar um descartado exige restaurar antes (POST /:id/restore),
    // mesmo princípio do gate que protege synced.
    if (draft.status === 'rejected') {
      return res.status(422).json({ error: 'Draft descartado. Restaure antes de reparsar.' });
    }
    if (!draft.import_message_id) {
      // Texto colado: reparse pelo mesmo motor da fila (reparseOneMessage), no rascunho existente.
      const message = draft.discord_message_id && await isTextoColadoMessage(draft.discord_message_id)
        ? await db.selectFrom('discord_import_messages').selectAll().where('id', '=', draft.discord_message_id).executeTakeFirst()
        : undefined;
      if (!message) return res.status(422).json({ error: 'Draft de Discord não suporta reparse via Inbox.' });
      const outcome = await reparseOneMessage(message, new Map(), req.user?.userId, readAcceptPaidTables(req.body), undefined, undefined, readRequireExplicitContact(req.body));
      if (outcome !== 'parsed') {
        return res.status(422).json({ error: `Reparse não gerou rascunho (${outcome}).` });
      }
      const reparsed = await db.selectFrom('discord_import_table_drafts').selectAll().where('id', '=', req.params.id).executeTakeFirst();
      await triggerTableDuplicateScan('inbox-reparse');
      return res.json({ data: reparsed });
    }

    const importMsg = await db
      .selectFrom('import_messages')
      .select(['content_raw', 'raw_text', 'thread_name'])
      .where('id', '=', draft.import_message_id)
      .executeTakeFirst();

    if (!importMsg) return res.status(404).json({ error: 'Mensagem de origem não encontrada.' });

    const rawContent = importMsg.content_raw || importMsg.raw_text || '';
    // Conteúdo legado pode trazer cabeçalho "Autor — HH:MM" e rodapé do bot: o
    // adaptador separa os dois. import_messages não guarda autor (R6), então sem
    // cabeçalho o autor vem do payload já parseado do draft.
    const blocks = segmentAnnouncementBlocks(rawContent);
    const single = blocks.length === 1 ? blocks[0] : undefined;
    const payloadSource = normalizeDraftPayload(draft.normalized_payload).source;
    const payloadAuthor = payloadSource && typeof payloadSource === 'object' && 'author_name' in payloadSource && typeof payloadSource.author_name === 'string'
      ? payloadSource.author_name
      : null;
    const rawMessage = textToRawMessage(single?.text ?? rawContent, importMsg.thread_name ?? undefined, single?.authorName ?? payloadAuthor);
    const result = await parseDiscordRawMessage(rawMessage, { observar: false });

    if (!result) {
      await db
        .updateTable('import_messages')
        .set({ status: 'error', parse_error: 'Mensagem sem conteúdo elegível para virar draft.' })
        .where('id', '=', draft.import_message_id)
        .execute();
      return res.status(422).json({ error: 'Mensagem sem conteúdo elegível para virar draft.' });
    }

    const { parsed, normalized } = result;

    const [updated] = await db.transaction().execute(async (trx) => {
      const [result] = await trx
        .updateTable('discord_import_table_drafts')
        .set({
          parsed_payload: parsed,
          normalized_payload: normalized.draft,
          confidence: normalized.draft.confidence,
          status: normalized.status,
          updated_at: new Date(),
        })
        .where('id', '=', req.params.id)
        .returningAll()
        .execute();

      await trx
        .updateTable('import_messages')
        .set({ status: 'parsed', parse_error: null })
        .where('id', '=', draft.import_message_id)
        .execute();

      return [result];
    });

    // REV-062: guarda contra draft removido entre check e update
    if (!updated) {
      return res.status(404).json({ error: 'Draft não encontrado.' });
    }

    // Reparse troca o payload do rascunho (título/GM), então o scan precisa ver o estado novo.
    await triggerTableDuplicateScan('inbox-reparse');
    return res.json({ data: updated });
  } catch (error: unknown) {
    console.error('[POST /api/v1/admin/import/drafts/:id/reparse]', error);
    return res.status(500).json({ error: error instanceof Error ? error.message : 'Erro ao reparsar draft.' });
  }
});

// ─── POST /drafts/:id/restore ─────────────────────────────────────────────────
// Fase 5 (spec 093, D5a/R13): restaura um draft descartado (rejected) reexecutando
// a normalização sobre o payload atual — destino derivado (ready/needs_review), nunca
// fixado. Lógica compartilhada em restoreDraft (utils.ts).

router.post('/:id/restore', requireAdmin, async (req: Request, res: Response) => {
  try {
    const result = await restoreDraft(req.params.id);
    if (result.status === 200) await triggerTableDuplicateScan('inbox-restore');
    return res.status(result.status).json(result.body);
  } catch (error: unknown) {
    console.error('[POST /api/v1/admin/import/drafts/:id/restore]', error);
    return res.status(500).json({ error: 'Erro ao restaurar draft.' });
  }
});

export default router;
