import { chmod, lstat, mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RestoreCard } from '../../shared/factory-launch';
import {
  HEARTBEAT_MS,
  RESTORE_CARDS_FILE,
  RUN_MARKER_FILE,
  STALE_MARKER_MS,
  createCloseMarker,
  parseRestoreCard,
  restoreCardStore,
  type CloseMarker,
  type CloseMarkerDeps,
} from './close-marker';

const START = new Date(Date.UTC(2026, 11, 6, 21, 41, 0));
const SCOPE_A = JSON.stringify(['user-1', 'org-1', '/data/org-1']);
const SCOPE_B = JSON.stringify(['user-1', 'org-2', '/data/org-2']);
/* The close the stored cards below follow. */
const CLOSED_AT = '2026-12-06T21:40:45.000Z';

function card(closedAt = CLOSED_AT, overrides: Partial<RestoreCard> = {}): RestoreCard {
  return {
    closedAt,
    agentCount: 2,
    agents: [
      {
        sessionId: '9e4a6b1c-2d3e-4f50-8a61-7b8c9d0e1f23', name: 'build-12b', flowAgent: 'build',
        workItemTitle: 'Fix the export', projectLabel: null, back: 'back',
      },
      {
        sessionId: '0b6c9d1e-2f3a-4b5c-8d6e-7f8091a2b3c4', name: 'coord-alpha', flowAgent: 'coordinator',
        workItemTitle: null, projectLabel: 'alpha', back: 'back_idle',
      },
    ],
    ...overrides,
  };
}

let userData: string;
const markers: CloseMarker[] = [];

beforeEach(async () => {
  userData = await mkdtemp(join(tmpdir(), 'close-marker-'));
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(START);
});

afterEach(async () => {
  for (const marker of markers.splice(0)) marker.clear();
  vi.useRealTimers();
  await chmod(join(userData, RESTORE_CARDS_FILE), 0o600).catch(() => undefined);
  await rm(userData, { recursive: true, force: true });
});

describe('the run marker', () => {
  const markerFile = () => join(userData, RUN_MARKER_FILE);
  const readMarker = async () => JSON.parse(await readFile(markerFile(), 'utf8'));

  function start(overrides: Partial<CloseMarkerDeps> = {}): CloseMarker {
    const marker = createCloseMarker({ userDataDir: userData, pid: 4100, now: () => new Date(), isAlive: () => false, scope: () => SCOPE_A, ...overrides });
    markers.push(marker);
    return marker;
  }

  async function leftBehind(pid: number, heartbeatAt: string, scope: string | null = SCOPE_A): Promise<void> {
    await writeFile(markerFile(), JSON.stringify({ pid, heartbeatAt, scope }));
  }

  it('reads no close on a first start, and writes a private marker with this run, the time and the open store', async () => {
    expect(start().previousUnexpectedClose).toBeNull();
    expect(await readMarker()).toEqual({ pid: 4100, heartbeatAt: START.toISOString(), scope: SCOPE_A });
    expect((await lstat(markerFile())).mode & 0o777).toBe(0o600);
  });

  it('beats every 15 seconds, leaving no file beside the marker', async () => {
    start();
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    expect(await readMarker()).toEqual({ pid: 4100, heartbeatAt: new Date(START.getTime() + HEARTBEAT_MS).toISOString(), scope: SCOPE_A });
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    expect((await readMarker()).heartbeatAt).toBe(new Date(START.getTime() + 2 * HEARTBEAT_MS).toISOString());
    expect(await readdir(userData)).toEqual([RUN_MARKER_FILE]);
  });

  it('records the store open at each heartbeat, or null while none is', async () => {
    let scope: string | null = SCOPE_A;
    start({ scope: () => scope });
    scope = SCOPE_B;
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    expect((await readMarker()).scope).toBe(SCOPE_B);
    scope = null;
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    expect((await readMarker()).scope).toBeNull();
  });

  it('reads a marker whose run is gone as a close at its last heartbeat, in the store it had open', async () => {
    await leftBehind(3900, '2026-12-06T21:40:45.000Z', SCOPE_B);
    const isAlive = vi.fn(() => false);
    expect(start({ isAlive }).previousUnexpectedClose).toEqual({ closedAt: '2026-12-06T21:40:45.000Z', scopeKnown: true, scope: SCOPE_B });
    expect(isAlive).toHaveBeenCalledWith(3900);
    expect(await readMarker()).toEqual({ pid: 4100, heartbeatAt: START.toISOString(), scope: SCOPE_A });
  });

  it('reads a close with no store open from a run that had none', async () => {
    await leftBehind(3900, '2026-12-06T21:40:45.000Z', null);
    expect(start().previousUnexpectedClose).toEqual({ closedAt: '2026-12-06T21:40:45.000Z', scopeKnown: true, scope: null });
  });

  it('reads no close while the marker names a live run with a fresh heartbeat', async () => {
    await leftBehind(3900, new Date(START.getTime() - HEARTBEAT_MS).toISOString());
    expect(start({ isAlive: () => true }).previousUnexpectedClose).toBeNull();
  });

  it('reads a close when another process took the pid of a run whose heartbeat stopped', async () => {
    const heartbeatAt = new Date(START.getTime() - STALE_MARKER_MS - 1).toISOString();
    await leftBehind(3900, heartbeatAt);
    expect(start({ isAlive: () => true }).previousUnexpectedClose).toEqual({ closedAt: heartbeatAt, scopeKnown: true, scope: SCOPE_A });
  });

  it("reads a close when the marker names this run's own pid, which a past run had", async () => {
    await leftBehind(4100, new Date(START.getTime() - 1000).toISOString());
    expect(start({ isAlive: () => true }).previousUnexpectedClose).toEqual({ closedAt: new Date(START.getTime() - 1000).toISOString(), scopeKnown: true, scope: SCOPE_A });
  });

  it.each([
    ['empty', ''],
    ['without its store', JSON.stringify({ pid: 3900, heartbeatAt: '2026-12-06T21:40:45.000Z' })],
  ])("reads a marker it can't parse (%s) as a close at the file's modification time, in no known store", async (_name, text) => {
    await writeFile(markerFile(), text);
    const mtime = new Date(Date.UTC(2026, 11, 6, 21, 39, 30));
    await utimes(markerFile(), mtime, mtime);
    expect(start().previousUnexpectedClose).toEqual({ closedAt: mtime.toISOString(), scopeKnown: false });
  });

  it("reads a marker it can't read at all as a close at its modification time, before this run's heartbeat replaces it", async () => {
    await leftBehind(3900, '2026-12-06T21:40:45.000Z');
    const mtime = new Date(Date.UTC(2026, 11, 6, 21, 38, 15));
    await utimes(markerFile(), mtime, mtime);
    await chmod(markerFile(), 0o000);
    expect(start().previousUnexpectedClose).toEqual({ closedAt: mtime.toISOString(), scopeKnown: false });
    await chmod(markerFile(), 0o600);
    expect(await readMarker()).toEqual({ pid: 4100, heartbeatAt: START.toISOString(), scope: SCOPE_A });
  });

  it('removes the marker at a clean quit and beats no more, so the next start reads no close', async () => {
    const marker = start();
    marker.clear();
    await expect(lstat(markerFile())).rejects.toMatchObject({ code: 'ENOENT' });
    await vi.advanceTimersByTimeAsync(3 * HEARTBEAT_MS);
    await expect(lstat(markerFile())).rejects.toMatchObject({ code: 'ENOENT' });
    marker.clear();
    expect(start({ pid: 4200 }).previousUnexpectedClose).toBeNull();
  });

  it('removes the marker for an install and puts it back, beating again, when the install does not go ahead', async () => {
    const marker = start();
    const resume = marker.suspend();
    await expect(lstat(markerFile())).rejects.toMatchObject({ code: 'ENOENT' });
    await vi.advanceTimersByTimeAsync(3 * HEARTBEAT_MS);
    await expect(lstat(markerFile())).rejects.toMatchObject({ code: 'ENOENT' });

    resume();
    const resumedAt = Date.now();
    expect(await readMarker()).toEqual({ pid: 4100, heartbeatAt: new Date(resumedAt).toISOString(), scope: SCOPE_A });
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    expect((await readMarker()).heartbeatAt).toBe(new Date(resumedAt + HEARTBEAT_MS).toISOString());
    /* A crash now still reads as one at the next start. */
    vi.setSystemTime(resumedAt + 60_000);
    expect(start({ pid: 4200, isAlive: () => false }).previousUnexpectedClose).toEqual({
      closedAt: new Date(resumedAt + HEARTBEAT_MS).toISOString(), scopeKnown: true, scope: SCOPE_A,
    });
  });

  it('keeps the marker removed when a clean quit clears it before the install gives up', async () => {
    const marker = start();
    const resume = marker.suspend();
    marker.clear();
    resume();
    await expect(lstat(markerFile())).rejects.toMatchObject({ code: 'ENOENT' });
    await vi.advanceTimersByTimeAsync(3 * HEARTBEAT_MS);
    await expect(lstat(markerFile())).rejects.toMatchObject({ code: 'ENOENT' });
    expect(start({ pid: 4200 }).previousUnexpectedClose).toBeNull();
  });

  it('reads the close of a run killed without its quit, then the next clean run reads none', () => {
    start({ pid: 3900 });
    /* Killed: no clear(). */
    vi.setSystemTime(START.getTime() + 60_000);
    const after = start({ pid: 4200, isAlive: () => false });
    expect(after.previousUnexpectedClose).toEqual({ closedAt: START.toISOString(), scopeKnown: true, scope: SCOPE_A });
    after.clear();
    expect(start({ pid: 4300 }).previousUnexpectedClose).toBeNull();
  });
});

describe('the restore card store', () => {
  const cardsFile = () => join(userData, RESTORE_CARDS_FILE);

  it('keeps one card per scope across stores', async () => {
    const store = restoreCardStore(userData, CLOSED_AT);
    expect(store.read(SCOPE_A)).toBeNull();
    expect(store.save(SCOPE_A, card())).toBe(true);
    expect(store.save(SCOPE_B, card(CLOSED_AT, { agentCount: 0, agents: [] }))).toBe(true);
    const reopened = restoreCardStore(userData, CLOSED_AT);
    expect(reopened.read(SCOPE_A)).toEqual(card());
    expect(reopened.read(SCOPE_B)).toEqual(card(CLOSED_AT, { agentCount: 0, agents: [] }));
    expect((await lstat(cardsFile())).mode & 0o777).toBe(0o600);
    expect(await readdir(userData)).toEqual([RESTORE_CARDS_FILE]);
  });

  it("dismisses one scope's card and leaves the other's", () => {
    const store = restoreCardStore(userData, CLOSED_AT);
    store.save(SCOPE_A, card());
    store.save(SCOPE_B, card());
    expect(store.dismiss(SCOPE_A)).toBe(true);
    expect(restoreCardStore(userData, CLOSED_AT).read(SCOPE_A)).toBeNull();
    expect(store.read(SCOPE_B)).toEqual(card());
  });

  it('keeps a dismissed card closed when the same close saves it again, until a later close saves a new one', () => {
    const store = restoreCardStore(userData, CLOSED_AT);
    store.save(SCOPE_A, card());
    store.dismiss(SCOPE_A);
    expect(store.save(SCOPE_A, card(undefined, { agentCount: 3 }))).toBe(true);
    expect(store.read(SCOPE_A)).toBeNull();
    const later = restoreCardStore(userData, '2026-12-07T08:02:15.000Z');
    later.save(SCOPE_A, card('2026-12-07T08:02:15.000Z'));
    expect(later.read(SCOPE_A)).toEqual(card('2026-12-07T08:02:15.000Z'));
  });

  it('shows a card only in the run after its own close, so a clean start hides one never dismissed', () => {
    const crashed = restoreCardStore(userData, CLOSED_AT);
    crashed.save(SCOPE_A, card());
    expect(crashed.read(SCOPE_A)).toEqual(card());
    /* A clean quit, then a clean start. */
    expect(restoreCardStore(userData, null).read(SCOPE_A)).toBeNull();
    /* The next crash shows its own card once the restore saves it, never the old one. */
    const next = restoreCardStore(userData, '2026-12-08T07:15:00.000Z');
    expect(next.read(SCOPE_A)).toBeNull();
    next.save(SCOPE_A, card('2026-12-08T07:15:00.000Z'));
    expect(next.read(SCOPE_A)).toEqual(card('2026-12-08T07:15:00.000Z'));
  });

  it('dismisses a scope with no card without failing', () => {
    expect(restoreCardStore(userData, CLOSED_AT).dismiss(SCOPE_A)).toBe(true);
    expect(restoreCardStore(userData, CLOSED_AT).read(SCOPE_A)).toBeNull();
  });

  it('drops a stored card the window could not draw, and reads a file that is not JSON as none', async () => {
    await writeFile(cardsFile(), JSON.stringify({
      [SCOPE_A]: { card: card(), dismissed: false },
      [SCOPE_B]: { card: { ...card(), agents: [{ ...card().agents[0], back: 'maybe' }] }, dismissed: false },
    }));
    const store = restoreCardStore(userData, CLOSED_AT);
    expect(store.read(SCOPE_A)).toEqual(card());
    expect(store.read(SCOPE_B)).toBeNull();
    await writeFile(cardsFile(), '{"half');
    expect(store.read(SCOPE_A)).toBeNull();
    expect(store.save(SCOPE_A, card())).toBe(true);
    expect(store.read(SCOPE_A)).toEqual(card());
  });

  it.skipIf(process.getuid?.() === 0)("never replaces cards it couldn't read", async () => {
    const store = restoreCardStore(userData, CLOSED_AT);
    store.save(SCOPE_A, card());
    const before = await readFile(cardsFile(), 'utf8');
    await chmod(cardsFile(), 0o000);
    expect(store.save(SCOPE_B, card())).toBe(false);
    expect(store.dismiss(SCOPE_A)).toBe(false);
    expect(store.read(SCOPE_A)).toBeNull();
    await chmod(cardsFile(), 0o600);
    expect(await readFile(cardsFile(), 'utf8')).toBe(before);
  });
});

describe('parseRestoreCard', () => {
  it.each([
    ['closedAt', { closedAt: 'yesterday' }],
    ['agentCount', { agentCount: -1 }],
    ['agents', { agents: null }],
    ['agent session id', { agents: [{ ...card().agents[0], sessionId: '../x' }] }],
    ['agent flow agent', { agents: [{ ...card().agents[0], flowAgent: 'planner' }] }],
    ['agent title', { agents: [{ ...card().agents[0], workItemTitle: 7 }] }],
    ['previous launch', { agents: [{ ...card().agents[0], previousLaunchSeq: -1 }] }],
  ])('refuses a bad %s', (_field, override) => {
    expect(parseRestoreCard({ ...card(), ...override })).toBeNull();
  });

  it('keeps interrupted offers and the previous launch, and accepts an older card without them', () => {
    const old = card();
    expect(parseRestoreCard(old)).toEqual(old);
    const current = { ...old, agents: old.agents.map(agent => ({ ...agent, interrupted: true, previousLaunchSeq: 42 })) };
    expect(parseRestoreCard(current)).toEqual(current);
  });

  it('keeps only the card fields', () => {
    expect(parseRestoreCard({ ...card(), extra: 1, agents: card().agents.map(agent => ({ ...agent, extra: 1 })) })).toEqual(card());
  });
});

describe("the app's marker and card store", () => {
  it('start once, answer the last close, keep cards, and clear at a clean quit', async () => {
    vi.resetModules();
    await writeFile(join(userData, RUN_MARKER_FILE), JSON.stringify({ pid: 2 ** 22 + 7, heartbeatAt: CLOSED_AT, scope: SCOPE_A }));
    const app = await import('./close-marker');
    expect(app.previousUnexpectedClose()).toBeNull();
    expect(app.saveRestoreCard(SCOPE_A, card())).toBe(false);
    app.startCloseMarker(userData, () => SCOPE_A);
    try {
      expect(app.previousUnexpectedClose()).toEqual({ closedAt: CLOSED_AT, scopeKnown: true, scope: SCOPE_A });
      app.startCloseMarker(userData, () => SCOPE_B);
      expect(app.previousUnexpectedClose()).toEqual({ closedAt: CLOSED_AT, scopeKnown: true, scope: SCOPE_A });
      expect(app.saveRestoreCard(SCOPE_A, card())).toBe(true);
      expect(app.readRestoreCard(SCOPE_A)).toEqual(card());
      expect(app.dismissRestoreCard(SCOPE_A)).toBe(true);
      expect(app.readRestoreCard(SCOPE_A)).toBeNull();
      const resume = app.suspendCloseMarker();
      await expect(lstat(join(userData, RUN_MARKER_FILE))).rejects.toMatchObject({ code: 'ENOENT' });
      resume();
      expect((await lstat(join(userData, RUN_MARKER_FILE))).isFile()).toBe(true);
    } finally {
      app.clearCloseMarker();
    }
    await expect(lstat(join(userData, RUN_MARKER_FILE))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  /* Each run is a fresh module, as each app start is. */
  async function run(): Promise<typeof import('./close-marker')> {
    vi.resetModules();
    const app = await import('./close-marker');
    app.startCloseMarker(userData, () => SCOPE_A);
    return app;
  }

  it('hides an undismissed card after a clean restart, and shows the next close its own', async () => {
    await writeFile(join(userData, RUN_MARKER_FILE), JSON.stringify({ pid: 2 ** 22 + 7, heartbeatAt: CLOSED_AT, scope: SCOPE_A }));
    const crashed = await run();
    expect(crashed.saveRestoreCard(SCOPE_A, card())).toBe(true);
    expect(crashed.readRestoreCard(SCOPE_A)).toEqual(card());
    crashed.clearCloseMarker();

    vi.setSystemTime(START.getTime() + 86_400_000);
    const clean = await run();
    expect(clean.previousUnexpectedClose()).toBeNull();
    expect(clean.readRestoreCard(SCOPE_A)).toBeNull();
    /* This run crashes: no clear(). Its marker names this test's own pid,
       which the next run reads as a run that is gone. */

    vi.setSystemTime(START.getTime() + 2 * 86_400_000);
    const next = await run();
    try {
      const closedAt = new Date(START.getTime() + 86_400_000).toISOString();
      expect(next.previousUnexpectedClose()).toEqual({ closedAt, scopeKnown: true, scope: SCOPE_A });
      expect(next.readRestoreCard(SCOPE_A)).toBeNull();
      expect(next.saveRestoreCard(SCOPE_A, card(closedAt))).toBe(true);
      expect(next.readRestoreCard(SCOPE_A)).toEqual(card(closedAt));
    } finally {
      next.clearCloseMarker();
      clean.clearCloseMarker();
    }
  });
});
