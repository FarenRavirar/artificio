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

  it('com mensagens novas: mantém o grid de resultado', () => {
    render(<ImportResultGrid result={{ total: 5, inserted: 2, updated: 0, ignored: 0, failed: 0, auto_parse: null }} />);

    expect(screen.queryByText(/Nenhuma mensagem nova/)).not.toBeInTheDocument();
    expect(screen.getByText('Importação concluída')).toBeInTheDocument();
    expect(screen.getByText('Importadas')).toBeInTheDocument();
  });
});
