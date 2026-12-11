import { describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';

// Trava o override `unzipper@<0.12.4` (pnpm-workspace.yaml, GHSA-2756-j7rr-9464):
// `exceljs` lê xlsx pelo `unzipper` (`load`), e o export só escreve. Sem este
// teste, uma troca de versão do unzipper quebraria a leitura sem falhar a build.
describe('exceljs: escrita e leitura de xlsx (unzipper)', () => {
  it('escreve um glossário e lê de volta com as mesmas células', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Glossario');
    ws.addRow(['termo', 'traducao']);
    ws.addRow(['Mestre de Jogo', 'Game Master']);

    const buffer = await wb.xlsx.writeBuffer();
    const lido = new ExcelJS.Workbook();
    await lido.xlsx.load(buffer);

    const lida = lido.getWorksheet('Glossario');
    expect(lida?.getCell('A1').value).toBe('termo');
    expect(lida?.getCell('B1').value).toBe('traducao');
    expect(lida?.getCell('A2').value).toBe('Mestre de Jogo');
    expect(lida?.getCell('B2').value).toBe('Game Master');
  });

  it('rejeita xlsx cortado (cabeçalho zip sem corpo), em vez de devolver planilha vazia', async () => {
    // A tipagem de `load(buffer)` do exceljs não casa com o Buffer do node neste
    // workspace; o `as never` fica só na entrada do `load`.
    const cortado = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);

    const lido = new ExcelJS.Workbook();
    await expect(lido.xlsx.load(cortado as never)).rejects.toThrow();
  });
});
