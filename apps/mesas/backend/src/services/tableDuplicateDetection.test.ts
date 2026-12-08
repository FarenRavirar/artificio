import { buildDraftCandidates, buildDraftPairCandidates, buildTableCandidates, chunkRows, draftPairKey, INSERT_BATCH_SIZE, isNumberedSeries, scoreTableDuplicate, tableDraftKey, textSimilarity, titleKey } from './tableDuplicateDetection.js';
import { separateTableSourceId } from '../discord/separateTableSourceId.js';

// Linhas no formato de ActiveTableRow. Títulos são de aventuras públicas; GM é fictício.
function row(overrides: Partial<Parameters<typeof buildTableCandidates>[0][number]['left']> & { id: string; title: string }) {
  return {
    description: null,
    system_id: 'system-a',
    source_url: null,
    gm_id: null,
    actual_gm_name: null,
    master_display_name: null,
    publisher_role: 'gm',
    archived: false,
    ...overrides,
  };
}

const base = {
  id: 'a',
  title: 'Máscaras de Nyarlathotep',
  description: 'Uma campanha investigativa ao redor do mundo.',
  systemId: 'system-a',
  sourceUrl: null,
};

// Descrições no formato que o parser grava: título na primeira linha, depois o corpo (medido com
// parseDiscordAnnouncement em mensagens "Título\nMestre: X\nSistema: D&D 5e\nTexto"). Mestre fictício.
const GM = ['name:gm ficticio alfa'];
const smoke = (id: string, title: string, description: string) => ({
  id, title, description: `${title}\n${description}`, systemId: 'sys-dnd', sourceUrl: null, gmKeys: GM,
});
const SMOKE_BODY_V2 = 'Sessão de teste para smoke, versão 2. Vagas: 4. Gratuita.';
const SMOKE_BODY_TYPO = 'Venha jogar conosco uma história curta de experiência, iniciantes bem-vindos. Gratuita.';
const SMOKE_BODY_SAIL = 'Campanha naval com motins, mapas rasgados e um capitão desaparecido. Vagas: 6.';
const aventura = smoke('a', 'SMOKE357 Aventura Teste', SMOKE_BODY_V2);

describe('scoreTableDuplicate — mesmo mestre (descrição quase idêntica e erro de digitação)', () => {
  it('avisa mesma descrição com título totalmente diferente, mesmo mestre', () => {
    const result = scoreTableDuplicate(aventura, smoke('b', 'SMOKE357 Crônicas do Ensaio', SMOKE_BODY_V2));
    expect(result.score).toBeGreaterThanOrEqual(0.75);
    expect(result.signals.same_gm_description).toBe(true);
  });

  it('avisa título com erro de digitação e descrição reescrita, mesmo mestre', () => {
    const result = scoreTableDuplicate(aventura, smoke('c', 'SMOKE357 Aventra Tste', SMOKE_BODY_TYPO));
    expect(result.score).toBeGreaterThanOrEqual(0.75);
    expect(result.signals.same_gm_title_typo).toBe(true);
  });

  it('não avisa mesmo mestre com título e descrição diferentes', () => {
    const result = scoreTableDuplicate(aventura, smoke('p', 'SMOKE357 Piratas do Sal', SMOKE_BODY_SAIL));
    expect(result.score).toBeLessThan(0.75);
    expect(result.signals.same_gm_description).toBe(false);
    expect(result.signals.same_gm_title_typo).toBe(false);
  });

  it('não avisa descrição igual de mestres diferentes', () => {
    const other = { ...smoke('b', 'SMOKE357 Crônicas do Ensaio', SMOKE_BODY_V2), gmKeys: ['name:outro mestre'] };
    expect(scoreTableDuplicate(aventura, other).score).toBeLessThan(0.75);
  });

  it('não avisa descrição genérica curta, mesmo mestre', () => {
    const left = smoke('a', 'SMOKE357 Aventura Teste', 'Vagas: 4. Gratuita.');
    const right = smoke('b', 'SMOKE357 Crônicas do Ensaio', 'Vagas: 4. Gratuita.');
    expect(scoreTableDuplicate(left, right).signals.same_gm_description).toBe(false);
  });

  it('não avisa erro de digitação com três palavras diferentes', () => {
    const result = scoreTableDuplicate(
      { ...aventura, title: 'Aventura Teste Longa' }, { ...aventura, id: 'b', title: 'Aventra Tste Lnga' },
    );
    expect(result.signals.same_gm_title_typo).toBe(false);
  });

  it('nunca avisa série (marcador numérico, romano ou letra) mesmo com mesma descrição e mesmo mestre', () => {
    const pairs: Array<[string, string]> = [
      ['Mesa 1', 'Mesa 2'],
      ['Parte I', 'Parte II'],
      ['Turma A', 'Turma B'],
    ];
    for (const [left, right] of pairs) {
      const result = scoreTableDuplicate(smoke('a', left, SMOKE_BODY_V2), smoke('b', right, SMOKE_BODY_V2));
      expect(result.score, `${left} x ${right}`).toBeLessThan(0.75);
    }
  });

  it('reconhece série sem número: marcador diferente, resto igual', () => {
    expect(isNumberedSeries('Parte I', 'Parte II')).toBe(true);
    expect(isNumberedSeries('Turma A', 'Turma B')).toBe(true);
    expect(isNumberedSeries('Aventura Teste', 'Aventra Tste')).toBe(false);
  });
});

describe('série: letra solta só conta no fim, nos dois títulos', () => {
  it('"e" no meio do título não é marcador: "Dungeons e Dragons" x "Dungeons Dragons" não é série', () => {
    expect(isNumberedSeries('Dungeons e Dragons', 'Dungeons Dragons')).toBe(false);
  });

  it('letra no fim dos dois títulos é série ("Turma A" x "Turma B")', () => {
    expect(isNumberedSeries('Turma A', 'Turma B')).toBe(true);
  });

  it('letra no fim de um lado só não é série ("Turma A" x "Turma")', () => {
    expect(isNumberedSeries('Turma A', 'Turma')).toBe(false);
  });

  it('aviso não é cortado por causa de "e" no meio: mesmo mestre, mesma descrição', () => {
    const body = 'Sessão de teste para smoke, versão 2. Vagas: 4. Gratuita.';
    const result = scoreTableDuplicate(
      smoke('a', 'SMOKE357 Dungeons e Dragons', body),
      smoke('b', 'SMOKE357 Crônicas do Ensaio', body),
    );
    expect(result.signals.same_gm_description).toBe(true);
    expect(result.score).toBeGreaterThanOrEqual(0.75);
  });
});

describe('scan de rascunho — mesa da mesma mensagem não casa consigo mesma', () => {
  const draft = (overrides: Partial<Parameters<typeof buildDraftCandidates>[0][number]>) => ({
    parse_case_id: 'case-1',
    draft_id: 'draft-1',
    normalized_payload: { table: { title: 'Aventura Ouro', raw_gm_name: 'GM Fictício Alfa', description: 'Corpo da mesa.' } },
    parsed_payload: null,
    discord_message_id: null,
    import_message_id: null,
    ...overrides,
  });
  const sameTitleTable = (sourceId: string) => row({ id: 'table-1', title: 'Aventura Ouro', actual_gm_name: 'GM Fictício Alfa', source_id: sourceId });

  it('Discord: mesa cujo source_id é o discord_message_id do rascunho não entra', () => {
    expect(buildDraftCandidates([draft({ discord_message_id: 'msg-1' })], [sameTitleTable('msg-1')])).toEqual([]);
  });

  it('inbox: mesa cujo source_id é o import_message_id do rascunho não entra', () => {
    expect(buildDraftCandidates([draft({ import_message_id: 'msg-2' })], [sameTitleTable('msg-2')])).toEqual([]);
  });

  it('mesa separada ("Não é duplicata") da mesma mensagem também não entra', () => {
    expect(buildDraftCandidates([draft({ discord_message_id: 'msg-3' })], [sameTitleTable(separateTableSourceId('msg-3'))])).toEqual([]);
  });

  it('mesa de outra mensagem continua candidata', () => {
    expect(buildDraftCandidates([draft({ discord_message_id: 'msg-1' })], [sameTitleTable('msg-9')])).toHaveLength(1);
  });
});

describe('tableDuplicateDetection', () => {
  it('normaliza acentos e caixa na similaridade', () => {
    expect(textSimilarity('Máscaras de Nyarlathotep', 'mascaras de nyarlathotep')).toBe(1);
    // Mesma chave que o pré-filtro SQL (regexp_replace(normalize(..., NFD))): Å/Ö fora da lista fixa de translate().
    expect(textSimilarity('Åå Ööö', 'Aa Ooo')).toBe(1);
  });

  it('classifica cópia textual mesmo com sistema diferente', () => {
    const result = scoreTableDuplicate(base, { ...base, id: 'b', systemId: 'system-b' });
    expect(result.score).toBeGreaterThanOrEqual(0.75);
    expect(result.signals.same_system).toBe(false);
  });

  it('usa URL igual como sinal forte', () => {
    const result = scoreTableDuplicate(
      { ...base, sourceUrl: 'https://example.com/form', description: '' },
      { ...base, id: 'b', title: 'Outro título', description: '', sourceUrl: 'https://example.com/form' },
    );
    expect(result.signals.same_source_url).toBe(true);
    expect(result.score).toBeGreaterThanOrEqual(0.75);
  });

  describe('série numerada x mesma source_url', () => {
    const series = { ...base, title: 'Noites em Boston (Mesa 1)', description: '', sourceUrl: 'https://example.com/form' };
    const other = { ...series, id: 'b', title: 'Noites em Boston (Mesa 2)' };

    it('entre duas mesas, mesma source_url não sofre o teto de série', () => {
      const result = scoreTableDuplicate(series, other, { sourceUrlIsIdentity: true });
      expect(result.signals.same_source_url).toBe(true);
      expect(result.score).toBeGreaterThanOrEqual(0.75);
    });

    it('em rascunho (link de contato compartilhado por série) o teto continua', () => {
      const result = scoreTableDuplicate(series, other);
      expect(result.score).toBeLessThanOrEqual(0.74);
    });

    it('série sem source_url igual continua abaixo do limiar', () => {
      const result = scoreTableDuplicate(
        { ...series, sourceUrl: null },
        { ...other, sourceUrl: null },
        { sourceUrlIsIdentity: true },
      );
      expect(result.score).toBeLessThan(0.75);
    });
  });

  it('mantém mesas sem relação abaixo do limiar', () => {
    const result = scoreTableDuplicate(base, {
      id: 'b',
      title: 'Corrida espacial de robôs',
      description: 'Competição leve em Marte.',
      systemId: 'system-b',
      sourceUrl: null,
    });
    expect(result.score).toBeLessThan(0.35);
  });

  describe('título igual após artigo + mesmo GM', () => {
    it('normaliza artigo inicial (a/o/as/os) e acento', () => {
      expect(titleKey('A MALDIÇÃO DE STRAHD')).toBe(titleKey('Maldição de Strahd'));
      expect(titleKey('Os Ossos da Eternidade')).toBe('ossos da eternidade');
    });

    it('qualifica com descrição vazia quando título e GM batem (repost)', () => {
      const result = scoreTableDuplicate(
        { ...base, title: 'Maldição de Strahd', description: '', gmKeys: ['name:mestre a'] },
        { ...base, id: 'b', title: 'A maldição de Strahd', description: 'Campanha de terror gótico.', gmKeys: ['name:mestre a'] },
      );
      expect(result.signals.same_title_and_gm).toBe(true);
      expect(result.score).toBeGreaterThanOrEqual(0.75);
    });

    it('não qualifica quando o GM diverge', () => {
      const result = scoreTableDuplicate(
        { ...base, title: 'Maldição de Strahd', description: '', gmKeys: ['name:mestre a'] },
        { ...base, id: 'b', title: 'A maldição de Strahd', description: '', gmKeys: ['name:mestre b'] },
      );
      expect(result.signals.same_title_and_gm).toBe(false);
      expect(result.score).toBeLessThan(0.75);
    });

    it('números de série (Mesa 1 / Mesa 2) nunca entram pela regra', () => {
      const description = 'Sessões investigativas em Boston, década de 1920.';
      const result = scoreTableDuplicate(
        { ...base, title: 'Noites em Boston (Mesa 1)', description, gmKeys: ['name:mestre a'] },
        { ...base, id: 'b', title: 'Noites em Boston (Mesa 2)', description, gmKeys: ['name:mestre a'] },
      );
      expect(result.signals.same_title_and_gm).toBe(false);
    });
  });

  describe('pares de tabela (arquivada entra como alvo; arquivada x arquivada não)', () => {
    it('ignora par arquivada x arquivada mesmo com score alto', () => {
      const pairs = [{
        left: row({ id: 'a', title: 'Ecos Bastardos', description: 'Aventura de horror.', archived: true, gm_id: 'gm-1' }),
        right: row({ id: 'b', title: 'Ecos Bastardos', description: 'Aventura de horror.', archived: true, gm_id: 'gm-1' }),
      }];
      expect(buildTableCandidates(pairs)).toEqual([]);
    });

    it('marca par arquivada x visível com mesmo título e GM', () => {
      const pairs = [{
        left: row({ id: 'a', title: 'Maldição de Strahd', archived: true, actual_gm_name: 'Mestre A' }),
        right: row({ id: 'b', title: 'A maldição de Strahd', description: 'Texto novo.', actual_gm_name: 'Mestre A' }),
      }];
      const out = buildTableCandidates(pairs);
      expect(out).toHaveLength(1);
      expect(out[0]?.score).toBeGreaterThanOrEqual(0.75);
    });

    it('divulgador (announcer) com mestres diferentes e mesmo gm_id do painel: título igual não vira par', () => {
      // Divulgador publica pelo painel: gm_id e nome de perfil são dele, não do mestre.
      const pairs = [{
        // Mesmo nome de exibição por mesa nos dois lados: a chave não pode vir do nome do perfil/override do divulgador.
        left: row({ id: 'a', title: 'Maldição de Strahd', description: null, publisher_role: 'announcer', gm_id: 'gm-divulgador', actual_gm_name: 'Ana', master_display_name: 'Divulgador' }),
        right: row({ id: 'b', title: 'Maldição de Strahd', description: null, publisher_role: 'announcer', gm_id: 'gm-divulgador', actual_gm_name: 'Bruno', master_display_name: 'Divulgador' }),
      }];
      expect(buildTableCandidates(pairs)).toEqual([]);
    });

    it('mestre publicando com mesmo gm_id e mesmo título continua gerando par (descrições vazias)', () => {
      const pairs = [{
        left: row({ id: 'a', title: 'Maldição de Strahd', description: null, publisher_role: 'gm', gm_id: 'gm-1' }),
        right: row({ id: 'b', title: 'Maldição de Strahd', description: null, publisher_role: 'gm', gm_id: 'gm-1' }),
      }];
      const out = buildTableCandidates(pairs);
      expect(out).toHaveLength(1);
      expect(out[0]?.signals_json.same_title_and_gm).toBe(true);
    });

    it('mesa nova de "Não é duplicata" x arquivada da mesma mensagem: par decidido, não vira pendente', async () => {
      const { separateTableSourceId } = await import('../discord/separateTableSourceId.js');
      const messageId = '6f1d2c3a-0000-4000-8000-000000000001';
      const pairs = [{
        left: row({ id: 'a', title: 'Maldição de Strahd', archived: true, source_id: messageId, actual_gm_name: 'Mestre A' }),
        right: row({ id: 'b', title: 'Maldição de Strahd', actual_gm_name: 'Mestre A', source_id: separateTableSourceId(messageId) }),
      }];
      expect(buildTableCandidates(pairs)).toEqual([]);
    });

    it('mesa nova x original da mesma mensagem continua sem pendência mesmo com a original desarquivada', async () => {
      const { separateTableSourceId } = await import('../discord/separateTableSourceId.js');
      const messageId = '6f1d2c3a-0000-4000-8000-000000000002';
      const pairs = [{
        left: row({ id: 'a', title: 'Maldição de Strahd', archived: false, source_id: messageId, actual_gm_name: 'Mestre A' }),
        right: row({ id: 'b', title: 'Maldição de Strahd', actual_gm_name: 'Mestre A', source_id: separateTableSourceId(messageId) }),
      }];
      expect(buildTableCandidates(pairs)).toEqual([]);
    });
  });

  describe('série numerada não vira duplicata, nem pelo score base', () => {
    it('isNumberedSeries reconhece só número diferente', () => {
      expect(isNumberedSeries('Noites em Boston (Mesa 1)', 'Noites em Boston (Mesa 2)')).toBe(true);
      expect(isNumberedSeries('Noites em Boston', 'Noites em Boston')).toBe(false);
      expect(isNumberedSeries('Noites em Boston (Mesa 1)', 'Noites em Nova York (Mesa 1)')).toBe(false);
      // Artigo inicial não pode esconder a série: titleKey dos dois lados antes de comparar.
      expect(isNumberedSeries('A Maldição da Lua 1', 'Maldição da Lua 2')).toBe(true);
    });

    it('texto idêntico com número diferente fica abaixo do limiar', () => {
      const description = 'Sessões investigativas em Boston, década de 1920.';
      const result = scoreTableDuplicate(
        { ...base, title: 'Noites em Boston (Mesa 1)', description, gmKeys: ['name:mestre a'] },
        { ...base, id: 'b', title: 'Noites em Boston (Mesa 2)', description, gmKeys: ['name:mestre a'] },
      );
      expect(result.score).toBeLessThan(0.75);
    });

    it('artigo inicial diferente com número diferente fica abaixo do limiar', () => {
      const description = 'Investigação de horror gótico na Transilvânia.';
      const result = scoreTableDuplicate(
        { ...base, title: 'A Maldição da Lua 1', description, systemId: 'sys-1', gmKeys: ['name:mestre a'] },
        { ...base, id: 'b', title: 'Maldição da Lua 2', description, systemId: 'sys-1', gmKeys: ['name:mestre a'] },
      );
      expect(result.score).toBeLessThan(0.75);
    });

    it('mesma source_url entre duas mesas continua sendo identidade mesmo em série', () => {
      const result = scoreTableDuplicate(
        { ...base, title: 'A Maldição da Lua 1', sourceUrl: 'https://forms.example/x' },
        { ...base, id: 'b', title: 'Maldição da Lua 2', sourceUrl: 'https://forms.example/x' },
        { sourceUrlIsIdentity: true },
      );
      expect(result.score).toBeGreaterThanOrEqual(0.75);
    });
  });

  describe('rascunho x rascunho (pares gravados em discord_duplicate_candidates)', () => {
    const draftRow = (caseId: string, title: string, rawGm: string) => ({
      parse_case_id: caseId,
      draft_id: `draft-${caseId}`,
      normalized_payload: { table: { title, description: '', raw_gm_name: rawGm } },
      parsed_payload: null,
    });

    it('casa dois rascunhos pendentes do mesmo título e GM, nos dois sentidos', () => {
      const out = buildDraftPairCandidates([
        draftRow('case-a', 'Miasma - RPG', 'Mestre E'),
        draftRow('case-b', 'Miasma - RPG', 'Mestre E'),
      ]);
      expect(out).toHaveLength(2);
      expect(out.map((p) => [p.parse_case_id, p.candidate_case_id])).toEqual([['case-a', 'case-b'], ['case-b', 'case-a']]);
      expect(out[0]?.signals_json.source).toBe('draft_scan');
    });

    it('divulgador igual com mestres diferentes não casa (GM é raw_gm_name ?? author_name, uma chave só)', () => {
      const withAuthor = (caseId: string, rawGm: string) => ({
        parse_case_id: caseId,
        draft_id: `draft-${caseId}`,
        normalized_payload: { table: { title: 'Miasma - RPG', description: '', raw_gm_name: rawGm }, source: { author_name: 'Divulgador' } },
        parsed_payload: null,
      });
      expect(buildDraftPairCandidates([withAuthor('case-a', 'Mestre A'), withAuthor('case-b', 'Mestre B')])).toEqual([]);
    });

    it('não casa rascunhos de séries numeradas', () => {
      const out = buildDraftPairCandidates([
        draftRow('case-a', 'Noites em Boston (Mesa 1)', 'Mestre E'),
        draftRow('case-b', 'Noites em Boston (Mesa 2)', 'Mestre E'),
      ]);
      expect(out).toEqual([]);
    });

    it('sinaliza dois rascunhos pendentes idênticos sem GM (texto igual, nenhuma mesa no banco)', () => {
      const same = (caseId: string) => ({
        parse_case_id: caseId,
        draft_id: `draft-${caseId}`,
        normalized_payload: { table: { title: 'Miasma - RPG', description: 'Campanha de terror cósmico em Lisboa.' } },
        parsed_payload: null,
      });
      const out = buildDraftPairCandidates([same('case-a'), same('case-b')]);
      expect(out.map((p) => [p.parse_case_id, p.candidate_case_id])).toEqual([['case-a', 'case-b'], ['case-b', 'case-a']]);
    });

    it('decisão do admin em A-B bloqueia o par nos dois sentidos', () => {
      const decided = new Set([draftPairKey('draft-case-b', 'draft-case-a')]);
      expect(buildDraftPairCandidates([draftRow('case-a', 'Miasma - RPG', 'Mestre E'), draftRow('case-b', 'Miasma - RPG', 'Mestre E')], decided)).toEqual([]);
    });

    it('decisão sobrevive a parse_case novo do mesmo rascunho (chave é o draft, não o case)', () => {
      const decided = new Set([draftPairKey('draft-case-a', 'draft-case-b')]);
      const rowsAfterReparse = [draftRow('case-a2', 'Miasma - RPG', 'Mestre E'), draftRow('case-b', 'Miasma - RPG', 'Mestre E')]
        .map((r) => ({ ...r, draft_id: r.parse_case_id === 'case-a2' ? 'draft-case-a' : r.draft_id }));
      expect(buildDraftPairCandidates(rowsAfterReparse, decided)).toEqual([]);
    });
  });

  describe('fatiamento dos INSERTs em lotes (limite de 65535 parâmetros)', () => {
    it('divide em lotes de INSERT_BATCH_SIZE sem perder nem repetir linha', () => {
      const rows = Array.from({ length: INSERT_BATCH_SIZE * 2 + 1 }, (_, index) => index);
      const chunks = chunkRows(rows);
      expect(chunks.map((chunk) => chunk.length)).toEqual([INSERT_BATCH_SIZE, INSERT_BATCH_SIZE, 1]);
      expect(chunks.flat()).toEqual(rows);
      expect(chunkRows([])).toEqual([]);
    });
  });

  describe('rascunho x mesa (inclui arquivada e GM do rascunho)', () => {
    const draftRow = (title: string, rawGm: string) => ({
      parse_case_id: 'case-1',
      draft_id: 'draft-1',
      normalized_payload: { table: { title, description: '', raw_gm_name: rawGm } },
      parsed_payload: null,
    });

    it('casa rascunho com mesa arquivada de mesmo título e GM', () => {
      const out = buildDraftCandidates(
        [draftRow('Dungeons of Drakkenheim', 'Mestre C')],
        [row({ id: 'table-1', title: 'Dungeons of Drakkenheim', archived: true, actual_gm_name: 'Mestre C' })],
      );
      expect(out).toHaveLength(1);
      expect(out[0]?.table_id).toBe('table-1');
      expect(out[0]?.candidate_parse_case_id).toBe('case-1');
    });

    it('decisão mesa x rascunho sobrevive a parse_case novo do mesmo rascunho (chave é table + draft)', () => {
      const decided = new Set([tableDraftKey('table-1', 'draft-1')]);
      const reparsed = { ...draftRow('Dungeons of Drakkenheim', 'Mestre C'), parse_case_id: 'case-2' };
      const tables = [row({ id: 'table-1', title: 'Dungeons of Drakkenheim', archived: true, actual_gm_name: 'Mestre C' })];
      expect(buildDraftCandidates([reparsed], tables, decided)).toEqual([]);
      // Sem decisão, o mesmo case novo volta a ser candidato (rascunho ainda não revisado continua marcado).
      expect(buildDraftCandidates([reparsed], tables)).toHaveLength(1);
    });

    it('não casa rascunho com mesa de título igual e GM diferente sem outro sinal', () => {
      const out = buildDraftCandidates(
        [draftRow('Dungeons of Drakkenheim', 'Mestre C')],
        [row({ id: 'table-1', title: 'Dungeons of Drakkenheim', archived: false, actual_gm_name: 'Mestre D' })],
      );
      expect(out).toEqual([]);
    });
  });
});

