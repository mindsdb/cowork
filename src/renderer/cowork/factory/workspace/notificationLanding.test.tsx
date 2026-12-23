import { act, render, waitFor } from '@testing-library/react';
import { writeFileSync } from 'node:fs';
import { useLayoutEffect } from 'react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FactoryNotificationTarget } from '../../../../shared/factory-notifications';
import { authFetch } from '../../api';
import { ToastProvider } from '../../components/ui/Toast';
import { FactoryAgentTab } from '../agent/FactoryAgentTab';
import type { FactoryAsk } from '../asks/types';
import { FactoryInboxMain } from '../inbox/FactoryInbox';
import { agent, ask, DRAFT_PR, minutesAgo, NOW, snapshot, workItem, workItemUuid } from '../inbox/inboxFixtures';
import type { InboxAgent, InboxSnapshot } from '../inbox/inboxModel';
import { FactoryWorkspace } from './FactoryWorkspace';
import { inboxViewFor } from './FactoryViewContent';
import { useFactoryWindow } from './useFactoryWindow';
import { routeKey } from './workspaceModel';

/*
 * Where an agent's ask notification lands, and which cards the landing page
 * shows: every harness, every kind of ask the notifier sends with an agent
 * target, with the agent's view a step back in the pane or not. The file runs at any
 * factory-m0 commit, and MATRIX_OUT=<file> saves what each case saw before
 * the expectations below are checked, so a change's two sides compare case
 * by case.
 */

vi.mock('../../api', () => ({ authFetch: vi.fn(), BASE: 'http://localhost/api/v1' }));
vi.mock('../agent/AgentTerminal', () => ({
  AgentTerminal: ({ sessionId }: { sessionId: string }) => <div data-testid="terminal">{sessionId}</div>,
}));

class Stream extends EventTarget {
  static instances: Stream[] = [];
  onopen?: () => void;
  onerror?: () => void;
  close = vi.fn();
  constructor(readonly url: string) { super(); Stream.instances.push(this); }
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
let state: InboxSnapshot;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  Stream.instances = [];
  vi.stubGlobal('EventSource', Stream);
  localStorage.clear();
  vi.mocked(authFetch).mockImplementation(async (url: RequestInfo | URL) => {
    const path = String(url);
    if (path.split('?')[0].endsWith('/factory/state')) return json(state);
    if (path.endsWith('/security/events')) return json({ events: [] });
    return json({ detail: 'not_found' }, 404);
  });
});
afterEach(() => { vi.restoreAllMocks(); vi.resetAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

type Factory = ReturnType<typeof useFactoryWindow>;
const handle: { current?: Factory } = {};

/* The app's Factory window and workspace, which keep the views a pane steps
   through mounted. Each view draws an agent or a work item the way
   FactoryViewContent does. */
function Workspace() {
  const factory = useFactoryWindow({ scope: 'account-1', enabled: true, selectedMode: 'factory', active: true,
    bringToFront: () => {}, dismissDrawer: () => {}, revealSidebar: () => {} });
  useLayoutEffect(() => { handle.current = factory; });
  const { inbox } = factory;
  return <FactoryWorkspace tabs={factory.tabs} keysActive renderRoute={(route, context) => route.kind === 'agent' && route.id
    ? <FactoryAgentTab sessionId={route.id} navigation={route} section={route.section} notification={route.notification}
      active={context.visible} focused={context.active} inbox={inbox} onOutcome={() => {}} onBack={context.back} />
    : <FactoryInboxMain inbox={{ ...inbox, view: inboxViewFor(route, inbox.view, inbox.load.snapshot?.epoch) }} storeKey="account-1" />} />;
}

const HARNESSES = ['claude_code', 'codex_engine', 'codex_tab', 'unknown'] as const;
type Harness = typeof HARNESSES[number];

const question = (text: string): Partial<FactoryAsk> => ({
  summary: text,
  questions: [{ text, options: [{ label: 'Yes', description: null }, { label: 'No', description: null }], multi_select: false, is_other: false }],
});
const grant = { type: 'command' as const, command: 'npm test', paths: [], hosts: [], arguments: [], patch: null, withheld: null,
  program: null, choices: [{ decision: 'allow_rule' as const, keeps: ['npm test *'], warning: 'editable_scripts' as const }] };
const handoff = { kind: 'sign_off' as const, flow_agent: 'build' as const, report_written: true };

/* Each kind of ask the notifier sends with an agent target: one with a
   session and a work item, no page, and not a next-agent proposal. The
   draft PR ask is the reaches_people ask that pr_create_draft opens; a
   reaches_people ask with no draft PR, and work_item_change, have no
   producer yet. */
const KINDS: Record<string, Partial<FactoryAsk>> = {
  'permission': { kind: 'permission', summary: 'Run npm test?', grant },
  'terminal question': { kind: 'question', answerable_in: ['tab'], ...question('Which branch?') },
  'window question': { kind: 'question', answerable_in: ['inbox', 'tab'], ...question('Which file?') },
  'ask_user question': { kind: 'question', source: 'mcp', expiry_effect: 'no_answer', ...question('Which side?') },
  'terminal plan review': { kind: 'plan_review', answerable_in: ['tab'], summary: 'Review the plan in the Terminal' },
  'window plan review': { kind: 'plan_review', answerable_in: ['inbox', 'tab'], summary: 'Review the plan here' },
  'sign-off hand-off': { kind: 'sign_off', summary: 'Check the parser.', handoff },
  'reaches_people': { kind: 'reaches_people', summary: 'Post to the team channel?' },
  'draft PR': { kind: 'reaches_people', source: 'mcp', draft_pr: DRAFT_PR,
    summary: 'Push jdoe/ENG-123-login-flake and open a draft PR on mindsdb/cowork into staging?' },
  'work_item_change': { kind: 'work_item_change', summary: 'Split this work item?' },
};

/* The asks a hosted Claude Code agent's page shows above its Terminal. Its
   own questions and plans, which its hook opens, show there too, whether the
   Inbox can answer them or not, and so does its draft PR ask. */
const AGENT_PAGE = new Set(['permission', 'terminal question', 'window question', 'ask_user question', 'terminal plan review',
  'window plan review', 'sign-off hand-off', 'draft PR']);
/* A Codex tab agent's page shows the same above its Terminal, except the
   window question and plan review, which only a Claude Code agent's hook
   opens, and its ask_user questions, which only a page that shows the
   Terminal alone lists. */
const CODEX_TAB_PAGE = new Set(['permission', 'terminal question', 'terminal plan review', 'sign-off hand-off', 'draft PR']);
const opensAgent = (harness: Harness, kind: string) =>
  (harness === 'claude_code' && AGENT_PAGE.has(kind)) || (harness === 'codex_tab' && CODEX_TAB_PAGE.has(kind));

function clicked(harness: Harness, kind: string, fields: Partial<FactoryAsk> = {}): FactoryAsk {
  /* A Codex · MindsHub agent's own broker sends its approvals and its questions. */
  const engine = harness === 'codex_engine' && ['permission', 'terminal question', 'window question'].includes(kind);
  /* A Claude Code agent's hook opens its own questions and plans. */
  const hook = harness === 'claude_code' && ['window question', 'window plan review'].includes(kind);
  return ask('clicked', { session_id: 'b1', work_item_id: workItemUuid(2), opened_seq: 39, opened_at: minutesAgo(2),
    ...(harness !== 'unknown' && { harness }), ...(engine && { source: 'engine' as const }),
    ...(hook && { source: 'hook' as const }), ...KINDS[kind], ...fields });
}

/* The agent's earlier hand-off, still open: both pages show it, so the
   clicked card has to come first on its own merit. */
const earlier = ask('earlier', { kind: 'sign_off', session_id: 'b1', work_item_id: workItemUuid(2), opened_seq: 30, opened_at: minutesAgo(10),
  summary: 'Check the lexer.', handoff });

interface Landing {
  /* The view the active tab shows, and how many steps its history holds. */
  route: string | null;
  steps: number;
  /* The ask cards on screen, in order. */
  cards: string[];
}

const observed: Record<string, Landing> = {};
afterAll(() => {
  if (process.env.MATRIX_OUT) writeFileSync(process.env.MATRIX_OUT, JSON.stringify(observed, null, 2) + '\n');
});

function agentRow(harness: Harness): InboxAgent {
  return agent('b1', workItemUuid(2), harness === 'unknown' ? { harness: undefined as never } : { harness });
}

function cards(): string[] {
  return [...document.querySelectorAll('[data-factory-ask]')]
    .filter(card => !card.closest('[hidden]'))
    .map(card => card.getAttribute('data-factory-ask')!);
}

const TARGET = { kind: 'agent', workItemId: workItemUuid(2), sessionId: 'b1', askId: 'clicked', openedSeq: 39, storeEpoch: 1 } as const;

interface Case {
  asks: FactoryAsk[];
  harness: Harness;
  ownView?: boolean;
  target?: Partial<Extract<FactoryNotificationTarget, { kind: 'agent' }>>;
  /* The click arrives before the window's first snapshot. */
  early?: boolean;
}

async function land(name: string, { asks, harness, ownView = false, target = {}, early = false }: Case): Promise<Landing> {
  state = snapshot({ work_items: [workItem(2, { title: 'Fix the parser', session_ids: ['b1'] })], sessions: [agentRow(harness)], open_asks: asks });
  render(<ToastProvider><Workspace /></ToastProvider>);
  const click = () => act(() => handle.current!.inbox.showNotification({ ...TARGET, ...target }));
  if (early) click();
  await waitFor(() => expect(Stream.instances[0]).toBeDefined());
  await act(async () => { Stream.instances.forEach(stream => stream.onopen?.()); });
  await waitFor(() => expect(handle.current?.inbox.load.snapshot?.epoch).toBe(1));
  if (ownView) {
    /* The agent's view is a step back, behind the Inbox. */
    act(() => {
      handle.current!.tabs.open({ kind: 'agent', id: 'b1' });
      handle.current!.tabs.open({ kind: 'inbox' });
    });
  }
  if (!early) click();
  /* Wait for the clicked card when it comes, then let the page settle. */
  await waitFor(() => expect(cards()).toContain('clicked'), { timeout: 500 }).catch(() => {});
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
  const { layout, route } = handle.current!.tabs;
  observed[name] = {
    route: route ? routeKey(route) : null,
    steps: layout.tabs.find(tab => tab.key === layout.activeTab)!.history.length,
    cards: cards(),
  };
  return observed[name];
}

const cells = HARNESSES.flatMap(harness => Object.keys(KINDS).flatMap(kind => [false, true].map(ownView => ({ harness, kind, ownView }))));
const own = (ownView: boolean) => (ownView ? 'agent a step back' : 'no agent step');

describe('an agent ask notification', () => {
  it.each(cells)('$harness $kind, agent a step back: $ownView', async ({ harness, kind, ownView }) => {
    const landing = await land(`${harness} · ${kind} · ${own(ownView)}`, { asks: [earlier, clicked(harness, kind)], harness, ownView });
    /* A hosted agent, a Claude Code or Codex tab, opens on its Terminal when
       its page shows the ask. Every other ask opens its work item's page.
       Either page shows the clicked card first. */
    const onAgent = opensAgent(harness, kind);
    expect(landing.route).toBe(onAgent ? 'agent:b1' : 'workItem:' + workItemUuid(2));
    /* The Inbox lives in the first tab. Reopening the agent at its notification
       can add a step when its section changes. */
    expect(landing.steps).toBe(ownView ? 3 : onAgent ? 2 : 1);
    expect(landing.cards).toEqual(['clicked', 'earlier']);
  });

  it("puts the clicked card above a newer prompt waiting in the agent's Terminal", async () => {
    const newer = clicked('claude_code', 'permission', { ask_id: 'newer', opened_seq: 45, opened_at: minutesAgo(1), summary: 'Run npm run lint?' });
    const landing = await land('claude_code · permission with a newer prompt waiting · no agent step',
      { asks: [clicked('claude_code', 'permission'), newer], harness: 'claude_code' });
    expect(landing.route).toBe('agent:b1');
    expect(landing.cards).toEqual(['clicked', 'newer']);
  });

  it("shows the clicked card among an agent's repeated asks", async () => {
    const repeated = { repeatedly_asking: true, repeatedly_asking_until: minutesAgo(-30) };
    const first = clicked('claude_code', 'permission', { ask_id: 'first', opened_seq: 30, opened_at: minutesAgo(10), summary: 'Run npm ci?', ...repeated });
    const landing = await land('claude_code · permission among repeated asks · no agent step',
      { asks: [first, clicked('claude_code', 'permission', repeated)], harness: 'claude_code' });
    expect(landing.route).toBe('agent:b1');
    expect(landing.cards[0]).toBe('clicked');
  });

  it.each(HARNESSES)("opens the work item's page for a %s agent's click before the first snapshot", async harness => {
    const landing = await land(`${harness} · permission before the first snapshot · no agent step`,
      { asks: [earlier, clicked(harness, 'permission')], harness, early: true });
    expect(landing.route).toBe('workItem:' + workItemUuid(2));
    expect(landing.cards).toEqual(['clicked', 'earlier']);
  });

  it.each(HARNESSES)("lands a %s agent's click from an older store on the Inbox's list", async harness => {
    const landing = await land(`${harness} · permission from an older store · no agent step`,
      { asks: [earlier, clicked(harness, 'permission')], harness, target: { storeEpoch: 0 } });
    expect(landing.route?.startsWith('inbox')).toBe(true);
    expect(landing.cards).not.toContain('clicked');
  });

  it.each(HARNESSES)("opens a %s agent's click on an ask that already closed where the agent works", async harness => {
    const landing = await land(`${harness} · permission already closed · no agent step`, { asks: [earlier], harness });
    const hosted = harness === 'claude_code' || harness === 'codex_tab';
    expect(landing.route).toBe(hosted ? 'agent:b1' : 'workItem:' + workItemUuid(2));
    expect(landing.cards).toEqual(['earlier']);
  });
});
