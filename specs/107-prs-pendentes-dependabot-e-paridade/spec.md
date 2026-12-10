# Spec 107 — PRs pendentes: Dependabot e paridade (`dev`)

**Status:** aberta; sem execução de código nesta spec. Decisões do mantenedor em §3.2; pendências em §3.1 · **Criada:** 2026-12-09 · **Apps:** `apps/site`, `apps/links`, `apps/mesas`, `apps/mesas/frontend`, `packages/ui`, `.github/workflows` (tocados pelas PRs do escopo)
**Origem:** fila de PRs abertas contra `dev` na sessão de 2026-12-09. Esta spec guarda o que `git`/`gh` não medem: decisão, bloqueio e aceite que falta.

---

## 0. Como executar esta spec num chat novo

1. Ler: `AGENTS.md` inteiro, esta spec. T1 que os itens tocam: `docs/agents/deploy-flow.md` §2 (Vite e site, D084) e §6 (contrato de CI e deploy).
2. Estado de PR, CI, merge e branch não está nesta spec. Medir com `gh pr view <n>` e `gh run list` antes de agir, porque o estado muda.
3. Remedir antes de agir. Os números da §2 são de 2026-12-09.
4. Não atualizar a PR (`gh pr update-branch`, rebase, push) sem autorização nominal (§3.4).
5. Agente não pergunta o que está em §3.3. Só para e pergunta no que está em §3.1 e §3.4.

---

## 1. Problema

Oito PRs ficaram paradas em `dev`. Cinco são de Dependabot. Três são próprias. Algumas trazem
mudança de versão com efeito colateral, e o CI de três delas falhou por causa de ambiente, não de
código. Sem decisão do mantenedor sobre ordem, escopo e fechamento, a fila não anda.

Pontos de decisão ou bloqueio:

- **Dependabot:** `dompurify`, `http-proxy-middleware`, `react-router`, grupo de `github-actions` e `astro`.
- **Próprias:** contrato de navegação (T6.1), canonical e lastmod do `site`, SSR isomórfico do `mesas`.
- **Decisão ligada:** Vite 8 no `site` contraria D084 de `deploy-flow.md` §2.

---

## 2. Evidência medida (2026-12-09)

### 2.1 Dependabot sem impacto de código

- **#354 `react-router` 7.18.5 e #355 `http-proxy-middleware` 4.2.2:** `lint`, `test`, `build` e
  `typecheck` saíram com exit 0. `mesas-frontend` 1287/1287 testes. Notas de versão sem breaking
  change. Nenhuma função nova útil para o repo.
- **#356 `dompurify` 3.5.0:** mesmos comandos verdes, mais `content-editor` 132/132 testes.
  As notas da 3.5.0 mudam `SAFE_FOR_TEMPLATES`, `IN_PLACE`, `CUSTOM_ELEMENT_HANDLING`,
  `uponSanitizeAttribute` e `RETURN_DOM`. Nenhum deles é usado no repo (medido por busca textual).
  **Não medido:** se o `input` passado ao sanitize é string ou nó DOM. Isso decide se a mudança de
  `RETURN_DOM` pesa. Medir antes de aceitar.

### 2.2 Dependabot com ajuste obrigatório

- **#352 grupo `github-actions`:** único ajuste obrigatório é o `version` do input de
  `trufflehog` em `.github/workflows/secret-scan.yml`. Precisa casar com o action 3.100.1.
  A linha 39 do mesmo arquivo ainda cita v3.95.5 num exemplo de erro. Não foi alterada.
  As outras 10 actions do grupo não têm impacto medido.
- **#351 `astro` 7.4.7:** `astro` 7 exige `vite ^8.3.5`. Com vite 7 e `@astrojs/react` 5.x, o
  `astro build` falha com `Package subpath ./internal is not defined` (`@vitejs/plugin-react` 6.3.1).
  Ajuste aplicado no mesmo ramo: `@astrojs/react` ^7.1.9, `@astrojs/sitemap` ^3.7.7 e `vite` ^8.3.8
  em `apps/site` e `apps/links`.
  - Medido: `site` build com 47 páginas; 203/203 testes; `lint` e `typecheck` exit 0.
  - Medido: `links` build com 17 páginas.
  - Medido: HTML igual, salvo +2 `<link rel=preload as=image>`.
  - **Não medido:** se `@astrojs/react` 5.x serve com vite 7 e astro 7. Não é o caminho adotado.
  - **Resíduo:** `vitest` 3 em `@artificio/media` ainda puxa `vite` 7.3.5, só nos testes.

### 2.3 Falha de CI de ambiente (#352, #355, #356)

- `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION`: pnpm 11 com janela padrão de 24 h. O repo não
  configura essa janela. O pacote tinha menos de 24 h no momento do run.
- `ShellCheck SC2337` em `scripts/deploy/*.sh`: vem de base antiga.
- `pnpm install --frozen-lockfile` passou depois. Re-run disparado. **Resultado não medido.**

### 2.4 Próprias

- **#335 contrato de navegação (T6.1):** `packages/ui` 154/154 testes. Simulando merge com `dev`,
  158/158 sem conflito. Nitpick do CodeRabbit sobre `regraTopo()` já está coberto por teste.
  **Bloqueio:** o merge exige atualizar a branch com a base. Isso é ação com autorização nominal,
  ou usar `--auto`.
- **#318 canonical e lastmod do `site`:** `git cherry` com `origin/dev` marcou o patch como já
  presente em `dev`. Rebase não deixou diff.
  **DECISÃO do mantenedor (2026-12-09): fechar sem merge.**
- **#316 SSR isomórfico do `mesas`:** Snyk vermelho ("1 test has failed"). O detalhe só aparece no
  painel do Snyk, com login do mantenedor. Cerca de 28 conflitos com `dev`. O escopo parece maior
  que o tema: inclui `.claude/*` e `AGENTS.md`. **Não medido:** causa do Snyk.

---

## 3. Decisões e autorizações

### 3.1 Pendências abertas do mantenedor

| # | Pergunta |
|---|---|
| P1 | #316: qual ordem e escopo? Dividir em PR menor, ou seguir como está depois de ver o Snyk? |
| P2 | `docs/api/generated/api-diff.generated.md`: o arquivo gerado pelo pre-commit está no diff do #351 (medido: breaking=2 em `mesas` contra `dev`). Fica ou sai? |
| P3 | D084 (`deploy-flow.md` §2, site em Vite 7) fica desatualizado. Reescrever quando ele mandar. |
| P4 | Resultado do re-run de #354, #355 e #356. Medir ao retomar. |

### 3.2 Decisões já tomadas por você (2026-12-09)

| # | Decisão |
|---|---|
| D-A | Aceitar Vite 8 no `site` e no `links` (ajuste de §2.2). |
| D-B | #318 fecha sem merge (§2.4). |

### 3.3 Decisões do agente (executar sem perguntar; ele reverte se quiser)

| # | Decisão |
|---|---|
| D-C | Não alterar a linha 39 de `secret-scan.yml` sem pedido. Ela é exemplo de texto, não de comando. Se mudar, mudar junto com o pedido. |
| D-D | O resíduo de `vitest` 3 em `@artificio/media` fica registrado nesta spec, sem troca de versão. |

### 3.4 Autorizações (§Autorização: nominais, a cada ação)

| Ação | Quando pedir |
|---|---|
| Atualizar a branch de #335 com `dev` | Antes do merge. Nominal |
| Merge de qualquer PR desta lista | Nominal, por PR |
| Fechar #318 | Já decidido (D-B). Executar com comando nominal |
| Commit e push de correção em #352 ou #356 | Nominal |
| Commit de `api-diff.generated.md` (P2) | Só depois de P2 respondida |
| Usar o Chrome com sessão dele, ou o painel do Snyk | Nunca sem pedir |

---

## 4. Requisitos

- **R1** Cada PR do escopo tem desfecho dado pelo mantenedor: merge, fechamento ou correção nomeada.
- **R2** Dependabot: versão nova só entra com `lint`, `test`, `build` e `typecheck` verdes, medidos
  localmente, mais a leitura das notas quando houver breaking change.
- **R3** Falha de CI de ambiente (§2.3) é nomeada, não mascarada. Não se afrouxa gate para passar.
- **R4** Versão de Vite no `site` e no `links` segue D-A. D084 fica como pendência (P3).

---

## 5. Fora de escopo

Reescrever `deploy-flow.md` §2 antes de o mantenedor mandar. Trocar a versão de `vitest` em
`@artificio/media`. Mudar a janela de release do pnpm no repo. Corrigir `ShellCheck SC2337` em
`scripts/deploy/*.sh` sem pedido.

---

## 6. Aceite

Cada item só fecha com o comando rodado e a saída guardada.

- Desfecho de cada PR (R1): `gh pr view <n> --json state,mergeStateStatus` para as 8 PRs, e a
  decisão de P1 a P4 registrada nesta spec.
- Dependabot (R2): `rtk pnpm run lint`, `rtk pnpm run test`, `rtk pnpm run build`,
  `rtk pnpm run typecheck`, um de cada vez, exit 0 em cada.
- Vite (D-A): `rtk pnpm --filter site run build` com 47 páginas, e `rtk pnpm --filter links run build`
  com 17 páginas.
- CI de ambiente (R3): último run de #352, #355 e #356 com resultado medido. Sem resultado, o item
  fica aberto com o bloqueio nomeado.
- #335 (§2.4): merge só depois de §3.4 autorizada.
