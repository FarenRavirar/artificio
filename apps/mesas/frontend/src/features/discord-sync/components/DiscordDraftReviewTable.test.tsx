// @vitest-environment jsdom
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Mock } from 'vitest';
import toast from 'react-hot-toast';
import { DiscordDraftReviewTable } from './DiscordDraftReviewTable';
import type { DiscordDraft } from '../types';

vi.mock('react-hot-toast', () => ({
  default: { success: vi.fn(), error: vi.fn() },
}));

const mockNavigate = vi.fn();
vi.mock('react-router', () => ({
  useNavigate: () => mockNavigate,
}));

vi.mock('@artificio/ui', () => ({
  useConfirm: () => ({ confirm: vi.fn().mockResolvedValue(true) }),
}));

const mockGetDrafts = vi.fn();
const mockSyncReady = vi.fn();
const mockUpdateDraft = vi.fn();
const mockSyncDraft = vi.fn();
const mockReparseDraft = vi.fn();
const mockPurgeRejected = vi.fn();
const mockRestoreDraft = vi.fn();
const mockListTableDuplicates = vi.fn();
const mockListDraftDuplicateCounts = vi.fn();

vi.mock('../../admin/api/tableDuplicatesApi', () => ({
  listTableDuplicateCandidates: (...args: unknown[]) => mockListTableDuplicates(...args),
}));

vi.mock('../api/discordSyncApi', () => ({
  discordSyncApi: {
    getDrafts: (...args: unknown[]) => mockGetDrafts(...args),
    listDraftDuplicateCounts: (...args: unknown[]) => mockListDraftDuplicateCounts(...args),
    listDuplicateCandidates: () => Promise.resolve([]),
    resolveDuplicateCandidate: () => Promise.resolve(),
    syncReady: (...args: unknown[]) => mockSyncReady(...args),
    updateDraft: (...args: unknown[]) => mockUpdateDraft(...args),
    syncDraft: (...args: unknown[]) => mockSyncDraft(...args),
    reparseDraft: (...args: unknown[]) => mockReparseDraft(...args),
    purgeRejectedDrafts: (...args: unknown[]) => mockPurgeRejected(...args),
    restoreDraft: (...args: unknown[]) => mockRestoreDraft(...args),
  },
}));

vi.mock('./DiscordDraftPreview', () => ({
  DiscordDraftPreview: ({ draft, onClose, onUpdate, initialTab }: { draft: DiscordDraft; onClose: () => void; onUpdate: (d: DiscordDraft) => void; initialTab?: string }) => (
    <div data-testid="draft-preview">
      <span data-testid="preview-draft-id">{draft.id}</span>
      <span data-testid="preview-initial-tab">{initialTab ?? 'none'}</span>
      <button data-testid="btn-preview-close" onClick={onClose}>Fechar preview</button>
      <button data-testid="btn-preview-update" onClick={() => onUpdate(draft)}>Atualizar</button>
      <button data-testid="btn-preview-update-resposta-patch" onClick={() => onUpdate({ ...draft, content_raw: undefined, message_source_kind: undefined })}>Atualizar sem campos de leitura</button>
    </div>
  ),
}));

const mockDrafts: DiscordDraft[] = [
  {
    id: 'draft-1',
    discord_message_id: 'dm-1',
    table_id: null,
    parsed_payload: { table: { title: 'Mesa A' } },
    normalized_payload: { missing_fields: [] } as unknown as DiscordDraft['normalized_payload'],
    confidence: 0.95,
    status: 'ready',
    review_notes: null,
    created_at: '2024-06-01T00:00:00Z',
    updated_at: '2024-06-01T00:00:00Z',
  },
  {
    id: 'draft-2',
    discord_message_id: 'dm-2',
    table_id: 'table-2',
    parsed_payload: { table: { title: 'Mesa B', system_name: 'D&D', cover_url: 'https://img.com/capa.jpg' } },
    normalized_payload: null,
    confidence: null,
    status: 'synced',
    review_notes: 'Revisar contato',
    created_at: '2024-06-02T00:00:00Z',
    updated_at: '2024-06-02T00:00:00Z',
  },
  {
    id: 'draft-3',
    discord_message_id: 'dm-3',
    table_id: null,
    parsed_payload: { table: { title: 'Mesa C' } },
    normalized_payload: { missing_fields: ['title'] } as unknown as DiscordDraft['normalized_payload'],
    confidence: 0.5,
    status: 'ready',
    review_notes: null,
    created_at: '2024-06-03T00:00:00Z',
    updated_at: '2024-06-03T00:00:00Z',
  },
];

describe('DiscordDraftReviewTable', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetDrafts.mockResolvedValue(mockDrafts);
    mockListTableDuplicates.mockResolvedValue([]);
    mockListDraftDuplicateCounts.mockResolvedValue([]);
  });

  it('selo de origem: rascunho de texto colado (message_source_kind manual_paste) mostra Texto, não Bot', async () => {
    mockGetDrafts.mockResolvedValueOnce([
      { ...mockDrafts[0], id: 'draft-colado', parsed_payload: { table: { title: 'Mesa Colada' } }, message_source_kind: 'manual_paste' },
    ]);
    render(<DiscordDraftReviewTable />);
    expect(await screen.findByText('Mesa Colada')).toBeInTheDocument();
    expect(screen.getByText('Texto')).toBeInTheDocument();
    expect(screen.queryByText('Bot')).not.toBeInTheDocument();
  });

  it('selo de origem: rascunho sem message_source_kind continua Bot', async () => {
    mockGetDrafts.mockResolvedValueOnce([
      { ...mockDrafts[0], id: 'draft-bot', parsed_payload: { table: { title: 'Mesa Bot' } }, message_source_kind: null },
    ]);
    render(<DiscordDraftReviewTable />);
    expect(await screen.findByText('Mesa Bot')).toBeInTheDocument();
    expect(screen.getByText('Bot')).toBeInTheDocument();
    expect(screen.queryByText('Texto')).not.toBeInTheDocument();
  });

  it('selo de origem: update sem message_source_kind (resposta do PATCH) mantém Texto na linha', async () => {
    mockGetDrafts.mockResolvedValueOnce([
      { ...mockDrafts[0], id: 'draft-colado', parsed_payload: { table: { title: 'Mesa Colada' } }, message_source_kind: 'manual_paste' },
    ]);
    render(<DiscordDraftReviewTable />);
    fireEvent.click(await screen.findByText('Mesa Colada'));
    fireEvent.click(screen.getByTestId('btn-preview-update-resposta-patch'));
    expect(screen.getByText('Texto')).toBeInTheDocument();
    expect(screen.queryByText('Bot')).not.toBeInTheDocument();
  });

  it('mantem a fila de rascunhos quando a contagem de duplicatas falha (resposta invalida)', async () => {
    // A validação do formato lança dentro de listDraftDuplicateCounts; o .catch do refresh cai no fallback.
    mockListDraftDuplicateCounts.mockRejectedValueOnce(new Error('Contagem de duplicatas de rascunho em formato inesperado.'));
    render(<DiscordDraftReviewTable />);
    expect(await screen.findByText('Mesa A')).toBeInTheDocument();
    expect(screen.getByText('Mesa C')).toBeInTheDocument();
  });

  it('refresh de duplicatas sobreposto: resposta velha não sobrescreve a mais recente', async () => {
    let resolveStale: (rows: Array<{ draft_id: string; count: number }>) => void = () => {};
    mockListDraftDuplicateCounts
      .mockResolvedValueOnce([])
      .mockImplementationOnce(() => new Promise((resolve) => { resolveStale = resolve; }))
      .mockResolvedValueOnce([]);
    render(<DiscordDraftReviewTable />);
    fireEvent.click(await screen.findByText('Mesa A'));
    // Refresh #2 (pendente, resposta velha) e refresh #3 (mais recente, responde já).
    fireEvent.click(screen.getByTestId('btn-preview-update'));
    fireEvent.click(screen.getByTestId('btn-preview-update'));
    await waitFor(() => expect(mockListDraftDuplicateCounts).toHaveBeenCalledTimes(3));
    await act(async () => {
      resolveStale([{ draft_id: 'draft-1', count: 1 }]);
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(screen.queryByText('possível duplicata (1)')).not.toBeInTheDocument();
  });

  it('renderiza sem crash', async () => {
    render(<DiscordDraftReviewTable />);

    await waitFor(() => {
      expect(screen.getByText('Mesa A')).toBeInTheDocument();
    });
  });

  it('carrega e exibe drafts', async () => {
    render(<DiscordDraftReviewTable />);

    await waitFor(() => {
      expect(screen.getByText('Mesa A')).toBeInTheDocument();
      expect(screen.getByText('Mesa B')).toBeInTheDocument();
      expect(screen.getByText('Mesa C')).toBeInTheDocument();
    });
  });

  it('mostra badge quando draft bate com mesa ativa', async () => {
    mockListTableDuplicates.mockResolvedValue([{
      id: 'dup-1', score: 0.9, signals_json: {}, status: 'candidate',
      table_id: 'table-1', table_slug: 'mesa-publicada', table_title: 'Mesa publicada',
      candidate_draft_id: 'draft-1',
    }]);
    render(<DiscordDraftReviewTable />);
    expect(await screen.findByText('possível duplicata (1)')).toBeInTheDocument();
  });

  it('abre o preview do rascunho direto na aba Duplicatas ao clicar no badge (par rascunho x rascunho não existe no painel de mesas)', async () => {
    mockListTableDuplicates.mockResolvedValue([{
      id: 'dup-1', score: 0.9, signals_json: {}, status: 'candidate',
      table_id: 'table-1', table_slug: 'mesa-publicada', table_title: 'Mesa publicada',
      candidate_draft_id: 'draft-1',
    }]);
    render(<DiscordDraftReviewTable />);
    const badge = await screen.findByText('possível duplicata (1)');
    fireEvent.click(badge);
    expect(screen.getByTestId('preview-draft-id')).toHaveTextContent('draft-1');
    expect(screen.getByTestId('preview-initial-tab')).toHaveTextContent('duplicates');
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('fechar o preview zera a aba pedida: a próxima abertura volta ao editor', async () => {
    mockListTableDuplicates.mockResolvedValue([{
      id: 'dup-1', score: 0.9, signals_json: {}, status: 'candidate',
      table_id: 'table-1', table_slug: 'mesa-publicada', table_title: 'Mesa publicada',
      candidate_draft_id: 'draft-1',
    }]);
    render(<DiscordDraftReviewTable />);
    fireEvent.click(await screen.findByText('possível duplicata (1)'));
    fireEvent.click(screen.getByTestId('btn-preview-close'));
    expect(screen.queryByTestId('draft-preview')).not.toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Revisar' })[0]!);
    expect(screen.getByTestId('preview-initial-tab')).toHaveTextContent('none');
  });

  it('mostra status dos drafts', async () => {
    render(<DiscordDraftReviewTable />);

    await waitFor(() => {
      expect(screen.getByText('Pronto')).toBeInTheDocument();
      expect(screen.getByText('Sincronizado')).toBeInTheDocument();
    });
  });

  it('mostra confidence quando disponivel', async () => {
    render(<DiscordDraftReviewTable />);

    await waitFor(() => {
      expect(screen.getByText('95%')).toBeInTheDocument();
    });
  });

  it('mostra "mesa vinculada" quando draft tem table_id', async () => {
    render(<DiscordDraftReviewTable />);

    await waitFor(() => {
      expect(screen.getByText('mesa vinculada')).toBeInTheDocument();
    });
  });

  it('abre preview ao clicar em draft', async () => {
    render(<DiscordDraftReviewTable />);

    await waitFor(() => {
      expect(screen.getByText('Mesa A')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Mesa A'));

    expect(screen.getByTestId('draft-preview')).toBeInTheDocument();
    expect(screen.getByTestId('preview-draft-id')).toHaveTextContent('draft-1');
  });

  it('fecha preview ao clicar em fechar', async () => {
    render(<DiscordDraftReviewTable />);

    await waitFor(() => {
      expect(screen.getByText('Mesa A')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Mesa A'));
    expect(screen.getByTestId('draft-preview')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('btn-preview-close'));
    expect(screen.queryByTestId('draft-preview')).not.toBeInTheDocument();
  });

  it('mostra seletor de filtro de status', async () => {
    render(<DiscordDraftReviewTable />);

    await waitFor(() => {
      expect(screen.getByText('Recarregar')).toBeInTheDocument();
    });

    expect(screen.getByText('Todos os status')).toBeInTheDocument();
  });

  it('mostra "Sincronizar todos prontos" quando ha drafts ready sem missing_fields', async () => {
    render(<DiscordDraftReviewTable showSyncReady={true} />);
    expect(mockGetDrafts).toHaveBeenCalled();

    await waitFor(() => {
      expect(screen.getByText('Sincronizar todos prontos (1)')).toBeInTheDocument();
    });
  });

  it('mostra "Nenhum draft encontrado" quando lista vazia', async () => {
    mockGetDrafts.mockResolvedValue([]);
    render(<DiscordDraftReviewTable />);

    await waitFor(() => {
      expect(screen.getByText('Nenhum draft encontrado.')).toBeInTheDocument();
    });
  });

  it('nao mostra "Limpar descartados" quando nao ha drafts rejeitados', async () => {
    render(<DiscordDraftReviewTable />);

    await waitFor(() => {
      expect(screen.getByText('Recarregar')).toBeInTheDocument();
    });

    expect(screen.queryByText(/Limpar descartados/)).not.toBeInTheDocument();
  });

  it('mostra "Limpar descartados" e apaga ao confirmar', async () => {
    mockPurgeRejected.mockResolvedValue({ deleted: 2 });
    mockGetDrafts.mockResolvedValue([
      { ...mockDrafts[0], id: 'draft-rej-1', status: 'rejected' },
      { ...mockDrafts[2], id: 'draft-rej-2', status: 'rejected' },
    ]);

    render(<DiscordDraftReviewTable />);

    await waitFor(() => {
      expect(screen.getByText('Limpar descartados')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Limpar descartados'));

    await waitFor(() => {
      // origin default 'all' (filtro de origem inicial)
      expect(mockPurgeRejected).toHaveBeenCalledWith('all');
    });
  });

  it('mostra erro quando o purge falha (payload inesperado ou rede)', async () => {
    mockPurgeRejected.mockRejectedValue(new Error('Resposta de limpeza em formato inesperado.'));
    mockGetDrafts.mockResolvedValue([
      { ...mockDrafts[0], id: 'draft-rej-1', status: 'rejected' },
    ]);

    render(<DiscordDraftReviewTable />);

    await waitFor(() => {
      expect(screen.getByText('Limpar descartados')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Limpar descartados'));

    await waitFor(() => {
      expect(toast.error as Mock).toHaveBeenCalledWith('Resposta de limpeza em formato inesperado.');
    });
  });

  it('chama getDrafts com filtro de status', async () => {
    render(<DiscordDraftReviewTable />);

    await waitFor(() => {
      expect(screen.getByText('Recarregar')).toBeInTheDocument();
    });

    // WS2: há 2 comboboxes (origem + status). O status é o segundo.
    const selects = screen.getAllByRole('combobox');
    const select = selects.length > 1 ? selects[1] : selects[0];

    fireEvent.change(select, { target: { value: 'ready' } });

    await waitFor(() => {
      expect(mockGetDrafts).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'ready' }),
      );
    });
  });

  it('com lockedStatus="rejected", busca apenas drafts rejected', async () => {
    render(<DiscordDraftReviewTable lockedStatus="rejected" />);

    await waitFor(() => {
      expect(mockGetDrafts).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'rejected' }),
      );
    });
  });

  it('com lockedStatus="rejected", esconde o seletor de status mas mantém o de origem', async () => {
    render(<DiscordDraftReviewTable lockedStatus="rejected" />);

    await waitFor(() => {
      expect(screen.getByText('Recarregar')).toBeInTheDocument();
    });

    expect(screen.queryByText('Todos os status')).not.toBeInTheDocument();
    expect(screen.getByText('Todas origens')).toBeInTheDocument();
  });

  it('com lockedStatus="rejected", mostra "Limpar descartados" mesmo sem drafts na página', async () => {
    mockGetDrafts.mockResolvedValue([]);

    render(<DiscordDraftReviewTable lockedStatus="rejected" />);

    await waitFor(() => {
      expect(screen.getByText('Limpar descartados')).toBeInTheDocument();
    });
  });

  it('com lockedStatus="rejected", limpar descartados chama purge com a origem correta', async () => {
    mockPurgeRejected.mockResolvedValue({ deleted: 1 });
    mockGetDrafts.mockResolvedValue([]);

    render(<DiscordDraftReviewTable lockedStatus="rejected" />);

    await waitFor(() => {
      expect(screen.getByText('Limpar descartados')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Limpar descartados'));

    await waitFor(() => {
      expect(mockPurgeRejected).toHaveBeenCalledWith('all');
    });
  });

  it('restaura draft rejected: chama restoreDraft, mostra toast e recarrega', async () => {
    mockRestoreDraft.mockResolvedValue({ id: 'draft-rej-1', status: 'needs_review' });
    mockGetDrafts.mockResolvedValue([
      { ...mockDrafts[0], id: 'draft-rej-1', status: 'rejected' },
    ]);

    render(<DiscordDraftReviewTable lockedStatus="rejected" />);

    const restoreBtn = await screen.findByRole('button', { name: 'Restaurar' });
    fireEvent.click(restoreBtn);

    await waitFor(() => {
      expect(mockRestoreDraft).toHaveBeenCalledWith('draft-rej-1');
      expect(toast.success as Mock).toHaveBeenCalledWith('Rascunho restaurado.');
    });
    // recarrega a lista após restaurar
    expect(mockGetDrafts).toHaveBeenCalledTimes(2);
  });
});
