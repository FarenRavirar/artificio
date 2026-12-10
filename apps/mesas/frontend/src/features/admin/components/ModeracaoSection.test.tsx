// @vitest-environment jsdom
import { render } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import type { ReactNode } from 'react';
import type { DraftApiOperations } from '../../discord-sync/types';
import { ModeracaoSection } from './ModeracaoSection';

// Captura as props que a seção passa para a tabela de rascunhos (inclui o adaptador inboxDraftApi).
const captured = vi.hoisted(() => ({ props: null as null | { inboxApi?: DraftApiOperations } }));
const mockListDuplicates = vi.hoisted(() => vi.fn());
const mockResolveDuplicate = vi.hoisted(() => vi.fn());

vi.mock('react-router', () => ({
  useNavigate: () => vi.fn(),
  useParams: () => ({ sub: 'rascunhos' }),
}));

vi.mock('../../../contexts/useAuth', () => ({
  useAuth: () => ({ user: null }),
}));

vi.mock('../../discord-sync/components/DiscordDraftReviewTable', () => ({
  DiscordDraftReviewTable: (props: { inboxApi?: DraftApiOperations }) => {
    captured.props = props;
    return null;
  },
}));

vi.mock('../../discord-sync/components/MessagesView', () => ({
  MessagesView: () => null,
}));

vi.mock('../../discord-sync/api/discordSyncApi', () => ({
  discordSyncApi: {
    listDuplicateCandidates: (...args: unknown[]) => mockListDuplicates(...args),
    resolveDuplicateCandidate: (...args: unknown[]) => mockResolveDuplicate(...args),
    submitCorrection: vi.fn(),
  },
}));

vi.mock('../../inbox/api/inboxApi', () => ({
  inboxApi: {},
}));

vi.mock('./AdminTablesPanel', () => ({ AdminTablesPanel: () => null }));
vi.mock('./TableDuplicatesPanel', () => ({ TableDuplicatesPanel: () => null }));

vi.mock('./ui', () => ({
  PageHeader: () => null,
  SectionCard: (props: { children: ReactNode }) => <div>{props.children}</div>,
  tabButtonClass: () => '',
}));

describe('ModeracaoSection: adaptador inboxDraftApi expõe duplicatas de rascunho', () => {
  it('listDuplicateCandidates e resolveDuplicateCandidate delegam às rotas compartilhadas', async () => {
    mockListDuplicates.mockResolvedValue([]);
    mockResolveDuplicate.mockResolvedValue({});
    render(<ModeracaoSection />);

    const inboxApi = captured.props?.inboxApi;
    expect(inboxApi?.listDuplicateCandidates).toBeTypeOf('function');
    expect(inboxApi?.resolveDuplicateCandidate).toBeTypeOf('function');

    await inboxApi!.listDuplicateCandidates!('draft-9');
    expect(mockListDuplicates).toHaveBeenCalledWith('draft-9');

    await inboxApi!.resolveDuplicateCandidate!('dup-1', 'confirmed_duplicate');
    expect(mockResolveDuplicate).toHaveBeenCalledWith('dup-1', 'confirmed_duplicate');
  });
});
