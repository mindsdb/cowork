/*
 * The coordinator's chat, the Chat pill of its page (CoordinatorPage): the
 * messages area with a line for each agent the user started from its
 * proposals, its replies and its own asks, what its session shows as an
 * agent's Chat does (the prompts it got, its tool steps and its answers), its
 * rule and change cards, which stay after it ends, its Restart or Replace
 * card last, and Cowork's own composer with the coordinator's picks, on
 * Claude Code or the user's own Codex. The messages and the composer share
 * one centered column. The canvas boards R6-A, C-Change, D-CoordCards and
 * ST-Panels draw it.
 *
 * The chat opens at its end. An open for a request, as from the Inbox or a
 * notification, shows the end again in a chat the page kept, where the
 * Restart or Replace card waits; nothing else moves a chat the user reads.
 *
 * While the Cowork project has no coordinator, the start card sits on the
 * composer and says how the coordinator starts, and the composer starts one:
 * Start the coordinator stands in Send's place, with the picks beside it, and
 * text in the box goes to the new coordinator as its first message. While a
 * bring runs for the project, as on entering Factory or picking the project
 * (useCoordinatorOnEntry), Start shows its starting state and the box sends
 * nothing, and a start clicked just before waits for that bring, so the card
 * never sends a second start beside it.
 *
 * Send types the text into the coordinator's own tab through desktop main's
 * send queue, which types it at once or queues it until the coordinator can
 * take it. The panel lists what waits, and text that comes back from the
 * queue, as by Remove, a restart or the coordinator's end, goes back into
 * its box with a line that says why. Once typed, each message shows what
 * became of it until it is answered or resolved (SendRecordList): Working
 * while the coordinator's turn reads it, and Needs attention or Finished
 * without answering, with Retry or Ask again and Resolve. Its answer, a
 * message to the user, shows as a reply.
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { CirclePlay } from 'lucide-react';
import type {
  FactoryCoordinatorReply, FactoryCoordinatorStart, FactoryStartPick, HostedHarness, MemoryLevel, StartHarness,
} from '../../../../shared/factory-contract';
import { settingsStopStart } from '../../../../shared/factory-permission';
import { COORDINATOR_LIFECYCLE_KINDS, isOneOf, type CoordinatorStartedFrom } from '../../../../shared/factory-contract';
import { isHeldRefusal, type CodexCheckout, type FactoryAgentInfo, type LaunchResult, type SetupAction } from '../../../../shared/factory-launch';
import type { ReturnedText, SendTypeOutcome } from '../../../../shared/factory-send-queue';
import { factoryLaunch } from '../../../platform/host';
import { currentLocale, useTranslation } from '../../../lib/i18n';
import { ChatScroller } from '../../components/chat/ChatScroller';
import { TurnActions } from '../../components/chat/TurnActions';
import { useStickToBottom } from '../../components/chat/useStickToBottom';
import Composer from '../../components/Composer';
import { getDraft } from '../../lib/draftStore';
import Alert from '../../components/ui/Alert';
import Button from '../../components/ui/Button';
import { openFactoryAgentTerminal } from '../agent/agentPage';
import { chatModel, type ChatItem } from '../agent/chatModel';
import { ChatEntry } from '../agent/HostedAgentChat';
import { useSessionEvents, type StorePosition } from '../agent/useSessionEvents';
import { changeTitles } from '../asks/changeCard';
import { CoordinatorChangeCard } from '../asks/CoordinatorChangeCard';
import { FactoryAskCards } from '../asks/FactoryAskCards';
import { RuleCard } from '../asks/RuleCard';
import { askProjectionKey, isPageQuestion } from '../asks/types';
import type { OpenLibraryTab } from '../library/LibraryPage';
import { writerSession } from '../library/trayModel';
import { useFactoryAsks, useFollowPart, type WindowAsks } from '../asks/useFactoryAsks';
import { CHAT_AGENT_ATTRIBUTE, CHAT_SESSION_ATTRIBUTE } from '../capture/captureSelection';
import { useEventsWhileShown } from '../workspace/workspaceViewContext';
import { dateTitle, dayLabel } from '../inbox/inboxLabels';
import { buildEntries, INACTIVE_SESSION_STATES, type AgentPick, type InboxAgent, type InboxSnapshot } from '../inbox/inboxModel';
import { useNow } from '../inbox/useNow';
import { draftHolds, FAILURE_LINES, REFUSAL_LINES, sendFootText, type SendFootLine } from '../queue/queueModel';
import { SendQueueList } from '../queue/SendQueueList';
import { SendRecordList } from '../queue/SendRecordList';
import { returnedTo, useSendQueueStore } from '../queue/sendQueueStore';
import { showsStartRepositories } from '../start/HandoffRepositories';
import { HostedStartNotes, useHostedStart, type HostedStart } from '../start/HostedStartComposer';
import './coordinator-panel.css';
import { launchHarness, menuPick, samePick, validPick } from '../start/firstStart';
import { PermissionLine, permissionTarget, usePermissionView, type PermissionView } from '../start/PermissionLine';
import type { ShownChecks } from '../start/useHostedPreflight';
import { StartPicks, useCodexModels, type StartCatalog } from '../start/StartPicks';
import { useStartPrefill } from '../start/useStartPrefill';
import type { WorkspaceRoute } from '../workspace/workspaceModel';
import { CoordinatorLifecycleCard, restartCoordinator } from './CoordinatorLifecycleCard';
import { changedComposerPick, readComposerPick, shownComposerPick, storeComposerPick } from './composerPick';
import { startCoordinator } from './coordinatorApi';
import { heldCoordinatorStart, holdCoordinatorStart, onHeldCoordinatorStart, releaseCoordinatorStart, type HeldCoordinatorStart } from './heldStart';
import {
  coordinatorBringing, dropUnansweredCoordinatorStart, keepUnansweredCoordinatorStart, onCoordinatorBringing,
  replaceHoldsSends, startAsCoordinatorBring, unansweredCoordinatorStart,
} from './coordinatorOnStart';
import { useCoordinator, type CoordinatorView } from './useCoordinator';
import { SignInLine } from '../account/FactorySignIn';

export interface CoordinatorPanelProps extends StartCatalog {
  /* The Factory store the window shows, as the Inbox's storeKey. */
  storeKey: string;
  /* The active Cowork project, whose coordinator the panel talks to. */
  projectId: string;
  projectName: string;
  /* Whether Cowork's service answers (App's useServerControl). */
  serverOnline: boolean;
  /* Opens a findings page at a question's line, for the coordinator's page questions. */
  onOpenPage?: OpenLibraryTab;
  /* Opens the Memories page, for the coordinator's rule cards. */
  onOpenMemories?: () => void;
  /* The chat is the visible section of its page. A panel drawn alone is. */
  active?: boolean;
  /* The open of the page that came for a request, such as Replace from the
     Inbox, or null. Each new one shows the chat's end once; Back or Forward
     to an open the chat already showed doesn't. */
  openedFor?: WorkspaceRoute | null;
}

/* The pick a running coordinator's Agents row holds, as its locked picks
   show it; null when the row holds no pick the picks can show. */
function runningPick(pick: AgentPick | null | undefined): FactoryStartPick | null {
  if (!pick) return null;
  const shown = {
    ...(pick.harness != null && { harness: pick.harness }), launch_mode: pick.launch_mode ?? null,
    model: pick.model ?? null, effort: pick.effort ?? null, ultracode: pick.ultracode === true,
  };
  return validPick(shown) ? menuPick(shown) : null;
}

/* Whether text that came back to a coordinator's box belongs in this
   panel's: it went to this coordinator, or to another of this project's,
   as one that ended. Text for a coordinator the Inbox doesn't list, whose
   text no other panel would take, comes here only when desktop main names
   it as this store's (`storeScope`), so text that left another account's
   or organization's queue never lands in this box. */
function returnsHere(text: ReturnedText, sessionId: string | null, projectId: string, snapshot: InboxSnapshot | null,
  storeScope: string | null | undefined): boolean {
  if (text.sessionId === sessionId) return true;
  if (snapshot === null) return false;
  const session = snapshot.sessions.find(candidate => candidate.session_id === text.sessionId);
  if (session) return session.project_id === projectId;
  return storeScope != null && text.scope === storeScope;
}

/* The messages area's lines, oldest first. */
type PanelLine =
  | { readonly kind: 'started'; readonly at: number; readonly start: FactoryCoordinatorStart }
  | { readonly kind: 'reply'; readonly at: number; readonly reply: FactoryCoordinatorReply };

function panelLines(started: readonly FactoryCoordinatorStart[], replies: readonly FactoryCoordinatorReply[]): PanelLine[] {
  return [
    ...started.map(start => ({ kind: 'started' as const, at: Date.parse(start.started_at), start })),
    ...replies.map(reply => ({ kind: 'reply' as const, at: Date.parse(reply.sent_at), reply })),
  ].sort((a, b) => a.at - b.at);
}

/* A row of the messages area: one of the panel's lines, or a run of what the
   coordinator's session shows between two of them. */
type MessageRow = PanelLine | { readonly kind: 'session'; readonly items: readonly ChatItem[] };

/* The panel's lines and the session's items as one list, oldest first. Each
   keeps its own order, and a line goes before the first item that came after it. */
function messageRows(lines: readonly PanelLine[], items: readonly ChatItem[]): MessageRow[] {
  const rows: MessageRow[] = [];
  let run: ChatItem[] = [];
  let next = 0;
  const closeRun = () => {
    if (run.length > 0) rows.push({ kind: 'session', items: run });
    run = [];
  };
  for (const item of items) {
    const at = Date.parse(item.at);
    while (next < lines.length && lines[next].at <= at) {
      closeRun();
      rows.push(lines[next]);
      next += 1;
    }
    run.push(item);
  }
  closeRun();
  rows.push(...lines.slice(next));
  return rows;
}

/* The messages and the composer share this column: 720px of content at most,
   centered in the chat, inside the 22px the page's title and pills start at. */
const COLUMN = 'mx-auto box-border w-full max-w-[764px] px-[22px]';

/* Whether keyboard focus fell out of the page, as when the focused button
   unmounts. */
function focusLost(): boolean {
  const active = document.activeElement;
  return !active || active === document.body || !active.isConnected;
}

/* The coordinator a start click in this chat launched, with the pick its go took. */
interface StartedCoordinator {
  readonly sessionId: string;
  readonly pick: FactoryStartPick;
}

type StartCoordinator = (pick: FactoryStartPick, memory: MemoryLevel | null, signal: AbortSignal, action: SetupAction | undefined,
  shownChecks: ShownChecks, codexCheckouts?: readonly CodexCheckout[]) => Promise<LaunchResult | null>;

/* The chat with an asks store of its own, which only tests and the visual
   fixtures mount. The window keeps one store, and the coordinator's page
   draws CoordinatorChat on it (CoordinatorPage). */
export function CoordinatorPanel(props: CoordinatorPanelProps) {
  const view = useCoordinator(props.storeKey, props.projectId);
  const store = useFactoryAsks(props.storeKey);
  return <CoordinatorChat key={JSON.stringify([props.storeKey, props.projectId])} view={view} windowAsks={store} {...props} />;
}

/* The first line of a coordinator a Replace started: whose note it started
   from and when that note was written, with Open note, which opens that
   note's page in the Library. */
function StartedFromLine({ from, projectId, onOpenPage }: { from: CoordinatorStartedFrom; projectId: string; onOpenPage?: OpenLibraryTab }) {
  const { t } = useTranslation('factory');
  const { t: agents } = useTranslation('factoryAgents');
  const now = useNow();
  return <p className="m-0 flex flex-wrap items-baseline gap-x-1.5 text-xs text-ink-3" data-coordinator-started-from="">
    <span title={dateTitle(from.written_at, currentLocale())}>
      {t('coordinator.startedFrom', { writer: from.writer_name, time: dayLabel(from.written_at, now, currentLocale()) })}</span>
    {onOpenPage && <>
      <span aria-hidden>·</span>
      <Button variant="link" onClick={() => onOpenPage({ id: from.page_id, projectId, title: agents('resumeNote.note') })}>
        {t('coordinator.openStartedNote')}</Button>
    </>}
  </p>;
}

interface CoordinatorChatProps extends CoordinatorPanelProps {
  view: CoordinatorView;
  windowAsks: WindowAsks;
  /* When the project has no owner, the session the Terminal pill still shows. */
  endedSession?: InboxAgent;
  terminalMissing?: boolean;
}

export function CoordinatorChat({ view, windowAsks, storeKey, projectId, projectName, serverOnline, models, modelMeta, onOpenPage, onOpenMemories, active = true,
  openedFor = null, endedSession, terminalMissing = false }: CoordinatorChatProps) {
  const { t } = useTranslation('factory');
  const { t: writer } = useTranslation('factoryLibrary');
  /* The window's asks store also tells the panel when to read the
     coordinator again: at once while the page shows, and once when a kept
     page shows again. */
  const { asks, answer, undoRuleSave, error: streamDown, snapshot, subscribeStoreMoved } = windowAsks;
  useEventsWhileShown(subscribeStoreMoved, view.reload);
  const queue = useSendQueueStore();
  /* Text that came back from the queue, appended to the box's draft. */
  const [prefill, setPrefill] = useState<{ text: string; bump: number; append: true } | null>(null);
  /* The line under the panel's box. Each line names the coordinator
     "Coordinator", as the panel's queue, its tab and its Agents row do,
     never by its handle, such as coord-general. */
  const [footLine, setFootLine] = useState<SendFootLine | null>(null);
  /* The start card's harness, and the picks the user set on it, which stay
     for this store and project while the window does (composerPick). */
  const [kept, setKept] = useState(() => readComposerPick(storeKey, projectId));
  /* The ask whose go a launch left unused. The next click launches it again
     with the pick its go recorded, so the picks stay frozen on it meanwhile. */
  const [held, setHeld] = useState<HeldCoordinatorStart | null>(null);
  /* What this chat's start launched, which the picks show until the
     coordinator's row loads. */
  const [startedOn, setStartedOn] = useState<StartedCoordinator | null>(null);
  const [starting, setStarting] = useState(false);
  /* A bring for the project runs outside this card (coordinatorOnStart). */
  const bringing = useSyncExternalStore(onCoordinatorBringing, () => coordinatorBringing(projectId));
  /* The start whose answer hasn't come, sent again with its request_id. */
  /* A click in this chat started the coordinator, so focus may follow it. */
  const startedHere = useRef(false);
  /* The agent the last start click launched, which the box's text goes to;
     null when the click launched none. */
  const launched = useRef<FactoryAgentInfo | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const stick = useStickToBottom();
  /* The opens for a request the chat showed its end for. Back and Forward
     give the kept page an earlier open again, which shows nothing new. */
  const shownFor = useRef(new WeakSet<WorkspaceRoute>());
  /* Signed out, the panel reads no coordinator and offers the start, which
     waits until the user signs in, as the foot says. */
  const signedOut = view.load.status === 'signedOut';
  /* Signed out, the stream's drop says nothing of Cowork's service. */
  const reconnecting = !serverOnline || (streamDown && !signedOut);
  const loaded = view.load.status === 'loaded' ? view.load.coordinator : null;
  const session = loaded?.coordinator ?? null;
  const sessionId = session?.session_id ?? null;
  const sessionRow = writerSession(snapshot, sessionId);
  /* Only history can use the last ended coordinator. Send and Start follow
     the current owner, even before its row arrives. */
  const historyRow = session ? sessionRow : endedSession?.records_deleted ? null : endedSession;
  const harness = historyRow?.harness;
  const hosted: HostedHarness | null = harness === 'claude_code' || harness === 'codex_tab' ? harness : null;
  /* The checks before a launch, the memory reading and the project read run
     only while the project has no coordinator. */
  const startable = (loaded !== null && !session) || signedOut;
  const lines = useMemo(() => loaded ? panelLines(loaded.started, loaded.replies) : [], [loaded]);
  /* A change card's titles and where a new priority puts a work item, from the same snapshot. */
  const titleOf = useMemo(() => changeTitles(snapshot?.work_items ?? []), [snapshot]);
  const entries = useMemo(() => snapshot ? buildEntries(snapshot) : [], [snapshot]);
  const agent = writer('writers.coordinator');
  const failureMessage = t('coordinator.startFailed');
  const draftKey = JSON.stringify(['factory-coordinator', storeKey, projectId]);
  /* The send on its way: a second Enter joins it rather than typing the
     words twice, and returned words wait for it, since the Composer clears
     the box once it settles. `settled` counts the sends that settled, so the
     returned-words check runs again after each. */
  const inFlight = useRef<Promise<void> | null>(null);
  const [settled, setSettled] = useState(0);

  /* Text that came back to a coordinator's box goes into this one's draft,
     after what the user typed, with the line of the last to come: what the
     store holds when the panel opens, and what comes later. Words the draft
     already holds are taken and not added again. The store's record that a
     box took it keeps any box from taking it twice, and the take itself
     changes the store, so the check skips the changes it makes. */
  useEffect(() => {
    let live = true;
    let checking = false;
    const check = () => {
      if (!live || checking || inFlight.current) return;
      const state = queue.getState();
      const back = returnedTo(state, 'dock').filter(text => returnsHere(text, sessionId, projectId, snapshot, state.snapshot.scope));
      if (back.length === 0) return;
      checking = true;
      try {
        for (const text of back) void queue.take(text.id);
      } finally {
        checking = false;
      }
      const draft = getDraft(draftKey);
      const added = back.filter(text => !draftHolds(draft, text.text));
      if (added.length > 0) {
        setPrefill(current => ({ text: added.map(text => text.text).join('\n'), bump: (current?.bump ?? 0) + 1, append: true }));
      }
      const last = back[back.length - 1];
      setFootLine({ kind: 'returned', cause: last.cause });
    };
    const stop = queue.subscribe(check);
    void Promise.resolve().then(check);
    return () => {
      live = false;
      stop();
    };
  }, [queue, sessionId, projectId, snapshot, draftKey, settled]);

  /* Send: the box empties once desktop main typed or queued the text. A
     refusal or failure keeps the text in the box, with its line here, since
     the Composer shows its own error only in its attach menu. */
  function send(text: string): Promise<void> {
    if (inFlight.current) return inFlight.current;
    const sending = sendNow(text).finally(() => {
      inFlight.current = null;
      /* After the Composer's own clear, which follows this promise in the
         same task, so the words the check adds stay in the box. */
      setTimeout(() => { setSettled(count => count + 1); }, 0);
    });
    inFlight.current = sending;
    return sending;
  }
  async function sendNow(text: string) {
    setFootLine(null);
    if (sessionId) return typeTo(sessionId, text);
    /* With no coordinator, the box starts one. A start that launches none
       keeps the text in the box, under the start's own note, and the
       Composer's own error says the coordinator didn't start. */
    launched.current = null;
    await launcher.submit();
    /* The launch of this click's start sets it, in `launch`. */
    const agent = launched.current as FactoryAgentInfo | null;
    if (!agent) throw new Error(failureMessage);
    if (text) await typeTo(agent.sessionId, text);
  }
  /* Types the text into a coordinator's tab: the one that runs, or the one
     this click started, which the panel hasn't read yet. */
  async function typeTo(target: string, text: string) {
    let outcome: SendTypeOutcome;
    try {
      if (session?.state === 'stopped' && loaded?.lifecycle?.kind === 'coordinator_restart') {
        const resumed = await restartCoordinator(session.session_id, projectId, loaded.lifecycle.note, text);
        if (resumed === 'opened') {
          view.reload();
          return Promise.reject(new Error());
        }
        if (resumed === 'failed') throw new Error();
        if (resumed !== 'sent') {
          setFootLine({ kind: 'held', hold: resumed });
          view.reload();
          return Promise.reject(new Error());
        }
        setFootLine({ kind: 'typed', state: 'typed' });
        view.reload();
        return;
      }
      outcome = await queue.type({ sessionId: target, box: 'dock', text });
    } catch {
      outcome = { kind: 'failed', failure: 'unavailable' };
    }
    if (outcome.kind === 'typed') {
      setFootLine({ kind: 'typed', state: outcome.state });
    } else if (outcome.kind === 'refused' || outcome.kind === 'failed') {
      setFootLine(outcome);
      throw new Error(outcome.kind === 'refused' ? t(REFUSAL_LINES[outcome.refusal], { agent }) : t(FAILURE_LINES[outcome.failure], { agent }));
    }
  }

  /* An open for a request shows the chat's end, where the Restart or Replace
     card is, once: a chat the page kept may be scrolled up. Following the
     end from there brings the card into view when the read answers later. */
  const { scrollToBottom } = stick;
  useLayoutEffect(() => {
    if (!openedFor || shownFor.current.has(openedFor)) return;
    shownFor.current.add(openedFor);
    scrollToBottom('auto');
  }, [openedFor, scrollToBottom]);

  /* Start the coordinator leaves the composer once the coordinator runs. */
  useLayoutEffect(() => {
    if (!sessionId || !startedHere.current) return;
    startedHere.current = false;
    if (!focusLost()) return;
    /* The coordinator runs now, so focus goes to its box. */
    const field = panel.current?.querySelector<HTMLElement>('footer textarea');
    (field ?? panel.current)?.focus();
  }, [sessionId]);

  /* A bring that ended reads the coordinator again, which it started or
     resumed, or whose go it held. This chat's own start reads it on its own. */
  const { reload } = view;
  const othersBringing = bringing && !starting;
  const wasBringing = useRef(othersBringing);
  useEffect(() => {
    if (wasBringing.current && !othersBringing) reload();
    wasBringing.current = othersBringing;
  }, [othersBringing, reload]);

  /* A go a bring recorded and couldn't launch is this panel's held go:
     the start card's Start launches it again with its checks. */
  useEffect(() => {
    function adopt() {
      const start = heldCoordinatorStart(projectId);
      if (!start) return;
      setHeld(start);
    }
    adopt();
    return onHeldCoordinatorStart(adopt);
  }, [projectId]);

  /* `startPick` is the go's: a held go's picks stay frozen, so the panel's picks are its. */
  async function launch(askId: string, startPick: FactoryStartPick, action: SetupAction | undefined, shownChecks: ShownChecks,
    codexCheckouts?: readonly CodexCheckout[]): Promise<LaunchResult> {
    try {
      const result = await factoryLaunch.launch(askId, action, { ...shownChecks, ...launchHarness(startPick, codexCheckouts) });
      /* A held go launches again as recorded, as ProposalStart's does. */
      const stillHeld = !result.ok && isHeldRefusal(result.refusal);
      setHeld(stillHeld ? { askId, pick: startPick } : null);
      /* The project's held go, which the next Start of any kind launches. */
      if (stillHeld) holdCoordinatorStart(projectId, { askId, pick: startPick });
      if (result.ok) {
        launched.current = result.agent;
        setStartedOn({ sessionId: result.agent.sessionId, pick: startPick });
      }
      /* A go a bring held is used, or refused for good. */
      if (!stillHeld) releaseCoordinatorStart(projectId, askId);
      return result;
    } finally {
      view.reload();
    }
  }

  /* The click's start runs to its launch even if the panel closes, since the
     sidecar may record the go before it answers and desktop main owns the
     launch: startCoordinator takes no abort signal. It runs as the project's
     one bring, so while another bring for the project runs, as on entering
     Factory, it waits for that one and sends no start beside it. */
  const start: StartCoordinator = async (startPick, memory, _signal, action, shownChecks, codexCheckouts) => {
    startedHere.current = true;
    setStarting(true);
    try {
      const result = await startAsCoordinatorBring(projectId, async () => {
        /* The project's held go, this panel's or one the bring it waited for
           held, is this click's go too. A go another launch used is gone. */
        const go = heldCoordinatorStart(projectId);
        if (go) return await launch(go.askId, go.pick, action, shownChecks, codexCheckouts);
        if (action) throw new Error(failureMessage);
        /* A start whose answer was lost is sent again with its request_id
           while the card shows its pick. */
        const waiting = await unansweredCoordinatorStart(projectId);
        const request = waiting && samePick(waiting.pick, startPick) ? waiting
          : { request_id: crypto.randomUUID(), project_id: projectId, pick: startPick, memory_level: memory };
        keepUnansweredCoordinatorStart(projectId, request);
        const started = await startCoordinator(request);
        dropUnansweredCoordinatorStart(projectId);
        return started.kind === 'running' ? null : await launch(started.receipt.proposal_ask_id, request.pick, undefined, shownChecks, codexCheckouts);
      });
      /* The coordinator runs, as the sidecar or the bring this click waited for left it. */
      if (result === null) view.reload();
      return result;
    } finally {
      setStarting(false);
    }
  };

  /* An untouched start card opens on the sidecar's opening for its harness:
     the user's saved default, else the harness's recommended pick. The read
     runs only for a card that shows it, and its answer counts only for the
     harness it asked for, so a late one never replaces a later harness's. It
     follows no Mode pick, so the picks stay as they are: the card reads the
     mode it names on its own (CoordinatorStartCard). */
  const opens = startable && !held && !kept.own;
  const opening = useStartPrefill(opens ? projectId : null, null, kept.pick.harness ?? 'claude_code').opening;
  const codexModels = useCodexModels(opens && kept.pick.harness === 'codex_tab');
  const pick = held?.pick ?? (startedOn?.sessionId === sessionId ? startedOn.pick : null)
    ?? shownComposerPick(kept, opening, { models, modelMeta }, codexModels);
  /* A change of harness waits for Codex's models, and Start waits for it. */
  const [switching, setSwitching] = useState(false);
  /* The start card's permission line. A Claude Code settings file it names as
     unknown stops the launch after the worktrees exist, so Start stays off
     until the file reads again, as on a next-agent card. */
  const { view: permission } = usePermissionView(
    startable ? permissionTarget({}, pick.harness ?? 'claude_code', pick.launch_mode, projectId) : null, null);
  const settingsStop = permission?.kind === 'reading' && settingsStopStart(permission.reading);
  // The coordinator's worktrees, at each repository's default branch, get no include copy.
  const launcher = useHostedStart({
    projectId, flowAgent: 'coordinator', includeCopy: false, pick, modelMeta, ready: !reconnecting, startOff: switching || signedOut || settingsStop, startable,
    failureMessage, onStart: start,
  });
  /* The picks start a coordinator. While one runs they are off and show
     what it runs, as its row says, or the panel's own pick before the row
     loads. */
  const shownPick = (session ? runningPick(sessionRow?.pick) : null) ?? launcher.shownPick;
  /* A running coordinator whose row names no Claude path, or hasn't loaded,
     shows "Claude": the panel's own pick may not be the path it runs on. */
  const pathUnknown = Boolean(session) && sessionRow?.pick?.launch_mode == null;
  /* A warning lets the user start anyway, as on a next-agent card. */
  const startLabel = launcher.busy || bringing ? t('startBox.preparing')
    : launcher.gate === 'warned' ? t('launch.startAnyway') : t('coordinator.start');
  /* Before a start the box needs no text: it starts the coordinator, as the
     launch checks allow. */
  const canSend = (text: string) => !bringing && (startable ? launcher.canStart && launcher.refusal?.code !== 'setup_failed'
    : Boolean(sessionId) && !reconnecting && Boolean(text.trim())
      && !replaceHoldsSends(loaded?.lifecycle));

  function changePick(next: FactoryStartPick) {
    /* A new pick is a new start: a lost answer's start goes no more. */
    dropUnansweredCoordinatorStart(projectId);
    const change = changedComposerPick(kept, shownPick, next, opening);
    storeComposerPick(storeKey, projectId, change);
    setKept(change);
  }

  const ownSignIn = startable && pick.launch_mode === 'mindshub' && !held ? () => {
    launcher.reread();
    changePick({ ...shownPick, launch_mode: 'own_login' });
  } : undefined;

  function retry() {
    /* The load error and its Retry give way to the loading state. */
    panel.current?.focus();
    view.retry();
  }

  /* The rule and change cards have their own places below, so they stay after their coordinator ends. */
  const ownAsks = session ? asks.filter(ask => ask.session_id === session.session_id
    && !isOneOf(COORDINATOR_LIFECYCLE_KINDS, ask.kind) && ask.kind !== 'work_item_change' && ask.kind !== 'rule_proposal') : [];
  /* A page's question with no work item waits after the coordinator that wrote
     it ends, and this Chat is the one place that answers it. */
  const leftQuestions = asks.filter(ask => isPageQuestion(ask) && ask.state === 'open' && ask.work_item_id === null
    && ask.project_id === projectId && ask.storeEpoch === snapshot?.epoch && !ownAsks.includes(ask));
  const chatAsks = [...ownAsks, ...leftQuestions];
  /* A rule card shows while it waits, and after a save while its Undo holds,
     for this coordinator and the project's earlier ones. */
  const ruleAsks = asks.filter(ask => ask.kind === 'rule_proposal' && (ask.state === 'open' || ask.undoAvailable)
    && ask.project_id === projectId && ask.storeEpoch === snapshot?.epoch && ask.session_id !== null
    && (ask.session_id === sessionId || writerSession(snapshot, ask.session_id)?.flow_agent === 'coordinator'));
  /* The hand-offs that the coordinator's proposals start through. */
  const handoffs = asks.filter(ask => ask.kind === 'next_agent' && ask.handoff?.kind === 'next' && ask.project_id === projectId
    && ask.storeEpoch === snapshot?.epoch);
  /* A fact names its repository by as much of its key as tells it from the
     other repositories of the project's work items. A proposal's Start shows
     its work item's, and a sign-off that starts the next agent checks them
     first. */
  useFollowPart(windowAsks.followPart, 'repositories', ruleAsks.length > 0 || showsStartRepositories(chatAsks));
  const repositoryKeys = ruleAsks.length === 0 ? [] : [...new Set((snapshot?.work_items ?? []).filter(item => item.project_id === projectId)
    .flatMap(item => (item.repositories ?? []).flatMap(row => row.tier_key ? [row.tier_key] : [])))];
  /* One card per ask: the answered copy from the snapshot's recent cards,
     which comes later in the list, takes the place of the one the stream closed. */
  const changeCards = [...new Map(asks.filter(ask => ask.kind === 'work_item_change' && ask.project_id === projectId)
    .map(ask => [ask.ask_id, ask])).values()].sort((a, b) => Date.parse(a.opened_at) - Date.parse(b.opened_at));
  const showReconnecting = reconnecting && view.load.status !== 'failed';
  const lifecycle = session ? loaded?.lifecycle ?? null : null;
  /* The Replace ask's proposal says why it is offered. The coordinator's read
     carries the card's stage, and the asks carry the ask itself. */
  const replaceReason = lifecycle?.kind === 'coordinator_replace'
    ? asks.find(ask => ask.ask_id === lifecycle.ask_id)?.proposal?.replace_reason ?? null : null;
  const quiet = !lifecycle && chatAsks.length === 0 && ruleAsks.length === 0 && changeCards.length === 0;
  /* A card's coordinator has ended once the panel runs another one or none, which the panel reads again as
     a coordinator ends, before the snapshot may list it as ended. */
  const hasEnded = (id: string | null) => (loaded !== null && id !== sessionId)
    || (snapshot !== null && !snapshot.sessions.some(row => row.session_id === id && row.group !== 'ended'));

  /* The coordinator whose messages show, so a quote taken here links back to it. */
  const shown = historyRow?.session_id ?? sessionId;
  return <div ref={panel} tabIndex={-1} role="region" aria-label={agent} className="flex h-full min-h-0 flex-col focus:outline-none"
    {...shown && { [CHAT_SESSION_ATTRIBUTE]: shown, [CHAT_AGENT_ATTRIBUTE]: agent }}>
    {/* Mounted throughout, so a screen reader hears the line when it comes. */}
    <div role="status" className={showReconnecting
      ? 'flex flex-col items-start gap-1.5 border-b border-t-0 border-x-0 border-solid border-line px-4 py-2 text-sm' : undefined}>
      {showReconnecting && <>
        <p className="m-0 inline-flex items-center gap-1.5 self-stretch rounded-md bg-[color-mix(in_srgb,var(--ink)_5%,transparent)] px-2 py-[5px] text-[11.5px] text-ink-3">
          <span aria-hidden className="size-2 rounded-full bg-ink-4" />{t('coordinator.reconnecting')}
        </p>
        <p className="m-0 text-[12px] text-ink-3">{t('coordinator.sendWaits')}</p>
      </>}
    </div>
    <ChatScroller stick={stick} minimap={false} contentClassName={COLUMN + ' flex flex-col gap-3.5 pt-1.5 [--chat-end-gap:16px]'}>
      {view.load.status === 'loading' && <div role="status" aria-label={t('coordinator.loading')} className="flex flex-col gap-2">
        {[0, 1, 2].map(row => <div key={row} aria-hidden className="flex items-center gap-2">
          <span className="size-2 rounded-full bg-surface-3" />
          <span className="h-2 w-3/4 rounded bg-surface-3" />
        </div>)}
      </div>}
      {view.load.status === 'failed' && <div role="alert" className="flex flex-col items-start gap-2 text-sm">
        <p className="m-0 font-medium text-danger">{t('coordinator.loadFailed')}</p>
        <Button type="button" variant="default" size="sm" onClick={retry}>{t('coordinator.retry')}</Button>
      </div>}
      {session?.started_from && <StartedFromLine from={session.started_from} projectId={projectId} onOpenPage={onOpenPage} />}
      {/* An ended coordinator's lines stay, over the start card. */}
      {historyRow && hosted
        ? <SessionMessages sessionId={historyRow.session_id} harness={hosted} lines={lines} sender={agent} quiet={!!session && quiet}
          recordsDeleted={historyRow.records_deleted} store={snapshot} active={active} terminalMissing={terminalMissing} />
        : <>
          <MessageList rows={lines} sender={agent} />
          {session && lines.length === 0 && quiet && <p className="m-0 text-sm text-ink-3">{t('coordinator.noMessages')}</p>}
        </>}
      {/* Every ask here is a coordinator's, so a request to end
          names it by its kind, with a coordinator's lines. The panel is the
          Chat pill of the coordinator's own page, so its cards offer no
          Open the agent. */}
      {chatAsks.length > 0 && <FactoryAskCards asks={chatAsks} handoffs={handoffs} inAgentView onAnswer={answer} onOpenTerminal={openFactoryAgentTerminal}
        onOpenPage={onOpenPage} agentRow={() => ({ name: session?.name ?? agent, flow_agent: 'coordinator' })} />}
      {ruleAsks.map(ask => <RuleCard key={JSON.stringify([ask.storeEpoch, askProjectionKey(ask)])} ask={ask} onAnswer={answer}
        onUndo={undoRuleSave} onOpenMemories={onOpenMemories} agentName={agent} agentEnded={hasEnded(ask.session_id)}
        repositoryKeys={repositoryKeys} />)}
      {changeCards.map(card => <CoordinatorChangeCard key={card.ask_id} ask={card} onAnswer={answer} titleOf={titleOf} entries={entries}
        coordinatorEnded={hasEnded(card.session_id)} />)}
      {/* Last, under the messages and the cards they led to, where the chat
          opens: what the user decides next. */}
      {lifecycle && <CoordinatorLifecycleCard key={[lifecycle.ask_id, lifecycle.stage, lifecycle.note?.page_id].join('/')}
        card={lifecycle} replaceReason={replaceReason} harness={hosted} projectId={projectId} agentName={agent}
        onOpenPage={onOpenPage} disabled={reconnecting} onChanged={view.reload} />}
    </ChatScroller>
    <footer data-start={startable || undefined}
      className={COLUMN + ' factory-coordinator-foot flex flex-col gap-2 pb-[18px] pt-2.5 [--composer-max-width:720px]'}>
      {startable && <CoordinatorStartCard start={launcher} permission={permission} settingsStop={settingsStop} projectName={projectName} agent={agent} signedOut={signedOut} />}
      <SendRecordList sessionId={sessionId} box="dock" agent={agent} className="max-h-[30vh] shrink-0 overflow-y-auto overscroll-contain" />
      {/* The Restart card above offers the stopped coordinator's own restart, so a held item's line offers no Resume beside it. */}
      <SendQueueList sessionId={sessionId} session={sessionRow} className="factory-send-queue--panel shrink-0"
        offersResume={!(session && loaded?.lifecycle?.kind === 'coordinator_restart')} />
      {/* One composer in every state, so the box keeps its text and its focus
          as a coordinator starts. The picks show their whole labels. */}
      {/* With no coordinator, Send starts this project's one first, so the box names the project it starts in. */}
      <Composer placeholder={startable ? t('coordinator.placeholderStart', { project: projectName }) : t('coordinator.placeholder')} canSend={canSend} onSend={send} prefill={prefill} hideMeta hideUsage
        draftKey={draftKey} sendLabel={startable ? startLabel : null}
        modelControl={<span className="factory-coordinator-picks">
          <StartPicks inComposer agent={agent} pick={shownPick} onChange={changePick} onSwitching={setSwitching}
            supported={factoryLaunch.supportsHostedClaude()} flexibleUltracode={launcher.flexibleUltracode}
            harnessLocked={Boolean(session)} pathUnknown={pathUnknown} disabled={starting || bringing || held !== null || Boolean(session)} models={models} modelMeta={modelMeta} />
        </span>} />
      {/* Mounted throughout, so a screen reader hears the line when it comes. */}
      <p role="status" className={'m-0 text-xs empty:hidden ' + (footLine?.kind === 'typed' ? 'text-ink-3' : 'text-warning-text')}>
        {footLine && sendFootText(t, footLine, agent)}
      </p>
      {signedOut && <SignInLine text={t('coordinator.signedOut')} />}
      {/* What holds the start, such as where the coordinator's permission
          prompts go, in the card's text rather than the panel's larger default.
          The launcher clears it once the project has a coordinator. */}
      <div className="flex flex-col gap-2 text-sm text-ink-2 empty:hidden [&_p]:m-0">
        <HostedStartNotes start={launcher} agent={agent} onOwnSignIn={ownSignIn} />
      </div>
      {/* The picks start a coordinator. One that runs keeps its own, as the
          sidecar holds them, so the line says why they are off; a stopped,
          interrupted, failed or done one runs nothing. */}
      {session && !INACTIVE_SESSION_STATES.has(session.state) && <p className="m-0 text-xs text-ink-3">{t('agent.chatView.composer.picksHeld', { agent })}</p>}
    </footer>
  </div>;
}

/* The messages area's rows. A run of the session's items draws as an agent's
   Chat draws them, with its own spacing inside the run. */
function MessageList({ rows, sender, session }: {
  rows: readonly MessageRow[];
  /* The coordinator's name over its replies. */
  sender: string;
  /* The session whose items the rows hold, when they hold any. */
  session?: { readonly harness: HostedHarness; readonly sessionId: string; readonly terminalMissing: boolean };
}) {
  const { t } = useTranslation('factory');
  const { t: writer } = useTranslation('factoryLibrary');
  const now = useNow();
  if (rows.length === 0) return null;
  /* The newest reply, sent or in the session, keeps its actions in view. */
  const lastReply = rows.flatMap<PanelLine | ChatItem>(row => row.kind === 'session' ? row.items : [row])
    .filter(entry => entry.kind === 'reply').at(-1);
  return <ol aria-label={t('coordinator.messages')} className="factory-coordinator-messages m-0 flex list-none flex-col gap-3.5 p-0">
    {rows.map(row => row.kind === 'started'
      ? <li key={'started:' + row.start.ask_id} className="flex items-center gap-2 text-[12px] text-ink-3">
        <CirclePlay size={14} aria-hidden className="shrink-0" />
        <span>{t('coordinator.started', {
          agent: writer('writers.' + row.start.flow_agent, { defaultValue: row.start.flow_agent }),
          title: row.start.work_item_title,
        })}</span>
      </li>
      : row.kind === 'reply' ? <ReplyLine key={'reply:' + row.reply.id} reply={row.reply} sender={sender} isLast={row === lastReply} />
        : session && <li key={'session:' + row.items[0].seq} className="min-w-0">
          {row.items.map(item => {
            const entry = <ChatEntry key={item.seq} item={item} harness={session.harness} agentName={sender} now={now} isLastReply={item === lastReply}
              terminalMissing={session.terminalMissing} onOpenTerminal={() => openFactoryAgentTerminal(session.sessionId)} />;
            /* The coordinator's name sits 8px over an answer, as it does over a
               message. The answer's own label names the coordinator to a screen reader. */
            return item.kind === 'reply' ? <div key={item.seq} className="my-3.5 flex flex-col gap-2 [&>article]:m-0">
              <p aria-hidden className="m-0 text-[12px] font-semibold text-ink-3">{sender}</p>
              {entry}
            </div> : entry;
          })}
        </li>)}
  </ol>;
}

/* A coordinator's messages: the panel's lines with what its session
   shows, read from the session's stored events as an agent's Chat reads them. */
function SessionMessages({ sessionId, harness, lines, sender, quiet, recordsDeleted, store, active, terminalMissing }: {
  sessionId: string;
  harness: HostedHarness;
  lines: readonly PanelLine[];
  sender: string;
  /* No ask, rule card, change card, Start, Restart or Replace card shows under the messages. */
  quiet: boolean;
  recordsDeleted: boolean;
  /* Where the window's last snapshot read the store; null before it loads. */
  store: StorePosition | null;
  active: boolean;
  terminalMissing: boolean;
}) {
  const { t } = useTranslation('factory');
  const history = useSessionEvents(sessionId, { active, recordsDeleted, store });
  const rows = useMemo(() => {
    const { items } = chatModel(history.events, harness);
    /* A session that shows only its opening mark shows nothing yet. */
    return messageRows(lines, items.some(item => item.kind !== 'conversation') ? items : []);
  }, [history.events, harness, lines]);
  let state: ReactNode = null;
  if (history.error && !history.loaded) {
    state = <Alert role="alert" variant="danger" actions={<Button size="sm" onClick={history.retry}>{t('launch.retry')}</Button>}>
      {t('agent.chatView.loadFailed')}
    </Alert>;
  } else if (rows.length === 0 && quiet && (history.loaded || history.unavailable)) {
    state = <p className="m-0 text-sm text-ink-3">{t('coordinator.noMessages')}</p>;
  }
  return <>
    <MessageList rows={rows} sender={sender} session={{ harness, sessionId, terminalMissing }} />
    {state}
  </>;
}

/* The start card, which sits on the composer while the project has no
   coordinator: its words, and the line a work item's agent card shows on how
   its agent starts (PermissionLine). The composer under it holds the picks
   and Start the coordinator. Every Cowork project has a coordinator, so the
   card offers no Not now.

   A Claude Code coordinator starts in the Mode the project's next work item
   with no kind would (coordinator_go_pick in cowork-server's
   cowork/factory/launches.py), which the sidecar's opening with no kind
   answers. The card names no mode while that read runs or fails. The read is
   apart from the picks' own and follows Mode picks and saves of the mode for
   new work items, so either one moves the line and never the picks. A Codex
   coordinator asks in the Inbox in both Modes, so its line is Manual's.

   A settings file that keeps Start off shows whether or not the card knows
   the mode. While the launch checks under the composer name a setting Codex no
   longer supports, the card leaves out its line, which would name the same
   setting. While they are read again, the card goes by their last answer, and
   before their first it names nothing for Codex, so the line never comes and
   goes. */
function CoordinatorStartCard({ start, permission, settingsStop, projectName, agent, signedOut }: {
  start: HostedStart;
  /* What the user's own settings files read as for the pick. */
  permission: PermissionView | null;
  /* One of them keeps Start off (settingsStopStart). */
  settingsStop: boolean;
  projectName: string;
  /* The coordinator's name, as the panel shows it. */
  agent: string;
  /* Signed out, the sidecar would refuse the read, so it waits for the sign-in. */
  signedOut: boolean;
}) {
  const { t } = useTranslation('factory');
  const cardTitle = useId();
  const { projectId, shownPick, checks } = start;
  const harness = shownPick.harness ?? 'claude_code';
  const opening = useStartPrefill(harness === 'claude_code' && !signedOut ? projectId : null, null, 'claude_code', { followsModePicks: true }).opening;
  const mode = harness === 'claude_code' ? opening?.prefill.mode : 'manual';
  const named = checks?.some(check => check.code === 'codex_config_retired_setting');
  const [answered, setAnswered] = useState<{ harness: StartHarness; named: boolean } | null>(null);
  if (named !== undefined && (answered?.harness !== harness || answered.named !== named)) setAnswered({ harness, named });
  const settingNamed = named ?? (answered?.harness === harness ? answered.named : harness === 'codex_tab');
  return <section aria-labelledby={cardTitle} className="flex flex-col gap-1.5 rounded-card border border-solid border-line-2 bg-surface px-3.5 py-3">
    <p className="m-0 text-[11px] font-semibold text-ink-3">{t('coordinator.none')}</p>
    <h3 id={cardTitle} className="m-0 text-[13.5px] font-semibold text-ink">{t('coordinator.cardTitle', { project: projectName })}</h3>
    <p className="m-0 text-[12.5px] leading-normal text-ink-2">{t('coordinator.cardBody')}</p>
    {permission && (settingsStop || mode) && !settingNamed && <PermissionLine view={permission} flowAgent="coordinator" agent={agent} workItemMode={mode} model={shownPick.model} />}
  </section>;
}

/* A reply under the board's "Coordinator" label; its time and the sending
   coordinator's name show on hover and to a screen reader. Copy takes the
   subject too, since it is part of what the reply says. */
function ReplyLine({ reply, sender, isLast }: { reply: FactoryCoordinatorReply; sender: string; isLast: boolean }) {
  const { t } = useTranslation('factory');
  const time = dateTitle(reply.sent_at, currentLocale());
  return <li className="factory-coordinator-reply answer-turn flex flex-col gap-2">
    <p className="m-0 text-[12px] font-semibold text-ink-3" title={t('coordinator.replyFrom', { sender: reply.sender, time })}>
      {sender}<span className="sr-only"> {reply.sender} <time dateTime={reply.sent_at}>{time}</time></span>
    </p>
    {reply.subject && <p className="m-0 text-[13.5px] font-semibold text-ink">{reply.subject}</p>}
    <div>
      <p className="m-0 whitespace-pre-wrap text-[13.5px] leading-normal text-ink-2">{reply.body}</p>
      <TurnActions text={[reply.subject, reply.body].filter(Boolean).join('\n\n')} copyLabel={t('chatView.turn.copyResponse', { ns: 'chat' })} isLast={isLast} />
    </div>
  </li>;
}
