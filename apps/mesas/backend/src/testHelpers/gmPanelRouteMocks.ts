import express from 'express';
import type { Mock } from 'vitest';
import { vi } from 'vitest';
import gmPanelRoutes from '../routes/gmPanel.js';

// Mocks compartilhados das suítes da rota gmPanel (PUT /api/v1/gm/tables/:id).
// vi.mock resolve caminhos relativos a este arquivo; daqui ('../db', '../services/...')
// os módulos são os mesmos que as suítes em src/routes enxergam. Importar este helper
// ANTES de '../db' e de gmPanel.js nas suítes. O mock de auth fica em cada suíte,
// porque cada uma muda o papel do usuário.

vi.mock('../db', () => ({
  db: {
    selectFrom: vi.fn(),
    updateTable: vi.fn(),
    transaction: vi.fn(),
  },
}));
vi.mock('../repositories/tableRepository', () => ({
  TableRepository: {
    createTableWithRelations: vi.fn(),
    findById: vi.fn(),
    findByIdAndGm: vi.fn(),
    findContactsByTableId: vi.fn().mockResolvedValue([]),
    findSchedulesByTableId: vi.fn().mockResolvedValue([]),
    updateTableWithRelations: vi.fn(),
  },
}));
vi.mock('../services/tableService', () => ({
  TableService: {
    isDdalEligibleSystem: vi.fn().mockResolvedValue(true),
    validateVttPlatform: vi.fn().mockResolvedValue(null),
    validateCommunicationPlatform: vi.fn().mockResolvedValue({ id: null, legacy: null }),
  },
}));
vi.mock('../services/benchmarkService', () => ({ BenchmarkService: {} }));
vi.mock('../services/activityLogger', () => ({ logActivity: vi.fn() }));
vi.mock('../services/adminNotifications', () => ({ notifyAdmins: vi.fn() }));
vi.mock('../services/actorNameResolver', () => ({ resolveActorName: vi.fn().mockResolvedValue('Admin Teste') }));

export function mockChain(overrides: Record<string, Mock> = {}) {
  const methods = ['select', 'selectAll', 'where', 'returning', 'set', 'execute', 'executeTakeFirst', 'executeTakeFirstOrThrow'];
  const chain: Record<string, Mock> = {};
  for (const m of methods) {
    chain[m] = vi.fn().mockReturnThis();
  }
  return Object.assign(chain, overrides);
}

export function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/v1/gm', gmPanelRoutes);
  return app;
}
