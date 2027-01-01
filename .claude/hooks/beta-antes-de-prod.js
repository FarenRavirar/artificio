#!/usr/bin/env node
// beta-antes-de-prod — PreToolUse(Bash|PowerShell): bloqueia o dispatch de deploy
// de PRODUCAO quando o beta do mesmo modulo esta atras do que producao vai receber.
//
// Por que existe: em 2026-09-23 o agente disparou `deploy.yml` com `env=prod` para
// o `mesas` sem ter deployado o beta. O ultimo deploy de beta com sucesso era de
// `2ba3ed7`; producao recebeu `79cebf5`, dois merges a frente. Nada impediu:
// `deploy-runbook.md` dizia "beta antes de prod" so como texto, os environments
// `beta`/`production` do GitHub nao tem protection rule, e nenhum workflow compara
// os dois ambientes. Regra que so existe em texto nao para ninguem.
//
// Como verifica (medido, nao inferido):
//   1. alvo de prod  = SHA de `main` no GitHub (e o que `_deploy-module.yml` faz
//      `reset --hard origin/main` em `/opt/artificio`);
//   2. beta do modulo = head_sha do run de `deploy.yml` mais recente cujo job
//      "Deploy <modulo> beta" terminou em `success`;
//   3. compare `alvo...beta` no GitHub: `identical` ou `ahead` = beta contem prod,
//      libera; qualquer outro status = prod ficaria a frente do beta, bloqueia.
//
// O clone `/opt/artificio-beta` NAO serve de medida: e um clone so para todos os
// modulos, e o deploy de qualquer um move o HEAD de todos. Por isso a fonte e o
// job de deploy por modulo, nao o git da VM.
//
// Modulo sem beta (`env_override: "prod"` no manifesto — `links`, `accounts`,
// D042) passa direto: nao ha beta para estar atras.
//
// Regra de decisao para `gh workflow run` e `gh api`: SO libera (sem prompt) quando o
// comando foi inteiramente entendido e e positivamente beta/dev ou `mode=ci`. Qualquer
// coisa que o parser nao consiga explicar (flag colada, flag desconhecida, valor nao
// literal, workflow por ID ou ausente) vira ask, nunca liberacao. Literal de producao sem
// beta atras continua deny (bloqueio). Excecao na consulta do GitHub de prod bloqueia;
// excecao na consulta do rerun pergunta.
//
// Payload ilegivel (JSON invalido no stdin) sai com exit(0) sem decidir: nao ha comando
// para avaliar. O harness sempre manda JSON valido, entao esse caminho nao e alcancavel
// pelo uso real. O que e falha fechada de verdade e a consulta ao GitHub e o parser.
//
// Limites aceitos (medidos ou por desenho; o gate nao cobre):
//   - comando sem a palavra `gh` em lugar nenhum: `printf '\147h workflow run ...' | sh`
//     (octal vira `gh` so no shell), `eval "$X"` com `X` vindo de fora. Sem `gh` no texto,
//     o gate nao tem o que ler.
//   - `curl` direto ao endpoint de dispatch da API REST (`/actions/workflows/.../dispatches`):
//     o gate so inspeciona `gh`.
//   - alias nao expande: `alias g=gh; g workflow run ...` tem `gh` no alias, mas o uso de `g`
//     nao casa a deteccao.

'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { lerPayload } = require(path.join(__dirname, 'ler-payload.js'));

// Quantos runs de deploy.yml com sucesso olhar para achar o ultimo beta do modulo.
// Cada run custa uma chamada de API; 30 cobre semanas de deploy neste repo.
const MAX_RUNS = 30;
// Teto de paginas de 100 runs. Se o beta nao aparecer em 500 runs, o hook bloqueia
// (falha fechada) em vez de varrer o historico inteiro.
const MAX_PAGINAS = 5;
// Comando maior que isto com a palavra `gh` pergunta direto (limite de custo das regex).
const LIMITE_COMANDO = 20000;

/**
 * Le um comando e devolve `{ modulo }` se ele for um dispatch de deploy que
 * resolve para PRODUCAO; `null` para qualquer outra coisa.
 */
// Tres falhas moldaram esta deteccao, todas medidas:
//
// 1. Falso positivo (2026-09-23): texto DENTRO de string — o payload de teste num
//    `printf '{"command":"gh workflow run..."}'` — era lido como dispatch e barrado.
// 2. Bypass (achados do Codex na PR #333): qualquer lista de prefixos permitidos
//    antes do `gh` deixa escapar o que ela nao preve. `VAR=1 gh`, `env VAR=1 gh`,
//    `/usr/bin/gh`, e depois `env -i gh`, `sudo -u x gh`, `time -p gh` — as opcoes
//    dos wrappers sao abertas, nenhuma lista fecha.
//
// 3. Bypass de novo (terceira rodada do Codex na PR #333): `eval '...gh workflow
//    run...'` — a versao anterior apagava string com espaco para evitar a falha 1, e
//    `eval`, `xargs`, `sh -s <<EOF`, `$(...)` executam exatamente string.
//
// Separar "texto" de "comando" exige um parser de shell, e cada heuristica abriu um
// desvio novo. Entao a deteccao NAO separa: `gh workflow run` em QUALQUER lugar do
// comando, entre aspas ou nao, e analisado. `normalizar` so tira as aspas (para os
// campos `-f env="prod"` serem lidos) e colapsa espacos. O custo e a falha 1 de
// volta — um `echo` ou `printf` que CITE um deploy de producao e barrado —, e esse
// e o erro barato: bloqueia um comando inofensivo, nunca libera um deploy.
// `gh` aceita `gh` e `gh.exe` (Windows, qualquer caixa), com ou sem caminho antes.
// `normalizar` ja tirou as aspas, entao `"gh.exe"` e `"C:\...\gh.exe"` chegam como texto simples.
// Achado do revisor (PR A): sem `(?:\.exe)?` o `gh.exe workflow run` de prod passava em silencio.
// A cauda (tudo depois de `workflow run`, ate `;`, `&`, `|` ou quebra de linha) vai para `parsearRun`.
// `g` (quinta revisao, item 1): um comando pode ter varios `gh workflow run`; todos sao analisados.
const GH_RUN_G = /(?:^|[^\w-])gh(?:\.exe)?\s+workflow\s+run\b([^;&|\n]*)/gi;
// Workflows que nunca deployam (`ci` so testa; `promote` so move o ponteiro Git, AGENTS.md).
const WORKFLOW_SEGURO = new Set(['ci', 'promote-prod-fast-forward']);
// Flags do `gh workflow run` com valor. Qualquer outra flag, ou flag colada (`-fmode=x`,
// `-rmain`, `-Rowner/repo`), o parser nao explica e a decisao vira ask.
const LONGAS_COM_VALOR = new Set(['--ref', '--repo', '--field', '--raw-field']);
const CURTAS_COM_VALOR = new Set(['-r', '-R', '-f', '-F']);
// Campo `chave=valor` com valor literal. Colchetes colados no fim (`prod}}` de JSON ou
// subshell) sao tolerados e lidos como `prod`; valor com `$`, `{`, aspas etc. nao casa.
const CAMPO_LITERAL = /^([\w-]+)=([\w.-]+)[})\]]*$/;
const LITERAL = /^[\w./-]+$/;

function normalizar(cmd) {
  // Aspas somem sem virar espaco: `env="prod"` precisa continuar `env=prod`.
  return String(cmd).replace(/['"]/g, '').replace(/\\\s/g, ' ').replace(/[ \t]+/g, ' ');
}

// Achado do revisor (PR #389, item 3): bash descarta a barra invertida antes de qualquer
// caractere fora de aspas, entao `gh run re\run 123` roda como `gh run rerun 123`, e
// `gh workflow ru\n` e `g\h` idem. Tirar essa barra SEMPRE quebra os caminhos Windows
// (`C:\Program Files\GitHub CLI\gh.exe` viraria `CLIgh.exe` e o `gh` perderia a fronteira).
// Por isso a deteccao olha as DUAS formas: a crua (`normalizar`) e a desescapada.
function desescapar(texto) {
  return texto.replace(/\\(?=[A-Za-z])/g, '');
}

function formas(cmd) {
  const texto = normalizar(cmd);
  return [...new Set([texto, desescapar(texto)])];
}

// Todas as analises de `gh workflow run` do comando (uma por ocorrencia, em todas as formas).
// Cada cauda para em `;`, `&`, `|` ou quebra de linha, entao um comando nao mistura campos
// de dois dispatches. Dedupe: a forma crua e a desescapada podem trazer o mesmo achado.
function analisarTodos(cmd) {
  const achados = formas(cmd).flatMap((texto) => [...texto.matchAll(GH_RUN_G)].map((m) => analisarCauda(m[1])));
  return achados.filter((a, i, todos) => todos.findIndex((o) => JSON.stringify(o) === JSON.stringify(a)) === i);
}

// Primeira analise (compatibilidade com quem so quer o primeiro dispatch).
function analisarComando(cmd) {
  return analisarTodos(cmd)[0] ?? null;
}

/**
 * Le a cauda de `gh workflow run` token a token. Devolve `{ workflow, campos, ref, temRepo,
 * ruim }`; `ruim` e o motivo de nao ter entendido (ask), ou `null` se a cauda foi toda explicada.
 * Argumento posicional extra depois do workflow e ignorado: `gh workflow run` ja rejeita dois.
 */
function parsearRun(cauda) {
  const tokens = cauda.trim().split(/\s+/).filter(Boolean);
  const r = { workflow: null, campos: {}, ref: null, temRepo: false, ruim: null };
  const ruim = (motivo) => { if (!r.ruim) r.ruim = motivo; };
  const atribuir = (nome, valor) => {
    if (nome === '-R' || nome === '--repo') { r.temRepo = true; return; }
    if (nome === '-r' || nome === '--ref') {
      if (!LITERAL.test(valor)) { ruim(`--ref \`${valor}\` nao e literal`); return; }
      const ref = valor.replace(/^refs\/heads\//, '');
      if (r.ref !== null && r.ref !== ref) { ruim('--ref repetido com valores diferentes'); return; }
      r.ref = ref;
      return;
    }
    const m = valor.match(CAMPO_LITERAL);
    if (!m) { ruim(`campo \`${valor}\` com valor nao literal (variavel, substituicao ou aspas)`); return; }
    const [, chave, val] = m;
    if (chave in r.campos && r.campos[chave] !== val) { ruim(`campo \`${chave}\` repetido com valores diferentes`); return; }
    r.campos[chave] = val;
  };
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t.startsWith('--')) {
      const eq = t.indexOf('=');
      const nome = eq === -1 ? t : t.slice(0, eq);
      if (!LONGAS_COM_VALOR.has(nome)) { ruim(`flag \`${nome}\` desconhecida`); continue; }
      let valor = eq === -1 ? null : t.slice(eq + 1);
      if (valor === null) { valor = tokens[i + 1]; i += 1; }
      if (valor === undefined) { ruim(`flag \`${nome}\` sem valor`); break; }
      atribuir(nome, valor);
    } else if (t.startsWith('-')) {
      if (!CURTAS_COM_VALOR.has(t)) { ruim(`flag \`${t}\` desconhecida ou colada ao valor`); continue; }
      const valor = tokens[i + 1];
      i += 1;
      if (valor === undefined) { ruim(`flag \`${t}\` sem valor`); break; }
      atribuir(t, valor);
    } else if (r.workflow === null) {
      r.workflow = t;
    }
  }
  if (!r.ruim) {
    if (r.workflow === null) r.ruim = 'nenhum workflow na linha de `gh workflow run` (xargs, variavel ou vazio)';
    else if (/^\d+$/.test(r.workflow)) r.ruim = `workflow por ID numerico \`${r.workflow}\` nao da para identificar`;
    else if (!LITERAL.test(r.workflow)) r.ruim = `workflow \`${r.workflow}\` nao e literal`;
  }
  return r;
}

function analisarCauda(cauda) {
  const p = parsearRun(cauda);
  if (p.ruim) return { incerto: p.ruim, repoExterno: false, naoDeploy: false };
  const nome = path.basename(p.workflow).replace(/\.ya?ml$/, '');
  const base = { incerto: null, repoExterno: p.temRepo, naoDeploy: false };
  if (WORKFLOW_SEGURO.has(nome)) return { ...base, naoDeploy: true };
  if (nome === 'break-glass-deploy-prod') {
    return { ...base, modulo: p.campos.module ?? 'mesas', env: 'prod' };
  }
  if (nome !== 'deploy') {
    return { ...base, incerto: `workflow \`${nome}\` fora da lista conhecida (deploy, break-glass-deploy-prod, ci, promote-prod-fast-forward)` };
  }
  if (p.campos.mode === 'ci') return { ...base, naoDeploy: true };
  if (p.campos.mode !== 'deploy') return { ...base, incerto: '`mode` ausente ou diferente de `deploy`/`ci`' };
  if (!p.campos.module) return { ...base, incerto: '`module` ausente em deploy' };

  // Sem --ref o gh usa o branch default do repo, que aqui e `dev`. Ref que nao e `dev` e
  // tratado como prod (conservador: bloqueia se nao houver beta atras).
  const ref = p.ref ?? 'dev';
  const envCampo = p.campos.env;
  const env = envCampo && envCampo !== 'default' ? envCampo : (ref === 'dev' ? 'beta' : 'prod');
  return { ...base, modulo: p.campos.module, env };
}

// Ofuscacao: um tokenizador de shell minimo, quote-aware, le o comando como o bash le as palavras:
// tira aspas (`"gh"` -> `gh`, `ru""n` -> `run`), `\x` vira `x`, e marca NAO LITERAL a palavra com
// `$`, crase, `{` ou `}` fora de aspas simples (barra fora de aspas simples tambem). Comandos se
// separam em `;`, `&&`, `||`, `|`, `&` e quebra de linha. O gate roda sobre a lista de palavras de
// cada comando (`comandoOfuscado`). Substitui a busca por regex de segmento: palavra com aspas
// escapava dela (sétima revisao). Linear: uma passada, sem backtracking.
const GH_QUALQUER = /(?<![\w-])gh(?:\.exe)?(?![\w-])/i; // palavra gh em qualquer lugar (limite de tamanho)
const GH_EXEC = /(?:^|[\\/])gh(?:\.exe)?$/i;   // executavel `gh`, `gh.exe`, com ou sem caminho (bruto)
const GH_VALOR_ATRIBUIDO = /=gh(?:\.exe)?$/i;  // `x=gh`, `alias g=gh`: o uso do gh depois some
const SUBCOMANDO_DE_DEPLOY = new Map([['workflow', 'run'], ['run', 'rerun']]);
// Subcomandos de `gh workflow`/`gh run` que nao disparam nem reexecutam nada.
const SUBCOMANDOS_SEGUROS = new Set(['list', 'view', 'enable', 'disable', 'watch', 'download', 'delete', 'cancel']);
const PALAVRAS_DE_DISPARO = new Set(['workflow', 'run', 'api']);

/** Quebra o comando em comandos e cada comando em palavras `{ valor, bruto, literal }`. */
function tokenizar(cmd) {
  const comandos = [];
  let atual = [];
  let palavra = null;
  let aspas = null; // null | "'" | '"'
  const garantir = () => { if (!palavra) palavra = { valor: '', bruto: '', literal: true }; };
  const acrescentar = (v, b, literal) => {
    garantir();
    palavra.valor += v;
    palavra.bruto += b;
    if (!literal) palavra.literal = false;
  };
  const fecharPalavra = () => { if (palavra) { atual.push(palavra); palavra = null; } };
  const fecharComando = () => { fecharPalavra(); if (atual.length) comandos.push(atual); atual = []; };
  const s = String(cmd);
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (aspas === "'") {
      if (c === "'") aspas = null;
      else acrescentar(c, c, true);
      continue;
    }
    if (aspas === '"') {
      if (c === '"') { aspas = null; continue; }
      if (c === '\\' && i + 1 < s.length && '$`"\\'.includes(s[i + 1])) {
        i += 1;
        acrescentar(s[i], `\\${s[i]}`, true);
        continue;
      }
      if (c === '$' || c === '`' || c === '{' || c === '}' || c === '\\') { acrescentar(c, c, false); continue; }
      acrescentar(c, c, true);
      continue;
    }
    if (c === "'" || c === '"') { aspas = c; garantir(); continue; }
    if (c === '\\') {
      if (i + 1 < s.length) { i += 1; acrescentar(s[i], `\\${s[i]}`, false); } else acrescentar('\\', '\\', false);
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') { fecharPalavra(); continue; }
    if (c === '\n' || c === ';') { fecharComando(); continue; }
    if (c === '&' || c === '|') { if (s[i + 1] === c) i += 1; fecharComando(); continue; }
    if (c === '$' || c === '`' || c === '{' || c === '}') { acrescentar(c, c, false); continue; }
    acrescentar(c, c, true);
  }
  fecharComando();
  return comandos;
}

/** Gate de ofuscacao sobre as palavras de UM comando. `true` = pergunta. */
function comandoOfuscado(ts) {
  let ultimoNaoLiteral = -1;
  ts.forEach((t, idx) => { if (!t.literal) ultimoNaoLiteral = idx; });
  // Palavra nao literal que nao e o executavel gh (que pode ter barra de caminho Windows).
  const naoLit = (t) => !t.literal && !GH_EXEC.test(t.bruto);
  const disparo = ts.findIndex((t) => t.literal && PALAVRAS_DE_DISPARO.has(t.valor));
  // Oitava revisao: prefixos (`sudo`, `nohup`, `xargs`, `exec`, `timeout 5`...) e executavel nao
  // literal (`"$G"`, `$(which gh)`) escondem o gh. Antes da primeira palavra de disparo, nada pode
  // ser nao literal; e se ha disparo e algo nao literal, tem de haver gh literal identificavel.
  if (disparo >= 0 && ts.slice(0, disparo).some(naoLit)) return true;
  if (disparo >= 0 && ts.some(naoLit) && !ts.some((t) => t.literal && GH_EXEC.test(t.bruto))) return true;
  for (let k = 0; k < ts.length; k += 1) {
    const t = ts[k];
    if (GH_VALOR_ATRIBUIDO.test(t.valor)) return true;
    if (!GH_EXEC.test(t.bruto)) continue;
    // `gh` como executavel. As duas palavras seguintes decidem: ofuscada, ausente ou flag antes = pergunta.
    const s1 = ts[k + 1];
    if (!s1 || !s1.literal || s1.valor.startsWith('-')) return true;
    const sub = SUBCOMANDO_DE_DEPLOY.get(s1.valor);
    if (sub === undefined) continue; // pr, api, list... fora do gate
    const s2 = ts[k + 2];
    if (!s2 || !s2.literal) return true; // `gh workflow ${R}un`, `gh "workflow" ru$()n`
    if (s2.valor === sub) return ultimoNaoLiteral > k; // deploy: qualquer palavra ofuscada depois pergunta
    if (!SUBCOMANDOS_SEGUROS.has(s2.valor)) return true; // subcomando desconhecido
  }
  return false;
}

function ehOfuscado(cmd) {
  const texto = String(cmd);
  if (texto.length > LIMITE_COMANDO) return GH_QUALQUER.test(texto);
  return tokenizar(texto).some(comandoOfuscado);
}

// Rerun de run re-executa o workflow original, inclusive um deploy de producao. Regra: so
// passa o run cujo workflow e `ci` em `.github/workflows/ci.yml` (allow-list). Qualquer outro
// workflow, e qualquer falha da consulta, pergunta (`ask`). O workflow e lido do GitHub
// (API de runs: `name` e `path`), nao do nome que o agente digita.
//
// Por que allow-list e nao deny-list (achado Codex P1 na PR #389): a versao que perguntava so
// para o workflow `deploy` deixava passar `break-glass-deploy-prod` (deploy de producao) e
// qualquer workflow novo. Lista de workflows que deployam envelhece sozinha; a lista do que
// e seguro (`ci`) nao.
//
// Mesma PR #389, segundo achado: `gh run rerun <id> --job <job>` resolve o rerun pelo
// job, nao pelo run posicional. Lendo so o run posicional, o hook consultava `ci` e
// liberava um job que pode ser de um run de deploy. Com `--job`, o run consultado e o
// que o GitHub devolve para o job (`actions/jobs/<id>.run_id`); o posicional, se houver,
// tambem e consultado. Falha em resolver o job pergunta.
const RERUN = /(?:^|[^\w-])gh(?:\.exe)?\s+run\s+rerun\b/i;
const RERUN_G = /(?:^|[^\w-])gh(?:\.exe)?\s+run\s+rerun\b([^;&|\n]*)/gi;
const RUN_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/actions\/runs\/\d+/;
// Rerun pela API REST nao passa por `gh run rerun`: `gh api -X POST repos/o/r/actions/runs/<id>/rerun`,
// `.../rerun-failed-jobs`, `.../actions/jobs/<id>/rerun`. Qualquer `gh api` com esse endpoint pergunta,
// sem consultar o workflow (o endpoint nao da o nome do workflow). Listagem GET (`actions/runs`) nao casa.
// Achado do revisor (PR A): esse caminho escapava do gate.
const GH_API = /(?:^|[^\w-])gh(?:\.exe)?\s+api\b/i;
const GH_API_G = /(?:^|[^\w-])gh(?:\.exe)?\s+api\b([^;&|\n]*)/gi;
const REST_RERUN = /\/actions\/(?:runs|jobs)\/\S*rerun/;
// Dispatch de workflow pela API REST (`gh api -X POST repos/o/r/actions/workflows/<arquivo|id>/dispatches`)
// cria um run novo. Achado do revisor (PR #389, item 4): o endpoint nao diz o ambiente, entao
// pergunta sempre, qualquer que seja o workflow (inclusive deploy.yml e break-glass).
const REST_DISPATCH = /\/actions\/workflows\/[^\s/]+\/dispatches/;

function ehRerunApi(texto) {
  return GH_API.test(texto) && REST_RERUN.test(texto);
}

function ehDispatchApi(texto) {
  return GH_API.test(texto) && REST_DISPATCH.test(texto);
}

// Achado do revisor (PR #389, item 2): `.` e `..` casam `[\w.-]+` e viram caminho fora do
// repo. Repo e `dono/nome` (dois segmentos), cada um so com `[\w.-]`, sem `.` nem `..`.
// `HOST/dono/nome` cai em pergunta: nao ha caso real que justifique libera-lo.
function repoValido(repo) {
  const partes = String(repo).split('/');
  return partes.length === 2 && partes.every((p) => /^[\w.-]+$/.test(p) && p !== '.' && p !== '..');
}

/**
 * Le cada `gh run rerun` do comando e devolve `{ alvo, repo, jobs, ilegivel }`. `alvo` e o id
 * numerico ou a URL do run posicional; `jobs` e a lista de valores de `--job`/`-j` (cada
 * um pode ser `''` se a flag veio sem valor); `repo` e `''` se `-R` veio sem valor e
 * `null` se a flag nao veio. `ilegivel` acusa flag desconhecida ou colada (`-Rowner/repo`,
 * `-j456`, `--foo`): o gate nao explica o comando, entao pergunta.
 */
function alvosDoRerun(cmd) {
  return formas(cmd).flatMap((texto) => [...texto.matchAll(RERUN_G)].map((m) => {
    const tokens = m[1].trim().split(/\s+/).filter(Boolean);
    let alvo = null;
    let repo = null;
    let ilegivel = false;
    const jobs = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const t = tokens[i];
      if (t === '-R' || t === '--repo') { repo = tokens[i + 1] ?? ''; i += 1; }
      else if (t === '-j' || t === '--job') { jobs.push(tokens[i + 1] ?? ''); i += 1; }
      else if (t.startsWith('--repo=')) repo = t.slice('--repo='.length);
      else if (t.startsWith('--job=')) jobs.push(t.slice('--job='.length));
      else if (t === '--failed' || t === '--debug') { /* flags booleanas conhecidas */ }
      else if (t.startsWith('-')) ilegivel = true;
      else if (alvo === null) alvo = t;
    }
    return { alvo, repo, jobs, ilegivel };
  }))
    // Duas formas do mesmo texto podem trazer o mesmo rerun: uma consulta por run basta.
    .filter((r, i, todos) => todos.findIndex((o) => JSON.stringify(o) === JSON.stringify(r)) === i);
}

const PERGUNTA_JOB = 'Nao consegui resolver o run de `gh run rerun --job`';
const CI_ARQUIVO = '.github/workflows/ci.yml';

// Allow-list (achado do revisor, PR #389, item 5): so passa o run cujo workflow tem `name: ci`
// E cujo ARQUIVO e `.github/workflows/ci.yml` (o GitHub pode anotar `@ref` no path).
// Nome que nao e lido do GitHub, ou arquivo ausente, nao passa.
function ehWorkflowCi(workflow) {
  const nome = workflow?.nome;
  const arquivo = workflow?.arquivo;
  if (nome !== 'ci' || typeof arquivo !== 'string') return false;
  return arquivo === CI_ARQUIVO || arquivo.startsWith(`${CI_ARQUIVO}@`);
}

/**
 * Decide o rerun. Devolve `null` para liberar, ou o motivo para perguntar.
 * `consultar(run, repo)` devolve `{ nome, arquivo }` do workflow do run (`nome` = `name`
 * do run, `arquivo` = `path`); `resolverRunDoJob(job, repo)` devolve o id do run que contem
 * o job. Qualquer excecao de qualquer um dos dois segue e o chamador pergunta (falha
 * fechada). So o workflow `ci` em `.github/workflows/ci.yml` passa (allow-list).
 */
function decidirRerun(cmd, consultar, resolverRunDoJob) {
  if (formas(cmd).some(ehRerunApi)) {
    return 'Rerun pela API REST (`gh api` em `actions/runs|jobs/.../rerun`) reexecuta um run; '
      + 'o endpoint nao diz o workflow, entao nao da para saber se e um deploy.';
  }
  if (formas(cmd).some(ehDispatchApi)) {
    return 'Dispatch de workflow pela API REST (`gh api .../actions/workflows/<x>/dispatches`) cria um run; '
      + 'o endpoint nao diz o ambiente, entao nao da para saber se e um deploy de producao.';
  }
  for (const { alvo, repo, jobs, ilegivel } of alvosDoRerun(cmd)) {
    if (ilegivel) {
      return 'Flag desconhecida ou colada ao valor em `gh run rerun` (ex.: `-Rowner/repo`, `-j456`, `--foo`): '
        + 'nao da para saber qual run e consultar.';
    }
    if (repo !== null && !repoValido(repo)) {
      return `Repo \`${repo}\` de \`gh run rerun\` nao e \`dono/nome\` valido (segmento vazio, \`.\` ou \`..\`), `
        + 'entao nao da para saber qual run e consultar.';
    }
    const runs = [];
    for (const job of jobs) {
      if (!/^\d+$/.test(job)) {
        return `${PERGUNTA_JOB} (sem id numerico em --job), entao nao da para saber se e um deploy.`;
      }
      const runDoJob = String(resolverRunDoJob(job, repo) ?? '');
      if (!/^\d+$/.test(runDoJob)) {
        return `${PERGUNTA_JOB} (job \`${job}\` nao devolveu run_id), entao nao da para saber se e um deploy.`;
      }
      runs.push(runDoJob);
    }
    if (alvo !== null || jobs.length === 0) {
      if (!alvo || !(/^\d+$/.test(alvo) || RUN_URL.test(alvo))) {
        return 'Nao consegui identificar o run de `gh run rerun` (sem id numerico nem URL de run), '
          + 'entao nao da para saber se e um deploy.';
      }
      runs.push(alvo);
    }
    for (const run of runs) {
      const workflow = consultar(run, repo);
      if (!ehWorkflowCi(workflow)) {
        return `Run \`${run}\` e do workflow \`${workflow?.nome}\` (arquivo \`${workflow?.arquivo}\`), nao \`ci\` em `
          + `\`${CI_ARQUIVO}\`: rerun reexecuta esse workflow e pode redeployar producao.`;
      }
    }
  }
  return null;
}

/**
 * `gh api` so libera leitura. Qualquer metodo que nao e GET (explicito com `-X`/`--method`,
 * ou implicito por `-f`/`-F`/`--field`/`--raw-field`/`--input`, que o gh converte em POST)
 * pergunta: pode criar run, cancelar ou mudar o Actions. Devolve o motivo ou `null`.
 */
function decidirApi(cmd) {
  for (const texto of formas(cmd)) {
    for (const m of texto.matchAll(GH_API_G)) {
      const tokens = m[1].trim().split(/\s+/).filter(Boolean);
      let metodo = null;
      let temCorpo = false;
      for (let i = 0; i < tokens.length; i += 1) {
        const t = tokens[i];
        if (t === '-X' || t === '--method') { metodo = tokens[i + 1] ?? ''; i += 1; }
        else if (t.startsWith('--method=')) metodo = t.slice('--method='.length);
        else if (t.startsWith('-X') && t.length > 2) metodo = t.slice(2);
        else if (/^-[fF]/.test(t) || /^--(?:field|raw-field|input)(?:=|$)/.test(t)) temCorpo = true;
      }
      const efetivo = (metodo ?? (temCorpo ? 'POST' : 'GET')).toUpperCase();
      if (efetivo !== 'GET') {
        return `\`gh api\` com metodo \`${efetivo}\`: escrita na API (pode disparar ou alterar run do Actions). `
          + 'O gate so libera leitura GET.';
      }
    }
  }
  return null;
}

// `dono/nome` do repo: `-R` quando veio (validado), senao o repo do cwd (`gh repo view`).
function nwoDoRepo(repo, cwd) {
  const nwo = repo ?? execFileSync('gh', ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner'], {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  if (!repoValido(nwo)) throw new Error(`repo invalido: "${nwo}"`);
  return nwo;
}

// Nome e ARQUIVO do workflow do run, da API de runs (`gh run view --json` nao traz o path).
// Alvo em URL traz o proprio repo; alvo numerico usa `-R` ou o repo do cwd.
function consultarWorkflow(alvo, repo, cwd) {
  const url = alvo.match(/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/actions\/runs\/(\d+)/);
  const nwo = url ? url[1] : nwoDoRepo(repo, cwd);
  if (!repoValido(nwo)) throw new Error(`repo invalido: "${nwo}"`);
  const id = url ? url[2] : alvo;
  const { name, path: arquivo } = JSON.parse(ghApi(`repos/${nwo}/actions/runs/${id}`, '{name, path}', cwd));
  if (!name) throw new Error('API de runs nao devolveu name do workflow');
  return { nome: name, arquivo };
}

// `gh run rerun --job <id>` reexecuta pelo job; o run dono do job e o que o GitHub
// devolve em `actions/jobs/<id>`. Sem `-R`, o repo e o do cwd (`gh repo view`).
function resolverRunDoJob(job, repo, cwd) {
  return ghApi(`repos/${nwoDoRepo(repo, cwd)}/actions/jobs/${job}`, '.run_id', cwd);
}

function moduloSemBeta(modulo, raiz) {
  const manifesto = JSON.parse(fs.readFileSync(path.join(raiz, '.github', 'deploy-manifest.json'), 'utf8'));
  const entrada = (manifesto.modules || []).find((x) => x.module === modulo);
  if (!entrada) throw new Error(`modulo "${modulo}" nao existe em .github/deploy-manifest.json`);
  return entrada.env_override === 'prod';
}

function ghApi(rota, jq, cwd) {
  return execFileSync('gh', ['api', rota, '--jq', jq], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function ultimoBetaComSucesso(modulo, cwd) {
  // Run de `pull_request` nunca deploya (`deploy=false` no build-matrix) e e a
  // maioria dos runs: pula-los corta a consulta de ~30 s para poucos segundos.
  //
  // SEM `?status=success` na URL, de proposito. Medido em 2026-09-23: com
  // `status=success&per_page=100` a API devolveu runs de 2026-09-04 no topo, e com
  // `per_page=5` os do dia — o filtro no servidor nao garante ordem nem janela.
  // Resultado: o hook leu o beta do `mesas` em `0c8531b` com um deploy de beta em
  // `0806233` terminado com sucesso minutos antes, e barrou producao sem motivo.
  // Filtrar `conclusion` e ordenar por `created_at` aqui nao depende disso.
  //
  // Paginado (achado do CodeRabbit na PR #333): uma pagina e 100 runs, e runs de PR
  // dominam — com mais de 100 runs recentes que nao deployam, o beta ficava fora da
  // janela e o hook barrava producao. Para ao juntar MAX_RUNS candidatos, ao chegar
  // numa pagina incompleta (fim da lista) ou no teto de paginas, que limita o custo.
  const runs = [];
  for (let pagina = 1; pagina <= MAX_PAGINAS; pagina += 1) {
    const lote = JSON.parse(ghApi(
      `repos/{owner}/{repo}/actions/workflows/deploy.yml/runs?per_page=100&page=${pagina}`,
      '[.workflow_runs[] | {id, head_sha, event, conclusion, created_at}]',
      cwd,
    ));
    runs.push(...lote.filter((r) => r.event !== 'pull_request' && r.conclusion === 'success'));
    if (lote.length < 100 || runs.length >= MAX_RUNS) break;
  }
  runs.sort((a, b) => b.created_at.localeCompare(a.created_at));
  runs.splice(MAX_RUNS);
  const alvo = `Deploy ${modulo} beta`;
  for (const { id, head_sha: sha } of runs) {
    const jobs = ghApi(
      `repos/{owner}/{repo}/actions/runs/${id}/jobs?per_page=100`,
      '.jobs[] | select(.conclusion == "success") | .name',
      cwd,
    ).split('\n');
    if (jobs.some((n) => n.endsWith(alvo))) return { run: id, sha };
  }
  return null;
}

/**
 * Decide o dispatch de deploy. Devolve `null` para liberar, ou `{ acao, motivo, modulo }`
 * com `acao` = `'deny'` (prod atras do beta) ou `'ask'` (nao da para ler o comando com
 * seguranca: campo nao literal, `-R` de outro repo, ambiente que nao e beta nem prod).
 * Libera so o que foi entendido e e positivamente beta/dev, `ci`, ou workflow seguro.
 * `consultar` e injetavel para a suite testar a decisao sem rede.
 */
function decidir(cmd, raiz, consultar) {
  // Decide pelo pior alvo: deny > ask > liberado. Um dispatch de prod sem beta bloqueia mesmo
  // que o outro seja beta; um dispatch nao entendido pede mesmo que o outro seja ci.
  let pior = null;
  for (const alvo of analisarTodos(cmd)) {
    const d = decidirAlvo(alvo, raiz, consultar);
    if (d?.acao === 'deny') return d;
    if (d && !pior) pior = d;
  }
  return pior;
}

function decidirAlvo(alvo, raiz, consultar) {
  const { modulo, env, incerto, repoExterno, naoDeploy } = alvo;
  if (incerto) return { acao: 'ask', modulo, motivo: `${incerto}. Sem ler o comando inteiro, nao da para saber se e deploy de producao.` };
  if (repoExterno) {
    return { acao: 'ask', modulo, motivo: '`-R` em `gh workflow run` aponta outro repo; o gate compara so o main e o beta deste repo.' };
  }
  if (naoDeploy) return null;
  if (env === 'beta' || env === 'dev') return null;
  if (env !== 'prod') return { acao: 'ask', modulo, motivo: `ambiente \`${env}\` nao e beta/dev nem prod: nao da para saber o alvo.` };
  if (moduloSemBeta(modulo, raiz)) return null;

  const { prod, beta, status } = consultar(modulo);
  if (!beta) {
    return { acao: 'deny', modulo, motivo: `Nenhum deploy de beta com sucesso do \`${modulo}\` nos ultimos ${MAX_RUNS} runs de deploy.yml. `
      + `Producao iria para \`${prod.slice(0, 7)}\` sem beta nenhum atras dele.` };
  }
  if (status === 'identical' || status === 'ahead') return null;
  return { acao: 'deny', modulo, motivo: `Beta do \`${modulo}\` esta em \`${beta.sha.slice(0, 7)}\` (run ${beta.run}); producao iria para `
    + `\`${prod.slice(0, 7)}\` (main). Compare main...beta = \`${status}\`: producao ficaria A FRENTE do beta.` };
}

/**
 * Decisao completa do comando, na ordem: comando grande com `gh` (pergunta sem regex),
 * rerun, API de escrita, deploy (prod = deny), e o que nao da para ler com seguranca
 * (ofuscado). Devolve `null` ou `{ acao, motivo, modulo, tipo }`.
 * Excecao na consulta do rerun pergunta; excecao na consulta de prod bloqueia.
 */
function decidirComando(command, raiz, deps) {
  if (String(command).length > LIMITE_COMANDO && GH_QUALQUER.test(command)) {
    // Acima do limite so se confia no deny: dispatch literal de prod sem beta continua bloqueado.
    let d = null;
    try { d = decidir(command, raiz, deps.consultarGH); } catch { d = null; }
    if (d?.acao === 'deny') return { ...d, tipo: 'deny' };
    return { acao: 'ask', tipo: 'ofuscado', motivo: `Comando com mais de ${LIMITE_COMANDO} caracteres citando \`gh\` sem dispatch de producao identificavel: acima do que o gate le com seguranca.` };
  }

  let motivoRerun = null;
  try {
    motivoRerun = decidirRerun(command, deps.consultarRun, deps.resolverJob);
  } catch (erro) {
    motivoRerun = `Nao consegui verificar o workflow do run: ${String(erro.message || erro).split('\n')[0]}`;
  }
  if (motivoRerun) return { acao: 'ask', tipo: 'rerun', motivo: motivoRerun };

  const motivoApi = decidirApi(command);
  if (motivoApi) return { acao: 'ask', tipo: 'api', motivo: motivoApi };

  let alvo = null;
  try {
    alvo = decidir(command, raiz, deps.consultarGH);
  } catch (erro) {
    const modulo = analisarComando(command)?.modulo;
    return { acao: 'deny', modulo, motivo: `Nao consegui verificar se o beta esta a frente de producao: ${String(erro.message || erro).split('\n')[0]}` };
  }
  if (alvo) return { ...alvo, tipo: alvo.acao };

  if (ehOfuscado(command)) {
    return { acao: 'ask', tipo: 'ofuscado', motivo: 'Comando cita `gh` com `$`, crase, barra invertida, `{` ou `}`: nao da para ler com seguranca se e rerun, dispatch ou deploy.' };
  }
  return null;
}

function consultarGitHub(modulo, cwd) {
  const prod = ghApi('repos/{owner}/{repo}/commits/main', '.sha', cwd);
  const beta = ultimoBetaComSucesso(modulo, cwd);
  const status = beta ? ghApi(`repos/{owner}/{repo}/compare/${prod}...${beta.sha}`, '.status', cwd) : null;
  return { prod, beta, status };
}

// `ask`, nao `deny`: o prompt do harness e o pedido de autorizacao ao mantenedor.
function perguntar(motivo, tipo) {
  console.log(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'ask',
      permissionDecisionReason:
        `[beta-antes-de-prod/${tipo}] ${motivo}\n\n`
        + 'Pode redeployar producao ou nao dar para verificar o alvo. Autorizacao e por acao, nominal '
        + '(AGENTS.md §Autorizacao); o contrato de deploy esta em docs/agents/deploy-flow.md. '
        + 'O prompt e o pedido ao mantenedor.',
    },
  }));
}

function bloquear(motivo, modulo) {
  console.log(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason:
        `[beta-antes-de-prod] ${motivo}\n\n`
        + `Deploye o beta primeiro e confira que terminou em success:\n`
        + `  gh workflow run deploy.yml --ref dev -f module=${modulo || '<modulo>'} -f mode=deploy -f env=beta\n`
        + `Depois reemita o deploy de producao. Deploy de beta tambem exige autorizacao nominal (AGENTS.md §Autorizacao).`,
    },
  }));
}

if (require.main === module) {
  lerPayload((raw) => {
    let command = '';
    try {
      command = JSON.parse(raw)?.tool_input?.command ?? '';
    } catch {
      process.exit(0); // payload ilegivel: nao ha comando para avaliar (ver cabecalho)
    }
    if (!command) process.exit(0);

    const raiz = process.env.CLAUDE_PROJECT_DIR || path.resolve(__dirname, '..', '..');
    const r = decidirComando(command, raiz, {
      consultarRun: (run, repo) => consultarWorkflow(run, repo, raiz),
      resolverJob: (job, repo) => resolverRunDoJob(job, repo, raiz),
      consultarGH: (m) => consultarGitHub(m, raiz),
    });
    if (r?.acao === 'ask') perguntar(r.motivo, r.tipo);
    else if (r?.acao === 'deny') bloquear(r.motivo, r.modulo);
    process.exit(0);
  });
}

module.exports = { analisarComando, decidir, decidirComando, decidirApi, alvosDoRerun, decidirRerun, repoValido, ehWorkflowCi, ehOfuscado };
