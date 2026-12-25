import { describe, expect, it } from 'vitest';
import { applyPriceEdit, createPriceFollow } from './priceFollow';
import type { PriceField, PriceFollowState, PriceValues } from './priceFollow';

// Harness com estado real: cada digitação aplica o patch sobre os valores, como o hook faz.
type Harness = { values: PriceValues; follow: PriceFollowState };

function harness(values: Partial<PriceValues> = {}): Harness {
  return {
    values: { priceValue: '', priceValueMonthly: '', ...values },
    follow: createPriceFollow(),
  };
}

function type(h: Harness, field: PriceField, value: string): Harness {
  const result = applyPriceEdit(h.follow, h.values, field, value);
  return { values: { ...h.values, ...result.values }, follow: result.follow };
}

function typeAll(h: Harness, field: PriceField, values: readonly string[]): Harness {
  return values.reduce((acc, v) => type(acc, field, v), h);
}

describe('espelhamento avulso → pacote (utils/priceFollow)', () => {
  it('digitar "1" e depois "12" no avulso deixa o pacote em "12", sem sobrar "1"', () => {
    const h = typeAll(harness(), 'priceValue', ['1', '12']);
    expect(h.values).toEqual({ priceValue: '12', priceValueMonthly: '12' });
  });

  it('o espelho acompanha cada digitação até a edição do pacote', () => {
    const h = typeAll(harness(), 'priceValue', ['2', '25', '25.5']);
    expect(h.values.priceValueMonthly).toBe('25.5');
  });
});

describe('espelhamento pacote → avulso (nos dois sentidos)', () => {
  it('digitar "4" e depois "40" no pacote deixa o avulso em "40"', () => {
    const h = typeAll(harness(), 'priceValueMonthly', ['4', '40']);
    expect(h.values).toEqual({ priceValue: '40', priceValueMonthly: '40' });
  });
});

describe('edição independente', () => {
  it('depois de editar o pacote à mão, o avulso não o altera mais', () => {
    let h = typeAll(harness(), 'priceValue', ['12']);
    h = type(h, 'priceValueMonthly', '10');
    expect(h.values).toEqual({ priceValue: '12', priceValueMonthly: '10' });
    h = type(h, 'priceValue', '15');
    expect(h.values).toEqual({ priceValue: '15', priceValueMonthly: '10' });
  });

  it('depois de editar o avulso à mão (que era espelho), o pacote fica parado', () => {
    let h = typeAll(harness(), 'priceValue', ['12']);
    h = type(h, 'priceValue', '13');
    expect(h.values.priceValueMonthly).toBe('13');
    h = type(h, 'priceValueMonthly', '9');
    h = type(h, 'priceValue', '20');
    expect(h.values).toEqual({ priceValue: '20', priceValueMonthly: '9' });
  });
});

describe('campo limpo de propósito', () => {
  it('pacote limpo à mão continua vazio mesmo quando o avulso muda', () => {
    let h = typeAll(harness(), 'priceValue', ['12']);
    h = type(h, 'priceValueMonthly', '');
    h = type(h, 'priceValue', '13');
    expect(h.values).toEqual({ priceValue: '13', priceValueMonthly: '' });
  });

  it('limpar o avulso limpa o espelho do pacote, e o pacote volta a seguir o próximo valor', () => {
    let h = typeAll(harness(), 'priceValue', ['12']);
    h = type(h, 'priceValue', '');
    expect(h.values).toEqual({ priceValue: '', priceValueMonthly: '' });
    h = type(h, 'priceValue', '7');
    expect(h.values).toEqual({ priceValue: '7', priceValueMonthly: '7' });
  });
});

describe('mesa salva não é alterada pelo espelho', () => {
  it('avulso e pacote salvos com valores diferentes: mudar um não muda o outro', () => {
    let h = harness({ priceValue: '50', priceValueMonthly: '40' });
    h = type(h, 'priceValue', '60');
    expect(h.values).toEqual({ priceValue: '60', priceValueMonthly: '40' });
    h = type(h, 'priceValueMonthly', '45');
    expect(h.values).toEqual({ priceValue: '60', priceValueMonthly: '45' });
  });

  it('avulso e pacote salvos iguais (50/50): mudar um não arrasta o outro', () => {
    const h = type(harness({ priceValue: '50', priceValueMonthly: '50' }), 'priceValue', '60');
    expect(h.values).toEqual({ priceValue: '60', priceValueMonthly: '50' });
  });

  it('mesa salva só com avulso (pacote vazio): editar o avulso preenche o pacote', () => {
    const h = type(harness({ priceValue: '50' }), 'priceValue', '60');
    expect(h.values).toEqual({ priceValue: '60', priceValueMonthly: '60' });
  });

  it('só montar o estado com valores salvos não gera patch nenhum', () => {
    const h = harness({ priceValue: '50', priceValueMonthly: '40' });
    expect(h.follow).toEqual({ priceValue: 'idle', priceValueMonthly: 'idle' });
  });
});
