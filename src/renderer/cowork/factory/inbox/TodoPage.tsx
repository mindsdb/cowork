/*
 * A to-do's page, which FactoryInboxMain opens in place of the work item page
 * for an item whose item_type is `todo`. Under the title, one row holds the
 * Priority and Due pills and "To-do · general · added Mon", then, at its
 * right, Mark done (E), Start work (S) and More, which holds Drop. A to-do
 * runs no agents, so the page has no agents, steps, cost or Close. The Note
 * card shows the to-do's note through the work item page's Description
 * (WorkItemDescription), so a `library:<page>#L42` link in it opens that page
 * at its line, then where the to-do came from; the line under the card says
 * what Start work does. Comments lists the to-do's comments, oldest first,
 * and adds one. While Cowork reconnects, the page keeps the to-do it last
 * loaded under the stale line; it has no empty state, since a to-do always
 * has its note.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, MoreHorizontal } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import { WORK_ITEM_COMMENT_MAX, type WorkItemComment } from '../../../../shared/factory-contract';
import { SafeCodeExternalLink } from '../../code/SafeCodeExternalLink';
import { PageHeader } from '../../components/collection';
import { wellFormed } from '../../components/markdown/markdownEditorText';
import Button from '../../components/ui/Button';
import { Icon } from '../../components/ui/Icon';
import Input from '../../components/ui/Input';
import Kbd from '../../components/ui/Kbd';
import Menu from '../../components/ui/Menu';
import { Tooltip } from '../../components/ui/Tooltip';
import { openFactoryAgentPage } from '../agent/agentPage';
import { agentTitle } from '../agents/agentsLabels';
import { openFactoryStream } from '../factoryStream';
import { usePageAction, useWorkItemActions } from '../keys/workItemActions';
import { WorkItemDescription, type OpenLibraryTab } from '../library/LibraryPage';
import { readPage, type PageDetail } from '../library/pages';
import { StateDot, standingDot } from '../parts';
import { StaleBar } from '../StaleBar';
import { addWorkItemComment, workItemComments, type WorkItem } from '../workItems';
import { dayLabel, dueDayLabel, stateLabel } from './inboxLabels';
import { staleLine, type StaleKeys } from './InboxLoadState';
import type { InboxAgent, InboxEntry, InboxSnapshot } from './inboxModel';
import type { InboxLoad } from './useFactoryInbox';
import { useNow } from './useNow';
import type { WorkItemPageProps } from './WorkItemPage';
import { DueEditor, PriorityEditor, PropertyEditorForms, retryable, usePropertyEditor } from './WorkItemProperties';
import { WorkItemTitle } from './WorkItemTitle';
import './work-item-page.css';
import './todo-page.css';

/* The to-do page's own stale words: "Reconnecting… as of 10:41 PM". */
const TODO_STALE: StaleKeys = { asOf: 'todoPage.staleAsOf', lastLoaded: 'todoPage.stale' };

export interface TodoPageProps {
  /* The to-do's Inbox entry, or undefined before the Inbox has it. */
  entry: InboxEntry | undefined;
  load: InboxLoad;
  projectName?: (id: string) => string | undefined;
  onOpenPage?: OpenLibraryTab;
  onOpenAgent?: WorkItemPageProps['onOpenAgent'];
  navigationActive?: boolean;
  visible?: boolean;
  connected?: boolean;
}

export function TodoPage({ entry, ...rest }: TodoPageProps) {
  const { t } = useTranslation('factoryInbox');
  const { load } = rest;
  /* Capture opens a to-do as it adds it, before the Inbox has read it. Until
     a snapshot newer than the one at hand when the page opened also leaves
     it out, the page waits for it rather than call it missing. */
  const [openedAt] = useState(() => load.snapshot?.as_of_seq ?? null);
  if (!entry) {
    const failed = load.failed && !load.snapshot;
    const waiting = !load.snapshot || (openedAt !== null && load.snapshot.as_of_seq <= openedAt);
    const title = load.loading ? t('load.loading') : failed ? t('todoPage.loadError')
      : waiting ? t('load.loading') : t('todoPage.missing');
    /* A failed read says so in one line with Retry, as the agent page's
       Messages tab does. */
    if (failed) return <div className="factory-todo factory-todo--failed">
      <p role="alert" className="factory-todo__failed">{title}</p>
      <Button size="sm" onClick={load.retry}>{t('load.retry')}</Button>
    </div>;
    return <div className="w-full"><PageHeader title={title} /></div>;
  }
  return <LoadedTodoPage entry={entry} {...rest} />;
}

function LoadedTodoPage({ entry, load, projectName, onOpenPage, onOpenAgent, navigationActive, visible, connected }:
  TodoPageProps & { entry: InboxEntry }) {
  const { t, i18n } = useTranslation('factoryInbox');
  const now = useNow();
  const noteId = useId();
  const { item } = entry;
  const locale = i18n.language;
  const draft = item.state === 'draft';
  const meta = [t('state.todo'), projectName?.(item.project_id) ?? item.project_id,
    t('row.added', { day: dayLabel(item.created_at, now, locale) })].join(' · ');
  return <article className="factory-todo" aria-label={item.title}>
    <WorkItemTitle item={item} navigationActive={navigationActive} onSaved={load.retry}
      meta={!draft && <span className="factory-wi-title__state" data-standing={entry.standing}>
        <StateDot state={standingDot(entry.standing)} />{stateLabel(t, entry, now, locale)}
      </span>} />
    <TodoProperties item={item} meta={meta} navigationActive={navigationActive} actions={draft && <TodoActions id={item.id} />} />
    {load.stale && <div className="factory-todo__stale"><StaleBar>{staleLine(t, load, locale, TODO_STALE)}</StaleBar></div>}
    <div className="factory-todo__body select-text">
      <section className="factory-todo__note" aria-labelledby={noteId}>
        <h2 id={noteId} className="factory-todo__label">{t('todoPage.note')}</h2>
        {item.notes_page_id && <div className="factory-todo__note-text">
          <WorkItemDescription notesPageId={item.notes_page_id} fileRead={load.fileRead} onOpenPage={onOpenPage}
            navigationActive={navigationActive} visible={visible} connected={connected} agentsEdit={false} />
        </div>}
        <p className="factory-todo__source">
          <TodoSource item={item} agents={load.snapshot?.sessions ?? []} onOpenPage={onOpenPage} onOpenAgent={onOpenAgent} />
        </p>
      </section>
      <p className="factory-todo__hint">{t('todoPage.hint')}</p>
      <TodoComments key={item.id} id={item.id} snapshot={load.snapshot} />
    </div>
  </article>;
}

/* A pill's chevron, which says it opens a menu or a form. */
const PILL_CHEVRON = <Icon of={ChevronDown} size={12} className="factory-todo__chevron" />;

/* The Priority and Due pills, which edit the to-do with the work item
   page's Properties editors, the "To-do · general · added Mon" line, and
   `actions` at the row's right. P and D open the pills from the keyboard. */
function TodoProperties({ item, meta, navigationActive, actions }: {
  item: WorkItem; meta: string; navigationActive?: boolean; actions: ReactNode;
}) {
  const { t, i18n } = useTranslation('factoryInbox');
  const now = useNow();
  const editor = usePropertyEditor(item);
  usePageAction('priority', item.id, navigationActive, () => editor.open('priority'));
  usePageAction('due', item.id, navigationActive, () => editor.open('due'));
  const due = item.due ? t('row.due', { date: dueDayLabel(t, item.due, now, i18n.language) }) : t('selection.setDue');
  return <div className="factory-todo__props">
    <div className="factory-todo__line">
      <PriorityEditor editor={editor} className="factory-todo__pill" trailing={PILL_CHEVRON} />
      <DueEditor editor={editor} className="factory-todo__pill" label={due} trailing={PILL_CHEVRON} />
      <span className="factory-todo__meta">{meta}</span>
      {actions}
    </div>
    <PropertyEditorForms editor={editor} />
  </div>;
}

/* A button's tip: its words, then its key. */
function KeyTip({ label, keyName }: { label: string; keyName: string }) {
  return <span className="inline-flex items-center gap-1.5">{label}<Kbd>{keyName}</Kbd></span>;
}

/* Mark done, Start work and More, which holds Drop and no Close, since Mark
   done ends a to-do. Each runs the action WorkItemLifecycleHost registers,
   the one E, S and the list's E run. */
function TodoActions({ id }: { id: string }) {
  const { t } = useTranslation('factoryInbox');
  const actions = useWorkItemActions();
  const markDone = t('todoPage.markDone');
  const startWork = t('todoPage.startWork');
  const more = t('todoPage.more');
  return <div className="factory-todo__actions">
    <Tooltip content={<KeyTip label={markDone} keyName="E" />}>
      <Button size="sm" disabled={!actions.markDone} aria-keyshortcuts="E" onClick={() => actions.markDone?.(id)}>{markDone}</Button>
    </Tooltip>
    <Tooltip content={<KeyTip label={startWork} keyName="S" />}>
      <Button size="sm" variant="primary" disabled={!actions.start} aria-keyshortcuts="S" onClick={() => actions.start?.(id)}>{startWork}</Button>
    </Tooltip>
    <Menu ariaLabel={more} align="end"
      trigger={<button type="button" className="factory-todo__pill factory-todo__more" disabled={!actions.drop} aria-label={more}>
        <MoreHorizontal size={16} aria-hidden /></button>}
      items={[{ id: 'drop', label: t('keys.drop'), danger: true, onClick: () => actions.drop?.([id]) }]} />
  </div>;
}

/* Stands for the source in a translated line, so each language keeps its
   own word order around the link that takes its place. */
const SOURCE_SLOT = '\uFFFC';

function slotted(line: string, source: ReactNode): ReactNode {
  const [before, after = ''] = line.split(SOURCE_SLOT);
  return <>{before}{source}{after}</>;
}

/* "github.com" for a link's address, or the address itself when it doesn't parse. */
function urlHost(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

/* The Library page a to-do was captured from, for its title and project,
   or null while it reads, when it is gone, or when the read fails. */
function useOriginPage(pageId: string | null): PageDetail | null {
  const [read, setRead] = useState<{ pageId: string; page: PageDetail | null } | null>(null);
  useEffect(() => {
    if (!pageId) return undefined;
    const controller = new AbortController();
    readPage(pageId, controller.signal).then(
      page => { if (!controller.signal.aborted) setRead({ pageId, page }); },
      () => { if (!controller.signal.aborted) setRead({ pageId, page: null }); },
    );
    return () => controller.abort();
  }, [pageId]);
  return read?.pageId === pageId ? read.page : null;
}

/* Where the to-do came from, and the day it was added: "Captured with C,
   Mon" with no origin; "Captured from Login flake, line 42, Mon", which
   opens the page at that line; "Captured from build-12's chat, Mon", which
   opens the agent's tab; or "Captured from github.com, Mon", which opens the
   address in the browser. */
function TodoSource({ item, agents, onOpenPage, onOpenAgent }: {
  item: WorkItem;
  agents: readonly InboxAgent[];
  onOpenPage?: OpenLibraryTab;
  onOpenAgent?: WorkItemPageProps['onOpenAgent'];
}) {
  const { t, i18n } = useTranslation('factoryInbox');
  const now = useNow();
  const { origin } = item;
  const page = useOriginPage(origin?.page_id ?? null);
  const day = dayLabel(item.created_at, now, i18n.language);
  if (origin?.page_id) {
    const line = origin.line;
    const name = page && onOpenPage
      ? <button type="button" className="factory-todo__link" onClick={event => onOpenPage({
        id: page.page_id, title: page.title, projectId: page.project_id, line: line ?? undefined,
      }, event.metaKey || event.ctrlKey, page)}>{page.title}</button>
      : page?.title ?? t('todoPage.source.aPage');
    return slotted(line === null
      ? t('todoPage.source.from', { source: SOURCE_SLOT, day })
      : t('todoPage.source.fromLine', { source: SOURCE_SLOT, line, day }), name);
  }
  if (origin?.session_id) {
    const sessionId = origin.session_id;
    const agent = agents.find(row => row.session_id === sessionId);
    const open = (otherPane: boolean) => onOpenAgent
      ? onOpenAgent(sessionId, { terminal: false, otherPane }) : openFactoryAgentPage(sessionId);
    const name = agent
      ? <button type="button" className="factory-todo__link" onClick={event => open(event.metaKey || event.ctrlKey)}>{agentTitle(t, agent)}</button>
      : t('todoPage.source.anAgent');
    return slotted(t('todoPage.source.chat', { source: SOURCE_SLOT, day }), name);
  }
  if (origin?.url) {
    return slotted(t('todoPage.source.from', { source: SOURCE_SLOT, day }),
      <SafeCodeExternalLink value={origin.url} className="factory-todo__link">{urlHost(origin.url)}</SafeCodeExternalLink>);
  }
  return t('todoPage.source.key', { day });
}

/* The comments a read returned, null until a read lands, and how the last
   read failed. A failed read keeps the comments it had. */
interface CommentsRead {
  comments: WorkItemComment[] | null;
  failure: { retry: boolean } | null;
}

/* Whether a `factory-event` frame says a comment was added to the to-do `id`. */
function commentAddedTo(message: string, id: string): boolean {
  try {
    const frame: unknown = JSON.parse(message);
    return typeof frame === 'object' && frame !== null && 'kind' in frame && frame.kind === 'work_item.comment_added'
      && 'work_item_id' in frame && frame.work_item_id === id;
  } catch {
    return false;
  }
}

type StoreCursor = Pick<InboxSnapshot, 'epoch' | 'as_of_seq'>;

/*
 * Calls `onAdded` when the store's events say a comment was added to the
 * to-do `id`, in this window or another. The snapshot carries nothing a
 * comment changes, so the page follows the window's event stream itself,
 * from the Inbox snapshot at hand. A failed stream can hide a comment, so
 * the page follows again a second later and reads the comments once the
 * stream is back.
 */
function useCommentAdded(id: string, cursor: StoreCursor | null, onAdded: () => void) {
  const latest = useRef({ cursor, onAdded });
  useLayoutEffect(() => {
    latest.current = { cursor, onAdded };
  });
  const epoch = cursor?.epoch;
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const from = latest.current.cursor;
    if (epoch === undefined || from?.epoch !== epoch) return undefined;
    const stream = openFactoryStream(epoch, from.as_of_seq);
    let again: ReturnType<typeof setTimeout> | undefined;
    if (attempt > 0) stream.onopen = () => latest.current.onAdded();
    stream.onerror = () => {
      stream.close();
      again = setTimeout(() => setAttempt(value => value + 1), 1000);
    };
    stream.addEventListener('factory-event', event => {
      if (commentAddedTo(event.data, id)) latest.current.onAdded();
    });
    return () => {
      clearTimeout(again);
      stream.close();
    };
  }, [id, epoch, attempt]);
}

/*
 * "Comments 2", the to-do's comments, oldest first, each with its time, then
 * the one-line field that adds one with Enter. The list reads again when a
 * comment is added to the to-do, in this window or another, and on a new
 * store. A failed add keeps the text.
 */
function TodoComments({ id, snapshot }: { id: string; snapshot: StoreCursor | null }) {
  const { t, i18n } = useTranslation('factoryInbox');
  const now = useNow();
  const errorId = useId();
  const headingId = useId();
  const [read, setRead] = useState<CommentsRead>({ comments: null, failure: null });
  const [attempt, setAttempt] = useState(0);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [addFailed, setAddFailed] = useState(false);
  const pending = useRef(false);
  const epoch = snapshot?.epoch;

  useEffect(() => {
    const controller = new AbortController();
    workItemComments(id, controller.signal).then(
      comments => { if (!controller.signal.aborted) setRead({ comments, failure: null }); },
      cause => { if (!controller.signal.aborted) setRead(previous => ({ ...previous, failure: { retry: retryable(cause) } })); },
    );
    return () => controller.abort();
  }, [id, epoch, attempt]);
  useCommentAdded(id, snapshot, () => setAttempt(value => value + 1));

  async function add() {
    const body = wellFormed(text.trim());
    if (!body || pending.current) return;
    pending.current = true;
    setSending(true);
    setAddFailed(false);
    try {
      const comment = await addWorkItemComment(id, body);
      setText('');
      /* A list that never loaded reads again rather than show one comment as all of them. */
      if (read.comments === null) setAttempt(value => value + 1);
      setRead(previous => previous.comments === null || previous.comments.some(row => row.id === comment.id) ? previous
        : { ...previous, comments: [...previous.comments, comment] });
    } catch {
      setAddFailed(true);
    } finally {
      pending.current = false;
      setSending(false);
    }
  }

  const { comments, failure } = read;
  return <section role="group" className="factory-todo-comments-section" aria-labelledby={headingId}>
    <h2 className="factory-todo__heading"><span id={headingId}>{t('todoPage.comments')}</span>{comments && ' ' + comments.length}</h2>
    {failure && comments === null && <p role="alert" className="factory-wi-empty factory-wi-failed">
      {t('todoPage.commentsFailed')}
      {failure.retry && <Button size="sm" variant="subtle" onClick={() => setAttempt(value => value + 1)}>{t('load.retry')}</Button>}
    </p>}
    {comments && comments.length > 0 && <ol className="factory-todo-comments">
      {comments.map(comment => <li key={comment.id} className="factory-todo-comment">
        <p className="factory-todo-comment__body">{comment.body}</p>
        <time className="factory-todo-comment__time" dateTime={comment.created_at}>{dayLabel(comment.created_at, now, i18n.language)}</time>
      </li>)}
    </ol>}
    <form className="factory-todo-comment-form" onSubmit={event => {
      event.preventDefault();
      void add();
    }}>
      <Input value={text} maxLength={WORK_ITEM_COMMENT_MAX} enterKeyHint="send"
        readOnly={sending} aria-busy={sending || undefined} aria-label={t('todoPage.addComment')} placeholder={t('todoPage.addComment')}
        aria-invalid={addFailed || undefined} aria-describedby={addFailed ? errorId : undefined}
        onChange={setText}
        onKeyDown={event => {
          /* The form's Enter adds; a held key or a composing one adds nothing. */
          if (event.key === 'Enter' && (event.repeat || event.nativeEvent.isComposing)) event.preventDefault();
        }} />
      {addFailed && <p id={errorId} role="alert" className="factory-todo-comment-form__error">{t('todoPage.commentFailed')}</p>}
    </form>
  </section>;
}
