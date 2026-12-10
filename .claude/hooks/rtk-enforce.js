#!/usr/bin/env node
// rtk-enforce — PreToolUse(Bash): BLOQUEIA comando cru que o `rtk hook claude`
// deixa passar sem reescrever.
//
// Por que existe: o hook oficial do rtk reescreve a maior parte dos comandos
// (cat/grep/git/tsc/vitest/npx...), mas tem lacunas reais — medidas com
// `rtk hook check` em 2026-07-27, rtk 0.44.0 (remedido em 2026-10-28, rtk 1.1.0:
// mesmas lacunas: pnpm test/build/verify:api/--filter, sed -n e head -c):
//
//   pnpm verify:api          -> No rewrite       <-- lacuna
//   pnpm test                -> No rewrite       <-- lacuna
//   pnpm --filter x test     -> No rewrite       <-- lacuna
//   pnpm run build           -> rtk pnpm run build   (ok)
//   npx vitest run           -> rtk vitest           (ok)
//
// O padrão da falha é `pnpm <script>` sem o `run` explícito. Como o rtk NÃO
// tem modo bloqueante (só reescrita transparente + `exclude_commands` para
// opt-out), a barreira precisa vir do lado do Claude Code, que aceita
// `permissionDecision: "deny"` no PreToolUse.
//
// Por que BLOQUEAR e não reescrever: reescrever silenciosamente esconde o erro
// e o agente nunca aprende o padrão. Um deny devolve o motivo ao agente, que
// reemite o comando certo no mesmo turno — e o incidente fica visível.
//
// Ordem importa: este hook roda DEPOIS do `rtk hook claude` no array de hooks,
// então só vê comando que o rtk já decidiu não reescrever.


const { lerPayload } = require(require('node:path').join(__dirname, 'ler-payload.js'));
const CWD_MARKER = /(^|\s)(cd\s+\S+\s*&&\s*)?/;

// Cada regra: se `test` casa e `allow` não casa, bloqueia com `fix`.
// ORDEM IMPORTA — a primeira que casar decide. `pnpm-filter` vem antes de
// `pnpm-script-sem-run` porque `--filter` também casa o padrão genérico, e a
// regra genérica produziria `rtk pnpm run --filter x test` (ordem inválida).
const RULES = [
  {
    // verify:api é OPCIONAL (AGENTS.md §Diagnóstico local e §PR, Commit e Push;
    // decisão do mantenedor, 2026-12-09): não é gate de commit nem de CI. Mesmo
    // assim agentes o rodaram por causa do texto antigo do AGENTS.md e de
    // prompts, e cada rodada custou minutos de bundle/OpenAPI.
    //
    // Bypass: prefixo `ALLOW_VERIFY_API=1` no próprio comando (só para aquele
    // comando; nada fica exportado no shell). O bypass sai do `test`, não do
    // `allow`: a lista de prefixos de ambiente não consome `ALLOW_VERIFY_API=1`,
    // então o segmento com esse prefixo não casa. Assim `ALLOW_VERIFY_API=1 x;
    // pnpm verify:api` continua negado no segundo segmento, e `ALLOW_VERIFY_API=0`
    // também nega. O `allow` fica sem casar nada (`(?!)`) porque a regra já decide
    // pelo `test`; o loop abaixo exige a chave.
    //
    // shortcut: `ALLOW_VERIFY_API=1 pnpm run verify:api` (sem rtk) passa cru:
    // as regras de pnpm também não enxergam prefixo de variável de ambiente.
    name: 'verify-api-opcional',
    test: /(^|[;&|]\s*)(?:(?!ALLOW_VERIFY_API=1\s)[A-Za-z_][A-Za-z0-9_]*=\S+\s+)*(?:rtk\s+)?(?:pnpm\s+(?:run\s+)?verify:api\b|(?:npx\s+)?tsx\s+scripts[/\\]api[/\\]verify-api\b)/,
    allow: /(?!)/,
    fix: () => 'pedir ao mantenedor; só se ele pedir: ALLOW_VERIFY_API=1 rtk pnpm run verify:api',
    why: 'verify:api é opcional (AGENTS.md): só roda se o mantenedor pedir; peça a ele.',
  },
  {
    // Medido em 2026-08-07 com `rtk hook check` (rtk 0.44.0): `cat`, `head` e
    // `tail` SÃO reescritos pela camada 1 (viram `rtk read` com --max-lines /
    // --tail-lines), mas `sed -n 'N,Mp'` e `awk 'NR<N'` devolvem "No rewrite".
    // Mesma intenção — ler um trecho —, mesma economia perdida, e nenhuma
    // barreira nas duas camadas.
    //
    // Não é hipótese: nesta sessão o agente usou `sed -n` 4x para ler trecho de
    // workflow e de compose, sem que nada reclamasse. `head`/`tail` no mesmo
    // lugar teriam sido reescritos sozinhos.
    //
    // Só bloqueia a forma de LEITURA de arquivo (`-n 'N,Mp' arquivo`). `sed`
    // como filtro de pipe (`... | sed 's/x/y/'`) é transformação de texto, não
    // leitura, e continua livre — foi assim que a saída de `.env` da VM foi
    // filtrada para não imprimir segredo.
    name: 'leitura-parcial-crua',
    test: /(^|[;&]\s*)(sed\s+-n\s+["']?\d+\s*,\s*\d+p|awk\s+["']NR\s*[<>=]|head\s+-c\s*\d+\s+(?:"[^"]+"|'[^']+'|[^|;&\s]+))/,
    // `sed`/`awk` depois de pipe são filtros, pois `test` só aceita início,
    // `;` ou `&`. `rtk` na frente também passa.
    allow: /(^|[;&|]\s*)rtk\s+/,
    fix: (cmd) => {
      const head = /\bhead\s+-c\s*\d+\s+(?:"([^"]+)"|'([^']+)'|([^|;&\s]+))/.exec(cmd);
      if (head) {
        const target = head[1] || head[2] || head[3];
        return `rtk read "${target.replace(/"/g, '\\"')}"`;
      }
      // Extrai o alvo: último token que parece caminho de arquivo.
      const file = cmd.trim().split(/\s+/).filter((t) => /[./\\]/.test(t) && !/^["']/.test(t)).pop();
      const target = file || '<arquivo>';
      const range = /-n\s+["']?(\d+)\s*,\s*(\d+)p/.exec(cmd);
      if (range) {
        const offset = Number(range[1]);
        const limit = Number(range[2]) - offset + 1;
        return `Read(file_path="${target}", offset=${offset}, limit=${limit})   # ou: rtk read "${target}"`;
      }
      return `rtk read "${target}"`;
    },
    why: '`sed -n`/`awk NR` e `head -c` para ler trecho não podem devolver saída crua; use `rtk read`.',
  },
  {
    // DEB-088-01: `rtk lint` tenta parsear JSON do ESLint e o turbo nao entrega
    // esse formato -> "ESLint output (JSON parse failed: EOF while parsing a
    // value at line 1 column 0)". Mesmo problema em `rtk tsc`. O contorno NAO e
    // cair pro `pnpm` cru (perde a compressao inteira): e `rtk pnpm run <script>`,
    // que funciona (23/23 medido em 2026-07-27).
    name: 'rtk-subcomando-quebrado-no-turbo',
    // SÓ na raiz do monorepo, onde o script passa pelo turbo. Dentro de um app
    // (`cd apps/x && rtk tsc -p tsconfig.json`) o binário roda direto e funciona
    // — bloquear ali seria falso-positivo, e a sugestão sairia sem sentido
    // (`rtk pnpm run build --noEmit -p tsconfig.json`).
    test: /(^|[;&|]\s*)rtk\s+(lint|tsc)\s*(2>&1|\||;|$)/,
    allow: /(^|[;&|]\s*)cd\s+\S*apps[\\/]/,
    fix: (cmd) => cmd.replace(
      /(^|[;&|]\s*)rtk\s+(lint|tsc)\b/,
      (_m, pre, sub) => `${pre}rtk pnpm run ${sub === 'lint' ? 'lint' : 'build'}`,
    ),
    why: 'rtk lint/rtk tsc na RAIZ falham no monorepo turbo com "JSON parse failed" (DEB-088-01).',
  },
  {
    // Lint/build/test/verify SEMPRE passam pelo proxy. Sem esta regra, `pnpm run
    // lint` era aceito cru pelo hook do rtk (que so reescreve o que reconhece) e
    // a compressao se perdia justamente nos comandos de saida mais longa.
    name: 'script-pesado-sem-rtk',
    test: /(^|[;&|]\s*)pnpm\s+run\s+(lint|build|test|typecheck|verify:api)\b/,
    allow: /(^|[;&|]\s*)rtk\s+pnpm\s+run\s+/,
    fix: (cmd) => cmd.replace(/(^|[;&|]\s*)pnpm\s+run\s+/, '$1rtk pnpm run '),
    why: 'lint/build/test/verify tem saida longa — sempre via `rtk pnpm run <script>`.',
  },
  {
    // `tsc -p tsconfig.json` num projeto de REFERÊNCIAS checa ZERO arquivos e
    // responde "No errors found" — a pior forma de falhar, porque parece
    // sucesso. Medido com `grep -rl '"files": \[\]'` em 2026-09-02: em
    // `apps/mesas/frontend` e `apps/downloads/frontend` o `tsconfig.json` é só
    // agregador —
    //
    //   { "files": [], "references": [app, node, test] }
    //
    // `"files": []` significa NENHUM arquivo. Quem checa de verdade é
    // `tsc -b`, que constrói as três referências, inclusive a de teste.
    //
    // Incidente real (PR #304, 2026-09-02): a fase inteira foi validada com
    // `rtk tsc -p tsconfig.json --noEmit`, lendo "No errors found" a cada
    // rodada, e o CI reprovou o BUILD com 2 erros TS — ambos em arquivos de
    // teste, que o vitest transpila sem checar tipo. O mantenedor registrou que
    // era a terceira vez que as mesmas duas builds quebravam pelo mesmo motivo.
    //
    // Não bloqueia `-p tsconfig.json` em geral: nos outros apps o arquivo tem
    // `include` real e o comando é legítimo. Só dispara quando o próprio
    // comando cita um dos dois caminhos conhecidos. Ao adotar project
    // references em app novo, acrescentar o caminho no `test`.
    name: 'tsc-project-agregador',
    test: /(mesas|downloads)[/\\]frontend[\s\S]*tsc\b[^;&|]*\s-p\s+["']?(\.\/)?tsconfig\.json\b/,
    // `tsc -b` é o certo e passa; `-p` apontando para os configs FILHOS
    // (tsconfig.app/test/node.json) também é legítimo para checar um só.
    allow: /tsc\s+-b\b|tsconfig\.(app|test|node)\.json/,
    fix: (cmd) =>
      cmd
        .replace(/tsc\b([^;&|]*?)\s-p\s+["']?(\.\/)?tsconfig\.json["']?/, 'tsc -b$1')
        .replace(/\s--noEmit\b/, ''),
    why: 'neste app o `tsconfig.json` é agregador (`"files": []`): `-p` checa ZERO arquivos e devolve "No errors found" mesmo com erro. O CI roda `tsc -b`.',
  },
  {
    name: 'pnpm-filter',
    test: /(^|[;&|]\s*)pnpm\s+--filter\b/,
    allow: /(^|[;&|]\s*)rtk\s+pnpm\s+--filter\b/,
    fix: (cmd) => cmd.replace(/(^|[;&|]\s*)pnpm\s+--filter\b/, '$1rtk pnpm --filter'),
    why: '`pnpm --filter <pkg> <script>` não é reescrito pelo hook do rtk.',
  },
  {
    name: 'pnpm-script-sem-run',
    // `pnpm <algo>` onde <algo> não é subcomando nativo nem `run`.
    test: /(^|[;&|]\s*)pnpm\s+/,
    allow: /(^|[;&|]\s*)(rtk\s+)?pnpm\s+(run|install|add|remove|exec|dlx|why|list|ls|outdated|update|link|store|config|create|init|publish|pack|audit|licenses|rebuild|prune|patch|deploy|setup|env|bin|root|-v|--version|-h|--help)\b/,
    fix: (cmd) => cmd.replace(/(^|[;&|]\s*)pnpm\s+/, '$1rtk pnpm run '),
    why: 'pnpm <script> sem `run` não é reescrito pelo hook do rtk (lacuna medida em rtk 0.44.0).',
  },
  {
    // Spec 101 F3.0: era pegadinha documentada no AGENTS.md, agora é gate.
    // Regra que depende de o agente lembrar falha; medido nesta base.
    name: 'rtk-grep-em-diretorio',
    // `rtk grep <padrão> <dir>` sem -r/-R: o `grep` do rtk é proxy pro grep
    // NATIVO, não pro ripgrep. Medido: `rtk grep "AGENTS" specs` devolve
    // "grep: specs: Is a directory" e a busca não acontece.
    test: /(^|[;&|]\s*)rtk\s+grep\s+/,
    // `-r` pode vir em qualquer posição e agrupado (`-rn`, `-ri`): casar a
    // flag em todo o resto do comando, não só depois do padrão.
    allow: /(^|[;&|]\s*)rtk\s+grep\b[^;&|]*\s-[a-zA-Z]*[rR]/,
    fix: (cmd) => cmd.replace(/(^|[;&|]\s*)rtk\s+grep\s+/, '$1rtk rg '),
    why: '`rtk grep` é proxy pro grep nativo (não ripgrep): sem `-r` falha em diretório com "Is a directory". `rtk rg` faz busca recursiva.',
  },
  {
    name: 'rtk-diff-solto',
    // `rtk diff <arquivo>` não é o uso certo — o subcomando de diff do git
    // é `rtk git diff`. AGENTS.md §rtk registra a pegadinha desde 2026-07.
    test: /(^|[;&|]\s*)rtk\s+diff\b/,
    allow: /(^|[;&|]\s*)rtk\s+git\s+diff\b/,
    fix: (cmd) => cmd.replace(/(^|[;&|]\s*)rtk\s+diff\b/, '$1rtk git diff'),
    why: '`rtk diff` solto não é o uso certo; o diff do git é `rtk git diff <arquivo>`.',
  },
];

lerPayload((raw) => {
  let command = '';
  try {
    command = JSON.parse(raw)?.tool_input?.command ?? '';
  } catch {
    process.exit(0); // payload ilegível nunca bloqueia trabalho
  }
  if (!command) process.exit(0);

  for (const rule of RULES) {
    if (!rule.test.test(command)) continue;
    if (rule.allow.test(command)) continue;

    const suggestion = rule.fix(command);
    console.log(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason:
          `[rtk-enforce/${rule.name}] ${rule.why}\n`
          + `AGENTS.md exige rtk no lugar do comando cru equivalente.\n\n`
          + `Reemita como:\n  ${suggestion}`,
      },
    }));
    process.exit(0);
  }

  process.exit(0);
});
