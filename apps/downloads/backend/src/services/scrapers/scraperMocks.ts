import { vi } from 'vitest';

// Construtor de mock que devolve `valor` quando chamado com `new`. Forma `function`
// obrigatória: `vi.fn().mockImplementation(() => …)` não é construível no vitest 4+.
// Único lugar da definição: três suítes de scraper repetiam o mesmo bloco (Sonar).
export function construtorQueDevolve(valor: object) {
  return vi.fn().mockImplementation(function () {
    return valor;
  });
}
