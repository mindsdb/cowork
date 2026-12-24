import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EndAgentResult } from '../../../../shared/factory-launch';
import { changeLocale } from '../../../lib/i18n';
import { authFetch } from '../../api';
import { DRAFT_PR } from '../inbox/inboxFixtures';
import type { CloseCheck } from './agentsRequests';
import { EndAgentConfirm } from './EndAgentConfirm';

vi.mock('../../api', () => ({ authFetch: vi.fn(), BASE: 'http://localhost/api/v1' }));
const launch = vi.hoisted(() => ({
  endAgent: vi.fn<(sessionId: string, askIds: readonly string[] | null) => Promise<EndAgentResult>>(async () => ({ ok: true })),
}));
vi.mock('../../../platform/host', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../platform/host')>(),
  factoryLaunch: { endAgent: launch.endAgent },
}));

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const quiet: CloseCheck = {
  session_id: 's1', name: 'build-12', open_asks: [], running_turn: false, background_tasks: 0, recurring_crons: 0, pending_wakeups: 0,
  closes_question: false,
};
let checks: Record<string, () => Response>;

beforeEach(() => {
  checks = { s1: () => json(quiet) };
  vi.mocked(authFetch).mockImplementation(async (url: RequestInfo | URL) => {
    const match = /\/factory\/sessions\/([^/]+)\/close-check$/.exec(String(url));
    const answer = match && checks[decodeURIComponent(match[1])];
    return answer ? answer() : json({ detail: 'session_not_found' }, 404);
  });
});
afterEach(() => { vi.resetAllMocks(); });

const onClose = vi.fn();
const checkReads = () => vi.mocked(authFetch).mock.calls.filter(([url]) => String(url).endsWith('/close-check'));

async function shown(sessionId = 's1', name = 'Build', handle = 'build-12') {
  const view = render(<EndAgentConfirm sessionId={sessionId} name={name} handle={handle} onClose={onClose} />);
  const dialog = await screen.findByRole('dialog', { name: `End ${name}?` });
  const end = within(dialog).getByRole('button', { name: 'End agent' });
  await waitFor(() => expect(end).toBeEnabled());
  return { view, dialog: within(dialog), end };
}

describe("End agent's confirm", () => {
  it('names the agent by its kind, says it stops now, its findings stay and Pause keeps it for later, without an ask line when none is open', async () => {
    const { dialog } = await shown();
    expect(dialog.getByText('It stops now, without writing a note. Its findings stay on this work item.')).toBeVisible();
    expect(dialog.getByText(
      'The work item keeps going. You can start a new Build from its page. To pause it and resume it later, use Pause instead.',
    )).toBeVisible();
    expect(dialog.queryByText(/build-12/)).toBeNull();
    expect(dialog.queryByText(/open ask/)).toBeNull();
    expect(dialog.queryByText(/mid-turn|still running|still pending/)).toBeNull();
  });

  /* A General work item's Answer that has answered: the sidecar's close
     check says the End closes the question, so the confirm says so in place
     of the work item going on. */
  it("says the End of an Answer that has answered closes the question, in place of the work item going on", async () => {
    checks.s1 = () => json({ ...quiet, name: 'answer-12', closes_question: true });
    const { dialog } = await shown('s1', 'Answer', 'answer-12');
    expect(dialog.getByText('The question closes too, unless something else on the work item is still open.')).toBeVisible();
    expect(dialog.queryByText(/keeps going/)).toBeNull();
  });

  it("keeps the work item going for an Answer that hasn't answered, and for a sidecar that sends no closes_question", async () => {
    const { closes_question: _omitted, ...older } = quiet;
    for (const body of [{ ...quiet, name: 'answer-12' }, { ...older, name: 'answer-12' }]) {
      checks.s1 = () => json(body);
      const { view, dialog } = await shown('s1', 'Answer', 'answer-12');
      expect(dialog.getByText(/^The work item keeps going\. You can start a new Answer from its page\./)).toBeVisible();
      expect(dialog.queryByText(/question closes/)).toBeNull();
      view.unmount();
    }
  });

  it("names an open ask, a running turn by the agent's handle, the background tasks and a recurring wakeup", async () => {
    checks.s1 = () => json({
      ...quiet, running_turn: true, background_tasks: 2, recurring_crons: 1, pending_wakeups: 1,
      open_asks: [{ ask_id: 'a1', kind: 'permission', summary: 'Run npm test?' }],
    });
    const { dialog } = await shown();
    expect(dialog.getByText(
      'It stops now, without writing a note, and its open ask closes. Its findings stay on this work item.',
    )).toBeVisible();
    expect(dialog.getByText('An ask is still open.')).toBeVisible();
    expect(within(dialog.getByRole('list', { name: 'Open asks' })).getByText('Run npm test?')).toBeVisible();
    expect(dialog.getByText('build-12 is mid-turn.')).toBeVisible();
    expect(dialog.getByText('2 background tasks are still running.')).toBeVisible();
    expect(dialog.getAllByText('A scheduled wakeup is still pending.')).toHaveLength(1);
  });

  it("asks a draft PR ask's question from its push and PR, with the branch as code, in the window's language", async () => {
    checks.s1 = () => json({ ...quiet, open_asks: [{ ask_id: 'd1', kind: 'reaches_people',
      summary: 'Push jdoe/ENG-123-login-flake and open a draft PR on mindsdb/cowork into staging?', draft_pr: DRAFT_PR }] });
    const { dialog } = await shown();
    const item = within(dialog.getByRole('list', { name: 'Open asks' })).getByRole('listitem');
    expect(item).toHaveTextContent(/^Push jdoe\/ENG-123-login-flake and open a draft PR on mindsdb\/cowork into staging\?$/);
    expect(within(item).getByText(DRAFT_PR.head).tagName).toBe('CODE');
    await act(() => changeLocale('de'));
    try {
      expect(item).toHaveTextContent(/^jdoe\/ENG-123-login-flake pushen und auf mindsdb\/cowork einen PR-Entwurf nach staging öffnen\?$/);
      expect(within(item).getByText(DRAFT_PR.head).tagName).toBe('CODE');
    } finally {
      await act(() => changeLocale('en'));
    }
  });

  it("leaves a coordinator's work item out of every line, since it works on none", async () => {
    checks.s1 = () => json({
      ...quiet, open_asks: [{ ask_id: 'a1', kind: 'question', summary: 'Which branch?' }, { ask_id: 'a2', kind: 'permission', summary: 'Push?' }],
    });
    const view = render(<EndAgentConfirm sessionId="s1" name="Coordinator" handle="coord-general" coordinator onClose={onClose} />);
    const dialog = within(await screen.findByRole('dialog', { name: 'End Coordinator?' }));
    expect(await dialog.findByText('It stops now, without writing a note, and its open asks close.')).toBeVisible();
    expect(dialog.getByText(
      'Its project’s work items keep going. You can start a new coordinator from the coordinator’s panel.',
    )).toBeVisible();
    expect(dialog.queryByText(/this work item|The work item/)).toBeNull();
    view.unmount();

    checks.s1 = () => json({ ...quiet, open_asks: [{ ask_id: 'a1', kind: 'question', summary: 'Which branch?' }] });
    const one = render(<EndAgentConfirm sessionId="s1" name="Coordinator" handle="coord-general" coordinator onClose={onClose} />);
    expect(await screen.findByText('It stops now, without writing a note, and its open ask closes.')).toBeVisible();
    one.unmount();

    checks.s1 = () => json({ detail: 'boom' }, 500);
    render(<EndAgentConfirm sessionId="s1" name="Coordinator" handle="coord-general" coordinator onClose={onClose} />);
    expect(await screen.findByText('It stops now, without writing a note, and any open ask closes.')).toBeVisible();
  });

  /* The close check carries no harness, and the sidecar gives a Codex tab's
     Plan mode question the tool's name as its summary. */
  it("names a Codex tab's Plan mode question as its card does, not by its tool's name", async () => {
    checks.s1 = () => json({ ...quiet, open_asks: [{ ask_id: 'q1', kind: 'question', summary: 'request_user_input' }] });
    const { dialog } = await shown();
    expect(within(dialog.getByRole('list', { name: 'Open asks' })).getByText('Codex asks a question in its Terminal')).toBeVisible();
    expect(dialog.queryByText('request_user_input')).toBeNull();
  });

  /* The sidecar sends a Claude Code agent's own question's texts, since its
     summary is AskUserQuestion, the tool's name; its option label holding
     ", " leaves the answer to its tab. */
  it("names a Claude Code agent's own question by its text, or their count, not by its tool's name", async () => {
    checks.s1 = () => json({ ...quiet, open_asks: [
      { ask_id: 'q1', kind: 'question', summary: 'AskUserQuestion', question_texts: ['Which checks run?'] },
      { ask_id: 'q2', kind: 'question', summary: 'AskUserQuestion', question_texts: ['Which checks run?', 'Which branch?'] },
    ] });
    const { dialog } = await shown();
    const asks = within(dialog.getByRole('list', { name: 'Open asks' }));
    expect(asks.getByText('Which checks run?')).toBeVisible();
    expect(asks.getByText('2 questions')).toBeVisible();
    expect(dialog.queryByText('AskUserQuestion')).toBeNull();
  });

  it('names a one-shot scheduled wakeup, which the recurring count leaves out', async () => {
    checks.s1 = () => json({ ...quiet, recurring_crons: 0, pending_wakeups: 1 });
    const { dialog } = await shown();
    expect(dialog.getByText('A scheduled wakeup is still pending.')).toBeVisible();
  });

  it('uses the plural for several asks, in its first sentence too, and for wakeups, and the singular for one background task', async () => {
    checks.s1 = () => json({
      ...quiet, background_tasks: 1, recurring_crons: 3, pending_wakeups: 3,
      open_asks: [{ ask_id: 'a1', kind: 'question', summary: 'Which branch?' }, { ask_id: 'a2', kind: 'permission', summary: 'Push?' }],
    });
    const { dialog } = await shown();
    expect(dialog.getByText(
      'It stops now, without writing a note, and its open asks close. Its findings stay on this work item.',
    )).toBeVisible();
    expect(dialog.getByText('2 asks are still open.')).toBeVisible();
    expect(dialog.getByText('1 background task is still running.')).toBeVisible();
    expect(dialog.getAllByText('3 scheduled wakeups are still pending.')).toHaveLength(1);
  });

  it('holds End agent until the check answers, and when the check fails, says any open ask closes and offers Retry', async () => {
    let answer!: (response: Response) => void;
    vi.mocked(authFetch).mockImplementationOnce(() => new Promise<Response>(done => { answer = done; }));
    render(<EndAgentConfirm sessionId="s1" name="Build" handle="build-12" onClose={onClose} />);
    const dialog = within(await screen.findByRole('dialog', { name: 'End Build?' }));
    expect(dialog.getByRole('button', { name: 'End agent' })).toBeDisabled();
    expect(dialog.getByText('Checking what’s still open…')).toBeVisible();
    answer(json({ detail: 'boom' }, 500));
    expect(await dialog.findByText('Couldn’t check what’s still open on Build.')).toBeVisible();
    expect(dialog.getByText(
      'It stops now, without writing a note, and any open ask closes. Its findings stay on this work item.',
    )).toBeVisible();
    expect(dialog.getByRole('button', { name: 'End agent' })).toBeEnabled();

    checks.s1 = () => json({ ...quiet, open_asks: [{ ask_id: 'a1', kind: 'permission', summary: 'Run npm test?' }] });
    await userEvent.click(dialog.getByRole('button', { name: 'Retry' }));
    expect(await dialog.findByText('Run npm test?')).toBeVisible();
    expect(dialog.queryByText(/Couldn’t check/)).toBeNull();
    expect(dialog.getByText(
      'It stops now, without writing a note, and its open ask closes. Its findings stay on this work item.',
    )).toBeVisible();
    expect(checkReads()).toHaveLength(2);
    expect(launch.endAgent).not.toHaveBeenCalled();
  });

  it('ends with no ask ids when the check failed, since it told the user any open ask closes', async () => {
    checks.s1 = () => json({ detail: 'boom' }, 500);
    render(<EndAgentConfirm sessionId="s1" name="Build" handle="build-12" onClose={onClose} />);
    const dialog = within(await screen.findByRole('dialog', { name: 'End Build?' }));
    await dialog.findByText('Couldn’t check what’s still open on Build.');
    await userEvent.click(dialog.getByRole('button', { name: 'End agent' }));
    expect(launch.endAgent).toHaveBeenCalledExactlyOnceWith('s1', null);
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  });

  it('Cancel closes it and never ends the agent', async () => {
    const { dialog } = await shown();
    await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(launch.endAgent).not.toHaveBeenCalled();
  });

  it('End agent ends the agent once, however fast the clicks come, with the asks its check named, and closes', async () => {
    checks.s1 = () => json({ ...quiet, open_asks: [{ ask_id: 'a1', kind: 'permission', summary: 'Run npm test?' }] });
    let finish!: (result: EndAgentResult) => void;
    launch.endAgent.mockImplementationOnce(() => new Promise(done => { finish = done; }));
    const { end } = await shown();
    await userEvent.click(end);
    await userEvent.click(end);
    expect(launch.endAgent).toHaveBeenCalledExactlyOnceWith('s1', ['a1']);
    finish({ ok: true });
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  });

  it('reads the check again when its asks changed behind the confirm, says so above it, and ends only on a second click', async () => {
    const { dialog, end } = await shown();
    launch.endAgent.mockResolvedValueOnce({ ok: false, reason: 'close_check_changed' });
    checks.s1 = () => json({ ...quiet, open_asks: [{ ask_id: 'a2', kind: 'reaches_people', summary: 'Email the team?' }] });
    await userEvent.click(end);
    const changed = await dialog.findByText('This changed since you opened it.');
    const list = await dialog.findByRole('list', { name: 'Open asks' });
    expect(within(list).getByText('Email the team?')).toBeVisible();
    expect(changed.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(dialog.queryByRole('alert')).toBeNull();
    expect(launch.endAgent).toHaveBeenCalledExactlyOnceWith('s1', []);
    expect(checkReads()).toHaveLength(2);
    expect(onClose).not.toHaveBeenCalled();

    await waitFor(() => expect(end).toBeEnabled());
    await userEvent.click(end);
    expect(launch.endAgent).toHaveBeenLastCalledWith('s1', ['a2']);
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  });

  it('keeps the confirm open with the reason when ending fails, and ends on the next try', async () => {
    launch.endAgent.mockResolvedValueOnce({ ok: false, reason: 'failed' });
    const { dialog, end } = await shown();
    await userEvent.click(end);
    expect(await dialog.findByRole('alert')).toHaveTextContent('Couldn’t end Build. Try again.');
    expect(onClose).not.toHaveBeenCalled();

    launch.endAgent.mockRejectedValueOnce(new Error('no such method'));
    await userEvent.click(end);
    expect(await dialog.findByText('Couldn’t end Build. Try again.')).toBeVisible();

    await userEvent.click(end);
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(launch.endAgent).toHaveBeenCalledTimes(3);
  });

  it('leaves only Cancel once the sidecar holds no such agent', async () => {
    launch.endAgent.mockResolvedValueOnce({ ok: false, reason: 'not_found' });
    const { dialog, end } = await shown();
    await userEvent.click(end);
    expect(await dialog.findByText('Cowork couldn’t find Build. It may have ended already.')).toBeVisible();
    expect(end).toBeDisabled();
    expect(dialog.getByRole('button', { name: 'Cancel' })).toBeEnabled();
    await userEvent.click(end);
    expect(launch.endAgent).toHaveBeenCalledOnce();
    await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("shows a new agent's own check when its session changes, never the last agent's", async () => {
    checks.s1 = () => json({ ...quiet, running_turn: true });
    checks.s2 = () => json({ ...quiet, session_id: 's2', name: 'review-12', background_tasks: 2 });
    const { view, dialog } = await shown();
    expect(dialog.getByText('build-12 is mid-turn.')).toBeVisible();

    view.rerender(<EndAgentConfirm sessionId="s2" name="Review" handle="review-12" onClose={onClose} />);
    const next = within(await screen.findByRole('dialog', { name: 'End Review?' }));
    expect(next.queryByText(/mid-turn/)).toBeNull();
    expect(await next.findByText('2 background tasks are still running.')).toBeVisible();
    await userEvent.click(next.getByRole('button', { name: 'End agent' }));
    expect(launch.endAgent).toHaveBeenCalledExactlyOnceWith('s2', []);
  });
});
