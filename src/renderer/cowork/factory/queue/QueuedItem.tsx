/*
 * The parts of a queued item that every view of the queue shares: the line
 * its hold reason shows, its actions (table 1.2 of the queue's rules, in
 * queueModel.ts), the line that says why its Send now stays off, the line
 * its latest action left, and the editors of its words. Each action goes to
 * desktop main through the window's send queue store, so the buttons wait,
 * and the outcome shows, in every view of the item at once.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Ellipsis } from 'lucide-react';
import { TRAY_NOTE_MAX_CHARS, type TraySendRowNote } from '../../../../shared/factory-contract';
import { KEY_ECHO_MS, type SendHoldReason, type SendQueueAction, type SendQueueActionOutcome } from '../../../../shared/factory-send-queue';
import type { InputHoldCause, ScreenBlocker, SendNowOff } from '../../../../shared/factory-tray';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { Icon } from '../../components/ui/Icon';
import Menu from '../../components/ui/Menu';
import { copyText } from '../../lib/clipboard';
import { cn } from '../../lib/cn';
import type { WatchCause } from '../inbox/inboxModel';
import { FAILURE_LINES, queueActions, reasonLine, REFUSAL_LINES, sendNowOffLine } from './queueModel';
import { useSendQueue, useSendQueueStore, type QueueNotice } from './sendQueueStore';
import './send-queue.css';

type Translate = (key: string, vars?: Record<string, unknown>) => string;

/* Runs an action on a queued item and answers its outcome, which never
   rejects. */
export type QueueAct = (action: SendQueueAction) => Promise<SendQueueActionOutcome>;

interface ReasonLineProps {
  reason: SendHoldReason;
  agent: string;
  /* Why Cowork watches the agent below full, from its row in the Inbox
     snapshot (writerWatchCause): null at full watch, with no cause, and for
     an agent the snapshot doesn't list. */
  watchCause: WatchCause | null;
  /* What desktop main's screen check saw when it held the item, if it did. */
  screen?: ScreenBlocker | null;
  /* The key counter's cause, for an input_not_clear hold it gave. */
  cause?: InputHoldCause | null;
  className?: string;
}

/* The line under a queued item that says why it waits (reasonLine). A watch
   line names the cause in the words the agent's Agents row shows, and a
   screen check's hold names what the check saw. */
export function ReasonLine({ reason, agent, watchCause, screen = null, cause = null, className }: ReasonLineProps) {
  const words = useReasonWords(reason, agent, watchCause, screen, cause);
  return <p className={cn('factory-send-queue__line', className)} data-reason={reason}>{words}</p>;
}

/* The words of ReasonLine's line, or null with no reason, for a view that
   puts them in a line of its own. */
export function useReasonWords(reason: SendHoldReason | null, agent: string, watchCause: WatchCause | null,
  screen: ScreenBlocker | null = null, holdCause: InputHoldCause | null = null): string | null {
  const { t } = useTranslation('factory');
  const { t: tAgents } = useTranslation('factoryAgents');
  if (!reason) return null;
  const cause = watchCause ? tAgents('watch.causes.' + watchCause) : undefined;
  return t(reasonLine(reason, watchCause, screen, holdCause), { agent, cause });
}

function noticeText(t: Translate, notice: QueueNotice, agent: string): string {
  switch (notice.kind) {
    case 'refused': return t(REFUSAL_LINES[notice.refusal], { agent });
    case 'failed': return t(FAILURE_LINES[notice.failure], { agent });
    case 'copied': return t('sendQueue.copied');
    case 'copy_failed': return t('sendQueue.copyFailed');
    case 'notes_unread': return t('sendQueue.notesUnread');
  }
}

/* The line the item's latest action left, in a live region that stays
   mounted, so a screen reader hears it when it comes. */
export function NoticeLine({ id, agent }: { id: string; agent: string }) {
  const { t } = useTranslation('factory');
  const { state } = useSendQueue();
  const notice = state.notices.get(id);
  return <p role="status" className={cn('factory-send-queue__notice', notice?.kind === 'copied' ? 'text-ink-2' : 'text-warning-text')}>
    {notice ? noticeText(t, notice, agent) : ''}
  </p>;
}

/* The line that says why an item's Send now stays off (sendNowOffLine): its
   words, and the id Send now names it by as its description, since a
   disabled button takes no focus or pointer. */
export interface OffLineWords {
  id: string;
  words: string;
}

/* The item's off line, which names the agent, or null where Send now is
   on, isn't offered, or the reason's own line says why it is off. The line
   for a recent key names KEY_ECHO_MS in seconds. */
export function useOffLine(agent: string, reason: SendHoldReason | null, screen: ScreenBlocker | null = null,
  cause: InputHoldCause | null = null, sendNowOff: SendNowOff | null = null): OffLineWords | null {
  const { t } = useTranslation('factory');
  const id = useId();
  const key = queueActions(reason, screen, cause, sendNowOff).sendNow ? sendNowOffLine(reason, screen, cause, sendNowOff) : null;
  return key ? { id, words: t(key, { agent, seconds: KEY_ECHO_MS / 1000 }) } : null;
}

/* The off line, on a row of its own, where the view puts it. */
export function OffLine({ line }: { line: OffLineWords | null }) {
  return line ? <p id={line.id} className="factory-send-queue__off">{line.words}</p> : null;
}

interface QueuedActionsProps {
  id: string;
  reason: SendHoldReason | null;
  screen?: ScreenBlocker;
  /* The key counter's cause, for an input_not_clear hold it gave. */
  cause?: InputHoldCause;
  /* What the item's latest check read that keeps Send now off. */
  sendNowOff?: SendNowOff;
  /* The item's off line (useOffLine), which the view shows with OffLine
     and Send now names as its description. */
  off: OffLineWords | null;
  /* The words Copy as Markdown copies, or null when they couldn't be read. */
  markdown: () => Promise<string | null>;
  onEdit?: () => void;
  /* The ⋯ button, which takes focus back when the editor that its Edit
     opened closes (useMoreButton), and when Send now or Send anyway leaves
     the item queued, since a button that is off while it runs loses focus. */
  moreButton: RefObject<HTMLButtonElement | null>;
  /* The view's own runner, as the tray's Sent tab reads its lists again
     after an action. Without it the action goes to the store alone. */
  act?: QueueAct;
}

/* The item's buttons: Send now or Send anyway, then a ⋯ menu with Copy as
   Markdown, Edit and, under a divider, Remove, so they fit one line at any
   width. Send now that a dialog or the item's latest check holds off names
   the item's off line as its description. While an action runs, the menu
   still opens and its items are off, since a ⋯ button that went off would
   lose the focus its menu hands back. */
export function QueuedActions({ id, reason, screen, cause, sendNowOff, off, markdown, onEdit, moreButton, act }: QueuedActionsProps) {
  const { t } = useTranslation('factory');
  const { store, state } = useSendQueue();
  const run = act ?? store.act;
  const busy = state.busy.has(id);
  const offered = queueActions(reason, screen ?? null, cause ?? null, sendNowOff ?? null);
  const more = t('sendQueue.actions.more');
  /* These buttons unmount while Cowork types, so the row's own ref finds the
     ⋯ button once the item is back. */
  function send(action: 'send_now' | 'send_anyway') {
    void run({ action, id }).then(() => focusIfLost(moreButton.current));
  }
  async function copy() {
    store.notice(id, null);
    const words = await markdown();
    if (words === null) store.notice(id, { kind: 'notes_unread' });
    else store.notice(id, await copyText(words) ? { kind: 'copied' } : { kind: 'copy_failed' });
  }
  const sendNow = offered.sendNow && (off
    ? <Button size="sm" disabled aria-describedby={off.id}>{t('sendQueue.actions.sendNow')}</Button>
    : <Button size="sm" disabled={busy || offered.sendNow === 'off'} onClick={() => send('send_now')}>
      {t('sendQueue.actions.sendNow')}
    </Button>);
  return <>
    {sendNow}
    {offered.sendAnyway && <Button size="sm" disabled={busy} onClick={() => send('send_anyway')}>
      {t('sendQueue.actions.sendAnyway')}
    </Button>}
    <Menu ariaLabel={more} tooltip={more}
      trigger={<Button ref={moreButton} icon size="sm" aria-label={more}><Icon of={Ellipsis} size={16} /></Button>}
      items={[
        offered.copy && { label: t('sendQueue.actions.copyMarkdown'), disabled: busy, onClick: () => { void copy(); } },
        onEdit && { label: t('sendQueue.actions.edit'), disabled: busy, onClick: onEdit },
        (offered.copy || Boolean(onEdit)) && { divider: true },
        { label: t('sendQueue.actions.remove'), danger: true, disabled: busy, onClick: () => { void run({ action: 'remove', id }); } },
      ]} />
  </>;
}

/* Focuses the element when focus fell to the page, as it does once the
   focused button unmounts or turns off. Focus the user moved elsewhere
   stays. */
export function focusIfLost(element: HTMLElement | null | undefined): void {
  const active = document.activeElement;
  if (!active || active === document.body || !active.isConnected) element?.focus();
}

/* The row's ⋯ button, whose menu holds Edit. It takes focus back when the
   item's editor closes on Save or Cancel, as those buttons unmount with the
   editor and focus would fall to the page. */
export function useMoreButton(editing: boolean) {
  const button = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(editing);
  useLayoutEffect(() => {
    const closed = wasEditing.current && !editing;
    wasEditing.current = editing;
    if (closed) focusIfLost(button.current);
  }, [editing]);
  return button;
}

/* Puts focus in the editor's first box when it opens. */
function useFocusOnOpen() {
  const first = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => { first.current?.focus(); }, []);
  return first;
}

/* Holds the item in desktop main's queue while its editor is open, so a
   release check can't type the words the user is changing. The hold ends
   when the editor closes, on Save, on Cancel, or when it unmounts. Save's
   edit goes before the hold ends. */
function useEditHold(id: string) {
  const store = useSendQueueStore();
  useEffect(() => {
    store.editing(id, true);
    return () => store.editing(id, false);
  }, [store, id]);
}

function EditorButtons({ busy, canSave, onSave, onCancel }: { busy: boolean; canSave: boolean; onSave: () => void; onCancel: () => void }) {
  const { t } = useTranslation('factory');
  return <div className="factory-send-queue__editor-actions">
    <Button size="sm" variant="primary" disabled={busy || !canSave} onClick={onSave}>{t('sendQueue.actions.save')}</Button>
    <Button size="sm" disabled={busy} onClick={onCancel}>{t('sendQueue.actions.cancel')}</Button>
  </div>;
}

interface TextEditorProps {
  id: string;
  /* The text desktop main holds for the item now. */
  text: string;
  agent: string;
  onDone: () => void;
  act?: QueueAct;
}

/* Edit on a text send. The box shows the item's text until the user types,
   and then the user's own words, whatever text a later snapshot brings.
   Save sends the words only when they differ, and the editor closes once
   desktop main took them; a refusal keeps it open with its line. */
export function QueuedTextEditor({ id, text, agent, onDone, act }: TextEditorProps) {
  const { t } = useTranslation('factory');
  const { store, state } = useSendQueue();
  const [draft, setDraft] = useState<string | null>(null);
  const field = useFocusOnOpen();
  useEditHold(id);
  const value = draft ?? text;
  const busy = state.busy.has(id);
  async function save() {
    if (draft === null || draft === text) {
      onDone();
      return;
    }
    const outcome = await (act ?? store.act)({ action: 'edit_text', id, text: draft });
    if (outcome.kind === 'edited') onDone();
  }
  return <div className="factory-send-queue__editor">
    <textarea ref={field} aria-label={t('sendQueue.textLabel', { agent })} value={value} onChange={event => setDraft(event.target.value)} />
    <EditorButtons busy={busy} canSave={Boolean(value.trim())} onSave={() => { void save(); }} onCancel={onDone} />
  </div>;
}

interface NotesEditorProps {
  id: string;
  /* The send's notes as the caller holds them now, in the send's order. */
  notes: readonly TraySendRowNote[];
  onDone: () => void;
  act?: QueueAct;
}

/* The words a note's box sends: null for an empty box, which leaves a
   highlight. */
function noteWords(value: string): string | null {
  return value.trim() ? value : null;
}

/* Edit on a tray send: each note's own words, under its quote, which stays.
   A box shows its note's words until the user types in it, and then the
   user's words, whatever words a later read brings; a note that leaves the
   send leaves the editor. Save sends the notes whose words the user
   changed, and the editor closes once desktop main took them. */
export function QueuedNotesEditor({ id, notes, onDone, act }: NotesEditorProps) {
  const { t } = useTranslation('factory');
  const { store, state } = useSendQueue();
  const [drafts, setDrafts] = useState<ReadonlyMap<string, string>>(new Map());
  const first = useFocusOnOpen();
  useEditHold(id);
  const busy = state.busy.has(id);
  const changed = notes.flatMap(note => {
    const draft = drafts.get(note.note_id);
    return draft !== undefined && noteWords(draft) !== note.note ? [{ noteId: note.note_id, note: noteWords(draft) }] : [];
  });
  async function save() {
    if (changed.length === 0) {
      onDone();
      return;
    }
    const outcome = await (act ?? store.act)({ action: 'edit_notes', id, notes: changed });
    if (outcome.kind === 'edited') onDone();
  }
  return <div className="factory-send-queue__editor">
    <ol className="factory-send-queue__notes">
      {notes.map((note, index) => {
        const quote = note.anchor.end_quote === null ? note.anchor.quote : `${note.anchor.quote}…${note.anchor.end_quote}`;
        return <li key={note.note_id} data-note-id={note.note_id}>
          <q className="factory-send-queue__quote">{quote}</q>
          <textarea ref={index === 0 ? first : undefined} aria-label={t('sendQueue.noteLabel', { number: index + 1 })}
            maxLength={TRAY_NOTE_MAX_CHARS} value={drafts.get(note.note_id) ?? note.note ?? ''}
            onChange={event => {
              const value = event.target.value;
              setDrafts(current => new Map(current).set(note.note_id, value));
            }} />
        </li>;
      })}
    </ol>
    <EditorButtons busy={busy} canSave onSave={() => { void save(); }} onCancel={onDone} />
  </div>;
}
