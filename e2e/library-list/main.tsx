/* Test-only entry: the real Library list with its reads answered here, so
   Playwright can measure a row's title line (happy-dom has no layout). The
   pages are the Library list boards' sample pages. `?archived=1` opens the
   Archived pill; `?theme=dark` draws the dark theme. `?stale=1` loses Cowork once the
   rows show, so the list goes stale; `?failed=1` fails every list read, and `?pageFailed=1` every page read.
   `?lang=de` draws the list in another language. Every work item bar is
   linked, as in the window, where the Inbox opens a work item from it.
   body[data-ready] is set once the rows show, or the load error does. */
import React from 'react';
import { createRoot } from 'react-dom/client';
import { FactoryLibrary } from '../../src/renderer/cowork/factory/library/FactoryLibrary';
import { defaultPreferences, type PageKind, type PageSummary } from '../../src/renderer/cowork/factory/library/pages';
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

/* The stream opens and stays quiet, as a live sidecar's does between writes. */
class QuietStream extends EventTarget {
  onopen?: () => void;
  constructor() { super(); window.setTimeout(() => this.onopen?.(), 0); }
  close() {}
}
(window as unknown as { EventSource: unknown }).EventSource = QuietStream;
const realFetch = window.fetch.bind(window);
/* Picks persist for the page's life, as the sidecar keeps them per user. */
const preferences = { ...defaultPreferences };
window.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input), location.href);
  if (!url.pathname.includes('/factory/')) return realFetch(input, init);
  if (url.pathname.endsWith('/state')) return Response.json({ epoch: 1, as_of_seq: 1 });
  if (url.pathname.endsWith('/preferences')) {
    if (init?.method === 'PATCH') Object.assign(preferences, JSON.parse(String(init.body)));
    return Response.json(preferences);
  }
  if (url.pathname.endsWith('/pages')) {
    if (params.get('failed') === '1') return Response.json({}, { status: 503 });
    const trashed = url.searchParams.get('include_trashed') === 'true';
    return Response.json({ pages: PAGES.filter(row => trashed || !row.trashed_at) });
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
      if (!document.querySelector('[data-page-id]')) return;
      window.clearInterval(check);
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
  createRoot(document.getElementById('root')!).render(<Harness />);
});
