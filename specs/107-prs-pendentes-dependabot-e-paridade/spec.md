# Spec 107 — PRs pendentes: Dependabot e paridade (`dev`)

**Status:** aberta; sem execução de código nesta spec. Decisões do mantenedor em §3.2; pendências em §3.1 · **Criada:** 2026-12-09 · **Revisada:** 2026-12-10 · **Apps:** `apps/site`, `apps/links`, `apps/mesas`, `apps/mesas/frontend`, `apps/downloads`, `packages/ui`, `.github/workflows` (tocados pelas PRs do escopo)
**Origem:** fila de PRs abertas contra `dev` na sessão de 2026-12-09. Esta spec guarda o que `git`/`gh` não medem: decisão, bloqueio e aceite que falta. Estado de PR, CI, branch e merge é medido com `gh`/`git`, não escrito aqui.

---

## 0. Como executar esta spec num chat novo

1. Ler: `AGENTS.md` inteiro, esta spec. T1 que os itens tocam: `docs/agents/deploy-flow.md` §2 (resolução de dependência e Vite, D084 substituída) e §6 (contrato de CI e deploy).
2. Estado de PR, CI, merge e branch não está nesta spec. Medir com `gh pr view <n>` e `gh run list` antes de agir, porque o estado muda.
3. Remedir antes de agir. Os números da §2 são de 2026-12-10.
4. Não atualizar a PR (`gh pr update-branch`, rebase, push) sem autorização nominal (§3.4).
5. Agente não pergunta o que está em §3.3. Só para e pergunta no que está em §3.1 e §3.4.

---

## 1. Problema

A fila de PRs do Dependabot e as próprias em `dev` depende de decisão do mantenedor sobre escopo e fechamento. Decisões já tomadas estão em §3.2. Pontos que seguem em aberto:

- **Dependências:** sobem sem esperar (D-D), com grupo único e cooldown (D-E). Efeito colateral de cada major fica em §2.
- **Vite 8:** aceito no `site` e `links` (D-A). D084 de `deploy-flow.md` §2 foi reescrita para isso.
- **Lock e CI:** há formas de regenerar lock e de falhar CI que não funcionam (§2.2). O método que funciona está nessa mesma seção.

---

## 2. Evidência e formas medidas (2026-12-10)

### 2.1 Vite 8 no `site` e `links`

- `astro` 7 exige `vite ^8.3.5`. Com vite 7 e `@astrojs/react` 5.x, o `astro build` falha em `@vitejs/plugin-react` 6.3.1 com `Package subpath ./internal is not defined`.
- Ajuste adotado: `@astrojs/react` ^7.1.9, `@astrojs/sitemap` ^3.7.7 e `vite` ^8.3.8 em `apps/site` e `apps/links`.
- Medido no ajuste: HTML do `site` igual ao anterior, salvo +2 `<link rel=preload as=image>`.
- **Não medido:** se `@astrojs/react` 5.x serve com vite 7 e astro 7. Não é o caminho adotado.
- **Resíduo:** `vitest` 3 em `@artificio/media` ainda puxa `vite` 7.3.5, só nos testes. Fica registrado (D-K), sem troca de versão.

### 2.2 Lock do Dependabot e CI: formas que funcionam e que não funcionam

**Método padrão (funciona):** lock do Dependabot regenerado a partir do lock de `dev`:

1. `git checkout origin/dev -- pnpm-lock.yaml`
2. `pnpm install --lockfile-only` (com a mudança de manifest da PR)
3. `git add pnpm-lock.yaml` antes do commit (R5)

O lock regenerado resolve versões acima do título da PR. Medido em 2026-12-10: axios 1.22.0, js-yaml 5.5.1, sharp 0.35.6, zod 4.6.7, sanitize-html 2.18.2, astro 7.4.14, vite 8.4.2, undici 8.14.0. Esse efeito é esperado e entra na análise de breaking change (R2).

**Formas que não funcionam ou que pedem cuidado:**

- **Janela de release do pnpm:** lock do Dependabot com pacote publicado há menos de 24 h falha com `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION`. pnpm 11 tem janela padrão de 1 dia e o repo não a configura globalmente. Não se muda a janela global (§5). Exceção por pacote só com aprovação nominal, como `js-yaml@5.6.0` (D-L, P7).
- **Dependabot reescreve a branch quando `dev` anda:** o push dá non-fast-forward. Refazer o lock pelo método padrão sobre o head novo, não empurrar o lock antigo.
- **`gh pr update-branch` em conflito de `package.json`** (undici/zod): falha. Resolve-se juntando as duas intenções (o bump da PR e o que já está em `dev`), não escolhendo um lado.
- **`gh pr create --body`** com `;`, crase ou heredoc é barrado pelo hook `sessao-principal-so-orquestra`. Corpo sem esses caracteres.
- **Commit sem `git add`:** `git commit` depois do `--lockfile-only` sem `git add pnpm-lock.yaml` deixa o lock regenerado fora do commit. O CI falha com `ERR_PNPM_OUTDATED_LOCKFILE` (ocorreu no #351).
- **zod >= 4.5.0 com `z.preprocess`:** `z.preprocess(v => v ?? [], z.array(...).optional())` devolve `undefined` quando a chave está ausente. Troca usada em `apps/downloads/frontend/src/types/material.ts`: `.nullish().transform`. A bateria de zod deve incluir `apps/downloads/frontend` (§6).
- **Bateria só no backend:** a primeira rodada testou só `apps/downloads/backend` e deixou o frontend de fora. Ver §6.
- **Auto-merge:** `gh pr merge --auto` falha com `Auto merge is not allowed for this repository` (medido 2026-12-10). Merge é manual, nominal por PR.

### 2.3 Riscos e achados

- **zod 4.5+, `z.iso.datetime()`:** rejeita minuto sem segundo (`2020-01-01T06:15Z`). `starts_at` em `apps/mesas/backend/src/validators/tableValidators.ts:190` não tem produtor no repo. Cliente externo hipotético recebe 400. Ver P3.
- **Secret scanning, alerta 1:** Google Maps JS key em fixtures. Ver D-H e P2.
- **ShellCheck SC2337** em `scripts/deploy/*.sh`: vem de base antiga. Fora de escopo (§5).

---

## 3. Decisões e autorizações

### 3.1 Pendências abertas do mantenedor

| # | Pendência |
|---|---|
| P2 | Alerta de secret scanning 1 (Google Maps JS key) continua aberto até o mantenedor fechá-lo como "used in tests" (a API não foi tocada). Conferir no Google Cloud se a chave é dele. Dono não medido; provável vendor OneBookShelf, não medido. |
| P3 | Risco residual do zod 4.5+ (§2.3): aceitar ou tratar `z.iso.datetime()` sem segundo. Decisão do mantenedor. |
| P4 | Painel do CodeRabbit pode sobrepor o arquivo: conferir se auto review está desligado lá (D-F vale só no repo). |
| P5 | Cleanup: worktrees temporárias em `C:\projetos\artificio-wt` (pr-3xx, fix-fixtures, etc.) e branches remotas já mergeadas. Remoção exige autorização nominal (§3.4). |
| P6 | `docs/api/generated/api-diff.generated.md`: o arquivo gerado pelo pre-commit estava no diff do #351 (medido: breaking=2 em `mesas` contra `dev`). Fica ou sai? Sem resposta registrada. |
| P7 | `minimumReleaseAgeExclude: js-yaml@5.6.0` em `pnpm-workspace.yaml` (linha 149, medido em `origin/dev`) deve ser removido depois de 2026-12-10T16:32Z. Remoção exige autorização nominal (§3.4). |

### 3.2 Decisões já tomadas pelo mantenedor

| # | Decisão |
|---|---|
| D-A | Vite 8 aceito no `site` e no `links`. Motivo em §2.1. |
| D-B | #318 não entra em `dev` por merge: fechar sem merge. Patch já está em `dev` (medido: `git cherry` marcou `-`). |
| D-C | #316 não entra por merge: fechar sem merge. SSR, Product+Offer, robots IA, lastmod e canonical já estão em `dev`, em versão mais nova. O único extra é o formulário de contato do mestre, cuja rota não envia e-mail (TODO em `gm.ts:652`). A PR reverteria o guard de canal desconhecido de `dev` (fix spec 106 R17) e traria de volta `cleanupMetricEvents`, que apagava eventos com mais de 48 h; `dev` substituiu por anonymize. Formulário fica como ideia de produto até haver envio real de e-mail. |
| D-D | Dependências sobem sem esperar ("upar tudo por segurança"). |
| D-E | Dependabot: grupo npm único `npm-all` (com major) e cooldown de 3 dias. |
| D-F | CodeRabbit só sob comando: `reviews.auto_review.enabled: false`. |
| D-G | `verify:api` é opcional. `rtk-enforce` nega o comando; bypass por `ALLOW_VERIFY_API=1`. AGENTS.md sem a linha do commit. |
| D-H | Alerta de secret scanning 1: placeholder nos 3 fixtures de `apps/downloads/backend/test/fixtures`. O valor continua no histórico (commit a4f437f). Histórico não reescrito. |
| D-I | Greptile Security fica NEUTRAL e foi aceito. |
| D-L | 2026-12-10: `js-yaml@5.6.0` sai da janela de release do pnpm por exclusão por pacote (`minimumReleaseAgeExclude`). Exclusão temporária: remover depois de 2026-12-10T16:32Z (P7). Não é mudança da janela global. |

### 3.3 Decisões do agente (executar sem perguntar; ele reverte se quiser)

| # | Decisão |
|---|---|
| D-J | Não alterar a linha 39 de `secret-scan.yml`, que é exemplo de texto (cita v3.95.5), sem pedido. Se mudar, mudar junto com o pedido. |
| D-K | O resíduo de `vitest` 3 em `@artificio/media` fica registrado nesta spec, sem troca de versão. |

### 3.4 Autorizações (§Autorização: nominais, a cada ação)

| Ação | Quando pedir |
|---|---|
| Atualizar a branch de #335 com `dev` | Antes do merge. Nominal |
| Merge de qualquer PR desta lista | Nominal, por PR. Auto-merge indisponível (§2.2) |
| Fechar sem merge #318 e #316 | Já decidido (D-B, D-C). Executar com comando nominal |
| Commit e push de correção em PR de Dependabot | Nominal |
| Commit de `api-diff.generated.md` (P6) | Só depois de P6 respondida |
| Remover worktree ou branch remota (P5) | Nominal |
| Remover a exclusão `js-yaml@5.6.0` de `pnpm-workspace.yaml` (P7) | Nominal, depois de 2026-12-10T16:32Z |
| Excluir outro pacote da janela de release | Nominal, por pacote. Sem pedido, a janela não muda |
| Usar o Chrome com sessão dele, o painel do Snyk ou o do CodeRabbit | Nunca sem pedir |

---

## 4. Requisitos

- **R1** Cada PR do escopo tem desfecho dado pelo mantenedor: merge, fechamento ou correção nomeada.
- **R2** Dependabot: versão nova só entra com `lint`, `test`, `build` e `typecheck` verdes, medidos localmente, mais a leitura das notas quando houver breaking change.
- **R3** Falha de CI de ambiente (§2.2) é nomeada, não mascarada. Não se afrouxa gate para passar.
- **R4** Versão de Vite no `site` e no `links` segue D-A. D084 de `deploy-flow.md` §2 já reescrita.
- **R5** Lock regenerado entra no commit: `git add pnpm-lock.yaml` antes de `git commit`, e o método padrão de §2.2.

---

## 5. Fora de escopo

Trocar a versão de `vitest` em `@artificio/media`. Mudar a janela de release do pnpm no repo (global). Corrigir `ShellCheck SC2337` em `scripts/deploy/*.sh` sem pedido.

---

## 6. Aceite

Cada item só fecha com o comando rodado e a saída guardada.

- Desfecho de cada PR (R1): `gh pr view <n> --json state,mergeStateStatus` para as PRs da lista, e a decisão de cada pendência de §3.1 registrada nesta spec.
- Dependabot (R2): `rtk pnpm run lint`, `rtk pnpm run test`, `rtk pnpm run build`, `rtk pnpm run typecheck`, um de cada vez, exit 0 em cada. A bateria cobre `apps/downloads/frontend` além do backend. Medir o nome do filtro com `rtk pnpm ls -r --depth -1`.
- Vite (D-A): `rtk pnpm --filter site run build` com 47 páginas, e `rtk pnpm --filter links run build` com 17 páginas.
- CI de ambiente (R3): último run de cada PR com resultado medido via `gh run list`. Sem resultado, o item fica aberto com o bloqueio nomeado.
- Lock (R5): commit com `pnpm-lock.yaml` incluído, e CI sem `ERR_PNPM_OUTDATED_LOCKFILE`.
- #335: merge só depois de autorizada a ação de §3.4.
- P7 (D-L): `rtk rg -n minimumReleaseAgeExclude pnpm-workspace.yaml` sem `js-yaml` após a remoção autorizada. Antes disso, a saída atual é a linha 149.
