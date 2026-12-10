'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { decidir } = require('./mostrar-entrega.js');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mostrar-entrega-'));
test.after(() => fs.rmSync(DIR, { recursive: true, force: true }));

const user = (texto) => ({ type: 'user', message: { role: 'user', content: texto } });
const resultado = () => ({
  type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', content: 'ok' }] },
});
const assistente = (...blocos) => ({ type: 'assistant', message: { role: 'assistant', content: blocos } });
const texto = (t) => ({ type: 'text', text: t });
const usaExecutor = { type: 'tool_use', name: 'Agent', input: { subagent_type: 'executor' } };
const usaExplore = { type: 'tool_use', name: 'Agent', input: { subagent_type: 'Explore' } };

let n = 0;
// Grava o transcript (uma linha por entrada) e devolve o caminho.
function transcript(linhas) {
  n += 1;
  const arq = path.join(DIR, `t${n}.jsonl`);
  fs.writeFileSync(arq, linhas.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n'));
  return arq;
}

const ENTREGA_COMPLETA = 'Executor: ajudante. git diff: 2 arquivos. Testes: 3 pass, 0 fail.';

test('rodada com executor e entrega completa passa', () => {
  const t = transcript([user('faça o ajuste'), assistente(usaExecutor), resultado(), assistente(texto(ENTREGA_COMPLETA))]);
  assert.strictEqual(decidir({ transcript_path: t }), null);
});

test('rodada com executor sem diff cobra e aponta o que falta', () => {
  const t = transcript([user('faça'), assistente(usaExecutor), resultado(), assistente(texto('Executor feito. Testes: 3 pass.'))]);
  const motivo = decidir({ transcript_path: t });
  assert.ok(motivo, 'deveria cobrar');
  assert.ok(motivo.startsWith('[mostrar-entrega]'));
  assert.ok(motivo.includes('Falta:'));
  assert.ok(motivo.includes('"diff"'));
});

test('rodada com executor sem sinal de teste cobra', () => {
  const t = transcript([user('faça'), assistente(usaExecutor), resultado(), assistente(texto('Executor. git diff ok.'))]);
  const motivo = decidir({ transcript_path: t });
  assert.ok(motivo && motivo.includes('saída dos testes'));
});

test('rodada sem Agent executor não cobra, mesmo com entrega incompleta', () => {
  const t = transcript([user('faça'), assistente(usaExplore), resultado(), assistente(texto('Pronto.'))]);
  assert.strictEqual(decidir({ transcript_path: t }), null);
});

test('stop_hook_active não cobra de novo', () => {
  const t = transcript([user('faça'), assistente(usaExecutor), resultado(), assistente(texto('Pronto.'))]);
  assert.strictEqual(decidir({ transcript_path: t, stop_hook_active: true }), null);
});

test('executor de rodada anterior não conta depois de nova mensagem do usuário', () => {
  const t = transcript([
    user('primeiro'), assistente(usaExecutor), resultado(), assistente(texto(ENTREGA_COMPLETA)),
    user('segundo'), assistente(texto('Pronto.')),
  ]);
  assert.strictEqual(decidir({ transcript_path: t }), null);
});

test('linha de JSON inválida é ignorada, a rodada continua valendo', () => {
  const t = transcript([user('faça'), '{linha quebrada', assistente(usaExecutor), resultado(), assistente(texto('Pronto.'))]);
  const motivo = decidir({ transcript_path: t });
  assert.ok(motivo && motivo.includes('Falta:'));
});

test('transcript inexistente ou ausente libera', () => {
  assert.strictEqual(decidir({ transcript_path: path.join(DIR, 'nao-existe.jsonl') }), null);
  assert.strictEqual(decidir({}), null);
});
