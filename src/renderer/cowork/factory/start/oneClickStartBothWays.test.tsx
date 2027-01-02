/*
 * The both-ways check of the one-click start of a work item's next agent:
 * after the person clicks "Start build", or in Auto, whether the window sends
 * the Start or holds it, how many more clicks the agent takes, and whether the
 * window says why it held or failed. oneClickStartCells.ts holds the cells and
 * says what each one must do.
 *
 * Each cell runs the work item's page and the window's own sender. A sidecar
 * and a desktop main in memory answer them as the real ones do, and time is
 * faked, so a check that takes a minute takes none here. The two sidecars
 * differ in one thing the window can't show by itself: the base's made the
 * branch in every repository of the Project for a work item that names none,
 * and the head's refuses that start (SIDECAR_ASKS).
 *
 * With ONE_CLICK_START_CAPTURE=<name> set, the test writes what this build
 * does to fixtures/one-click-start-both-ways-<name>.json and passes. That is
 * how each column was captured: the head's at its own commit, and the base's
 * by running these two files at the base commit, so this file loads nothing
 * the base lacks but behind a check. Otherwise it compares this build with the
 * head's column, and the head's column with the base's.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isNoRepositoryReason, makesBranch } from '../../../../shared/factory-branch';
import type { FactoryLaunchOpening, FactoryStartPick } from '../../../../shared/factory-contract';
import type { LaunchOptions, LaunchResult } from '../../../../shared/factory-launch';
import type { LaunchCheck } from '../../../../shared/factory-launch-checks';

const host = vi.hoisted(() => ({
  supportsHostedClaude: () => true, supportsEngine: () => true, readMemory: async () => null, onOpened: () => () => {}, agents: async () => [],
  mindshubNotices: async () => [], preflight: vi.fn(), projectChecks: vi.fn(), heldSetup: vi.fn(), launch: vi.fn(), readPermission: vi.fn(),
  previewWorktree: vi.fn(), checkBranch: vi.fn(),
}));
vi.mock('../../../platform/host', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../platform/host')>();
  const version = { kind: 'version' as const, version: '2.1.400' };
  const models = [{ id: 'gpt-5.5-codex', name: 'GPT-5.5-Codex', efforts: ['high'] }];
  return {
    ...actual, askFactoryCoordinator: vi.fn(async () => ({ kind: 'typed' as const })), factoryLaunch: { ...actual.factoryLaunch, ...host },
    host: { ...actual.host, factoryHealth: { cliVersions: async () => ({ claude: version, codex: version }), codexModels: async () => ({ kind: 'models', models }) } },
  };
});
vi.mock('../../api', async actual => ({
  ...await actual<typeof import('../../api')>(), authFetch: vi.fn(), BASE: 'http://localhost/api/v1',
  fetchFactoryProjectConnections: vi.fn(() => new Promise(() => {})), fetchDatasources: vi.fn(async () => []),
}));
const readProject = vi.hoisted(() => vi.fn());
vi.mock('../../code/api', () => ({
  codingApi: { project: readProject, models: async () => ({ items: [] }) }, projectResources: (read: { resources: unknown[] }) => read.resources,
}));
vi.mock('../projectSettings/FactoryProjectSettings', async actual => ({
  ...await actual<typeof import('../projectSettings/FactoryProjectSettings')>(),
  useOpenFactoryProjectSettings: () => vi.fn(), useOpenFactorySkillsLibrary: () => vi.fn(), useOpenBackendSettings: () => vi.fn(),
}));

import { authFetch } from '../../api';
import { chooseNextPick, forgetSignOffStarts } from '../asks/signOffStarts';
import type { FactoryAsk } from '../asks/types';
import { FactoryInboxMain, InboxSnapshotProvider, useFactoryInbox } from '../inbox/FactoryInbox';
import { agent, ask, minutesAgo, NOW, snapshot, workItem, workItemUuid } from '../inbox/inboxFixtures';
import type { InboxSnapshot } from '../inbox/inboxModel';
import { forgetProjectRepositoriesForTests } from '../inbox/useProjectRepositories';
import { resetFactoryVersionStoreForTests } from '../useFactoryVersion';
import { CELLS, WHY, WORLD, type Cell, type Change, type Step, type World } from './oneClickStartCells';
import { forgetSpawnChecks } from './spawnChecks';

/* The names of the two columns. */
const HEAD = 'ce59fb37f';
const BASE = '354e77b43';
const CAPTURE = process.env.ONE_CLICK_START_CAPTURE;
const fixture = (name: string) => join(__dirname, 'fixtures', `one-click-start-both-ways-${name}.json`);

/* What a cell did, as facts. */
interface Fact {
  /* The pick of each Start the window sent, with whose go it was. */
  readonly sent: readonly string[];
  readonly agent: 'runs' | 'waits';
  /* What the window says about the start, with no further click. */
  readonly shows: string;
  /* The repositories the window offers to take off the work item. */
  readonly takesOff: readonly string[];
  /* What the person clicks after that until the agent runs, or null where nothing they can click starts it. */
  readonly clicks: readonly string[] | null;
}
interface Column {
  readonly commit: string;
  readonly cells: Readonly<Record<string, Fact>>;
}

/* The sidecar this build is made for refuses to make a branch for a work item
   that names none of several repositories. */
const SIDECAR_ASKS = isNoRepositoryReason('no_repository_selected');
/* The stores that only the head has, which a reload empties too. */
const OWN_STORES = import.meta.glob<Record<string, unknown>>(['./startRecord.ts', '../inbox/workItemRepositories.ts'], { eager: true });

const PROJECT = '09aca8eb-f48a-46a9-8771-b97447cbd320';
const STORE = 'account-1';
const FIRST = 'first-1';
const STARTED = 'started-1';

class Stream extends EventTarget {
  static instances: Stream[] = [];
  onopen?: () => void;
  onerror?: () => void;
  close = vi.fn();
  constructor(readonly url: string) { super(); Stream.instances.push(this); }
}

/* One cell's work item, with ids of its own, so no cell reads another's stores. */
let cell: Cell;
let item: string;
let signOffId: string;
let nextId: string;
let machine: World;
let state: InboxSnapshot;
let sent: string[];
/* Desktop main's own memory, which a reload of the window leaves. */
let running: Set<string>;
let refused: Map<string, Awaited<ReturnType<typeof host.heldSetup>>>;
/* The go the sidecar recorded for a click whose launch it then refused. */
let savedGo: FactoryLaunchOpening | null;

const after = (ms: number) => new Promise<void>(resolve => { if (Number.isFinite(ms)) setTimeout(resolve, ms); });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const repositoryRow = (name: string) => ({
  resource_id: name, repo: 'mindsdb/' + name, base_branch: 'main', branch_created_at: cell.item.branched ? minutesAgo(20) : null, tier_key: 'github.com/mindsdb/' + name,
});
const named = () => state.work_items[0].repositories?.map(row => row.resource_id) ?? [];

/* The sidecar's word that its state moved on. */
function moved(kind: string, change: Partial<InboxSnapshot>, data: object = {}) {
  state = { ...state, ...change, as_of_seq: state.as_of_seq + 1 };
  for (const stream of Stream.instances) stream.dispatchEvent(new MessageEvent('factory-event', {
    data: JSON.stringify({ kind, seq: state.as_of_seq, data, project_id: PROJECT, work_item_id: item }),
  }));
}

/* The next agent's ask at a new opening. Auto starts it only as it opens or
   after a change of the repositories, never after a launch that failed. */
function nextAsk(fields: Partial<FactoryAsk> = {}): FactoryAsk {
  const { from, next, kind, mode, pick } = cell.item;
  const edited = fields.launch_failure_reason === undefined || fields.launch_failure_reason === 'repositories_changed';
  const unnamed = SIDECAR_ASKS && named().length === 0 && makesBranch(next, kind) && (machine.project ?? []).filter(row => row.remote).length > 1;
  return ask(nextId, {
    kind: 'next_agent', source: 'sidecar', project_id: PROJECT, session_id: FIRST, work_item_id: item, opened_seq: state.as_of_seq + 1, answerable_in: ['inbox'],
    summary: 'The last agent is done.', handoff: { kind: 'next', flow_agent: from, report_written: true }, claude_mindshub_skips_asks: false,
    permission: { engine_mode: 'supervised', skips_asks: false },
    proposal: { flow_agent: next, work_kind: kind, ...pick,
      start_line: 'Go on.', repositories: named().map(repositoryRow), proposed_by_session_id: null, proposed_by_name: null } as FactoryAsk['proposal'],
    ...(mode === 'auto' && edited && !unnamed && { auto: { decision: 'start' } }), ...fields,
  });
}

function opensNext(fields?: Partial<FactoryAsk>) {
  moved('ask.opened', { open_asks: [nextAsk(fields)] });
}

/* A change of the work item's repositories, which opens its ask again. */
function keepRepositories(names: readonly string[]) {
  const [open] = state.open_asks;
  state = { ...state, work_items: [{ ...state.work_items[0], repositories: names.map(repositoryRow) }] };
  if (!open) return;
  moved('ask.withdrawn', { open_asks: [] }, { ask_id: open.ask_id, opened_seq: open.opened_seq, reason: 'repositories_changed' });
  opensNext({ launch_failure_reason: 'repositories_changed', handoff: open.handoff });
}

/* Whose go a Start names. */
interface GoMarks {
  readonly by_auto?: boolean;
  readonly by_send_back?: boolean;
}
const goOf = (body: GoMarks) => (body.by_auto ? ' by Auto' : body.by_send_back ? ' by the Send back' : '');
const pickName = ({ harness, launch_mode, model, effort }: FactoryStartPick) => [harness, launch_mode, model, effort].filter(Boolean).join(' ');

async function sidecar(url: string, init: RequestInit = {}): Promise<Response> {
  const { pathname } = new URL(url);
  if (pathname.endsWith('/factory/state')) return json(state);
  if (pathname.endsWith('/factory/version')) {
    return json({ factory_api_version: '0123456789ab',
      factory_api_markers: ['factory-api-110', 'sign-off-next-start', 'work-item-branch-run', ...(machine.skills ? ['skill-dependencies'] : [])] });
  }
  if (pathname.endsWith('/factory/skill-dependencies')) {
    await after(machine.skillsTake);
    const { warnings, revision, refusal } = machine.skills!;
    return json({ roots: [], skills: [], warnings, warning_revision: revision, refusal });
  }
  if (pathname.endsWith('/branch-run')) return json({ run: null });
  if (pathname.endsWith('/launch-opening') && savedGo) return json(savedGo);
  const answered = /\/factory\/asks\/([^/]+)\/answer$/.exec(pathname)?.[1];
  if (answered && init.method === 'POST') {
    const body = JSON.parse(String(init.body)) as GoMarks & { decision: string; opened_seq: number; pick: FactoryStartPick };
    if (body.opened_seq !== state.open_asks[0]?.opened_seq) return json({ reason: 'ask_reopened' }, 409);
    if (body.decision === 'sign_off' && machine.signOff === 'refused') return json({ detail: 'unavailable' }, 503);
    if (body.decision === 'sign_off') opensNext();
    else if (body.decision === 'send_back') opensNext({
      handoff: { kind: 'next', flow_agent: cell.item.from, report_written: true, sent_back: 'starts', sent_back_at: minutesAgo(0) },
    });
    else {
      if (body.decision === 'start') sent.push(pickName(body.pick) + goOf(body));
      moved('ask.answered', { open_asks: [] }, { ask_id: answered, opened_seq: body.opened_seq, decision: body.decision });
    }
    return json({ ask_id: answered, state: 'answered' });
  }
  if (init.method === 'PATCH' && pathname.endsWith('/work-items/' + item)) {
    const { repositories } = JSON.parse(String(init.body)) as { repositories: { resource_id: string }[] };
    if (machine.saves === 'refused') return json({ detail: { code: 'repositories_fixed' } }, 409);
    keepRepositories(repositories.map(row => row.resource_id));
    return json(state.work_items[0]);
  }
  return json({ detail: 'not_found' }, 404);
}

/* The branch route: every repository Git fails in, as each commit's sidecar
   words it (the head reads `failures`, the base the first one). */
function branchRefusal(askId: string, { branchApproval: click }: LaunchOptions): LaunchResult | null {
  const every = (machine.project ?? []).filter(row => row.remote).map(row => row.name);
  if (named().length === 0 && every.length === 0) return branchRefused(askId, click, { error: 'no_repository' });
  if (named().length === 0 && every.length > 1 && SIDECAR_ASKS) return branchRefused(askId, click, { error: 'no_repository_selected' });
  const failures = (named().length ? named() : every).filter(name => machine.dead[name] !== undefined)
    .map(name => ({ resource_id: name, repo: 'mindsdb/' + name, git: machine.dead[name] }));
  return failures.length ? branchRefused(askId, click, { error: 'git_failed', ...failures[0], failures }) : null;
}
function branchRefused(askId: string, click: LaunchOptions['branchApproval'], refusal: object): LaunchResult {
  const held = { code: 'branch_refused', refusal, ...(typeof click === 'object' && { openedSeq: click.opened_seq, pick: click.pick }) };
  refused.set(askId, held);
  return { ok: false, refusal: { code: 'branch_refused', refusal } } as unknown as LaunchResult;
}

const needsReview = (checks: readonly LaunchCheck[], seen: readonly LaunchCheck[] = []) =>
  checks.some(check => check.level !== 'warning' || !seen.some(row => JSON.stringify(row) === JSON.stringify(check)));

/* Desktop main's launch, in its own order: its checks, the branch, the
   folder's holder, then the sidecar's go. */
async function launch(askId: string, _setup: unknown, options: LaunchOptions): Promise<LaunchResult> {
  const click = options.branchApproval;
  if (typeof click === 'object') sent.push(pickName(click.pick) + goOf(click));
  if (running.has(askId)) return { ok: false, refusal: { code: 'launch_running' } };
  running.add(askId);
  refused.delete(askId);
  try {
    await after(machine.launchTakes);
    if (machine.launchEnds === 'offline') throw new TypeError('Failed to fetch');
    const checks = options.engineWorkItemId ? [] : [...machine.checks, ...machine.projectChecks];
    if (typeof click === 'object' && state.open_asks[0]?.opened_seq !== click.opened_seq) return { ok: false, refusal: { code: 'start_answer_refused', reason: 'ask_changed' } };
    if (needsReview(checks, options.acknowledgedWarnings)) return { ok: false, refusal: { code: 'checks', checks } };
    const branch = options.branch && branchRefusal(askId, options);
    if (branch) return branch;
    if (machine.folder === 'busy agent') return { ok: false, refusal: { code: 'worktree_busy' } };
    if (machine.skills?.revision && options.skillWarningRevision !== machine.skills.revision) return { ok: false, refusal: { code: 'go_refused', go: 'skill_warnings_changed' } };
    if (machine.launchEnds) {
      /* The go was recorded, so the sidecar opens the ask again with the reason. */
      if (machine.launchEnds.code === 'launch_failed') opensNext({ launch_failure_reason: machine.launchEnds.reason });
      else if (machine.launchEnds.code === 'go_refused' && typeof click === 'object') {
        savedGo = { work_item_id: item, ask_id: askId, opened_seq: click.opened_seq, original_opening: false, state: 'approved', pick: click.pick, session_id: null,
          work_kind: cell.item.kind, flow_agent: cell.item.next, start_line: 'Go on.' };
        moved('ask.answered', { open_asks: [] }, { ask_id: askId, opened_seq: click.opened_seq, decision: 'start' });
      }
      return { ok: false, refusal: machine.launchEnds };
    }
    const { next } = cell.item;
    moved('ask.answered', {
      open_asks: [], sessions: [agent(STARTED, item, { project_id: PROJECT, flow_agent: next, name: next }), ...state.sessions],
      work_items: [{ ...state.work_items[0], flow_step: next, agent_step: 'plan', session_ids: [STARTED, FIRST] }],
    }, { ask_id: askId, decision: 'start' });
    return { ok: true, agent: { sessionId: STARTED, workItemId: item } } as unknown as LaunchResult;
  } finally {
    running.delete(askId);
  }
}
const runs = () => state.sessions.some(session => session.session_id === STARTED);

function Window() {
  const inbox = useFactoryInbox({ enabled: true, storeKey: STORE, onOpen: () => {} });
  return <InboxSnapshotProvider value={inbox.load.snapshot}>
    <button type="button" onClick={() => inbox.showItem(item)}>Open the item</button>
    <FactoryInboxMain inbox={inbox} storeKey={STORE} projectName={() => 'cowork'} />
  </InboxSnapshotProvider>;
}

/* Time passes in steps, since React draws what a step brought only as its `act` ends. */
async function pass(ms: number) {
  const step = Math.max(50, ms / 100);
  for (let left = ms; left > 0; left -= step) await act(async () => { await vi.advanceTimersByTimeAsync(Math.min(step, left)); });
}
/* Long enough for every read and launch that answers at once. */
const SETTLE = 1_000;

async function openWindow() {
  Stream.instances = [];
  render(<Window />);
  await pass(10);
  await act(async () => { Stream.instances.forEach(stream => stream.onopen?.()); });
  await pass(10);
  fireEvent.click(screen.getByRole('button', { name: 'Open the item' }));
  await pass(SETTLE);
}
/* What a reload takes from the window: every store but the browser's own. */
function emptyStores() {
  forgetSignOffStarts();
  forgetSpawnChecks();
  forgetProjectRepositoriesForTests();
  resetFactoryVersionStoreForTests();
  for (const store of Object.values(OWN_STORES)) {
    for (const [name, value] of Object.entries(store)) if (['forgetStartRecords', 'forgetRepositoryRemovals'].includes(name)) (value as () => void)();
  }
}

const isOff = (button: HTMLElement) => (button as HTMLButtonElement).disabled || button.getAttribute('aria-disabled') === 'true';
/* The boxes a person reads the next agent's ask in: its open Details or menu first, then its row, then the stage's line. */
function boxes(): HTMLElement[] {
  const rows = [...document.querySelectorAll<HTMLElement>(`[data-factory-ask="${nextId}"], [data-factory-ask="${signOffId}"]`)];
  return [...screen.queryAllByRole('dialog'), ...screen.queryAllByRole('menu'), ...rows, ...screen.queryAllByRole('region', { name: 'Stage' })];
}
function find(name: RegExp, role = 'button'): HTMLElement | undefined {
  return boxes().flatMap(box => within(box).queryAllByRole(role, { name })).find(button => !isOff(button));
}
async function press(button: HTMLElement | undefined): Promise<boolean> {
  if (!button) return false;
  fireEvent.click(button);
  await pass(SETTLE);
  return true;
}
const START = /^(Start|Retry)(?! now)/;
const nameOf = (button: HTMLElement) => (button.getAttribute('aria-label') ?? wordsOf(button, 'kbd')) || button.textContent!;
/* The person's way to a running agent from where the window stands: a Start
   that is on, a repository where the card asks for one, else what the row's
   Details show. It names each control they click. */
async function clicksToStart(): Promise<string[] | null> {
  const clicked: string[] = [];
  /* The person waits for a start that runs. */
  const settled = async () => { for (let seconds = 0; running.size > 0 && seconds < 60; seconds += 1) await pass(1_000); };
  const click = async (button: HTMLElement | undefined) => {
    if (button) clicked.push(nameOf(button));
    const pressed = await press(button);
    await settled();
    return pressed;
  };
  await settled();
  while (clicked.length <= 8) {
    if (runs()) return clicked;
    const dialog = screen.queryAllByRole('dialog').at(-1);
    if (await click(dialog?.querySelector<HTMLButtonElement>('button[data-factory-start]:not(:disabled)') ?? find(START))) continue;
    if (dialog && await click(within(dialog).queryAllByRole('checkbox', { name: 'server' }).find(box => box.getAttribute('aria-checked') !== 'true'))) {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
      await pass(SETTLE);
      continue;
    }
    if (named().length === 0 && await click(find(/^Add/))) continue;
    if (await click(dialog && within(dialog).queryAllByRole('tab', { name: /^Before/, selected: false })[0])) continue;
    if (dialog || !await click(find(/^Details/))) return null;
  }
  return null;
}

async function take(step: Step): Promise<void> {
  switch (step.do) {
    case 'sign off': case 'sign off twice': {
      const button = find(START);
      expect(button, 'the sign-off’s button').toBeDefined();
      fireEvent.click(button!);
      if (step.do === 'sign off twice') fireEvent.click(button!);
      return;
    }
    case 'ask opens': return act(async () => opensNext());
    case 'send back': {
      await press(find(/^Send back/));
      const note = screen.getAllByRole('dialog').flatMap(dialog => within(dialog).queryAllByRole('textbox'))[0];
      fireEvent.change(note, { target: { value: 'Try again.' } });
      await pass(10);
      fireEvent.click(find(/^Run .* again/)!);
      return;
    }
    case 'pick': return act(async () => chooseNextPick(state.open_asks[0], step.pick));
    case 'start': {
      const button = find(START);
      if (button) fireEvent.click(button);
      return;
    }
    case 'not now':
      if (!find(/^Not now/) && !find(/^Not now/, 'menuitem')) await press(find(/^Details/));
      await press(find(/^Not now/) ?? find(/^Not now/, 'menuitem'));
      return;
    case 'remove': {
      const button = find(new RegExp(`^Remove ${step.repository}`));
      if (button) fireEvent.click(button);
      return;
    }
    case 'wait': return pass(step.ms);
    case 'world': machine = { ...machine, ...step.now }; return;
    case 'come back': return act(async () => { window.dispatchEvent(new Event('focus')); });
    case 'reload':
      cleanup();
      emptyStores();
      return openWindow();
    case 'coordinator takes off': return act(async () => keepRepositories(named().filter(name => name !== step.repository)));
    case 'first agent works':
      return act(async () => moved('session.state', { sessions: state.sessions.map(session => ({ ...session, state: 'working', group: 'working', line_code: 'working' })) }));
  }
}
async function takeAll(steps: readonly Step[]) {
  for (const step of steps) {
    await take(step);
    /* What the window reads by itself after a step is there by the next one. */
    if (step.do !== 'world' && step.do !== 'wait') await pass(SETTLE);
  }
}

/* An element's words as a person reads them, without its buttons. */
function wordsOf(element: Element, without = 'button, kbd, svg, .sr-only, [hidden]'): string {
  const copy = element.cloneNode(true) as Element;
  copy.querySelectorAll(without).forEach(node => node.remove());
  const walker = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
  const found: string[] = [];
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) found.push(walker.currentNode.textContent.trim());
  return found.join(' ').replace(/\s+/g, ' ');
}
function shows(): string {
  if (runs()) return '';
  const line = screen.queryByRole('region', { name: 'Stage' })?.querySelector('.factory-stage-row__words');
  const rowsOf = (askId: string) => [...document.querySelectorAll(`[data-factory-ask="${askId}"]`)].filter(row => row.closest('[role="dialog"]') === null);
  const rows = savedGo || state.open_asks.some(open => open.ask_id === nextId) ? rowsOf(nextId) : rowsOf(signOffId);
  /* A card that opened by itself asks which repositories the agent needs, and one a row's Start opened lists the warnings it stopped at. */
  const said = screen.queryAllByRole('dialog').flatMap(dialog => [...within(dialog).queryAllByRole('alert'), ...within(dialog).queryAllByText(/^Which repositories/),
    ...dialog.querySelectorAll('.factory-launch-checks__check:is([data-level="warning"], [data-confirm])')]);
  return [...(line ? [line] : []), ...rows, ...said].map(element => wordsOf(element)).filter(Boolean).join(' | ');
}
const takesOff = () => (runs() ? [] : [...new Set(boxes().flatMap(box => within(box).queryAllByRole('button', { name: /^Remove \S+/ }))
  .filter(button => !isOff(button)).map(button => button.getAttribute('aria-label')!.split(' ')[1]))]);

async function run(next: Cell): Promise<Fact> {
  const { kind, from, next: starts, repositories, mode, pick } = next.item;
  state = snapshot({
    open_asks: [ask(signOffId, {
      kind: 'sign_off', source: 'sidecar', project_id: PROJECT, session_id: FIRST, work_item_id: item, opened_seq: 9, answerable_in: ['inbox'], summary: 'The agent is done.',
      handoff: { kind: 'sign_off', flow_agent: from, report_written: true, then: { next_agent: starts, goes_on: null, send_back_to: from,
        next_pick: { ...pick, harness: pick.harness!, launch_mode: pick.launch_mode ?? null } } },
    })],
    sessions: [agent(FIRST, item, { project_id: PROJECT, flow_agent: from, name: from, group: 'needs_you', state: 'needs_you', line_code: 'needs_you' })],
    work_items: [workItem(1, { id: item, project_id: PROJECT, work_kind: kind, flow_step: from, agent_step: 'sign_off', session_ids: [FIRST], mode,
      repositories: repositories.map(repositoryRow) })],
  });
  await openWindow();
  await takeAll(next.before);
  const before = sent.length;
  await takeAll(next.act);
  const fact = { sent: sent.slice(before), agent: runs() ? 'runs' : 'waits', shows: shows(), takesOff: takesOff() } as const;
  if (next.fix) await takeAll([{ do: 'world', now: next.fix }, { do: 'come back' }, { do: 'wait', ms: 60_000 }]);
  return { ...fact, clicks: await clicksToStart() };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  sessionStorage.clear();
  localStorage.clear();
  emptyStores();
  vi.stubGlobal('EventSource', Stream);
  sent = [];
  running = new Set();
  refused = new Map();
  savedGo = null;
  const checks = (read: () => readonly LaunchCheck[]) => async () => {
    await after(machine.checksTake);
    if (machine.checksFail) throw new Error('no answer');
    return read();
  };
  host.preflight.mockReset().mockImplementation(checks(() => machine.checks));
  host.projectChecks.mockReset().mockImplementation(checks(() => machine.projectChecks));
  host.heldSetup.mockReset().mockImplementation(async (askId: string) => {
    while (running.has(askId)) await after(100);
    return refused.get(askId) ?? null;
  });
  host.launch.mockReset().mockImplementation(launch);
  host.readPermission.mockReset().mockImplementation(async ({ harness }: { harness: string }) => (harness === 'codex_tab'
    ? { harness, approvalPolicy: null, sandboxMode: null, defaultPermissions: null, unknown: null, adminFile: null, managed: null, configFile: '~/.codex/config.toml' }
    : { harness: 'claude_code', autoModeDisabled: false, configDirFromEnv: false,
      unreadable: machine.settings === 'unreadable' ? { scope: 'user', problem: 'not_json' } : null }));
  host.previewWorktree.mockReset().mockImplementation(async () => (machine.folder === 'unreadable' ? { kind: 'unreachable' } : { kind: 'ok', value: {
    held_by: machine.folder === 'free' ? null : FIRST, holder_session_id: machine.folder === 'free' ? null : FIRST, holder_busy: machine.folder === 'busy agent',
    holder_background: false, holder_state_since: null, uncommitted: [], ports: {} } }));
  host.checkBranch.mockReset().mockImplementation(async () => {
    const several = (machine.project ?? []).filter(row => row.remote).length > 1;
    const refusal = named().length === 0 && several && SIDECAR_ASKS ? 'no_repository_selected' : null;
    return { ok: true, check: { name: 'fix/login', own: false, refusal, startable: refusal === null, repositories: named().filter(name => machine.dead[name] !== undefined)
      .map(name => ({ resource_id: name, repo: 'mindsdb/' + name, git: machine.dead[name], state: 'unreachable' })) } };
  });
  readProject.mockReset().mockImplementation(async () => {
    if (!machine.project) throw new Error('unreadable');
    return { resources: machine.project.map(({ name, folder, remote }) => ({ kind: 'repository', id: name, name, provider: 'github', connector_name: null, commands: [],
      repository: remote ? 'mindsdb/' + name : null, source_url: remote ? `https://github.com/mindsdb/${name}.git` : null, local_path: folder ? '/work/' + name : null,
      default_branch: 'main' })) };
  });
  /* A request the window gave up on ends then, as fetch's does. */
  vi.mocked(authFetch).mockReset().mockImplementation((url, init) => new Promise((resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
    sidecar(String(url), init).then(resolve, reject);
  }));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const live: Record<string, Fact> = {};
const columns = CAPTURE ? null : { head: read(HEAD), base: read(BASE) };
function read(name: string): Column {
  return JSON.parse(readFileSync(fixture(name), 'utf8')) as Column;
}

/* Whether a column does what the cell must. A hold is caught when no agent
   starts, and no more Starts go out than the cell allows. A free start needs
   no further click, goes out once, and is on the right pick. */
function meets({ must, sends, on, item: { pick } }: Cell, { agent: ends, sent: starts }: Fact): boolean {
  if (must === 'hold') return ends === 'waits' && starts.length <= (sends ?? 0);
  const { model, effort } = on ?? pick;
  return ends === 'runs' && starts.length === (sends ?? 1) && starts.every(start => start.includes(`${model} ${effort}`));
}
function changeOf(row: Cell, base: Fact, head: Fact): Change | 'lost_catch' {
  const kept = meets(row, base);
  if (kept !== meets(row, head)) return row.must === 'hold' ? (kept ? 'lost_catch' : 'new_catch') : kept ? 'new_hold' : 'newly_free';
  const [before, now] = [base, head].map(({ clicks }) => clicks?.length ?? Infinity);
  return now > before ? 'more_clicks' : 'says_why';
}
const same = (one: Fact, other: Fact) => JSON.stringify(one) === JSON.stringify(other);

/* The counts of one column. `held` is of the starts that must stay free, and
   `clicks` is what those took beyond "Start build". `byHand` is the clicks
   from a hold to the agent, once what held it is put right. */
function counts({ cells }: Column) {
  const hold = CELLS.filter(row => row.must === 'hold');
  const open = CELLS.filter(row => row.must === 'free');
  const saying = hold.filter(row => row.says);
  const clicksOf = (rows: readonly Cell[]) => rows.reduce((sum, row) => sum + (cells[row.id].clicks?.length ?? 0), 0);
  return {
    caught: `${hold.filter(row => meets(row, cells[row.id])).length} of ${hold.length}`,
    says: `${saying.filter(row => row.says!.test(cells[row.id].shows)).length} of ${saying.length}`,
    held: `${open.filter(row => cells[row.id].agent === 'waits').length} of ${open.length}`,
    clicks: clicksOf(open),
    neverStart: open.filter(row => cells[row.id].clicks === null).length,
    byHand: clicksOf(hold),
  };
}

describe('the one-click start, both ways', () => {
  it.each(CELLS.map((row, index) => [row.id, index] as const))('%s', async (id, index) => {
    cell = CELLS[index];
    item = workItemUuid(100 + index);
    signOffId = 'sign-off-' + index;
    nextId = 'next-' + index;
    machine = { ...WORLD, ...cell.world };
    live[id] = await run(cell);
    if (columns) expect(live[id]).toEqual(columns.head.cells[id]);
    /* A cell renders the page through minutes of faked time, and one that runs
       out of real time leaves its page in the cells after it. */
  }, 60_000);

  describe.runIf(columns)('the head against the base', () => {
    const { head, base } = columns ?? { head: { commit: '', cells: {} }, base: { commit: '', cells: {} } };
    const ids = CELLS.map(row => row.id);

    it('has each cell once in both columns', () => {
      expect(new Set(ids).size).toBe(ids.length);
      expect(Object.keys(head.cells)).toEqual(ids);
      expect(Object.keys(base.cells)).toEqual(ids);
    });

    it('loses no catch', () => {
      expect(CELLS.filter(row => row.must === 'hold' && !meets(row, head.cells[row.id])).map(row => row.id)).toEqual([]);
    });

    it('keeps every free start free, and says why it holds the others', () => {
      expect(CELLS.filter(row => row.must === 'free' && !meets(row, head.cells[row.id])).map(row => row.id)).toEqual([]);
      expect(CELLS.filter(row => row.says && !row.says.test(head.cells[row.id].shows)).map(row => row.id)).toEqual([]);
    });

    it('explains each change by its kind, and explains nothing else', () => {
      const changes = CELLS.flatMap(row => {
        const [before, now] = [base.cells[row.id], head.cells[row.id]];
        return same(before, now) ? [] : [[row.id, changeOf(row, before, now)]];
      });
      expect(CELLS.flatMap(row => (row.changed ? [[row.id, WHY[row.changed].change]] : []))).toEqual(changes);
    });

    it('counts what each build does', () => {
      expect(counts(base)).toEqual({ caught: '69 of 71', says: '65 of 69', held: '0 of 56', clicks: 0, neverStart: 0, byHand: 85 });
      expect(counts(head)).toEqual({ caught: '71 of 71', says: '69 of 69', held: '0 of 56', clicks: 0, neverStart: 0, byHand: 91 });
    });
  });

  afterAll(() => {
    if (!CAPTURE) return;
    mkdirSync(join(__dirname, 'fixtures'), { recursive: true });
    writeFileSync(fixture(CAPTURE), JSON.stringify({ commit: CAPTURE, cells: live } satisfies Column, null, 2) + '\n');
  });
});
