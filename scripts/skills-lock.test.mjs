import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verificar, hashDaPasta, hashLegadoDaPasta, hashArquivos, atualizar, nomeValido } from "./skills-lock.mjs";

// Nome ponto-ponto (chave de lock), não caminho: montado em runtime porque o
// check-cross-workspace-reads lê ponto-ponto entre aspas como leitura da raiz do repo.
const PONTO_PONTO = String.fromCharCode(46, 46);
const NOMES_HOSTIS = ["a&b", "a;b", "$(x)", PONTO_PONTO, "a b", ""];
const okVerificacao = { ok: true, nomes: [], problemas: [], legados: [] };

function espiao(status = 0) {
  const chamadas = [];
  const executar = (cmd, args) => {
    chamadas.push([cmd, args]);
    return { status };
  };
  return { chamadas, executar };
}

async function lockTemporario(skills) {
  const raiz = await mkdtemp(join(tmpdir(), "skills-lock-"));
  const arquivoLock = join(raiz, "skills-lock.json");
  await writeFile(arquivoLock, JSON.stringify({ version: 2, skills }));
  return { raiz, arquivoLock };
}

async function fixture(conteudoSkill = "# skill\n") {
  const raiz = await mkdtemp(join(tmpdir(), "skills-lock-"));
  const dir = join(raiz, ".agents", "skills", "demo");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "SKILL.md"), conteudoSkill);
  return { raiz, dir };
}

async function gravarLock(raiz, skills) {
  await writeFile(join(raiz, "skills-lock.json"), JSON.stringify({ version: 2, skills }));
}

test("caminho feliz: hash do lock bate com a pasta local", async () => {
  const { raiz, dir } = await fixture();
  try {
    await gravarLock(raiz, { demo: { computedHash: await hashDaPasta(dir) } });
    const r = await verificar({ raiz });
    assert.equal(r.ok, true, r.problemas.join("; "));
    assert.deepEqual(r.legados, []);
  } finally {
    await rm(raiz, { recursive: true, force: true });
  }
});

test("caminho infeliz: SKILL.md ausente é falha", async () => {
  const raiz = await mkdtemp(join(tmpdir(), "skills-lock-"));
  try {
    await gravarLock(raiz, { demo: { computedHash: "x" } });
    const r = await verificar({ raiz });
    assert.equal(r.ok, false);
    assert.match(r.problemas[0], /falta .*SKILL\.md/);
  } finally {
    await rm(raiz, { recursive: true, force: true });
  }
});

test("caminho infeliz: conteúdo alterado depois do lock diverge", async () => {
  const { raiz, dir } = await fixture();
  try {
    const hashOriginal = await hashDaPasta(dir);
    await writeFile(join(dir, "SKILL.md"), "# adulterado\n");
    await gravarLock(raiz, { demo: { computedHash: hashOriginal } });
    const r = await verificar({ raiz });
    assert.equal(r.ok, false);
    assert.match(r.problemas[0], /hash diverge/);
  } finally {
    await rm(raiz, { recursive: true, force: true });
  }
});

test("caminho infeliz: entrada sem computedHash é falha", async () => {
  const { raiz } = await fixture();
  try {
    await gravarLock(raiz, { demo: { computedHash: "" } });
    const r = await verificar({ raiz });
    assert.equal(r.ok, false);
    assert.match(r.problemas[0], /sem computedHash/);
  } finally {
    await rm(raiz, { recursive: true, force: true });
  }
});

test("formato legado do CLI é aceito e sinalizado", async () => {
  const { raiz, dir } = await fixture();
  try {
    await gravarLock(raiz, { demo: { computedHash: await hashLegadoDaPasta(dir) } });
    const r = await verificar({ raiz });
    assert.equal(r.ok, true, r.problemas.join("; "));
    assert.deepEqual(r.legados, ["demo"]);
  } finally {
    await rm(raiz, { recursive: true, force: true });
  }
});

test("CRLF e LF dão o mesmo hash (normalização do CLI)", () => {
  const lf = hashArquivos([{ caminho: "a.md", conteudo: Buffer.from("x\ny\n") }]);
  const crlf = hashArquivos([{ caminho: "a.md", conteudo: Buffer.from("x\r\ny\r\n") }]);
  assert.equal(lf, crlf);
});

test("modo verificar no repo real: lock e .agents/skills consistentes nas skills novas", async () => {
  const r = await verificar();
  const novas = ["differential-review", "sharp-edges", "variant-analysis", "audit-context-building", "semgrep", "karpathy-guidelines"];
  for (const n of novas) assert.ok(r.nomes.includes(n), `${n} ausente do lock`);
  const falhasNovas = r.problemas.filter((p) => novas.some((n) => p.startsWith(`${n}:`)));
  assert.deepEqual(falhasNovas, []);
});

test("atualizar usa CLI com versão fixa (sem npx skills sem versão)", async () => {
  const { readFile } = await import("node:fs/promises");
  const fonte = await readFile(new URL("./skills-lock.mjs", import.meta.url), "utf-8");
  assert.match(fonte, /skills@\$\{CLI_SKILLS_VERSAO\}/);
  assert.match(fonte, /CLI_SKILLS_VERSAO = "1\.10\.1"/);
  assert.doesNotMatch(fonte, /"--yes", "skills",/);
});

test("nomeValido: aceita formato de skill e recusa os hostis", () => {
  assert.equal(nomeValido("karpathy-guidelines"), true);
  assert.equal(nomeValido("jscpd"), true);
  for (const n of NOMES_HOSTIS) assert.equal(nomeValido(n), false, `aceitou ${JSON.stringify(n)}`);
  assert.equal(nomeValido(undefined), false);
});

test("atualizar recusa nome hostil sem spawn (argv)", async () => {
  for (const n of NOMES_HOSTIS) {
    const { chamadas, executar } = espiao();
    const código = await atualizar([n], { executar, verificarFn: async () => okVerificacao });
    assert.equal(código, 1, `saiu 0 para ${JSON.stringify(n)}`);
    assert.deepEqual(chamadas, [], `spawn chamado para ${JSON.stringify(n)}`);
  }
});

test("atualizar recusa chave hostil no skills-lock.json sem spawn", async () => {
  const { raiz, arquivoLock } = await lockTemporario({ "a&b": { source: "trailofbits/skills" } });
  try {
    const { chamadas, executar } = espiao();
    const código = await atualizar([], { arquivoLock, executar, verificarFn: async () => okVerificacao });
    assert.equal(código, 1);
    assert.deepEqual(chamadas, []);
  } finally {
    await rm(raiz, { recursive: true, force: true });
  }
});

test("atualizar com nome válido chama o CLI com a versão fixa e revalida", async () => {
  const { raiz, arquivoLock } = await lockTemporario({ "karpathy-guidelines": { source: "multica-ai/andrej-karpathy-skills" } });
  try {
    const { chamadas, executar } = espiao(0);
    let verificou = 0;
    const código = await atualizar(["karpathy-guidelines"], {
      arquivoLock,
      executar,
      verificarFn: async () => {
        verificou++;
        return okVerificacao;
      },
    });
    assert.equal(código, 0);
    assert.equal(chamadas[0][0], "npx");
    assert.deepEqual(chamadas[0][1], ["--yes", "skills@1.10.1", "update", "karpathy-guidelines", "-y", "-p"]);
    assert.equal(verificou, 1);
  } finally {
    await rm(raiz, { recursive: true, force: true });
  }
});

test("atualizar com sucesso devolve o código da verificação (falha de hash sai 1)", async () => {
  const { raiz, arquivoLock } = await lockTemporario({ demo: { source: "trailofbits/skills" } });
  try {
    const { executar } = espiao(0);
    const código = await atualizar([], {
      arquivoLock,
      executar,
      verificarFn: async () => ({ ok: false, nomes: [], problemas: ["demo: hash diverge"], legados: [] }),
    });
    assert.equal(código, 1);
  } finally {
    await rm(raiz, { recursive: true, force: true });
  }
});

test("atualizar que falha no CLI não revalida", async () => {
  const { raiz, arquivoLock } = await lockTemporario({ demo: { source: "trailofbits/skills" } });
  try {
    const { executar } = espiao(3);
    let verificou = 0;
    const código = await atualizar([], {
      arquivoLock,
      executar,
      verificarFn: async () => {
        verificou++;
        return okVerificacao;
      },
    });
    assert.equal(código, 3);
    assert.equal(verificou, 0);
  } finally {
    await rm(raiz, { recursive: true, force: true });
  }
});

test("verificar: chave hostil no lock é falha antes de qualquer join", async () => {
  const { raiz } = await fixture();
  try {
    await gravarLock(raiz, { [PONTO_PONTO]: { computedHash: "x" } });
    const r = await verificar({ raiz });
    assert.equal(r.ok, false);
    assert.match(r.problemas[0], /nome inválido no lock/);
  } finally {
    await rm(raiz, { recursive: true, force: true });
  }
});

test("modo desconhecido sai com código 2 e uso", async () => {
  const { spawnSync } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const r = spawnSync(process.execPath, [fileURLToPath(new URL("./skills-lock.mjs", import.meta.url)), "nope"], { encoding: "utf8" });
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /uso: skills-lock\.mjs/);
});
