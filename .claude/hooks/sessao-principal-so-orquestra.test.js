'use strict';

const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { decidir, NEGAR } = require('./sessao-principal-so-orquestra.js');

const bash = (command, agent_id) => decidir({ tool_name: 'Bash', tool_input: { command }, agent_id });
const ps = (command, agent_id) => decidir({ tool_name: 'PowerShell', tool_input: { command }, agent_id });
const edit = (file_path, tool_name = 'Edit', agent_id) => decidir({ tool_name, tool_input: { file_path }, agent_id });
const PREFIXO = '[sessao-principal-so-orquestra]';

test('NEGAR está ligado (deny ativo)', () => {
  assert.strictEqual(NEGAR, true);
});

test('redirecionamento de descarte de erro (2>/dev/null, 2>&1, 2>NUL) passa', () => {
  assert.strictEqual(bash('ls 2>/dev/null'), null);
  assert.strictEqual(bash('git status 2>&1'), null);
  assert.strictEqual(bash('ls 2>NUL'), null);
});

test('redirecionamento que escreve arquivo continua negado', () => {
  for (const c of ['ls 2>f', 'ls 2>/dev/nullx', 'ls 12>/dev/null > f', 'ls 2>&1 > f', 'ls > f']) {
    assert.ok(bash(c), c);
  }
});

test('find com ação que escreve ou executa é negado', () => {
  for (const c of [
    'find . -name x -exec rm {} \\;',
    'find . -execdir rm {} +',
    'find . -ok rm {} \\;',
    'find . -okdir rm {} \\;',
    'find . -delete',
    'find . -fprint out.txt',
    'find . -fprint0 out.txt',
    'find . -fprintf out.txt "%p"',
    'find . -fls out.txt',
    'rtk find . -delete',
  ]) {
    const r = bash(c);
    assert.ok(r, c);
    assert.ok(r.includes('find com ação que escreve ou executa'), c);
  }
});

test('find de leitura passa', () => {
  assert.strictEqual(bash('find . -name x'), null);
  assert.strictEqual(bash('rtk find apps -iname "*.ts"'), null);
});

test('git diff/log/show com --output é negado', () => {
  for (const c of ['git diff --output=f', 'git log --output f', 'git show --output=f', 'rtk git diff --output=f']) {
    assert.ok(bash(c), c);
  }
});

test('git diff/log/show sem --output passa', () => {
  assert.strictEqual(bash('git diff --stat'), null);
  assert.strictEqual(bash('git log --outputx'), null);
});

test('date com -s, --set ou -u -s é negado', () => {
  for (const c of ['date -s 10:00', 'date --set=10:00', 'date -u -s 10:00', 'date -us 10:00']) {
    assert.ok(bash(c), c);
  }
});

test('date de leitura passa', () => {
  assert.strictEqual(bash('date'), null);
  assert.strictEqual(bash('date -u'), null);
  assert.strictEqual(bash('date +%Y-%m-%d'), null);
});

test('processo: sessão principal recebe deny JSON; subagente não recebe nada', () => {
  const HOOK = path.join(__dirname, 'sessao-principal-so-orquestra.js');
  const rodar = (entrada) => spawnSync(process.execPath, [HOOK], { input: JSON.stringify(entrada), encoding: 'utf8' }).stdout;
  const edicao = { tool_name: 'Edit', tool_input: { file_path: path.join(process.cwd(), 'apps', 'a.ts') } };
  const saida = JSON.parse(rodar(edicao));
  assert.strictEqual(saida.hookSpecificOutput.permissionDecision, 'deny');
  assert.ok(saida.hookSpecificOutput.permissionDecisionReason.startsWith(PREFIXO));
  assert.strictEqual(rodar({ ...edicao, agent_id: 'x' }), '');
});

test('leitura passa no Bash', () => {
  for (const c of ['ls', 'rtk rg x f.ts', 'git status', 'git diff | head', 'ssh faren "docker ps"', 'rtk git log --oneline']) {
    assert.strictEqual(bash(c), null, c);
  }
});

test('commit com heredoc de git commit -F - passa', () => {
  assert.strictEqual(bash("git commit -F - <<'EOF'\nmsg\nEOF"), null);
  assert.strictEqual(bash("git add a.ts && git commit -F - <<'EOF'\nfeat: a > b\nEOF\n"), null);
});

test('edição no scratchpad e na memória passa', () => {
  assert.strictEqual(edit(path.join(os.tmpdir(), 'claude', 's', 'x', 'scratchpad', 'a.txt')), null);
  assert.strictEqual(edit(path.join(os.homedir(), '.claude', 'projects', 'p', 'memory', 'm.md'), 'Write'), null);
});

test('qualquer chamada com agent_id passa', () => {
  assert.strictEqual(edit(path.join(process.cwd(), 'apps', 'x.ts'), 'Edit', 'abc'), null);
  assert.strictEqual(bash('pnpm test', 'abc'), null);
});

test('edição fora do scratchpad e da memória é negada', () => {
  const r = edit(path.join(process.cwd(), 'apps', 'a.ts'));
  assert.ok(r, 'apps/a.ts');
  assert.ok(r.startsWith(PREFIXO));
  assert.ok(edit(path.join(process.cwd(), '.claude', 'hooks', 'x.js'), 'Write'));
  assert.ok(decidir({ tool_name: 'NotebookEdit', tool_input: { notebook_path: path.join(process.cwd(), 'a.ipynb') } }));
});

test('.. escapando do scratchpad é negado', () => {
  assert.ok(edit(path.join(os.tmpdir(), 'claude') + '/../../x.txt'));
});

test('edição sem caminho é negada', () => {
  assert.ok(edit(undefined));
});

test('shell aninhado, redirecionamento, crase e subshell são negados', () => {
  for (const c of ['bash -c "ls"', 'bash -lc "ls"', 'ls > f', 'echo $(pwd)', 'ls `pwd`', "ls <<'EOF'\nx\nEOF"]) {
    const r = bash(c);
    assert.ok(r, c);
    assert.ok(r.startsWith(PREFIXO), c);
  }
});

test('comando fora da lista é negado', () => {
  for (const c of ['pnpm test', 'node x.js', 'ls && pnpm test', 'git commit -m "x"', 'ssh faren "docker rm x"']) {
    assert.ok(bash(c), c);
  }
});

test('gh run rerun de job existente passa (id numérico, --failed, --job <id>)', () => {
  for (const c of ['gh run rerun 123 --failed', 'gh run rerun 123', 'gh run rerun 123 --job 456', 'gh run rerun 123 --job 456 --failed']) {
    assert.strictEqual(bash(c), null, c);
  }
});

test('gh run delete, gh workflow run, gh pr merge e rerun fora do formato são negados', () => {
  for (const c of [
    'gh run delete 123',
    'gh workflow run deploy.yml --ref dev',
    'gh pr merge 12',
    'gh run rerun abc --failed',
    'gh run rerun 123 --log',
    'gh run rerun 123 --failed; gh run delete 1',
  ]) {
    const r = bash(c);
    assert.ok(r, c);
    assert.ok(r.startsWith(PREFIXO), c);
  }
});

test('PowerShell: leitura passa e o proibido é negado', () => {
  assert.strictEqual(ps('Get-ChildItem apps'), null);
  for (const c of [
    'Get-Content a.txt > b.txt',
    'pwsh -c "ls"',
    'powershell -Command "ls"',
    'Invoke-Expression "ls"',
    'iex ls',
    'Get-ChildItem; npm test',
    'pnpm test',
  ]) {
    assert.ok(ps(c), c);
  }
});

test('SKIP_MIGRATION_TESTS=1 git commit -F <arquivo|-> passa (exceção nominal, continua ask)', () => {
  assert.strictEqual(bash('SKIP_MIGRATION_TESTS=1 git commit -F -'), null);
  assert.strictEqual(bash('SKIP_MIGRATION_TESTS=1 git commit -F msg.txt'), null);
  assert.strictEqual(bash('SKIP_MIGRATION_TESTS=1 git commit -F C:\\tmp\\msg.txt'), null);
  assert.strictEqual(bash("SKIP_MIGRATION_TESTS=1 git commit -F - <<'EOF'\nmsg\nEOF"), null);
});

test('prefixo de ambiente diferente, encadeamento, --amend e flags extras continuam negados', () => {
  for (const c of [
    'FOO=1 git commit -F -',
    'SKIP_MIGRATION_TESTS=0 git commit -F -',
    'SKIP_MIGRATION_TESTS=1 rm -rf x',
    'SKIP_MIGRATION_TESTS=1 git commit -F msg.txt && rm x',
    'SKIP_MIGRATION_TESTS=1 git commit -F msg.txt; ls',
    'SKIP_MIGRATION_TESTS=1 ls && SKIP_MIGRATION_TESTS=1 git commit -F -',
    'SKIP_MIGRATION_TESTS=1 git commit -F msg.txt --amend',
    'SKIP_MIGRATION_TESTS=1 git commit -m x',
    'SKIP_MIGRATION_TESTS=1 git commit -F "msg.txt"',
    'git commit -F msg.txt',
  ]) {
    assert.ok(bash(c), c);
  }
});
