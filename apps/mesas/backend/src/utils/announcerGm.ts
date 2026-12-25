// Spec 108 §7.5: mesa de anunciante (publisher_role='announcer') sem mestre só com a marca
// explícita `gm_omitted`. Nome válido sempre vence e desliga a marca. Nunca liga a marca sozinho.
// Conta code points como o CHECK tables_announcer_requires_name (char_length no Postgres).

export function hasValidGmName(name: string | null | undefined): name is string {
  return typeof name === 'string' && [...name.trim()].length >= 2;
}

export function resolveAnnouncerGm(
  name: string | null | undefined,
  omitted: boolean,
): { actual_gm_name: string | null; gm_omitted: boolean } | null {
  if (hasValidGmName(name)) return { actual_gm_name: name, gm_omitted: false };
  if (omitted) return { actual_gm_name: null, gm_omitted: true };
  return null;
}
