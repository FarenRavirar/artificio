import { expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { analisar, extras } from './check-cross-workspace-reads.mjs';

const SCRIPT = fileURLToPath(new URL('./check-cross-workspace-reads.mjs', import.meta.url));

const fixture = (arquivos) => {
  const raiz = mkdtempSync(join(tmpdir(), 'cross-reads-'));
  for (const [rel, conteudo] of Object.entries(arquivos)) {
    mkdirSync(dirname(join(raiz, rel)), { recursive: true });
    writeFileSync(join(raiz, rel), conteudo);
  }
  return raiz;
};

const base = {
  'packages/fonte/package.json': '{"name":"@t/fonte"}',
  'packages/fonte/src/types.ts': 'export type X = 1;',
  'packages/nua/package.json': '{"name":"@t/nua"}',
  'packages/dep/package.json': '{"name":"@t/dep","dependencies":{"@t/fonte":"workspace:*"}}',
  'packages/trans/package.json': '{"name":"@t/trans","dependencies":{"@t/dep":"workspace:*"}}',
  'packages/trans/src/t.test.ts': "readFileSync(resolve(__dirname, '../../fonte/src/types.ts'))",
  'packages/dep/src/d.test.ts': "readFileSync(resolve(__dirname, '../../fonte/src/types.ts'))",
  'packages/nua/src/n.test.ts': "readFileSync(resolve(__dirname, '../../fonte/src/types.ts'))",
};

it('leitura de fonte alheia sem dependencia nem mapa vira violacao', () => {
  const raiz = fixture(base);
  try {
    const { violacoes } = analisar({ raiz, mapa: [] });
    expect(violacoes.map((v) => v.dono)).toEqual(['packages/nua/src/n.test.ts']);
  } finally {
    rmSync(raiz, { recursive: true, force: true });
  }
});

it('dependencia direta e transitiva do dono cobrem a leitura', () => {
  const raiz = fixture(base);
  try {
    const { linhas, violacoes } = analisar({ raiz, mapa: [] });
    const via = Object.fromEntries(linhas.map((l) => [l.dono, l.via]));
    expect(via['packages/dep/src/d.test.ts']).toBe('grafo');
    expect(via['packages/trans/src/t.test.ts']).toBe('grafo');
    expect(!violacoes.some((v) => v.dono.startsWith('packages/dep') || v.dono.startsWith('packages/trans'))).toBe(true);
  } finally {
    rmSync(raiz, { recursive: true, force: true });
  }
});

it('mapa cobre a leitura quando o teste dono esta listado', () => {
  const raiz = fixture(base);
  try {
    const mapa = [{ fonte: '^packages/fonte/src/types\\.ts$', testes: ['@t/nua'], motivo: 'teste' }];
    expect(analisar({ raiz, mapa }).violacoes.length).toBe(0);
    const errado = [{ fonte: '^packages/fonte/src/types\\.ts$', testes: ['@t/outro'], motivo: 'teste' }];
    expect(analisar({ raiz, mapa: errado }).violacoes.length).toBe(1);
  } finally {
    rmSync(raiz, { recursive: true, force: true });
  }
});

it('process.cwd() e segmentos em resolve/join entram na varredura', () => {
  const raiz = fixture({
    'packages/fonte/package.json': '{"name":"@t/fonte"}',
    'packages/fonte/src/types.ts': 'x',
    'packages/nua/package.json': '{"name":"@t/nua"}',
    'packages/nua/src/cwd.test.ts': "readFileSync(resolve(process.cwd(), '../fonte/src/types.ts'))",
    'packages/nua/src/seg.test.ts': "readFileSync(resolve(__dirname, '..', '..', 'fonte', 'src', 'types.ts'))",
  });
  try {
    const { violacoes } = analisar({ raiz, mapa: [] });
    expect(violacoes.map((v) => v.dono).sort()).toEqual([
      'packages/nua/src/cwd.test.ts',
      'packages/nua/src/seg.test.ts',
    ]);
  } finally {
    rmSync(raiz, { recursive: true, force: true });
  }
});

it('cwd de processo filho e node_modules nao contam como leitura', () => {
  const raiz = fixture({
    'packages/nua/package.json': '{"name":"@t/nua"}',
    'packages/nua/src/p.test.ts':
      "spawn(x, { cwd: resolve(import.meta.dirname, '../..') }); require.resolve('../../node_modules/x/y.js')",
  });
  try {
    expect(analisar({ raiz, mapa: [] }).linhas.length).toBe(0);
  } finally {
    rmSync(raiz, { recursive: true, force: true });
  }
});

it('extras: so devolve pacote mapeado cujo fonte mudou', () => {
  const mapa = [{ fonte: '^apps/x/', testes: ['@t/alvo'], motivo: 'teste' }];
  expect(extras({ mapa, mudados: ['packages/a/src/a.ts'] })).toEqual([]);
  expect(extras({ mapa, mudados: ['apps/x/src/y.ts', 'apps/x/z.ts'] })).toEqual(['@t/alvo']);
});

it('--extras --changed-files: lê a lista do arquivo e imprime o pacote mapeado', () => {
  const dir = mkdtempSync(join(tmpdir(), 'changed-'));
  const arq = join(dir, 'changed.txt');
  try {
    writeFileSync(arq, 'apps/accounts/src/communityModerationRoutes.ts\n\ndocs/x.md\n');
    const r = spawnSync(process.execPath, [SCRIPT, '--extras', '--changed-files', arq], { encoding: 'utf8' });
    expect(r.status).toBe(0);
    // também casa a regra genérica `^(apps|packages)/.+\.tsx?$` (media), por isso a lista tem os dois.
    expect(r.stdout).toBe('@artificio/comments @artificio/media\n');
    writeFileSync(arq, 'docs/x.md\n');
    expect(spawnSync(process.execPath, [SCRIPT, '--extras', '--changed-files', arq], { encoding: 'utf8' }).stdout).toBe('\n');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('--extras sem --changed-files: sai com erro de uso', () => {
  const r = spawnSync(process.execPath, [SCRIPT, '--extras'], { encoding: 'utf8' });
  expect(r.status).toBe(2);
  expect(r.stderr).toContain('uso: --extras --changed-files <arquivo>');
});
