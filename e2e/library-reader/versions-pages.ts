/* Clock test, a page with versions from its agent, the user and an edit made
   outside Cowork, for the Versions panel and the diff in a real browser.
   `?versions=1` opens it at version 4. `?versions=raced` opens it just after
   two saves from one base, with the raced line. `?versions=fails` makes the
   version list fail. The version, list and restore routes answer here as the
   sidecar does. */
import { defaultPreferences, type PageSummary, type PageVersionDetail, type WrittenVersion } from '../../src/renderer/cowork/factory/library/pages';

const FIRST = '# Clock test\n\nThe clock drifts.\n\nThe cause is unknown.\n\n## What I recommend\n\nWatch it for a day.\n';
const SECOND = FIRST.replace('The cause is unknown.', 'The cause is the NTP poll.');
const THIRD = SECOND + 'Checked on the build host.\n';
const FOURTH = THIRD.replace('The clock drifts.', 'The clock drifts by 2 s an hour.')
  .replace('The cause is the NTP poll.', 'The cause is the NTP poll interval, which is 1024 s.');

const PAGE_ID = 'page-clock';
const BUILD = { kind: 'session', id: 'build-12a' } as const;
const YOU = { kind: 'user', id: 'owner' } as const;
const MINUTE = 60_000;

export interface ClockFixture {
  summary: PageSummary;
  written: WrittenVersion | null;
  answer: (url: URL, init?: RequestInit) => Response | null;
}

export function clockFixture(params: URLSearchParams): ClockFixture | null {
  const watcher = params.get('watcher');
  const mode = params.get('versions') ?? watcher;
  if (!mode) return null;
  const now = Date.now();
  const versions: PageVersionDetail[] = [];
  function save(actor: PageVersionDetail['actor'], body: string, minutesAgo: number, more: Partial<PageVersionDetail> = {}) {
    versions.push({
      page_id: PAGE_ID, version: versions.length + 1, sha256: String(versions.length + 1), actor, summary: null,
      base_version: versions.length || null, restored_from: null, created_at: new Date(now - minutesAgo * MINUTE).toISOString(),
      body_markdown: body, ...more,
    });
  }
  save(BUILD, FIRST, 3 * 24 * 60);
  save(BUILD, SECOND, 2 * 24 * 60, { summary: 'Add the cause' });
  save(watcher === 'suspected' ? { kind: 'external', id: 'session-start', name: 'start-12' } :
    { kind: 'external', id: null }, THIRD, 26 * 60);
  save(BUILD, FOURTH, 42);
  const raced = mode === 'raced';
  if (raced) {
    save(YOU, SECOND, 30, { restored_from: 2 });
    save(YOU, FOURTH, 20, { restored_from: 4 });
    save(BUILD, FOURTH + '\nFirst take.\n', 1);
    save(BUILD, FOURTH + '\nSecond take.\n', 1, { base_version: 6 });
  }
  const head = () => versions[versions.length - 1];
  const summary: PageSummary = {
    page_id: PAGE_ID, project_id: 'project-cowork', project_name: 'cowork', kind: 'findings', title: 'Clock test',
    writer_name: null, writer_session_id: 'build-12a', writer_flow_agent: 'build', work_item_id: null,
    work_item_title: null, work_item_number: null, path: 'findings/clock-test.md', asked: null, read_at: null,
    head_version: raced ? 6 : head().version, updated_at: head().created_at,
    trashed_at: null, purge_at: null, file_missing: false, file_link: watcher === 'link',
  };
  const base = '/factory/library/pages/' + PAGE_ID;
  function answer(url: URL, init?: RequestInit): Response | null {
    if (watcher) {
      if (url.pathname.endsWith('/factory/state')) return Response.json({ epoch: 1, as_of_seq: 2 });
      if (url.pathname.endsWith('/factory/library/preferences')) return Response.json(defaultPreferences);
      if (url.pathname.endsWith('/factory/library/pages')) return Response.json({
        pages: [summary], watcher_stopped: watcher === 'stopped' ? { entries: 10_001, largest_folder: 'findings' } : null,
      });
      if (url.pathname.endsWith(base + '/read')) return new Response(null, { status: 204 });
    }
    const path = url.pathname.slice(url.pathname.indexOf(base));
    if (!path.startsWith(base)) return null;
    if (path === base) {
      return Response.json({
        ...summary, head_version: head().version, version: head().version, body_markdown: head().body_markdown,
        file_state: summary.file_link ? 'link' : 'ok',
      });
    }
    if (path === base + '/versions') {
      if (mode === 'fails') return Response.json({}, { status: 503 });
      return Response.json({ versions: versions.map(({ body_markdown: _, ...row }) => row).reverse() });
    }
    const [, number, restore] = path.slice(base.length).match(/^\/versions\/(\d+)(\/restore)?$/) ?? [];
    const found = versions.find(row => row.version === Number(number));
    if (!found) return Response.json({ detail: 'not_found' }, { status: 404 });
    if (!restore) return Response.json(found);
    const { base_version } = JSON.parse(String(init?.body));
    save(YOU, found.body_markdown, 0, { restored_from: found.version, base_version });
    return Response.json({ page_id: PAGE_ID, version: head().version, concurrent_with: null }, { status: 201 });
  }
  return {
    summary,
    written: raced ? { version: 8, concurrent_with: 7, concurrent_actor: 'session', actor_name: null } : null,
    answer,
  };
}
