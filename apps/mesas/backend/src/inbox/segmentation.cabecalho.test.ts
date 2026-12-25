import { describe, expect, it } from 'vitest';
import { segmentAnnouncementBlocks } from './segmentation.js';

const CABECALHO_1 = 'Mestre Um, Ícone de cargo, Narradores — 20:10';
const CABECALHO_2 = 'Mestre Dois, Ícone de cargo, Narradores — 21:10';

describe('segmentAnnouncementBlocks: linhas de agenda não viram cabeçalho de autor', () => {
  it.each(['Sextas — 20:00', 'Sábados — 20:00', 'Domingos — 18:00', 'Seg — 20:00', 'Qui — 21:00'])(
    'mantém a linha de agenda "%s" dentro do anúncio',
    (linhaAgenda) => {
      const texto = [
        CABECALHO_1,
        'Título: Mesa A',
        'Dias e horários:',
        linhaAgenda,
        'Vagas: 4',
        '',
        CABECALHO_2,
        'Título: Mesa B',
      ].join('\n');

      const blocos = segmentAnnouncementBlocks(texto);

      expect(blocos).toHaveLength(2);
      expect(blocos[0].authorName).toBe('Mestre Um');
      expect(blocos[0].text).toContain(linhaAgenda);
    },
  );

  it('cabeçalho de autor real continua sendo reconhecido', () => {
    const blocos = segmentAnnouncementBlocks([CABECALHO_1, 'Título: Mesa A', '', CABECALHO_2, 'Título: Mesa B'].join('\n'));

    expect(blocos.map((b) => b.authorName)).toEqual(['Mestre Um', 'Mestre Dois']);
  });

  it('linha com milhares de espaços antes de "—" conclui rápido (sem backtracking quadrático)', () => {
    const texto = `Título: Mesa A\n${' '.repeat(30000)}— sem horário\nVagas: 4`;

    const inicio = performance.now();
    segmentAnnouncementBlocks(texto);
    const duracaoMs = performance.now() - inicio;

    expect(duracaoMs).toBeLessThan(1000);
  });
});
