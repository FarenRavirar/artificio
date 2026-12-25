/**
 * Espelhamento entre "valor por sessão avulsa" e "valor por sessão no pacote mensal".
 *
 * Cada campo tem um estado de acompanhamento:
 * - `idle`: nunca tocado pela pessoa nem preenchido pelo espelho (vazio segue o outro; com valor, é salvo/independente);
 * - `mirrored`: o valor atual foi copiado do outro campo, então continua acompanhando;
 * - `person`: a pessoa digitou ou limpou o campo à mão, então para de acompanhar.
 *
 * Digitar em X copia o valor para Y só se Y estiver `idle` vazio ou `mirrored`.
 * Assim um valor salvo nunca é sobrescrito, e o pacote só segue o avulso enquanto a pessoa não o editou.
 */
export type PriceField = 'priceValue' | 'priceValueMonthly';
export type PriceFollow = 'idle' | 'mirrored' | 'person';
export type PriceFollowState = Readonly<Record<PriceField, PriceFollow>>;
export type PriceValues = Readonly<Record<PriceField, string>>;

export function createPriceFollow(): PriceFollowState {
  return { priceValue: 'idle', priceValueMonthly: 'idle' };
}

export function applyPriceEdit(
  follow: PriceFollowState,
  values: PriceValues,
  field: PriceField,
  value: string,
): { values: Partial<Record<PriceField, string>>; follow: PriceFollowState } {
  const other: PriceField = field === 'priceValue' ? 'priceValueMonthly' : 'priceValue';
  const nextValues: Partial<Record<PriceField, string>> = { [field]: value };
  const nextFollow: Record<PriceField, PriceFollow> = { ...follow };

  // Limpar à mão ou mexer num campo que era espelho tira o campo do acompanhamento.
  if (value === '' || follow[field] === 'mirrored') nextFollow[field] = 'person';

  const otherFollows = follow[other] === 'mirrored' || (follow[other] === 'idle' && values[other] === '');
  if (otherFollows) {
    nextValues[other] = value;
    nextFollow[other] = value === '' ? 'idle' : 'mirrored';
  }

  return { values: nextValues, follow: nextFollow };
}
