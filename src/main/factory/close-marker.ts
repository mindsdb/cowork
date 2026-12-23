/*
 * Whether the last run of Cowork closed unexpectedly, and the restore card
 * each Factory store shows after one.
 *
 * Each run writes `<userData>/factory-run-marker.json`,
 * `{ pid, heartbeatAt, scope }`, at its start and every HEARTBEAT_MS, and a
 * clean quit removes it. `scope` names the Factory store open at the
 * heartbeat, so the restore card lands on that store alone. A shell
 * install removes it before the installer quits the app, and puts it back
 * when the install does not go ahead. A start
 * that finds a marker left by a run that is gone reads that run as closed
 * unexpectedly at its last heartbeat. The run is gone when its pid is not
 * alive, is this run's own pid, or its heartbeat is older than
 * STALE_MARKER_MS, which a live run never lets happen, so a pid another
 * process took after a restart doesn't hide the close. A marker whose content
 * can't be parsed, as a power loss can leave one, or that can't be read at
 * all, reads as closed at the file's modification time, or at this start when
 * even that can't be read, with no store: a marker is there, so the last run
 * did not quit cleanly, and this run's first heartbeat replaces it.
 *
 * The cards live in `<userData>/factory-restore-cards.json`, keyed by the
 * Factory store's scope string. A card shows only in the run that starts
 * after its close, so a clean start hides a card the user never dismissed. A
 * dismissed card stays dismissed when the same close's card is saved again,
 * and a card for a later close replaces it.
 *
 * Every write goes to a new 0600 file beside the target and is renamed over
 * it, and every read and write is synchronous, so no heartbeat can land after
 * the clean quit's removal.
 */

import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FLOW_AGENTS, isOneOf, SESSION_ID_PATTERN } from '../../shared/factory-contract';
import type { RestoreCard, RestoreCardAgent, RestoreCardBack } from '../../shared/factory-launch';
import { diagnostic } from '../../shared/diagnostics';
import { isAlive } from '../server-os';

export const RUN_MARKER_FILE = 'factory-run-marker.json';
export const RESTORE_CARDS_FILE = 'factory-restore-cards.json';
export const HEARTBEAT_MS = 15_000;
export const STALE_MARKER_MS = 3 * HEARTBEAT_MS;

const LOGGER = 'main.factory.close-marker';
const RESTORE_CARD_BACKS = ['back', 'back_idle', 'not_back'] as const satisfies readonly RestoreCardBack[];
/* More agents than any store runs at once; a longer list is not a card this module wrote. */
const RESTORE_CARD_AGENTS_MAX = 256;

/* The marker's JSON body. heartbeatAt is ISO 8601 in UTC. scope is the
   Factory store open at that heartbeat, as factoryScopeKey() in
   launch-wiring.ts names it, or null when none was. */
export interface RunMarker {
  readonly pid: number;
  readonly heartbeatAt: string;
  readonly scope: string | null;
}

/* The last run's unexpected close. closedAt is ISO 8601: the closed run's
   last heartbeat. A marker this module could read also names the store the
   run had open then; one whose content couldn't be read, as a power loss can
   leave, names none. */
export type UnexpectedClose =
  | { readonly closedAt: string; readonly scopeKnown: true; readonly scope: string | null }
  | { readonly closedAt: string; readonly scopeKnown: false };

export interface CloseMarkerDeps {
  readonly userDataDir: string;
  /* This run's pid. */
  readonly pid: number;
  readonly now: () => Date;
  readonly isAlive: (pid: number) => boolean;
  /* The Factory store open now, which each heartbeat records. */
  readonly scope: () => string | null;
}

export interface CloseMarker {
  /* The last run's unexpected close, read once at the start. */
  readonly previousUnexpectedClose: UnexpectedClose | null;
  /* A clean quit: stops the heartbeat and removes the marker for the rest
     of the run. */
  clear(): void;
  /* A shell install about to quit the app: stops the heartbeat and removes
     the marker, and answers the call that writes it again and restarts the
     heartbeat when the install does not go ahead. After a clear() that call
     does nothing. */
  suspend(): () => void;
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isIsoTime(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

/* Writes `text` to a new 0600 file beside `file` and renames it over `file`. */
function replaceFile(file: string, text: string): void {
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, text, { mode: 0o600, flag: 'wx' });
    renameSync(temp, file);
  } catch (error) {
    try { unlinkSync(temp); } catch { /* The create may have failed. */ }
    throw error;
  }
}

function parseRunMarker(value: unknown): RunMarker | null {
  if (!isRecord(value)) return null;
  const { pid, heartbeatAt, scope } = value;
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0 || !isIsoTime(heartbeatAt)) return null;
  if (scope !== null && typeof scope !== 'string') return null;
  return { pid, heartbeatAt, scope };
}

/* A marker whose content can't be used closed at its modification time, or
   at this start when even that can't be read, with no store. */
function closedAtModification(file: string, deps: CloseMarkerDeps): UnexpectedClose {
  try {
    return { closedAt: statSync(file).mtime.toISOString(), scopeKnown: false };
  } catch (error) {
    diagnostic(LOGGER, 'WARNING', 'factory_run_marker_unreadable', error);
    return { closedAt: deps.now().toISOString(), scopeKnown: false };
  }
}

/* The close the marker left behind records, or null when there is no marker
   or its run still seems to be alive. */
function readPreviousClose(file: string, deps: CloseMarkerDeps): UnexpectedClose | null {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return null;
    /* A marker is there, so the last run did not quit cleanly. */
    diagnostic(LOGGER, 'WARNING', 'factory_run_marker_unreadable', error);
    return closedAtModification(file, deps);
  }
  let marker: RunMarker | null = null;
  try {
    marker = parseRunMarker(JSON.parse(text));
  } catch {
    /* Content that isn't JSON reads as a marker with no content. */
  }
  if (!marker) return closedAtModification(file, deps);
  const age = deps.now().getTime() - Date.parse(marker.heartbeatAt);
  const gone = marker.pid === deps.pid || !deps.isAlive(marker.pid) || age > STALE_MARKER_MS;
  return gone ? { closedAt: marker.heartbeatAt, scopeKnown: true, scope: marker.scope } : null;
}

/* Reads the last run's marker, then writes this run's and keeps its
   heartbeat until clear(). */
export function createCloseMarker(deps: CloseMarkerDeps): CloseMarker {
  const file = join(deps.userDataDir, RUN_MARKER_FILE);
  const previousUnexpectedClose = readPreviousClose(file, deps);
  let failing = false;

  function heartbeat(): void {
    try {
      const marker: RunMarker = { pid: deps.pid, heartbeatAt: deps.now().toISOString(), scope: deps.scope() };
      mkdirSync(deps.userDataDir, { recursive: true, mode: 0o700 });
      replaceFile(file, JSON.stringify(marker));
      failing = false;
    } catch (error) {
      /* One line per run of failures; the next heartbeat tries again. */
      if (!failing) diagnostic(LOGGER, 'WARNING', 'factory_run_marker_write_failed', error);
      failing = true;
    }
  }

  let timer: ReturnType<typeof setInterval> | null = null;
  let cleared = false;

  function start(): void {
    heartbeat();
    timer = setInterval(heartbeat, HEARTBEAT_MS);
    timer.unref?.();
  }

  function stop(): void {
    if (timer) clearInterval(timer);
    timer = null;
    try {
      unlinkSync(file);
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') diagnostic(LOGGER, 'WARNING', 'factory_run_marker_clear_failed', error);
    }
  }

  start();

  return {
    previousUnexpectedClose,
    clear() {
      cleared = true;
      stop();
    },
    suspend() {
      stop();
      return () => {
        if (!cleared && timer === null) start();
      };
    },
  };
}

function parseRestoreCardAgent(value: unknown): RestoreCardAgent | null {
  if (!isRecord(value)) return null;
  const { sessionId, name, flowAgent, workItemTitle, projectLabel, back, previousLaunchSeq } = value;
  if (typeof sessionId !== 'string' || !SESSION_ID_PATTERN.test(sessionId) || typeof name !== 'string') return null;
  if (!isOneOf(FLOW_AGENTS, flowAgent) || !isOneOf(RESTORE_CARD_BACKS, back)) return null;
  if ((workItemTitle !== null && typeof workItemTitle !== 'string') || (projectLabel !== null && typeof projectLabel !== 'string')) return null;
  if (value.interrupted !== undefined && typeof value.interrupted !== 'boolean') return null;
  if (previousLaunchSeq !== undefined && (typeof previousLaunchSeq !== 'number' || !Number.isSafeInteger(previousLaunchSeq) || previousLaunchSeq < 1)) return null;
  return { sessionId, name, flowAgent, workItemTitle, projectLabel, back,
    ...(previousLaunchSeq !== undefined && { previousLaunchSeq }), ...(value.interrupted === true && { interrupted: true }) };
}

/* A stored card, only when every field has its type, since the window draws it. */
export function parseRestoreCard(value: unknown): RestoreCard | null {
  if (!isRecord(value)) return null;
  const { closedAt, agentCount, agents } = value;
  if (!isIsoTime(closedAt) || typeof agentCount !== 'number' || !Number.isSafeInteger(agentCount) || agentCount < 0) return null;
  if (!Array.isArray(agents) || agents.length > RESTORE_CARD_AGENTS_MAX) return null;
  const parsed: RestoreCardAgent[] = [];
  for (const agent of agents) {
    const card = parseRestoreCardAgent(agent);
    if (!card) return null;
    parsed.push(card);
  }
  return { closedAt, agentCount, agents: parsed };
}

interface StoredCard {
  readonly card: RestoreCard;
  readonly dismissed: boolean;
}

export interface RestoreCardStore {
  /* Saves the scope's card. A card for the close the user already dismissed
     stays dismissed. False when nothing was saved. */
  save(scope: string, card: RestoreCard): boolean;
  /* The scope's card for this run's close while the user hasn't dismissed it. */
  read(scope: string): RestoreCard | null;
  /* False when the dismissal could not be saved. */
  dismiss(scope: string): boolean;
}

/* `closedAt` is this run's unexpected close (previousUnexpectedClose), or
   null after a clean quit. */
export function restoreCardStore(userDataDir: string, closedAt: string | null): RestoreCardStore {
  const file = join(userDataDir, RESTORE_CARDS_FILE);

  /* Every stored card. A missing file holds none, and content that isn't a
     card list is logged and read as none, since nothing can read it. Any
     other read failure throws, so a save never replaces cards it couldn't
     read. */
  function load(): Map<string, StoredCard> {
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return new Map();
      throw error;
    }
    const cards = new Map<string, StoredCard>();
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (error) {
      diagnostic(LOGGER, 'WARNING', 'factory_restore_cards_unreadable', error);
      return cards;
    }
    if (!isRecord(raw)) return cards;
    for (const [scope, entry] of Object.entries(raw)) {
      const card = isRecord(entry) ? parseRestoreCard(entry.card) : null;
      if (card && isRecord(entry) && typeof entry.dismissed === 'boolean') cards.set(scope, { card, dismissed: entry.dismissed });
    }
    return cards;
  }

  function store(cards: Map<string, StoredCard>): void {
    mkdirSync(userDataDir, { recursive: true, mode: 0o700 });
    replaceFile(file, JSON.stringify(Object.fromEntries(cards)));
  }

  function change(event: string, edit: (cards: Map<string, StoredCard>) => void): boolean {
    try {
      const cards = load();
      edit(cards);
      store(cards);
      return true;
    } catch (error) {
      diagnostic(LOGGER, 'WARNING', event, error);
      return false;
    }
  }

  return {
    save(scope, card) {
      return change('factory_restore_card_save_failed', (cards) => {
        const stored = cards.get(scope);
        cards.set(scope, { card, dismissed: stored?.dismissed === true && stored.card.closedAt === card.closedAt });
      });
    },
    read(scope) {
      try {
        const stored = load().get(scope);
        /* A card from an earlier close, which a clean start followed, reads as none. */
        return stored && !stored.dismissed && stored.card.closedAt === closedAt ? stored.card : null;
      } catch (error) {
        diagnostic(LOGGER, 'WARNING', 'factory_restore_cards_unreadable', error);
        return null;
      }
    },
    dismiss(scope) {
      return change('factory_restore_card_dismiss_failed', (cards) => {
        const stored = cards.get(scope);
        if (stored) cards.set(scope, { ...stored, dismissed: true });
      });
    },
  };
}

/* This run's marker and card store, which app.ts starts once ready. */
let running: { readonly marker: CloseMarker; readonly cards: RestoreCardStore } | null = null;

/* Reads the last run's marker and starts this run's, whose heartbeats
   record the store `scope` names. Later calls do nothing. */
export function startCloseMarker(userDataDir: string, scope: () => string | null): void {
  if (running) return;
  const marker = createCloseMarker({ userDataDir, pid: process.pid, now: () => new Date(), isAlive, scope });
  running = { marker, cards: restoreCardStore(userDataDir, marker.previousUnexpectedClose?.closedAt ?? null) };
}

export function previousUnexpectedClose(): UnexpectedClose | null {
  return running?.marker.previousUnexpectedClose ?? null;
}

export function clearCloseMarker(): void {
  running?.marker.clear();
}

/* A shell install's hand-off to the installer: removes the marker, and
   answers the call that puts it back when the install does not go ahead, so
   a later crash of the run still reads as one. */
export function suspendCloseMarker(): () => void {
  return running?.marker.suspend() ?? (() => undefined);
}

export function saveRestoreCard(scope: string, card: RestoreCard): boolean {
  return running?.cards.save(scope, card) ?? false;
}

export function readRestoreCard(scope: string): RestoreCard | null {
  return running?.cards.read(scope) ?? null;
}

export function dismissRestoreCard(scope: string): boolean {
  return running?.cards.dismiss(scope) ?? false;
}
