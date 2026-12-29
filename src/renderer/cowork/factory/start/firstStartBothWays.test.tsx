/*
 * No agent of a work item starts without the user's Start, and one Start
 * starts one, on the picks and repositories the card shows. The window's half
 * of that rule, over every kind of work and each way a work item comes to be:
 * the box's Create, a to-do's Start and the coordinator's work_item_create.
 * Only a Create reads the project's coordinator, so its cells also cover each
 * way that coordinator stands.
 * The Inbox, the box and the card are the window's own; a sidecar in memory
 * answers their requests and counts the answers it takes, and desktop main's
 * launch counts the launches. cowork-server's tests hold the other half.
 */
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FACTORY_COORDINATOR_PATH, FACTORY_START_PREFILL_PATH, FACTORY_WORK_ITEMS_PATH, firstAgentFor, WORK_KINDS,
  type FactoryStartRequest, type SessionState, type WorkItemSuggestion, type WorkKind,
} from '../../../../shared/factory-contract';
import type { LaunchResult } from '../../../../shared/factory-launch';

const host = vi.hoisted(() => ({
  supportsHostedClaude: () => true, supportsEngine: () => false, readMemory: async () => null,
  preflight: async () => [], projectChecks: async () => [], heldSetup: async () => null,
  launch: vi.fn<(askId: string) => Promise<LaunchResult>>(), onOpened: () => () => {}, agents: async () => [],
  readPermission: async () => null, mindshubNotices: async () => [],
  checkBranch: vi.fn(),
}));
vi.mock('../../../platform/host', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../platform/host')>();
  const absent = async () => ({ claude: { kind: 'not_installed' as const }, codex: { kind: 'not_installed' as const } });
  return {
    ...actual, askFactoryCoordinator: vi.fn(async () => ({ kind: 'typed' as const })),
    factoryLaunch: { ...actual.factoryLaunch, ...host },
    host: { ...actual.host, factoryHealth: { cliVersions: absent, codexModels: async () => ({ kind: 'models', models: [] }) } },
  };
});
vi.mock('../../api', async actual => ({
  ...await actual<typeof import('../../api')>(), authFetch: vi.fn(), BASE: 'http://localhost/api/v1',
  fetchFactoryProjectConnections: vi.fn(() => new Promise(() => {})), fetchDatasources: vi.fn(async () => []),
}));
const PROJECT = '09aca8eb-f48a-46a9-8771-b97447cbd320';
const RESOURCE = { kind: 'repository', id: 'r1', name: 'cowork', local_path: '/work/cowork', source_url: 'https://github.com/mindsdb/cowork.git',
  provider: 'github', repository: 'mindsdb/cowork', connector_name: null, default_branch: 'main', commands: [] };
/* The project's other repository, which no work item here holds. */
const OTHER = { ...RESOURCE, id: 'r2', name: 'anton', local_path: '/work/anton', source_url: 'https://github.com/mindsdb/anton.git', repository: 'mindsdb/anton' };
vi.mock('../../code/api', () => ({
  codingApi: { project: async () => ({ resources: [RESOURCE, OTHER] }), models: async () => ({ items: [] }) },
  projectResources: (project: { resources: unknown[] }) => project.resources,
}));
vi.mock('../projectSettings/FactoryProjectSettings', async actual => ({
  ...await actual<typeof import('../projectSettings/FactoryProjectSettings')>(),
  useOpenFactoryProjectSettings: () => vi.fn(), useOpenFactorySkillsLibrary: () => vi.fn(), useOpenBackendSettings: () => vi.fn(),
}));

import { authFetch } from '../../api';
import type { FactoryAsk } from '../asks/types';
import { ask, NOW, snapshot, workItem, workItemUuid } from '../inbox/inboxFixtures';
import { FactoryInboxMain, useFactoryInbox } from '../inbox/FactoryInbox';
import type { InboxSnapshot, InboxWorkItem } from '../inbox/inboxModel';
import { forgetProjectRepositoriesForTests } from '../inbox/useProjectRepositories';
import { resetFactoryVersionStoreForTests } from '../useFactoryVersion';
import { FactoryStartBox } from './FactoryStartBox';

class Stream extends EventTarget {
  static instances: Stream[] = [];
  onopen?: () => void;
  onerror?: () => void;
  close = vi.fn();
  constructor(readonly url: string) { super(); Stream.instances.push(this); }
}

const ITEM = workItemUuid(1);
const ASK = 'start-1';
const STORE = 'account-1';
const DRAFT_KEY = 'factory.startTab.' + STORE;
const PICK = { model: null, effort: null, ultracode: false };
/* What the sidecar's row opens a card on, as the card's pills and its Start's answer name it. */
const ROW_PICK = { model: 'claude-opus-5-5', effort: 'high', ultracode: false };
const ROW_SHOWN = ['Opus 5.5', 'High'];
const REPOSITORY = { resource_id: 'r1', repo: 'mindsdb/cowork', base_branch: 'main', branch_created_at: null, tier_key: 'github.com/mindsdb/cowork' };
/* What Fix my PR starts on; the other kinds take any text. */
const textFor = (kind: WorkKind | null) => (kind === 'pr_fix' ? 'https://github.com/mindsdb/cowork/pull/7' : 'Fix the flaky login test');

type Coordinator = 'no' | 'a running' | 'a stopped';
const SESSION_STATE: Record<Exclude<Coordinator, 'no'>, SessionState> = { 'a running': 'idle', 'a stopped': 'stopped' };

let state: InboxSnapshot;
let coordinator: Coordinator;
/* The Creates and answers the sidecar took. */
let creates: FactoryStartRequest[];
let answers: { ask: string; body: unknown }[];
/* The changes of the work item the sidecar was asked for. */
let patches: unknown[];
/* Loses the reply of the next Create, which the sidecar still ran. */
let loseReply: boolean;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/* The first agent's ask as a Create leaves it: open, with no go. */
function openedAsk(kind: WorkKind | null): FactoryAsk {
  return ask(ASK, {
    kind: 'next_agent', state: 'open', project_id: PROJECT, work_item_id: ITEM, opened_seq: 12, source: 'sidecar', handoff: null, answerable_in: ['inbox'],
    proposal: { flow_agent: firstAgentFor(kind), ...(kind && { work_kind: kind }), harness: 'claude_code', launch_mode: 'own_login', ...PICK,
      repositories: [REPOSITORY],
      start_line: 'Start on the work item.', proposed_by_session_id: null, proposed_by_name: null },
  });
}
const itemOf = (kind: WorkKind | null, fields: Partial<InboxWorkItem> = {}) => workItem(1, {
  title: 'Fix the flaky login test', state: 'draft', project_id: PROJECT, work_kind: kind, work_kind_fixed: kind !== null, flow_step: firstAgentFor(kind),
  agent_step: null, repositories: [REPOSITORY], ...fields,
});

function sidecar(url: string, init: RequestInit = {}): Response {
  const { pathname } = new URL(url);
  if (pathname.endsWith('/factory/state')) return json(state);
  if (pathname === FACTORY_START_PREFILL_PATH) {
    return json({ prefill: { harness: 'claude_code', launch_mode: 'own_login', ...ROW_PICK, mode: 'manual' }, prefill_source: 'harness_default' });
  }
  if (pathname === FACTORY_COORDINATOR_PATH && init.method !== 'POST') {
    return json({ project_id: PROJECT, name: 'coord-cowork', replies: [], started: [], coordinator: coordinator === 'no' ? null : {
      session_id: 'coord-1', name: 'coord-cowork', state: SESSION_STATE[coordinator], launched_at: '2026-12-04T09:00:00Z', launch_seq: 1, harness: 'claude_code' } });
  }
  if (pathname === FACTORY_WORK_ITEMS_PATH && init.method === 'POST') {
    const request = JSON.parse(String(init.body)) as FactoryStartRequest;
    creates.push(request);
    if (state.open_asks.length === 0) {
      state = { ...state, as_of_seq: state.as_of_seq + 1, open_asks: [openedAsk(request.work_kind)], work_items: [itemOf(request.work_kind)] };
    }
    if (loseReply) {
      loseReply = false;
      throw new TypeError('Failed to fetch');
    }
    return json({ id: ITEM, proposal_ask_id: ASK, last_seq: 12, started: null }, 201);
  }
  if (pathname.endsWith(`/work-items/${ITEM}/first-start`)) {
    const [open] = state.open_asks;
    return open ? json({ work_item_id: ITEM, ask_id: ASK, opened_seq: open.opened_seq, original_opening: false, work_kind: open.proposal!.work_kind ?? null,
      flow_agent: open.proposal!.flow_agent, state: 'open', pick: PICK, session_id: null }) : json({ detail: 'first_start_not_found' }, 404);
  }
  if (init.method === 'PATCH') patches.push(JSON.parse(String(init.body)));
  const answered = /\/factory\/asks\/([^/]+)\/answer$/.exec(pathname);
  if (answered && init.method === 'POST') {
    const body = JSON.parse(String(init.body)) as { opened_seq: number };
    if (body.opened_seq !== state.open_asks[0]?.opened_seq) return json({ reason: 'ask_reopened' }, 409);
    answers.push({ ask: answered[1], body });
    return json({ ask_id: answered[1], state: 'answered' });
  }
  return json({ detail: 'not_found' }, 404);
}

/* The launches of the work item's own agents: a coordinator that comes is no agent of it. */
const launches = () => host.launch.mock.calls.filter(([askId]) => askId === ASK);
const started = () => ({ answers: answers.length, launches: launches().length });

/* The box in the page's place until its Create opens the work item, as Factory's window does. */
function Window({ box }: { box: boolean }) {
  const [boxed, setBoxed] = useState(box);
  const inbox = useFactoryInbox({ enabled: true, storeKey: STORE, onOpen: () => {} });
  return <>
    <button type="button" onClick={() => inbox.showItem(ITEM)}>Open the item</button>
    <button type="button" onClick={inbox.showList}>Open the list</button>
    {boxed
      ? <FactoryStartBox storeKey={STORE} initialProjectId={PROJECT} projects={[{ id: PROJECT, name: 'cowork' }]}
        onOpenItem={id => { setBoxed(false); inbox.showItem(id); }} />
      : <FactoryInboxMain inbox={inbox} storeKey={STORE} projectName={() => 'cowork'} />}
  </>;
}

async function openStream() {
  await waitFor(() => expect(Stream.instances[0]).toBeDefined());
  await act(async () => { Stream.instances.forEach(stream => stream.onopen?.()); });
}
/* The stream's word that the state moved on. */
async function frame(kind = 'ask.opened', data: object = {}) {
  await act(async () => {
    for (const stream of Stream.instances) stream.dispatchEvent(new MessageEvent('factory-event', {
      data: JSON.stringify({ kind, seq: state.as_of_seq, data, project_id: PROJECT, work_item_id: ITEM }),
    }));
  });
}
/* The coordinator's pick of repositories, which closes the open ask and opens
   it again in one write. The window hears of the close first. */
async function coordinatorPicks() {
  const [open] = state.open_asks;
  const closedSeq = state.as_of_seq + 1;
  state = { ...state, as_of_seq: closedSeq + 1, open_asks: [{ ...open, opened_seq: closedSeq + 1, launch_failure_reason: 'repositories_changed' }] };
  const { as_of_seq: seq } = state;
  state = { ...state, as_of_seq: closedSeq };
  await frame('ask.withdrawn', { ask_id: ASK, opened_seq: open.opened_seq, reason: 'repositories_changed' });
  state = { ...state, as_of_seq: seq };
  await frame();
}
/* The answer's own event, after which the sidecar lists the ask no more. */
async function answeredFrame() {
  const [open] = state.open_asks;
  state = { ...state, as_of_seq: state.as_of_seq + 1, open_asks: [] };
  await frame('ask.answered', { ask_id: ASK, opened_seq: open.opened_seq, decision: 'start' });
}
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
const cardStart = (kind: WorkKind | null) => within(screen.getByRole('region', { name: AGENT[firstAgentFor(kind)] })).getByRole('button', { name: /^Start( anyway)?$/ });
const shownCard = (kind: WorkKind | null) => within(screen.getByRole('region', { name: AGENT[firstAgentFor(kind)] }));
const shownPicks = (kind: WorkKind | null) => [shownCard(kind).getByRole('combobox', { name: 'Model' }), shownCard(kind).getByRole('button', { name: 'Effort' })]
  .map(pill => pill.textContent);
const shownRepositories = (kind: WorkKind | null) => within(shownCard(kind).getByRole('list', { name: 'Repositories for this work item' }))
  .getAllByRole('listitem').map(chip => chip.textContent);
const AGENT = { start_work: 'Scope', pr_review: 'PR review', review: 'Review' } as const;

async function createInBox(draft: object) {
  sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
  render(<Window box />);
  await openStream();
  const create = () => screen.getByRole('button', { name: /^Create$/ });
  await waitFor(() => expect(create()).not.toHaveAttribute('aria-disabled', 'true'));
  await waitFor(() => expect(create()).toBeEnabled());
  return create;
}
async function openItem() {
  fireEvent.click(screen.getByRole('button', { name: 'Open the item' }));
}

/* Each way a work item comes to be, up to its page with the first agent's card. */
const ORIGINS = {
  async 'a box item'(kind: WorkKind | null) {
    const create = await createInBox({ projectId: PROJECT, text: textFor(kind), kind, pick: PICK });
    fireEvent.click(create());
    await waitFor(() => expect(creates).toHaveLength(1));
    await frame();
  },
  async 'a to-do'(kind: WorkKind | null) {
    const suggestion: WorkItemSuggestion | null = kind && { work_kind: kind, model: null, depth: null, reason: 'It fits.', coordinator_name: 'coord-cowork',
      stored_at: '2026-12-04T10:00:00Z' };
    state = snapshot({ work_items: [itemOf(null, { item_type: 'todo', suggestion })] });
    render(<Window box={false} />);
    await openStream();
    await openItem();
  },
  async 'an item the coordinator made'(kind: WorkKind | null) {
    state = snapshot({ open_asks: [openedAsk(kind)], work_items: [itemOf(kind, {
      origin: { page_id: null, session_id: 'coord-1', url: null, line: null, added_by: 'coordinator' } })] });
    render(<Window box={false} />);
    await openStream();
    await openItem();
  },
};
type Origin = keyof typeof ORIGINS;

/* Only the box makes a Fix my PR work item, and only its Create reads the coordinator. */
const STANDINGS: Record<Origin, readonly Coordinator[]> = {
  'a box item': ['no', 'a running', 'a stopped'], 'a to-do': ['no'], 'an item the coordinator made': ['a running'],
};
const CELLS = [null, ...WORK_KINDS].flatMap(kind => (Object.keys(ORIGINS) as Origin[]).filter(origin => kind !== 'pr_fix' || origin === 'a box item')
  .flatMap(origin => STANDINGS[origin].map(standing => [kind ?? 'no kind', standing, origin, kind] as const)));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  sessionStorage.clear();
  localStorage.clear();
  resetFactoryVersionStoreForTests();
  forgetProjectRepositoriesForTests();
  Stream.instances = [];
  vi.stubGlobal('EventSource', Stream);
  state = snapshot();
  coordinator = 'no';
  creates = [];
  answers = [];
  patches = [];
  loseReply = false;
  host.launch.mockReset().mockImplementation(async askId => (askId === ASK
    ? { ok: true, agent: { sessionId: 'agent-1', workItemId: ITEM } } : { ok: false, refusal: { code: 'busy' } }) as unknown as LaunchResult);
  host.checkBranch.mockReset().mockResolvedValue({ ok: true, check: { name: 'flaky-login', own: true, startable: true, repositories: [] } });
  vi.mocked(authFetch).mockReset().mockImplementation(async (url, init) => sidecar(String(url), init));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a work item’s first agent', () => {
  it.each(CELLS)('starts on the user’s Start alone, once, and on what the card shows: %s, %s coordinator, %s', async (_kind, running, origin, kind) => {
    coordinator = running;
    await ORIGINS[origin](kind);
    await waitFor(() => expect(cardStart(kind)).toBeEnabled());
    await settle();
    expect(started()).toEqual({ answers: 0, launches: 0 });
    expect(creates).toHaveLength(origin === 'a box item' ? 1 : 0);
    expect(shownPicks(kind)).toEqual(ROW_SHOWN);
    expect(shownRepositories(kind)).toEqual(['cowork']);

    const start = cardStart(kind);
    fireEvent.click(start);
    fireEvent.click(start);
    await waitFor(() => expect(launches()).toHaveLength(1));
    await settle();
    expect(started()).toEqual({ answers: 1, launches: 1 });
    expect(answers[0]).toMatchObject({ ask: ASK, body: { decision: 'start', opened_seq: 12, pick: ROW_PICK } });
    /* The opened ask holds the repository the card shows, so no Start saves another list. */
    expect(state.open_asks[0].proposal?.repositories?.map(repository => repository.resource_id)).toEqual([RESOURCE.id]);
    expect(patches).toEqual([]);
    /* The box's Create is its only one, and a to-do's Start makes its own. */
    expect(creates.map(request => request.coordinator_prepares)).toEqual(origin === 'an item the coordinator made' ? [] : [true]);
  });

  it('starts nothing on a Create sent again after a lost reply, and once on the Start after it', async () => {
    loseReply = true;
    const create = await createInBox({ projectId: PROJECT, text: textFor(null), kind: null, pick: PICK });
    fireEvent.click(create());
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t create this work item. Try again.');
    expect(started()).toEqual({ answers: 0, launches: 0 });
    fireEvent.click(create());
    await waitFor(() => expect(creates).toHaveLength(2));
    expect(creates[1]).toEqual(creates[0]);
    await frame();
    await waitFor(() => expect(cardStart(null)).toBeEnabled());
    await settle();
    expect(started()).toEqual({ answers: 0, launches: 0 });
    fireEvent.click(cardStart(null));
    await waitFor(() => expect(launches()).toHaveLength(1));
    await settle();
    expect(started()).toEqual({ answers: 1, launches: 1 });
  });

  /* An earlier version's box saved the request it was about to send, which started its agent at once. */
  it('starts nothing from an old saved draft that asked for a start', async () => {
    const request = { request_id: 'sent-before', project_id: PROJECT, text: textFor(null), work_kind: 'small_fix', pick: PICK, opening: null, memory_level: null };
    const create = await createInBox({ projectId: PROJECT, text: textFor(null), kind: 'small_fix', pick: PICK, request });
    await settle();
    expect(creates).toEqual([]);
    fireEvent.click(create());
    await waitFor(() => expect(creates).toHaveLength(1));
    expect(creates[0]).toMatchObject({ text: textFor(null), coordinator_prepares: true });
    expect(creates[0].request_id).not.toBe('sent-before');
    await frame();
    await waitFor(() => expect(cardStart('small_fix')).toBeEnabled());
    await settle();
    expect(started()).toEqual({ answers: 0, launches: 0 });
    fireEvent.click(cardStart('small_fix'));
    await waitFor(() => expect(launches()).toHaveLength(1));
    expect(started()).toEqual({ answers: 1, launches: 1 });
  });

  it('starts once, and takes the card away, after the coordinator’s pick reopened the ask', async () => {
    coordinator = 'a running';
    await ORIGINS['an item the coordinator made']('small_fix');
    await waitFor(() => expect(cardStart('small_fix')).toBeEnabled());
    await coordinatorPicks();
    await waitFor(() => expect(cardStart('small_fix')).toBeEnabled());
    await settle();
    expect(started()).toEqual({ answers: 0, launches: 0 });
    fireEvent.click(cardStart('small_fix'));
    await waitFor(() => expect(launches()).toHaveLength(1));
    await answeredFrame();
    await settle();
    expect(screen.queryByRole('region', { name: 'Scope' })).toBeNull();
    expect(started()).toEqual({ answers: 1, launches: 1 });
    expect(answers[0].body).toMatchObject({ opened_seq: state.as_of_seq - 1 });
  });

  it('starts a to-do once when the coordinator’s pick reopens its ask before the answer', async () => {
    let picked = false;
    vi.mocked(authFetch).mockImplementation(async (url, init) => {
      if (!picked && String(url).endsWith('/answer')) {
        picked = true;
        const [open] = state.open_asks;
        state = { ...state, as_of_seq: 14, open_asks: [{ ...open, opened_seq: 14, launch_failure_reason: 'repositories_changed' }] };
      }
      return sidecar(String(url), init);
    });
    await ORIGINS['a to-do']('small_fix');
    await waitFor(() => expect(cardStart('small_fix')).toBeEnabled());
    fireEvent.click(cardStart('small_fix'));
    await waitFor(() => expect(launches()).toHaveLength(1));
    await settle();
    expect(creates).toHaveLength(1);
    expect(started()).toEqual({ answers: 1, launches: 1 });
    expect(answers[0].body).toMatchObject({ opened_seq: 14 });
  });

  it('keeps a to-do’s Start through a page change between its two calls, and starts once', async () => {
    let reply = () => {};
    const replied = new Promise<void>(resolve => { reply = resolve; });
    vi.mocked(authFetch).mockImplementation(async (url, init) => {
      if (new URL(String(url)).pathname === FACTORY_WORK_ITEMS_PATH) await replied;
      return sidecar(String(url), init);
    });
    await ORIGINS['a to-do']('small_fix');
    await waitFor(() => expect(cardStart('small_fix')).toBeEnabled());
    fireEvent.click(cardStart('small_fix'));
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Open the list' }));
    expect(screen.queryByRole('region', { name: 'Scope' })).toBeNull();
    await openItem();
    /* The page came back while the Create runs. Once the card has its picks
       and its checks, its Start is off for that run alone. */
    const card = within(screen.getByRole('region', { name: 'Scope' }));
    expect(await card.findByRole('combobox', { name: 'Model' })).toBeVisible();
    await settle();
    expect(cardStart('small_fix')).toBeDisabled();
    fireEvent.click(cardStart('small_fix'));
    fireEvent.keyDown(screen.getByRole('region', { name: 'Scope' }), { key: 'Enter', metaKey: true });
    await settle();
    expect(started()).toEqual({ answers: 0, launches: 0 });
    fireEvent.click(screen.getByRole('button', { name: 'Open the list' }));
    await act(async () => { reply(); });
    await waitFor(() => expect(launches()).toHaveLength(1));
    await settle();
    expect(creates).toHaveLength(1);
    expect(started()).toEqual({ answers: 1, launches: 1 });
  });

  it('leaves a to-do whose second call failed on a card whose Start works, with no second Create', async () => {
    let refuse = true;
    vi.mocked(authFetch).mockImplementation(async (url, init) => {
      if (refuse && new URL(String(url)).pathname.endsWith('/first-start')) return json({ detail: 'unavailable' }, 503);
      return sidecar(String(url), init);
    });
    await ORIGINS['a to-do']('small_fix');
    await waitFor(() => expect(cardStart('small_fix')).toBeEnabled());
    fireEvent.click(cardStart('small_fix'));
    await waitFor(() => expect(creates).toHaveLength(1));
    await settle();
    expect(started()).toEqual({ answers: 0, launches: 0 });
    refuse = false;
    await frame();
    await waitFor(() => expect(cardStart('small_fix')).toBeEnabled());
    fireEvent.click(cardStart('small_fix'));
    await waitFor(() => expect(launches()).toHaveLength(1));
    await settle();
    expect(creates).toHaveLength(1);
    expect(started()).toEqual({ answers: 1, launches: 1 });
  });
});
