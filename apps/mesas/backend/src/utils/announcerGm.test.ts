import { describe, expect, it } from 'vitest';
import { hasValidGmName, resolveAnnouncerGm } from './announcerGm.js';

describe('resolveAnnouncerGm (spec 108 §7.5)', () => {
  it('nome válido vence e desliga a marca, mesmo com omitted=true', () => {
    expect(resolveAnnouncerGm('Mestre Arandur', true)).toEqual({ actual_gm_name: 'Mestre Arandur', gm_omitted: false });
    expect(resolveAnnouncerGm('Mestre Arandur', false)).toEqual({ actual_gm_name: 'Mestre Arandur', gm_omitted: false });
  });

  it('sem nome e com marca explícita: mesa sem mestre', () => {
    expect(resolveAnnouncerGm(null, true)).toEqual({ actual_gm_name: null, gm_omitted: true });
    expect(resolveAnnouncerGm('   ', true)).toEqual({ actual_gm_name: null, gm_omitted: true });
  });

  it('sem nome e sem marca: recusa (nunca liga a marca sozinho)', () => {
    expect(resolveAnnouncerGm(null, false)).toBeNull();
    expect(resolveAnnouncerGm(undefined, false)).toBeNull();
    expect(resolveAnnouncerGm('', false)).toBeNull();
  });

  it('nome de 1 caractere não conta como válido', () => {
    expect(hasValidGmName('A')).toBe(false);
    expect(resolveAnnouncerGm('A', false)).toBeNull();
  });

  it('conta code points como o CHECK do Postgres ("𝑻" tem 2 unidades UTF-16 e 1 code point)', () => {
    expect(hasValidGmName('𝑻')).toBe(false);
    expect(hasValidGmName('𝑻𝑻')).toBe(true);
  });
});
