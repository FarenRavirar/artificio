import crypto from 'node:crypto';
import { Router, Request, Response } from 'express';
import { db } from '../../db/index.js';
import type { DiscordImportMessage } from '../../db/types.js';
import { requireAdmin } from '../../middleware/auth.js';
import { segmentAnnouncementBlocks } from '../../inbox/segmentation.js';
import { textToRawMessage } from '../../inbox/adapters/textToRawMessage.js';
import { isHomebrewSystem, stripNullBytes } from '../../discord/parseDiscordAnnouncement.js';
import { parseDiscordRawMessage, type ParserPlatformCatalogs } from '../../discord/parseDiscordRawMessage.js';
import {
  loadSystemsForParser,
  loadVttPlatformsForParser,
  loadCommunicationPlatformsForParser,
  loadScenariosForParser,
} from '../../discord/shared.js';
import { normalizeLooseText } from '../../inbox/normalizeLooseText.js';
import { TEXTO_COLADO_SOURCE_ID } from '../../discord/textoColado.js';
import {
  reparseOneMessage,
  readAcceptPaidTables,
  readRequireExplicitContact,
  motivoDescarteDasOpcoes,
} from '../discord/utils.js';
import { importTextSchema } from './utils.js';
import {
  createImportRun,
  scheduleImportRun,
  type ImportParseResult,
  type ImportRunMetrics,
  type ImportRunProgress,
} from '../../discord/importRunRunner.js';

const router = Router();

// ─── Helpers ────────────────────────────────────────────────────────────────────

/** Rascunho gerado a partir de uma mensagem da fila (texto colado ou JSON). */
function draftDaMensagem(messageId: string) {
  return db
    .selectFrom('discord_import_table_drafts')
    .select(['id', 'status', 'confidence', 'normalized_payload'])
    .where('discord_message_id', '=', messageId)
    .executeTakeFirst();
}

/** Insere o bloco de texto na fila discord_import_messages, na origem "Texto colado (admin)". */
async function inserirBlocoColado(
  segment: string,
  contentHash: string,
  authorName: string | null,
  threadName: string | null,
): Promise<DiscordImportMessage> {
  return db
    .insertInto('discord_import_messages')
    .values({
      source_id: TEXTO_COLADO_SOURCE_ID,
      // Hash estável: o mesmo bloco colado de novo cai na mesma linha (dedup), sem UUID aleatório.
      discord_message_id: `texto-colado:${contentHash}`,
      // Vazios, como no adaptador de texto: sem servidor/canal reais, o escopo de aliases e observações é global.
      discord_channel_id: '',
      discord_guild_id: '',
      discord_author_name: authorName,
      content_raw: segment,
      message_created_at: new Date(),
      content_hash: contentHash,
      source_kind: 'manual_paste',
      status: 'pending',
      discord_thread_name: threadName,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

interface BlocoPreparado {
  readonly hash: string;
  readonly segment: string;
  readonly authorName: string | null;
}

/** Segmenta o texto e normaliza cada bloco (NFKC, null bytes, quebras) antes do hash. Usado pela prévia e pela importação. */
function prepararBlocos(text: string): BlocoPreparado[] {
  return segmentAnnouncementBlocks(text).map((block) => {
    const segment = normalizeLooseText(stripNullBytes(block.text.normalize('NFKC').trim()));
    return {
      hash: crypto.createHash('sha256').update(segment).digest('hex'),
      segment,
      authorName: block.authorName,
    };
  });
}

/** Mensagem da fila com esse hash na origem de texto colado, se existir. */
function mensagemColadaExistente(contentHash: string) {
  return db
    .selectFrom('discord_import_messages')
    .selectAll()
    .where('source_id', '=', TEXTO_COLADO_SOURCE_ID)
    .where('content_hash', '=', contentHash)
    .executeTakeFirst();
}

/** Texto colado importado antes da fila discord_import_messages: linha antiga em import_messages com rascunho. */
async function jaImportadoNaFilaAntiga(contentHash: string): Promise<boolean> {
  const antiga = await db
    .selectFrom('import_messages')
    .select(['id'])
    .where('content_hash', '=', contentHash)
    .executeTakeFirst();
  if (!antiga) return false;
  const rascunho = await db
    .selectFrom('discord_import_table_drafts')
    .select(['id'])
    .where('import_message_id', '=', antiga.id)
    .executeTakeFirst();
  return Boolean(rascunho);
}

async function carregarCatalogos() {
  const [systems, vttPlatforms, communicationPlatforms, scenarios] = await Promise.all([
    loadSystemsForParser(),
    loadVttPlatformsForParser(),
    loadCommunicationPlatformsForParser(),
    loadScenariosForParser(),
  ]);
  const catalogs: ParserPlatformCatalogs = { vttPlatforms, communicationPlatforms, scenarios };
  return { systems, catalogs };
}

// ─── POST /import-text/preview ──────────────────────────────────────────────────
// Prévia sem gravar nada: não insere na fila, não grava observação de roles (observar:false)
// e não registra parse case. Mesmo motor (parseDiscordRawMessage) e mesmos filtros da importação.

interface LinhaPrevia {
  hash: string;
  title: string | null;
  system: string | null;
  gm: string | null;
  situacao: 'importavel' | 'ja_importado' | 'recusado';
  motivo: string | null;
}

router.post('/preview', requireAdmin, async (req: Request, res: Response) => {
  try {
    const parsed = importTextSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Payload inválido.' });
    }

    const { text, title_hint } = parsed.data;
    const opcoes = {
      acceptPaidTables: readAcceptPaidTables(req.body),
      requireExplicitContact: readRequireExplicitContact(req.body),
    };
    const threadName = title_hint?.trim() || null;
    const { systems, catalogs } = await carregarCatalogos();
    const blocos = prepararBlocos(text);

    const linhas: LinhaPrevia[] = [];
    for (const bloco of blocos) {
      const existente = await mensagemColadaExistente(bloco.hash);
      const jaImportado = (existente && (await draftDaMensagem(existente.id))) || (await jaImportadoNaFilaAntiga(bloco.hash));
      if (jaImportado) {
        linhas.push({ hash: bloco.hash, title: null, system: null, gm: null, situacao: 'ja_importado', motivo: 'já importado' });
        continue;
      }

      const raw = textToRawMessage(bloco.segment, threadName ?? undefined, bloco.authorName);
      const result = await parseDiscordRawMessage(raw, { systems, catalogs, observar: false });
      if (!result) {
        const sistemaProprio = isHomebrewSystem(raw);
        linhas.push({
          hash: bloco.hash, title: null, system: null, gm: null, situacao: 'recusado',
          motivo: sistemaProprio ? 'sistema próprio (não entra)' : 'sem anúncio reconhecido',
        });
        continue;
      }

      const { table } = result.parsed;
      const motivo = motivoDescarteDasOpcoes(result.parsed, opcoes);
      linhas.push({
        hash: bloco.hash,
        title: table.title ?? null,
        system: table.system_name ?? table.raw_system_hint ?? null,
        gm: table.raw_gm_name ?? null,
        situacao: motivo ? 'recusado' : 'importavel',
        motivo,
      });
    }

    return res.json({ data: { segments_found: blocos.length, rows: linhas } });
  } catch (error: unknown) {
    console.error('[POST /api/v1/admin/import/import-text/preview]', error);
    return res.status(500).json({ error: 'Erro ao gerar a prévia do texto.' });
  }
});

type ResultadoBlocoColado = 'parsed' | 'discarded' | 'ignored' | 'errors';

// Um bloco: já com rascunho = ignored (recolar não duplica); recusado pelas regras = discarded; falha = errors.
async function processarBlocoColado(
  bloco: ReturnType<typeof prepararBlocos>[number],
  opts: { threadName: string | null; userId: string | undefined; acceptPaidTables: boolean; requireExplicitContact: boolean },
  systems: Awaited<ReturnType<typeof carregarCatalogos>>['systems'],
  catalogs: Awaited<ReturnType<typeof carregarCatalogos>>['catalogs'],
): Promise<ResultadoBlocoColado> {
  if (await jaImportadoNaFilaAntiga(bloco.hash)) return 'ignored';
  const existing = await mensagemColadaExistente(bloco.hash);
  const message = existing ?? await inserirBlocoColado(bloco.segment, bloco.hash, bloco.authorName, opts.threadName);
  if (await draftDaMensagem(message.id)) return 'ignored';

  const outcome = await reparseOneMessage(message, new Map(), opts.userId, opts.acceptPaidTables, systems, catalogs, opts.requireExplicitContact);
  if (!(await draftDaMensagem(message.id))) {
    if (outcome === 'error') return 'errors';
    return outcome === 'skipped' ? 'ignored' : 'discarded';
  }
  return 'parsed';
}

// Parse do run de texto colado: processa cada bloco escolhido e reporta progresso a cada um.
async function processarBlocosColados(
  escolhidos: ReturnType<typeof prepararBlocos>,
  opts: { threadName: string | null; userId: string | undefined; acceptPaidTables: boolean; requireExplicitContact: boolean; metrics: ImportRunMetrics; onProgress: (progress: ImportRunProgress) => Promise<void> },
): Promise<ImportParseResult> {
  // Catálogos carregados uma vez por rodada e reusados por todos os blocos.
  const { systems, catalogs } = await carregarCatalogos();
  const contagem = { parsed: 0, discarded: 0, ignored: 0, errors: 0 };
  for (const [index, bloco] of escolhidos.entries()) {
    contagem[await processarBlocoColado(bloco, opts, systems, catalogs)] += 1;
    await opts.onProgress({
      done: index + 1,
      total: escolhidos.length,
      discarded: contagem.discarded,
      ignored: contagem.ignored,
      errors: contagem.errors,
    });
  }
  opts.metrics.draftsCreated = contagem.parsed;
  opts.metrics.messagesIgnored = contagem.ignored;
  opts.metrics.messagesFailed = contagem.errors;
  return { total: escolhidos.length, parsed: contagem.parsed, discarded: contagem.discarded, ignored: contagem.ignored, errors: contagem.errors };
}

// ─── POST /import-text ──────────────────────────────────────────────────────────
// Mesmo motor do JSON (spec 108 R2): o bloco entra na fila discord_import_messages e passa
// por reparseOneMessage (enriquecimento, descartes, dedup por hash e sync). As opções
// acceptPaidTables e requireExplicitContact valem igual às da importação JSON.
// Só grava os blocos marcados em selected_hashes (hash da prévia).


router.post('/', requireAdmin, async (req: Request, res: Response) => {
  try {
    const parsed = importTextSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Payload inválido.' });
    }

    const selecionados = Array.isArray(req.body?.selected_hashes)
      ? new Set<string>(req.body.selected_hashes.filter((h: unknown): h is string => typeof h === 'string'))
      : null;
    if (!selecionados || selecionados.size === 0) {
      return res.status(400).json({ error: 'Selecione ao menos um anúncio para importar.' });
    }

    const { text, title_hint } = parsed.data;
    const acceptPaidTables = readAcceptPaidTables(req.body);
    const requireExplicitContact = readRequireExplicitContact(req.body);
    const userId = req.user?.userId;
    const threadName = title_hint?.trim() || null;

    const blocos = prepararBlocos(text);
    const escolhidos = blocos.filter((bloco) => selecionados.has(bloco.hash));

    // Spec 108 R2: mesmo runner do JSON (202 + GET /import-json/runs/:id). Os contadores são
    // preenchidos pelo parse, antes do status terminal; o runner lê este objeto só ao terminar.
    const metrics: ImportRunMetrics = { totalMessages: escolhidos.length, draftsCreated: 0, draftsUpdated: 0, messagesIgnored: 0, messagesFailed: 0 };
    const runId = await createImportRun({ parseTotal: escolhidos.length, userId, sourceKind: 'manual_paste' });
    void scheduleImportRun(
      runId,
      (onProgress) => processarBlocosColados(escolhidos, { threadName, userId, acceptPaidTables, requireExplicitContact, metrics, onProgress }),
      metrics,
    );
    return res.status(202).json({ data: { segments_found: blocos.length, run: { id: runId, status: 'running' } } });
  } catch (error: unknown) {
    console.error('[POST /api/v1/admin/import/import-text]', error);
    return res.status(500).json({ error: 'Erro ao importar texto.' });
  }
});

export default router;
