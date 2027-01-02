/* Test-only entry: the real Library list with its reads answered here, so
   Playwright can measure a row's title line (happy-dom has no layout). The
   pages are the Library list boards' sample pages. `?archived=1` opens the
   Archived pill; `?theme=dark` draws the dark theme. `?stale=1` loses Cowork once the
   rows show, so the list goes stale; `?failed=1` fails every list read, and `?pageFailed=1` every page read.
   `?lang=de` draws the list in another language. Every work item bar is
   linked, as in the window, where the Inbox opens a work item from it.
   `?folder=1` adds the pages R8-List v2 and E-Project v2 list from the
   project's own Library folder. `?n=<count>` lists that many generated pages
   instead, mostly Sources from the folder that a work item holds, so the
   main list shows them, and archives 500 more. `?notes=1` lists a notes
   folder shaped as a big project's: 8,864 Sources in the list's folder
   group, 618 of them in `projects/atlas/analysis`.
   `?images=1` adds the board's image files to the `?folder=1` folder.
   `?missing=1` marks every page from the folder as missing its file, as when
   the folder moves away.
   `?sync=1` adds a page in each state of the Linear sync, and a reminded one.
   A retry syncs its page.
   `window.listOneMorePage()` lists one more finding and tells the open
   streams, as after an agent writes one.
   body[data-ready] is set once the rows show, or the load error does. The
   `library-opened` measure runs from the first render to the next frame after
   the 20 ms check finds rows, so it reads at most one check and one frame
   late. */
import React from 'react';
import { linearFixture } from './linearFixture';
import { createRoot } from 'react-dom/client';
import { FactoryLibrary } from '../../src/renderer/cowork/factory/library/FactoryLibrary';
import { defaultPreferences, type PageKind, type PageSummary } from '../../src/renderer/cowork/factory/library/pages';
import { folderLevelAnswer, leftForFolderTree } from '../../src/renderer/cowork/factory/library/folderTreeFixtures';
import type { PageSyncSummary } from '../../src/shared/library-linear';
import { ToastProvider } from '../../src/renderer/cowork/components/ui/Toast';
import { WorkItemOpenerProvider } from '../../src/renderer/cowork/factory/inbox/workItemOpener';
import { changeLocale } from '../../src/renderer/lib/i18n';
import '../../src/renderer/cowork/styles/tailwind.css';
import '../../src/renderer/cowork/styles/globals.css';

const params = new URLSearchParams(location.search);
document.body.setAttribute('data-theme', params.get('theme') === 'dark' ? 'dark' : 'light');

const PROJECT = { id: 'general', name: 'general' };
const TODAY = new Date().toISOString();
const MONDAY = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString();
let seq = 0;
function page(title: string, kind: PageKind, item: [number, string] | null, changes: Partial<PageSummary> = {}): PageSummary {
  seq += 1;
  return {
    page_id: 'page-' + seq, project_id: PROJECT.id, project_name: PROJECT.name, kind, title,
    path: `${kind}/page-${seq}.md`, work_item_id: item && 'wi-' + item[0],
    work_item_title: item?.[1] ?? null, writer_session_id: item && 'session-' + seq,
    writer_flow_agent: item && 'start_work', writer_name: null, read_at: null, asked: null, head_version: 1,
    updated_at: TODAY, trashed_at: null, file_missing: false, ...changes,
  };
}
const LOGIN: [number, string] = [12, 'Fix the flaky login test'];
const SYNC: [number, string] = [14, 'Add retry to the sync job'];
const EXPORT: [number, string] = [9, 'The export times out on big projects'];
const PAGES: PageSummary[] = [
  page('Login flake: the cookie parser throws on an empty Set-Cookie header', 'findings', LOGIN),
  page('Sync retries: two things to fix before review', 'findings', SYNC),
  page('Decisions Auto took on the sync job retry', 'findings', SYNC),
  page('Retry the sync job on network errors', 'plan', SYNC, { read_at: TODAY }),
  page('How we store user sessions today', 'answer', [3, 'How do we store user sessions?'],
    { asked: 'How do we store user sessions today?', read_at: TODAY, updated_at: MONDAY, answered_at: MONDAY }),
  page('The export times out: the cause', 'findings', EXPORT, { read_at: TODAY, updated_at: MONDAY }),
  page('README', 'readme', null, { read_at: TODAY, updated_at: MONDAY }),
  page('Context', 'context', null, { read_at: TODAY, updated_at: MONDAY }),
  page('RFC 6265: HTTP State Management Mechanism', 'source', null),
  page('Old plan for the sync retry', 'plan', SYNC, { trashed_at: MONDAY }),
  /* The reminders view's two pages: the longer "Until …" of a two-digit hour
     after noon, and a shorter one. */
  page('Check the export fix on a big project', 'findings', EXPORT,
    { read_at: TODAY, remind_later: { until: new Date(2030, 8, 30, 12, 0).toISOString() } }),
  page('Ask about the session store again', 'answer', null,
    { read_at: TODAY, remind_later: { until: new Date(2030, 4, 1, 9, 0).toISOString() } }),
];

const SYNCED: PageSyncSummary = {
  state: 'synced', last_synced_at: new Date(Date.now() - 2 * 60_000).toISOString(), error: null, error_image: null,
};
const FAILED: PageSyncSummary = { ...SYNCED, state: 'unavailable', error: 'image_upload_failed', error_image: 'images/backoff.png' };
/* A page in each state of the Linear sync, and the reminders view's page with a badge. */
const syncPages = (): PageSummary[] => [
  page('Session store', 'source', null, { read_at: TODAY, linear_sync: SYNCED }),
  page('Retry policy', 'source', null, { read_at: TODAY, updated_at: MONDAY, linear_sync: FAILED }),
  page('Export format', 'plan', SYNC, { read_at: TODAY, linear_sync: { ...SYNCED, state: 'pending' } }),
  page('Auth flow', 'source', null, { linear_sync: { ...SYNCED, state: 'stopped' } }),
  page('Rate limits', 'source', null, { read_at: TODAY, linear_sync: { ...SYNCED, state: 'needs_consent' } }),
  page('Caching', 'source', null, { read_at: TODAY, linear_sync: { ...SYNCED, state: 'conflict' } }),
  page('Findings for the sync job', 'findings', SYNC,
    { is_findings_document: true, linear_sync: { ...SYNCED, state: 'unavailable', error: 'document_unavailable' } }),
  page('Read the backoff notes again', 'source', null,
    { read_at: TODAY, linear_sync: FAILED, remind_later: { until: new Date(2030, 8, 30, 12, 0).toISOString() } }),
];

/* A file the listing found in the project's Library folder: read, with no
   work item, and dated by the file. */
function folderPage(title: string, kind: PageKind, path: string, updated_at: string, changes: Partial<PageSummary> = {}): PageSummary {
  return page(title, kind, null, {
    path, updated_at, read_at: updated_at, file_origin: 'folder', file_missing: params.get('missing') === '1', ...changes,
  });
}
const LONG_PATH = 'archive/2025/q4/old/drafts/' + 'a-very-long-folder-name-that-keeps-going/'.repeat(5) + 'n9.md';
/* R8-List v2's Source rows and E-Project v2's project notes, at their boards' dates. */
const FOLDER_PAGES: PageSummary[] = [
  folderPage('Login flake: the cookie parser throws', 'source', 'reports/2026-12-04-login-flake.md', '2026-12-04T12:00:00Z'),
  folderPage('Session store', 'source', 'design/Session store.md', '2026-12-02T12:00:00Z',
    params.get('linear') === 'local' ? { head_version: 0 } : {}),
  folderPage('Note 9', 'source', LONG_PATH, '2025-11-28T12:00:00Z'),
  folderPage('An archived source', 'source', LONG_PATH.replace('n9', 'n10'), '2025-11-28T12:00:00Z', { trashed_at: MONDAY, delete_keeps_file: true }),
  folderPage('README', 'readme', 'README.md', '2026-12-03T12:00:00Z'),
  folderPage('Log', 'log', 'log.md', TODAY),
];
/* Lib-Images-List's `reports` folder and its image at the root. */
const IMAGES: PageSummary[] = [
  ['reports/export-timeout-trace.png', '2026-12-14'], ['reports/login-empty-cookie.png', '2026-12-12'],
  ['reports/login-flake-runs.gif', '2026-12-04'], ['reports/sync-retries.jpg', '2026-12-04'], ['northwind-overview.png', '2026-11-03'],
].map(([path, day]) => folderPage(path.split('/').at(-1)!, 'image', path, day + 'T12:00:00Z', { head_version: 0 }));
if (params.get('images') === '1') FOLDER_PAGES.push(...IMAGES);

/* `count` listed pages in the shares a big notes folder has: a few of
   Cowork's own findings, plans and answers, the project notes, and Sources
   from the folder, nested a few folders deep. Then 500 archived Sources,
   whose files Delete for good keeps, as the sidecar's list says of a listed page. */
function generatedPages(count: number): PageSummary[] {
  const notes = [['README', 'readme'], ['Context', 'context'], ['State', 'state'], ['Log', 'log']] as const;
  const rows: PageSummary[] = notes.map(([title, kind]) => folderPage(title, kind, title.toLowerCase() + '.md', MONDAY));
  for (let n = 0; rows.length < count; n += 1) {
    if (n % 50 === 0) rows.push(page('Finding ' + n, 'findings', SYNC));
    else if (n % 50 === 1) rows.push(page('Plan ' + n, 'plan', SYNC, { read_at: TODAY }));
    else if (n % 50 === 2) rows.push(page('Answer ' + n, 'answer', [3, 'A question'], { asked: 'Question ' + n + '?', read_at: TODAY }));
    else rows.push(folderPage('Note ' + n, 'source', `archive/${2020 + n % 6}/q${1 + n % 4}/drafts/n${n}.md`, MONDAY,
      { work_item_id: 'wi-' + SYNC[0], work_item_title: SYNC[1] }));
  }
  for (let n = 0; n < 500; n += 1) {
    rows.push(folderPage('Archived note ' + n, 'source', `old/t${n}.md`, MONDAY, { trashed_at: MONDAY, delete_keeps_file: true }));
  }
  return rows;
}
/* A notes folder shaped as a big project's: the project notes at its top,
   and 8,864 Sources over a few folders a few levels deep, the largest
   folder 618 files, unread first in each folder. A few of Cowork's own
   pages list beside them. Each Source is dated a minute apart. */
function notesPages(): PageSummary[] {
  const rows: PageSummary[] = PAGES.filter(row => row.kind !== 'readme' && row.kind !== 'context' && row.kind !== 'source');
  rows.push(folderPage('README', 'readme', 'README.md', MONDAY), folderPage('Context', 'context', 'context.md', MONDAY));
  const folders: [string, number][] = [
    ['projects/atlas/analysis', 618], ['projects/atlas', 240], ['projects/ai-factory/analysis', 2_400],
    ['projects/ai-factory/design', 1_206], ['projects/cowork', 1_800], ['ledger/logs', 2_000], ['drafts', 580], ['', 20],
  ];
  const start = Date.UTC(2026, 0, 1);
  let n = 0;
  for (const [folder, count] of folders) {
    for (let file = 0; file < count; file += 1, n += 1) {
      const updated = new Date(start + n * 60_000).toISOString();
      rows.push(folderPage(`${folder || 'Top'} note ${file}`, 'source', (folder ? folder + '/' : '') + `note-${file}.md`, updated,
        file % 97 === 0 ? { read_at: null } : {}));
    }
  }
  return rows;
}
const generated = Number(params.get('n'));
/* With the folder, its README and Log stand in for Cowork's project notes. */
const LISTED = params.get('notes') === '1' ? notesPages() : generated > 0 ? generatedPages(generated)
  : params.get('folder') === '1' ? [...PAGES.filter(row => row.kind !== 'readme' && row.kind !== 'context'), ...FOLDER_PAGES]
  : params.get('sync') === '1' ? [...PAGES, ...syncPages()] : PAGES;

/* The stream opens and stays quiet, as a live sidecar's does between writes. */
const streams = new Set<QuietStream>();
class QuietStream extends EventTarget {
  onopen?: () => void;
  constructor() { super(); streams.add(this); window.setTimeout(() => this.onopen?.(), 0); }
  close() { streams.delete(this); }
}
(window as unknown as { EventSource: unknown }).EventSource = QuietStream;
(window as unknown as { listOneMorePage: () => void }).listOneMorePage = () => {
  LISTED.push(page('A new finding', 'findings', SYNC));
  for (const stream of streams) stream.dispatchEvent(new Event('factory-state-changed'));
};
const realFetch = window.fetch.bind(window);
const linearMode = params.get('linear');
const linear = linearMode ? linearFixture(FOLDER_PAGES[1], linearMode) : null;
/* Picks persist for the page's life, as the sidecar keeps them per user. */
const preferences = { ...defaultPreferences };
window.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input), location.href);
  if (!url.pathname.includes('/factory/')) return realFetch(input, init);
  const answer = linear && await linear(url, init);
  if (answer) return answer;
  const retried = url.pathname.match(/\/pages\/([^/]+)\/linear-sync\/retry$/)?.[1];
  if (retried) {
    for (const row of LISTED) if (row.page_id === retried) row.linear_sync = SYNCED;
    return Response.json({});
  }
  if (url.pathname.endsWith('/state')) return Response.json({ epoch: 1, as_of_seq: 1 });
  if (url.pathname.endsWith('/preferences')) {
    if (init?.method === 'PATCH') Object.assign(preferences, JSON.parse(String(init.body)));
    return Response.json(preferences);
  }
  const level = folderLevelAnswer(LISTED, url.href, { folderName: 'notes', away: params.get('missing') === '1' });
  if (level) return params.get('failed') === '1' ? Response.json({}, { status: 503 }) : level;
  if (url.pathname.endsWith('/pages')) {
    if (params.get('failed') === '1') return Response.json({}, { status: 503 });
    const trashed = url.searchParams.get('include_trashed') === 'true';
    return Response.json({ pages: LISTED.filter(row => (trashed || !row.trashed_at) && !leftForFolderTree(row, url.searchParams)) });
  }
  if (params.get('pageFailed') === '1' && /\/pages\/[^/]+$/.test(url.pathname)) return Response.json({}, { status: 503 });
  return Response.json({}, { status: 404 });
};

function Ready({ onRows }: { onRows: () => void }) {
  React.useEffect(() => {
    const check = window.setInterval(() => {
      if (document.querySelector('[role="alert"]')) {
        window.clearInterval(check);
        document.body.setAttribute('data-ready', '1');
        return;
      }
      if (!document.querySelector('[data-row-key]')) return;
      window.clearInterval(check);
      requestAnimationFrame(() => performance.measure('library-opened', 'library-open'));
      onRows();
      if (params.get('archived') === '1') {
        [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find(tab => tab.textContent?.startsWith('Archived'))?.click();
      }
      document.body.setAttribute('data-ready', '1');
    }, 20);
    return () => window.clearInterval(check);
  }, [onRows]);
  return null;
}

function Harness() {
  const [online, setOnline] = React.useState(true);
  const loseCowork = React.useCallback(() => { if (params.get('stale') === '1') setOnline(false); }, []);
  return <ToastProvider>
    <WorkItemOpenerProvider value={openWorkItem}>
      <div className="h-screen overflow-auto bg-bg p-6"><FactoryLibrary projects={[PROJECT]} serverOnline={online} /></div>
    </WorkItemOpenerProvider>
    <Ready onRows={loseCowork} />
  </ToastProvider>;
}
/* The fixture has no Inbox to open a work item in. */
function openWorkItem() {}

const lang = params.get('lang');
void (lang ? changeLocale(lang as Parameters<typeof changeLocale>[0]) : Promise.resolve()).then(() => {
  performance.mark('library-open');
  createRoot(document.getElementById('root')!).render(<Harness />);
});
