'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { decidir, subagentesAtivos } = require('./bloquear-commit-com-subagente.js');

const SESSAO = 'sessao-teste';
// Relógio real: decidir() lê Date.now(), então os jsonl são datados a partir dele.
const AGORA = Date.now();

// Monta <raiz>/<projeto>/<sessao>/subagents/ com um par meta+jsonl por subagente.
function montar(subagentes, sessao = SESSAO) {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'bloqueio-commit-'));
  const dir = path.join(raiz, 'C--projeto', sessao, 'subagents');
  fs.mkdirSync(dir, { recursive: true });
  for (const [id, { finished, minutosAtras, description = `agente ${id}` }] of Object.entries(subagentes)) {
    const meta = { agentType: 'executor', description, ...(finished ? { finished: true } : {}) };
    fs.writeFileSync(path.join(dir, `agent-${id}.meta.json`), JSON.stringify(meta));
    const jsonl = path.join(dir, `agent-${id}.jsonl`);
    fs.writeFileSync(jsonl, '{}\n');
    const quando = new Date(AGORA - minutosAtras * 60_000);
    fs.utimesSync(jsonl, quando, quando);
  }
  return raiz;
}

const principal = (command, extra = {}) => ({ tool_name: 'Bash', tool_input: { command }, session_id: SESSAO, ...extra });

test('commit na conversa principal com subagente ativo é negado em pt-BR', () => {
  const raiz = montar({ a1: { minutosAtras: 1, description: 'Corrigir lint' } });
  const motivo = decidir(principal('git commit -F - <<EOF'), raiz);
  assert.ok(motivo, 'deveria negar');
  assert.match(motivo, /subagente\(s\) ativo\(s\)/);
  assert.match(motivo, /"Corrigir lint"/);
  assert.match(motivo, /Não faça git commit/);
});

test('rtk git commit e commit após && também são pegos', () => {
  const raiz = montar({ a1: { minutosAtras: 1 } });
  assert.ok(decidir(principal('rtk git commit -m x'), raiz));
  assert.ok(decidir(principal('git add . && git commit -m x'), raiz));
  assert.ok(decidir(principal('git -C "C:/a b" commit -m x'), raiz));
});

test('sem subagente ativo, commit passa', () => {
  const raiz = montar({ a1: { finished: true, minutosAtras: 1 } });
  assert.strictEqual(decidir(principal('git commit -m x'), raiz), null);
});

test('subagente parado há mais de 30 min (sem finished) não conta como ativo', () => {
  const raiz = montar({ velho: { minutosAtras: 31 } });
  assert.strictEqual(decidir(principal('git commit -m x'), raiz), null);
});

test('subagente recente sem finished conta como ativo', () => {
  const raiz = montar({ recente: { minutosAtras: 29 } });
  assert.ok(decidir(principal('git commit -m x'), raiz));
});

test('sessão sem pasta de subagentes passa', () => {
  const raiz = montar({ a1: { minutosAtras: 1 } }, 'outra-sessao');
  assert.strictEqual(decidir(principal('git commit -m x'), raiz), null);
});

test('chamada de subagente (agent_id) não é tratada aqui', () => {
  const raiz = montar({ a1: { minutosAtras: 1 } });
  assert.strictEqual(decidir(principal('git commit -m x', { agent_id: 'abc' }), raiz), null);
});

test('git push, status e comandos que só citam commit passam', () => {
  const raiz = montar({ a1: { minutosAtras: 1 } });
  for (const c of ['git push', 'git status', 'git log --oneline', 'rg "git commit" AGENTS.md', 'git commit-graph write']) {
    assert.strictEqual(decidir(principal(c), raiz), null, c);
  }
});

test('ferramenta que não é shell passa', () => {
  const raiz = montar({ a1: { minutosAtras: 1 } });
  assert.strictEqual(decidir({ tool_name: 'Edit', tool_input: { command: 'git commit' }, session_id: SESSAO }, raiz), null);
});

test('session_id com caminho ou traversal não lê fora da raiz', () => {
  const raiz = montar({ a1: { minutosAtras: 1 } });
  assert.deepStrictEqual(subagentesAtivos('../' + SESSAO, raiz, AGORA), []);
  assert.deepStrictEqual(subagentesAtivos('', raiz, AGORA), []);
  assert.deepStrictEqual(subagentesAtivos(undefined, raiz, AGORA), []);
});

test('meta ilegível ou raiz inexistente falham aberto', () => {
  const raiz = montar({ a1: { minutosAtras: 1 } });
  fs.writeFileSync(path.join(raiz, 'C--projeto', SESSAO, 'subagents', 'agent-a1.meta.json'), '{não é json');
  assert.deepStrictEqual(subagentesAtivos(SESSAO, raiz, AGORA), []);
  assert.deepStrictEqual(subagentesAtivos(SESSAO, path.join(raiz, 'nao-existe'), AGORA), []);
});
