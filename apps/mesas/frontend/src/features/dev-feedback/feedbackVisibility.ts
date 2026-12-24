/* Rotas sem o botão nem a entrada de menu de feedback. Fica fora do componente porque o
   AppShell e o FeedbackButton usam a MESMA regra (spec 108 §5). */
const HIDDEN_PATHS = ['/login'];

export const isFeedbackHiddenPath = (pathname: string) => HIDDEN_PATHS.includes(pathname);
