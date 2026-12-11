# CLAUDE.md — Artificio RPG (Claude Code)

@AGENTS.md

O `AGENTS.md` é a fonte canônica de governança e vale integralmente aqui — inclusive
o T0, a regra do `rtk`, autorização por ação e conclusão de tarefa. Este arquivo só
acrescenta o que é **específico do Claude Code**; nada que já esteja no `AGENTS.md`
se repete aqui, porque instrução duplicada em dois arquivos entra em conflito e o
modelo gasta raciocínio decidindo qual vence antes de agir.

## Específico do Claude Code

- **Skills:** `.agents/skills/` é a pasta única do repo (22 skills, todas com gatilho
  na descrição). Não criar skill em `.claude/skills/` — essa pasta foi consolidada e
  removida em 2026-09-10.
- **Hooks ativos** (`.claude/hooks/`, versionados e rodando nos três harnesses
  desde a spec 101 F0.7): `rtk-enforce` reescreve/bloqueia comando cru;
  `rtk-read-gate` bloqueia leitura integral de arquivo grande;
  `git-commit-msg-gate` bloqueia `-m @'` e `--amend`; `deploy-contract-gate` cobra
  a seção de `deploy-flow.md` ao editar `Dockerfile`, lockfile, `migration_*.sql`
  ou workflow; `autorizacao-gate` cobra a §Autorização nas formas que as regras
  declarativas não alcançam (caminho absoluto, `git -C`, `bash -lc` aninhado);
  `beta-antes-de-prod` bloqueia `gh workflow run` de deploy de produção quando o
  último deploy de beta com sucesso do módulo não contém `main` (consulta a API do
  GitHub; `links`/`accounts` passam, não têm beta); `git-fora-de-subagente` roda
  commit e push na conversa principal, nunca em subagente — é a exceção explícita ao
  modelo em que a sessão principal não monta commit; `delegar-ao-haiku` barra `Grep`,
  `Glob`, `rg`/`grep`/`find` em diretório e leitura de log (`docker logs`) na
  conversa principal, que vão ao `ajudante-haiku` (busca em arquivo único passa);
  `sessao-principal-so-orquestra` na conversa principal nega Edit/Write/NotebookEdit
  fora do scratchpad do harness, de `/tmp/claude-*` e de `~/.claude/projects/*/memory/`,
  e nega Bash/PowerShell fora de uma lista estrita de leitura mais `git add`,
  `git commit -F -`, `git push` e `gh pr create`; teste, lint, build e type-check vão
  ao `executor`; chamadas com `agent_id` (subagente) passam livres; `executor-padrao` grava o executor
  padrão quando o mantenedor diz "use X como padrão" e nega `Agent` com executor
  diferente; `mostrar-entrega` (Stop) cobra, uma vez, executor usado, diff e saída dos
  testes quando a rodada usou o `executor`.
- **Delegação (decisão do mantenedor, 2026-12-09):** a sessão principal planeja, lê e
  confere; implementação, teste, lint, build e type-check vão ao `executor` por
  `Agent`, com pedido contendo diretório, objetivo em uma frase, arquivos que pode
  tocar, restrições e aceite (comando exato e saída esperada). Commit e push seguem na
  sessão principal, com autorização nominal. Subagente do próprio Claude Code
  (`executor`, `ajudante-haiku`) não conta como "outro agente de IA" do `AGENTS.md` e
  não precisa de autorização própria. Fallback de executor só em falha de infraestrutura,
  com `git status`/`git diff` antes de trocar; na segunda falha seguida, encerra com
  diagnóstico. No fim, o relatório mostra qual executor foi usado, o diff e a saída dos
  testes.
- **Regras de permissão** (`permissions` em `.claude/settings.json`, spec 101 F4):
  `deny` no que não tem exceção (desligar a VM, `--amend`, `push --force`); `ask`
  no que exige autorização por ação (commit, worktree, escrita na VM, SQL write,
  pacote novo). Push e abertura de PR ficaram liberados por decisão do mantenedor.
  Equivalentes: `.codex/rules/governanca.rules` e `permission.bash` no `opencode.json`.
- **`ast-grep`** — busca estrutural (`ast-grep -p "PADRAO" --lang ts`). O hook do `rtk`
  o reescreve para `rtk ast-grep` (medido em rtk 1.1.0); digitar cru funciona igual.
- **Ferramentas de navegação:** LSP para diagnóstico semântico vem antes de busca textual (`AGENTS.md` §Ordem de uso).
- **Onde editar (decisão do mantenedor, 2026-12-10):** na árvore principal `C:\projetos\artificio`, uma tarefa por vez, branch nova de `origin/dev` ali. Sem worktree por tarefa: ele e os agentes normalmente não trabalham em mais de uma ao mesmo tempo, e o diff do VS Code só mostra a pasta aberta. Worktree só com pedido nominal dele (`git worktree add|move|remove` continua exigindo aprovação, AGENTS.md §Autorização). Antes de trocar de branch: `git status` limpo e nenhum outro agente dele ativo na árvore.
