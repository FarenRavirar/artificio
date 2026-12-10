/**
 * Roda `fn` em cada item, um depois do outro, e devolve os resultados na mesma ordem.
 *
 * Sequencial de propósito: os itens dividem transação, limite de parâmetros ou coalescência, e
 * Promise.all quebraria isso. Uma rejeição interrompe a cadeia (os seguintes não rodam), como um
 * `for` com `await` faria.
 */
export function mapSequentially<T, R>(items: readonly T[], fn: (item: T) => Promise<R>): Promise<R[]> {
  return items.reduce<Promise<R[]>>(
    (chain, item) => chain.then(async (results) => [...results, await fn(item)]),
    Promise.resolve([]),
  );
}
