import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { TraySendRow, TraySendRowNote } from '../../../../shared/factory-contract';
import { currentLocale, useTranslation } from '../../../lib/i18n';
import { useConfirm } from '../../components/ConfirmModal';
import { MarkdownContent } from '../../components/markdown/MarkdownContent';
import Button from '../../components/ui/Button';
import Collapsible from '../../components/ui/Collapsible';
import { MoreMenu } from '../../components/ui/MoreMenu';
import { requestTrayStart } from '../start/pageUpdateStart';
import { agentNameOf } from '../agents/agentNames';
import { useInboxSnapshot } from '../inbox/inboxSnapshot';
import { stalledLine, threadReturnKey } from './sendStateWords';
import { trayAgentName } from './trayModel';
import type { ReaderTray } from './trayReader';
import type { FactoryCliVersions } from '../../../../shared/factory-cli';
import { clockTime, dateTitle } from '../inbox/inboxLabels';
import { useCliVersions } from '../useCliVersions';
import type { LibraryThread, ReaderThreads } from './threadModel';
import type { ThreadDrafts } from './threadDrafts';
import { ThreadComposer } from './ThreadComposer';
import { useSendStatus } from './useSendStatus';
import './tray.css';

export function ThreadReply({ text }: { text: string }) {
  return <MarkdownContent reader text={text} size="dense" />;
}

export function TrayStartAction({ send }: { send: TraySendRow }) {
  const { t } = useTranslation('factoryLibrary');
  const [confirm, confirmation] = useConfirm();
  const text = send.reply?.trim();
  if (send.state !== 'answered' || send.intent !== 'start_line' || !text) return null;
  const confirmReplace = () => confirm({ title: t('trayDelivery.replaceDraft'), destructive: true });
  return <>
    <Button size="sm" className="justify-self-start" onClick={() => requestTrayStart({ projectId: send.project_id, text, confirmReplace })}>
      {t('trayDelivery.start')}
    </Button>
    {confirmation}
  </>;
}

/* A passage a thread quotes, with the note the user wrote on it, if any. */
export type ThreadPassage = Pick<TraySendRowNote, 'note_id' | 'anchor' | 'note'>;

export interface SendThreadCardProps {
  sendId: string;
  passages: readonly ThreadPassage[];
  /* The text the send typed, shown in place of the passages. */
  message?: string | null;
  /* What sits between the passages and the reply, such as the Library's
     line for a stalled send. */
  status?: ReactNode;
  /* The name the reply goes under. */
  writer: string;
  reply: string | null;
  /* What follows the reply, such as the Library's version links. */
  children?: ReactNode;
}

/* A send's thread card: each passage it quotes, over the user's note, or
   the message the send typed, then the reply under its writer's name. The
   Library's margin quotes a send's first passage, and a work item's
   Activity quotes every passage the send carried. */
export function SendThreadCard({ sendId, passages, message = null, status, writer, reply, children }: SendThreadCardProps) {
  return <article tabIndex={-1} aria-label={passages[0]?.anchor.quote} data-send-thread={sendId} className="library-send-thread">
    {message !== null ? <ThreadReply text={message} /> : passages.map(({ note_id, anchor, note }) => <Fragment key={note_id}>
      <blockquote>{anchor.end_quote === null ? anchor.quote : `${anchor.quote}…${anchor.end_quote}`}</blockquote>
      {note && <p className="m-0">{note}</p>}
    </Fragment>)}
    {status}
    {reply && <div className="library-thread-answer">
      <strong>{writer}</strong>
      <ThreadReply text={reply} />
    </div>}
    {children}
  </article>;
}

function SavedVersion({ version, writer, onOpen }: {
  version: number | null;
  writer: string;
  onOpen: ReaderTray['onOpenVersion'];
}) {
  const { t } = useTranslation('factoryLibrary');
  return version === null ? null : <Button variant="link" className="justify-self-start" onClick={() => onOpen?.(version)}>
    {t('versions.saved', { writer, version })}
  </Button>;
}

type Passage = NonNullable<TraySendRow['passages']>[number];
interface PlacedSend {
  send: TraySendRow;
  first: Passage;
  /* Null when the resolver could no longer find the first passage. */
  top: number | null;
}

function SendThread({ thread: { send, first, top }, tray }: { thread: PlacedSend; tray: ReaderTray }) {
  const { t } = useTranslation('factory');
  const { t: library } = useTranslation('factoryLibrary');
  const [resolving, setResolving] = useState(false);
  const [failed, setFailed] = useState(false);
  async function resolve() {
    if (!tray.onResolveSend) return;
    setResolving(true);
    setFailed(false);
    try {
      setFailed(!await tray.onResolveSend(send.send_id));
    } finally {
      setResolving(false);
    }
  }
  const writer = trayAgentName(t, useInboxSnapshot(), send.session_id, send.agent_name);
  return <SendThreadCard sendId={send.send_id} passages={[{ note_id: first.note_id, anchor: first.anchor, note: null }]}
    writer={writer} reply={send.reply}
    status={(send.state === 'needs_attention' || send.state === 'finished_unanswered') &&
      <p data-stalled="" className={send.state === 'needs_attention' ? 'text-warning-text' : undefined}>
        {stalledLine(library, send, writer)}
      </p>}>
    <TrayStartAction send={send} />
    <SavedVersion version={send.answered_version} writer={writer} onOpen={tray.onOpenVersion} />
    {top === null && <Button variant="link" className="justify-self-start" onClick={() => tray.onOpenVersion?.(first.resolved_version)}>
      {library('history.version', { version: first.resolved_version })}
    </Button>}
    {failed && <p role="alert">{t('tray.failures.resolve')}</p>}
    {send.state !== 'resolved' && send.state !== 'sending' && tray.onResolveSend &&
      <Button size="sm" className="justify-self-end" disabled={!tray.connected || resolving} onClick={() => void resolve()}>
        {t('tray.sent.resolve')}
      </Button>}
  </SendThreadCard>;
}

export type PlacedThread = PlacedSend | PlacedComment;

interface PlacedComment {
  thread: LibraryThread;
  top: number | null;
  version: number;
  line: number | null;
  current: boolean;
}

interface ThreadPicker {
  picking: { thread: LibraryThread; saving?: boolean } | null;
  onPick?: (thread: LibraryThread | null) => void;
}

function cardId(row: PlacedThread) {
  return 'thread' in row ? row.thread.thread_id : row.send.send_id;
}

function isResolved(row: PlacedThread) {
  return 'thread' in row ? row.thread.state === 'resolved' : row.send.state === 'resolved';
}

type ThreadEntryRow = LibraryThread['entries'][number];

/* Entries in a row by one author, which the card draws under one avatar and
   byline. */
interface AuthorRun {
  author: string;
  entries: ThreadEntryRow[];
}

function authorRuns(entries: readonly ThreadEntryRow[]): AuthorRun[] {
  const runs: AuthorRun[] = [];
  for (const entry of entries) {
    const last = runs.at(-1);
    if (last?.author === entry.author) last.entries.push(entry);
    else runs.push({ author: entry.author, entries: [entry] });
  }
  return runs;
}

/* One author's run: the avatar and the byline with the first entry's time,
   then each entry's text in its own paragraph. */
function ThreadEntry({ run }: { run: AuthorRun }) {
  const { t } = useTranslation('factoryLibrary');
  const sessions = useInboxSnapshot()?.sessions ?? [];
  const user = run.author === 'user';
  const name = user ? t('margin.you') : agentNameOf(t, sessions, { name: run.author });
  const first = run.entries[0];
  return <div className="library-thread-entry">
    <span className="library-thread-avatar" data-agent={user ? undefined : ''} aria-hidden="true">
      {Array.from(name)[0]}
    </span>
    <div className="min-w-0">
      <div className="library-thread-byline">
        <strong>{name}</strong>
        <time dateTime={first.created_at} title={dateTitle(first.created_at, currentLocale())}>
          {clockTime(first.created_at, currentLocale())}
        </time>
      </div>
      <div className="library-thread-texts">
        {run.entries.map((entry, index) => user
          ? <p key={entry.created_at + ':' + index} className="m-0 whitespace-pre-wrap">{entry.text}</p>
          : <ThreadReply key={entry.created_at + ':' + index} text={entry.text} />)}
      </div>
    </div>
  </div>;
}

interface DeliveryProps {
  send: TraySendRow;
  actions: ReaderThreads;
  disabled: boolean;
  cli: FactoryCliVersions | null;
  run: (action: () => Promise<boolean>) => Promise<boolean>;
}

function ThreadDelivery({ send, actions, disabled, cli, run }: DeliveryProps) {
  const { t } = useTranslation('factoryLibrary');
  const { agent, holder, proposed, off, reopenBlocked, state } = useSendStatus(send, cli);
  const ended = proposed || actions.canTransfer?.(send) || (send.state === 'needs_attention' && send.reason === 'writer_ended');
  return <>
    <p role="status" className="m-0 text-xs text-ink-2">{state}</p>
    {ended && send.to !== 'coordinator' && proposed?.go !== 'used' && <>
      <p className="m-0 text-warning-text">{t('margin.moved', { agent })}</p>
      {off && <p className="m-0">{t((actions.coordinatorName ? 'traySent.reopenOff.' : 'traySent.reopenOffAlone.')
        + (off === 'branch_held' && !proposed?.held_by ? 'branch_held_unnamed' : off), { agent, holder })}</p>}
      <div className="library-thread-actions">
        {proposed && <Button size="xs" disabled={disabled || reopenBlocked}
          onClick={() => run(() => actions.reopenWriter(send.send_id))}>{t('traySent.reopen', { agent })}</Button>}
        <Button size="xs" disabled={disabled || !actions.coordinatorName || actions.coordinatorReplacing}
          onClick={() => run(() => actions.transfer(send.send_id))}>
          {disabled && actions.startingCoordinator ? t('pageView.startingCoordinator') : t('trayDelivery.transfer')}
        </Button>
      </div>
    </>}
  </>;
}

interface CommentCardProps extends ThreadPicker {
  drafts: ThreadDrafts;
  placed: PlacedComment;
  tray: ReaderTray;
  actions: ReaderThreads;
  sends: ReadonlyMap<string, TraySendRow>;
  cli: FactoryCliVersions | null;
}

function CommentCard({ drafts, placed, tray, actions, sends, cli, picking, onPick }: CommentCardProps) {
  const { t } = useTranslation('factoryLibrary');
  const { t: factory } = useTranslation('factory');
  const snapshot = useInboxSnapshot();
  const { thread, version, line, current } = placed;
  const { thread_id: id, anchor } = thread;
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const locked = useRef(false);
  const resolved = thread.state === 'resolved';
  const orphaned = thread.state === 'orphaned' || line === null;
  const choosing = picking?.thread.thread_id === id;
  const disabled = !tray.connected || !current || busy || Boolean(choosing && picking?.saving);
  const deliveries = thread.send_ids.flatMap(sendId =>
    thread.returned?.some(item => item.send_id === sendId) ? [] : sends.get(sendId) ?? []);
  const lastAttempt = useRef<string | null>(null);
  const [failedAttempt, setFailedAttempt] = useState<string | null>(null);
  const matchedVersion = thread.matched_version ?? anchor.version;
  const matchedLine = thread.matched_line ?? anchor.block_line;
  const placementChanged = thread.state === 'open' && version > matchedVersion && line !== matchedLine;
  const placementKey = placementChanged ? [thread.revision, version, line].join(':') : null;
  const savePlacement = () => line === null ? actions.change(thread, 'orphan', version) : actions.move(thread, version, line);
  useEffect(() => {
    /* A reply may be saving the page, and names the revision it started
       from, so a new place waits for it. */
    if (!tray.connected || !current || busy || !placementKey || lastAttempt.current === placementKey) return;
    if (line === null && tray.holdsOrphans) return;
    lastAttempt.current = placementKey;
    const save = line === null ? actions.change(thread, 'orphan', version) : actions.move(thread, version, line);
    void save.then(saved => { if (!saved) setFailedAttempt(placementKey); });
  }, [actions, thread, line, version, placementKey, current, busy, tray.connected, tray.holdsOrphans]);

  async function run(action: () => Promise<boolean>, showError = true) {
    if (disabled || locked.current) return false;
    locked.current = true;
    setBusy(true);
    setFailed(false);
    try {
      const ok = await action();
      setFailed(showError && !ok);
      return ok;
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  /* The card's two buttons are Resolve and, before it, Retry or Re-anchor. With both, Re-anchor goes in the ⋯ menu. */
  const unplaced = placementKey !== null && failedAttempt === placementKey;
  const reanchor = { label: t(choosing ? 'history.cancel' : 'margin.reanchor'), disabled: disabled || !onPick || thread.state !== 'orphaned',
    offReason: tray.connected ? busy ? factory('actionBusy') : t('margin.reanchorWaits') : factory('asks.reconnecting'),
    onClick: () => onPick?.(choosing ? null : thread) };

  return <SendThreadCard sendId={id} passages={[{ note_id: id, anchor, note: null }]} writer="" reply={null}>
    {authorRuns(thread.entries).map((run, index) =>
      <ThreadEntry key={run.entries[0].created_at + ':' + index} run={run} />)}
    {thread.returned?.map(item => <p key={item.send_id} role="status" className="m-0 text-xs text-warning-text">
      {factory(item.send_id === id ? 'tray.reasons.' + item.reason : threadReturnKey(item.reason),
        { agent: trayAgentName(factory, snapshot, sends.get(item.send_id)?.session_id ?? null, item.agent_name) })}
    </p>)}
    {deliveries.map(send => <Fragment key={send.send_id}>
      <SavedVersion version={send.answered_version} writer={trayAgentName(factory, snapshot, send.session_id, send.agent_name)} onOpen={tray.onOpenVersion} />
      <TrayStartAction send={send} />
      {!resolved && send.state !== 'resolved' && send.state !== 'answered' && send.state !== 'returned' &&
        <ThreadDelivery send={send} actions={actions} cli={cli} disabled={disabled || orphaned} run={run} />}
    </Fragment>)}
    {orphaned && <Button variant="link" className="justify-self-start" onClick={() => tray.onOpenVersion?.(anchor.version)}>
      {t('history.version', { version: anchor.version })}
    </Button>}
    {(failed || unplaced) &&
      <p role="alert" className="m-0 text-danger">{t('margin.failed')}</p>}
    {!resolved && !orphaned && line !== null &&
      <ThreadComposer drafts={drafts} thread={thread} actions={actions} version={version} line={line} disabled={disabled}
        run={action => run(action, false)} />}
    {choosing && <p role="status" className="m-0">{t('margin.pick')}</p>}
    {thread.resolve_wait && !resolved && <p className="m-0">{t('margin.resolveWait')}</p>}
    <div className="library-thread-actions">
      {resolved ? <Button size="xs" disabled={disabled} onClick={() => run(() => actions.change(thread, 'reopen', version))}>
        {t('margin.reopen')}
      </Button> : <>
        {unplaced ? <Button size="xs" disabled={disabled} onClick={() => run(savePlacement)}>{t('retry')}</Button>
          : orphaned && <Button size="xs" disabled={reanchor.disabled} onClick={reanchor.onClick}>{reanchor.label}</Button>}
        <Button size="xs" disabled={disabled || Boolean(thread.resolve_wait)}
          onClick={() => run(() => actions.change(thread, 'resolve', version))}>{factory('tray.sent.resolve')}</Button>
        <MoreMenu size="xs" items={[unplaced && orphaned && reanchor]} />
      </>}
    </div>
  </SendThreadCard>;
}

const GAP = 8;
/* How long an opened thread stays in view while the page above it lays
   out, unless the user scrolls, types or clicks first. */
const PIN_MS = 5000;
const STOP_EVENTS = ['wheel', 'keydown', 'pointerdown', 'touchstart'] as const;

/* The card's nearest ancestor that scrolls its overflow, or null. */
function scrollerOf(card: HTMLElement): HTMLElement | null {
  for (let node = card.parentElement; node; node = node.parentElement) {
    if (/^(auto|scroll)$/.test(getComputedStyle(node).overflowY)) return node;
  }
  return null;
}

/* Brings the card to the middle of the reader's own scroller, or a card
   taller than it to its top, and keeps it there while the page lays out:
   a page that opens from another view grows after the card first renders. Only that scroller moves, since
   scrollIntoView also scrolls the window's clipped frame. Without a
   scroller the card falls back to scrollIntoView. Returns the stop. */
function pinInView(card: HTMLElement): () => void {
  const scroller = scrollerOf(card);
  if (!scroller) {
    card.scrollIntoView({ block: 'center' });
    return () => undefined;
  }
  const center = () => {
    const offset = card.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    /* A card taller than the scroller shows from its top. */
    scroller.scrollTop += offset - Math.max(0, (scroller.clientHeight - card.offsetHeight) / 2);
  };
  center();
  if (typeof ResizeObserver !== 'function') return () => undefined;
  /* The page beside the card grows the scroller's children, and the
     margins that place the threads grow the card's own column. */
  const observer = new ResizeObserver(center);
  Array.from(scroller.children).forEach(child => observer.observe(child));
  for (let node = card.parentElement; node && node !== scroller; node = node.parentElement) observer.observe(node);
  const stop = () => {
    observer.disconnect();
    clearTimeout(timer);
    STOP_EVENTS.forEach(kind => scroller.removeEventListener(kind, stop));
  };
  const timer = setTimeout(stop, PIN_MS);
  STOP_EVENTS.forEach(kind => scroller.addEventListener(kind, stop, { passive: true }));
  return stop;
}

/* The margin is outside the page's Markdown body. A thread's words therefore
   never become candidates when another passage is placed. Cards flow down
   the margin if two passages are closer than the height of the first card. */
export function SendThreads({ threads, drafts, tray, picking, onPick }: ThreadPicker & {
  threads: readonly PlacedThread[]; drafts: ThreadDrafts; tray: ReaderTray;
}) {
  const cli = useCliVersions();
  const sends = new Map(tray.sends?.filter(send => send.page_id === tray.pageId).map(send => [send.send_id, send]));
  function card(row: PlacedThread) {
    if ('send' in row) return <SendThread key={cardId(row)} thread={row} tray={tray} />;
    return tray.threads && <CommentCard key={cardId(row)} drafts={drafts} placed={row} actions={tray.threads} tray={tray} sends={sends}
      cli={cli} picking={picking} onPick={onPick} />;
  }
  const { t } = useTranslation('factory');
  const rail = useRef<HTMLDivElement>(null);
  const cards = useRef<HTMLDivElement>(null);
  const { onThreadShown, stacksThreads = false } = tray;
  const lastTarget = useRef<ReaderTray['threadTarget']>(null);
  const unpin = useRef<() => void>(() => undefined);
  const anchored = threads.filter(thread => thread.top !== null && !isResolved(thread))
    .sort((a, b) => a.top! - b.top!);
  const orphaned = threads.filter(thread => thread.top === null && !isResolved(thread));
  const resolved = threads.filter(isResolved);
  /* A target opens "Resolved (N)" once, as the target comes or once its
     thread loads, if the thread is resolved then. A thread the user resolves
     later folds away, and the user may close the fold again. */
  const [resolvedOpen, setResolvedOpen] = useState(false);
  const [foldTarget, setFoldTarget] = useState<ReaderTray['threadTarget']>(null);
  const wanted = tray.threadTarget;
  const wantedThread = wanted && threads.find(thread => cardId(thread) === wanted.sendId ||
    ('thread' in thread && thread.thread.send_ids.includes(wanted.sendId)));
  const targetId = wantedThread && cardId(wantedThread);
  if (wanted && wantedThread && (foldTarget?.seq !== wanted.seq || foldTarget.sendId !== wanted.sendId)) {
    setFoldTarget(wanted);
    if (isResolved(wantedThread)) setResolvedOpen(true);
  }
  useLayoutEffect(() => {
    const holder = cards.current;
    if (!holder || stacksThreads) return;
    const children = Array.from(holder.children).filter((child): child is HTMLElement => child instanceof HTMLElement);
    function place() {
      let end = 0;
      for (const card of children) {
        const margin = Math.max(0, Number(card.dataset.top) - end);
        card.style.marginBlockStart = margin + 'px';
        end += margin + card.offsetHeight + GAP;
      }
    }
    place();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : null;
    children.forEach(child => observer?.observe(child));
    return () => observer?.disconnect();
  }, [threads, stacksThreads]);

  useLayoutEffect(() => {
    const target = tray.threadTarget;
    if (!target || (lastTarget.current?.seq === target.seq && lastTarget.current?.sendId === target.sendId)) return;
    const card = Array.from(rail.current?.querySelectorAll<HTMLElement>('[data-send-thread]') ?? [])
      .find(node => node.dataset.sendThread === targetId);
    if (!card) return;
    lastTarget.current = target;
    unpin.current();
    unpin.current = pinInView(card);
    card.focus({ preventScroll: true });
    onThreadShown?.();
  }, [tray.threadTarget, targetId, threads, onThreadShown]);
  useEffect(() => () => unpin.current(), []);
  return <div className="library-thread-margin" ref={rail}>
    <div className="library-thread-stack" ref={cards}>
      {anchored.map(thread => <div key={cardId(thread)} data-top={thread.top}>
        {card(thread)}
      </div>)}
    </div>
    {orphaned.length > 0 && <section className="library-thread-group">
      <h3>{t('tray.thread.changed')}</h3>
      {orphaned.map(card)}
    </section>}
    {resolved.length > 0 && <Collapsible variant="compact" title={t('tray.thread.resolved', { count: resolved.length })}
      open={resolvedOpen} onOpenChange={setResolvedOpen}>
      <div className="library-thread-group">
        {resolved.map(card)}
      </div>
    </Collapsible>}
  </div>;
}
