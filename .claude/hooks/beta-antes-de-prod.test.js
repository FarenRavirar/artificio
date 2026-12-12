// Suite do beta-antes-de-prod. Roda com: node beta-antes-de-prod.test.js
// Testa a decisao sem rede (consulta injetada). A verificacao contra o GitHub real
// e feita rodando o hook com o payload no stdin — ver o cabecalho do hook.
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { analisarComando, decidir, alvosDoRerun, decidirRerun } = require(path.join(__dirname, 'beta-antes-de-prod.js'));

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
  ['xargs', `echo deploy.yml | xargs -I{} gh workflow run {} --ref main -f module=mesas -f mode=deploy -f env=prod`, consulta('behind'), 'BLOQUEIA'],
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
];

let falhas = 0;
for (const [nome, cmd, consultar, esperado] of CASOS) {
  let obtido;
  try {
    obtido = decidir(cmd, RAIZ, consultar) ? 'BLOQUEIA' : 'PASSA';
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

if (analisarComando('gh workflow run deploy.yml -f module=mesas -f mode=deploy') !== null) {
  console.log('FALHA sem --ref deveria resolver dev/beta'); falhas += 1;
} else {
  console.log('ok    sem --ref resolve dev (beta)');
}

// --- rerun de run do workflow deploy: ask; outro workflow passa; falha da consulta = ask ---
// Cada fabrica devolve a consulta injetada: `workflowName` por run, ou lanca.
const mockWorkflow = (nome) => () => () => nome;
const mockFalha = () => () => { throw new Error('gh run view falhou'); };
const mockNaoChamar = () => () => { throw new Error('nao deveria consultar'); };
const mockEncadeado = () => { let n = 0; return () => (n++ === 0 ? 'ci' : 'deploy'); };
const RERUN_CASOS = [
  // [nome, comando, fabrica da consulta, esperado: 'ASK' | 'PASSA']
  ['rerun de run ci passa', 'gh run rerun 123456', mockWorkflow('ci'), 'PASSA'],
  ['rerun de run deploy pede aprovacao', 'gh run rerun 123456', mockWorkflow('deploy'), 'ASK'],
  ['rerun por URL de run deploy pede', 'gh run rerun https://github.com/FarenRavirar/artificio/actions/runs/123456', mockWorkflow('deploy'), 'ASK'],
  ['consulta falhando pede aprovacao', 'gh run rerun 123456', mockFalha, 'ASK'],
  ['rerun sem id pede aprovacao', 'gh run rerun', mockWorkflow('ci'), 'ASK'],
  ['rerun com id nao numerico pede', 'gh run rerun $RUN', mockWorkflow('ci'), 'ASK'],
  ['rerun --failed de deploy pede', 'gh run rerun --failed 123456', mockWorkflow('deploy'), 'ASK'],
  ['rerun de ci com --job nao confunde job com run', 'gh run rerun --job 42 123456', mockWorkflow('ci'), 'PASSA'],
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

// Mock da consulta registra o alvo e o repo: --job nao pode virar o id, -R deve ser repassado.
{
  const chamadas = [];
  decidirRerun('gh run rerun --job 42 -R FarenRavirar/outro 123456', (alvo, repo) => {
    chamadas.push({ alvo, repo });
    return 'ci';
  });
  const certo = chamadas.length === 1 && chamadas[0].alvo === '123456' && chamadas[0].repo === 'FarenRavirar/outro';
  if (!certo) falhas += 1;
  console.log(`${certo ? 'ok   ' : 'FALHA'} --job ignorado e -R repassado -> ${JSON.stringify(chamadas)}`);
}
if (alvosDoRerun('gh run rerun 9 --repo=a/b').length !== 1 || alvosDoRerun('gh run rerun 9 --repo=a/b')[0].repo !== 'a/b') {
  falhas += 1; console.log('FALHA --repo=valor nao lido');
} else console.log('ok    --repo=valor lido');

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

const total = CASOS.length + 2 + RERUN_CASOS.length + 4;
console.log(falhas === 0 ? `\n${total}/${total} OK` : `\n${falhas} FALHA(S)`);
process.exit(falhas === 0 ? 0 : 1);
