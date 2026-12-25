import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLoaderData, useNavigate, useSearchParams } from 'react-router';
import type { CatalogoLoaderData } from '../routes/catalogo';
import { Megaphone } from 'lucide-react';
import { TableCardComponent, TableCardSkeleton } from '../components/TableCard';
import { FilterDrawer } from '../components/FilterDrawer';
import { CatalogFiltersBar } from '../components/CatalogFiltersBar';
import { CatalogAdvancedFilters } from '../components/CatalogAdvancedFilters';
import { ResultsHeader } from '../components/ResultsHeader';
import { D20Glyph } from '../components/D20Glyph';
import type { CatalogSeal, TableCard } from '../types/tables';
import { useInfiniteCatalogTables } from '../hooks/useInfiniteCatalogTables';
import { useCatalogFilters } from '../hooks/useCatalogFilters';
import { useStyleFacets } from '../hooks/useStyleFacets';
import { useScheduleFacets } from '../hooks/useScheduleFacets';
import { useSystemsCatalog } from '../hooks/useSystemsCatalog';
import { trackFilterSistema } from '@artificio/analytics';
import { useAuth } from '../contexts/useAuth';
import { startSsoLogin } from '../utils/auth';
import type {
  CatalogFilters,
  ExperienceLevelOption,
  ModalityOption,
  PriceTypeOption,
  StyleOption,
} from '../services/catalogService';
import {
  PRICE_TYPE_OPTIONS,
  PUBLIC_MODALITY_OPTIONS,
  SORT_VALUES,
  activeCatalogFiltersCount,
  pickOptional,
  type DaypartOption,
  type TableTypeOption,
  type WeekdayOption,
} from '../utils/catalogFilterOptions';

function pickOption<T extends string>(value: string, validOptions: readonly T[], fallback: T): T {
  return validOptions.includes(value as T) ? (value as T) : fallback;
}

const updateFilter = <K extends keyof CatalogFilters>(
  setFilters: (updater: (prev: CatalogFilters) => CatalogFilters) => void,
  key: K,
  value: CatalogFilters[K]
) => {
  // Achado Codex: qualquer mutação de filtro (exceto page em si) precisa
  // resetar page=1 — com scroll infinito acumulando resultados client-side,
  // trocar filtro sem resetar busca a página N do filtro antigo com o filtro novo.
  setFilters((prev) => ({ ...prev, [key]: value, ...(key === 'page' ? {} : { page: 1 }) }));
};

// Modalidade e preço entram no draft porque, no celular, moram no drawer (spec 108 §2).
type AdvancedFiltersDraft = Pick<
  CatalogFilters,
  'modality' | 'priceType' | 'experience' | 'type' | 'seal' | 'styles' | 'weekdays' | 'dayparts'
>;

/** Estado vazio do draft — uma definição só, usada no "Limpar" e na comparação. */
const EMPTY_ADVANCED_DRAFT: AdvancedFiltersDraft = {
  modality: '',
  priceType: '',
  experience: '',
  type: '',
  seal: '',
  styles: [],
  weekdays: [],
  dayparts: [],
};

function advancedFiltersFrom(filters: CatalogFilters): AdvancedFiltersDraft {
  return {
    modality: filters.modality,
    priceType: filters.priceType,
    experience: filters.experience,
    type: filters.type,
    seal: filters.seal,
    styles: [...filters.styles],
    weekdays: [...filters.weekdays],
    dayparts: [...filters.dayparts],
  };
}

type CatalogEmptyStateProps = Readonly<{
  activeFiltersCount: number;
  onClearFilters: () => void;
}>;

const CatalogEmptyState = ({ activeFiltersCount, onClearFilters }: CatalogEmptyStateProps) => (
  <div className="rounded-2xl border border-[var(--line)] bg-[var(--surface-subtle)] px-4 py-16 text-center sm:py-20">
    <D20Glyph className="mx-auto mb-5 h-16 w-16 text-[var(--fg-muted)]/40" />
    <p className="text-xl font-bold text-[var(--fg)] mb-2">Nenhuma mesa encontrada com esses filtros</p>
    <p className="text-sm text-[var(--fg-muted)] mb-6">Ajuste sistema, modalidade ou estilo, ou limpe os filtros para ver todo o catálogo</p>
    {activeFiltersCount > 0 && (
      <button
        type="button"
        onClick={onClearFilters}
        className="text-[var(--fg)] border border-[var(--line)] bg-[var(--surface-subtle)] hover:bg-[var(--surface-strong)] px-6 py-3 rounded-lg font-semibold transition-colors"
      >
        Limpar todos os filtros
      </button>
    )}
  </div>
);

const renderTableCards = (isLoading: boolean, tables: TableCard[]): ReactNode => {
  if (isLoading) {
    return Array.from({ length: 12 }).map((_, idx) => <TableCardSkeleton key={idx} />);
  }

  // `priority` só no PRIMEIRO card: é o candidato a LCP do catálogo em todos os
  // breakpoints, e em móvel (`grid-cols-1`, card com `min-h-[430px]`) é o único
  // acima da dobra. Sem isto o padrão `priority=false` do helper punha
  // `loading="lazy"` nele também, adiando a descoberta da imagem que domina a
  // métrica (achado de review, PR #328).
  //
  // Não é a primeira FILA: em `xl` a grade é `auto-fill`, o número de colunas
  // depende da largura da janela e não dá para sabê-lo aqui. Marcar 3 ou 4 por
  // garantia gastaria prioridade em imagens fora da tela no móvel, que é o
  // perfil onde o LCP medido reprovava (5,9 s).
  return tables.map((table, idx) => (
    <TableCardComponent key={table.id} table={table} priority={idx === 0} />
  ));
};

export const CatalogoPage = () => {
  const navigate = useNavigate();
  const { isAuthenticated } = useAuth();
  const [searchParams] = useSearchParams();

  // STATE - URL-driven filters + busca draft/confirmada (D0.3, spec 094):
  // digitar mexe só no draft; botão "Buscar"/Enter promovem para filters.search.
  const { filters, setFilters, draftSearch, setDraftSearch, submitSearch } = useCatalogFilters();

  // Estilos reais em uso, por frequência (não é lista fixa)
  const { facets: styleFacets } = useStyleFacets();
  // Contagem por dia e faixa: a opção sem mesa aparece com (0) e desabilitada
  // (spec 103, D6), então o número vem do banco, não de lista hardcoded.
  const { counts: scheduleFacets } = useScheduleFacets();

  // STATE - Árvore de sistemas
  const {
    tree: systemsTree,
    flat: systemsFlat,
    loading: systemsLoading,
    error: systemsTreeError,
    forceRefresh: retrySystemsTree,
  } = useSystemsCatalog();
  const [isFilterOpen, setIsFilterOpen] = useState(false);
  const [mobileAdvancedDraft, setMobileAdvancedDraft] = useState<AdvancedFiltersDraft>(() =>
    advancedFiltersFrom(filters),
  );

  // Flatten tree para mapear ID -> slug
  const systemsMap = useMemo(() => {
    const map = new Map<string, string>();
    systemsFlat.forEach((node) => {
      map.set(node.id, node.slug);
    });
    return map;
  }, [systemsFlat]);

  // Flatten tree para mapear ID -> name (usado em trackFilterSistema)
  const systemsNameMap = useMemo(() => {
    const map = new Map<string, string>();
    systemsFlat.forEach((node) => {
      map.set(node.id, node.name);
    });
    return map;
  }, [systemsFlat]);

  // Converter slug do filtro para ID (para o seletor de sistema)
  const selectedSystemId = useMemo(() => {
    if (!filters.system) return null;
    const entry = Array.from(systemsMap.entries()).find(([, slug]) => slug === filters.system);
    return entry ? entry[0] : null;
  }, [filters.system, systemsMap]);

  // ============================================================================
  // DATA - React Query
  // ============================================================================
  
  // T4.2 (spec 102): página 1 vem do `loader`, então o HTML do servidor já sai
  // com os cards e com os links `/mesas/<slug>` que o crawler precisa seguir.
  // Só semeia quando a URL é a MESMA que o servidor buscou: filtro aplicado no
  // cliente tem outra chave e deve buscar de verdade, não reusar a página 1.
  const loaderData = useLoaderData() as CatalogoLoaderData | undefined;
  const initialData =
    loaderData && loaderData.queryKey === searchParams.toString() ? loaderData.initial : null;

  const { tables, pagination, isLoading, isRefreshing, error } = useInfiniteCatalogTables(
    filters,
    searchParams.toString(),
    initialData,
  );

  const totalCount = useMemo(() => {
    if (!pagination) return 0;
    if (pagination.total !== undefined) return pagination.total;
    return tables.length;
  }, [pagination, tables.length]);

  const hasMore = pagination?.hasMore ?? false;

  // Sentinela de scroll infinito — carrega próxima página ao entrar em viewport
  const sentinelRef = useRef<HTMLDivElement>(null);
  // Achado Codex: observer (viewport) e botão fallback podiam disparar
  // avanço de página simultaneamente — trava com ref até o fetch assentar
  // em isLoading/isRefreshing (sinal de que a página nova já chegou).
  const isAdvancingPageRef = useRef(false);

  useEffect(() => {
    if (!isLoading && !isRefreshing) {
      isAdvancingPageRef.current = false;
    }
  }, [isLoading, isRefreshing]);

  const loadNextPage = useCallback(() => {
    if (isAdvancingPageRef.current || !hasMore || isLoading || isRefreshing) return;
    isAdvancingPageRef.current = true;
    setFilters(prev => ({ ...prev, page: prev.page + 1 }), { replace: true });
  }, [hasMore, isLoading, isRefreshing, setFilters]);

  useEffect(() => {
    const node = sentinelRef.current;
    if (!node || !hasMore || isLoading || isRefreshing) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          loadNextPage();
        }
      },
      { rootMargin: '400px' }
    );

    observer.observe(node);
    return () => observer.disconnect();
  }, [hasMore, isLoading, isRefreshing, loadNextPage]);

  // ============================================================================
  // HANDLERS
  // ============================================================================
  
  const clearFilters = () => {
    // "Limpar tudo" também esvazia o campo de busca visual: sem isto, o draft
    // digitado e não submetido sobreviveria ao reset (o efeito de sincronização
    // do hook só reage a mudanças de filters.search).
    setDraftSearch('');
    setFilters(() => ({
      search: '',
      system: '',
      modality: '',
      priceType: '',
      experience: '',
      seal: '',
      styles: [],
      type: '',
      weekdays: [],
      dayparts: [],
      sort: 'popular',
      page: 1,
      limit: 24,
    }));
  };

  const removeFilter = (key: string, value?: string) => {
    if (key === 'styles' && value) {
      setFilters(prev => ({
        ...prev,
        styles: prev.styles.filter((s) => s !== value),
        page: 1,
      }));
    } else if (key === 'weekdays' && value) {
      // Chip de dia remove só aquele dia (E7); sem este ramo o `else` abaixo
      // atribuiria `''` ao campo, trocando a lista por string e quebrando o tipo.
      setFilters(prev => ({
        ...prev,
        weekdays: prev.weekdays.filter((weekday) => weekday !== value),
        page: 1,
      }));
    } else if (key === 'dayparts' && value) {
      setFilters(prev => ({
        ...prev,
        dayparts: prev.dayparts.filter((daypart) => daypart !== value),
        page: 1,
      }));
    } else {
      setFilters(prev => ({
        ...prev,
        [key]: '',
        page: 1,
      }));
    }
  };

  const toggleStyle = (style: StyleOption) => {
    setFilters(prev => ({
      ...prev,
      styles: prev.styles.includes(style)
        ? prev.styles.filter((s) => s !== style)
        : [...prev.styles, style],
      page: 1,
    }));
  };

  const toggleSeal = (seal: CatalogSeal) => {
    setFilters(prev => ({
      ...prev,
      seal: prev.seal === seal ? '' : seal,
      page: 1,
    }));
  };

  /** Marca/desmarca um valor numa lista multivalor, preservando os outros. */
  const toggleInList = <T,>(list: readonly T[], value: T): T[] =>
    list.includes(value) ? list.filter((item) => item !== value) : [...list, value];

  // Desktop aplica direto (comportamento dos outros controles); o mobile mexe no
  // draft e só aplica no botão. A ordem canônica é imposta no parser/builder, não
  // aqui: o estado guarda a ordem de clique e a URL sai normalizada.
  const toggleWeekday = (weekday: WeekdayOption) => {
    setFilters(prev => ({ ...prev, weekdays: toggleInList(prev.weekdays, weekday), page: 1 }));
  };

  const toggleDaypart = (daypart: DaypartOption) => {
    setFilters(prev => ({ ...prev, dayparts: toggleInList(prev.dayparts, daypart), page: 1 }));
  };

  const toggleMobileWeekday = (weekday: WeekdayOption) => {
    setMobileAdvancedDraft((previous) => ({
      ...previous,
      weekdays: toggleInList(previous.weekdays, weekday),
    }));
  };

  const toggleMobileDaypart = (daypart: DaypartOption) => {
    setMobileAdvancedDraft((previous) => ({
      ...previous,
      dayparts: toggleInList(previous.dayparts, daypart),
    }));
  };

  const handleModalityChange = (value: ModalityOption | '') => {
    updateFilter(setFilters, 'modality', value);
  };

  const handlePriceChange = (value: PriceTypeOption | '') => {
    updateFilter(setFilters, 'priceType', value);
  };

  const handleExperienceChange = (value: ExperienceLevelOption | '') => {
    updateFilter(setFilters, 'experience', value);
  };

  const handleTypeChange = (value: TableTypeOption | '') => {
    updateFilter(setFilters, 'type', value);
  };

  const openMobileFilters = () => {
    setMobileAdvancedDraft(advancedFiltersFrom(filters));
    setIsFilterOpen(true);
  };

  const clearMobileAdvancedFilters = () => {
    // Objeto compartilhado: repetir a lista aqui é como dia e faixa
    // sobreviveriam ao "Limpar" sem ninguém notar (E6).
    setMobileAdvancedDraft({ ...EMPTY_ADVANCED_DRAFT });
  };

  const applyMobileAdvancedFilters = () => {
    setFilters((previous) => ({ ...previous, ...mobileAdvancedDraft, page: 1 }));
    setIsFilterOpen(false);
  };

  const toggleMobileStyle = (style: StyleOption) => {
    setMobileAdvancedDraft((previous) => ({
      ...previous,
      styles: previous.styles.includes(style)
        ? previous.styles.filter((value) => value !== style)
        : [...previous.styles, style],
    }));
  };

  const toggleMobileSeal = (seal: CatalogSeal) => {
    setMobileAdvancedDraft((previous) => ({
      ...previous,
      seal: previous.seal === seal ? '' : seal,
    }));
  };

  const handleAnnounceTable = () => {
    if (isAuthenticated) {
      navigate('/painel?action=nova-mesa');
    } else {
      startSsoLogin('/painel?action=nova-mesa');
    }
  };

  // Callback canônico de seleção de sistema (R23): `trackFilterSistema` dispara
  // exatamente uma vez por mudança confirmada de sistema, e só aqui — abrir o
  // painel, submeter busca ou aplicar filtro avançado NÃO emite evento novo.
  const handleSystemSelect = (systemId: string | null) => {
    if (!systemId) {
      setFilters(prev => ({ ...prev, system: '', page: 1 }));
      return;
    }
    const slug = systemsMap.get(systemId);
    const newSystem = slug || '';
    if (newSystem && newSystem !== filters.system) {
      const sistemaNome = systemsNameMap.get(systemId) || '';
      trackFilterSistema({ sistema: sistemaNome });
    }
    setFilters(prev => ({
      ...prev,
      system: newSystem,
      page: 1,
    }));
  };

  // ============================================================================
  // COMPUTED
  // ============================================================================
  
  const activeFiltersCount = useMemo(() => activeCatalogFiltersCount(filters), [filters]);

  // Quantidade de filtros avançados ativos (badge do botão "Mais filtros").
  //
  // Dia e faixa entram porque moram no mesmo painel: sem eles o badge ficava em
  // zero com filtro de agenda aplicado, e ao fechar o painel o usuário perdia a
  // única indicação de que ele existia (achado P2 do Codex na PR #327).
  const advancedCount = useMemo(() => {
    return [
      filters.experience,
      filters.type,
      filters.seal,
      ...(filters.styles || []),
      ...(filters.weekdays || []),
      ...(filters.dayparts || []),
    ].filter(Boolean).length;
  }, [filters]);

  const selectedSystemName = useMemo(() => {
    if (!filters.system) return undefined;
    return systemsFlat.find((node) => node.slug === filters.system)?.name;
  }, [systemsFlat, filters.system]);

  // ============================================================================
  // EFFECTS
  // ============================================================================
  
  // SEO: título e description saem do `meta` da rota (spec 102 T4.2). Em efeito
  // eles não existiriam para o crawler, que não executa JS.

  // Scroll to top quando filtros mudam (não na paginação)
  useEffect(() => {
    if (filters.page === 1) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, [
    filters.search,
    filters.system,
    filters.modality,
    filters.priceType,
    filters.experience,
    filters.type,
    filters.styles,
    filters.seal,
    filters.weekdays,
    filters.dayparts,
    filters.sort,
    filters.page,
  ]);

  // ============================================================================
  // RENDER
  // ============================================================================

  // Com erro, o estado vazio não aparece junto: "Nenhuma mesa" com falha de rede seria mentira.
  const showEmptyState = !isLoading && !isRefreshing && tables.length === 0 && !error;
  const tableCards = renderTableCards(isLoading, tables);

  return (
    <main className="min-h-screen overflow-x-hidden bg-[var(--surface)] text-[var(--fg)]">
      <div className="mx-auto w-full max-w-[1200px] px-4 sm:px-6">
        {/* TOPO — H1 e subtítulo; "Anunciar mesa" é a ação de marca à direita (spec 108 §3, 2026-12-25).
            A busca é UMA, na barra de filtros (spec 094, R1). */}
        <header className="flex flex-wrap items-end justify-between gap-4 pt-8 lg:pt-10">
          <div className="min-w-0">
            <h1 className="text-balance text-3xl font-extrabold tracking-tight text-[var(--fg)] lg:text-4xl">
              Encontre sua mesa de RPG
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-[var(--fg-muted)]">
              D&amp;D, Tormenta, Vampiro e outros sistemas, online ou presencial.
            </p>
          </div>
          <button
            id="btn-anunciar-mesa-home"
            type="button"
            onClick={handleAnnounceTable}
            /* Mesmo par sólido de marca do "Buscar" (CatalogFiltersBar): laranja
               com rótulo navy no escuro e branco no claro, AA 4,5:1. */
            className="flex h-11 shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap rounded-lg bg-[var(--brand-solid)] px-5 text-sm font-semibold text-[var(--brand-solid-fg)] transition-colors duration-200 hover:bg-[var(--brand-solid-hover)] focus-visible:outline focus-visible:outline-[3px] focus-visible:outline-offset-2 focus-visible:outline-[var(--artificio-focus)]"
          >
            <Megaphone className="h-4 w-4" />
            Anunciar mesa
          </button>
        </header>

      {systemsTreeError && (
        <section className="pt-6 pb-4" aria-live="polite">
          <div className="rounded-xl border border-amber-400/30 bg-amber-500/10 px-4 py-3 flex items-center justify-between gap-3">
            <p className="text-sm text-amber-100">{systemsTreeError}</p>
            <button
              id="catalog-retry-systems-tree"
              type="button"
              onClick={retrySystemsTree}
              className="shrink-0 rounded-lg border border-amber-300/40 bg-amber-500/20 px-3 py-1.5 text-xs font-semibold text-amber-50 hover:bg-amber-500/30 transition-colors"
            >
              Tentar novamente
            </button>
          </div>
        </section>
      )}

      {/* BARRA DE FILTROS — uma interface responsiva (desktop e mobile), linha
          primária em grid deliberado (spec 094, Fase 2). Substitui a antiga
          barra desktop + FAB mobile: uma busca geral, sistema compacto em
          popover/dialog, modalidade/preço, "Mais filtros" e ação Buscar. */}
      <CatalogFiltersBar
        filters={filters}
        draftSearch={draftSearch}
        onDraftSearchChange={setDraftSearch}
        onSearchSubmit={submitSearch}
        systemsTree={systemsTree}
        systemsLoading={systemsLoading}
        systemsError={systemsTreeError}
        selectedSystemId={selectedSystemId}
        onSystemSelect={handleSystemSelect}
        onModalityChange={handleModalityChange}
        onPriceChange={handlePriceChange}
        onExperienceChange={handleExperienceChange}
        onTypeChange={handleTypeChange}
        onSealToggle={toggleSeal}
        onStyleToggle={toggleStyle}
        onWeekdayToggle={toggleWeekday}
        onDaypartToggle={toggleDaypart}
        styleFacets={styleFacets}
        scheduleFacets={scheduleFacets}
        advancedCount={advancedCount}
        systemName={selectedSystemName}
        onRemoveFilter={removeFilter}
        onClearFilters={clearFilters}
        onOpenMobileFilters={openMobileFilters}
        mobileFiltersOpen={isFilterOpen}
      />

      {/* DRAWER MOBILE — hospeda a MESMA definição canônica de filtros avançados
          que o painel desktop (R15): nenhuma lista/mapper duplicado. */}
      <FilterDrawer
        isOpen={isFilterOpen}
        onClose={() => setIsFilterOpen(false)}
        onClear={clearMobileAdvancedFilters}
        onApply={applyMobileAdvancedFilters}
        isApplying={isRefreshing}
      >
        <div className="space-y-4">
          <div>
            <label htmlFor="catalog-drawer-modality" className="mb-1 block text-sm font-semibold text-[var(--fg)]">Modalidade</label>
            <select
              id="catalog-drawer-modality"
              value={mobileAdvancedDraft.modality}
              onChange={(event) => setMobileAdvancedDraft((previous) => ({
                ...previous,
                modality: pickOptional(event.target.value, PUBLIC_MODALITY_OPTIONS.map((option) => option.value)),
              }))}
              className="app-select h-11 w-full min-w-0"
            >
              <option value="">Modalidade</option>
              {PUBLIC_MODALITY_OPTIONS.map(({ value, label }) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="catalog-drawer-price" className="mb-1 block text-sm font-semibold text-[var(--fg)]">Preço</label>
            <select
              id="catalog-drawer-price"
              value={mobileAdvancedDraft.priceType}
              onChange={(event) => setMobileAdvancedDraft((previous) => ({
                ...previous,
                priceType: pickOptional(event.target.value, PRICE_TYPE_OPTIONS.map((option) => option.value)),
              }))}
              className="app-select h-11 w-full min-w-0"
            >
              <option value="">Preço</option>
              {PRICE_TYPE_OPTIONS.map(({ value, label }) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </div>
        </div>
        <CatalogAdvancedFilters
          filters={mobileAdvancedDraft}
          styleFacets={styleFacets}
          scheduleFacets={scheduleFacets}
          onExperienceChange={(experience) => setMobileAdvancedDraft((previous) => ({ ...previous, experience }))}
          onTypeChange={(type) => setMobileAdvancedDraft((previous) => ({ ...previous, type }))}
          onSealToggle={toggleMobileSeal}
          onStyleToggle={toggleMobileStyle}
          onWeekdayToggle={toggleMobileWeekday}
          onDaypartToggle={toggleMobileDaypart}
          idPrefix="catalog-advanced-mobile"
        />
      </FilterDrawer>

      {/* CONTEÚDO */}
      <section className="pb-8 pt-2 lg:pb-10">
        {/* LINHA DE CONTEXTO */}
        <div className="mb-6 space-y-4">
          {isRefreshing && (
            <div className="rounded-lg border border-[var(--border)] bg-[var(--fill-5)] px-4 py-2 text-[var(--fg-muted)] text-sm flex items-center gap-2">
              <div className="w-4 h-4 border-2 border-[var(--color-artificio-orange)] border-t-transparent rounded-full animate-spin" />
              Atualizando resultados...
            </div>
          )}
          
          <ResultsHeader
            count={totalCount}
            sort={filters.sort}
            onSortChange={(newSort) => updateFilter(setFilters, 'sort', pickOption(newSort, SORT_VALUES, 'popular'))}
            isLoading={isLoading}
            hasMore={hasMore}
          />
        </div>

        {/* ERROR */}
        {error && (
          <div className="mb-6 flex flex-col gap-3 rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-red-200 sm:flex-row sm:items-center sm:justify-between">
            <span>{error}</span>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-3 py-1 rounded-lg bg-red-500/20 hover:bg-red-500/30 text-sm font-semibold transition-colors"
            >
              Tentar novamente
            </button>
          </div>
        )}

        {/* EMPTY STATE */}
        {showEmptyState ? (
          <CatalogEmptyState activeFiltersCount={activeFiltersCount} onClearFilters={clearFilters} />
        ) : (
          <>
            {/* GRID
                `auto-fill`, e não `auto-fit`: o `auto-fit` colapsa as trilhas
                vazias e reparte a largura entre as que sobraram, então o card
                cresce conforme CAIEM os resultados. Medido em 2026-08-17, com
                filtro de 1 resultado numa tela de 1793px: card de 1793×1416px,
                proporção 1.27, capa ocupando 79% da altura. Com 2 resultados,
                887px cada. `auto-fill` mantém as trilhas, então o card conserva
                o tamanho com 1, 2 ou 20 resultados — com 19 mesas a grade já
                produzia 6 colunas de 282px, que é o alvo.
                `1fr` sem teto no card: com `auto-fill` a trilha continua existindo,
                então um resultado ocupa uma coluna de ~273px (container de 1200px,
                4 trilhas), não a largura toda (spec 108 §3). `min(270px,100%)` deixa
                a trilha encolher no celular, onde 270px estouraria a tela. */}
            <div className="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(270px,100%),1fr))] gap-5 [&>*]:w-full">
              {tableCards}
            </div>

            {/* SCROLL INFINITO — sentinela invisível + fallback manual */}
            {!isLoading && tables.length > 0 && hasMore && (
              <div ref={sentinelRef} className="mt-8 flex justify-center pb-20 md:pb-0">
                {isRefreshing ? (
                  <div className="h-8 w-8 animate-spin rounded-full border-2 border-[var(--color-artificio-orange)] border-t-transparent" />
                ) : (
                  <button
                    type="button"
                    onClick={loadNextPage}
                    className="rounded-lg border border-[var(--line)] bg-[var(--surface-subtle)] px-5 py-2.5 text-sm font-semibold text-[var(--fg)] transition-colors hover:bg-[var(--surface-strong)]"
                  >
                    Carregar mais mesas
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </section>
      </div>
    </main>
  );
};
