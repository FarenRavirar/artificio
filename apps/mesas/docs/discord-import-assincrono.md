# Import JSON do Discord: análise assíncrona

Contrato do import JSON (DiscordChatExporter) quando a análise automática (`autoParse`) roda em segundo plano. Código: `backend/src/routes/discord/import.ts`, `backend/src/discord/importRunRunner.ts`.

## Contrato HTTP

`POST /import-json` e `POST /import-json/file` (admin):

- Com `autoParse` e ao menos uma mensagem importada: **202**, `data.run = { id, status: 'running' }`, `auto_parse: null`. A análise segue depois da resposta.
- Sem análise, ou sem mensagens importadas: **200** síncrono, sem `run`.
- Se a rodada não puder ser criada, o import já commitado responde 200 com `run: null`; as mensagens ficam `pending`.

`GET /import-json/runs/:id` (admin):

- **400** se o id não for UUID; **404** se a rodada não existir.
- Campos: `id`, `status` (`running` | `done` | `failed`), `parse_total`, `parse_done`, `discarded`, `ignored`, `errors`, `parsed`, `drafts_created`, `error_message`.
- `parsed` é derivado: `parse_done − discarded − ignored − errors`, nunca negativo. Não há coluna própria.
- `drafts_created` guarda o total de mensagens inseridas no import (`inserted` do import), **não** o número de rascunhos.

`POST /import-json/reparse` (admin) é síncrono e não usa a fila. Serve para retomar mensagens `pending` ou `needs_review` depois de uma rodada interrompida.

## Runner

- Fila em memória, encadeada: um run por vez. Se o processo cai, a fila some.
- Após cada mensagem, o runner espera `elapsed × (1/d − 1)`, com `d = IMPORT_PARSE_CPU_DUTY`. Assim a análise ocupa no máximo a fração `d` do tempo. Valor fora de 0,1–1 ou vazio cai no default 0,5. A pausa tem teto de 5 s. Não há pausa após a última mensagem.
- Progresso é gravado por callback e é best-effort: falha de escrita só loga.
- Status terminal (`done` ou `failed`): até 3 tentativas com backoff. Erro da análise grava `failed` com mensagem genérica, sem o texto bruto do Postgres.

## Recuperação no boot

`server.ts` chama `failInterruptedImportRuns(bootedAt)` ao subir. Só runs `running` com `started_at` anterior ao boot viram `failed`, com a mensagem de reinício. Run criado depois do boot é do processo atual e segue normal.

Para retomar a análise das mensagens que sobraram, use `POST /import-json/reparse`.

## Guarda de versão

Toda gravação de status de mensagem passa por `setImportMessageStatus`, que casa `id` + `content_hash` + `reference`. Se a ingestão trocou o conteúdo no meio da análise, o UPDATE não casa. A mensagem segue `pending` e a próxima rodada a pega.

## Retrieval

A query de candidatos de `parseRetrieval.ts` roda com `max_parallel_workers_per_gather = 0` e `statement_timeout = '30s'`, ambos com `SET LOCAL` dentro da transação. Assim uma análise não ocupa vários núcleos do `mesas-db` nem fica presa indefinidamente.

## Por que é assíncrono

O proxy do frontend (`apps/mesas/frontend/server.js`, `proxyTimeout` de 60 s) devolve 502 se a resposta demora mais. Cada análise pesada leva cerca de 5 s por mensagem, então um import grande não cabe na requisição. O 202 libera o cliente, que acompanha o run por `GET`.
