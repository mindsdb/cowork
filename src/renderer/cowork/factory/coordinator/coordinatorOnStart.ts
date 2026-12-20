/*
 * What brings the Cowork project's coordinator. Every Cowork project has a
 * coordinator, so a bring starts it when the project has none, or resumes a
 * Stopped one whose process ended, or one whose process failed, on its own
 * conversation. The user's go on it is the Start box's Start, whose tooltip
 * names it first and which brings it before Plan, the coordinator page's
 * start card, a Library page's send to it (bringCoordinatorForSend), whose
 * button says it starts the coordinator first, or entering Factory or picking a project
 * (useCoordinatorOnEntry), where a start runs only on a MindsHub pick. A
 * launch warning still waits for the user's Start anyway: a bring
 * acknowledges only the warnings the Start box showed, and any other leaves
 * its go held (heldStart) for the page's start card.
 *
 * A Stopped coordinator whose process still runs in this app, as right after
 * the user's Stop, which only wraps its turn up, is there to take the user's
 * words, so a bring leaves it alone. A coordinator that couldn't start never
 * holds Plan back.
 *
 * Then the coordinator prepares the new work item when it takes typed text
 * (coordinatorTakesLine): Start opens Plan's card with no go, and the
 * window types the prepare line into it. Otherwise Plan starts at once.
 */
import { useCallback, useEffect, useState } from 'react';
import {
  COORDINATOR_RUNNING, type CoordinatorLifecycle, type FactoryCoordinatorSession, type FactoryCoordinatorStartRequest, type FactoryStartPick,
  type SessionState,
} from '../../../../shared/factory-contract';
import { isHeldRefusal, type LaunchOptions, type LaunchResult } from '../../../../shared/factory-launch';
import type { LaunchCheck } from '../../../../shared/factory-launch-checks';
import { factoryLaunch } from '../../../platform/host';
import { readStartPrefill } from '../start/startRequest';
import type { StartCatalog } from '../start/StartPicks';
import { readComposerPick, shownComposerPick, UNTOUCHED_COMPOSER_PICK, type ComposerPick } from './composerPick';
import { readCoordinator, startCoordinator } from './coordinatorApi';
import { heldCoordinatorStart, holdCoordinatorStart, releaseCoordinatorStart } from './heldStart';

export type CoordinatorStep =
  | { readonly kind: 'start' }
  | { readonly kind: 'resume'; readonly session: FactoryCoordinatorSession };

/* The coordinator states Start resumes: a Stopped one, and one whose process
   failed, which the sidecar keeps as the project's coordinator until a resume
   or End agent. */
const RESUMED_STATES: ReadonlySet<FactoryCoordinatorSession['state']> = new Set(['stopped', 'failed']);

/* What Start does for the coordinator: start one when the project has none,
   resume a Stopped or failed one whose process isn't running here, else
   nothing. */
export function coordinatorStep(coordinator: FactoryCoordinatorSession | null, runningHere: boolean): CoordinatorStep | null {
  if (coordinator === null) return { kind: 'start' };
  if (RESUMED_STATES.has(coordinator.state) && !runningHere) return { kind: 'resume', session: coordinator };
  return null;
}

/* True when both steps name the same thing for the line to say: no step,
   a start, or a resume of the same launch. */
export function sameCoordinatorStep(a: CoordinatorStep | null, b: CoordinatorStep | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.kind === 'start' || b.kind === 'start') return a.kind === b.kind;
  return a.session.session_id === b.session.session_id && a.session.launch_seq === b.session.launch_seq;
}

/* The project's coordinator as Start reads it: what Start does for it, and
   the coordinator itself, or null when the project has none. */
export interface CoordinatorRead {
  readonly step: CoordinatorStep | null;
  readonly coordinator: FactoryCoordinatorSession | null;
  /* The coordinator's open Restart or Replace card, or null when none is
     open. Absent where no read answered, as for a failed read at a click. */
  readonly lifecycle?: CoordinatorLifecycle | null;
}

/* The key of a failed coordinator's launch: entering Factory or picking a
   project resumes each failed launch at most once per app run. */
export function failedLaunchKey(session: FactoryCoordinatorSession): string {
  return JSON.stringify([session.session_id, session.launch_seq]);
}

/* Why entering Factory or picking a project brings nothing with no click. */
export type NoClickSkip = 'read_failed' | 'replace_open' | 'left_stopped' | 'running' | 'failed_already_resumed';

/* What entering Factory or picking a project brings with no click: the
   read's step, as Start would bring it, or why it brings none. A read that
   failed brings nothing, rather than a start that may duplicate a coordinator
   the read missed. An open Replace card, at any stage, holds the coordinator for
   the user's answer there. A coordinator the user chose Leave it stopped for
   stays stopped. A coordinator that runs, here or as the sidecar has it,
   needs nothing. A failed coordinator whose launch this run already resumed
   once (`resumedFailures`, keyed by failedLaunchKey) waits for the page's own
   Resume. */
export function noClickStep(read: CoordinatorRead | null, resumedFailures: ReadonlySet<string>): CoordinatorStep | NoClickSkip {
  if (read === null) return 'read_failed';
  if (read.lifecycle?.kind === 'coordinator_replace') return 'replace_open';
  if (read.coordinator?.left_stopped) return 'left_stopped';
  const { step } = read;
  if (step === null) return 'running';
  if (step.kind === 'resume' && step.session.state === 'failed' && resumedFailures.has(failedLaunchKey(step.session))) {
    return 'failed_already_resumed';
  }
  return step;
}

/* The states of a coordinator that isn't running: Stopped, on its way there,
   failed or ended. Any other state takes the send queue's lines, which wait
   in the queue until its tab can take them. */
const NOT_RUNNING_STATES: ReadonlySet<SessionState> = new Set(['stopped', 'stopping', 'failed', 'done']);

/* The watch level at which a Codex tab takes no typed text: Cowork sees only
   its telemetry, so the send queue holds every line for it. */
const NO_TYPED_TEXT_WATCH = 'telemetry';

/* Whether the coordinator takes a typed line once Start's step ran: it runs,
   or the step starts or resumes it, and it isn't a Codex tab Cowork watches at
   `telemetry`. `watchLevel` is the coordinator's row's level in the Inbox
   snapshot, or null when the snapshot doesn't list it. A coordinator Start
   starts runs on Claude Code, on the picks its start card opens on. A Stopped coordinator
   whose process still runs takes no line, since Start leaves it alone. */
export function coordinatorTakesLine(read: CoordinatorRead, watchLevel: string | null): boolean {
  const { step, coordinator } = read;
  if (step?.kind === 'start') return true;
  if (coordinator === null) return false;
  if (coordinator.harness === 'codex_tab' && watchLevel === NO_TYPED_TEXT_WATCH) return false;
  return step !== null || !NOT_RUNNING_STATES.has(coordinator.state);
}

/* The coordinator for `projectId` as the sidecar and this app's tabs have it
   now. Throws when a read fails. */
export async function readCoordinatorOnStart(projectId: string, signal: AbortSignal): Promise<CoordinatorRead> {
  const { coordinator, lifecycle } = await readCoordinator(projectId, signal);
  const runningHere = coordinator !== null && RESUMED_STATES.has(coordinator.state)
    && (await factoryLaunch.agents()).some(agent => agent.sessionId === coordinator.session_id && agent.running);
  return { step: coordinatorStep(coordinator, runningHere), coordinator, lifecycle: lifecycle ?? null };
}

/* The start a project's bring sent whose answer never came. The next bring
   sends it again with its request_id, as the panel does, so a go the sidecar
   recorded before the answer was lost isn't recorded twice. A bring keeps it
   here before it waits on anything, so its request_id is the only one. */
const unanswered = new Map<string, Promise<FactoryCoordinatorStartRequest>>();

/* The start the project's last bring, or the page's own Start, sent and got
   no answer to, or undefined. The page's Start sends it again with its
   request_id when its pick is the card's. */
export function unansweredCoordinatorStart(projectId: string): Promise<FactoryCoordinatorStartRequest | undefined> {
  return (unanswered.get(projectId) ?? Promise.resolve(undefined)).catch(() => undefined);
}

/* Keeps the page's own start before it is sent, so a bring after a lost
   answer sends it again rather than a second start. */
export function keepUnansweredCoordinatorStart(projectId: string, request: FactoryCoordinatorStartRequest): void {
  unanswered.set(projectId, Promise.resolve(request));
}

/* Drops the project's unanswered start: its answer came, or the user changed
   the card's pick, which a new start sends. */
export function dropUnansweredCoordinatorStart(projectId: string): void {
  unanswered.delete(projectId);
}

/* What a bring ended in: the coordinator runs or is on its way (`running`),
   a held refusal kept its go (`held`), the bring launched nothing, as when
   its caller left the project (`dropped`), or it failed. */
type BringOutcome = 'running' | 'held' | 'dropped' | 'failed';

/* The bring that runs for each project: the Start box's, the coordinator
   page's own start, or one with no click, from its read on. Another bring
   for the project waits for it rather than sending a second start. */
const bringing = new Map<string, Promise<BringOutcome>>();
const bringChanges = new EventTarget();

function bringChanged(): void {
  bringChanges.dispatchEvent(new Event('change'));
}

/* Runs `run` as the project's one bring. A caller that comes while another
   bring for the project runs waits for that one, then runs `run` only when
   `again` says so of its outcome; else it answers `joined` of it and sends
   nothing. */
async function oneBring<T>(projectId: string, run: () => Promise<T>, outcomeOf: (value: T) => BringOutcome,
  again: (outcome: BringOutcome) => boolean, joined: (outcome: BringOutcome) => T): Promise<T> {
  for (let running = bringing.get(projectId); running; running = bringing.get(projectId)) {
    const outcome = await running;
    if (!again(outcome)) return joined(outcome);
  }
  let settle!: (outcome: BringOutcome) => void;
  bringing.set(projectId, new Promise(resolve => { settle = resolve; }));
  bringChanged();
  let outcome: BringOutcome = 'failed';
  try {
    const value = await run();
    outcome = outcomeOf(value);
    return value;
  } finally {
    bringing.delete(projectId);
    settle(outcome);
    bringChanged();
  }
}

/* True while a bring for `projectId` runs, so the page's start card sends no
   start of its own meanwhile. */
export function coordinatorBringing(projectId: string): boolean {
  return bringing.has(projectId);
}

/* Calls `listener` each time a bring begins or ends; returns its removal. */
export function onCoordinatorBringing(listener: () => void): () => void {
  bringChanges.addEventListener('change', listener);
  return () => bringChanges.removeEventListener('change', listener);
}

/* How long a start waits for the picks its start card opens on. */
const OPENING_WAIT_MS = 5_000;

/* The pick an untouched start card opens on for Claude Code, which Start's
   coordinator takes: the sidecar's opening for the project, as the card
   shows it (shownComposerPick). A read that fails or takes too long leaves
   the harness's own default, so it never holds the start back. `kept` is
   what the card keeps of the user's own picks (composerPick). */
async function startCardPick(projectId: string, catalog: StartCatalog, kept: ComposerPick = UNTOUCHED_COMPOSER_PICK): Promise<FactoryStartPick> {
  try {
    const opening = await readStartPrefill(projectId, null, AbortSignal.timeout(OPENING_WAIT_MS), 'claude_code');
    return shownComposerPick(kept, opening, catalog, null);
  } catch {
    return kept.pick;
  }
}

/* A new start for the project, on `pick`, or else on the picks its start
   card opens on. */
async function newStart(projectId: string, catalog: StartCatalog, pick?: FactoryStartPick): Promise<FactoryCoordinatorStartRequest> {
  const request_id = crypto.randomUUID();
  return { request_id, project_id: projectId, pick: pick ?? await startCardPick(projectId, catalog), memory_level: null };
}

/* `running` when the launch leaves the coordinator running or on its way: a
   tab row the sidecar hasn't confirmed yet, or another start's coordinator
   that the go check found open. A held refusal keeps the go, with the pick it
   recorded, for the panel. */
function launched(projectId: string, askId: string, pick: FactoryStartPick, result: LaunchResult): BringOutcome {
  if (!result.ok && isHeldRefusal(result.refusal)) holdCoordinatorStart(projectId, { askId, pick });
  else releaseCoordinatorStart(projectId, askId);
  return launchOutcome(result);
}

function launchOutcome(result: LaunchResult): BringOutcome {
  if (result.ok || result.refusal.code === 'row_pending'
    || (result.refusal.code === 'go_refused' && result.refusal.go === COORDINATOR_RUNNING)) return 'running';
  return isHeldRefusal(result.refusal) ? 'held' : 'failed';
}

/* One bring, which sends nothing once `signal` aborts before its launch, its
   start or its resume. A start whose go the sidecar recorded after `signal`
   aborted launches nothing: its go waits held for the project's page. A new
   start goes on `freshPick` when given. */
async function bringOnce(projectId: string, step: CoordinatorStep, seenWarnings: readonly LaunchCheck[], catalog: StartCatalog,
  signal: AbortSignal | undefined, freshPick?: FactoryStartPick): Promise<BringOutcome> {
  const options: LaunchOptions = {
    ...(seenWarnings.length > 0 && { acknowledgedWarnings: seenWarnings }),
    checkContext: { projectId, flowAgent: 'coordinator' },
  };
  try {
    if (step.kind === 'resume') {
      if (signal?.aborted) return 'dropped';
      const { session } = step;
      const result = await factoryLaunch.resumeStopped?.(session.session_id, {
        launchSeq: session.launch_seq, harness: session.harness,
        ...(session.launch_mode === 'mindshub' && { hostedProjectId: projectId }),
      });
      return result !== undefined && (result.ok || result.reason === 'running') ? 'running' : 'failed';
    }
    const held = heldCoordinatorStart(projectId);
    if (held) {
      if (signal?.aborted) return 'dropped';
      return launched(projectId, held.askId, held.pick, await factoryLaunch.launch(held.askId, undefined, options));
    }
    const kept = unanswered.get(projectId) ?? newStart(projectId, catalog, freshPick);
    unanswered.set(projectId, kept);
    const request = await kept;
    if (signal?.aborted) return 'dropped';
    const started = await startCoordinator(request);
    unanswered.delete(projectId);
    if (started.kind === 'running') return 'running';
    const askId = started.receipt.proposal_ask_id;
    if (signal?.aborted) {
      holdCoordinatorStart(projectId, { askId, pick: request.pick });
      return 'dropped';
    }
    return launched(projectId, askId, request.pick, await factoryLaunch.launch(askId, undefined, options));
  } catch {
    return 'failed';
  }
}

/* Starts or resumes the coordinator. True when it runs after this, as when
   another start beat this one to it. The start takes the picks the start
   card opens on, which `catalog`'s menus offer, and runs the checks the
   panel's start card runs. `seenWarnings` are the
   warnings the Start box showed for a Claude Code start, whose Start is the
   user's go on them, as on the panel's. Any other warning refuses the start
   and leaves its go held: the panel's Start, or the next Start here,
   launches that go again rather than recording another.

   A bring for a project whose bring runs waits for that one. It brings
   again on its own only when the one it joined launched nothing, or held a
   go on a warning this bring's Start acknowledged. An aborted `signal`, as
   when the user picked another project, drops the bring before it sends
   anything. */
export async function bringCoordinator(projectId: string, step: CoordinatorStep, seenWarnings: readonly LaunchCheck[] = [],
  catalog: StartCatalog = {}, signal?: AbortSignal): Promise<boolean> {
  const outcome = await oneBring(projectId, () => bringOnce(projectId, step, seenWarnings, catalog, signal), done => done,
    joined => joined === 'dropped' || (joined === 'held' && seenWarnings.length > 0), joined => joined);
  return outcome === 'running';
}

/* How long a send waits for the sidecar to list a coordinator its click
   started, and how often it reads again meanwhile. */
const LISTED_WAIT_MS = 15_000;
const LISTED_READ_MS = 500;

/* True while the coordinator's Replace card is past its offer: the
   coordinator writes its note and stops, or the user reviews that note. The
   coordinator's page and a Library page then send it nothing, and a send
   from a Library page starts or resumes nothing. */
export function replaceHoldsSends(lifecycle: CoordinatorLifecycle | null | undefined): boolean {
  return lifecycle?.kind === 'coordinator_replace' && lifecycle.stage !== 'offer';
}

/* What a send's bring came to (bringCoordinatorForSend): the coordinator
   runs or is on its way (`ready`), a Replace card past its offer holds the
   send (`replacing`), the start went but the sidecar didn't list the new
   coordinator in LISTED_WAIT_MS (`starting`), or the read, the start or the
   resume didn't go (`failed`). */
export type SendBring = 'ready' | 'replacing' | 'starting' | 'failed';

/* Brings the project's coordinator for a send to it, as a Library page's
   Send, a thread's Reply or a Sent row's Send to the coordinator does while
   the coordinator isn't running. The click is the user's go on the start or
   resume, whichever the read finds now. `ready` once the coordinator runs
   or is on its way: desktop main's send queue then holds the send until the
   coordinator's tab takes input, so the notes arrive with no second send.
   A start answers `ready` once the sidecar lists the new coordinator. A
   resume answers `ready` at once: the sidecar still lists the coordinator
   as stopped, so the send waits in its queue as `stopped` until the resumed
   tab takes input. */
export async function bringCoordinatorForSend(projectId: string, catalog: StartCatalog, signal: AbortSignal): Promise<SendBring> {
  const read = await readCoordinatorOnStart(projectId, signal).catch(() => null);
  if (read === null || signal.aborted) return 'failed';
  if (replaceHoldsSends(read.lifecycle)) return 'replacing';
  if (read.step === null) return 'ready';
  if (!await bringCoordinator(projectId, read.step, [], catalog, signal)) return 'failed';
  if (read.step.kind === 'resume') return 'ready';
  /* A start can answer before the sidecar records its launch, and a send
     before then finds no coordinator. */
  const until = Date.now() + LISTED_WAIT_MS;
  while (!signal.aborted) {
    const listed = await readCoordinator(projectId, signal).then(({ coordinator }) => coordinator !== null, () => false);
    if (listed) return 'ready';
    if (Date.now() >= until) return 'starting';
    await new Promise(resolve => setTimeout(resolve, LISTED_READ_MS));
  }
  return 'failed';
}

/* The coordinator page's own start, run as the project's one bring: while
   another bring for the project runs, it waits for it, and starts only when
   that one left the coordinator not running; else it answers null, as for a
   coordinator the sidecar found running. */
export function startAsCoordinatorBring(projectId: string, start: () => Promise<LaunchResult | null>): Promise<LaunchResult | null> {
  return oneBring(projectId, start, result => result === null ? 'running' : launchOutcome(result), joined => joined !== 'running', () => null);
}

/* What a bring with no click did: the step it brought, or why it brought
   none. `own_sign_in` is a start whose pick runs on the user's own sign-in,
   which waits for the user's click on the page's start card; `joined` waited
   for another bring of the project; `dropped` sent nothing since the user
   left the project; `held` sent a start whose go the sidecar recorded after
   the user left, so the go waits held for the project's page. */
export type NoClickBring = CoordinatorStep['kind'] | NoClickSkip | 'own_sign_in' | 'joined' | 'dropped' | 'held';

interface NoClickResult {
  readonly did: NoClickBring;
  /* What the bring ended in, for a bring that waited for this one. */
  readonly outcome: BringOutcome;
}

/* The failed launches this app run resumed with no click. */
const resumedFailures = new Set<string>();

const DROPPED: NoClickResult = { did: 'dropped', outcome: 'dropped' };

async function bringOnceWithNoClick(projectId: string, storeKey: string, catalog: StartCatalog,
  signal: AbortSignal): Promise<NoClickResult> {
  const read = await readCoordinatorOnStart(projectId, signal).catch(() => null);
  if (signal.aborted) return DROPPED;
  const step = noClickStep(read, resumedFailures);
  if (typeof step === 'string') return { did: step, outcome: step === 'running' ? 'running' : 'dropped' };
  let freshPick: FactoryStartPick | undefined;
  if (step.kind === 'start') {
    /* The pick this start would launch: a held go's, an unanswered start's,
       or the one the page's start card shows. */
    const held = heldCoordinatorStart(projectId);
    const waiting = held ? undefined : await unanswered.get(projectId);
    if (!held && !waiting) freshPick = await startCardPick(projectId, catalog, readComposerPick(storeKey, projectId));
    if (signal.aborted) return DROPPED;
    if ((held?.pick ?? waiting?.pick ?? freshPick)?.launch_mode !== 'mindshub') return { did: 'own_sign_in', outcome: 'dropped' };
  }
  const heldBefore = heldCoordinatorStart(projectId)?.askId;
  const outcome = await bringOnce(projectId, step, [], catalog, signal, freshPick);
  if (outcome === 'dropped') {
    const heldAfter = heldCoordinatorStart(projectId)?.askId;
    return heldAfter !== undefined && heldAfter !== heldBefore ? { did: 'held', outcome } : DROPPED;
  }
  if (step.kind === 'resume' && step.session.state === 'failed') resumedFailures.add(failedLaunchKey(step.session));
  return { did: step.kind, outcome };
}

/* Entering Factory's or a pick's bring, with no click. It claims the project
   as bringing before its read, so a start of the page's own, or of the Start
   box, waits for it, and it waits for one of theirs rather than bringing
   beside it. It brings what noClickStep answers. A start runs only on a
   MindsHub pick: on the user's own sign-in it waits for the user's click on
   the page's start card. A resume runs on either. A launch acknowledges no
   warning, so a warning holds its go for the page's Start anyway. */
export async function bringCoordinatorWithNoClick(projectId: string, storeKey: string, catalog: StartCatalog,
  signal: AbortSignal): Promise<NoClickBring> {
  const done = await oneBring<NoClickResult>(projectId, () => bringOnceWithNoClick(projectId, storeKey, catalog, signal),
    result => result.outcome, joined => joined === 'dropped', joined => ({ did: 'joined', outcome: joined }));
  return done.did;
}

export interface CoordinatorOnStart {
  /* What the last read found, or null before it answers, in a shell that
     runs no Claude Code tab, and with no project. A read that fails reads as
     no step and no coordinator. */
  readonly read: CoordinatorRead | null;
  /* Reads the coordinator again, as after a Start. */
  readonly reload: () => void;
  /* Reads the coordinator again as a click goes. The click is the user's go
     only on the step the tooltip shows, so when the step changed since, the
     tooltip shows the new one and the answer is null. A read that fails
     answers the tooltip's step with no coordinator, so the click brings what
     the tooltip named, and the coordinator prepares the work item only when
     that step starts one (coordinatorTakesLine): a resume, or no step,
     prepares nothing. With no project, or in a shell that runs no Claude Code
     tab, it answers no step at once, so such a Start waits on no read. */
  readonly confirm: (shown: CoordinatorStep | null, signal: AbortSignal) => Promise<CoordinatorRead | null>;
}

const NO_COORDINATOR: CoordinatorRead = { step: null, coordinator: null };

interface OnStartRead extends CoordinatorRead {
  readonly key: string;
}

/* The coordinator for `projectId`, read when the Start box opens on a
   project, again on `reload`, when the window takes focus, and when one of
   this app's agent tabs opens or relaunches, as the panel's start does. A
   tab's exit reaches the window before its receipt reaches the sidecar, so an
   exit reads again at the next focus or click (`confirm`), or when the
   caller's `restRevision` changes: a value from the sidecar's own snapshot,
   which moves only once the sidecar recorded the exit. Only a shell
   that runs Claude Code tabs starts one, since the coordinator starts on
   Claude Code. A failed read reads as no coordinator:
   Start then starts Start work at once. */
export function useCoordinatorOnStart(projectId: string | null, restRevision?: string | null): CoordinatorOnStart {
  const [attempt, setAttempt] = useState(0);
  /* A read again that keeps the last answer until its own comes, as on focus. */
  const [refresh, setRefresh] = useState(0);
  const key = JSON.stringify([projectId, attempt]);
  const [read, setRead] = useState<OnStartRead | null>(null);
  const hosted = factoryLaunch.supportsHostedClaude();

  useEffect(() => {
    if (projectId === null || !hosted) return;
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      const answer = await readCoordinatorOnStart(projectId, signal).catch(() => NO_COORDINATOR);
      if (!signal.aborted) setRead({ key, ...answer });
    })();
    return () => controller.abort();
  }, [projectId, hosted, key, refresh, restRevision]);

  const reload = useCallback(() => setAttempt(value => value + 1), []);
  const confirm = useCallback(async (shown: CoordinatorStep | null, signal: AbortSignal): Promise<CoordinatorRead | null> => {
    if (projectId === null || !hosted) return NO_COORDINATOR;
    let answer: CoordinatorRead;
    try {
      answer = await readCoordinatorOnStart(projectId, signal);
    } catch {
      return { step: shown, coordinator: null };
    }
    if (sameCoordinatorStep(answer.step, shown)) return answer;
    if (!signal.aborted) setRead({ key, ...answer });
    return null;
  }, [projectId, hosted, key]);
  useEffect(() => {
    const focused = () => setRefresh(value => value + 1);
    const stops = [
      factoryLaunch.onOpened(() => focused()),
      factoryLaunch.onRelaunched?.(() => focused()) ?? (() => {}),
    ];
    window.addEventListener('focus', focused);
    return () => {
      for (const stop of stops) stop();
      window.removeEventListener('focus', focused);
    };
  }, []);
  return { read: projectId !== null && hosted && read?.key === key ? read : null, reload, confirm };
}
