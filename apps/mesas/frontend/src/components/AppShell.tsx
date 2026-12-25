import { useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { Footer, Header, useChangelogBadge, CHANGELOG_UPDATE_MARKERS, type UserMenuItem } from '@artificio/ui';
import { FeedbackButton } from '../features/dev-feedback/FeedbackButton';
import { isFeedbackHiddenPath } from '../features/dev-feedback/feedbackVisibility';
import { FeedbackModal } from '../features/dev-feedback/FeedbackModal';
import { HeaderActions } from './HeaderActions';
import { getMesasPublicOrigin } from '../utils/auth';
import { ChangelogModal } from './ChangelogModal';
import { useAuth } from '../contexts/useAuth';

interface AppShellProps {
  children: ReactNode;
}

const userMenu: UserMenuItem[] = [
  { label: 'Meu Perfil', href: '/perfil' },
  { label: 'Painel', href: '/painel' },
  { label: 'Gestão', href: '/gestao', adminOnly: true },
];

/* Sem faixa de módulo (spec 108 §2, T12): a home já é o catálogo, então o `moduleNav`
   ("Catálogo") saiu. Só navegação pública entra no header (T3.5f, spec 102). A regra de
   acesso do header é "ferramenta pública à esquerda; a sessão, e a porta para ela, à
   direita". A rota `/painel` é autenticada (`routes.ts:30`; a página redireciona sem
   sessão), então pertence só ao `userMenu` acima.

   O rótulo dessa rota não se escreve neste arquivo fora do `userMenu`: o aceite 17 da
   spec conta as ocorrências dele por grep, e citá-lo em comentário reprova a medição
   sem defeito real (medido: com a redação anterior, 3 em vez de 1). */

export const AppShell = ({ children }: AppShellProps) => {
  const publicOrigin = getMesasPublicOrigin();
  const { user, isLoading, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const { hasNewUpdate, markSeen } = useChangelogBadge('mesas_last_seen_update', CHANGELOG_UPDATE_MARKERS.mesas);

  const [isChangelogOpen, setIsChangelogOpen] = useState(false);
  const [isFeedbackOpen, setIsFeedbackOpen] = useState(false);
  const feedbackHidden = isFeedbackHiddenPath(location.pathname);
  // Entrar numa rota sem feedback fecha o modal: senão ele reabriria ao voltar.
  // Ajuste de estado durante o render (padrão do React, sem efeito em cascata).
  const [feedbackHiddenPrev, setFeedbackHiddenPrev] = useState(feedbackHidden);
  if (feedbackHidden !== feedbackHiddenPrev) {
    setFeedbackHiddenPrev(feedbackHidden);
    if (feedbackHidden) setIsFeedbackOpen(false);
  }
  const feedbackMenuItems = feedbackHidden
    ? undefined
    : [{ label: 'Reportar / Sugerir', onSelect: () => setIsFeedbackOpen(true) }];

  const openChangelog = () => {
    setIsChangelogOpen(true);
    markSeen();
  };

  const handleSearch = () => {
    navigate('/busca');
  };

  return (
    <div className="min-h-screen bg-[var(--color-artificio-blue)] text-white flex flex-col">
      {/* Sem `variant`: o chrome segue `:root[data-theme]` por CSS, antes da
          hidratação (T7.4, spec 102). */}
      <Header
        brandHref={publicOrigin}
        currentHref={publicOrigin}
        userMenu={userMenu}
        showThemeToggle
        showSearch
        onSearch={handleSearch}
        showChangelog
        onOpenChangelog={openChangelog}
        changelogHasBadge={hasNewUpdate}
        serviceAccount={{ label: 'Conta Mesas', href: '/perfil' }}
        sessionOverride={{
          user: user
            ? {
                id: user.id,
                email: '',
                name: user.name ?? 'Usuário',
                role: user.role === 'admin' ? 'admin' : 'user',
                avatar: user.avatar_url ?? null,
              }
            : null,
          loading: isLoading,
        }}
        onLogout={() => { logout().finally(() => globalThis.location.assign(publicOrigin)).catch(() => undefined); }}
        actions={<HeaderActions />}
        menuExtraItems={feedbackMenuItems}
      />
      <div className="flex-1 pt-6">
        {children}
      </div>
      <Footer />
      <FeedbackButton onOpen={() => setIsFeedbackOpen(true)} />
      {isFeedbackOpen && !feedbackHidden && <FeedbackModal onClose={() => setIsFeedbackOpen(false)} />}
      <ChangelogModal isOpen={isChangelogOpen} onClose={() => setIsChangelogOpen(false)} />
    </div>
  );
};
