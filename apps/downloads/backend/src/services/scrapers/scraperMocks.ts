import { vi, type Mock } from 'vitest';

// Construtor de mock que devolve `valor` quando chamado com `new`. Forma `function`
// obrigatória: `vi.fn().mockImplementation(() => …)` não é construível no vitest 4+.
export function construtorQueDevolve(valor: object) {
  return vi.fn().mockImplementation(function () {
    return valor;
  });
}

interface HandlesDeDependencias {
  rateLimiterWaitMock: Mock;
  fetchSimpleMock: Mock;
  patchrightFetchMock?: Mock;
  camoufoxFetchMock?: Mock;
}

// vi.doMock (não hoistado) porque os handles chegam por parâmetro, em tempo de execução.
// Fiação compartilhada dos testes de scraper: rate limiter e httpFetch (todos), e os
// motores headless (dms, driveThru, itch). Chamada no topo do teste, ANTES do
// import dinâmico do scraper; cada arquivo guarda os próprios handles e os reseta
// no beforeEach, então o estado continua por arquivo.
export function mockDependenciasDeScraper(h: HandlesDeDependencias): void {
  vi.doMock('../scraperRateLimiter', () => ({
    ScraperRateLimiter: construtorQueDevolve({ wait: h.rateLimiterWaitMock }),
  }));
  vi.doMock('./httpFetch', () => ({
    fetchSimple: h.fetchSimpleMock,
    looksBlocked: (result: { status: number }) => result.status === 403 || result.status === 429,
  }));
  if (h.patchrightFetchMock) {
    const patchright = h.patchrightFetchMock;
    vi.doMock('../headlessEngine/patchrightClient', () => ({
      PatchrightEngine: construtorQueDevolve({ fetchRendered: patchright }),
    }));
  }
  if (h.camoufoxFetchMock) {
    const camoufox = h.camoufoxFetchMock;
    vi.doMock('../headlessEngine/camoufoxClient', () => ({
      CamoufoxEngine: construtorQueDevolve({ fetchRendered: camoufox }),
    }));
  }
}
