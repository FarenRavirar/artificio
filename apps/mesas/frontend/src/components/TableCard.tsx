import { cropToObjectPosition } from '@artificio/media/image-kinds';
import { Link } from 'react-router';
import { useCallback, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Globe, MapPin, Clock } from 'lucide-react';
import type { TableCard } from '../types/tables';
import { getSlotsVisualState } from '../utils/slots';
import { SystemBadge } from './SystemBadge';
import { CertificationBadges } from './CertificationBadges';
import { tableImageAttrs, uploadImageAttrs } from '../utils/tableImage';
import { isUsableImageSrc } from '../utils/imageSource';
import { ageRatingLabel, isRestrictedAgeRating } from '../utils/ageRating';
import { GmReviewSummary } from '@artificio/ui';

/**
 * Espaço que a capa ocupa no grid do catálogo, medido em `CatalogoPage.tsx`:
 * `minmax(min(270px,100%), 1fr)` dentro de um container de 1200px (conteúdo de
 * 1152px após o padding), que dá 4 colunas de ~273px. Sem teto no card, a
 * largura máxima de uma coluna é a dessa conta: 280px no breakpoint de 1200px.
 * Abaixo disso, o `sizes` usa a fração da viewport com folga, para não sair borrada.
 */
const CARD_COVER_SIZES = '(min-width: 1200px) 280px, (min-width: 1024px) 33vw, (min-width: 768px) 50vw, 100vw';

const modalityLabels: Record<string, string> = {
  online: 'Online',
  presencial: 'Presencial',
  hibrida: 'Híbrida',
};

/** Mesma estrutura e altura do card real, para a grade não pular quando os dados chegam. */
export function TableCardSkeleton() {
  return (
    <div
      aria-hidden="true"
      className="flex h-full w-full min-w-0 flex-col overflow-hidden rounded-[var(--radius-lg)] border border-white/10 bg-[#1B2A4A] shadow-lg"
    >
      <div className="aspect-[16/9] w-full bg-gradient-to-br from-[#2A3F6D] to-[#1B2A4A] animate-pulse" />
      <div className="flex flex-1 flex-col p-4">
        <div className="mb-3 flex min-h-[34px] items-center gap-2">
          <div className="h-6 w-24 rounded bg-white/10 animate-pulse" />
          <div className="h-6 w-16 rounded bg-white/10 animate-pulse" />
        </div>
        <div className="mb-4 min-h-[3.25rem] space-y-2">
          <div className="h-5 w-3/4 rounded bg-white/10 animate-pulse" />
          <div className="h-5 w-1/2 rounded bg-white/10 animate-pulse" />
        </div>
        <div className="mt-auto space-y-3">
          <div className="h-6 w-40 rounded bg-white/10 animate-pulse" />
          <div className="h-4 w-28 rounded bg-white/10 animate-pulse" />
          <div className="flex items-end justify-between gap-3">
            <div className="h-4 w-28 rounded bg-white/10 animate-pulse" />
            <div className="h-5 w-20 rounded bg-white/10 animate-pulse" />
          </div>
        </div>
      </div>
    </div>
  );
}

function handleVttLogoError(event: React.SyntheticEvent<HTMLImageElement>) {
  event.currentTarget.parentElement?.classList.add('hidden');
}

// Extraído pra achatar nesting (achado Sonar: >4 níveis no JSX principal
// por causa do ternário link-vs-span dentro do condicional de plataforma).
function VttPlatformBadge({ table }: { table: TableCard }) {
  const showBadge = (table.modality === 'online' || table.modality === 'hibrida') && table.vtt_platform?.logo_filename;
  if (!showBadge || !table.vtt_platform) return null;

  // `lazy` não é só economia de banda: o React 19 injeta um
  // `<link rel="preload" as="image">` no `<head>` para cada `<img>` EAGER que o SSR
  // renderiza (facebook/react#34217). Medido em produção em 2026-09-21, isso punha
  // 13 preloads de imagem na posição 134 do HTML, contra a posição 5684 do primeiro
  // `stylesheet` — os logos disputavam banda com o CSS que libera o primeiro paint,
  // e o LCP da página é o `<h1>`, não imagem nenhuma. Selo de 20px abaixo da dobra
  // não merece essa prioridade.
  const logo = (
    <img
      src={`/vtt-logos/${table.vtt_platform.logo_filename}`}
      alt={table.vtt_platform.name}
      className="h-5 w-auto object-contain"
      loading="lazy"
      decoding="async"
      onError={handleVttLogoError}
    />
  );

  // Alvo de 44px (`h-11 min-w-11`) no celular, que é o mínimo de toque (spec 108 §3).
  const badgeClass = 'pointer-events-auto absolute bottom-3 right-3 z-10 h-11 min-w-11 px-2 rounded-[var(--radius-lg)] bg-black/55 border border-white/20 backdrop-blur-sm inline-flex items-center justify-center';

  if (table.vtt_platform.website_url) {
    return (
      // PR #282 · chatgpt-codex-connector P2: o conteúdo do card bloqueia pointer events para
      // deixar o link overlay clicável; o link VTT precisa reativá-los para não abrir a mesa.
      <a
        href={table.vtt_platform.website_url}
        target="_blank"
        rel="noopener noreferrer"
        className={`${badgeClass} hover:bg-black/70 hover:border-white/40 transition-colors`}
        title={`${table.vtt_platform.name} - Abrir site oficial`}
        onClick={(e) => e.stopPropagation()}
      >
        {logo}
      </a>
    );
  }

  return (
    <span className={badgeClass} title={table.vtt_platform.name}>
      {logo}
    </span>
  );
}

// Bloco de mestre + rating (achado Sonar: reduz complexidade da função principal)
function TableCardMasterRow({ table }: { table: TableCard }) {
  if (!table.gm_display_name) return null;

  return (
    <div className="flex min-w-0 items-center gap-2">
      {isUsableImageSrc(table.gm_avatar_url) ? (
        <img
          {...uploadImageAttrs(table.gm_avatar_url, '24px')}
          alt={table.gm_display_name}
          className="w-6 h-6 rounded-[var(--radius-pill)] border border-white/20"
        />
      ) : (
        <div className="w-6 h-6 rounded-[var(--radius-pill)] bg-white/10 flex items-center justify-center text-[length:var(--text-label)]">
          👤
        </div>
      )}
      {table.gm_slug ? (
        <Link
          to={`/mestre/${table.gm_slug}`}
          onClick={(e) => e.stopPropagation()}
          className="relative z-10 pointer-events-auto inline-flex min-h-11 md:min-h-6 min-w-0 items-center truncate text-[length:var(--text-support)] font-[var(--weight-medium)] text-white/70 transition-colors hover:text-white hover:underline"
        >
          {table.gm_display_name}
        </Link>
      ) : (
        <span className="min-w-0 truncate text-[length:var(--text-support)] font-[var(--weight-medium)] text-white/70">
          {table.gm_display_name}
        </span>
      )}
      {/* T3.7 (spec 081): rating resumido do GM no card, depende de T8 (review) */}
      {typeof table.gm_reviews_count === 'number' && table.gm_reviews_count > 0 && (
        <GmReviewSummary
          avgRating={table.gm_avg_rating ?? null}
          reviewsCount={table.gm_reviews_count}
          className="shrink-0 ml-auto"
        />
      )}
    </div>
  );
}

// Preço no padrão brasileiro (spec 108 §3): "R$ 12,50/sessão"; inteiro sai sem centavos.
function formatPriceBR(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2).replace('.', ',');
}

// price_value não numérico (ex.: texto) vira null: sem preço, em vez de "R$ NaN".
function parsePriceValue(raw: unknown): number | null {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
  return Number.isFinite(n) ? n : null;
}

// Preço em destaque (T3.3) — extraído pra reduzir complexidade da função principal
function TableCardPrice({ table }: { table: TableCard }) {
  if (table.price_type === 'gratuita') {
    return <span className="shrink-0 text-[length:var(--text-section)] font-[var(--weight-strong)] text-green-400">Gratuito</span>;
  }
  const price = parsePriceValue(table.price_value);
  if (price) {
    return (
      <span className="shrink-0 whitespace-nowrap text-[length:var(--text-section)] font-[var(--weight-strong)] text-yellow-400">
        R$ {formatPriceBR(price)}<span className="text-[length:var(--text-label)] font-[var(--weight-strong)] text-white/70">/sessão</span>
      </span>
    );
  }
  return null;
}

// Vagas em texto (spec 108 §3): "3 de 5 vagas", "Última vaga", "Lotada". Única fonte: getSlotsVisualState.
// Texto fixo branco (o card é sempre escuro, `bg-[#1B2A4A]`); `text-[var(--fg)]` virava escuro no claro.
// "Última vaga" usa o token de alerta por tema (`--state-danger-fg`), não o laranja da marca.
// `--danger-soft` (#F87171) fixo dava 2,77:1 sobre o card branco do claro (§6.5, medido 2026-12-24).
function vagasVisual(table: TableCard): { label: string; className: string } {
  const { isFull, open, total } = getSlotsVisualState(table);
  if (isFull) return { label: 'Lotada', className: 'text-white' };
  if (open === 1) return { label: 'Última vaga', className: 'text-[var(--state-danger-fg)]' };
  return { label: `${open} de ${total} vagas`, className: 'text-white' };
}

const dayAbbrev: Record<string, string> = {
  segunda: 'Seg',
  terça: 'Ter',
  terca: 'Ter',
  quarta: 'Qua',
  quinta: 'Qui',
  sexta: 'Sex',
  sábado: 'Sáb',
  sabado: 'Sáb',
  domingo: 'Dom',
};

// Dia/horário do primeiro schedule configurado (T3.4, spec 081) — extraído
// pra reduzir complexidade da função principal.
function TableCardSchedule({ table }: { table: TableCard }) {
  const schedule = table.next_schedule;

  // T4.0u (spec 096): "Horário Personalizado" (R20) — o editor grava
  // schedule_day_status='to_define'; o card decide pelo status da TABELA, não pelo
  // dia da linha (day_of_week/start_time são NOT NULL e carregam placeholder). A
  // nota do mestre não aparece no card (spec 108 §2: horário só o horário).
  if (schedule?.schedule_day_status === 'to_define') {
    return (
      <span className="flex shrink-0 items-center gap-1 text-[length:var(--text-label)] font-[var(--weight-strong)] text-white/70">
        <Clock className="h-3 w-3 shrink-0" />
        Horário Personalizado
      </span>
    );
  }

  // B2 (revisão adversarial Fase 4): a lista de mesas não tem normalizador —
  // `day_of_week`/`start_time` vêm de payload desconhecido; sem o guard de tipo,
  // `.toLowerCase()`/`.slice()` quebravam o card inteiro com null ou não-string.
  if (!schedule || typeof schedule.day_of_week !== 'string' || typeof schedule.start_time !== 'string') {
    return (
      <span className="shrink-0 text-[length:var(--text-label)] font-[var(--weight-strong)] text-white/70">
        Horário a combinar
      </span>
    );
  }

  const dia = schedule.day_of_week.toLowerCase();
  const dayLabel = dayAbbrev[dia] ?? dia.slice(0, 3);
  const time = schedule.start_time.slice(0, 5);

  return (
    <span className="flex shrink-0 items-center gap-1 text-[length:var(--text-label)] font-[var(--weight-strong)] text-white/70">
      <Clock className="h-3 w-3" />
      {dayLabel} · {time}
    </span>
  );
}

// Prefetch no hover (debounce) + tracking de clique
function useTableCardTracking(slug: string) {
  const queryClient = useQueryClient();

  const handleMouseEnter = useCallback(() => {
    const timer = setTimeout(() => {
      queryClient.prefetchQuery({
        queryKey: ['table', slug],
        queryFn: () =>
          fetch(`/api/v1/tables/${slug}`).then((res) => res.json()),
        staleTime: 5 * 60 * 1000,
      });
    }, 300);

    return () => clearTimeout(timer);
  }, [queryClient, slug]);

  const handleClick = useCallback(() => {
    fetch(`/api/v1/tables/${slug}/click`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ variant: 'refactored_v4' }),
      keepalive: true,
    }).catch(() => {});
  }, [slug]);

  return { handleMouseEnter, handleClick };
}

/**
 * `priority` é do CHAMADOR, e o default é `false`.
 *
 * O card é renderizado em grade (`CatalogoPage.tsx`, `MestreTablesGrid.tsx`) e
 * só quem monta a grade sabe qual card cai acima da dobra — o componente não
 * tem como descobrir a própria posição. Sem isto, o padrão `priority=false`
 * punha `loading="lazy"` também no PRIMEIRO card do catálogo, que é o candidato
 * a LCP da rota: o navegador adiava a descoberta da imagem justamente na
 * métrica que ela domina (achado de review, PR #328).
 *
 * Prioridade em todos seria o mesmo defeito ao contrário — com tudo `high` o
 * navegador perde o critério para ordenar a fila.
 */
export function TableCardComponent({
  table,
  priority = false,
  coverSizes = CARD_COVER_SIZES,
}: {
  readonly table: TableCard;
  readonly priority?: boolean;
  /** `sizes` da capa: cada grade declara a largura da sua coluna (ver `MestreTablesGrid`). */
  readonly coverSizes?: string;
}) {
  const { isFull } = getSlotsVisualState(table);
  const { handleMouseEnter, handleClick } = useTableCardTracking(table.slug);
  // Capa que falhou ao carregar vira o fundo com o nome do sistema. Guardar a URL
  // que falhou (e não um booleano) faz a falha valer só para aquela capa: se o
  // `cover_url` mudar, o card volta a tentar a imagem nova.
  const [failedCoverUrl, setFailedCoverUrl] = useState<string | null>(null);
  const coverUrl = isUsableImageSrc(table.cover_url) && table.cover_url !== failedCoverUrl ? table.cover_url : null;

  // O link do título é o único elemento acessível do card; o nome acessível
  // acompanha o estado visível (WCAG 2.5.3, Label in Name).
  const cardLinkLabel = `${isFull ? 'Mesa lotada' : 'Ver mesa'}: ${table.title}`;

  return (
    <article
      className="group relative flex h-full w-full min-w-0 flex-col overflow-hidden rounded-[var(--radius-lg)] border border-white/10 bg-[#1B2A4A] shadow-lg transition-all duration-300 hover:-translate-y-1 hover:border-white/30 hover:shadow-xl"
      id={`table-card-${table.slug}`}
    >
      {/* BLOCO 1: CAPA (selos no topo, faixa etária embaixo à esquerda, VTT embaixo à direita) */}
      <div className="aspect-[16/9] w-full relative overflow-hidden">
        {coverUrl ? (
          /* O card recorta em 16/9: sem `object-position` cortaria pelo centro e
             ignoraria o enquadramento que o mestre escolheu. */
          <img
            {...tableImageAttrs(coverUrl, { sizes: coverSizes, priority })}
            alt={table.title}
            className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105"
            style={{
              objectPosition: cropToObjectPosition(
                table.cover_crop_data,
                table.cover_width,
                table.cover_height,
              ),
            }}
            onError={() => setFailedCoverUrl(coverUrl)}
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-[#2A3F6D] to-[#1B2A4A] px-6 text-center">
            <span className="line-clamp-2 text-[length:var(--text-section)] font-[var(--weight-strong)] text-white/60">
              {table.system_name ?? 'Mesa de RPG'}
            </span>
          </div>
        )}

        {/* Selos: Covil/DDAL, Paga, Lotada (spec 108 §2) */}
        <div className="absolute left-3 right-3 top-3 flex flex-wrap gap-2">
          <CertificationBadges is_covil={table.is_covil} is_ddal={table.is_ddal} />
          {table.price_type === 'paga' && (
            <span className="rounded-[var(--radius-md)] bg-yellow-500 px-2 py-1 text-[length:var(--text-label)] font-[var(--weight-strong)] tracking-wide text-black">
              💰 Paga
            </span>
          )}
          {isFull && (
            <span className="px-2 py-1 rounded-[var(--radius-md)] text-[length:var(--text-label)] font-[var(--weight-strong)] tracking-wide text-[var(--artificio-light-surface)] bg-red-600 backdrop-blur-sm">
              Lotada
            </span>
          )}
        </div>

        {/* R24/A27 (spec 096): faixa etária visível no card do catálogo. 'livre' aparece como
            marcador discreto (sem o 🔞 de restrição — decisão do mantenedor 2026-08-24); null/valor
            fora do enum ficam em silêncio. `!text-white` porque o fundo é `bg-black/55` fixo. */}
        {ageRatingLabel(table.age_rating) !== null && (
          <span className="absolute bottom-3 left-3 rounded-[var(--radius-md)] bg-black/55 px-2 py-1 text-[length:var(--text-label)] font-[var(--weight-strong)] tracking-wide !text-white backdrop-blur-sm">
            {isRestrictedAgeRating(table.age_rating)
              ? `🔞 ${table.age_rating}`
              : ageRatingLabel(table.age_rating)}
          </span>
        )}

        <VttPlatformBadge table={table} />
      </div>

      {/* BLOCO 2: SISTEMA, MODALIDADE E TÍTULO (o título é o link do card: link esticado) */}
      <div className="flex flex-1 flex-col p-4">
        <div className="mb-3 flex min-h-[34px] min-w-0 flex-wrap items-center gap-2">
          {table.system_name && (
            <span className="relative z-10 pointer-events-auto flex min-w-0 max-w-full">
              {/* Alvo de toque de 44px no celular (spec 108 §3); acima do link do card. */}
              <SystemBadge
                name={table.system_name}
                logoFilename={table.system_logo_filename}
                websiteUrl={table.system_website_url}
                className="min-h-11 md:min-h-6"
              />
            </span>
          )}
          <span className="shrink-0 whitespace-nowrap flex items-center gap-1 px-2 py-1 bg-[#13213f] rounded-[var(--radius-md)] text-[length:var(--text-label)] font-[var(--weight-strong)] text-white/80 border border-white/10">
            {table.modality === 'online' ? <Globe className="w-3 h-3" /> : <MapPin className="w-3 h-3" />}
            {modalityLabels[table.modality] ?? table.modality}
          </span>
        </div>

        {/* Link esticado: `after:` cobre o card inteiro (o `article` é `relative`). */}
        <h3 className="mb-4 min-h-[3.25rem] shrink-0 text-[length:var(--text-title)] font-[var(--weight-strong)] leading-tight text-white line-clamp-2">
          <Link
            to={`/mesas/${table.slug}`}
            onClick={handleClick}
            onMouseEnter={handleMouseEnter}
            aria-label={cardLinkLabel}
            className="outline-none after:absolute after:inset-0 after:rounded-[var(--radius-lg)] after:content-[''] [&:focus-visible]:after:outline-[3px] [&:focus-visible]:after:outline-offset-[-3px] [&:focus-visible]:after:outline-[var(--artificio-focus)]"
          >
            {table.title}
          </Link>
        </h3>

        {/* BLOCO 3: METADATA (Mestre, horário, vagas e preço) */}
        <div className="mt-auto min-w-0 space-y-3">
          <TableCardMasterRow table={table} />
          <TableCardSchedule table={table} />

          <div className="flex min-w-0 flex-wrap items-end justify-between gap-x-3 gap-y-2">
            <span className={`text-[length:var(--text-label)] font-[var(--weight-strong)] ${vagasVisual(table).className}`}>
              {vagasVisual(table).label}
            </span>
            <TableCardPrice table={table} />
          </div>
        </div>
      </div>
    </article>
  );
}
