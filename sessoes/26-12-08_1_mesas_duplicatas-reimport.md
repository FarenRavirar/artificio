# 26-12-08_1 — mesas: duplicatas não identificadas na importação e reimportação de mesa arquivada

**Módulo:** mesas · **Referências:** PR #357 (rodadas 1 a 6) e PR #358 (repostagens alteradas, base `dev`)
**Estado:** revisões aplicadas até a rodada 6 e correções de repostagem (§Smoke no beta, correções e reteste) · reteste no beta passou (medido pelo agente principal, §Reteste no beta) · checagem de duplicatas roda no boot do servidor (§Causa 2) · produção: 8 avisos pendentes após checagem manual de 2026-12-08 (§Estado de decisões em produção) · produção não verificada além disso (ver §NÃO verificado / limites) · aguarda auditoria por outro agente
**Para auditar:** este documento é o único contexto. Cada afirmação traz a medição que a sustenta e o comando para repeti-la. Onde não houve medição, está escrito "não medido".

## Pedido original do mantenedor

> "use o haiku como subagente para tudo. voce não opera, apenas ele. foco: ao importar as mesas, diversas mesas repetidas, algumas logo depois de reimportar, não estão sendo identificadas como duplicadas. estão no servidor ja para conferir. corrigir de forma de verdade, usando as mesas la importadas como provas"

Pedido de processo na mesma conversa: investigação e implementação feitas por subagente Haiku.

## Decisões de produto do mantenedor

1. **Reimportação de mesa arquivada notifica e oferece o mesmo desfecho de descartar ou manter das duplicatas.** Mapeamento confirmado pelo mantenedor ("Sim, é isso"):
   - "Confirmar duplicata" descarta o rascunho (status `rejected`). A mesa arquivada não muda.
   - "Atualizar existente" aplica o conteúdo novo na mesa arquivada, sem desarquivá-la.
   - "Não é duplicata": a resposta inicial era só registrar. Depois o mantenedor escolheu **"Publicar como mesa nova"**: cria mesa nova separada, e a arquivada fica intacta.
2. O aviso surge antes do clique, no próprio painel de duplicatas. Não há modal de confirmação (só aviso visível e tooltip).
3. Sinalizar sem bloquear: nenhuma criação de mesa é impedida pelo scanner.
4. Ao confirmar duplicata em par parecido, o rascunho é mantido, não descartado. Decisão do mantenedor, 2026-12-08. Implementação não medida nesta edição (ver §NÃO verificado / limites).

Não localizado nas fontes: resposta do mantenedor à pergunta do subagente sobre a regra "título igual + GM igual" para o caso Maldição de Strahd (ver Roteiro, item 1). Também não localizado: confirmação explícita de que mesa arquivada x arquivada deve ficar fora do scan. A exclusão foi decisão técnica do agente.

## Causas raiz medidas

Ambiente: servidor de produção e de beta, acesso SSH somente leitura, `docker exec` com `psql` em SELECT. Medições feitas em 2026-12-07/08. Nada foi escrito no banco.

### Causa 1 — o scan ignora mesas arquivadas

- Código antes da correção: `services/tableDuplicateDetection.ts`, pré-seleção e `activeTables` filtravam `status='active' AND archived_at IS NULL`.
- Medido (prod): 289 mesas ativas e 221 arquivadas. `archived_by` NULL em 218 das 221 arquivadas, compatível com auto-arquivamento (mais de 1 mês publicada, `migration_127_table_archiving.sql`). Não confirmado se a cron roda.
- Medido (prod): 14 pares com score >= 0.75. Persistidos: 4. Não persistidos: 10, sendo 8 arquivada x arquivada e 2 arquivada x visível (ver Causa 2 e Roteiro).
- Medido (prod, após a correção da rodada 1, por módulo sobre o dump): entram 2 pares que antes não entravam: "ONE-SHOT: uma bebida muito potente" (arquivada x visível, 0.8956) e "Arcana Unleashed" (visível x arquivada, 0.7735). Saem: 0. Não remedido após a rodada 2.

Repetir (read-only):
```sql
SELECT status, archived_at IS NOT NULL AS arquivada, count(*) FROM tables GROUP BY 1,2 ORDER BY 1,2;
SELECT status, count(*) FROM table_duplicate_candidates GROUP BY 1;
```
Os pares de score não estão no banco; devem ser recalculados pelo módulo (ou pela réplica do score no scratchpad, não versionada).

### Causa 2 — o scan roda só em dois gatilhos

- Código antes da correção: scan chamado só em `routes/discord/import.ts` (após import JSON com `parsed > 0`, fire-and-forget) e no botão manual em `routes/adminTables.ts`. Não rodava após inbox, sync Discord, fetch nem reparse.
- Correção: o scan também roda quando o servidor sobe (`apps/mesas/backend/src/server.ts`, linhas 207–208, `triggerTableDuplicateScan('startup')`). Antes, a checagem dependia de clique ou importação. Medido por leitura do código; não medido em deploy.
- Medido (beta): 2 pares com score 0.96 e ambas visíveis ("Fendas do Primeiro Espírito" 36eb97a5 x 8372572d; "A Voz nas Cartas" 62566e86 x b3cccbeb). `table_duplicate_candidates` com 0 linhas. Logs do beta sem nenhum POST de scan e sem importação JSON: o scan nunca rodou ali. A hipótese "rodou e falhou" foi descartada.
- Medido (prod): `POST /api/v1/admin/tables/duplicates/scan` em 2026-12-07 21:49:17, candidatos gravados às 21:49:19, nenhuma linha de erro.
- Caso Miasma e As Minas Mortas (lote de 03/12, importação 17:40–17:46): o scan do import rodou às 17:40, quando os irmãos ainda eram rascunhos. As mesas vieram depois pelo sync (17:43–17:46), e nenhum scan rodou de novo. Resultado: rascunho e mesa do mesmo título não ficaram marcados.

Repetir:
```sql
SELECT count(*) FROM table_duplicate_candidates;   -- no beta, medido 0
SELECT count(*) FROM discord_duplicate_candidates; -- prod e beta, medido 0 nos dois
```
Nos logs do container: buscar `duplicates/scan` e `duplicate` (filtro por conteúdo, sem segredo).

### Causa 3 — criação de mesa só deduplica por chave exata

- Sync Discord: `discord/syncHelpers.ts` procura a mesa só por `tables.source_id` (id interno da mensagem), linhas ~659–662. Não olha título, GM nem sistema.
- Inbox: `routes/inbox/import.ts` ~89–96 usa sha256 do texto normalizado. Qualquer diferença de byte gera mensagem nova.
- Medido: `content_hash` repetido em 65 grupos (1271 mensagens), mas só 1 mesa ligada a esses grupos. Duplicata real = texto parecido com id de mensagem diferente, não texto idêntico.
- Exemplo: "Trails of the Heart" (repost 10 dias depois do original, mesmo canal, detectado só no scan manual de 07/12).
- `tables.source_id` não é único nem tem índice (`migration_01`). Não medido se há `source_id` duplicado em produção.

Repetir:
```sql
SELECT source_id, count(*) FROM tables WHERE source_id IS NOT NULL GROUP BY 1 HAVING count(*) > 1; -- não medido nas fontes; rodar
```

### Causa 4 — pontuação abaixo do limiar 0.75

- Fórmula antes da correção: `score = título*0.52 + descrição*0.36`, +0.08 se mesmo sistema. `textSimilarity` devolve 0 se qualquer texto for vazio: título igual com descrição vazia dava no máximo 0.60.
- Estado atual (`scoreTableDuplicate`, `services/tableDuplicateDetection.ts`, ~linha 156; pisos em `sameGmSimilarDescription` ~117 e `sameGmTitleTypo` ~140): a mesma base, mais regras de piso e de teto. Mesma `source_url` vira `max(score + 0.30, 0.75)`. Título igual após artigo e GM em comum (`sameTitleAndGm`) vira piso 0.75. Mesmo mestre com descrição quase igual ou com título com erro de digitação vira piso 0.75 (`84650d9`, ver §Smoke no beta). Série numerada vira teto 0.74, salvo mesma `source_url` entre duas mesas; o teto vem depois dos pisos, então série não chega a 0.75. Com isso, título igual com descrição vazia só passa do 0.60 se houver GM em comum. Os valores medidos abaixo são de antes de todas essas correções e não foram remedidos.
- Prefixo "A " no título derruba a similaridade de título (ex.: "A maldição de Strahd" x "Maldição de Strahd").
- Medido (prod): Maldição de Strahd 3a6690be x 46a880a2 (visível, sem GM) = 0.6075, não persistido. Maldição de Strahd 3a6690be x 3f620546 (arquivada) = 0.7479, não persistido (0.0021 abaixo do limiar). Medido antes das correções; não remedido.
- Medido (prod): "O Pântano dos Afogados" c32220b5 x "Contos da Vigília" f0e2686d = 0.6188 (duvidoso, não tratado).

### Causa 5 — séries numeradas viraram falso positivo

- Medido (prod): "Noites em Boston (Mesa 1)" x "(Mesa 2)" = 0.9167, persistido. "Idade das Trevas Mesa 1 x Mesa 2" = 0.9333, persistido. São sessões distintas.
- Após a correção (`isNumberedSeries`, cap 0.74 quando o título difere só pelo marcador de série: número, romano, ou letra final nos dois títulos com mesmo início): Boston cai para 0.74 e não entra. Medido antes de `6d5e4d5`; não remedido.

### Causa 6 — rascunho x rascunho não era comparado

- `buildDraftCandidates` cruzava rascunho só com mesa ativa. `table_duplicate_candidates` exige `table_id NOT NULL`, então não há slot para par de rascunhos.
- Medido: 7 rascunhos pendentes no dump, nenhum par entre eles com mesa. Caso real: Miasma (rascunho d77a4b12 x mesa c1545759) e As Minas Mortas (rascunho 80b40532 x mesa 83981d05), ambos 0.96 após o scan rodar de novo.

### Causa 7 — sync em mesa arquivada reescrevia em silêncio

- `syncHelpers.ts` ~659–689 achava a mesa por `source_id`, reescrevia o conteúdo e mantinha `archived_at`. Resposta `created:false`, sem aviso. A mesa continuava invisível.
- Medido (prod): rascunho 338bdd6e (29/11) cria mesa 3a6690be. Existente 1fb66f7c, criada em 01/10, auto-arquivada em 01/11. A mesa arquivada não aparece no scan (Causa 1).
- Medido (prod, log de API): mesa a8148445 recebeu PUT admin às 17:42:36 e DELETE às 17:47:03. O vínculo rascunho 80b40532 -> mesa a8148445 é inferência (`updated_at` idêntico), não medido na FK.

### Causa 8 — a aba "Duplicatas" do rascunho lia tabela vazia

- A aba do preview lia `discord_duplicate_candidates` (Spec 058). Medido: 0 linhas em prod e 0 em beta. A aba ficava sempre vazia. Comentário no código (`DiscordDraftReviewTable.tsx` ~537–541) já admitia isso.
- Não havia nenhuma checagem de duplicata antes de publicar: grep de "duplicat" em `syncHelpers.ts`, `syncDiscordDraftToTable.ts` e no sync do inbox dava 0 ocorrências antes da correção.

### Causa 9 — parse case ausente e bug de JSONB (latentes)

- `fetch.ts` e `messageParse.ts` não gravavam `discord_parse_cases`. Medido (prod): 193 rascunhos, 0 sem parse case (também 0 com status draft/ready/needs_review). Lacuna latente, sem linha afetada hoje.
- `parseLearning.ts`: string pura gravada em JSONB dava erro `22P02`, e o feedback se perdia em silêncio. Achado no teste PGlite, não em produção.

Repetir:
```sql
SELECT count(*) FROM discord_import_table_drafts;
SELECT count(*) FROM discord_import_table_drafts d WHERE NOT EXISTS (SELECT 1 FROM discord_parse_cases p WHERE p.draft_id = d.id);
```

### Causa 10 — a gravação de pares entre rascunhos falhava sempre, em silêncio

- `discord/parseRetrieval.ts` (`loadRetrievalContextForCurrent`) comparava parâmetro sem tipo (`$n IS NULL`). O Postgres devolve `could not determine data type of parameter $3` (42P18), a query inteira falha e `persistDuplicateCandidatesForCase` engole o erro. É o motivo de `discord_duplicate_candidates` ter 0 linhas (Causa 8).
- Medido (prod, log do container `mesas-api`): 819 linhas da função, as 819 com esse erro. No `mesas-beta-api`: 0 linhas no log disponível.
- O defeito já existe em `origin/dev` (reproduzido em PGlite com o arquivo de `origin/dev`). Corrigido na rodada de revisão 3 com `::uuid`. No mesmo trecho, o `onConflict` apagava a marca `source='draft_scan'` ao trocar a linha; agora preserva.
- Repetir (log, read-only): `docker logs mesas-api 2>&1 | grep -c "persistDuplicateCandidatesForCase.*could not determine data type"`.
- Rodada de revisão 3, demais correções: contagem do badge validada com schema; candidato de reimportação cujo rascunho saiu da fila some da lista e do badge, é removido pelo scan e o PATCH dá 409; fixtures de teste compartilhadas. Validação: backend vitest 104 arquivos passed, 1 skipped; frontend 102 arquivos, 1304 testes; PGlite 5/5 (fila) e 3/3 (gravação de pares). Não medido no site real.

### Rodada de revisão 4 (CodeRabbit, 12 achados, todos procedentes ao menos em parte)

- Reimportação: só decisão `kind=reimport_archived` autoriza efeito; "Atualizar existente" leva o `table_id` e recusa outro alvo; claim por (rascunho, mesa) impede duas decisões; quem perde a corrida de criação não deixa capa órfã; `description` e `rules_notes` sanitizados.
- Scan: arquivada entra com qualquer status (prod: 1 `cancelled`); pré-seleção usa NFD; teto de série não vale para duas mesas com a mesma `source_url` (prod: 0 grupos de URL repetida; séries conhecidas com URL nula); evidência de hash exato do parser marcada `parser_exact` e preservada.
- Tela e script: aba recarrega após decidir; resposta antiga da contagem é descartada; `test_migration_reconcile.sh` exige rc 0.
- Validação: backend vitest 1406 passed, 1 skipped; frontend 1306; PGlite com código real (proof1, 3, 4, 6, 7) OK. Concorrência do claim não provada (PGlite tem uma conexão).

### Estado de decisões em produção (medido)

- `table_duplicate_candidates.status`: confirmed_duplicate 6, update_existing 1, rejected_duplicate 0, candidate 5.
- `tables` por status e arquivamento: draft f=3; active f=68; active t=221; cancelled f=4 e t=1; ended f=1; full 0.
- Checagem manual de 2026-12-08 (agente principal, painel no Chrome e `GET /api/v1/admin/tables/duplicates`, com autorização do mantenedor): deixou 8 avisos pendentes, 5 mesa x mesa e 3 rascunho x mesa.
- Repetir: `SELECT status, count(*) FROM table_duplicate_candidates GROUP BY 1;` e a consulta de `tables` da Causa 1.

## Smoke no beta, correções da PR #358 e reteste

Smoke inicial, antes das correções abaixo. Executado pelo agente principal no beta (Chrome e painel), 2026-12-08, com autorização do mantenedor.

- Pegas antes das correções (valores do smoke inicial): texto reescrito 94%; título reescrito 87%; vagas 83%; emoji ou sufixo 79%; outro nome de mestre 75%.
- Escapavam: mesmo texto com título novo; título com erro de digitação.
- Controles com mesa diferente: não marcados.

Correções (`84650d9` e `6d5e4d5`; código conferido com `git show`):

- Mesa não publicada (`status = 'draft'`, mesa sincronizada) é alvo do scan e da pré-seleção SQL. Antes, o scan lia só `active`, `full` e arquivadas.
- Mesmo mestre e descrição quase igual: piso 0.75 quando o corpo (sem a linha de título) tem 40+ caracteres nos dois lados e similaridade >= 0,9. Texto curto e genérico ("Vagas: 4. Gratuita.") não conta.
- Mesmo mestre e erro de digitação no título: mesma quantidade de palavras, de 1 a 2 palavras diferentes, cada uma igual ou a uma letra de distância. Só palavras de 4+ letras, só letras. Piso 0.75. Série (1/2, I/II, A/B) não entra: o teto de série vem depois.
- Pré-seleção: par com chave de mestre em comum entra mesmo com título pouco parecido (`gm_keys`). Divulgador (`publisher_role = 'announcer'`) conta só pelo `actual_gm_name`.
- Exclusão da própria mesa: o rascunho guarda a mensagem de origem em `discord_message_id` (Discord) ou `import_message_id` (inbox). A mesa criada dessa mensagem (sincronizada, `source_id` = id da mensagem; ou separada, `source_id` derivado) não vira candidata contra o próprio rascunho. Sem isso, a mesa sincronizada em `draft` casaria consigo mesma.
- Série: marcador romano (I, II) conta. Letra final (A, B) conta só como último token nos dois títulos, com mesmo início. "Dungeons e Dragons" não é série.
- Campos nulos do DiscordChatExporter (`channel.topic`, `categoryId`, `category`, `iconUrl`) são aceitos (`nullish`). Teste de adapter.
- Parser: rótulo de sistema não absorve a linha seguinte (`singleLine`). Os demais rótulos mantêm a continuação, de propósito. Leitura de produção: 27 de 4957 mensagens mudam, só nos campos de sistema.
- Painel: mesa não publicada aparece com selo e sem link público (`table_status` e `candidate_table_status` no GET `/admin/tables/duplicates`; `TableDuplicatesPanel.tsx`).
- Mesmo PR, fora de mesas: hook `git-fora-de-subagente` (`.claude/hooks`, `.claude/settings.json`) e config de agentes em `.opencode/agents`. Não revisados aqui.

Correções da PR #359:
- Status do painel de duplicatas em português (`TableDuplicatesPanel.tsx`).
- Checagem de duplicatas roda quando o servidor sobe (`apps/mesas/backend/src/server.ts`). Antes dependia de clique ou importação (§Causa 2).
- Decisão do mantenedor (2026-12-08): ao confirmar duplicata em par parecido, o rascunho é mantido (§Decisões de produto, item 4).

Reteste no beta, depois das correções (executado pelo agente principal no beta, pelo Chrome e pela API do painel, 2026-12-08, com autorização do mantenedor):
- 4 de 4 repostagens parecidas marcadas contra mesa não publicada e depois arquivada.
- Série, controles e outro mestre com outro texto: sem aviso.
- Os três botões gravaram a decisão e ela se manteve.
- Canal sem tópico importa.

Medição: leitura de produção (relatada no corpo da PR) achou 3 candidatos novos. Medido antes do ajuste de série; não remedido.

Validação da PR #358: não rodada nesta edição (pedido do mantenedor: sem testes). Testes tocados: `tableDuplicateDetection.test.ts`, `parseDiscordAnnouncement.test.ts`, `chatExporterAdapter.test.ts`, `TableDuplicatesPanel.test.tsx`, `DuplicatesTabTables.test.tsx`, `git-fora-de-subagente.test.js`. Resultado não medido nesta edição.

Decisões técnicas do agente, não confirmadas pelo mantenedor: limiar de 40 caracteres e similaridade 0,9; 4 letras mínimas e 1 a 2 palavras no erro de digitação; letra solta só no fim; corte de linha só para rótulos de sistema.

## O que mudou, por commit

Commits da trilha, em ordem de criação: `db78927`, `eebf7f0`, `400d902`; as rodadas 2 a 6 estão nos commits seguintes, até `f6cedd9` (rodada 6). Depois: `84650d9` e `6d5e4d5` (PR #358, ver §Smoke no beta e correções da PR #358). Números de cada um: `git show --stat <sha>`.

### `db78927` — tratar reimportação de mesa arquivada e duplicatas por título+GM (41 arquivos)

- `apps/mesas/backend/src/discord/syncHelpers.ts`: reimportação de mesa arquivada vira candidato `kind=reimport_archived` com `ArchivedTableDecisionError`. Nada é alterado antes da decisão do admin. `recordArchivedReimportDecision` e `rejectDraftsWithFeedback` (fluxo único de descarte).
- `routes/adminTables.ts`: decisão em `applyReimportDecision` (descartar, atualizar existente, não é duplicata).
- `services/tableDuplicateDetection.ts`: scanner compara mesas ativas e arquivadas como alvo. Arquivada x arquivada fica fora. Score de título+GM com guarda de série numerada (`isNumberedSeries`) e chaves de GM.
- `services/duplicateScanTrigger.ts` (novo): `triggerTableDuplicateScan(origin)`, fire-and-forget, erro logado com a origem.
- Gatilhos adicionados em `routes/discord/{import,fetch,messageParse,sync}.ts`, `routes/inbox/{drafts,import}.ts`.
- `routes/discord/duplicates.ts`: decisões e rotas de contagem.
- Frontend: `features/discord-sync/components/{DuplicatesTab,DiscordDraftPreview,DiscordDraftReviewTable}.tsx`, `features/admin/components/TableDuplicatesPanel.tsx` (alteração pequena).
- Testes: `routes/__tests__/tableReimportDecision.test.ts`, `discord/__tests__/syncArchivedReimport.test.ts`, `services/tableDuplicateDetection.test.ts`, `services/duplicateScanTrigger.test.ts`, entre outros.
- Gerados: `docs/api/generated/*`, `docs/api/openapi/mesas.openapi.yaml`.

### `eebf7f0` — aplicar correções do review em duplicatas e runner de migrations (30 arquivos)

- `services/tableDuplicateScanLock.ts` (novo): usa `TABLE_DUPLICATE_SCAN_LOCK_KEY`.
- `services/tableDuplicateDetection.ts`: scan inteiro numa transação com `pg_advisory_xact_lock`. Chave de GM = `raw_gm_name ?? author_name`. Pré-seleção com CTE `normalized` e `translate` sem acento (latência medida: 137 ms de baseline; translate inline 237 ms; CTE 104 ms, 2 runs). Status `active` e `full`. Inserts em lotes de 1000 (`chunkRows`). Deletes com `<> all(::uuid[])`.
- `services/duplicateScanTrigger.ts`: single-flight, no máximo 2 execuções para N gatilhos.
- `discord/syncHelpers.ts`: checagem de arquivada antes do upload de capa. UPDATE com `archived_at is null` e rollback. Lookup de mesa por `source_id`. Caso sem parse case criado com `ensureDraftParseCase`.
- `discord/parseLearning.ts`: `recordDraftParseCase`; correção de `toJsonb`.
- `discord/parseRetrieval.ts`: gravação de pares sob o mesmo lock do scan.
- `routes/adminTables.ts`: claim do candidato em transação (`UPDATE ... WHERE status='candidate' RETURNING`). Sem linha: 409. Falha de efeito: `releaseCandidateDecision` e 422.
- `routes/discord/duplicates.ts`: PATCH com `forUpdate` e `status='candidate'`.
- `routes/discord/fetch.ts`, `messageParse.ts`: parse case gravado antes do scan. Scan também em `reingest-force`.
- Frontend `DuplicatesTab.tsx`: `onResolved` atualiza contagem; erros de candidatos e de mesas aparecem separados.
- `scripts/deploy/{lib_migrations,reconcile_migrations,check_migration_drift,test_migration_reconcile}.sh`: SC2337 corrigido com here-strings. `query_schema_migrations` falha fechado (`to_regclass` para tabela inexistente; erro real vira `::error::` e rc 1).
- Gerados: `docs/api/generated/*`.

### `400d902` — publicar mesa nova quando reimportação arquivada não é duplicata (10 arquivos)

- `discord/separateTableSourceId.ts` (novo): id da mesa nova = UUID derivado por hash de `"mesas:reimport-separate:" + messageId` (sha256 truncado em 16 bytes, com bits de versão e variante; na rodada de revisão 2 trocou sha1 por sha256). Determinístico e nunca igual ao id da mensagem. Sem migration.
- `discord/syncHelpers.ts`: lookup `source_id IN (M, derivado)`, derivado primeiro. `recordArchivedReimportDecision` devolve `'update' | 'separate'`. Em `separate`, o sync cria mesa nova (status draft). A arquivada não é escrita. Se a arquivada encontrada já for a mesa nova, "Não é duplicata" não cria outra e devolve `DraftStateError` com "Desarquive-a…".
- `routes/adminTables.ts`: `applyReimportDecision` chama o sync sem `acceptArchivedUpdate` para `rejected_duplicate` (Discord e inbox). Falha vira 422 e o candidato volta a `candidate`.
- `services/tableDuplicateDetection.ts`: `isSeparateOfOriginal` pula o par original x mesa nova, mesmo que a original esteja desarquivada (medido com PGlite: sem o skip, 1 candidato pendente; com o skip, 0).
- `frontend .../TableDuplicatesPanel.tsx`: texto e tooltip avisando que "Não é duplicata" cria mesa nova. Para mesa nova já arquivada, o texto manda desarquivar ou atualizar.

### Rodada de revisão 2

Alterações sobre `400d902`. Cada item foi conferido no `git diff` da rodada.

- `services/tableDuplicateDetection.ts` (`tableGmKeys`): mesa com `publisher_role = 'announcer'` usa só `actual_gm_name` como chave de mestre. `gm_id` (conta de quem publicou pelo painel) e `master_display_name` deixam de entrar. A coluna `publisher_role` entrou no SELECT da pré-seleção (CTE) e do scan. Antes, um divulgador podia ser lido como mestre via `gm_id`.
- `services/tableDuplicateDetection.ts` (`loadDecidedTableDraftKeys`, `buildDraftCandidates`): par mesa x rascunho já decidido (chave `tableId|draftId`, por rascunho e não por parse case) não volta como candidato, mesmo com parse case novo de reparse.
- `discord/syncHelpers.ts`:
  - A decisão do admin vai explícita ao sync: `reimportDecision: { mode, parseCaseId }`, enviada por `applyReimportDecision` (`routes/adminTables.ts`).
  - `findDraftReimportDecision` procura a decisão já gravada para o rascunho em qualquer caso de parse. Reparse não reabre o aviso.
  - Sync posterior de original ativa com "Não é duplicata" gravado cria a mesa nova separada e não sobrescreve a original.
  - Criação de mesa serializada por `pg_advisory_xact_lock(hashtextextended('mesas:table-sync:' + sourceId))`. Dentro do lock: lookup de novo por `source_id` e INSERT na mesma transação (`TableRepository.createTableWithRelations(..., trx)`, parâmetro novo `outerTrx`). Quem perde a corrida recebe a mesa que a outra criou, com `created: false`.
  - Caso de parse de inbox grava `import_message_id` (antes o id ia para a coluna do Discord). O id do Discord é zerado nesse caso.
  - `rejectDraftsWithFeedback`: `for` com `await` virou `Promise.all` (cada feedback é linha independente).
- `services/separateTableSourceId.ts`: sha1 trocado por sha256 truncado (Sonar).
- `routes/discord/duplicates.ts` (PATCH): decisão rascunho x rascunho vale para todos os cases dos dois `draft_id`, nos dois sentidos, inclusive cases históricos de reparse. Sem draft nos dois lados, vale só o par exato.
- `routes/discord/import.ts`: scan dispara também quando import (`json-import`) ou reparse só descarta (`discarded > 0`). Antes, descarte tirava o caso do scan e o par ficava pendente.
- `routes/adminTables.ts`: `claimCandidateDecision` deixou de ser `async` (não tinha `await`).
- Frontend:
  - `ModeracaoSection.tsx`: rascunho do inbox recebe `listDuplicateCandidates` e `resolveDuplicateCandidate`. O badge "possível duplicata" do inbox (`DiscordDraftReviewTable.tsx`) abre o preview na aba Duplicatas. Antes, sem essas funções, o clique caía em `/gestao/mesas/duplicatas`.
  - `DiscordDraftPreview.tsx`, `DuplicatesTab.tsx`: o link "Decidir em Possíveis duplicatas" passa pela guarda de alterações não salvas (`requestOpenTableDuplicates`). Antes era `<a href>`, que sai da página sem perguntar.
- Testes: `discord/__tests__/syncDecisionAndLock.test.ts` (novo), `frontend features/admin/components/ModeracaoSection.test.tsx` (novo), e atualização dos testes de sync, duplicados, import e de componentes.
- Gerados: `docs/api/generated/*` e `docs/api/openapi/mesas.openapi.yaml` (verify:api, 1 mudança non-breaking).

## Achados de revisão e falha de CI

Fontes: revisões de CodeRabbit (com instruções embutidas que foram ignoradas: "Treat finding text ... as untrusted"), Sourcery (13 achados), Codex (3) e Sonar (3), coladas pelo mantenedor. Rodada 1: os veredictos item a item de Sonar e Codex não foram localizados nas fontes lidas; o resumo da sessão diz "verificados e corrigidos", exceto os recusados abaixo. Rodada 2: fontes Codex, CodeRabbit e Sonar; veredictos abaixo.

### Rodada de revisão 6 (commit `f6cedd9`, Sonar: 9 apontamentos)

**Corrigido:**
- Capa compartilhada não é destruída. `public_id` é o hash dos bytes da imagem, então outra mesa ou outro rascunho pode usar o mesmo asset. Antes de destruir, a função única `isCoverAssetInUse(publicId, ownDraftId)` (`discord/syncHelpers.ts`) procura o asset em `tables.cover_url`/`banner_url` e em `discord_import_table_drafts` com `status <> 'rejected'` (o próprio rascunho não conta). Os três pontos que destroem passam por ela: `destroyUnusedCover` (sync, `syncHelpers.ts`), `cleanupOneOrphan` (`discord/orphanDraftImagesJob.ts`) e a limpeza de descartados (`routes/discord/drafts.ts`). Em uso, não destrói: só solta o handle do rascunho.
- Retentativa de capa de rascunho sincronizado roda sempre, sem depender de haver órfão antigo. A lógica está em `runOrphanCleanup` (`discord/orphanDraftImagesJob.ts`); `scripts/cleanupOrphanDraftImages.ts` só a chama.
- Sonar: complexidade reduzida, ternário aninhado e `async` sem `await` removidos. Os laços com `await` passaram a usar o helper `mapSequentially` (`utils/mapSequentially.ts`): três em `services/tableDuplicateDetection.ts` (inserts em lote, dentro da transação) e dois em `orphanDraftImagesJob.ts`. `services/duplicateScanTrigger.ts` deixou de ter laço: o rerun do single-flight é encadeado em `runScanUntilIdle`, sem `await` em laço.
- Os laços com `await` que ficaram pulados nas rodadas 1, 2 e 5 estão corrigidos por esta rodada; os motivos de recusa daquelas rodadas não valem mais para este código.

**Validação (relatada pelo agente da rodada 6; não remedida nesta edição):** backend `tsc --noEmit` e `eslint` limpos; `vitest run` 1419 passed, 1 skipped (o skip já existia). Frontend não foi alterado nesta rodada: o commit não toca `apps/mesas/frontend`.

Testes tocados: `discord/__tests__/orphanDraftImagesJob.test.ts` (sem órfãos antigos com capa pendente), `discord/__tests__/syncDecisionAndLock.test.ts`, `routes/__tests__/adminDiscordSync.drafts.purge.test.ts`, `utils/mapSequentially.test.ts`.

### Rodada de revisão 5

Fontes: CodeRabbit (16 achados), Codex (2, duplicados de achados do CodeRabbit) e SonarCloud (8). Veredito item a item conferido no `git diff -- apps/mesas scripts/deploy`. Números: `git diff --stat -- apps/mesas scripts/deploy`.

**Corrigidos (22 achados; agrupados por tema abaixo):**
- Reimportação de mesa arquivada (backend):
  - Autorização de atualizar a mesa arquivada é revalidada sob o lock do claim (`assertArchivedUpdateStillDecided`). A escrita da mesa, a finalização do rascunho, da mensagem de origem e do shadow saem numa transação só (`finalizeSyncedDraft`, `completeReimportClaim`). Antes eram transações separadas.
  - PATCH aceita `expected_kind`: se o candidato mudou de tipo desde a tela, responde 409 e não aplica nada. O claim também filtra pelo kind lido.
  - "Atualizar existente" grava a marca `claim_pending` em `signals_json`; sync comum não a consome. Claim preso há mais de 10 minutos (`STALE_CLAIM_MS`) é devolvido a candidato (`releaseStaleReimportClaim`).
  - Irmão fechado automaticamente (`reviewed_at` nulo) não conta como decisão, nem no claim nem em `findDraftReimportDecision`. Na reimportação, volta a pendente.
  - `releaseCandidateDecision` devolve `boolean`, só apaga o feedback se reverteu de fato, e não solta candidato de rascunho já sincronizado.
- Capa:
  - Capa da corrida perdida: se for o mesmo asset da mesa vencedora (`isSameCoverAsset`), não é destruída. Se for outro, o handle fica no rascunho até a destruição dar certo.
  - Job de órfãos (`runOrphanCleanup`, `discord/orphanDraftImagesJob.ts`) retenta capas não usadas de rascunhos sincronizados (`listSyncedDraftsWithUnusedCover`, `destroyUnusedCover`), sem TTL. Não destrói asset que a mesa do rascunho ainda usa. (Rodada 6: a destruição passa a consultar `isCoverAssetInUse` em qualquer uso vivo, não só na mesa do rascunho.)
- Caso de parse:
  - Reparse de rascunho legado cria o caso de parse (`ensureDraftParseCase`, agora exportado de `parseLearning.ts`).
  - Falha ao gravar o caso em `/parse` e no reparse responde 500, não 200. O scan roda mesmo assim.
  - `persistDuplicateCandidatesForCase` grava os candidatos em um insert só, com `onConflict` lendo `excluded`.
- Lista e scan:
  - Lista de pendentes e contagem usam o mesmo filtro (`PENDING_PAIR_IN_QUEUE`). A lista também mostra pares já decididos.
  - Série numerada compara títulos por `titleKey`: artigo inicial não atrapalha ("A Maldição da Lua 1" x "Maldição da Lua 2").
  - Teste do disparo de varredura (`duplicateScanTrigger.test.ts`) atualizado.
- Entrada de dados:
  - `rules_notes` validado no PATCH como texto ou nulo. O sanitizador do sync aceita número e booleano como texto e devolve nulo para objeto ou lista (`sanitizeDraftMarkdown`).
- Frontend:
  - A fila de rascunhos não espera a contagem de duplicatas; os badges atualizam depois (`DiscordDraftReviewTable`).
  - GET de candidatos compartilhado não devolve lista velha depois de PATCH ou scan (`markCandidatesStale`, `tableDuplicatesApi`).
  - Recarga antiga não restaura botões de par já decidido (`reloadSeqRef`, `DuplicatesTab`).
  - 409 recarrega a lista do painel (`TableDuplicateConflictError`).
  - `async` removido de função sem `await` (`confirmDiscardIfDirty`).
- Script: `test_migration_reconcile.sh` asserta o rc de `list_pending_by_set_diff` (rc 0), em vez de ignorá-lo com `|| true`.

**Pulados:** nenhum nesta rodada. Os dois pulados desta rodada (laços com `await`) foram corrigidos na rodada 6, ver acima.

### Rodada de revisão 2

**Corrigidos (procedentes, conferidos no `git diff`):**
- Codex: divulgador publicando pelo painel virava mestre via `gm_id`. `tableGmKeys` usa só `actual_gm_name` para announcer.
- CodeRabbit: decisão do admin explícita no sync e respeitada em sync posterior, mesmo com original desarquivada ou reparse (`reimportDecision`, `findDraftReimportDecision`).
- CodeRabbit: criação de mesa serializada por `pg_advisory_xact_lock` por mensagem, com insert na mesma transação (`createTableWithRelations` aceita `trx`).
- CodeRabbit: parse case de inbox usa `importMessageId`.
- CodeRabbit: resolver par rascunho x rascunho resolve todos os cases dos dois `draft_id`.
- CodeRabbit: par mesa x rascunho decidido não reabre com parse case novo.
- CodeRabbit: scan dispara também quando import/reparse só descarta.
- CodeRabbit: badge de par em rascunho do inbox abre o preview.
- CodeRabbit: link da aba Duplicatas respeita formulário sujo.
- Sonar: sha1 virou sha256 truncado (`separateTableSourceId.ts`).
- Sonar: função `async` sem `await` (`claimCandidateDecision`).
- Sonar: um `await` em loop virou `Promise.all` (`rejectDraftsWithFeedback`).

**Recusados (com motivo):**
- Laço n² de pares de rascunho: só rascunhos pendentes entram (7 em prod) e só pares com score >= 0.75 são retidos.
- Demais `await` em loop: lotes sequenciais dentro de uma transação e re-run sequencial do single-flight, de propósito. Na rodada 6 os laços viraram `mapSequentially` ou encadeamento; o motivo (ordem sequencial, limite de parâmetros) continua valendo.
- Duplicação de código no Sonar, 1,4%: abaixo de 3%. Não medido o gate configurado.

### Rodada de revisão 1

**Corrigidos (procedentes, conferidos no código):**
- Chave de GM: scan comparava por nome normalizado e divulgador podia ser lido como mestre. Passou a usar `raw_gm_name ?? author_name`, como o `getGmName` do sync. Teste: mesmo divulgador, mestres diferentes, sem par. (A rodada 2 restringiu announcer a `actual_gm_name`.)
- Latência da pré-seleção (translate por par). Virou CTE, medido.
- Status `full` excluído do scan. Medido: 0 mesas `full` hoje; correção de latência e consistência, não de dado atual.
- Limite de parâmetros do Postgres (65535) em inserts em massa: lotes de 1000. Teste de fatiamento (2001 linhas viram 1000, 1000, 1). O teste não exercita SQL.
- Corrida entre scans: scan antigo podia reinserir conjunto velho. Serializado com advisory lock. Teste de coalescência (4 gatilhos viram 2 execuções).
- Recusa de arquivada antes de qualquer efeito (inclusive antes do upload de capa), e `archived_at is null` no UPDATE com rollback.
- Claim do candidato antes dos efeitos, com liberação em falha.
- Parse case gravado antes do scan em fetch e messageParse. Falha ao gravar o caso gera erro, não derruba o fetch.
- Contagem de badge: rota `GET /drafts/duplicate-counts` registrada antes de `/drafts/:id` e com a mesma proteção de admin.
- Frontend: erro de candidatos não esconde os pares com mesa; mesas em carregamento não mostram "nenhum candidato".
- Scan também após archive/unarchive em lote e após reparse inbox (muda título e GM do rascunho).
- Mudança de comportamento: `PATCH /drafts/batch` com status `rejected` agora ignora rascunhos já rejeitados. A resposta `updated` conta só transições reais.
- Scripts de migration: SC2337 (`echo x | grep -q` sob `pipefail`) corrigido com here-strings. `query_schema_migrations` deixou de ser fail-open.

**Recusados (com motivo):**
- `await` em loop em `services/duplicateScanTrigger.ts` (~20–27): é o re-run sequencial do single-flight, de propósito. Scans paralelos quebrariam a garantia de que o último scan vê as escritas de quem esperou. (Rodada 6: o laço saiu; o rerun é encadeado em `runScanUntilIdle`, mesmo comportamento.)
- "Instâncias antigas durante o deploy": `docker-compose.prod.yml` tem `container_name` fixo e 1 réplica. O deploy em `_deploy-module.yml` faz `down`, `build --no-cache` e `up -d --force-recreate`. Uma linha (~404) usa `up -d --force-recreate || true` em outro caminho, cuja condição não foi lida.
- `coderabbit review --agent`: não aplicável sem aprovação; não foi executado.

**Falha de CI (ShellCheck, job `lint-shell`):**
- 7 achados SC2337 (warning), em `scripts/deploy/{lib_migrations,test_migration_reconcile,reconcile_migrations,check_migration_drift}.sh`, mais erro final `Process completed with exit code 1`.
- Causa medida: SC2337 não existe no shellcheck 0.11.0 (local, roda limpo). Existe no 0.12.0. A action de CI usa versão mais nova, não medida.
- Verificação: shellcheck 0.12.0 oficial (baixado para scratchpad, não instalado) dá exit 0 nos 11 `scripts/**/*.sh` após a correção. No HEAD anterior, o mesmo 0.12.0 acusa SC2337.

## Validação registrada

Última medição registrada, rodada de revisão 6, anterior à PR #358 (relatórios dos agentes que rodaram os comandos; não remedido na edição deste documento):
- Backend: `tsc --noEmit` limpo; `eslint` limpo; `vitest run` 1419 passed, 1 skipped (já existente).
- Frontend: não alterado na rodada 6. Última medição (rodada 5): typecheck exit 0; `eslint` exit 0; `vitest run` 1311 passed.
- `pnpm run verify:api`: última medição (rodada 5) exit 0 (0 breaking; mesas: 1 mudança non-breaking). Não repetido na rodada 6.
- `scripts/deploy/test_migration_reconcile.sh`: 17/17 (rodada 5). Usa stub de `psql`, não Postgres real.
- PGlite não rodou nas rodadas 5 e 6. As medições com PGlite das rodadas 1 a 4 (Postgres em processo, não o Postgres 16 de produção) valem para o código daquela rodada, não para o atual.
- PGlite tem uma conexão: o lock concorrente de criação de mesa e o do claim NÃO foram testados em Postgres real.

Medições de comportamento antes/depois, pelo módulo real sobre o dump de produção (rodada 1; não remedidas após a rodada 2):
- Antes: 3 candidatos. Depois: 5. Entraram 2 (ver Causa 1). Saíram 0.
- Miasma e As Minas Mortas: antes 0.96 "sim" no scan do rascunho após a mesa existir (o defeito era o scan não rodar de novo); depois, detectados.
- Beta Fendas e Voz: 0.96 "sim" nos dois casos (o defeito era o scan nunca rodar no beta).

## NÃO verificado / limites

- Produção: nada conferido no site. Beta: só o smoke inicial e o reteste (§Reteste no beta), medidos pelo agente principal no painel. A UI foi testada só com testes unitários de componente.
- Scripts de migration não testados contra `psql` real. Não há `psql` local; a semântica de `ON_ERROR_STOP` e de `to_regclass` só foi provada por stub.
- `test_migration_lock.sh` não roda no Windows (sem `flock`). Falhou com `flock: command not found` no Git Bash. Precisa rodar no Linux (CI).
- Quem perde a corrida de criação de mesa reutiliza a mesa que a outra criou, sem aplicar o conteúdo do próprio rascunho; só a capa do rascunho passa a ser a da mesa vencedora (`withCoverUrl`). Decisão técnica do agente, não confirmada pelo mantenedor.
- Para divulgador (`publisher_role = 'announcer'`), `master_display_name` fica fora da chave de mestre. Decisão técnica do agente, não confirmada pelo mantenedor.
- "Atualizar existente" em candidato antigo, depois que a mesa nova existe: aplica na mesa nova (o lookup prefere a identidade derivada), mas o card mostra a mesa antiga. Comportamento de propósito, não corrigido.
- Se a arquivada original for desarquivada, o skip `isSeparateOfOriginal` continua valendo (decisão já tomada). Não verificado se isso esconde um caso que o admin ainda não decidiu.
- Lock e coalescência: testados só em código e teste unitário. Os locks de criação de mesa (`mesas:table-sync:`), do claim (`mesas:reimport-claim:`) e do scan não têm teste em Postgres real. Teste de lote não exercita SQL. A devolução de claim preso (10 minutos) não foi medida nesta rodada.
- Concorrência de scans simultâneos e de criação de mesa: não testada ao vivo.
- Destruição de capa: `isCoverAssetInUse` e `destroyAssetResult` não rodam sob o mesmo lock (`syncHelpers.ts` ~597–598, `orphanDraftImagesJob.ts` ~37, `routes/discord/drafts.ts` ~285). Janela entre a consulta e a destruição: não medido se um sync concorrente pega o mesmo asset nela.
- Disparos de sync, fetch e inbox: não testados ao vivo.
- Caminho inbox da mesa nova: só teste unitário (mock de rota). Não rodou no PGlite.
- Rascunho x rascunho: validado só no dump de 7 rascunhos pendentes e no par do Miasma. Não medido em scan real de produção. A decisão que resolve todos os cases dos dois rascunhos não tem medição em banco.
- Selo "arquivada" na aba do rascunho (`DuplicatesTab`): a lista de pares com mesa vem de `listTableDuplicateCandidates` (GET `/admin/tables/duplicates`, que devolve `table_archived_at`), não de `/drafts/:id/duplicates`. Medido por leitura do código. Não medido na UI.
- Badge de rascunho do inbox: o clique abre o preview na aba Duplicatas (medido por leitura do código). Não medido na UI.
- Sem modal de confirmação antes de "Não é duplicata": só aviso e tooltip.
- `PATCH /drafts/batch` agora ignora rascunhos já rejeitados (mudança de comportamento).
- `check_migration_drift.sh` mantém `|| true`: falha alta na checagem, mas o script não aborta por ela.
- Não há teste de integração de `scanTableDuplicateCandidates` contra Postgres real. Os cenários SQL em PGlite cobrem só o caminho da decisão.
- Pares de mesas criadas fora do Discord (ex.: 46a880a2): origem não medida.
- Sete rascunhos com `table_id NULL` (D6): não investigados.
- Não medido: se a cron de auto-arquivamento roda em produção; quem arquivou as 218 mesas com `archived_by` NULL.
- Capa de rascunho em `ready` que caia entre o upload e a finalização não é limpa por job: o job de órfãos só atende rascunhos `synced` com handle não usado. Não medido se acontece em produção.
- `expected_kind` não aparece no OpenAPI: o gerador não descreve o corpo do PATCH. O contrato vale só no código (`duplicateDecisionSchema`).
- Telas das correções da PR #358 (painel com mesa não publicada, selo, aviso de "Não é duplicata") não conferidas no navegador.
- Reteste no beta feito depois das correções (§Reteste no beta), medido pelo agente principal. Os 3 candidatos novos da leitura de produção não foram listados nem conferidos nesta edição.
- Decisão 4 (manter rascunho ao confirmar par parecido): implementação não medida nesta edição. Testes da PR #359 não rodados nesta edição.

## Roteiro de auditoria (tentar refutar)

1. **Regra título+GM.** Maldição de Strahd 3a6690be x 3f620546 (0.7479, arquivada, sem GM em comum) não entra. Pedir ao mantenedor (ou ao registro) a resposta sobre a regra. Refutar: existe duplicata real com título igual e GM ausente que a regra deixa passar?
2. **Guarda de série.** Confirmar que "Noites em Boston" Mesa 1 x Mesa 2 cai para 0.74 e que a guarda não derruba duplicata real com número no título (ex.: "Parte 1" x "Parte 1" de outra mesa). Incluir romano e letra final: "Parte I" x "Parte II" e "Turma A" x "Turma B" devem ficar em 0.74.
3. **Arquivada x arquivada fora.** Confirmar no código que o par de duas arquivadas não entra em nenhuma lista. Refutar: há caso real em que as duas arquivadas são a mesma mesa importada duas vezes e isso precisa aparecer?
4. **Locks.** Três locks: scan (`lockTableDuplicateScan`, usado também por `parseRetrieval.ts` e pelas decisões em `duplicates.ts`); claim de reimportação (`mesas:reimport-claim:<draft>:<mesa>`, tomado no claim do PATCH, na escrita da mesa e na devolução de claim preso); e criação de mesa por mensagem (`syncHelpers.ts`, chave `mesas:table-sync:` + sourceId, INSERT via `createTableWithRelations(..., trx)`). Refutar: a criação ou a escrita da mesa abrir outra conexão dentro do lock (pool travado), ou um caminho tomar os locks em ordem inversa (deadlock). Procurar query do scan ou das decisões fora da transação (`trx`).
5. **Single-flight e gatilhos.** Confirmar que nenhum gatilho se perde: gatilho durante scan marca rerun (encadeado em `runScanUntilIdle`, `services/duplicateScanTrigger.ts`), e o último scan vê as escritas de quem esperou. Confirmar que todo caminho que tira rascunho do conjunto do scan (descarte em import, reparse, inbox) dispara scan.
6. **Separação.** `separateTableSourceId` é determinístico (sha256 truncado)? `source_id` não é único (`migration_01`). Refutar: re-sync que não encontre a mesa separada (lookup `IN (M, derivado)`), ou duas mesas com o mesmo `source_id` mesmo com o lock de criação.
7. **Decisão não volta.** Confirmar que `confirmed_duplicate` e `rejected_duplicate` não reaparecem como candidato nos dois sentidos (A-B e B-A), para rascunho x rascunho (todos os cases dos dois `draft_id`) e para mesa x rascunho (chave `tableId|draftId`, mesmo com parse case novo de reparse). Ver `discord_duplicate_candidates` com `signals_json->>'source' = 'draft_scan'` (não há coluna `source`; o único CHECK de valor é o de `status`, em `migration_137_discord_duplicate_candidates.sql`).
8. **Claim e rollback.** Em `adminTables.ts`, o PATCH confere `expected_kind` (409 se o tipo mudou) e reivindica o candidato com `status='candidate'` e o kind lido. `update_existing` grava `claim_pending`; a escrita da mesa (`syncHelpers.ts`) revalida a decisão sob o lock e remove a marca na mesma transação. `confirmed_duplicate` não pode rejeitar duas vezes. Falha volta o candidato a `candidate` (`releaseCandidateDecision`, só se ainda pendente e com rascunho não sincronizado). Claim preso há mais de 10 minutos é devolvido (`releaseStaleReimportClaim`). Refutar: um claim vivo ser devolvido, ou o rollback apagar feedback de decisão já concluída.
9. **Lote grande.** `chunkRows` com 2001 linhas: teste só de fatiamento, sem SQL. Refutar: um lote de 1000 linhas estoura o limite de parâmetros do Postgres (65535) em alguma das três tabelas, dentro da mesma transação.
10. **Scripts de migration.** `query_schema_migrations` falha fechado. `test_migration_lock.sh` precisa rodar no Linux. Refutar: `check_migration_drift.sh` com `|| true` esconde falha quando o drift deveria bloquear deploy.
11. **Contagem do badge.** `GET /drafts/duplicate-counts` não conta o mesmo par duas vezes (mesa e par de rascunho somados no frontend).
12. **Aba Duplicatas e badge do inbox.** Ver se o `DuplicatesTab` mostra as duas listas (pares de rascunho de `/drafts/:id/duplicates`; pares com mesa de `/admin/tables/duplicates`, de onde vem o selo "arquivada"). Ver se o badge de rascunho do inbox abre o preview na aba Duplicatas e se o link "Decidir em Possíveis duplicatas" respeita alterações não salvas.
13. **Medição de latência.** A forma do CTE medida (104 ms) não é o `SELECT *` exato do código. Refutar: o SQL do código tem o mesmo plano.
14. **Dump de produção.** O agente mediu antes/depois com o módulo real sobre o dump de 289 mesas ativas (rodada 1). Refazer a comparação a partir do banco (não de réplica do score), com o código da rodada 2, e ver se entram/saem os mesmos pares.
15. **Chave de mestre do divulgador.** Refutar: um divulgador com `actual_gm_name` diferente de outro mestre passa como duplicata, ou um mestre real fica de fora porque o nome do mestre está só em `master_display_name`.
16. **Piso de erro de digitação e de descrição.** Refutar: mesmo mestre, títulos de 4+ letras a uma letra de distância, ou corpo de 40+ caracteres com similaridade >= 0,9, e as mesas são sessões distintas (ex.: anúncios genéricos e curtos, ou séries com nome de palavra longa).

Comandos de repetição (todos SELECT, em transação read-only, sem segredo na linha de comando):
```sql
SELECT status, archived_at IS NOT NULL AS arquivada, count(*) FROM tables GROUP BY 1,2 ORDER BY 1,2;
SELECT status, count(*) FROM table_duplicate_candidates GROUP BY 1;
SELECT count(*) FROM discord_duplicate_candidates;
SELECT count(*) FROM discord_import_table_drafts;
SELECT count(*) FROM discord_import_table_drafts d WHERE NOT EXISTS (SELECT 1 FROM discord_parse_cases p WHERE p.draft_id = d.id);
SELECT id, title, status, archived_at FROM tables WHERE id::text LIKE '3a6690be%' OR id::text LIKE '1fb66f7c%';
```
