import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Mock } from 'vitest';
import { fakeChain } from '../../__tests__/fixtures/kyselyFakes.js';

vi.mock('../../db/index.js', () => ({
  db: { selectFrom: vi.fn(), updateTable: vi.fn(() => fakeChain()) },
}));
vi.mock('@artificio/media', () => ({ destroyAssetResult: vi.fn(async () => true) }));
vi.mock('../syncHelpers.js', () => ({
  destroyUnusedCover: vi.fn(async () => true),
  isCoverAssetInUse: vi.fn(async () => false),
  listSyncedDraftsWithUnusedCover: vi.fn(async () => []),
}));

import { db } from '../../db/index.js';
import { destroyAssetResult } from '@artificio/media';
import { destroyUnusedCover, isCoverAssetInUse, listSyncedDraftsWithUnusedCover } from '../syncHelpers.js';
import { runOrphanCleanup } from '../orphanDraftImagesJob.js';

describe('runOrphanCleanup', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(db.selectFrom as Mock).mockReturnValue(fakeChain([]) as never);
    vi.mocked(listSyncedDraftsWithUnusedCover).mockResolvedValue([]);
    vi.mocked(isCoverAssetInUse).mockResolvedValue(false);
  });

  it('sem órfãos antigos e com capa pendente: a retentativa de capa acontece mesmo assim', async () => {
    vi.mocked(listSyncedDraftsWithUnusedCover).mockResolvedValue([{ id: 'd-synced', cover_public_id: 'pend-asset' }]);

    const result = await runOrphanCleanup();

    expect(result.orphans).toEqual({ found: 0, destroyed: 0, failed: 0 });
    expect(destroyUnusedCover).toHaveBeenCalledWith('d-synced', 'pend-asset');
    expect(result.unusedCovers).toEqual({ found: 1, settled: 1 });
  });

  it('órfão cujo asset ainda é usado por outra mesa ou rascunho: não destrói', async () => {
    vi.mocked(db.selectFrom as Mock).mockReturnValue(fakeChain(undefined, [
      { id: 'd-orphan', cover_public_id: 'X', normalized_payload: { table: { cover_url: 'https://res.test/X.jpg' } } },
    ]) as never);
    vi.mocked(isCoverAssetInUse).mockResolvedValue(true);

    const result = await runOrphanCleanup();

    expect(isCoverAssetInUse).toHaveBeenCalledWith('X', 'd-orphan');
    expect(destroyAssetResult).not.toHaveBeenCalled();
    expect(result.orphans).toEqual({ found: 1, destroyed: 1, failed: 0 });
  });

  it('órfão sem uso: destrói o asset', async () => {
    vi.mocked(db.selectFrom as Mock).mockReturnValue(fakeChain(undefined, [
      { id: 'd-orphan', cover_public_id: 'Z', normalized_payload: { table: {} } },
    ]) as never);

    await runOrphanCleanup();

    expect(destroyAssetResult).toHaveBeenCalledWith('Z');
  });
});
