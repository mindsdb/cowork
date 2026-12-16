import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { TraySendRow, TraySendRowNote } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import { useConfirm } from '../../components/ConfirmModal';
import { MarkdownContent } from '../../components/markdown/MarkdownContent';
import Button from '../../components/ui/Button';
import Collapsible from '../../components/ui/Collapsible';
import { requestTrayStart } from '../start/pageUpdateStart';
import { useInboxSnapshot } from '../inbox/inboxSnapshot';
import { stalledLine } from './sendStateWords';
import { trayAgentName } from './trayModel';
import type { ReaderTray } from './trayReader';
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

type Passage = NonNullable<TraySendRow['passages']>[number];
export interface PlacedThread {
  send: TraySendRow;
  first: Passage;
  /* Null when the resolver could no longer find the first passage. */
  top: number | null;
}

function SendThread({ thread: { send, first, top }, tray }: { thread: PlacedThread; tray: ReaderTray }) {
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
  const savedVersion = send.answered_version;
  const writer = trayAgentName(t, useInboxSnapshot(), send.session_id, send.agent_name);
  return <SendThreadCard sendId={send.send_id} passages={[{ note_id: first.note_id, anchor: first.anchor, note: null }]}
    writer={writer} reply={send.reply}
    status={(send.state === 'needs_attention' || send.state === 'finished_unanswered') &&
      <p data-stalled="" className={send.state === 'needs_attention' ? 'text-warning-text' : undefined}>
        {stalledLine(library, send, writer)}
      </p>}>
    <TrayStartAction send={send} />
    {savedVersion !== null && <button type="button" className="library-thread-version"
      onClick={() => tray.onOpenVersion?.(savedVersion)}>
      {library('versions.saved', { writer, version: savedVersion })}
    </button>}
    {top === null && <button type="button" className="library-thread-version" onClick={() => tray.onOpenVersion?.(first.resolved_version)}>
      {library('history.version', { version: first.resolved_version })}
    </button>}
    {failed && <p role="alert">{t('tray.failures.resolve')}</p>}
    {send.state !== 'resolved' && send.state !== 'sending' && tray.onResolveSend &&
      <Button size="sm" className="justify-self-end" disabled={!tray.connected || resolving} onClick={() => void resolve()}>
        {t('tray.sent.resolve')}
      </Button>}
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
export function SendThreads({ threads, tray }: { threads: readonly PlacedThread[]; tray: ReaderTray }) {
  const { t } = useTranslation('factory');
  const rail = useRef<HTMLDivElement>(null);
  const cards = useRef<HTMLDivElement>(null);
  const lastTarget = useRef<ReaderTray['threadTarget']>(null);
  const unpin = useRef<() => void>(() => undefined);
  const anchored = threads.filter(thread => thread.top !== null && thread.send.state !== 'resolved')
    .sort((a, b) => a.top! - b.top!);
  const orphaned = threads.filter(thread => thread.top === null && thread.send.state !== 'resolved');
  const resolved = threads.filter(thread => thread.send.state === 'resolved');
  /* A target opens "Resolved (N)" once, as the target comes or once its
     thread loads, if the thread is resolved then. A thread the user resolves
     later folds away, and the user may close the fold again. */
  const [resolvedOpen, setResolvedOpen] = useState(false);
  const [foldTarget, setFoldTarget] = useState<ReaderTray['threadTarget']>(null);
  const wanted = tray.threadTarget;
  const wantedThread = wanted && threads.find(thread => thread.send.send_id === wanted.sendId);
  if (wanted && wantedThread && (foldTarget?.seq !== wanted.seq || foldTarget.sendId !== wanted.sendId)) {
    setFoldTarget(wanted);
    if (wantedThread.send.state === 'resolved') setResolvedOpen(true);
  }
  useLayoutEffect(() => {
    const holder = cards.current;
    if (!holder) return;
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
  }, [threads]);

  useLayoutEffect(() => {
    const target = tray.threadTarget;
    if (!target || (lastTarget.current?.seq === target.seq && lastTarget.current?.sendId === target.sendId)) return;
    const card = Array.from(rail.current?.querySelectorAll<HTMLElement>('[data-send-thread]') ?? [])
      .find(node => node.dataset.sendThread === target.sendId);
    if (!card) return;
    lastTarget.current = target;
    unpin.current();
    unpin.current = pinInView(card);
    card.focus({ preventScroll: true });
  }, [tray.threadTarget, threads]);
  useEffect(() => () => unpin.current(), []);
  return <div className="library-thread-margin" ref={rail}>
    <div className="library-thread-stack" ref={cards}>
      {anchored.map(thread => <div key={thread.send.send_id} data-top={thread.top}>
        <SendThread thread={thread} tray={tray} />
      </div>)}
    </div>
    {orphaned.length > 0 && <section className="library-thread-group">
      <h3>{t('tray.thread.changed')}</h3>
      {orphaned.map(thread => <SendThread key={thread.send.send_id} thread={thread} tray={tray} />)}
    </section>}
    {resolved.length > 0 && <Collapsible variant="compact" title={t('tray.thread.resolved', { count: resolved.length })}
      open={resolvedOpen} onOpenChange={setResolvedOpen}>
      <div className="library-thread-group">
        {resolved.map(thread => <SendThread key={thread.send.send_id} thread={thread} tray={tray} />)}
      </div>
    </Collapsible>}
  </div>;
}
