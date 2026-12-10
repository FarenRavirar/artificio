#!/usr/bin/env node
// delegar-ao-haiku — PreToolUse(Grep|Glob|Bash|PowerShell): busca ampla e leitura de
// log na conversa principal vão para o subagente `ajudante-haiku`, nunca inline.
//
// Origem (2026-12-09): ~/.claude/CLAUDE.md manda delegar, mas a sessão do mantenedor
// rodou 20+ buscas/leituras de log inline até ele cobrar duas vezes. Regra em texto
// não segura; o mantenedor mandou travar por hook.
//
// Subagente (`agent_id` no payload) nunca é barrado. Busca em arquivo único
// (`rg x arquivo.ext`) passa: "arquivo exato conhecido" é a exceção da própria regra.

'use strict';

const { lerPayload } = require(require('node:path').join(__dirname, 'ler-payload.js'));

const INICIO = String.raw`(?:^|[;&|(\n]\s*)(?:rtk\s+)?`;
const BUSCA = new RegExp(`${INICIO}(?:rg|grep|egrep|find|ast-grep)(?![\\w-])`);
const LOG = new RegExp(`${INICIO}(?:ssh\\s+\\S+\\s+['"]?)?(?:docker(?:\\s+compose)?\\s+logs|journalctl)(?![\\w-])`);
const ARQUIVO_UNICO = /^\s*(?:rtk\s+)?(?:rg|grep|egrep)\b(?:\s+-\S+)*\s+(?:"[^"]*"|'[^']*'|\S+)\s+[^\s|;&]+\.\w{1,6}\s*$/;

function decidir(entrada) {
  const { tool_name: ferramenta, tool_input: input = {}, agent_id: subagente } = entrada ?? {};
  if (subagente) return null;
  const comando = input.command ?? '';
  const amplo = ferramenta === 'Grep' || ferramenta === 'Glob'
    || ((ferramenta === 'Bash' || ferramenta === 'PowerShell')
      && (LOG.test(comando) || (BUSCA.test(comando) && !ARQUIVO_UNICO.test(comando))));
  if (!amplo) return null;
  return '[delegar-ao-haiku] busca ampla e leitura de log não rodam na conversa principal. '
    + 'Chame Agent(subagent_type="ajudante-haiku") com caminho, objetivo e formato curto de resposta. '
    + 'Arquivo ou símbolo exato já conhecido: LSP, Read ou `rg padrão arquivo.ext`.';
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

module.exports = { decidir };
