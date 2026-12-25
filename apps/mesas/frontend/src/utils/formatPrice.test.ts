import { describe, expect, it } from 'vitest';
import { formatPriceBR, packageSavingsPercent, priceFrequencyLabel, toPriceNumber } from './formatPrice';

describe('formatPriceBR', () => {
  it('inteiro sai sem centavos', () => {
    expect(formatPriceBR(40)).toBe('40');
    expect(formatPriceBR(0)).toBe('0');
  });

  it('com centavos usa vírgula e 2 casas', () => {
    expect(formatPriceBR(12.5)).toBe('12,50');
    expect(formatPriceBR(0.5)).toBe('0,50');
    expect(formatPriceBR(1234.56)).toBe('1234,56');
  });
});

describe('toPriceNumber', () => {
  it('aceita número e texto numérico (API pode mandar "12.50")', () => {
    expect(toPriceNumber(12.5)).toBe(12.5);
    expect(toPriceNumber('12.50')).toBe(12.5);
    expect(toPriceNumber(0)).toBe(0);
  });

  it('não numérico, vazio ou nulo vira undefined, sem NaN', () => {
    expect(toPriceNumber('abc')).toBeUndefined();
    expect(toPriceNumber('   ')).toBeUndefined();
    expect(toPriceNumber(null)).toBeUndefined();
    expect(toPriceNumber(undefined)).toBeUndefined();
  });
});

describe('priceFrequencyLabel', () => {
  it('traduz o enum para o texto da linha Cobrança, sem "mes" cru', () => {
    expect(priceFrequencyLabel('sessao')).toBe('por sessão');
    expect(priceFrequencyLabel('mes')).toBe('mensal');
    expect(priceFrequencyLabel('campanha')).toBe('por campanha');
  });

  it('valor desconhecido, vazio ou nulo não gera linha', () => {
    expect(priceFrequencyLabel('trimestral')).toBeNull();
    expect(priceFrequencyLabel('')).toBeNull();
    expect(priceFrequencyLabel(null)).toBeNull();
    expect(priceFrequencyLabel('constructor')).toBeNull();
  });
});

describe('packageSavingsPercent', () => {
  it('calcula a economia só quando o pacote é estritamente mais barato', () => {
    expect(packageSavingsPercent(50, 40)).toBe(20);
    expect(packageSavingsPercent(50, 50)).toBeNull();
    expect(packageSavingsPercent(50, 60)).toBeNull();
  });
});
