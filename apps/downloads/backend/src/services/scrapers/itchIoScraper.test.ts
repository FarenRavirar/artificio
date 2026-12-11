import { mockDependenciasDeScraper } from './scraperMocks';
// T3.1 (spec 084) — fixtures sao trechos MINIMOS reais (extraidos via fetch
// direto de itch.io durante a implementacao, nao especulados) preservando os
// seletores exatos confirmados: card `class="title game_link"`, preco via
// `Name your own price`/`bundle_row`/`header_buy_row`, meta og:image/
// og:description com atributo `content` antes de `property`.

const rateLimiterWaitMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const fetchSimpleMock = vi.hoisted(() => vi.fn());
const patchrightFetchMock = vi.hoisted(() => vi.fn());
const camoufoxFetchMock = vi.hoisted(() => vi.fn());
mockDependenciasDeScraper({ rateLimiterWaitMock, fetchSimpleMock, patchrightFetchMock, camoufoxFetchMock });

let ItchIoScraper: typeof import('./itchIoScraper').ItchIoScraper;
let GrimoriosEDadosScraper: typeof import('./grimoriosEDadosScraper').GrimoriosEDadosScraper;
let parseItchIsTabletopRpg: typeof import('./itchIoParser').parseItchIsTabletopRpg;
let parseItchListing: typeof import('./itchIoParser').parseItchListing;
let parseItchTaxonomyHints: typeof import('./itchIoParser').parseItchTaxonomyHints;

beforeAll(async () => {
  ({ ItchIoScraper } = await import('./itchIoScraper'));
  ({ GrimoriosEDadosScraper } = await import('./grimoriosEDadosScraper'));
  ({ parseItchIsTabletopRpg, parseItchListing, parseItchTaxonomyHints } = await import('./itchIoParser'));
});
// Import dinâmico no beforeAll: roda depois de registrar os mocks acima.



import fs from 'node:fs';
import path from 'node:path';

const LISTING_HTML_FIXTURE = `
<div dir="auto" class="game_cell has_cover lazy_images" data-game_id="4754247">
<a href="https://twistandscream.itch.io/exorcist-candy" data-action="game_grid" data-label="game:4754247:title" class="title game_link">Exorcist Candy</a>
</div>
<div dir="auto" class="game_cell has_cover lazy_images" data-game_id="583454">
<a href="https://futurecatgames.itch.io/oneshot" data-action="game_grid" data-label="game:583454:title" class="title game_link">Paid Game</a>
</div>
`;

const PWYW_GAME_HTML_FIXTURE = `
<meta content="https://img.itch.zone/aW1nLzI4MzU2NTI4LnBuZw==/original/JODl03.png" property="og:image"/>
<meta content="Exorcise your possessed daughter" property="og:description"/>
<div class="header_buy_row"><p>A downloadable game for Windows</p><div class="buy_row"><div class="button_message"><a class="button buy_btn" href="https://twistandscream.itch.io/exorcist-candy/purchase">Download Now</a><span class="buy_message"><span class="sub">Name your own price</span></span></div></div></div>
<a href="https://twistandscream.itch.io">Twist And Scream</a>
<div class="game_info_panel_widget base_widget"><table><tr><td>Category</td><td><a href="https://itch.io/physical-games">Physical game</a></td></tr><tr><td>Tags</td><td><a href="https://itch.io/physical-games/tag-ttrpg">Tabletop role-playing game</a></td></tr></table></div>
`;

const PAID_GAME_HTML_FIXTURE = `
<div class="header_buy_row"><p>A downloadable game</p><div class="bundle_row"><div class="bundle_info"><div class="bundle_label">Get this game and 1 more for $7.48 USD</div></div></div></div>
<div class="game_info_panel_widget base_widget"><table><tr><td>Category</td><td><a href="https://itch.io/physical-games">Physical game</a></td></tr><tr><td>Genre</td><td><a href="https://itch.io/games/genre-rpg">Role Playing</a></td></tr></table></div>
`;

const PWYW_CARD_GAME_HTML_FIXTURE = `
<span class="sub">Name your own price</span>
<div class="game_info_panel_widget base_widget"><table><tr><td>Category</td><td><a href="https://itch.io/physical-games">Physical game</a></td></tr><tr><td>Genre</td><td><a href="https://itch.io/physical-games/genre-card-game">Card Game</a></td></tr></table></div>
`;

beforeEach(() => {
  fetchSimpleMock.mockReset();
  patchrightFetchMock.mockReset();
  camoufoxFetchMock.mockReset();
  rateLimiterWaitMock.mockClear();
});

describe('ItchIoScraper', () => {
  it('usa fixtures reais e decodifica título/editora sem tocar URL', async () => {
    const fixtureDir = path.resolve(__dirname, '../../../test/fixtures/spec-089');
    const listing = fs.readFileSync(path.join(fixtureDir, 'itch-physical-listing.html'), 'utf8');
    const tusu = fs.readFileSync(path.join(fixtureDir, 'itch-product-the-tusus-mine.html'), 'utf8');
    const paidEligible = `${PAID_GAME_HTML_FIXTURE}`;
    fetchSimpleMock
      .mockResolvedValueOnce({ html: listing, status: 200 })
      .mockResolvedValueOnce({ html: paidEligible, status: 200 })
      .mockResolvedValueOnce({ html: tusu, status: 200 })
      .mockResolvedValueOnce({ html: paidEligible, status: 200 });

    const items = [];
    for await (const item of new ItchIoScraper().discoverItems()) items.push(item);

    expect(fetchSimpleMock.mock.calls[0]?.[0]).toBe('https://itch.io/physical-games/genre-rpg/lang-pt-BR');
    expect(items).toHaveLength(1);
    expect(items[0]?.title).toBe("The Tusu's Mine");
    expect(items[0]?.publisherName).toBe('Guilherme Gontijo');
    expect(items[0]?.sourceUrl).toBe('https://gontijo.itch.io/thetususmine');
  });

  it('lê listing real quando class vem antes de href', () => {
    const listing = fs.readFileSync(
      path.resolve(__dirname, '../../../test/fixtures/spec-089/grimorios-storefront-listing.html'),
      'utf8',
    );

    expect(parseItchListing(listing)[0]).toEqual({
      url: 'https://grimorios-e-dados.itch.io/naraka-space',
      title: 'Naraka - O Inferno no Limiar da Galáxia',
    });
  });

  it('GrimoriosEDadosScraper usa storefront próprio e evidência de idioma nula', async () => {
    const listing = fs.readFileSync(
      path.resolve(__dirname, '../../../test/fixtures/spec-089/grimorios-storefront-listing.html'),
      'utf8',
    );
    fetchSimpleMock
      .mockResolvedValueOnce({ html: listing, status: 200 })
      .mockResolvedValueOnce({ html: PWYW_GAME_HTML_FIXTURE, status: 200 })
      .mockResolvedValueOnce({ html: PAID_GAME_HTML_FIXTURE, status: 200 })
      .mockResolvedValueOnce({ html: PAID_GAME_HTML_FIXTURE, status: 200 });

    const items = [];
    for await (const item of new GrimoriosEDadosScraper().discoverItems()) items.push(item);

    expect(fetchSimpleMock.mock.calls[0]?.[0]).toBe('https://grimorios-e-dados.itch.io');
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      sourceUrl: 'https://grimorios-e-dados.itch.io/naraka-space',
      sourceLanguageEvidence: null,
      systemHint: null,
      materialTypeHint: null,
    });
  });

  it('descobre jogos PWYW/gratis via Modo 1 e pula jogos pagos', async () => {
    fetchSimpleMock
      .mockResolvedValueOnce({ html: LISTING_HTML_FIXTURE, status: 200 })
      .mockResolvedValueOnce({ html: PWYW_GAME_HTML_FIXTURE, status: 200 })
      .mockResolvedValueOnce({ html: PAID_GAME_HTML_FIXTURE, status: 200 });

    const items = [];
    for await (const item of new ItchIoScraper().discoverItems()) {
      items.push(item);
    }

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      sourceUrl: 'https://twistandscream.itch.io/exorcist-candy',
      title: 'Exorcist Candy',
      isFreeOrPwyw: true,
      coverImageUrl: 'https://img.itch.zone/aW1nLzI4MzU2NTI4LnBuZw==/original/JODl03.png',
      description: 'Exorcise your possessed daughter',
      publisherName: 'Twist And Scream',
      sourceLanguageEvidence: 'pt',
    });
    expect(patchrightFetchMock).not.toHaveBeenCalled();
    expect(camoufoxFetchMock).not.toHaveBeenCalled();
  });

  it('extrai sistema e tipo somente de tags inequívocas observadas', () => {
    const fixtureDir = path.resolve(__dirname, '../../../test/fixtures/spec-089');
    const positive = fs.readFileSync(path.join(fixtureDir, 'itch-product-dnd-supplement.html'), 'utf8');
    const cairn = fs.readFileSync(path.join(fixtureDir, 'itch-product-cairn.html'), 'utf8');
    const tusu = fs.readFileSync(path.join(fixtureDir, 'itch-product-the-tusus-mine.html'), 'utf8');
    const grimorios = fs.readFileSync(path.join(fixtureDir, 'grimorios-product-machados.html'), 'utf8');

    expect(parseItchTaxonomyHints(positive)).toMatchObject({
      systemHint: 'Dungeons & Dragons',
      materialTypeHint: 'Suplemento',
    });
    expect(parseItchTaxonomyHints(cairn)).toMatchObject({ systemHint: 'Cairn', materialTypeHint: null });
    expect(parseItchTaxonomyHints(tusu)).toMatchObject({ systemHint: null, materialTypeHint: null });
    expect(parseItchTaxonomyHints(grimorios)).toMatchObject({ systemHint: null, materialTypeHint: null });
  });

  it('múltiplos sistemas inequívocos resultam em null determinístico', () => {
    const fixtureDir = path.resolve(__dirname, '../../../test/fixtures/spec-089');
    const positive = fs.readFileSync(path.join(fixtureDir, 'itch-product-dnd-supplement.html'), 'utf8');
    const ambiguous = positive.replace(
      '>Dungeons &amp; Dragons</a>',
      '>Dungeons &amp; Dragons</a>, <a href="https://itch.io/physical-games/tag-cairn">Cairn</a>',
    );

    expect(parseItchTaxonomyHints(ambiguous).systemHint).toBeNull();
  });

  it('ignora tabelas Tags/Category fora do painel estruturado', () => {
    const spoofedDescription = `
      <div class="user_description">
        <table><tr><td>Category</td><td><a>Physical game</a></td></tr>
        <tr><td>Genre</td><td><a>Role Playing</a></td></tr>
        <tr><td>Tags</td><td><a>Dungeons &amp; Dragons</a>, <a>Supplement</a></td></tr></table>
      </div>`;

    expect(parseItchIsTabletopRpg(spoofedDescription)).toBe(false);
    expect(parseItchTaxonomyHints(spoofedDescription)).toEqual({
      systemHint: null,
      materialTypeHint: null,
      tags: [],
    });
  });

  it('pula produto físico PWYW sem sinal inequívoco de RPG de mesa', async () => {
    fetchSimpleMock
      .mockResolvedValueOnce({ html: LISTING_HTML_FIXTURE, status: 200 })
      .mockResolvedValueOnce({ html: PWYW_CARD_GAME_HTML_FIXTURE, status: 200 })
      .mockResolvedValueOnce({ html: PAID_GAME_HTML_FIXTURE, status: 200 });

    const items = [];
    for await (const item of new ItchIoScraper().discoverItems()) {
      items.push(item);
    }

    expect(items).toHaveLength(0);
  });

  // Spec 088 (requisitos 38/40) — cada fonte declara papéis do seu jeito, e a
  // regra segue o que a página de fato afirma. O itch.io expõe um nome só: a
  // conta que hospeda o jogo, que no modelo da plataforma É a publicadora.
  // Copiá-lo para `authorsCredits` faria a ficha repetir o mesmo nome sob
  // "Editora" e "Por", sem informar nada, e afirmaria uma autoria que a fonte
  // não declara. Contraste deliberado com o OPERA RPG, onde a listagem escreve
  // "por Fulano" e portanto o valor é autoria, não editora.
  it('não inventa autoria a partir do nome da conta publicadora', async () => {
    fetchSimpleMock
      .mockResolvedValueOnce({ html: LISTING_HTML_FIXTURE, status: 200 })
      .mockResolvedValueOnce({ html: PWYW_GAME_HTML_FIXTURE, status: 200 })
      .mockResolvedValueOnce({ html: PAID_GAME_HTML_FIXTURE, status: 200 });

    const items = [];
    for await (const item of new ItchIoScraper().discoverItems()) {
      items.push(item);
    }

    expect(items[0].publisherName).toBe('Twist And Scream');
    // Asserção direta, sem `?? null`: o normalizador mascararia um campo
    // omitido, e ausência declarada (`null`) é justamente o que se testa aqui.
    expect(items[0].authorsCredits).toBeNull();
    expect(items[0].artistsCredits).toBeNull();
  });

  it('escalona pra patchright quando Modo 1 da listagem e bloqueado (403)', async () => {
    fetchSimpleMock.mockResolvedValueOnce({ html: '', status: 403 });
    patchrightFetchMock.mockResolvedValueOnce({ html: LISTING_HTML_FIXTURE, status: 200 });
    fetchSimpleMock
      .mockResolvedValueOnce({ html: PWYW_GAME_HTML_FIXTURE, status: 200 })
      .mockResolvedValueOnce({ html: PAID_GAME_HTML_FIXTURE, status: 200 });

    const items = [];
    for await (const item of new ItchIoScraper().discoverItems()) {
      items.push(item);
    }

    expect(patchrightFetchMock).toHaveBeenCalledTimes(1);
    expect(camoufoxFetchMock).not.toHaveBeenCalled();
    expect(items).toHaveLength(1);
  });

  it('escalona pra camoufox quando Modo 1 E patchright falham na listagem', async () => {
    fetchSimpleMock.mockResolvedValueOnce({ html: '', status: 403 });
    patchrightFetchMock.mockResolvedValueOnce({ html: '', status: 403 });
    camoufoxFetchMock.mockResolvedValueOnce({ html: LISTING_HTML_FIXTURE, status: 200 });
    fetchSimpleMock
      .mockResolvedValueOnce({ html: PWYW_GAME_HTML_FIXTURE, status: 200 })
      .mockResolvedValueOnce({ html: PAID_GAME_HTML_FIXTURE, status: 200 });

    const items = [];
    for await (const item of new ItchIoScraper().discoverItems()) {
      items.push(item);
    }

    expect(camoufoxFetchMock).toHaveBeenCalledTimes(1);
    expect(items).toHaveLength(1);
  });

  it('pagina individual bloqueada: escalona pra patchright/camoufox antes de desistir (achado de review PR #193)', async () => {
    fetchSimpleMock
      .mockResolvedValueOnce({ html: LISTING_HTML_FIXTURE, status: 200 })
      .mockResolvedValueOnce({ html: '', status: 403 }) // pagina do 1o jogo, Modo 1 bloqueado
      .mockResolvedValueOnce({ html: PAID_GAME_HTML_FIXTURE, status: 200 }); // pagina do 2o jogo, Modo 1 ok
    patchrightFetchMock.mockResolvedValueOnce({ html: PWYW_GAME_HTML_FIXTURE, status: 200 });

    const items = [];
    for await (const item of new ItchIoScraper().discoverItems()) {
      items.push(item);
    }

    expect(patchrightFetchMock).toHaveBeenCalledTimes(1);
    expect(items).toHaveLength(1);
    expect(items[0].sourceUrl).toBe('https://twistandscream.itch.io/exorcist-candy');
  });

  it('pagina individual bloqueada em todos os modos: pula o item, nunca lança pro chamador', async () => {
    fetchSimpleMock
      .mockResolvedValueOnce({ html: LISTING_HTML_FIXTURE, status: 200 })
      .mockResolvedValueOnce({ html: '', status: 403 })
      .mockResolvedValueOnce({ html: PAID_GAME_HTML_FIXTURE, status: 200 });
    patchrightFetchMock.mockResolvedValueOnce({ html: '', status: 403 });
    camoufoxFetchMock.mockResolvedValueOnce({ html: '', status: 403 });

    const items = [];
    for await (const item of new ItchIoScraper().discoverItems()) {
      items.push(item);
    }

    expect(items).toHaveLength(0);
    expect(camoufoxFetchMock).toHaveBeenCalledTimes(1);
  });
});
