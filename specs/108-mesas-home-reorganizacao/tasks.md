# Spec 108 — Tasks

## B — Import e nome do mestre (primeiro)

- [x] T1 — Função única de preparo/parse extraída do caminho JSON; testes do JSON verdes antes e depois. §7.4 R1.
- [x] T2 — Adaptador de texto: blocos, cabeçalho, rodapé, autor, NFKC; fixture anonimizada. R3. Depende de T1.
- [x] T3 — Texto na fila `discord_import_messages`; origem "texto colado" (escrita em banco: aprovação); apagar caminhos próprios. R2, R6. Depende de T1, T2.
- [x] T4 — Prévia e lista com marcação na tela "Importar texto". R4. Depende de T3.
- [-] T14 — CANCELADA (decisão do mantenedor, 2026-12-24): o "Colar anúncio" do editor não ganha opção de IA; a IA é para o parser quando ele não dá conta. §7.4 R7.
- [x] T5 — Nome do mestre: sync, exibição, WhatsApp, editor, perfil; `packages/catalog-table` com aprovação; teste das listas de perfil sem mesas de anunciante. R5, §7.5.
- [-] T6 — CANCELADA (decisão do mantenedor, 2026-12-24): WhatsApp não entra em `communication_platforms`; telefone de contato já abre WhatsApp na tela (specs 096/097). §7.3.
- [x] T7 — Origem do nome de quem publicou medida nas 2 mesas (produção, 2026-12-24); decisão do mantenedor: não mexer no dado. §7.5.

## A — Home

- [x] T8 — `TableCard`, skeletons e testes. §3. Depende de T5 para o mestre.
- [x] T9 — `CatalogoPage`: container, topo, grid, resultados, estados.
- [x] T10 — Filtros e `FilterDrawer`.
- [x] T11 — Cores de status, `R$` com vírgula, dia com acento, hover.
- [x] T12 — Faixa "Catálogo" e "Reportar / Sugerir" (`packages/ui` se preciso: aprovação). §5.
- [x] T13 — Aceites §6 e §7.6; capturas para o mantenedor. Visual aprovado pelo mantenedor em 2026-12-24. Links de sistema/VTT não aparecem em produção por falta de website_url no catálogo (0 de 11 mesas públicas); alvo de 44px medido com URL simulada.
