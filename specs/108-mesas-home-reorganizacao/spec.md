# Spec 108 — Mesas: home reorganizada e import por texto (`dev`)

**Status:** aprovada para implementação · **Criada:** 2026-12-24 · **Revisada:** 2026-12-24 (3 revisões adversariais) · **Apps:** `apps/mesas`; `packages/catalog-table` (e `packages/ui` se o menu exigir), com aprovação
**Origem:** pedido do mantenedor; protótipo antes/depois https://claude.ai/artifact/L1mvngSbeATysvCbG5fp9V (os ajustes abaixo prevalecem sobre ele).

Duas frentes independentes: **A** home (§1–§6) e **B** import por texto e nome do mestre (§7).

---

## 1. Problema da home (site no ar, 2026-12-24, medido no navegador)

- Três margens esquerdas em 1440px: resultados x=24, cards x≈63, filtros x=146.
- Primeiro card em y≈708 de 900; em 390x844 nenhum card aparece.
- Vagas três vezes por card, "Paga" junto do preço, CTA laranja repetido.
- 3 de 13 mesas sem capa com a mesma imagem padrão.
- "Reportar / Sugerir" cobre a ordenação no celular e a borda de cards.
- "13+" para contagem exata, `R$ 12.50`, `SAB` sem acento.

## 2. Decisões do mantenedor

| Tema | Decisão |
|---|---|
| Título | "Encontre sua mesa de RPG" |
| CTA no card | sem botão; card inteiro clicável |
| Mestre | avatar, nome com link, nota |
| Favoritar | sai do card (era o único lugar). Endpoints, `table_favorites` e métrica **ficam**; a contagem deixa de subir |
| Plataforma (VTT) | mantida, com link |
| Sistema | nome com link para o site oficial, sem logo |
| Selos na capa | Covil/DDAL, Lotada, Paga; faixa etária fica; "Destaque" sai. Lotada e Paga repetidos com o rodapé são escolha dele |
| Horário | só o horário, sem a nota do mestre |
| Vagas | sem bolinhas |
| Frase "De mestres da comunidade…" | sai |
| "Reportar / Sugerir" | no celular vai para o menu; no desktop flutuante e pequeno |
| Faixa "Catálogo" | remover |
| Cores de vagas | sem o laranja da marca; contraste AA no claro |
| Perfil `/mestre` do anunciante | mesas anunciadas para outro mestre **não aparecem** |

## 3. Desenho

**Container:** um só (máx. 1200px) para título, filtros, barra de resultados e grid.

**Topo:** sem hero e sem eyebrow. H1; subtítulo "D&D, Tormenta, Vampiro e outros sistemas, online ou presencial."; "Anunciar mesa" à direita (id `btn-anunciar-mesa-home`), com o par sólido de marca de "Buscar" (`--brand-solid` / `--brand-solid-fg`, hover `--brand-solid-hover`), altura 44px e raio `--radius-lg`. Decisão do mantenedor, 2026-12-25: é a ação principal da home, não secundária. Em tela estreita (até 320px) o botão desce de linha e o H1 usa `text-wrap: balance`.

**Filtros (spec 094 D0.1):** linha única a partir de 1024px; de 768 a 1023px busca e sistema numa linha, o resto na seguinte; abaixo de 768 busca e sistema em largura total, "Filtros" e "Buscar", com **modalidade e preço dentro do `FilterDrawer`** (hoje só tem os avançados). Atalhos em faixa própria, rótulo em texto normal (sem caixa-alta). Contador de filtros e `ActiveFiltersChips` permanecem.

**Resultados:** contagem e ordenação visíveis em todas as larguras; "+" só com `hasMore`.

**Grid:** `auto-fill`, `minmax(270px, 1fr)`; 4 colunas em 1440. Atualizar `CARD_COVER_SIZES` (`TableCard.tsx:28`). Skeleton com a mesma estrutura e altura do card (inclusive `MestreSkeleton`).

**Card:**
1. Capa 16/9 (mantém `cover_crop_data`). Sem capa: fundo com o nome do sistema. Selos no topo esquerdo, quebrando linha; faixa etária na base esquerda; VTT na base direita.
2. Sistema (link se houver `system_website_url`) · modalidade.
3. Título até 2 linhas, dentro de `h3` que é o link do card (link esticado), para leitor de tela navegar por cabeçalho.
4. Horário "Sáb · 18:30"; sem horário: "Horário a combinar".
5. Mestre: avatar, nome (link `/mestre/:slug` se houver), nota e contagem se houver.
6. Rodapé alinhado na base: vagas em peso forte, antes do preço ("3 de 5 vagas", "Última vaga", "Lotada"); preço ("Gratuito", "R$ 12,50/sessão").

Nome acessível do link: "Ver mesa: {título}" ou "Mesa lotada: {título}". Links de sistema, mestre e VTT ficam acima do link do card, com alvo de 44px no celular (hoje mestre 24px, VTT 36px).

**Hover e cor:** hover com borda neutra, sem brilho laranja e sem título laranja (spec 100 D7 e craft floor). Laranja de marca só em "Anunciar mesa", "Buscar" e "Aplicar" do `FilterDrawer` (par sólido `--brand-solid` / `--brand-solid-fg`, hover `--brand-solid-hover`; "Aplicar" acompanha "Buscar", decisão do mantenedor, 2026-12-25) e no foco. Controles da barra (busca, Sistema, Modalidade, Preço, "Mais filtros", atalhos, Ordenar) têm fundo `--surface-subtle` e borda `--fg-faint`, que mede ≥3:1 contra a página nos dois temas (WCAG 1.4.11), porque o fundo do campo não se distingue da página. "Última vaga" com token de alerta que não seja o da marca; todo texto de status com AA (4,5:1) nos dois temas, medido.

**Estados:** manter vazio, erro, carregando e "carregar mais", revisados no novo container; 1 resultado não estica o card.

## 4. Preservar

Scroll infinito, dedup e reset de página; busca só por botão/Enter; registro de clique e prefetch; foco visível; `trackFilterSistema`; título e meta da rota (SEO) e um único H1.

## 5. Impacto

- `TableCard`: também `MestreTablesGrid` e `CardPreview`. `TableCardSkeleton`: também `MestreSkeleton`.
- "Reportar / Sugerir": `features/dev-feedback/FeedbackButton.tsx`, montado em `AppShell.tsx` — vale em **todas** as rotas do Mesas. Entrada no menu pode exigir `packages/ui` (aprovação).
- Faixa "Catálogo": é o `moduleNav` do `Header` (`AppShell.tsx:28-30` e 57), não a home. Antes de tirar, ler o comentário do "aceite 17" em `AppShell.tsx:22-27` e o `Header` de `packages/ui`.

## 6. Aceite da home

1. 1440x900: H1, filtros, resultados e primeiro card na mesma borda esquerda; uma fileira inteira visível.
2. 390x844: primeiro card começa na primeira tela; nada cobre ordenação, contagem ou preço.
3. Sem scroll horizontal em 320, 390, 768, 1024, 1440 e 1920.
4. Nenhum botão de favoritar e nenhum CTA por card.
5. Contraste dos textos de status medido nos dois temas, ≥4,5:1.
6. `pnpm --filter @artificio/mesas-frontend lint`, `test` e `build` verdes, um por vez.
7. Capturas antes/depois, escuro e claro, aprovadas pelo mantenedor.

## 7. Import por texto e nome do mestre

### 7.1 Exigência do mantenedor

**Um motor de parse.** O do import JSON é o maduro e é a referência; o texto passa pelo mesmo.

### 7.2 Causas medidas (leitura de código)

Há três montagens de parse, além da do JSON:

| Caminho | Falta em relação ao JSON (`routes/discord/utils.ts`) |
|---|---|
| Admin "Importar texto" (`routes/inbox/import.ts:132`) | catálogos VTT/comunicação/cenário, `labelAliases`, `roleMappings`, fila, runner, enriquecimento, descartes, sugestão de sistema, capa |
| Reparse de texto (`routes/inbox/drafts.ts:241`) | o mesmo, e não registra aprendizado |
| Editor público (`discord/parseTextForPreview.ts:71`) | `normalizeDiscordTableDraft`, `roleMappings` |

- Sem catálogos, a tela admin não reconhece Discord, Foundry nem outros VTTs.
- **Meu nome como mestre:** `inbox/syncImportDraftToTable.ts:28` usa `adminDisplayName` antes do nome do anúncio; o JSON não (`syncDiscordDraftToTable.ts:82`).
- Cabeçalho "Autor — HH:MM" copiado do Discord fica no corpo (`inbox/segmentation.ts:86` só reconhece o que tem "Ícone de cargo,"): horário errado e título "44".
- Anúncios que começam com "» Título:"/"» Sistema:" não são separados: 7 viram 1.
- WhatsApp não está em `communication_platforms`. Não é lacuna a fechar: decisão do mantenedor em §7.3 (T6 cancelada).
- O teste da rota admin (`adminImportInbox.test.ts`) troca o parser por dublê e não pega nada disso.

### 7.3 Decisões do mantenedor

- Sistema próprio continua não entrando.
- Vários anúncios: listar com marcação; os marcados entram **na fila do parser, como no JSON**.
- **WhatsApp não entra em `communication_platforms`** (decisão do mantenedor, 2026-12-24; T6 cancelada). Telefone de contato já abre WhatsApp na tela (`MestreContactMethods.tsx`, comentário de 2026-08-03; specs 096/097). Minecraft, como **plataforma**, não entra; anúncio de sistema "Minecraft Pixelmon" segue a regra de sistema fora do catálogo.

### 7.4 Requisitos

- **R1. Uma função de preparo e parse** (catálogos, aliases, roles, parse, normalização), extraída do caminho JSON e usada por runner, reparse e editor público. Ela recebe `observar: boolean`: o editor público passa `false` e não grava observação de roles nem outra coisa além do caso de aprendizado que já grava. Nenhum outro ponto chama `parseDiscordAnnouncement`. Os caminhos próprios de texto são **apagados**, não mantidos em paralelo.
- **R2. Mesma fila:** texto admin grava em `discord_import_messages` (`source_kind='manual_paste'`) e segue pelo mesmo runner, enriquecimento, descartes, dedup e sync. `source_id` é obrigatório: exige uma única origem global "Texto colado (admin)" em `discord_import_sources` (dado novo: aprovação); antes, ler no banco as colunas NOT NULL dessa tabela e as constraints de `source_kind`. `source_kind` é TEXT sem CHECK pelas migrations (conferir no banco antes); alinhar o tipo em `db/types.ts`. As opções da importação JSON (aceitar paga, exigir contato) aparecem iguais na tela de texto — com "exigir contato" ligado, anúncio sem link de contato é descartado.
- **R3. Adaptador de texto** (antes do motor, nunca dentro): separa um anúncio por bloco; remove rodapé de bot; o cabeçalho "Autor — HH:MM" (com ou sem ícone de cargo e tag) vira autor da mensagem; o horário dele nunca vira horário da mesa. NFKC no texto.
- **R4. Lista:** prévia sem gravar (título, sistema, mestre, situação: importável, já importado, recusado com motivo), com "selecionar importáveis". Só os marcados são gravados. "Já importado" usa o hash do bloco normalizado na mesma fila. Texto sem anúncio reconhecido diz isso. Falha parcial: ao terminar a rodada, a tela roda a prévia de novo (sem gravar) e lista como falhos os selecionados que não aparecem como "já importado" (sem schema novo; a lista vem da prévia, não do runner).
- **R5. Sync:** para texto, e para qualquer anúncio de anunciante, o nome é `edição explícita do rascunho ?? raw_gm_name ?? vazio`. Nunca `adminDisplayName` (`inbox/drafts.ts:83`) nem o autor de quem publicou (`syncImportDraftToTable.ts:28`, e o fallback `author_name` de `syncDiscordDraftToTable.ts:82` quando anunciante). No JSON não anunciante nada muda. Sem nome válido, o sync barra pedindo o nome, salvo com a opção "Publicar sem mestre" do editor do rascunho (decisão do mantenedor, 2026-12-24): aí grava `gm_omitted=true` e `actual_gm_name` nulo. A marca é desligada, e o nome válido vence, sempre; nunca liga sozinha.
- **R6. Legado:** os registros antigos em `import_messages` e seus rascunhos ficam legíveis, sem migração; nada novo é gravado ali.
- **R7. Sem IA no "Colar anúncio" (decisão do mantenedor, 2026-12-24; T14 cancelada):** o "Colar anúncio" do editor público não ganha opção de IA. A IA é para o parser, quando ele não dá conta do anúncio.

### 7.5 Nome do mestre em mesa de anunciante (`publisher_role=announcer`)

- Coluna `tables.gm_omitted boolean NOT NULL DEFAULT false` (migration_171). CHECK `tables_announcer_requires_name`: `publisher_role <> 'announcer' OR gm_omitted OR nome com 2+ caracteres`. A marca só nasce na opção "Publicar sem mestre" do rascunho, nunca automática.
- `actual_gm_name` vence em card, página, OG, busca e WhatsApp (`whatsappAnnouncement.ts:437`). Com `gm_omitted=true` e sem nome, a linha do mestre é omitida; nunca o nome de quem publicou.
- PUT do painel (`gmPanel.ts`, invariante sobre o estado resultante): nome válido desliga a marca; sem nome, só passa se a mesa já estava marcada como anunciante sem mestre; papel `gm` zera a marca; apagar o nome sem marca dá 400. `gm_omitted` não entra no payload público de criação nem de edição.
- Avatar e `gm_slug` do anunciante não aparecem (`routes/tables.ts:242-243`, `og.ts`, `routes/gm.ts`).
- `packages/catalog-table/src/tableViewMapper.ts` (aprovação): a linha 273 (`master_display_name ?? gm_display_name`) e a 148 (`showMaster`) ignoram `actual_gm_name`. Para anunciante, usar `actual_gm_name` ou omitir, nunca `gm_display_name`.
- `routes/tables.ts:881-883` ("encerrada pelo mestre X") usa `actor.nickname`: para anunciante, `actual_gm_name`.
- `/mestre/:slug` e listas do anunciante não incluem essas mesas (`useMestre.ts` e a consulta do backend).
- Não gravar `master_display_name` para anunciante (`useTableEditor.ts:625-629`, `editorMapping.ts:314-316`).

**Medido em produção (2026-12-24):** "A Criança Perdida" e "Sangue da Guerra" (`import_messages` `manual_paste`, `publisher_role=announcer`) têm `actual_gm_name` com o nome de quem publicou, que não está no texto colado. "Sangue da Guerra" traz a linha `Mestre:` com o handle do texto; "A Criança Perdida" não cita mestre. **Decisão do mantenedor: não mexer no dado.** Sem UPDATE; o nome segue exibido até decisão nova.

### 7.6 Aceite

1. Fixture **anonimizada** com 7 anúncios no formato de `.tmp/exemplo_mesas_texto_import.txt` (repositório público): 7 listados, 3 recusados por sistema próprio, 4 importáveis, nenhum com horário do cabeçalho.
2. Paridade: o mesmo anúncio por texto e por JSON produz os mesmos campos; diferenças só por escopo de servidor (aliases e roles), listadas no teste.
3. `rtk rg -n "parseDiscordAnnouncement\(" apps/mesas/backend/src --glob "!*.test.*"` mostra a definição e uma única chamada, dentro da função de preparo.
4. Rota de texto testada com o parser real, sem dublê.
5. Mesa de anunciante: card, página e texto do WhatsApp mostram o mestre do anúncio; o perfil do anunciante não a lista.
6. `pnpm --filter @artificio/mesas-backend lint`, `test` e `build` verdes, um por vez.

## 8. Em aberto

- Métrica de favoritos do `GmInsightsDashboard`, congelada.

## 9. Referências

Specs 094 (filtros), 100 (laranja), 106 (nome do mestre). Mercado: StartPlaying `/search`. Baymard: https://baymard.com/learn/ecommerce-filter-ui
