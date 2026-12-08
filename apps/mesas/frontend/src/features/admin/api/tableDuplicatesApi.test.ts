import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockAuthGet, mockAuthPatch } = vi.hoisted(() => ({
  mockAuthGet: vi.fn(),
  mockAuthPatch: vi.fn(),
}));

vi.mock('../../../services/apiClient', () => ({
  authGet: mockAuthGet,
  authPatch: mockAuthPatch,
  authPost: vi.fn(),
}));

import {
  listTableDuplicateCandidates,
  resolveTableDuplicateCandidate,
  TableDuplicateConflictError,
} from './tableDuplicatesApi';

const listPayload = { data: [] };

// Candidato pendente que o servidor devolve depois de uma decisão (formato de candidateSchema).
const candidateAfterDecision = {
  id: 'cand-1',
  score: 0.9,
  signals_json: {},
  status: 'candidate',
  table_id: 't1',
  table_slug: 'mesa-1',
  table_title: 'Mesa 1',
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('listTableDuplicateCandidates', () => {
  beforeEach(() => {
    mockAuthGet.mockReset();
    mockAuthPatch.mockReset();
  });

  it('compartilha um GET em voo entre chamadas simultâneas (sem abort do apiClient)', async () => {
    let resolveFetch: (response: Response) => void = () => undefined;
    mockAuthGet.mockReturnValueOnce(new Promise<Response>((resolve) => { resolveFetch = resolve; }));

    const first = listTableDuplicateCandidates();
    const second = listTableDuplicateCandidates();
    resolveFetch(jsonResponse(listPayload));

    await expect(Promise.all([first, second])).resolves.toEqual([[], []]);
    expect(mockAuthGet).toHaveBeenCalledTimes(1);
  });

  it('GET em voo anterior a uma decisão não é reaproveitado: nova listagem devolve a resposta nova', async () => {
    let resolveBefore: (response: Response) => void = () => undefined;
    mockAuthGet
      .mockReturnValueOnce(new Promise<Response>((resolve) => { resolveBefore = resolve; }))
      .mockImplementationOnce(async () => jsonResponse({ data: [candidateAfterDecision] }));
    mockAuthPatch.mockResolvedValueOnce(jsonResponse({ data: {} }));

    const beforeDecision = listTableDuplicateCandidates();
    await resolveTableDuplicateCandidate('cand-1', 'confirmed_duplicate', null);
    const afterDecision = listTableDuplicateCandidates();

    resolveBefore(jsonResponse(listPayload));

    await expect(beforeDecision).resolves.toEqual([]);
    await expect(afterDecision).resolves.toEqual([expect.objectContaining({ id: 'cand-1', status: 'candidate' })]);
    expect(mockAuthGet).toHaveBeenCalledTimes(2);
  });

  it('volta a buscar depois que o pedido anterior terminou', async () => {
    mockAuthGet.mockImplementation(async () => jsonResponse(listPayload));

    await listTableDuplicateCandidates();
    await listTableDuplicateCandidates();

    expect(mockAuthGet).toHaveBeenCalledTimes(2);
  });
});

describe('resolveTableDuplicateCandidate', () => {
  beforeEach(() => {
    mockAuthGet.mockReset();
    mockAuthPatch.mockReset();
  });

  it('envia expected_kind no corpo do PATCH', async () => {
    mockAuthPatch.mockResolvedValueOnce(jsonResponse({ data: {} }));

    await resolveTableDuplicateCandidate('cand-1', 'rejected_duplicate', 'reimport_archived');

    expect(mockAuthPatch).toHaveBeenCalledWith('/api/v1/admin/table-duplicate-candidates/cand-1', {
      status: 'rejected_duplicate',
      expected_kind: 'reimport_archived',
    });
  });

  it('409 vira TableDuplicateConflictError com a mensagem do servidor', async () => {
    mockAuthPatch.mockResolvedValueOnce(jsonResponse({ error: 'Candidato já foi resolvido.' }, 409));

    const failure = resolveTableDuplicateCandidate('cand-1', 'confirmed_duplicate', null);

    await expect(failure).rejects.toBeInstanceOf(TableDuplicateConflictError);
    await expect(failure).rejects.toThrow('Candidato já foi resolvido.');
  });
});
