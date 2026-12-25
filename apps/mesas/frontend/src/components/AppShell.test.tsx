// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppShell } from './AppShell';

type ExtraItem = { label: string; onSelect: () => void };
const ultimoHeader: { props?: { menuExtraItems?: ExtraItem[] } } = {};

// O Header real vem de `packages/ui` e tem sessão/auth por dentro. Aqui só importa o
// contrato que o AppShell lhe passa: os itens extras do menu.
vi.mock('@artificio/ui', () => ({
  Footer: () => null,
  Header: (props: { menuExtraItems?: ExtraItem[] }) => {
    ultimoHeader.props = props;
    return (
      <div>
        {props.menuExtraItems?.map((item) => (
          <button key={item.label} type="button" onClick={item.onSelect}>
            {item.label}
          </button>
        ))}
      </div>
    );
  },
  useChangelogBadge: () => ({ hasNewUpdate: false, markSeen: () => undefined }),
  CHANGELOG_UPDATE_MARKERS: { mesas: [] },
}));
vi.mock('../contexts/useAuth', () => ({
  useAuth: () => ({ user: null, isLoading: false, logout: () => Promise.resolve() }),
}));
vi.mock('../utils/auth', () => ({ getMesasPublicOrigin: () => 'https://mesas.artificiorpg.com' }));
vi.mock('./HeaderActions', () => ({ HeaderActions: () => null }));
vi.mock('./ChangelogModal', () => ({ ChangelogModal: () => null }));
vi.mock('../features/dev-feedback/FeedbackModal', () => ({
  FeedbackModal: ({ onClose }: { onClose: () => void }) => (
    <div role="dialog" aria-label="Feedback">
      <button type="button" onClick={onClose}>
        fechar-feedback
      </button>
    </div>
  ),
}));

afterEach(() => {
  ultimoHeader.props = undefined;
});

function montar(rota: string) {
  return render(
    <MemoryRouter initialEntries={[rota]}>
      <AppShell>
        <p>conteúdo</p>
      </AppShell>
    </MemoryRouter>,
  );
}

// Dentro do AppShell, para o teste trocar de rota sem depender de URL externa.
function Navegador() {
  const navegar = useNavigate();
  return (
    <>
      <button type="button" onClick={() => navegar('/login')}>ir-login</button>
      <button type="button" onClick={() => navegar('/catalogo')}>ir-catalogo</button>
    </>
  );
}

const botaoFlutuante = () =>
  screen.getByRole('button', { name: 'Reportar problema ou sugerir melhoria' });

describe('AppShell — Reportar / Sugerir (spec 108 §5)', () => {
  it('o item do menu abre o modal de feedback', () => {
    montar('/catalogo');

    fireEvent.click(screen.getByRole('button', { name: 'Reportar / Sugerir' }));

    expect(screen.getByRole('dialog', { name: 'Feedback' })).not.toBeNull();
  });

  it('o botão flutuante também abre o modal, e fechar o tira da tela', () => {
    montar('/catalogo');

    fireEvent.click(botaoFlutuante());
    expect(screen.getByRole('dialog', { name: 'Feedback' })).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'fechar-feedback' }));
    expect(screen.queryByRole('dialog', { name: 'Feedback' })).toBeNull();
  });

  it('em /login não há item de menu nem botão flutuante', () => {
    montar('/login');

    expect(ultimoHeader.props?.menuExtraItems).toBeUndefined();
    expect(screen.queryByRole('button', { name: 'Reportar / Sugerir' })).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Reportar problema ou sugerir melhoria' }),
    ).toBeNull();
  });

  it('modal aberto some ao entrar em /login e não reabre ao voltar', () => {
    render(
      <MemoryRouter initialEntries={['/catalogo']}>
        <AppShell>
          <Navegador />
        </AppShell>
      </MemoryRouter>,
    );

    fireEvent.click(botaoFlutuante());
    expect(screen.getByRole('dialog', { name: 'Feedback' })).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'ir-login' }));
    expect(screen.queryByRole('dialog', { name: 'Feedback' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'ir-catalogo' }));
    expect(screen.queryByRole('dialog', { name: 'Feedback' })).toBeNull();
  });
});
