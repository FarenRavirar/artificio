// Só tipo, para o compilador do pacote. `import.meta.env` é injetado pelo Vite e
// pode não existir (Node puro). Não é emitido no dist.
interface ImportMeta {
  readonly env?: { readonly VITE_ACCOUNTS_URL?: string };
}
