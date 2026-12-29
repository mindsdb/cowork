import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { FactoryCliVersions } from '../../../../shared/factory-cli';
import { authFetch, fetchHealth } from '../../api';
import { FACTORY_API_MARKERS } from '../factoryVersion';
import { refreshFactoryVersion, resetFactoryVersionStoreForTests } from '../useFactoryVersion';
import { FactoryHealthPane } from './FactoryHealthPane';
import { HEALTH_REFRESH_MS } from './useFactoryHealth';
import { fakeFactoryAccount, type FakeFactoryAccount } from '../../../../../tests/helpers/factoryAccount';

/* authFetch stands in for the transport, so the real readers (status checks,
   body validation) run under the pane. */
vi.mock('../../api', () => ({
  authFetch: vi.fn(),
  fetchHealth: vi.fn(),
  BASE: 'http://sidecar.test/api/v1',
  SHORT_REQUEST_TIMEOUT_MS: 10_000,
}));

const { cliVersions } = vi.hoisted(() => ({ cliVersions: vi.fn() }));
const { downloadBlob } = vi.hoisted(() => ({ downloadBlob: vi.fn(() => true) }));
vi.mock('../../lib/browserDownload', async (importActual) => ({
  ...await importActual<typeof import('../../lib/browserDownload')>(), downloadBlob,
}));
/* Main's word on Factory's account: not known unless a test says. */
const accountHost = vi.hoisted(() => ({ current: null as FakeFactoryAccount['host'] | null }));
vi.mock('../../../platform/host', () => ({
  host: {
    factoryHealth: { cliVersions },
    getFactoryAccountState: () => accountHost.current!.getFactoryAccountState(),
    onFactoryAccountChanged: (cb: Parameters<FakeFactoryAccount['host']['onFactoryAccountChanged']>[0]) => accountHost.current!.onFactoryAccountChanged(cb),
  },
}));

const SHA = '0123456789abcdef0123456789abcdef01234567';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const notFound = () => json({ detail: 'Not Found' }, 404);
/* The version body of a sidecar that speaks `markers`. The digest's value is
   the sidecar's to compute; the pane reads only the markers. */
const versionBody = (markers: readonly string[] = FACTORY_API_MARKERS) => ({
  factory_api_version: '0123456789ab', factory_api_markers: markers, branch: 'factory-m0', commit: SHA,
});

const SESSION = {
  session_id: 's-1',
  harness: 'claude_code',
  pick: { launch_mode: 'own_login', model: 'claude-opus-5-5', effort: 'high', ultracode: false },
  name: 'start-work-8cb51212',
  flow_agent: 'start_work',
  work_item_id: 'wi-1',
  state: 'working',
  watch_level: 'full',
  last_signal_at: '2026-12-08T15:42:00Z',
};
const STATE = {
  as_of_seq: 4,
  epoch: 1,
  sessions: [SESSION, { ...SESSION, session_id: 's-2', name: 'Review', state: 'done' }],
  work_items: [{ id: 'wi-1', title: 'Add retry to the sync job', state: 'in_progress' }],
};
/* Two groups apart only by their user, as the sidecar's contract fixture has them. */
const COVERAGE = {
  groups: [{
    agent: 'claude_code', user_id: 'u-1', launch_path: 'claude_own_login', harness_version: '2.1.322', source: 'hook',
    turns: 10, turns_with_requests: 9, incomplete_turns: 1, requests_by_maker: { session: 31, subagent: 6 }, priced_requests: 0,
  }, {
    agent: 'claude_code', user_id: 'u-2', launch_path: 'claude_own_login', harness_version: '2.1.322', source: 'hook',
    turns: 4, turns_with_requests: 0, incomplete_turns: 1, requests_by_maker: {}, priced_requests: 0,
  }],
  engineers: [{ harness: 'codex', engineers: 1, per_path: { codex_engine: 1, codex_tab: 0 } }],
  sessions: [{ session_id: 's-1', hook_turn_share: 0.98, telemetry: 'off_user_exporter' }],
};
const CLI: FactoryCliVersions = {
  claude: { kind: 'version', version: '2.1.322' },
  codex: { kind: 'version', version: '0.170.0' },
};

type Routes = Partial<Record<'version' | 'state' | 'coverage' | 'usageSummary', () => Response | Promise<Response>>>;

function serve(routes: Routes = {}) {
  vi.mocked(authFetch).mockImplementation(async (url: string) => {
    const path = url.replace('http://sidecar.test/api/v1', '');
    if (path === '/factory/version') return (routes.version ?? (() => json(versionBody())))();
    if (path.split('?')[0] === '/factory/state') return (routes.state ?? (() => json(STATE)))();
    if (path === '/factory/coverage') return (routes.coverage ?? (() => json(COVERAGE)))();
    if (path.split('?')[0] === '/factory/usage-summary') {
      return (routes.usageSummary ?? (() => new Response(new Uint8Array([0x50, 0x4b]), { status: 200 })))();
    }
    throw new Error(`unexpected request to ${url}`);
  });
}

let account: FakeFactoryAccount;

beforeEach(() => {
  account = fakeFactoryAccount(null);
  accountHost.current = account.host;
  resetFactoryVersionStoreForTests();
  vi.mocked(fetchHealth).mockResolvedValue({ status: 'ok', server_version: '0.9.4', anton_version: '2.0.7' });
  cliVersions.mockResolvedValue(CLI);
});
afterEach(() => { vi.useRealTimers(); vi.resetAllMocks(); vi.unstubAllGlobals(); });

function stateReads(): number {
  return vi.mocked(authFetch).mock.calls.filter(([url]) => String(url).split('?')[0].endsWith('/factory/state')).length;
}

/* Fake timers leave the queries' own waiting idle, so these tests move the
   clock themselves; a short step lets the first read settle. */
async function settle(ms = 100) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

/* The pane's as-of line: the status outside the usage summary card, whose
   own status line stays mounted. */
function asOfLine(): HTMLElement | null {
  const card = screen.getByRole('region', { name: 'Usage summary' });
  return screen.queryAllByRole('status').find((line) => !card.contains(line)) ?? null;
}

function exportButton(): HTMLElement {
  return within(screen.getByRole('region', { name: 'Usage summary' })).getByRole('button', { name: 'Export…' });
}

function rowOf(label: string): HTMLElement {
  return screen.getByText(label, { selector: 'dt' }).parentElement as HTMLElement;
}

/* The tone a status word is drawn in: ok (green), warning (amber) or plain (gray). */
function toneOf(scope: HTMLElement, text: string): string | null {
  return within(scope).getByText(text).getAttribute('data-tone');
}

describe('the Versions card', () => {
  it('shows Factory, the service, Anton and both CLIs', async () => {
    serve();
    render(<FactoryHealthPane connected />);

    await waitFor(() => expect(within(rowOf('Factory')).getByText('factory-m0 · 0123456')).toBeTruthy());
    expect(within(rowOf('Factory')).getByText('current')).toBeTruthy();
    await waitFor(() => expect(within(rowOf('Cowork’s service')).getByText('cowork-server 0.9.4')).toBeTruthy());
    expect(within(rowOf('Cowork’s service')).getByText('connected')).toBeTruthy();
    expect(within(rowOf('Anton')).getByText('2.0.7')).toBeTruthy();
    await waitFor(() => expect(within(rowOf('Claude Code')).getByText('2.1.322')).toBeTruthy());
    expect(within(rowOf('Claude Code')).getByText('ok')).toBeTruthy();
    /* Older than the oldest Codex that records a tab in full. */
    expect(within(rowOf('Codex')).getByText('update to record this tab in full')).toBeTruthy();
  });

  it('draws good statuses green and warnings amber', async () => {
    serve();
    render(<FactoryHealthPane connected />);

    await waitFor(() => expect(within(rowOf('Claude Code')).getByText('ok')).toBeTruthy());
    await waitFor(() => expect(within(rowOf('Cowork’s service')).getByText('cowork-server 0.9.4')).toBeTruthy());
    expect(toneOf(rowOf('Factory'), 'current')).toBe('ok');
    expect(toneOf(rowOf('Cowork’s service'), 'connected')).toBe('ok');
    expect(toneOf(rowOf('Anton'), 'ok')).toBe('ok');
    expect(toneOf(rowOf('Claude Code'), 'ok')).toBe('ok');
    expect(toneOf(rowOf('Codex'), 'update to record this tab in full')).toBe('warning');
  });

  it('draws a missing CLI, an unreadable one and a lost service amber', async () => {
    serve();
    cliVersions.mockResolvedValue({ claude: { kind: 'not_installed' }, codex: { kind: 'failed' } });
    render(<FactoryHealthPane connected={false} />);

    await waitFor(() => expect(within(rowOf('Claude Code')).getByText('not installed')).toBeTruthy());
    expect(toneOf(rowOf('Claude Code'), 'not installed')).toBe('warning');
    expect(toneOf(rowOf('Codex'), 'couldn’t read')).toBe('warning');
    expect(toneOf(rowOf('Cowork’s service'), 'not connected')).toBe('warning');
  });

  it.each([
    ['the markers the service lacks', FACTORY_API_MARKERS.slice(1), `service lacks ${FACTORY_API_MARKERS[0]}`],
    ['the markers this app lacks', [...FACTORY_API_MARKERS, 'zz-newer'], 'this app lacks zz-newer'],
    ['the markers each side lacks', [...FACTORY_API_MARKERS.slice(1), 'zz-newer'], `service lacks ${FACTORY_API_MARKERS[0]}; this app lacks zz-newer`],
  ])('draws %s amber', async (_label, markers, text) => {
    serve({ version: () => json(versionBody(markers)) });
    render(<FactoryHealthPane connected />);

    await waitFor(() => expect(within(rowOf('Factory')).getByText(text)).toBeTruthy());
    expect(toneOf(rowOf('Factory'), text)).toBe('warning');
    expect(toneOf(rowOf('Factory'), 'API differs')).toBe('warning');
  });

  it('names the integer version of a service that predates API markers, amber', async () => {
    serve({ version: () => json({ factory_api_version: 7, branch: 'factory-m0', commit: SHA }) });
    render(<FactoryHealthPane connected />);

    const text = 'API 7, before API markers';
    await waitFor(() => expect(within(rowOf('Factory')).getByText(text)).toBeTruthy());
    expect(toneOf(rowOf('Factory'), text)).toBe('warning');
    expect(toneOf(rowOf('Factory'), 'API differs')).toBe('warning');
  });

  it('names a CLI that is not installed and one it could not read', async () => {
    serve();
    cliVersions.mockResolvedValue({ claude: { kind: 'not_installed' }, codex: { kind: 'failed' } });
    render(<FactoryHealthPane connected />);

    await waitFor(() => expect(within(rowOf('Claude Code')).getByText('not installed')).toBeTruthy());
    expect(within(rowOf('Codex')).getByText('couldn’t read')).toBeTruthy();
  });

  it('says Anton is not installed when /health answered without its version', async () => {
    serve();
    vi.mocked(fetchHealth).mockResolvedValue({ status: 'ok', server_version: '0.9.4' });
    render(<FactoryHealthPane connected />);

    await waitFor(() => expect(within(rowOf('Cowork’s service')).getByText('cowork-server 0.9.4')).toBeTruthy());
    expect(within(rowOf('Anton')).getByText('—')).toBeTruthy();
    expect(within(rowOf('Anton')).getByText('not installed')).toBeTruthy();
  });

  it("keeps Anton's bare dash while /health hasn't answered", async () => {
    serve();
    vi.mocked(fetchHealth).mockResolvedValue({ status: 'offline', anton_available: false });
    render(<FactoryHealthPane connected />);

    await waitFor(() => expect(fetchHealth).toHaveBeenCalled());
    await act(async () => {});
    expect(rowOf('Anton').textContent).toBe('Anton—');
  });

  it('shows the service as not connected while it is down', async () => {
    serve();
    render(<FactoryHealthPane connected={false} />);

    expect(within(rowOf('Cowork’s service')).getByText('not connected')).toBeTruthy();
  });
});

describe('Open agents and coverage', () => {
  it('lays each open agent out on one line: agent, what Cowork sees, share and telemetry', async () => {
    serve();
    render(<FactoryHealthPane connected />);

    const agents = await screen.findByRole('region', { name: 'Open agents' });
    const rows = within(agents).getAllByRole('listitem');
    /* The ended agent is left out. */
    expect(rows).toHaveLength(1);
    const cells = Array.from(rows[0].children) as HTMLElement[];
    expect(cells).toHaveLength(4);
    expect(cells[0].textContent).toBe('Scope · Add retry to the sync job');
    expect(cells[1].textContent).toMatch(/^Claude · your sign-in · hooks seen · last hook \d/);
    expect(cells[2].textContent).toBe('98% of turns');
    expect(cells[3].textContent).toBe('telemetry off: your own collector');
    expect(toneOf(rows[0], '98% of turns')).toBe('ok');
    expect(toneOf(rows[0], 'telemetry off: your own collector')).toBe('warning');
  });

  it.each([
    ['on', 'on', 'ok'],
    ['off_user_exporter', 'off: your own collector', 'warning'],
    ['off_nothing_arriving', 'off: nothing arriving', 'warning'],
    ['codex_not_arriving', 'Codex telemetry not arriving', 'warning'],
    ['not_used', 'not used', 'plain'],
  ])('renders the %s telemetry state as "%s" in the %s tone', async (code, text, tone) => {
    serve({ coverage: () => json({ ...COVERAGE, sessions: [{ session_id: 's-1', hook_turn_share: 0.5, telemetry: code }] }) });
    render(<FactoryHealthPane connected />);

    const agents = await screen.findByRole('region', { name: 'Open agents' });
    expect(toneOf(agents, `telemetry ${text}`)).toBe(tone);
  });

  it('leaves a share of "no turns yet" gray', async () => {
    serve({ coverage: () => json({ ...COVERAGE, sessions: [{ session_id: 's-1', hook_turn_share: null, telemetry: 'on' }] }) });
    render(<FactoryHealthPane connected />);

    const agents = await screen.findByRole('region', { name: 'Open agents' });
    expect(toneOf(agents, 'no turns yet')).toBe('plain');
  });

  it('says "no hooks" for an agent none of whose turns had a hook, and names a terminal-only agent', async () => {
    serve({
      state: () => json({ ...STATE, sessions: [{ ...SESSION, watch_level: 'none' }] }),
      coverage: () => json({ ...COVERAGE, sessions: [{ session_id: 's-1', hook_turn_share: 0, telemetry: 'on' }] }),
    });
    render(<FactoryHealthPane connected />);

    const agents = await screen.findByRole('region', { name: 'Open agents' });
    const cells = Array.from(within(agents).getByRole('listitem').children) as HTMLElement[];
    expect(cells[1].textContent).toMatch(/^Claude · your sign-in · terminal only · chat view and cost unavailable · last signal \d/);
    expect(cells[2].textContent).toBe('no hooks');
    expect(toneOf(agents, 'no hooks')).toBe('warning');
  });

  it('shows the last signal for a Claude agent observed by polling while hooks are blocked', async () => {
    serve({
      state: () => json({ ...STATE, sessions: [{ ...SESSION, watch_level: 'agent_list', watch_cause: 'all_hooks_off' }] }),
      coverage: notFound,
    });
    render(<FactoryHealthPane connected />);

    const agents = await screen.findByRole('region', { name: 'Open agents' });
    expect(within(agents).getByText(/Claude · your sign-in · agent view only · no hooks · last signal \d/)).toBeTruthy();
    expect(agents.textContent).not.toContain('last hook');
  });

  it("says whether Cowork's hooks are trusted on a Codex tab's row, and only there", async () => {
    serve({
      state: () => json({
        sessions: [
          { ...SESSION, session_id: 's-1', harness: 'codex_tab', name: 'Trusted tab', watch_level: 'full' },
          { ...SESSION, session_id: 's-2', harness: 'codex_tab', name: 'Untrusted tab', watch_level: 'agent_list' },
          { ...SESSION, session_id: 's-3', harness: 'claude_code', name: 'Claude tab', watch_level: 'full' },
        ],
      }),
    });
    render(<FactoryHealthPane connected />);

    const agents = await screen.findByRole('region', { name: 'Open agents' });
    const [trusted, untrusted, claude] = within(agents).getAllByRole('listitem');
    /* The trust follows the telemetry in the row's last cell. */
    expect(trusted.children[3].textContent).toBe('telemetry off: your own collector · hooks trusted');
    expect(toneOf(trusted, 'hooks trusted')).toBe('ok');
    expect(toneOf(untrusted, 'hooks not trusted: trust Cowork’s hooks in /hooks')).toBe('warning');
    expect(claude.textContent).not.toContain('trusted');
  });

  it('shows the coverage line and prints Codex as one harness with its per-path counts', async () => {
    serve();
    const consoleError = vi.spyOn(console, 'error');
    render(<FactoryHealthPane connected />);

    const coverage = await screen.findByRole('region', { name: 'Coverage' });
    expect(within(coverage).getByText('Claude · your sign-in 2.1.322 (hooks): 90% of 10 turns recorded, 1 incomplete')).toBeTruthy();
    /* The second user's group gets its own row, under its own key. */
    expect(within(coverage).getByText('Claude · your sign-in 2.1.322 (hooks): 0% of 4 turns recorded, 1 incomplete')).toBeTruthy();
    expect(consoleError.mock.calls.flat().join(' ')).not.toContain('same key');
    consoleError.mockRestore();
    expect(within(coverage).getByText('Requests: 31 from the session, 6 from subagents')).toBeTruthy();
    expect(within(coverage).getByText('Codex: 1 engineer (1 Codex · MindsHub, 0 Codex · your sign-in)')).toBeTruthy();
  });

  it('leaves out coverage and each row share when the coverage route is missing', async () => {
    serve({ coverage: notFound });
    render(<FactoryHealthPane connected />);

    const agents = await screen.findByRole('region', { name: 'Open agents' });
    expect(agents.textContent).not.toContain('% of turns');
    expect(agents.textContent).not.toContain('telemetry');
    expect(screen.queryByRole('region', { name: 'Coverage' })).toBeNull();
    expect(screen.queryByText('Couldn’t load Factory health.')).toBeNull();
  });

  it('leaves out coverage, unread, and still shows Open agents while main says Factory is signed out, then reads it once signed in', async () => {
    account = fakeFactoryAccount('signed_out');
    accountHost.current = account.host;
    serve();
    render(<FactoryHealthPane connected />);
    await waitFor(() => expect(screen.getByText('Sign in to export a usage summary.')).toBeVisible());

    /* Until main answers, the pane reads as it would signed in; main's answer reads again without coverage. */
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Coverage' })).toBeNull());
    const agents = await screen.findByRole('region', { name: 'Open agents' });
    expect(agents.textContent).not.toContain('telemetry');
    expect(screen.queryByRole('alert')).toBeNull();
    const coverageReads = () => vi.mocked(authFetch).mock.calls.filter(([url]) => String(url).includes('/factory/coverage')).length;
    const readsSignedOut = coverageReads();
    const stateReadsSignedOut = stateReads();
    expect(stateReadsSignedOut).toBeGreaterThan(readsSignedOut);

    await act(async () => { account.push('signed_in'); });
    expect(await screen.findByRole('region', { name: 'Coverage' })).toBeVisible();
    expect(coverageReads()).toBe(readsSignedOut + 1);
    expect(screen.queryByText('Sign in to export a usage summary.')).toBeNull();
  });

  /* Main decides who is signed in, so the sidecar's 401 alone is a failed read. */
  it.each([['signed in', 'signed_in' as const], ['not known yet', null]])('reads the signed-in refusal of the coverage route as a failed read while the account is %s', async (_case, state) => {
    account = fakeFactoryAccount(state);
    accountHost.current = account.host;
    serve({ coverage: () => json({ detail: 'signed_in_account_required' }, 401) });
    render(<FactoryHealthPane connected />);

    expect((await screen.findByRole('alert')).textContent).toContain('Couldn’t load Factory health.');
    expect(screen.queryByText('Sign in to export a usage summary.')).toBeNull();
  });

  it('reads any other refusal of the coverage route as a failed read', async () => {
    serve({ coverage: () => json({ detail: 'forbidden' }, 403) });
    render(<FactoryHealthPane connected />);

    expect((await screen.findByRole('alert')).textContent).toContain('Couldn’t load Factory health.');
  });

  it('leaves out Open agents when the snapshot has no sessions part', async () => {
    serve({ state: () => json({ as_of_seq: 4, epoch: 1 }) });
    render(<FactoryHealthPane connected />);

    await screen.findByRole('region', { name: 'Coverage' });
    expect(screen.queryByRole('region', { name: 'Open agents' })).toBeNull();
  });

  it('names an agent alone when the snapshot has no work items part', async () => {
    serve({ state: () => json({ sessions: [SESSION] }) });
    render(<FactoryHealthPane connected />);

    const agents = await screen.findByRole('region', { name: 'Open agents' });
    expect(within(agents).getByText('Scope')).toBeTruthy();
  });

  it('tells apart two open agents of one kind, and says which project a coordinator is in', async () => {
    const coordinator = { ...SESSION, flow_agent: 'coordinator', work_item_id: null };
    const build = { ...SESSION, flow_agent: 'build', project_id: 'p1' };
    serve({ state: () => json({ ...STATE, sessions: [
      { ...coordinator, session_id: 'c1', name: 'coord-auth', project_id: 'p1' }, { ...coordinator, session_id: 'c2', name: 'coord-docs', project_id: 'p2' },
      { ...build, session_id: 'b0', name: 'build-8cb51212', state: 'done', launched_at: '2026-12-08T09:00:00Z' },
      { ...build, session_id: 'b1', name: 'build-8cb51212', launched_at: '2026-12-08T10:00:00Z' },
      { ...build, session_id: 'b2', name: 'build-8cb51212-b', launched_at: '2026-12-08T11:00:00Z' },
    ] }) });
    render(<FactoryHealthPane connected projectName={id => ({ p1: 'auth', p2: 'docs' })[id]} />);

    const agents = await screen.findByRole('region', { name: 'Open agents' });
    expect(within(agents).getAllByRole('listitem').map(row => row.children[0].textContent)).toEqual([
      'Coordinator · auth', 'Coordinator · docs', 'Build 2 · Add retry to the sync job', 'Build 3 · Add retry to the sync job',
    ]);
  });

  it('says so when no agent is open', async () => {
    serve({ state: () => json({ sessions: [], work_items: [] }) });
    render(<FactoryHealthPane connected />);

    expect(await screen.findByText('No open agents. The versions still show above.')).toBeTruthy();
  });
});

describe('the load states', () => {
  it('reports a failed first read and reads again on Retry', async () => {
    let state: () => Response = () => json({ detail: 'starting' }, 503);
    serve({ state: () => state() });
    render(<FactoryHealthPane connected />);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Couldn’t load Factory health.');
    /* The red line sits over Cowork's own button. */
    const line = within(alert).getByText('Couldn’t load Factory health.');
    expect(line.className).toContain('text-danger');
    expect(line.nextElementSibling).toBe(within(alert).getByRole('button', { name: 'Retry' }));
    /* The versions still show beside the failure. */
    expect(screen.getByRole('region', { name: 'Versions' })).toBeTruthy();

    state = () => json(STATE);
    await userEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    await screen.findByRole('region', { name: 'Open agents' });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('reads a malformed coverage body as a failed read, never as no data', async () => {
    serve({ coverage: () => json({ sessions: [{ session_id: 's', hook_turn_share: 2, telemetry: 'on' }] }) });
    render(<FactoryHealthPane connected />);

    expect((await screen.findByRole('alert')).textContent).toContain('Couldn’t load Factory health.');
  });

  it('keeps the last reading and says it is reconnecting while the service is down', async () => {
    serve();
    const view = render(<FactoryHealthPane connected />);
    await screen.findByRole('region', { name: 'Open agents' });

    view.rerender(<FactoryHealthPane connected={false} />);
    const [asOf, exportWait] = screen.getAllByRole('status');
    expect(asOf.textContent).toMatch(/^Reconnecting… as of /);
    expect(exportWait).toHaveTextContent('The export waits until Cowork reconnects.');
    expect(screen.getByRole('region', { name: 'Open agents' })).toBeTruthy();
  });

  it('reads nothing from the factory or /health while the service is down', async () => {
    serve();
    /* The app mounts the pane only after the shared version read answered. */
    await refreshFactoryVersion();
    expect(authFetch).toHaveBeenCalledOnce();
    vi.mocked(authFetch).mockClear();

    render(<FactoryHealthPane connected={false} />);
    await act(async () => {});

    expect(authFetch).not.toHaveBeenCalled();
    expect(fetchHealth).not.toHaveBeenCalled();
  });

  it('keeps an older reading after a failed refresh while connected, and says how old it is', async () => {
    vi.useFakeTimers();
    let state: () => Response = () => json(STATE);
    serve({ state: () => state() });
    render(<FactoryHealthPane connected />);
    await settle();
    expect(screen.getByRole('region', { name: 'Open agents' })).toBeTruthy();
    expect(asOfLine()).toBeNull();

    state = () => json({ detail: 'boom' }, 500);
    await settle(HEALTH_REFRESH_MS);
    expect(asOfLine()?.textContent).toMatch(/^Couldn’t refresh\. As of .+\.$/);
    expect(screen.getByRole('region', { name: 'Open agents' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();

    state = () => json(STATE);
    await settle(HEALTH_REFRESH_MS);
    expect(asOfLine()).toBeNull();
  });
});

describe('the 30-second refresh', () => {
  it('reads again every 30 seconds while open, stops once closed, and only ever GETs', async () => {
    vi.useFakeTimers();
    serve();
    const view = render(<FactoryHealthPane connected />);
    await settle();
    expect(stateReads()).toBe(1);

    await settle(HEALTH_REFRESH_MS);
    expect(stateReads()).toBe(2);

    view.unmount();
    await settle(HEALTH_REFRESH_MS * 3);
    expect(stateReads()).toBe(2);

    const calls = vi.mocked(authFetch).mock.calls;
    for (const [, options] of calls) {
      expect((options?.method ?? 'GET').toUpperCase()).toBe('GET');
      expect(options?.body).toBeUndefined();
    }
  });
});

describe('the read-only rule', () => {
  it('makes only GET requests', async () => {
    serve();
    render(<FactoryHealthPane connected />);
    await screen.findByRole('region', { name: 'Coverage' });

    const calls = vi.mocked(authFetch).mock.calls;
    expect(calls.length).toBeGreaterThan(0);
    for (const [, options] of calls) {
      expect((options?.method ?? 'GET').toUpperCase()).toBe('GET');
      expect(options?.body).toBeUndefined();
    }
  });

  it('exports the usage summary with a GET that sends the versions the pane read', async () => {
    /* A release build's app version. */
    vi.stubGlobal('__APP_VERSION__', '2.26.12.14.1');
    serve();
    render(<FactoryHealthPane connected />);
    await screen.findByRole('region', { name: 'Coverage' });
    await waitFor(() => expect(exportButton()).toBeEnabled());
    await userEvent.click(exportButton());
    await waitFor(() => expect(downloadBlob).toHaveBeenCalledTimes(1));

    const exports = vi.mocked(authFetch).mock.calls.filter(([url]) => String(url).includes('/factory/usage-summary'));
    expect(exports).toHaveLength(1);
    const [url, options] = exports[0];
    expect((options?.method ?? 'GET').toUpperCase()).toBe('GET');
    expect(options?.body).toBeUndefined();
    const query = new URL(String(url)).searchParams;
    expect(query.get('app_version')).toBe('2.26.12.14.1');
    expect(query.get('claude_version')).toBe('2.1.322');
    expect(query.get('codex_version')).toBe('0.170.0');
  });

  it('keeps Export off until the CLI versions are read, so the file never leaves them out', async () => {
    /* A dev or staging build's app version, which `git describe` gives. */
    vi.stubGlobal('__APP_VERSION__', '2.26.12.14.1-817-ge6a0d15f8');
    let answer: (versions: FactoryCliVersions) => void = () => {};
    cliVersions.mockReturnValue(new Promise<FactoryCliVersions>((resolve) => { answer = resolve; }));
    serve();
    render(<FactoryHealthPane connected />);
    await screen.findByRole('region', { name: 'Coverage' });
    expect(exportButton()).toBeDisabled();

    await act(async () => { answer({ claude: { kind: 'version', version: '2.1.322' }, codex: { kind: 'not_installed' } }); });
    expect(exportButton()).toBeEnabled();
    await userEvent.click(exportButton());
    await waitFor(() => expect(downloadBlob).toHaveBeenCalledTimes(1));
    const [url] = vi.mocked(authFetch).mock.calls.find(([called]) => String(called).includes('/factory/usage-summary'))!;
    const query = new URL(String(url)).searchParams;
    expect(query.get('app_version')).toBe('2.26.12.14.1-817-ge6a0d15f8');
    expect(query.get('claude_version')).toBe('2.1.322');
    expect(query.has('codex_version')).toBe(false);
  });
});
