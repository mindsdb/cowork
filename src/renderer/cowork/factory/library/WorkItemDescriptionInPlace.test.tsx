import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { EditorView } from '@codemirror/view';
import type { ReactNode } from 'react';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { authFetch } from '../../api';
/* The session loads the editor as its own chunk. Loading it here first keeps
   that load out of each test's wait for the editor. */
import '../../components/markdown/MarkdownEditor';
import '../../components/markdown/livePreviewEditor';
import { FACTORY_TRAY_NOTES_PATH, FACTORY_TRAY_SENDS_PATH, type TrayNote } from '../../../../shared/factory-contract';
import { FactoryAskCards } from '../asks/FactoryAskCards';
import { pickMore } from '../asks/askRowsTesting';
import { forgetSignOffStarts } from '../asks/signOffStarts';
import type { FactoryAsk } from '../asks/types';
import { ask, snapshot, workItem } from '../inbox/inboxFixtures';
import { InboxSnapshotProvider } from '../inbox/inboxSnapshot';
import { WorkItemActionsProvider } from '../keys/workItemActions';
import { LibraryPage, WorkItemDescription } from './LibraryPage';
import { hasOpenPageEdit, PageEditSession, saveOpenPageEdit } from './PageEditor';
import { clearPageDraft, flushPageDrafts, readPageDraft, writePageDraft } from './pageDraft';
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
/* The pause before a typed change saves (IN_PLACE_IDLE_MS), and before a
   restored draft does (DRAFT_IDLE_MS). */
const IN_PLACE_IDLE_MS = 1500;
const DRAFT_IDLE_MS = 120_000;
/* Each test opens its own note: the window remembers the versions it saved of each page. */
const PAGE_IDS = [
  'in-place-saves', 'in-place-read-only', 'in-place-focus', 'in-place-follows', 'in-place-typed', 'in-place-save-500',
  'in-place-save-409', 'in-place-other-base', 'in-place-signed', 'in-place-signed-newest', 'in-place-signed-kept',
  'in-place-signed-merges', 'in-place-signed-library', 'in-place-signed-unsaved', 'in-place-signed-library-unsaved',
  'in-place-clash', 'in-place-checking', 'in-place-closed-lands', 'in-place-closed-fails', 'in-place-ticket-newer',
  'in-place-ticket-closed', 'in-place-lost', 'in-place-lost-ticket', 'in-place-lost-sign-off',
  'in-place-lost-stop-here', 'in-place-lost-unread', 'in-place-lost-now', 'in-place-lost-now-ticket',
  'in-place-lost-checking', 'in-place-read-fails', 'in-place-switch-first', 'in-place-switch-second',
  'in-place-library', 'in-place-versions', 'in-place-caption', 'in-place-letter', 'in-place-marks', 'in-place-link',
  'in-place-retired', 'in-place-tabs', 'in-place-restored-idle', 'in-place-restored-tab', 'in-place-restored-newer',
  'in-place-tray', 'in-place-tray-failed', 'in-place-lost-typed-on', 'in-place-signed-edit',
  'in-place-follow-read-fails', 'in-place-follow-typed',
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
  forgetSignOffStarts();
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
  save?: (save: Omit<PageSave, 'save_id'>) => Response | null;
  /* A tray read, by its path, in place of an empty tray's. */
  tray?: (pathname: string) => Response | null;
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
  const file = { state: fileState };
  const answers: SidecarAnswers = {};
  const head = () => versions[versions.length - 1];
  const listed = (stored: StoredVersion): PageVersion => ({
    page_id: page.page_id, version: stored.version, sha256: 'sha-' + stored.version,
    base_version: stored.base, actor: stored.actor, summary: null,
    restored_from: null, created_at: CREATED,
  });
  vi.mocked(authFetch).mockImplementation(async (url, options = {}) => {
    const tray = answers.tray?.(new URL(url).pathname) ?? emptyTrayAnswer(url);
    if (tray) return tray;
    const [, id, list, number] = new URL(url).pathname.match(/\/pages\/([^/]+)(\/versions(?:\/(\d+))?)?$/) ?? [];
    if (id !== page.page_id) return json({ detail: 'not_found' }, 404);
    if (list && options.method === 'POST') {
      const { save_id: saveId, ...save }: PageSave = JSON.parse(String(options.body));
      expect(saveId).toMatch(/^[0-9a-f-]{36}$/);
      const refused = answers.save?.(save) ?? null;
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
      ...page, head_version: head().version, version: head().version, body_markdown: head().body, file_state: file.state,
    });
    return answers.page ? answers.page(reads.page, answer) : answer();
  });
  return {
    head,
    saves,
    reads,
    answers,
    file,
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
  render(<WorkItemDescription notesPageId="in-place-saves" onOpenPage={vi.fn()} />);
  await openEditor();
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
  expect(await screen.findByText('Saved')).toBeInTheDocument();

  /* Another pause with nothing typed saves nothing more. */
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  await advance(DRAFT_IDLE_MS);
  vi.useRealTimers();
  await settle();
  expect(state.saves).toHaveLength(1);
});

it('opens no editor on a read-only file, and keeps its line', async () => {
  const user = userEvent.setup();
  const state = sidecar(noteOf('in-place-read-only'), ['First line.'], 'link');
  render(<WorkItemDescription notesPageId="in-place-read-only" onOpenPage={vi.fn()} />);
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
    <WorkItemDescription notesPageId="in-place-focus" onOpenPage={vi.fn()} />
  </>);
  const terminal = screen.getByRole('button', { name: 'Terminal' });
  act(() => terminal.focus());
  await openEditor();
  await settle();
  expect(terminal).toHaveFocus();
});

it('shows an agent’s newer version in place, with no newer line, while nothing is unsaved', async () => {
  const state = sidecar(noteOf('in-place-follows'), ['First line.']);
  const { rerender } = render(<WorkItemDescription notesPageId="in-place-follows" onOpenPage={vi.fn()} />);
  const view = await openEditor();
  state.write('First line.\nThe agent’s line.');
  rerender(<WorkItemDescription notesPageId="in-place-follows" onOpenPage={vi.fn()} fileRead={1} />);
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
  const { rerender } = render(<WorkItemDescription notesPageId="in-place-typed" onOpenPage={vi.fn()} />);
  const view = await openEditor();
  append(view, '\nMine.');
  state.write('First line.\nThe agent’s line.');
  rerender(<WorkItemDescription notesPageId="in-place-typed" onOpenPage={vi.fn()} fileRead={1} />);
  expect(await screen.findByRole('button', { name: 'Merge' })).toBeVisible();
  expect(view.state.doc.toString()).toBe('First line.\nMine.');
  /* The pause's save waits for the merge, so it can't drop the agent's line. */
  await typeAndPause(view, ' And more.');
  expect(await screen.findByText('Not saved: a newer version is available')).toBeVisible();
  expect(state.saves).toEqual([]);
});

it('takes a newer version that builds on no version the list links', async () => {
  const state = sidecar(noteOf('in-place-other-base'), ['First line.']);
  const { rerender } = render(<WorkItemDescription notesPageId="in-place-other-base" onOpenPage={vi.fn()} />);
  const view = await openEditor();
  state.write('The agent’s own page.', null);
  rerender(<WorkItemDescription notesPageId="in-place-other-base" onOpenPage={vi.fn()} fileRead={1} />);
  await waitFor(() => expect(view.state.doc.toString()).toBe('The agent’s own page.'));
  expect(screen.queryByRole('button', { name: 'Merge' })).toBeNull();
});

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
  render(<WorkItemDescription notesPageId={pageId} onOpenPage={vi.fn()} />);
  const view = await openEditor();
  await typeAndPause(view, '\nA typed line.');
  const failure = await screen.findByText(line);
  expect(state.saves).toEqual([]);
  expect(view.state.doc.toString()).toBe('First line.\nA typed line.');
  expect(readPageDraft(pageId)).toMatchObject({ baseVersion: 1, text: 'First line.\nA typed line.' });
  /* The line sits under the editor, so it never moves the line the user types in. */
  expect(view.dom.compareDocumentPosition(failure) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

/* What a sign-off leaves: the request the user typed on, the plan that
   replaced it whole as version 2, and a sidecar that takes no save from
   before that version. */
const REQUEST = 'Fix the clock.\n\nIt shows the wrong hour on the login page.\n';
const PLAN = '# User story\n\nThe login clock reads the browser’s time zone.\n\n## State\n\nNothing started.\n';
const LACKS_PLAN = 'Not saved: this text doesn’t have the plan you signed off; merge the newer version to save it';

interface SignedPlanCase {
  plan?: string;
  /* What to draw in place of the User story. */
  page?: ReactNode;
  /* Whether the pause in typing never ends, so the editor saves nothing by itself. */
  holdsPause?: boolean;
}

/* Types on the request, then signs the plan off elsewhere. Answers the
   editor and the base of each save the sidecar refused. */
async function typeOverSignedPlan(pageId: string, { plan = PLAN, page, holdsPause = false }: SignedPlanCase = {}) {
  const state = sidecar(noteOf(pageId), [REQUEST]);
  render(page ?? <WorkItemDescription notesPageId={pageId} onOpenPage={vi.fn()} />);
  const editor = await openEditor();
  state.write(plan);
  const refused: number[] = [];
  state.answers.save = ({ base_version }) => {
    if (base_version >= 2) return null;
    refused.push(base_version);
    return json({ detail: { error: 'user_story_signed', signed_version: 2 } }, 409);
  };
  if (holdsPause) vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  append(editor, 'Only for signed-in users.\n');
  vi.useRealTimers();
  return { state, view: editor, refused };
}

/* `page` in a window whose Inbox names `version` as the note's signed one. */
const signedAt = (version: number, pageId: string, page: ReactNode) =>
  <InboxSnapshotProvider value={snapshot({ work_items: [workItem(1, { notes_page_id: pageId, signed_story_version: version })] })}>
    {page}
  </InboxSnapshotProvider>;

/* Saves the open edit as Plan's Sign off does. */
async function saveEdit(pageId: string): Promise<boolean> {
  let saved = false;
  await act(async () => { saved = await saveOpenPageEdit(pageId); });
  return saved;
}

/* The editor's text, which a new document shows in a view of its own. */
const editorText = () => EditorView.findFromDOM(document.querySelector<HTMLElement>('.cm-editor')!)?.state.doc.toString();

const libraryProps = {
  listed: true, connected: true, onLinkedPage: () => {}, onDisplayed: () => {}, onMarkUnread: () => {}, markDisabled: false, markError: null,
};

it('leads from a signed plan’s refusal through a clash to a save: Discard opens the plan, and the next edit lands', async () => {
  /* happy-dom fires selectionchange inside a focused CodeMirror's own update,
     which CodeMirror refuses, so the live preview never takes the real focus. */
  const focus = vi.spyOn(EditorView.prototype, 'focus').mockImplementation(() => {});
  onTestFinished(() => focus.mockRestore());
  const user = userEvent.setup();
  const { state, view, refused } = await typeOverSignedPlan('in-place-signed');
  expect(await saveEdit('in-place-signed')).toBe(false);
  expect(await screen.findByText(LACKS_PLAN)).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  expect(view.state.doc.toString()).toBe(REQUEST + 'Only for signed-in users.\n');
  expect(readPageDraft('in-place-signed')).toMatchObject({ baseVersion: 1, text: REQUEST + 'Only for signed-in users.\n' });

  await user.click(await screen.findByRole('button', { name: 'Merge' }));
  const clash = within(await screen.findByRole('alert'));
  expect(clash.getByText('Copy what you want to keep first: Discard drops your draft and opens the newest version.')).toBeVisible();
  expect(clash.getAllByRole('button').map(button => button.textContent)).toEqual(['Back to the draft', 'Discard']);

  await user.click(clash.getByRole('button', { name: 'Discard' }));
  await waitFor(() => expect(editorText()).toBe(PLAN));
  expect(screen.queryByText(/^Not saved/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Merge' })).toBeNull();
  expect(readPageDraft('in-place-signed')).toBeNull();
  /* The plan opened as the sidecar holds it, so nothing is saved until the user types. */
  expect(await saveEdit('in-place-signed')).toBe(true);
  expect(state.saves).toEqual([]);

  await typeAndPause(await openEditor(), '\nOnly for signed-in users.\n');
  await waitFor(() => expect(state.saves).toEqual([{ base_version: 2, body_markdown: PLAN + '\nOnly for signed-in users.\n' }]));
  expect(await screen.findByText('Saved')).toBeInTheDocument();
  expect(refused).toEqual([1]);
});

it('leads the Library’s page of the User story the same way', async () => {
  const user = userEvent.setup();
  const pageId = 'in-place-signed-library';
  const focus = vi.spyOn(EditorView.prototype, 'focus').mockImplementation(() => {});
  onTestFinished(() => focus.mockRestore());
  const { state, refused } = await typeOverSignedPlan(pageId, { page: <LibraryPage {...libraryProps} summary={noteOf(pageId)} /> });
  expect(await saveEdit(pageId)).toBe(false);
  expect(await screen.findByText(LACKS_PLAN)).toBeVisible();
  await user.click(await screen.findByRole('button', { name: 'Merge' }));
  await user.click(await screen.findByRole('button', { name: 'Discard' }));
  await waitFor(() => expect(editorText()).toBe(PLAN));
  await typeAndPause(await openEditor(), '\nMine.\n');
  await waitFor(() => expect(state.saves).toEqual([{ base_version: 2, body_markdown: PLAN + '\nMine.\n' }]));
  expect(refused).toEqual([1]);
});

it.each([
  ['in place', 'in-place-signed-unsaved',
    (pageId: string) => <WorkItemDescription notesPageId={pageId} onOpenPage={vi.fn()} />],
  ['on the Library’s page', 'in-place-signed-library-unsaved',
    (pageId: string) => <LibraryPage {...libraryProps} summary={noteOf(pageId)} />],
])('offers Discard for the signed plan %s when Merge comes before any save', async (_where, pageId, page) => {
  const user = userEvent.setup();
  const focus = vi.spyOn(EditorView.prototype, 'focus').mockImplementation(() => {});
  onTestFinished(() => focus.mockRestore());
  const { state, refused } = await typeOverSignedPlan(pageId, { page: signedAt(2, pageId, page(pageId)), holdsPause: true });
  act(() => { window.dispatchEvent(new Event('focus')); });
  await user.click(await screen.findByRole('button', { name: 'Merge' }));
  const clash = within(await screen.findByRole('alert'));
  expect(clash.getAllByRole('button').map(button => button.textContent)).toEqual(['Back to the draft', 'Discard']);
  await user.click(clash.getByRole('button', { name: 'Discard' }));
  await waitFor(() => expect(editorText()).toBe(PLAN));
  expect(readPageDraft(pageId)).toBeNull();
  await typeAndPause(await openEditor(), '\nMine.\n');
  await waitFor(() => expect(state.saves).toEqual([{ base_version: 2, body_markdown: PLAN + '\nMine.\n' }]));
  expect(refused).toEqual([]);
});

it('opens the version Merge stopped on where the editor follows no newer version', async () => {
  const user = userEvent.setup();
  const pageId = 'in-place-signed-edit';
  const opened = { ...noteOf(pageId), version: 1, body_markdown: REQUEST, file_state: 'ok' as const };
  await typeOverSignedPlan(pageId, {
    page: <PageEditSession page={opened} headVersion={1} agent={null} writerSessionId={null} connected onFinished={() => {}}>
      {edit => <>{edit.notices.map(({ key, line }) => <div key={key}>{line}</div>)}{edit.body}</>}
    </PageEditSession>,
  });
  await saveEdit(pageId);
  await user.click(await screen.findByRole('button', { name: 'Merge' }));
  await user.click(await screen.findByRole('button', { name: 'Discard' }));
  await waitFor(() => expect(editorText()).toBe(PLAN));
  expect(screen.queryByRole('button', { name: 'Merge' })).toBeNull();
});

it('opens the newest version on Discard when another was saved after Merge stopped', async () => {
  const focus = vi.spyOn(EditorView.prototype, 'focus').mockImplementation(() => {});
  onTestFinished(() => focus.mockRestore());
  const user = userEvent.setup();
  const pageId = 'in-place-signed-newest';
  const { state } = await typeOverSignedPlan(pageId);
  await saveEdit(pageId);
  await user.click(await screen.findByRole('button', { name: 'Merge' }));
  const discard = await screen.findByRole('button', { name: 'Discard' });
  state.write(PLAN.replace('Nothing started.', 'Built.'));
  await user.click(discard);
  await waitFor(() => expect(editorText()).toBe(PLAN.replace('Nothing started.', 'Built.')));
  await typeAndPause(await openEditor(), '\nMine.\n');
  await waitFor(() => expect(state.saves.map(save => save.base_version)).toEqual([3]));
});

it('keeps the draft and its base on Back to the draft, so no later save replaces the signed plan', async () => {
  const user = userEvent.setup();
  const pageId = 'in-place-signed-kept';
  const { state, view, refused } = await typeOverSignedPlan(pageId);
  await saveEdit(pageId);
  await user.click(await screen.findByRole('button', { name: 'Merge' }));
  await user.click(await screen.findByRole('button', { name: 'Back to the draft' }));
  expect(view.state.doc.toString()).toBe(REQUEST + 'Only for signed-in users.\n');
  /* The pause's save waits behind the plan's version, so the sidecar gets none to refuse. */
  await typeAndPause(view, 'And on the start page.\n');
  await settle();
  expect(screen.getByText(LACKS_PLAN)).toBeVisible();
  expect(refused).toEqual([1]);
  expect(state.saves).toEqual([]);
  expect(readPageDraft(pageId)).toMatchObject({ baseVersion: 1 });
});

it('offers no Discard on a clash whose draft builds on the signed plan', async () => {
  const pageId = 'in-place-clash';
  const state = sidecar(noteOf(pageId), ['First line.']);
  const { rerender } = render(signedAt(1, pageId, <WorkItemDescription notesPageId={pageId} onOpenPage={vi.fn()} />));
  const view = await openEditor();
  act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'My line.' }, userEvent: 'input.type' }));
  state.write('The agent’s line.');
  rerender(signedAt(1, pageId, <WorkItemDescription notesPageId={pageId} onOpenPage={vi.fn()} fileRead={1} />));
  await userEvent.click(await screen.findByRole('button', { name: 'Merge' }));
  expect(await screen.findByRole('button', { name: 'Back to the draft' })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull();
});

it('saves a draft that joins the signed plan with no clash once Merge brings the plan in', async () => {
  const pageId = 'in-place-signed-merges';
  const { state, view } = await typeOverSignedPlan(pageId, { plan: REQUEST.replace('Fix the clock.', 'The signed plan.') });
  expect(await saveEdit(pageId)).toBe(false);
  await userEvent.click(await screen.findByRole('button', { name: 'Merge' }));
  const merged = REQUEST.replace('Fix the clock.', 'The signed plan.') + 'Only for signed-in users.\n';
  await waitFor(() => expect(view.state.doc.toString()).toBe(merged));
  expect(screen.queryByText(LACKS_PLAN)).toBeNull();
  expect(await saveEdit(pageId)).toBe(true);
  expect(state.saves).toEqual([{ base_version: 2, body_markdown: merged }]);
});

/* Leaves the note with a draft that its editor's closing save couldn't land. */
async function leaveUnsaved(pageId: string, text: string) {
  const state = sidecar(noteOf(pageId), [PLAN]);
  const { unmount } = render(<WorkItemDescription notesPageId={pageId} onOpenPage={vi.fn()} />);
  const view = await openEditor();
  state.answers.save = () => json({ detail: { error: 'page_file_read_only' } }, 409);
  append(view, text);
  unmount();
  return state;
}

it('answers that the page lacks a draft until its opening has checked it, then saves it', async () => {
  const pageId = 'in-place-checking';
  const state = await leaveUnsaved(pageId, 'Mine.\n');
  await settledPageSaves(pageId);
  state.answers.save = undefined;
  state.write(PLAN + 'The agent’s line.\n');
  let release = () => {};
  state.answers.version = (version, answer) => (version === 1
    ? new Promise(resolve => { release = () => resolve(answer()); }) : answer());
  render(<WorkItemDescription notesPageId={pageId} onOpenPage={vi.fn()} />);
  await waitFor(() => expect(state.reads.versions).toEqual([1]));
  expect(hasOpenPageEdit(pageId)).toBe(true);
  expect(await saveEdit(pageId)).toBe(false);
  expect(state.saves).toEqual([]);
  await act(async () => release());
  await openEditor();
  expect(await saveEdit(pageId)).toBe(true);
  expect(state.saves).toEqual([{ base_version: 1, body_markdown: PLAN + 'Mine.\n' }]);
});

it.each([['lands', true], ['fails', false]])('waits for the save of an edit that just closed, and answers that the page has it when it %s', async (how, lands) => {
  const pageId = 'in-place-closed-' + how;
  const state = sidecar(noteOf(pageId), [PLAN]);
  const { unmount } = render(<WorkItemDescription notesPageId={pageId} onOpenPage={vi.fn()} />);
  append(await openEditor(), 'Mine.\n');
  let answer = () => {};
  const held = new Promise<void>(resolve => { answer = resolve; });
  const answered = vi.mocked(authFetch).getMockImplementation()!;
  vi.mocked(authFetch).mockImplementation(async (url, options) => {
    if (options?.method === 'POST') await held;
    return answered(url, options);
  });
  if (!lands) state.answers.save = () => json({ detail: { error: 'page_file_read_only' } }, 409);
  unmount();
  expect(hasOpenPageEdit(pageId)).toBe(false);
  let saved: boolean | null = null;
  void saveOpenPageEdit(pageId).then(landed => { saved = landed; });
  await settle();
  expect(saved).toBeNull();
  answer();
  await waitFor(() => expect(saved).toBe(lands));
  expect(readPageDraft(pageId)?.text ?? null).toBe(lands ? null : PLAN + 'Mine.\n');
  /* A draft no edit holds stays unsaved until its page opens it again. */
  expect(await saveOpenPageEdit(pageId)).toBe(lands);
});

/* An ask of Plan's beside its work item's page. */
function planDesk(pageId: string, planAsk: FactoryAsk, page: ReactNode) {
  return <InboxSnapshotProvider value={snapshot({ work_items: [workItem(1, { notes_page_id: pageId })] })}>
    <WorkItemActionsProvider value={{ close: () => true }}>
      {page}
      <FactoryAskCards asks={[planAsk]} onAnswer={answerAsk} onOpenTerminal={() => {}} />
    </WorkItemActionsProvider>
  </InboxSnapshotProvider>;
}
/* Plan's ticket, whose Create lands only on the page's newest version. */
function ticketDesk(pageId: string, state: ReturnType<typeof sidecar>, page: ReactNode) {
  const story = state.head();
  return planDesk(pageId, ask('ticket-' + pageId, {
    kind: 'reaches_people', source: 'mcp', work_item_id: workItem(1).id, answerable_in: ['inbox'],
    linear_write: { kind: 'ticket', team: 'ENG', priority: 1, title: 'Fix the clock', description: story.body, story_version: story.version },
  }), page);
}
const answerAsk = vi.fn(async () => {});
const createTicket = () => userEvent.click(screen.getByRole('button', { name: 'Create the ticket' }));
const UNSAVED = /^Your edit of the User story isn’t saved, so Cowork sent nothing\./;

it('creates no ticket from a draft beside an unmerged newer version, and saves it for the ticket once merged', async () => {
  const pageId = 'in-place-ticket-newer';
  const focus = vi.spyOn(EditorView.prototype, 'focus').mockImplementation(() => {});
  onTestFinished(() => focus.mockRestore());
  const state = sidecar(noteOf(pageId), [PLAN]);
  const desk = (read: number) => ticketDesk(pageId, state, <LibraryPage {...libraryProps} summary={noteOf(pageId)} refreshRead={read} />);
  const { rerender } = render(desk(0));
  append(await openEditor(), 'Mine.\n');
  const newer = PLAN.replace('The login clock reads', 'The login clock shows');
  state.write(newer);
  rerender(desk(1));
  const merge = await screen.findByRole('button', { name: 'Merge' });
  await createTicket();
  expect(await screen.findByText(UNSAVED)).toBeVisible();
  expect(answerAsk).not.toHaveBeenCalled();
  expect(state.saves).toEqual([]);
  await userEvent.click(merge);
  await waitFor(() => expect(editorText()).toBe(newer + 'Mine.\n'));
  await createTicket();
  await waitFor(() => expect(answerAsk).toHaveBeenCalledOnce());
  expect(state.saves).toEqual([{ base_version: 2, body_markdown: newer + 'Mine.\n' }]);
});

it('creates no ticket while the edit that just closed can’t save', async () => {
  const pageId = 'in-place-ticket-closed';
  const state = await leaveUnsaved(pageId, 'Mine.\n');
  render(ticketDesk(pageId, state, null));
  await createTicket();
  expect(await screen.findByText(UNSAVED)).toBeVisible();
  expect(answerAsk).not.toHaveBeenCalled();
  expect(readPageDraft(pageId)).toMatchObject({ baseVersion: 1, text: PLAN + 'Mine.\n' });
});

/* Lands each save and loses its answer. */
function loseAnswers(state: ReturnType<typeof sidecar>) {
  state.answers.save = save => {
    state.write(save.body_markdown, save.base_version);
    return json({}, 500);
  };
}

it('creates the ticket for an edit in place whose save landed and lost its answer, once the window read the page again', async () => {
  const pageId = 'in-place-lost';
  const focus = vi.spyOn(EditorView.prototype, 'focus').mockImplementation(() => {});
  onTestFinished(() => focus.mockRestore());
  const state = sidecar(noteOf(pageId), [PLAN]);
  const page = (read: number) => <WorkItemDescription notesPageId={pageId} onOpenPage={vi.fn()} fileRead={read} />;
  const { rerender } = render(ticketDesk(pageId, state, page(0)));
  loseAnswers(state);
  const view = await openEditor();
  await typeAndPause(view, 'Mine.\n');
  await waitFor(() => expect(state.head()).toMatchObject({ version: 2, body: PLAN + 'Mine.\n' }));
  expect(readPageDraft(pageId)).toMatchObject({ baseVersion: 1, text: PLAN + 'Mine.\n' });
  rerender(ticketDesk(pageId, state, page(1)));
  await waitFor(() => expect(readPageDraft(pageId)).toBeNull());

  await createTicket();
  await waitFor(() => expect(answerAsk).toHaveBeenCalledOnce());
  expect(readPageDraft(pageId)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Merge' })).toBeNull();
  expect(screen.queryByText(/^Not saved/)).toBeNull();
  /* The same editor goes on from that version, and the save isn't sent again. */
  state.answers.save = undefined;
  await typeAndPause(view, 'More.\n');
  await waitFor(() => expect(state.saves).toEqual([{ base_version: 2, body_markdown: PLAN + 'Mine.\nMore.\n' }]));
});

it('saves what the user types on in the same line after a save on the Library’s page lost its answer', async () => {
  const pageId = 'in-place-lost-typed-on';
  const focus = vi.spyOn(EditorView.prototype, 'focus').mockImplementation(() => {});
  onTestFinished(() => focus.mockRestore());
  const state = sidecar(noteOf(pageId), [PLAN]);
  const desk = (read: number) => ticketDesk(pageId, state, <LibraryPage {...libraryProps} summary={noteOf(pageId)} refreshRead={read} />);
  const { rerender } = render(desk(0));
  loseAnswers(state);
  const view = await openEditor();
  await typeAndPause(view, 'Mine.');
  await waitFor(() => expect(state.head()).toMatchObject({ version: 2, body: PLAN + 'Mine.' }));
  state.answers.save = undefined;
  append(view, ' More.');
  rerender(desk(1));
  await waitFor(() => expect(state.saves).toEqual([{ base_version: 2, body_markdown: PLAN + 'Mine. More.' }]));
  expect(screen.queryByRole('button', { name: 'Merge' })).toBeNull();
  await createTicket();
  await waitFor(() => expect(answerAsk).toHaveBeenCalledOnce());
});

/* Leaves the note with a draft whose closing save landed and lost its answer. */
async function leaveLost(pageId: string) {
  const state = sidecar(noteOf(pageId), [PLAN]);
  const { unmount } = render(<WorkItemDescription notesPageId={pageId} onOpenPage={vi.fn()} />);
  const view = await openEditor();
  loseAnswers(state);
  append(view, 'Mine.\n');
  unmount();
  await settledPageSaves(pageId);
  await waitFor(() => expect(state.head()).toMatchObject({ version: 2, body: PLAN + 'Mine.\n' }));
  expect(readPageDraft(pageId)).toMatchObject({ baseVersion: 1, text: PLAN + 'Mine.\n' });
  return state;
}

const signOffAsk = (pageId: string) => ask('sign-off-' + pageId, {
  kind: 'sign_off', session_id: 'plan-1', work_item_id: workItem(1).id, answerable_in: ['inbox'], opened_seq: 16, summary: PLAN,
  handoff: {
    kind: 'sign_off', flow_agent: 'start_work', report_written: true,
    then: { next_agent: 'build', goes_on: null, send_back_to: 'start_work', next_pick: null },
  },
});

it.each([
  ['Create', 'in-place-lost-ticket', 'allow_once', createTicket],
  ['Sign off', 'in-place-lost-sign-off', 'sign_off', () => userEvent.click(screen.getByRole('button', { name: 'Start build' }))],
  ['Stop here', 'in-place-lost-stop-here', 'stop_here', async () => {
    await pickMore('Stop here');
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Stop here?' })).getByRole('button', { name: 'Stop here' }));
  }],
])('sends %s with the page closed when its closing save landed and lost its answer', async (_answer, pageId, decision, go) => {
  const state = await leaveLost(pageId);
  render(decision === 'allow_once' ? ticketDesk(pageId, state, null) : planDesk(pageId, signOffAsk(pageId), null));
  const before = state.reads.page;
  await go();
  await waitFor(() => expect(answerAsk).toHaveBeenCalledOnce());
  expect(answerAsk).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ decision }));
  expect(state.reads.page).toBe(before + 1);
  expect(readPageDraft(pageId)).toBeNull();
  expect(state.saves).toEqual([]);
  /* An editor that opens on an older read of the page reads it again first. */
  expect(await settledPageSaves(pageId)).toBe(2);
});

it('sends nothing with the page closed when the page can’t be read to compare', async () => {
  const pageId = 'in-place-lost-unread';
  const state = await leaveLost(pageId);
  state.answers.page = () => json({}, 500);
  render(ticketDesk(pageId, state, null));
  await createTicket();
  expect(await screen.findByText(UNSAVED)).toBeVisible();
  expect(answerAsk).not.toHaveBeenCalled();
  expect(readPageDraft(pageId)).not.toBeNull();
});

it.each([
  ['Sign off', 'in-place-lost-now', true], ['Create', 'in-place-lost-now-ticket', false],
])('counts the save that %s sends itself as landed when only its answer was lost', async (_answer, pageId, overNewer) => {
  const state = sidecar(noteOf(pageId), [PLAN]);
  render(<WorkItemDescription notesPageId={pageId} onOpenPage={vi.fn()} />);
  const view = await openEditor();
  loseAnswers(state);
  append(view, 'Mine.\n');
  let saved = false;
  await act(async () => { saved = await saveOpenPageEdit(pageId, { overNewer }); });
  expect(saved).toBe(true);
  expect(state.head()).toMatchObject({ version: 2, body: PLAN + 'Mine.\n' });
  expect(await screen.findByText('Saved')).toBeInTheDocument();
  expect(readPageDraft(pageId)).toBeNull();
});

it('waits for the check of a draft it found, though the page’s newest version already holds the draft', async () => {
  const pageId = 'in-place-lost-checking';
  const state = await leaveUnsaved(pageId, 'Mine.\n');
  await settledPageSaves(pageId);
  state.answers.save = undefined;
  state.write(PLAN + 'The agent’s line.\n');
  let release = () => {};
  state.answers.version = (version, answer) => (version === 1
    ? new Promise(resolve => { release = () => resolve(answer()); }) : answer());
  const { rerender } = render(<WorkItemDescription notesPageId={pageId} onOpenPage={vi.fn()} />);
  await waitFor(() => expect(state.reads.versions).toEqual([1]));
  state.write(PLAN + 'Mine.\n');
  rerender(<WorkItemDescription notesPageId={pageId} onOpenPage={vi.fn()} fileRead={1} />);
  await settle();
  const before = state.reads.page;
  let saved = true;
  await act(async () => { saved = await saveOpenPageEdit(pageId, { overNewer: false }); });
  expect(saved).toBe(false);
  expect(state.reads.page).toBe(before + 1);
  await act(async () => release());
  await openEditor();
  /* The restored draft's Discard shows in the status region, two frames after it gets its line. */
  expect(await screen.findByRole('button', { name: 'Discard' })).toBeVisible();
  await act(async () => { saved = await saveOpenPageEdit(pageId, { overNewer: false }); });
  expect(saved).toBe(true);
  expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull();
  expect(readPageDraft(pageId)).toBeNull();
  expect(state.saves).toEqual([]);
});

/* Lets the requests the sidecar answered, and what they started, run to
   their end, with the clock faked or not. */
async function flushTasks() {
  for (let task = 0; task < 3; task += 1) await act(() => new Promise(resolve => { setImmediate(resolve); }));
}

it('shows the newer line when a follow can’t read the newer version', async () => {
  const state = sidecar(noteOf('in-place-follow-read-fails'), ['First line.']);
  state.answers.version = (version, answer) => (version === 2 ? json({}, 500) : answer());
  render(<WorkItemDescription notesPageId="in-place-follow-read-fails" onOpenPage={vi.fn()} />);
  const view = await openEditor();
  state.write('First line.\nThe agent’s line.');
  /* The version list learns of the version before the page is read again, so the follow reads it by its number. */
  act(() => { window.dispatchEvent(new Event('focus')); });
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
  render(<WorkItemDescription notesPageId="in-place-follow-typed" onOpenPage={vi.fn()} />);
  const view = await openEditor();
  state.write('First line.\nThe agent’s line.');
  act(() => { window.dispatchEvent(new Event('focus')); });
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
  /* The pause's save waits for the merge, so it can't drop the agent's line. */
  expect(await screen.findByText('Not saved: a newer version is available')).toBeVisible();
  expect(state.saves).toEqual([]);
});

it('reads the page a bounded number of times after a read fails, however often it draws', async () => {
  const pageId = 'in-place-read-fails';
  const state = sidecar(noteOf(pageId), ['First line.']);
  /* The window saves version 2, so an opening on version 1 reads the page again. */
  const first = render(<WorkItemDescription notesPageId={pageId} onOpenPage={vi.fn()} />);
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
  const { rerender } = render(<WorkItemDescription notesPageId={pageId} onOpenPage={vi.fn()} />);
  expect(await screen.findByText('Couldn’t load this page.')).toBeVisible();
  await openingAnswered(pageId);
  const settled = state.reads.page - before;
  /* The read that showed version 1, then two for each opening that began
     before the failure showed: the page's own read again, and the opening's. */
  expect(settled).toBeLessThanOrEqual(5);
  for (let draw = 0; draw < 3; draw += 1) {
    rerender(<WorkItemDescription notesPageId={pageId} onOpenPage={vi.fn()} navigationActive={draw % 2 === 0} />);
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
  const { rerender } = render(<WorkItemDescription notesPageId="in-place-switch-first" onOpenPage={vi.fn()} />);
  const view = await openEditor();

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  append(view, '\nA typed line.');
  await advance(IN_PLACE_IDLE_MS / 2);
  expect(firstState.saves).toEqual([]);
  rerender(<WorkItemDescription notesPageId="in-place-switch-second" onOpenPage={vi.fn()} />);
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
  const both = (refreshRead: number) => <>
    <WorkItemDescription notesPageId="in-place-library" onOpenPage={vi.fn()} />
    <div data-testid="library"><LibraryPage {...libraryProps} summary={note} navigationActive={false} refreshRead={refreshRead} /></div>
  </>;
  const { rerender } = render(both(0));
  const library = within(screen.getByTestId('library'));
  expect(await library.findByText('First line.')).toBeVisible();
  const view = await openEditor();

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
  const at = (versionsRequest: number) =>
    <WorkItemDescription notesPageId="in-place-versions" onOpenPage={vi.fn()} caption="shared" versionsRequest={versionsRequest} />;
  const panel = () => screen.queryByRole('complementary', { name: 'Versions' });
  const { rerender } = render(at(1));
  await openEditor();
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
});

it('says who keeps the User story up to date, with Versions, where the page asks for the caption', async () => {
  sidecar(noteOf('in-place-caption'), ['First line.']);
  const at = (caption?: 'shared' | 'yours') =>
    <WorkItemDescription notesPageId="in-place-caption" onOpenPage={vi.fn()} caption={caption} />;
  const { rerender } = render(at());
  await openEditor();
  expect(screen.queryByRole('button', { name: 'Versions' })).toBeNull();
  rerender(at('shared'));
  expect(screen.getByText('You and the agents keep it up to date ·')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Versions' })).toBeVisible();
  expect(screen.queryByRole('button', { name: /Edit|Done/ })).toBeNull();
  rerender(at('yours'));
  expect(screen.getByText('You keep it up to date ·')).toBeVisible();
});

it('saves nothing after a letter typed and deleted', async () => {
  const state = sidecar(noteOf('in-place-letter'), ['# Goal\n\nFirst  line.  \n']);
  render(<WorkItemDescription notesPageId="in-place-letter" onOpenPage={vi.fn()} />);
  const view = await openEditor();
  const end = view.state.doc.length;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  append(view, 'x');
  act(() => view.dispatch({ changes: { from: end, to: end + 1 }, userEvent: 'delete.backward' }));
  await advance(IN_PLACE_IDLE_MS);
  await advance(100);
  vi.useRealTimers();
  await settle();
  expect(state.saves).toEqual([]);
  expect(view.state.sliceDoc()).toBe('# Goal\n\nFirst  line.  \n');
});

it('hides the Markdown marks outside the caret’s span', async () => {
  sidecar(noteOf('in-place-marks'), ['Keep the **timeout** short.']);
  render(<WorkItemDescription notesPageId="in-place-marks" onOpenPage={vi.fn()} />);
  const view = await openEditor();
  expect(view.contentDOM).toHaveTextContent('Keep the timeout short.');
});

it('opens a link on a click, and places no caret', async () => {
  const state = sidecar(noteOf('in-place-link'), ['Read [the plan](library:in-place-link#goal) first.']);
  const onOpenPage = vi.fn();
  render(<WorkItemDescription notesPageId="in-place-link" onOpenPage={onOpenPage} />);
  const view = await openEditor();
  const before = view.state.selection.main.head;
  const link = await screen.findByRole('link', { name: 'the plan' });
  fireEvent.mouseDown(link);
  fireEvent.mouseUp(link);
  fireEvent.click(link);
  await waitFor(() => expect(onOpenPage).toHaveBeenCalledOnce());
  expect(onOpenPage.mock.calls[0][0]).toMatchObject({ id: 'in-place-link', heading: 'doc-goal' });
  expect(view.state.selection.main.head).toBe(before);
  expect(view.hasFocus).toBe(false);
  expect(state.saves).toEqual([]);
});

it('closes the editor when the file becomes read-only, and keeps the typed line for when it takes a save again', async () => {
  const pageId = 'in-place-retired';
  const state = sidecar(noteOf(pageId), ['First line.']);
  const at = (fileRead: number) => <WorkItemDescription notesPageId={pageId} onOpenPage={vi.fn()} fileRead={fileRead} />;
  const { rerender } = render(at(0));
  append(await openEditor(), '\nA typed line.');
  state.file.state = 'link';
  rerender(at(1));
  await waitFor(() => expect(screen.getByText(/This file is a link/)).toBeVisible());
  await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Markdown' })).toBeNull());
  expect(screen.getByText(/This file is a link/)).toBeVisible();
  expect(state.saves).toEqual([]);
  state.file.state = 'ok';
  rerender(at(2));
  expect((await openEditor()).state.sliceDoc()).toBe('First line.\nA typed line.');
});

/* A work item's page: Overview's User story stays mounted, and Details
   draws its own only while its tab shows. */
function Tabs({ pageId, tab }: { pageId: string; tab: 'overview' | 'details' }) {
  return <>
    {tab === 'details' && <div data-testid="details"><WorkItemDescription notesPageId={pageId} onOpenPage={vi.fn()} caption="shared" /></div>}
    <div data-testid="overview" hidden={tab !== 'overview'}>
      <WorkItemDescription notesPageId={pageId} onOpenPage={vi.fn()} visible={tab === 'overview'} />
    </div>
  </>;
}

async function editorIn(testId: string): Promise<EditorView> {
  await waitFor(() => expect(screen.getByTestId(testId).querySelector('.cm-content')).not.toBeNull(), { timeout: 3000 });
  expect(document.querySelectorAll('.cm-editor')).toHaveLength(1);
  return openEditor();
}

it('hands the one editor between Overview and Details with every typed line', async () => {
  const pageId = 'in-place-tabs';
  const state = sidecar(noteOf(pageId), ['First line.']);
  const { rerender } = render(<Tabs pageId={pageId} tab="overview" />);
  append(await editorIn('overview'), '\nFrom Overview.');
  rerender(<Tabs pageId={pageId} tab="details" />);
  const details = await editorIn('details');
  expect(details.state.sliceDoc()).toBe('First line.\nFrom Overview.');
  append(details, '\nFrom Details.');
  rerender(<Tabs pageId={pageId} tab="overview" />);
  expect((await editorIn('overview')).state.sliceDoc()).toBe('First line.\nFrom Overview.\nFrom Details.');
  expect(screen.queryByText(/Unsaved draft restored/)).toBeNull();
  expect(state.saves).toEqual([
    { base_version: 1, body_markdown: 'First line.\nFrom Overview.' },
    { base_version: 2, body_markdown: 'First line.\nFrom Overview.\nFrom Details.' },
  ]);
  expect(readPageDraft(pageId)).toBeNull();
});

const recovered = (pageId: string, baseVersion = 1) => writePageDraft({
  pageId, baseVersion, separator: '\n', bom: false, text: 'Recovered line.', savedAt: Date.now() - 60_000,
});

it('saves a recovered draft by itself after two minutes on screen', async () => {
  const pageId = 'in-place-restored-idle';
  const state = sidecar(noteOf(pageId), ['First line.']);
  recovered(pageId);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
  render(<WorkItemDescription notesPageId={pageId} onOpenPage={vi.fn()} />);
  expect(await screen.findByText(/Unsaved draft restored/)).toBeVisible();
  await advance(DRAFT_IDLE_MS / 2);
  expect(state.saves).toEqual([]);
  await advance(DRAFT_IDLE_MS);
  vi.useRealTimers();
  await waitFor(() => expect(state.saves).toEqual([{ base_version: 1, body_markdown: 'Recovered line.' }]));
});

it('saves a recovered draft as its tab closes, before the other tab opens', async () => {
  const pageId = 'in-place-restored-tab';
  const state = sidecar(noteOf(pageId), ['First line.']);
  recovered(pageId);
  const { rerender } = render(<Tabs pageId={pageId} tab="details" />);
  await editorIn('details');
  /* The status region shows a new line two frames after it gets it. */
  expect(await screen.findByText(/Unsaved draft restored/)).toBeVisible();
  rerender(<Tabs pageId={pageId} tab="overview" />);
  expect((await editorIn('overview')).state.sliceDoc()).toBe('Recovered line.');
  expect(state.saves).toEqual([{ base_version: 1, body_markdown: 'Recovered line.' }]);
  expect(screen.queryByText(/Unsaved draft restored/)).toBeNull();
});

it('never saves a recovered draft over a newer version', async () => {
  const pageId = 'in-place-restored-newer';
  const state = sidecar(noteOf(pageId), ['First line.', 'First line.\nThe agent’s line.']);
  recovered(pageId);
  const { unmount } = render(<WorkItemDescription notesPageId={pageId} onOpenPage={vi.fn()} />);
  await openEditor();
  expect(await screen.findByRole('button', { name: 'Merge' })).toBeVisible();
  unmount();
  await settle();
  expect(state.saves).toEqual([]);
  expect(readPageDraft(pageId)).toMatchObject({ baseVersion: 1, text: 'Recovered line.' });
});

it('shows Comments and notes under the text only while it holds something', async () => {
  const pageId = 'in-place-tray';
  const state = sidecar(noteOf(pageId), ['First line.']);
  const notes: TrayNote[] = [];
  let sendReads = 0;
  state.answers.tray = pathname => {
    if (pathname.endsWith(FACTORY_TRAY_SENDS_PATH)) sendReads += 1;
    return pathname.endsWith(FACTORY_TRAY_NOTES_PATH) ? json({ notes, writer: null, returned: null }) : null;
  };
  const at = (trayChanged: number) => <WorkItemDescription notesPageId={pageId} onOpenPage={vi.fn()} trayChanged={trayChanged} />;
  const { rerender } = render(at(0));
  const view = await openEditor();
  await settle();
  expect(screen.queryByRole('group', { name: /Comments and notes/ })).toBeNull();

  notes.push({
    note_id: 'n1', page_id: pageId, project_id: 'auth', note: 'Which line?', created_at: CREATED,
    anchor: { page_id: pageId, version: 1, quote: 'First', end_quote: null, prefix: '', suffix: ' line.', block_line: 1 } as TrayNote['anchor'],
  });
  const before = sendReads;
  rerender(at(1));
  const card = await screen.findByRole('group', { name: /Comments and notes/ });
  expect(within(card).getByText('Which line?')).toBeVisible();
  expect(view.dom.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(sendReads).toBeGreaterThan(before);
});

it('shows Comments and notes with Retry when its notes can’t load', async () => {
  const pageId = 'in-place-tray-failed';
  const state = sidecar(noteOf(pageId), ['First line.']);
  state.answers.tray = pathname => (pathname.endsWith(FACTORY_TRAY_NOTES_PATH) ? json({}, 500) : null);
  render(<WorkItemDescription notesPageId={pageId} onOpenPage={vi.fn()} />);
  const card = await screen.findByRole('group', { name: /Comments and notes/ });
  expect(within(card).getByRole('button', { name: 'Retry' })).toBeVisible();
});
