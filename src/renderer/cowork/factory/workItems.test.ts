import { beforeEach, describe, expect, it, vi } from 'vitest';
import { authFetch } from '../api';
import {
  markWorkItemRead, patchWorkItem, reportAgentsInView, snoozeWorkItem, WorkItemPatchError, type WorkItem, type WorkItemPatch,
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

  it.each([
    [401, { detail: 'signed_in_account_required' }, null, 'signed_in_account_required'],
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
