import { randomUUID } from "node:crypto";
import { sql, type Kysely } from "kysely";
import type { Database } from "./db.js";

// TTL do refresh. Precisa casar com `expiresIn: "7d"` de `signRefreshToken` e com
// o `maxAge` do cookie `artificio_refresh` (cookies.ts).
export const REFRESH_TTL_MS = 7 * 24 * 60 * 60 * 1000;

// Janela de corrida benigna na rotação. Dois componentes montando juntos (Header e
// NotificationBell, via `useSession()` em packages/auth) apresentam o mesmo refresh
// em paralelo; o segundo chega depois que o primeiro já rotacionou. Padrão
// estabelecido: Auth0 chama de "leeway" / "rotation overlap period" — dentro dela,
// o reuso não aciona a detecção de violação e não revoga nada (default desligado
// no Auth0; aqui ligado de propósito, por ser o próprio cliente que corre).
// RFC 9700 §4.14.2 manda revogar a cadeia em reuso; a janela é a exceção
// explícita para corrida, e fora dela o reuso segue derrubando tudo.
// 10 s é escolha de projeto, não medida: cobre a diferença entre dois mounts na
// mesma página. Se medição em produção mostrar corrida acima disso, ajustar aqui.
//
// Trade-off aceito pelo mantenedor (PR #388, Codex P1 em app.ts, "Permita recuperar a
// sessão quando a resposta da rotação se perder"): se a resposta com os cookies novos
// se perder depois do commit, o navegador fica com o refresh antigo. Dentro da janela
// o servidor responde 200 sem cookies e a sessão segue. Depois dos 10 s, o mesmo
// refresh é tratado como reuso: as sessões do usuário são revogadas e ele precisa
// logar de novo. Aceito para manter a detecção de reuso intacta (padrão Auth0: a
// janela de leeway não estende a validade de uma cópia roubada). Reemitir o cookie do
// sucessor dentro da janela foi descartado: daria sessão a quem tivesse o refresh
// antigo durante os 10 s.
export const REUSE_WINDOW_MS = 10_000;

// Intervalo da limpeza de sessões expiradas (`purgeExpiredRefreshSessions`, no boot em index.ts).
export const REFRESH_SWEEP_INTERVAL_MS = 60 * 60 * 1000;

/**
 * Serializa as operações de sessão de um usuário (rotação, logout, troca de avatar,
 * revogação em massa). Lock de transação: solta sozinho no commit ou rollback.
 * Sem ele, logout e rotação concorrentes podiam ver snapshots diferentes e deixar
 * um sucessor ativo. Toda transação que mexe nessas linhas chama isto PRIMEIRO,
 * para a ordem de lock ser sempre a mesma (sem deadlock). O hashtext pode colidir
 * entre usuários: a colisão só serializa, não altera resultado.
 */
async function lockUserSessions(db: Kysely<Database>, userId: string): Promise<void> {
  await db
    .selectNoFrom(sql`pg_advisory_xact_lock(hashtext(${userId}))`.as("lock"))
    .execute();
}

/** Cria uma sessão de refresh ativa e devolve o `jti` a ser assinado no token. */
export async function createRefreshSession(
  db: Kysely<Database>,
  userId: string,
): Promise<{ jti: string; expiresAt: Date }> {
  const jti = randomUUID();
  const expiresAt = new Date(Date.now() + REFRESH_TTL_MS);
  await insertSession(db, jti, userId, expiresAt);
  return { jti, expiresAt };
}

async function insertSession(
  db: Kysely<Database>,
  jti: string,
  userId: string,
  expiresAt: Date,
): Promise<void> {
  await db
    .insertInto("refresh_sessions")
    .values({ jti, user_id: userId, expires_at: expiresAt })
    .execute();
}

/**
 * Revoga o `jti` apresentado no logout e TAMBÉM todo sucessor dele (cadeia de
 * `replaced_by`). Se a rotação ganhou a corrida, o jti apresentado já está
 * revogado e o sucessor ativo é o que o cliente ainda teria: sem seguir a cadeia,
 * o logout deixaria esse sucessor utilizável. Sucessores ficam com `replaced_by`
 * NULL, então reuso depois do logout continua derrubando a cadeia.
 */
export async function revokeRefreshSession(
  db: Kysely<Database>,
  userId: string,
  jti: string,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockUserSessions(trx, userId);
    let atual: string | null = jti;
    while (atual !== null) {
      const row = await trx
        .selectFrom("refresh_sessions")
        .select(["replaced_by"])
        .where("jti", "=", atual)
        .where("user_id", "=", userId)
        .executeTakeFirst();
      await trx
        .updateTable("refresh_sessions")
        .set({ revoked_at: sql<Date>`now()` })
        .where("jti", "=", atual)
        .where("user_id", "=", userId)
        .where("revoked_at", "is", null)
        .execute();
      atual = row?.replaced_by ?? null;
    }
  });
}

export type ClaimResult = "claimed" | "benign" | "reuse" | "invalid";

/**
 * Consome o `jti` na rotação. O UPDATE condicional é a reivindicação: sob
 * READ COMMITTED, o segundo UPDATE concorrente espera o primeiro commitar, reavalia
 * `revoked_at IS NULL`, não casa, e cai no SELECT.
 *
 * A janela compara `revoked_at` com `now()` do próprio banco (mesmo relógio que
 * gravou `revoked_at`). Comparar com `Date.now()` da app classificaria como reuso
 * um refresh legítimo quando os relógios divergem mais que a janela.
 *
 * - `claimed`: ativo, do usuário, não expirado; agora revogado e com `replaced_by`.
 * - `benign`: já rotacionado (tem substituto) há no máximo REUSE_WINDOW_MS.
 * - `reuse`: já revogado fora da janela, ou revogado sem substituto (logout).
 * - `invalid`: desconhecido, expirado ou de outro usuário.
 */
export async function claimRefreshSession(
  db: Kysely<Database>,
  jti: string,
  userId: string,
  successorJti: string,
): Promise<ClaimResult> {
  const claimed = await db
    .updateTable("refresh_sessions")
    .set({ revoked_at: sql<Date>`now()`, replaced_by: successorJti })
    .where("jti", "=", jti)
    .where("user_id", "=", userId)
    .where("revoked_at", "is", null)
    .where("expires_at", ">", sql<Date>`now()`)
    .returning("jti")
    .executeTakeFirst();
  if (claimed) return "claimed";

  const row = await db
    .selectFrom("refresh_sessions")
    .select([
      "user_id",
      "revoked_at",
      "replaced_by",
      sql<Date>`now()`.as("db_now"),
    ])
    .where("jti", "=", jti)
    .executeTakeFirst();
  if (row?.user_id !== userId || row.revoked_at === null) return "invalid";

  const dentroDaJanela = row.db_now.getTime() - row.revoked_at.getTime() <= REUSE_WINDOW_MS;
  if (row.replaced_by !== null && dentroDaJanela) return "benign";
  return "reuse";
}

/**
 * Derruba todas as sessões de refresh ativas do usuário (reuso fora da janela).
 * Transação com o lock do usuário: uma rotação concorrente termina antes (ou
 * espera), e o UPDATE enxerga o sucessor dela, que não pode sobreviver ao reuso.
 */
export async function revokeAllUserSessions(db: Kysely<Database>, userId: string): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockUserSessions(trx, userId);
    await trx
      .updateTable("refresh_sessions")
      .set({ revoked_at: sql<Date>`now()` })
      .where("user_id", "=", userId)
      .where("revoked_at", "is", null)
      .execute();
  });
}

/**
 * Remove sessões expiradas. Só `expires_at < now()`: sessão revogada e ainda no
 * prazo fica, porque a detecção de reuso precisa dela até o TTL. Sessão expirada
 * já é `invalid` pela claim, então apagá-la não muda nenhuma decisão.
 * shortcut: DELETE sem LIMIT (Postgres não tem LIMIT em DELETE), limitado pelo
 * volume de expiradas de uma hora de sweep; se a tabela crescer, passar a lote por jti.
 */
export async function purgeExpiredRefreshSessions(db: Kysely<Database>): Promise<void> {
  await db
    .deleteFrom("refresh_sessions")
    .where("expires_at", "<", sql<Date>`now()`)
    .execute();
}

export type RotationOutcome<U> =
  | { kind: "rotated"; user: U; jti: string; expiresAt: Date }
  | { kind: "benign"; user: U }
  | { kind: "reuse" }
  | { kind: "invalid" }
  | { kind: "no_user" };

/**
 * Rotação completa do refresh, numa transação só (P2 da revisão do PR #388):
 * claim do jti, leitura do usuário e criação do substituto. Se qualquer passo
 * falhar, a transação faz rollback: o jti volta a ativo e o cliente pode tentar de
 * novo, sem ficar com um refresh revogado e sem sucessor.
 *
 * Reuso fora da janela revoga todas as sessões do usuário, fora da transação
 * (a revogação precisa persistir mesmo quando a rotação não aconteceu).
 */
export async function rotateRefreshSession<U>(
  db: Kysely<Database>,
  input: {
    jti: string;
    userId: string;
    loadUser: (conn: Kysely<Database>, userId: string) => Promise<U | null>;
    now?: number;
  },
): Promise<RotationOutcome<U>> {
  const now = input.now ?? Date.now();
  const successorJti = randomUUID();
  const expiresAt = new Date(now + REFRESH_TTL_MS);

  const tx = await db.transaction().execute(async (trx) => {
    await lockUserSessions(trx, input.userId);
    const claim = await claimRefreshSession(trx, input.jti, input.userId, successorJti);
    if (claim !== "claimed") return { claim, user: null as U | null };
    const user = await input.loadUser(trx, input.userId);
    if (!user) return { claim, user: null };
    await insertSession(trx, successorJti, input.userId, expiresAt);
    return { claim, user };
  });

  if (tx.claim === "claimed") {
    if (!tx.user) return { kind: "no_user" };
    return { kind: "rotated", user: tx.user, jti: successorJti, expiresAt };
  }
  if (tx.claim === "benign") {
    const user = await input.loadUser(db, input.userId);
    if (!user) return { kind: "no_user" };
    return { kind: "benign", user };
  }
  if (tx.claim === "reuse") {
    await revokeAllUserSessions(db, input.userId);
    return { kind: "reuse" };
  }
  return { kind: "invalid" };
}

/**
 * Troca de cookie sem rotação de cadeia (troca de avatar): só emite o substituto
 * se o `jti` anterior ainda estiver ATIVO (do usuário, não revogado, não expirado).
 * Nesse caso revoga o anterior com `replaced_by` e cria o novo, na mesma transação.
 * Sem sessão ativa devolve `null` e não insere nada: senão uma chamada com access
 * token ainda válido, feita depois do logout, reabriria acesso persistente.
 */
export async function replaceRefreshSession(
  db: Kysely<Database>,
  previousJti: string | null,
  userId: string,
): Promise<{ jti: string; expiresAt: Date } | null> {
  if (previousJti === null) return null;
  const jti = randomUUID();
  const expiresAt = new Date(Date.now() + REFRESH_TTL_MS);
  return db.transaction().execute(async (trx) => {
    await lockUserSessions(trx, userId);
    const trocado = await trx
      .updateTable("refresh_sessions")
      .set({ revoked_at: sql<Date>`now()`, replaced_by: jti })
      .where("jti", "=", previousJti)
      .where("user_id", "=", userId)
      .where("revoked_at", "is", null)
      .where("expires_at", ">", sql<Date>`now()`)
      .returning("jti")
      .executeTakeFirst();
    if (!trocado) return null;
    await insertSession(trx, jti, userId, expiresAt);
    return { jti, expiresAt };
  });
}
