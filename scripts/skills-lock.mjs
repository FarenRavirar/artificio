#!/usr/bin/env node
// Verifica e atualiza skills-lock.json: as skills de revisão são COPIADAS para
// .agents/skills/<nome>/ e pinadas por SHA. `verificar` confere que cada entrada
// do lock tem SKILL.md e que o computedHash bate com o conteúdo local.
// `atualizar` roda `skills update` só nas entradas de fonte pinada (trailofbits,
// forrestchang) e imprime o diff do lock. Sem rede fora do que o CLI `skills`
// faz explicitamente no `update`.
//
// Hash: mesmo algoritmo do CLI skills (dist/_chunks/list-state.mjs, hashSkillFiles):
// sha256 sobre caminhos relativos com "/" em ordem de bytes, cada um seguido de
// "\0", tamanho do conteúdo, "\0" e conteúdo (CRLF vira LF). Exclui metadata.json,
// .git e __pycache__.

import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const RAIZ = resolve(fileURLToPath(new URL("..", import.meta.url)));
const LOCK = join(RAIZ, "skills-lock.json");
const SKILLS_DIR = join(RAIZ, ".agents", "skills");
// multica-ai é o dono que o CLI gravou para o karpathy (redirect de forrestchang/...).
const FONTES_PINADAS = new Set(["trailofbits/skills", "forrestchang/andrej-karpathy-skills", "multica-ai/andrej-karpathy-skills"]);
const CLI_SKILLS_VERSAO = "1.10.1";
const EXCLUIR_ARQUIVOS = new Set(["metadata.json"]);
const EXCLUIR_DIRS = new Set([".git", "__pycache__", "__pypackages__"]);
// Nome de skill vira caminho (join) e argumento de spawn: só este formato passa.
const NOME_SKILL = /^[a-z0-9][a-z0-9-]*$/;
// Argumento de spawn com shell (win32): sem espaço nem metacaractere de shell.
const ARG_SEGURO = /^[A-Za-z0-9@._/-]+$/;

export function nomeValido(nome) {
  return typeof nome === "string" && NOME_SKILL.test(nome);
}

function normalizarFimDeLinha(conteudo) {
  if (conteudo.includes(0) || !conteudo.includes("\r\n")) return conteudo;
  return Buffer.from(conteudo.toString("latin1").replaceAll("\r\n", "\n"), "latin1");
}

export function hashArquivos(arquivos) {
  const entradas = arquivos
    .map((f) => ({
      caminho: Buffer.from(f.caminho.replaceAll("\\", "/"), "utf-8"),
      conteudo: normalizarFimDeLinha(f.conteudo),
    }))
    .sort((a, b) => Buffer.compare(a.caminho, b.caminho));
  const h = createHash("sha256");
  for (const { caminho, conteudo } of entradas) {
    h.update(caminho);
    h.update("\0");
    h.update(String(conteudo.length));
    h.update("\0");
    h.update(conteudo);
  }
  return h.digest("hex");
}

async function coletar(dir, prefixo = "") {
  const partes = await Promise.all(
    (await readdir(dir, { withFileTypes: true })).map(async (entrada) => {
      const ehDir = entrada.isDirectory();
      if (ehDir ? EXCLUIR_DIRS.has(entrada.name) : EXCLUIR_ARQUIVOS.has(entrada.name)) return [];
      const completo = join(dir, entrada.name);
      if (ehDir) return coletar(completo, `${prefixo}${entrada.name}/`);
      if (!entrada.isFile()) return [];
      return [{ caminho: `${prefixo}${entrada.name}`, conteudo: await readFile(completo) }];
    }),
  );
  return partes.flat();
}

export async function hashDaPasta(dir) {
  return hashArquivos(await coletar(dir));
}

// Formato legado do CLI (computeLegacySkillFolderHash): usado por entradas gravadas
// antes da troca de algoritmo. Exclui só .git e node_modules, sem separador.
// shortcut: aceita as entradas antigas de dry-refactoring e jscpd, upgrade = regravar
// o lock com o hash novo quando o mantenedor mandar.
async function coletarLegado(dir, prefixo = "") {
  const partes = await Promise.all(
    (await readdir(dir, { withFileTypes: true })).map(async (entrada) => {
      if (entrada.isDirectory()) {
        if (entrada.name === ".git" || entrada.name === "node_modules") return [];
        return coletarLegado(join(dir, entrada.name), `${prefixo}${entrada.name}/`);
      }
      if (!entrada.isFile()) return [];
      return [{ caminho: `${prefixo}${entrada.name}`, conteudo: await readFile(join(dir, entrada.name)) }];
    }),
  );
  return partes.flat();
}

export async function hashLegadoDaPasta(dir) {
  const arquivos = (await coletarLegado(dir)).sort((a, b) => a.caminho.localeCompare(b.caminho));
  const h = createHash("sha256");
  for (const f of arquivos) {
    h.update(f.caminho);
    h.update(f.conteudo);
  }
  return h.digest("hex");
}

// Confere uma skill do lock. Devolve os problemas e se o hash é o legado do CLI.
async function checarSkill(raiz, lock, nome) {
  if (!nomeValido(nome)) return { problemas: [`nome inválido no lock: ${JSON.stringify(nome)}`], legados: [] };
  const dir = join(raiz, ".agents", "skills", nome);
  const entrada = lock.skills[nome];
  try {
    await readFile(join(dir, "SKILL.md"));
  } catch {
    return { problemas: [`${nome}: falta .agents/skills/${nome}/SKILL.md`], legados: [] };
  }
  if (!entrada.computedHash) return { problemas: [`${nome}: entrada sem computedHash`], legados: [] };
  const atual = await hashDaPasta(dir);
  if (atual === entrada.computedHash) return { problemas: [], legados: [] };
  if ((await hashLegadoDaPasta(dir)) === entrada.computedHash) return { problemas: [], legados: [nome] };
  return {
    problemas: [`${nome}: hash diverge (lock ${entrada.computedHash.slice(0, 12)}, local ${atual.slice(0, 12)})`],
    legados: [],
  };
}

export async function verificar({ raiz = RAIZ } = {}) {
  const lock = JSON.parse(await readFile(join(raiz, "skills-lock.json"), "utf-8"));
  const problemas = [];
  const legados = [];
  const nomes = Object.keys(lock.skills ?? {});
  if (nomes.length === 0) problemas.push("skills-lock.json sem entradas em skills");
  // Promise.all preserva a ordem do lock: a saída de problemas não muda.
  const resultados = await Promise.all(nomes.map((nome) => checarSkill(raiz, lock, nome)));
  for (const r of resultados) {
    problemas.push(...r.problemas);
    legados.push(...r.legados);
  }
  return { ok: problemas.length === 0, nomes, problemas, legados };
}

function rodar(cmd, args, opts = {}) {
  // Barreira final: nada chega ao spawn com caractere fora de ARG_SEGURO.
  const recusado = [cmd, ...args].find((a) => !ARG_SEGURO.test(a));
  if (recusado !== undefined) throw new Error(`argumento recusado antes do spawn: ${JSON.stringify(recusado)}`);
  return spawnSync(cmd, args, {
    cwd: RAIZ,
    stdio: "inherit",
    // shell só no win32, onde npx é npx.cmd; seguro porque os argumentos passam por ARG_SEGURO.
    shell: process.platform === "win32",
    env: { ...process.env, DISABLE_TELEMETRY: "1", DO_NOT_TRACK: "1" },
    ...opts,
  });
}

function reportarVerificacao(r) {
  for (const p of r.problemas) console.error(`FALHA ${p}`);
  if (r.legados.length > 0) console.log(`aviso: hash no formato legado do CLI: ${r.legados.join(", ")}`);
  console.log(r.ok ? `ok: ${r.nomes.length} skills conferidas` : `${r.problemas.length} problema(s)`);
  return r.ok ? 0 : 1;
}

// executar e verificarFn são injetáveis só para teste (espião no lugar do spawn).
export async function atualizar(
  nomesArg,
  { arquivoLock = LOCK, executar = rodar, verificarFn = verificar } = {},
) {
  const lock = JSON.parse(await readFile(arquivoLock, "utf-8"));
  const chaves = Object.keys(lock.skills ?? {});
  const invalidos = [...chaves.filter((n) => !nomeValido(n)), ...nomesArg.filter((n) => !nomeValido(n))];
  if (invalidos.length > 0) {
    console.error(`nome de skill inválido, nada executado: ${invalidos.map((n) => JSON.stringify(n)).join(", ")}`);
    return 1;
  }
  const nomes =
    nomesArg.length > 0 ? nomesArg : chaves.filter((n) => FONTES_PINADAS.has(lock.skills[n].source));
  if (nomes.length === 0) {
    console.error("nenhuma skill de fonte pinada para atualizar");
    return 1;
  }
  // Versão fixa do CLI (1.10.1, medida em 2026-12-11) para o update ser reproduzível.
  const r = executar("npx", ["--yes", `skills@${CLI_SKILLS_VERSAO}`, "update", ...nomes, "-y", "-p"]);
  if (r.status !== 0) {
    console.error(`skills update saiu com ${r.status}; lock não revalidado`);
    return r.status ?? 1;
  }
  console.log("--- diff do skills-lock.json ---");
  executar("git", ["--no-pager", "diff", "--", "skills-lock.json"]);
  console.log("--- verificar após atualizar ---");
  return reportarVerificacao(await verificarFn());
}

async function main() {
  const [modo, ...resto] = process.argv.slice(2);
  if (modo === "verificar") return reportarVerificacao(await verificar());
  if (modo === "atualizar") return atualizar(resto);
  console.error("uso: skills-lock.mjs verificar | atualizar [skill...]");
  return 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
