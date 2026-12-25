import type { Mock } from 'vitest';
import request from 'supertest';
import express, { type Request, type Response, type NextFunction } from 'express';

// Spec 108 §7.5: anunciante sem nome só fica sem mestre com a marca `gm_omitted`
// já salva na linha. O PUT nunca liga a marca pelo payload; nome válido desliga.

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

vi.mock('../middleware/auth', () => ({
  authMiddleware: (req: Request, _res: Response, next: NextFunction) => {
    req.user = { userId: 'admin-1', role: 'admin' };
    next();
  },
}));

import gmPanelRoutes from './gmPanel.js';
import { db } from '../db/index.js';
import { TableRepository } from '../repositories/tableRepository.js';

function mockChain(overrides: Record<string, Mock> = {}) {
  const methods = ['select', 'selectAll', 'where', 'returning', 'set', 'execute', 'executeTakeFirst', 'executeTakeFirstOrThrow'];
  const chain: Record<string, Mock> = {};
  for (const m of methods) {
    chain[m] = vi.fn().mockReturnThis();
  }
  return Object.assign(chain, overrides);
}

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/v1/gm', gmPanelRoutes);
  return app;
}

function savedRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'table-1',
    gm_id: 'gm-1',
    system_id: null,
    slug: 'mesa-teste',
    banner_url: null,
    status: 'active',
    price_type: 'gratuita',
    price_value: null,
    price_value_monthly: null,
    accepts_donations: false,
    suggested_donation_value: null,
    slots_total: 5,
    slots_open: 3,
    publisher_role: 'announcer',
    actual_gm_name: null,
    gm_omitted: false,
    ...overrides,
  };
}

async function put(row: Record<string, unknown>, body: Record<string, unknown>) {
  const chain = mockChain({ executeTakeFirst: vi.fn().mockResolvedValue(row) });
  (db.selectFrom as Mock).mockReturnValue(chain);
  return request(makeApp()).put('/api/v1/gm/tables/table-1').send(body);
}

describe('PUT /api/v1/gm/tables/:id — anunciante sem mestre (spec 108 §7.5)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (TableRepository.updateTableWithRelations as Mock).mockResolvedValue({
      id: 'table-1',
      slug: 'mesa-teste',
      title: 'Mesa Teste',
      status: 'active',
      updated_at: new Date(),
    });
  });

  it('mantém a marca salva quando o nome vem null', async () => {
    const res = await put(savedRow({ gm_omitted: true }), { publisher_role: 'announcer', actual_gm_name: null });

    expect(res.status).toBe(200);
    expect(TableRepository.updateTableWithRelations).toHaveBeenCalledWith(
      'table-1',
      null,
      expect.objectContaining({ publisher_role: 'announcer', actual_gm_name: null, gm_omitted: true }),
      undefined,
      undefined,
    );
  });

  it('desliga a marca quando o nome válido é preenchido', async () => {
    const res = await put(savedRow({ gm_omitted: true }), { publisher_role: 'announcer', actual_gm_name: 'Mestre Real' });

    expect(res.status).toBe(200);
    expect(TableRepository.updateTableWithRelations).toHaveBeenCalledWith(
      'table-1',
      null,
      expect.objectContaining({ actual_gm_name: 'Mestre Real', gm_omitted: false }),
      undefined,
      undefined,
    );
  });

  it('sem marca salva, nome null vira 400 no campo actual_gm_name', async () => {
    const res = await put(savedRow({ gm_omitted: false }), { publisher_role: 'announcer', actual_gm_name: null });

    expect(res.status).toBe(400);
    expect(res.body.field).toBe('actual_gm_name');
    expect(TableRepository.updateTableWithRelations).not.toHaveBeenCalled();
  });

  it('payload com gm_omitted: true não liga a marca (updateTableSchema é strict: 400, nada gravado)', async () => {
    const res = await put(savedRow({ gm_omitted: false }), {
      publisher_role: 'announcer',
      actual_gm_name: null,
      gm_omitted: true,
    });

    expect(res.status).toBe(400);
    expect(TableRepository.updateTableWithRelations).not.toHaveBeenCalled();
  });

  it('nome vazio string é recusado pelo schema, por isso o editor manda null', async () => {
    const res = await put(savedRow({ gm_omitted: true }), { publisher_role: 'announcer', actual_gm_name: '' });

    expect(res.status).toBe(400);
    expect(TableRepository.updateTableWithRelations).not.toHaveBeenCalled();
  });
});
