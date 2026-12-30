import { render as renderBare, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { authFetch } from '../../api';
import { shiftShortcut } from '../../lib/shortcutLabel';
import { folderLevelAnswer, leftForFolderTree } from './folderTreeFixtures';
import { ToastProvider } from '../../components/ui/Toast';
import { onPageUpdateRequest, type PageUpdateTarget } from '../start/pageUpdateStart';
import { FactoryLibrary } from './FactoryLibrary';
import { canUpdateWithAgent, defaultPreferences, type PageKind, type PageSummary } from './pages';

vi.mock('../../api', async importOriginal => ({
  ...await importOriginal<typeof import('../../api')>(),
  authFetch: vi.fn(),
  BASE: 'http://localhost/api/v1',
}));

/* The Library's stream, which these tests never feed. */
class Stream extends EventTarget {
  close = vi.fn();
}

const project = { id: 'auth', name: 'Auth' };
const findings: PageSummary = {
  page_id: 'pg_0123456789abcdef0123456789abcdef', project_id: 'auth', project_name: 'Auth', kind: 'findings',
  title: 'The [retry] race', path: 'findings/2026-12-03-the-retry-race.md', work_item_id: '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f',
  work_item_title: 'Fix login', writer_session_id: 'start-12', writer_flow_agent: 'start_work',
  read_at: null, asked: null, head_version: 1, updated_at: '2026-12-03T11:10:00Z', trashed_at: null,
  file_missing: false,
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
/* The app mounts one ToastProvider above the Library, which shows Archive's Undo. */
const render = (ui: ReactElement) => renderBare(ui, { wrapper: ToastProvider });

/* The sidecar's Library routes for `pages`. */
function sidecar(pages: PageSummary[]) {
  vi.mocked(authFetch).mockImplementation(async (url, options = {}) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/state')) return json({ epoch: 5, as_of_seq: 7 });
    if (pathname.endsWith('/preferences')) return json(defaultPreferences);
    const level = folderLevelAnswer(pages, url);
    if (level) return level;
    if (pathname.endsWith('/pages')) return json({ pages: pages.filter(row => !leftForFolderTree(row, new URL(url).searchParams)) });
    const [, id, mark] = pathname.match(/\/pages\/([^/]+)(?:\/(read|unread))?$/) ?? [];
    if (mark && options.method === 'POST') return new Response(null, { status: 204 });
    const page = pages.find(row => row.page_id === id);
    return page ? json({ ...page, version: page.head_version, body_markdown: 'The retry race.', file_state: 'ok' })
      : json({}, 404);
  });
}

let requested: PageUpdateTarget[] = [];
let stopListening = () => {};
beforeEach(() => {
  vi.stubGlobal('EventSource', Stream);
  requested = [];
  stopListening = onPageUpdateRequest(target => { requested.push(target); });
});
afterEach(() => {
  stopListening();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

/* Every request the window sent other than reads and read marks, such as a
   move to Archived. */
function writes() {
  return vi.mocked(authFetch).mock.calls.filter(([url, options]) =>
    options?.method && !/\/pages\/[^/]+\/read$/.test(new URL(url).pathname));
}

const expected: PageUpdateTarget = {
  pageId: findings.page_id, projectId: 'auth', address: '[The \\[retry\\] race](library:' + findings.page_id + ')',
};

it('asks for the Start box from the page’s menu with the address Copy address copies, and sends nothing', async () => {
  const user = userEvent.setup();
  sidecar([findings]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await user.click(await screen.findByRole('button', { name: findings.title }));
  await screen.findByText('The retry race.');
  await user.click(screen.getByRole('button', { name: 'More actions' }));
  const menu = await screen.findByRole('menu');
  expect(within(menu).getAllByRole('menuitem').map(item => item.textContent)).toEqual([
    'Remind me laterZ', 'Update it with an agent', 'Copy address', 'View Markdown' + shiftShortcut('M'), 'Archive',
  ]);
  await user.click(within(menu).getByRole('menuitem', { name: 'Update it with an agent' }));
  expect(requested).toEqual([expected]);
  expect(writes()).toEqual([]);
  await user.click(screen.getByRole('button', { name: 'More actions' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Copy address' }));
  expect(await navigator.clipboard.readText()).toBe(expected.address);
});

it('asks for the Start box from a row’s menu by keyboard, and sends nothing', async () => {
  const user = userEvent.setup();
  sidecar([findings]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  const trigger = await screen.findByRole('button', { name: 'Page actions · ' + findings.title });
  trigger.focus();
  await user.keyboard('{Enter}');
  const menu = await screen.findByRole('menu');
  expect(within(menu).getAllByRole('menuitem').map(item => item.textContent)).toEqual([
    'Remind me laterZ', 'Update it with an agent', 'Copy address', 'Archive',
  ]);
  /* The menu opens on its first item, Remind me later, as E-Actions orders it. */
  await waitFor(() => expect(within(menu).getByRole('menuitem', { name: /Remind me later/ })).toHaveFocus());
  await user.keyboard('{ArrowDown}');
  await waitFor(() => expect(within(menu).getByRole('menuitem', { name: 'Update it with an agent' })).toHaveFocus());
  await user.keyboard('{Enter}');
  expect(requested).toEqual([expected]);
  expect(writes()).toEqual([]);
  /* The row stays in the list, and its title still opens the page. */
  expect(screen.getByRole('button', { name: findings.title })).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: findings.title })).not.toBeInTheDocument();
});

it('offers Update in the row’s menu while Cowork is offline, and holds Archive back', async () => {
  const user = userEvent.setup();
  sidecar([findings]);
  const view = render(<FactoryLibrary projects={[project]} serverOnline />);
  await screen.findByRole('button', { name: 'Page actions · ' + findings.title });
  view.rerender(<FactoryLibrary projects={[project]} serverOnline={false} />);
  await user.click(screen.getByRole('button', { name: 'Page actions · ' + findings.title }));
  const menu = await screen.findByRole('menu');
  expect(within(menu).getByRole('menuitem', { name: /Remind me later/ })).toHaveAttribute('aria-disabled', 'true');
  expect(within(menu).getByRole('menuitem', { name: 'Archive' })).toHaveAttribute('aria-disabled', 'true');
  await user.click(within(menu).getByRole('menuitem', { name: 'Update it with an agent' }));
  expect(requested).toEqual([expected]);
  expect(writes()).toEqual([]);
});

it.each([
  ['readme', false], ['context', false], ['state', false], ['log', false], ['source', true],
] as const)('offers no update on a %s page, in its row or its menu (Archive: %s)', async (kind, deletable) => {
  const user = userEvent.setup();
  const page = { ...findings, kind, title: 'A ' + kind + ' page', read_at: '2026-12-03T12:00:00Z' };
  sidecar([page]);
  render(<FactoryLibrary projects={[project]} serverOnline />);
  await user.click(await screen.findByRole('button', { name: 'Page actions · ' + page.title }));
  const rowItems = ['Remind me laterZ', 'Mark unread', 'Copy address'];
  expect(within(await screen.findByRole('menu')).getAllByRole('menuitem').map(item => item.textContent))
    .toEqual(deletable ? [...rowItems, 'Archive'] : rowItems);
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
  await user.click(screen.getByRole('button', { name: page.title }));
  await screen.findByText('The retry race.');
  await user.click(screen.getByRole('button', { name: 'More actions' }));
  const menu = await screen.findByRole('menu');
  const pageItems = [...rowItems, 'View Markdown' + shiftShortcut('M')];
  expect(within(menu).getAllByRole('menuitem').map(item => item.textContent))
    .toEqual(deletable ? [...pageItems, 'Archive'] : pageItems);
  expect(requested).toEqual([]);
});

it('offers an update on the nine analysis kinds only', () => {
  const kinds = {
    findings: true, plan: true, design: true, how_to: true, learned: true, explainer: true, architecture: true,
    security: true, bill_of_materials: true,
    answer: false, readme: false, context: false, state: false, log: false, source: false, image: false, user_story: false, resume: false,
  } satisfies Record<PageKind, boolean>;
  for (const [kind, offered] of Object.entries(kinds)) expect([kind, canUpdateWithAgent(kind as PageKind)]).toEqual([kind, offered]);
});
