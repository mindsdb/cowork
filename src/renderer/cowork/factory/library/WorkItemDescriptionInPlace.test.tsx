import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { EditorView } from '@codemirror/view';
import { afterEach, expect, it, vi } from 'vitest';
import { authFetch } from '../../api';
/* The session loads the editor as its own chunk. Loading it here first keeps
   that load out of each test's wait for the editor. */
import '../../components/markdown/MarkdownEditor';
import { WorkItemDescription } from './LibraryPage';
import { clearPageDraft, flushPageDrafts } from './pageDraft';
import type { PageActor, PageFileState, PageSave, PageSummary, PageVersion } from './pages';

vi.mock('../../api', async importOriginal => ({
  ...await importOriginal<typeof import('../../api')>(),
  authFetch: vi.fn(),
  BASE: 'http://localhost/api/v1',
}));

const CREATED = '2026-12-06T20:00:00Z';
const BUILD: PageActor = { kind: 'session', id: 'build-12a' };
const YOU: PageActor = { kind: 'user', id: 'owner' };
/* The in-place pause (IN_PLACE_IDLE_MS) and the Description's own (DRAFT_IDLE_MS). */
const IN_PLACE_IDLE_MS = 1500;
const DRAFT_IDLE_MS = 120_000;
/* Each test opens its own note: the window remembers the versions it saved of each page. */
const PAGE_IDS = ['in-place-saves', 'in-place-off', 'in-place-read-only', 'in-place-focus', 'in-place-follows', 'in-place-typed'];

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

afterEach(async () => {
  vi.useRealTimers();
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
    page_id: pageId, project_id: 'auth', project_name: 'Auth', kind: 'note', title: 'Fix login',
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
   whose versions hold `bodies` in order and whose file is in `fileState`.
   It records each save the window posts to the versions route, which
   savePageVersion() posts to, without its id. `write` saves a version as the
   note's agent, on the head. */
function sidecar(page: PageSummary, bodies: string[], fileState: PageFileState = 'ok') {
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
    if (list) return json({ versions: versions.map(listed).reverse() });
    return json({ ...page, head_version: head().version, version: head().version, body_markdown: head().body, file_state: fileState });
  });
  return {
    saves,
    write: (body: string) => { versions.push({ version: head().version + 1, body, actor: BUILD }); },
  };
}

async function openEditor(): Promise<EditorView> {
  await screen.findByRole('textbox', { name: 'Markdown' }, { timeout: 3000 });
  const dom = document.querySelector<HTMLElement>('.cm-editor');
  const view = dom ? EditorView.findFromDOM(dom) : null;
  if (!view) throw new Error('No editor view is mounted.');
  return view;
}

function append(view: EditorView, text: string) {
  act(() => view.dispatch({ changes: { from: view.state.doc.length, insert: text }, userEvent: 'input.type' }));
}

/* Lets the opening's waits and reads answer, so an editor that would open by
   itself has opened. */
async function settle() {
  await act(() => new Promise(resolve => { setTimeout(resolve, 50); }));
}

/* Runs the fake clock `ms` on, then runs the timers a save's request starts. */
async function advance(ms: number) {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}

it('opens in place with no click, and saves a typed line once after the short pause', async () => {
  const state = sidecar(noteOf('in-place-saves'), ['First line.']);
  render(<WorkItemDescription notesPageId="in-place-saves" onOpenPage={vi.fn()} inPlace />);
  const view = await openEditor();
  expect(screen.getByRole('textbox', { name: 'Markdown' }).closest('section')).toHaveClass('library-in-place');
  expect(screen.queryByRole('button', { name: 'click to edit' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Done' })).toBeNull();

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  append(view, '\nA typed line.');
  await advance(IN_PLACE_IDLE_MS - 1);
  expect(state.saves).toEqual([]);
  await advance(1);
  await advance(100);
  vi.useRealTimers();
  await waitFor(() => expect(state.saves).toEqual([{ base_version: 1, body_markdown: 'First line.\nA typed line.' }]));
  expect(await screen.findByText('Saved, version 2')).toBeInTheDocument();

  /* Another pause with nothing typed saves nothing more. */
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  await advance(DRAFT_IDLE_MS);
  vi.useRealTimers();
  await settle();
  expect(state.saves).toHaveLength(1);
});

it('keeps Edit and the two-minute pause without inPlace', async () => {
  const user = userEvent.setup();
  const state = sidecar(noteOf('in-place-off'), ['First line.']);
  render(<WorkItemDescription notesPageId="in-place-off" onOpenPage={vi.fn()} />);
  await screen.findByText('First line.');
  await settle();
  expect(screen.queryByRole('textbox', { name: 'Markdown' })).toBeNull();
  expect(screen.getByText('First line.').closest('section')).not.toHaveClass('library-in-place');

  await user.click(screen.getByRole('button', { name: 'click to edit' }));
  const view = await openEditor();
  expect(screen.getByRole('button', { name: 'Done' })).toBeVisible();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  append(view, '\nA typed line.');
  await advance(IN_PLACE_IDLE_MS);
  expect(state.saves).toEqual([]);
  await advance(DRAFT_IDLE_MS - IN_PLACE_IDLE_MS - 1);
  expect(state.saves).toEqual([]);
  await advance(1);
  await advance(100);
  vi.useRealTimers();
  await waitFor(() => expect(state.saves).toEqual([{ base_version: 1, body_markdown: 'First line.\nA typed line.' }]));
});

it('opens no editor on a read-only file, and keeps its line', async () => {
  const user = userEvent.setup();
  sidecar(noteOf('in-place-read-only'), ['First line.'], 'link');
  render(<WorkItemDescription notesPageId="in-place-read-only" onOpenPage={vi.fn()} inPlace />);
  expect(await screen.findByText(/This file is a link/)).toBeVisible();
  await settle();
  expect(screen.queryByRole('textbox', { name: 'Markdown' })).toBeNull();
  await user.click(screen.getByText('First line.'));
  await settle();
  expect(screen.queryByRole('textbox', { name: 'Markdown' })).toBeNull();
});

it('takes no focus as it opens', async () => {
  sidecar(noteOf('in-place-focus'), ['First line.']);
  render(<>
    <button type="button">Terminal</button>
    <WorkItemDescription notesPageId="in-place-focus" onOpenPage={vi.fn()} inPlace />
  </>);
  const terminal = screen.getByRole('button', { name: 'Terminal' });
  act(() => terminal.focus());
  await openEditor();
  await settle();
  expect(terminal).toHaveFocus();
});

it('shows an agent’s newer version in place, with no newer line, while nothing is unsaved', async () => {
  const state = sidecar(noteOf('in-place-follows'), ['First line.']);
  const { rerender } = render(<WorkItemDescription notesPageId="in-place-follows" onOpenPage={vi.fn()} inPlace />);
  const view = await openEditor();
  state.write('First line.\nThe agent’s line.');
  rerender(<WorkItemDescription notesPageId="in-place-follows" onOpenPage={vi.fn()} inPlace fileRead={1} />);
  await waitFor(() => expect(view.state.doc.toString()).toBe('First line.\nThe agent’s line.'));
  expect(screen.queryByRole('button', { name: 'Merge' })).toBeNull();
  expect(document.activeElement).toBe(document.body);
  /* The editor now builds on the agent's version, so a line typed after it
     saves on that version. */
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  append(view, '\nMine.');
  await advance(IN_PLACE_IDLE_MS);
  await advance(100);
  vi.useRealTimers();
  await waitFor(() => expect(state.saves).toEqual([
    { base_version: 2, body_markdown: 'First line.\nThe agent’s line.\nMine.' },
  ]));
});

it('offers Merge for a newer version while the user’s line is unsaved', async () => {
  const state = sidecar(noteOf('in-place-typed'), ['First line.']);
  const { rerender } = render(<WorkItemDescription notesPageId="in-place-typed" onOpenPage={vi.fn()} inPlace />);
  const view = await openEditor();
  append(view, '\nMine.');
  state.write('First line.\nThe agent’s line.');
  rerender(<WorkItemDescription notesPageId="in-place-typed" onOpenPage={vi.fn()} inPlace fileRead={1} />);
  expect(await screen.findByRole('button', { name: 'Merge' })).toBeVisible();
  expect(view.state.doc.toString()).toBe('First line.\nMine.');
});
