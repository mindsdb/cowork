/*
 * The coordinator's chat, the Chat pill of its page (CoordinatorPage): the start
 * card while the Cowork project has no coordinator, the messages area with a
 * line for each agent the user started from its proposals, its replies and
 * its own asks, its change cards, which stay after it ends, and Cowork's own
 * composer with the coordinator's picks, on Claude Code or the user's own
 * Codex. The canvas boards R6-A, C-Change, D-CoordCards and ST-Panels draw it.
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
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { CirclePlay } from 'lucide-react';
import type {
  FactoryCoordinatorReply, FactoryCoordinatorStart, FactoryCoordinatorStartRequest, FactoryStartPick, MemoryLevel,
} from '../../../../shared/factory-contract';
import { COORDINATOR_LIFECYCLE_KINDS, isOneOf } from '../../../../shared/factory-contract';
import { isHeldRefusal, type CodexCheckout, type LaunchRefusal, type LaunchResult, type SetupAction } from '../../../../shared/factory-launch';
import type { ReturnedText, SendTypeOutcome } from '../../../../shared/factory-send-queue';
import { factoryLaunch } from '../../../platform/host';
import { currentLocale, useTranslation } from '../../../lib/i18n';
import Composer from '../../components/Composer';
import { getDraft } from '../../lib/draftStore';
import Button from '../../components/ui/Button';
import { openFactoryAgentTerminal } from '../agent/agentPage';
import { changeTitles } from '../asks/changeCard';
import { CoordinatorChangeCard } from '../asks/CoordinatorChangeCard';
import { FactoryAskCards } from '../asks/FactoryAskCards';
import type { OpenLibraryTab } from '../library/LibraryPage';
import { writerSession } from '../library/trayModel';
import { useFactoryAsks } from '../asks/useFactoryAsks';
import { dateTitle } from '../inbox/inboxLabels';
import { buildEntries, type AgentPick, type InboxSnapshot } from '../inbox/inboxModel';
import { draftHolds, FAILURE_LINES, REFUSAL_LINES, sendFootText, type SendFootLine } from '../queue/queueModel';
import { SendQueueList } from '../queue/SendQueueList';
import { SendRecordList } from '../queue/SendRecordList';
import { returnedTo, useSendQueueStore } from '../queue/sendQueueStore';
import { LaunchRefusalNote } from '../launch/LaunchChecks';
import { HostedStartNotes, useHostedStart } from '../start/HostedStartComposer';
import { launchHarness, menuPick, validPick } from '../start/firstStart';
import type { ShownChecks } from '../start/useHostedPreflight';
import { DEFAULT_START_PICK, StartPicks, supportedStartPick, type StartCatalog } from '../start/StartPicks';
import { CoordinatorLifecycleCard, restartCoordinator } from './CoordinatorLifecycleCard';
import { startCoordinator } from './coordinatorApi';
import { heldCoordinatorStart, onHeldCoordinatorStart, releaseCoordinatorStart } from './heldStart';
import { useCoordinator, type CoordinatorView } from './useCoordinator';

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

/* Whether keyboard focus fell out of the page, as when the focused button
   unmounts. */
function focusLost(): boolean {
  const active = document.activeElement;
  return !active || active === document.body || !active.isConnected;
}

type StartCoordinator = (pick: FactoryStartPick, memory: MemoryLevel | null, signal: AbortSignal, action: SetupAction | undefined,
  shownChecks: ShownChecks, codexCheckouts?: readonly CodexCheckout[]) => Promise<LaunchResult | null>;

export function CoordinatorPanel(props: CoordinatorPanelProps) {
  const view = useCoordinator(props.storeKey, props.projectId);
  return <CoordinatorChat key={JSON.stringify([props.storeKey, props.projectId])} view={view} {...props} />;
}

export function CoordinatorChat({ view, storeKey, projectId, projectName, serverOnline, models, modelMeta, onOpenPage }:
  CoordinatorPanelProps & { view: CoordinatorView }) {
  const { t } = useTranslation('factory');
  const { t: writer } = useTranslation('factoryLibrary');
  /* The asks' stream also tells the panel when to read the coordinator again. */
  const { asks, answer, error: streamDown, snapshot } = useFactoryAsks(storeKey, { onStoreMoved: view.reload });
  const queue = useSendQueueStore();
  /* Text that came back from the queue, appended to the box's draft. */
  const [prefill, setPrefill] = useState<{ text: string; bump: number; append: true } | null>(null);
  /* The line under the panel's box. Each line names the coordinator
     "Coordinator", as the panel's queue, its tab and its Agents row do,
     never by its handle, such as coord-general. */
  const [footLine, setFootLine] = useState<SendFootLine | null>(null);
  const [pick, setPick] = useState<FactoryStartPick>(DEFAULT_START_PICK);
  /* Whether the user's Claude Code takes Ultracode at any effort, as the
     start card's checks found; false until they answer. */
  const [flexibleUltracode, setFlexibleUltracode] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  /* The ask whose go a launch left unused. The next click launches it again
     with the pick its go recorded, so the picks stay frozen meanwhile. */
  const [held, setHeld] = useState<string | null>(null);
  /* Why the last click's launch started nothing, unless its go is held. The
     start card unmounts while the coordinator reads as starting, and its own
     note goes with it, so the panel keeps this one until the next click. */
  const [refused, setRefused] = useState<LaunchRefusal | null>(null);
  const [starting, setStarting] = useState(false);
  /* The start whose answer hasn't come, sent again with its request_id. */
  const pending = useRef<FactoryCoordinatorStartRequest | null>(null);
  /* A click in this chat started the coordinator, so focus may follow it. */
  const startedHere = useRef(false);
  const panel = useRef<HTMLDivElement>(null);
  const reconnecting = !serverOnline || streamDown;
  const loaded = view.load.status === 'loaded' ? view.load.coordinator : null;
  const session = loaded?.coordinator ?? null;
  const sessionId = session?.session_id ?? null;
  const sessionRow = writerSession(snapshot, sessionId);
  const harness = sessionRow?.harness;
  /* The picks start a coordinator. While one runs they are off and show
     what it runs, as its row says, or the panel's own pick before the row
     loads. */
  const shownPick = (session ? runningPick(sessionRow?.pick) : null) ?? supportedStartPick(pick, modelMeta, flexibleUltracode);
  const lines = loaded ? panelLines(loaded.started, loaded.replies) : [];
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
    if (!sessionId) return;
    setFootLine(null);
    let outcome: SendTypeOutcome;
    try {
      if (session?.state === 'stopped' && loaded?.lifecycle?.kind === 'coordinator_restart') {
        const resumed = await restartCoordinator(sessionId, projectId, loaded.lifecycle.note, text);
        if (resumed === 'opened') {
          view.reload();
          return Promise.reject(new Error());
        }
        if (resumed === 'failed') throw new Error();
        setFootLine({ kind: 'typed', state: 'typed' });
        view.reload();
        return;
      }
      outcome = await queue.type({ sessionId, box: 'dock', text });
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
  const canSend = (text: string) => Boolean(sessionId) && !reconnecting && Boolean(text.trim())
    && !(loaded?.lifecycle?.kind === 'coordinator_replace' && loaded.lifecycle.stage !== 'offer');

  /* The start card and its Start unmount once the coordinator runs. */
  useLayoutEffect(() => {
    if (!sessionId || !startedHere.current) return;
    startedHere.current = false;
    if (!focusLost()) return;
    /* The coordinator runs now, so focus goes to its box. */
    const field = panel.current?.querySelector<HTMLElement>('footer textarea');
    (field ?? panel.current)?.focus();
  }, [sessionId]);

  /* A go the Start box recorded and couldn't launch is this panel's held go:
     the start card's Start launches it again with its checks. */
  useEffect(() => {
    function adopt() {
      const start = heldCoordinatorStart(projectId);
      if (!start) return;
      pending.current = null;
      setRefused(null);
      setPick(start.pick);
      setHeld(start.askId);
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
      setHeld(stillHeld ? askId : null);
      setRefused(!result.ok && !stillHeld ? result.refusal : null);
      /* A go the Start box held is used, or refused for good. */
      if (!stillHeld) releaseCoordinatorStart(projectId, askId);
      return result;
    } finally {
      view.reload();
    }
  }

  /* The click's start runs to its launch even if the panel closes, since the
     sidecar may record the go before it answers and desktop main owns the
     launch: startCoordinator takes no abort signal. */
  const start: StartCoordinator = async (startPick, memory, _signal, action, shownChecks, codexCheckouts) => {
    startedHere.current = true;
    setStarting(true);
    setRefused(null);
    try {
      if (held) return await launch(held, startPick, action, shownChecks, codexCheckouts);
      if (action) throw new Error(failureMessage);
      const request = pending.current ?? { request_id: crypto.randomUUID(), project_id: projectId, pick: startPick, memory_level: memory };
      pending.current = request;
      const started = await startCoordinator(request);
      pending.current = null;
      if (started.kind === 'running') {
        view.reload();
        return null;
      }
      return await launch(started.receipt.proposal_ask_id, request.pick, undefined, shownChecks, codexCheckouts);
    } finally {
      setStarting(false);
    }
  };

  function changePick(next: FactoryStartPick) {
    pending.current = null;
    setRefused(null);
    setPick(next);
  }

  function retry() {
    /* The load error and its Retry give way to the loading state. */
    panel.current?.focus();
    view.retry();
  }

  /* The change card has its own place below, so it stays after its coordinator ends. */
  const ownAsks = session ? asks.filter(ask => ask.session_id === session.session_id
    && !isOneOf(COORDINATOR_LIFECYCLE_KINDS, ask.kind) && ask.kind !== 'work_item_change') : [];
  /* One card per ask: the answered copy from the snapshot's recent cards,
     which comes later in the list, takes the place of the one the stream closed. */
  const changeCards = [...new Map(asks.filter(ask => ask.kind === 'work_item_change' && ask.project_id === projectId)
    .map(ask => [ask.ask_id, ask])).values()].sort((a, b) => Date.parse(a.opened_at) - Date.parse(b.opened_at));
  const showReconnecting = reconnecting && view.load.status !== 'failed';

  return <div ref={panel} tabIndex={-1} role="region" aria-label={agent} className="flex h-full min-h-0 flex-col focus:outline-none">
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
    <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-[22px] py-4">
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
      {loaded && !session && <CoordinatorStartCard projectId={projectId} projectName={projectName} agent={agent}
        pick={pick} modelMeta={modelMeta} onOwnSignIn={pick.launch_mode === 'mindshub' && !held ? () => changePick({ ...pick, launch_mode: 'own_login' }) : undefined} onFlexibleUltracode={setFlexibleUltracode}
        ready={!reconnecting} dismissed={dismissed} onDismiss={() => setDismissed(true)}
        failureMessage={failureMessage} refused={refused} onStart={start} />}
      {session && loaded?.lifecycle && <CoordinatorLifecycleCard
        key={[loaded.lifecycle.ask_id, loaded.lifecycle.stage, loaded.lifecycle.note?.page_id].join('/')}
        card={loaded.lifecycle} storeKey={storeKey} harness={harness === 'claude_code' || harness === 'codex_tab' ? harness : null} projectId={projectId} agentName={session.name} onOpenPage={onOpenPage}
        disabled={reconnecting} onChanged={view.reload} />}
      {/* An ended coordinator's lines stay, under the start card. */}
      {lines.length > 0 && <ol aria-label={t('coordinator.messages')} className="m-0 flex list-none flex-col gap-3.5 p-0">
        {lines.map(line => line.kind === 'started'
          ? <li key={'started:' + line.start.ask_id} className="flex items-center gap-2 text-[12px] text-ink-3">
            <CirclePlay size={14} aria-hidden className="shrink-0" />
            <span>{t('coordinator.started', {
              agent: writer('writers.' + line.start.flow_agent, { defaultValue: line.start.flow_agent }),
              title: line.start.work_item_title,
            })}</span>
          </li>
          : <ReplyLine key={'reply:' + line.reply.id} reply={line.reply} sender={agent} />)}
      </ol>}
      {session && <>
        {lines.length === 0 && ownAsks.length === 0 && changeCards.length === 0
          && <p className="m-0 text-sm text-ink-3">{t('coordinator.noMessages')}</p>}
        {/* Every ask here is this coordinator's own, so its request to end
            names it by its kind, with a coordinator's lines. The panel is the
            Chat pill of the coordinator's own page, so its cards offer no
            Open the agent. */}
        {ownAsks.length > 0 && <FactoryAskCards asks={ownAsks} inAgentView onAnswer={answer} onOpenTerminal={openFactoryAgentTerminal}
          onOpenPage={onOpenPage} agentRow={() => ({ name: session.name, flow_agent: 'coordinator' })} />}
      </>}
      {/* A card's coordinator has ended once the panel runs another one or none, which the panel reads again as
          a coordinator ends, before the snapshot may list it as ended. */}
      {changeCards.map(card => <CoordinatorChangeCard key={card.ask_id} ask={card} onAnswer={answer} titleOf={titleOf} entries={entries}
        coordinatorEnded={(loaded !== null && card.session_id !== sessionId)
          || (snapshot !== null && !snapshot.sessions.some(row => row.session_id === card.session_id && row.group !== 'ended'))} />)}
    </div>
    <footer className="flex flex-col gap-2 px-[22px] pb-4 pt-2">
      <SendRecordList sessionId={sessionId} box="dock" agent={agent} className="max-h-[30vh] shrink-0 overflow-y-auto overscroll-contain" />
      <SendQueueList sessionId={sessionId} session={sessionRow} className="factory-send-queue--panel shrink-0" />
      <Composer placeholder={t('coordinator.placeholder')} canSend={canSend} onSend={send} prefill={prefill} hideMeta hideUsage
        draftKey={draftKey}
        modelControl={<span className="flex min-w-0 items-center justify-end gap-1">
          <StartPicks compact agent={agent} pick={shownPick} onChange={changePick}
            supported={factoryLaunch.supportsHostedClaude()} flexibleUltracode={flexibleUltracode}
            disabled={starting || held !== null || Boolean(session)} models={models} modelMeta={modelMeta} />
        </span>} />
      {/* Mounted throughout, so a screen reader hears the line when it comes. */}
      <p role="status" className={'m-0 text-xs empty:hidden ' + (footLine?.kind === 'typed' ? 'text-ink-3' : 'text-warning-text')}>
        {footLine && sendFootText(t, footLine, agent)}
      </p>
      {/* The picks start a coordinator. One that runs keeps its own, as the
          sidecar holds them, so the line says why they are off. */}
      {session && session.state !== 'stopped' && <p className="m-0 text-xs text-ink-3">{t('agent.chatView.composer.picksHeld', { agent })}</p>}
    </footer>
  </div>;
}

/* The start card, or its lone Start after Not now, with what holds the start.
   It mounts only while the project has no coordinator, so the checks before a
   launch, the memory reading and the project read run only then. */
function CoordinatorStartCard({ projectId, projectName, agent, pick, modelMeta, onOwnSignIn, onFlexibleUltracode, ready, dismissed, onDismiss, failureMessage,
  refused, onStart }: Pick<StartCatalog, 'modelMeta'> & {
  projectId: string;
  projectName: string;
  agent: string;
  /* The panel's picks, which a click sends as this launch can run them. */
  pick: FactoryStartPick;
  /* Hears whether the checks found a Claude Code that takes Ultracode at any
     effort, for the panel's picks. */
  onOwnSignIn?: () => void;
  onFlexibleUltracode: (flexible: boolean) => void;
  ready: boolean;
  dismissed: boolean;
  onDismiss: () => void;
  failureMessage: string;
  /* The panel's record of the last launch's refusal, which outlives this card. */
  refused: LaunchRefusal | null;
  onStart: StartCoordinator;
}) {
  const { t } = useTranslation('factory');
  const cardTitle = useId();
  // The coordinator's worktrees, at each repository's default branch, get no include copy.
  const launcher = useHostedStart({ projectId, flowAgent: 'coordinator', includeCopy: false, pick, modelMeta, ready, failureMessage, onStart });
  const { flexibleUltracode } = launcher;
  useLayoutEffect(() => { onFlexibleUltracode(flexibleUltracode); }, [flexibleUltracode, onFlexibleUltracode]);
  const noCoordinator = useRef<HTMLParagraphElement>(null);
  const loneStart = useRef<HTMLButtonElement>(null);
  const focusLoneStart = useRef(false);
  /* Not now removes the button that had focus. A disabled Start can't take
     it, as while a launch check refuses, so the line above it does. */
  useLayoutEffect(() => {
    if (!dismissed || !focusLoneStart.current) return;
    focusLoneStart.current = false;
    if (loneStart.current && !loneStart.current.disabled) loneStart.current.focus();
    else noCoordinator.current?.focus();
  }, [dismissed]);
  /* A warning lets the user start anyway, as on the Start box. */
  const startLabel = launcher.busy ? t('startBox.preparing')
    : launcher.gate === 'warned' ? t('launch.startAnyway') : t('coordinator.start');
  const startButton = (variant: 'primary' | 'default') => <Button ref={variant === 'default' ? loneStart : undefined} type="button"
    variant={variant} size="sm" disabled={!launcher.canStart || launcher.refusal?.code === 'setup_failed'}
    onClick={() => { void launcher.submit(); }}>
    {startLabel}
  </Button>;
  return <>
    <p ref={noCoordinator} tabIndex={-1} className="m-0 text-[13px] font-medium text-ink focus:outline-none">{t('coordinator.none')}</p>
    {dismissed ? <div>{startButton('default')}</div>
      : <section aria-labelledby={cardTitle} className="flex flex-col gap-1.5 rounded-card border border-solid border-line-2 bg-surface px-3.5 py-3">
        <h3 id={cardTitle} className="m-0 text-[13.5px] font-semibold text-ink">{t('coordinator.cardTitle', { project: projectName })}</h3>
        <p className="m-0 text-sm text-ink-2">{t('coordinator.cardBody')}</p>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {startButton('primary')}
          <Button type="button" variant="default" size="sm" disabled={launcher.busy}
            onClick={() => { focusLoneStart.current = true; onDismiss(); }}>
            {t('coordinator.notNow')}
          </Button>
        </div>
      </section>}
    {/* The start's notes, such as where the coordinator's permission prompts
       go, in the card's text rather than the panel's larger default. */}
    <div className="flex flex-col gap-2 text-sm text-ink-2 empty:hidden [&_p]:m-0">
      <HostedStartNotes start={launcher} agent={agent} onOwnSignIn={onOwnSignIn && (() => { launcher.reread(); onOwnSignIn(); })} />
      {/* This card's own note shows a refusal it saw; the panel's shows one
         that came after an earlier card unmounted. */}
      {refused && !launcher.refusal && !launcher.busy && <LaunchRefusalNote refusal={refused} agent={agent} harness={launcher.shownPick.harness} projectId={projectId} onOwnSignIn={onOwnSignIn} onRetry={launcher.canStart ? () => { void launcher.submit(); } : undefined} />}
    </div>
  </>;
}

/* A reply under the board's "Coordinator" label; its time and the sending
   coordinator's name show on hover and to a screen reader. */
function ReplyLine({ reply, sender }: { reply: FactoryCoordinatorReply; sender: string }) {
  const { t } = useTranslation('factory');
  const time = dateTitle(reply.sent_at, currentLocale());
  return <li className="flex max-w-[94%] flex-col gap-2">
    <p className="m-0 text-[12px] font-semibold text-ink-3" title={t('coordinator.replyFrom', { sender: reply.sender, time })}>
      {sender}<span className="sr-only"> {reply.sender} <time dateTime={reply.sent_at}>{time}</time></span>
    </p>
    {reply.subject && <p className="m-0 text-[13.5px] font-semibold text-ink">{reply.subject}</p>}
    <p className="m-0 whitespace-pre-wrap text-[13.5px] leading-normal text-ink-2">{reply.body}</p>
  </li>;
}
