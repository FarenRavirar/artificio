import { describe, it, expect } from 'vitest';
import { SYNC_FIELDS } from './config.js';

// O CHECK tables_announcer_requires_name (migration_171) aceita a marca gm_omitted.
// Sem ela na allowlist, a hidratação de mesa de anunciante sem nome grava gm_omitted=false
// e viola o CHECK. Os três campos do CHECK precisam viajar juntos.
describe('SYNC_FIELDS.tables — invariante do mestre do anunciante (spec 108 §7.5)', () => {
  it('inclui publisher_role, actual_gm_name e gm_omitted', () => {
    expect(SYNC_FIELDS.tables).toEqual(expect.arrayContaining(['publisher_role', 'actual_gm_name', 'gm_omitted']));
  });
});
