/* Clock test, a page with versions from its agent, the user and an edit made
   outside Cowork, for the Versions panel and the diff in a real browser.
   `?versions=1` opens it at version 4. `?versions=raced` opens it at version
   6, then lands two saves from one base and names the second as the list's
   stream does, so the page shows the raced line. `?versions=runs` adds four
   saves the user typed, the first three as one run and the last above Build's
   next version. `?versions=fails` makes the version list fail. The version, list and restore routes answer here as the
   sidecar does, and the folder group's level read answers an empty level. */
import { folderLevelAnswer } from '../../src/renderer/cowork/factory/library/folderTreeFixtures';
import { defaultPreferences, type PageSummary, type PageVersionDetail, type PageVersionRun, type WrittenVersion } from '../../src/renderer/cowork/factory/library/pages';
import { versionListOf } from '../../src/renderer/cowork/factory/library/versionListFixtures';

const FIRST = '# Clock test\n\nThe clock drifts.\n\nThe cause is unknown.\n\n## What I recommend\n\nWatch it for a day.\n';
const SECOND = FIRST.replace('The cause is unknown.', 'The cause is the NTP poll.');
const THIRD = SECOND + 'Checked on the build host.\n';
const FOURTH = THIRD.replace('The clock drifts.', 'The clock drifts by 2 s an hour.')
  .replace('The cause is the NTP poll.', 'The cause is the NTP poll interval, which is 1024 s.');

const PAGE_ID = 'page-clock';
const BUILD = { kind: 'session', id: 'build-12a' } as const;
const YOU = { kind: 'user', id: 'owner' } as const;
const MINUTE = 60_000;
/* Longer than the Activity card is wide. */
const LONG_SUMMARY = 'Add the second check on the build host, with the drift it measured over one hour';

/* The list's row and the stream's word on the newest version, once the
   versions held back until the page opened land. */
export interface LandedVersions {
  summary: PageSummary;
  written: WrittenVersion;
}

export interface ClockFixture {
  summary: PageSummary;
  answer: (url: URL, init?: RequestInit) => Response | null;
  /* Lands the versions held back until the page opened. Null when none waits. */
  landAfterOpening: () => LandedVersions | null;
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
  /* The two saves from version 6, which land once the page opened at 6. */
  const later: PageVersionDetail[] = [];
  if (mode === 'raced') {
    save(YOU, SECOND, 30, { restored_from: 2 });
    save(YOU, FOURTH, 20, { restored_from: 4 });
    save(BUILD, FOURTH + '\nFirst take.\n', 1);
    save(BUILD, FOURTH + '\nSecond take.\n', 1, { base_version: 6 });
    later.push(...versions.splice(6));
  }
  let runs: PageVersionRun[] = [];
  if (mode === 'runs') {
    const typed = ['It ', 'It drifts ', 'It drifts at night.'].map(text => FOURTH + '\n' + text + '\n');
    typed.forEach((body, index) => save(YOU, body, 30 - index));
    save(BUILD, typed[2] + '\nChecked again.\n', 12, { summary: LONG_SUMMARY });
    save(YOU, typed[2] + '\nChecked again, twice.\n', 3);
    runs = [{ first_version: 9, last_version: 9, base_version: 8 }, { first_version: 5, last_version: 7, base_version: 4 }];
  }
  const head = () => versions[versions.length - 1];
  const summary: PageSummary = {
    page_id: PAGE_ID, project_id: 'project-cowork', project_name: 'cowork', kind: 'findings', title: 'Clock test',
    writer_name: null, writer_session_id: 'build-12a', writer_flow_agent: 'build', work_item_id: null,
    work_item_title: null, path: 'findings/clock-test.md', asked: null, read_at: null,
    head_version: head().version, updated_at: head().created_at,
    trashed_at: null, file_missing: false, file_link: watcher === 'link',
  };
  function landAfterOpening(): LandedVersions | null {
    if (!later.length) return null;
    versions.push(...later.splice(0));
    return {
      summary: { ...summary, head_version: head().version, updated_at: head().created_at },
      written: { version: 8, concurrent_with: 7, concurrent_actor: 'session', actor_name: null },
    };
  }
  const base = '/factory/library/pages/' + PAGE_ID;
  function answer(url: URL, init?: RequestInit): Response | null {
    if (watcher) {
      if (url.pathname.endsWith('/factory/state')) return Response.json({ epoch: 1, as_of_seq: 2 });
      if (url.pathname.endsWith('/factory/library/preferences')) return Response.json(defaultPreferences);
      const level = folderLevelAnswer([], url.href);
      if (level) return level;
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
      return Response.json(versionListOf(versions.map(({ body_markdown: _, ...row }) => row).reverse(), runs));
    }
    const [, number, restore] = path.slice(base.length).match(/^\/versions\/(\d+)(\/restore)?$/) ?? [];
    const found = versions.find(row => row.version === Number(number));
    if (!found) return Response.json({ detail: 'not_found' }, { status: 404 });
    if (!restore) return Response.json(found);
    const { base_version } = JSON.parse(String(init?.body));
    save(YOU, found.body_markdown, 0, { restored_from: found.version, base_version });
    return Response.json({ page_id: PAGE_ID, version: head().version, concurrent_with: null }, { status: 201 });
  }
  return { summary, answer, landAfterOpening };
}
