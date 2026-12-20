/*
 * A to-do's page, which FactoryInboxMain opens in place of the work item page
 * for an item whose item_type is `todo`. Under the title, one row holds the
 * Priority and Due pills and "To-do · general · added Dec 5", then, at its
 * right, Mark done (E), Start work (S) and More, which holds Drop. Between
 * the title and that row, the project's coordinator's suggestion, when it
 * stored one, names the picks it suggested and its reason. A to-do
 * runs no agents, so the page has no agents, steps, cost or Close. The Note
 * card shows the to-do's note through the work item page's Description
 * (WorkItemDescription), so a `library:<page>#L42` link in it opens that page
 * at its line, then where the to-do came from; the line under the card says
 * what Start work does. Opening or reading the page again tells the
 * coordinator nothing: only Capture's Add and Start work ask it. Comments lists the to-do's comments, oldest first,
 * and adds one. While Cowork reconnects, the page keeps the to-do it last
 * loaded under the stale line; it has no empty state, since a to-do always
 * has its note.
 */
import { useHeldWhileHidden } from '../workspace/workspaceViewContext';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, MoreHorizontal } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import { WORK_ITEM_COMMENT_MAX, type WorkItemComment, type WorkItemSuggestion } from '../../../../shared/factory-contract';
import { modelLabel } from '../../lib/settingsTransform';
import { SafeCodeExternalLink } from '../../code/SafeCodeExternalLink';
import { wellFormed } from '../../components/markdown/markdownEditorText';
import Button from '../../components/ui/Button';
import { Icon } from '../../components/ui/Icon';
import Input from '../../components/ui/Input';
import Kbd from '../../components/ui/Kbd';
import Menu from '../../components/ui/Menu';
import { Tooltip } from '../../components/ui/Tooltip';
import { openFactoryAgentPage } from '../agent/agentPage';
import { agentTitle } from '../agents/agentsLabels';
import { followFactoryEvents } from '../followFactoryEvents';
import { usePageAction, useWorkItemActions } from '../keys/workItemActions';
import { WorkItemDescription, type OpenLibraryTab } from '../library/LibraryPage';
import { readPage, type PageDetail } from '../library/pages';
import { StateDot, standingDot } from '../parts';
import { StaleBar } from '../StaleBar';
import { addWorkItemComment, retryable, workItemComments, type WorkItemWithoutRepositories } from '../workItems';
import { dateTitle, dayLabel, dueDayLabel, stateLabel } from './inboxLabels';
import { staleLine, type StaleKeys } from './InboxLoadState';
import type { InboxAgent, InboxEntry } from './inboxModel';
import { workItemFileRead, type InboxLoad } from './useFactoryInbox';
import { useNow } from './useNow';
import { NoItemPage, type WorkItemPageProps } from './WorkItemPage';
import { DueEditor, PriorityEditor, PropertyEditorFailure, usePropertyEditor } from './WorkItemProperties';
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
  onBack?: WorkItemPageProps['onBack'];
  navigationActive?: boolean;
  visible?: boolean;
  connected?: boolean;
}

export function TodoPage({ entry, onBack, ...rest }: TodoPageProps) {
  const { t } = useTranslation('factoryInbox');
  const { load } = rest;
  /* Capture opens a to-do as it adds it, before the Inbox has read it. Until
     a snapshot newer than the one at hand when the page opened also leaves
     it out, the page waits for it rather than call it missing. */
  const [openedAt] = useState(() => load.snapshot?.as_of_seq ?? null);
  if (!entry) {
    const failed = load.failed && !load.snapshot;
    /* A read that left the dropped items out can't say the to-do is gone either. */
    const waiting = !load.snapshot || (openedAt !== null && load.snapshot.as_of_seq <= openedAt) || load.snapshot.left_out.includes('dropped');
    const title = load.loading ? t('load.loading') : failed ? t('todoPage.loadError')
      : waiting ? t('load.loading') : t('todoPage.missing');
    /* A failed read says so in one line with Retry and Back, in a card, as
       ST-Pages draws a page's load error. */
    if (failed) return <div className="factory-todo">
      <div className="factory-todo__failed-card">
        <p role="alert" className="factory-todo__failed">{title}</p>
        <div className="factory-todo__failed-actions">
          <Button size="sm" onClick={load.retry}>{t('load.retry')}</Button>
          {onBack && <Button size="sm" variant="subtle" onClick={onBack}>{t('workspace.back', { ns: 'factory' })}</Button>}
        </div>
      </div>
    </div>;
    return <NoItemPage title={title} load={load} onBack={onBack} />;
  }
  return <LoadedTodoPage entry={entry} {...rest} />;
}

function LoadedTodoPage({ entry, load, projectName, onOpenPage, onOpenAgent, navigationActive, visible, connected }:
  TodoPageProps & { entry: InboxEntry }) {
  const { t, i18n } = useTranslation('factoryInbox');
  const now = useNow();
  const noteId = useId();
  const { item } = entry;
  /* A kept page that another view hides reads nothing until it shows again. */
  const fileRead = useHeldWhileHidden(workItemFileRead(load, item.id, item.notes_page_id));
  const locale = i18n.language;
  const draft = item.state === 'draft';
  const meta = t('todoPage.meta', {
    project: projectName?.(item.project_id) ?? item.project_id, day: dayLabel(item.created_at, now, locale),
  });
  const suggestion = item.suggestion ?? null;
  return <article className="factory-todo" aria-label={item.title}>
    <WorkItemTitle item={item} navigationActive={navigationActive} onSaved={load.retry}
      meta={!draft && <span className="factory-wi-title__state" data-standing={entry.standing}>
        <StateDot state={standingDot(entry.standing)} />{stateLabel(t, entry, now, locale)}
      </span>} />
    {suggestion && <TodoSuggestion suggestion={suggestion} />}
    <TodoProperties item={item} meta={meta} navigationActive={navigationActive} actions={draft && <TodoActions id={item.id} live={load.live} />} />
    {load.stale && <div className="factory-todo__stale"><StaleBar>{staleLine(t, load, locale, TODO_STALE)}</StaleBar></div>}
    <div className="factory-todo__body select-text">
      <section className="factory-todo__note" aria-labelledby={noteId}>
        <h2 id={noteId} className="factory-todo__label">{t('todoPage.note')}</h2>
        {item.notes_page_id && <div className="factory-todo__note-text">
          <WorkItemDescription notesPageId={item.notes_page_id} fileRead={fileRead} onOpenPage={onOpenPage}
            navigationActive={navigationActive} visible={visible} connected={connected} agentsEdit={false} />
        </div>}
        <p className="factory-todo__source" title={dateTitle(item.created_at, locale)}>
          <TodoSource item={item} agents={load.snapshot?.sessions ?? []} onOpenPage={onOpenPage} onOpenAgent={onOpenAgent} />
        </p>
      </section>
      {/* Start work is a Draft's action, so only a Draft says what it does. */}
      {draft && <p className="factory-todo__hint">
        {suggestion ? t('todoPage.hintSuggested', { coordinator: t('writers.coordinator', { ns: 'factoryLibrary' }) }) : t('todoPage.hint')}</p>}
      <TodoComments key={item.id} id={item.id} />
    </div>
  </article>;
}

/* "Suggested by Coordinator: Small fix · Lean", naming only the picks the
   coordinator suggested, with its reason under it. */
function TodoSuggestion({ suggestion }: { suggestion: WorkItemSuggestion }) {
  const { t } = useTranslation('factoryInbox');
  const { t: factory } = useTranslation('factory');
  const picks = [
    suggestion.work_kind && factory('startBox.kindLabels.' + suggestion.work_kind),
    /* The model by its name in the Start box's menu, without the maker. */
    suggestion.model && modelLabel(suggestion.model).replace(/^Claude\s+/i, ''),
    suggestion.depth && t('todoPage.suggestion.depths.' + suggestion.depth),
  ].filter(Boolean).join(' · ');
  return <div className="factory-todo__suggestion">
    <p className="factory-todo__suggested">
      {t('todoPage.suggestion.by', { coordinator: t('writers.coordinator', { ns: 'factoryLibrary' }) })}
      {picks && <> <span className="factory-todo__suggested-picks">{picks}</span></>}
    </p>
    {suggestion.reason && <p className="factory-todo__suggestion-reason">{suggestion.reason}</p>}
  </div>;
}

/* A pill's chevron, which says it opens a menu or the Due calendar. */
const PILL_CHEVRON = <Icon of={ChevronDown} size={12} className="factory-todo__chevron" />;

/* The Priority and Due pills, which edit the to-do with the work item
   page's Properties editors, the "To-do · general · added Sat, Dec 12"
   line, with the full date and time on its hover, and `actions` at the
   row's right. P and D open the pills from the keyboard. */
function TodoProperties({ item, meta, navigationActive, actions }: {
  item: WorkItemWithoutRepositories; meta: string; navigationActive?: boolean; actions: ReactNode;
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
      <span className="factory-todo__meta" title={dateTitle(item.created_at, i18n.language)}>{meta}</span>
      {actions}
    </div>
    <PropertyEditorFailure editor={editor} />
  </div>;
}

/* A button's tip: its words, then its key. */
function KeyTip({ label, keyName }: { label: string; keyName: string }) {
  return <span className="inline-flex items-center gap-1.5">{label}<Kbd>{keyName}</Kbd></span>;
}

/* Mark done, Start work and More, which holds Drop and no Close, since Mark
   done ends a to-do. Each runs the action WorkItemLifecycleHost registers,
   the one E, S and the list's E run. That host's Mark done and Drop wait for
   the live stream, so while it is down both draw disabled, as the work item
   page's Close and Drop do, and their tips say what they wait for. */
function TodoActions({ id, live }: { id: string; live: boolean }) {
  const { t } = useTranslation('factoryInbox');
  const actions = useWorkItemActions();
  const markDone = t('todoPage.markDone');
  const startWork = t('todoPage.startWork');
  const more = t('todoPage.more');
  return <div className="factory-todo__actions">
    <Tooltip content={live ? <KeyTip label={markDone} keyName="E" /> : t('todoPage.markDoneWaits')}>
      <Button size="sm" disabled={!actions.markDone || !live} focusableWhenDisabled aria-keyshortcuts="E"
        onClick={() => actions.markDone?.(id)}>{markDone}</Button>
    </Tooltip>
    <Tooltip content={<KeyTip label={startWork} keyName="S" />}>
      <Button size="sm" variant="primary" disabled={!actions.start} aria-keyshortcuts="S" onClick={() => actions.start?.(id)}>{startWork}</Button>
    </Tooltip>
    <Menu ariaLabel={more} align="end"
      trigger={<button type="button" className="factory-todo__pill factory-todo__more" disabled={!actions.drop} aria-label={more}>
        <MoreHorizontal size={16} aria-hidden /></button>}
      items={[{ id: 'drop', label: t('keys.drop'), danger: true, disabled: !live, title: live ? undefined : t('lifecycle.dropWaits'),
        onClick: () => actions.drop?.([id]) }]} />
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
   Sat, Dec 12" with no origin; "Captured from Login flake, line 42, Dec 5",
   which opens the page at that line; "Captured from build-12's chat, today,
   9:02 PM", which opens the agent's tab; or "Captured from github.com, Dec
   5", which opens the address in the browser. A to-do the coordinator added
   says "Added by Coordinator, today, 9:02 PM". */
function TodoSource({ item, agents, onOpenPage, onOpenAgent }: {
  item: WorkItemWithoutRepositories;
  agents: readonly InboxAgent[];
  onOpenPage?: OpenLibraryTab;
  onOpenAgent?: WorkItemPageProps['onOpenAgent'];
}) {
  const { t, i18n } = useTranslation('factoryInbox');
  const now = useNow();
  const { origin } = item;
  const page = useOriginPage(origin?.page_id ?? null);
  const day = dayLabel(item.created_at, now, i18n.language);
  if (origin?.added_by === 'coordinator') {
    /* "Added by Coordinator from ENG-5784, today", with the ticket the
       coordinator gave as the to-do's source linked to it. */
    const coordinator = t('agents.coordinator');
    const source = item.sources[0];
    return source
      ? slotted(t('todoPage.source.coordinatorFrom', { coordinator, source: SOURCE_SLOT, day }),
        <SafeCodeExternalLink value={source.url} className="factory-todo__link">{source.ref}</SafeCodeExternalLink>)
      : t('todoPage.source.coordinator', { coordinator, day });
  }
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

/* The frame that says a comment was added to a to-do. */
const COMMENT_ADDED: ReadonlySet<string> = new Set(['work_item.comment_added']);

/*
 * "Comments 2", the to-do's comments, oldest first, each with its time, then
 * the one-line field that adds one with Enter. The list follows the window's
 * event stream (followFactoryEvents) and reads again when a comment is added
 * to the to-do, in this window or another, when the stream opens, and when
 * the store changes. A failed add keeps the text.
 */
function TodoComments({ id }: { id: string }) {
  const { t, i18n } = useTranslation('factoryInbox');
  const now = useNow();
  const errorId = useId();
  const [read, setRead] = useState<CommentsRead>({ comments: null, failure: null });
  const [attempt, setAttempt] = useState(0);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [addFailed, setAddFailed] = useState(false);
  const pending = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    workItemComments(id, controller.signal).then(
      comments => { if (!controller.signal.aborted) setRead({ comments, failure: null }); },
      cause => { if (!controller.signal.aborted) setRead(previous => ({ ...previous, failure: { retry: retryable(cause) } })); },
    );
    return () => controller.abort();
  }, [id, attempt]);
  useEffect(() => followFactoryEvents({
    kinds: COMMENT_ADDED,
    read: () => setAttempt(value => value + 1),
    onFrame: frame => { if (frame.workItemId === id) setAttempt(value => value + 1); },
  }), [id]);

  async function add() {
    const body = wellFormed(text.trim());
    if (!body || pending.current) return;
    pending.current = true;
    setSending(true);
    setAddFailed(false);
    try {
      const comment = await addWorkItemComment(id, body);
      setText('');
      setRead(previous => previous.comments === null || previous.comments.some(row => row.id === comment.id) ? previous
        : { ...previous, comments: [...previous.comments, comment] });
      /* The list reads again: a list that never loaded shows every comment
         rather than this one alone, and a read sent before the add, which
         would leave it out, gives way to this one. */
      setAttempt(value => value + 1);
    } catch {
      setAddFailed(true);
    } finally {
      pending.current = false;
      setSending(false);
    }
  }

  const { comments, failure } = read;
  return <section role="group" className="factory-todo-comments-section" aria-label={t('todoPage.comments')}>
    <h2 className="factory-todo__heading">
      {comments ? t('todoPage.commentsCount', { count: comments.length }) : t('todoPage.comments')}</h2>
    {failure && comments === null && <p role="alert" className="factory-wi-empty factory-wi-failed">
      {t('todoPage.commentsFailed')}
      {failure.retry && <Button size="sm" variant="subtle" onClick={() => setAttempt(value => value + 1)}>{t('load.retry')}</Button>}
    </p>}
    {comments && comments.length > 0 && <ol className="factory-todo-comments">
      {comments.map(comment => <li key={comment.id} className="factory-todo-comment">
        <p className="factory-todo-comment__body">{comment.body}</p>
        <time className="factory-todo-comment__time" dateTime={comment.created_at} title={dateTitle(comment.created_at, i18n.language)}>
          {dayLabel(comment.created_at, now, i18n.language)}
        </time>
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
