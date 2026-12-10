#!/usr/bin/env node
// Testes que leem fonte de OUTRO workspace por caminho (`readFileSync`, `new URL`,
// `resolve(cwd, '../x')`). O `--affected` do turbo só segue o grafo de dependências:
// sem dependência declarada, mudar a fonte lida não põe o teste no run (PR #385).
//
// Modo padrão: falha se alguma leitura alheia não for coberta pelo grafo (dependência
// direta ou transitiva do dono) nem por `cross-package-tests.json`.
// Modo `--extras <base>`: imprime os pacotes mapeados cujo fonte mudou no diff (vazio se
// nenhum). O CI roda o teste deles numa invocação extra do turbo.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, posix, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const RAIZ = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const PULAR = new Set(['node_modules', 'dist', 'dist-cjs', 'coverage', '.turbo']);
const TESTE = /\.(test|spec)\.[cm]?[jt]sx?$/;
const EXTENSOES = ['', '.ts', '.tsx', '.js', '.mjs', '.cjs', '.json', '/index.ts', '/index.js'];
const LITERAL_RELATIVO = /(['"`])(\.\.?(?:\/[^'"`\n$]*)?)\1/g;
const CHAMADA_PATH = /\b(?:resolve|join)\(([^()]*)\)/g;

const listar = (dir, out = []) => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (PULAR.has(e.name) || e.name.startsWith('.')) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) listar(p, out);
    else out.push(p);
  }
  return out;
};

const achar = (p) => {
  for (const s of EXTENSOES) if (existsSync(p + s)) return p + s;
  return null;
};

const pacoteDe = (raiz, abs) => {
  let d = statSync(abs).isDirectory() ? abs : dirname(abs);
  while (d.startsWith(raiz) && d !== raiz) {
    if (existsSync(join(d, 'package.json'))) return d;
    d = dirname(d);
  }
  return null;
};

// Caminhos de leitura do arquivo: literal `'../x'` (base = pasta do arquivo ou raiz do
// workspace, p.ex. `process.cwd()`) e chamadas `resolve(base, '..', '..', 'x')`.
const alvosLidos = (texto, dirArq, raizWs) => {
  const achados = [];
  // `cwd: resolve(...)` é o diretório em que um processo filho roda, não uma leitura.
  const ehCwd = (idx) => /cwd:[^\n]*$/.test(texto.slice(texto.lastIndexOf('\n', idx) + 1, idx));
  for (const m of texto.matchAll(LITERAL_RELATIVO)) {
    if (m[2].includes('..') && !ehCwd(m.index)) achados.push({ bases: [dirArq, raizWs], rel: m[2] });
  }
  for (const m of texto.matchAll(CHAMADA_PATH)) {
    if (ehCwd(m.index)) continue;
    const args = m[1].split(',').map((s) => s.trim()).filter(Boolean);
    const lits = args.map((a) => /^(['"`])(.*)\1$/.exec(a)?.[2]);
    if (!lits.some((l) => l !== undefined && l.includes('..'))) continue;
    const primeiro = args[0];
    const base = /cwd\(\)/.test(primeiro) ? raizWs : /__dirname|import\.meta\.dirname/.test(primeiro) ? dirArq : null;
    if (!base) continue;
    achados.push({ bases: [base], rel: posix.join(...lits.slice(1).filter((l) => l !== undefined)) });
  }
  return achados;
};

export function analisar({ raiz, mapa }) {
  const arquivos = ['apps', 'packages', 'scripts']
    .map((d) => join(raiz, d))
    .filter((d) => existsSync(d))
    .flatMap((d) => listar(d));
  const pacotes = new Map();
  for (const f of arquivos) {
    if (!f.endsWith(`${sep}package.json`) || dirname(f) === raiz) continue;
    const j = JSON.parse(readFileSync(f, 'utf8'));
    pacotes.set(dirname(f), {
      nome: j.name,
      deps: Object.keys({ ...j.dependencies, ...j.devDependencies, ...j.peerDependencies, ...j.optionalDependencies }),
    });
  }
  const porNome = new Map([...pacotes.values()].map((p) => [p.nome, p]));
  const fechamento = (nome) => {
    const seen = new Set();
    const pilha = [nome];
    while (pilha.length) {
      for (const d of porNome.get(pilha.pop())?.deps ?? []) {
        if (!seen.has(d)) { seen.add(d); pilha.push(d); }
      }
    }
    return seen;
  };
  const linhas = [];
  const violacoes = [];
  const naoResolvidos = [];
  for (const teste of arquivos.filter((f) => TESTE.test(f))) {
    const dono = pacoteDe(raiz, teste);
    if (!dono) continue; // teste de raiz (scripts/) não roda pelo turbo
    const nomeDono = pacotes.get(dono).nome;
    const alcancaveis = fechamento(nomeDono);
    const dirArq = dirname(teste);
    const vistos = new Set();
    for (const { bases, rel } of alvosLidos(readFileSync(teste, 'utf8'), dirArq, dono)) {
      const alvo = bases.map((b) => achar(resolve(b, rel))).find(Boolean);
      if (!alvo) { naoResolvidos.push(`${relative(raiz, teste)} :: ${rel}`); continue; }
      const alvoRel = relative(raiz, alvo).split(sep).join('/');
      // node_modules é dependência de terceiro, não fonte de workspace.
      if (alvo === dono || alvo.startsWith(dono + sep) || alvoRel.includes('node_modules/')) continue;
      const chave = `${teste}|${alvo}`;
      if (vistos.has(chave)) continue;
      vistos.add(chave);
      const pkgAlvo = pacoteDe(raiz, alvo);
      const nomeAlvo = pkgAlvo && pacotes.get(pkgAlvo)?.nome;
      let via = null;
      if (nomeAlvo && alcancaveis.has(nomeAlvo)) via = 'grafo';
      else {
        const arquivosAlvo = statSync(alvo).isDirectory() ? listar(alvo) : [alvo];
        const entrada = mapa.find(
          (e) => e.testes.includes(nomeDono) &&
            arquivosAlvo.some((f) => new RegExp(e.fonte).test(relative(raiz, f).split(sep).join('/'))),
        );
        if (entrada) via = `mapa (${entrada.motivo})`;
      }
      const reg = { dono: relative(raiz, teste).split(sep).join('/'), nomeDono, alvo: alvoRel, via: via ?? 'NAO', ok: via !== null };
      linhas.push(reg);
      if (!reg.ok) violacoes.push(reg);
    }
  }
  return { linhas, violacoes, naoResolvidos };
}

// Pacotes cujo teste deve rodar além do --affected: o turbo intersecta --affected com
// --filter (turbo.dev/docs/reference/run), então a união é uma segunda invocação.
export function extras({ mapa, mudados }) {
  const nomes = new Set();
  for (const e of mapa) {
    if (mudados.some((f) => new RegExp(e.fonte).test(f))) for (const t of e.testes) nomes.add(t);
  }
  return [...nomes];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mapa = JSON.parse(readFileSync(join(RAIZ, 'scripts/ci/cross-package-tests.json'), 'utf8'));
  const [modo, base] = process.argv.slice(2);
  if (modo === '--extras') {
    const mudados = execFileSync('git', ['diff', '--name-only', base, 'HEAD'], { cwd: RAIZ, encoding: 'utf8' })
      .split('\n').filter(Boolean);
    process.stdout.write(`${extras({ mapa, mudados }).join(' ')}\n`);
  } else {
    const { linhas, violacoes, naoResolvidos } = analisar({ raiz: RAIZ, mapa });
    for (const l of linhas) console.log(`${l.dono} -> ${l.alvo} :: ${l.via}`);
    if (naoResolvidos.length) console.log(`caminhos que nao resolvem a arquivo (ignorados): ${naoResolvidos.length}`);
    if (violacoes.length) {
      console.error('leitura de workspace alheio sem grafo nem mapa (cross-package-tests.json):');
      for (const v of violacoes) console.error(`  ${v.dono} -> ${v.alvo}`);
      process.exit(1);
    }
    console.log(`leituras alheias: ${linhas.length}, todas cobertas`);
  }
}
