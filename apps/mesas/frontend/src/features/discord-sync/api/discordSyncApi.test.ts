// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { discordSyncApi } from './discordSyncApi';

const okJson = (data: unknown) => ({
  ok: true,
  status: 200,
  text: async () => JSON.stringify({ data }),
  headers: new Headers(),
  json: async () => ({ data }),
}) as Response;

const jsonWithStatus = (data: unknown, status: number) => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => JSON.stringify({ data }),
  headers: new Headers(),
  json: async () => ({ data }),
}) as Response;

const okVoid = () => ({
  ok: true,
  status: 204,
  text: async () => '',
  headers: new Headers(),
}) as Response;

describe('discordSyncApi', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('getDiscordSettings', () => {
    it('faz GET /settings e retorna settings parseadas', async () => {
      fetchMock.mockResolvedValue(okJson({ bot_token: { is_set: true, preview: 'MTIz', updated_at: null } }));
      const result = await discordSyncApi.getDiscordSettings();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, opts] = fetchMock.mock.calls[0];
      expect(url).toContain('/api/v1/admin/discord/settings');
      expect(opts?.method).toBeUndefined();
      expect(result.bot_token.is_set).toBe(true);
      expect(result.bot_token.preview).toBe('MTIz');
    });

    it('retorna fallback vazio quando resposta e invalida', async () => {
      fetchMock.mockResolvedValue(okJson(null));
      const result = await discordSyncApi.getDiscordSettings();
      expect(result.bot_token.is_set).toBe(false);
      expect(result.bot_token.preview).toBeNull();
    });
  });

  describe('saveDiscordBotToken', () => {
    it('faz PUT /settings/bot-token com token no body', async () => {
      fetchMock.mockResolvedValue(okJson({ is_set: true, preview: 'NDU2', updated_at: '2024-01-01' }));
      const result = await discordSyncApi.saveDiscordBotToken({ token: 'abc123' });
      const [, opts] = fetchMock.mock.calls[0];
      expect(opts?.method).toBe('PUT');
      expect(JSON.parse(opts?.body as string)).toEqual({ token: 'abc123' });
      expect(result.is_set).toBe(true);
    });
  });

  describe('deleteDiscordBotToken', () => {
    it('faz DELETE /settings/bot-token', async () => {
      fetchMock.mockResolvedValue(okVoid());
      await discordSyncApi.deleteDiscordBotToken();
      const [, opts] = fetchMock.mock.calls[0];
      expect(opts?.method).toBe('DELETE');
    });
  });

  describe('discoverGuilds', () => {
    it('faz GET /discovery/guilds e retorna lista parseada', async () => {
      const guilds = [{ id: 'g1', name: 'Server', icon: null, approximate_member_count: 100 }];
      fetchMock.mockResolvedValue(okJson(guilds));
      const result = await discordSyncApi.discoverGuilds();
      expect(fetchMock.mock.calls[0][0]).toContain('/discovery/guilds');
      expect(result).toHaveLength(1);
      expect(result[0].name).toBe('Server');
    });

    it('lanca erro quando resposta e invalida', async () => {
      fetchMock.mockResolvedValue(okJson([{ id: 'g1' }]));
      await expect(discordSyncApi.discoverGuilds()).rejects.toThrow('formato inesperado');
    });
  });

  describe('discoverChannels', () => {
    it('faz GET /discovery/guilds/:id/channels', async () => {
      fetchMock.mockResolvedValue(okJson([]));
      await discordSyncApi.discoverChannels('guild-1');
      expect(fetchMock.mock.calls[0][0]).toContain('/discovery/guilds/guild-1/channels');
    });
  });

  describe('listDraftDuplicateCounts', () => {
    it('faz GET /drafts/duplicate-counts e retorna contagens', async () => {
      fetchMock.mockResolvedValue(okJson([{ draft_id: 'd1', count: 2 }]));
      const result = await discordSyncApi.listDraftDuplicateCounts();
      expect(fetchMock.mock.calls[0][0]).toContain('/drafts/duplicate-counts');
      expect(result).toEqual([{ draft_id: 'd1', count: 2 }]);
    });

    it.each([
      ['data null', null],
      ['objeto no lugar de lista', { draft_id: 'd1', count: 2 }],
      ['item nulo', [null]],
      ['count ausente', [{ draft_id: 'd1' }]],
    ])('lanca erro quando resposta e invalida (%s)', async (_label, data) => {
      fetchMock.mockResolvedValue(okJson(data));
      await expect(discordSyncApi.listDraftDuplicateCounts()).rejects.toThrow('formato inesperado');
    });
  });

  describe('getSources', () => {
    it('faz GET /sources', async () => {
      fetchMock.mockResolvedValue(okJson([]));
      const result = await discordSyncApi.getSources();
      expect(fetchMock.mock.calls[0][0]).toContain('/sources');
      expect(result).toEqual([]);
    });
  });

  describe('createSource', () => {
    it('faz POST /sources com body', async () => {
      fetchMock.mockResolvedValue(okJson({ id: 's1', guild_id: 'g1', channel_id: 'c1', channel_type: 'text', enabled: true }));
      await discordSyncApi.createSource({ guild_id: 'g1', channel_id: 'c1', channel_type: 'text' });
      const [, opts] = fetchMock.mock.calls[0];
      expect(opts?.method).toBe('POST');
      expect(JSON.parse(opts?.body as string)).toMatchObject({ guild_id: 'g1', channel_id: 'c1' });
    });
  });

  describe('updateSource', () => {
    it('faz PATCH /sources/:id', async () => {
      fetchMock.mockResolvedValue(okJson({ id: 's1' }));
      await discordSyncApi.updateSource('s1', { enabled: false });
      const [, opts] = fetchMock.mock.calls[0];
      expect(opts?.method).toBe('PATCH');
      expect(fetchMock.mock.calls[0][0]).toContain('/sources/s1');
    });
  });

  describe('deleteSource', () => {
    it('faz DELETE /sources/:id', async () => {
      fetchMock.mockResolvedValue(okJson({ message: 'removido' }));
      await discordSyncApi.deleteSource('s1');
      const [, opts] = fetchMock.mock.calls[0];
      expect(opts?.method).toBe('DELETE');
    });
  });

  describe('fetchMessages', () => {
    it('faz POST /fetch com body', async () => {
      fetchMock.mockResolvedValue(okJson({ inserted: 5, updated: 0, total: 5, newestMessageId: null, threadsScanned: 0, sourceKind: 'text' }));
      await discordSyncApi.fetchMessages({ source_id: 's1', limit: 50 });
      const [, opts] = fetchMock.mock.calls[0];
      expect(opts?.method).toBe('POST');
      expect(fetchMock.mock.calls[0][0]).toContain('/fetch');
    });
  });

  describe('getMessages', () => {
    it('faz GET /messages com query string', async () => {
      fetchMock.mockResolvedValue(okJson([]));
      await discordSyncApi.getMessages({ source_id: 's1', status: 'pending', limit: 10 });
      const url = fetchMock.mock.calls[0][0] as string;
      expect(url).toContain('/messages?');
      expect(url).toContain('source_id=s1');
      expect(url).toContain('status=pending');
      expect(url).toContain('limit=10');
    });
  });

  describe('updateMessage', () => {
    it('faz PATCH /messages/:id', async () => {
      fetchMock.mockResolvedValue(okJson({
        id: 'm1', source_id: 's1', discord_message_id: 'dm1',
        discord_channel_id: 'c1', discord_guild_id: 'g1',
        discord_parent_channel_id: null, discord_thread_id: null,
        discord_thread_name: null, discord_author_id: null,
        discord_author_name: null, discord_message_url: null,
        content_raw: '', attachments: [], embeds: [],
        message_created_at: null, message_edited_at: null,
        content_hash: 'h', source_kind: 'discord_bot',
        status: 'parsed', parse_error: null,
        created_at: '2024-01-01', updated_at: '2024-01-01',
      }));
      const result = await discordSyncApi.updateMessage('m1', { status: 'parsed' });
      expect(result.status).toBe('parsed');
      const [, opts] = fetchMock.mock.calls[0];
      expect(opts?.method).toBe('PATCH');
    });
  });

  describe('parseMessage', () => {
    it('faz POST /messages/:id/parse', async () => {
      fetchMock.mockResolvedValue(okJson({
        id: 'd1', discord_message_id: null, table_id: null, parsed_payload: {}, normalized_payload: null,
        confidence: null, status: 'draft', review_notes: null, created_at: '', updated_at: '',
      }));
      await discordSyncApi.parseMessage('m1');
      const [, opts] = fetchMock.mock.calls[0];
      expect(opts?.method).toBe('POST');
      expect(fetchMock.mock.calls[0][0]).toContain('/messages/m1/parse');
    });
  });

  describe('getDrafts', () => {
    it('faz GET /drafts com query string', async () => {
      fetchMock.mockResolvedValue(okJson([]));
      await discordSyncApi.getDrafts({ status: 'ready', limit: 50 });
      const url = fetchMock.mock.calls[0][0] as string;
      expect(url).toContain('/drafts?');
      expect(url).toContain('status=ready');
      expect(url).toContain('limit=50');
    });
  });

  describe('getDraft', () => {
    it('faz GET /drafts/:id', async () => {
      fetchMock.mockResolvedValue(okJson({
        id: 'd1', discord_message_id: null, table_id: null, parsed_payload: {}, normalized_payload: null,
        confidence: null, status: 'draft', review_notes: null, created_at: '', updated_at: '',
      }));
      await discordSyncApi.getDraft('d1');
      expect(fetchMock.mock.calls[0][0]).toContain('/drafts/d1');
    });
  });

  describe('updateDraft', () => {
    it('faz PATCH /drafts/:id', async () => {
      fetchMock.mockResolvedValue(okJson({
        id: 'd1', discord_message_id: null, table_id: null, parsed_payload: {}, normalized_payload: null,
        confidence: null, status: 'ready', review_notes: null, created_at: '', updated_at: '',
      }));
      await discordSyncApi.updateDraft('d1', { status: 'ready' });
      const [, opts] = fetchMock.mock.calls[0];
      expect(opts?.method).toBe('PATCH');
    });
  });

  describe('auditCompleteness', () => {
    it('faz POST /drafts/:id/audit-completeness e retorna candidatos', async () => {
      fetchMock.mockResolvedValue(okJson({
        candidates: [
          { field: 'contact_url', value: 'https://forms.gle/teste', evidence: 'link no anuncio', confidence: 0.82 },
        ],
      }));
      const result = await discordSyncApi.auditCompleteness('d1');
      expect(fetchMock.mock.calls[0][0]).toContain('/drafts/d1/audit-completeness');
      expect(fetchMock.mock.calls[0][1]?.method).toBe('POST');
      expect(result.candidates[0]).toMatchObject({ field: 'contact_url', value: 'https://forms.gle/teste' });
    });
  });

  describe('syncDraft', () => {
    it('faz POST /drafts/:id/sync', async () => {
      fetchMock.mockResolvedValue(okJson({ tableId: 't1', created: true }));
      const result = await discordSyncApi.syncDraft('d1');
      expect(result.tableId).toBe('t1');
      expect(result.created).toBe(true);
      const [, opts] = fetchMock.mock.calls[0];
      expect(opts?.method).toBe('POST');
    });
  });

  describe('syncReady', () => {
    it('faz POST /sync-ready', async () => {
      fetchMock.mockResolvedValue(okJson({ synced: 3, failed: 0, errors: [] }));
      const result = await discordSyncApi.syncReady();
      expect(result.synced).toBe(3);
    });
  });

  describe('importJson', () => {
    it('faz POST /import-json e retorna resultado parseado', async () => {
      fetchMock.mockResolvedValue(okJson({ total: 10, inserted: 8, updated: 2, ignored: 0, failed: 0 }));
      const result = await discordSyncApi.importJson({ json: '{}' });
      expect(result.inserted).toBe(8);
      const [, opts] = fetchMock.mock.calls[0];
      expect(opts?.body).toBe(JSON.stringify({ json: '{}', autoParse: true, acceptPaidTables: true, requireExplicitContact: false }));
    });

    it('lanca erro se resposta for invalida', async () => {
      fetchMock.mockResolvedValue(okJson({ total: 'dez' }));
      await expect(discordSyncApi.importJson({ json: '{}' })).rejects.toThrow('formato inesperado');
    });

    it('envia autoParse no upload de arquivo', async () => {
      fetchMock.mockResolvedValue(okJson({ total: 1, inserted: 1, updated: 0, ignored: 0, failed: 0 }));
      const file = new File(['{}'], 'teste.json', { type: 'application/json' });
      await discordSyncApi.importFile(file);
      const [, opts] = fetchMock.mock.calls[0];
      expect(opts?.body).toBeInstanceOf(FormData);
      const form = opts?.body as FormData;
      expect(form.get('file')).toBe(file);
      expect(form.get('autoParse')).toBe('true');
    });

    it('aceita 202 com run (análise em segundo plano) como sucesso', async () => {
      fetchMock.mockResolvedValue(jsonWithStatus({
        total: 5, inserted: 5, updated: 0, ignored: 0, failed: 0, auto_parse: null,
        run: { id: 'run-1', status: 'running' },
      }, 202));
      const result = await discordSyncApi.importJson({ json: '{}' });
      expect(result.inserted).toBe(5);
      expect(result.run).toEqual({ id: 'run-1', status: 'running' });
    });

    it('aceita 200 sem run (sem nada a analisar)', async () => {
      fetchMock.mockResolvedValue(jsonWithStatus({
        total: 5, inserted: 0, updated: 0, ignored: 0, failed: 0, auto_parse: null, run: null,
      }, 200));
      const result = await discordSyncApi.importJson({ json: '{}' });
      expect(result.run).toBeNull();
    });

    it('importFile aceita 202 com run', async () => {
      fetchMock.mockResolvedValue(jsonWithStatus({
        total: 2, inserted: 2, updated: 0, ignored: 0, failed: 0, auto_parse: null,
        run: { id: 'run-2', status: 'running' },
      }, 202));
      const file = new File(['{}'], 'teste.json', { type: 'application/json' });
      const result = await discordSyncApi.importFile(file);
      expect(result.run?.id).toBe('run-2');
    });
  });

  describe('getImportRun', () => {
    const runPayload = {
      id: 'run-1', status: 'running', parse_total: 10, parse_done: 4,
      discarded: 1, ignored: 0, errors: 0, parsed: 3, error_message: null,
    };

    it('faz GET /import-json/runs/:id e retorna progresso parseado', async () => {
      fetchMock.mockResolvedValue(okJson(runPayload));
      const result = await discordSyncApi.getImportRun('run-1');
      expect(fetchMock.mock.calls[0][0]).toContain('/import-json/runs/run-1');
      expect(result).toMatchObject({ status: 'running', parse_done: 4, parse_total: 10 });
    });

    it('lanca erro quando status e desconhecido', async () => {
      fetchMock.mockResolvedValue(okJson({ ...runPayload, status: 'pending' }));
      await expect(discordSyncApi.getImportRun('run-1')).rejects.toThrow('formato inesperado');
    });

    it('lanca erro quando contador vem ausente', async () => {
      fetchMock.mockResolvedValue(okJson({ ...runPayload, parse_done: undefined }));
      await expect(discordSyncApi.getImportRun('run-1')).rejects.toThrow('formato inesperado');
    });
  });

  describe('previewJson', () => {
    it('faz POST /import-json/preview e retorna resultado parseado', async () => {
      fetchMock.mockResolvedValue(okJson({
        guild: { id: 'g1', name: 'Server' },
        channel: { id: 'c1', name: 'chat' },
        dateRange: null,
        exportedAt: null,
        messageCount: 100,
        totalAttachments: 10,
        totalEmbeds: 5,
      }));
      const result = await discordSyncApi.previewJson({ json: '{}' });
      expect(result.guild.name).toBe('Server');
      expect(result.messageCount).toBe(100);
    });
  });

  describe('reingestForce', () => {
    it('faz POST /sources/:id/reingest-force', async () => {
      fetchMock.mockResolvedValue(okJson({ inserted: 0, updated: 0, total: 0, newestMessageId: null, threadsScanned: 0, sourceKind: 'text', deleted: 0 }));
      await discordSyncApi.reingestForce('s1');
      const [, opts] = fetchMock.mock.calls[0];
      expect(opts?.method).toBe('POST');
      expect(fetchMock.mock.calls[0][0]).toContain('/sources/s1/reingest-force');
    });
  });

  describe('parseBatch', () => {
    it('faz POST /messages/parse-batch', async () => {
      fetchMock.mockResolvedValue(okJson({ processed: 10, succeeded: 8, failed: 2 }));
      const result = await discordSyncApi.parseBatch();
      expect(result.processed).toBe(10);
    });
  });

  describe('ai automation', () => {
    it('faz GET /automation/config e /automation/llm-activity', async () => {
      fetchMock
        .mockResolvedValueOnce(okJson({
          mode: 'suggest',
          killSwitch: false,
          lowConfidenceThreshold: 0.5,
          provider: 'deepseek',
          model: 'deepseek-chat',
        }))
        .mockResolvedValueOnce(okJson({
          window_hours: 24,
          total: 2,
          extraction: 1,
          completeness_audit: 1,
          by_status: { success: 2 },
          rows: [],
        }));

      await expect(discordSyncApi.getAiAutomationConfig()).resolves.toMatchObject({ mode: 'suggest' });
      await expect(discordSyncApi.getLlmActivity()).resolves.toMatchObject({ total: 2, completeness_audit: 1 });
      expect(fetchMock.mock.calls[0][0]).toContain('/automation/config');
      expect(fetchMock.mock.calls[1][0]).toContain('/automation/llm-activity');
    });
  });

  describe('diagnoseMessageContent', () => {
    it('faz POST /messages/:id/diagnose-content', async () => {
      fetchMock.mockResolvedValue(okJson({
        discord_message_id: 'dm1', discord_channel_id: 'c1', discord_thread_name: null,
        db_content_length: 0, api_content_length: 0, api_attachments_count: 0, api_embeds_count: 0,
        api_content_preview: '', likely_missing_message_content_intent: false, diagnosis: 'ok',
      }));
      await discordSyncApi.diagnoseMessageContent('m1');
      expect(fetchMock.mock.calls[0][0]).toContain('/messages/m1/diagnose-content');
    });
  });

  describe('reparseDraft', () => {
    it('faz POST /drafts/:id/reparse', async () => {
      fetchMock.mockResolvedValue(okJson({
        id: 'd1', discord_message_id: null, table_id: null, parsed_payload: {}, normalized_payload: null,
        confidence: null, status: 'draft', review_notes: null, created_at: '', updated_at: '',
      }));
      await discordSyncApi.reparseDraft('d1');
      const [, opts] = fetchMock.mock.calls[0];
      expect(opts?.method).toBe('POST');
      expect(fetchMock.mock.calls[0][0]).toContain('/drafts/d1/reparse');
    });
  });

  describe('duplicate candidates', () => {
    const duplicatePayload = {
      id: 'dup-1',
      score: 0.91,
      match_kind: 'exact',
      signals: { raw_hash_exact: true },
      status: 'candidate',
      reviewed_by: null,
      reviewed_at: null,
      created_at: '2026-07-01T00:00:00Z',
      candidate_case_id: 'case-2',
      candidate_draft_id: 'draft-2',
      candidate_normalized_text: 'mesa igual',
      candidate_final_action: 'draft',
      candidate_draft_status: 'draft',
      candidate_draft_data: null,
    };

    it('faz GET /drafts/:id/duplicates e parseia candidatos', async () => {
      fetchMock.mockResolvedValue(okJson([duplicatePayload]));

      const result = await discordSyncApi.listDuplicateCandidates('draft-1');

      expect(fetchMock.mock.calls[0][0]).toContain('/drafts/draft-1/duplicates');
      expect(result[0]).toMatchObject({ id: 'dup-1', match_kind: 'exact', score: 0.91 });
    });

    it('faz PATCH /duplicate-candidates/:id com decisao humana', async () => {
      fetchMock.mockResolvedValue(okJson({ ...duplicatePayload, status: 'update_existing' }));

      const result = await discordSyncApi.resolveDuplicateCandidate('dup-1', 'update_existing');

      const [, opts] = fetchMock.mock.calls[0];
      expect(fetchMock.mock.calls[0][0]).toContain('/duplicate-candidates/dup-1');
      expect(opts?.method).toBe('PATCH');
      expect(JSON.parse(opts?.body as string)).toEqual({ status: 'update_existing' });
      expect(result.status).toBe('update_existing');
    });
  });
});
