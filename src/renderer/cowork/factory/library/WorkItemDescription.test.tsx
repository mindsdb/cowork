import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { authFetch } from '../../api';
/* The session loads the editor as its own chunk. Loading it here first keeps
   that load out of each test's wait for the editor. */
import '../../components/markdown/livePreviewEditor';
import { WorkItemDescription } from './LibraryPage';
import { clearPageDraft, flushPageDrafts } from './pageDraft';
import type { PageActor, PageSave, PageSummary, PageVersion } from './pages';
import { versionListOf } from './versionListFixtures';

vi.mock('../../api', async importOriginal => ({
  ...await importOriginal<typeof import('../../api')>(),
  authFetch: vi.fn(),
  BASE: 'http://localhost/api/v1',
}));
// The diagram's bundle never loads here, so the reader shows the diagram's box with its source.
vi.mock('./mermaid/bundle', () => ({ loadMermaidBundle: () => new Promise(() => {}) }));

const CREATED = '2026-12-06T20:00:00Z';
const BUILD: PageActor = { kind: 'session', id: 'build-12a' };
const YOU: PageActor = { kind: 'user', id: 'owner' };
/* Each test opens its own note: the window remembers the versions it saved of each page. */
const PAGE_IDS = ['description-mermaid', 'description-link', 'description-relative'];

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

afterEach(async () => {
  /* Closing an editor can save, so it meets this test's sidecar. */
  cleanup();
  await new Promise(resolve => { setTimeout(resolve, 0); });
  for (const id of PAGE_IDS) clearPageDraft(id);
  flushPageDrafts();
  localStorage.clear();
  vi.resetAllMocks();
});

function noteOf(pageId: string): PageSummary {
  return {
    page_id: pageId, project_id: 'auth', project_name: 'Auth', kind: 'user_story', title: 'Fix login',
    path: `note/2026-12-06-fix-login-${pageId}.md`, work_item_id: '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f',
    work_item_title: 'Fix login', writer_session_id: null, writer_flow_agent: null, read_at: null, asked: null,
    head_version: 1, updated_at: CREATED, trashed_at: null, file_missing: false,
  };
}

interface StoredVersion {
  version: number;
  body: string;
  actor: PageActor;
}

/* The sidecar's page, version list, version and save routes for one note,
   whose versions hold `bodies` in order. It records each save the window
   posts, without its id. */
function sidecar(page: PageSummary, bodies: string[]) {
  const versions: StoredVersion[] = bodies.map((body, index) => ({ version: index + 1, body, actor: BUILD }));
  const saves: Omit<PageSave, 'save_id'>[] = [];
  const head = () => versions[versions.length - 1];
  const listed = (stored: StoredVersion): PageVersion => ({
    page_id: page.page_id, version: stored.version, sha256: 'sha-' + stored.version,
    base_version: stored.version > 1 ? stored.version - 1 : null, actor: stored.actor, summary: null,
    restored_from: null, created_at: CREATED,
  });
  vi.mocked(authFetch).mockImplementation(async (url, options = {}) => {
    const [, id, list, number] = new URL(url).pathname.match(/\/pages\/([^/]+)(\/versions(?:\/(\d+))?)?$/) ?? [];
    if (id !== page.page_id) return json({ detail: 'not_found' }, 404);
    if (list && options.method === 'POST') {
      const { save_id: saveId, ...save }: PageSave = JSON.parse(String(options.body));
      expect(saveId).toMatch(/^[0-9a-f-]{36}$/);
      saves.push(save);
      versions.push({ version: head().version + 1, body: save.body_markdown, actor: YOU });
      return json({ page_id: id, version: head().version, concurrent_with: null }, 201);
    }
    if (number) {
      const stored = versions.find(row => row.version === Number(number));
      return stored ? json({ ...listed(stored), body_markdown: stored.body }) : json({}, 404);
    }
    if (list) return json(versionListOf(versions.map(listed).reverse()));
    return json({ ...page, head_version: head().version, version: head().version, body_markdown: head().body, file_state: 'ok' });
  });
  return { saves };
}

/* The bundle never loads here, so this pins the route to the diagram's box,
   not the drawing. */
it("routes a mermaid fence in the Description to the diagram's box", async () => {
  const flow = 'flowchart LR\n  A --> B';
  sidecar(noteOf('description-mermaid'), [['The flow:', '', '```mermaid', flow, '```'].join('\n')]);
  const { container } = render(<WorkItemDescription notesPageId="description-mermaid" onOpenPage={vi.fn()} />);
  await waitFor(() => expect(container.querySelector('[data-mermaid-source]')).not.toBeNull());
  expect(container.querySelector('[data-mermaid-source]')?.getAttribute('data-mermaid-source')).toContain('A --> B');
  expect(screen.getByText('The flow:')).toBeVisible();
});

it('opens a linked page whose first read the sidecar refuses in its own tab, with no line about the link', async () => {
  const user = userEvent.setup();
  sidecar(noteOf('description-link'), ['See [the notes](library:unread-notes).']);
  const note = vi.mocked(authFetch).getMockImplementation()!;
  /* A file the listing found, which Cowork can't keep as version 1. */
  vi.mocked(authFetch).mockImplementation(async (url, options) => url.endsWith('/pages/unread-notes')
    ? json({ detail: { error: 'page_file_not_text' } }, 409) : note(url, options));
  const onOpenPage = vi.fn();
  render(<WorkItemDescription notesPageId="description-link" onOpenPage={onOpenPage} />);
  await user.click(await screen.findByRole('link', { name: 'the notes' }));
  await waitFor(() => expect(onOpenPage).toHaveBeenCalledOnce());
  expect(onOpenPage).toHaveBeenCalledWith({ id: 'unread-notes' });
  expect(onOpenPage.mock.calls[0]).toHaveLength(1);
  expect(screen.queryByText("Couldn't open this page")).toBeNull();
});

it('opens the page a relative link leads to in its own tab when the sidecar refuses its first read', async () => {
  const user = userEvent.setup();
  sidecar(noteOf('description-relative'), ['See [the notes](notes.md).']);
  const note = vi.mocked(authFetch).getMockImplementation()!;
  const unread: PageSummary = {
    ...noteOf('unread-notes'), kind: 'findings', title: 'notes.md', path: 'note/notes.md', head_version: 0,
  };
  vi.mocked(authFetch).mockImplementation(async (url, options) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/library/pages')) return json({ pages: [unread], watcher_stopped: false });
    if (pathname.endsWith('/pages/unread-notes')) return json({ detail: { error: 'page_file_not_text' } }, 409);
    return note(url, options);
  });
  const onOpenPage = vi.fn();
  render(<WorkItemDescription notesPageId="description-relative" onOpenPage={onOpenPage} />);
  await user.click(await screen.findByRole('link', { name: 'the notes' }));
  await waitFor(() => expect(onOpenPage).toHaveBeenCalledOnce());
  expect(onOpenPage).toHaveBeenCalledWith({ id: 'unread-notes' });
  expect(screen.queryByText("Couldn't open this page")).toBeNull();
});
