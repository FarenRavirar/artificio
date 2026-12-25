// Formatador único de preço da Mesas (página da mesa, WhatsApp e card).
// Padrão brasileiro (spec 108 §3): inteiro sai sem centavos; com centavos, vírgula e 2 casas.
export function formatPriceBR(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2).replace('.', ',');
}

// Valor de preço vindo de API/tabela: número ou texto numérico ("12.50"). Não numérico vira undefined.
export function toPriceNumber(raw: unknown): number | undefined {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : undefined;
  if (typeof raw !== 'string' || raw.trim() === '') return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

// Periodicidade (price_frequency) como linha "Cobrança: ...". Fora do enum: null (não mostra).
export function priceFrequencyLabel(value: string | null | undefined): string | null {
  switch (value) {
    case 'sessao': return 'por sessão';
    case 'mes': return 'mensal';
    case 'campanha': return 'por campanha';
    default: return null;
  }
}

// Economia do pacote, derivada só na exibição (nunca armazenada): só quando o mensal é estritamente mais barato.
export function packageSavingsPercent(price: number, monthly: number): number | null {
  return monthly < price ? Math.round((1 - monthly / price) * 100) : null;
}
