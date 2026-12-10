'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const { decidir, arquivoDaSessao } = require('./executor-padrao.js');

// Cada teste usa a própria sessão, e o arquivo temporário é removido no fim.
let n = 0;
function comSessao(fn) {
  n += 1;
  const id = `teste-executor-${process.pid}-${Date.now()}-${n}`;
  try {
    return fn(id);
  } finally {
    fs.rmSync(arquivoDaSessao({ session_id: id }), { force: true });
  }
}

const prompt = (session_id, texto) => decidir({ hook_event_name: 'UserPromptSubmit', session_id, prompt: texto });
const agent = (session_id, subagent_type, agent_id) => decidir({
  hook_event_name: 'PreToolUse', tool_name: 'Agent', session_id, tool_input: { subagent_type }, agent_id,
});
const gravado = (id) => JSON.parse(fs.readFileSync(arquivoDaSessao({ session_id: id }), 'utf8')).executor;

test('frase "use X como padrão" grava o executor da sessão', () => comSessao((id) => {
  assert.strictEqual(prompt(id, 'use o ajudante-haiku como padrão'), null);
  assert.strictEqual(gravado(id), 'ajudante-haiku');
}));

test('frase "use X como padrão" de novo sobrescreve o padrão', () => comSessao((id) => {
  prompt(id, 'use o ajudante-haiku como padrão');
  prompt(id, 'use general-purpose como padrão');
  assert.strictEqual(gravado(id), 'general-purpose');
  const motivo = agent(id, 'outro-agente');
  assert.ok(motivo && motivo.includes('"general-purpose"'), 'o padrão novo tem de negar o resto');
}));

test('frase sem "como padrão" não grava nada', () => comSessao((id) => {
  assert.strictEqual(prompt(id, 'use o ajudante-haiku para ler o arquivo'), null);
  assert.strictEqual(fs.existsSync(arquivoDaSessao({ session_id: id })), false);
}));

test('"usar X como padrão" também grava', () => comSessao((id) => {
  prompt(id, 'usar executor como padrão');
  assert.strictEqual(gravado(id), 'executor');
}));

test('"us X como padrão" não grava (verbo precisa ser use ou usar)', () => comSessao((id) => {
  prompt(id, 'us executor como padrão');
  assert.strictEqual(fs.existsSync(arquivoDaSessao({ session_id: id })), false);
}));

test('frase citada entre aspas duplas não grava', () => comSessao((id) => {
  prompt(id, 'quando eu digo "use ajudante-haiku como padrão" é outra coisa');
  assert.strictEqual(fs.existsSync(arquivoDaSessao({ session_id: id })), false);
}));

test('frase em aspas curvas, crase e bloco de código não grava', () => comSessao((id) => {
  prompt(id, 'eu escrevi “use ajudante-haiku como padrão” no texto');
  prompt(id, 'o comando é `use ajudante-haiku como padrão` aqui');
  prompt(id, 'veja:\n```\nuse ajudante-haiku como padrão\n```\nfim');
  assert.strictEqual(fs.existsSync(arquivoDaSessao({ session_id: id })), false);
}));

test('frase dentro de <pasted_content> (uma linha ou várias) não grava', () => comSessao((id) => {
  prompt(id, '<pasted_content id="1">use foo como padrão</pasted_content>');
  prompt(id, '<pasted_content id="2">\nlinha\nuse foo como padrão\n</pasted_content>\nobrigado');
  assert.strictEqual(fs.existsSync(arquivoDaSessao({ session_id: id })), false);
}));

test('citação antes e pedido real depois: grava só o pedido', () => comSessao((id) => {
  prompt(id, '"use foo como padrão" é o texto. use ajudante-haiku como padrão');
  assert.strictEqual(gravado(id), 'ajudante-haiku');
}));

test('nome de uma letra ou placeholder não grava e não sobrescreve o padrão atual', () => comSessao((id) => {
  prompt(id, 'use ajudante-haiku como padrão');
  for (const nome of ['X', 'x', 'y', 'nome', 'Nome', 'executor-x']) {
    prompt(id, `use ${nome} como padrão`);
  }
  assert.strictEqual(gravado(id), 'ajudante-haiku');
}));

test('com padrão gravado, o próprio padrão, a lista de leitura e os prefixos passam', () => comSessao((id) => {
  prompt(id, 'use o ajudante-haiku como padrão');
  for (const tipo of ['ajudante-haiku', 'Explore', 'Plan', 'agent-skills:algo', 'caveman:algo']) {
    assert.strictEqual(agent(id, tipo), null, tipo);
  }
}));

test('com padrão gravado, outro subagent_type é negado com a mensagem do padrão', () => comSessao((id) => {
  prompt(id, 'use o ajudante-haiku como padrão');
  const motivo = agent(id, 'general-purpose');
  assert.ok(motivo, 'deveria negar');
  assert.ok(motivo.startsWith('[executor-padrao]'));
  assert.ok(motivo.includes('"ajudante-haiku"'));
}));

test('sem padrão gravado, Agent passa', () => comSessao((id) => {
  assert.strictEqual(agent(id, 'general-purpose'), null);
}));

test('subagente (com agent_id) passa mesmo com padrão', () => comSessao((id) => {
  prompt(id, 'use o ajudante-haiku como padrão');
  assert.strictEqual(agent(id, 'general-purpose', 'sub-1'), null);
}));

test('arquivo de estado corrompido libera, não bloqueia', () => comSessao((id) => {
  fs.writeFileSync(arquivoDaSessao({ session_id: id }), '{não é json');
  assert.strictEqual(agent(id, 'general-purpose'), null);
}));

test('sem session_id usa a sessão "sem-sessao" e ainda sanitiza o nome', () => {
  assert.strictEqual(arquivoDaSessao({}), arquivoDaSessao({ session_id: 'sem-sessao' }));
  assert.ok(!arquivoDaSessao({ session_id: '../x' }).includes('..'));
});
