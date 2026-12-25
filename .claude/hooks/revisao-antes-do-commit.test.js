'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const {
  decidir,
  hashStaged,
  gitDirDe,
  hashLock,
  skillsTrailofbits,
  versoesDasSkills,
  SKILL_OBRIGATORIA,
  LOCK_PATH,
} = require('./revisao-antes-do-commit.js');
const { main: selar } = require(path.join(__dirname, '..', 'scripts', 'selar-revisao.js'));

const SELAR = path.join(__dirname, '..', 'scripts', 'selar-revisao.js');
const SKILL_TOB = 'differential-review';
const criados = [];

test.after(() => {
  for (const dir of criados) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* temp: limpeza best-effort */ }
  }
});

function git(dir, args) {
  return execFileSync('git', args, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
}

// Repo temporário com a.txt staged (ou não, se staged=false).
function repo({ staged = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'revisao-commit-'));
  criados.push(dir);
  git(dir, ['init', '-q']);
  fs.writeFileSync(path.join(dir, 'a.txt'), 'um\n');
  if (staged) git(dir, ['add', 'a.txt']);
  return dir;
}

// Lock fixture em diretório temporário próprio: o hook e o selar leem por injeção, nunca o lock real.
function lockFixture(skills) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'revisao-lock-'));
  criados.push(dir);
  const caminho = path.join(dir, 'skills-lock.json');
  fs.writeFileSync(caminho, JSON.stringify({ version: 1, skills }, null, 2));
  return caminho;
}

const PIN = (fonte, commit) => ({ source: fonte, sourceType: 'github', skillPath: 'x/SKILL.md', commit });

// Lock com karpathy e skills trailofbits pinadas (forma que a PR C deixa no skills-lock.json).
const LOCK_TOB = lockFixture({
  'karpathy-guidelines': PIN('forrestchang/andrej-karpathy-skills', 'c'.repeat(40)),
  'differential-review': PIN('trailofbits/skills', 'a'.repeat(40)),
  semgrep: PIN('trailofbits/skills', 'b'.repeat(40)),
  'dry-refactoring': PIN('kucherenko/jscpd', 'd'.repeat(40)),
});

// Lock sem nenhuma skill trailofbits: mesmo conteúdo de skills-lock.json em origin/dev.
const LOCK_SEM_TOB = lockFixture({
  'dry-refactoring': PIN('kucherenko/jscpd', 'd'.repeat(40)),
  jscpd: PIN('kucherenko/jscpd', 'e'.repeat(40)),
});

// Grava selo com nome e conteúdo arbitrários, no lugar que o hook lê.
function gravarSelo(dir, nomeHash, conteudo) {
  const pasta = path.join(gitDirDe(dir), 'revisao-pre-commit');
  fs.mkdirSync(pasta, { recursive: true });
  fs.writeFileSync(path.join(pasta, `${nomeHash}.json`), JSON.stringify(conteudo));
}

function seloValido(dir, skills = [SKILL_OBRIGATORIA, SKILL_TOB], lock = LOCK_TOB) {
  const hash = hashStaged(dir);
  gravarSelo(dir, hash, { hash, skills, lockHash: hashLock(lock), versoes: versoesDasSkills(skills, lock), veredicto: 'ok', quando: new Date().toISOString() });
}

const bash = (dir, command, extra = {}) => ({ tool_name: 'Bash', tool_input: { command }, cwd: dir, ...extra });

// Roda selar() em processo capturando stdout/stderr (main não encerra o processo).
function rodarSelar(argv, cwd, lock) {
  const out = [];
  const err = [];
  const log = console.log;
  const erro = console.error;
  console.log = (...a) => out.push(a.join(' '));
  console.error = (...a) => err.push(a.join(' '));
  let code;
  try {
    code = selar(argv, cwd, lock);
  } finally {
    console.log = log;
    console.error = erro;
  }
  return { code, out, err };
}

test('skillsTrailofbits lista só a fonte trailofbits do lock', () => {
  assert.deepStrictEqual(skillsTrailofbits(LOCK_TOB).sort(), ['differential-review', 'semgrep']);
  assert.deepStrictEqual(skillsTrailofbits(LOCK_SEM_TOB), []);
  assert.deepStrictEqual(skillsTrailofbits(path.join(os.tmpdir(), `nao-existe-${Date.now()}.json`)), []);
});

test('LOCK_PATH default aponta o skills-lock.json real do repo (produção)', () => {
  assert.strictEqual(LOCK_PATH, path.join(__dirname, '..', '..', 'skills-lock.json'));
});

test('versoesDasSkills devolve o commit pinado de cada skill do lock', () => {
  assert.deepStrictEqual(versoesDasSkills([SKILL_TOB], LOCK_TOB), { [SKILL_TOB]: 'a'.repeat(40) });
});

test('selo com lockHash diferente do lock atual é negado', () => {
  const dir = repo();
  const hash = hashStaged(dir);
  gravarSelo(dir, hash, { hash, skills: [SKILL_OBRIGATORIA, SKILL_TOB], lockHash: 'f'.repeat(64) });
  const motivo = decidir(bash(dir, 'git commit -m x'), LOCK_TOB);
  assert.ok(motivo);
  assert.match(motivo, /skills-lock\.json mudou depois do selo/);
});

test('selo sem lockHash é negado', () => {
  const dir = repo();
  const hash = hashStaged(dir);
  gravarSelo(dir, hash, { hash, skills: [SKILL_OBRIGATORIA, SKILL_TOB] });
  assert.match(decidir(bash(dir, 'git commit -m x'), LOCK_TOB), /skills-lock\.json mudou depois do selo/);
});

test('mensagem do hook manda git add e git commit em comandos separados', () => {
  const dir = repo({ staged: false });
  const motivo = decidir(bash(dir, 'git add b.txt && git commit -F -'), LOCK_TOB);
  assert.match(motivo, /comando separado/);
  const semSelo = decidir(bash(repo(), 'git commit -m x'), LOCK_TOB);
  assert.match(semSelo, /comandos separados/);
});

test('commit sem selo é negado com instrução de como obter o selo', () => {
  const dir = repo();
  const motivo = decidir(bash(dir, 'git commit -m x'), LOCK_TOB);
  assert.ok(motivo, 'deveria negar');
  assert.match(motivo, /sem selo de revisão/);
  assert.match(motivo, /revisor-pre-commit/);
  assert.match(motivo, /selar-revisao\.js/);
});

test('selo válido para o diff staged atual deixa o commit passar', () => {
  const dir = repo();
  seloValido(dir);
  assert.strictEqual(decidir(bash(dir, 'git commit -m x'), LOCK_TOB), null);
});

test('selo de outro diff é negado (nome de arquivo e hash interno não batem)', () => {
  const dir = repo();
  const hash = hashStaged(dir);
  gravarSelo(dir, hash, { hash: 'f'.repeat(64), skills: [SKILL_OBRIGATORIA, SKILL_TOB] });
  const motivo = decidir(bash(dir, 'git commit -m x'), LOCK_TOB);
  assert.ok(motivo);
  assert.match(motivo, /selo inválido/);
  assert.match(motivo, /hash do selo não é o do diff staged atual/);
});

test('selo sem karpathy-guidelines é negado', () => {
  const dir = repo();
  seloValido(dir, [SKILL_TOB]);
  const motivo = decidir(bash(dir, 'git commit -m x'), LOCK_TOB);
  assert.ok(motivo);
  assert.match(motivo, /karpathy-guidelines ausente/);
});

test('selo sem skill trailofbits é negado', () => {
  const dir = repo();
  seloValido(dir, [SKILL_OBRIGATORIA]);
  const motivo = decidir(bash(dir, 'git commit -m x'), LOCK_TOB);
  assert.ok(motivo);
  assert.match(motivo, /nenhuma skill trailofbits/);
});

test('lock sem skills trailofbits (estado de origin/dev) recusa o selo, mesmo com karpathy e differential-review', () => {
  const dir = repo();
  seloValido(dir, [SKILL_OBRIGATORIA, SKILL_TOB], LOCK_SEM_TOB);
  const motivo = decidir(bash(dir, 'git commit -m x'), LOCK_SEM_TOB);
  assert.ok(motivo, 'deveria negar');
  assert.match(motivo, /nenhuma skill trailofbits no selo/);
});

test('selar recusa selo com lock sem skills trailofbits e não grava', () => {
  const dir = repo();
  const r = rodarSelar(['--skills', `${SKILL_OBRIGATORIA},${SKILL_TOB}`, '--veredicto', 'ok'], dir, LOCK_SEM_TOB);
  assert.strictEqual(r.code, 1);
  assert.match(r.err.join('\n'), /selo recusado: nenhuma skill trailofbits no selo/);
  assert.strictEqual(fs.existsSync(path.join(gitDirDe(dir), 'revisao-pre-commit')), false);
});

test('diff staged vazio é negado', () => {
  const dir = repo({ staged: false });
  const motivo = decidir(bash(dir, 'git commit -m x'), LOCK_TOB);
  assert.ok(motivo);
  assert.match(motivo, /diff staged vazio/);
});

test('SKIP_MIGRATION_TESTS=1 git commit -F - com selo passa', () => {
  const dir = repo();
  seloValido(dir);
  assert.strictEqual(decidir(bash(dir, "SKIP_MIGRATION_TESTS=1 git commit -F - <<'EOF'\nmsg\nEOF"), LOCK_TOB), null);
});

test('SKIP_MIGRATION_TESTS=1 git commit -F - sem selo é negado', () => {
  const dir = repo();
  const motivo = decidir(bash(dir, 'SKIP_MIGRATION_TESTS=1 git commit -F -'), LOCK_TOB);
  assert.ok(motivo);
  assert.match(motivo, /sem selo de revisão/);
});

test('chamada de subagente (agent_id) passa mesmo sem selo', () => {
  const dir = repo();
  assert.strictEqual(decidir(bash(dir, 'git commit -m x', { agent_id: 'abc' }), LOCK_TOB), null);
});

test('comando que não é commit passa mesmo sem selo', () => {
  const dir = repo();
  for (const c of ['git status', 'git push', 'git diff --cached', 'rg "git commit" AGENTS.md', 'git commit-graph write']) {
    assert.strictEqual(decidir(bash(dir, c), LOCK_TOB), null, c);
  }
});

test('falha ao calcular o hash nega (fail-closed)', () => {
  const inexistente = path.join(os.tmpdir(), `nao-existe-${Date.now()}-${Math.random()}`);
  const motivo = decidir(bash(inexistente, 'git commit -m x'), LOCK_TOB);
  assert.ok(motivo);
  assert.match(motivo, /não consegui calcular o hash/);
});

test('PowerShell também é checado', () => {
  const dir = repo();
  const motivo = decidir({ tool_name: 'PowerShell', tool_input: { command: 'git commit -m x' }, cwd: dir }, LOCK_TOB);
  assert.ok(motivo);
  assert.match(motivo, /sem selo de revisão/);
});

test('git add no mesmo comando do commit é negado, mesmo com selo válido', () => {
  const dir = repo();
  seloValido(dir);
  const motivo = decidir(bash(dir, 'git add b.txt && git commit -F -'), LOCK_TOB);
  assert.ok(motivo);
  assert.match(motivo, /git add ou commit -a/);
});

test('commit -a é negado, mesmo com selo válido', () => {
  const dir = repo();
  seloValido(dir);
  for (const c of ['git commit -am x', 'git commit --all -m x']) {
    const motivo = decidir(bash(dir, c), LOCK_TOB);
    assert.ok(motivo, c);
    assert.match(motivo, /git add ou commit -a/);
  }
});

test('git -C aponta o repo cujo diff staged é conferido', () => {
  const dir = repo();
  seloValido(dir);
  const outro = repo({ staged: false });
  assert.strictEqual(decidir(bash(outro, `git -C "${dir}" commit -m x`), LOCK_TOB), null);
});

test('selar-revisao recusa staged vazio', () => {
  const dir = repo({ staged: false });
  const r = rodarSelar(['--skills', `${SKILL_OBRIGATORIA},${SKILL_TOB}`, '--veredicto', 'ok'], dir, LOCK_TOB);
  assert.strictEqual(r.code, 1);
  assert.match(r.err.join('\n'), /diff staged vazio/);
});

test('selar-revisao recusa selo sem karpathy-guidelines e não grava', () => {
  const dir = repo();
  const r = rodarSelar(['--skills', SKILL_TOB, '--veredicto', 'ok'], dir, LOCK_TOB);
  assert.strictEqual(r.code, 1);
  assert.match(r.err.join('\n'), /selo recusado: skill karpathy-guidelines ausente/);
  assert.strictEqual(fs.existsSync(path.join(gitDirDe(dir), 'revisao-pre-commit')), false);
});

test('selar-revisao com argumentos inválidos recusa (CLI)', () => {
  const dir = repo();
  const r = spawnSync(process.execPath, [SELAR, '--veredicto', 'ok'], { cwd: dir, encoding: 'utf8' });
  assert.notStrictEqual(r.status, 0);
  assert.match(r.stderr, /uso:/);
});

test('caminho feliz: selar-revisao grava o selo e o hook passa a deixar o commit', () => {
  const dir = repo();
  assert.ok(decidir(bash(dir, 'git commit -m x'), LOCK_TOB), 'antes de selar, nega');
  const r = rodarSelar(['--skills', `${SKILL_OBRIGATORIA},${SKILL_TOB}`, '--veredicto', 'sem achado bloqueante'], dir, LOCK_TOB);
  assert.strictEqual(r.code, 0, r.err.join('\n'));
  const selo = JSON.parse(fs.readFileSync(r.out[0].trim(), 'utf8'));
  assert.strictEqual(selo.hash, hashStaged(dir));
  assert.deepStrictEqual(selo.skills, [SKILL_OBRIGATORIA, SKILL_TOB]);
  assert.strictEqual(selo.lockHash, hashLock(LOCK_TOB));
  assert.strictEqual(selo.versoes[SKILL_TOB], 'a'.repeat(40));
  assert.strictEqual(decidir(bash(dir, 'git commit -m x'), LOCK_TOB), null);
});
