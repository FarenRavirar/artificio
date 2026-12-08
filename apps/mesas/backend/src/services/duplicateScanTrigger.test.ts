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

  it('coalesce gatilhos durante um scan em andamento: no máximo um rerun', async () => {
    const first = deferred<{ tablePairs: number; draftPairs: number }>();
    scanMock.mockReturnValueOnce(first.promise).mockResolvedValue({ tablePairs: 0, draftPairs: 0 });

    triggerTableDuplicateScan('import');
    triggerTableDuplicateScan('sync');
    triggerTableDuplicateScan('fetch');
    triggerTableDuplicateScan('parse');
    expect(scanMock).toHaveBeenCalledTimes(1);

    first.resolve({ tablePairs: 0, draftPairs: 0 });
    await flush();
    await flush();
    expect(scanMock).toHaveBeenCalledTimes(2);
  });

  it('loga falha com a origem e não lança', async () => {
    scanMock.mockRejectedValue(new Error('lock indisponível'));
    expect(() => triggerTableDuplicateScan('inbox-sync')).not.toThrow();
    await flush();
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('inbox-sync'), 'lock indisponível');
  });
});
