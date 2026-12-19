import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EndAgentResult } from '../../../../shared/factory-launch';
import { authFetch } from '../../api';
import { FactoryAskCards, type FactoryAskCardsProps } from '../asks/FactoryAskCards';
import type { FactoryAsk } from '../asks/types';
import { ask } from '../inbox/inboxFixtures';

vi.mock('../../api', () => ({ authFetch: vi.fn(), BASE: 'http://localhost/api/v1' }));
const launch = vi.hoisted(() => ({
  endAgent: vi.fn<(sessionId: string, askIds: readonly string[] | null) => Promise<EndAgentResult>>(async () => ({ ok: true })),
}));
vi.mock('../../../platform/host', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../platform/host')>(),
  factoryLaunch: { endAgent: launch.endAgent },
}));

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const close: FactoryAsk = ask('close-1', {
  kind: 'session_close', session_id: 's1', agent_name: 'Build', work_item_id: '00000001-0000-4000-8000-000000000001', summary: 'End Build?',
  answerable_in: ['inbox'],
});
const quietCheck = {
  session_id: 's1', name: 'Build', open_asks: [], running_turn: true, background_tasks: 0, recurring_crons: 0, pending_wakeups: 0,
};
let checkAnswer: () => Response;
let keepStatus = 204;
let keepGate: Promise<void> | null = null;

beforeEach(() => {
  keepStatus = 204;
  keepGate = null;
  checkAnswer = () => json(quietCheck);
  vi.mocked(authFetch).mockImplementation(async (url: RequestInfo | URL) => {
    const path = String(url);
    if (path.endsWith('/factory/sessions/s1/close-check')) return checkAnswer();
    if (path.endsWith('/factory/sessions/s1/close-request/keep')) {
      if (keepGate) await keepGate;
      return keepStatus === 204 ? new Response(null, { status: 204 }) : json({ detail: 'close_request_not_found' }, keepStatus);
    }
    return json({ detail: 'not_found' }, 404);
  });
});
afterEach(() => { vi.resetAllMocks(); });

function cards(asks: FactoryAsk[], props: Partial<FactoryAskCardsProps> = {}) {
  return <FactoryAskCards asks={asks} workItemTitle={() => 'Fix the flaky login test'} onAnswer={vi.fn()}
    onOpenTerminal={vi.fn()} announce {...props} />;
}

async function card(asks: FactoryAsk[] = [close], props: Partial<FactoryAskCardsProps> = {}, region = 'Build · End agent') {
  const view = render(cards(asks, props));
  const tray = within(await screen.findByRole('region', { name: region }));
  await waitFor(() => expect(tray.getByRole('button', { name: 'End agent' })).toBeEnabled());
  return { view, tray };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

const keepCalls = () => vi.mocked(authFetch).mock.calls.filter(([url]) => String(url).endsWith('/close-request/keep'));

describe("the Inbox card for an agent's request to end", () => {
  it.each(['cards', 'rows'] as const)('says once that an answer from outside the window was refused, in %s', async (layout) => {
    render(cards([{ ...close, refused_at: '2026-12-04T11:59:00Z' }], { layout }));
    expect(await screen.findAllByRole('note')).toHaveLength(1);
    expect(screen.getByRole('note')).toHaveTextContent('An answer came from outside this window. Cowork refused it.');
    if (layout === 'cards') return;
    /* The row's Details shows the line in place of the row's. */
    await userEvent.click(screen.getByRole('button', { name: /Details/ }));
    const details = within(await screen.findByRole('dialog'));
    expect(details.getByRole('note')).toHaveTextContent('Cowork refused it.');
    expect(document.querySelectorAll('[role="note"]')).toHaveLength(1);
  });

  it("shows End agent's confirm for that agent, with its close check", async () => {
    const { tray } = await card();
    expect(screen.getByText('Build · Fix the flaky login test')).toBeVisible();
    expect(tray.getByRole('heading', { name: 'End Build?' })).toBeVisible();
    expect(tray.getByText('It stops now, without writing a note. Its findings stay on this work item.')).toBeVisible();
    expect(tray.getByText('Build is mid-turn.')).toBeVisible();
  });

  it("names the agent by its kind from its row, and keeps its handle where it is mid-turn", async () => {
    const handle = { ...close, agent_name: 'build-12' };
    const { tray } = await card([handle], { agentRow: () => ({ name: 'build-12', flow_agent: 'build' }) });
    expect(tray.getByRole('heading', { name: 'End Build?' })).toBeVisible();
    expect(tray.getByText(
      'The work item keeps going. You can start a new Build from its page. To stop it and resume it later, use Stop instead.',
    )).toBeVisible();
    expect(tray.getByText('build-12 is mid-turn.')).toBeVisible();
  });

  it("leaves the work item out of a coordinator's request to end", async () => {
    const coordinator = { ...close, agent_name: 'coord-general', work_item_id: null };
    const { tray } = await card([coordinator], { agentRow: () => ({ name: 'coord-general', flow_agent: 'coordinator' }) },
      'Coordinator · End agent');
    expect(tray.getByRole('heading', { name: 'End Coordinator?' })).toBeVisible();
    expect(tray.getByText('It stops now, without writing a note.')).toBeVisible();
    expect(tray.getByText(
      'Its project’s work items keep going. You can start a new coordinator from the coordinator’s panel.',
    )).toBeVisible();
  });

  it("names the ask's agent_name when the caller holds no row for the agent", async () => {
    const { tray } = await card([{ ...close, agent_name: 'build-12' }], {}, 'build-12 · End agent');
    expect(tray.getByRole('heading', { name: 'End build-12?' })).toBeVisible();
  });

  it('announces the request through its live region once, like every other ask card', async () => {
    /* A copy of its own, since a standalone card remembers which ask it announced. */
    const fresh = { ...close };
    const { view } = await card([fresh]);
    expect(screen.getByRole('status')).toHaveTextContent('Build needs you');
    view.rerender(cards([]));
    view.rerender(cards([fresh]));
    await waitFor(() => expect(screen.getByRole('button', { name: 'End agent' })).toBeEnabled());
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    view.unmount();
    await card([{ ...close }], { announce: false });
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('Cancel tells the agent to keep running and never ends it', async () => {
    const { tray } = await card();
    await userEvent.click(tray.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(keepCalls()).toHaveLength(1));
    expect(keepCalls()[0][0]).toBe('http://localhost/api/v1/factory/sessions/s1/close-request/keep');
    expect(keepCalls()[0][1]).toMatchObject({ method: 'POST' });
    expect(launch.endAgent).not.toHaveBeenCalled();
    expect(tray.queryByRole('alert')).toBeNull();
  });

  it('says it is keeping the agent running while Cancel answers, then holds both buttons off as answered', async () => {
    const gate = deferred<void>();
    keepGate = gate.promise;
    const { tray } = await card();
    await userEvent.click(tray.getByRole('button', { name: 'Cancel' }));
    expect(await tray.findByRole('button', { name: 'Keeping it running…' })).toBeDisabled();
    expect(tray.getByRole('button', { name: 'End agent' })).toBeDisabled();
    gate.resolve();
    expect(await screen.findByText(/· Answered$/)).toBeVisible();
    expect(tray.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(tray.getByRole('button', { name: 'End agent' })).toBeDisabled();
    await userEvent.click(tray.getByRole('button', { name: 'Cancel' }));
    expect(keepCalls()).toHaveLength(1);
    expect(launch.endAgent).not.toHaveBeenCalled();
  });

  it("says so when the keep doesn't land", async () => {
    keepStatus = 404;
    const { tray } = await card();
    await userEvent.click(tray.getByRole('button', { name: 'Cancel' }));
    expect(await tray.findByRole('alert')).toHaveTextContent('Couldn’t tell Build to keep going. Try again.');
    expect(tray.getByRole('button', { name: 'Cancel' })).toBeEnabled();
  });

  it('says it is ending while End agent answers, then holds both buttons off, so a Cancel in that gap sends nothing', async () => {
    const sent = deferred<EndAgentResult>();
    launch.endAgent.mockReturnValueOnce(sent.promise);
    const { tray } = await card();
    await userEvent.click(tray.getByRole('button', { name: 'End agent' }));
    expect(tray.getByRole('button', { name: 'Ending…' })).toBeDisabled();
    expect(tray.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    sent.resolve({ ok: true });
    expect(await screen.findByText(/· Answered$/)).toBeVisible();
    expect(tray.getByRole('button', { name: 'End agent' })).toBeDisabled();
    expect(tray.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    await userEvent.click(tray.getByRole('button', { name: 'Cancel' }));
    expect(keepCalls()).toHaveLength(0);
    expect(launch.endAgent).toHaveBeenCalledExactlyOnceWith('s1', []);
  });

  it('End agent ends that agent with the asks its check named, and shows why when it fails', async () => {
    checkAnswer = () => json({ ...quietCheck, open_asks: [{ ask_id: 'a1', kind: 'permission', summary: 'Push?' }] });
    launch.endAgent.mockResolvedValueOnce({ ok: false, reason: 'failed' });
    const { tray } = await card();
    await userEvent.click(tray.getByRole('button', { name: 'End agent' }));
    expect(await tray.findByRole('alert')).toHaveTextContent('Couldn’t end Build. Try again.');
    await userEvent.click(tray.getByRole('button', { name: 'End agent' }));
    expect(launch.endAgent.mock.calls).toEqual([['s1', ['a1']], ['s1', ['a1']]]);
    expect(keepCalls()).toHaveLength(0);
  });

  it('turns End agent off once the sidecar holds no such agent', async () => {
    launch.endAgent.mockResolvedValueOnce({ ok: false, reason: 'not_found' });
    const { tray } = await card();
    await userEvent.click(tray.getByRole('button', { name: 'End agent' }));
    expect(await tray.findByRole('alert')).toHaveTextContent('Cowork couldn’t find Build. It may have ended already.');
    expect(tray.getByRole('button', { name: 'End agent' })).toBeDisabled();
  });

  it('reads the check again when its asks changed since the card opened, and ends only on a second click', async () => {
    const { tray } = await card();
    launch.endAgent.mockResolvedValueOnce({ ok: false, reason: 'close_check_changed' });
    checkAnswer = () => json({ ...quietCheck, open_asks: [{ ask_id: 'a2', kind: 'reaches_people', summary: 'Email the team?' }] });
    await userEvent.click(tray.getByRole('button', { name: 'End agent' }));
    expect(await tray.findByText('This changed since you opened it.')).toBeVisible();
    expect(await tray.findByText('Email the team?')).toBeVisible();
    await waitFor(() => expect(tray.getByRole('button', { name: 'End agent' })).toBeEnabled());
    await userEvent.click(tray.getByRole('button', { name: 'End agent' }));
    expect(launch.endAgent.mock.calls).toEqual([['s1', []], ['s1', ['a2']]]);
  });

  it('offers Retry when its check fails, says any open ask closes meanwhile, and ends with no ask ids', async () => {
    checkAnswer = () => json({ detail: 'boom' }, 500);
    render(cards([close]));
    const tray = within(await screen.findByRole('region', { name: 'Build · End agent' }));
    expect(await tray.findByText('Couldn’t check what’s still open on Build.')).toBeVisible();
    expect(tray.getByText(
      'It stops now, without writing a note, and any open ask closes. Its findings stay on this work item.',
    )).toBeVisible();
    await userEvent.click(tray.getByRole('button', { name: 'End agent' }));
    expect(launch.endAgent).toHaveBeenCalledExactlyOnceWith('s1', null);
  });

  it('reads its check again from Retry', async () => {
    checkAnswer = () => json({ detail: 'boom' }, 500);
    render(cards([close]));
    const tray = within(await screen.findByRole('region', { name: 'Build · End agent' }));
    await tray.findByText('Couldn’t check what’s still open on Build.');
    checkAnswer = () => json(quietCheck);
    await userEvent.click(tray.getByRole('button', { name: 'Retry' }));
    expect(await tray.findByText('Build is mid-turn.')).toBeVisible();
    expect(tray.queryByText(/Couldn’t check/)).toBeNull();
  });

  it('ends its line with "Waits on you" in an Auto work item, on the card and the row, and shows no tag in Manual', async () => {
    const { tray, view } = await card([close], { workItemMode: () => 'auto' });
    expect(tray.getByText('Waits on you')).toBeVisible();
    expect(screen.getByText('Build · Fix the flaky login test').closest('.factory-ask__line-row--tagged')).not.toBeNull();
    view.unmount();
    render(cards([close], { workItemMode: () => 'auto', layout: 'rows' }));
    expect(await screen.findByText('Waits on you')).toBeVisible();
    expect(screen.queryByText('Auto answers this')).toBeNull();
    vi.mocked(authFetch).mockClear();
  });

  it('shows no Auto tag on the card in a Manual work item', async () => {
    await card([close], { workItemMode: () => 'manual' });
    expect(screen.queryByText('Waits on you')).toBeNull();
    expect(screen.queryByText('Auto answers this')).toBeNull();
  });

  it('shows only its state once answered', async () => {
    render(<FactoryAskCards asks={[{ ...close, state: 'withdrawn' }]} onAnswer={vi.fn()} onOpenTerminal={vi.fn()} />);
    expect(screen.getByText(/· Withdrawn$/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'End agent' })).toBeNull();
    expect(authFetch).not.toHaveBeenCalled();
  });

  it("folds a repeated agent's asks onto its request to end over a rule card", async () => {
    const rule = ask('rule-1', {
      kind: 'rule_proposal', session_id: 's1', work_item_id: '00000001-0000-4000-8000-000000000001', summary: 'Always run tests?',
      opened_at: '2026-12-04T11:50:00Z', repeatedly_asking: true,
    });
    await card([rule, { ...close, repeatedly_asking: true }]);
    expect(screen.getAllByRole('article')).toHaveLength(1);
    expect(screen.queryByText('Always run tests?')).toBeNull();
  });
});
