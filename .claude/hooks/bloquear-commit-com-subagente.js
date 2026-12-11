#!/usr/bin/env node
// bloquear-commit-com-subagente — PreToolUse(Bash|PowerShell): na conversa principal,
// `git commit` é negado enquanto houver subagente ativo na mesma sessão.
//
// Origem (2026-12-11): o mantenedor pediu a trava por hook, porque lembrar não segura
// entre sessões. Commit com subagente ainda rodando mistura o que o subagente está
// editando com o que a conversa principal está commitando.
//
// Como detecta "ativo" (medido em ~/.claude/projects/<projeto>/<session_id>/subagents/):
// cada subagente tem `agent-<id>.meta.json` e `agent-<id>.jsonl`. Os que terminaram
// gravam `"finished": true`. Medido em 2026-12-11: 13 metas sem a chave, mas 11 deles
// tinham o jsonl parado havia dias (morreram sem gravar `finished`). Por isso "ativo"
// exige também jsonl mexido nos últimos 30 min. Medido: o subagente em andamento
// gravou às 02:01; os parados, de 2026-07 a 2026-12-10.
//
// Escopo: só chamadas sem `agent_id` (conversa principal). Chamada de subagente segue
// com git-fora-de-subagente, que já barra commit/push dentro dele.
//
// Falha aberta: payload ilegível, sessão sem pasta de subagentes ou meta ilegível não
// bloqueiam. Um hook que trava o trabalho sem motivo é pior que a ausência da trava.

'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { lerPayload } = require(path.join(__dirname, 'ler-payload.js'));

const GIT_COMMIT = /(?:^|[;&|(\n]\s*)(?:rtk\s+)?git(?:\s+-[Cc]\s+(?:"[^"]*"|'[^']*'|\S+))*\s+commit(?![\w-])/;
const FERRAMENTAS_SHELL = new Set(['Bash', 'PowerShell']);
const RAIZ_PROJETOS = path.join(os.homedir(), '.claude', 'projects');

const JANELA_ATIVO_MS = 30 * 60 * 1000;

/** Lista os subagentes da sessão que ainda não terminaram e gravaram há pouco. */
function subagentesAtivos(sessionId, raiz = RAIZ_PROJETOS, agora = Date.now()) {
  if (typeof sessionId !== 'string' || !sessionId || /[\\/]|\.\./.test(sessionId)) return [];
  let projetos;
  try {
    projetos = fs.readdirSync(raiz);
  } catch {
    return [];
  }
  const ativos = [];
  for (const projeto of projetos) {
    const dir = path.join(raiz, projeto, sessionId, 'subagents');
    let arquivos;
    try {
      arquivos = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const arquivo of arquivos.filter((f) => f.endsWith('.meta.json'))) {
      try {
        const meta = JSON.parse(fs.readFileSync(path.join(dir, arquivo), 'utf8'));
        if (meta.finished === true) continue;
        const jsonl = path.join(dir, arquivo.replace(/\.meta\.json$/, '.jsonl'));
        const gravou = fs.statSync(jsonl).mtimeMs;
        if (agora - gravou <= JANELA_ATIVO_MS) ativos.push(meta.description || arquivo);
      } catch {
        // meta ou jsonl ilegível: não conta como ativo (falha aberta)
      }
    }
  }
  return ativos;
}

function decidir(entrada, raiz) {
  const { tool_name: ferramenta, tool_input: input = {}, agent_id: subagente, session_id: sessao } = entrada ?? {};
  if (!FERRAMENTAS_SHELL.has(ferramenta) || subagente) return null;
  if (!GIT_COMMIT.test(input.command ?? '')) return null;
  const ativos = subagentesAtivos(sessao, raiz);
  if (ativos.length === 0) return null;
  return `[bloquear-commit-com-subagente] Há ${ativos.length} subagente(s) ativo(s) nesta sessão `
    + `(${ativos.map((a) => `"${a}"`).join(', ')}). Não faça git commit enquanto eles rodam: `
    + 'espere terminarem e confira o que cada um deixou na árvore antes de commitar.';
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

module.exports = { decidir, subagentesAtivos };
