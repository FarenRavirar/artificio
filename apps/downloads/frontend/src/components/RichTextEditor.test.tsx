import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RichTextEditor } from './RichTextEditor';

// ProseMirror consulta geometria de seleção; jsdom não implementa layout.
// Stubs neutros permitem exercitar comandos/HTML sem fingir coordenadas reais.
beforeAll(() => {
  const emptyRect = { top: 0, right: 0, bottom: 0, left: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) };
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => document.body });
  Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [] });
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => emptyRect });
  Object.defineProperty(HTMLElement.prototype, 'getClientRects', { configurable: true, value: () => [] });
});

describe('RichTextEditor', () => {
  it('carrega conteúdo inicial', async () => {
    render(<RichTextEditor value="<p>Descrição <strong>inicial</strong></p>" onChange={vi.fn()} />);

    const editor = await screen.findByRole('textbox', { name: 'Descrição rica' });
    expect(editor).toHaveTextContent('Descrição inicial');
    expect(editor.querySelector('strong')).toHaveTextContent('inicial');
  });

  it('toolbar aplica marca de negrito', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<RichTextEditor value="" onChange={onChange} />);

    const editor = await screen.findByRole('textbox', { name: 'Descrição rica' });
    await user.click(editor);
    await user.keyboard('forte');
    // Seleciona a palavra digitada e aplica o negrito à seleção. Não depende da marca
    // armazenada para a próxima tecla: o toggle com cursor vazio ficava à mercê de um
    // sync assíncrono da seleção do ProseMirror (jsdom), que ora zerava a marca antes
    // da primeira letra (CI: recebido <p><strong>orte</strong></p>) ora depois.
    const texto = editor.querySelector('p')!.firstChild!;
    const intervalo = document.createRange();
    intervalo.setStart(texto, 0);
    intervalo.setEnd(texto, 5);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(intervalo);
    document.dispatchEvent(new Event('selectionchange'));
    await user.click(screen.getByRole('button', { name: 'Negrito' }));

    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith(expect.stringContaining('<strong>forte</strong>')));
  });

  it('aria-pressed do Negrito acompanha a marca ativa sem mudar o HTML', async () => {
    const user = userEvent.setup();
    render(<RichTextEditor value="" onChange={vi.fn()} />);

    const editor = await screen.findByRole('textbox', { name: 'Descrição rica' });
    await user.click(editor);
    const htmlAntes = editor.innerHTML;
    const negrito = screen.getByRole('button', { name: 'Negrito' });
    expect(negrito).toHaveAttribute('aria-pressed', 'false');

    await user.click(negrito);
    await waitFor(() => expect(negrito).toHaveAttribute('aria-pressed', 'true'));
    expect(editor.innerHTML).toBe(htmlAntes);

    await user.click(negrito);
    await waitFor(() => expect(negrito).toHaveAttribute('aria-pressed', 'false'));
    expect(editor.innerHTML).toBe(htmlAntes);
  });

  it('onChange emite HTML editado', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<RichTextEditor value="" onChange={onChange} />);

    const editor = await screen.findByRole('textbox', { name: 'Descrição rica' });
    await user.click(editor);
    await user.type(editor, 'Novo conteúdo');

    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith('<p>Novo conteúdo</p>'));
  });

  it('sanitiza conteúdo inicial hostil antes de emitir', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const hostil = '<p>ok</p><script>window.__xss = 1</script><img src="x" onerror="window.__xss = 2"><a href="javascript:window.__xss = 3">link</a>';
    render(<RichTextEditor value={hostil} onChange={onChange} />);

    const editor = await screen.findByRole('textbox', { name: 'Descrição rica' });
    expect(editor.querySelector('script')).toBeNull();
    await user.click(editor);
    await user.type(editor, 'x');

    await waitFor(() => expect(onChange).toHaveBeenCalled());
    const emitido = onChange.mock.calls.at(-1)?.[0] as string;
    expect(emitido).not.toMatch(/<script/i);
    expect(emitido).not.toMatch(/onerror/i);
    expect(emitido).not.toMatch(/javascript:/i);
  });

  it('remove src data: de imagem inserida pela toolbar antes de emitir', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    // setImage não valida esquema: só a sanitização impede o data: de sair no HTML.
    const prompt = vi.spyOn(window, 'prompt').mockReturnValueOnce('data:image/svg+xml;base64,PHN2Zy8+').mockReturnValueOnce('');
    render(<RichTextEditor value="" onChange={onChange} />);

    const editor = await screen.findByRole('textbox', { name: 'Descrição rica' });
    await user.click(editor);
    await user.click(screen.getByRole('button', { name: 'Imagem' }));

    await waitFor(() => expect(onChange).toHaveBeenCalled());
    const emitido = onChange.mock.calls.at(-1)?.[0] as string;
    expect(emitido).toContain('<img');
    expect(emitido).not.toContain('data:');
    prompt.mockRestore();
  });

  it('preserva <br> de quebra de linha no round-trip (carregar e editar)', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<RichTextEditor value="<p>Linha 1<br>Linha 2</p>" onChange={onChange} />);

    const editor = await screen.findByRole('textbox', { name: 'Descrição rica' });
    await user.click(editor);
    await user.type(editor, 'x');

    await waitFor(() => expect(onChange).toHaveBeenCalled());
    const emitido = onChange.mock.calls.at(-1)?.[0] as string;
    expect(emitido).toMatch(/Linha 1<br\s*\/?>Linha 2/);
  });
});
