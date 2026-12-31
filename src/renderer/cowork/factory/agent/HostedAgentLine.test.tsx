import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostedAgentInfo } from '../../../../shared/factory-launch';

const host = vi.hoisted(() => ({ restartForPicks: vi.fn() }));
vi.mock('../../../platform/host', async importActual => ({
  ...await importActual<typeof import('../../../platform/host')>(), factoryLaunch: { restartForPicks: host.restartForPicks },
}));
vi.mock('../../api', async importActual => ({ ...await importActual<typeof import('../../api')>(), authFetch: vi.fn() }));

import { authFetch } from '../../api';
import { agent } from '../inbox/inboxFixtures';
import type { InboxAgent } from '../inbox/inboxModel';
import { HostedAgentLine } from './HostedAgentTerminal';
import { PicksNote } from './PicksNote';
import { useRunningPicks } from './useRunningPicks';

const SESSION = '3b2f6a9e-1c44-4d5e-9e8a-6f0b2a1c7d55';
const HOSTED: HostedAgentInfo = {
  sessionId: SESSION, launchSeq: 41, name: 'build-12', flowAgent: 'build', workItemId: null, cliVersion: '2.1.355',
  model: 'claude-opus-5-5', effort: 'high', ultracode: false, permissionMode: 'default', cwd: '/work', commit: null, running: true, exitCode: null,
};
const OPUS_HIGH = { model: 'claude-opus-5-5', effort: 'high', ultracode: false };
const RESUMABLE: HostedAgentInfo = { ...HOSTED, running: false, resumable: true, exitCode: 137 };
const SONNET_HIGH = { ...OPUS_HIGH, model: 'claude-sonnet-5-5' };
const row = (fields: Partial<InboxAgent> = {}) => agent(SESSION, null, { pick: OPUS_HIGH, launch_seq: 41, ...fields });
const models = [{ id: 'claude-opus-5-5', name: 'Claude Opus 5.5' }, { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' }];
type LineProps = Partial<Omit<Parameters<typeof HostedAgentLine>[0], 'picks'>>;
/* The line with the note under it, over one shared pick, as a page draws them. */
function Line(props: LineProps) {
  const shown = { agent: HOSTED, agentName: 'Build', flowAgent: 'build', row: row(), models, ...props };
  const picks = useRunningPicks({ sessionId: SESSION, harness: 'claude_code', row: shown.row, hosted: shown.agent });
  return <><HostedAgentLine {...shown} picks={picks} /><PicksNote agentName={shown.agentName} note={picks.note} /></>;
}
const line = (props: LineProps = {}) => <Line {...props} />;
const text = () => document.querySelector('.factory-agent__line')?.textContent;
const model = () => screen.getByRole('button', { name: /^Build’s model/ });
const effort = () => screen.getByRole('button', { name: /^Build’s effort/ });
const isOff = (control: HTMLElement) => control.getAttribute('aria-disabled') === 'true';
const restart = () => screen.getByRole('button', { name: 'Restart now' });
const settle = () => act(() => new Promise<void>(resolve => { setTimeout(resolve, 0); }));
const bodies = () => vi.mocked(authFetch).mock.calls.map(([, init]) => JSON.parse(String(init!.body)));

beforeEach(() => {
  vi.mocked(authFetch).mockReset();
  vi.mocked(authFetch).mockImplementation(async (_url, init) => new Response(String(init!.body), { status: 200 }));
  host.restartForPicks.mockReset();
  host.restartForPicks.mockResolvedValue({ kind: 'restarted' });
});

describe("a running Claude Code agent's info line", () => {
  it('names the Claude path as text, and the model and effort as controls, then the version, the mode and the folder', () => {
    const view = render(line({ row: row({ pick: { ...OPUS_HIGH, launch_mode: 'mindshub' } }) }));
    expect(text()).toContain('Claude · MindsHubOpus 5.5High');
    view.rerender(line({ row: row({ pick: { ...OPUS_HIGH, launch_mode: 'own_login' } }) }));
    expect(text()).toContain('Claude · your sign-inOpus 5.5HighClaude Code 2.1.355 · default mode · /work');
    expect(screen.getByTitle(/^Claude · your sign-in Build runs on Claude Code until its stage ends$/)).toBeVisible();
    expect(model()).toHaveAccessibleName('Build’s model: Opus 5.5');
    expect(effort()).toHaveAccessibleName('Build’s effort: High');
    expect(screen.queryByRole('button', { name: /Claude Code/ })).toBeNull();
  });

  it('names the mode the agent is in now over the one it started in', () => {
    render(line({ agent: { ...HOSTED, currentMode: 'auto' } }));
    expect(text()).toContain(' · auto mode · /work');
    expect(text()).not.toContain('default mode');
  });

  it('names what the process last ran on where the line is text, not a pick that still waits', () => {
    const typed = { model: 'claude-haiku-5-5', effort: 'low', ultracode: true };
    const ended = { ...HOSTED, running: false, exitCode: 0 };
    const view = render(line({ agent: ended, row: row({ pick: typed }) }));
    expect(text()).toContain('Claude Code 2.1.355 · Haiku 5.5 · low · ultracode · default mode · /work');
    view.rerender(line({ agent: ended, row: row({ pick: SONNET_HIGH, runs_on: typed }) }));
    expect(text()).toContain('Haiku 5.5 · low · ultracode');
    view.rerender(line({ agent: ended, row: row({ pick: { model: null, effort: null } as never }) }));
    expect(text()).toContain('Opus 5.5 · high · default mode');
  });

  it("names the model the row says, as after /model in the Terminal", () => {
    render(line({ row: row({ pick: SONNET_HIGH }) }));
    expect(model()).toHaveAccessibleName('Build’s model: Sonnet 5.5');
  });

  it.each([
    ['an agent that ended for good', { agent: { ...HOSTED, running: false, exitCode: 0 } }],
    ['an agent whose row says it ended', { agent: RESUMABLE, row: row({ group: 'ended' }) }],
    ['a stopped coordinator', { agent: RESUMABLE, flowAgent: 'coordinator', row: row({ flow_agent: 'coordinator' }) }],
    ['an agent whose row has not loaded', { row: null }],
  ])('stays text for %s', (_what, props) => {
    render(line(props));
    expect(screen.queryByRole('button', { name: /model|effort/ })).toBeNull();
    expect(text()).toContain('Claude Code 2.1.355 · Opus 5.5 · high · default mode · /work');
  });

  it.each([
    ['a running coordinator', { agentName: 'Coordinator', flowAgent: 'coordinator', row: row({ flow_agent: 'coordinator' }) }, 'Coordinator', 'Coordinator keeps its model and effort while it runs.'],
    ['an agent that restarts on its picks', { agent: { ...RESUMABLE, picksRestart: true as const } }, 'Build', 'Restarting Build on your new picks.'],
    ['an agent that restarts for its plan', { agent: { ...HOSTED, planRestart: { effort: 'high' as const, ultracode: false } } }, 'Build', 'Restarting Build on effort high with Ultracode off.'],
  ])('shows the picks off for %s, opens no menu, and says why under the Terminal', async (_what, props, name, note) => {
    render(line(props));
    for (const kind of ['model', 'effort']) {
      const control = screen.getByRole('button', { name: new RegExp(`^${name}’s ${kind}`) });
      expect(isOff(control)).toBe(true);
      await userEvent.click(control);
      control.focus();
      await userEvent.keyboard('{Enter}');
      expect(control).toHaveFocus();
    }
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent(note);
    expect(authFetch).not.toHaveBeenCalled();
  });

  it('takes a pick for the next resume of a stopped agent, with no Restart now, also with no tab in this run', async () => {
    for (const agentTab of [RESUMABLE, null]) {
      const view = render(line({ agent: agentTab, branch: 'fix/flaky-login', row: row({ group: 'stopped', state: 'stopped' }) }));
      await userEvent.click(effort());
      expect(within(screen.getByRole('dialog', { name: 'Build’s effort' })).getByText('Build takes this at its next resume.')).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Restart now' })).toBeNull();
      await userEvent.click(screen.getByRole('button', { name: 'Low' }));
      await settle();
      expect(bodies().at(-1)).toEqual({ ...OPUS_HIGH, effort: 'low' });
      expect(effort()).toHaveAccessibleName('Build’s effort: Low');
      expect(screen.getByRole('status')).toHaveTextContent('Build takes this at its next resume.');
      /* Only the tab knows the version, the mode and the folder. */
      expect(text()).toContain(agentTab ? 'LowClaude Code 2.1.355 · default mode · /work (fix/flaky-login)' : 'Lowfix/flaky-login');
      view.unmount();
    }
    expect(host.restartForPicks).not.toHaveBeenCalled();
  });

  it('closes an open menu when a restart begins, and leaves it closed once the agent is back', async () => {
    const view = render(line({ row: row({ runs_on: SONNET_HIGH }) }));
    await userEvent.click(model());
    view.rerender(line({ agent: { ...HOSTED, picksRestart: true }, row: row({ runs_on: SONNET_HIGH }) }));
    expect(screen.queryByRole('dialog')).toBeNull();
    view.rerender(line({ agent: { ...HOSTED, launchSeq: 42 } }));
    expect(isOff(model())).toBe(false);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says before a model pick that the next turn reads the conversation again, and saves the pick at once', async () => {
    const view = render(line());
    await userEvent.click(model());
    const menu = screen.getByRole('dialog', { name: 'Build’s model' });
    expect(within(menu).getByText('On another model, Build’s next turn reads the whole conversation again.')).toBeVisible();
    expect(within(menu).getByText('Applies from Build’s next turn.')).toBeVisible();
    expect(within(menu).getAllByRole('radio').map(item => [item.textContent, item.getAttribute('aria-checked')])).toEqual([
      ['Opus 5.5', 'true'], ['Fable', 'false'], ['Opus', 'false'], ['Sonnet', 'false'], ['Haiku', 'false'],
    ]);
    expect(restart()).toBeDisabled();
    await userEvent.click(within(menu).getByRole('radio', { name: 'Sonnet' }));
    await settle();
    expect(bodies()).toEqual([{ ...SONNET_HIGH, model: 'sonnet' }]);
    expect(model()).toHaveAccessibleName('Build’s model: Sonnet');
    view.rerender(line({ agent: { ...HOSTED, launchSeq: 42, model: 'sonnet' },
      row: row({ launch_seq: 42, pick: { ...SONNET_HIGH, model: 'claude-sonnet-5-6' } }) }));
    expect(model()).toHaveAccessibleName('Build’s model: Sonnet 5.6');
    /* Nothing restarted on its own from here: the window's asker does that. */
    expect(host.restartForPicks).not.toHaveBeenCalled();
  });

  it('shows the reported version when a newly chosen family resolves to the original pin', async () => {
    const view = render(line());
    await userEvent.click(model());
    await userEvent.click(screen.getByRole('radio', { name: 'Opus' }));
    await settle();
    expect(model()).toHaveAccessibleName('Build’s model: Opus');
    view.rerender(line({ agent: { ...HOSTED, launchSeq: 42, model: 'opus' }, row: row({ launch_seq: 42 }) }));
    expect(model()).toHaveAccessibleName('Build’s model: Opus 5.5');
  });

  it('offers only served versions on a running MindsHub agent even with an older pin', async () => {
    const agentRow = row({ pick: { ...OPUS_HIGH, launch_mode: 'mindshub', model: 'claude-opus-5-4' } });
    const view = render(line({ row: agentRow, models: [] }));
    expect(model()).toHaveAccessibleName('Build’s model: Opus 5.4');
    expect(isOff(model())).toBe(true);
    await userEvent.click(model());
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(isOff(effort())).toBe(false);
    view.rerender(line({ row: agentRow }));
    expect(isOff(model())).toBe(false);
    expect(model()).toHaveAccessibleName('Build’s model: Opus 5.4');
    await userEvent.click(model());
    expect(screen.getAllByRole('radio').map(item => item.textContent)).toEqual(['Opus 5.5', 'Sonnet 5.5']);
    await userEvent.click(screen.getByRole('radio', { name: 'Sonnet 5.5' }));
    await settle();
    expect(bodies()).toEqual([SONNET_HIGH]);
  });

  it('restarts now on Low with Ultracode, naming the launch it shows', async () => {
    render(line());
    await userEvent.click(effort());
    expect(within(screen.getByRole('group', { name: 'Effort' })).getAllByRole('button').map(item => item.textContent))
      .toEqual(['Default', 'Low', 'Medium', 'High', 'Xhigh', 'Max']);
    await userEvent.click(screen.getByRole('button', { name: 'Low' }));
    await settle();
    await userEvent.click(screen.getByRole('switch', { name: 'Ultracode' }));
    await settle();
    expect(bodies().at(-1)).toEqual({ ...OPUS_HIGH, effort: 'low', ultracode: true });
    expect(effort()).toHaveAccessibleName('Build’s effort: Low · Ultracode');
    await userEvent.click(restart());
    expect(host.restartForPicks).toHaveBeenCalledExactlyOnceWith({ sessionId: SESSION, launchSeq: 41, now: true });
  });

  it('turns Ultracode off with Default effort, which it cannot ride on, and asks for an effort before it turns on', async () => {
    const view = render(line({ row: row({ pick: { ...OPUS_HIGH, ultracode: true } }) }));
    await userEvent.click(effort());
    await userEvent.click(screen.getByRole('button', { name: 'Default' }));
    await settle();
    expect(bodies()).toEqual([{ model: 'claude-opus-5-5', effort: null, ultracode: false }]);
    view.unmount();
    render(line({ row: row({ pick: { ...OPUS_HIGH, effort: null } }) }));
    await userEvent.click(effort());
    await userEvent.click(screen.getByRole('switch', { name: 'Ultracode' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Pick an effort to use Ultracode.');
    expect(authFetch).toHaveBeenCalledOnce();
  });

  it('puts the pick back and says why when a save fails, and says when a restart fails', async () => {
    vi.mocked(authFetch).mockResolvedValueOnce(new Response('{}', { status: 500 }));
    render(line({ row: row({ runs_on: SONNET_HIGH }) }));
    await userEvent.click(model());
    await userEvent.click(screen.getByRole('radio', { name: 'Sonnet' }));
    await settle();
    expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t save Build’s picks. Try again.');
    expect(model()).toHaveAccessibleName('Build’s model: Opus 5.5');
    host.restartForPicks.mockResolvedValueOnce({ kind: 'not_restarted', reason: 'not_found', ended: false });
    await userEvent.click(restart());
    await settle();
    /* The restart closed the menu, so the note says it, and the menu does once it opens again. */
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('Couldn’t restart Build. Try again.');
    await userEvent.click(model());
    expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t restart Build. Try again.');
  });

  it('drops a failure once the agent starts again', async () => {
    vi.mocked(authFetch).mockResolvedValueOnce(new Response('{}', { status: 500 }));
    const view = render(line());
    await userEvent.click(effort());
    await userEvent.click(screen.getByRole('button', { name: 'Low' }));
    await settle();
    expect(screen.getByRole('status')).toHaveTextContent('Couldn’t save Build’s picks. Try again.');
    expect(screen.getByRole('status')).toHaveClass('is-failed');
    view.rerender(line({ agent: { ...HOSTED, launchSeq: 42 } }));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('shows the new pick, off, while its save runs, keeps the focus, and takes no second pick meanwhile', async () => {
    let answerSave!: (response: Response) => void;
    vi.mocked(authFetch).mockImplementation(() => new Promise(resolve => { answerSave = resolve; }));
    render(line());
    await userEvent.click(effort());
    await userEvent.click(screen.getByRole('button', { name: 'Low' }));
    expect(effort()).toHaveAccessibleName('Build’s effort: Low');
    expect([isOff(model()), isOff(effort())]).toEqual([true, true]);
    /* The menu stays open with the focus on the pick, and the note claims no restart yet. */
    expect(screen.getByRole('button', { name: 'Low' })).toHaveFocus();
    expect(screen.queryByRole('status')).toBeNull();
    act(() => { screen.getByRole('button', { name: 'Max' }).click(); });
    expect(authFetch).toHaveBeenCalledOnce();
    await act(async () => { answerSave(new Response(JSON.stringify({ ...OPUS_HIGH, effort: 'low' }), { status: 200 })); });
    await settle();
    expect(effort()).toHaveAccessibleName('Build’s effort: Low');
    expect([isOff(model()), isOff(effort())]).toEqual([false, false]);
    expect(screen.getByRole('status')).toHaveTextContent('Build restarts on Opus 5.5 · Low when this turn ends.');
  });

  it('opens no menu while a save from the other one runs', async () => {
    vi.mocked(authFetch).mockImplementation(() => new Promise(() => {}));
    render(line());
    await userEvent.click(effort());
    await userEvent.click(screen.getByRole('button', { name: 'Low' }));
    await userEvent.keyboard('{Escape}');
    await userEvent.click(model());
    expect(screen.queryByRole('dialog')).toBeNull();
    await userEvent.click(effort());
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('offers no Ultracode on a model that takes no Xhigh', async () => {
    render(line({ row: row({ pick: { model: 'haiku', effort: null, ultracode: false } }) }));
    await userEvent.click(effort());
    expect(screen.getByRole('switch', { name: 'Ultracode' })).toHaveAttribute('aria-disabled', 'true');
  });

  /* The agent resumed on the pick, then stopped again. */
  it('says a stopped agent takes a pick only for the resume after the save', async () => {
    const view = render(line({ agent: RESUMABLE }));
    await userEvent.click(effort());
    await userEvent.click(screen.getByRole('button', { name: 'Low' }));
    await settle();
    expect(screen.getByRole('status')).toHaveTextContent('Build takes this at its next resume.');
    view.rerender(line({ agent: { ...RESUMABLE, launchSeq: 42 }, row: row({ pick: { ...OPUS_HIGH, effort: 'low' } }) }));
    expect(effort()).toHaveAccessibleName('Build’s effort: Low');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('restarts after a save on its way, and never when that save is refused', async () => {
    let answerSave!: (response: Response) => void;
    vi.mocked(authFetch).mockImplementation(() => new Promise(resolve => { answerSave = resolve; }));
    render(line());
    for (const [status, restarts] of [[500, 0], [200, 1]] as const) {
      await userEvent.click(effort());
      await userEvent.click(screen.getByRole('button', { name: 'Low' }));
      await userEvent.click(restart());
      expect(host.restartForPicks).not.toHaveBeenCalled();
      await act(async () => { answerSave(new Response(JSON.stringify({ ...OPUS_HIGH, effort: 'low' }), { status })); });
      await settle();
      expect(host.restartForPicks).toHaveBeenCalledTimes(restarts);
      if (!restarts) expect(screen.getByRole('status')).toHaveTextContent('Couldn’t save Build’s picks. Try again.');
    }
  });

  it('says what the agent restarts on and when, until its process runs on the pick', () => {
    const waiting = (fields: Partial<InboxAgent>, hosted: HostedAgentInfo = HOSTED) => line({ agent: hosted, row: row({ pick: SONNET_HIGH, runs_on: OPUS_HIGH, ...fields }) });
    const view = render(waiting({ state: 'working' }));
    expect(screen.getByRole('status')).toHaveTextContent('Build restarts on Sonnet 5.5 · High when this turn ends.');
    for (const state of ['idle', 'needs_you'] as const) {
      view.rerender(waiting({ state }));
      expect(screen.getByRole('status')).toHaveTextContent('Build restarts on Sonnet 5.5 · High once it has no open question, background task or scheduled wakeup, and no unsent text in its Terminal.');
    }
    for (const none of [waiting({ runs_on: null }), waiting({}, RESUMABLE), waiting({ group: 'ended' })]) {
      view.rerender(none);
      expect(screen.queryByRole('status')).toBeNull();
    }
  });
});
