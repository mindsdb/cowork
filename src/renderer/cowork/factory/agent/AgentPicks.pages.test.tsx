/* The one control for a running agent's model, effort and Ultracode, on both
   pages that show it, over the real info line, Chat composer and note. Each
   page keeps the agent's row as it was, so a place that kept its own copy of
   the pick would go on showing the old one. */
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostedAgentInfo } from '../../../../shared/factory-launch';

const host = vi.hoisted(() => ({ restartForPicks: vi.fn() }));
vi.mock('../../../platform/host', async importActual => ({
  ...await importActual<typeof import('../../../platform/host')>(),
  factoryChatDrafts: { read: async () => ({ kind: 'text', text: '' }), write: async () => true },
  factoryLaunch: { restartForPicks: host.restartForPicks, supportsHostedClaude: () => true, setVisible: async () => {} },
}));
vi.mock('../../api', async importActual => ({ ...await importActual<typeof import('../../api')>(), authFetch: vi.fn() }));
vi.mock('./useHostedAgent', () => ({ useHostedAgent: vi.fn(), showSession: () => () => {} }));
vi.mock('./useSessionEvents', () => ({
  useSessionEvents: () => ({ events: [], loaded: true, error: false, unavailable: false, syncedAt: null, retry: () => {} }),
}));
vi.mock('./AgentTerminal', () => ({ AgentTerminal: () => <div data-testid="terminal" /> }));
/* The Chat reads the sidecar, so it stands in as its footer, the real composer. */
vi.mock('./HostedAgentChat', () => ({ HostedAgentChat: ({ footer }: { footer?: ReactNode }) => <div data-testid="chat">{footer}</div> }));
vi.mock('../followFactoryEvents', () => ({ followFactoryEvents: () => () => {} }));
vi.mock('../queue/sendRecords', () => ({ listSendRecords: async () => [] }));
vi.mock('../start/WorktreeCheck', () => ({ useWorktreeAuthority: () => ({ call: undefined, refresh: () => {} }), ReclaimWorktree: () => null }));

import { authFetch } from '../../api';
import { agent, snapshot, workItem } from '../inbox/inboxFixtures';
import type { InboxAgent } from '../inbox/inboxModel';
import { WorkItemSession } from '../inbox/WorkItemSession';
import { createSendQueueStore, SendQueueStoreProvider } from '../queue/sendQueueStore';
import { FactoryAgentTab } from './FactoryAgentTab';
import { useHostedAgent } from './useHostedAgent';

const SESSION = '3b2f6a9e-1c44-4d5e-9e8a-6f0b2a1c7d55';
const OPUS_HIGH = { model: 'claude-opus-5-5', effort: 'high', ultracode: false, launch_mode: 'own_login' as const };
const item = workItem(12, { branch: 'fix/flaky-login', session_ids: [SESSION] });
const HOSTED: HostedAgentInfo = {
  sessionId: SESSION, launchSeq: 41, name: 'Build', flowAgent: 'build', workItemId: item.id, harness: 'claude_code', cliVersion: '2.1.355',
  model: 'claude-opus-5-5', effort: 'high', ultracode: false, permissionMode: null, cwd: '/work', commit: null, running: true, exitCode: null,
};
const RESUMABLE: HostedAgentInfo = { ...HOSTED, running: false, resumable: true, exitCode: 137 };
const row = (fields: Partial<InboxAgent> = {}) => agent(SESSION, item.id, { name: 'Build', pick: OPUS_HIGH, launch_seq: 41, ...fields });
const stopped = { group: 'stopped', state: 'stopped' } as const;
const models = [{ id: 'claude-opus-5-5', name: 'Claude Opus 5.5' }, { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' }];
const queue = createSendQueueStore({
  type: async () => ({ kind: 'taken' }), act: async () => ({ kind: 'taken' }), snapshot: async () => ({ queues: [], returned: [] }), onChanged: () => () => {},
} as never);

type View = 'chat' | 'terminal';
interface Shown { agent: InboxAgent; hosted: HostedAgentInfo | null }
const shownAs = (hosted: HostedAgentInfo | null, more: { registry?: 'loading'; starting?: true } = {}) => {
  vi.mocked(useHostedAgent).mockReturnValue({ hosted, registry: 'loaded', starting: false, restarted: false, hasOutput: true, retry: () => {}, readAgain: () => {}, ...more } as never);
};
/* Before desktop main says whether it holds the agent's tab, and while it opens one. */
const NO_LINE_YET = [['while the tabs load', { registry: 'loading' }], ['while the agent starts', { starting: true }]] as const;
const settle = () => act(() => new Promise<void>(resolve => { setTimeout(resolve, 0); }));

/* Each page, with the switch between its Chat and its Terminal. */
const agentPage = {
  async open({ agent: shown, hosted }: Shown, more: Parameters<typeof shownAs>[1] = {}) {
    shownAs(hosted, more);
    const load = { loading: false, failed: false, stale: false, snapshot: snapshot({ work_items: [item], sessions: [shown] }), retry: () => {} };
    render(<SendQueueStoreProvider value={queue}>
      <FactoryAgentTab sessionId={SESSION} active inbox={{ load, latest: null, asks: [], answer: async () => ({}) } as never}
        onBack={() => {}} onOutcome={() => {}} models={models} />
    </SendQueueStoreProvider>);
    await settle();
  },
  async show(view: View) { await userEvent.click(screen.getByRole('tab', { name: view === 'chat' ? 'Chat' : 'Terminal' })); },
};
const chat = () => screen.getByTestId('chat');
const line = () => document.querySelector<HTMLElement>('.factory-agent__line')!;
const place = (view: View) => (view === 'chat' ? chat() : line());
const control = (view: View, kind: 'model' | 'effort') => within(place(view)).getByRole('button', { name: new RegExp(`^(Build|Coordinator)’s ${kind}`) });
const triggers = (view: View) => [
  place(view).querySelector('.factory-agent-picks__harness')?.textContent, control(view, 'model').textContent, control(view, 'effort').textContent,
];
const isOff = (view: View) => (['model', 'effort'] as const).map(kind => control(view, kind).getAttribute('aria-disabled') === 'true');
const note = () => [...document.querySelectorAll('.factory-agent-picks__note')].filter(found => !found.closest('[hidden]')).map(found => found.textContent);
const bodies = () => vi.mocked(authFetch).mock.calls.filter(([, init]) => init?.method === 'PUT').map(([, init]) => JSON.parse(String(init!.body)));
/* The open menu, as its title, its choices, its lines and its foot. */
const menu = () => screen.getByRole('dialog').textContent;
async function pick(view: View, kind: 'model' | 'effort', name: string) {
  await userEvent.click(control(view, kind));
  await userEvent.click(screen.getByRole(kind === 'model' ? 'radio' : 'button', { name }));
  await settle();
}

beforeEach(() => {
  vi.mocked(authFetch).mockReset();
  vi.mocked(authFetch).mockImplementation(async (_url, init) => (init?.method === 'PUT'
    ? new Response(String(init.body), { status: 200 }) : new Response('{}', { status: 404 })));
  host.restartForPicks.mockReset();
  host.restartForPicks.mockResolvedValue({ kind: 'restarted' });
});

describe("an agent's page", () => {
  it('shows the same harness, model and effort, and the same two menus, on its Terminal’s line and in its Chat', async () => {
    await agentPage.open({ agent: row({ runs_on: { ...OPUS_HIGH, effort: 'low' } }), hosted: HOSTED });
    const seen: unknown[] = [];
    for (const view of ['terminal', 'chat'] as const) {
      await agentPage.show(view);
      const menus = [];
      for (const kind of ['model', 'effort'] as const) {
        await userEvent.click(control(view, kind));
        menus.push(menu());
        await userEvent.keyboard('{Escape}');
      }
      seen.push([triggers(view), menus, note()]);
    }
    expect(seen[0]).toEqual([
      ['Claude · your sign-in', 'Opus 5.5', 'High'],
      ['Build’s modelOpus 5.5FableOpusSonnetHaikuOn another model, Build’s next turn reads the whole conversation again.Applies from Build’s next turn.Restart now',
        'Build’s effortDefaultLowMediumHighXhighMaxUltracodeApplies from Build’s next turn.Restart now'],
      ['Build restarts on Opus 5.5 · High when this turn ends.'],
    ]);
    expect(seen[1]).toEqual(seen[0]);
  });

  it.each([['chat', 'terminal'], ['terminal', 'chat']] as const)('shows a pick made in its %s at once in its %s, and ends no turn for it', async (from, to) => {
    await agentPage.open({ agent: row(), hosted: HOSTED });
    await agentPage.show(from);
    await pick(from, 'model', 'Sonnet');
    const waits = ['Build restarts on Sonnet · High when this turn ends.'];
    expect(note()).toEqual(waits);
    await agentPage.show(to);
    expect(triggers(to)).toEqual(['Claude · your sign-in', 'Sonnet', 'High']);
    expect(note()).toEqual(waits);
    expect(host.restartForPicks).not.toHaveBeenCalled();
  });

  it.each(['chat', 'terminal'] as const)('restarts now from its %s, off in both places until the agent is back', async (view) => {
    let restarted!: (outcome: unknown) => void;
    host.restartForPicks.mockImplementation(() => new Promise(resolve => { restarted = resolve; }));
    await agentPage.open({ agent: row({ runs_on: { ...OPUS_HIGH, effort: 'low' } }), hosted: HOSTED });
    await agentPage.show(view);
    await userEvent.click(control(view, 'effort'));
    await userEvent.click(screen.getByRole('button', { name: 'Restart now' }));
    expect(host.restartForPicks).toHaveBeenCalledExactlyOnceWith({ sessionId: SESSION, launchSeq: 41, now: true });
    for (const shown of ['chat', 'terminal'] as const) {
      await agentPage.show(shown);
      expect(isOff(shown)).toEqual([true, true]);
      expect(note()).toEqual(['Restarting Build on your new picks.']);
    }
    await act(async () => { restarted({ kind: 'restarted' }); });
    expect(isOff('terminal')).toEqual([false, false]);
  });

  it.each([['chat', 'terminal'], ['terminal', 'chat']] as const)('puts a pick its %s could not save back in both places, with the same line', async (from, to) => {
    vi.mocked(authFetch).mockImplementation(async () => new Response('{}', { status: 500 }));
    await agentPage.open({ agent: row(), hosted: HOSTED });
    await agentPage.show(from);
    await pick(from, 'effort', 'Low');
    for (const view of [from, to]) {
      await agentPage.show(view);
      expect(triggers(view)).toEqual(['Claude · your sign-in', 'Opus 5.5', 'High']);
      expect(note()).toEqual(['Couldn’t save Build’s picks. Try again.']);
    }
  });

  it.each(['chat', 'terminal'] as const)('saves Default effort with Ultracode off from its %s, and then asks for an effort', async (view) => {
    const other = view === 'chat' ? 'terminal' : 'chat';
    await agentPage.open({ agent: row({ pick: { ...OPUS_HIGH, ultracode: true } }), hosted: HOSTED });
    await agentPage.show(view);
    await pick(view, 'effort', 'Default');
    expect(bodies()).toEqual([{ model: 'claude-opus-5-5', effort: null, ultracode: false }]);
    await userEvent.click(screen.getByRole('switch', { name: 'Ultracode' }));
    expect(bodies()).toHaveLength(1);
    await agentPage.show(other);
    expect(triggers(other).at(-1)).toBe('Default effort');
    expect(note()).toEqual(['Pick an effort to use Ultracode.']);
    await userEvent.click(control(other, 'effort'));
    expect(screen.getByRole('switch', { name: 'Ultracode' })).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('alert')).toHaveTextContent('Pick an effort to use Ultracode.');
  });

  it.each([['with its tab', RESUMABLE], ['with no tab in this run, as after a restart of Cowork', null]] as const)(
    'takes a pick for the next resume of a stopped agent from both places, %s', async (_which, hosted) => {
      await agentPage.open({ agent: row(stopped), hosted });
      for (const [view, level] of [['chat', 'Low'], ['terminal', 'Max']] as const) {
        await agentPage.show(view);
        await userEvent.click(control(view, 'effort'));
        expect(menu()).toMatch(/Build takes this at its next resume\.$/);
        await userEvent.click(screen.getByRole('button', { name: level }));
        await settle();
        expect(note()).toEqual(['Build takes this at its next resume.']);
      }
      expect(bodies().map(body => body.effort)).toEqual(['low', 'max']);
      await agentPage.show('chat');
      expect(triggers('chat')).toEqual(['Claude · your sign-in', 'Opus 5.5', 'Max']);
    });

  it('shows a running coordinator’s picks off in both places, with why', async () => {
    await agentPage.open({ agent: row({ name: 'Coordinator', flow_agent: 'coordinator' }), hosted: { ...HOSTED, name: 'Coordinator', flowAgent: 'coordinator' } });
    for (const view of ['terminal', 'chat'] as const) {
      await agentPage.show(view);
      expect(isOff(view)).toEqual([true, true]);
      expect(note()).toEqual(['Coordinator keeps its model and effort while it runs.']);
    }
  });

  it('gives an agent that ended for good no control on its line, and an off one in its Chat', async () => {
    await agentPage.open({ agent: row({ group: 'ended' }), hosted: { ...HOSTED, running: false, exitCode: 0 } });
    expect(isOff('chat')).toEqual([true, true]);
    await agentPage.show('terminal');
    expect(line().querySelector('.factory-agent-picks')).toBeNull();
    expect(line()).toHaveTextContent('Claude Code 2.1.355 · Opus 5.5 · high · /work');
    expect(note()).toEqual([]);
  });

  it.each(NO_LINE_YET)('draws no picks over its Terminal %s', async (_when, more) => {
    await agentPage.open({ agent: row(stopped), hosted: null }, more);
    await agentPage.show('terminal');
    expect(document.querySelector('.factory-agent-picks.is-line')).toBeNull();
  });

  it('draws the note under the Terminal', async () => {
    await agentPage.open({ agent: row({ runs_on: { ...OPUS_HIGH, effort: 'low' } }), hosted: HOSTED });
    await agentPage.show('terminal');
    const shown = document.querySelector('.factory-agent-tab__terminal-panel .factory-agent-picks__note')!;
    expect(screen.getByTestId('terminal').compareDocumentPosition(shown) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe("a work item's page", () => {
  function page(view: View, shown: InboxAgent) {
    return <SendQueueStoreProvider value={queue}>
      <WorkItemSession item={item} agent={shown} view={view} active models={models}
        load={{ loading: false, failed: false, snapshot: snapshot({ work_items: [item], sessions: [shown] }), retry: () => {} }} />
    </SendQueueStoreProvider>;
  }

  it('shows the control once, on the line, over its Chat and over its Terminal, with the note under each', async () => {
    shownAs(HOSTED);
    const shown = row();
    const view = render(page('chat', shown));
    await settle();
    expect(document.querySelectorAll('.factory-agent-picks')).toHaveLength(1);
    expect(within(chat()).queryByRole('button', { name: /model|effort/i })).toBeNull();
    expect(within(chat()).queryByRole('combobox')).toBeNull();
    await pick('terminal', 'effort', 'Low');
    const waits = ['Build restarts on Opus 5.5 · Low when this turn ends.'];
    expect(note()).toEqual(waits);
    expect(chat().querySelector('.factory-agent-picks__note')).toHaveTextContent(waits[0]);
    view.rerender(page('terminal', shown));
    expect(document.querySelectorAll('.factory-agent-picks')).toHaveLength(1);
    expect(triggers('terminal')).toEqual(['Claude · your sign-in', 'Opus 5.5', 'Low']);
    expect(note()).toEqual(waits);
    expect(document.querySelector('.factory-wi-session__foot')).toHaveTextContent(waits[0]);
  });

  it.each(['chat', 'terminal'] as const)('takes a pick from the line of a stopped agent with no tab in this run, over its %s', async (view) => {
    shownAs(null);
    render(page(view, row(stopped)));
    await settle();
    expect(line()).toHaveTextContent(/^Claude · your sign-inOpus 5\.5Highfix\/flaky-login/);
    await pick('terminal', 'effort', 'Low');
    expect(bodies()).toEqual([{ model: 'claude-opus-5-5', effort: 'low', ultracode: false }]);
    expect(triggers('terminal').at(-1)).toBe('Low');
    expect(note()).toEqual(['Build takes this at its next resume.']);
  });

  it.each(NO_LINE_YET)('draws no picks on its line %s', async (_when, more) => {
    shownAs(null, more);
    render(page('chat', row(stopped)));
    await settle();
    expect(line()).toBeInTheDocument();
    expect(document.querySelector('.factory-agent-picks')).toBeNull();
  });

  it('gives a Codex tab no Claude Code picks, whatever its row says', async () => {
    shownAs({ ...HOSTED, harness: 'codex_tab' });
    render(page('terminal', row()));
    await settle();
    expect(document.querySelector('.factory-agent-picks')).toBeNull();
  });

  it('keeps the line as text for an agent with no tab that ended for good', async () => {
    shownAs(null);
    render(page('chat', row({ group: 'ended' })));
    await settle();
    expect(document.querySelector('.factory-agent-picks')).toBeNull();
    expect(line()).toHaveTextContent('Opus 5.5');
  });
});
