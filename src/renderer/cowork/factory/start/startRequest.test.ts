import { beforeEach, expect, it, vi } from 'vitest';
import { authFetch } from '../../api';
import {
  createStartWorkItem, PrFixRefused, readStartPrefill, StartCreateRefused, StartModeChanged, startRefusal, startRequestBody,
  StartRequestError, StartSignInRequired, StartTicketsUnlinked,
} from './startRequest';
import { sharedTranslator } from '../../../lib/i18n';
import type { FactoryStartRequest } from '../../../../shared/factory-contract';
import { subscribeStartedRows } from './startedRows';
import { diagnostic } from '../../../../shared/diagnostics';
import { snapshot as inboxSnapshot, workItem } from '../inbox/inboxFixtures';
import { parseInboxSnapshot } from '../inbox/inboxModel';

vi.mock('../../api', () => ({ BASE: '/api/v1', authFetch: vi.fn() }));
vi.mock('../../../../shared/diagnostics', async importOriginal => ({
  ...await importOriginal<typeof import('../../../../shared/diagnostics')>(), diagnostic: vi.fn(),
}));
const request: FactoryStartRequest = {
  request_id: '54743143-a731-49f5-85fa-3fa0f8483dc7', project_id: 'c276af9a-b700-44ec-b9c0-3070c9c72646',
  text: 'Investigate $(id) https://github.com/mindsdb/cowork/issues/45', work_kind: 'debug',
  pick: { model: null, effort: 'high', ultracode: false }, memory_level: 'warning',
};
const signal = new AbortController().signal;
const receipt = { id: '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f', proposal_ask_id: 'proposal:12', last_seq: 14 };

beforeEach(() => vi.mocked(authFetch).mockReset());

const opening = {
  prefill: { harness: 'claude_code', launch_mode: 'own_login', model: 'claude-sonnet-5-5', effort: 'low', ultracode: false, mode: 'manual' },
  prefill_source: 'kind_of_work_table',
};

it('reads the resolved pick for the selected project, kind, and launchable harness', async () => {
  vi.mocked(authFetch).mockResolvedValue(Response.json(opening));
  await expect(readStartPrefill('project / one', 'docs', signal, 'claude_code')).resolves.toEqual(opening);
  const url = new URL(String(vi.mocked(authFetch).mock.calls[0][0]));
  expect(url.pathname).toBe('/api/v1/factory/kind-of-work/prefill');
  expect(Object.fromEntries(url.searchParams)).toEqual({ project_id: 'project / one', work_kind: 'docs', harness: 'claude_code' });
  expect(authFetch).toHaveBeenCalledExactlyOnceWith(url.href, { signal });
});

it('reads the picks with no kind by leaving out the kind', async () => {
  const userDefault = { ...opening, prefill_source: 'user_default' };
  vi.mocked(authFetch).mockResolvedValue(Response.json(userDefault));
  await expect(readStartPrefill('alpha', null, signal, 'claude_code')).resolves.toEqual(userDefault);
  const url = new URL(String(vi.mocked(authFetch).mock.calls[0][0]));
  expect(url.searchParams.has('work_kind')).toBe(false);
  expect(Object.fromEntries(url.searchParams)).toEqual({ project_id: 'alpha', harness: 'claude_code' });
});

it('reads the pick recommended for a harness with no project, as Settings does', async () => {
  const recommended = { ...opening, prefill: { ...opening.prefill, harness: 'codex_tab', launch_mode: null, model: 'gpt-6.1-sol', effort: 'medium' },
    prefill_source: 'recommended' };
  vi.mocked(authFetch).mockResolvedValue(Response.json(recommended));
  await expect(readStartPrefill(null, null, signal, 'codex_tab')).resolves.toEqual(recommended);
  const url = new URL(String(vi.mocked(authFetch).mock.calls[0][0]));
  expect(Object.fromEntries(url.searchParams)).toEqual({ harness: 'codex_tab' });
});

it('only accepts an engine row on the unrestricted read or an explicit engine selection', async () => {
  const engine = { ...opening, prefill: { ...opening.prefill, harness: 'codex_engine', launch_mode: null,
    model: 'gpt-sol-6-1', effort: 'minimal' } };
  vi.mocked(authFetch).mockImplementation(async () => Response.json(engine));
  await expect(readStartPrefill('alpha', 'tests', signal)).resolves.toEqual(engine);
  expect(new URL(String(vi.mocked(authFetch).mock.calls[0][0])).href).not.toContain('harness=');
  await expect(readStartPrefill('alpha', 'tests', signal, 'codex_engine')).resolves.toEqual(engine);
  await expect(readStartPrefill('alpha', 'tests', signal, 'claude_code')).rejects.toThrow();
});

it('reads a saved hosted Claude opening', async () => {
  const hosted = { ...opening, prefill: { ...opening.prefill, launch_mode: 'mindshub' } };
  vi.mocked(authFetch).mockResolvedValue(Response.json(hosted));
  await expect(readStartPrefill('project', 'docs', signal)).resolves.toEqual(hosted);
});

it.each([
  { ...opening, prefill: { ...opening.prefill, harness: 'anton' } },
  { ...opening, prefill: { ...opening.prefill, harness: 'codex_tab', launch_mode: 'mindshub' } },
  { ...opening, prefill: { ...opening.prefill, effort: 'unrecognized' } },
  { ...opening, prefill: { ...opening.prefill, mode: 'other' } },
  { ...opening, prefill: { ...opening.prefill, harness: 'codex_engine', launch_mode: null, ultracode: true } },
  { ...opening, prefill_source: 'unrecognized' },
])('rejects an unusable opening', async result => {
  vi.mocked(authFetch).mockResolvedValue(Response.json(result));
  await expect(readStartPrefill('project', 'docs', signal)).rejects.toThrow('Couldn’t load the starting picks.');
});

it('posts the unmodified text and picks exactly once to Cowork’s own sidecar, and takes a receipt with no number', async () => {
  vi.mocked(authFetch).mockResolvedValue(Response.json(receipt, { status: 201 }));
  await expect(createStartWorkItem(request, signal, 'Alpha')).resolves.toEqual(receipt);
  expect(authFetch).toHaveBeenCalledExactlyOnceWith(new URL('/api/v1/factory/work-items', window.location.href).href, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request), signal,
  });
});

/* The answer's new row goes to the window's stores before the next read of
   the state, and an answer with no row, a null row from a sidecar that
   couldn't read it, or one the window can't read, still gives the receipt,
   since the work item exists either way. Only the unreadable row is logged. */
it("hands the answer's started rows to the window's stores and keeps them out of the receipt", async () => {
  const taken = vi.fn();
  const stop = subscribeStartedRows(taken);
  const started = { epoch: 7, as_of_seq: 15, work_items: [{ ...workItem(2, { title: 'Started' }), repositories: null }], open_asks: [] };
  vi.mocked(authFetch).mockResolvedValue(Response.json({ ...receipt, started }, { status: 201 }));
  await expect(createStartWorkItem(request, signal, 'Alpha')).resolves.toEqual(receipt);
  expect(taken).toHaveBeenCalledExactlyOnceWith({ epoch: 7, as_of_seq: 15, work_items: inboxSnapshotRows(started.work_items), open_asks: [] });
  vi.mocked(authFetch).mockResolvedValue(Response.json(receipt, { status: 201 }));
  await expect(createStartWorkItem(request, signal, 'Alpha')).resolves.toEqual(receipt);
  vi.mocked(authFetch).mockResolvedValue(Response.json({ ...receipt, started: null }, { status: 201 }));
  await expect(createStartWorkItem(request, signal, 'Alpha')).resolves.toEqual(receipt);
  expect(diagnostic).not.toHaveBeenCalledWith(expect.anything(), 'WARNING', 'factory_start_rows_unread', expect.anything());
  vi.mocked(authFetch).mockResolvedValue(Response.json({ ...receipt, started: { ...started, epoch: 'seven' } }, { status: 201 }));
  await expect(createStartWorkItem(request, signal, 'Alpha')).resolves.toEqual(receipt);
  expect(diagnostic).toHaveBeenCalledWith(expect.anything(), 'WARNING', 'factory_start_rows_unread', expect.anything());
  expect(taken).toHaveBeenCalledTimes(1);
  stop();
});

it('propagates the sidecar refusal and never converts an incomplete receipt to a launch', async () => {
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json({ detail: 'window_proof_required' }, { status: 403 }));
  await expect(createStartWorkItem(request, signal, 'Alpha')).rejects.toThrow('Open New work item again in the Cowork window and try again.');
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json({ id: receipt.id }));
  await expect(createStartWorkItem(request, signal, 'Alpha')).rejects.toThrow('Couldn’t create this work item. Try again.');
  /* A receipt without the create's last seq can't set the new work item's read point. */
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json({ id: receipt.id, proposal_ask_id: receipt.proposal_ask_id }));
  await expect(createStartWorkItem(request, signal, 'Alpha')).rejects.toThrow('Couldn’t create this work item. Try again.');
});

/* Desktop main says whether Factory is signed out (useFactoryAccount), and
   Start is off then, so the sidecar's 401s about Factory's account read as a
   failed start the user tries again. */
it.each(['factory_assertion_required', 'signed_in_account_required'])('reads a 401 %s as a failed start, not a sign-in', async (detail) => {
  vi.mocked(authFetch).mockResolvedValue(Response.json({ detail }, { status: 401 }));
  const error = await createStartWorkItem(request, signal, 'Alpha').catch(cause => cause);
  expect(error).toBeInstanceOf(StartRequestError);
  expect(error).not.toBeInstanceOf(StartSignInRequired);
  expect(error.message).toBe('Couldn’t create this work item. Try again.');
});

it.each([
  [401, 'invalid_token', 'Sign in to Cowork and try again.'],
  [404, 'project_not_found', 'Choose an available Project and try again.'],
])('offers an actionable message for a refused create (%s)', async (status, detail, message) => {
  vi.mocked(authFetch).mockResolvedValue(Response.json({ detail }, { status: Number(status) }));
  const error = await createStartWorkItem(request, signal, 'Alpha').catch(cause => cause);
  expect(error).toBeInstanceOf(StartCreateRefused);
  expect(error.message).toBe(message);
});

it.each([
  ['update_page_not_found', 'This page is no longer in the Library. Remove its address to create the work item without it.'],
  ['update_page_not_in_text', 'The page’s address is no longer in the text, so the agent would start without it. Add it back, then click Create.'],
] as const)('names the refusal of the page a Create would update (%s)', async (detail, message) => {
  vi.mocked(authFetch).mockResolvedValue(Response.json({ detail }, { status: 422 }));
  const error = await createStartWorkItem({ ...request, update_page_id: 'pg_0123456789abcdef0123456789abcdef' }, signal, 'Alpha')
    .catch(cause => cause);
  expect(error).toBeInstanceOf(StartCreateRefused);
  expect(error.message).toBe(message);
  expect(error.refusal).toBe(detail);
});

it('keeps the generic 422 sentence, and no page refusal, for any other invalid Start', async () => {
  vi.mocked(authFetch).mockResolvedValue(Response.json({ detail: 'work_kind is invalid' }, { status: 422 }));
  const error = await createStartWorkItem(request, signal, 'Alpha').catch(cause => cause);
  expect(error).toBeInstanceOf(StartCreateRefused);
  expect(error.message).toBe('Check the description and the Project’s repository settings, then try again.');
  expect(error.refusal).toBeNull();
});

/* Fix my PR's Start checks the PR before it makes anything, and each 409
   reason gets its own line, naming the Project where the reason is about it. */
it.each([
  ['pr_not_yours', 'This PR is someone else’s: use PR review.'],
  ['pr_not_open', 'This PR is closed. Fix my PR works on an open PR.'],
  ['pr_head_in_fork', 'This PR’s branch is in a fork. Fix my PR pushes only to a branch in Alpha’s repository.'],
  ['pr_out_of_project', 'This PR isn’t in one of Alpha’s repositories.'],
  ['pr_link_missing', 'Paste a link to your PR to use Fix my PR.'],
  ['pr_unreadable', 'Cowork couldn’t read this PR from GitHub. Check Alpha’s GitHub connection in Project settings.'],
] as const)('names a Fix my PR refusal (%s) and makes nothing', async (reason, message) => {
  vi.mocked(authFetch).mockResolvedValue(Response.json({ reason }, { status: 409 }));
  const error = await createStartWorkItem({ ...request, work_kind: 'pr_fix' }, signal, 'Alpha').catch(cause => cause);
  expect(error).toBeInstanceOf(PrFixRefused);
  expect(error.reason).toBe(reason);
  expect(error.message).toBe(message);
  expect(error.refusal).toBeNull();
  expect(authFetch).toHaveBeenCalledOnce();
});

/* The sidecar refuses a Start whose shown mode isn't the mode its work item
   would start in, and makes nothing, so the refusal is definite. Another
   status with the same reason stays an ambiguous failure. */
it('reads a 409 mode_changed as a definite refusal that made nothing', async () => {
  const body = { reason: 'mode_changed', mode: 'auto' };
  vi.mocked(authFetch).mockResolvedValue(Response.json(body, { status: 409 }));
  const error = await createStartWorkItem({ ...request, shown_mode: 'manual' }, signal, 'Alpha').catch(cause => cause);
  expect(error).toBeInstanceOf(StartModeChanged);
  expect(error).toBeInstanceOf(StartCreateRefused);
  expect(error.refusal).toBeNull();
  expect(error.message).toBe(sharedTranslator('factory')('startBox.errors.modeChanged'));
  expect(error.message).toBe('The project’s Mode changed after this box showed it, so nothing was created. Check the Mode, then click Create.');
  expect(startRefusal(409, JSON.stringify(body))).toBe('mode_changed');
  expect(startRefusal(500, JSON.stringify(body))).toBeNull();
  vi.mocked(authFetch).mockResolvedValue(Response.json(body, { status: 500 }));
  const other = await createStartWorkItem({ ...request, shown_mode: 'manual' }, signal, 'Alpha').catch(cause => cause);
  expect(other).not.toBeInstanceOf(StartCreateRefused);
});

it('reads a 409 tickets_unlinked as a definite refusal that names each ticket', async () => {
  const tickets = [{ ref: 'ENG-99999', result: 'not_found' }, { ref: 'ENG-1234', result: 'could_not_check' }];
  vi.mocked(authFetch).mockResolvedValue(Response.json({ reason: 'tickets_unlinked', tickets }, { status: 409 }));
  const error = await createStartWorkItem({ ...request, shown_ticket_refs: [] }, signal, 'Alpha').catch(cause => cause);
  expect(error).toBeInstanceOf(StartTicketsUnlinked);
  expect(error).toBeInstanceOf(StartCreateRefused);
  expect(error.tickets).toEqual(tickets);
  expect(error.refusal).toBeNull();
  vi.mocked(authFetch).mockResolvedValue(Response.json({ reason: 'tickets_unlinked', tickets }, { status: 500 }));
  expect(await createStartWorkItem(request, signal, 'Alpha').catch(cause => cause)).not.toBeInstanceOf(StartCreateRefused);
});

/* The reason alone says nothing was made, so the draft opens for editing. */
it.each([
  ['no tickets', {}],
  ['tickets that are no list', { tickets: 'ENG-1' }],
  ['an empty list', { tickets: [] }],
  ['a null ticket', { tickets: [null] }],
  ['a ticket with no ref', { tickets: [{ ref: 'ENG-1', result: 'not_found' }, { result: 'not_found' }] }],
  ['a result off the contract', { tickets: [{ ref: 'ENG-1', result: 'not_found' }, { ref: 'ENG-2', result: 'gone' }] }],
  ['more tickets than a Create can name', { tickets: Array.from({ length: 11 }, (_, n) => ({ ref: `ENG-${n + 1}`, result: 'not_found' })) }],
])('reads a tickets_unlinked body with %s as the generic refusal', async (_case, body) => {
  vi.mocked(authFetch).mockResolvedValue(Response.json({ reason: 'tickets_unlinked', ...body }, { status: 409 }));
  const error = await createStartWorkItem({ ...request, shown_ticket_refs: [] }, signal, 'Alpha').catch(cause => cause);
  expect(error).toBeInstanceOf(StartCreateRefused);
  expect(error).not.toBeInstanceOf(StartTicketsUnlinked);
  expect(error.message).toBe('Couldn’t create this work item. Try again.');
});

it('reads a PR refusal only from a 409', async () => {
  vi.mocked(authFetch).mockResolvedValue(Response.json({ reason: 'pr_not_yours' }, { status: 400 }));
  const error = await createStartWorkItem({ ...request, work_kind: 'pr_fix' }, signal, 'Alpha').catch(cause => cause);
  expect(error).not.toBeInstanceOf(PrFixRefused);
  expect(error.message).toBe('Couldn’t create this work item. Try again.');
});

/* A Create's body, which starts no agent: a to-do's Start carries the to-do, and a page's
   "Update it with an agent" carries the page, each only when its draft does. */
it('sends work_item_id only for a to-do’s draft, and update_page_id only for a page’s', () => {
  const draft = {
    projectId: request.project_id, text: 'Fix the flaky login test', kind: 'small_fix' as const,
    pick: { model: null, effort: null, ultracode: false }, opening: null, memoryLevel: 'warning' as const,
  };
  const plain = startRequestBody(draft);
  expect(plain).toEqual({
    request_id: expect.stringMatching(/^[0-9a-f-]{36}$/), project_id: request.project_id, text: 'Fix the flaky login test',
    work_kind: 'small_fix', pick: draft.pick, opening: null, memory_level: 'warning', coordinator_prepares: true,
  });
  const ownPicks = { harness: true, model: false, effort: false };
  expect(startRequestBody({ ...draft, ownPicks })).toMatchObject({ own_picks: ownPicks });
  expect(plain).not.toHaveProperty('own_picks');
  expect(plain).not.toHaveProperty('shown_ticket_refs');
  expect(startRequestBody({ ...draft, shownTicketRefs: [] })).toMatchObject({ shown_ticket_refs: [] });
  expect(plain).not.toHaveProperty('work_item_id');
  expect(plain).not.toHaveProperty('update_page_id');
  const todo = startRequestBody({ ...draft, workItemId: receipt.id, noteBaseVersion: 3 });
  expect(todo).toMatchObject({ work_item_id: receipt.id, note_base_version: 3 });
  expect(todo).not.toHaveProperty('update_page_id');
  expect(startRequestBody({ ...draft, noteBaseVersion: 3 })).not.toHaveProperty('note_base_version');
  expect(todo.request_id).not.toBe(plain.request_id);
  const page = startRequestBody({ ...draft, updatePageId: 'pg_0123456789abcdef0123456789abcdef' });
  expect(page).toMatchObject({ update_page_id: 'pg_0123456789abcdef0123456789abcdef' });
  expect(page).not.toHaveProperty('work_item_id');
});

/* The sidecar's refusals of a Start with `work_item_id`, in the bodies its
   `_start_todo` (cowork/factory/start_box.py) sends: a 409 `reason`, and a
   404 `detail`. */
it('names the refusal of a to-do that is no longer a Draft, which a retry with it repeats', async () => {
  vi.mocked(authFetch).mockResolvedValue(Response.json({ reason: 'not_a_draft_todo' }, { status: 409 }));
  const error = await createStartWorkItem({ ...request, work_item_id: receipt.id }, signal, 'Alpha').catch(cause => cause);
  expect(error).toBeInstanceOf(StartCreateRefused);
  expect(error.refusal).toBe('not_a_draft_todo');
  expect(error.message).toBe('This to-do already started or closed.');
});

it('says a to-do the sidecar no longer finds is gone, and only for a Start that names one', async () => {
  vi.mocked(authFetch).mockImplementation(async () => Response.json({ detail: 'work_item_not_found' }, { status: 404 }));
  const error = await createStartWorkItem({ ...request, work_item_id: receipt.id }, signal, 'Alpha').catch(cause => cause);
  expect(error).toBeInstanceOf(StartCreateRefused);
  expect(error.refusal).toBe('todo_gone');
  expect(error.message).toBe('This to-do is gone.');
  const plain = await createStartWorkItem(request, signal, 'Alpha').catch(cause => cause);
  expect(plain.refusal).toBeUndefined();
  expect(plain.message).toBe('Couldn’t create this work item. Try again.');
});

it('asks for a repository when the to-do names none of its Project’s several, and only for a Start that names a to-do', async () => {
  const body = { detail: 'This to-do has no repository, and its project has several. Select one, then start it.', reason: 'no_repository_selected' };
  vi.mocked(authFetch).mockImplementation(async () => Response.json(body, { status: 422 }));
  const error = await createStartWorkItem({ ...request, work_item_id: receipt.id }, signal, 'Alpha').catch(cause => cause);
  expect(error).toBeInstanceOf(StartCreateRefused);
  expect(error.message).toBe('Select a repository for this work item first.');
  expect(startRefusal(422, JSON.stringify(body))).toBe('invalid_input');
});

it.each([
  ['page_file_link', 'This to-do’s note can’t be saved: the page’s file is a link.'],
  ['page_file_unreadable', 'This to-do’s note can’t be saved: Cowork can’t read the page’s file.'],
  ['page_file_not_text', 'This to-do’s note can’t be saved: the page’s file isn’t valid UTF-8 text.'],
  ['page_file_too_large', 'This to-do’s note can’t be saved: the page’s file is too large.'],
  ['invalid_argument', 'This to-do’s note can’t be saved: the Library refused the text.'],
])('says why a to-do’s note can’t be saved when the sidecar refuses %s', async (reason, line) => {
  vi.mocked(authFetch).mockResolvedValue(Response.json({ reason }, { status: 409 }));
  const error = await createStartWorkItem({ ...request, work_item_id: receipt.id, note_base_version: 2 }, signal, 'Alpha')
    .catch(cause => cause);
  expect(error).toBeInstanceOf(StartCreateRefused);
  expect(error.refusal).toBe(reason);
  expect(error.message).toBe(line);
});

/* The rows as the snapshot's own parse reads them. */
function inboxSnapshotRows(rows: unknown[]) {
  return parseInboxSnapshot({ ...inboxSnapshot(), work_items: JSON.parse(JSON.stringify(rows)) }).work_items;
}
