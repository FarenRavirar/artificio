#!/usr/bin/env node
// selar-revisao — grava o selo do diff staged atual, lido por revisao-antes-do-commit.js.
//
// Uso (na raiz do repo, pelo subagente revisor-pre-commit, só sem achado bloqueante):
//   node .claude/scripts/selar-revisao.js --skills karpathy-guidelines,<skill trailofbits> --veredicto "texto"
//
// Recusa staged vazio e selo sem as skills exigidas, para não gravar selo que o hook
// nunca aceitaria. Grava `{hash, skills, veredicto, quando}` em
// `<git-dir>/revisao-pre-commit/<hash>.json`.

'use strict';

const fs = require('node:fs');
const path = require('node:path');

const {
  hashStaged,
  caminhoDoSelo,
  faltasNoSelo,
  hashLock,
  versoesDasSkills,
  LOCK_PATH,
} = require(path.join(__dirname, '..', 'hooks', 'revisao-antes-do-commit.js'));

function lerArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    const chave = argv[i];
    const valor = argv[i + 1];
    if (!/^--(skills|veredicto)$/.test(chave ?? '') || valor === undefined) return null;
    args[chave.slice(2)] = valor;
  }
  return args;
}

function erro(mensagem) {
  console.error(`[selar-revisao] ${mensagem}`);
  return 1;
}

// lockPath: injeção para teste; a CLI usa o default (lock real do repo).
function main(argv, cwd = process.cwd(), lockPath = LOCK_PATH) {
  const args = lerArgs(argv);
  if (!args || !args.skills || !args.veredicto) {
    return erro('uso: --skills a,b --veredicto "texto"');
  }

  let hash;
  try {
    hash = hashStaged(cwd);
  } catch (e) {
    return erro(`não consegui calcular o hash do diff staged: ${String(e.message).split('\n')[0]}`);
  }
  if (!hash) return erro('diff staged vazio: nada a selar');

  const skills = args.skills.split(',').map((s) => s.trim()).filter(Boolean);
  const selo = { hash, skills, lockHash: hashLock(lockPath), versoes: versoesDasSkills(skills, lockPath) };
  const faltas = faltasNoSelo(selo, hash, lockPath);
  if (faltas.length) return erro(`selo recusado: ${faltas.join('; ')}`);

  const destino = caminhoDoSelo(cwd, hash);
  fs.mkdirSync(path.dirname(destino), { recursive: true });
  fs.writeFileSync(destino, JSON.stringify({
    ...selo,
    veredicto: args.veredicto,
    quando: new Date().toISOString(),
  }, null, 2));
  console.log(destino);
  return 0;
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}

module.exports = { main };
