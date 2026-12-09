// @vitest-environment jsdom
import { renderHook, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useJsonImport } from './useJsonImport';

vi.mock('react-hot-toast', () => ({
  default: { success: vi.fn(), error: vi.fn() },
}));

vi.mock('../api/discordSyncApi', () => ({
  discordSyncApi: {
    previewJson: vi.fn(),
    previewFile: vi.fn(),
    importJson: vi.fn(),
    importFile: vi.fn(),
    getImportRun: vi.fn(),
  },
}));

import toast from 'react-hot-toast';
import { discordSyncApi, type ImportRun } from '../api/discordSyncApi';

const preview = {
  guild: { id: 'g1', name: 'Servidor' },
  channel: { id: 'c1', name: 'campanhas' },
  dateRange: null,
  exportedAt: null,
  messageCount: 4,
  totalAttachments: 0,
  totalEmbeds: 0,
};

const importBody = (run: { id: string; status: 'running' } | null) => ({
  total: 4, inserted: 3, updated: 1, ignored: 0, failed: 0, auto_parse: null, run,
});

const runBody = (over: Partial<ImportRun> = {}): ImportRun => ({
  id: 'run-1', status: 'running', parse_total: 4, parse_done: 0,
  discarded: 0, ignored: 0, errors: 0, parsed: 0, error_message: null,
  ...over,
});

const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

// Digita o JSON (debounce de 400 ms dispara o preview) e envia.
async function submitJson() {
  const hook = renderHook(() => useJsonImport());
  act(() => { hook.result.current.handleChange('{"messages":[]}'); });
  await advance(400);
  await act(async () => { await hook.result.current.handleSubmit(); });
  return hook;
}

describe('useJsonImport: análise assíncrona após import (202 + run)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    vi.mocked(discordSyncApi.previewJson).mockResolvedValue(preview);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('sem run: importa direto em success e não consulta a análise', async () => {
    vi.mocked(discordSyncApi.importJson).mockResolvedValue(importBody(null));

    const hook = await submitJson();

    expect(hook.result.current.state).toBe('success');
    expect(discordSyncApi.getImportRun).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith('3 mensagens importadas, 1 atualizadas.');
  });

  it('com run: entra em analyzing, avança o progresso e termina em success', async () => {
    vi.mocked(discordSyncApi.importJson).mockResolvedValue(importBody({ id: 'run-1', status: 'running' }));
    vi.mocked(discordSyncApi.getImportRun)
      .mockResolvedValueOnce(runBody({ parse_done: 1 }))
      .mockResolvedValueOnce(runBody({ parse_done: 3 }))
      .mockResolvedValueOnce(runBody({ status: 'done', parse_done: 4, parsed: 3, discarded: 1 }));

    const hook = await submitJson();
    expect(hook.result.current.state).toBe('analyzing');
    expect(hook.result.current.result?.inserted).toBe(3);

    await advance(2000);
    expect(hook.result.current.analysisProgress).toEqual({ done: 1, total: 4 });

    await advance(4000);
    expect(hook.result.current.analysisProgress).toEqual({ done: 3, total: 4 });

    await advance(8000);
    expect(hook.result.current.state).toBe('success');
    expect(hook.result.current.result?.auto_parse).toEqual({ total: 4, parsed: 3, discarded: 1, ignored: 0, errors: 0 });
    expect(discordSyncApi.getImportRun).toHaveBeenCalledWith('run-1');
    expect(toast.success).toHaveBeenCalledWith('3 rascunhos gerados, 1 descartados, 0 inválidos.');
  });

  it('termina em error com error_message quando a rodada falha', async () => {
    vi.mocked(discordSyncApi.importJson).mockResolvedValue(importBody({ id: 'run-1', status: 'running' }));
    vi.mocked(discordSyncApi.getImportRun).mockResolvedValueOnce(runBody({ status: 'failed', error_message: 'Falha ao apurar' }));

    const hook = await submitJson();
    await advance(2000);

    expect(hook.result.current.state).toBe('error');
    expect(hook.result.current.errorMessage).toBe('Falha ao apurar');
  });

  it('para o polling no desmonte', async () => {
    vi.mocked(discordSyncApi.importJson).mockResolvedValue(importBody({ id: 'run-1', status: 'running' }));
    vi.mocked(discordSyncApi.getImportRun).mockResolvedValue(runBody());

    const hook = await submitJson();
    await advance(2000);
    expect(discordSyncApi.getImportRun).toHaveBeenCalledTimes(1);

    hook.unmount();
    await advance(60000);
    expect(discordSyncApi.getImportRun).toHaveBeenCalledTimes(1);
  });

  it('desmonta com POST pendente: a resposta tardia não inicia polling nem mexe no estado', async () => {
    let resolveImport: (value: ReturnType<typeof importBody>) => void = () => undefined;
    vi.mocked(discordSyncApi.importJson).mockImplementation(() => new Promise((resolve) => {
      resolveImport = resolve;
    }));

    const hook = renderHook(() => useJsonImport());
    act(() => { hook.result.current.handleChange('{"messages":[]}'); });
    await advance(400);
    let submitted: Promise<void> = Promise.resolve();
    act(() => { submitted = hook.result.current.handleSubmit(); });

    hook.unmount();
    await act(async () => {
      resolveImport(importBody({ id: 'run-1', status: 'running' }));
      await submitted;
    });

    expect(vi.getTimerCount()).toBe(0);
    expect(discordSyncApi.getImportRun).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('uma falha de rede isolada não encerra a análise', async () => {
    vi.mocked(discordSyncApi.importJson).mockResolvedValue(importBody({ id: 'run-1', status: 'running' }));
    vi.mocked(discordSyncApi.getImportRun)
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(runBody({ parse_done: 2 }));

    const hook = await submitJson();
    await advance(2000);
    expect(hook.result.current.state).toBe('analyzing');

    await advance(4000);
    expect(hook.result.current.analysisProgress).toEqual({ done: 2, total: 4 });
  });

  it('5 falhas de rede seguidas viram error avisando que a análise segue no servidor', async () => {
    vi.mocked(discordSyncApi.importJson).mockResolvedValue(importBody({ id: 'run-1', status: 'running' }));
    vi.mocked(discordSyncApi.getImportRun).mockRejectedValue(new TypeError('Failed to fetch'));

    const hook = await submitJson();
    // Backoff 2 s, 4 s, 8 s, 10 s: após 4 falhas ainda analisando.
    await advance(2000);
    await advance(4000);
    await advance(8000);
    await advance(10000);
    expect(discordSyncApi.getImportRun).toHaveBeenCalledTimes(4);
    expect(hook.result.current.state).toBe('analyzing');

    await advance(10000);
    expect(discordSyncApi.getImportRun).toHaveBeenCalledTimes(5);
    expect(hook.result.current.state).toBe('error');
    expect(hook.result.current.errorMessage).toContain('aba Rascunhos');

    await advance(60000);
    expect(discordSyncApi.getImportRun).toHaveBeenCalledTimes(5);
  });
});
