// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import { ImportAnalysisProgress } from './ImportAnalysisProgress';

const result = { total: 10, inserted: 7, updated: 2, ignored: 0, failed: 0, auto_parse: null };

describe('ImportAnalysisProgress', () => {
  it('mostra importadas/atualizadas, progresso acessível e a nota de saída', () => {
    render(<ImportAnalysisProgress result={result} progress={{ done: 3, total: 10 }} />);

    expect(screen.getByText('Importadas')).toBeInTheDocument();
    expect(screen.getByText('7')).toBeInTheDocument();
    expect(screen.getByText('Atualizadas')).toBeInTheDocument();

    const bar = screen.getByRole('progressbar', { name: 'Progresso da análise' });
    expect(bar).toHaveAttribute('aria-valuemin', '0');
    expect(bar).toHaveAttribute('aria-valuemax', '10');
    expect(bar).toHaveAttribute('aria-valuenow', '3');

    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(status).toHaveTextContent('Analisando 3 de 10 mensagens');
    expect(screen.getByText(/Pode sair desta tela/)).toBeInTheDocument();
  });

  it('antes do primeiro progresso: barra sem valor e texto genérico', () => {
    render(<ImportAnalysisProgress result={result} progress={null} />);

    const bar = screen.getByRole('progressbar');
    expect(bar).not.toHaveAttribute('aria-valuenow');
    expect(screen.getByRole('status')).toHaveTextContent('Analisando mensagens...');
  });
});
