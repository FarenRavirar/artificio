'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { decidir } = require('./git-fora-de-subagente.js');

const bash = (command, agent_id) => decidir({ tool_name: 'Bash', tool_input: { command }, agent_id });

test('subagente não commita nem faz push', () => {
  for (const c of ['git push', 'rtk git push origin x', 'cd /r && git commit -F -', 'git -C "C:/a b" push']) {
    assert.ok(bash(c, 'abc'), c);
  }
});

test('conversa principal commita; subagente lê o git', () => {
  assert.strictEqual(bash('git commit -m x && git push'), null);
  for (const c of ['git log --oneline', 'git status', 'rg "git push" AGENTS.md', 'git commit-graph write']) {
    assert.strictEqual(bash(c, 'abc'), null, c);
  }
});

test('delegar commit/push a agente é barrado na criação', () => {
  const agente = (description) => decidir({ tool_name: 'Agent', tool_input: { description } });
  assert.ok(agente('Commit e push do código'));
  assert.strictEqual(agente('Revisar o último commit'), null);
});
