interface ImportOptionTogglesProps {
  readonly acceptPaidTables: boolean;
  readonly onAcceptPaidTablesChange: (value: boolean) => void;
  readonly requireExplicitContact: boolean;
  readonly onRequireExplicitContactChange: (value: boolean) => void;
}

/** Opções de importação compartilhadas por JSON e texto colado (spec 108 R2). */
export function ImportOptionToggles({
  acceptPaidTables, onAcceptPaidTablesChange, requireExplicitContact, onRequireExplicitContactChange,
}: ImportOptionTogglesProps) {
  return (
    <>
      <label className="flex items-center gap-2 text-sm text-[var(--fg)] cursor-pointer select-none">
        <input
          type="checkbox"
          checked={acceptPaidTables}
          onChange={(e) => onAcceptPaidTablesChange(e.target.checked)}
          className="h-4 w-4 accent-blue-600"
        />
        Incluir mesas pagas na importação
      </label>
      {!acceptPaidTables && (
        <p className="text-[var(--fg-muted)] text-xs">
          Mesas identificadas como pagas serão ignoradas (não viram rascunho).
        </p>
      )}

      <label className="flex items-center gap-2 text-sm text-[var(--fg)] cursor-pointer select-none">
        <input
          type="checkbox"
          checked={requireExplicitContact}
          onChange={(e) => onRequireExplicitContactChange(e.target.checked)}
          className="h-4 w-4 accent-blue-600"
        />
        Importar só mesas com contato confirmado
      </label>
      {requireExplicitContact && (
        <p className="text-[var(--fg-muted)] text-xs">
          Mesas sem contato explícito (Discord, WhatsApp, formulário etc.) publicado no anúncio serão ignoradas.
        </p>
      )}
    </>
  );
}
