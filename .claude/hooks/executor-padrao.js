#!/usr/bin/env node
// executor-padrao — UserPromptSubmit + PreToolUse(Agent): o mantenedor fixa o
// executor padrão da conversa com "use X como padrão"; enquanto valer, um Agent
// com outro subagent_type é negado.
//
// Origem (2026-12-09): o mantenedor mandou travar por hook, porque lembrar não
// segura entre sessões. Molde: git-fora-de-subagente.js.
//
// Estado fica num arquivo temporário por sessão (os.tmpdir()). Sem arquivo,
// libera. Payload ilegível nunca bloqueia.
//
// Origem (2026-12-09, bug): um prompt que CITAVA a frase dentro de texto colado
// gravou um padrão falso. Por isso a frase só casa fora de citação.

'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { lerPayload } = require(path.join(__dirname, 'ler-payload.js'));

const FRASE = /\b(?:use|usar)\s+(?:o\s+)?([\w:.-]+)\s+como\s+padr[aã]o\b/i;
const PLACEHOLDERS = ['x', 'y', 'nome', 'executor-x'];
const LEITURA_E_FERRAMENTAS = ['ajudante-haiku', 'Explore', 'Plan', 'web-fetch', 'claude-code-guide', 'statusline-setup'];
const PREFIXOS_LIBERADOS = ['agent-skills:', 'caveman:'];

function arquivoDaSessao(entrada) {
  // session_id vai para nome de arquivo: o que não for [\w-] vira "_".
  const sessao = String(entrada?.session_id || 'sem-sessao').replace(/[^\w-]/g, '_');
  return path.join(os.tmpdir(), `claude-executor-padrao-${sessao}.json`);
}

// Trecho citado (colado, entre aspas ou em código) não é pedido: sai antes de casar.
// shortcut: aspas de uma linha só; citação que atravessa linhas fora de bloco não sai.
function semCitacoes(texto) {
  return texto
    .replace(/<pasted_content\b[^>]*>[\s\S]*?<\/pasted_content>/gi, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/“[^”\n]*”/g, ' ')
    .replace(/"[^"\n]*"/g, ' ');
}

// Nome de uma letra e placeholders não são agente. Lista de nomes reais: shortcut, só o formato.
function nomeValido(nome) {
  return nome.length > 1 && !PLACEHOLDERS.includes(nome.toLowerCase());
}

function lerPadrao(arquivo) {
  try {
    const executor = JSON.parse(fs.readFileSync(arquivo, 'utf8')).executor;
    return typeof executor === 'string' && executor ? executor : null;
  } catch {
    return null; // sem arquivo ou arquivo ilegível: sem padrão
  }
}

function liberado(tipo, padrao) {
  return tipo === padrao
    || LEITURA_E_FERRAMENTAS.includes(tipo)
    || PREFIXOS_LIBERADOS.some((prefixo) => String(tipo).startsWith(prefixo));
}

/**
 * UserPromptSubmit: grava o padrão quando a frase casa fora de citação e o nome é válido (sobrescreve) e devolve null.
 * PreToolUse(Agent): devolve o motivo da negação, ou null para liberar.
 */
function decidir(entrada) {
  if (entrada?.hook_event_name === 'UserPromptSubmit') {
    const texto = typeof entrada.prompt === 'string' ? semCitacoes(entrada.prompt) : '';
    const casou = FRASE.exec(texto);
    if (casou && nomeValido(casou[1])) fs.writeFileSync(arquivoDaSessao(entrada), JSON.stringify({ executor: casou[1] }));
    return null;
  }
  if (entrada?.tool_name !== 'Agent' || entrada.agent_id) return null; // subagente sempre passa
  const padrao = lerPadrao(arquivoDaSessao(entrada));
  if (!padrao) return null;
  if (liberado(entrada.tool_input?.subagent_type, padrao)) return null;
  return `[executor-padrao] o executor padrão desta conversa é "${padrao}"; troque para ele sem questionar. `
    + 'Só o mantenedor muda o padrão ("use X como padrão").';
}

if (require.main === module) {
  lerPayload((raw) => {
    let motivo = null;
    try {
      motivo = decidir(JSON.parse(raw));
    } catch {
      process.exit(0); // payload ilegível ou falha de estado nunca bloqueia trabalho
    }
    if (motivo) {
      console.log(JSON.stringify({
        hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: motivo },
      }));
    }
    process.exit(0);
  });
}

module.exports = { decidir, arquivoDaSessao };
