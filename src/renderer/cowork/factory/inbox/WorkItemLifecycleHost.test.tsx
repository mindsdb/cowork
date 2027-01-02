import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { changeLocale } from '../../../lib/i18n';
import { authFetch } from '../../api';
import { factoryLaunch } from '../../../platform/host';
import { ToastProvider } from '../../components/ui/Toast';
import { FactoryWorkItemActions, useWorkItemActions, WorkItemBulkBar } from '../keys/workItemActions';
import { WorkItemLifecycleHost } from './WorkItemLifecycleHost';
import { buildEntries, type InboxEntry, type InboxSnapshot, type InboxWorkItem } from './inboxModel';
import { MalformedBody } from '../health/parseHelpers';
import { agent, ask, DRAFT_PR, minutesAgo, snapshot, workItem } from './inboxFixtures';
import { parseWorkItemCloseCheck, type CloseCheck, type MissingCheckout, type SessionFiles, type UnpushedBranch } from './workItemLifecycle';
import { usePendingMoves, withMoves } from './useFactoryInbox';

vi.mock('../../api', () => ({ BASE: '/api/v1', authFetch: vi.fn() }));
vi.mock('../../../platform/host', async importOriginal => ({
  ...await importOriginal<typeof import('../../../platform/host')>(),
  factoryLaunch: { stop: vi.fn(), stopNow: vi.fn() },
}));

const items = [workItem(12), workItem(14)];
const ids = items.map(item => item.id);
const retry = vi.fn();
const applyUpdates = vi.fn();
const moveItems = vi.fn();
const clearMoves = vi.fn();
const latest = buildEntries(snapshot({ work_items: items }));

/* A lifecycle answer as the sidecar sends it, whose rows are whole work items. */
type Answer = Omit<CloseCheck, 'results'> & { results: InboxWorkItem[] };
/* A close that offers Undo keeps its work items' folders 15 seconds, as the sidecar does. */
const undoUntil = (seconds = 15) => new Date(Date.now() + seconds * 1000).toISOString();
function response(fields: Partial<Answer> = {}) {
  const check: Answer = { kind: 'transition', closed: true, dropped: false, needs_confirm: false, results: items, open_asks: [], running_agents: [],
    uncommitted_files: [], session_files: [], unpushed_branches: [], missing_checkouts: [], unavailable: [], confirmation_token: null, undo_token: null,
    undo_until: fields.undo_token ? undoUntil() : null, ...fields };
  return Response.json(check);
}
function reply(fields: Partial<Answer> = {}) {
  vi.mocked(authFetch).mockResolvedValueOnce(response(fields));
}
const findings: Partial<Answer> = {
  needs_confirm: true, confirmation_token: 'checked-1',
  open_asks: [{ work_item_id: ids[0], ask_id: 'plan-12', session_id: null, summary: 'Plan waits for approval' }],
  running_agents: [
    { work_item_id: ids[0], session_id: 'build-12', name: 'Build', harness: 'claude_code', launch_seq: 32, stop_capability: 'graceful', doing: 'working' },
    { work_item_id: ids[1], session_id: 'answer-14', name: 'Answer', harness: 'anton', launch_seq: 34, stop_capability: 'graceful', doing: 'working' },
  ],
  uncommitted_files: ['part-a', 'part-b'].map(branch => ({ work_item_id: ids[0], repo: 'sync', branch, path: 'scratch.txt' })),
  unpushed_branches: [{ work_item_id: ids[1], repo: 'queue', branch: 'retry-a', commits: 1, compare_error: null }],
};

const closeHandoff = { session_id: 'build-12', sign_off_seq: 39, next_agent: 'review' as const, handoff_seq: 40 };
/* A sign-off's Stop here, whose own confirm already asked to close the work item. */
const confirmedAsk = { ask_id: 'sign-off-12', session_ids: ['build-12'] };
/* The same Stop here after a Send back to Build, which left Build's earlier attempt open. */
const confirmedAfterSendBack = { ask_id: 'sign-off-12', session_ids: ['build-12', 'build-12-first'] };

/* What each Stop here's close answered: whether its close began. */
const began: (boolean | undefined)[] = [];
function Single() {
  const actions = useWorkItemActions();
  return <><button onClick={() => actions.close?.([ids[0]], closeHandoff)}>Finish hand-off</button>
    <button onClick={() => { began.push(actions.close?.([ids[0]], undefined, confirmedAsk)); }}>Stop here</button>
    <button onClick={() => actions.close?.([ids[0]], undefined, confirmedAfterSendBack)}>Stop here after a Send back</button>
    <button onClick={() => actions.drop?.([ids[0]])}>Drop first</button><button onClick={() => actions.reopen?.(ids[0])}>Reopen item</button></>;
}
/* The host over `entries`, whose snapshot is `inboxSnapshot`, else one
   that holds the entries' work items alone. */
function host(entries = latest, showPending = false, storeKey = 'account-a', live = true, inboxSnapshot: InboxSnapshot | null = null) {
  return <ToastProvider><FactoryWorkItemActions>
    <WorkItemBulkBar ids={ids} onClear={vi.fn()} /><Single />
    <WorkItemLifecycleHost storeKey={storeKey} inbox={{ latest: entries, applyUpdates, moveItems, clearMoves,
      load: { retry, stale: false, failed: false, live, snapshot: inboxSnapshot ?? snapshot({ work_items: entries.map(entry => entry.item) }) } }}
      showPending={showPending} />
  </FactoryWorkItemActions></ToastProvider>;
}
function mount(entries = latest, showPending = false, storeKey = 'account-a') {
  return render(host(entries, showPending, storeKey));
}
beforeEach(() => {
  localStorage.clear();
  began.length = 0;
  vi.resetAllMocks();
  vi.mocked(factoryLaunch.stop).mockResolvedValue(true);
  vi.mocked(factoryLaunch.stopNow).mockResolvedValue(true);
});

it('names each running agent by its kind, and tells two Builds on one work item apart', async () => {
  const sessions = [agent('b1', ids[0], { name: 'build-8cb51212' }), agent('b2', ids[0], { name: 'build-8cb51212-b' })];
  reply({ ...findings, running_agents: sessions.map((row, index) => ({ work_item_id: ids[0], session_id: row.session_id, name: row.name,
    harness: 'claude_code' as const, launch_seq: 40 + index, stop_capability: 'graceful' as const, doing: 'working' as const })) });
  render(host(latest, false, 'account-a', true, snapshot({ work_items: items, sessions })));
  fireEvent.click(screen.getByTitle('Close (E)'));
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getAllByRole('radiogroup').map(group => group.getAttribute('aria-label'))).toEqual([
    expect.stringMatching(/^Build(?! 2)/), expect.stringMatching(/^Build 2/),
  ]);
  expect(screen.getByRole('radio', { name: /Stop Build 2/ })).toBeChecked();
  expect(dialog).not.toHaveTextContent('build-8cb51212');
});

it('names the Build whose stop failed as the dialog named it, beside the Build the user kept', async () => {
  const sessions = [agent('b1', ids[0], { name: 'build-8cb51212' }), agent('b2', ids[0], { name: 'build-8cb51212-b' })];
  const running_agents = sessions.map((row, index) => ({ work_item_id: ids[0], session_id: row.session_id, name: row.name,
    harness: 'claude_code' as const, launch_seq: 40 + index, stop_capability: 'graceful' as const, doing: 'working' as const }));
  reply({ ...findings, uncommitted_files: [], unpushed_branches: [], running_agents });
  reply({ running_agents });
  vi.mocked(factoryLaunch.stop).mockResolvedValue(false);
  render(host(latest, false, 'account-a', true, snapshot({ work_items: items, sessions })));
  fireEvent.click(screen.getByTitle('Close (E)'));
  const dialog = within(await screen.findByRole('dialog'));
  fireEvent.click(within(dialog.getByRole('radiogroup', { name: /^Build(?! 2)/ })).getByRole('radio', { name: /Keep/ }));
  fireEvent.click(dialog.getByRole('button', { name: 'Close anyway' }));
  expect(await screen.findByText(/Could not stop Build 2\./)).toBeVisible();
  expect(vi.mocked(factoryLaunch.stop).mock.calls.map(([session]) => session)).toEqual(['b2']);
});

it('cancels the whole selection at the file warning before any Stop, and rereads the checks on a second Close', async () => {
  reply(findings);
  mount();
  fireEvent.click(screen.getByTitle('Close (E)'));
  expect(await screen.findByRole('dialog')).toHaveTextContent('Plan waits for approval');
  expect(screen.getByRole('radio', { name: /Stop Build/ })).toBeChecked();
  expect(screen.getByRole('radio', { name: /Stop Answer/ })).toBeChecked();
  fireEvent.click(within(screen.getByRole('radiogroup', { name: /Answer/ })).getByRole('radio', { name: /Keep it running/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Close anyway' }));
  expect(await screen.findByText('sync · part-a · scratch.txt')).toBeVisible();
  expect(screen.getByText('sync · part-b · scratch.txt')).toBeVisible();
  expect(screen.getByText(/retry-a/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(authFetch).toHaveBeenCalledTimes(1);
  expect(applyUpdates).not.toHaveBeenCalled();
  expect(factoryLaunch.stop).not.toHaveBeenCalled();
  expect(factoryLaunch.stopNow).not.toHaveBeenCalled();
  reply(findings);
  fireEvent.click(screen.getByTitle('Close (E)'));
  expect(await screen.findByRole('radio', { name: /Stop Answer/ })).toBeChecked();
});

/* The check's asks carry no harness, and the sidecar gives a Codex tab's Plan
   mode question the tool's name as its summary. */
it("names a Codex tab's Plan mode question as its card does, not by its tool's name", async () => {
  reply({ ...findings, open_asks: [{ work_item_id: ids[0], ask_id: 'codex-question', session_id: null, summary: 'request_user_input' }] });
  mount();
  fireEvent.click(screen.getByTitle('Close (E)'));
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByText('Codex asks a question in its Terminal')).toBeVisible();
  expect(dialog).not.toHaveTextContent('request_user_input');
});

/* The check's asks carry no kind, and the sidecar sends a Claude Code agent's
   own question's texts, since its summary is its tool's name. */
it("names a Claude Code agent's own question by its text, or their count, not by its tool's name", async () => {
  reply({ ...findings, open_asks: [
    { work_item_id: ids[0], ask_id: 'claude-question', session_id: null, summary: 'AskUserQuestion', question_texts: ['Which checks run?'] },
    { work_item_id: ids[0], ask_id: 'claude-questions', session_id: null, summary: 'AskUserQuestion', question_texts: ['Which checks run?', 'Which branch?'] },
  ] });
  mount();
  fireEvent.click(screen.getByTitle('Close (E)'));
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByText('Which checks run?')).toBeVisible();
  expect(within(dialog).getByText('2 questions')).toBeVisible();
  expect(dialog).not.toHaveTextContent('AskUserQuestion');
});

it("asks a draft PR ask's question from its push and PR, with the branch as code, in the window's language", async () => {
  reply({ needs_confirm: true, confirmation_token: 'checked-1', open_asks: [{ work_item_id: ids[0], ask_id: 'draft-12', session_id: null,
    summary: 'Push jdoe/ENG-123-login-flake and open a draft PR on mindsdb/cowork into staging?', draft_pr: DRAFT_PR }] });
  mount();
  fireEvent.click(screen.getByTitle('Close (E)'));
  const dialog = await screen.findByRole('dialog');
  const item = within(dialog).getByText((_, element) => element?.tagName === 'LI'
    && element.textContent === 'Push jdoe/ENG-123-login-flake and open a draft PR on mindsdb/cowork into staging?');
  expect(within(item).getByText(DRAFT_PR.head).tagName).toBe('CODE');
  await act(() => changeLocale('de'));
  try {
    expect(item).toHaveTextContent(/^jdoe\/ENG-123-login-flake pushen und auf mindsdb\/cowork einen PR-Entwurf nach staging öffnen\?$/);
    expect(within(item).getByText(DRAFT_PR.head).tagName).toBe('CODE');
  } finally {
    await act(() => changeLocale('en'));
  }
});

it("lists an agent that waits on the user once, as needing the user, with its own ask folded in and its name in Keep's note", async () => {
  const build = { ...findings.running_agents![0], doing: 'needs_you' as const };
  reply({ needs_confirm: true, confirmation_token: 'checked-1', running_agents: [build],
    open_asks: [{ work_item_id: ids[0], ask_id: 'question-12', session_id: 'build-12', summary: 'Retry 3 or 5 times?' }] });
  mount();
  fireEvent.click(screen.getByTitle('Close (E)'));
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByText('1 thing is still open')).toBeVisible();
  expect(within(dialog).getAllByRole('listitem').map(row => row.textContent)).toEqual(['Build needs you.']);
  expect(within(dialog).getByRole('radiogroup')).toHaveAccessibleName('Build needs you.');
  expect(within(dialog).getByText('The work item stays open until Build ends.')).toBeVisible();
});

it("counts an ask of no listed agent on its own, beside an agent that works", async () => {
  reply({ needs_confirm: true, confirmation_token: 'checked-1', running_agents: [findings.running_agents![0]],
    open_asks: [{ work_item_id: ids[0], ask_id: 'plan-12', session_id: 'plan-1', summary: 'Plan waits for approval' }] });
  mount();
  fireEvent.click(screen.getByTitle('Close (E)'));
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByText('2 things are still open')).toBeVisible();
  expect(within(dialog).getAllByRole('listitem').map(row => row.textContent)).toEqual(['Plan waits for approval', 'Build is still running.']);
});

it.each([
  ['works', 'working', 'Build is still running.'],
  ['needs the user for something else', 'needs_you', 'Build needs you.'],
] as const)("lists a question on a page on its own while the agent that wrote the page %s", async (_case, doing, line) => {
  const asks = [ask('page-question', { kind: 'question', session_id: 'build-12', work_item_id: ids[0], page_id: 'pr-812' }),
    ask('question-12', { kind: 'question', session_id: 'build-12', work_item_id: ids[0] })];
  reply({ needs_confirm: true, confirmation_token: 'checked-1', running_agents: [{ ...findings.running_agents![0], doing }],
    open_asks: [{ work_item_id: ids[0], ask_id: 'page-question', session_id: 'build-12', summary: 'Is this table right?' },
      ...doing === 'needs_you' ? [{ work_item_id: ids[0], ask_id: 'question-12', session_id: 'build-12', summary: 'Retry 3 or 5 times?' }] : []] });
  render(host(latest, false, 'account-a', true, snapshot({ work_items: items, open_asks: asks })));
  fireEvent.click(screen.getByTitle('Close (E)'));
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getAllByRole('listitem').map(row => row.textContent)).toEqual(['Is this table right?', line]);
});

it("reads each ask by what the Inbox knows of it, so only a write to approve keeps a file's name as written", async () => {
  const summaries = { 'sign-off-12': 'TLDR; Fixed the **flaky** test.', 'question-12': 'TLDR; Which **region**?',
    'write-12': 'delete_file on `github` (path="src/__init__.py")' };
  const asks = [ask('sign-off-12', { kind: 'sign_off', session_id: null, work_item_id: ids[0] }),
    ask('question-12', { kind: 'question', session_id: null, work_item_id: ids[0] }),
    ask('write-12', { kind: 'question', session_id: null, work_item_id: ids[0], source: 'anton_stream', harness: 'anton', expiry_effect: 'deny' })];
  reply({ needs_confirm: true, confirmation_token: 'checked-1',
    open_asks: Object.entries(summaries).map(([ask_id, summary]) => ({ work_item_id: ids[0], ask_id, session_id: null, summary })) });
  render(host(latest, false, 'account-a', true, snapshot({ work_items: items, open_asks: asks })));
  fireEvent.click(screen.getByTitle('Close (E)'));
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getAllByRole('listitem').map(row => row.textContent))
    .toEqual(['Fixed the flaky test.', 'Which region?', 'delete_file on github (path="src/__init__.py")']);
});

it('reads an agent from a sidecar that names no reason as working, and refuses a reason it does not know', async () => {
  const body = await response({ running_agents: [findings.running_agents![0]] }).json() as { running_agents: Record<string, unknown>[] };
  const [{ doing: _doing, ...unnamed }] = body.running_agents;
  expect(parseWorkItemCloseCheck({ ...body, running_agents: [unnamed] }).running_agents[0].doing).toBe('working');
  expect(() => parseWorkItemCloseCheck({ ...body, running_agents: [{ ...unnamed, doing: 'resting' }] })).toThrow(MalformedBody);
});

it('reads what a Linear ask writes from the check, and refuses a write it does not know', async () => {
  const linear = { work_item_id: ids[0], ask_id: 'ticket-12', session_id: null, summary: 'Create the Linear ticket', linear_kind: 'ticket' } as const;
  const other = { work_item_id: ids[0], ask_id: 'plan-12', session_id: null, summary: 'Plan waits for approval' };
  const body = await response({ open_asks: [linear, other] }).json() as Record<string, unknown>;
  expect(parseWorkItemCloseCheck(body).open_asks).toEqual([linear, other]);
  expect(() => parseWorkItemCloseCheck({ ...body, open_asks: [{ ...linear, linear_kind: 'comment' }] })).toThrow(MalformedBody);
});

it('rechecks changed findings, then stops only the selected agents after the final confirmation', async () => {
  reply(findings);
  reply({ ...findings, confirmation_token: 'changed-2', uncommitted_files: [], unpushed_branches: [] });
  reply({ running_agents: findings.running_agents });
  mount();
  fireEvent.click(screen.getByTitle('Close (E)'));
  fireEvent.click(await screen.findByRole('button', { name: 'Close anyway' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Close and keep the branch' }));
  expect(await screen.findByText('The checks changed. Review them again.')).toBeVisible();
  expect(factoryLaunch.stop).not.toHaveBeenCalled();
  fireEvent.click(within(screen.getByRole('radiogroup', { name: /Build/ })).getByRole('radio', { name: /Keep it running/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Close anyway' }));
  await waitFor(() => expect(factoryLaunch.stop).toHaveBeenCalledExactlyOnceWith('answer-14', 34, ids[1], expect.any(String)));
  expect(factoryLaunch.stopNow).not.toHaveBeenCalled();
  const operation_id = vi.mocked(factoryLaunch.stop).mock.calls[0][3];
  expect(vi.mocked(authFetch).mock.calls.map(([url, request]) => [url, JSON.parse(String(request?.body))])).toEqual([
    ['/api/v1/factory/work-items/bulk', { ids, action: 'done', operation_id }],
    ['/api/v1/factory/work-items/bulk', { ids, action: 'done', operation_id, confirm: true, confirmation_token: 'checked-1', keep_branches: true }],
    ['/api/v1/factory/work-items/bulk', { ids, action: 'done', operation_id, confirm: true, confirmation_token: 'changed-2', keep_branches: true }],
  ]);
});

it('drops a clean group without a dialog, groups its Undo, and reopens a single work item', async () => {
  reply({ closed: false, dropped: true, undo_token: 'group-1' }); reply(); reply();
  mount();
  fireEvent.click(screen.getByTitle('Drop (X)'));
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(retry).toHaveBeenCalledTimes(2));
  fireEvent.click(screen.getByRole('button', { name: 'Reopen item' }));
  await waitFor(() => expect(retry).toHaveBeenCalledTimes(3));
  expect(applyUpdates).toHaveBeenCalledTimes(3);
  expect(vi.mocked(authFetch).mock.calls[1][0]).toBe('/api/v1/factory/work-items/bulk/undo');
  expect(JSON.parse(String(vi.mocked(authFetch).mock.calls[1][1]?.body))).toEqual({ undo_token: 'group-1' });
  expect(vi.mocked(authFetch).mock.lastCall?.[0]).toBe('/api/v1/factory/work-items/' + ids[0] + '/reopen');
  expect(factoryLaunch.stop).not.toHaveBeenCalled();
});

/* A read that left the dropped items out lists no item this window dropped,
   so the item's absence there settles the drop. A read with the dropped
   items that lacks the item doesn't. */
it('settles a drop once a read that left the dropped items out lacks the item', async () => {
  const droppedRow = { ...items[0], state: 'dropped' as const, updated_at: '2026-12-19T12:00:00Z' };
  reply({ closed: false, dropped: true, results: [droppedRow], undo_token: 'drop-1' });
  const view = mount();
  fireEvent.click(screen.getByRole('button', { name: 'Drop first' }));
  await waitFor(() => expect(retry).toHaveBeenCalledOnce());
  const rest = snapshot({ work_items: [items[1]] });
  view.rerender(host(buildEntries(rest), false, 'account-a', true, rest));
  expect(applyUpdates).not.toHaveBeenCalled();
  view.rerender(host(buildEntries(rest), false, 'account-a', true, { ...rest, left_out: ['dropped'] }));
  expect(applyUpdates).toHaveBeenCalledOnce();
});

it('starts no Close or Drop until the stream is live, then starts them once it is', async () => {
  reply({ closed: false, dropped: true, undo_token: 'group-1' });
  const view = render(host(latest, false, 'account-a', false));
  fireEvent.click(screen.getByTitle('Drop (X)'));
  fireEvent.click(screen.getByTitle('Close (E)'));
  await act(async () => {});
  expect(authFetch).not.toHaveBeenCalled();
  view.rerender(host(latest, false, 'account-a', true));
  fireEvent.click(screen.getByTitle('Drop (X)'));
  await screen.findByRole('button', { name: 'Undo' });
  expect(vi.mocked(authFetch).mock.calls[0][0]).toBe('/api/v1/factory/work-items/bulk');
});

it("sends no Close from the dialog while the stream is down, says it waits, and sends it once the stream is back", async () => {
  reply({ ...findings, uncommitted_files: [], unpushed_branches: [] });
  reply({ running_agents: findings.running_agents });
  const view = render(host());
  fireEvent.click(screen.getByTitle('Close (E)'));
  const proceed = await screen.findByRole('button', { name: 'Close anyway' });
  expect(screen.queryByText('Close waits until Cowork reconnects.')).toBeNull();
  view.rerender(host(latest, false, 'account-a', false));
  expect(within(screen.getByRole('dialog')).getByRole('status')).toHaveTextContent('Close waits until Cowork reconnects.');
  expect(proceed).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();
  fireEvent.click(proceed);
  await act(async () => {});
  expect(authFetch).toHaveBeenCalledTimes(1);
  expect(factoryLaunch.stop).not.toHaveBeenCalled();
  view.rerender(host(latest, false, 'account-a', true));
  expect(screen.queryByText('Close waits until Cowork reconnects.')).toBeNull();
  fireEvent.click(proceed);
  /* Each agent that can stop gracefully stops by default. */
  await waitFor(() => expect(factoryLaunch.stop).toHaveBeenCalledTimes(2));
  expect(vi.mocked(factoryLaunch.stop).mock.calls.map(([session]) => session)).toEqual(['build-12', 'answer-14']);
  expect(JSON.parse(String(vi.mocked(authFetch).mock.calls[1][1]?.body))).toMatchObject({ confirmation_token: 'checked-1' });
});

it('replays a saved Close only once the stream is live', async () => {
  reply({ ...findings, uncommitted_files: [], unpushed_branches: [] });
  reply({ running_agents: findings.running_agents });
  vi.mocked(factoryLaunch.stop).mockResolvedValueOnce(false);
  const first = mount();
  fireEvent.click(screen.getByTitle('Close (E)'));
  fireEvent.click(await screen.findByRole('button', { name: 'Close anyway' }));
  await screen.findByText(/Could not stop Build/);
  first.unmount();
  reply({ running_agents: findings.running_agents });
  const second = render(host(latest, false, 'account-a', false));
  await act(async () => {});
  expect(authFetch).toHaveBeenCalledTimes(2);
  /* Build's Stop failed and Answer's took; only Build's waits for the replay. */
  expect(factoryLaunch.stop).toHaveBeenCalledTimes(2);
  second.rerender(host(latest, false, 'account-a', true));
  await waitFor(() => expect(factoryLaunch.stop).toHaveBeenCalledTimes(3));
  expect(factoryLaunch.stop).toHaveBeenLastCalledWith('build-12', 32, ids[0], expect.any(String));
  expect(JSON.parse(String(vi.mocked(authFetch).mock.calls[2][1]?.body))).toMatchObject({ replay_only: true });
});

it('waits for both restored work items when a grouped Undo overtakes the Drop snapshot', async () => {
  const dropped = items.map(item => ({ ...item, state: 'dropped' as const, updated_at: minutesAgo(2) }));
  const restored = items.map(item => ({ ...item, updated_at: minutesAgo(1) }));
  reply({ closed: false, dropped: true, undo_token: 'group-1', results: dropped });
  reply({ results: restored });
  const app = mount();
  fireEvent.click(screen.getByTitle('Drop (X)'));
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(retry).toHaveBeenCalledTimes(2));
  // The initial snapshot has the restored state but predates both mutations.
  expect(applyUpdates).not.toHaveBeenCalled();
  app.rerender(host(buildEntries(snapshot({ work_items: dropped }))));
  expect(applyUpdates).not.toHaveBeenCalled();
  app.rerender(host(buildEntries(snapshot({ work_items: restored }))));
  expect(applyUpdates).toHaveBeenCalledTimes(1);
  app.rerender(host(buildEntries(snapshot({ work_items: [...restored, workItem(17)] }))));
  expect(applyUpdates).toHaveBeenCalledTimes(1);
});

it('presents the merge checks restored from the store and leaves an unavailable worktree pending', async () => {
  reply({ needs_confirm: true, unavailable: [{ work_item_id: ids[0], reason: 'The verified checkout was moved.' }] });
  const entries = buildEntries(snapshot({ work_items: [{ ...items[0], pending_close: 'merge' }] }));
  mount(entries, true);
  expect(await screen.findByRole('alert')).toHaveTextContent('Cowork could not check');
  expect(screen.getByRole('alert')).toHaveTextContent('The verified checkout was moved.');
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(authFetch).toHaveBeenCalledTimes(1);
  expect(vi.mocked(authFetch).mock.lastCall?.[0]).toBe('/api/v1/factory/work-items/' + ids[0] + '/done');
});

/* A deleted project's repository whose checkout Cowork can't find. */
const missing = (fields: Partial<MissingCheckout> = {}): MissingCheckout => ({
  work_item_id: ids[0], repo: 'acme/sync', branch: 'retry-sync', path: '/work/sync', folder: '/worktrees/bw_1/sync', ...fields,
});

it.each([['drop', 'Drop first', 'Drop anyway'], ['done', 'Finish hand-off', 'Close']] as const)(
  "names a deleted project's missing checkout and the folder kept, and one confirm finishes the %s", async (action, open, proceed) => {
    reply({ needs_confirm: true, confirmation_token: 'checked-1', results: [items[0]], missing_checkouts: [missing()] });
    reply({ closed: action === 'done', dropped: action === 'drop', results: [items[0]] });
    mount();
    fireEvent.click(screen.getByRole('button', { name: open }));
    const dialog = within(await screen.findByRole('dialog'));
    const alert = dialog.getByRole('alert');
    expect(alert).toHaveTextContent('The project was deleted, and Cowork can’t find or verify this checkout');
    expect(within(alert).getByRole('listitem')).toHaveTextContent(
      'acme/sync · retry-syncLast known path: /work/syncWorktree folder that stays on disk: /worktrees/bw_1/sync');
    expect(dialog.queryByRole('button', { name: 'Retry' })).toBeNull();
    fireEvent.click(dialog.getByRole('button', { name: proceed }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const [preview, confirm] = sent();
    expect(confirm).toEqual({ ...preview, confirm: true, confirmation_token: 'checked-1', keep_branches: true });
  });

it('says when no record names a missing checkout, and names no folder where none stays', async () => {
  reply({ needs_confirm: true, confirmation_token: 'checked-1', missing_checkouts: [missing({ path: null, folder: null }), missing({ repo: 'acme/web' })] });
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Drop first' }));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('can’t find or verify these checkouts');
  const [unknown, known] = within(alert).getAllByRole('listitem');
  expect(unknown).toHaveTextContent(/^acme\/sync · retry-syncCowork has no record of its path\.$/);
  expect(known).toHaveTextContent('/work/sync');
});

it('offers only Retry while another checkout has a problem, beside the missing one', async () => {
  reply({ needs_confirm: true, missing_checkouts: [missing()], unavailable: [{ work_item_id: ids[0], reason: 'A different Git checkout is now at /work/api.' }] });
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Drop first' }));
  const dialog = within(await screen.findByRole('dialog'));
  expect(dialog.getAllByRole('alert').map(row => row.textContent)).toEqual([
    expect.stringContaining('A different Git checkout is now at /work/api.'), expect.stringContaining('/work/sync'),
  ]);
  expect(dialog.getByRole('button', { name: 'Retry' })).toBeVisible();
  expect(dialog.queryByRole('button', { name: 'Drop anyway' })).toBeNull();
});

it('names a missing checkout beside the other repository’s uncommitted files', async () => {
  reply({ needs_confirm: true, confirmation_token: 'checked-1', missing_checkouts: [missing()],
    uncommitted_files: [{ work_item_id: ids[0], repo: 'acme/api', branch: 'retry-sync', path: 'draft.txt' }] });
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Drop first' }));
  const dialog = await screen.findByRole('dialog', { name: 'Discard local changes?' });
  expect(within(dialog).getByText('acme/api · retry-sync · draft.txt')).toBeVisible();
  expect(within(dialog).getByRole('alert')).toHaveTextContent('/work/sync');
});

it('reads missing checkouts, reads a sidecar without them as none, and refuses a malformed one', async () => {
  const rows = [missing(), missing({ path: null, folder: null })];
  const body = await response({ missing_checkouts: rows }).json() as Record<string, unknown>;
  expect(parseWorkItemCloseCheck(body).missing_checkouts).toEqual(rows);
  expect(parseWorkItemCloseCheck({ ...body, missing_checkouts: undefined }).missing_checkouts).toEqual([]);
  expect(() => parseWorkItemCloseCheck({ ...body, missing_checkouts: [{ ...rows[0], path: 3 }] })).toThrow(MalformedBody);
});

/* What the close loses with the folders of Session 2, started from the first work item's Build. */
const sessionLoss = (fields: Partial<SessionFiles> = {}): SessionFiles => ({
  work_item_id: ids[0], session_id: 's2', number: 2, files: ['api · draft.py', 'web · scratch.ts'], count: 21, unread_folders: ['docs'], ...fields,
});

it.each([['drop', 'Drop first'], ['done', 'Finish hand-off']] as const)(
  'names the files each session loses, and asks before the %s', async (action, open) => {
    reply({ needs_confirm: true, confirmation_token: 'checked-1', results: [items[0]], session_files: [sessionLoss()] });
    reply({ closed: action === 'done', dropped: action === 'drop', results: [items[0]] });
    mount();
    fireEvent.click(screen.getByRole('button', { name: open }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Discard local changes?' }));
    expect(dialog.getByRole('heading', { name: 'Session 2' })).toBeVisible();
    expect(dialog.getByText('21 uncommitted files will be lost.')).toBeVisible();
    expect(dialog.getAllByRole('listitem').map(row => row.textContent)).toEqual(['api · draft.py', 'web · scratch.ts', 'and 19 more', 'docs']);
    expect(dialog.getByText('Cowork couldn’t read this folder. Uncommitted files in it will be lost.')).toBeVisible();
    /* No recovery folder keeps a session's files. */
    expect(dialog.queryByText(/recovery folder/)).toBeNull();
    expect(authFetch).toHaveBeenCalledOnce();
    fireEvent.click(dialog.getByRole('button', { name: 'Discard and continue' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const [preview, confirm] = sent();
    expect(confirm).toEqual({ ...preview, confirm: true, confirmation_token: 'checked-1', keep_branches: true });
  });

it('reads the files of sessions, reads an answer without them as none, and refuses a malformed one', async () => {
  const rows = [sessionLoss(), sessionLoss({ session_id: 's3', number: 3, files: [], count: 0 })];
  const body = await response({ session_files: rows }).json() as Record<string, unknown>;
  expect(parseWorkItemCloseCheck(body).session_files).toEqual(rows);
  expect(parseWorkItemCloseCheck({ ...body, session_files: undefined }).session_files).toEqual([]);
  for (const wrong of [{ count: '2' }, { files: 'draft.py' }, { unread_folders: null }, { number: 'two' }, { session_id: undefined }]) {
    expect(() => parseWorkItemCloseCheck({ ...body, session_files: [{ ...rows[0], ...wrong }] })).toThrow(MalformedBody);
  }
});

it('keeps the agent running when the response does not confirm the requested transition', async () => {
  reply({ ...findings, uncommitted_files: [], unpushed_branches: [] });
  reply({ closed: false, dropped: false, running_agents: findings.running_agents });
  mount();
  fireEvent.click(screen.getByTitle('Close (E)'));
  fireEvent.click(await screen.findByRole('button', { name: 'Close anyway' }));
  expect(await screen.findByText(/Could not update the work item/)).toBeVisible();
  expect(factoryLaunch.stop).not.toHaveBeenCalled();
  expect(factoryLaunch.stopNow).not.toHaveBeenCalled();
});

it('drops the previous account’s late confirmation before sending Stop in the next account', async () => {
  reply({ ...findings, uncommitted_files: [], unpushed_branches: [] });
  let release!: (response: Response) => void;
  vi.mocked(authFetch).mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
  const mounted = mount();
  fireEvent.click(screen.getByTitle('Close (E)'));
  fireEvent.click(await screen.findByRole('button', { name: 'Close anyway' }));
  const previous = vi.mocked(authFetch).mock.lastCall?.[1]?.signal;
  mounted.unmount();
  mount(latest, false, 'account-b');
  expect(previous?.aborted).toBe(true);
  await act(async () => release(response({
    ...findings, closed: true, dropped: false, needs_confirm: false, results: items,
  })));
  expect(factoryLaunch.stop).not.toHaveBeenCalled();
  expect(factoryLaunch.stopNow).not.toHaveBeenCalled();
  expect(retry).not.toHaveBeenCalled();
});

it('checks restored cleanup on the original dropped item and asks again about its new contents', async () => {
  const id = ids[0];
  reply({ needs_confirm: true, confirmation_token: 'new-local-contents',
    uncommitted_files: [{ work_item_id: id, repo: 'sync', branch: 'retry-sync', path: 'after-close.txt' }] });
  reply({ kind: 'cleanup', closed: false, dropped: true, undo_token: 'old-group', results: [items[0]] });
  const entries = buildEntries(snapshot({ work_items: [{ ...items[0], state: 'dropped', pending_close: 'cleanup' }] }));
  mount(entries, true);
  expect(await screen.findByText('sync · retry-sync · after-close.txt')).toBeVisible();
  expect(screen.getByRole('dialog', { name: 'Discard local changes?' })).toHaveTextContent(items[0].title);
  expect(screen.getByRole('dialog')).toHaveTextContent('retained-worktrees recovery folder');
  expect(screen.queryByText('Uncommitted files')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Discard…' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Discard and continue' })).toHaveClass('danger');
  fireEvent.click(screen.getByRole('button', { name: 'Discard and continue' }));
  await waitFor(() => expect(retry).toHaveBeenCalledTimes(1));
  const operation_id = JSON.parse(String(vi.mocked(authFetch).mock.calls[0][1]?.body)).operation_id;
  const pending = { reason: 'cleanup', changed_seq: items[0].changed_seq };
  expect(vi.mocked(authFetch).mock.calls.map(([url, init]) => [url, JSON.parse(String(init?.body))])).toEqual([
    ['/api/v1/factory/work-items/' + id + '/drop', { operation_id, pending }],
    ['/api/v1/factory/work-items/' + id + '/drop', { operation_id, pending, confirm: true, confirmation_token: 'new-local-contents', keep_branches: true }],
  ]);
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  expect(factoryLaunch.stop).not.toHaveBeenCalled();
});

it('reports the individual failed graceful Stop, and stops Anton on its default with the same graceful Stop', async () => {
  reply({ ...findings, uncommitted_files: [], unpushed_branches: [] });
  reply({ running_agents: findings.running_agents });
  vi.mocked(factoryLaunch.stop).mockResolvedValueOnce(false);
  mount();
  fireEvent.click(screen.getByTitle('Close (E)'));
  fireEvent.click(await screen.findByRole('button', { name: 'Close anyway' }));
  expect(await screen.findByText(/Could not stop Build/)).toBeVisible();
  expect(screen.queryByText(/Could not stop Answer/)).toBeNull();
  expect(vi.mocked(factoryLaunch.stop).mock.calls).toEqual([
    ['build-12', 32, ids[0], expect.any(String)], ['answer-14', 34, ids[1], expect.any(String)],
  ]);
  expect(factoryLaunch.stopNow).not.toHaveBeenCalled();
});

it('reads a close check that offers an agent any Stop but the graceful one as a failed check', async () => {
  const check = await response(findings).json() as CloseCheck;
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json({
    ...check, running_agents: [{ ...findings.running_agents![1], stop_capability: 'now' }],
  }));
  mount();
  fireEvent.click(screen.getByTitle('Close (E)'));
  expect(await screen.findByText(/Could not update the work item/)).toBeVisible();
  expect(screen.queryByRole('dialog', { name: 'Close ' + items[0].title + '?' })).toBeNull();
  expect(factoryLaunch.stop).not.toHaveBeenCalled();
  expect(factoryLaunch.stopNow).not.toHaveBeenCalled();
});

it.each([
  ['a string', 'Which checks run?'],
  ['a list that holds a number', ['Which checks run?', 2]],
])("reads a close check whose question's texts are %s as a failed check", async (_, texts) => {
  const check = await response(findings).json() as CloseCheck;
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json({
    ...check, open_asks: [{ work_item_id: ids[0], ask_id: 'claude-question', session_id: null, summary: 'AskUserQuestion', question_texts: texts }],
  }));
  mount();
  fireEvent.click(screen.getByTitle('Close (E)'));
  expect(await screen.findByText(/Could not update the work item/)).toBeVisible();
  expect(screen.queryByRole('dialog', { name: 'Close ' + items[0].title + '?' })).toBeNull();
  expect(factoryLaunch.stop).not.toHaveBeenCalled();
});

/* The sidecar leaves the key off every other ask; null reads as no texts. */
it('reads null question texts as none, so the ask keeps its summary', async () => {
  const check = await response(findings).json() as CloseCheck;
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json({
    ...check, open_asks: [{ work_item_id: ids[0], ask_id: 'plan-12', session_id: null, summary: 'Plan waits for approval', question_texts: null }],
  }));
  mount();
  fireEvent.click(screen.getByTitle('Close (E)'));
  expect(await screen.findByRole('dialog')).toHaveTextContent('Plan waits for approval');
});

it.each([null, 33])('does not dispatch a Stop to an unverified launch %s', async launch_seq => {
  const agent = findings.running_agents![0];
  reply({ ...findings, running_agents: [{ ...agent, launch_seq }], uncommitted_files: [], unpushed_branches: [] });
  reply({ running_agents: [{ ...agent, launch_seq: launch_seq === null ? null : launch_seq + 1 }] });
  mount();
  fireEvent.click(screen.getByTitle('Close (E)'));
  fireEvent.click(await screen.findByRole('button', { name: 'Close anyway' }));
  if (launch_seq === null) await waitFor(() => expect(retry).toHaveBeenCalledTimes(1));
  else expect(await screen.findByText(/Could not stop Build/)).toBeVisible();
  expect(factoryLaunch.stop).not.toHaveBeenCalled();
  expect(factoryLaunch.stopNow).not.toHaveBeenCalled();
});

it('surfaces a safe restore conflict returned by the sidecar', async () => {
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json({ detail: 'Branch retry-sync now belongs to another checkout.' }, { status: 409 }));
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Reopen item' }));
  expect(await screen.findByText('Branch retry-sync now belongs to another checkout.')).toBeVisible();
  expect(applyUpdates).not.toHaveBeenCalled();
});

it('preserves a Keep choice when only the checked files change', async () => {
  reply(findings);
  reply({ ...findings, confirmation_token: 'new-files', uncommitted_files: [], unpushed_branches: [] });
  reply({ running_agents: findings.running_agents });
  mount();
  fireEvent.click(screen.getByTitle('Close (E)'));
  const build = await screen.findByRole('radiogroup', { name: /Build/ });
  fireEvent.click(within(build).getByRole('radio', { name: /Keep it running/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Close anyway' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Close and keep the branch' }));
  expect(await screen.findByText('The checks changed. Review them again.')).toBeVisible();
  expect(within(screen.getByRole('radiogroup', { name: /Build/ })).getByRole('radio', { name: /Keep it running/ })).toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: 'Close anyway' }));
  await waitFor(() => expect(retry).toHaveBeenCalled());
  expect(factoryLaunch.stop).toHaveBeenCalledExactlyOnceWith('answer-14', 34, ids[1], expect.any(String));
});

it('tells the user a checked session with no available Stop ends without a note, and sends it no Stop', async () => {
  const agent = { ...findings.running_agents![0], stop_capability: null };
  reply({ needs_confirm: true, confirmation_token: 'checked', running_agents: [agent] });
  reply({ running_agents: [agent] });
  mount();
  fireEvent.click(screen.getByTitle('Close (E)'));
  expect(await screen.findByText('Build cannot write a note at this stage, so it ends without one.')).toBeVisible();
  expect(screen.queryByRole('radio')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Close anyway' }));
  await waitFor(() => expect(retry).toHaveBeenCalled());
  expect(factoryLaunch.stop).not.toHaveBeenCalled();
});

it.each([true, false])('recovers the same clean Drop and Undo after a lost response (single=%s)', async single => {
  vi.mocked(authFetch).mockRejectedValueOnce(new TypeError('Connection lost'));
  const app = mount();
  fireEvent.click(single ? screen.getByText('Drop first') : screen.getByTitle('Drop (X)'));
  await screen.findByText(/Could not update the work item/);
  const [path, init] = vi.mocked(authFetch).mock.calls[0];
  const original = JSON.parse(String(init?.body));
  app.unmount();
  reply({ closed: false, dropped: true, results: single ? [items[0]] : items, undo_token: 'original-group' });
  reply();
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(3));
  const [secondPath, replay] = vi.mocked(authFetch).mock.calls[1];
  expect(secondPath).toBe(path);
  expect(JSON.parse(String(replay?.body))).toEqual({ ...original, replay_only: true });
  expect(JSON.parse(String(vi.mocked(authFetch).mock.calls[2][1]?.body))).toEqual({ undo_token: 'original-group' });
});

it('waits for the selected Stop before offering a usable manual Close Undo', async () => {
  reply({ ...findings, uncommitted_files: [], unpushed_branches: [] });
  reply({ running_agents: findings.running_agents, undo_token: 'manual-close' });
  reply();
  let acknowledge!: (ok: boolean) => void;
  vi.mocked(factoryLaunch.stop).mockImplementationOnce(() => new Promise(resolve => { acknowledge = resolve; }));
  mount();
  fireEvent.click(screen.getByTitle('Close (E)'));
  fireEvent.click(await screen.findByRole('button', { name: 'Close anyway' }));
  await waitFor(() => expect(factoryLaunch.stop).toHaveBeenCalled());
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  await act(async () => acknowledge(true));
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(3));
  expect(JSON.parse(String(vi.mocked(authFetch).mock.calls[2][1]?.body))).toEqual({ undo_token: 'manual-close' });
});

it('recovers the original launch and selection only in their original account after a failed Stop', async () => {
  reply({ ...findings, uncommitted_files: [], unpushed_branches: [] });
  reply({ running_agents: findings.running_agents });
  vi.mocked(factoryLaunch.stop).mockResolvedValueOnce(false);
  const first = mount();
  fireEvent.click(screen.getByTitle('Close (E)'));
  fireEvent.click(await screen.findByRole('button', { name: 'Close anyway' }));
  await screen.findByText(/Could not stop Build/);
  const original = JSON.parse(String(vi.mocked(authFetch).mock.calls[1][1]?.body));
  first.unmount();
  const other = mount(latest, false, 'account-b');
  expect(authFetch).toHaveBeenCalledTimes(2);
  other.unmount();
  reply({ running_agents: findings.running_agents });
  mount();
  await waitFor(() => expect(factoryLaunch.stop).toHaveBeenCalledTimes(3));
  expect(vi.mocked(factoryLaunch.stop).mock.calls.map(([session]) => session)).toEqual(['build-12', 'answer-14', 'build-12']);
  expect(factoryLaunch.stop).toHaveBeenLastCalledWith('build-12', 32, ids[0], original.operation_id);
  expect(factoryLaunch.stopNow).not.toHaveBeenCalled();
  expect(JSON.parse(String(vi.mocked(authFetch).mock.calls[2][1]?.body))).toEqual({ ...original, replay_only: true });
});

it('retries a failed automatic preview and ignores a superseded pending generation', async () => {
  vi.mocked(authFetch).mockRejectedValueOnce(new TypeError('Temporary outage'));
  reply({ kind: 'stale', closed: false, results: [] });
  const entries = buildEntries(snapshot({ work_items: [{ ...items[0], pending_close: 'merge' }] }));
  mount(entries, true);
  await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(2), { timeout: 4500 });
  await waitFor(() => expect(retry).toHaveBeenCalledTimes(2));
  for (const [, init] of vi.mocked(authFetch).mock.calls) {
    expect(JSON.parse(String(init?.body))).toEqual({
      operation_id: expect.any(String), pending: { reason: 'merge', changed_seq: items[0].changed_seq },
    });
  }
  expect(screen.queryByRole('dialog', { name: 'Close ' + items[0].title + '?' })).toBeNull();
  /* The check moved nothing, so its stale answer has nothing to explain. */
  await act(async () => {});
  expect(screen.queryByText(/changed while Cowork was saving/)).toBeNull();
});

it('waits for the first window to finish its clean Drop before attempting recovery in a second window', async () => {
  const original = Object.getOwnPropertyDescriptor(navigator, 'locks');
  const held = new Set<string>();
  const busyLock = vi.fn();
  const request = async (name: string, options: LockOptions, run: (lock: object | null) => Promise<void>) => {
    if (options.ifAvailable && held.has(name)) { busyLock(); return run(null); }
    held.add(name);
    try { await run({ name }); } finally { held.delete(name); }
  };
  Object.defineProperty(navigator, 'locks', { value: { request }, configurable: true });
  try {
    let respond!: (response: Response) => void;
    vi.mocked(authFetch).mockReturnValueOnce(new Promise(resolve => { respond = resolve; }));
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Drop first' }));
    await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(1));
    mount();
    await waitFor(() => expect(busyLock).toHaveBeenCalled());
    expect(authFetch).toHaveBeenCalledTimes(1);
    await act(async () => respond(response({ closed: false, dropped: true, results: [items[0]], undo_token: 'first-window' })));
    expect(await screen.findByRole('button', { name: 'Undo' })).toBeVisible();
    expect(authFetch).toHaveBeenCalledTimes(1);
  } finally {
    if (original) Object.defineProperty(navigator, 'locks', original);
    else Reflect.deleteProperty(navigator, 'locks');
  }
});

/* A branch with commits GitHub doesn't have, on the first work item. */
const branch = (fields: Partial<UnpushedBranch> = {}): UnpushedBranch =>
  ({ work_item_id: ids[0], repo: 'mindsdb/x', branch: 'fix/foo', commits: 2, compare_error: null, ...fields });
function changesCheck(unpushed: UnpushedBranch[], files = true): Partial<Answer> {
  return { needs_confirm: true, confirmation_token: 'checked-1', unpushed_branches: unpushed,
    uncommitted_files: files ? [{ work_item_id: ids[0], repo: 'mindsdb/x', branch: 'fix/foo', path: 'scratch.txt' }] : [] };
}
const sent = () => vi.mocked(authFetch).mock.calls.map(([, init]) => JSON.parse(String(init?.body)) as Record<string, unknown>);

/* Stop here's confirm is the only one when Close finds nothing but the open sign-off and the agent that asks it. */
const signOffAsk = { work_item_id: ids[0], ask_id: 'sign-off-12', session_id: null, summary: 'Build waits for its sign-off' };
const signingAgent = findings.running_agents![0];
it('confirms the close of a Stop here with no dialog when its checks find only the sign-off and its agent, and stops that agent', async () => {
  reply({ needs_confirm: true, confirmation_token: 'checked-1', open_asks: [signOffAsk], running_agents: [signingAgent], results: [items[0]] });
  reply({ closed: true, results: [items[0]], running_agents: [signingAgent] });
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Stop here' }));
  await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(2));
  const [preview, confirm] = sent();
  expect(preview).toEqual({ operation_id: expect.any(String) });
  expect(confirm).toEqual({ ...preview, confirm: true, confirmation_token: 'checked-1', keep_branches: true });
  await waitFor(() => expect(factoryLaunch.stop).toHaveBeenCalledExactlyOnceWith('build-12', 32, ids[0], preview.operation_id));
  expect(screen.queryByRole('dialog')).toBeNull();
});

/* A Stop here's card says the work item didn't close where its close
   doesn't begin. */
it("says whether a Stop here's close began: not while the stream is down or a request on its work item runs, and yes once it runs", async () => {
  let check!: (answer: Response) => void;
  vi.mocked(authFetch).mockReturnValueOnce(new Promise(resolve => { check = resolve; }));
  reply({ closed: true, results: [items[0]], running_agents: [signingAgent] });
  const view = render(host(latest, false, 'account-a', false));
  fireEvent.click(screen.getByRole('button', { name: 'Stop here' }));
  expect(began).toEqual([false]);
  view.rerender(host());
  fireEvent.click(screen.getByRole('button', { name: 'Stop here' }));
  await waitFor(() => expect(authFetch).toHaveBeenCalledOnce());
  /* The first close's check hasn't answered yet. */
  fireEvent.click(screen.getByRole('button', { name: 'Stop here' }));
  expect(began).toEqual([false, true, false]);
  check(response({ needs_confirm: true, confirmation_token: 'checked-1', open_asks: [signOffAsk], running_agents: [signingAgent], results: [items[0]] }));
  await waitFor(() => expect(factoryLaunch.stop).toHaveBeenCalledOnce());
  expect(authFetch).toHaveBeenCalledTimes(2);
});

it("passes over the signed-off stage's earlier attempt too, and stops both", async () => {
  const earlier = { ...signingAgent, session_id: 'build-12-first', launch_seq: 30 };
  reply({ needs_confirm: true, confirmation_token: 'checked-1', open_asks: [signOffAsk], running_agents: [earlier, signingAgent], results: [items[0]] });
  reply({ closed: true, results: [items[0]], running_agents: [earlier, signingAgent] });
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Stop here after a Send back' }));
  await waitFor(() => expect(factoryLaunch.stop).toHaveBeenCalledTimes(2));
  expect(vi.mocked(factoryLaunch.stop).mock.calls.map(([session]) => session).sort()).toEqual(['build-12', 'build-12-first']);
  expect(screen.queryByRole('dialog')).toBeNull();
});

it.each<[string, Partial<Answer>]>([
  ['another running agent', { running_agents: [signingAgent, { ...signingAgent, session_id: 'review-12', name: 'Review', launch_seq: 33 }] }],
  ['another open ask', { open_asks: [signOffAsk, { work_item_id: ids[0], ask_id: 'permission-12', session_id: null, summary: 'Build asks to run make' }] }],
  ['uncommitted files', { uncommitted_files: findings.uncommitted_files }],
  ['the files a session loses', { session_files: [{ work_item_id: ids[0], session_id: 's2', number: 2, files: ['a.py'], count: 1, unread_folders: [] }] }],
  ['an unpushed branch', { unpushed_branches: [{ work_item_id: ids[0], repo: 'queue', branch: 'retry-a', commits: 1, compare_error: null }] }],
  ["a deleted project's missing checkout", { missing_checkouts: [{ work_item_id: ids[0], repo: 'acme/sync', branch: 'retry-sync', path: null, folder: null }] }],
])("still shows a Stop here's checks for %s, with the sign-off among them", async (_label, more) => {
  reply({ needs_confirm: true, confirmation_token: 'checked-1', open_asks: [signOffAsk], running_agents: [signingAgent], results: [items[0]], ...more });
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Stop here' }));
  expect(await screen.findByRole('dialog')).toBeVisible();
  expect(authFetch).toHaveBeenCalledOnce();
  expect(factoryLaunch.stop).not.toHaveBeenCalled();
});

it("shows the checks of a Stop here whose confirm comes back for another confirm, as Close's do", async () => {
  const only: Partial<Answer> = { needs_confirm: true, open_asks: [signOffAsk], running_agents: [signingAgent], results: [items[0]] };
  reply({ ...only, confirmation_token: 'checked-1' });
  reply({ ...only, confirmation_token: 'checked-2' });
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Stop here' }));
  expect(await screen.findByRole('dialog')).toBeVisible();
  expect(authFetch).toHaveBeenCalledTimes(2);
  expect(factoryLaunch.stop).not.toHaveBeenCalled();
});

it("reads each unpushed branch's commits and why Cowork could not compare it, and reads a missing reason as none", async () => {
  const rows = [branch(), branch({ branch: 'fix/bar', commits: 0, compare_error: 'remote_unreachable' }),
    branch({ branch: 'fix/baz', compare_error: 'fetch_failed' })];
  const body = await response({ unpushed_branches: rows }).json() as Record<string, unknown>;
  expect(parseWorkItemCloseCheck(body).unpushed_branches).toEqual(rows);
  expect(parseWorkItemCloseCheck({ ...body, unpushed_branches: [{ ...rows[0], compare_error: undefined }] }).unpushed_branches)
    .toEqual([rows[0]]);
});

it.each([
  ['no commits', { commits: undefined }],
  ['a negative count', { commits: -1 }],
  ['a fractional count', { commits: 1.5 }],
  ['a count as text', { commits: '2' }],
  ['an unknown reason', { compare_error: 'offline' }],
  ['a branch that is not text', { branch: 7 }],
])('reads an unpushed branch with %s as a failed check', async (_, fields) => {
  const body = await response({ unpushed_branches: [branch()] }).json() as Record<string, unknown>;
  expect(() => parseWorkItemCloseCheck({ ...body, unpushed_branches: [{ ...branch(), ...fields }] })).toThrow(MalformedBody);
});

it('lists the unpushed branches first, with their commits or why Cowork could not compare, then the uncommitted files', async () => {
  reply(changesCheck([branch({ commits: 1 }), branch({ branch: 'fix/bar', commits: 3 }),
    branch({ branch: 'fix/offline', commits: 0, compare_error: 'remote_unreachable' }), branch({ branch: 'fix/stale', compare_error: 'fetch_failed' })]));
  mount();
  fireEvent.click(screen.getByTitle('Close (E)'));
  const dialog = await screen.findByRole('dialog', { name: 'Keep the unpushed branches?' });
  expect(dialog).toHaveTextContent('These commits are only on this computer. Closing keeps the branches and removes their worktrees.');
  const rows = within(dialog).getAllByRole('listitem');
  expect(rows.map(row => row.textContent)).toEqual([
    'fix/foo · mindsdb/x1 commit GitHub doesn’t have',
    'fix/bar · mindsdb/x3 commits GitHub doesn’t have',
    'fix/offline · mindsdb/xCouldn’t compare with GitHubCowork couldn’t reach GitHub.',
    'fix/stale · mindsdb/xCouldn’t compare with GitHubGitHub didn’t send its newest commits.',
    'mindsdb/x · fix/foo · scratch.txt',
  ]);
  expect(within(rows[0]).getByText('fix/foo').tagName).toBe('CODE');
  /* Each branch sits in its own box, as the board draws it. */
  expect(rows[0]).toHaveClass('rounded-lg', 'border-line', 'bg-bg');
  expect(within(rows[2]).getByText('Cowork couldn’t reach GitHub.')).toHaveClass('text-ink-3');
  const heading = within(dialog).getByRole('heading', { name: 'Uncommitted files' });
  expect(rows[3].compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(heading.compareDocumentPosition(rows[4]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(within(dialog).getByRole('button', { name: 'Close and keep the branches' })).toBeVisible();
  expect(dialog).not.toHaveTextContent('retained-worktrees');
});

it('words one unpushed branch in the singular, and a Drop as a Drop', async () => {
  reply(changesCheck([branch({ commits: 1 })], false));
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Drop first' }));
  const dialog = await screen.findByRole('dialog', { name: 'Keep the unpushed branch?' });
  expect(dialog).toHaveTextContent('These commits are only on this computer. Dropping keeps the branch and removes its worktree.');
  /* One work item's branches go without its title, as the board draws them. */
  expect(within(dialog).queryByText(items[0].title)).toBeNull();
  expect(within(dialog).getByRole('button', { name: 'Drop and keep the branch' })).toHaveClass('primary');
  expect(within(dialog).queryByRole('heading', { name: 'Uncommitted files' })).toBeNull();
});

it('makes Keep the focused primary choice, and closes with keep_branches true', async () => {
  reply(changesCheck([branch()]));
  reply();
  mount();
  fireEvent.click(screen.getByTitle('Close (E)'));
  const keep = await screen.findByRole('button', { name: 'Close and keep the branch' });
  expect(keep).toHaveClass('primary');
  expect(keep).not.toHaveClass('danger');
  await waitFor(() => expect(keep).toHaveFocus());
  fireEvent.click(keep);
  await waitFor(() => expect(retry).toHaveBeenCalledTimes(1));
  expect(sent()).toEqual([
    { ids, action: 'done', operation_id: sent()[0].operation_id },
    { ids, action: 'done', operation_id: sent()[0].operation_id, confirm: true, confirmation_token: 'checked-1', keep_branches: true },
  ]);
});

it('moves focus to Keep when the changes follow the open asks', async () => {
  reply({ ...changesCheck([branch()]), running_agents: findings.running_agents });
  mount();
  fireEvent.click(screen.getByTitle('Close (E)'));
  fireEvent.click(await screen.findByRole('button', { name: 'Close anyway' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Close and keep the branch' })).toHaveFocus());
  expect(authFetch).toHaveBeenCalledTimes(1);
});

it('deletes the unpushed branches only from their own confirm, and its Back returns to Keep without sending', async () => {
  reply(changesCheck([branch(), branch({ work_item_id: ids[1], repo: 'mindsdb/y', branch: 'fix/one', commits: 1 })]));
  reply();
  mount();
  fireEvent.click(screen.getByTitle('Close (E)'));
  fireEvent.click(await screen.findByRole('button', { name: 'Discard…' }));
  const confirm = await screen.findByRole('dialog', { name: 'Delete the unpushed branches?' });
  expect(authFetch).toHaveBeenCalledTimes(1);
  expect(confirm).toHaveTextContent('This deletes fix/foo in mindsdb/x and its 2 commits that GitHub doesn’t have.');
  expect(confirm).toHaveTextContent('This deletes fix/one in mindsdb/y and its 1 commit that GitHub doesn’t have.');
  expect(confirm).toHaveTextContent('You can’t undo this.');
  expect(confirm).not.toHaveTextContent('may be the only copy');
  expect(within(confirm).getByText('fix/foo').tagName).toBe('CODE');
  expect(within(confirm).queryByRole('button', { name: /keep/ })).toBeNull();
  const back = within(confirm).getByRole('button', { name: 'Back' });
  await waitFor(() => expect(back).toHaveFocus());
  expect(within(confirm).getByRole('button', { name: 'Delete' })).toHaveClass('danger-solid');
  fireEvent.click(back);
  expect(await screen.findByRole('dialog', { name: 'Keep the unpushed branches?' })).toBeVisible();
  await waitFor(() => expect(screen.getByRole('button', { name: 'Close and keep the branches' })).toHaveFocus());
  expect(authFetch).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Discard…' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(retry).toHaveBeenCalledTimes(1));
  expect(sent()).toEqual([
    { ids, action: 'done', operation_id: sent()[0].operation_id },
    { ids, action: 'done', operation_id: sent()[0].operation_id, confirm: true, confirmation_token: 'checked-1', keep_branches: false },
  ]);
});

it('lets the user close on an offline answer, and warns on Delete that the commits may have no other copy', async () => {
  reply(changesCheck([branch({ commits: 0, compare_error: 'remote_unreachable' })], false));
  reply({ closed: false, dropped: true, results: [items[0]] });
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Drop first' }));
  const dialog = await screen.findByRole('dialog', { name: 'Keep the unpushed branch?' });
  expect(within(dialog).queryByRole('alert')).toBeNull();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Discard…' }));
  const confirm = await screen.findByRole('dialog', { name: 'Delete the unpushed branch?' });
  expect(confirm).toHaveTextContent('This deletes fix/foo in mindsdb/x.');
  expect(confirm).toHaveTextContent('Cowork couldn’t compare with GitHub, so these may be the only copy of the commits.');
  fireEvent.click(within(confirm).getByRole('button', { name: 'Back' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Drop and keep the branch' }));
  await waitFor(() => expect(retry).toHaveBeenCalledTimes(1));
  expect(sent()[1]).toEqual({ operation_id: sent()[0].operation_id, confirm: true, confirmation_token: 'checked-1', keep_branches: true });
});

it('offers a normal Close with Plan and Build retained and replays the same hand-off after a lost reply', async () => {
  const build = findings.running_agents![0];
  const plan = { ...build, session_id: 'plan-12', name: 'Plan', launch_seq: 20 };
  const running_agents = [plan, build];
  reply({ needs_confirm: true, confirmation_token: 'checked', running_agents, results: [items[0]] });
  vi.mocked(authFetch).mockRejectedValueOnce(new TypeError('Connection lost'));
  const first = mount();
  fireEvent.click(screen.getByRole('button', { name: 'Finish hand-off' }));
  const dialog = within(await screen.findByRole('dialog'));
  expect(dialog.getByRole('radio', { name: /Stop Plan/ })).toBeChecked();
  expect(dialog.getByRole('radio', { name: /Stop Build/ })).toBeChecked();
  expect(dialog.getAllByRole('radio', { name: /Keep it running/ })).toHaveLength(2);
  fireEvent.click(dialog.getByRole('button', { name: 'Close' }));
  await screen.findByText(/Could not update the work item/);
  const [preview, confirm] = sent();
  expect(preview).toEqual({ operation_id: expect.any(String), close_handoff: closeHandoff });
  expect(confirm).toEqual({ ...preview, confirm: true, confirmation_token: 'checked', keep_branches: true });
  first.unmount();
  reply({ running_agents, results: [items[0]] });
  mount();
  await waitFor(() => expect(sent()[2]).toEqual({ ...confirm, replay_only: true }));
});

it.each([null, { ...closeHandoff, handoff_seq: '40' }])('discards a damaged saved hand-off before replaying any Close', async damaged => {
  const key = 'factory.workItemLifecycle.account-a.damaged';
  localStorage.setItem(key, JSON.stringify({ operation_id: 'damaged', action: 'done', ids: [ids[0]],
    close_handoff: damaged, confirmation_token: 'checked', keep_branches: true, stops: [] }));
  mount();
  await waitFor(() => expect(localStorage.getItem(key)).toBeNull());
  expect(authFetch).not.toHaveBeenCalled();
});

it('keeps the warning for other open asks at the hand-off and keeps Cancel free of writes', async () => {
  reply({ needs_confirm: true, confirmation_token: 'checked', open_asks: findings.open_asks, results: [items[0]] });
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Finish hand-off' }));
  const dialog = within(await screen.findByRole('dialog'));
  expect(dialog.getByText('Plan waits for approval')).toBeVisible();
  expect(dialog.getByRole('button', { name: 'Close anyway' })).toBeVisible();
  fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
  expect(authFetch).toHaveBeenCalledTimes(1);
});

it("replays a Delete whose answer was lost with keep_branches false", async () => {
  reply(changesCheck([branch()], false));
  vi.mocked(authFetch).mockRejectedValueOnce(new TypeError('Connection lost'));
  const first = mount();
  fireEvent.click(screen.getByRole('button', { name: 'Drop first' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Discard…' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
  await screen.findByText(/Could not update the work item/);
  const original = sent()[1];
  expect(original).toMatchObject({ confirm: true, keep_branches: false });
  first.unmount();
  reply({ closed: false, dropped: true, results: [items[0]] });
  mount();
  await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(3));
  expect(sent()[2]).toEqual({ ...original, replay_only: true });
});

const todo = workItem(16, { item_type: 'todo', state: 'draft', title: 'Check the flaky login test' });

/* The to-do's Mark done and Drop, as its page and keys run them. */
function TodoButtons({ id = todo.id }: { id?: string }) {
  const actions = useWorkItemActions();
  return <>
    <button onClick={() => actions.markDone?.(id)}>Mark done</button>
    <button onClick={() => actions.drop?.([id])}>Drop to-do</button>
  </>;
}
function todoHost(entries = buildEntries(snapshot({ work_items: [todo, items[0]] })), id = todo.id) {
  return <ToastProvider><FactoryWorkItemActions>
    <TodoButtons id={id} />
    <WorkItemLifecycleHost storeKey="account-a" inbox={{ latest: entries, applyUpdates, moveItems, clearMoves,
      load: { retry, stale: false, failed: false, live: true, snapshot: null } }} showPending={false} />
  </FactoryWorkItemActions></ToastProvider>;
}
const urls = () => vi.mocked(authFetch).mock.calls.map(([url]) => url);
/* The Close or Drop dialog, found by its own title: every toast is a dialog too. */
const lifecycleDialog = () => screen.queryByRole('dialog', { name: /^(Close .+|Drop .+|Discard local changes)\?$/ });

it('marks a Draft to-do done with no dialog, says Marked done, and its Undo returns the to-do to Draft', async () => {
  reply({ results: [todo], undo_token: 'todo-group' });
  reply({ results: [{ ...todo, state: 'draft' }] });
  render(todoHost());
  fireEvent.click(screen.getByRole('button', { name: 'Mark done' }));
  expect(await screen.findByText('Marked done: Check the flaky login test')).toBeVisible();
  expect(lifecycleDialog()).toBeNull();
  expect(retry).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(retry).toHaveBeenCalledTimes(2));
  expect(urls()).toEqual(['/api/v1/factory/work-items/' + todo.id + '/done', '/api/v1/factory/work-items/bulk/undo']);
  expect(JSON.parse(String(vi.mocked(authFetch).mock.calls[1][1]?.body))).toEqual({ undo_token: 'todo-group' });
  expect(factoryLaunch.stop).not.toHaveBeenCalled();
});

it('drops a Draft to-do with no dialog', async () => {
  reply({ closed: false, dropped: true, results: [todo], undo_token: 'drop-group' });
  render(todoHost());
  fireEvent.click(screen.getByRole('button', { name: 'Drop to-do' }));
  expect(await screen.findByText('Dropped: Check the flaky login test')).toBeVisible();
  expect(lifecycleDialog()).toBeNull();
  expect(urls()).toEqual(['/api/v1/factory/work-items/' + todo.id + '/drop']);
});

it('leaves Mark done to Draft to-dos', () => {
  const view = render(todoHost());
  const done = { ...todo, state: 'done' as const, closed_reason: 'done' as const };
  const draftWorkItem = { ...items[0], state: 'draft' as const, flow_step: 'start_work' as const, agent_step: null };
  for (const [entries, id] of [[buildEntries(snapshot({ work_items: [items[0]] })), items[0].id],
    [buildEntries(snapshot({ work_items: [draftWorkItem] })), items[0].id],
    [buildEntries(snapshot({ work_items: [done] })), todo.id]] as const) {
    view.rerender(todoHost(entries, id));
    fireEvent.click(screen.getByRole('button', { name: 'Mark done' }));
  }
  expect(authFetch).not.toHaveBeenCalled();
});

it('names a to-do as a to-do when moving it fails', async () => {
  vi.mocked(authFetch).mockRejectedValueOnce(new TypeError('Failed to fetch'));
  render(todoHost());
  fireEvent.click(screen.getByRole('button', { name: 'Mark done' }));
  expect(await screen.findByText('Could not update the to-do. Check its current state and try again.')).toBeVisible();
  expect(screen.queryByText(/Could not update the work item/)).toBeNull();
});

/* The host over the window's own pending-move layer (usePendingMoves), with
   each work item's group as the side bar and the lists take it, and a Reopen
   on each row. */
const MOVE_STORE = { storeKey: 'account-a' };
function Groups({ entries }: { entries: InboxEntry[] }) {
  const actions = useWorkItemActions();
  return <ul>{entries.map(({ item, standing }) => <li key={item.id} data-id={item.id} data-closed-reason={item.closed_reason ?? undefined}
    data-updated-at={item.updated_at}>
    <span>{standing}</span><button onClick={() => actions.reopen?.(item.id)}>Reopen {item.title}</button>
  </li>)}</ul>;
}
function Moving({ data, showPending = false, hosted = true, children }: {
  data: InboxSnapshot; showPending?: boolean; hosted?: boolean; children?: ReactNode;
}) {
  const layer = usePendingMoves(MOVE_STORE, data);
  const entries = buildEntries(withMoves(data, layer.moves), undefined, layer.stopping);
  return <ToastProvider><FactoryWorkItemActions>
    <WorkItemBulkBar ids={ids} onClear={vi.fn()} /><Single /><TodoButtons /><Groups entries={entries} />{children}
    {hosted && <WorkItemLifecycleHost storeKey="account-a" showPending={showPending} inbox={{ latest: entries, applyUpdates,
      moveItems: layer.moveItems, clearMoves: layer.clearMoves, load: { retry, stale: false, failed: false, live: true, snapshot: data } }} />}
  </FactoryWorkItemActions></ToastProvider>;
}
const moveData = snapshot({ work_items: [...items, todo] });
const standing = (id: string) => document.querySelector(`[data-id="${id}"] span`)?.textContent;
const closedReason = (id: string) => document.querySelector(`[data-id="${id}"]`)?.getAttribute('data-closed-reason');
const updatedAt = (id: string) => document.querySelector(`[data-id="${id}"]`)?.getAttribute('data-updated-at');
/* The next request's answer, which waits until the test sends it. */
function waiting() {
  let settle!: (response: Response) => void;
  let fail!: (cause: unknown) => void;
  vi.mocked(authFetch).mockReturnValueOnce(new Promise((resolve, reject) => { settle = resolve; fail = reject; }));
  return { answer: (answer: Response) => act(async () => settle(answer)), fail: (cause: unknown) => act(async () => fail(cause)) };
}
/* `item` closed a minute ago, as the sidecar answers it: a Drop keeps the open state it left in dropped_from. */
const closed = (item: InboxWorkItem, state: 'done' | 'dropped') => ({ ...item, state, closed_reason: state, updated_at: minutesAgo(1),
  dropped_from: state === 'dropped' && (item.state === 'draft' || item.state === 'in_progress') ? item.state : null });

it.each([
  ['the bulk bar’s Close', () => fireEvent.click(screen.getByTitle('Close (E)')), ids, 'done'],
  ['the bulk bar’s Drop', () => fireEvent.click(screen.getByTitle('Drop (X)')), ids, 'dropped'],
  ['a hand-off’s Close', () => fireEvent.click(screen.getByRole('button', { name: 'Finish hand-off' })), [ids[0]], 'done'],
  ['Drop', () => fireEvent.click(screen.getByRole('button', { name: 'Drop first' })), [ids[0]], 'dropped'],
  ['Mark done', () => fireEvent.click(screen.getByRole('button', { name: 'Mark done' })), [todo.id], 'done'],
] as const)('moves the items of %s to their new group from the click, before the answer', async (_, click, moved, state) => {
  const request = waiting();
  render(<Moving data={moveData} />);
  const before = moveData.work_items.map(item => standing(item.id));
  click();
  expect(authFetch).toHaveBeenCalledTimes(1);
  expect(moveData.work_items.map((item, index) => standing(item.id) === (moved.includes(item.id) ? state : before[index])))
    .toEqual(moveData.work_items.map(() => true));
  for (const id of moved) expect(closedReason(id)).toBe(state);
  await request.answer(response({ closed: state === 'done', dropped: state === 'dropped',
    results: moveData.work_items.filter(item => moved.includes(item.id)).map(item => closed(item, state)) }));
  for (const id of moved) expect(standing(id)).toBe(state);
});

it('puts a failed Close’s items back, and its toast says the update failed', async () => {
  const request = waiting();
  render(<Moving data={moveData} />);
  fireEvent.click(screen.getByTitle('Close (E)'));
  expect(ids.map(standing)).toEqual(['done', 'done']);
  await request.fail(new TypeError('Failed to fetch'));
  expect(ids.map(standing)).toEqual(['idle', 'idle']);
  expect(await screen.findByText('Could not update the work item. Check its current state and try again.')).toBeVisible();
});

it('puts a refused Reopen back, and its toast gives the sidecar’s reason', async () => {
  const request = waiting();
  render(<Moving data={snapshot({ work_items: [closed(items[0], 'done'), items[1]] })} />);
  fireEvent.click(screen.getByRole('button', { name: 'Reopen ' + items[0].title }));
  expect(standing(ids[0])).toBe('idle');
  await request.answer(Response.json({ detail: 'Branch retry-sync now belongs to another checkout.' }, { status: 409 }));
  expect(standing(ids[0])).toBe('done');
  expect(await screen.findByText('Branch retry-sync now belongs to another checkout.')).toBeVisible();
});

it('puts the items back as the confirm opens, and its Close moves them again before that answer', async () => {
  const check = waiting();
  render(<Moving data={moveData} />);
  fireEvent.click(screen.getByTitle('Close (E)'));
  expect(ids.map(standing)).toEqual(['done', 'done']);
  await check.answer(response({ needs_confirm: true, confirmation_token: 'checked-1', open_asks: findings.open_asks }));
  const proceed = await screen.findByRole('button', { name: 'Close anyway' });
  expect(ids.map(standing)).toEqual(['idle', 'idle']);
  const commit = waiting();
  fireEvent.click(proceed);
  expect(authFetch).toHaveBeenCalledTimes(2);
  expect(ids.map(standing)).toEqual(['done', 'done']);
  await commit.answer(response({ results: items.map(item => closed(item, 'done')) }));
  expect(ids.map(standing)).toEqual(['done', 'done']);
});

/* A Stop here whose window saw neither the sign-off nor its agent moves
   the work item from the click, and its checks then find only them, so the
   confirm follows at once. Chromium resolves a Web Lock's request in a
   later task than its callback's end, which this lock models, so a render
   can fall between the first check's end and the confirm's start. */
it("keeps a Stop here's work item moved from the click through its confirm, with no render that puts it back", async () => {
  const locks = vi.spyOn(navigator, 'locks', 'get').mockReturnValue({
    request: async (_key: string, _options: object, work: (lock: object) => Promise<void>) => {
      await work({});
      await new Promise(resolve => setTimeout(resolve, 0));
    },
  } as unknown as LockManager);
  try {
    const check = waiting();
    const commit = waiting();
    render(<Moving data={moveData} />);
    const shown: (string | null | undefined)[] = [];
    const row = document.querySelector(`[data-id="${ids[0]}"]`)!;
    const watch = new MutationObserver(() => shown.push(standing(ids[0])));
    watch.observe(row, { subtree: true, childList: true, characterData: true });
    fireEvent.click(screen.getByRole('button', { name: 'Stop here' }));
    expect(standing(ids[0])).toBe('done');
    await check.answer(response({ needs_confirm: true, confirmation_token: 'checked-1', open_asks: [signOffAsk], results: [items[0]] }));
    await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(2));
    expect(standing(ids[0])).toBe('done');
    await commit.answer(response({ results: [closed(items[0], 'done')] }));
    watch.disconnect();
    expect(shown.filter(state => state !== 'done')).toEqual([]);
    expect(screen.queryByRole('dialog')).toBeNull();
  } finally {
    locks.mockRestore();
  }
});

it('puts the items back on a stale answer, and its toast says the work item changed', async () => {
  const request = waiting();
  render(<Moving data={moveData} />);
  fireEvent.click(screen.getByTitle('Drop (X)'));
  expect(ids.map(standing)).toEqual(['dropped', 'dropped']);
  await request.answer(response({ kind: 'stale', closed: false, results: [] }));
  expect(ids.map(standing)).toEqual(['idle', 'idle']);
  expect(await screen.findByText('The work item changed while Cowork was saving your change. Try again.')).toBeVisible();
});

it('puts a to-do back on a stale answer, and its toast names it a to-do', async () => {
  const request = waiting();
  render(<Moving data={moveData} />);
  fireEvent.click(screen.getByRole('button', { name: 'Mark done' }));
  expect(standing(todo.id)).toBe('done');
  await request.answer(response({ kind: 'stale', closed: false, results: [] }));
  expect(standing(todo.id)).toBe('todos');
  expect(await screen.findByText('The to-do changed while Cowork was saving your change. Try again.')).toBeVisible();
});

it('keeps the move through a snapshot older than the Close, and ends it once a snapshot carries the new state', async () => {
  const done = items.map(item => closed(item, 'done'));
  reply({ results: done });
  const view = render(<Moving data={moveData} />);
  fireEvent.click(screen.getByTitle('Close (E)'));
  await waitFor(() => expect(retry).toHaveBeenCalledTimes(1));
  view.rerender(<Moving data={snapshot({ work_items: [...items, todo] })} />);
  expect(ids.map(standing)).toEqual(['done', 'done']);
  expect(applyUpdates).not.toHaveBeenCalled();
  view.rerender(<Moving data={snapshot({ work_items: [...done, todo] })} />);
  expect(ids.map(standing)).toEqual(['done', 'done']);
  expect(applyUpdates).toHaveBeenCalledTimes(1);
  /* The move ended there, so the layer lays nothing over the older snapshot now. */
  view.rerender(<Moving data={moveData} />);
  expect(ids.map(standing)).toEqual(['idle', 'idle']);
});

it('moves each item back to its state from before the Drop on Undo, before its answer', async () => {
  const draft = { ...items[1], state: 'draft' as const };
  reply({ closed: false, dropped: true, undo_token: 'group-1', results: [closed(items[0], 'dropped'), closed(draft, 'dropped')] });
  render(<Moving data={snapshot({ work_items: [items[0], draft, todo] })} />);
  expect(ids.map(standing)).toEqual(['idle', 'todos']);
  fireEvent.click(screen.getByTitle('Drop (X)'));
  const undo = await screen.findByRole('button', { name: 'Undo' });
  expect(ids.map(standing)).toEqual(['dropped', 'dropped']);
  const request = waiting();
  fireEvent.click(undo);
  expect(authFetch).toHaveBeenCalledTimes(2);
  expect(ids.map(standing)).toEqual(['idle', 'todos']);
  expect(ids.map(closedReason)).toEqual([null, null]);
  await request.answer(response({ results: [items[0], draft].map(item => ({ ...item, updated_at: minutesAgo(0) })) }));
  expect(ids.map(standing)).toEqual(['idle', 'todos']);
});

it('puts a failed Undo’s items back where the Drop left them', async () => {
  reply({ closed: false, dropped: true, undo_token: 'group-1', results: items.map(item => closed(item, 'dropped')) });
  render(<Moving data={moveData} />);
  fireEvent.click(screen.getByTitle('Drop (X)'));
  const request = waiting();
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  expect(ids.map(standing)).toEqual(['idle', 'idle']);
  await request.fail(new TypeError('Failed to fetch'));
  expect(ids.map(standing)).toEqual(['dropped', 'dropped']);
  expect(await screen.findByText(/Could not update the work item/)).toBeVisible();
});

it.each([
  ['a done work item', closed(items[0], 'done'), 'idle'],
  ['a done to-do', closed(todo, 'done'), 'todos'],
  ['a dropped to-do', closed(todo, 'dropped'), 'todos'],
  ['a work item dropped from In progress', { ...closed(items[0], 'dropped'), dropped_from: 'in_progress' as const }, 'idle'],
  ['a work item dropped as a Draft', { ...closed(items[0], 'dropped'), dropped_from: 'draft' as const }, 'todos'],
])('moves %s back on Reopen, before its answer', async (_, item, group) => {
  const request = waiting();
  render(<Moving data={snapshot({ work_items: [item] })} />);
  fireEvent.click(screen.getByRole('button', { name: 'Reopen ' + item.title }));
  expect(authFetch).toHaveBeenCalledTimes(1);
  expect(standing(item.id)).toBe(group);
  await request.answer(response({ results: [{ ...item, state: group === 'idle' ? 'in_progress' : 'draft', updated_at: minutesAgo(0) }] }));
  expect(standing(item.id)).toBe(group);
});

/* A sidecar that predates dropped_from doesn't say which state a dropped work item goes back to. */
it('leaves a dropped work item that names no dropped_from in place on Reopen until the snapshot after the answer', async () => {
  waiting();
  render(<Moving data={snapshot({ work_items: [{ ...closed(items[0], 'dropped'), dropped_from: undefined }] })} />);
  fireEvent.click(screen.getByRole('button', { name: 'Reopen ' + items[0].title }));
  expect(authFetch).toHaveBeenCalledTimes(1);
  expect(standing(ids[0])).toBe('dropped');
});

it('moves a click’s item at once while another request waits, and sends its request once that one ends', async () => {
  const first = waiting();
  render(<Moving data={moveData} />);
  fireEvent.click(screen.getByRole('button', { name: 'Drop first' }));
  const second = waiting();
  fireEvent.click(screen.getByRole('button', { name: 'Mark done' }));
  expect(authFetch).toHaveBeenCalledTimes(1);
  expect(standing(ids[0])).toBe('dropped');
  expect(standing(todo.id)).toBe('done');
  await first.answer(response({ closed: false, dropped: true, results: [closed(items[0], 'dropped')] }));
  await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(2));
  expect(vi.mocked(authFetch).mock.lastCall?.[0]).toBe('/api/v1/factory/work-items/' + todo.id + '/done');
  expect(standing(todo.id)).toBe('done');
  await second.answer(response({ results: [closed(todo, 'done')] }));
  expect([standing(ids[0]), standing(todo.id)]).toEqual(['dropped', 'done']);
});

it('sends the next request once a failed one ends, and puts back only the failed one’s item', async () => {
  const first = waiting();
  render(<Moving data={moveData} />);
  fireEvent.click(screen.getByRole('button', { name: 'Drop first' }));
  const second = waiting();
  fireEvent.click(screen.getByRole('button', { name: 'Mark done' }));
  await first.fail(new TypeError('Failed to fetch'));
  await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(2));
  expect([standing(ids[0]), standing(todo.id)]).toEqual(['idle', 'done']);
  await second.answer(response({ results: [closed(todo, 'done')] }));
  expect(standing(todo.id)).toBe('done');
});

it('does nothing for a click on an item whose request is in flight', async () => {
  const request = waiting();
  render(<Moving data={moveData} />);
  fireEvent.click(screen.getByRole('button', { name: 'Drop first' }));
  fireEvent.click(screen.getByRole('button', { name: 'Finish hand-off' }));
  expect(standing(ids[0])).toBe('dropped');
  await request.answer(response({ closed: false, dropped: true, results: [closed(items[0], 'dropped')] }));
  await act(async () => {});
  expect(authFetch).toHaveBeenCalledTimes(1);
  expect(standing(ids[0])).toBe('dropped');
});

it('sends the toast’s Undo at once beside a request in flight, and moves its items back from the click', async () => {
  reply({ closed: false, dropped: true, undo_token: 'group-1', results: [closed(items[0], 'dropped')] });
  render(<Moving data={moveData} />);
  fireEvent.click(screen.getByRole('button', { name: 'Drop first' }));
  const undo = await screen.findByRole('button', { name: 'Undo' });
  waiting();
  fireEvent.click(screen.getByRole('button', { name: 'Mark done' }));
  expect(authFetch).toHaveBeenCalledTimes(2);
  const request = waiting();
  fireEvent.click(undo);
  expect(authFetch).toHaveBeenCalledTimes(3);
  expect(vi.mocked(authFetch).mock.lastCall?.[0]).toBe('/api/v1/factory/work-items/bulk/undo');
  expect([standing(ids[0]), standing(todo.id)]).toEqual(['idle', 'done']);
  await request.answer(response({ results: [{ ...items[0], updated_at: minutesAgo(0) }] }));
  expect(standing(ids[0])).toBe('idle');
});

it('sends no Undo while a Reopen of its item is in flight', async () => {
  reply({ closed: false, dropped: true, undo_token: 'group-1', results: [closed(items[0], 'dropped')] });
  render(<Moving data={moveData} />);
  fireEvent.click(screen.getByRole('button', { name: 'Drop first' }));
  const undo = await screen.findByRole('button', { name: 'Undo' });
  waiting();
  fireEvent.click(screen.getByRole('button', { name: 'Reopen ' + items[0].title }));
  expect(authFetch).toHaveBeenCalledTimes(2);
  fireEvent.click(undo);
  expect(authFetch).toHaveBeenCalledTimes(2);
  expect(standing(ids[0])).toBe('idle');
});

it.each(['a pending close’s check', 'a saved Close’s replay'])('moves nothing for %s', async kind => {
  waiting();
  const replay = kind === 'a saved Close’s replay';
  if (replay) localStorage.setItem('factory.workItemLifecycle.account-a.saved', JSON.stringify({ operation_id: 'saved', action: 'done',
    ids: [ids[0]], confirmation_token: 'checked', keep_branches: true, stops: [] }));
  render(<Moving showPending data={replay ? moveData : snapshot({ work_items: [{ ...items[0], pending_close: 'merge' }, items[1], todo] })} />);
  await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(1));
  expect(standing(ids[0])).toBe('idle');
});

it('shows no stale toast for a saved Close’s replay, which moved nothing', async () => {
  localStorage.setItem('factory.workItemLifecycle.account-a.saved', JSON.stringify({ operation_id: 'saved', action: 'done',
    ids: [ids[0]], confirmation_token: 'checked', keep_branches: true, stops: [] }));
  reply({ kind: 'stale', closed: false, results: [] });
  render(<Moving data={moveData} />);
  await waitFor(() => expect(retry).toHaveBeenCalledTimes(1));
  await act(async () => {});
  expect(standing(ids[0])).toBe('idle');
  expect(screen.queryByText(/changed while Cowork was saving/)).toBeNull();
});

/* Both items have a running agent: Build on the first and Answer on the second (findings.running_agents). */
const runningData = snapshot({
  work_items: [{ ...items[0], session_ids: ['build-12'] }, { ...items[1], session_ids: ['answer-14'] }],
  sessions: [agent('build-12', ids[0], { launch_seq: 32 }), agent('answer-14', ids[1], { name: 'Answer', harness: 'anton', launch_seq: 34 })],
});
const runningCheck = () => response({ needs_confirm: true, confirmation_token: 'checked-1', running_agents: findings.running_agents });

it('moves an item whose agent the confirm stops at the Close, and leaves an item whose agent keeps running under In progress', async () => {
  const check = waiting();
  const view = render(<Moving data={runningData} />);
  expect(ids.map(standing)).toEqual(['in_progress', 'in_progress']);
  fireEvent.click(screen.getByTitle('Close (E)'));
  await check.answer(runningCheck());
  /* The confirm lists the running agents in the check's order: the first item's agent first. */
  fireEvent.click(within(screen.getAllByRole('radiogroup')[0]).getByRole('radio', { name: /Keep it running/ }));
  const commit = waiting();
  fireEvent.click(screen.getByRole('button', { name: 'Close anyway' }));
  expect(ids.map(standing)).toEqual(['in_progress', 'done']);
  await commit.answer(response({ results: items.map(item => closed(item, 'done')), running_agents: findings.running_agents }));
  await waitFor(() => expect(factoryLaunch.stop).toHaveBeenCalledExactlyOnceWith('answer-14', 34, ids[1], expect.any(String)));
  expect(ids.map(standing)).toEqual(['in_progress', 'done']);
  /* The snapshot after the answer, with Answer still ending: the item stays done. */
  const after = { ...runningData, work_items: runningData.work_items.map(item => closed(item, 'done')) };
  view.rerender(<Moving data={after} />);
  expect(ids.map(standing)).toEqual(['in_progress', 'done']);
  /* A later launch of the stopped agent runs on a done item: the Stop was for the launch before. */
  view.rerender(<Moving data={{ ...after, sessions: after.sessions.map(row => (row.session_id === 'answer-14' ? { ...row, launch_seq: 35 } : row)) }} />);
  expect(ids.map(standing)).toEqual(['in_progress', 'in_progress']);
});

it('puts an item back under In progress when its agent’s Stop fails', async () => {
  vi.mocked(factoryLaunch.stop).mockResolvedValue(false);
  const check = waiting();
  render(<Moving data={runningData} />);
  fireEvent.click(screen.getByRole('button', { name: 'Drop first' }));
  await check.answer(runningCheck());
  const commit = waiting();
  fireEvent.click(await screen.findByRole('button', { name: 'Drop anyway' }));
  expect(standing(ids[0])).toBe('dropped');
  await commit.answer(response({ closed: false, dropped: true, results: [closed(items[0], 'dropped')], running_agents: findings.running_agents }));
  await waitFor(() => expect(factoryLaunch.stop).toHaveBeenCalledWith('build-12', 32, ids[0], expect.any(String)));
  expect((await screen.findAllByText(/Could not stop Build/))[0]).toBeVisible();
  expect(standing(ids[0])).toBe('in_progress');
});

it('ends its moves when it unmounts before the answer', async () => {
  waiting();
  const view = render(<Moving data={moveData} />);
  fireEvent.click(screen.getByTitle('Close (E)'));
  expect(ids.map(standing)).toEqual(['done', 'done']);
  view.rerender(<Moving data={moveData} hosted={false} />);
  expect(ids.map(standing)).toEqual(['idle', 'idle']);
});

it.each([
  ['an agent still runs', runningData, 'Close (E)', 'in_progress'],
  ['an ask waits', snapshot({ work_items: [{ ...items[0], session_ids: ['build-12'] }, items[1]],
    sessions: [agent('build-12', ids[0], { state: 'stopped', group: 'stopped', launch_seq: 32 })],
    open_asks: [ask('ask-12', { session_id: 'build-12', work_item_id: ids[0] })] }), 'Close (E)', 'needs_you'],
] as const)('moves the item at the first click when %s, puts it back as the confirm opens, and moves it again at its Close', async (_, data, button, group) => {
  const check = waiting();
  render(<Moving data={data} />);
  expect(standing(ids[0])).toBe(group);
  fireEvent.click(screen.getByTitle(button));
  expect(closedReason(ids[0])).toBe('done');
  expect(standing(ids[0])).toBe('done');
  await check.answer(runningCheck());
  await screen.findByRole('button', { name: 'Close anyway' });
  expect(closedReason(ids[0])).toBeNull();
  expect(standing(ids[0])).toBe(group);
  const commit = waiting();
  fireEvent.click(screen.getByRole('button', { name: 'Close anyway' }));
  expect(closedReason(ids[0])).toBe('done');
  expect(standing(ids[0])).toBe('done');
  await commit.answer(response({ results: items.map(item => closed(item, 'done')), running_agents: findings.running_agents }));
  expect(standing(ids[0])).toBe('done');
});

it('leaves the items in their groups when the confirm their first click brought is canceled', async () => {
  const check = waiting();
  render(<Moving data={runningData} />);
  fireEvent.click(screen.getByTitle('Close (E)'));
  expect(ids.map(standing)).toEqual(['done', 'done']);
  await check.answer(runningCheck());
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(ids.map(standing)).toEqual(['in_progress', 'in_progress']);
  expect(authFetch).toHaveBeenCalledTimes(1);
});

/* A Close of each work item on its own. */
function CloseEach() {
  const actions = useWorkItemActions();
  return <>{items.map(item => <button key={item.id} onClick={() => actions.close?.([item.id])}>Close {item.title}</button>)}</>;
}
/* The confirm the sidecar asks for when the agent of `items[index]` alone still runs. */
const runningCheckOf = (index: number) => response({ needs_confirm: true, confirmation_token: 'checked-' + ids[index],
  running_agents: [findings.running_agents![index]], results: [items[index]] });
/* The Close confirm of `items[index]`, which the dialog's title names. */
const confirmOf = (index: number) => screen.queryByRole('dialog', { name: 'Close ' + items[index].title + '?' });
/* Closes the first work item, then the second while the first's request is
   in flight, and answers the first with its confirm. */
async function closeBothWithFirstConfirm(data: InboxSnapshot) {
  const first = waiting();
  render(<Moving data={data}><CloseEach /></Moving>);
  fireEvent.click(screen.getByRole('button', { name: 'Close ' + items[0].title }));
  const second = waiting();
  fireEvent.click(screen.getByRole('button', { name: 'Close ' + items[1].title }));
  expect(authFetch).toHaveBeenCalledTimes(1);
  await first.answer(runningCheckOf(0));
  await waitFor(() => expect(confirmOf(0)).toBeVisible());
  await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(2));
  return second;
}

it('keeps a confirm a later answer asks for behind the open one, and shows it with its own token once that one closes', async () => {
  const second = await closeBothWithFirstConfirm(runningData);
  await second.answer(runningCheckOf(1));
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
  expect(confirmOf(0)).toBeVisible();
  expect(confirmOf(1)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(confirmOf(1)).toBeVisible());
  expect(confirmOf(0)).toBeNull();
  const commit = waiting();
  fireEvent.click(screen.getByRole('button', { name: 'Close anyway' }));
  expect(authFetch).toHaveBeenCalledTimes(3);
  expect(vi.mocked(authFetch).mock.lastCall?.[0]).toBe('/api/v1/factory/work-items/' + ids[1] + '/done');
  expect(JSON.parse(String(vi.mocked(authFetch).mock.lastCall?.[1]?.body))).toMatchObject({ confirmation_token: 'checked-' + ids[1] });
  await commit.answer(response({ results: [closed(items[1], 'done')], running_agents: [findings.running_agents![1]] }));
  expect(ids.map(standing)).toEqual(['in_progress', 'done']);
});

it('keeps the open confirm when a request queued behind it commits with no confirm', async () => {
  const second = await closeBothWithFirstConfirm(snapshot({ work_items: [{ ...items[0], session_ids: ['build-12'] }, items[1]],
    sessions: [agent('build-12', ids[0], { launch_seq: 32 })] }));
  await second.answer(response({ results: [closed(items[1], 'done')] }));
  expect(standing(ids[1])).toBe('done');
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
  expect(confirmOf(0)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Close anyway' })).toBeEnabled();
});

it('still moves a Drop at the first click when only an ask waits, since a Drop withdraws most asks', async () => {
  const request = waiting();
  render(<Moving data={snapshot({ work_items: [{ ...items[0], session_ids: ['build-12'] }, items[1]],
    sessions: [agent('build-12', ids[0], { state: 'stopped', group: 'stopped', launch_seq: 32 })],
    open_asks: [ask('ask-12', { session_id: 'build-12', work_item_id: ids[0] })] })} />);
  fireEvent.click(screen.getByRole('button', { name: 'Drop first' }));
  expect(standing(ids[0])).toBe('dropped');
  await request.answer(response({ closed: false, dropped: true, results: [closed(items[0], 'dropped')] }));
});

/* The sidecar commits this Close without a confirm: an open hand-off card
   is no ask the close checks name. */
it('moves an In progress item whose agent ended at the Close while its hand-off card is open, and its Undo moves it back', async () => {
  const data = snapshot({ work_items: [{ ...items[0], session_ids: ['build-12'] }, items[1]],
    sessions: [agent('build-12', ids[0], { state: 'stopped', group: 'stopped', launch_seq: 32 })],
    open_asks: [ask('next-12', { kind: 'next_agent', session_id: 'build-12', work_item_id: ids[0], summary: 'Ready for Review',
      handoff: { kind: 'next', flow_agent: 'build', report_written: true } })] });
  const request = waiting();
  render(<Moving data={data} />);
  expect(standing(ids[0])).toBe('needs_you');
  fireEvent.click(screen.getByTitle('Close (E)'));
  expect(ids.map(standing)).toEqual(['done', 'done']);
  await request.answer(response({ undo_token: 'group-1', results: items.map(item => closed(item, 'done')) }));
  expect(ids.map(standing)).toEqual(['done', 'done']);
  waiting();
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  expect(ids.map(standing)).toEqual(['needs_you', 'idle']);
});

it('moves a Close of an item a merged PR prompts at the click, and puts it back as the confirm opens', async () => {
  const check = waiting();
  render(<Moving data={snapshot({ work_items: [{ ...items[0], pending_close: 'merge' }, items[1], todo] })} />);
  fireEvent.click(screen.getByTitle('Close (E)'));
  expect(ids.map(standing)).toEqual(['done', 'done']);
  await check.answer(response({ needs_confirm: true, confirmation_token: 'checked-1', open_asks: findings.open_asks }));
  await screen.findByRole('dialog');
  expect(ids.map(standing)).toEqual(['idle', 'idle']);
});

it('moves nothing for a merged PR’s check, then moves the item at the prompt’s Close, before its answer', async () => {
  reply({ needs_confirm: true, confirmation_token: 'merge-1', open_asks: findings.open_asks, results: [items[0]] });
  render(<Moving showPending data={snapshot({ work_items: [{ ...items[0], pending_close: 'merge' }, items[1], todo] })} />);
  const proceed = await screen.findByRole('button', { name: 'Close anyway' });
  expect(standing(ids[0])).toBe('idle');
  const commit = waiting();
  fireEvent.click(proceed);
  expect(authFetch).toHaveBeenCalledTimes(2);
  expect(JSON.parse(String(vi.mocked(authFetch).mock.lastCall?.[1]?.body))).toMatchObject({ confirmation_token: 'merge-1' });
  expect(standing(ids[0])).toBe('done');
  await commit.answer(response({ results: [closed(items[0], 'done')] }));
  expect(standing(ids[0])).toBe('done');
});

it('moves nothing at Proceed on a dropped item’s cleanup prompt, since the item is already where it goes', async () => {
  reply({ needs_confirm: true, confirmation_token: 'new-local-contents',
    uncommitted_files: [{ work_item_id: ids[0], repo: 'sync', branch: 'retry-sync', path: 'after-close.txt' }] });
  reply({ kind: 'cleanup', closed: false, dropped: true, results: [closed(items[0], 'dropped')] });
  const entries = buildEntries(snapshot({ work_items: [{ ...closed(items[0], 'dropped'), pending_close: 'cleanup' }] }));
  mount(entries, true);
  fireEvent.click(await screen.findByRole('button', { name: 'Discard and continue' }));
  await waitFor(() => expect(retry).toHaveBeenCalledTimes(1));
  expect(authFetch).toHaveBeenCalledTimes(2);
  expect(vi.mocked(moveItems).mock.calls.every(([moves]) => moves.size === 0)).toBe(true);
});

it('ends at In progress when the user reopens a dropped item before the Drop’s snapshot', async () => {
  const dropped = closed(items[0], 'dropped');
  const reopened = { ...items[0], updated_at: minutesAgo(0) };
  reply({ closed: false, dropped: true, results: [dropped] });
  const view = render(<Moving data={moveData} />);
  fireEvent.click(screen.getByRole('button', { name: 'Drop first' }));
  await waitFor(() => expect(retry).toHaveBeenCalledTimes(1));
  expect(standing(ids[0])).toBe('dropped');
  const request = waiting();
  fireEvent.click(screen.getByRole('button', { name: 'Reopen ' + items[0].title }));
  expect(authFetch).toHaveBeenCalledTimes(2);
  expect(standing(ids[0])).toBe('idle');
  await request.answer(response({ results: [reopened] }));
  /* The Drop's snapshot is older than the Reopen's answer: the Reopen's move holds. */
  view.rerender(<Moving data={snapshot({ work_items: [dropped, items[1], todo] })} />);
  expect(standing(ids[0])).toBe('idle');
  expect(applyUpdates).not.toHaveBeenCalled();
  view.rerender(<Moving data={snapshot({ work_items: [reopened, items[1], todo] })} />);
  expect(standing(ids[0])).toBe('idle');
  expect(applyUpdates).toHaveBeenCalledTimes(1);
  /* No move stays: an older snapshot shows the item as it reads there. */
  view.rerender(<Moving data={snapshot({ work_items: [dropped, items[1], todo] })} />);
  expect(standing(ids[0])).toBe('dropped');
});

it('ends a move once a snapshot carries a later edit of the item, whatever state that edit left', async () => {
  reply({ results: [closed(items[0], 'done')] });
  const view = render(<Moving data={moveData} />);
  fireEvent.click(screen.getByRole('button', { name: 'Finish hand-off' }));
  await waitFor(() => expect(retry).toHaveBeenCalledTimes(1));
  expect(standing(ids[0])).toBe('done');
  /* Another window reopened the item after the Close. */
  view.rerender(<Moving data={snapshot({ work_items: [{ ...items[0], updated_at: minutesAgo(0) }, items[1], todo] })} />);
  expect(applyUpdates).toHaveBeenCalledTimes(1);
  expect(standing(ids[0])).toBe('idle');
});

/* A Drop whose Stop failed stays saved, and its replay three seconds later
   answers before the Drop's snapshot. The replay moved nothing, so the
   Drop's move must end at its answer: no later snapshot would end it. */
it('ends a Drop’s move when its replay answers first, so a reopen from another window shows', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    vi.mocked(factoryLaunch.stop).mockResolvedValueOnce(false);
    const build = findings.running_agents![0];
    const running = snapshot({ work_items: [{ ...items[0], session_ids: ['build-12'] }, items[1], todo],
      sessions: [agent('build-12', ids[0], { launch_seq: 32 })] });
    const dropped = { ...closed(items[0], 'dropped'), session_ids: ['build-12'] };
    reply({ needs_confirm: true, confirmation_token: 'checked-1', running_agents: [build] });
    reply({ closed: false, dropped: true, results: [dropped], running_agents: [build] });
    reply({ closed: false, dropped: true, results: [dropped], running_agents: [build] });
    const view = render(<Moving data={running} />);
    fireEvent.click(screen.getByRole('button', { name: 'Drop first' }));
    await act(() => vi.advanceTimersByTimeAsync(0));
    fireEvent.click(screen.getByRole('button', { name: 'Drop anyway' }));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(factoryLaunch.stop).toHaveBeenCalledOnce();
    expect(standing(ids[0])).toBe('in_progress');
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(authFetch).toHaveBeenCalledTimes(3);
    expect(JSON.parse(String(vi.mocked(authFetch).mock.lastCall?.[1]?.body))).toMatchObject({ replay_only: true });
    expect(factoryLaunch.stop).toHaveBeenCalledTimes(2);
    /* The Drop's snapshot, with Build ended, then another window's reopen. */
    const ended = [agent('build-12', ids[0], { state: 'stopped', group: 'stopped', launch_seq: 32 })];
    view.rerender(<Moving data={snapshot({ work_items: [dropped, items[1], todo], sessions: ended })} />);
    expect(standing(ids[0])).toBe('dropped');
    const reopened = { ...items[0], session_ids: ['build-12'], updated_at: minutesAgo(0) };
    view.rerender(<Moving data={snapshot({ work_items: [reopened, items[1], todo], sessions: ended })} />);
    expect(closedReason(ids[0])).toBeNull();
    expect(standing(ids[0])).toBe('idle');
  } finally {
    vi.useRealTimers();
  }
});

it('keeps the Undo’s move through the Drop’s snapshot while the Undo is in flight', async () => {
  const dropped = closed(items[0], 'dropped');
  const restored = { ...items[0], updated_at: minutesAgo(0) };
  reply({ closed: false, dropped: true, undo_token: 'group-1', results: [dropped] });
  const view = render(<Moving data={moveData} />);
  fireEvent.click(screen.getByRole('button', { name: 'Drop first' }));
  const undo = await screen.findByRole('button', { name: 'Undo' });
  const request = waiting();
  fireEvent.click(undo);
  expect(standing(ids[0])).toBe('idle');
  view.rerender(<Moving data={snapshot({ work_items: [dropped, items[1], todo] })} />);
  expect(applyUpdates).toHaveBeenCalledTimes(1);
  expect(standing(ids[0])).toBe('idle');
  await request.answer(response({ results: [restored] }));
  expect(standing(ids[0])).toBe('idle');
  view.rerender(<Moving data={snapshot({ work_items: [restored, items[1], todo] })} />);
  expect(applyUpdates).toHaveBeenCalledTimes(2);
  view.rerender(<Moving data={snapshot({ work_items: [dropped, items[1], todo] })} />);
  expect(standing(ids[0])).toBe('dropped');
});

it('gives a moved item the click’s time until the snapshot carries the answer', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(Date.parse('2026-12-19T15:00:00Z'));
    waiting();
    render(<Moving data={moveData} />);
    fireEvent.click(screen.getByTitle('Close (E)'));
    expect(ids.map(updatedAt)).toEqual(['2026-12-19T15:00:00.000Z', '2026-12-19T15:00:00.000Z']);
    expect(updatedAt(todo.id)).toBe(todo.updated_at);
  } finally {
    vi.useRealTimers();
  }
});

it.each([
  ['done', 'It is already done.'],
  ['dropped', 'It is already dropped.'],
])('puts the items back when the sidecar finds them already %s, and its toast says so', async (state, reason) => {
  const request = waiting();
  render(<Moving data={moveData} />);
  fireEvent.click(screen.getByTitle('Close (E)'));
  await request.answer(Response.json({ error: 'invalid_transition', state }, { status: 409 }));
  expect(ids.map(standing)).toEqual(['idle', 'idle']);
  expect(await screen.findByText('Could not update the work item. Check its current state and try again.')).toBeVisible();
  expect(screen.getByText(reason)).toBeVisible();
});

it('says Undo is no longer available when the sidecar no longer keeps the Drop’s Undo', async () => {
  reply({ closed: false, dropped: true, undo_token: 'group-1', results: [closed(items[0], 'dropped')] });
  render(<Moving data={moveData} />);
  fireEvent.click(screen.getByRole('button', { name: 'Drop first' }));
  const request = waiting();
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  await request.answer(Response.json({ error: 'invalid_transition', state: 'undo_expired' }, { status: 409 }));
  expect(standing(ids[0])).toBe('dropped');
  expect(await screen.findByText('Undo is no longer available.')).toBeVisible();
});

it('gives no second line for a refusal it has no words for', async () => {
  const request = waiting();
  render(<Moving data={moveData} />);
  fireEvent.click(screen.getByRole('button', { name: 'Drop first' }));
  await request.answer(Response.json({ error: 'invalid_transition', state: 'combined' }, { status: 409 }));
  expect(await screen.findByText(/Could not update the work item/)).toBeVisible();
  expect(screen.queryByText(/already|no longer available/)).toBeNull();
});

/* A saved Drop whose answer was lost: the reload's replay moves nothing, and
   its toast's Undo moves the item from the answer's row. */
const savedDrop = () => localStorage.setItem('factory.workItemLifecycle.account-a.saved', JSON.stringify({ operation_id: 'saved',
  action: 'drop', ids: [ids[0]], confirmation_token: 'checked', keep_branches: true, stops: [] }));

it('moves a replayed Drop’s item back on its Undo, from the row the answer carries', async () => {
  const dropped = closed(items[0], 'dropped');
  savedDrop();
  reply({ closed: false, dropped: true, undo_token: 'group-1', results: [dropped] });
  render(<Moving data={snapshot({ work_items: [dropped, items[1], todo] })} />);
  const undo = await screen.findByRole('button', { name: 'Undo' });
  expect(standing(ids[0])).toBe('dropped');
  waiting();
  fireEvent.click(undo);
  expect(standing(ids[0])).toBe('idle');
});

/* Watches for an Undo button from now on, even one a timer takes away a
   moment later, and says whether one ever showed after one real tick. Fake
   timers would keep Base UI's toast from drawing at all. */
function watchUndo() {
  let seen = false;
  const observer = new MutationObserver(() => {
    seen ||= [...document.querySelectorAll('button')].some(button => button.textContent === 'Undo');
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  return async () => {
    await act(() => new Promise(resolve => { setTimeout(resolve, 0); }));
    observer.disconnect();
    return seen;
  };
}

it.each([
  ['has passed', -1000],
  ['is less than a second away', 500],
])('offers no Undo for a replayed Drop whose undo_until %s', async (_, ms) => {
  const dropped = closed(items[0], 'dropped');
  savedDrop();
  reply({ closed: false, dropped: true, undo_token: 'group-1', undo_until: new Date(Date.now() + ms).toISOString(), results: [dropped] });
  const undoShown = watchUndo();
  render(<Moving data={snapshot({ work_items: [dropped, items[1], todo] })} />);
  await waitFor(() => expect(retry).toHaveBeenCalledTimes(1));
  await act(async () => {});
  expect(await undoShown()).toBe(false);
});

it('offers no Undo for a close whose answer names no undo_until', async () => {
  reply({ closed: false, dropped: true, undo_token: 'group-1', undo_until: null, results: [closed(items[0], 'dropped')] });
  const undoShown = watchUndo();
  render(<Moving data={moveData} />);
  fireEvent.click(screen.getByRole('button', { name: 'Drop first' }));
  await waitFor(() => expect(retry).toHaveBeenCalledTimes(1));
  await act(async () => {});
  expect(await undoShown()).toBe(false);
});

it('reads an undo_until that is no time as a failed check', async () => {
  const check = await response({ undo_token: 'group-1' }).json() as CloseCheck;
  for (const undo_until of [15, 'soon', {}]) {
    expect(() => parseWorkItemCloseCheck({ ...check, undo_until })).toThrow(MalformedBody);
  }
  expect(parseWorkItemCloseCheck({ ...check, undo_until: undefined }).undo_until).toBeNull();
});

it('reads undo_until as the sidecar writes an aware time, with microseconds and either UTC suffix', async () => {
  const check = await response({ undo_token: 'group-1' }).json() as CloseCheck;
  for (const undo_until of ['2026-12-19T15:00:15.123456Z', '2026-12-19T15:00:15.123456+00:00']) {
    expect(Date.parse(parseWorkItemCloseCheck({ ...check, undo_until }).undo_until!)).toBe(Date.parse('2026-12-19T15:00:15.123Z'));
  }
});

it('closes the Undo toast a second before undo_until, while the pointer rests on it and while the window has no focus', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  try {
    reply({ closed: false, dropped: true, undo_token: 'group-1', undo_until: new Date(Date.now() + 15_000).toISOString(),
      results: [closed(items[0], 'dropped')] });
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Drop first' }));
    await act(() => vi.advanceTimersByTimeAsync(0));
    const undo = screen.getByRole('button', { name: 'Undo' });
    /* Base UI pauses its own timeouts for both. */
    fireEvent.mouseEnter(undo);
    act(() => { window.dispatchEvent(new Event('blur')); });
    await act(() => vi.advanceTimersByTimeAsync(13_999));
    expect(screen.getByRole('button', { name: 'Undo' })).toBeVisible();
    /* 14.1 seconds in, still well before undo_until: the toast closed at 14 seconds. */
    await act(() => vi.advanceTimersByTimeAsync(101));
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it('sends no Undo once the wall clock reaches a second before undo_until, though the toast’s timer has not fired', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  try {
    reply({ closed: false, dropped: true, undo_token: 'group-1', undo_until: new Date(Date.now() + 15_000).toISOString(),
      results: [closed(items[0], 'dropped')] });
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Drop first' }));
    await act(() => vi.advanceTimersByTimeAsync(0));
    const undo = screen.getByRole('button', { name: 'Undo' });
    const movesBefore = moveItems.mock.calls.length;
    /* The Mac slept for 14 seconds: the wall clock moved on, and no timer fired. */
    vi.setSystemTime(Date.now() + 14_000);
    fireEvent.click(undo);
    expect(authFetch).toHaveBeenCalledTimes(1);
    expect(moveItems).toHaveBeenCalledTimes(movesBefore);
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    expect(authFetch).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});
