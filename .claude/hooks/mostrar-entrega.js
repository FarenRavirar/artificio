#!/usr/bin/env node
// mostrar-entrega — Stop: quando a rodada usou o subagente `executor`, a resposta
// final tem de dizer qual executor foi usado, mostrar o diff e a saída dos testes.
//
// Origem (2026-12-09): o mantenedor mandou travar por hook, porque lembrar não
// segura entre sessões. Molde: caveman-resposta-final.js (cobra uma vez por parada).
//
// Lê o transcript (JSONL) e olha só a rodada atual: desde a última mensagem de
// usuário que não seja tool_result. Sem transcript legível, libera.

'use strict';

const fs = require('node:fs');
const path = require('node:path');

const { lerPayload } = require(path.join(__dirname, 'ler-payload.js'));

const SUBAGENTE = 'executor';

// Os três sinais que a entrega precisa conter (case-insensitive).
const SINAIS = [
  { rotulo: 'a palavra "executor"', ok: (t) => /executor/i.test(t) },
  { rotulo: '"diff" (ou git diff)', ok: (t) => /diff/i.test(t) },
  { rotulo: 'saída dos testes (pass, fail, ✔, testes ou tests)', ok: (t) => /pass|fail|✔|testes|tests/i.test(t) },
];

const conteudoDe = (msg) => {
  const c = msg?.content;
  if (typeof c === 'string') return [{ type: 'text', text: c }];
  return Array.isArray(c) ? c : [];
};

// Mensagem de usuário real: texto puro, ou bloco que não seja tool_result.
const ehUsuarioReal = (msg) => typeof msg?.content === 'string' || conteudoDe(msg).some((b) => b?.type !== 'tool_result');

function rodadaAtual(linhas) {
  let rodada = [];
  for (const linha of linhas) {
    const msg = linha?.message ?? linha;
    if (msg?.role === 'user' || linha?.type === 'user') {
      if (ehUsuarioReal(msg)) rodada = [];
    } else if (msg?.role === 'assistant' || linha?.type === 'assistant') {
      rodada.push(msg);
    }
  }
  return rodada;
}

const usouExecutor = (rodada) => rodada.some((msg) => conteudoDe(msg).some(
  (b) => b?.type === 'tool_use' && b.name === 'Agent' && b.input?.subagent_type === SUBAGENTE,
));

// Texto da última mensagem do assistente que tem texto (a resposta final).
function textoFinal(rodada) {
  for (let i = rodada.length - 1; i >= 0; i -= 1) {
    const texto = conteudoDe(rodada[i]).filter((b) => b?.type === 'text').map((b) => b.text).join('\n');
    if (texto.trim()) return texto;
  }
  return '';
}

// Linha de JSON inválida é ignorada, não invalida o transcript inteiro.
function lerLinhas(caminho) {
  return fs.readFileSync(caminho, 'utf8').split('\n').filter(Boolean).flatMap((l) => {
    try { return [JSON.parse(l)]; } catch { return []; }
  });
}

/**
 * Devolve o motivo da cobrança, ou null para liberar a parada.
 */
function decidir(entrada) {
  if (entrada?.stop_hook_active) return null; // cobra uma vez por parada
  let rodada;
  try {
    rodada = rodadaAtual(lerLinhas(entrada.transcript_path));
  } catch {
    return null; // sem transcript legível, não há o que cobrar
  }
  if (!usouExecutor(rodada)) return null;
  const texto = textoFinal(rodada);
  const faltas = SINAIS.filter((s) => !s.ok(texto)).map((s) => s.rotulo);
  if (faltas.length === 0) return null;
  return '[mostrar-entrega] no fim, mostre qual executor foi usado, o diff e a saída dos testes. '
    + `Falta: ${faltas.join('; ')}.`;
}

if (require.main === module) {
  lerPayload((raw) => {
    let motivo = null;
    try {
      motivo = decidir(JSON.parse(raw));
    } catch {
      process.exit(0); // payload ilegível nunca bloqueia
    }
    if (motivo) {
      // Mesmo canal do caveman-resposta-final.js: exit 2 + stderr entrega o texto ao modelo em Stop.
      process.stderr.write(motivo);
      process.stdout.write(JSON.stringify({ decision: 'block', reason: motivo }));
      process.exit(2);
    }
    process.exit(0);
  });
}

module.exports = { decidir };
