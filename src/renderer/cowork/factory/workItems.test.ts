import { beforeEach, describe, expect, it, vi } from 'vitest';
import { authFetch } from '../api';
import { LINEAR_TICKET_REFUSALS, WORK_ITEM_EVENTS_PATH, WORK_ITEM_NEXT_AGENT_PATH, type FindingsSyncState, type TodoCapture } from '../../../shared/factory-contract';
import { MalformedBody } from './health/parseHelpers';
import {
  addWorkItemComment, captureTodo, deleteTodo, markWorkItemRead, patchWorkItem, reportAgentsInView, retryable, snoozeWorkItem, WorkItemPatchError,
  WorkItemRequestError, workItemComments, workItemPath, type WorkItem, type WorkItemPatch,
  createWorkItemTicket, readTicketPreview, readFindingsSync, resolveFindingsSync, retryFindingsSync, setFindingsSyncConsent,
} from './workItems';

vi.mock('../api', () => ({ BASE: 'http://127.0.0.1:26866/api/v1', authFetch: vi.fn() }));

const item: WorkItem = {
  id: '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f', item_type: 'work_item', title: 'Check login', state: 'draft',
  flow_step: 'start_work', agent_step: null, project_id: 'alpha', sources: [], origin: null,
  repositories: [{ resource_id: 'res_web', repo: 'acme/web', base_branch: 'staging', branch_created_at: null, tier_key: 'github.com/acme/web' }],
  work_kind: 'small_fix', work_kind_fixed: false, owner_user_id: 'user-a', session_ids: [], parts_requested: null,
  parts: [], branch: null, prs: [], priority: 2, due: null, notes_page_id: null, mode: 'manual',
  prompts: [], combined_into: null, combined_from: [], snoozed_until: null,
  created_at: '2026-12-02T10:00:00Z', updated_at: '2026-12-02T10:00:00Z', closed_reason: null,
};

describe('creating a Linear ticket from Properties', () => {
  beforeEach(() => { vi.mocked(authFetch).mockReset(); });

  it.each(Object.entries(LINEAR_TICKET_REFUSALS))('preserves %s for the preview and confirmation', async (code, status) => {
    vi.mocked(authFetch).mockImplementation(async () => Response.json({ detail: code }, { status }));
    const refusal = { name: 'WorkItemRequestError', status, code };
    await expect(readTicketPreview(item.id, new AbortController().signal)).rejects.toMatchObject(refusal);
    await expect(createWorkItemTicket(item.id, {
      operation: 'create', title: item.title, description: 'The signed plan', revision: 'a'.repeat(64), sync_findings: true,
    })).rejects.toMatchObject(refusal);
  });

  it('accepts the project team key with an underscore on a recovered issue', async () => {
    const existing = { provider: 'linear', ref: 'A1_B-42', url: 'https://linear.app/acme/issue/A1_B-42' };
    vi.mocked(authFetch).mockResolvedValueOnce(Response.json({
      card: { kind: 'ticket', title: 'Sign in', description: 'Review', priority: 2, team: 'A1_B' },
      revision: 'b'.repeat(64), connection: 'Tracker', existing,
    }));
    expect((await readTicketPreview(item.id, new AbortController().signal)).existing).toEqual(existing);
  });

  it('refuses an incomplete preview or a success without a sync result', async () => {
    vi.mocked(authFetch).mockResolvedValueOnce(Response.json({ card: { kind: 'ticket' } }))
      .mockResolvedValueOnce(Response.json({ source: { provider: 'linear', ref: 'NW-1', url: 'https://linear.app/nw/issue/NW-1' } }));
    await expect(readTicketPreview(item.id, new AbortController().signal)).rejects.toThrow(MalformedBody);
    await expect(createWorkItemTicket(item.id, {
      operation: 'create', title: item.title, description: 'The signed plan', revision: 'a'.repeat(64), sync_findings: true,
    })).rejects.toThrow(MalformedBody);
  });
});

describe('patchWorkItem', () => {
  beforeEach(() => { vi.mocked(authFetch).mockReset(); });

  it('sends only the selected edits through the authenticated transport and returns the work item', async () => {
    vi.mocked(authFetch).mockResolvedValue(Response.json(item));
    const patch: WorkItemPatch = { priority: 2, repositories: [{ resource_id: 'res_web', base_branch: 'staging' }] };
    const result = await patchWorkItem(item.id, patch);
    expect(result).toEqual(item);
    expect(authFetch).toHaveBeenCalledExactlyOnceWith('http://127.0.0.1:26866/api/v1/factory/work-items/3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
    });
  });

  it('sends explicit clears and leaves the other fields out', async () => {
    vi.mocked(authFetch).mockResolvedValue(Response.json({ ...item, repositories: [] }));
    await patchWorkItem(item.id, { due: null, repositories: [] });
    expect(vi.mocked(authFetch).mock.calls[0][1]?.body).toBe('{"due":null,"repositories":[]}');
  });

  it("sends the mode the work item page's switch picks", async () => {
    vi.mocked(authFetch).mockResolvedValue(Response.json({ ...item, mode: 'auto' }));
    await expect(patchWorkItem(item.id, { mode: 'auto' })).resolves.toMatchObject({ mode: 'auto' });
    expect(vi.mocked(authFetch).mock.calls[0][1]?.body).toBe('{"mode":"auto"}');
  });

  it.each([
    [401, { detail: 'signed_in_account_required' }, null, 'signed_in_account_required'],
    [401, { detail: 'factory_assertion_required' }, null, 'factory_assertion_required'],
    [403, { detail: 'window_proof_required' }, 'window_proof_required', 'window_proof_required'],
    [404, { detail: 'work_item_not_found' }, null, 'work_item_not_found'],
    [409, { error: 'work_kind_fixed' }, null, 'work_kind_fixed'],
    [422, { detail: [{ loc: ['body', 'work_kind'], msg: 'Invalid kind' }] }, null, null],
  ] as const)('preserves HTTP %i, the refusal code and the response body', async (status, body, reason, code) => {
    vi.mocked(authFetch).mockResolvedValue(Response.json(body, {
      status, headers: reason ? { 'X-Cowork-Reason': reason } : {},
    }));
    const result = patchWorkItem(item.id, { work_kind: 'tests' });
    await expect(result).rejects.toBeInstanceOf(WorkItemPatchError);
    await expect(result).rejects.toMatchObject({ status, code, body });
  });

  it.each([
    ['Service unavailable', 'Service unavailable', 'Service unavailable'],
    ['', null, 'HTTP 503'],
    ['<html>Unavailable</html>', '<html>Unavailable</html>', 'HTTP 503'],
  ])('preserves the refusal body %j and its display message', async (text, body, message) => {
    vi.mocked(authFetch).mockResolvedValue(new Response(text, { status: 503 }));
    await expect(patchWorkItem(item.id, { title: 'Investigate login' }))
      .rejects.toMatchObject({ status: 503, code: null, body, message });
  });

  it('shows the validation error supplied by the server', async () => {
    const body = { detail: [{ loc: ['body', 'due'], msg: 'Use a calendar date' }] };
    vi.mocked(authFetch).mockResolvedValue(Response.json(body, { status: 422 }));
    await expect(patchWorkItem(item.id, { due: 'tomorrow' }))
      .rejects.toMatchObject({ status: 422, body, message: 'Use a calendar date' });
  });

  it('propagates a network failure without replaying the edit', async () => {
    const failure = new TypeError('Connection closed');
    vi.mocked(authFetch).mockRejectedValue(failure);
    await expect(patchWorkItem(item.id, { priority: 0 })).rejects.toBe(failure);
    expect(authFetch).toHaveBeenCalledOnce();
  });
});

describe('work item findings sync', () => {
  const path = 'http://127.0.0.1:26866/api/v1/factory/work-items/a%2Fb/findings-sync';
  const id = 'a/b';
  const destination = {
    owner_user_id: 'user-a', project_id: item.project_id, work_item_id: id, page_id: 'pg_0123456789abcdef0123456789abcdef',
    workspace_id: 'workspace', viewer_id: 'viewer', issue_id: 'issue', connection: 'linear', team: 'ENG',
    ticket: 'ENG-42', ticket_url: 'https://linear.app/example/issue/ENG-42',
  };
  const state: FindingsSyncState = {
    page_id: destination.page_id, state: 'conflict', destination, document_url: 'https://linear.app/example/document/findings',
    error: null, last_synced_at: '2026-12-22T14:00:00Z', common_version: 3, conflict_version: 5,
  };
  beforeEach(() => { vi.mocked(authFetch).mockReset(); });

  it('sends the displayed destination and versions through the authenticated transport', async () => {
    vi.mocked(authFetch).mockImplementation(async () => Response.json(state));
    const signal = new AbortController().signal;
    const consent = { enabled: true, destination };
    const resolution = { action: 'apply', destination, common_version: 3, conflict_version: 5 } as const;
    await expect(readFindingsSync(id, signal)).resolves.toEqual(state);
    await expect(setFindingsSyncConsent(id, consent)).resolves.toEqual(state);
    await expect(retryFindingsSync(id)).resolves.toEqual(state);
    await expect(resolveFindingsSync(id, resolution)).resolves.toEqual(state);
    const headers = { 'Content-Type': 'application/json' };
    expect(vi.mocked(authFetch).mock.calls).toEqual([
      [path, { method: 'GET', signal }], [path, { method: 'PUT', headers, body: JSON.stringify(consent) }],
      [path + '/retry', { method: 'POST' }], [path + '/resolve', { method: 'POST', headers, body: JSON.stringify(resolution) }],
    ]);
  });

  it('preserves a stale conflict refusal without resubmitting the action', async () => {
    vi.mocked(authFetch).mockResolvedValue(Response.json({ detail: 'conflict_changed' }, { status: 409 }));
    await expect(resolveFindingsSync(id, { action: 'discard', destination, common_version: 1, conflict_version: 2 }))
      .rejects.toMatchObject({ status: 409, message: 'conflict_changed' });
    expect(authFetch).toHaveBeenCalledOnce();
  });
});

describe('the to-do requests', () => {
  const base = 'http://127.0.0.1:26866/api/v1/factory/work-items';
  const todo: WorkItem = { ...item, item_type: 'todo', flow_step: null, work_kind: null, repositories: [] };
  const capture: TodoCapture = {
    title: 'Run the login test 50 times', project_id: 'alpha', note: null, quote: 'run the login test 50 times',
    origin: { page_id: 'pg_0123456789abcdef0123456789abcdef', session_id: null, url: null, line: 42 },
    priority: 0, due: '2026-12-15', ticket_refs: null,
  };
  beforeEach(() => { vi.mocked(authFetch).mockReset(); });

  it('posts a capture to the to-dos route and returns the to-do', async () => {
    vi.mocked(authFetch).mockResolvedValue(Response.json(todo, { status: 201 }));
    await expect(captureTodo(capture)).resolves.toEqual(todo);
    expect(authFetch).toHaveBeenCalledExactlyOnceWith(`${base}/todos`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(capture),
    });
  });

  it('deletes a to-do with no body and resolves on 204', async () => {
    vi.mocked(authFetch).mockResolvedValue(new Response(null, { status: 204 }));
    await expect(deleteTodo(todo.id)).resolves.toBeUndefined();
    expect(authFetch).toHaveBeenCalledExactlyOnceWith(`${base}/${todo.id}`, { method: 'DELETE' });
  });

  /* The delete's refusals, in the bodies cowork-server's todo_routes.delete
     sends: a 409 `error`, and a 404 `detail`. */
  it('keeps the refusal code of a delete the sidecar refuses', async () => {
    vi.mocked(authFetch).mockResolvedValue(Response.json({ error: 'not_removable' }, { status: 409 }));
    const result = deleteTodo(todo.id);
    await expect(result).rejects.toBeInstanceOf(WorkItemRequestError);
    await expect(result).rejects.toMatchObject({ status: 409, code: 'not_removable' });
    vi.mocked(authFetch).mockResolvedValue(Response.json({ detail: 'work_item_not_found' }, { status: 404 }));
    await expect(deleteTodo(todo.id)).rejects.toMatchObject({ status: 404, code: 'work_item_not_found' });
  });

  /* A 401 alone doesn't say Factory is signed out: desktop main says that
     (useFactoryAccount), and the sidecar refuses a request that lacks the
     signed-in account main adds once it names one. */
  it('offers Retry for a request that got no answer, a server error, a timeout, a throttle or a 401, and for no other refusal', () => {
    const refused = (status: number, code: string | null = null) => new WorkItemRequestError(status, code, null, 'HTTP ' + status);
    expect([new Error('offline'), refused(500), refused(503), refused(408), refused(429)].map(retryable)).toEqual([true, true, true, true, true]);
    expect([refused(401, 'factory_assertion_required'), refused(401, 'signed_in_account_required')].map(retryable)).toEqual([true, true]);
    expect([refused(404), refused(409), refused(422)].map(retryable)).toEqual([false, false, false]);
  });

  it('reads and adds comments on the work item comments route', async () => {
    const comment = { id: 'c1', work_item_id: todo.id, body: 'Check the CI secret too', created_at: '2026-12-14T10:00:00Z' };
    vi.mocked(authFetch).mockResolvedValueOnce(Response.json({ comments: [comment] }));
    vi.mocked(authFetch).mockResolvedValueOnce(Response.json(comment, { status: 201 }));
    await expect(workItemComments(todo.id)).resolves.toEqual([comment]);
    await expect(addWorkItemComment(todo.id, comment.body)).resolves.toEqual(comment);
    expect(vi.mocked(authFetch).mock.calls).toEqual([
      [`${base}/${todo.id}/comments`, { method: 'GET', signal: undefined }],
      [`${base}/${todo.id}/comments`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"body":"Check the CI secret too"}' }],
    ]);
  });

  /* A comment the sidecar's WorkItemComment model would never send never
     reaches Activity: a string `comments` would draw one
     entry per character. */
  it.each([
    ['a body with no comments list', {}],
    ['a string for the list', { comments: 'abc' }],
    ['a comment with no ID', { comments: [{ work_item_id: 'w', body: 'b', created_at: '2026-12-14T10:00:00Z' }] }],
    ['an empty body', { comments: [{ id: 'c1', work_item_id: 'w', body: '', created_at: '2026-12-14T10:00:00Z' }] }],
    ['a time that does not parse', { comments: [{ id: 'c1', work_item_id: 'w', body: 'b', created_at: 'yesterday' }] }],
  ])('refuses %s as malformed, and offers Retry for it', async (_name, body) => {
    vi.mocked(authFetch).mockResolvedValueOnce(Response.json(body));
    const read = workItemComments(todo.id);
    await expect(read).rejects.toBeInstanceOf(MalformedBody);
    expect(retryable(await read.catch((cause: unknown) => cause))).toBe(true);
  });
});

describe('workItemPath', () => {
  it("fills a work item route under BASE with the item's ID as one encoded path segment", () => {
    expect(workItemPath(WORK_ITEM_EVENTS_PATH, 'a/b c')).toBe('/factory/work-items/a%2Fb%20c/events');
    expect(workItemPath(WORK_ITEM_NEXT_AGENT_PATH, item.id)).toBe(`/factory/work-items/${item.id}/next-agent`);
  });
});

describe("the Inbox's window writes", () => {
  beforeEach(() => { vi.mocked(authFetch).mockReset(); });
  const sent = (call = 0) => vi.mocked(authFetch).mock.calls[call];

  it('posts the read point, reports the agents in view, and puts the reminder or its clear', async () => {
    vi.mocked(authFetch).mockResolvedValueOnce(new Response(null, { status: 204 }));
    await markWorkItemRead(item.id, 42);
    expect(sent()).toEqual([`http://127.0.0.1:26866/api/v1/factory/work-items/${item.id}/read`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"through_seq":42}',
    }]);
    vi.mocked(authFetch).mockResolvedValueOnce(new Response(null, { status: 204 }));
    await reportAgentsInView(['build-1', 'review-2']);
    expect(sent(1)).toEqual(['http://127.0.0.1:26866/api/v1/factory/inbox/in-view', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{"session_ids":["build-1","review-2"]}',
    }]);
    const until = '2026-12-05T14:00:00.000Z';
    vi.mocked(authFetch).mockResolvedValueOnce(Response.json({ ...item, snoozed_until: until }));
    await expect(snoozeWorkItem(item.id, until)).resolves.toMatchObject({ snoozed_until: until });
    expect(sent(2)).toEqual([`http://127.0.0.1:26866/api/v1/factory/work-items/${item.id}/snooze`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: `{"until":"${until}"}`,
    }]);
    vi.mocked(authFetch).mockResolvedValueOnce(Response.json(item));
    await snoozeWorkItem(item.id, null);
    expect(sent(3)[1]?.body).toBe('{"until":null}');
  });

  it('throws the refusal of a read for a work item the sidecar no longer holds', async () => {
    vi.mocked(authFetch).mockResolvedValue(Response.json({ detail: 'work_item_not_found' }, { status: 404 }));
    await expect(markWorkItemRead(item.id, 3)).rejects.toMatchObject({ status: 404, code: 'work_item_not_found' });
  });

  it("reads the snooze route's refusals as their codes", async () => {
    vi.mocked(authFetch).mockResolvedValueOnce(Response.json({ detail: 'work_item_closed' }, { status: 409 }));
    await expect(snoozeWorkItem(item.id, '2026-12-05T14:00:00.000Z')).rejects.toMatchObject({ status: 409, code: 'work_item_closed' });
    vi.mocked(authFetch).mockResolvedValueOnce(Response.json({ detail: 'until_out_of_range' }, { status: 422 }));
    await expect(snoozeWorkItem(item.id, '2020-01-01T00:00:00.000Z')).rejects.toMatchObject({ status: 422, code: 'until_out_of_range' });
  });
});
