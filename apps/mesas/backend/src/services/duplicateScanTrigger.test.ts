import { describe, expect, it, vi, beforeEach } from 'vitest';
import { scanTableDuplicateCandidates } from './tableDuplicateDetection.js';
import { triggerTableDuplicateScan } from './duplicateScanTrigger.js';

vi.mock('./tableDuplicateDetection.js', () => ({
  scanTableDuplicateCandidates: vi.fn(),
}));

const scanMock = vi.mocked(scanTableDuplicateCandidates);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('triggerTableDuplicateScan', () => {
  beforeEach(() => {
    scanMock.mockReset();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('dispara um scan por gatilho isolado', async () => {
    scanMock.mockResolvedValue({ tablePairs: 0, draftPairs: 0 });
    triggerTableDuplicateScan('test');
    await flush();
    expect(scanMock).toHaveBeenCalledTimes(1);
  });

  it('coalesce gatilhos durante um scan em andamento: no máximo um rerun, e as promises esperam o rerun', async () => {
    const first = deferred<{ tablePairs: number; draftPairs: number }>();
    const second = deferred<{ tablePairs: number; draftPairs: number }>();
    scanMock.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

    const pending = [
      triggerTableDuplicateScan('import'),
      triggerTableDuplicateScan('sync'),
      triggerTableDuplicateScan('fetch'),
      triggerTableDuplicateScan('parse'),
    ];
    let finished = false;
    const all = Promise.all(pending).then(() => { finished = true; });
    expect(scanMock).toHaveBeenCalledTimes(1);

    first.resolve({ tablePairs: 0, draftPairs: 0 });
    await flush();
    await flush();
    expect(scanMock).toHaveBeenCalledTimes(2);
    expect(finished).toBe(false);

    second.resolve({ tablePairs: 0, draftPairs: 0 });
    await all;
    expect(finished).toBe(true);
  });

  it('loga falha com a origem, não lança e as promises resolvem mesmo com a falha', async () => {
    scanMock.mockRejectedValue(new Error('lock indisponível'));
    const pending = triggerTableDuplicateScan('inbox-sync');
    expect(pending).toBeInstanceOf(Promise);
    await expect(pending).resolves.toBeUndefined();
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('inbox-sync'), 'lock indisponível');
  });

  it('falha no scan em andamento não derruba os gatilhos que esperam o rerun', async () => {
    const first = deferred<{ tablePairs: number; draftPairs: number }>();
    scanMock.mockReturnValueOnce(first.promise).mockResolvedValue({ tablePairs: 0, draftPairs: 0 });

    const a = triggerTableDuplicateScan('import');
    const b = triggerTableDuplicateScan('sync');
    first.reject(new Error('lock indisponível'));

    await expect(Promise.all([a, b])).resolves.toEqual([undefined, undefined]);
    expect(scanMock).toHaveBeenCalledTimes(2);
  });
});
