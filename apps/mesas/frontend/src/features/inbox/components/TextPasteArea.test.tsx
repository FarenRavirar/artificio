// @vitest-environment jsdom
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TextPasteArea } from './TextPasteArea';
import type { InboxPreviewResult } from '../types';
import type { ImportRun } from '../../discord-sync/api/discordSyncApi';

vi.mock('react-hot-toast', () => ({
  default: { success: vi.fn(), error: vi.fn() },
}));

vi.mock('../api/inboxApi', () => ({
  inboxApi: { previewText: vi.fn(), importText: vi.fn() },
}));

vi.mock('../../discord-sync/api/discordSyncApi', () => ({
  discordSyncApi: { getImportRun: vi.fn() },
}));

import { inboxApi } from '../api/inboxApi';
import { discordSyncApi } from '../../discord-sync/api/discordSyncApi';

const TEXTO = 'Título: Mesa de teste para o formulário';

// O primeiro acompanhamento da rodada espera 2 s (polling do import JSON).
const ESPERA_RODADA = { timeout: 4000 };

const PREVIA: InboxPreviewResult = {
  segments_found: 2,
  rows: [
    { hash: 'h1', title: 'Mesa A', system: 'D&D 5e', gm: 'Ana', situacao: 'importavel', motivo: null },
    { hash: 'h2', title: 'Mesa B', system: null, gm: null, situacao: 'ja_importado', motivo: 'já importado' },
  ],
};

const INICIO = { segments_found: 2, run: { id: 'run-1', status: 'running' as const } };

const RODADA: ImportRun = {
  id: 'run-1',
  status: 'done',
  parse_total: 1,
  parse_done: 1,
  discarded: 0,
  ignored: 0,
  errors: 0,
  parsed: 1,
  error_message: null,
};

describe('TextPasteArea (spec 108 R2 e R4)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('mostra os dois toggles com o mesmo rótulo do JSON', () => {
    render(<TextPasteArea />);
    expect(screen.getByLabelText('Incluir mesas pagas na importação')).not.toBeChecked();
    expect(screen.getByLabelText('Importar só mesas com contato confirmado')).not.toBeChecked();
  });

  it('resposta de prévia antiga não repõe o resultado depois de mudar uma opção', async () => {
    let responder!: (previa: InboxPreviewResult) => void;
    vi.mocked(inboxApi.previewText).mockReturnValueOnce(new Promise((resolve) => { responder = resolve; }));
    render(<TextPasteArea />);

    fireEvent.change(screen.getByRole('textbox'), { target: { value: TEXTO } });
    fireEvent.click(screen.getByRole('button', { name: /Analisar texto/ }));
    fireEvent.click(screen.getByLabelText('Importar só mesas com contato confirmado'));

    await act(async () => {
      responder(PREVIA);
    });

    expect(screen.queryByText('Mesa A')).not.toBeInTheDocument();
  });

  it('analisar pede a prévia com as opções e não grava nada', async () => {
    vi.mocked(inboxApi.previewText).mockResolvedValue(PREVIA);
    render(<TextPasteArea />);

    fireEvent.change(screen.getByRole('textbox'), { target: { value: TEXTO } });
    fireEvent.click(screen.getByLabelText('Incluir mesas pagas na importação'));
    fireEvent.click(screen.getByRole('button', { name: /Analisar texto/ }));

    await waitFor(() => expect(screen.getByText('Mesa A')).toBeInTheDocument());
    expect(inboxApi.previewText).toHaveBeenCalledWith(TEXTO, undefined, {
      acceptPaidTables: true,
      requireExplicitContact: false,
    });
    expect(inboxApi.importText).not.toHaveBeenCalled();
  });

  it('só marca importáveis e grava apenas os selecionados', async () => {
    vi.mocked(inboxApi.previewText).mockResolvedValue(PREVIA);
    vi.mocked(inboxApi.importText).mockResolvedValue(INICIO);
    render(<TextPasteArea />);

    fireEvent.change(screen.getByRole('textbox'), { target: { value: TEXTO } });
    fireEvent.click(screen.getByRole('button', { name: /Analisar texto/ }));
    await waitFor(() => expect(screen.getByText('Mesa A')).toBeInTheDocument());

    expect(screen.getByRole('checkbox', { name: /Mesa B/ })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /Selecionar importáveis/ }));
    expect(screen.getByRole('checkbox', { name: /Mesa A/ })).toBeChecked();

    fireEvent.click(screen.getByRole('button', { name: /Importar selecionados \(1\)/ }));
    await waitFor(() => expect(inboxApi.importText).toHaveBeenCalledTimes(1));
    expect(inboxApi.importText).toHaveBeenCalledWith(TEXTO, undefined, {
      acceptPaidTables: false,
      requireExplicitContact: false,
      selectedHashes: ['h1'],
    });
  });

  it('acompanha a rodada e mostra o resultado quando termina', async () => {
    vi.mocked(inboxApi.previewText).mockResolvedValue(PREVIA);
    vi.mocked(inboxApi.importText).mockResolvedValue(INICIO);
    vi.mocked(discordSyncApi.getImportRun).mockResolvedValue(RODADA);
    render(<TextPasteArea />);

    fireEvent.change(screen.getByRole('textbox'), { target: { value: TEXTO } });
    fireEvent.click(screen.getByRole('button', { name: /Analisar texto/ }));
    await waitFor(() => expect(screen.getByText('Mesa A')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /Selecionar importáveis/ }));
    fireEvent.click(screen.getByRole('button', { name: /Importar selecionados/ }));

    expect(await screen.findByText(/1 draft criado/, {}, ESPERA_RODADA)).toBeInTheDocument();
    expect(discordSyncApi.getImportRun).toHaveBeenCalledWith('run-1');
  });

  it('informa a contagem de falhas na importação parcial', async () => {
    vi.mocked(inboxApi.previewText).mockResolvedValue({
      segments_found: 1,
      rows: [{ hash: 'h1', title: 'Mesa A', system: null, gm: null, situacao: 'importavel', motivo: null }],
    });
    vi.mocked(inboxApi.importText).mockResolvedValue(INICIO);
    vi.mocked(discordSyncApi.getImportRun).mockResolvedValue({ ...RODADA, parsed: 0, errors: 1 });
    render(<TextPasteArea />);

    fireEvent.change(screen.getByRole('textbox'), { target: { value: TEXTO } });
    fireEvent.click(screen.getByRole('button', { name: /Analisar texto/ }));
    await waitFor(() => expect(screen.getByText('Mesa A')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /Selecionar importáveis/ }));
    fireEvent.click(screen.getByRole('button', { name: /Importar selecionados/ }));

    expect(await screen.findByText(/1 falharam/, {}, ESPERA_RODADA)).toBeInTheDocument();
  });

  it('mostra o erro quando a rodada falha no servidor', async () => {
    vi.mocked(inboxApi.previewText).mockResolvedValue(PREVIA);
    vi.mocked(inboxApi.importText).mockResolvedValue(INICIO);
    vi.mocked(discordSyncApi.getImportRun).mockResolvedValue({
      ...RODADA,
      status: 'failed',
      error_message: 'Falha na análise das mensagens.',
    });
    render(<TextPasteArea />);

    fireEvent.change(screen.getByRole('textbox'), { target: { value: TEXTO } });
    fireEvent.click(screen.getByRole('button', { name: /Analisar texto/ }));
    await waitFor(() => expect(screen.getByText('Mesa A')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /Selecionar importáveis/ }));
    fireEvent.click(screen.getByRole('button', { name: /Importar selecionados/ }));

    expect(await screen.findByText('Falha na análise das mensagens.', {}, ESPERA_RODADA)).toBeInTheDocument();
  });

  it('mostra o erro quando a importação nem começa', async () => {
    vi.mocked(inboxApi.previewText).mockResolvedValue(PREVIA);
    vi.mocked(inboxApi.importText).mockRejectedValue(new Error('Selecione ao menos um anúncio para importar.'));
    render(<TextPasteArea />);

    fireEvent.change(screen.getByRole('textbox'), { target: { value: TEXTO } });
    fireEvent.click(screen.getByRole('button', { name: /Analisar texto/ }));
    await waitFor(() => expect(screen.getByText('Mesa A')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /Selecionar importáveis/ }));
    fireEvent.click(screen.getByRole('button', { name: /Importar selecionados/ }));

    expect(await screen.findByText('Selecione ao menos um anúncio para importar.')).toBeInTheDocument();
    expect(discordSyncApi.getImportRun).not.toHaveBeenCalled();
  });

  it('diz que o texto não tem anúncio reconhecido', async () => {
    vi.mocked(inboxApi.previewText).mockResolvedValue({ segments_found: 0, rows: [] });
    render(<TextPasteArea />);

    fireEvent.change(screen.getByRole('textbox'), { target: { value: TEXTO } });
    fireEvent.click(screen.getByRole('button', { name: /Analisar texto/ }));

    expect(await screen.findByText(/Nenhum anúncio reconhecido no texto/)).toBeInTheDocument();
  });
});
