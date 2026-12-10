'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { decidir } = require('./delegar-ao-haiku.js');

const bash = (command, agent_id) => decidir({ tool_name: 'Bash', tool_input: { command }, agent_id });

test('Grep e Glob na conversa principal são barrados', () => {
  assert.ok(decidir({ tool_name: 'Grep', tool_input: { pattern: 'x' } }));
  assert.ok(decidir({ tool_name: 'Glob', tool_input: { pattern: '**/*.ts' } }));
});

test('busca em diretório e leitura de log são barradas', () => {
  for (const c of [
    'rtk rg "duplicat" apps/mesas',
    'rg -n x apps packages',
    'find apps -name "*.ts"',
    'ssh faren "docker logs --since 2h mesas-api" | tail',
    "ssh faren 'docker logs mesas-api'",
    'docker logs mesas-api',
    'cd /r && rtk rg x apps | head',
  ]) {
    assert.ok(bash(c), c);
  }
});

test('arquivo único, outros comandos e subagente passam', () => {
  for (const c of ['rtk rg "x" AGENTS.md', 'rg -n "foo" apps/a/b.ts', 'git status', 'pnpm test', 'ssh faren "docker ps"']) {
    assert.strictEqual(bash(c), null, c);
  }
  assert.strictEqual(bash('rg x apps', 'abc'), null);
  assert.strictEqual(decidir({ tool_name: 'Grep', tool_input: {}, agent_id: 'abc' }), null);
});
