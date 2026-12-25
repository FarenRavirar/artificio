import { useLocation } from 'react-router';
import { isFeedbackHiddenPath } from './feedbackVisibility';

interface FeedbackButtonProps {
  onOpen: () => void;
}

/* Flutuante só acima de 860px, que é o breakpoint do menu do Header (spec 108 §5). Abaixo
   disso a ação está no painel do menu. `sm:` continua dando o rótulo no desktop pequeno. */
export const FeedbackButton = ({ onOpen }: FeedbackButtonProps) => {
  const location = useLocation();

  if (isFeedbackHiddenPath(location.pathname)) {
    return null;
  }

  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label="Reportar problema ou sugerir melhoria"
      title="Reportar problema ou sugerir melhoria"
      className="fixed bottom-4 right-4 z-[900] hidden [@media(width>860px)]:flex h-10 w-10 items-center justify-center gap-1.5 rounded-full border border-[var(--line)] bg-[var(--surface-strong)] text-xs font-semibold text-[var(--fg)] shadow-md transition-colors hover:bg-[var(--surface-subtle)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--artificio-focus)] sm:h-auto sm:w-auto sm:px-3 sm:py-2"
    >
      <span aria-hidden="true">💬</span>
      <span className="hidden sm:inline">Reportar / Sugerir</span>
    </button>
  );
};
