/* Eleven pages for the Library's Markdown editor in a real browser.
   `?editor=findings` opens Clock test, a findings page Build saved last, at
   version 5. `?editor=note` opens a work item's note at version 2.
   `?editor=crlf` opens Line endings, 200 lines whose file starts with a byte
   order mark and ends every line with CRLF, at version 1, which an edit
   outside Cowork saved. `?editor=login` opens Login flake, a findings page
   the user saved last, at version 5, with the canvas boards' text and
   version history. `?editor=plan` opens Retry the sync job, a plan page
   with a Mermaid diagram, at version 1. `?editor=image` opens Screens from
   the CI run, a findings page with a screenshot, at version 1.
   `?editor=blocks` opens Retry timings, a findings page with a table, a
   code block and a small image, at version 1. `?editor=preview` opens Live
   preview, the page preview-page.ts holds, at version 1.
   `?editor=caret-board` opens Sync retries: two things to fix before
   review, the page caret-board-page.ts holds, at version 1.
   `?editor=steps` opens Where the time goes, the long page steps-page.ts
   holds, at version 1, and `?editor=story` opens the same text as a work
   item's User story, which main.tsx mounts in a side column. The page,
   version list, version and save routes answer here as the sidecar does,
   main.tsx answers the page-file route from images-pages.ts, and
   `?proof=missing` answers every save as the sidecar answers a window
   without its proof. The pasted-image route stores an image as the sidecar
   does, by a name of its own under `images/`, refuses one over
   LIBRARY_MAX_FILE_BYTES or whose bytes are no PNG, and the page-file route
   serves the images it stored. main.tsx puts the hooks below on `window`. */
import { EditorView } from '@codemirror/view';
import { LIBRARY_MAX_BODY_BYTES, LIBRARY_MAX_FILE_BYTES } from '../../src/shared/factory-contract';
import { PREVIEW_FILE } from './preview-page';
import { CARET_BOARD_BODY, CARET_BOARD_TITLE } from './caret-board-page';
import { STEPS_BODY } from './steps-page';
import type {
  PageActor, PageSave, PageSummary, PageVersion, PageVersionDetail, PageWriteResult, WrittenVersion,
} from '../../src/renderer/cowork/factory/library/pages';
import { versionListOf } from '../../src/renderer/cowork/factory/library/versionListFixtures';

/* How the next save fails: with this HTTP status, or with no answer, as when
   the sidecar is unreachable. */
export type SaveFailureMode = number | 'network';

declare global {
  /* The hooks a test calls, set on an `?editor` page only. */
  interface Window {
    /* Build saves a version, by default the head's body with its last
       paragraph changed and no summary, and the list announces it as its
       stream does. The version builds on `base`, by default the head. */
    agentSaves(body?: string, summary?: string, base?: number): void;
    /* The same, for an edit made outside Cowork. */
    outsideEdit(body?: string): void;
    /* Leave and reopen the page with the same stored versions and files. */
    closePage(): void;
    openPage(readOnly?: boolean): void;
    /* A new read finds the file writable while its last version is open, or
       finds that it takes no more saves while the editor is. */
    makeWritable(): void;
    makeReadOnly(): void;
    /* Every save the window posted, in order, as the save route read it. */
    posts: PageSave[];
    failNextSave(failure: SaveFailureMode): void;
    /* The next save waits for releaseSave() before the route answers it. */
    holdNextSave(): void;
    releaseSave(): void;
    /* Reads of one version answer 500 until this is called with false. */
    failVersionReads(fail: boolean): void;
    /* The size of each image the window posted to the pasted-image route, in order. */
    imagePosts: number[];
    /* The next pasted image waits for releaseImage() before the route answers it. */
    holdNextImage(): void;
    releaseImage(): void;
    /* The Markdown editor's text as its document holds it, with the file's
       own line breaks and without a byte order mark, which live preview's
       drawing hides from the DOM's text. */
    editorText(): string;
    /* Where the editor's main caret is: its line, counted from 1, and how far
       into that line it sits. */
    editorCaret(): EditorCaret;
    /* How far down the window the row of the main caret starts, in pixels. */
    caretTop(): number;
  }
}

export interface EditorCaret {
  line: number;
  column: number;
}

export type EditorHooks = Pick<
  Window, 'agentSaves' | 'outsideEdit' | 'posts' | 'failNextSave' | 'holdNextSave' | 'releaseSave' | 'failVersionReads'
  | 'imagePosts' | 'holdNextImage' | 'releaseImage' | 'editorText' | 'editorCaret' | 'caretTop'
>;

/* What the list shows after a version lands: the page's summary, and the
   version a `report.written` names, or null when none does, as after the
   window's own save, which the sidecar announces only as a state change. */
export type ListListener = (summary: PageSummary, written: WrittenVersion | null) => void;

export interface EditorFixture {
  setReadOnly: (value: boolean) => void;
  summary: PageSummary;
  /* The route's answer, or null for a request to another page. */
  answer: (url: URL, init?: RequestInit) => Promise<Response> | null;
  /* Calls `listener` each time a version lands, and answers the call that stops it. */
  subscribe: (listener: ListListener) => () => void;
  hooks: EditorHooks;
}

const BUILD: PageActor = { kind: 'session', id: 'build-12a' };
const YOU: PageActor = { kind: 'user', id: 'owner' };
const OUTSIDE: PageActor = { kind: 'external', id: null };
const MINUTE = 60_000;
/* An hour and a day in minutes, the unit of a version's `minutesAgo`. */
const HOUR = 60;
const DAY = 24 * HOUR;

/* One stored version, as a fixture page lists it. */
interface FixtureVersion {
  actor: PageActor;
  body: string;
  minutesAgo: number;
  summary?: string;
  /* The version a restore copied. */
  restoredFrom?: number;
}

interface FixturePage {
  summary: Omit<PageSummary, 'head_version' | 'updated_at'>;
  /* Oldest first. */
  versions: FixtureVersion[];
}

/* A stored version before its digest, which the routes add. */
type StoredVersion = Omit<PageVersionDetail, 'sha256'>;

const LISTED = {
  project_id: 'project-cowork', project_name: 'cowork', writer_name: null, asked: null, read_at: null,
  trashed_at: null, file_missing: false,
} as const satisfies Partial<PageSummary>;

function markdown(...blocks: string[]): string {
  return blocks.join('\n\n') + '\n';
}

function findingsPage(): FixturePage {
  const first = markdown('# Clock test', 'The clock drifts.', 'The cause is unknown.', '## What I recommend', 'Watch it for a day.');
  const second = first.replace('The cause is unknown.', 'The cause is the NTP poll.');
  const third = second.replace('The clock drifts.', 'The clock drifts by 2 s an hour.');
  const fourth = third.replace('The cause is the NTP poll.', 'The cause is the NTP poll interval, which is 1024 s.');
  const fifth = fourth.replace('Watch it for a day.', 'Set the poll interval to 64 s and watch the drift for a day.');
  return {
    summary: {
      ...LISTED, page_id: 'page-clock', kind: 'findings', title: 'Clock test', path: 'findings/clock-test.md',
      writer_session_id: 'build-12a', writer_flow_agent: 'build', work_item_id: null, work_item_title: null,
    },
    versions: [
      { actor: BUILD, body: first, minutesAgo: 3 * DAY },
      { actor: BUILD, body: second, minutesAgo: 2 * DAY, summary: 'Add the cause' },
      { actor: OUTSIDE, body: third, minutesAgo: 26 * HOUR },
      { actor: YOU, body: fourth, minutesAgo: 3 * HOUR },
      { actor: BUILD, body: fifth, minutesAgo: 42, summary: 'Recommend a shorter poll' },
    ],
  };
}

function notePage(): FixturePage {
  const first = markdown('The upload test fails about one run in ten on the CI runner.', 'Source: https://example.test/issues/12');
  return {
    summary: {
      ...LISTED, page_id: 'page-note', kind: 'user_story', title: 'Retry the flaky upload test', path: 'notes/wi-12.md',
      writer_session_id: null, writer_flow_agent: null,
      work_item_id: 'wi-12', work_item_title: 'Retry the flaky upload test',
    },
    versions: [
      { actor: YOU, body: first, minutesAgo: 2 * DAY },
      { actor: YOU, body: first + '\nStart with the runner that failed last.\n', minutesAgo: DAY },
    ],
  };
}

/* 200 lines after a byte order mark, each ending in CRLF. Only line 40
   holds the word "amber". */
function lineEndingsPage(): FixturePage {
  const items = Array.from({ length: 198 }, (_, index) => {
    const line = index + 3;
    return line === 40
      ? '- Line 40: the clock read 40 ms, and the light turned amber.'
      : `- Line ${line}: the clock read ${line} ms.`;
  });
  const body = '﻿' + ['# Line endings', '', ...items].map(line => line + '\r\n').join('');
  return {
    summary: {
      ...LISTED, page_id: 'page-line-endings', kind: 'findings', title: 'Line endings', path: 'findings/line-endings.md',
      writer_session_id: 'build-12a', writer_flow_agent: 'build', work_item_id: null, work_item_title: null,
    },
    versions: [{ actor: OUTSIDE, body, minutesAgo: 5 * HOUR }],
  };
}

/* The canvas boards' finding: Build wrote it, an outside edit added a
   section, the user restored version 1, Build added How I checked, and the
   user added the section back as version 5. */
function loginPage(): FixturePage {
  const title = '# Login flake: the cookie parser throws on an empty Set-Cookie header';
  const found = ['## What I found', '17 of 20 runs passed. In the three that failed, every failure follows a login response with an empty `Set-Cookie` header. The test isn’t flaky: the cookie parser throws.'];
  const stands = ['## Where it stands', 'Part b is done. The header still arrives empty when the session store is down, so part a stays open.'];
  const recommend = ['## What I recommend', 'Keep both parts, and run the login test 50 times before review.'];
  const checked = ['## How I checked', 'I ran `pnpm test login --repeat 20` on the branch and logged each response’s headers.'];
  const first = markdown(title, ...found, ...recommend);
  return {
    summary: {
      ...LISTED, page_id: 'page-login', kind: 'findings', title: title.slice(2), path: 'findings/login-flake.md',
      writer_session_id: 'build-12a', writer_flow_agent: 'build',
      work_item_id: 'wi-11', work_item_title: 'Fix the flaky login test',
      /* Read, as on the reader boards, so Mark unread shows enabled. */
      read_at: new Date(Date.now() - HOUR * 60_000).toISOString(),
    },
    versions: [
      { actor: BUILD, body: first, minutesAgo: 4 * DAY },
      { actor: OUTSIDE, body: markdown(title, ...found, ...stands, ...recommend), minutesAgo: 3 * DAY },
      { actor: YOU, body: first, minutesAgo: 3 * DAY - HOUR, restoredFrom: 1 },
      { actor: BUILD, body: markdown(title, ...found, ...recommend, ...checked), minutesAgo: 3 * HOUR, summary: 'added How I checked' },
      { actor: YOU, body: markdown(title, ...found, ...stands, ...recommend, ...checked), minutesAgo: 8 },
    ],
  };
}

/* A plan whose first section is a Mermaid flowchart. */
function planPage(): FixturePage {
  const diagram = [
    '```mermaid', 'flowchart LR',
    '  fetch --> fail["503 or timeout"] --> wait["wait 1, 2, 4 s"] --> retry["retry, up to 3"] --> upsert["upsert the row"]',
    '```',
  ].join('\n');
  return {
    summary: {
      ...LISTED, page_id: 'page-plan', kind: 'plan', title: 'Retry the sync job on network errors', path: 'plans/retry-sync.md',
      writer_session_id: 'build-14b', writer_flow_agent: 'build',
      work_item_id: 'wi-14', work_item_title: 'Add retry to the sync job',
    },
    versions: [{
      actor: { kind: 'session', id: 'build-14b' }, minutesAgo: 2 * HOUR,
      body: markdown('# Retry the sync job on network errors', '## How a retry runs', diagram,
        '## Tests', 'A timeout, a 503, and a success on the second try.'),
    }],
  };
}

/* A finding with a screenshot between two paragraphs. The image's path
   names a file images-pages.ts draws. */
function imagePage(): FixturePage {
  return {
    summary: {
      ...LISTED, page_id: 'page-ci-screens', kind: 'findings', title: 'Screens from the CI run', path: 'findings/ci-screens.md',
      writer_session_id: 'build-12a', writer_flow_agent: 'build', work_item_id: null, work_item_title: null,
    },
    versions: [{
      actor: BUILD, minutesAgo: HOUR,
      body: markdown('# Screens from the CI run', 'Before the trace.', '![CI trace](../images/small.png)', 'The upload step failed.'),
    }],
  };
}

/* A finding with the blocks that a wide column lays out on their own
   terms: a table and a code block, which run the column's width, and an
   image, which keeps its own size. */
function blocksPage(): FixturePage {
  const table = ['| Attempt | Wait | Result |', '| --- | --- | --- |', '| 1 | 1 s | 503 |', '| 2 | 2 s | timeout |', '| 3 | 4 s | ok |'].join('\n');
  const code = ['```ts', 'await retry(fetchRows, { attempts: 3, backoff: [1_000, 2_000, 4_000] });', '```'].join('\n');
  return {
    summary: {
      ...LISTED, page_id: 'page-retry-timings', kind: 'findings', title: 'Retry timings', path: 'findings/retry-timings.md',
      writer_session_id: 'build-12a', writer_flow_agent: 'build', work_item_id: null, work_item_title: null,
    },
    versions: [{
      actor: BUILD, minutesAgo: HOUR,
      body: markdown('# Retry timings', table, code, '![CI trace](../images/small.png)'),
    }],
  };
}

/* Every construct live preview draws, in a CRLF file with a byte order mark. */
function previewPage(): FixturePage {
  return {
    summary: {
      ...LISTED, page_id: 'page-live-preview', kind: 'findings', title: 'Live preview', path: 'findings/live-preview.md',
      writer_session_id: 'build-12a', writer_flow_agent: 'build', work_item_id: null, work_item_title: null,
    },
    versions: [{ actor: BUILD, minutesAgo: HOUR, body: PREVIEW_FILE }],
  };
}

/* Board WI-Edit-A1-Caret's findings page. */
function caretBoardPage(): FixturePage {
  return {
    summary: {
      ...LISTED, read_at: new Date().toISOString(), page_id: 'page-sync-retries', kind: 'findings', title: CARET_BOARD_TITLE, path: 'findings/sync-retries.md',
      writer_session_id: 'build-12a', writer_flow_agent: 'build', work_item_id: null, work_item_title: null,
    },
    versions: [{ actor: BUILD, minutesAgo: HOUR, body: CARET_BOARD_BODY }],
  };
}

/* A page longer than its view, and the same text as a User story. */
function stepsPage(): FixturePage {
  return {
    summary: {
      ...LISTED, page_id: 'page-steps', kind: 'findings', title: 'Where the time goes', path: 'findings/steps.md',
      writer_session_id: 'build-12a', writer_flow_agent: 'build', work_item_id: null, work_item_title: null,
    },
    versions: [{ actor: BUILD, minutesAgo: HOUR, body: STEPS_BODY }],
  };
}

function storyPage(): FixturePage {
  return {
    summary: {
      ...LISTED, page_id: 'page-story', kind: 'user_story', title: 'Find where the time goes', path: 'notes/wi-15.md',
      writer_session_id: null, writer_flow_agent: null, work_item_id: 'wi-15', work_item_title: 'Find where the time goes',
    },
    versions: [{ actor: YOU, minutesAgo: HOUR, body: STEPS_BODY }],
  };
}

const PAGES = new Map<string, () => FixturePage>([
  ['findings', findingsPage], ['note', notePage], ['crlf', lineEndingsPage], ['login', loginPage], ['plan', planPage],
  ['image', imagePage], ['blocks', blocksPage], ['preview', previewPage], ['caret-board', caretBoardPage],
  ['steps', stepsPage], ['story', storyPage],
]);

/* The body with a sentence added to its last paragraph, keeping its line breaks. */
function withLastParagraphChanged(body: string, sentence: string): string {
  const separator = body.includes('\r\n') ? '\r\n' : '\n';
  const lines = body.split(separator);
  let last = lines.length - 1;
  while (last > 0 && lines[last].trim() === '') last -= 1;
  lines[last] += ' ' + sentence;
  return lines.join(separator);
}

/* The editor whose content the page names Markdown. */
function markdownEditor(): EditorView {
  const content = document.querySelector('.cm-content[aria-label="Markdown"]');
  const view = content && EditorView.findFromDOM(content.closest<HTMLElement>('.cm-editor')!);
  if (!view) throw new Error('No Markdown editor on the page');
  return view;
}

function editorText(): string {
  return markdownEditor().state.sliceDoc();
}

function editorCaret(): EditorCaret {
  const { state } = markdownEditor();
  const { head } = state.selection.main;
  const line = state.doc.lineAt(head);
  return { line: line.number, column: head - line.from };
}

function caretTop(): number {
  const view = markdownEditor();
  const row = view.coordsAtPos(view.state.selection.main.head);
  if (!row) throw new Error('The caret has no place on screen');
  return row.top;
}

/* The lowercase hex SHA-256 of the text's UTF-8 bytes, as the sidecar names a version's body. */
async function sha256(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

/* The save route's body, or null when it isn't a PageSave. */
function readSave(body: RequestInit['body']): PageSave | null {
  let value: unknown;
  try {
    value = JSON.parse(String(body));
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null || !('base_version' in value) || !('body_markdown' in value)
    || !('save_id' in value)) return null;
  const { base_version, body_markdown, save_id } = value;
  const summary = 'summary' in value ? value.summary : null;
  if (typeof base_version !== 'number' || typeof body_markdown !== 'string' || typeof save_id !== 'string') return null;
  if (summary !== null && summary !== undefined && typeof summary !== 'string') return null;
  return { base_version, body_markdown, save_id, summary };
}

/* The sidecar's WindowProof refusal: 403, its reason as the body's detail and in a header. */
function proofRefusal(): Response {
  return Response.json({ detail: 'window_proof_required' }, {
    status: 403, headers: { 'X-Cowork-Reason': 'window_proof_required' },
  });
}

/* The save route's refusal of a body over LIBRARY_MAX_BODY_BYTES. */
function tooLarge(size: number): Response {
  return Response.json({ detail: { error: 'too_large', size, limit: LIBRARY_MAX_BODY_BYTES } }, { status: 413 });
}

export function editorFixture(params: URLSearchParams): EditorFixture | null {
  const name = params.get('editor');
  if (!name) return null;
  const build = PAGES.get(name);
  if (!build) throw new Error(`No editor page named ${name}`);
  const page = build();
  let readOnly = params.has('readonly');
  if (params.has('links')) page.versions[page.versions.length - 1].body += '\n[Other finding](library:page-findings)\n';
  const proofMissing = params.get('proof') === 'missing';
  const now = Date.now();
  const versions: StoredVersion[] = [];
  const listeners = new Set<ListListener>();
  const posts: PageSave[] = [];
  let nextFailure: SaveFailureMode | null = null;
  let versionReadsFail = false;
  let held: Promise<void> | null = null;
  let release: (() => void) | null = null;
  const imagePosts: number[] = [];
  const storedImages = new Map<string, Blob>();
  let imageHeld: Promise<void> | null = null;
  let releaseImage: (() => void) | null = null;

  function head(): StoredVersion {
    return versions[versions.length - 1];
  }
  function summaryNow(): PageSummary {
    return { ...page.summary, head_version: head().version, updated_at: head().created_at };
  }
  function add(
    actor: PageActor, body: string, base: number | null, createdAt: number, summary: string | null, restoredFrom: number | null = null,
  ): StoredVersion {
    const version: StoredVersion = {
      page_id: page.summary.page_id, version: versions.length + 1, actor, summary, base_version: base,
      restored_from: restoredFrom, created_at: new Date(createdAt).toISOString(), body_markdown: body,
    };
    versions.push(version);
    return version;
  }
  for (const { actor, body, minutesAgo, summary, restoredFrom } of page.versions) {
    add(actor, body, versions.length || null, now - minutesAgo * MINUTE, summary ?? null, restoredFrom ?? null);
  }

  function announce(written: WrittenVersion | null) {
    const summary = summaryNow();
    for (const listener of listeners) listener(summary, written);
  }

  /* Someone other than the window saves a version, and the list's stream names it. */
  function savedElsewhere(actor: PageActor, sentence: string, body?: string, summary?: string, base = head().version) {
    const text = body ?? withLastParagraphChanged(head().body_markdown, sentence);
    const saved = add(actor, text, base, Date.now(), summary ?? null);
    announce({ version: saved.version, concurrent_with: null, concurrent_actor: null, actor_name: null });
  }

  /* The save route. It adds the window's text as the user's version, even
     when the head moved past its base, and names the head it landed on. A
     save sent again with the id of one that landed answers that save's
     version and adds none. */
  const landed = new Map<string, PageWriteResult>();
  async function save(init?: RequestInit): Promise<Response> {
    const posted = readSave(init?.body);
    if (!posted) return Response.json({ detail: 'Not a page save' }, { status: 422 });
    posts.push(posted);
    const earlier = landed.get(posted.save_id);
    if (earlier) return Response.json(earlier, { status: 201 });
    const wait = held;
    held = null;
    if (wait) await wait;
    const size = new TextEncoder().encode(posted.body_markdown).length;
    const failure = nextFailure;
    nextFailure = null;
    if (failure === 'network') throw new TypeError('Failed to fetch');
    if (failure === 403 || (failure === null && proofMissing)) return proofRefusal();
    if (failure === 413 || (failure === null && size > LIBRARY_MAX_BODY_BYTES)) return tooLarge(size);
    if (failure !== null) return Response.json({}, { status: failure });
    const landedOn = head().version;
    const saved = add(YOU, posted.body_markdown, posted.base_version, Date.now(), posted.summary ?? null);
    announce(null);
    const result: PageWriteResult = {
      page_id: page.summary.page_id, version: saved.version,
      concurrent_with: posted.base_version < landedOn ? landedOn : null,
    };
    landed.set(posted.save_id, result);
    return Response.json(result, { status: 201 });
  }

  /* The pasted-image route: a name of the route's own under `images/`, and
     the link from the page's folder, as the sidecar answers. */
  async function storeImage(init?: RequestInit): Promise<Response> {
    if (proofMissing) return proofRefusal();
    const file = (init?.body as FormData).get('file') as Blob;
    imagePosts.push(file.size);
    const wait = imageHeld;
    imageHeld = null;
    if (wait) await wait;
    if (file.size > LIBRARY_MAX_FILE_BYTES) {
      return Response.json({ detail: { error: 'too_large', max_bytes: LIBRARY_MAX_FILE_BYTES } }, { status: 413 });
    }
    const signature = new Uint8Array(await file.slice(0, 8).arrayBuffer());
    if (signature.join() !== [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].join()) {
      return Response.json({ detail: { error: 'unsupported_image' } }, { status: 415 });
    }
    const name = crypto.randomUUID().replaceAll('-', '') + '.png';
    storedImages.set('images/' + name, new Blob([file], { type: 'image/png' }));
    const folders = page.summary.path.split('/').length - 1;
    return Response.json({
      path: 'images/' + name, link: '../'.repeat(folders) + 'images/' + name, size: file.size, media_type: 'image/png',
    }, { status: 201 });
  }

  const base = '/factory/library/pages/' + page.summary.page_id;
  async function route(path: string, init?: RequestInit): Promise<Response> {
    const method = init?.method ?? 'GET';
    if (path === base && method === 'GET') {
      return Response.json({
        ...summaryNow(), version: head().version, body_markdown: head().body_markdown, file_state: readOnly ? 'unreadable' : 'ok',
      });
    }
    if (path === base + '/versions' && method === 'POST') return save(init);
    if (path === base + '/images' && method === 'POST') return storeImage(init);
    if (path === base + '/versions' && method === 'GET') {
      const rows: PageVersion[] = await Promise.all([...versions].reverse().map(async ({ body_markdown, ...row }) => ({
        ...row, sha256: await sha256(body_markdown),
      })));
      return Response.json(versionListOf(rows));
    }
    const [, number] = path.slice(base.length).match(/^\/versions\/(\d+)$/) ?? [];
    const found = versions.find(row => row.version === Number(number));
    if (method !== 'GET' || !found) return Response.json({ detail: 'not_found' }, { status: 404 });
    if (versionReadsFail) return Response.json({}, { status: 500 });
    const detail: PageVersionDetail = { ...found, sha256: await sha256(found.body_markdown) };
    return Response.json(detail);
  }

  return {
    summary: summaryNow(),
    setReadOnly(value) { readOnly = value; },
    answer(url, init) {
      const path = url.pathname.slice(url.pathname.indexOf(base));
      if (path.startsWith(base + '/files/')) {
        const stored = storedImages.get(path.slice((base + '/files/').length).split('/').map(decodeURIComponent).join('/'));
        return stored ? Promise.resolve(new Response(stored, { headers: { 'Content-Type': stored.type } })) : null;
      }
      return path === base || path.startsWith(base + '/') ? route(path, init) : null;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    hooks: {
      agentSaves: (body, summary, from) => savedElsewhere(BUILD, 'Checked again on the build host.', body, summary, from),
      outsideEdit: body => savedElsewhere(OUTSIDE, 'Edited in another app.', body),
      posts,
      failNextSave: failure => { nextFailure = failure; },
      holdNextSave: () => {
        held = new Promise(resolve => { release = resolve; });
      },
      releaseSave: () => {
        release?.();
        release = null;
      },
      failVersionReads: fail => { versionReadsFail = fail; },
      imagePosts,
      holdNextImage: () => {
        imageHeld = new Promise(resolve => { releaseImage = resolve; });
      },
      releaseImage: () => {
        releaseImage?.();
        releaseImage = null;
      },
      editorText,
      editorCaret,
      caretTop,
    },
  };
}
