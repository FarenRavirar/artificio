#!/usr/bin/env node
// revisao-antes-do-commit — PreToolUse(Bash|PowerShell): `git commit` só passa com selo
// de revisão do diff staged exato.
//
// Origem (2026-12-11): decisão do mantenedor — antes de cada commit, um subagente revisor
// roda as skills de revisão sobre o diff staged. Hook não chama subagente, então o desenho
// é um selo: o subagente `revisor-pre-commit` grava `<git-dir>/revisao-pre-commit/<sha256>.json`
// com `.claude/scripts/selar-revisao.js`, e este hook nega o commit sem selo do hash do
// diff staged atual.
//
// Hash: sha256 de `git diff --cached --binary`. Qualquer mudança no staged muda o hash e
// invalida o selo anterior.
//
// Limite conhecido: o hook roda antes do comando. Se o mesmo comando faz `git add` ou
// `commit -a`, o diff que será commitado ainda não existe quando o hash é lido. Esses casos
// são negados: o `git add` vai em comando separado, antes do selo.
//
// Falha: hash que não pode ser calculado nega (fail-closed). Payload ilegível não bloqueia,
// como nos outros hooks.

'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { lerPayload } = require(path.join(__dirname, 'ler-payload.js'));

// Skills de revisão exigidas no selo. As trailofbits vêm de skills-lock.json (fonte
// trailofbits/skills), não de lista fixa. Sem entrada no lock, nenhum selo passa (fail-closed).
const SKILL_OBRIGATORIA = 'karpathy-guidelines';
const FONTE_TOB = 'trailofbits/skills';
const LOCK_PATH = path.join(__dirname, '..', '..', 'skills-lock.json');
// Todas as funções que leem o lock recebem `lockPath` por parâmetro. Produção usa sempre o
// default (LOCK_PATH, o lock real do repo); os testes passam um lock fixture em diretório temporário.

/** Lê skills-lock.json: `{skills, hash}` com o sha256 dos bytes do arquivo. null se ilegível. */
function lerLock(lockPath = LOCK_PATH) {
  try {
    const bruto = fs.readFileSync(lockPath);
    const json = JSON.parse(bruto.toString('utf8'));
    return {
      skills: json && typeof json.skills === 'object' && json.skills ? json.skills : {},
      hash: crypto.createHash('sha256').update(bruto).digest('hex'),
    };
  } catch {
    return null;
  }
}

/** Skills da fonte trailofbits no lock. Lock ilegível ou sem a fonte: lista vazia (selo negado). */
function skillsTrailofbits(lockPath = LOCK_PATH) {
  const lock = lerLock(lockPath);
  if (!lock) return [];
  return Object.keys(lock.skills).filter((nome) => lock.skills[nome]?.source === FONTE_TOB);
}

/** Hash do skills-lock.json atual; o selo grava este valor para detectar lock alterado depois. */
function hashLock(lockPath = LOCK_PATH) {
  const lock = lerLock(lockPath);
  return lock ? lock.hash : null;
}

/** Commit pinado de cada skill, lido do lock. Vai no selo para registrar a versão aplicada. */
function versoesDasSkills(nomes, lockPath = LOCK_PATH) {
  const lock = lerLock(lockPath);
  const versoes = {};
  for (const nome of nomes) {
    versoes[nome] = lock?.skills[nome]?.commit ?? lock?.skills[nome]?.ref ?? null;
  }
  return versoes;
}

const FERRAMENTAS_SHELL = new Set(['Bash', 'PowerShell']);

const SEP = /(?:^|[;&|(\n]\s*)(?:[A-Za-z_]\w*=\S*\s+)*(?:rtk\s+)?git(?:\s+-[Cc]\s+(?:"[^"]*"|'[^']*'|\S+))*\s+/;
const GIT_COMMIT = new RegExp(SEP.source + 'commit(?![\\w-])');
const GIT_ADD = new RegExp(SEP.source + 'add(?![\\w-])');
const COMMIT_COM_STAGE_AUTOMATICO = /\bcommit\b[^;&|\n]*?\s(?:--all|-[A-Za-z]*a[A-Za-z]*)(?=\s|$)/;
const GIT_C = /git\s+-C\s+(?:"([^"]*)"|'([^']*)'|(\S+))/;

const COMO_OBTER = 'Obter o selo: rode o subagente `revisor-pre-commit` (Agent) sobre o diff staged. '
  + 'Sem achado bloqueante, ele grava o selo com `node .claude/scripts/selar-revisao.js '
  + '--skills karpathy-guidelines,<skills trailofbits> --veredicto "..."`. '
  + 'O `git add` e o `git commit -F -` vão em comandos separados, nunca no mesmo comando: '
  + 'sele o diff staged e só depois repita o commit, em comando próprio.';

function negar(motivo) {
  return `[revisao-antes-do-commit] ${motivo}`;
}

/** Diretório do repo onde o commit vai rodar: o de `git -C`, senão o cwd do hook. */
function dirDoComando(comando, cwd) {
  const m = GIT_C.exec(comando);
  return m ? path.resolve(cwd, m[1] ?? m[2] ?? m[3]) : cwd;
}

/** sha256 do `git diff --cached --binary`; null quando não há nada staged. Lança se git falhar. */
function hashStaged(dir) {
  const diff = execFileSync('git', ['diff', '--cached', '--binary'], {
    cwd: dir,
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (diff.length === 0) return null;
  return crypto.createHash('sha256').update(diff).digest('hex');
}

function gitDirDe(dir) {
  const saida = execFileSync('git', ['rev-parse', '--git-dir'], {
    cwd: dir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  return path.resolve(dir, saida);
}

function caminhoDoSelo(dir, hash) {
  return path.join(gitDirDe(dir), 'revisao-pre-commit', `${hash}.json`);
}

function lerSelo(dir, hash) {
  try {
    return JSON.parse(fs.readFileSync(caminhoDoSelo(dir, hash), 'utf8'));
  } catch {
    return null;
  }
}

/** Lista o que falta no selo. Lista vazia = selo válido para `hash`. */
function faltasNoSelo(selo, hash, lockPath = LOCK_PATH) {
  if (!selo || typeof selo !== 'object') return ['selo ilegível'];
  const faltas = [];
  if (selo.hash !== hash) faltas.push('hash do selo não é o do diff staged atual');
  const skills = Array.isArray(selo.skills) ? selo.skills : [];
  if (!skills.includes(SKILL_OBRIGATORIA)) faltas.push(`skill ${SKILL_OBRIGATORIA} ausente`);
  const tob = skillsTrailofbits(lockPath);
  if (!skills.some((s) => tob.includes(s))) faltas.push('nenhuma skill trailofbits no selo');
  const lockAtual = hashLock(lockPath);
  if (!lockAtual || selo.lockHash !== lockAtual) {
    faltas.push('skills-lock.json mudou depois do selo (ou o selo não registra o lock atual)');
  }
  return faltas;
}

function decidir(entrada, lockPath = LOCK_PATH) {
  const { tool_name: ferramenta, tool_input: input = {}, agent_id: subagente, cwd } = entrada ?? {};
  if (!FERRAMENTAS_SHELL.has(ferramenta) || subagente) return null;
  const comando = input.command ?? '';
  if (!GIT_COMMIT.test(comando)) return null;

  if (GIT_ADD.test(comando) || COMMIT_COM_STAGE_AUTOMATICO.test(comando)) {
    return negar('o comando faz git add ou commit -a junto do commit: o diff a commitar ainda não existe '
      + 'quando este hook roda, então não há como selar. O git add vai em comando separado, antes '
      + 'do selo; depois sele o diff staged e só então commite, em comando próprio.');
  }

  const dir = dirDoComando(comando, cwd || process.cwd());
  let hash;
  try {
    hash = hashStaged(dir);
  } catch (erro) {
    return negar(`não consegui calcular o hash do diff staged (${String(erro.message).split('\n')[0]}). `
      + 'Sem hash não há selo para conferir. Confira se o diretório é um repo git.');
  }
  if (!hash) return negar('diff staged vazio: não há o que revisar.');

  const selo = lerSelo(dir, hash);
  if (!selo) return negar(`sem selo de revisão para o diff staged atual. ${COMO_OBTER}`);

  const faltas = faltasNoSelo(selo, hash, lockPath);
  if (faltas.length) return negar(`selo inválido: ${faltas.join('; ')}. ${COMO_OBTER}`);
  return null;
}

if (require.main === module) {
  lerPayload((raw) => {
    let motivo = null;
    try {
      motivo = decidir(JSON.parse(raw));
    } catch {
      process.exit(0); // payload ilegível nunca bloqueia trabalho
    }
    if (motivo) {
      console.log(JSON.stringify({
        hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: motivo },
      }));
    }
    process.exit(0);
  });
}

module.exports = {
  decidir,
  hashStaged,
  gitDirDe,
  caminhoDoSelo,
  faltasNoSelo,
  hashLock,
  lerLock,
  skillsTrailofbits,
  versoesDasSkills,
  SKILL_OBRIGATORIA,
  LOCK_PATH,
};
