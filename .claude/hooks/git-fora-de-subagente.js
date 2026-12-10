#!/usr/bin/env node
// git-fora-de-subagente — PreToolUse(Bash|PowerShell|Agent): `git commit` e
// `git push` rodam direto na conversa principal, nunca em subagente.
//
// Origem (2026-12-08): commit + push delegados a um subagente levaram 321 s para
// 4 comandos (cada passo espera o modelo; 54 s parados entre commit e push). O
// mantenedor mandou travar por hook, porque lembrar não segura entre sessões.

'use strict';

const { lerPayload } = require(require('node:path').join(__dirname, 'ler-payload.js'));

const GIT = /(?:^|[;&|(\n]\s*)(?:rtk\s+)?git(?:\s+-[Cc]\s+(?:"[^"]*"|'[^']*'|\S+))*\s+(?:commit|push)(?![\w-])/;
const DELEGACAO = /^\s*(?:fazer\s+)?(?:git\s+)?(?:commit|push)\b/i;

function decidir(entrada) {
  const { tool_name: ferramenta, tool_input: input = {}, agent_id: subagente } = entrada ?? {};
  const bloqueia = ferramenta === 'Agent'
    ? DELEGACAO.test(input.description ?? '')
    : Boolean(subagente) && GIT.test(input.command ?? '');
  if (!bloqueia) return null;
  return '[git-fora-de-subagente] commit/push não se delega: rode direto na conversa principal, '
    + 'num comando só (`git add ... && git commit -F - <<\'EOF\' ... EOF && git push`). '
    + 'Se você é o subagente, pare e devolva isto a quem chamou.';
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
