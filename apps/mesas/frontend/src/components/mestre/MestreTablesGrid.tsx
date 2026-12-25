import { TableCardComponent } from '../TableCard';
import type { TableCard } from '../../types/tables';

interface Props {
  tables: TableCard[];
}

/* `.tables-grid` é `repeat(auto-fill, minmax(320px, 1fr))` sobre um conteúdo de até 1152px
   (`--page-max` 1200px menos o padding de 24px de cada lado) com gap de 2rem: 3 colunas de
   ~363px a partir de 1200px de viewport. O `sizes` do catálogo (280px) subestimaria isso. */
const MESTRE_COVER_SIZES = '(min-width: 1200px) 370px, (min-width: 768px) 50vw, 100vw';

export function MestreTablesGrid({ tables }: Props) {
  if (tables.length === 0) return null;

  return (
    <div className="tables-grid">
      {tables.map((t) => (
        <TableCardComponent key={t.id} table={t} coverSizes={MESTRE_COVER_SIZES} />
      ))}
    </div>
  );
}
