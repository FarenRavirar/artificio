import { vi } from 'vitest';

// Mocks compartilhados dos testes de parse Discord (src/discord/__tests__). Sem banco:
// catálogos e aliases vêm vazios. vi.mock resolve caminhos relativos a este arquivo;
// importar este helper antes de ../parseDiscordRawMessage.js ou ../parseTextForPreview.js.

vi.mock('../discord/shared', () => ({
  loadSystemsForParser: vi.fn().mockResolvedValue([]),
  loadVttPlatformsForParser: vi.fn().mockResolvedValue([]),
  loadCommunicationPlatformsForParser: vi.fn().mockResolvedValue([]),
  loadScenariosForParser: vi.fn().mockResolvedValue([]),
}));
vi.mock('../discord/learningRules', () => ({
  loadActiveLabelAliases: vi.fn().mockResolvedValue({}),
}));
vi.mock('../discord/roleMappings', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../discord/roleMappings.js')>()),
  carregarMapeamentos: vi.fn().mockResolvedValue(new Map()),
  registrarObservacoes: vi.fn().mockResolvedValue(undefined),
}));

export {};
