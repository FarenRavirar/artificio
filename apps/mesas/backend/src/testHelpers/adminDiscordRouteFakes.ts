import express from 'express';
import { vi } from 'vitest';

// Dublês de db e auth para testes de rotas admin do Discord. Usados via vi.mock(..., async () => ...).
export const dbFake = {
  db: { selectFrom: vi.fn(), updateTable: vi.fn(), insertInto: vi.fn(), transaction: vi.fn() },
};

export const authFake = {
  authMiddleware: (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
  requireAdmin: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.user = { userId: 'admin-test', role: 'admin', name: 'Admin Teste' };
    next();
  },
};
