import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import { rateLimit } from "express-rate-limit";
import multer from "multer";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { requireAuth, csrfProtection, type Session } from "@artificio/auth";
import type { Kysely } from "kysely";
import { BRAND_DOMAIN, BRAND_ORIGIN } from "@artificio/config";
import {
  accessCookieName,
  clearSessionCookies,
  readCookie,
  refreshCookieName,
  setSessionCookies,
} from "./cookies.js";
import type { Database } from "./db.js";
import type { AccountsEnv } from "./env.js";
import { createGoogleClient, readGoogleProfile } from "./google.js";
import { signAccessToken, signRefreshToken, verifyRefreshToken } from "./tokens.js";
import {
  createRefreshSession,
  replaceRefreshSession,
  revokeRefreshSession,
  rotateRefreshSession,
} from "./refreshSessions.js";
import { destroyAssetResult, isConfigured as isMediaConfigured, uploadBuffer } from "@artificio/media";
import {
  deleteUser,
  findAuthUserById,
  findUserById,
  updateUserAvatar,
  upsertGoogleUser,
} from "./users.js";
import { createAdminSecretsRoutes } from "./adminSecretsRoutes.js";
import { createAdminRoleRoutes } from "./adminRoleRoutes.js";
import { createCommunityCommentRoutes } from "./communityCommentRoutes.js";
import { createCommunityModerationRoutes } from "./communityModerationRoutes.js";
import { createNotificationRoutes } from "./notificationRoutes.js";
import { createNotificationPreferenceRoutes } from "./notificationPreferenceRoutes.js";
import { createNotificationIngestRouter } from "./notificationIngestRoutes.js";
import { createRateLimitStore } from "./communityRateLimit.js";
import { requireServiceCredential } from "./requireServiceCredential.js";

/**
 * Superfície comunitária da spec 090: fora do bucket de autenticação do SSO
 * (requisito 12b). Cobre as rotas por credencial de serviço e as leituras do
 * titular por cookie. Testar por prefixo, e não por lista de rotas, faz rota
 * comunitária nova nascer isolada sem depender de alguém lembrar disto.
 */
function isCommunitySurface(path: string): boolean {
  return path.startsWith("/internal/v1/") || path.startsWith("/api/v1/community/");
}

const avatarMaxBytes = 2 * 1024 * 1024;
const avatarUploadTimeoutMs = 15_000;
/**
 * Prazo da limpeza do avatar na exclusão de conta. Menor que o do upload: aqui o
 * usuário espera por uma exclusão que já foi decidida, e apagar o asset é
 * secundário ao pedido dele.
 *
 * Lido a cada chamada, não no import: como constante de módulo, o valor seria
 * fixado antes de o teste ajustar a env, e o caso do provedor pendurado teria de
 * esperar 5s reais (fake timers não servem — o supertest depende de I/O real).
 */
function avatarDeleteTimeoutMs(): number {
  return Number(process.env.ACCOUNTS_AVATAR_DELETE_TIMEOUT_MS) || 5_000;
}
const acceptedAvatarMimeTypes = new Set(["image/png", "image/jpeg", "image/webp"]);

/**
 * Recebe a foto por **multipart**, não como data URL em JSON — mesmo padrão do
 * `mesas` (`backend/src/routes/upload.ts`), a referência madura do monorepo.
 *
 * A versão anterior aceitava `{ dataUrl }` em JSON, o que obrigava a alargar o
 * limite do `express.json()` só para esta rota: base64 infla o binário em ~33%,
 * e com o padrão de 100 KB toda foto acima de ~75 KB morria com 413 antes de
 * chegar à validação (achado de review, PR #235). Multipart transporta os bytes
 * crus, então o teto é o do próprio arquivo e o `express.json()` global fica
 * intacto.
 */
const avatarUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: avatarMaxBytes, files: 1 },
  fileFilter: (_req, file, cb) => {
    // Filtro por tipo declarado é a primeira barreira; os magic bytes conferem
    // o conteúdo depois, em `decodeAvatarUpload`.
    cb(null, acceptedAvatarMimeTypes.has(file.mimetype));
  },
});

type MulterFile = { buffer: Buffer; mimetype: string; size: number };

/**
 * Traduz a falha do multer em resposta do domínio. Sem isto, arquivo acima do
 * teto sobe como `MulterError` até o handler genérico e vira 500 — o usuário
 * leria "erro interno" para uma foto grande demais, que é erro dele e tem
 * conserto óbvio.
 */
function handleAvatarUpload(req: express.Request, res: express.Response, next: express.NextFunction): void {
  avatarUpload.single("file")(req, res, (error: unknown) => {
    if (error instanceof multer.MulterError) {
      const code = error.code === "LIMIT_FILE_SIZE" ? "avatar_too_large" : "invalid_avatar";
      res.status(400).json({ error: code });
      return;
    }
    if (error) {
      next(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    next();
  });
}

const avatarFolder = "artificio/accounts/avatars";

/**
 * Nome do asset dentro da pasta. `uploadBuffer` recebe `folder` e `publicId`
 * separados, e o Cloudinary os concatena.
 */
function avatarPublicId(userId: string): string {
  return `avatar-${userId}`;
}

/**
 * Caminho COMPLETO do asset — é o que a API de exclusão exige.
 *
 * `destroyAssetResult` com o basename recebe `not found` do Cloudinary, e
 * `not found` é tratado como sucesso (contrato REV-019, para exclusão ser
 * idempotente). Resultado: a exclusão "passaria" e a foto continuaria pública
 * depois de a conta ser apagada — falha silenciosa, sem log de erro (achado de
 * review, PR #235).
 */
function avatarAssetPath(userId: string): string {
  return `${avatarFolder}/${avatarPublicId(userId)}`;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout after ${ms}ms`)), ms);
    timer.unref?.();
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error: unknown) => { clearTimeout(timer); reject(error instanceof Error ? error : new Error(String(error))); },
    );
  });
}

function readSession(req: express.Request): Session | null {
  return (req as { session?: Session }).session ?? null;
}

/**
 * O arquivo chega do navegador e é hostil até prova em contrário. O `mimetype`
 * do multipart é **declarado por quem envia**, então o filtro do multer sozinho
 * não basta: aqui o tipo declarado é confrontado com os **magic bytes** do
 * conteúdo real. Sem isso, um executável renomeado com `Content-Type: image/png`
 * seria enviado ao Cloudinary como imagem.
 */
function decodeAvatarUpload(file: MulterFile | undefined): { buffer: Buffer; mime: string } | null {
  if (!file?.buffer) return null;

  const mime = file.mimetype.toLowerCase();
  const buffer = file.buffer;
  // O multer já corta em `avatarMaxBytes`, mas a checagem fica: ela é o contrato
  // desta função, não um efeito colateral da configuração do middleware.
  if (buffer.byteLength === 0 || buffer.byteLength > avatarMaxBytes) return null;

  const isPng = mime === "image/png"
    && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const isJpeg = mime === "image/jpeg"
    && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  const isWebp = mime === "image/webp"
    && buffer.subarray(0, 4).toString("ascii") === "RIFF"
    && buffer.subarray(8, 12).toString("ascii") === "WEBP";

  return isPng || isJpeg || isWebp ? { buffer, mime } : null;
}

export function isAllowedReturnUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      (url.hostname === BRAND_DOMAIN || url.hostname.endsWith(`.${BRAND_DOMAIN}`))
    );
  } catch {
    return false;
  }
}

export function sanitizeReturnUrl(value: unknown, env: AccountsEnv): string {
  if (typeof value !== "string" || !isAllowedReturnUrl(value)) {
    return env.PUBLIC_URL;
  }

  return value;
}

function readStateReturnUrl(value: unknown, env: AccountsEnv): string {
  if (typeof value !== "string") {
    return env.PUBLIC_URL;
  }

  try {
    const state: unknown = JSON.parse(
      Buffer.from(value, "base64url").toString("utf8"),
    );
    const returnUrl =
      state && typeof state === "object" && "returnUrl" in state
        ? (state as { returnUrl: unknown }).returnUrl
        : null;

    return sanitizeReturnUrl(returnUrl, env);
  } catch {
    return env.PUBLIC_URL;
  }
}

export function createApp(env: AccountsEnv, db: Kysely<Database>): express.Express {
  const app = express();
  app.disable("x-powered-by");
  const googleClient = createGoogleClient(env);

  app.set("trust proxy", env.TRUSTED_PROXY_CIDR);
  // T2.10 (spec 090, requisito 12b): este limiter é do **SSO**, e as rotas
  // comunitárias não consomem a cota dele. Elas têm buckets próprios por ação e
  // identidade em `communityRateLimit.ts`, aplicados por rota.
  //
  // Antes de 2026-08-09 ele cobria a aplicação inteira, `/internal/v1/*`
  // incluído: uma thread ativa gastava o orçamento de `/login`, `/me` e
  // `/refresh` do mesmo usuário — exatamente o que 12b proíbe.
  //
  // O `skip` é por prefixo e não por lista de rotas: rota comunitária nova
  // nasce fora do bucket de autenticação por construção, sem depender de alguém
  // lembrar de acrescentá-la aqui.
  //
  // `/api/v1/community/*` entra no mesmo skip: são as leituras do titular
  // (T4.23/T4.25), que rodam por cookie SSO e não por credencial de serviço.
  // Sem isso, a UI consultando as próprias denúncias gastava o orçamento de
  // `/login`, `/me` e `/refresh` — o mesmo defeito de 12b que o prefixo interno
  // já corrigira, reintroduzido por uma superfície nova (achado de review,
  // PR #258). O risco é maior aqui: vários usuários atrás do mesmo IP somam no
  // contador e derrubariam o SSO uns dos outros.
  app.use(
    rateLimit({
      windowMs: 15 * 60 * 1000,
      max: 200,
      standardHeaders: true,
      legacyHeaders: false,
      skip: (req) => isCommunitySurface(req.path),
    }),
  );

  // Teto pré-autenticação de `/internal/v1/*`.
  //
  // O `skip` acima tira o prefixo do bucket do SSO, mas os buckets comunitários
  // rodam **depois** de `requireServiceCredential` — token ausente, errado ou
  // sem escopo recebe `401`/`403` sem nunca chegar a eles. Sem este limiter, o
  // prefixo ficava sem teto nenhum na tentativa não autenticada, que foi
  // regressão introduzida junto do `skip` (achado de review de Codex P1 e
  // CodeRabbit, PR #251).
  //
  // O custo não é teórico: `resolveServiceCredential` verifica Argon2 **também
  // quando o token não existe** (`serviceCredential.ts:170-172`), de propósito,
  // contra timing attack. Medido nesta máquina: **33,7 ms de CPU por tentativa
  // inválida**. Sem teto, um chamador anônimo gera carga ilimitada e ainda
  // enumera token à vontade.
  //
  // Chaveado por IP porque é a única identidade que existe antes de autenticar —
  // e é a exceção que a decisão 54 permite: o IP fica no contador em memória do
  // `express-rate-limit` pelo TTL da janela, nunca em schema, payload ou
  // auditoria comunitária.
  //
  // Teto alto de propósito: um backend consumidor legítimo faz muitas chamadas
  // do mesmo IP de saída, e este bucket existe contra tentativa não autenticada,
  // não para dimensionar uso normal — quem já autenticou é limitado pelos
  // buckets por ação e identidade de `communityRateLimit.ts`.
  app.use(
    rateLimit({
      windowMs: 15 * 60 * 1000,
      max: 2000,
      // Sem `standardHeaders`: o saldo é justamente o que a decisão 50 manda não
      // revelar, e este limiter responde a quem ainda não se autenticou.
      standardHeaders: false,
      legacyHeaders: false,
      skip: (req) => !req.path.startsWith("/internal/v1/"),
    }),
  );

  app.use(cookieParser());
  app.use(csrfProtection([
    BRAND_ORIGIN,
    `https://links.${BRAND_DOMAIN}`,
    `https://mesas.${BRAND_DOMAIN}`,
    `https://glossario.${BRAND_DOMAIN}`,
    `https://accounts.${BRAND_DOMAIN}`,
  ]));
  // `express.json()` com o limite padrão: a foto de perfil vai por multipart
  // (multer), não em JSON, então nenhuma rota daqui precisa de corpo grande.
  app.use(express.json());
  app.use(
    cors({
      credentials: true,
      origin: /^https:\/\/(?:[^.]+\.)?artificiorpg\.com$/,
    }),
  );

  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  app.get("/api/auth/google", (req, res) => {
    const returnUrl = sanitizeReturnUrl(req.query.return, env);
    const state = Buffer.from(JSON.stringify({ returnUrl })).toString("base64url");
    const url = googleClient.generateAuthUrl({
      access_type: "offline",
      prompt: "select_account",
      scope: ["openid", "email", "profile"],
      state,
    });

    res.redirect(url);
  });

  app.get("/api/auth/google/callback", async (req, res, next) => {
    try {
      if (typeof req.query.code !== "string") {
        res.status(400).json({ error: "missing_code" });
        return;
      }

      const { tokens } = await googleClient.getToken(req.query.code);
      if (!tokens.id_token) {
        res.status(401).json({ error: "missing_id_token" });
        return;
      }

      const profile = await readGoogleProfile(
        googleClient,
        tokens.id_token,
        env.GOOGLE_CLIENT_ID,
      );
      const user = await upsertGoogleUser(db, profile, env.ACCOUNTS_BOOTSTRAP_ADMIN_EMAIL);
      const session = await createRefreshSession(db, user.id);
      setSessionCookies(
        res,
        env,
        signAccessToken(user, env),
        signRefreshToken(user, env, session.jti),
      );

      const returnUrl = readStateReturnUrl(req.query.state, env);

      res.redirect(returnUrl);
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/auth/me", requireAuth, (req, res) => {
    res.json({ user: (req as { session?: Session }).session?.user });
  });

  app.patch("/api/account/avatar", requireAuth, handleAvatarUpload, async (req, res, next) => {
    try {
      const session = readSession(req);
      if (!session) {
        res.status(401).json({ error: "unauthorized" });
        return;
      }

      const decoded = decodeAvatarUpload((req as { file?: MulterFile }).file);
      if (!decoded) {
        res.status(400).json({ error: "invalid_avatar" });
        return;
      }

      // Sem credencial de mídia configurada o upload falharia dentro do
      // Cloudinary com erro opaco. 503 diz o que é: indisponibilidade de
      // infraestrutura, não payload inválido do usuário.
      if (!isMediaConfigured()) {
        res.status(503).json({ error: "media_storage_unavailable" });
        return;
      }

      // Falha do provedor (rede, quota, timeout) não pode escapar como 500
      // genérico nem pendurar a requisição: o Cloudinary é dependência externa e
      // o cliente precisa distinguir "sua imagem é inválida" (400) de "o upload
      // não foi" (502). O timeout existe porque `uploadBuffer` não tem um
      // próprio — sem ele, um provedor lento segura a conexão indefinidamente.
      let stored: Awaited<ReturnType<typeof uploadBuffer>>;
      try {
        stored = await withTimeout(
          uploadBuffer(decoded.buffer, {
            folder: avatarFolder,
            publicId: avatarPublicId(session.user.id),
            overwrite: true,
            // Sem `uploadPreset`: o upload já é assinado por `api_key`/
            // `api_secret` (`configure()` em `@artificio/media`), que é o modo
            // signed do Cloudinary. É o que o `mesas` faz — a referência madura
            // do monorepo, cujo upload de avatar em `routes/upload.ts` também
            // não usa preset. Preset é opcional e serve para transformação/pasta
            // padrão do lado do provedor, não para assinar.
          }),
          avatarUploadTimeoutMs,
        );
      } catch (uploadError) {
        console.error("[accounts] falha ao subir avatar", String(uploadError));
        res.status(502).json({ error: "avatar_upload_failed" });
        return;
      }
      const user = await updateUserAvatar(db, session.user.id, stored.url);
      // Cookies reemitidos porque o avatar viaja dentro do token de sessão: sem
      // isto a foto nova só apareceria no próximo login, e o usuário veria a
      // antiga logo após trocá-la. O refresh anterior é revogado: o par novo
      // substitui o antigo, e um cookie copiado não sobrevive à troca.
      // Sem sessão de refresh ativa (logout, expirada, ausente) não há substituto:
      // a resposta sai sem cookies, senão o avatar reabriria a sessão encerrada.
      const previous = verifyRefreshToken(readCookie(req, refreshCookieName) ?? "", env);
      const replacement = await replaceRefreshSession(
        db,
        previous && previous.user.id === user.id ? previous.jti : null,
        user.id,
      );
      if (replacement) {
        setSessionCookies(
          res,
          env,
          signAccessToken(user, env),
          signRefreshToken(user, env, replacement.jti),
        );
      }
      res.json({ user });
    } catch (error) {
      next(error);
    }
  });

  app.delete("/api/account", requireAuth, async (req, res, next) => {
    try {
      const session = readSession(req);
      if (!session) {
        res.status(401).json({ error: "unauthorized" });
        return;
      }

      // Exclusão é irreversível e encerra o acesso a TODOS os projetos (o
      // `accounts.` é a origem da identidade). Digitar o próprio e-mail é a
      // confirmação deliberada exigida antes de apagar.
      const confirm = (req.body as { confirm?: unknown } | null)?.confirm;
      if (confirm !== session.user.email) {
        res.status(400).json({ error: "confirmation_required" });
        return;
      }

      // Apagar a linha não apaga a imagem: o avatar personalizado fica público
      // no Cloudinary sob `artificio/accounts/avatars/avatar-<id>` mesmo depois
      // de a conta deixar de existir — foto de rosto de quem pediu exclusão
      // seguiria acessível por URL (achado de review, PR #235).
      //
      // Roda ANTES do delete no banco, e a falha não aborta a exclusão: o
      // direito de excluir a conta não pode depender de o Cloudinary responder.
      // O `public_id` fica no log para retry manual, que é o mesmo contrato do
      // REV-019 em `destroyAssetResult`.
      //
      // Com prazo: `destroyAssetResult` não tem timeout próprio, então um
      // provedor lento penduraria este `await` e o usuário não conseguiria
      // excluir a conta JUSTAMENTE durante uma falha do Cloudinary — o pedido de
      // exclusão é um direito do titular e não pode ficar refém de terceiro
      // (achado de review, PR #235). Estourado o prazo, segue-se a exclusão e o
      // asset fica registrado no log como órfão.
      //
      // Caminho COMPLETO (com a pasta): o basename devolveria `not found`, que
      // `destroyAssetResult` conta como sucesso — a foto ficaria pública.
      const publicId = avatarAssetPath(session.user.id);
      if (isMediaConfigured()) {
        const removed = await withTimeout(destroyAssetResult(publicId), avatarDeleteTimeoutMs())
          .catch((error: unknown) => {
            console.error("[accounts] falha ao remover avatar", publicId, String(error));
            return false;
          });
        if (!removed) {
          console.error("[accounts] avatar orfao no Cloudinary apos exclusao de conta", publicId);
        }
      }

      await deleteUser(db, session.user.id);
      clearSessionCookies(res, env);
      res.status(204).send();
    } catch (error) {
      next(error);
    }
  });

  // Logout revoga o refresh atual no servidor. Cookie ausente ou ilegível não
  // falha: não há o que revogar, e os cookies são limpos mesmo assim. Falha do
  // banco é erro de verdade (500, cookies mantidos para o cliente tentar de novo),
  // porque nesse caso o refresh continuaria válido.
  app.post("/api/auth/logout", async (req, res, next) => {
    try {
      const current = verifyRefreshToken(readCookie(req, refreshCookieName) ?? "", env);
      if (current) await revokeRefreshSession(db, current.user.id, current.jti);
    } catch (error) {
      next(error);
      return;
    }
    clearSessionCookies(res, env);
    res.status(204).send();
  });

  app.get("/api/auth/refresh", async (req, res, next) => {
    const verified = verifyRefreshToken(readCookie(req, refreshCookieName) ?? "", env);

    if (!verified) {
      clearSessionCookies(res, env);
      res.status(401).json({ error: "unauthorized" });
      return;
    }

    try {
      // Rotação numa transação só (refreshSessions.ts): claim do jti, leitura do
      // usuário e criação do substituto. Spec 090 T1.2: papel e perfil vêm do banco.
      const outcome = await rotateRefreshSession(db, {
        jti: verified.jti,
        userId: verified.user.id,
        loadUser: (conn, userId) => findAuthUserById(conn, userId),
      });

      if (outcome.kind === "rotated") {
        setSessionCookies(
          res,
          env,
          signAccessToken(outcome.user, env),
          signRefreshToken(outcome.user, env, outcome.jti),
        );
        res.json({ user: outcome.user });
        return;
      }
      if (outcome.kind === "benign") {
        // Corrida benigna (mesmo refresh apresentado em paralelo logo após a rotação):
        // responde a sessão, sem emitir cookies nem limpar os existentes. O par vencedor
        // é o que o navegador guarda; limpar aqui apagaria o cookie recém-emitido.
        res.json({ user: outcome.user });
        return;
      }
      // reuse (já revogado fora da janela), invalid, no_user: sessão não vale.
      clearSessionCookies(res, env);
      res.status(401).json({ error: "unauthorized" });
    } catch (error) {
      next(error);
    }
  });

  // WS3: admin secrets (DeepSeek key, etc.) — admin-gated + X-Service-Token
  app.use(createAdminSecretsRoutes(db, env as unknown as Record<string, string | undefined>));
  app.use(createAdminRoleRoutes(db));

  // T2.3 (spec 090) — leitura em árvore do namespace comunitário.
  // `/internal/v1/*` é superfície backend-to-backend: o navegador nunca chega
  // aqui, a fachada de cada app é que fala com o usuário
  // (`contrato-http-v1.md` §1). A chave do cursor é dedicada por 8d-i, mesmo
  // precedente de `ACCOUNTS_SECRETS_KEY` (REV-023).
  // Store único para os dois roteadores comunitários (T2.10 + T2.17-T2.26): o
  // orçamento é por identidade e bucket, e criar um contador por roteador daria
  // ao mesmo usuário duas cotas de leitura — uma na árvore de comentários, outra
  // na fila de moderação.
  const communityRateLimitStore = createRateLimitStore();

  app.use(
    createCommunityCommentRoutes(
      db,
      env.ACCOUNTS_COMMENT_CURSOR_KEY,
      communityRateLimitStore,
    ),
  );

  // T2.17-T2.26 — denúncia, caso, recurso e sanção (`contrato-http-v1.md` §5,
  // §9, §10, §11). Roteador separado porque toda rota de moderação passa por
  // `requireModeratorRole`, e aplicá-lo sobre o roteador inteiro evita o
  // esquecimento rota a rota que abriria a fila para qualquer usuário
  // autenticado de um módulo com `moderation.write`.
  app.use(createCommunityModerationRoutes(db, communityRateLimitStore));

  // T3.6 (spec 090) — notificações (`contrato-http-v1.md` §12).
  // Rotas de sessão (/api/v1/*), não de credencial de serviço.
  // Ownership sempre extraído da sessão, nunca de parâmetro.
  // Realm derivado do ambiente: `accounts.` é PROD-only (D042).
  app.use(createNotificationRoutes(db, "prod"));

  // T3.11b (spec 090) — preferências de notificação (/api/v1/*).
  // Rotas de sessão, ownership extraído da sessão.
  app.use(createNotificationPreferenceRoutes(db));

  // T3.13 (spec 090) — ingestão de evento vindo de outro módulo
  // (`POST /internal/v1/notifications/events`). É o que faz `downloads` e
  // `mesas` deixarem de gravar em tabela própria e virarem produtores do par
  // consolidado (requisito 13a-i). Credencial de serviço com escopo
  // `notification.write`, nunca sessão — quem chama é backend, não navegador.
  // Compartilha o store dos demais roteadores comunitários pelo mesmo motivo
  // registrado acima: orçamento é por identidade e bucket, não por roteador.
  app.use(createNotificationIngestRouter(db, communityRateLimitStore));

  // Spec 083 (downloads: rejeicao com e-mail) — rota interna server-to-server,
  // resolve email/nome do autor por user_id. So X-Service-Token, sem fallback
  // de sessao admin (nunca chamada por humano, so por outro backend).
  //
  // T2.2a (spec 090): exige credencial registrada com escopo `users.read`.
  // Antes bastava o `SERVICE_SECRET` global, o mesmo valor que tambem abria
  // `/admin/secrets/:name` — quem podia resolver e-mail lia chave de API
  // decifrada. O fallback legado saiu em 2026-08-07 (T2.2a-op, passo 6), depois
  // de confirmado o corte: quatro credenciais com uso registrado e nenhum
  // acionamento do caminho antigo.
  app.get(
    "/internal/users/:id",
    requireServiceCredential(db, { scope: "users.read" }),
    (req, res, next) => {
      findUserById(db, req.params.id)
        .then((user) => {
          if (!user) {
            res.status(404).json({ error: "user_not_found" });
            return;
          }
          res.json({ id: user.id, email: user.email, display_name: user.name });
        })
        .catch(next);
    },
  );

  const currentDir = dirname(fileURLToPath(import.meta.url));
  const clientDir = join(currentDir, "client");
  if (existsSync(clientDir)) {
    app.use(express.static(clientDir));
    // Trailing slash aceito: "/conta/notificacoes/" servia 404 antes do SPA
    // normalizar o path no client (achado CodeRabbit, PR #255).
    app.get(
      ["/", "/login", "/conta", "/conta/", "/conta/notificacoes", "/conta/notificacoes/", "/admin/papeis", "/admin/papeis/"],
      (_req, res) => {
        res.sendFile(join(clientDir, "index.html"));
      },
    );
  }

  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const message = error instanceof Error ? error.message : "internal_error";
    res.status(500).json({ error: message });
  });

  return app;
}

export { accessCookieName };
