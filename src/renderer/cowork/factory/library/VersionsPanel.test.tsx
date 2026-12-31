import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { authFetch } from '../../api';
import { pickMore } from '../asks/askRowsTesting';
import { LibraryPage } from './LibraryPage';
import { VersionDiff } from './VersionDiff';
import { VersionsPanel } from './VersionsPanel';
import { listVersions, type PageActor, type PageFileState, type PageRestore, type PageSummary, type PageVersion, type PageVersionDetail, type PageVersionRun, type WrittenVersion } from './pages';
import { emptyTrayAnswer } from './trayFixtures';
import { versionListOf } from './versionListFixtures';

vi.mock('../../api', async importOriginal => ({
  ...await importOriginal<typeof import('../../api')>(),
  authFetch: vi.fn(),
  BASE: 'http://localhost/api/v1',
}));
afterEach(() => { vi.restoreAllMocks(); vi.resetAllMocks(); });

const MINUTE = 60_000;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
/* Lets the answers the test released render. */
const settle = () => act(() => new Promise<void>(resolve => { setTimeout(resolve, 0); }));

const BUILD: PageActor = { kind: 'session', id: 'build-12a' };
const EDITOR: PageActor = { kind: 'external', id: null };

/* Version N is 10 - N minutes old. */
function stored(pageId: string, version: number, actor: PageActor, body: string, more: Partial<PageVersion> = {}): PageVersionDetail {
  return {
    page_id: pageId, version, sha256: 'sha-' + version, base_version: version > 1 ? version - 1 : null, actor,
    summary: null, restored_from: null, created_at: new Date(Date.now() - (10 - version) * MINUTE).toISOString(),
    body_markdown: body, ...more,
  };
}

/* Clock test at version 4, as the ticket's How to test sets it up. */
function clockTest(): PageVersionDetail[] {
  return [
    stored('p1', 1, BUILD, 'The clock drifts.\n'),
    stored('p1', 2, BUILD, 'The clock drifts.\n\nThe cause is the NTP poll.\n', { summary: 'Add the cause' }),
    stored('p1', 3, EDITOR, 'The clock drifts.\n\nThe cause is the NTP poll.\nedited outside\n'),
    stored('p1', 4, BUILD, 'The clock drifts by 2 s.\n\nThe cause is the NTP poll interval.\n'),
  ];
}

const summary: PageSummary = {
  page_id: 'p1', project_id: 'auth', project_name: 'Auth', kind: 'findings', title: 'Clock test',
  path: 'findings/2026-12-04-clock-test-p1.md', work_item_id: null, work_item_title: null,
  writer_session_id: 'build-12a', writer_flow_agent: 'build', read_at: null, asked: null, head_version: 4,
  updated_at: '2026-12-04T22:41:00Z', trashed_at: null, file_missing: false,
};

function withoutBody({ body_markdown, ...version }: PageVersionDetail): PageVersion {
  void body_markdown;
  return version;
}

/* The sidecar's page, version list, version and restore routes. The list and
   the version route both name a `session` version's agent from its launch, as
   `names` holds them, and leave `actor_name` out for any other version. */
function sidecar(pages: Record<string, PageVersionDetail[]> = { p1: clockTest() }) {
  const state = {
    pages, names: new Map<string, string>(),
    /* The runs the list names. While unset, each save the user typed is a run of one. */
    runs: undefined as PageVersionRun[] | undefined, listStatus: 200, versionStatus: 200, restoreStatus: 201,
    /* The code a restore's 409 names, as a page file that holds the restore back sends it. */
    restoreRefusal: null as string | null,
    /* The status that refusal comes with. */
    restoreRefusalStatus: 409,
    /* While a page's or a version's entry is set, its read waits for it. */
    listWaits: new Map<string, Promise<void>>(),
    versionWaits: new Map<number, Promise<void>>(),
    restores: [] as { pageId: string; version: number; base: number }[],
    /* The id each restore carried, in order. */
    restoreIds: [] as string[],
    /* While set, a restore commits but its answer never reaches the window. */
    loseAnswer: false,
    /* A file that takes no save opens the page read-only. */
    fileState: 'ok' as PageFileState,
  };
  /* The version each restore id made, which a restore sent again answers. */
  const madeBy = new Map<string, number>();
  function named(row: PageVersionDetail): PageVersionDetail {
    const name = row.actor.kind === 'session' && row.actor.id !== null ? state.names.get(row.actor.id) : undefined;
    return name === undefined ? row : { ...row, actor_name: name };
  }
  vi.mocked(authFetch).mockImplementation(async (url, options = {}) => {
    const tray = emptyTrayAnswer(url);
    if (tray) return tray;
    const [, pageId, versionsPath, version, restore] = new URL(url).pathname
      .match(/\/pages\/([^/]+)(\/versions(?:\/(\d+)(\/restore)?)?)?$/) ?? [];
    const versions = state.pages[pageId] ?? [];
    if (restore) {
      const { base_version: base, restore_id: restoreId }: PageRestore = JSON.parse(String(options.body));
      state.restores.push({ pageId, version: Number(version), base });
      state.restoreIds.push(restoreId);
      if (state.restoreRefusal) return json({ detail: { error: state.restoreRefusal, limit: 2097152 } }, state.restoreRefusalStatus);
      if (state.restoreStatus !== 201) return json({ detail: 'window_proof_required' }, state.restoreStatus);
      const made = madeBy.get(restoreId);
      if (made !== undefined) return json({ page_id: pageId, version: made, concurrent_with: null }, 201);
      const old = versions.find(row => row.version === Number(version))!;
      const head = versions.length + 1;
      versions.push({
        ...old, version: head, actor: { kind: 'user', id: 'owner' }, summary: null, restored_from: old.version,
        base_version: base, created_at: new Date(Date.now()).toISOString(),
      });
      madeBy.set(restoreId, head);
      if (state.loseAnswer) throw new TypeError('Failed to fetch');
      return json({ page_id: pageId, version: head, concurrent_with: null }, 201);
    }
    if (version) {
      await state.versionWaits.get(Number(version));
      const row = versions.find(stored => stored.version === Number(version));
      return state.versionStatus !== 200 ? json({}, state.versionStatus) : row ? json(named(row)) : json({}, 404);
    }
    if (versionsPath) {
      await state.listWaits.get(pageId);
      if (state.listStatus !== 200) return json({}, state.listStatus);
      return json(versionListOf(versions.map(row => withoutBody(named(row))).reverse(), state.runs));
    }
    const head = versions.at(-1);
    return head ? json({
      ...summary, page_id: pageId, head_version: head.version, version: head.version, body_markdown: head.body_markdown,
      file_state: state.fileState,
    })
      : json({}, 404);
  });
  return state;
}

const panelProps = {
  pageId: 'p1', headVersion: 4, connected: true, readOnlyReason: null, agent: 'Build', writerSessionId: BUILD.id,
  onCompare: () => {}, onRestored: () => {}, onFileRefused: () => {},
};

/* Each row's version, time and byline, as the panel shows them. */
function rows() {
  return within(screen.getByRole('list')).getAllByRole('listitem').map(item => {
    const row = item.firstElementChild!;
    return [row.firstElementChild!.firstElementChild!.textContent, item.querySelector('time')!.textContent,
      row.lastElementChild!.textContent];
  });
}

it('lists every version newest first, with its time and who saved it', async () => {
  const state = sidecar();
  state.pages.p1.push(stored('p1', 5, { kind: 'user', id: 'owner' }, 'The clock drifts.\n', { restored_from: 2 }));
  render(<VersionsPanel {...panelProps} headVersion={5} />);
  expect(await screen.findByText('Version 5')).toBeInTheDocument();
  expect(rows()).toEqual([
    ['Version 5', '5 min ago', 'You · restored version 2'],
    ['Version 4', '6 min ago', 'Build'],
    ['Version 3', '7 min ago', 'Your editor · changed outside Cowork'],
    ['Version 2', '8 min ago', 'Build · Add the cause'],
    ['Version 1', '9 min ago', 'Build'],
  ]);
  /* The head offers nothing. Another version, once picked, offers the diff and a restore. */
  expect(screen.queryByRole('button', { name: /^Version 5/ })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Compare with yours' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /^Version 3/ }));
  expect(screen.getByRole('button', { name: /^Version 3/ })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getAllByRole('button', { name: 'Compare with yours' })).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Restore version 3' })).toBeInTheDocument();
});

it('labels a suspected writer by the captured session name, or by its ID when the name is unavailable', async () => {
  const versions = clockTest();
  versions.push(stored('p1', 5, { kind: 'external', id: 's1', name: 'start-12' }, 'Outside edit.'));
  versions.push(stored('p1', 6, { kind: 'external', id: 'review-12' }, 'Another outside edit.'));
  sidecar({ p1: versions });
  render(<VersionsPanel {...panelProps} headVersion={6} />);
  expect(await screen.findByText('Your editor · changed outside Cowork, possibly by start-12')).toBeInTheDocument();
  expect(screen.getByText('Your editor · changed outside Cowork, possibly by review-12')).toBeInTheDocument();
  expect(screen.getByText('Your editor · changed outside Cowork')).toBeInTheDocument();
});

it('dates a version as just now within the minute, by the minute within the hour, by the time today, by the weekday within the week, then by the date, with the full date on hover', async () => {
  /* A Friday evening. */
  const now = new Date(2026, 11, 4, 22, 41).getTime();
  vi.spyOn(Date, 'now').mockReturnValue(now);
  const at = (version: number, when: Date) => stored('p1', version, BUILD, 'A plan.\n', { created_at: when.toISOString() });
  sidecar({ p1: [
    at(1, new Date(2026, 10, 20, 9, 0)),
    at(2, new Date(2026, 10, 30, 9, 0)),
    at(3, new Date(2026, 11, 4, 21, 2)),
    at(4, new Date(now - 59 * MINUTE)),
    at(5, new Date(now - MINUTE)),
    at(6, new Date(now - MINUTE + 1)),
  ] });
  render(<VersionsPanel {...panelProps} headVersion={6} />);
  expect(await screen.findByText('Version 6')).toBeInTheDocument();
  const times = rows().map(([, time]) => time);
  expect(times.slice(0, 3)).toEqual(['just now', '1 min ago', '59 min ago']);
  expect(times[3]).toMatch(/^today, 9:02\sPM$/);
  expect(times.slice(4)).toEqual(['Mon, Nov 30', 'Nov 20']);
  const oldest = within(screen.getByRole('list')).getAllByRole('listitem').at(-1)!.querySelector('time');
  expect(oldest).toHaveAttribute('title', expect.stringMatching(/^Friday, November 20, 2026(?:,| at) 9:00\sAM$/));
});

const OWNER: PageActor = { kind: 'user', id: 'owner' };

/* A save the user typed on the version before it. */
const typed = (version: number, more: Partial<PageVersion> = {}) => stored('p1', version, OWNER, 'Typed ' + version + '.\n', more);

const run = (first: number, last: number, base = first - 1): PageVersionRun => (
  { first_version: first, last_version: last, base_version: base });

/* Build's version 1, the user's run of versions 2 to 4, Build's version 5,
   and the user's run of versions 6 and 7, which holds the head. */
function twoRuns() {
  const state = sidecar({ p1: [
    stored('p1', 1, BUILD, 'A plan.\n'), typed(2), typed(3), typed(4), stored('p1', 5, BUILD, 'A new plan.\n'), typed(6), typed(7),
  ] });
  state.runs = [run(6, 7), run(2, 4)];
  return state;
}

/* The buttons under the list, in order; the ⋯ menu's button has no text. */
const actions = () => within(screen.getByRole('complementary', { name: 'Versions' })).getAllByRole('button')
  .filter(button => !button.closest('li')).map(button => button.textContent);

it('shows a run of the user’s saves as one entry with the latest save’s number and time', async () => {
  twoRuns();
  render(<VersionsPanel {...panelProps} headVersion={7} />);
  expect(await screen.findByText('Version 7')).toBeInTheDocument();
  expect(rows()).toEqual([
    ['Version 7', '3 min ago', 'You · edited the page'],
    ['Version 5', '5 min ago', 'Build'],
    ['Version 4', '6 min ago', 'You · edited the page'],
    ['Version 1', '9 min ago', 'Build'],
  ]);
});

it('offers only Show diff for the run that holds the head, against the version the run started from', async () => {
  twoRuns();
  const onCompare = vi.fn();
  render(<VersionsPanel {...panelProps} headVersion={7} onCompare={onCompare} readOnlyReason="This file isn’t valid UTF-8 text." />);
  fireEvent.click(await screen.findByRole('button', { name: /^Version 7/ }));
  expect(actions()).toEqual(['Show diff']);
  expect(screen.queryByText(/read-only/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Show diff' }));
  expect(onCompare.mock.calls).toEqual([[5, 7]]);
});

it('compares, restores and shows the diff of an earlier run by its latest version', async () => {
  const state = twoRuns();
  /* The user typed on version 1 while someone else saved version 2. */
  state.runs = [run(6, 7), run(3, 4, 1)];
  const onCompare = vi.fn();
  render(<VersionsPanel {...panelProps} headVersion={7} onCompare={onCompare} />);
  fireEvent.click(await screen.findByRole('button', { name: /^Version 4/ }));
  expect(actions()).toEqual(['Compare', 'Restore', '']);
  await pickMore('Show diff');
  fireEvent.click(screen.getByRole('button', { name: 'Compare with yours' }));
  expect(onCompare.mock.calls).toEqual([[1, 4], [4, 7]]);
  fireEvent.click(screen.getByRole('button', { name: 'Restore version 4' }));
  fireEvent.click(within(await screen.findByRole('dialog', { name: 'Restore version 4?' })).getByRole('button', { name: 'Restore' }));
  await waitFor(() => expect(state.restores).toEqual([{ pageId: 'p1', version: 4, base: 7 }]));
});

it('offers no Show diff for a version that is not a run', async () => {
  twoRuns();
  render(<VersionsPanel {...panelProps} headVersion={7} />);
  fireEvent.click(await screen.findByRole('button', { name: /^Version 5/ }));
  expect(actions()).toEqual(['Compare', 'Restore']);
});

it('keeps a picked run picked and focused while it grows, and offers the rest once another version lands above it', async () => {
  const state = twoRuns();
  const view = render(<VersionsPanel {...panelProps} headVersion={7} />);
  const row = await screen.findByRole('button', { name: /^Version 7/ });
  row.focus();
  fireEvent.click(row);
  state.pages.p1.push(typed(8));
  state.runs = [run(6, 8), run(2, 4)];
  view.rerender(<VersionsPanel {...panelProps} headVersion={8} />);
  const grown = await screen.findByRole('button', { name: /^Version 8/ });
  expect(grown).toBe(row);
  expect(grown).toHaveFocus();
  expect(grown).toHaveAttribute('aria-pressed', 'true');
  expect(actions()).toEqual(['Show diff']);

  state.pages.p1.push(stored('p1', 9, BUILD, 'A newer plan.\n'));
  view.rerender(<VersionsPanel {...panelProps} headVersion={9} />);
  expect(await screen.findByText('Version 9')).toBeInTheDocument();
  expect(grown).toHaveAttribute('aria-pressed', 'true');
  expect(actions()).toEqual(['Compare', 'Restore', '']);
});

it('marks the entry an open edit started from by any version in its run, but not the run the edit’s own saves add to', async () => {
  twoRuns();
  const view = render(<VersionsPanel {...panelProps} headVersion={7} editBase={3} />);
  expect(await screen.findByText('You · your edit starts here')).toBeInTheDocument();
  expect(rows().map(([, , byline]) => byline)).toEqual(['You · edited the page', 'Build', 'You · your edit starts here', 'Build']);
  view.rerender(<VersionsPanel {...panelProps} headVersion={7} editBase={5} />);
  expect(rows().map(([, , byline]) => byline)).toEqual(['You · edited the page', 'You · your edit starts here', 'You · edited the page', 'Build']);
  view.rerender(<VersionsPanel {...panelProps} headVersion={7} editBase={7} />);
  expect(rows().map(([, , byline]) => byline)).toEqual(['You · edited the page', 'Build', 'You · edited the page', 'Build']);
});

it('says the versions couldn’t load when the answer names no runs, while a reader of the versions alone still gets them', async () => {
  const answered = [stored('p1', 1, BUILD, 'A plan.\n')].map(withoutBody);
  vi.mocked(authFetch).mockImplementation(async () => json({ versions: answered }));
  render(<VersionsPanel {...panelProps} headVersion={1} />);
  expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load the versions.");
  expect(await listVersions('p1', new AbortController().signal)).toEqual(answered);
});

it('shows the same entries in the page’s Activity card and its Activity view, and opens a run’s latest version', async () => {
  const state = sidecar({ p1: [
    stored('p1', 1, BUILD, 'A plan.\n'), typed(2), typed(3), typed(4), typed(5, { summary: 'Answer written back' }),
    typed(6), typed(7), typed(8, { restored_from: 1 }), typed(9),
  ] });
  state.runs = [run(9, 9), run(6, 7), run(2, 4)];
  render(libraryPage(undefined, { ...summary, head_version: 9 }));
  await screen.findByText('Typed 9.');
  const card = screen.getByRole('group', { name: 'Activity' });
  await waitFor(() => expect(within(card).getAllByRole('listitem')).toHaveLength(3));
  const lines = within(card).getAllByRole('listitem').map(item => item.querySelector('.library-activity__what')!);
  expect(lines.map(line => line.textContent)).toEqual([
    'You edited the page · version 9', 'You restored version 1', 'You edited the page · version 7',
  ]);
  for (const line of lines) expect(line.querySelector('b')).toHaveTextContent(/^You$/);

  const activity = openActivity();
  const listed = await within(activity).findAllByRole('listitem');
  expect(listed.map(item => [item.querySelector('span span')!.textContent, item.firstElementChild!.lastElementChild!.textContent])).toEqual([
    ['Version 9', 'You · edited the page'], ['Version 8', 'You · restored version 1'], ['Version 7', 'You · edited the page'],
    ['Version 5', 'You · Answer written back'], ['Version 4', 'You · edited the page'], ['Version 1', 'Build'],
  ]);
  fireEvent.click(within(activity).getByRole('button', { name: /^Version 4/ }));
  await pickMore('Open version 4', activity);
  expect(await within(await screen.findByRole('dialog')).findByText('Typed 4.')).toBeInTheDocument();
});

it('shows the diff of a run in the Activity view, from the version it started from to its latest save', async () => {
  twoRuns();
  render(libraryPage(undefined, { ...summary, head_version: 7 }));
  await screen.findByText('Typed 7.');
  const activity = openActivity();
  fireEvent.click(await within(activity).findByRole('button', { name: /^Version 4/ }));
  await pickMore('Show diff', activity);
  expect(await within(activity).findByRole('heading', { name: 'Version 1 · Build' })).toBeInTheDocument();
  expect(within(activity).getByRole('heading', { name: 'Version 4 · You' })).toBeInTheDocument();
});

it('names a session version by its session when the page names no agent', async () => {
  sidecar();
  render(<VersionsPanel {...panelProps} agent={null} />);
  expect(await screen.findByText('build-12a · Add the cause')).toBeInTheDocument();
});

it('shows placeholder rows while the list loads, then the load error with Retry', async () => {
  const state = sidecar();
  let release = () => {};
  state.listWaits.set('p1', new Promise(resolve => { release = resolve; }));
  state.listStatus = 500;
  render(<VersionsPanel {...panelProps} />);
  expect(screen.getByRole('status')).toHaveTextContent('Loading the versions…');
  expect(screen.getAllByTestId('version-placeholder')).toHaveLength(3);
  await act(async () => { release(); });
  expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load the versions.");
  expect(screen.queryByTestId('version-placeholder')).not.toBeInTheDocument();
  state.listWaits.clear();
  state.listStatus = 200;
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByText('Version 4')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('keeps its last list while Cowork reconnects, and holds Restore back until it does', async () => {
  const loadedAt = Date.parse('2026-12-04T22:41:00Z');
  vi.spyOn(Date, 'now').mockReturnValue(loadedAt);
  const state = sidecar();
  const view = render(<VersionsPanel {...panelProps} />);
  expect(await screen.findByText('Version 4')).toBeInTheDocument();
  state.listStatus = 503;
  view.rerender(<VersionsPanel {...panelProps} connected={false} />);
  /* The rows' own times use the app's language, so this line does too. */
  const time = new Date(loadedAt).toLocaleTimeString('en', { hour: 'numeric', minute: '2-digit' });
  expect(screen.getByRole('status')).toHaveTextContent(`Reconnecting… versions as of ${time}`);
  await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(2));
  await settle();
  expect(rows()).toHaveLength(4);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.getByText('Restore waits until Cowork reconnects.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /^Version 2/ }));
  expect(screen.getByRole('button', { name: 'Compare with yours' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /^Restore/ })).not.toBeInTheDocument();

  state.listStatus = 200;
  view.rerender(<VersionsPanel {...panelProps} connected />);
  await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(3));
  expect(await screen.findByRole('button', { name: 'Restore version 2' })).toBeInTheDocument();
  expect(screen.queryByText(/Reconnecting/)).not.toBeInTheDocument();
  expect(screen.queryByText('Restore waits until Cowork reconnects.')).not.toBeInTheDocument();
});

it('loads the list again when the head moves, and keeps it when that load fails', async () => {
  const state = sidecar();
  const view = render(<VersionsPanel {...panelProps} />);
  expect(await screen.findByText('Version 4')).toBeInTheDocument();
  state.pages.p1.push(stored('p1', 5, BUILD, 'The clock drifts by 2 s.\n', { summary: 'Drop the cause' }));
  view.rerender(<VersionsPanel {...panelProps} headVersion={5} />);
  expect(await screen.findByText('Build · Drop the cause')).toBeInTheDocument();
  state.listStatus = 500;
  view.rerender(<VersionsPanel {...panelProps} headVersion={6} />);
  await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(3));
  await settle();
  expect(rows().map(([version]) => version)).toEqual(['Version 5', 'Version 4', 'Version 3', 'Version 2', 'Version 1']);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('shows the next page’s versions when the page changes during a load, and drops the late answer', async () => {
  const state = sidecar({ p1: clockTest(), p2: [stored('p2', 1, BUILD, 'A plan.\n', { summary: 'Start the plan' })] });
  let release = () => {};
  state.listWaits.set('p1', new Promise(resolve => { release = resolve; }));
  const view = render(<VersionsPanel {...panelProps} />);
  view.rerender(<VersionsPanel {...panelProps} pageId="p2" headVersion={1} />);
  expect(await screen.findByText('Build · Start the plan')).toBeInTheDocument();
  await act(async () => { release(); });
  await settle();
  expect(rows()).toEqual([['Version 1', '9 min ago', 'Build · Start the plan']]);
});

it('restores a version after a confirm that says what happens, and shows the restore at the top', async () => {
  const state = sidecar();
  render(<VersionsPanel {...panelProps} />);
  fireEvent.click(await screen.findByRole('button', { name: /^Version 2/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Restore version 2' }));
  const dialog = await screen.findByRole('dialog', { name: 'Restore version 2?' });
  expect(dialog).toHaveTextContent(
    'Version 2 becomes version 5, and every version stays. Build sees the change the next time it reads or saves the page.');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(state.restores).toEqual([]);

  state.restoreStatus = 403;
  fireEvent.click(screen.getByRole('button', { name: 'Restore version 2' }));
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Restore' }));
  expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't restore version 2. Try again.");
  state.restoreStatus = 201;
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Restore' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(state.restores).toEqual([{ pageId: 'p1', version: 2, base: 4 }, { pageId: 'p1', version: 2, base: 4 }]);
  expect(await screen.findByText('You · restored version 2')).toBeInTheDocument();
  expect(rows().map(([version]) => version)).toEqual(['Version 5', 'Version 4', 'Version 3', 'Version 2', 'Version 1']);
});

it('sends a restore that got no answer again with its id, so the version it made answers and nothing lands twice', async () => {
  const state = sidecar();
  const onRestored = vi.fn();
  render(<VersionsPanel {...panelProps} onRestored={onRestored} />);
  fireEvent.click(await screen.findByRole('button', { name: /^Version 2/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Restore version 2' }));
  const dialog = await screen.findByRole('dialog', { name: 'Restore version 2?' });
  state.loseAnswer = true;
  fireEvent.click(within(dialog).getByRole('button', { name: 'Restore' }));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent("Couldn't restore version 2. Try again.");
  state.loseAnswer = false;
  fireEvent.click(within(dialog).getByRole('button', { name: 'Restore' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(state.restoreIds).toHaveLength(2);
  expect(state.restoreIds[0]).toMatch(/^[0-9a-f-]{36}$/);
  expect(state.restoreIds[1]).toBe(state.restoreIds[0]);
  expect(state.pages.p1.map(row => row.version)).toEqual([1, 2, 3, 4, 5]);
  expect(onRestored).toHaveBeenCalledTimes(1);
});

it('holds Restore back while the page is read-only, and shows why in its place', async () => {
  sidecar();
  const view = render(<VersionsPanel {...panelProps} readOnlyReason="This file isn’t valid UTF-8 text." />);
  fireEvent.click(await screen.findByRole('button', { name: /^Version 2/ }));
  expect(screen.getByRole('button', { name: 'Compare with yours' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Restore version 2' })).not.toBeInTheDocument();
  expect(screen.getByText('This file isn’t valid UTF-8 text. The page shows its last version, read-only.')).toBeInTheDocument();
  view.rerender(<VersionsPanel {...panelProps} />);
  expect(screen.getByRole('button', { name: 'Restore version 2' })).toBeInTheDocument();
  expect(screen.queryByText(/read-only/)).not.toBeInTheDocument();
});

it.each([
  ['page_file_not_text', 'This file isn’t valid UTF-8 text.'],
  ['page_file_unreadable', 'Cowork can’t read this file.'],
  ['page_file_too_large', 'This file is over 2 MB.'],
])('says why when the page’s file refuses a restore with %s, holds Restore back, and has the page read again', async (code, reason) => {
  const state = sidecar();
  state.restoreRefusal = code;
  const onFileRefused = vi.fn();
  const onRestored = vi.fn();
  render(<VersionsPanel {...panelProps} onFileRefused={onFileRefused} onRestored={onRestored} />);
  fireEvent.click(await screen.findByRole('button', { name: /^Version 2/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Restore version 2' }));
  const dialog = await screen.findByRole('dialog', { name: 'Restore version 2?' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Restore' }));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent(reason + ' The page shows its last version, read-only.');
  expect(within(dialog).queryByText("Couldn't restore version 2. Try again.")).not.toBeInTheDocument();
  expect(within(dialog).getByRole('button', { name: 'Restore' })).toBeDisabled();
  expect(onFileRefused).toHaveBeenCalledTimes(1);
  expect(onRestored).not.toHaveBeenCalled();
  expect(state.restores).toHaveLength(1);
});

it.each([
  ['page_file_read_only', 409, 'the page’s file is read-only'],
  ['disk_full', 507, 'the disk is full'],
  ['store_busy', 503, 'the Library is busy; try again in a moment'],
])('names a restore the sidecar refuses with %s as the page bar names a save, and lets Restore try again', async (code, status, reason) => {
  const state = sidecar();
  state.restoreRefusal = code;
  state.restoreRefusalStatus = status;
  const onFileRefused = vi.fn();
  const onRestored = vi.fn();
  render(<VersionsPanel {...panelProps} onFileRefused={onFileRefused} onRestored={onRestored} />);
  fireEvent.click(await screen.findByRole('button', { name: /^Version 2/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Restore version 2' }));
  const dialog = await screen.findByRole('dialog', { name: 'Restore version 2?' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Restore' }));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent(`Couldn't restore version 2: ${reason}.`);
  expect(onFileRefused).not.toHaveBeenCalled();
  state.restoreRefusal = null;
  fireEvent.click(within(dialog).getByRole('button', { name: 'Restore' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(state.restores).toHaveLength(2);
  expect(onRestored).toHaveBeenCalledTimes(1);
});

it('names the version a restore becomes from the head now, when a save lands while the confirm is open', async () => {
  const state = sidecar();
  const view = render(<VersionsPanel {...panelProps} />);
  fireEvent.click(await screen.findByRole('button', { name: /^Version 2/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Restore version 2' }));
  const dialog = await screen.findByRole('dialog', { name: 'Restore version 2?' });
  expect(dialog).toHaveTextContent('Version 2 becomes version 5,');
  /* Build saves version 5. The page's head moves before the list loads again. */
  let release = () => {};
  state.listWaits.set('p1', new Promise(resolve => { release = resolve; }));
  state.pages.p1.push(stored('p1', 5, BUILD, 'The clock drifts by 3 s.\n'));
  view.rerender(<VersionsPanel {...panelProps} headVersion={5} />);
  expect(dialog).toHaveTextContent('Version 2 becomes version 6,');
  await act(async () => { release(); });
  await settle();
  expect(dialog).toHaveTextContent('Version 2 becomes version 6,');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Restore' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(state.restores).toEqual([{ pageId: 'p1', version: 2, base: 5 }]);
  expect(await screen.findByText('You · restored version 2')).toBeInTheDocument();
  expect(rows()[0][0]).toBe('Version 6');
});

it('leaves the writer out of the confirm for a page no agent writes, and compares a version with the head', async () => {
  sidecar();
  const onCompare = vi.fn();
  render(<VersionsPanel {...panelProps} agent={null} onCompare={onCompare} />);
  fireEvent.click(await screen.findByRole('button', { name: /^Version 3/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Compare with yours' }));
  expect(onCompare).toHaveBeenCalledWith(3, 4);
  fireEvent.click(screen.getByRole('button', { name: 'Restore version 3' }));
  const dialog = await screen.findByRole('dialog', { name: 'Restore version 3?' });
  expect(within(dialog).getByText('Version 3 becomes version 5, and every version stays.')).toBeInTheDocument();
});

it('draws two versions side by side under who saved each', async () => {
  sidecar();
  render(<VersionDiff pageId="p1" before={3} after={4} agent="Build" writerSessionId={BUILD.id} onClose={() => {}} />);
  expect(screen.getByRole('status')).toHaveTextContent('Loading the diff…');
  expect(await screen.findByRole('heading', { name: 'Version 3 · Your editor' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Version 4 · Build' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Version 3 and version 4' })).toBeInTheDocument();
  expect(await screen.findByRole('textbox', { name: 'Version 4 · Build' })).toHaveTextContent('The clock drifts by 2 s.');
  expect(screen.getByRole('textbox', { name: 'Version 3 · Your editor' })).toHaveTextContent('edited outside');
});

it('marks the version an open edit starts from, and leaves every other row as it was', async () => {
  sidecar();
  render(<VersionsPanel {...panelProps} editBase={2} />);
  expect(await screen.findByText('Version 4')).toBeInTheDocument();
  expect(rows().map(([version, , byline]) => [version, byline])).toEqual([
    ['Version 4', 'Build'],
    ['Version 3', 'Your editor · changed outside Cowork'],
    ['Version 2', 'You · your edit starts here'],
    ['Version 1', 'Build'],
  ]);
});

it('heads the side of an open edit\'s base "you" in a diff', async () => {
  sidecar();
  render(<VersionDiff pageId="p1" before={2} after={4} agent="Build" writerSessionId={BUILD.id} editBase={2} onClose={() => {}} />);
  expect(await screen.findByRole('heading', { name: 'Version 2 · you' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Version 4 · Build' })).toBeInTheDocument();
});

it('offers Retry when a version fails to load, and drops a late answer for the pair it showed before', async () => {
  const state = sidecar();
  state.versionStatus = 500;
  const view = render(<VersionDiff pageId="p1" before={3} after={4} agent="Build" writerSessionId={BUILD.id} onClose={() => {}} />);
  expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load the diff.");
  state.versionStatus = 200;
  let release = () => {};
  state.versionWaits.set(3, new Promise(resolve => { release = resolve; }));
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(screen.getByRole('status')).toHaveTextContent('Loading the diff…');
  view.rerender(<VersionDiff pageId="p1" before={1} after={4} agent="Build" writerSessionId={BUILD.id} onClose={() => {}} />);
  expect(await screen.findByRole('heading', { name: 'Version 1 · Build' })).toBeInTheDocument();
  await act(async () => { release(); });
  await settle();
  expect(screen.getByRole('heading', { name: 'Version 1 · Build' })).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Version 3 · Your editor' })).not.toBeInTheDocument();
});

function libraryPage(written?: WrittenVersion, page: PageSummary = summary) {
  return <LibraryPage summary={page} listed connected written={written}
    onLinkedPage={() => {}} onDisplayed={() => {}} onMarkUnread={() => {}} markDisabled={false}
    markError={null} />;
}

/* Opens the page while its head is version 2, then lands versions 3 and 4
   and announces `written` as the stream does, with the list's row at 4. The
   line about a saved version counts from the version the page's first read
   showed. */
async function announceAfterOpening(state: ReturnType<typeof sidecar>, written: WrittenVersion) {
  const later = state.pages.p1.splice(2);
  const view = render(libraryPage(undefined, { ...summary, head_version: 2 }));
  expect(await screen.findByText('The cause is the NTP poll.')).toBeInTheDocument();
  state.pages.p1.push(...later);
  view.rerender(libraryPage(written));
  return view;
}

/* The open page and the diff both use CodeMirror. Read the page's own
   line even while the Activity tab or the diff hides the editor. */
function inPageEditor(text: string) {
  return screen.getByText(text, { selector: '.library-page-edit [role="textbox"] *' });
}

/* The read-only page's own line, even while the diff hides the reader. */
function inPageReader(text: string) {
  return screen.getByText(text, { selector: '.library-reader *' });
}

it.each([
  ['a session', BUILD, '2 versions were saved at once, 3 and 4. Both are kept.', 'Version 3 · Build'],
  ['an edit outside Cowork', EDITOR, 'Build saved version 4 after an edit outside Cowork, version 3. Both are kept.',
    'Version 3 · Your editor'],
])('opens the diff of a save that raced %s from its line on a read-only page, in the reader’s place', async (_, actor, line, before) => {
  const state = sidecar();
  state.fileState = 'unreadable';
  state.pages.p1[2] = { ...state.pages.p1[2], actor };
  await announceAfterOpening(state, { version: 4, concurrent_with: 3, concurrent_actor: actor.kind, actor_name: null });
  expect(await screen.findByText(line)).toBeInTheDocument();
  expect(inPageReader('The clock drifts by 2 s.').closest('.hidden')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Show the diff' }));
  expect(await screen.findByRole('heading', { name: before })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Version 4 · Build' })).toBeInTheDocument();
  expect(inPageReader('The clock drifts by 2 s.').closest('.hidden')).not.toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Close the diff' }));
  expect(screen.queryByRole('heading', { name: before })).not.toBeInTheDocument();
  expect(inPageReader('The clock drifts by 2 s.').closest('.hidden')).toBeNull();
});

it('offers no diff on the line of a save that raced nothing', async () => {
  await announceAfterOpening(sidecar(), { version: 4, concurrent_with: null, concurrent_actor: null, actor_name: null });
  expect(await screen.findByText('Build saved version 4')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Show the diff' })).not.toBeInTheDocument();
});

it('names the agent that saved a version for another session, and keeps the writer’s name on the writer’s versions', async () => {
  const state = sidecar();
  /* The sidecar names the writer's session too, and the panel still shows the
     page's agent for it. An agent started to update the page saved version 5
     under its own name, and one the sidecar has no name for saved version 6. */
  state.names.set(BUILD.id!, 'Build 12a').set('update-31', 'start-14');
  state.pages.p1.push(
    stored('p1', 5, { kind: 'session', id: 'update-31' }, 'The clock drifts by 3 s.\n', { summary: 'Measure again' }),
    stored('p1', 6, { kind: 'session', id: 'debug-9' }, 'The clock drifts by 4 s.\n'),
  );
  render(libraryPage(undefined, { ...summary, head_version: 6 }));
  await screen.findByText('The clock drifts by 4 s.');
  const versions = openActivity();
  expect(await within(versions).findByText('Version 6')).toBeInTheDocument();
  expect(within(versions).getAllByRole('listitem').map(item => item.firstElementChild!.lastElementChild!.textContent)).toEqual([
    'debug-9', 'start-14 · Measure again', 'Build', 'Your editor · changed outside Cowork', 'Build · Add the cause', 'Build',
  ]);
  /* Compare reads each side from the version route, which names the update agent too. */
  fireEvent.click(within(versions).getByRole('button', { name: /^Version 5/ }));
  fireEvent.click(within(versions).getByRole('button', { name: 'Compare with yours' }));
  expect(await screen.findByRole('heading', { name: 'Version 5 · start-14' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Version 6 · debug-9' })).toBeInTheDocument();
});

it('names the update agent whose save followed an edit outside Cowork, and in that save’s diff', async () => {
  const state = sidecar();
  state.fileState = 'unreadable';
  state.names.set('update-31', 'start-14');
  state.pages.p1[3] = { ...state.pages.p1[3], actor: { kind: 'session', id: 'update-31' } };
  await announceAfterOpening(state, { version: 4, concurrent_with: 3, concurrent_actor: 'external', actor_name: 'start-14' });
  expect(await screen.findByText('start-14 saved version 4 after an edit outside Cowork, version 3. Both are kept.'))
    .toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Show the diff' }));
  expect(await screen.findByRole('heading', { name: 'Version 4 · start-14' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Version 3 · Your editor' })).toBeInTheDocument();
});

/* The page's Activity view, which lists every version in the page's main column. */
function openActivity() {
  fireEvent.click(screen.getByRole('tab', { name: 'Activity' }));
  return screen.getByRole('tabpanel', { name: 'Activity' });
}

it('lists the versions in the Activity view and compares a picked version with the head in its place', async () => {
  sidecar();
  render(libraryPage());
  await screen.findByText('The clock drifts by 2 s.');
  const versions = openActivity();
  expect(screen.getByRole('tab', { name: 'Activity' })).toHaveAttribute('aria-selected', 'true');
  fireEvent.click(await within(versions).findByRole('button', { name: /^Version 3/ }));
  fireEvent.click(within(versions).getByRole('button', { name: 'Compare with yours' }));
  expect(await within(versions).findByRole('heading', { name: 'Version 3 · Your editor' })).toBeInTheDocument();
  expect(within(versions).getByRole('heading', { name: 'Version 4 · Build' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('tab', { name: 'Page' }));
  expect(screen.queryByRole('heading', { name: 'Version 3 · Your editor' })).not.toBeInTheDocument();
  expect(inPageEditor('The clock drifts by 2 s.')).toBeVisible();
});

it('keeps the editor mounted under the Activity view and its diff, and the right panel beside the column', async () => {
  sidecar();
  render(libraryPage());
  const editorLine = await screen.findByText('The clock drifts by 2 s.');
  const versions = openActivity();
  const article = screen.getByRole('article');
  expect(article).toContainElement(versions);
  expect(article.nextElementSibling).toBe(screen.getByRole('complementary', { name: 'Details' }));
  expect(inPageEditor('The clock drifts by 2 s.')).toBe(editorLine);
  expect(editorLine).not.toBeVisible();
  fireEvent.click(await within(versions).findByRole('button', { name: /^Version 3/ }));
  fireEvent.click(within(versions).getByRole('button', { name: 'Compare with yours' }));
  const diff = await screen.findByRole('heading', { name: 'Version 3 · Your editor' });
  expect(versions).toContainElement(diff);
  expect(inPageEditor('The clock drifts by 2 s.')).toBe(editorLine);
  fireEvent.click(screen.getByRole('tab', { name: 'Page' }));
  expect(editorLine).toBeVisible();
});

it('shows the versions load error and the reconnecting list in the Activity view', async () => {
  const state = sidecar();
  state.listStatus = 500;
  const page = (connected: boolean) => <LibraryPage summary={summary} listed connected={connected}
    onLinkedPage={() => {}} onDisplayed={() => {}} onMarkUnread={() => {}} markDisabled={false} markError={null} />;
  const view = render(page(true));
  await screen.findByText('The clock drifts by 2 s.');
  const versions = openActivity();
  expect(await within(versions).findByRole('alert')).toHaveTextContent("Couldn't load the versions.");
  state.listStatus = 200;
  fireEvent.click(within(versions).getByRole('button', { name: 'Retry' }));
  await within(versions).findByRole('button', { name: /^Version 3/ });
  view.rerender(page(false));
  expect(within(versions).getByText(/^Reconnecting… versions as of/)).toBeInTheDocument();
});

it('reads the page again after a restore, and moves focus to the Activity view', async () => {
  const state = sidecar();
  render(libraryPage());
  await screen.findByText('The clock drifts by 2 s.');
  const versions = openActivity();
  fireEvent.click(await within(versions).findByRole('button', { name: /^Version 2/ }));
  const trigger = within(versions).getByRole('button', { name: 'Restore version 2' });
  /* A click focuses the button it lands on, which fireEvent leaves out. */
  trigger.focus();
  fireEvent.click(trigger);
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(trigger).toHaveFocus());
  fireEvent.click(trigger);
  const reads = () => vi.mocked(authFetch).mock.calls.filter(([url]) => new URL(url).pathname.endsWith('/pages/p1')).length;
  const before = reads();
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Restore' }));
  /* No event announces the restore. Check the page's own read while
     Activity still has focus, before returning to the editor. */
  await waitFor(() => expect(reads()).toBeGreaterThan(before));
  expect(state.restores).toEqual([{ pageId: 'p1', version: 2, base: 4 }]);
  await waitFor(() => expect(versions).toHaveFocus());
  await settle();
  expect(versions).toHaveFocus();

  /* Apply the new text once the editor can measure the visible passage. */
  fireEvent.click(screen.getByRole('tab', { name: 'Page' }));
  await waitFor(() => expect(inPageEditor('The cause is the NTP poll.')).toBeVisible());
  expect(screen.queryByText('The clock drifts by 2 s.')).not.toBeInTheDocument();
});

it('closes a diff when the page changes, so going back to its page shows the editor', async () => {
  sidecar({ p1: clockTest(), p2: [stored('p2', 1, BUILD, 'A plan.\n')] });
  const plan: PageSummary = { ...summary, page_id: 'p2', title: 'Plan', head_version: 1 };
  const view = render(libraryPage());
  await screen.findByText('The clock drifts by 2 s.');
  const versions = openActivity();
  fireEvent.click(await within(versions).findByRole('button', { name: /^Version 3/ }));
  fireEvent.click(within(versions).getByRole('button', { name: 'Compare with yours' }));
  expect(await screen.findByRole('heading', { name: 'Version 3 · Your editor' })).toBeInTheDocument();

  view.rerender(libraryPage(undefined, plan));
  expect(await screen.findByText('A plan.')).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Page' })).toHaveAttribute('aria-selected', 'true');
  view.rerender(libraryPage());
  expect(await screen.findByText('The clock drifts by 2 s.')).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Version 3 · Your editor' })).not.toBeInTheDocument();
  expect(inPageEditor('The clock drifts by 2 s.').closest('.hidden')).toBeNull();
  expect(inPageEditor('The clock drifts by 2 s.')).toBeVisible();
});
