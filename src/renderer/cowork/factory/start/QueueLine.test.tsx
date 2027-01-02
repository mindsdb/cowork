/* What a queued Start's row and card say, and its Cancel. */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CancelQueuedStartResult, QueuedStart } from '../../../../shared/factory-queued-start';
import { sharedTranslator } from '../../../lib/i18n';
import type { FactoryAsk } from '../asks/types';
import { ask, queuedStart } from '../inbox/inboxFixtures';
import { subscribeQueueChanges } from './queuedStart';
import { QueueLine, queueWords } from './QueueLine';
import { forgetStartRecords, startRecordOf } from './startRecord';

const host = vi.hoisted(() => ({ cancelQueuedStart: vi.fn<(askId: string, queuedAt: string) => Promise<CancelQueuedStartResult>>() }));
vi.mock('../../../platform/host', async importActual => ({ ...await importActual<typeof import('../../../platform/host')>(), factoryLaunch: host }));

const DEBUG_HOLDS = { holder: { session_id: 'debug', flow_agent: 'debug', name: 'debug-3' } } as const;

describe('the words of a queued Start', () => {
  const words = (fields: Partial<QueuedStart>) => {
    const { text, detail } = queueWords(queuedStart(fields), 'Review', 'claude_code', sharedTranslator('factory'));
    const view = render(<p>{detail}</p>);
    const said = [text, view.container.textContent];
    const code = view.container.querySelector('code')?.textContent ?? null;
    view.unmount();
    return [...said, code];
  };

  it.each<[string, Partial<QueuedStart>, string, string, string | null]>([
    ["the holder's turn", {}, 'Starts when Build is idle', '', null],
    ['a launch that is about to go', { waits_on: 'ready' }, 'Starts when Build is idle', '', null],
    ['a cut turn', { waits_on: 'cut', needs_you: true }, 'Build’s last turn was cut short', 'Review didn’t start by itself. Check the folder, then click Start.', null],
    ['a task with a name', { waits_on: 'background', task: 'npm run dev', needs_you: true }, 'Build left a task running', 'npm run dev still runs in this folder.', 'npm run dev'],
    ['a task with none', { waits_on: 'background', needs_you: true }, 'Build left a task running', 'A task still runs in this folder.', null],
    ['a Codex tab', { waits_on: 'end_agent', needs_you: true }, 'Build’s Codex runs in its terminal. End it to start Review here.', '', null],
    ['another agent', { waits_on: 'other_agent', ...DEBUG_HOLDS, needs_you: true }, 'Debug has this folder now', 'Review didn’t start by itself. Click Start to start it after Debug.', null],
    ['a launch that held', { waits_on: 'ready', holder: null, needs_you: true, hold: { code: 'setup_failed', go: null, reason: null, checks: [] } }, 'Repository setup failed.', '', null],
    ['a launch that held, before the Codex tab that holds the folder now', { waits_on: 'end_agent', needs_you: true, hold: { code: 'setup_failed', go: null, reason: null, checks: [] } },
      'Build’s Codex runs in its terminal. End it to start Review here.', '', null],
    ['a free folder', { waits_on: 'ready', holder: null }, 'Starting Review…', '', null],
    ['a folder that several agents hold', { holder: null }, 'Another agent is working in this branch’s folder. Review starts when it’s idle.', '', null],
  ])('name %s', (_case, fields, text, detail, code) => {
    expect(words(fields)).toEqual([text, detail, code]);
  });
});

describe('Cancel on a queued Start', () => {
  const next = (fields: Partial<QueuedStart> = {}): FactoryAsk => ask('next', { kind: 'next_agent', work_item_id: 'w1', opened_seq: 12,
    handoff: { kind: 'next', flow_agent: 'build', report_written: true }, queued_start: queuedStart(fields),
    proposal: { flow_agent: 'review', work_kind: 'feature', harness: 'claude_code', launch_mode: null, model: null, effort: null, ultracode: false,
      start_line: 'Review it.', proposed_by_session_id: null, proposed_by_name: null } });
  const line = (asked: FactoryAsk) => <QueueLine ask={asked} queue={asked.queued_start!} agent="Review" harness="claude_code" onHolderEnded={vi.fn()} />;
  const cancel = () => screen.getByRole('button', { name: 'Cancel' });
  const changed = vi.fn();

  beforeEach(() => {
    forgetStartRecords();
    host.cancelQueuedStart.mockReset();
    changed.mockReset();
    const stop = subscribeQueueChanges(changed);
    return stop;
  });

  it('cancels the queue it shows, then reads the asks again and stays off until the row drops the queue', async () => {
    host.cancelQueuedStart.mockResolvedValue({ ok: true });
    const view = render(line(next()));
    fireEvent.click(cancel());
    await waitFor(() => expect(changed).toHaveBeenCalledOnce());
    expect(host.cancelQueuedStart).toHaveBeenCalledExactlyOnceWith('next', queuedStart().queued_at);
    expect(cancel()).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(cancel());
    expect(host.cancelQueuedStart).toHaveBeenCalledOnce();
    /* A queue the person made since has a Cancel of its own. */
    view.rerender(line(next({ queued_at: 'later' })));
    expect(cancel()).not.toHaveAttribute('aria-disabled', 'true');
  });

  it('says that the start already began, and shows it running', async () => {
    host.cancelQueuedStart.mockResolvedValue({ ok: false, reason: 'began' });
    render(line(next()));
    fireEvent.click(cancel());
    expect(await screen.findByText('Review is already starting.')).toHaveAttribute('role', 'status');
    expect(startRecordOf(next())?.state).toMatchObject({ kind: 'refused', refusal: { code: 'launch_running' } });
    expect(changed).toHaveBeenCalledOnce();
  });

  it.each<[string, () => void]>([
    ['got no answer from the sidecar', () => { host.cancelQueuedStart.mockResolvedValue({ ok: false, reason: 'failed' }); }],
    ['got none from desktop main', () => { host.cancelQueuedStart.mockRejectedValue(new Error('no answer')); }],
  ])('can be clicked again after it %s', async (_case, fail) => {
    fail();
    render(line(next()));
    fireEvent.click(cancel());
    expect(await screen.findByText('Cowork couldn’t cancel this start. Try again.')).toBeVisible();
    host.cancelQueuedStart.mockResolvedValue({ ok: true });
    await act(async () => { fireEvent.click(cancel()); });
    expect(host.cancelQueuedStart).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('Cowork couldn’t cancel this start. Try again.')).toBeNull();
  });

  it('offers End agent beside Cancel only for a Codex tab that holds the folder', () => {
    const view = render(line(next({ waits_on: 'end_agent', needs_you: true })));
    expect(within(view.container).getByRole('button', { name: 'End agent' })).toBeVisible();
    view.rerender(line(next({ waits_on: 'cut', needs_you: true })));
    expect(within(view.container).queryByRole('button', { name: 'End agent' })).toBeNull();
  });
});
