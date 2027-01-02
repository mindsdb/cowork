import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildEntries } from '../inbox/inboxModel';
import { agent, snapshot, workItem, workItemUuid } from '../inbox/inboxFixtures';
import { useInboxEntries, useInboxSnapshot } from '../inbox/inboxSnapshot';
import { useWorkItemOpener } from '../inbox/workItemOpener';
import type { OpenLibraryTab } from '../library/LibraryPage';
import type { PageDetail } from '../library/pages';
import { FactoryViewContent } from './FactoryViewContent';

const agentsView = vi.hoisted(() => vi.fn<(props: { models?: unknown }) => null>(() => null));
/* The snapshot each view reads, which turns a session name into a kind. */
const viewSnapshot = vi.hoisted(() => vi.fn<(value: unknown) => void>());
vi.mock('../agents/FactoryAgentsView', () => ({
  FactoryAgentsView: (props: { models?: unknown }) => {
    viewSnapshot(useInboxSnapshot());
    return agentsView(props);
  },
}));
function ReadsSnapshot() {
  viewSnapshot(useInboxSnapshot());
  return null;
}
vi.mock('../agent/FactoryAgentTab', () => ({ FactoryAgentTab: () => <ReadsSnapshot /> }));
type CoordinatorProps = { onOpenMemories?: () => void; projectId?: string };
const coordinatorPage = vi.hoisted(() => vi.fn<(props: CoordinatorProps) => null>(() => null));
const noProjectPage = vi.hoisted(() => vi.fn<(props: CoordinatorProps) => null>(() => null));
vi.mock('../coordinator/CoordinatorPage', () => ({
  CoordinatorPage: (props: CoordinatorProps) => {
    viewSnapshot(useInboxSnapshot());
    return coordinatorPage(props);
  },
  CoordinatorNoProject: (props: CoordinatorProps) => {
    viewSnapshot(useInboxSnapshot());
    return noProjectPage(props);
  },
}));
/* The Inbox draws only where a test reads its page. */
const inboxDraws = vi.hoisted(() => ({ current: false }));
vi.mock('../inbox/FactoryInbox', async actual => {
  const { FactoryInboxMain, ...rest } = await actual<typeof import('../inbox/FactoryInbox')>();
  return { ...rest, FactoryInboxMain: (props: ComponentProps<typeof FactoryInboxMain>) =>
    inboxDraws.current ? <FactoryInboxMain {...props} /> : <ReadsSnapshot /> };
});
/* The Library list, which reads the Inbox's entries for its group bars' dots, and opens pages and work items. */
const libraryEntries = vi.hoisted(() => vi.fn<(entries: unknown) => void>());
/* A Library page, which reads the send whose thread it opens in view. */
const projectLibrary = vi.hoisted(() => vi.fn<(props: { workspacePage?: { sendId?: string; line?: number } }) => null>(() => null));
vi.mock('../library/FactoryLibrary', () => ({
  ProjectLibrary: projectLibrary,
  FactoryLibraryWindow: ({ onOpenPage }: { onOpenPage: OpenLibraryTab }) => {
    libraryEntries(useInboxEntries());
    viewSnapshot(useInboxSnapshot());
    const openWorkItem = useWorkItemOpener();
    const page = { page_id: 'pg_one', work_item_id: 'w40', work_item_title: 'Dropped work' } as PageDetail;
    return <>
      <button onClick={() => openWorkItem?.('w40', 'Dropped work')}>Named item</button>
      <button onClick={() => openWorkItem?.('w41', null)}>Unnamed item</button>
      <button onClick={() => onOpenPage({ id: 'pg_one' }, page)}>Linked page</button>
    </>;
  },
}));

it('hands Agents the composer catalog, which names an Anton agent’s model', () => {
  const models = [{ id: 'gpt-sol-6-1', name: 'GPT-6.1 Sol' }];
  const props = {
    route: { kind: 'agents' }, context: { viewKey: 'agents', visible: true, active: true, back: vi.fn(), open: vi.fn() },
    inbox: { latest: [], load: {} }, keysActive: true, storeKey: 'one', serverOnline: true, models,
    projectName: () => undefined, onOutcome: vi.fn(),
  } as unknown as ComponentProps<typeof FactoryViewContent>;
  render(<FactoryViewContent {...props} />);
  expect(agentsView.mock.calls[0][0]).toMatchObject({ models });
});

it('hands a Library page step’s send to the page, so it opens with that thread in view', () => {
  const route = { kind: 'page', id: 'pg_one', sendId: 'snd_' + 'a'.repeat(32) };
  const detail = { page_id: 'pg_one', project_id: 'auth', project_name: 'Auth', title: 'Login flake', work_item_id: null };
  const props = {
    route, context: { viewKey: 'page:pg_one', visible: true, active: true, back: vi.fn(), open: vi.fn(), pageOpen: 0 },
    inbox: { latest: [], load: { snapshot: { epoch: 1, left_out: [] } } }, keysActive: true, storeKey: 'one', serverOnline: true,
    requests: { pageSeed: () => detail, forgetSeed: vi.fn(), readingPositions: new Map() },
    projectName: () => undefined, onOutcome: vi.fn(),
  } as unknown as ComponentProps<typeof FactoryViewContent>;
  render(<FactoryViewContent {...props} />);
  expect(projectLibrary.mock.calls.at(-1)![0].workspacePage).toMatchObject({ sendId: route.sendId });
});

it("opens a work item and its page from the Library with the item's title, which the window's list can lack", async () => {
  const open = vi.fn();
  const props = {
    route: { kind: 'library' }, context: { viewKey: 'library', visible: true, active: true, back: vi.fn(), open },
    inbox: { latest: [], load: { snapshot: null } }, keysActive: true, storeKey: 'one', serverOnline: true,
    requests: { seedPage: vi.fn() }, projectName: () => undefined, onOutcome: vi.fn(),
  } as unknown as ComponentProps<typeof FactoryViewContent>;
  render(<FactoryViewContent {...props} />);
  for (const name of ['Named item', 'Unnamed item', 'Linked page']) await userEvent.click(screen.getByRole('button', { name }));
  expect(open.mock.calls).toEqual([
    [{ kind: 'workItem', id: 'w40', title: 'Dropped work' }],
    [{ kind: 'workItem', id: 'w41' }],
    [{ kind: 'page', id: 'pg_one', workItemId: 'w40', workItemTitle: 'Dropped work' }],
  ]);
});

it("hands the Library list the entries the Inbox already built, which its group bars' dots read", () => {
  const latest = buildEntries(snapshot({ work_items: [workItem(1, { state: 'done' })] }));
  const props = {
    route: { kind: 'library' }, context: { viewKey: 'library', visible: true, active: true, back: vi.fn(), open: vi.fn() },
    inbox: { latest, load: { snapshot: null } }, keysActive: true, storeKey: 'one', serverOnline: true,
    projectName: () => undefined, onOutcome: vi.fn(),
  } as unknown as ComponentProps<typeof FactoryViewContent>;
  render(<FactoryViewContent {...props} />);
  expect(libraryEntries).toHaveBeenLastCalledWith(latest);
});

it('hands the coordinator its way to Memories, which its rule cards open', () => {
  const onOpenMemories = vi.fn();
  const props = {
    route: { kind: 'coordinator', projectId: 'p1' }, context: { viewKey: 'coordinator', visible: true, active: true, back: vi.fn(), open: vi.fn() },
    inbox: { latest: [], load: { snapshot: null } }, keysActive: true, storeKey: 'one', serverOnline: true,
    projectName: () => undefined, onOpenMemories, onOutcome: vi.fn(), startProps: { projects: [] },
  } as unknown as ComponentProps<typeof FactoryViewContent>;
  render(<FactoryViewContent {...props} />);
  expect(coordinatorPage.mock.calls[0][0].onOpenMemories).toBe(onOpenMemories);
});

describe("the coordinator's page and its project", () => {
  const projects = [{ id: 'p1', name: 'general' }, { id: 'p2', name: 'auth' }];
  const coordinatorView = (route: { kind: 'coordinator'; projectId?: string }, canOpenCoordinator?: (id: string) => boolean) => {
    const open = vi.fn();
    const props = {
      route, context: { viewKey: 'coordinator', visible: true, active: true, back: vi.fn(), open },
      inbox: { latest: [], load: { snapshot: null } }, keysActive: true, storeKey: 'one', serverOnline: true,
      projectName: () => undefined, onOutcome: vi.fn(), startProps: { projects }, canOpenCoordinator,
    } as unknown as ComponentProps<typeof FactoryViewContent>;
    const view = render(<FactoryViewContent {...props} />);
    return { ...view, open };
  };
  beforeEach(() => {
    localStorage.clear();
    coordinatorPage.mockClear();
    noProjectPage.mockClear();
  });

  it.each([
    ['names no project', { kind: 'coordinator' as const }, undefined],
    ['names a project Cowork cannot run', { kind: 'coordinator' as const, projectId: 'gone' }, (id: string) => id !== 'gone'],
  ])('asks for a project when the route %s, never drawing a blank pane', (_, route, canOpen) => {
    coordinatorView(route, canOpen);
    expect(coordinatorPage).not.toHaveBeenCalled();
    expect(noProjectPage).toHaveBeenCalled();
  });

  it("shows the route's project's coordinator, and offers no picker of its own", () => {
    coordinatorView({ kind: 'coordinator', projectId: 'p1' }, () => true);
    const page = coordinatorPage.mock.calls[0][0];
    expect(page.projectId).toBe('p1');
    expect(page).not.toHaveProperty('projects');
    expect(page).not.toHaveProperty('onPickProject');
  });
});

describe("a work item's page with no item to show", () => {
  beforeEach(() => { inboxDraws.current = true; });
  afterEach(() => { inboxDraws.current = false; });
  const ID = workItemUuid(1);
  function show(load: object) {
    const back = vi.fn();
    const onOutcome = vi.fn();
    const route = { kind: 'workItem', id: ID };
    const props = {
      route, context: { viewKey: 'item', visible: true, active: true, back, open: vi.fn() },
      inbox: { latest: [], entries: [], asks: [], view: { kind: 'item', id: ID },
        load: { snapshot: null, loading: false, failed: false, stale: false, retry: vi.fn(), ...load } },
      keysActive: true, storeKey: 'one', serverOnline: true, projectName: () => undefined, startProps: {}, onOutcome,
    } as unknown as ComponentProps<typeof FactoryViewContent>;
    const { container } = render(<FactoryViewContent {...props} />);
    return { back, onOutcome, route, container };
  }
  const actions = () => screen.getAllByRole('button').map(button => button.textContent);

  it('says a failed load once, with one Retry and one Back beside it', async () => {
    const line = 'Couldn’t load this work item.';
    const retry = vi.fn();
    const { back, onOutcome, route, container } = show({ failed: true, retry });
    expect(screen.getAllByText(line)).toHaveLength(1);
    expect(actions()).toEqual(['Retry', 'Back']);
    /* The page itself holds both, so they keep its side margin. */
    expect(container.children).toHaveLength(1);
    expect(onOutcome).toHaveBeenCalledWith(route, { outcome: 'error' });
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(retry).toHaveBeenCalledOnce();
    await userEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(back).toHaveBeenCalledOnce();
  });

  /* A lean read leaves dropped work items out, so the page waits for the
     read that asks for them before it calls the item gone. */
  it('waits on a work item a read that left out the dropped ones lacks, and calls it missing only once they come', () => {
    const view = show({ snapshot: { ...snapshot(), left_out: ['dropped'] } });
    expect(screen.getByRole('heading', { name: 'Loading the Inbox…' })).toBeVisible();
    expect(view.onOutcome).not.toHaveBeenCalled();
  });

  it('keeps Retry and Back under the title of a work item the Inbox leaves out', () => {
    const { onOutcome, route, container } = show({ snapshot: snapshot() });
    expect(screen.getByRole('heading', { name: 'This work item isn’t in the Inbox.' })).toBeVisible();
    expect(within(container.firstElementChild as HTMLElement).getAllByRole('button').map(button => button.textContent)).toEqual(['Retry', 'Back']);
    expect(container.children).toHaveLength(1);
    expect(onOutcome).toHaveBeenCalledWith(route, { outcome: 'missing' });
  });
});

it.each([
  { kind: 'inbox' }, { kind: 'workItem', id: 'wi_1' }, { kind: 'agents' }, { kind: 'agent', id: 'review' },
  { kind: 'coordinator', projectId: 'auth' }, { kind: 'library' },
])('hands the $kind view the Inbox snapshot, which names an agent by its kind', route => {
  const current = snapshot({ sessions: [agent('build', null, { name: 'build-8cb51212' })] });
  const props = {
    route, context: { viewKey: route.kind, visible: true, active: true, back: vi.fn(), open: vi.fn() },
    inbox: { latest: [], view: { kind: 'list' }, load: { snapshot: current } }, keysActive: true, storeKey: 'one', serverOnline: true,
    projectName: () => undefined, startProps: {}, onOutcome: vi.fn(),
  } as unknown as ComponentProps<typeof FactoryViewContent>;
  viewSnapshot.mockClear();
  render(<FactoryViewContent {...props} />);
  expect(viewSnapshot).toHaveBeenLastCalledWith(current);
});
