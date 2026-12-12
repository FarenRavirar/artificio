// Suite do beta-antes-de-prod. Roda com: node beta-antes-de-prod.test.js
// Testa a decisao sem rede (consulta injetada). A verificacao contra o GitHub real
// e feita rodando o hook com o payload no stdin — ver o cabecalho do hook.
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { analisarComando, decidir, decidirComando, alvosDoRerun, decidirRerun, repoValido, ehWorkflowCi, ehOfuscado } = require(path.join(__dirname, 'beta-antes-de-prod.js'));

const RAIZ = path.resolve(__dirname, '..', '..');
const PROD = '79cebf5c103af6b6627eafec5b0d1528a714b8ef';
const BETA_ATRAS = { run: '35633005300', sha: '2ba3ed7000000000000000000000000000000000' };
const consulta = (status, beta = BETA_ATRAS) => () => ({ prod: PROD, beta, status });
const nuncaConsulta = () => { throw new Error('nao deveria consultar o GitHub'); };

const CASOS = [
  // [nome, comando, consulta, esperado]
  ['incidente 2026-09-23: prod com beta atras', 'gh workflow run deploy.yml --ref main -f module=mesas -f mode=deploy -f env=prod', consulta('behind'), 'BLOQUEIA'],
  ['prod com beta igual', 'gh workflow run deploy.yml --ref main -f module=mesas -f mode=deploy -f env=prod', consulta('identical'), 'PASSA'],
  ['prod com beta a frente', 'gh workflow run deploy.yml --ref main -f module=mesas -f mode=deploy -f env=prod', consulta('ahead'), 'PASSA'],
  ['prod com beta divergente', 'gh workflow run deploy.yml --ref main -f module=mesas -f mode=deploy -f env=prod', consulta('diverged'), 'BLOQUEIA'],
  ['prod sem beta nenhum', 'gh workflow run deploy.yml --ref main -f module=mesas -f mode=deploy -f env=prod', consulta(null, null), 'BLOQUEIA'],
  ['prod por ref main sem env', 'gh workflow run deploy.yml --ref main -f module=site -f mode=deploy', consulta('behind'), 'BLOQUEIA'],
  ['prod com --field e aspas', 'gh workflow run "deploy.yml" --ref=main --field module=glossario --field mode=deploy --field env="prod"', consulta('behind'), 'BLOQUEIA'],
  ['prod dentro de cd &&', 'cd /c/projetos/artificio && gh workflow run deploy.yml --ref main -f module=downloads -f mode=deploy -f env=prod', consulta('behind'), 'BLOQUEIA'],
  ['break-glass', 'gh workflow run break-glass-deploy-prod.yml -f module=mesas -f confirm=BREAK_GLASS', consulta('behind'), 'BLOQUEIA'],
  ['deploy de beta', 'gh workflow run deploy.yml --ref dev -f module=mesas -f mode=deploy -f env=beta', nuncaConsulta, 'PASSA'],
  ['dev sem env resolve beta', 'gh workflow run deploy.yml --ref dev -f module=mesas -f mode=deploy', nuncaConsulta, 'PASSA'],
  ['mode=ci nao deploya', 'gh workflow run deploy.yml --ref main -f module=mesas -f mode=ci -f env=prod', nuncaConsulta, 'PASSA'],
  ['links nao tem beta', 'gh workflow run deploy.yml --ref main -f module=links -f mode=deploy -f env=prod', nuncaConsulta, 'PASSA'],
  ['accounts nao tem beta', 'gh workflow run deploy.yml --ref main -f module=accounts -f mode=deploy -f env=prod', nuncaConsulta, 'PASSA'],
  ['promote nao e deploy', 'gh workflow run promote-prod-fast-forward.yml --ref main -f confirm=PROMOTE_DEV_TO_MAIN', nuncaConsulta, 'PASSA'],
  ['gh run list', 'gh run list --workflow deploy.yml', nuncaConsulta, 'PASSA'],
  ['bash -lc aninhado', 'bash -lc "gh workflow run deploy.yml --ref main -f module=mesas -f mode=deploy -f env=prod"', consulta('behind'), 'BLOQUEIA'],
  // Achado do Codex na PR #333: prefixos de shell escondiam o comando do gate.
  ['atribuicao de variavel antes', 'GH_PROMPT_DISABLED=1 gh workflow run deploy.yml --ref main -f module=mesas -f mode=deploy -f env=prod', consulta('behind'), 'BLOQUEIA'],
  ['wrapper env com variavel', 'env GH_PROMPT_DISABLED=1 gh workflow run deploy.yml --ref main -f module=mesas -f mode=deploy -f env=prod', consulta('behind'), 'BLOQUEIA'],
  ['wrapper command', 'command gh workflow run deploy.yml --ref main -f module=mesas -f mode=deploy -f env=prod', consulta('behind'), 'BLOQUEIA'],
  // Segunda rodada do Codex na PR #333: opcoes dos wrappers.
  ['env -i', 'env -i gh workflow run deploy.yml --ref main -f module=mesas -f mode=deploy -f env=prod', consulta('behind'), 'BLOQUEIA'],
  ['sudo -u usuario', 'sudo -u deploy gh workflow run deploy.yml --ref main -f module=mesas -f mode=deploy -f env=prod', consulta('behind'), 'BLOQUEIA'],
  ['time -p', 'time -p gh workflow run deploy.yml --ref main -f module=mesas -f mode=deploy -f env=prod', consulta('behind'), 'BLOQUEIA'],
  // Custo aceito da deteccao sem parser: citar um deploy de producao tambem barra.
  ['echo citando deploy de prod (custo aceito)', 'echo "rode gh workflow run deploy.yml --ref main -f module=mesas -f mode=deploy -f env=prod depois"', consulta('behind'), 'BLOQUEIA'],
  // Terceira rodada do Codex na PR #333: executores de string.
  ['eval com string', `eval 'gh workflow run deploy.yml --ref main -f module=mesas -f mode=deploy -f env=prod'`, consulta('behind'), 'BLOQUEIA'],
  // Quarta revisao (item 2): workflow `{}` do xargs nao e literal -> ask (nao da para saber o alvo).
  ['xargs', `echo deploy.yml | xargs -I{} gh workflow run {} --ref main -f module=mesas -f mode=deploy -f env=prod`, consulta('behind'), 'ASK'],
  ['heredoc para sh', 'sh -s <<EOF\ngh workflow run deploy.yml --ref main -f module=mesas -f mode=deploy -f env=prod\nEOF', consulta('behind'), 'BLOQUEIA'],
  ['campo com aspas duplas', 'gh workflow run deploy.yml --ref main -f module="mesas" -f mode="deploy" -f env="prod"', consulta('behind'), 'BLOQUEIA'],
  ['citar deploy de BETA nao barra', 'echo "gh workflow run deploy.yml --ref dev -f module=mesas -f mode=deploy -f env=beta"', nuncaConsulta, 'PASSA'],
  ['caminho absoluto', '/usr/bin/gh workflow run deploy.yml --ref main -f module=mesas -f mode=deploy -f env=prod', consulta('behind'), 'BLOQUEIA'],
  ['gh.exe deploy de prod', 'gh.exe workflow run deploy.yml --ref main -f module=mesas -f mode=deploy -f env=prod', consulta('behind'), 'BLOQUEIA'],
  ['gh.exe com caminho Windows entre aspas', '"C:\\Program Files\\GitHub CLI\\gh.exe" workflow run deploy.yml --ref main -f module=mesas -f mode=deploy -f env=prod', consulta('behind'), 'BLOQUEIA'],
  ['GH.EXE em maiuscula deploy de prod', 'GH.EXE workflow run deploy.yml --ref main -f module=mesas -f mode=deploy -f env=prod', consulta('behind'), 'BLOQUEIA'],
  ['gh.exe deploy de beta passa', 'gh.exe workflow run deploy.yml --ref dev -f module=mesas -f mode=deploy -f env=beta', nuncaConsulta, 'PASSA'],
  ['depois de ; e quebra de linha', 'echo x;\ngh workflow run deploy.yml --ref main -f module=mesas -f mode=deploy -f env=prod', consulta('behind'), 'BLOQUEIA'],
  // Falso positivo real de 2026-09-23: o payload de teste do proprio hook.
  // Antes PASSA; desde a terceira rodada, custo aceito — teste do hook se faz por arquivo.
  ['texto dentro de string do printf (custo aceito)', `printf '%s' '{"tool_input":{"command":"gh workflow run deploy.yml --ref main -f module=site -f mode=deploy -f env=prod"}}' | node hook.js`, consulta('behind'), 'BLOQUEIA'],
  // Terceira revisao (item B): flags com valor antes do workflow posicional nao podem esconder o deploy.
  ['--ref antes do workflow (prod atras do beta)', 'gh workflow run --ref main deploy.yml -f module=mesas -f mode=deploy -f env=prod', consulta('behind'), 'BLOQUEIA'],
  ['--ref=main antes do workflow', 'gh workflow run --ref=main deploy.yml -f module=mesas -f mode=deploy -f env=prod', consulta('behind'), 'BLOQUEIA'],
  ['-R antes do workflow pede (repo externo)', 'gh workflow run -R owner/repo deploy.yml -f module=mesas -f mode=deploy -f env=prod', consulta('behind'), 'ASK'],
  ['-R depois do workflow pede (repo externo)', 'gh workflow run deploy.yml -R owner/repo -f module=mesas -f mode=deploy -f env=prod', consulta('behind'), 'ASK'],
  // Quarta revisao (item 3): -R aponta outro repo; nao da para comparar -> ask mesmo em beta.
  ['-R antes do workflow em beta pede', 'gh workflow run -R owner/repo deploy.yml -f module=mesas -f mode=deploy -f env=beta', nuncaConsulta, 'ASK'],
  // Campos mode/module/env com valor nao literal: pergunta, nunca `return null` (item B).
  ['-f mode com variavel pede', 'gh workflow run deploy.yml -f module=mesas -f mode=$M -f env=prod', consulta('behind'), 'ASK'],
  ['-f module com variavel pede', 'gh workflow run deploy.yml -f module=$MOD -f mode=deploy -f env=prod', consulta('behind'), 'ASK'],
  ['-f env com variavel pede', 'gh workflow run deploy.yml -f module=mesas -f mode=deploy -f env=$E', consulta('behind'), 'ASK'],
  ['-f env com chaves pede', 'gh workflow run deploy.yml -f module=mesas -f mode=deploy -f env=${E}', consulta('behind'), 'ASK'],
  ['-F module com variavel pede', 'gh workflow run deploy.yml -F module=$M -F mode=deploy -F env=prod', consulta('behind'), 'ASK'],
  ['--field mode com variavel pede', 'gh workflow run deploy.yml --field module=mesas --field mode=$M --field env=prod', consulta('behind'), 'ASK'],
  // Quarta revisao (item 2): workflow nao literal ($WF) nao e localizado -> ask.
  ['workflow com variavel pede', 'gh workflow run $WF -f module=mesas -f mode=deploy -f env=prod', consulta('behind'), 'ASK'],
  // Quarta revisao, B1: flags coladas. `-fmode=deploy` nao e lido -> ask, mesmo com env=prod.
  ['B1 flags coladas -fmode -fmodule -fenv pedem', 'gh workflow run deploy.yml -fmode=deploy -fmodule=mesas -fenv=prod', consulta('behind'), 'ASK'],
  ['B1 -Rowner/repo colado pede', 'gh workflow run -Rowner/repo deploy.yml -f module=mesas -f mode=deploy -f env=beta', nuncaConsulta, 'ASK'],
  ['B1 flag longa desconhecida pede', 'gh workflow run deploy.yml --json -f module=mesas -f mode=deploy -f env=beta', nuncaConsulta, 'ASK'],
  // Quarta revisao, B2: `-rmain` colado nao e lido como --ref.
  ['B2 -rmain colado pede', 'gh workflow run deploy.yml -rmain -f module=mesas -f mode=deploy', consulta('behind'), 'ASK'],
  // Quarta revisao, B3: workflow por ID numerico nao e localizado -> ask, mesmo com env=beta.
  ['B3 workflow por ID numerico pede', 'gh workflow run 12345 -f module=mesas -f mode=deploy -f env=beta', nuncaConsulta, 'ASK'],
  ['B3 workflow por ID numerico com prod pede', 'gh workflow run 12345 -f module=mesas -f mode=deploy -f env=prod', consulta('behind'), 'ASK'],
  // Quarta revisao, B4: xargs sem workflow na linha.
  ['B4 xargs gh workflow run sem workflow pede', 'echo deploy.yml | xargs gh workflow run -f module=mesas -f mode=deploy -f env=prod', consulta('behind'), 'ASK'],
  ['gh workflow run sem nada pede', 'gh workflow run', nuncaConsulta, 'ASK'],
  // Positivamente beta/dev ou ci passam; o resto nao.
  ['env=dev literal passa', 'gh workflow run deploy.yml -f module=mesas -f mode=deploy -f env=dev', nuncaConsulta, 'PASSA'],
  ['ref feature sem env vira prod (conservador)', 'gh workflow run deploy.yml --ref feature/x -f module=mesas -f mode=deploy', consulta('behind'), 'BLOQUEIA'],
  ['env desconhecido pede', 'gh workflow run deploy.yml -f module=mesas -f mode=deploy -f env=staging', nuncaConsulta, 'ASK'],
  ['deploy sem mode pede', 'gh workflow run deploy.yml -f module=mesas -f env=beta', nuncaConsulta, 'ASK'],
  ['mode desconhecido pede', 'gh workflow run deploy.yml -f module=mesas -f mode=rollback -f env=beta', nuncaConsulta, 'ASK'],
  ['workflow fora da lista pede', 'gh workflow run secret-scan.yml -f module=mesas', nuncaConsulta, 'ASK'],
  ['promote conhecido passa', 'gh workflow run promote-prod-fast-forward.yml --ref main -f confirm=PROMOTE_DEV_TO_MAIN', nuncaConsulta, 'PASSA'],
  ['ci conhecido passa', 'gh workflow run ci.yml --ref dev', nuncaConsulta, 'PASSA'],
  // Argumento extra depois do workflow nao muda a decisao: gh ja rejeita dois posicionais.
  ['prod literal com palavra depois ainda bloqueia', 'gh workflow run deploy.yml -f module=mesas -f mode=deploy -f env=prod depois', consulta('behind'), 'BLOQUEIA'],
  // Achado do revisor (PR #389, item 3): barra invertida no meio da palavra. Bash a descarta.
  ['r\\un no subcomando: gh workflow run com barra no meio', 'gh workflow r\\un deploy.yml --ref main -f module=mesas -f mode=deploy -f env=prod', consulta('behind'), 'BLOQUEIA'],
  ['ru\\n no fim de workflow run', 'gh workflow ru\\n deploy.yml --ref main -f module=mesas -f mode=deploy -f env=prod', consulta('behind'), 'BLOQUEIA'],
  ['g\\h no comando gh', 'g\\h workflow run deploy.yml --ref main -f module=mesas -f mode=deploy -f env=prod', consulta('behind'), 'BLOQUEIA'],
  // Quarta revisao (item 3): so passa o que foi entendido. `--ref d\ev` nao e literal -> ask.
  ['barra no valor de --ref pede', 'gh workflow run deploy.yml --ref d\\ev -f module=mesas -f mode=deploy -f env=beta', nuncaConsulta, 'ASK'],
];

let falhas = 0;
for (const [nome, cmd, consultar, esperado] of CASOS) {
  let obtido;
  try {
    const r = decidir(cmd, RAIZ, consultar);
    obtido = r ? (r.acao === 'ask' ? 'ASK' : 'BLOQUEIA') : 'PASSA';
  } catch (e) {
    obtido = `ERRO: ${e.message}`;
  }
  const ok = obtido === esperado;
  if (!ok) falhas += 1;
  console.log(`${ok ? 'ok   ' : 'FALHA'} ${nome} -> ${obtido}${ok ? '' : ` (esperado ${esperado})`}`);
}

// Modulo inexistente nao pode passar em silencio: o hook converte o erro em bloqueio.
try {
  decidir('gh workflow run deploy.yml --ref main -f module=xpto -f mode=deploy -f env=prod', RAIZ, consulta('identical'));
  console.log('FALHA modulo inexistente -> nao lancou'); falhas += 1;
} catch {
  console.log('ok    modulo inexistente -> lanca (vira bloqueio)');
}

if (analisarComando('gh workflow run deploy.yml -f module=mesas -f mode=deploy')?.env !== 'beta') {
  console.log('FALHA sem --ref deveria resolver dev/beta'); falhas += 1;
} else {
  console.log('ok    sem --ref resolve dev (beta)');
}

// --- rerun de run do workflow deploy: ask; outro workflow passa; falha da consulta = ask ---
// Cada fabrica devolve a consulta injetada: `workflowName` por run, ou lanca.
// Consulta devolve `{ nome, arquivo }` como o hook le da API de runs (`name`, `path`).
const CI_PATH = '.github/workflows/ci.yml';
const mockWorkflow = (nome, arquivo = `.github/workflows/${nome}.yml`) => () => () => ({ nome, arquivo });
const mockFalha = () => () => { throw new Error('gh run view falhou'); };
const mockNaoChamar = () => () => { throw new Error('nao deveria consultar'); };
const mockEncadeado = () => { let n = 0; return () => (n++ === 0 ? { nome: 'ci', arquivo: CI_PATH } : { nome: 'deploy', arquivo: '.github/workflows/deploy.yml' }); };
const RERUN_CASOS = [
  // [nome, comando, fabrica da consulta, esperado: 'ASK' | 'PASSA']
  ['rerun de run ci passa', 'gh run rerun 123456', mockWorkflow('ci'), 'PASSA'],
  ['rerun de run deploy pede aprovacao', 'gh run rerun 123456', mockWorkflow('deploy'), 'ASK'],
  // Allow-list (achado Codex P1 da PR #389): so `ci` passa; deploy de producao fora de `deploy` tambem pede.
  ['rerun de run break-glass-deploy-prod pede', 'gh run rerun 123456', mockWorkflow('break-glass-deploy-prod'), 'ASK'],
  ['rerun de workflow desconhecido pede', 'gh run rerun 123456', mockWorkflow('promote-prod-fast-forward'), 'ASK'],
  ['rerun por URL de run deploy pede', 'gh run rerun https://github.com/FarenRavirar/artificio/actions/runs/123456', mockWorkflow('deploy'), 'ASK'],
  ['consulta falhando pede aprovacao', 'gh run rerun 123456', mockFalha, 'ASK'],
  ['rerun sem id pede aprovacao', 'gh run rerun', mockWorkflow('ci'), 'ASK'],
  ['rerun com id nao numerico pede', 'gh run rerun $RUN', mockWorkflow('ci'), 'ASK'],
  ['rerun --failed de deploy pede', 'gh run rerun --failed 123456', mockWorkflow('deploy'), 'ASK'],
  ['rerun de deploy encadeado com ci pede', 'gh run rerun 1 && gh run rerun 2', mockEncadeado, 'ASK'],
  ['sem rerun nao consulta', 'gh run list --workflow deploy.yml', mockNaoChamar, 'PASSA'],
  // gh.exe, caminho e aspas: o mesmo `gh run rerun` tem de cair no mesmo gate.
  ['gh.exe rerun de ci passa', 'gh.exe run rerun 123456', mockWorkflow('ci'), 'PASSA'],
  ['gh.exe rerun de deploy pede', 'gh.exe run rerun 123456', mockWorkflow('deploy'), 'ASK'],
  ['gh.exe com aspas pede', '"gh.exe" run rerun 123456', mockWorkflow('deploy'), 'ASK'],
  ['caminho absoluto pede', '/usr/bin/gh run rerun 123456', mockWorkflow('deploy'), 'ASK'],
  ['caminho Windows com aspas pede', '"C:\\Program Files\\GitHub CLI\\gh.exe" run rerun 123456', mockWorkflow('deploy'), 'ASK'],
  ['GH.EXE em maiuscula pede', 'GH.EXE run rerun 123456', mockWorkflow('deploy'), 'ASK'],
  // API REST: o gate decide pelo endpoint, nao pelo workflow. mockWorkflow('ci') prova isso:
  // se a regra da API faltasse, o caso passaria.
  ['api POST runs/rerun pede mesmo com run ci', 'gh api -X POST repos/FarenRavirar/artificio/actions/runs/123456/rerun', mockWorkflow('ci'), 'ASK'],
  ['api rerun-failed-jobs pede', 'gh api -X POST repos/FarenRavirar/artificio/actions/runs/123456/rerun-failed-jobs', mockWorkflow('ci'), 'ASK'],
  ['api jobs/rerun pede', 'gh api -X POST repos/FarenRavirar/artificio/actions/jobs/42/rerun', mockWorkflow('ci'), 'ASK'],
  ['gh.exe api rerun pede', 'gh.exe api -X POST repos/o/r/actions/runs/1/rerun', mockWorkflow('ci'), 'ASK'],
  ['api listagem GET runs passa', 'gh api repos/FarenRavirar/artificio/actions/runs', mockWorkflow('deploy'), 'PASSA'],
  ['api GET de um run passa', 'gh api repos/o/r/actions/runs/123', mockWorkflow('deploy'), 'PASSA'],
  ['api GET de jobs de um run passa', 'gh api repos/o/r/actions/runs/123/jobs?per_page=100', mockWorkflow('deploy'), 'PASSA'],
  // Achado do revisor (PR #389, item 4): dispatch pela API REST pergunta, qualquer workflow.
  // mockWorkflow('ci') em todos: se a regra do dispatch faltasse, o caso passaria.
  ['api dispatch de deploy.yml pede', 'gh api -X POST repos/FarenRavirar/artificio/actions/workflows/deploy.yml/dispatches -f ref=dev', mockWorkflow('ci'), 'ASK'],
  ['api dispatch por id numerico pede', 'gh api -X POST repos/o/r/actions/workflows/12345/dispatches', mockWorkflow('ci'), 'ASK'],
  ['api dispatch de break-glass pede', 'gh api -X POST repos/o/r/actions/workflows/break-glass-deploy-prod.yml/dispatches', mockWorkflow('ci'), 'ASK'],
  ['api dispatch de ci tambem pede (qualquer workflow)', 'gh api -X POST repos/o/r/actions/workflows/ci.yml/dispatches', mockWorkflow('ci'), 'ASK'],
  ['gh.exe api dispatch pede', 'gh.exe api -X POST repos/o/r/actions/workflows/deploy.yml/dispatches', mockWorkflow('ci'), 'ASK'],
  ['api GET de workflow (sem dispatches) passa', 'gh api repos/o/r/actions/workflows/ci.yml', mockWorkflow('deploy'), 'PASSA'],
  // Achado do revisor (PR #389, item 3): barra invertida no meio do subcomando. Bash descarta a barra.
  ['rerun com barra no meio (re\\run) pede', 'gh run re\\run 123456', mockWorkflow('deploy'), 'ASK'],
  ['rerun com barra no meio de ci passa (ci lido da barra removida)', 'gh run re\\run 123456', mockWorkflow('ci'), 'PASSA'],
  ['g\\h run rerun de deploy pede', 'g\\h run rerun 123456', mockWorkflow('deploy'), 'ASK'],
  // Achado do revisor (PR #389, item 5): workflow ci so passa com arquivo ci.yml.
  ['nome ci mas arquivo deploy.yml pede', 'gh run rerun 123456', mockWorkflow('ci', '.github/workflows/deploy.yml'), 'ASK'],
  ['nome ci mas arquivo sem path pede', 'gh run rerun 123456', mockWorkflow('ci', null), 'ASK'],
  ['nome ci com arquivo ci.yml@ref passa', 'gh run rerun 123456', mockWorkflow('ci', `${CI_PATH}@refs/heads/dev`), 'PASSA'],
  ['arquivo ci.yml.bak nao e ci.yml', 'gh run rerun 123456', mockWorkflow('ci', '.github/workflows/ci.yml.bak'), 'ASK'],
  ['nome deploy com arquivo ci.yml pede', 'gh run rerun 123456', mockWorkflow('deploy', CI_PATH), 'ASK'],
  // Achado do revisor (PR #389, item 2): -R com segmento `.` ou `..` pede (mesmo com ci, prova que a regra do repo decide).
  ['-R com .. pede', 'gh run rerun 123456 -R ../x', mockWorkflow('ci'), 'ASK'],
  ['--repo com . pede', 'gh run rerun 123456 --repo=dono/./nome', mockWorkflow('ci'), 'ASK'],
  ['-R vazio pede', 'gh run rerun 123456 -R', mockWorkflow('ci'), 'ASK'],
  ['-R valido de ci passa (controle)', 'gh run rerun 123456 -R FarenRavirar/artificio', mockWorkflow('ci'), 'PASSA'],
];
for (const [nome, cmd, fabrica, esperado] of RERUN_CASOS) {
  let obtido;
  try {
    obtido = decidirRerun(cmd, fabrica()) ? 'ASK' : 'PASSA';
  } catch (e) {
    obtido = 'ASK'; // o main converte excecao da consulta em ask (falha fechada)
  }
  const ok = obtido === esperado;
  if (!ok) falhas += 1;
  console.log(`${ok ? 'ok   ' : 'FALHA'} ${nome} -> ${obtido}${ok ? '' : ` (esperado ${esperado})`}`);
}

// --job (achado Codex P1 da PR #389): o run consultado e o que o GitHub devolve para o job.
// Cada caso: [nome, comando, mapa run->workflow, resolucao do job (valor | Error), esperado].
// `visto` registra os runs que chegaram a consulta, para provar qual run foi lido.
const JOB_CASOS = [
  ['--job de run deploy pede', 'gh run rerun --job 456', { 111: 'deploy' }, '111', 'ASK'],
  ['--job de run ci passa', 'gh run rerun --job 456', { 111: 'ci' }, '111', 'PASSA'],
  ['--job com resolucao falhando pede', 'gh run rerun --job 456', {}, new Error('gh api 404'), 'ASK'],
  ['--job com run_id vazio pede', 'gh run rerun --job 456', {}, '', 'ASK'],
  ['--job sem id numerico pede', 'gh run rerun --job abc', {}, '111', 'ASK'],
  ['--job sem valor pede', 'gh run rerun --job', {}, '111', 'ASK'],
  ['--job=456 forma com igual pede se deploy', 'gh run rerun --job=456', { 111: 'deploy' }, '111', 'ASK'],
  ['-j456 forma colada pede se deploy', 'gh run rerun -j456', { 111: 'deploy' }, '111', 'ASK'],
  ['--job de ci com run posicional de deploy pede', 'gh run rerun 222 --job 456', { 111: 'ci', 222: 'deploy' }, '111', 'ASK'],
  ['--job de deploy com run posicional de ci pede', 'gh run rerun 222 --job 456', { 111: 'deploy', 222: 'ci' }, '111', 'ASK'],
  ['--job de ci com run posicional de ci passa', 'gh run rerun 222 --job 456', { 111: 'ci', 222: 'ci' }, '111', 'PASSA'],
  ['--job com workflow break-glass pede', 'gh run rerun --job 456', { 111: 'break-glass-deploy-prod' }, '111', 'ASK'],
  ['--job com workflow desconhecido pede', 'gh run rerun --job 456', { 111: 'promote-prod-fast-forward' }, '111', 'ASK'],
  // Achado do revisor (PR #389, item 1): `--job` repetido. Cada job e resolvido e consultado;
  // `resolucao` aqui e um mapa job -> run (job sem entrada devolve undefined e cai em pergunta).
  ['--job repetido: segundo job de deploy pede', 'gh run rerun --job 111 --job 222', { 111: 'ci', 222: 'deploy' }, { 111: '111', 222: '222' }, 'ASK'],
  ['--job repetido: todos ci passam', 'gh run rerun --job 111 --job 222', { 111: 'ci', 222: 'ci' }, { 111: '111', 222: '222' }, 'PASSA'],
  ['--job repetido: segundo job sem run_id pede', 'gh run rerun --job 111 --job 222', { 111: 'ci' }, { 111: '111', 222: '' }, 'ASK'],
  ['--job repetido: segundo sem id numerico pede', 'gh run rerun --job 111 --job abc', { 111: 'ci' }, { 111: '111' }, 'ASK'],
  ['--job repetido: segundo sem valor pede', 'gh run rerun --job 111 --job', { 111: 'ci' }, { 111: '111' }, 'ASK'],
  ['-j repetido com deploy pede', 'gh run rerun -j 111 -j 222', { 111: 'ci', 222: 'deploy' }, { 111: '111', 222: '222' }, 'ASK'],
  // Achado do revisor (PR #389, item 5): --job de run ci com arquivo de outro workflow pede.
  ['--job de nome ci com arquivo deploy.yml pede', 'gh run rerun --job 456', { 111: { nome: 'ci', arquivo: '.github/workflows/deploy.yml' } }, '111', 'ASK'],
  // Achado do revisor (PR #389, item 2): repo invalido pede ANTES de resolver o job (ci passaria se resolvesse).
  ['--job com -R ../x pede', 'gh run rerun --job 456 -R ../x', { 111: 'ci' }, '111', 'ASK'],
];
for (const [nome, cmd, mapa, resolucao, esperado] of JOB_CASOS) {
  const visto = [];
  // Mapa aceita nome do workflow (string, arquivo deduzido) ou `{ nome, arquivo }` pronto.
  const consultar = (run) => {
    visto.push(run);
    const v = mapa[run];
    return typeof v === 'string' ? { nome: v, arquivo: `.github/workflows/${v}.yml` } : v;
  };
  const resolverRun = (job) => {
    if (resolucao instanceof Error) throw resolucao;
    return typeof resolucao === 'object' ? resolucao[job] : resolucao;
  };
  let obtido;
  try {
    obtido = decidirRerun(cmd, consultar, resolverRun) ? 'ASK' : 'PASSA';
  } catch (e) {
    obtido = 'ASK'; // o main converte excecao de consulta/resolucao em ask (falha fechada)
  }
  const ok = obtido === esperado;
  if (!ok) falhas += 1;
  console.log(`${ok ? 'ok   ' : 'FALHA'} ${nome} -> ${obtido} (consultou ${JSON.stringify(visto)})${ok ? '' : ` (esperado ${esperado})`}`);
}

// Resolucao do job recebe o job e o -R; o run devolvido e o que vai para a consulta.
{
  const chamadas = [];
  const consultados = [];
  decidirRerun('gh run rerun --job 42 -R FarenRavirar/outro',
    (run, repo) => { consultados.push({ run, repo }); return 'ci'; },
    (job, repo) => { chamadas.push({ job, repo }); return '999'; });
  const certo = chamadas.length === 1 && chamadas[0].job === '42' && chamadas[0].repo === 'FarenRavirar/outro'
    && consultados.length === 1 && consultados[0].run === '999' && consultados[0].repo === 'FarenRavirar/outro';
  if (!certo) falhas += 1;
  console.log(`${certo ? 'ok   ' : 'FALHA'} --job resolvido com -R repassado e run do job consultado -> ${JSON.stringify({ chamadas, consultados })}`);
}
if (alvosDoRerun('gh run rerun 9 --repo=a/b').length !== 1 || alvosDoRerun('gh run rerun 9 --repo=a/b')[0].repo !== 'a/b') {
  falhas += 1; console.log('FALHA --repo=valor nao lido');
} else console.log('ok    --repo=valor lido');

// --job repetido: TODOS os valores sao lidos e cada run do job e consultado (achado do revisor, item 1).
{
  const visto = [];
  const r = decidirRerun('gh run rerun --job 111 --job 222',
    (run) => { visto.push(run); return { nome: 'ci', arquivo: CI_PATH }; },
    (job) => job);
  const certo = r === null && JSON.stringify(visto) === '["111","222"]'
    && alvosDoRerun('gh run rerun --job 111 --job 222')[0].jobs.join(',') === '111,222';
  if (!certo) falhas += 1;
  console.log(`${certo ? 'ok   ' : 'FALHA'} --job repetido lido e cada run consultado -> ${JSON.stringify(visto)}`);
}

// repoValido (achado do revisor, item 2): `dono/nome` passa; `.`, `..`, vazio e 1 ou 3 segmentos nao.
const REPO_CASOS = [
  ['dono/nome', true], ['FarenRavirar/artificio', true], ['dono/nome.git', true],
  ['../x', false], ['dono/..', false], ['./x', false], ['dono/.', false], ['dono/./nome', false],
  ['', false], ['dono', false], ['a/b/c', false], ['dono/nome;rm', false],
];
for (const [repo, esperado] of REPO_CASOS) {
  const ok = repoValido(repo) === esperado;
  if (!ok) falhas += 1;
  console.log(`${ok ? 'ok   ' : 'FALHA'} repoValido("${repo}") -> ${repoValido(repo)} (esperado ${esperado})`);
}

// ehWorkflowCi (achado do revisor, item 5): `ci` com arquivo `ci.yml` passa; resto nao.
const CI_CASOS = [
  [{ nome: 'ci', arquivo: CI_PATH }, true],
  [{ nome: 'ci', arquivo: `${CI_PATH}@refs/heads/dev` }, true],
  [{ nome: 'ci', arquivo: '.github/workflows/deploy.yml' }, false],
  [{ nome: 'deploy', arquivo: CI_PATH }, false],
  [{ nome: 'ci', arquivo: undefined }, false],
  [undefined, false],
  [{ nome: 'ci', arquivo: '.github/workflows/ci.yml.bak' }, false],
];
for (const [workflow, esperado] of CI_CASOS) {
  const ok = ehWorkflowCi(workflow) === esperado;
  if (!ok) falhas += 1;
  console.log(`${ok ? 'ok   ' : 'FALHA'} ehWorkflowCi(${JSON.stringify(workflow)}) -> ${ehWorkflowCi(workflow)} (esperado ${esperado})`);
}

// Ponta a ponta pelo stdin, sem rede: `gh run rerun` sem id nao chama a API e tem de pedir aprovacao.
{
  const hook = path.join(__dirname, 'beta-antes-de-prod.js');
  const saida = spawnSync(process.execPath, [hook], {
    input: JSON.stringify({ tool_input: { command: 'gh run rerun' } }), encoding: 'utf8',
  }).stdout;
  const ok = saida.includes('"permissionDecision":"ask"') && saida.includes('Autorizacao');
  if (!ok) falhas += 1;
  console.log(`${ok ? 'ok   ' : 'FALHA'} stdin: rerun sem id -> ask com motivo (${saida.slice(0, 80)})`);
}

// Ponta a ponta pelo stdin para a API REST: decide sem rede (pergunta antes de consultar).
{
  const hook = path.join(__dirname, 'beta-antes-de-prod.js');
  const saida = spawnSync(process.execPath, [hook], {
    input: JSON.stringify({ tool_input: { command: 'gh api -X POST repos/o/r/actions/runs/123/rerun' } }), encoding: 'utf8',
  }).stdout;
  const ok = saida.includes('"permissionDecision":"ask"') && saida.includes('API REST');
  if (!ok) falhas += 1;
  console.log(`${ok ? 'ok   ' : 'FALHA'} stdin: api rerun -> ask com motivo (${saida.slice(0, 80)})`);
}

// Ponta a ponta pelo stdin para dispatch REST: pergunta antes de consultar (achado do revisor, item 4).
{
  const hook = path.join(__dirname, 'beta-antes-de-prod.js');
  const saida = spawnSync(process.execPath, [hook], {
    input: JSON.stringify({ tool_input: { command: 'gh api -X POST repos/o/r/actions/workflows/deploy.yml/dispatches -f ref=dev' } }), encoding: 'utf8',
  }).stdout;
  const ok = saida.includes('"permissionDecision":"ask"') && saida.includes('Dispatch de workflow');
  if (!ok) falhas += 1;
  console.log(`${ok ? 'ok   ' : 'FALHA'} stdin: dispatch REST -> ask com motivo (${saida.slice(0, 80)})`);
}

// --- decidirComando: a decisao completa (rerun, dispatch, prod, ofuscado). Terceira revisao, itens A-D. ---
const WF_CI = { nome: 'ci', arquivo: CI_PATH };
const WF_DEPLOY = { nome: 'deploy', arquivo: '.github/workflows/deploy.yml' };
const DEPS = (consultarRun = () => WF_CI, consultarGH = consulta('behind')) => ({
  consultarRun, resolverJob: (job) => job, consultarGH,
});
const FALHA_CONSULTA = () => { throw new Error('gh api 500'); };
const DC_CASOS = [
  // [nome, comando, deps, esperado: 'ASK' | 'BLOQUEIA' | 'PASSA']
  // Ofuscacao de `gh`: pergunta, sem enumerar variantes (item A).
  ["gh $'run' rerun (ofuscado com aspas ANSI)", "gh $'run' rerun 123456", DEPS(), 'ASK'],
  ['gh $"api" com dispatches', 'gh $"api" -X POST repos/o/r/actions/workflows/deploy.yml/dispatches', DEPS(), 'ASK'],
  ["gh $'api' com dispatches", "gh $'api' -X POST repos/o/r/actions/workflows/deploy.yml/dispatches", DEPS(), 'ASK'],
  ["gh $'workflow' run deploy.yml env=prod", "gh $'workflow' run deploy.yml -f module=mesas -f mode=deploy -f env=prod", DEPS(), 'ASK'],
  ['x=gh; $x run rerun', 'x=gh; $x run rerun 123456', DEPS(), 'ASK'],
  ['G=gh; ${G} run rerun', 'G=gh; ${G} run rerun 123456', DEPS(), 'ASK'],
  ['rerun com \\-\\-job', 'gh run rerun \\-\\-job 111', DEPS(), 'ASK'],
  ['rerun com \\-j', 'gh run rerun \\-j 111', DEPS(), 'ASK'],
  ['rerun com \\-R other/repo', 'gh run rerun 123456 \\-R other/repo', DEPS(), 'ASK'],
  // Caminho Windows do executavel: a barra dele e o caso legitimo (item A, medido).
  ['caminho Windows entre aspas, rerun de ci passa', '"C:\\Program Files\\GitHub CLI\\gh.exe" run rerun 1', DEPS(), 'PASSA'],
  ['caminho Windows entre aspas, rerun de deploy pede', '"C:\\Program Files\\GitHub CLI\\gh.exe" run rerun 1', DEPS(() => WF_DEPLOY), 'ASK'],
  ['caminho Windows com \\-\\-job pede', '"C:\\Program Files\\GitHub CLI\\gh.exe" run rerun \\-\\-job 1', DEPS(), 'ASK'],
  ['caminho Windows sem aspas, prod atras do beta bloqueia', 'C:\\tools\\gh.exe workflow run deploy.yml --ref main -f module=mesas -f mode=deploy -f env=prod', DEPS(), 'BLOQUEIA'],
  // Sem `gh` ou sem caractere suspeito: o gate nao pergunta.
  ['echo com $ sem gh passa', 'echo $HOME', DEPS(), 'PASSA'],
  ['gh normal sem caractere suspeito passa', 'gh run list --workflow deploy.yml', DEPS(), 'PASSA'],
  ['rerun de ci legitimo passa', 'gh run rerun 123456', DEPS(), 'PASSA'],
  ['rerun de deploy pede', 'gh run rerun 123456', DEPS(() => WF_DEPLOY), 'ASK'],
  // Deny vence o ofuscado: prod literal atras do beta bloqueia mesmo com `$` em outro lugar.
  ['$ em outro segmento e prod atras do beta: bloqueia', 'echo $HOME && gh workflow run deploy.yml --ref main -f module=mesas -f mode=deploy -f env=prod', DEPS(), 'BLOQUEIA'],
  // Dispatch REST e falhas de consulta: pergunta (rerun) ou bloqueia (prod), falha fechada.
  ['dispatch REST de deploy.yml pede', 'gh api -X POST repos/o/r/actions/workflows/deploy.yml/dispatches', DEPS(), 'ASK'],
  ['falha de consulta do rerun pede', 'gh run rerun 123456', DEPS(FALHA_CONSULTA), 'ASK'],
  ['falha de consulta de prod bloqueia', 'gh workflow run deploy.yml --ref main -f module=mesas -f mode=deploy -f env=prod', DEPS(undefined, FALHA_CONSULTA), 'BLOQUEIA'],
  // Ofuscado nao consulta o GitHub: pergunta sem rede.
  ["ofuscado pergunta sem consultar", "gh $'run' rerun 123456", DEPS(() => { throw new Error('nao deveria consultar'); }, nuncaConsulta), 'ASK'],
  // Custo aceito: `{` num `gh api --jq` pede. Fail closed.
  // Quinta revisao (item 2): `gh api` GET com `{` no --jq nao pede: decide pela estrutura, nao por `{`.
  ['gh api GET com { no jq passa', "gh api repos/o/r/actions/runs --jq '.x | {a}'", DEPS(), 'PASSA'],
  // Quarta revisao: `gh api` so libera GET. Metodo implicito por -f/-F/--input, colado ou explicito, pede.
  ['gh api DELETE de actions pede', 'gh api -X DELETE repos/o/r/actions/runs/1', DEPS(), 'ASK'],
  ['gh api -f implica POST e pede', 'gh api -f x=y repos/o/r/git/refs', DEPS(), 'ASK'],
  ['gh api -XPOST colado pede', 'gh api -XPOST repos/o/r/git/refs', DEPS(), 'ASK'],
  ['gh api --method=PUT pede', 'gh api --method=PUT repos/o/r/x', DEPS(), 'ASK'],
  ['gh api -fx=1 colado implica corpo e pede', 'gh api -fx=1 repos/o/r/git/refs', DEPS(), 'ASK'],
  ['gh api --input implica corpo e pede', 'gh api --input body.json repos/o/r/git/refs', DEPS(), 'ASK'],
  ['gh api GET de actions passa', 'gh api repos/o/r/actions/runs?per_page=5', DEPS(), 'PASSA'],
  ['gh api -X GET com -f passa', 'gh api -X GET repos/o/r/actions/runs -f per_page=5', DEPS(), 'PASSA'],
  // Quarta revisao: rerun com flag colada ou desconhecida pergunta (o gate nao explica o comando).
  ['rerun -Rowner/repo colado pede', 'gh run rerun 123456 -Rowner/repo', DEPS(), 'ASK'],
  ['rerun -j456 colado pede (mesmo com ci)', 'gh run rerun -j456', DEPS(), 'ASK'],
  ['rerun com flag desconhecida pede', 'gh run rerun 123456 --foo', DEPS(), 'ASK'],
  ['rerun --failed de ci passa', 'gh run rerun 123456 --failed', DEPS(), 'PASSA'],
  // Quarta revisao, B10 e limites aceitos (documentados no cabecalho): o gate nao ve esses casos.
  // Quinta revisao, item 2: falsos positivos reproduzidos pelo revisor. Rotina sem prompt.
  ['FP heredoc no corpo do gh pr create passa', "gh pr create --title t --body \"$(cat <<'EOF'\nlinha com {chave} e $var\nEOF\n)\"", DEPS(), 'PASSA'],
  ['FP crase no corpo do gh pr create passa', 'gh pr create --title t --body "use `gh run list`"', DEPS(), 'PASSA'],
  ['FP gh api GET com {} no --jq passa', 'gh api repos/o/r/pulls/1/comments --jq ".[] | {body}"', DEPS(), 'PASSA'],
  ['FP gh run view com {} no --jq passa', 'gh run view 123 --json conclusion --jq "{c: .conclusion}"', DEPS(), 'PASSA'],
  ['gh pr view/checks com $ passam', 'gh pr view $PR --json body --jq "{b: .body}" && gh pr checks $PR', DEPS(), 'PASSA'],
  ['gh run list/watch com $ passam', 'gh run list --json x --jq "{x}" && gh run watch $ID', DEPS(), 'PASSA'],
  ['gh workflow list/view com $ passam', 'gh workflow view ci.yml --yaml $X && gh workflow list --jq "{n}"', DEPS(), 'PASSA'],
  // Sensiveis: subcomando ofuscado, gh sem subcomando, variavel chamando comando de deploy.
  ["gh $'run' rerun pede", "gh $'run' rerun 123456", DEPS(), 'ASK'],
  ['gh $"api" com dispatches pede', 'gh $"api" -X POST repos/o/r/actions/workflows/deploy.yml/dispatches', DEPS(), 'ASK'],
  ['x=gh; $x run rerun pede', 'x=gh; $x run rerun 123456', DEPS(), 'ASK'],
  ['G=gh; ${G} run rerun pede', 'G=gh; ${G} run rerun 123456', DEPS(), 'ASK'],
  ['$x run rerun sozinho pede (chamada por variavel)', '$x run rerun 123456', DEPS(), 'ASK'],
  ['rerun com \\-\\-job pede', 'gh run rerun \\-\\-job 111', DEPS(), 'ASK'],
  ['workflow run beta com $ em outro segmento passa','gh workflow run deploy.yml -f module=mesas -f mode=deploy -f env=beta && echo $HOME', DEPS(), 'PASSA'],
  // Sexta revisao: subcomando ofuscado em `gh workflow`/`gh run` pede, mesmo com prod sem beta.
  ['sexta: gh workflow ${R}un com prod pede', 'R=r; gh workflow ${R}un deploy.yml -f module=mesas -f mode=deploy -f env=prod', DEPS(), 'ASK'],
  ['sexta: gh workflow ru$()n com prod pede', 'gh workflow ru$()n deploy.yml -f module=mesas -f mode=deploy -f env=prod', DEPS(), 'ASK'],
  ["sexta: gh workflow r$'un' com prod pede", "gh workflow r$'un' deploy.yml -f module=mesas -f mode=deploy -f env=prod", DEPS(), 'ASK'],
  ['sexta: gh workflow r`echo un` com prod pede', 'gh workflow r`echo un` deploy.yml -f module=mesas -f mode=deploy -f env=prod', DEPS(), 'ASK'],
  ['sexta: gh $(echo workflow) run com prod pede', 'gh $(echo workflow) run deploy.yml -f module=mesas -f mode=deploy -f env=prod', DEPS(), 'ASK'],
  // Oitava revisao: executavel nao literal atras de prefixo (sudo, nohup, xargs, exec, timeout, nice) pede.
  ['oitava: sudo "$G" workflow run com prod pede', 'sudo "$G" workflow run deploy.yml -f module=mesas -f mode=deploy -f env=prod', DEPS(), 'ASK'],
  ['oitava: nohup "$G" workflow run com prod pede', 'nohup "$G" workflow run deploy.yml -f module=mesas -f mode=deploy -f env=prod', DEPS(), 'ASK'],
  ['oitava: xargs "$G" workflow run com prod pede', 'xargs "$G" workflow run deploy.yml -f module=mesas -f mode=deploy -f env=prod', DEPS(), 'ASK'],
  ['oitava: sudo $(which gh) workflow run com prod pede', 'sudo $(which gh) workflow run deploy.yml -f module=mesas -f mode=deploy -f env=prod', DEPS(), 'ASK'],
  ['oitava: exec "$G" workflow run com prod pede', 'exec "$G" workflow run deploy.yml -f module=mesas -f mode=deploy -f env=prod', DEPS(), 'ASK'],
  ['oitava: timeout 5 "$G" workflow run com prod pede', 'timeout 5 "$G" workflow run deploy.yml -f module=mesas -f mode=deploy -f env=prod', DEPS(), 'ASK'],
  ['oitava: nice "$G" run rerun 1 pede', 'nice "$G" run rerun 1', DEPS(), 'ASK'],
  ['oitava: prefixo com gh literal passa (sudo gh run list)', 'sudo gh run list --json x --jq "{x}"', DEPS(), 'PASSA'],
  ['oitava: prefixo com gh literal e deploy beta passa', 'sudo gh workflow run deploy.yml -f module=mesas -f mode=deploy -f env=beta', DEPS(), 'PASSA'],
  // Setima revisao: aspas nao escondem o subcomando. O tokenizador le como o bash.
  ['setima: "gh" workflow ${R}un com prod pede', '"gh" workflow ${R}un deploy.yml -f module=mesas -f mode=deploy -f env=prod', DEPS(), 'ASK'],
  ['setima: "gh" $(echo workflow) run com prod pede', '"gh" $(echo workflow) run deploy.yml -f module=mesas -f mode=deploy -f env=prod', DEPS(), 'ASK'],
  ['setima: gh $(echo workflow) run com prod pede (caso exato)', 'gh $(echo workflow) run deploy.yml -f module=mesas -f mode=deploy -f env=prod', DEPS(), 'ASK'],
  ['setima: gh "workflow" "run" com prod bloqueia (aspas removidas, literal)', 'gh "workflow" "run" deploy.yml -f module=mesas -f mode=deploy -f env=prod', DEPS(undefined, consulta('behind')), 'BLOQUEIA'],
  ["setima: 'gh' workflow run com prod bloqueia", "'gh' workflow run deploy.yml -f module=mesas -f mode=deploy -f env=prod", DEPS(undefined, consulta('behind')), 'BLOQUEIA'],
  ['setima: g"h" workflow run com prod bloqueia', 'g"h" workflow run deploy.yml -f module=mesas -f mode=deploy -f env=prod', DEPS(undefined, consulta('behind')), 'BLOQUEIA'],
  ['setima: gh "ru"n rerun com ci passa', 'gh "ru"n rerun 123456', DEPS(), 'PASSA'],
  ['setima: gh "ru"n rerun de deploy pede', 'gh "ru"n rerun 123456', DEPS(() => WF_DEPLOY), 'ASK'],
  ["setima: gh 'run' rerun com ci passa", "gh 'run' rerun 123456", DEPS(), 'PASSA'],
  ['setima: "gh" run list passa', '"gh" run list --json x --jq "{x}"', DEPS(), 'PASSA'],
  ['setima: "gh" "api" GET passa', '"gh" "api" repos/o/r/pulls --jq ".[] | {body}"', DEPS(), 'PASSA'],
  // Sexta revisao: subcomando ofuscado em `gh workflow`/`gh run` pede, mesmo com prod sem beta.
  ['sexta: gh workflow list com $ passa', 'gh workflow list --jq "{n: .name}" && gh workflow view ci.yml', DEPS(), 'PASSA'],
  ['sexta: subcomando desconhecido de gh run pede', 'gh run frobnicate 123', DEPS(), 'ASK'],
  // Sexta revisao, limite de 20000 caracteres: deny se o dispatch de prod sem beta e identificavel; senao ask.
  ['sexta: comando longo com prod sem beta bloqueia', 'gh workflow run deploy.yml -f module=mesas -f mode=deploy -f env=prod' + ' ; true'.repeat(4000), DEPS(), 'BLOQUEIA'],
  ['sexta: comando longo sem dispatch pede', 'gh run list ' + 'x '.repeat(12000), DEPS(), 'ASK'],
  ['sexta: comando longo com beta pede (nao da para confiar o resto)', 'gh workflow run deploy.yml -f module=mesas -f mode=deploy -f env=beta' + ' ; true'.repeat(4000), DEPS(), 'ASK'],
  ['B10 printf octal sem a palavra gh: limite aceito, passa', "printf '\\147h workflow run deploy.yml -f module=mesas -f mode=deploy -f env=prod' | sh", DEPS(), 'PASSA'],
  ['curl direto ao dispatch: limite aceito, passa', 'curl -X POST https://api.github.com/repos/o/r/actions/workflows/deploy.yml/dispatches', DEPS(), 'PASSA'],
  // A definicao `alias g=gh` pede (gh sem subcomando). O uso de `g` sozinho nao casa: limite aceito.
  ['alias g=gh pede (definicao); uso de g nao casa', 'alias g=gh; g workflow run deploy.yml -f module=mesas -f mode=deploy -f env=prod', DEPS(), 'ASK'],
  // Quinta revisao, item 1: varios dispatches no mesmo comando. Decide pelo pior alvo.
  ['multi &&: ci e prod sem beta depois bloqueia', 'gh workflow run ci && gh workflow run deploy.yml -f module=mesas -f mode=deploy -f env=prod', DEPS(), 'BLOQUEIA'],
  ['multi ;: ci e prod sem beta depois bloqueia', 'gh workflow run ci; gh workflow run deploy.yml -f module=mesas -f mode=deploy -f env=prod', DEPS(), 'BLOQUEIA'],
  ['multi ||: ci e prod sem beta depois bloqueia', 'gh workflow run ci || gh workflow run deploy.yml -f module=mesas -f mode=deploy -f env=prod', DEPS(), 'BLOQUEIA'],
  ['multi |: ci e prod sem beta depois bloqueia', 'gh workflow run ci | gh workflow run deploy.yml -f module=mesas -f mode=deploy -f env=prod', DEPS(), 'BLOQUEIA'],
  ['multi &: ci e prod sem beta depois bloqueia', 'gh workflow run ci & gh workflow run deploy.yml -f module=mesas -f mode=deploy -f env=prod', DEPS(), 'BLOQUEIA'],
  ['multi quebra de linha: ci e prod sem beta depois bloqueia', 'gh workflow run ci\ngh workflow run deploy.yml -f module=mesas -f mode=deploy -f env=prod', DEPS(), 'BLOQUEIA'],
  ['multi: break-glass no segundo bloqueia', 'gh workflow run ci; gh workflow run break-glass-deploy-prod.yml -f module=mesas -f confirm=BREAK_GLASS', DEPS(), 'BLOQUEIA'],
  ['multi: prod com beta ok no segundo passa', 'gh workflow run ci && gh workflow run deploy.yml -f module=mesas -f mode=deploy -f env=prod', DEPS(undefined, consulta('identical')), 'PASSA'],
  ['multi: beta e ci passam', 'gh workflow run ci && gh workflow run deploy.yml -f module=mesas -f mode=deploy -f env=beta', DEPS(), 'PASSA'],
  ['multi: incerto no segundo pede (mesmo com ci)', 'gh workflow run ci && gh workflow run deploy.yml -f module=mesas -f mode=$M -f env=beta', DEPS(), 'ASK'],
];
let dcFalhas = 0;
for (const [nome, cmd, deps, esperado] of DC_CASOS) {
  let obtido;
  try {
    const r = decidirComando(cmd, RAIZ, deps);
    obtido = r ? (r.acao === 'ask' ? 'ASK' : 'BLOQUEIA') : 'PASSA';
  } catch (e) {
    obtido = `ERRO: ${e.message}`;
  }
  const ok = obtido === esperado;
  if (!ok) { falhas += 1; dcFalhas += 1; }
  console.log(`${ok ? 'ok   ' : 'FALHA'} ${nome} -> ${obtido}${ok ? '' : ` (esperado ${esperado})`}`);
}

// ehOfuscado isolado: o caminho Windows do executavel sai antes do teste; `gh` precisa ser palavra.
const OFUSC_CASOS = [
  ['gh run rerun 1', false],
  ['"C:\\Program Files\\GitHub CLI\\gh.exe" run rerun 1', false],
  ['gh.exe run rerun 1', false],
  ['gh $x run', true],
  ['x=gh; $x', true],
  ['gh run rerun \\-j 1', true],
  ['echo $HOME', false],
  ['ghost $x', false],
];
for (const [cmd, esperado] of OFUSC_CASOS) {
  const ok = ehOfuscado(cmd) === esperado;
  if (!ok) falhas += 1;
  console.log(`${ok ? 'ok   ' : 'FALHA'} ehOfuscado(${JSON.stringify(cmd)}) -> ${ehOfuscado(cmd)} (esperado ${esperado})`);
}

// Os itens --job e -R da terceira revisao viram ask na propria decisao de rerun (sem consultar).
{
  const visto = [];
  const r = decidirComando('gh run rerun --job 111 --job 222', RAIZ, DEPS((run) => { visto.push(run); return WF_CI; }));
  const certo = r === null && JSON.stringify(visto) === '["111","222"]';
  if (!certo) falhas += 1;
  console.log(`${certo ? 'ok   ' : 'FALHA'} decidirComando: --job repetido consulta os dois runs -> ${JSON.stringify(visto)}`);
}

// Quarta revisao, item 4 (ReDoS): entrada grande com `gh` pergunta sem varrer as regex, e entrada
// de tamanho medio nao pode levar a segundos. Limite de tempo folgado (1 s) para nao ser flaky.
{
  const ataqueGrande = 'gh ' + '"C:\\'.repeat(30000); // ~120 KB, acima do LIMITE_COMANDO
  const t0 = Date.now();
  const rGrande = decidirComando(ataqueGrande, RAIZ, DEPS());
  const msGrande = Date.now() - t0;
  const okGrande = rGrande?.acao === 'ask' && msGrande < 1000;
  if (!okGrande) falhas += 1;
  console.log(`${okGrande ? 'ok   ' : 'FALHA'} ReDoS: 120 KB com gh pergunta em ${msGrande} ms (limite 1000 ms)`);

  // Sexta revisao: linear em palavras com gh (antes 890 ms com 6600 repeticoes).
  const t3 = Date.now();
  decidirComando('gh '.repeat(6600), RAIZ, DEPS());
  const msGh = Date.now() - t3;
  const okGh = msGh < 1000;
  if (!okGh) falhas += 1;
  console.log(`${okGh ? 'ok   ' : 'FALHA'} ReDoS: 'gh '.repeat(6600) termina em ${msGh} ms (limite 1000 ms)`);

  const ataqueMedio = 'gh ' + '"C:\\'.repeat(3000); // ~12 KB, abaixo do limite: passa pelas regex com limite de caracteres
  const t1 = Date.now();
  decidirComando(ataqueMedio, RAIZ, DEPS());
  const msMedio = Date.now() - t1;
  const okMedio = msMedio < 1000;
  if (!okMedio) falhas += 1;
  console.log(`${okMedio ? 'ok   ' : 'FALHA'} ReDoS: 12 KB com gh termina em ${msMedio} ms (limite 1000 ms)`);

  const t2 = Date.now();
  const semGh = decidirComando('"C:\\'.repeat(30000), RAIZ, DEPS());
  const msSemGh = Date.now() - t2;
  const okSemGh = semGh === null && msSemGh < 1000;
  if (!okSemGh) falhas += 1;
  console.log(`${okSemGh ? 'ok   ' : 'FALHA'} ReDoS: 120 KB sem gh passa em ${msSemGh} ms (limite 1000 ms)`);
}

const total = CASOS.length + 2 + RERUN_CASOS.length + JOB_CASOS.length + 4 + 1 + REPO_CASOS.length + CI_CASOS.length + 1
  + DC_CASOS.length + OFUSC_CASOS.length + 1 + 4;
console.log(falhas === 0 ? `\n${total}/${total} OK` : `\n${falhas} FALHA(S)`);
process.exit(falhas === 0 ? 0 : 1);
