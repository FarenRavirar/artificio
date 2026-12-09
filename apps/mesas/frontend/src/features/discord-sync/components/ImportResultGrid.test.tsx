// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import { ImportResultGrid } from './ImportResultGrid';

describe('ImportResultGrid', () => {
  it('sem mensagem nova e sem análise: diz o motivo em vez de zeros', () => {
    render(<ImportResultGrid result={{ total: 5, inserted: 0, updated: 0, ignored: 0, failed: 0, auto_parse: null }} />);

    expect(screen.getByText('Nenhuma mensagem nova: o arquivo já tinha sido importado.')).toBeInTheDocument();
    expect(screen.queryByText('Importadas')).not.toBeInTheDocument();
  });

  it('reimport sem mudança com auto_parse zerado não nulo (formato real do sync com autoParse): diz o motivo', () => {
    render(<ImportResultGrid result={{ total: 5, inserted: 0, updated: 0, ignored: 0, failed: 0, auto_parse: { total: 0, parsed: 0, discarded: 0, ignored: 0, errors: 0 } }} />);

    expect(screen.getByText('Nenhuma mensagem nova: o arquivo já tinha sido importado.')).toBeInTheDocument();
    expect(screen.queryByText('Importação concluída')).not.toBeInTheDocument();
  });

  it('arquivo vazio (total 0) não conta como já importado', () => {
    render(<ImportResultGrid result={{ total: 0, inserted: 0, updated: 0, ignored: 0, failed: 0, auto_parse: null }} />);

    expect(screen.queryByText(/Nenhuma mensagem nova/)).not.toBeInTheDocument();
    expect(screen.getByText('Importação concluída')).toBeInTheDocument();
  });

  it('falhas continuam visíveis mesmo sem mensagem nova', () => {
    render(<ImportResultGrid result={{ total: 5, inserted: 0, updated: 0, ignored: 0, failed: 2, auto_parse: null }} />);

    expect(screen.queryByText(/Nenhuma mensagem nova/)).not.toBeInTheDocument();
    expect(screen.getByText('Falhas')).toBeInTheDocument();
  });

  it('análise com rascunhos não é reimport sem mudança', () => {
    render(<ImportResultGrid result={{ total: 5, inserted: 0, updated: 0, ignored: 0, failed: 0, auto_parse: { total: 2, parsed: 2, discarded: 0, ignored: 0, errors: 0 } }} />);

    expect(screen.queryByText(/Nenhuma mensagem nova/)).not.toBeInTheDocument();
    expect(screen.getByText('Importação concluída')).toBeInTheDocument();
  });

  it('com mensagens novas: mantém o grid de resultado', () => {
    render(<ImportResultGrid result={{ total: 5, inserted: 2, updated: 0, ignored: 0, failed: 0, auto_parse: null }} />);

    expect(screen.queryByText(/Nenhuma mensagem nova/)).not.toBeInTheDocument();
    expect(screen.getByText('Importação concluída')).toBeInTheDocument();
    expect(screen.getByText('Importadas')).toBeInTheDocument();
  });
});
