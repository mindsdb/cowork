import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { EditorView } from '@codemirror/view';
import { afterEach, expect, it, vi } from 'vitest';
import { authFetch } from '../../api';
/* The session loads the editor as its own chunk. Loading it here first keeps
   that load out of each test's wait for the editor. */
import '../../components/markdown/MarkdownEditor';
import { LibraryPage, WorkItemDescription, type DescriptionFrame } from './LibraryPage';
import { saveOpenPageEdit } from './PageEditor';
import { clearPageDraft, flushPageDrafts, readPageDraft } from './pageDraft';
import type { PageActor, PageFileState, PageSave, PageSummary, PageVersion } from './pages';
import { emptyTrayAnswer } from './trayFixtures';
import { settledPageSaves } from './usePageSave';
import { versionListOf } from './versionListFixtures';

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
const PAGE_IDS = [
  'in-place-saves', 'in-place-off', 'in-place-read-only', 'in-place-focus', 'in-place-follows', 'in-place-typed',
  'in-place-save-500', 'in-place-save-409', 'in-place-follow-read-fails', 'in-place-follow-typed', 'in-place-other-base',
  'in-place-signed', 'in-place-read-fails', 'in-place-switch-first', 'in-place-switch-second', 'in-place-library', 'in-place-versions',
];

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
  /* The version it was saved from. */
  base: number | null;
}

/* Answers a test puts in place of the sidecar's own. Each gets the answer
   the sidecar would give, and returns it, another, or a promise of one. */
interface SidecarAnswers {
  /* The page read, by its count from 1. */
  page?: (read: number, answer: () => Response) => Response;
  /* A version's read, by its number. */
  version?: (version: number, answer: () => Response) => Response | Promise<Response>;
  /* A save; its version is only stored when the answer is the sidecar's own. */
  save?: () => Response | null;
}

/* The sidecar's page, version list, version and save routes for one note,
   whose versions hold `bodies` in order and whose file is in `fileState`.
   It records each save the window posts to the versions route, which
   savePageVersion() posts to, without its id, and counts the page's reads:
   the page, its version list and each version read by number. `write` saves
   a version as the note's agent, on the head unless `base` names another. */
function sidecar(page: PageSummary, bodies: string[], fileState: PageFileState = 'ok') {
  const versions: StoredVersion[] = bodies.map((body, index) => ({
    version: index + 1, body, actor: BUILD, base: index > 0 ? index : null,
  }));
  const saves: Omit<PageSave, 'save_id'>[] = [];
  const reads = { page: 0, list: 0, versions: [] as number[] };
  const answers: SidecarAnswers = {};
  const head = () => versions[versions.length - 1];
  const listed = (stored: StoredVersion): PageVersion => ({
    page_id: page.page_id, version: stored.version, sha256: 'sha-' + stored.version,
    base_version: stored.base, actor: stored.actor, summary: null,
    restored_from: null, created_at: CREATED,
  });
  vi.mocked(authFetch).mockImplementation(async (url, options = {}) => {
    const tray = emptyTrayAnswer(url);
    if (tray) return tray;
    const [, id, list, number] = new URL(url).pathname.match(/\/pages\/([^/]+)(\/versions(?:\/(\d+))?)?$/) ?? [];
    if (id !== page.page_id) return json({ detail: 'not_found' }, 404);
    if (list && options.method === 'POST') {
      const { save_id: saveId, ...save }: PageSave = JSON.parse(String(options.body));
      expect(saveId).toMatch(/^[0-9a-f-]{36}$/);
      const refused = answers.save?.() ?? null;
      if (refused) return refused;
      saves.push(save);
      versions.push({ version: head().version + 1, body: save.body_markdown, actor: YOU, base: save.base_version });
      return json({ page_id: id, version: head().version, concurrent_with: null }, 201);
    }
    if (number) {
      reads.versions.push(Number(number));
      const stored = versions.find(row => row.version === Number(number));
      const answer = () => (stored ? json({ ...listed(stored), body_markdown: stored.body }) : json({}, 404));
      return answers.version ? answers.version(Number(number), answer) : answer();
    }
    if (list) {
      reads.list += 1;
      return json(versionListOf(versions.map(listed).reverse()));
    }
    reads.page += 1;
    const answer = () => json({
      ...page, head_version: head().version, version: head().version, body_markdown: head().body, file_state: fileState,
    });
    return answers.page ? answers.page(reads.page, answer) : answer();
  });
  return {
    saves,
    reads,
    answers,
    write: (body: string, base: number | null = head().version) => {
      versions.push({ version: head().version + 1, body, actor: BUILD, base });
    },
  };
}

/* Waits until a wait to open the note's edit, which waits for the window's
   saves of it as pageToEdit() does, has had its answer, and React has drawn
   what that answer opened. An editor that opens by itself has then begun to
   open, and its version list has been asked for. */
async function openingAnswered(pageId: string) {
  await act(async () => {
    /* React runs the effect that starts the wait in a task of its own. */
    await new Promise(resolve => { setTimeout(resolve, 0); });
    await settledPageSaves(pageId);
  });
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
  /* The signal the checks that nothing opened wait for: by then an opening
     has asked for its editor's version list. */
  await screen.findByText('First line.');
  await openingAnswered('in-place-saves');
  expect(state.reads.list).toBe(1);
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
  /* An opening by itself would have had its answer by now, and its editor's
     version list would have been asked for. */
  await openingAnswered('in-place-off');
  expect(state.reads).toEqual({ page: 1, list: 0, versions: [] });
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
  const state = sidecar(noteOf('in-place-read-only'), ['First line.'], 'link');
  render(<WorkItemDescription notesPageId="in-place-read-only" onOpenPage={vi.fn()} inPlace />);
  expect(await screen.findByText(/This file is a link/)).toBeVisible();
  await openingAnswered('in-place-read-only');
  expect(state.reads).toEqual({ page: 1, list: 0, versions: [] });
  expect(screen.queryByRole('textbox', { name: 'Markdown' })).toBeNull();
  await user.click(screen.getByText('First line.'));
  await openingAnswered('in-place-read-only');
  expect(state.reads).toEqual({ page: 1, list: 0, versions: [] });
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

/* Lets the requests the sidecar answered, and what they started, run to
   their end, with the clock faked or not. */
async function flushTasks() {
  for (let task = 0; task < 3; task += 1) await act(() => new Promise(resolve => { setImmediate(resolve); }));
}

/* Types a line in place and lets the short pause's save go out. */
async function typeAndPause(view: EditorView, text: string) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  append(view, text);
  await advance(IN_PLACE_IDLE_MS);
  await advance(100);
  vi.useRealTimers();
}

it.each([
  { pageId: 'in-place-save-500', refusal: () => json({}, 500), line: 'Not saved: something went wrong' },
  {
    pageId: 'in-place-save-409', refusal: () => json({ detail: { error: 'page_file_read_only' } }, 409),
    line: 'Not saved: the page’s file is read-only',
  },
])('keeps the draft and shows the failure under the text when a save in place fails ($pageId)', async ({ pageId, refusal, line }) => {
  const state = sidecar(noteOf(pageId), ['First line.']);
  state.answers.save = refusal;
  render(<WorkItemDescription notesPageId={pageId} onOpenPage={vi.fn()} inPlace />);
  const view = await openEditor();
  await typeAndPause(view, '\nA typed line.');
  const failure = await screen.findByText(line);
  expect(state.saves).toEqual([]);
  expect(view.state.doc.toString()).toBe('First line.\nA typed line.');
  expect(readPageDraft(pageId)).toMatchObject({ baseVersion: 1, text: 'First line.\nA typed line.' });
  /* The line sits under the editor, so it never moves the line the user types in. */
  expect(view.dom.compareDocumentPosition(failure) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it('keeps the text a signed plan’s refusal left unsaved, shows Merge at once with no Retry, and saves the merged text', async () => {
  const state = sidecar(noteOf('in-place-signed'), ['First line.\n\nLast line.\n']);
  render(<WorkItemDescription notesPageId="in-place-signed" onOpenPage={vi.fn()} inPlace />);
  const view = await openEditor();
  /* The user signed the plan off elsewhere while this text was unsaved. */
  state.write('The signed plan.\n\nLast line.\n');
  state.answers.save = () => json({ detail: { error: 'user_story_signed', signed_version: 2 } }, 409);
  append(view, 'A typed line.\n');
  let saved: boolean | null = null;
  await act(async () => { saved = await saveOpenPageEdit('in-place-signed'); });
  expect(saved).toBe(false);
  expect(await screen.findByText('Not saved: this text doesn’t have the plan you signed off; merge the newer version to save it')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  expect(view.state.doc.toString()).toBe('First line.\n\nLast line.\nA typed line.\n');
  expect(readPageDraft('in-place-signed')).toMatchObject({ baseVersion: 1, text: 'First line.\n\nLast line.\nA typed line.\n' });
  state.answers.save = undefined;
  await userEvent.click(await screen.findByRole('button', { name: 'Merge' }));
  await waitFor(() => expect(view.state.doc.toString()).toBe('The signed plan.\n\nLast line.\nA typed line.\n'));
  expect(screen.queryByText(/^Not saved: this text/)).toBeNull();
  await act(async () => { saved = await saveOpenPageEdit('in-place-signed'); });
  expect(saved).toBe(true);
  expect(state.saves).toEqual([{ base_version: 2, body_markdown: 'The signed plan.\n\nLast line.\nA typed line.\n' }]);
});

it('shows the newer line when a follow can’t read the newer version', async () => {
  const state = sidecar(noteOf('in-place-follow-read-fails'), ['First line.']);
  state.answers.version = (version, answer) => (version === 2 ? json({}, 500) : answer());
  const { rerender } = render(<WorkItemDescription notesPageId="in-place-follow-read-fails" onOpenPage={vi.fn()} inPlace />);
  const view = await openEditor();
  state.write('First line.\nThe agent’s line.');
  rerender(<WorkItemDescription notesPageId="in-place-follow-read-fails" onOpenPage={vi.fn()} inPlace fileRead={1} />);
  expect(await screen.findByRole('button', { name: 'Merge' })).toBeVisible();
  /* The follow tried the version, and left it to the line. */
  expect(state.reads.versions).toContain(2);
  expect(view.state.doc.toString()).toBe('First line.');
});

it('leaves the newer version to its line, and keeps the typed text, when the user types while a follow reads it', async () => {
  const state = sidecar(noteOf('in-place-follow-typed'), ['First line.']);
  let release: () => void = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  state.answers.version = async (version, answer) => {
    if (version === 2) await held;
    return answer();
  };
  const { rerender } = render(<WorkItemDescription notesPageId="in-place-follow-typed" onOpenPage={vi.fn()} inPlace />);
  const view = await openEditor();
  state.write('First line.\nThe agent’s line.');
  rerender(<WorkItemDescription notesPageId="in-place-follow-typed" onOpenPage={vi.fn()} inPlace fileRead={1} />);
  await waitFor(() => expect(state.reads.versions).toContain(2));

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  append(view, '\nMine.');
  await act(async () => { release(); });
  await flushTasks();
  /* The follow found text its base doesn't hold, so it merged nothing in. */
  expect(view.state.doc.toString()).toBe('First line.\nMine.');
  expect(screen.getByRole('button', { name: 'Merge' })).toBeVisible();
  await advance(IN_PLACE_IDLE_MS);
  await advance(100);
  vi.useRealTimers();
  await waitFor(() => expect(state.saves).toEqual([{ base_version: 1, body_markdown: 'First line.\nMine.' }]));
});

it('starts no follow of a newer version that doesn’t build on the draft’s base, and shows its line', async () => {
  const state = sidecar(noteOf('in-place-other-base'), ['First line.']);
  const { rerender } = render(<WorkItemDescription notesPageId="in-place-other-base" onOpenPage={vi.fn()} inPlace />);
  const view = await openEditor();
  /* A version saved from nothing the list holds, so it shares no version with the draft. */
  state.write('The agent’s own page.', null);
  rerender(<WorkItemDescription notesPageId="in-place-other-base" onOpenPage={vi.fn()} inPlace fileRead={1} />);
  expect(await screen.findByRole('button', { name: 'Merge' })).toBeVisible();
  /* The line shows as the list answers, and a follow would have read the version in that same render. */
  expect(state.reads.versions).toEqual([]);
  expect(view.state.doc.toString()).toBe('First line.');
});

it('reads the page a bounded number of times after a read fails, however often it draws', async () => {
  const pageId = 'in-place-read-fails';
  const state = sidecar(noteOf(pageId), ['First line.']);
  /* The window saves version 2, so an opening on version 1 reads the page again. */
  const first = render(<WorkItemDescription notesPageId={pageId} onOpenPage={vi.fn()} inPlace />);
  await typeAndPause(await openEditor(), '\nA typed line.');
  await waitFor(() => expect(state.saves).toHaveLength(1));
  first.unmount();
  await openingAnswered(pageId);

  /* The next read answers the page as it was before that save, and every read after it fails. */
  const before = state.reads.page;
  state.answers.page = (read, answer) => {
    if (read > before + 1) return json({}, 500);
    const stale = answer();
    return json({ ...noteOf(pageId), version: 1, body_markdown: 'First line.', file_state: 'ok' }, stale.status);
  };
  const { rerender } = render(<WorkItemDescription notesPageId={pageId} onOpenPage={vi.fn()} inPlace />);
  expect(await screen.findByText('Couldn’t load this page.')).toBeVisible();
  await openingAnswered(pageId);
  const settled = state.reads.page - before;
  /* The read that showed version 1, then two for each opening that began
     before the failure showed: the page's own read again, and the opening's. */
  expect(settled).toBeLessThanOrEqual(5);
  for (let draw = 0; draw < 3; draw += 1) {
    rerender(<WorkItemDescription notesPageId={pageId} onOpenPage={vi.fn()} inPlace navigationActive={draw % 2 === 0} />);
    await openingAnswered(pageId);
  }
  await settle();
  expect(state.reads.page - before).toBe(settled);
  expect(screen.queryByRole('textbox', { name: 'Markdown' })).toBeNull();
});

it('saves the typed line once, on its own note, when the work item changes during the pause', async () => {
  const firstState = sidecar(noteOf('in-place-switch-first'), ['First note.']);
  const serveFirst = vi.mocked(authFetch).getMockImplementation()!;
  const secondState = sidecar(noteOf('in-place-switch-second'), ['Second note.']);
  const serveSecond = vi.mocked(authFetch).getMockImplementation()!;
  vi.mocked(authFetch).mockImplementation((url, options) =>
    (new URL(url).pathname.includes('/in-place-switch-second') ? serveSecond : serveFirst)(url, options));
  const { rerender } = render(<WorkItemDescription notesPageId="in-place-switch-first" onOpenPage={vi.fn()} inPlace />);
  const view = await openEditor();

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  append(view, '\nA typed line.');
  await advance(IN_PLACE_IDLE_MS / 2);
  expect(firstState.saves).toEqual([]);
  rerender(<WorkItemDescription notesPageId="in-place-switch-second" onOpenPage={vi.fn()} inPlace />);
  await advance(0);
  await advance(IN_PLACE_IDLE_MS);
  await advance(100);
  vi.useRealTimers();
  await waitFor(() => expect(firstState.saves).toEqual([{ base_version: 1, body_markdown: 'First note.\nA typed line.' }]));
  await screen.findByText('Second note.');
  await openingAnswered('in-place-switch-first');
  expect(firstState.saves).toHaveLength(1);
  expect(secondState.saves).toEqual([]);
  const posts = vi.mocked(authFetch).mock.calls.filter(([, options]) => options?.method === 'POST');
  expect(posts.map(([url]) => new URL(url).pathname)).toEqual([expect.stringMatching(/\/pages\/in-place-switch-first\/versions$/)]);
});

it('shows a line typed in place in the Library’s page of the note once the save lands, with no Edit click', async () => {
  const note = noteOf('in-place-library');
  const state = sidecar(note, ['First line.']);
  const libraryProps = {
    summary: note, listed: true, connected: true, onLinkedPage: () => {}, onDisplayed: () => {},
    onMarkUnread: () => {}, markDisabled: false, markError: null,
  };
  const both = (refreshRead: number) => <>
    <WorkItemDescription notesPageId="in-place-library" onOpenPage={vi.fn()} inPlace />
    <div data-testid="library"><LibraryPage {...libraryProps} navigationActive={false} refreshRead={refreshRead} /></div>
  </>;
  const { rerender } = render(both(0));
  const library = within(screen.getByTestId('library'));
  expect(await library.findByText('First line.')).toBeVisible();
  const view = await openEditor();
  expect(screen.queryByRole('button', { name: 'click to edit' })).toBeNull();

  await typeAndPause(view, '\n\nA typed line.');
  await waitFor(() => expect(state.saves).toEqual([{ base_version: 1, body_markdown: 'First line.\n\nA typed line.' }]));
  expect(library.queryByText('A typed line.')).toBeNull();
  /* The Library reads the page again as the sidecar's word of the new version reaches it. */
  rerender(both(1));
  expect(await library.findByText('A typed line.')).toBeVisible();
  expect(library.queryByRole('textbox', { name: 'Markdown' })).toBeNull();
});

it('opens the Versions panel each time versionsRequest moves above 0, and leaves it as the user left it at 0', async () => {
  const user = userEvent.setup();
  sidecar(noteOf('in-place-versions'), ['First line.']);
  const card = ({ editLink, body }: DescriptionFrame) => <div data-testid="card">{editLink}{body}</div>;
  const at = (versionsRequest: number) =>
    <WorkItemDescription notesPageId="in-place-versions" onOpenPage={vi.fn()} frame={card} versionsRequest={versionsRequest} />;
  const panel = () => screen.queryByRole('complementary', { name: 'Versions' });
  const { rerender } = render(at(1));
  await screen.findByText('First line.');
  expect(panel()).toBeVisible();
  expect(screen.getByRole('button', { name: 'Versions' })).toHaveAttribute('aria-expanded', 'true');

  await user.click(screen.getByRole('button', { name: 'Versions' }));
  expect(panel()).toBeNull();
  rerender(at(0));
  expect(panel()).toBeNull();
  expect(screen.getByRole('button', { name: 'Versions' })).toHaveAttribute('aria-expanded', 'false');

  rerender(at(2));
  expect(panel()).toBeVisible();
  rerender(at(0));
  expect(panel()).toBeVisible();
  expect(screen.getByTestId('card')).toContainElement(panel());
});
