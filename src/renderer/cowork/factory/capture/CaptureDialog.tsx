/*
 * Capture: the box C, ⇧C, the Library reader's To-do and a tray row's Make a
 * to-do open over the dimmed window. The user types a title, which reads
 * "tomorrow", "#<project>" and a ticket number as they type
 * (parseCaptureTitle), and picks a priority, a due date and a project. A pick
 * in a pill wins over the title's words. Add (↵) adds a Draft to-do; Start
 * work (⌘↵) adds it and opens the Start box on it. Esc closes the box and
 * keeps what it holds for the next plain C.
 */
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { ChevronDown } from 'lucide-react';
import { TODO_TEXT_MAX, FACTORY_SIGNED_IN_ACCOUNT_REQUIRED } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { Icon } from '../../components/ui/Icon';
import Input from '../../components/ui/Input';
import Kbd from '../../components/ui/Kbd';
import Menu from '../../components/ui/Menu';
import { Modal } from '../../components/ui/Modal';
import { shortcut, usesMacShortcuts } from '../../lib/shortcutLabel';
import { dueDayLabel, priorityLabel } from '../inbox/inboxLabels';
import { PriorityMark } from '../inbox/PriorityMark';
import { useNow } from '../inbox/useNow';
import { PRIORITIES } from '../keys/workItemActions';
import { pageGroup, pageWorkItemLabel, readPage, type PageSummary } from '../library/pages';
import { CalendarGlyph } from '../parts/glyphs';
import { requestTodoStart } from '../start/todoStart';
import { captureTodo, WorkItemRequestError } from '../workItems';
import { parseCaptureTitle, type CaptureProjectName, type CaptureTitleWord } from './captureTitle';
import {
  closeAnyCapture, closeCapture, keepCaptureDraft, readCaptureDraft, useCaptureOpening, type CaptureDraft, type CaptureOpening,
} from './captureStore';
import { useTodoAddedToast } from './todoAddedToast';
import './capture.css';

/** A project Capture can add a to-do to, as the Start box lists them. */
export interface CaptureProjectChoice {
  id: string;
  name: string;
  display_name?: string | null;
  display_label?: string | null;
}

export interface CaptureDialogProps {
  /** The account's store, which keeps the box's draft. */
  storeKey: string;
  projects: readonly CaptureProjectChoice[];
  /** The project the box starts on: the one on screen, else the default. */
  defaultProjectId: string | null;
  /** Opens a work item's page in the active pane, as a side bar row does. */
  onOpenItem: (id: string) => void;
}

/* The name a person reads for a project, as projectLabel (lib/projectLabel.js)
   reads it. */
function projectName(project: CaptureProjectChoice): string {
  return project.display_label || project.display_name || project.name;
}

/* The first line of `text` that holds more than spaces, trimmed. */
function firstLine(text: string | null | undefined): string {
  return (text ?? '').split(/\r\n|[\r\n]/).map(line => line.trim()).find(Boolean)?.slice(0, TODO_TEXT_MAX) ?? '';
}

/* What the box opens on: the draft kept for this opening when the box mounts
   again for it, else the kept draft for a plain C, else the opening's quote
   or note, fresh. */
function initialDraft(opening: CaptureOpening, kept: CaptureDraft | null): CaptureDraft {
  if (kept?.opening === opening.id) return kept;
  const seed = opening.seed;
  if (!seed?.quote && !seed?.note) {
    return kept ? { ...kept, opening: opening.id }
      : { opening: opening.id, title: '', quote: null, note: null, origin: null, sourceLabel: null, picks: {} };
  }
  const quote = seed.quote ? seed.quote.slice(0, TODO_TEXT_MAX) : null;
  const note = seed.note ? seed.note.slice(0, TODO_TEXT_MAX) : null;
  return {
    opening: opening.id, title: firstLine(quote ?? note), quote, note, origin: seed.origin ?? null,
    sourceLabel: seed.sourceLabel ?? null, picks: {},
  };
}

type Translate = (key: string, vars?: Record<string, unknown>) => string;

/* "From the finding Login flake · on Fix the flaky login test": the page a
   quote came from, by its kind, and its work item when it has one. */
function pageSource(t: Translate, page: Pick<PageSummary, 'kind' | 'title' | 'work_item_id' | 'work_item_title'>): string {
  const source = t('capture.source.pages.' + (pageGroup(page.kind) ?? 'other'), { title: page.title });
  const workItem = pageWorkItemLabel(page);
  return workItem ? t('capture.source.onWorkItem', { source, workItem }) : source;
}

/*
 * The words the title gave up, such as "tomorrow", drawn in the link ink
 * over the title field. The layer repeats the field's text with the field's
 * padding, border and font, and follows its scroll; the field's own text goes
 * clear while the layer shows, so the caret and the selection stay the
 * field's.
 */
function ReadWords({ field, text, words }: { field: RefObject<HTMLInputElement | null>; text: string; words: readonly CaptureTitleWord[] }) {
  const layer = useRef<HTMLDivElement>(null);
  const line = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const input = field.current;
    const box = layer.current;
    if (!input || !box) return undefined;
    const style = getComputedStyle(input);
    box.style.padding = style.padding;
    box.style.borderWidth = style.borderWidth;
    box.style.font = style.font;
    box.style.letterSpacing = style.letterSpacing;
    const follow = () => {
      if (line.current) line.current.style.transform = `translateX(${-input.scrollLeft}px)`;
    };
    follow();
    input.addEventListener('scroll', follow);
    return () => input.removeEventListener('scroll', follow);
  }, [field, text]);
  const parts: ReactNode[] = [];
  let at = 0;
  for (const word of words) {
    parts.push(text.slice(at, word.start), <span key={word.start} className="factory-capture__read">{text.slice(word.start, word.end)}</span>);
    at = word.end;
  }
  parts.push(text.slice(at));
  return <div ref={layer} aria-hidden="true" className="factory-capture__read-layer"><span ref={line}>{parts}</span></div>;
}

/* A pill's chevron, which says it opens a menu or a form. */
const PILL_CHEVRON = <Icon of={ChevronDown} size={12} className="factory-capture__chevron" />;

export function CaptureDialog(props: CaptureDialogProps) {
  const opening = useCaptureOpening();
  /* The box lives in Factory's view for one account. Leaving Factory, or a
     switch to another account, closes it as Esc does, and its draft stays
     for that account's next plain C. */
  useEffect(() => closeAnyCapture, []);
  return opening ? <CaptureForm key={opening.id} opening={opening} {...props} /> : null;
}

function CaptureForm({ opening, storeKey, projects, defaultProjectId, onOpenItem }: CaptureDialogProps & { opening: CaptureOpening }) {
  const { t } = useTranslation('factory');
  const { t: inbox, i18n } = useTranslation('factoryInbox');
  const now = useNow();
  const [draft, setDraft] = useState(() => initialDraft(opening, readCaptureDraft(storeKey)));
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [dueOpen, setDueOpen] = useState(false);
  const [dueDate, setDueDate] = useState('');
  const titleField = useRef<HTMLInputElement>(null);
  const showAdded = useTodoAddedToast(onOpenItem);

  /* The session keeps the box's draft as it changes, for the next plain C
     and for this box when it mounts again. */
  useEffect(() => { keepCaptureDraft(storeKey, draft); }, [storeKey, draft]);

  /* A Library page origin names its page in the line under the quote. */
  const sourcePage = draft.sourceLabel === null ? draft.origin?.page_id ?? null : null;
  useEffect(() => {
    if (!sourcePage) return;
    const controller = new AbortController();
    readPage(sourcePage, controller.signal).then(page => {
      if (!page || controller.signal.aborted) return;
      setDraft(current => current.origin?.page_id === sourcePage && current.sourceLabel === null
        ? { ...current, sourceLabel: pageSource(t, page) } : current);
    }, () => {});
    return () => controller.abort();
  }, [sourcePage, t]);

  /* The caret goes after the title the quote filled in. */
  useLayoutEffect(() => {
    const field = titleField.current;
    if (field) field.setSelectionRange(field.value.length, field.value.length);
  }, []);

  const names: CaptureProjectName[] = projects.flatMap(project => [
    { id: project.id, name: project.name }, { id: project.id, name: projectName(project) },
  ]);
  const parsed = parseCaptureTitle(draft.title, { projects: names, today: new Date(now) });
  const byId = (id: string | null | undefined) => (id ? projects.find(project => project.id === id) : undefined);
  const pickedProject = byId(draft.picks.projectId);
  const readProject = pickedProject ? undefined : byId(parsed.projectId);
  const project = pickedProject ?? readProject ?? byId(defaultProjectId) ?? null;
  const dueRead = draft.picks.due === undefined && parsed.due !== null;
  const due = draft.picks.due !== undefined ? draft.picks.due : parsed.due;
  const priority = draft.picks.priority ?? 0;
  const ready = !busy && parsed.title !== '' && project !== null;

  function close() {
    if (!running.current) closeCapture(opening);
  }

  async function submit(start: boolean) {
    if (running.current || !ready || !project) return;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      const item = await captureTodo({
        title: parsed.title, project_id: project.id, note: draft.note, quote: draft.quote, origin: draft.origin,
        priority, due, ticket_ref: parsed.ticketRef,
      });
      keepCaptureDraft(storeKey, null);
      running.current = false;
      closeCapture(opening);
      showAdded(item);
      if (start) requestTodoStart(item);
    } catch (failure) {
      running.current = false;
      setBusy(false);
      const code = failure instanceof WorkItemRequestError ? failure.code : null;
      if (code === 'origin_page_unknown') {
        /* The page the quote came from is gone, so the quote stays without
           its link, and Add again adds it. */
        setDraft(current => ({ ...current, origin: null }));
        setError(t('capture.errors.originPageUnknown'));
      } else if (code === FACTORY_SIGNED_IN_ACCOUNT_REQUIRED || (failure instanceof WorkItemRequestError && failure.status === 401)) {
        setError(t('capture.errors.signIn'));
      } else {
        setError(t('capture.errors.failed'));
      }
    }
  }

  /* ⌘↵ (Ctrl+↵ off a Mac) starts work from anywhere in the box. */
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.altKey || event.shiftKey) return;
    const command = usesMacShortcuts() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
    if (!command) return;
    event.preventDefault();
    void submit(true);
  }

  function pick(picks: CaptureDraft['picks']) {
    setDraft(current => ({ ...current, picks: { ...current.picks, ...picks } }));
  }

  function openDue(open: boolean) {
    setDueDate(due ?? '');
    setDueOpen(open);
  }

  const priorityName = priorityLabel(inbox, priority);
  const dueDay = due ? dueDayLabel(inbox, due, now, i18n.language) : null;
  const quote = draft.quote;
  const readWords = parsed.read.length > 0;
  return <Modal open size="sm" width="min(600px, 92vw)" ariaLabel={t('capture.title')} onClose={close} dismissible={!busy}
    initialFocus={titleField}>
    <div role="presentation" className="factory-capture" onKeyDown={onKeyDown}>
      <div className="factory-capture__head">
        <span className="factory-capture__title">{t('capture.title')}</span>
        <Kbd>C</Kbd>
        <span className="factory-capture__hint">{t('capture.escHint')}</span>
      </div>
      <div className="factory-capture__title-box">
        <Input ref={titleField} className={'factory-capture__field' + (readWords ? ' factory-capture__field--read' : '')}
          aria-label={t('capture.titleField')}
          placeholder={t('capture.placeholder')} value={draft.title} maxLength={TODO_TEXT_MAX} readOnly={busy}
          onChange={title => setDraft(current => ({ ...current, title }))}
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
            event.preventDefault();
            void submit(false);
          }} />
        {readWords && <ReadWords field={titleField} text={draft.title} words={parsed.read} />}
      </div>
      {(quote || draft.note) && <div className="factory-capture__source">
        {quote && <blockquote className="factory-capture__quote">{quote}</blockquote>}
        {draft.note && <p className="factory-capture__note">{draft.note}</p>}
        {draft.sourceLabel && <p className="factory-capture__from">{draft.sourceLabel}</p>}
      </div>}
      <div className="factory-capture__pills">
        <Menu ariaLabel={inbox('selection.priority')} align="start"
          trigger={<button type="button" className="factory-capture__pill" disabled={busy}
            aria-label={inbox('fields.priority') + ': ' + (priorityName ?? inbox('selection.noPriority'))}>
            <PriorityMark priority={priority} />{priorityName ?? t('capture.priority')}{PILL_CHEVRON}
          </button>}
          items={PRIORITIES.map(level => ({
            id: String(level),
            icon: <PriorityMark priority={level} />,
            label: level === 0 ? inbox('selection.noPriority') : inbox('priority.' + level),
            aria: { role: 'menuitemradio', 'aria-checked': level === priority },
            onClick: () => pick({ priority: level }),
          }))} />
        <button type="button" className="factory-capture__pill" disabled={busy} aria-expanded={dueOpen} data-read={dueRead || undefined}
          aria-label={inbox('selection.due') + ': ' + (dueDay ?? inbox('selection.setDue'))} onClick={() => openDue(!dueOpen)}>
          <Icon of={CalendarGlyph} size={12} className="factory-capture__calendar" />{dueDay ? t('capture.dueOn', { day: dueDay }) : t('capture.due')}{PILL_CHEVRON}
        </button>
        <Menu ariaLabel={t('capture.project')} align="start"
          trigger={<button type="button" className="factory-capture__pill" disabled={busy} data-read={readProject ? true : undefined}>
            {project ? t('capture.projectIs', { project: projectName(project) }) : t('capture.noProject')}{PILL_CHEVRON}
          </button>}
          items={projects.map(choice => ({
            id: choice.id,
            label: projectName(choice),
            aria: { role: 'menuitemradio', 'aria-checked': choice.id === project?.id },
            onClick: () => pick({ projectId: choice.id }),
          }))} />
      </div>
      {dueOpen && <form className="factory-capture__due" onSubmit={event => {
        event.preventDefault();
        if (!dueDate) return;
        pick({ due: dueDate });
        setDueOpen(false);
      }}>
        <Input type="date" size="sm" value={dueDate} onChange={setDueDate} aria-label={inbox('selection.due')} />
        <Button type="submit" size="sm" disabled={!dueDate}>{inbox('selection.apply')}</Button>
        {due && <Button size="sm" variant="subtle" onClick={() => { pick({ due: null }); setDueOpen(false); }}>
          {inbox('selection.clearDue')}</Button>}
      </form>}
      {error && <p role="alert" className="factory-capture__error">{error}</p>}
      <div className="factory-capture__foot">
        <Button size="sm" disabled={!ready} onClick={() => { void submit(true); }}>
          {t('capture.startWork')}<Kbd>{shortcut('↵')}</Kbd>
        </Button>
        <Button size="sm" variant="primary" disabled={!ready} onClick={() => { void submit(false); }}>
          {t('capture.add')}<Kbd>↵</Kbd>
        </Button>
      </div>
    </div>
  </Modal>;
}
