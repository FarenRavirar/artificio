import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { segmentAnnouncementBlocks, segmentAnnouncements } from '../segmentation.js';
import { normalizeLooseText } from '../normalizeLooseText.js';
import { textToRawMessage } from '../adapters/textToRawMessage.js';
import { parseDiscordAnnouncement, stripNullBytes } from '../../discord/parseDiscordAnnouncement.js';

// Spec 108 §7.6 aceite 1: fixture ANONIMIZADA de 7 anúncios no formato do
// export de texto do Discord (cabeçalho "Autor — HH:MM", rodapé do bot Dyno,
// "» Título:", placeholder "Imagem"). Nomes, títulos e links são fictícios.
const FIXTURE_PATH = path.join(fileURLToPath(new URL('.', import.meta.url)), 'fixtures/texto-colado-sete-anuncios.txt');

const EXPECTED_AUTHORS = ['Autor Um', 'Autor Dois', 'Autor Tres', 'Autor Quatro', 'Autor Cinco', 'Autor Seis', 'Autor Sete'];

function loadBlocks() {
  return segmentAnnouncementBlocks(readFileSync(FIXTURE_PATH, 'utf-8'));
}

describe('adaptador de texto (spec 108 R3) sobre a fixture de 7 anúncios', () => {
  it('separa os 7 anúncios, um bloco por mensagem, incluindo os que começam com "» Título"', () => {
    expect(loadBlocks()).toHaveLength(7);
  });

  it('cada bloco leva o autor do próprio cabeçalho, sem tag e sem "Ícone de cargo"', () => {
    expect(loadBlocks().map((b) => b.authorName)).toEqual(EXPECTED_AUTHORS);
  });

  it('nenhum bloco traz linha de cabeçalho com horário, rodapé de bot, "Imagem" ou instrução do bot', () => {
    for (const block of loadBlocks()) {
      expect(block.text).not.toMatch(/—[^\n]*\d{1,2}:\d{2}\s*$/m);
      expect(block.text).not.toMatch(/Dyno|Postagem de mesa|▬ Reaja com|▬ Para postar/);
      expect(block.text).not.toMatch(/^\s*Imagem\s*$/m);
    }
  });

  it('NFKC: texto em negrito Unicode vira texto comum antes do parser', () => {
    const seven = loadBlocks()[6];
    expect(seven?.text).toContain('Texto de exemplo com acentó');
    expect(seven?.text).toContain('» Título: Mesa Exemplo Sete');
  });

  it('o último anúncio sozinho (sem cabeçalho) continua 1 bloco: o "» Título" depois do ▬ não o parte', () => {
    const seven = loadBlocks()[6];
    expect(seven).toBeDefined();
    expect(segmentAnnouncementBlocks(seven?.text ?? '')).toHaveLength(1);
  });

  it('segmentAnnouncements (texto puro) segue devolvendo os mesmos 7 blocos, sem cabeçalho', () => {
    const texts = segmentAnnouncements(readFileSync(FIXTURE_PATH, 'utf-8'));
    expect(texts).toHaveLength(7);
    expect(texts.every((t) => !t.includes('Autor Um'))).toBe(true);
  });
});

describe('adaptador de texto sem cabeçalho de autor', () => {
  it('"» Título:" separa dois anúncios depois de ▬▬▬, sem autor', () => {
    const blocks = segmentAnnouncementBlocks('» Título: Mesa A\n▬▬▬▬▬▬▬▬\n» Título: Mesa B\nSistema: D&D 5e');
    expect(blocks.map((b) => b.text)).toEqual(['» Título: Mesa A', '» Título: Mesa B\nSistema: D&D 5e']);
    expect(blocks.every((b) => b.authorName === null)).toBe(true);
  });

  it('"» Sistema:" depois de ▬▬▬ NÃO separa: é campo do mesmo anúncio', () => {
    const text = '» Título da mesa: Mesa A\n▬▬▬▬▬▬▬▬\n» Sistema: D&D 5e\n» Vagas Disponíveis: 4';
    expect(segmentAnnouncementBlocks(text)).toHaveLength(1);
  });

  it('"» Título:" sem ▬ separa só quando o anúncio anterior já tem título ou sistema', () => {
    const two = '» Título: Mesa A\nSistema: D&D 5e\n» Título: Mesa B\nSistema: Pathfinder 2e';
    expect(segmentAnnouncementBlocks(two).map((b) => b.text)).toEqual([
      '» Título: Mesa A\nSistema: D&D 5e',
      '» Título: Mesa B\nSistema: Pathfinder 2e',
    ]);
    const onePreamble = '「 Texto de abertura sem campo 」\n» Título: Mesa A\nSistema: D&D 5e';
    expect(segmentAnnouncementBlocks(onePreamble)).toHaveLength(1);
  });

  it('linha de agenda com horário ("Sexta — 20:00") não vira cabeçalho de autor, nem uma nem duas', () => {
    const one = 'Mesa Solo\nSexta — 20:00\nSistema: D&D 5e\nVagas: 4';
    const two = 'Mesa Solo\nSexta — 20:00\nSábado — 21:00\nSistema: D&D 5e';
    for (const text of [one, two]) {
      const blocks = segmentAnnouncementBlocks(text);
      expect(blocks).toHaveLength(1);
      expect(blocks[0]?.authorName).toBeNull();
      expect(blocks[0]?.text).toContain('Sexta — 20:00');
    }
  });

  it('cabeçalho único vira autor, e o rodapé do bot sai do texto', () => {
    const text = [
      'Autor Solo — 10:00',
      'Mesa Solo Título',
      'Sistema: D&D 5e',
      'Dyno',
      'APP',
      ' — 10:00',
      'Postagem de mesa',
      '▬ Reaja com  para mostrar interesse.',
    ].join('\n');
    const blocks = segmentAnnouncementBlocks(text);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.authorName).toBe('Autor Solo');
    expect(blocks[0]?.text).toContain('Mesa Solo Título');
    expect(blocks[0]?.text).not.toMatch(/Dyno|Postagem|10:00/);
  });

  it('linha com ":" e horário no fim não é cabeçalho de autor', () => {
    const text = 'Dias e horários: Sexta — 20:00\nSistema: Y\nVagas: 4 jogadores';
    const blocks = segmentAnnouncementBlocks(text);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.authorName).toBeNull();
    expect(blocks[0]?.text).toContain('Dias e horários: Sexta — 20:00');
  });
});

describe('textToRawMessage (adaptador antes do motor)', () => {
  it('leva o autor do cabeçalho para discord_author_name, sem id nem horário', () => {
    const message = textToRawMessage('Título: Mesa', undefined, 'Autor Um');
    expect(message.discord_author_name).toBe('Autor Um');
    expect(message.discord_author_id).toBeNull();
  });

  it('sem autor, discord_author_name fica null (caminho antigo preservado)', () => {
    expect(textToRawMessage('Título: Mesa').discord_author_name).toBeNull();
  });
});

describe('motor real (parseDiscordAnnouncement, sem dublê) sobre os 7 blocos', () => {
  it('recusa os 3 de sistema próprio (Autor Dois, Quatro, Seis) e devolve título nos 4 importáveis', () => {
    const drafts = loadBlocks().map((block) => {
      const normalized = normalizeLooseText(stripNullBytes(block.text));
      return parseDiscordAnnouncement(textToRawMessage(normalized, undefined, block.authorName));
    });
    expect(drafts.map((d) => d === null)).toEqual([false, true, false, true, false, true, false]);
    const titles = drafts.filter((d) => d !== null).map((d) => d.table.title);
    expect(titles).toEqual(['Mesa Exemplo UM', 'Mesa Exemplo Tres', 'Mesa Exemplo Cinco', 'Mesa Exemplo Sete']);
    // "44" do cabeçalho "09:44" nunca vira título (bug de 7.2).
    for (const title of titles) {
      expect(title).not.toMatch(/^\d+$/);
    }
  });
});
