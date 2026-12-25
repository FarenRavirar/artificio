import { describe, expect, it } from 'vitest';
import { inboxSyncConfig } from './syncImportDraftToTable.js';
import type { ImportTableDraft } from '../discord/types.js';

function makePayload(overrides: { raw_gm_name?: string | null; author_name?: string | null } = {}): ImportTableDraft {
  return {
    table: { raw_gm_name: overrides.raw_gm_name ?? null } as ImportTableDraft['table'],
    source: { author_name: overrides.author_name ?? null } as ImportTableDraft['source'],
  } as ImportTableDraft;
}

describe('inboxSyncConfig.getGmName (spec 108 R5 / §7.5)', () => {
  it('usa raw_gm_name do rascunho', () => {
    const payload = makePayload({ raw_gm_name: 'Mariana' });
    expect(inboxSyncConfig.getGmName(payload)).toBe('Mariana');
  });

  it('autor da mensagem (author_name) NÃO vira mestre: sem raw_gm_name, vazio', () => {
    const payload = makePayload({ raw_gm_name: null, author_name: 'Quem Publicou' });
    expect(inboxSyncConfig.getGmName(payload)).toBeNull();
  });
});
