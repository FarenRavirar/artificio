import type { TableDuplicateDecision } from '../api/tableDuplicatesApi';

// Rótulo em português do status de candidato a duplicata de mesa. Único lugar: painel admin e aba de duplicatas do discord-sync usam este mapa.
export const tableDuplicateStatusLabel: Record<TableDuplicateDecision, string> = {
  candidate: 'Aguardando revisão',
  confirmed_duplicate: 'Confirmada como duplicata',
  rejected_duplicate: 'Rejeitada (não é duplicata)',
  update_existing: 'Marcada p/ atualizar existente',
};
