import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Regressão do SSR de produção (500 com `useLocation() may be used only in the
// context of a <Router>`): `useAnalyticsPageviews` vem de `react-router-dom` e o
// app importa `react-router`. Com duas cópias de `react-router` na árvore, o
// contexto do Router não atravessa de uma para a outra. Medido em 2026-12-10:
// `react-router-dom@7.18.0` pinava `react-router@7.18.3` e o app 7.18.5.
// O teste compara o arquivo resolvido, não o render: no vitest (jsdom) o render
// cruza duas instâncias mesmo com uma cópia só, por causa da condição `browser`.
const srcDir = dirname(fileURLToPath(import.meta.url));
const appRequire = createRequire(join(srcDir, '..', 'package.json'));

describe('dedupe de react-router entre o app e @artificio/analytics', () => {
  it('o react-router que o analytics resolve é o mesmo arquivo que o app resolve', () => {
    // Symlink do workspace -> packages/analytics; resolve as deps a partir dele.
    const analyticsDir = realpathSync(resolve(srcDir, '..', 'node_modules', '@artificio', 'analytics'));
    const routerDomEntry = createRequire(join(analyticsDir, 'package.json')).resolve('react-router-dom');
    const routerFromAnalytics = createRequire(routerDomEntry).resolve('react-router');
    const routerFromApp = appRequire.resolve('react-router');

    expect(routerFromAnalytics).toBe(routerFromApp);
  });
});
