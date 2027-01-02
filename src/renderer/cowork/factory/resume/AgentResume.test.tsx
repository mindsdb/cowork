import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ResumePreview, ResumeTarget } from '../../../../shared/factory-resume';
import { factoryLaunch } from '../../../platform/host';
import { AgentResumeProvider, useAgentResume } from './AgentResume';
import { onFactoryAgentPageSelection } from '../agent/agentPage';
import { agent, minutesAgo, NOW, snapshot } from '../inbox/inboxFixtures';
import { InboxSnapshotProvider } from '../inbox/inboxSnapshot';
import { NoteResumeButton, offersNoteResume } from './NoteResumeButton';
import { editedMarkdown, noteFields } from './resumeNoteFields';

const stoppedAt = '2026-12-13T16:32:00Z';
const writer: ResumeTarget = { session_id: 'worker', work_item_id: 'item', project_id: 'project', flow_agent: 'build',
  harness: 'claude_code', state: 'stopped', launch_seq: 5, turn_seq: 4, name: 'build-12',
  hook_ready: true, harness_session_id: 'same', stopped_at: stoppedAt, pid: 2222, launch_mode: 'own_login',
  conversation_empty: false, input: 'Continue from your resume card.', note: { page_id: 'page', version: 4,
    markdown: '## Where it is\nTwo tasks are done.\n\n## Next\nFix the retry.\n\n## Open\nAsk about the cap.\n', written_at: '2026-12-13T16:40:00Z',
    writer_kind: 'external', writer_name: null, changed_since_stop: true } };
const coordinator: ResumeTarget = { ...writer, name: 'coord-main', session_id: 'coord', flow_agent: 'coordinator',
  work_item_id: null, note: { ...writer.note!, markdown: 'Waiting for Build.', writer_kind: 'session', writer_name: 'coord-main' } };
const single = { revision: 'one', agent: writer, coordinator: null };
const pair = { ...single, coordinator };

function Trigger({ origin = 'agents', done = () => {}, expectedCoordinator }: {
  origin?: 'agents'|'page'|'restore'|'send'; done?: (ok: boolean) => void; expectedCoordinator?: string | null;
}) {
  const { requestResume, popover } = useAgentResume();
  return <><button type="button" onClick={e => { void requestResume('worker', { origin, expectedCoordinator, anchor: e.currentTarget }).then(done); }}>
    Open resume
  </button>{popover}</>;
}
function offer(preview: ResumePreview) {
  const read = vi.spyOn(factoryLaunch, 'previewStoppedAgent').mockResolvedValue(preview);
  const send = vi.spyOn(factoryLaunch, 'continueStoppedAgent').mockResolvedValue({ ok: true });
  return { read, send };
}
const open = () => userEvent.click(screen.getByRole('button', { name: 'Open resume' }));
/* The clock time on the test runner's clock, since its time zone varies: "6:56 AM". */
const clock = (at: string) => new Date(at).toLocaleTimeString('en', { hour: 'numeric', minute: '2-digit' });
afterEach(() => vi.restoreAllMocks());

describe('reviewing and confirming a stopped agent', () => {
  it.each([null, 'older-coordinator'])('requires a new click when Send preview adds or replaces the coordinator (%s)', async expected => {
    const { send } = offer(pair);
    render(<Trigger origin="send" expectedCoordinator={expected} />);
    await open();
    const dialog = within(await screen.findByRole('dialog'));
    expect(send).not.toHaveBeenCalled();
    await userEvent.click(dialog.getByRole('button', { name: 'Resume with the coordinator' }));
    expect(send).toHaveBeenCalledExactlyOnceWith('worker', 'one', [], true);
  });

  it('uses the Send click when the reviewed coordinator matches the menu', async () => {
    const { send } = offer(pair);
    render(<Trigger origin="send" expectedCoordinator={coordinator.session_id} />);
    await open();
    expect(send).toHaveBeenCalledExactlyOnceWith('worker', 'one', [], false);
  });

  it.each(['ended coordinator', 'replacement'] as const)('requires an explicit start line for a %s with no note', async kind => {
    const who = kind === 'replacement' ? writer : coordinator;
    const { send } = offer(kind === 'replacement'
      ? { ...single, agent: { ...writer, replacement: true, note: null } }
      : { ...single, coordinator: { ...coordinator, state: 'done', note: null } });
    render(<Trigger />);
    await open();
    const dialog = within(await screen.findByRole('dialog'));
    const confirm = dialog.getByRole('button', { name: kind === 'replacement' ? 'Start' : 'Resume with the coordinator' });
    const input = dialog.getByRole('textbox', { name: 'Start line' });
    await userEvent.type(input, '   ');
    expect(confirm).toBeDisabled();
    await userEvent.clear(input);
    await userEvent.type(input, 'Review the remaining work.');
    await userEvent.click(confirm);
    expect(send).toHaveBeenCalledExactlyOnceWith('worker', 'one', [{ session_id: who.session_id, markdown: 'Review the remaining work.' }], true);
  });

  it('opens the native agent page when a dispatch is uncertain and keeps the Library notes', async () => {
    const { send } = offer(single);
    send.mockResolvedValueOnce({ ok: false, reason: 'open_agent', session_id: 'worker' });
    const opened = vi.fn();
    const done = vi.fn();
    const off = onFactoryAgentPageSelection(opened);
    try {
      render(<Trigger origin="send" expectedCoordinator={null} done={done} />);
      await open();
      expect(opened).toHaveBeenCalledExactlyOnceWith('worker');
      expect(done).toHaveBeenCalledExactlyOnceWith(false);
      expect(send).toHaveBeenCalledOnce();
    } finally { off(); }
  });

  it('shows the newest version, its own time and writer before sending a single confirmed input', async () => {
    const { send } = offer(single);
    const done = vi.fn();
    render(<AgentResumeProvider><Trigger done={done} /></AgentResumeProvider>);
    await open();
    const dialog = within(await screen.findByRole('dialog', { name: 'Resume Build' }));
    expect(dialog.getByText(/Edited outside Cowork/)).toHaveTextContent('Version 4');
    expect(dialog.getByText(/Edited outside Cowork/).querySelector('time')).toHaveAttribute('dateTime', writer.note!.written_at);
    expect(dialog.getByText('Changed since then')).toBeVisible();
    expect(dialog.getByText('Two tasks are done.')).toBeVisible();
    expect(send).not.toHaveBeenCalled();
    await userEvent.click(dialog.getByRole('button', { name: 'Resume' }));
    expect(send).toHaveBeenCalledExactlyOnceWith('worker', 'one', [], true);
    expect(done).toHaveBeenCalledExactlyOnceWith(true);
  });

  it('shows each part of a note as formatted text, with no Markdown marks, and edits the Markdown as written', async () => {
    const markdown = '## Where it is\nThe **retry** fix is in `sync.ts`.\n\n## Next\n- Run the tests.\n- Ask about the cap.\n';
    const { send } = offer({ ...single, agent: { ...writer, note: { ...writer.note!, markdown } } });
    render(<Trigger />);
    await open();
    const dialog = await screen.findByRole('dialog', { name: 'Resume Build' });
    expect(dialog).not.toHaveTextContent(/\*\*|`|^#|- Run/);
    expect(within(dialog).getByText('retry').tagName).toBe('STRONG');
    expect(within(dialog).getByText('sync.ts').tagName).toBe('CODE');
    expect(within(dialog).getAllByRole('listitem').map(item => item.textContent)).toEqual(['Run the tests.', 'Ask about the cap.']);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Edit Build note' }));
    expect(within(dialog).getByRole('textbox', { name: 'Where it is' })).toHaveValue('The **retry** fix is in `sync.ts`.');
    expect(within(dialog).getByRole('textbox', { name: 'Next' })).toHaveValue('- Run the tests.\n- Ask about the cap.');
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Next' }), '\n- Push.');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save note' }));
    expect(within(dialog).getAllByRole('listitem')).toHaveLength(3);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Resume' }));
    expect(send).toHaveBeenCalledExactlyOnceWith('worker', 'one', [{ session_id: 'worker',
      markdown: markdown.replace('Ask about the cap.\n', 'Ask about the cap.\n- Push.\n') }], true);
  });

  it('formats a note of any other shape, its headings under the section, and shows its HTML as text', async () => {
    const markdown = '# Retry work\n\n## Done so far\n\nThe fix is *committed*.\n\n<b>bold?</b> <img src="x" onerror="alert(1)">\n';
    offer({ ...single, agent: { ...writer, note: { ...writer.note!, markdown } } });
    render(<Trigger />);
    await open();
    const dialog = await screen.findByRole('dialog', { name: 'Resume Build' });
    expect(within(dialog).getByRole('heading', { level: 4, name: 'Retry work' })).toBeVisible();
    expect(within(dialog).getByRole('heading', { level: 5, name: 'Done so far' })).toBeVisible();
    expect(within(dialog).getByText('committed').tagName).toBe('EM');
    expect(dialog).toHaveTextContent('<b>bold?</b>');
    expect(dialog.querySelector('b, img')).toBeNull();
    expect(dialog).not.toHaveTextContent(/\*committed\*|## Done/);
  });

  it('folds a long note behind Details, which shows the rest in place, and never folds a note being edited', async () => {
    /* jsdom lays nothing out, so a folded note reports the height that the fold cuts. */
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('resume-note__fold') ? 600 : 0;
    });
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('is-folded') ? 248 : this.classList.contains('resume-note__fold') ? 600 : 0;
    });
    offer(pair);
    render(<Trigger />);
    await open();
    const dialog = within(await screen.findByRole('dialog', { name: 'Resume Build' }));
    const details = dialog.getAllByRole('button', { name: /^Details / });
    expect(details.map(button => button.getAttribute('aria-expanded'))).toEqual(['false', 'false']);
    /* Each Details is named after its note's heading, so the coordinator's and Build's differ. */
    const build = dialog.getByRole('button', { name: /^Details Build stopped/ });
    const fold = document.getElementById(build.getAttribute('aria-controls')!)!;
    expect(fold).toHaveClass('is-folded', 'is-cut');
    expect(fold).toHaveTextContent('Ask about the cap.');
    await userEvent.click(build);
    expect(build).toHaveAttribute('aria-expanded', 'true');
    expect(fold).not.toHaveClass('is-folded');
    expect(fold).not.toHaveClass('is-cut');
    await userEvent.click(build);
    expect(fold).toHaveClass('is-folded', 'is-cut');
    await userEvent.click(dialog.getByRole('button', { name: 'Edit Build note' }));
    expect(fold).not.toHaveClass('is-folded');
    expect(dialog.queryByRole('button', { name: /^Details Build stopped/ })).toBeNull();
    expect(dialog.getByRole('textbox', { name: 'Where it is' })).toHaveFocus();
    await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(fold).toHaveClass('is-folded', 'is-cut');
  });

  it('shows no Details under a note that fits', async () => {
    offer(single);
    render(<Trigger />);
    await open();
    const dialog = within(await screen.findByRole('dialog', { name: 'Resume Build' }));
    expect(dialog.getByText('Two tasks are done.')).toBeVisible();
    expect(dialog.queryByRole('button', { name: /^Details/ })).toBeNull();
    /* A note that fits keeps its bottom edge unfaded. */
    expect(dialog.getByText('Two tasks are done.').closest('.resume-note__fold')).not.toHaveClass('is-cut');
  });

  it("dates each note's byline by its day, with the full date and time on hover", async () => {
    /* The clock reads the fixtures' NOW, Friday, December 4, 2026, so the coordinator wrote its note today and Build wrote its note on Tuesday. */
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    try {
      const today = minutesAgo(4);
      const tuesday = '2026-12-01T12:00:00Z';
      offer({ ...pair, agent: { ...writer, note: { ...writer.note!, written_at: tuesday } },
        coordinator: { ...coordinator, note: { ...coordinator.note!, written_at: today } } });
      render(<Trigger />);
      await open();
      const dialog = within(await screen.findByRole('dialog', { name: 'Resume Build' }));
      const coordinatorTime = dialog.getByText(/^Written by Coordinator/).querySelector('time')!;
      const buildTime = dialog.getByText(/Edited outside Cowork/).querySelector('time')!;
      expect(coordinatorTime.textContent).toBe('today, ' + clock(today));
      expect(buildTime.textContent).toBe('Tue, Dec 1');
      /* The hover is the app's own hint, beside the time, and no native title, which macOS may draw at the window's corner. */
      expect(coordinatorTime).not.toHaveAttribute('title');
      await userEvent.hover(coordinatorTime);
      expect(await screen.findByText(new RegExp(`^Friday, December 4, 2026(?:,| at) ${clock(today)}$`))).toBeVisible();
      await userEvent.unhover(coordinatorTime);
      await userEvent.hover(buildTime);
      expect(await screen.findByText(new RegExp(`^Tuesday, December 1, 2026(?:,| at) ${clock(tuesday)}$`))).toBeVisible();
      await userEvent.unhover(buildTime);
    } finally {
      vi.useRealTimers();
    }
  });

  /* The window's one review draws outside the views, where no Inbox snapshot reaches it. */
  it.each([['paused', 'stopped_wrote_note'], ['stopped', 'stopped_no_note']] as const)(
    'says the agent and the coordinator %s when their rows read so, also in a review drawn outside the view', async (word, line_code) => {
      offer(pair);
      const rest = { group: 'stopped', state: 'stopped', line_code } as const;
      const sessions = [agent('worker', null, rest), agent('coord', null, { ...rest, flow_agent: 'coordinator' })];
      render(<AgentResumeProvider><InboxSnapshotProvider value={snapshot({ sessions })}><Trigger /></InboxSnapshotProvider></AgentResumeProvider>);
      await open();
      const headings = within(await screen.findByRole('dialog', { name: 'Resume Build' })).getAllByRole('heading', { level: 3 });
      expect(headings[0].textContent).toMatch(new RegExp(`^The coordinator ${word} `));
      expect(headings[1].textContent).toMatch(new RegExp(`^Build ${word} `));
    });

  it('names another agent that wrote the note by its kind', async () => {
    offer({ ...single, agent: { ...writer, note: { ...writer.note!, writer_kind: 'session', writer_name: 'review-8cb51212' } } });
    render(<InboxSnapshotProvider value={snapshot({ sessions: [agent('r1', null, { name: 'review-8cb51212', flow_agent: 'review' })] })}>
      <Trigger />
    </InboxSnapshotProvider>);
    await open();
    const byline = within(await screen.findByRole('dialog')).getByText(/^Written by Review/);
    await userEvent.hover(byline);
    expect(await screen.findByText('review-8cb51212')).toBeVisible();
  });

  it('shows the coordinator first, stages only a changed section and discards a canceled edit', async () => {
    const { send } = offer(pair);
    render(<Trigger />);
    await open();
    const dialog = within(await screen.findByRole('dialog', { name: 'Resume Build' }));
    const headings = dialog.getAllByRole('heading', { level: 3 }).map(h => h.textContent);
    expect(headings[0]).toMatch(/^The coordinator stopped (today, |[A-Z])/);
    /* The byline names the coordinator, and its hint the session that wrote the note. */
    const byline = dialog.getByText(/^Written by Coordinator/);
    await userEvent.hover(byline);
    expect(await screen.findByText('coord-main')).toBeVisible();
    await userEvent.unhover(byline);
    expect(headings[1]).toMatch(/^Build stopped (today, |[A-Z])/);
    expect(dialog.queryByRole('button', { name: 'Resume' })).toBeNull();
    const edit = () => userEvent.click(dialog.getByRole('button', { name: 'Edit Build note' }));
    await edit();
    const input = dialog.getByRole('textbox', { name: 'Next' });
    await userEvent.clear(input);
    await userEvent.type(input, 'Discarded');
    await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(dialog.getByText('Fix the retry.')).toBeVisible();
    await edit();
    const next = dialog.getByRole('textbox', { name: 'Next' });
    await userEvent.clear(next);
    await userEvent.type(next, 'Run the retry tests.');
    expect(dialog.getByRole('button', { name: 'Resume with the coordinator' })).toBeDisabled();
    await userEvent.click(dialog.getByRole('button', { name: 'Save note' }));
    expect(send).not.toHaveBeenCalled();
    await userEvent.click(dialog.getByRole('button', { name: 'Resume with the coordinator' }));
    expect(send).toHaveBeenCalledExactlyOnceWith('worker', 'one', [{ session_id: 'worker',
      markdown: writer.note!.markdown.replace('Fix the retry.', 'Run the retry tests.') }], true);
  });

  it('requires another explicit confirmation after a stale revision, without carrying the older edit', async () => {
    const { read, send } = offer(single);
    read.mockResolvedValueOnce(single).mockResolvedValueOnce({ ...single, revision: 'two',
      agent: { ...writer, note: { ...writer.note!, markdown: 'A newer outside edit.' } } });
    send.mockResolvedValueOnce({ ok: false, reason: 'stale' }).mockResolvedValueOnce({ ok: true });
    render(<Trigger />);
    await open();
    const dialog = within(await screen.findByRole('dialog'));
    await userEvent.click(dialog.getByRole('button', { name: 'Edit Build note' }));
    const next = dialog.getByRole('textbox', { name: 'Next' });
    await userEvent.clear(next);
    await userEvent.type(next, 'A proposed edit.');
    await userEvent.click(dialog.getByRole('button', { name: 'Save note' }));
    await userEvent.click(dialog.getByRole('button', { name: 'Resume' }));
    expect(send).toHaveBeenNthCalledWith(1, 'worker', 'one', [
      { session_id: 'worker', markdown: writer.note!.markdown.replace('Fix the retry.', 'A proposed edit.') },
    ], true);
    expect(await screen.findByText('A newer outside edit.')).toBeVisible();
    expect(screen.queryByText('A proposed edit.')).toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Resume' }));
    expect(send).toHaveBeenNthCalledWith(2, 'worker', 'two', [], true);
  });

  const UNSENT = 'Nothing was sent to Build. Its Terminal holds text that wasn’t sent. Send it or delete it there, then try again.';
  const BUSY = 'Nothing was sent to Build. Its Terminal can’t take input now. Check what it shows, then try again.';
  const UNKNOWN = 'Nothing was sent to Build. Cowork can’t tell if its prompt is empty. Type “continue” in its Terminal to resume it.';
  function terminalOpens() {
    const opened = vi.fn();
    const off = onFactoryAgentPageSelection((target, terminal) => { if (terminal) opened(target); });
    return { opened, off };
  }

  it.each([['unsent_text', UNSENT], ['terminal_busy', BUSY], ['prompt_unknown', UNKNOWN]] as const)(
    'stays open on %s, says why, and resumes on the next click', async (reason, line) => {
      const { opened, off } = terminalOpens();
      const { read, send } = offer(single);
      read.mockResolvedValueOnce(single).mockResolvedValue({ ...single, revision: 'two' });
      send.mockResolvedValueOnce({ ok: false, reason, session_id: 'worker' });
      const done = vi.fn();
      render(<Trigger done={done} />);
      await open();
      await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Resume' }));
      expect(await screen.findByRole('alert')).toHaveTextContent(line);
      const dialog = within(screen.getByRole('dialog'));
      expect(dialog.getByText('Fix the retry.')).toBeVisible();
      expect(opened).not.toHaveBeenCalled();
      expect(done).not.toHaveBeenCalled();
      await userEvent.click(dialog.getByRole('button', { name: 'Resume' }));
      expect(send).toHaveBeenLastCalledWith('worker', 'two', [], true);
      await waitFor(() => expect(done).toHaveBeenCalledExactlyOnceWith(true));
      expect(screen.queryByRole('dialog')).toBeNull();
      off();
    });

  it("names the coordinator and opens its Terminal when the coordinator's box held the pair", async () => {
    const { opened, off } = terminalOpens();
    const { send } = offer(pair);
    send.mockResolvedValueOnce({ ok: false, reason: 'unsent_text', session_id: 'coord' });
    const done = vi.fn();
    render(<Trigger done={done} />);
    await open();
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Resume with the coordinator' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Nothing was sent to Coordinator. Its Terminal holds text');
    await userEvent.click(screen.getByRole('button', { name: 'Open Terminal' }));
    expect(opened).toHaveBeenCalledExactlyOnceWith('coord');
    expect(done).toHaveBeenCalledExactlyOnceWith(false);
    expect(screen.queryByRole('dialog')).toBeNull();
    off();
  });

  it('still says why, and offers the Terminal, when the agent can’t be read again', async () => {
    const { read, send } = offer(single);
    read.mockResolvedValueOnce(single).mockRejectedValue(new Error('offline'));
    send.mockResolvedValueOnce({ ok: false, reason: 'terminal_busy', session_id: 'worker' });
    render(<Trigger />);
    await open();
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Resume' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(BUSY);
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByRole('button', { name: 'Open Terminal' })).toBeEnabled();
    expect(dialog.queryByRole('button', { name: 'Resume' })).toBeNull();
  });

  it.each(['agents', 'restore'] as const)('continues an interrupted agent without a note on the first %s click', async origin => {
    const { send } = offer({ ...single, agent: { ...writer, state: 'interrupted', note: null, input: 'continue' } });
    render(<Trigger origin={origin} />);
    expect(send).not.toHaveBeenCalled();
    await open();
    expect(send).toHaveBeenCalledExactlyOnceWith('worker', 'one', [], false);
  });

  it('reviews an interrupted agent without a note before a page click continues it', async () => {
    const { send } = offer({ ...single, agent: { ...writer, state: 'interrupted', note: null, input: 'continue' } });
    render(<Trigger origin="page" />);
    await open();
    const dialog = within(await screen.findByRole('dialog', { name: 'Resume Build' }));
    expect(dialog.getByText('No note')).toBeVisible();
    expect(send).not.toHaveBeenCalled();
    await userEvent.click(dialog.getByRole('button', { name: 'Resume' }));
    expect(send).toHaveBeenCalledExactlyOnceWith('worker', 'one', [], true);
  });

  it('reviews an ordinary stopped agent without a note and a replacement’s editable start line', async () => {
    const { read, send } = offer(single);
    read.mockResolvedValueOnce({ ...single, agent: { ...writer, note: null, input: 'continue' } })
      .mockResolvedValueOnce({ ...single, agent: { ...writer, replacement: true } });
    render(<Trigger />);
    await open();
    expect(await screen.findByText('No note')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Close notes' }));
    expect(send).not.toHaveBeenCalled();
    await open();
    expect(await screen.findByText('Start line')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('rejects a stale crash card and keeps Library notes for the writer that owns the page', async () => {
    const { read, send } = offer(single);
    const done = vi.fn();
    const view = render(<Trigger origin="restore" done={done} />);
    await open();
    expect(done).toHaveBeenCalledWith(false);
    await userEvent.click(screen.getByRole('button', { name: 'Close notes' }));
    view.rerender(<Trigger origin="send" done={done} />);
    read.mockResolvedValueOnce({ ...single, agent: { ...writer, replacement: true } });
    await open();
    expect(await screen.findByText('This page’s writer can no longer receive these notes.')).toBeVisible();
    expect(send).not.toHaveBeenCalled();
  });

  it('closes an open review when the account changes and keeps it closed when switching back', async () => {
    const { send } = offer(single);
    const workspace = (scope: string) => <AgentResumeProvider scope={scope}><Trigger /></AgentResumeProvider>;
    const view = render(workspace('first'));
    await open();
    expect(await screen.findByText('Two tasks are done.')).toBeVisible();
    view.rerender(workspace('second'));
    expect(screen.queryByRole('dialog')).toBeNull();
    view.rerender(workspace('first'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it('uses one shared review across panes and discards a preview that arrived after the origin unmounted', async () => {
    let finish!: (preview: ResumePreview) => void;
    const { read, send } = offer(single);
    read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const done = vi.fn();
    const view = render(<AgentResumeProvider><Trigger done={done} /><Trigger /></AgentResumeProvider>);
    const [first, second] = screen.getAllByRole('button', { name: 'Open resume' });
    await userEvent.click(first);
    await userEvent.click(second);
    expect(read).toHaveBeenCalledTimes(1);
    view.unmount();
    await act(async () => { finish(single); });
    await waitFor(() => expect(done).toHaveBeenCalledWith(false));
    expect(send).not.toHaveBeenCalled();
  });
});

describe("a page's note Resume", () => {
  const stopped = agent('worker', 'item', { state: 'stopped', line_code: 'stopped', action_code: 'resume' });

  it('names the agent in the note’s title while the note loads and after a refusal', async () => {
    let finish!: (preview: ResumePreview | null) => void;
    vi.spyOn(factoryLaunch, 'previewStoppedAgent').mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    render(<NoteResumeButton agent={stopped} name="Build" />);
    await userEvent.click(screen.getByRole('button', { name: 'Resume Build' }));
    const loading = await screen.findByRole('dialog', { name: 'Resume Build' });
    expect(within(loading).getByRole('status')).toHaveTextContent('Reading the resume note…');
    await act(async () => { finish(null); });
    const refused = screen.getByRole('dialog', { name: 'Resume Build' });
    expect(within(refused).getByRole('alert')).toHaveTextContent('Couldn’t resume this agent.');
  });

  it('keeps its button on and shows it open while the note shows, and a second click closes the note without a resume', async () => {
    const { read, send } = offer(single);
    render(<NoteResumeButton agent={stopped} name="Build" variant="subtle" />);
    const button = screen.getByRole('button', { name: 'Resume Build' });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(button);
    const dialog = await screen.findByRole('dialog', { name: 'Resume Build' });
    expect(await within(dialog).findByText('Two tasks are done.')).toBeVisible();
    /* resume-note.css gives the open button an open menu trigger's fill from this class and aria-expanded. */
    const css = readFileSync(join(__dirname, 'resume-note.css'), 'utf8');
    expect(css).toMatch(/\n\.btn\.resume-note__button\.resume-note__button\[aria-expanded="true"\] \{[^}]*background: var\(--surface-2\);[^}]*color: var\(--ink\);/);
    expect(button).toBeEnabled();
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(button).toHaveClass('resume-note__button');
    await userEvent.click(button);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(read).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
    /* The next click opens the note again. */
    await userEvent.click(button);
    expect(await screen.findByRole('dialog', { name: 'Resume Build' })).toBeVisible();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('turns its button off only while a confirmed resume sends', async () => {
    const { send } = offer(single);
    send.mockImplementationOnce(() => new Promise(() => {}));
    render(<NoteResumeButton agent={stopped} name="Build" />);
    const button = screen.getByRole('button', { name: 'Resume Build' });
    await userEvent.click(button);
    const dialog = within(await screen.findByRole('dialog', { name: 'Resume Build' }));
    expect(button).toBeEnabled();
    await userEvent.click(dialog.getByRole('button', { name: 'Resume' }));
    expect(send).toHaveBeenCalledOnce();
    expect(button).toBeDisabled();
  });

  it('stays open and says why when nothing typed into an Interrupted agent whose process it started', async () => {
    const interrupted: ResumeTarget = { ...writer, state: 'interrupted', input: 'continue' };
    const { send } = offer({ ...single, agent: interrupted });
    let answer!: (result: Awaited<ReturnType<typeof factoryLaunch.continueStoppedAgent & object>>) => void;
    send.mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
    /* The page draws the button only while the row offers it. */
    const page = (row: typeof stopped) => offersNoteResume(row) ? <NoteResumeButton agent={row} name="Build" /> : null;
    const { rerender } = render(page({ ...stopped, state: 'interrupted', line_code: 'interrupted' }));
    await userEvent.click(screen.getByRole('button', { name: 'Resume Build' }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Resume' }));
    rerender(page({ ...stopped, state: 'starting', line_code: 'interrupted_step' }));
    await act(async () => { answer({ ok: false, reason: 'terminal_busy', session_id: 'worker' }); });
    expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent('Its Terminal can’t take input now.');
  });
});

it('preserves arbitrary note Markdown and separators when a structured field changes', () => {
  const raw = '## Other heading\n\n**Keep this markup and URL.**\n';
  expect(noteFields(raw)).toEqual([{ key: 'note', start: 0, end: raw.length, value: raw }]);
  const source = 'Where it is: Done.\r\n\r\nNext: More.\r\n';
  const fields = noteFields(source);
  expect(editedMarkdown(source, fields, ['Done.', 'Ready.'])).toBe(source.replace('More.', 'Ready.'));
});

it('shows the native stop-card sections and keeps their Markdown intact when edited', () => {
  const markdown = '# Resume card: retry count fix\r\n\r\n**Where it stands:** The fix is committed.\r\n\r\n**Next:** Review.\r\n\r\n**Open items:** None.\r\n';
  const fields = noteFields(markdown);
  expect(fields.map(({ key, value }) => [key, value])).toEqual([
    ['note', 'Resume card: retry count fix'], ['where', 'The fix is committed.'], ['next', 'Review.'], ['open', 'None.'],
  ]);
  expect(editedMarkdown(markdown, fields, fields.map(field => field.key === 'next' ? 'Run tests.' : field.value)))
    .toBe(markdown.replace('Review.', 'Run tests.'));
});

it.each(['\n', '\r\n'])('preserves heading boundaries when filling empty Markdown sections (%j)', newline => {
  const source = ['## Where it is', '## Next', 'Run tests.', '## Open'].join(newline);
  expect(editedMarkdown(source, noteFields(source), ['Done.', 'Run tests.', 'QA.']))
    .toBe(['## Where it is', 'Done.', '## Next', 'Run tests.', '## Open', 'QA.'].join(newline));
});
