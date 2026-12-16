import { render } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { expect, it, vi } from 'vitest';
import { buildEntries } from '../inbox/inboxModel';
import { agent, snapshot, workItem } from '../inbox/inboxFixtures';
import { useInboxEntries, useInboxSnapshot } from '../inbox/inboxSnapshot';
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
vi.mock('../coordinator/CoordinatorPage', () => ({ CoordinatorPage: () => <ReadsSnapshot /> }));
vi.mock('../inbox/FactoryInbox', async actual => ({
  ...await actual<typeof import('../inbox/FactoryInbox')>(), FactoryInboxMain: () => <ReadsSnapshot />,
}));
/* The Library list, which reads the Inbox's entries for its group bars' dots. */
const libraryEntries = vi.hoisted(() => vi.fn<(entries: unknown) => void>());
/* A Library page, which reads the send whose thread it opens in view. */
const projectLibrary = vi.hoisted(() => vi.fn<(props: { workspacePage?: { sendId?: string; line?: number } }) => null>(() => null));
vi.mock('../library/FactoryLibrary', () => ({
  ProjectLibrary: projectLibrary,
  FactoryLibraryWindow: () => {
    libraryEntries(useInboxEntries());
    viewSnapshot(useInboxSnapshot());
    return null;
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
    inbox: { latest: [], load: { snapshot: { epoch: 1 } } }, keysActive: true, storeKey: 'one', serverOnline: true,
    requests: { pageSeed: () => detail, forgetSeed: vi.fn(), readingPositions: new Map() },
    projectName: () => undefined, onOutcome: vi.fn(),
  } as unknown as ComponentProps<typeof FactoryViewContent>;
  render(<FactoryViewContent {...props} />);
  expect(projectLibrary.mock.calls.at(-1)![0].workspacePage).toMatchObject({ sendId: route.sendId });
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
