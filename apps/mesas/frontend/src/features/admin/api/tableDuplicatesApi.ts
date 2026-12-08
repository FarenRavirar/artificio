import { z } from 'zod';
import { authGet, authPatch, authPost } from '../../../services/apiClient';

const candidateStatusSchema = z.enum(['candidate', 'confirmed_duplicate', 'rejected_duplicate', 'update_existing']);

const candidateSchema = z.object({
  id: z.string(),
  score: z.coerce.number().min(0).max(1),
  signals_json: z.unknown(),
  status: candidateStatusSchema,
  table_id: z.string(),
  table_slug: z.string(),
  table_title: z.string(),
  table_archived_at: z.string().nullable().optional(),
  // 'draft' = mesa sincronizada não publicada: sem página pública, então o painel não linka.
  table_status: z.string().nullable().optional(),
  candidate_table_id: z.string().nullable().optional(),
  candidate_table_slug: z.string().nullable().optional(),
  candidate_table_title: z.string().nullable().optional(),
  candidate_table_archived_at: z.string().nullable().optional(),
  candidate_table_status: z.string().nullable().optional(),
  candidate_parse_case_id: z.string().nullable().optional(),
  candidate_draft_id: z.string().nullable().optional(),
  candidate_draft_payload: z.unknown().nullable().optional(),
  candidate_draft_parsed_payload: z.unknown().nullable().optional(),
});

export type TableDuplicateCandidate = z.infer<typeof candidateSchema>;
export type TableDuplicateDecision = z.infer<typeof candidateStatusSchema>;

// 409 do PATCH: o candidato mudou ou já foi decidido entre a leitura da tela e a decisão. A mensagem do
// servidor vai para a tela; quem recebe recarrega a lista.
export class TableDuplicateConflictError extends Error {}

async function readJson(response: Response): Promise<unknown> {
  const payload: unknown = await response.json();
  if (!response.ok) {
    const message = typeof payload === 'object' && payload !== null && 'error' in payload
      ? String((payload as { error: unknown }).error)
      : 'Erro ao consultar duplicatas.';
    throw response.status === 409 ? new TableDuplicateConflictError(message) : new Error(message);
  }
  return payload;
}

// Um GET em voo por vez: aba de duplicatas e selos da lista de rascunhos pedem a mesma rota, e o apiClient
// aborta o GET anterior de mesma URL. Compartilhar a promise evita o abort (e o erro que ele deixava na aba).
// Pedido em voo anterior a uma decisão (PATCH) ou a um scan é desatualizado: quem pede depois não o reaproveita,
// espera ele terminar (sem propagar erro) e só então faz GET novo. Encadear também evita o abort.
interface InFlightCandidates {
  promise: Promise<TableDuplicateCandidate[]>;
  stale: boolean;
}

let current: InFlightCandidates | null = null;

function settled(promise: Promise<unknown>): Promise<void> {
  return promise.then(() => undefined, () => undefined);
}

async function fetchTableDuplicateCandidates(): Promise<TableDuplicateCandidate[]> {
  const payload = await readJson(await authGet('/api/v1/admin/tables/duplicates'));
  const parsed = z.object({ data: z.array(candidateSchema) }).safeParse(payload);
  if (!parsed.success) throw new Error('Resposta inválida ao listar duplicatas.');
  return parsed.data.data;
}

export function listTableDuplicateCandidates(): Promise<TableDuplicateCandidate[]> {
  if (current && !current.stale) return current.promise;
  const previous = current;
  const promise = previous
    ? settled(previous.promise).then(fetchTableDuplicateCandidates)
    : fetchTableDuplicateCandidates();
  const entry: InFlightCandidates = { promise, stale: false };
  current = entry;
  // Limpa só se ainda for o pedido atual; o rejeitado é tratado pelo chamador, sem rejeição solta aqui.
  // Um só salto de then: a limpeza roda antes do await de quem chamou continuar (senão uma chamada sequencial reaproveita o pedido já encerrado).
  const clear = () => { if (current === entry) current = null; };
  void promise.then(clear, clear);
  return promise;
}

// Chamado depois de PATCH (sucesso ou erro) e de scan: o pedido em voo pode ter lido o estado antigo.
function markCandidatesStale(): void {
  if (current) current.stale = true;
}

export async function scanTableDuplicateCandidates(): Promise<{ tablePairs: number; draftPairs: number }> {
  try {
    const payload = await readJson(await authPost('/api/v1/admin/tables/duplicates/scan', {}));
    const parsed = z.object({ data: z.object({ tablePairs: z.number().int().nonnegative(), draftPairs: z.number().int().nonnegative() }) }).safeParse(payload);
    if (!parsed.success) throw new Error('Resposta inválida ao verificar duplicatas.');
    return parsed.data.data;
  } finally {
    markCandidatesStale();
  }
}

// expectedKind: o kind que a tela mostrou ('reimport_archived' ou null = candidato genérico). O servidor
// recusa com 409 se o candidato mudou de kind desde a leitura.
export async function resolveTableDuplicateCandidate(id: string, status: TableDuplicateDecision, expectedKind: 'reimport_archived' | null): Promise<void> {
  try {
    await readJson(await authPatch(`/api/v1/admin/table-duplicate-candidates/${id}`, { status, expected_kind: expectedKind }));
  } finally {
    // Sucesso, erro e 409 contam: qualquer GET que começou antes pode ter lido o estado de antes da decisão.
    markCandidatesStale();
  }
}

