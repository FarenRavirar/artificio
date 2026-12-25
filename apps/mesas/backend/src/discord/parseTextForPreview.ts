import crypto from 'node:crypto';
import { normalizeLooseText } from '../inbox/normalizeLooseText.js';
import { segmentAnnouncementBlocks } from '../inbox/segmentation.js';
import { textToRawMessage } from '../inbox/adapters/textToRawMessage.js';
import { stripNullBytes } from './parseDiscordAnnouncement.js';
import { buildTableDraftFields, extractContacts, extractSchedules, DraftStateError } from './syncHelpers.js';
import { recordParseCase } from './parseLearning.js';
import { parseDiscordRawMessage } from './parseDiscordRawMessage.js';
import type { ImportTableDraft } from './types.js';

export interface ParsePreviewResult {
  parseCaseId: string | null;
  table: Record<string, unknown> | null;
  contacts: ReturnType<typeof extractContacts>;
  schedules: ReturnType<typeof extractSchedules>;
}

/**
 * Requisito 8 (spec 079): reaproveita a MESMA engine do fluxo admin
 * (segmentação + normalizador de labels grudados + parseDiscordRawMessage +
 * buildTableDraftFields/extractContacts/extractSchedules já usados pelo sync
 * real de Discord/texto colado) para o fluxo PÚBLICO de pré-preenchimento no
 * `create-table`. Nenhuma lógica de parsing/tradução de campo é duplicada —
 * só o ponto de entrada (texto livre do mestre em vez de anúncio de Discord)
 * e a ausência de persistência em `discord_import_table_drafts`/
 * `import_messages` (não é fluxo de curadoria admin) são diferentes.
 *
 * Pega só o PRIMEIRO segmento quando o texto colado contém múltiplos
 * anúncios — o fluxo público cria uma mesa por vez.
 *
 * Grava um `discord_parse_cases` com `final_action: 'draft'` e
 * `final_result_json: null` (ninguém confirmou ainda) — o id retornado
 * (`parseCaseId`) é reenviado pelo front na submissão real (`parse_case_id`
 * no payload de `POST /gm/tables`), fechando o loop de aprendizado com a
 * correção humana quando o mestre publica.
 *
 * Catálogos (VTT/comunicação/cenário), `labelAliases` (correções humanas
 * aprendidas) e sistemas são carregados pela própria função de preparo
 * (spec 108 R1). Texto colado não tem servidor/canal/autor, então o escopo de
 * label_alias é GLOBAL. Sem os catálogos, o parser lia "Plataformas: Roll20" e
 * descartava a informação (vtt_platform_id null) — spec 096 T6.1.
 *
 * Observação de roles fica desligada (`observar: false`): o editor público não
 * grava nada na fila de revisão.
 *
 * Fase 6 (T6.2/Falha 6): o `table` devolvido carrega também os sinais que o
 * front consome para avisar o mestre — `missing_fields` (o que o parser não
 * achou) e as três ambiguidades (`_slots_ambiguity`, `_price_ambiguity`,
 * `_schedule_ambiguity`), mais `raw_system_hint` (Falha 8: nome de sistema
 * que não casou no catálogo, para o front pré-preencher a sugestão sem
 * inventar correspondência). Os sinais são metadados de preview — nunca são
 * reenviados como campos de mesa.
 */
export async function parseTextForPreview(rawText: string): Promise<ParsePreviewResult> {
  const blocks = segmentAnnouncementBlocks(rawText);
  const firstBlock = blocks[0];
  if (!firstBlock) {
    return { parseCaseId: null, table: null, contacts: [], schedules: [] };
  }

  const normalized = normalizeLooseText(stripNullBytes(firstBlock.text));
  const rawMessage = textToRawMessage(normalized, undefined, firstBlock.authorName);
  const result = await parseDiscordRawMessage(rawMessage, { observar: false });

  if (!result) {
    return { parseCaseId: null, table: null, contacts: [], schedules: [] };
  }

  const { parsed: draft, normalized: normalizedResult } = result;
  const gmName = draft.table.raw_gm_name;
  // Achado de review (CodeRabbit, PR #172): buildTableDraftFields lança
  // DraftStateError quando draft.table.title está ausente — correto pro
  // fluxo real de sync (admin/Discord confirmado, nunca deve gravar tabela
  // sem título), mas no preview público título ausente é um resultado válido
  // e comum (parser reconheceu o anúncio mas não achou label de título — o
  // mestre completa na UI). Sem capturar aqui, a rota /gm/parse-preview
  // devolvia 500 em vez do preview parcial esperado pelo requisito 8.
  let tableFields: Record<string, unknown> | null;
  try {
    tableFields = buildTableDraftFields(normalizedResult.draft, gmName, draft.table.cover_url ?? null) as unknown as Record<string, unknown>;
  } catch (err) {
    if (!(err instanceof DraftStateError)) throw err;
    tableFields = null;
  }
  const contacts = extractContacts(draft);
  const schedules = extractSchedules(draft);

  const parseCaseId = await recordPreviewCase(rawMessage, draft);

  return {
    parseCaseId,
    // Fase 6 (spec 096, T6.2): sinais de ambiguidade + hint de sistema não
    // casado viajam JUNTO do table (o front lê do objeto cru). `tableFields`
    // null (sem título) também devolve null — sem campos, sem sinais.
    table: tableFields
      ? {
          ...tableFields,
          _extracted_fields: extractedDraftFields(draft),
          // missing_fields fica no parser cru: é o que o parser NÃO achou, e o
          // front traduz essas chaves. A normalização acrescenta chaves de
          // validação de sync que o preview nunca exibiu.
          missing_fields: draft.missing_fields,
          _slots_ambiguity: normalizedResult.draft.table._slots_ambiguity ?? null,
          _price_ambiguity: normalizedResult.draft.table._price_ambiguity ?? null,
          _schedule_ambiguity: normalizedResult.draft.table._schedule_ambiguity ?? null,
          raw_system_hint: normalizedResult.draft.table.raw_system_hint ?? null,
        }
      : null,
    contacts,
    schedules,
  };
}

/**
 * Fase 6 (T6.2, achado de review PR #288): quais campos o parser REALMENTE
 * extraiu do texto, lidos do draft ANTES de buildTableDraftFields aplicar os
 * defaults (`?? 'gratuita'`, `?? 'campanha'`, `?? false`).
 *
 * Sem isso o front só via o objeto já completo e não tinha como separar
 * "o anúncio diz que é gratuita" de "o anúncio não fala de preço" — os dois
 * chegam como `price_type: 'gratuita'`. O resultado era a marca "Pelo anúncio"
 * em campo que o mestre nunca citou, inclusive vazio. `missing_fields` não
 * resolve: cobre 6 campos, não o conjunto todo.
 *
 * Só chave presente E não-nula no draft entra — a mesma definição de "o parser
 * achou" que o próprio builder usa para decidir se aplica o default.
 */
function extractedDraftFields(draft: ImportTableDraft): string[] {
  const table = draft.table as unknown as Record<string, unknown>;
  return Object.keys(table).filter((key) => {
    // Sinais de preview (`_*`) não são campo de mesa — nunca viram marca.
    if (key.startsWith('_')) return false;
    // Campos cujo default nasce DENTRO do parser (não em buildTableDraftFields),
    // e por isso chegam preenchidos mesmo sem o anúncio citar nada. Cada um tem
    // um teste próprio para o que distingue extração de default — medido:
    //   - modality: `?? 'online'` no parser; 'presencial' só aparece se citado,
    //     então só 'online' é ambíguo.
    //   - description: cai no TÍTULO quando o anúncio não tem corpo próprio.
    //   - accepts_donations: `false` é o default; true é sempre sinal real.
    if (key === 'modality' && table.modality === 'online') return false;
    if (key === 'description' && table.description === table.title) return false;
    if (key === 'accepts_donations' && table.accepts_donations === false) return false;
    // `contact_discord_explicit` é metadado de origem do contato, não campo
    // editável do formulário — nunca é marca de "veio do anúncio".
    if (key === 'contact_discord_explicit') return false;
    const value = table[key];
    if (value === undefined || value === null) return false;
    // String vazia é ausência de valor, não extração (o parser devolve '' onde
    // não achou texto).
    if (typeof value === 'string' && value.trim() === '') return false;
    return true;
  });
}

async function recordPreviewCase(
  rawMessage: { content_raw: string },
  draft: ImportTableDraft,
): Promise<string | null> {
  // ParseLearningMessage exige um `id` (correlação com discord_message_id/
  // import_message_id na curadoria admin) — este fluxo não tem nenhum dos
  // dois, é só o sinal de "veio do preview público". UUID descartável.
  const previewMessageId = crypto.randomUUID();
  return recordParseCase({
    message: { id: previewMessageId, content_raw: rawMessage.content_raw },
    discordMessageId: null,
    importMessageId: null,
    // Mesmo tipo que o caminho JSON grava em deterministicResult: o draft parseado, sem defaults.
    deterministicResult: draft,
    finalResult: null,
    finalAction: 'draft',
  });
}
