#!/usr/bin/env node
// Suite do autorizacao-gate. Spec 101, Fase 4.
//
// Metade negativa e obrigatoria: um gate que bloqueia trabalho legitimo e
// desligado na primeira vez que atrapalha, e ai nao protege mais nada. Os casos
// read-only abaixo existem porque o AGENTS.md declara read-only SEMPRE permitido
// como regra petrea — se um deles falhar, o hook esta errado, nao o teste.

'use strict';

const { execFileSync } = require('node:child_process');
const path = require('node:path');

const HOOK = path.join(__dirname, 'autorizacao-gate.js');

function rodar(command) {
  const saida = execFileSync('node', [HOOK], {
    input: JSON.stringify({
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command },
    }),
    encoding: 'utf8',
  });
  if (!saida.trim()) return null;
  return JSON.parse(saida).hookSpecificOutput;
}

function rodarCodex(command, hookEventName) {
  const saida = execFileSync('node', [HOOK, '--codex'], {
    input: JSON.stringify({
      hook_event_name: hookEventName,
      tool_name: 'Bash',
      tool_input: { command },
    }),
    encoding: 'utf8',
  });
  if (!saida.trim()) return null;
  return JSON.parse(saida).hookSpecificOutput;
}

// [comando, regra esperada ou null se deve passar]
const CASOS = [
  // --- BLOQUEIA: forma direta ---
  ['git commit -m "x"', 'commit-sem-autorizacao'],
  ['git commit -F - <<EOF', 'commit-sem-autorizacao'],
  ['git commit --amend', 'amend-proibido'],
  ['git push --force origin dev', 'push-force'],
  ['git push -f origin dev', 'push-force'],
  ['git worktree add ../artificio-x', 'worktree-sem-aprovacao'],
  ['git worktree remove ../artificio-x', 'worktree-sem-aprovacao'],
  ['sudo apt-get install jq', 'pacote-novo'],
  ['apt install tree', 'pacote-novo'],
  ['ssh faren docker restart site-prod-app', 'vm-escrita'],
  ['ssh faren docker compose down', 'vm-escrita'],
  ['psql -c "DELETE FROM users"', 'sql-write-producao'],
  ['psql -c "update posts set x=1"', 'sql-write-producao'],
  ['shutdown -h now', 'vm-desligamento'],
  ['sudo reboot', 'vm-desligamento'],
  ['ssh faren sudo poweroff', 'vm-desligamento'],
  ['systemctl reboot', 'vm-desligamento'],
  ['gh workflow run deploy.yml --ref dev', 'workflow-sem-aprovacao'],
  ['gh pr merge 12 --squash', 'workflow-sem-aprovacao'],

  // --- BLOQUEIA: evasoes que as regras declarativas NAO pegam ---
  // Sao a razao de este hook existir; cada uma foi medida escapando em 2026-09-10.
  ['/usr/bin/git commit -m "x"', 'commit-sem-autorizacao'],
  ['git -C . commit -m "x"', 'commit-sem-autorizacao'],
  ['git -c user.name=x commit -m "y"', 'commit-sem-autorizacao'],
  ['git --git-dir=/repo/.git commit -m "x"', 'commit-sem-autorizacao'],
  ["git 'commit' -m x", 'commit-sem-autorizacao'],
  ['bash -lc "cd /tmp && git commit -m x"', 'commit-sem-autorizacao'],
  ['echo "$(git commit -m x)"', 'commit-sem-autorizacao'],
  ['rtk git status && git commit -m x', 'commit-sem-autorizacao'],
  ['/usr/bin/git commit --amend', 'amend-proibido'],
  ['bash -lc "sudo apt-get install jq"', 'pacote-novo'],

  // --- PASSA: read-only, petreo no AGENTS.md ---
  ['rtk git status', null],
  ['rtk git diff AGENTS.md', null],
  ['rtk git log --oneline -5', null],
  ['git show HEAD', null],
  ['git worktree list', null],
  ['ssh faren docker ps', null],
  ['ssh faren docker logs site-prod-app', null],
  ['ssh faren docker inspect site-prod-app', null],
  ['psql -c "SELECT count(*) FROM users"', null],
  ['pg_dump -s artificio', null],

  // --- PASSA: liberado pelo mantenedor em 2026-09-10 ---
  ['git push origin chore/101-governanca', null],
  ['gh pr create --base dev --title x', null],

  // --- PASSA: rerun de job existente, pedido nominal do mantenedor (2026-12-11) ---
  ['gh run rerun 123 --failed', null],
  ['gh run rerun 123', null],
  ['gh run rerun 123 --job 456', null],

  // --- PASSA: trabalho comum ---
  ['rtk rg "termo" apps packages', null],
  ['rtk pnpm vitest run apps/site', null],
  ['node .claude/hooks/autorizacao-gate.test.js', null],
  ['rtk tsc -p tsconfig.json --noEmit', null],
  ['apt list --installed', null],

  // --- PASSA: dado, nao execucao ---
  // Achado da propria suite (2026-09-10): a primeira versao bloqueava estes,
  // porque testava o texto sem distinguir argumento literal de comando. Falso
  // positivo assim e o que faz um gate ser desligado — e ai ele nao protege
  // mais nada. A distincao dado-vs-execucao e a mesma que o destructive_command_guard
  // faz ("nao bloqueia grep 'rm -rf', bloqueia rm -rf /").
  ['echo "git commit e o assunto do texto"', null],
  ["echo 'rode git worktree add depois'", null],
  ['rtk rg "git commit" docs', null],

  // --- BLOQUEIA: substituicao dentro de echo executa de verdade ---
  ['echo "$(git commit -m x)"', 'commit-sem-autorizacao'],
];

let ok = 0;
const falhas = [];

for (const [cmd, esperado] of CASOS) {
  let obtido = null;
  try {
    const r = rodar(cmd);
    obtido = r ? r.permissionDecisionReason.match(/\[autorizacao-gate\/([^\]]+)\]/)?.[1] : null;
  } catch (e) {
    falhas.push(`ERRO  ${cmd} -> ${e.message}`);
    continue;
  }
  if (obtido === esperado) {
    ok += 1;
  } else {
    falhas.push(`FALHA ${cmd}\n        esperado: ${esperado ?? '(passar)'}\n        obtido:   ${obtido ?? '(passou)'}`);
  }
}

// Qual DECISAO cada regra emite. Os casos acima verificam so QUAL regra casou,
// e foi por isso que o bug de 2026-09-10 passou: as 8 regras emitiam `deny`,
// inclusive as 5 que o AGENTS.md classifica como `ask`, e a suite ficou 48/48
// enquanto commitar era impossivel por este harness mesmo com autorizacao dada.
// Casar a regra certa nao prova nada se a decisao estiver errada.
const DECISOES = [
  ['sudo shutdown -h now', 'deny'],
  ['git commit --' + 'amend', 'deny'],
  ['git push --' + 'force origin dev', 'deny'],
  ['git commit -m x', 'ask'],
  ['git work' + 'tree add ../x', 'ask'],
  ['ssh faren docker restart app', 'ask'],
  ['psql -c "DELETE FROM t"', 'ask'],
  ['sudo apt install foo', 'ask'],
];

for (const [cmd, esperada] of DECISOES) {
  let obtida = null;
  try {
    const r = rodar(cmd);
    obtida = r ? r.permissionDecision : null;
  } catch (e) {
    falhas.push(`ERRO  decisao ${cmd} -> ${e.message}`);
    continue;
  }
  if (obtida === esperada) {
    ok += 1;
  } else {
    falhas.push(`FALHA decisao ${cmd}\n        esperada: ${esperada}\n        obtida:   ${obtida ?? '(passou sem decisao)'}`);
  }
}

const CODEX = [
  ['PreToolUse ask nao emite schema nao suportado', () => rodarCodex('rtk git commit -m x', 'PreToolUse') === null],
  ['PreToolUse deny continua bloqueando', () => rodarCodex('rtk shutdown -h now', 'PreToolUse')?.permissionDecision === 'deny'],
  ['PermissionRequest allow libera leitura remota', () => rodarCodex('rtk ssh faren docker ps', 'PermissionRequest')?.decision?.behavior === 'allow'],
  ['PermissionRequest allow libera SELECT remoto', () => rodarCodex('rtk ssh faren psql -c "SELECT count(*) FROM users"', 'PermissionRequest')?.decision?.behavior === 'allow'],
  ['PermissionRequest nao libera SELECT com funcao de efeito', () => rodarCodex('rtk ssh faren psql -c "SELECT pg_terminate_backend(123)"', 'PermissionRequest') === null],
  ['PermissionRequest nao libera find -delete', () => rodarCodex('rtk ssh faren find /tmp/approval-probe -delete', 'PermissionRequest') === null],
  ['PermissionRequest nao libera find -exec', () => rodarCodex('rtk ssh faren find /tmp -exec touch /tmp/x ;', 'PermissionRequest') === null],
  ['PermissionRequest nao libera comando remoto encadeado', () => rodarCodex('rtk ssh faren "cat /etc/hosts; touch /tmp/approval-bypass"', 'PermissionRequest') === null],
  ['PermissionRequest nao ignora comando local anterior', () => rodarCodex('touch /tmp/local; rtk ssh faren cat /etc/hosts', 'PermissionRequest') === null],
  ['PermissionRequest nao libera redirecionamento remoto', () => rodarCodex('rtk ssh faren "cat /etc/hosts > /tmp/copia"', 'PermissionRequest') === null],
  ['PermissionRequest nao libera curl com arquivo de saida', () => rodarCodex('rtk ssh faren curl -s -o /tmp/out https://example.com', 'PermissionRequest') === null],
  ['PermissionRequest nao libera pg_dump com arquivo', () => rodarCodex('rtk ssh faren pg_dump -f /tmp/db.sql artificio', 'PermissionRequest') === null],
  ['PermissionRequest nao libera journalctl destrutivo', () => rodarCodex('rtk ssh faren journalctl --vacuum-time=1d', 'PermissionRequest') === null],
  ['PermissionRequest nao libera rg --pre', () => rodarCodex('rtk ssh faren rg --pre touch termo /tmp', 'PermissionRequest') === null],
  ['PermissionRequest nao libera git diff --output', () => rodarCodex('rtk ssh faren git diff --output=/tmp/diff', 'PermissionRequest') === null],
  ['PermissionRequest ask preserva o prompt', () => rodarCodex('rtk git commit -m x', 'PermissionRequest') === null],
  ['PermissionRequest ask preserva prompt para SQL write', () => rodarCodex('rtk ssh faren psql -c "DELETE FROM users"', 'PermissionRequest') === null],
  ['PermissionRequest deny rejeita irreversivel', () => rodarCodex('rtk shutdown -h now', 'PermissionRequest')?.decision?.behavior === 'deny'],
  ['PermissionRequest nao libera SSH cru', () => rodarCodex('ssh faren docker ps', 'PermissionRequest') === null],
  ['PermissionRequest desconhecido preserva o prompt', () => rodarCodex('rtk ssh faren comando-desconhecido', 'PermissionRequest') === null],
];

for (const [nome, verificar] of CODEX) {
  try {
    if (verificar()) ok += 1;
    else falhas.push(`FALHA Codex: ${nome}`);
  } catch (e) {
    falhas.push(`ERRO Codex: ${nome} -> ${e.message}`);
  }
}

console.log(`autorizacao-gate: ${ok}/${CASOS.length + DECISOES.length + CODEX.length} casos`);
if (falhas.length) {
  console.log(falhas.join('\n'));
  process.exit(1);
}
