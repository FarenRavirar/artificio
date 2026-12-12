#!/usr/bin/env node
// sessao-principal-so-orquestra — PreToolUse(Bash|PowerShell|Edit|Write|NotebookEdit).
// A sessão principal só planeja, lê e confere; edição, teste, lint, build e
// type-check vão ao subagente executor.
//
// Origem (2026-12-09): o mantenedor mandou travar por hook a regra "sessão principal
// só planeja, lê e confere; edição, teste, lint, build e type-check vão ao subagente
// executor", porque lembrar não segura entre sessões.
//
// NEGAR = true: a chamada fora da regra sai com permissionDecision deny. Com NEGAR =
// false o hook só registra em os.tmpdir()/claude-orquestra-payload.log (modo medição).

'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { lerPayload } = require(path.join(__dirname, 'ler-payload.js'));

const NEGAR = true;
const LOG = path.join(os.tmpdir(), 'claude-orquestra-payload.log');
const WIN = process.platform === 'win32';

const FERRAMENTAS_SHELL = new Set(['Bash', 'PowerShell']);
const FERRAMENTAS_EDICAO = new Set(['Edit', 'Write', 'NotebookEdit']);

const HEREDOC = /(git commit -F -)[ \t]*<<-?'?EOF'?[ \t]*\r?\n(?:[\s\S]*?\r?\n)?EOF(?![\w])/;
const SEPARADOR = /&&|\|\||;|\||\r?\n/;
// Redirecionamento de descarte de erro: não escreve arquivo, então sai antes do teste de < e >.
// Lookbehind e lookahead impedem casar `12>/dev/null` ou `2>/dev/nullx`.
const REDIR_INOFENSIVO = /(?<!\w)2>(?:\/dev\/null|&1|NUL)(?=\s|$|[;&|])/g;
const FIND_ESCRITA = /(?:^|\s)-(?:exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)(?=\s|$)/;
const GIT_OUTPUT = /(?:^|\s)--output(?:=|\s|$)/;
// Pega `-s`, `--set` e combinados como `-us` (date aceita flags agrupadas).
const DATE_AJUSTE = /(?:^|\s)(?:--set(?:=|\s|$)|-[A-Za-z]*s[A-Za-z]*(?=\s|$))/;

const PROIBIDOS = [
  [/`/, 'crase (escape/subshell)'],
  [/\$\(/, '$( (subshell)'],
  [/\b(?:bash|sh)\s+-c\b|\s-lc\b/, 'bash -c / sh -c / -lc'],
  [/\b(?:pwsh|powershell)(?:\.exe)?\s+-c\b/i, 'pwsh -c / powershell -c'],
  [/-Command\b/i, '-Command'],
  [/Invoke-Expression|\biex\b/i, 'Invoke-Expression / iex'],
];

// Exceção nominal (mantenedor, autorização por ação): commit com SKIP_MIGRATION_TESTS=1
// e -F (arquivo ou "-"). Casa o comando INTEIRO, sem separador, sem aspas, sem outro
// prefixo de ambiente. Continua em ask (settings.json `permissions.ask`), então
// cada commit ainda pede aprovação ao mantenedor. Qualquer desvio cai na regra geral.
const COMMIT_COM_SKIP = /^SKIP_MIGRATION_TESTS=1 git commit -F (?:-|[A-Za-z0-9._\\/:~-]+)$/;

const PERMITIDOS = [
  /^(?:ls|cat|head|tail|wc|date|pwd|cd|rg|grep|find|read)(?:\s|$)/,
  /^git\s+(?:status|diff|log|show|rev-parse|add|push)(?:\s|$)/,
  /^git\s+commit\s+-F\s+-$/,
  /^gh\s+pr\s+create(?:\s|$)/,
  // Rerun de job já existente (pedido nominal do mantenedor, 2026-12-11). Só id numérico e
  // --failed/--job <id>: `gh run delete` e qualquer outra forma continuam fora da lista.
  /^gh\s+run\s+rerun\s+\d+(?:\s+(?:--failed|--job\s+\d+))*$/,
  /^docker\s+ps(?:\s|$)/,
  /^ssh\s+faren\s+(["'])docker\s+(?:ps|logs|inspect)\b[^"']*\1$/,
  /^(?:Get-Content|Get-ChildItem|Select-String|Get-Date|Test-Path)(?:\s|$)/i,
];

const MENSAGEM = '[sessao-principal-so-orquestra] a sessão principal só planeja, lê e confere. '
  + 'Delegue ao executor (Agent subagent_type="executor") com diretório, objetivo em uma frase, '
  + 'arquivos que pode tocar, restrições e aceite (comando exato e saída esperada). '
  + 'Exceção: commit e push rodam aqui, com autorização nominal.';

// Caminho normalizado para comparar: absoluto, barras '/', minúsculo no Windows.
function norm(p) {
  const r = path.resolve(p).replace(/\\/g, '/');
  return WIN ? r.toLowerCase() : r;
}

function dentroDoScratchpad(p) {
  const n = norm(p);
  const tmp = norm(os.tmpdir());
  return n.startsWith(`${tmp}/claude/`)
    || n.startsWith(`${tmp}/claude-`)
    || n.startsWith('/tmp/claude-');
}

function dentroDeMemoria(p) {
  const n = norm(p);
  const prefixo = `${norm(os.homedir())}/.claude/projects/`;
  if (!n.startsWith(prefixo)) return false;
  const resto = n.slice(prefixo.length).split('/');
  return resto.length >= 3 && resto[1] === 'memory';
}

function motivoEdicao(input) {
  const alvo = input.file_path ?? input.notebook_path;
  if (typeof alvo !== 'string' || alvo === '') return 'edição sem caminho de arquivo';
  if (dentroDoScratchpad(alvo) || dentroDeMemoria(alvo)) return null;
  return `edição fora do scratchpad e da memória: ${alvo}`;
}

function motivoShell(comando) {
  if (typeof comando !== 'string' || comando.trim() === '') return 'comando vazio';
  const limpo = comando.replace(HEREDOC, '$1');
  if (COMMIT_COM_SKIP.test(limpo.trim())) return null;
  for (const [regex, rotulo] of PROIBIDOS) {
    if (regex.test(limpo)) return `comando contém ${rotulo}`;
  }
  const semRedirInofensivo = limpo.replace(REDIR_INOFENSIVO, ' ');
  if (/[<>]/.test(semRedirInofensivo)) return 'comando contém redirecionamento (< ou >)';
  const segmentos = semRedirInofensivo.split(SEPARADOR)
    .map((s) => s.trim().replace(/^rtk\s+/, ''))
    .filter(Boolean);
  if (segmentos.length === 0) return 'comando vazio';
  for (const seg of segmentos) {
    const motivo = motivoSegmento(seg);
    if (motivo) return motivo;
  }
  return null;
}

function motivoSegmento(seg) {
  if (/^find(?:\s|$)/.test(seg) && FIND_ESCRITA.test(seg)) return 'find com ação que escreve ou executa';
  if (/^git\s+(?:diff|log|show)(?:\s|$)/.test(seg) && GIT_OUTPUT.test(seg)) return 'git diff/log/show com --output escreve arquivo';
  if (/^date(?:\s|$)/.test(seg) && DATE_AJUSTE.test(seg)) return 'date com -s/--set altera o relógio';
  if (!PERMITIDOS.some((regex) => regex.test(seg))) return `segmento fora da lista de leitura/git/gh: "${seg}"`;
  return null;
}

function decidir(entrada) {
  if (entrada?.agent_id) return null; // subagente é livre
  const ferramenta = entrada?.tool_name;
  const input = entrada?.tool_input ?? {};
  let motivo = null;
  if (FERRAMENTAS_SHELL.has(ferramenta)) motivo = motivoShell(input.command);
  else if (FERRAMENTAS_EDICAO.has(ferramenta)) motivo = motivoEdicao(input);
  if (!motivo) return null;
  return `${MENSAGEM} Motivo: ${motivo}.`;
}

function registrar(entrada, motivo) {
  const linha = {
    t: new Date().toISOString(),
    tool_name: entrada?.tool_name ?? null,
    tem_agent_id: Boolean(entrada?.agent_id),
    agent_id: entrada?.agent_id ?? null,
    motivo_que_negaria: motivo,
  };
  try {
    fs.appendFileSync(LOG, `${JSON.stringify(linha)}\n`);
  } catch {
    // registro nunca bloqueia trabalho
  }
}

if (require.main === module) {
  lerPayload((raw) => {
    let entrada;
    let motivo;
    try {
      entrada = JSON.parse(raw);
      motivo = decidir(entrada);
    } catch {
      process.exit(0); // payload ilegível nunca bloqueia trabalho
    }
    if (!NEGAR) {
      registrar(entrada, motivo);
      process.exit(0);
    }
    if (motivo) {
      console.log(JSON.stringify({
        hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: motivo },
      }));
    }
    process.exit(0);
  });
}

module.exports = { decidir, NEGAR };
