import { describe, it, expect } from 'vitest';
import { mapSequentially } from './mapSequentially.js';

describe('mapSequentially', () => {
  it('roda um item por vez, na ordem, e devolve os resultados na ordem', async () => {
    const events: string[] = [];
    const out = await mapSequentially([1, 2, 3], async (n) => {
      events.push(`start ${n}`);
      await new Promise((resolve) => setTimeout(resolve, 5 - n));
      events.push(`end ${n}`);
      return n * 10;
    });
    expect(out).toEqual([10, 20, 30]);
    expect(events).toEqual(['start 1', 'end 1', 'start 2', 'end 2', 'start 3', 'end 3']);
  });

  it('lista vazia devolve lista vazia sem chamar fn', async () => {
    const fn = async () => 1;
    await expect(mapSequentially([], fn)).resolves.toEqual([]);
  });

  it('rejeição interrompe a cadeia: os itens seguintes não rodam', async () => {
    const seen: number[] = [];
    await expect(mapSequentially([1, 2, 3], async (n) => {
      seen.push(n);
      if (n === 2) throw new Error('falhou');
      return n;
    })).rejects.toThrow('falhou');
    expect(seen).toEqual([1, 2]);
  });
});
