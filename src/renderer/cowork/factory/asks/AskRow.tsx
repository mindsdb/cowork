/*
 * The agent page and the work item page show each open ask or error as one
 * row above the Terminal: its kind, what it asks in one line, at most two
 * buttons, and a ⋯ menu for the rest. Details is the second button of a row
 * with one answer, and in the menu of a row with two. It opens a popup with
 * the whole card. The card's
 * body stays mounted while the popup is closed, in a holder the page never
 * shows, so its checks, picks and drafts live on and the row's buttons act
 * on the same state the popup shows.
 */
import { createPortal } from 'react-dom';
import { Children, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { ArrowRight, CircleAlert, CodeXml, FileText, ListChecks, MessageCircleQuestion, PenLine, Power, Shield, Undo2 } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import { ActionBar, shortcutHint, type ActionBarProps, type ActionSpec } from '../../components/ui/ActionBar';
import Button from '../../components/ui/Button';
import { MoreMenu, type MoreMenuItem } from '../../components/ui/MoreMenu';
import { Modal, ModalHeader } from '../../components/ui/Modal';
import { Tooltip } from '../../components/ui/Tooltip';
import { macShortcut, shortcut, shortcutAria, usesMacShortcuts } from '../../lib/shortcutLabel';
import { cn } from '../../lib/cn';
import type { StartState } from '../start/HostedStartComposer';
import { AskCardsInFull } from './askCardsInFull';
import type { AskKind } from './types';

/* The kind's icon in its row, as the boards draw them: a shield for a
   permission, an arrow for the next agent, the repository icon of Project
   settings' list (Ico.code) for an ask to add a repository, and the alert
   for an error. A stop that a skill declares takes a plan's icon, since it
   waits for an approval too. A kept card takes the icon of what it shows
   (shownKind), so a kept plan's row draws a plan's. */
const KIND_ICONS: Partial<Record<AskKind, typeof Shield>> = {
  permission: Shield,
  question: MessageCircleQuestion,
  plan_review: ListChecks,
  skill_stop: ListChecks,
  next_agent: ArrowRight,
  sign_off: PenLine,
  session_close: Power,
  repository_add: CodeXml,
};

export type AskRowTone = 'ask' | 'error';

/* A Send back's redo (`sentBack`) takes the send-back arrow, not the arrow
   the stage row draws between its steps. */
export function AskRowIcon({ kind, tone, pageQuestion = false, sentBack = false }: { kind?: AskKind; tone: AskRowTone; pageQuestion?: boolean; sentBack?: boolean }) {
  const Glyph = tone === 'error' ? CircleAlert : sentBack ? Undo2 : pageQuestion ? FileText : (kind && KIND_ICONS[kind]) || MessageCircleQuestion;
  return <Glyph aria-hidden size={15} className="factory-ask-row__icon" data-kind={tone === 'error' ? 'error' : kind} />;
}

export interface AskRowProps {
  tone: AskRowTone;
  icon: ReactNode;
  /* The kind's label, such as "Permission" or "Start Build?". */
  kind: string;
  /* What it asks, in one line. */
  text: ReactNode;
  /* The line's words in one run, where the line is laid out in parts, as a
     path drawn in two is. They name the row and its Details in the line's
     place, since Chromium puts a space at each part of such a line when it
     names an element from it. */
  label?: string;
  /* The whole line for hover, when the row cuts it. Without one, hover
     shows the line's own text, such as a permission's command. */
  title?: string;
  /** Additional row text, such as a plan estimate. */
  description?: string;
  /* The agent's reason, on a second line under the line and the buttons,
     cut with … when long, such as why an agent asks to add a repository. */
  reason?: string;
  /* A short state beside the buttons, such as "Start is off". */
  note?: ReactNode;
  /** A full-width explanation with its action, such as a held start's settings link. */
  supplement?: ReactNode;
  /* The row's answers and its other actions (AskButtons). */
  actions?: AskButtonsProps['actions'];
  actionsDescribedBy?: string;
  folding?: AskButtonsProps['folding'];
  children?: ReactNode;
  onDetails?: () => void;
  rowRef?: RefObject<HTMLDivElement | null>;
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  /* The card's identity attributes, so a row and a card find the same ask. */
  data?: Record<string, string | number | undefined>;
  /* The live region that announces the ask, which belongs where it shows. */
  live?: ReactNode;
}

export function AskRow({ tone, icon, kind, text, label, title, description, reason, note, supplement, actions, actionsDescribedBy, folding, children, onDetails, rowRef, onKeyDown, data, live }: AskRowProps) {
  /* The row reads as its kind and its line, such as "Permission Run touch
     probe.txt?", so rows of one kind stay apart. A line laid out in parts
     is named by its words in one run (label), which no one sees. */
  const id = useId();
  const lineName = label === undefined ? `${id}-text` : `${id}-label`;
  const textElement = useRef<HTMLSpanElement>(null);
  /* A line drawn from nodes, such as a permission's command as code, takes
     its own words as its hint, read as the hint opens. */
  const [ownWords, setOwnWords] = useState('');
  const describedBy = [description && id + '-description', reason && id + '-reason', supplement && id + '-supplement'].filter(Boolean).join(' ');
  /* The wrapper takes the keys of the row and its buttons, such as ⌘↵, as
     the card's wrapper does. */
  return <div role="presentation" onKeyDown={onKeyDown}>
    <div ref={rowRef} role="group" aria-labelledby={`${id}-kind ${lineName}`} aria-describedby={describedBy || undefined} tabIndex={-1} data-tone={tone} data-has-supplement={supplement ? '' : undefined}
      data-has-reason={reason ? '' : undefined} className="factory-ask-row" {...data}>
      {live}
      {icon}
      <span id={`${id}-kind`} className="factory-ask-row__kind">{kind}</span>
      {/* The whole line and description show on hover in the app's own
          hint, which opens beside them. A native title is drawn by macOS,
          which can put it at the window's top left, far from the row. The
          line's own words go in a fragment, which is never empty, so the
          Tooltip wraps the line from its first render and never mounts it
          again when the words arrive. A long command with no spaces breaks
          to fit the hint, and a command of several lines, such as a
          heredoc, keeps its lines and indents, as the native title did. */}
      <Tooltip content={title ?? <>{ownWords}</>} side="top" align="start" className="whitespace-pre-wrap break-words"
        onOpenChange={open => { if (open && title === undefined) setOwnWords(textElement.current?.textContent ?? ''); }}>
        <span ref={textElement} id={`${id}-text`} className="factory-ask-row__text">{text}</span>
      </Tooltip>
      {label !== undefined && <span id={`${id}-label`} hidden>{label}</span>}
      {description && <Tooltip content={description} side="top" align="start" className="break-words">
        <span id={`${id}-description`} className="factory-ask-row__description">{description}</span>
      </Tooltip>}
      {note}
      <AskButtons className="factory-ask-row__controls" actions={actions} describedBy={actionsDescribedBy} folding={folding} onDetails={onDetails}
        name={`${id}-kind ${lineName}`}>{children}</AskButtons>
      {reason && <Tooltip content={reason} side="top" align="start" className="break-words">
        <span id={`${id}-reason`} className="factory-ask-row__reason">{reason}</span>
      </Tooltip>}
      {supplement && <div id={`${id}-supplement`} className="factory-ask-row__supplement">{supplement}</div>}
    </div>
  </div>;
}

/** A row's button from its card's action, with its chord's hint, such as ⌘↵,
 * or Ctrl+↵ off a Mac. A tooltip in words, such as "Sign
 * off Plan and start Build", shows as the button's title. A primary's words end
 * in an ellipsis where the row is too narrow (ask-cards.css). A sign-off's
 * hand-off draws its primary with it too (HandOffActions). */
export function RowButton({ action, primary = false, describedBy }: { action: ActionSpec; primary?: boolean; describedBy?: string }) {
  return <Button size="sm" variant={primary ? 'primary' : action.tone === 'danger' ? 'danger' : 'default'} disabled={action.disabled}
    title={typeof action.tooltip === 'string' ? action.tooltip : undefined}
    aria-busy={action.busy || undefined} aria-keyshortcuts={action.shortcut} aria-describedby={describedBy} onClick={action.onClick}>
    <span className="min-w-0 truncate">{action.label}</span>{action.shortcut && <kbd aria-hidden="true" className="ml-1 text-xs opacity-75">{shortcutHint(action.shortcut)}</kbd>}
  </Button>;
}

export interface AskButtonsProps {
  /* The card's answers that the row takes too: the secondary, such as Deny,
     then the primary, such as Allow once. The rest are in the ⋯ menu. */
  actions?: Pick<ActionBarProps, 'secondary' | 'primary' | 'overflow'>;
  /* The row's own note that both answers describe, since the actions'
     `describedBy` names a line in Details. */
  describedBy?: string;
  /* An answer ahead of the others, which goes in the ⋯ menu where the row
     has no room for its words, as a hand-off's Revise does. */
  folding?: FoldingAnswer | null;
  /* Answers of the row's own, such as Answer, each a child of its own. */
  children?: ReactNode;
  onDetails?: () => void;
  /* The ids of the row's kind and line. "Details" and "More actions" alone
     would name several buttons on a page, so each name carries them, as
     "Details Permission Run touch probe.txt?". */
  name?: string;
  className?: string;
}

/** An answer drawn as `button`, or as `item` in the ⋯ menu of a row too narrow for it. */
export interface FoldingAnswer {
  button: ReactNode;
  item: MoreMenuItem;
}

/* The least room a folding answer keeps in the row, about "Revi…". */
const FOLDING_ROOM = 48;

/* The width of a primary's "⌘↵" in the app's font at 11px (ask-cards.css). */
const MAC_KEYS_WIDTH = 21.84;

const pixels = (length: string) => parseFloat(length) || 0;

/* What a button's width would gain with a Mac's "⌘↵" in place of its own
   key hint, shown or left out (useKeysGiveWay). Off a Mac "Ctrl+↵" is wider,
   and a row folds at the same width on every platform. */
function macKeysGain(button: Element): number {
  const keys = button.querySelector('kbd');
  if (!keys || usesMacShortcuts()) return 0;
  const { width } = keys.getBoundingClientRect();
  if (width > 0) return MAC_KEYS_WIDTH - width;
  /* A hint left out also takes away the space between it and the words. */
  return MAC_KEYS_WIDTH + pixels(getComputedStyle(keys).marginLeft) + pixels(getComputedStyle(keys.parentElement!).columnGap);
}

/* The least width a button of the row takes beside a folding answer: its own,
   but for the picks pill joined to a primary, which shortens to its floor
   (ask-cards.css). A folded row's pill goes under that floor, so this reads
   the floor and not the pill, and the row doesn't fold and unfold in turns. */
function leastWidth(button: Element): number {
  const width = button.getBoundingClientRect().width + macKeysGain(button);
  const picks = button.querySelector('.factory-ask__next-picks');
  return picks ? width - picks.getBoundingClientRect().width + pixels(getComputedStyle(button).getPropertyValue('--factory-ask-picks-floor')) : width;
}

/* The room `row` has for its folding answer beside its other buttons. `host`
   is the box around it, whose width the buttons don't set. */
function foldingRoom(row: Element, host: Element): number {
  const own = getComputedStyle(row);
  const around = getComputedStyle(host);
  const inside = host.clientWidth - pixels(around.paddingLeft) - pixels(around.paddingRight) - pixels(own.paddingLeft) - pixels(own.paddingRight);
  const others = [...row.children].filter(child => child.matches('.btn:not(.factory-ask__revise), .factory-ask__way-forward'));
  return others.reduce((room, button) => room - leastWidth(button) - pixels(own.columnGap), inside);
}

/* The box whose width the row's buttons don't set. The stage line's group is
   only as wide as its buttons, so there it is the line around it. */
function rowHost(row: HTMLElement | null): Element | null {
  return row?.closest('.factory-stage-row__line') ?? row?.parentElement ?? null;
}

const cutsWords = (words: Element) => words.scrollWidth > words.clientWidth;

/* How the line around the row lays out: its height, and which of its own
   words it cuts. */
function lineLayout(line: Element): string {
  const words = line.querySelectorAll('.factory-ask-row__text, .factory-ask-row__description, .factory-ask-row__note');
  return [line.clientHeight, ...[...words].map(cutsWords)].join();
}

/* Whether the row's key hints take room that its words need: a button cuts
   its words, or the line around the row, or the row itself where it has none,
   wraps or cuts words that a Mac's shorter "⌘↵" would leave as they are. */
function keysCrowd(row: HTMLElement): boolean {
  if ([...row.querySelectorAll('.btn .truncate, .factory-ask__next-picks-text')].some(cutsWords)) return true;
  const line = row.closest('.factory-ask-row, .factory-stage-row__line') ?? row;
  const own = lineLayout(line);
  const hints = [...row.querySelectorAll('kbd')].flatMap(keys => keys.firstChild instanceof Text ? [keys.firstChild] : []);
  const words = hints.map(hint => hint.data);
  for (const hint of hints) hint.data = macShortcut('↵');
  const onMac = lineLayout(line);
  hints.forEach((hint, index) => { hint.data = words[index]; });
  return own !== onMac;
}

/** Whether a row with a primary leaves out its key hints, which it does off a
 * Mac while "Ctrl+↵" crowds its words. The chord still works, and
 * aria-keyshortcuts still names it. */
export function useKeysGiveWay(row: HTMLElement | null): boolean {
  const [out, setOut] = useState(false);
  /* It measures again after every render, since a render can change the
     row's buttons or their words. */
  useLayoutEffect(() => {
    const host = rowHost(row);
    if (!row || !host || usesMacShortcuts()) return;
    /* Reads the row with its hints, then puts back the attribute React drew. */
    const measure = () => {
      const drawn = row.hasAttribute('data-keys-out');
      row.removeAttribute('data-keys-out');
      const crowded = keysCrowd(row);
      row.toggleAttribute('data-keys-out', drawn);
      setOut(crowded);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    for (const button of row.querySelectorAll('button')) observer.observe(button);
    return () => observer.disconnect();
  });
  return out;
}

/** How a row of buttons fits its width: whether it is too narrow for its
 * folding answer, and whether it leaves out its key hints. The ref goes on the
 * row. */
export function useRowFit(offered: boolean): { row: (row: HTMLElement | null) => void; folds: boolean; keysOut: boolean } {
  const [row, setRow] = useState<HTMLElement | null>(null);
  const [folds, setFolds] = useState(false);
  const keysOut = useKeysGiveWay(row);
  useLayoutEffect(() => {
    const host = rowHost(row);
    if (!offered || !row || !host) return;
    /* No layout to measure reads as 0, which is unknown, not narrow. */
    const measure = () => setFolds(host.clientWidth > 0 && foldingRoom(row, host) < FOLDING_ROOM);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    /* Each button, since a folded row's joined control keeps its width when
       its primary gets shorter, as when the app's font arrives. */
    for (const button of row.querySelectorAll('button')) observer.observe(button);
    return () => observer.disconnect();
  }, [row, offered]);
  return { row: setRow, folds: offered && folds, keysOut };
}

/** An ask's one line of buttons: at most two, but for a question's choices,
 * then a ⋯ menu. Details is the second button beside one answer, and in the
 * menu after two. */
export function AskButtons({ actions = {}, describedBy, folding, children, onDetails, name, className }: AskButtonsProps) {
  const { t } = useTranslation('factory');
  const id = useId();
  const { secondary, primary, overflow = [] } = actions;
  const own = Children.toArray(children);
  const detailsInMenu = [secondary, primary, folding, ...own].filter(Boolean).length >= 2;
  const { row, folds, keysOut } = useRowFit(Boolean(folding));
  return <div ref={row} data-folded={folds || undefined} data-keys-out={keysOut ? '' : undefined} className={cn('factory-ask__buttons', className)}>
    {!folds && folding?.button}
    {secondary && <RowButton action={secondary} describedBy={describedBy} />}
    {primary && <RowButton action={primary} primary={primary.tone !== 'danger'} describedBy={describedBy} />}
    {own}
    {onDetails && !detailsInMenu && <Button id={`${id}-details`} size="sm" className="factory-ask-row__details" onClick={onDetails}
      aria-labelledby={name && `${id}-details ${name}`}>{t('asks.rows.details')}</Button>}
    <MoreMenu id={`${id}-more`} labelledBy={name && `${id}-more ${name}`}
      items={[folds && folding?.item, overflow, onDetails && detailsInMenu && { id: 'details', label: t('asks.rows.details'), onClick: onDetails }]} />
  </div>;
}

/** The card's action row at the foot of Details, or nothing when the card has no buttons. */
export function DetailsActions({ actions }: { actions: ActionBarProps }) {
  if (!actions.primary && !actions.secondary) return null;
  return <ActionBar {...actions} menuSide="top" className="factory-ask-details__actions" />;
}

/** The platform's chord modifier: Cmd with no Ctrl on macOS (`mac`), and
 * Ctrl with no Cmd elsewhere, as Factory's other shortcuts read the platform. */
export function answerChord(event: KeyboardEvent<HTMLElement>, mac: boolean): boolean {
  return mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}

/** The chord alone on Enter, as a row's buttons take it: ⌘↵ where `mac`,
 * and Ctrl+Enter elsewhere. */
export function isRowKey(event: KeyboardEvent<HTMLElement>, mac: boolean): boolean {
  return !event.defaultPrevented && !event.nativeEvent.isComposing && event.key === 'Enter' && answerChord(event, mac)
    && !event.altKey && !event.shiftKey && !event.repeat;
}

/** The platform's chord alone on Enter, ⌘↵ or Ctrl+Enter, as a row's Start or primary button takes it. */
export function isRowStartKey(event: KeyboardEvent<HTMLElement>): boolean {
  return isRowKey(event, usesMacShortcuts());
}

/** Clicks the Start of the composer kept in a row's Details, so its checks,
 * picks and in-flight guard decide the Start, as ⌘↵ on the card does. While a
 * skill warning waits for the person's confirmation, it opens the checks with
 * `onReview` instead, since the row shows no warning. */
export function startFromRow({ state, content, onReview }: { state: StartState | null; content: HTMLElement; onReview: () => void }) {
  if (state?.canStart && state.confirms) onReview();
  else content.querySelector<HTMLButtonElement>('button[data-factory-start]')?.click();
}

/** A row's Start ⌘↵: the kept composer's Start, on while the composer can
    start. `label` names it in place of "Start", as "Start Plan again" on a
    Send back's redo. */
export function RowStartButton({ state, content, onReview, label }: {
  state: StartState | null; content: HTMLElement; onReview: () => void; label?: string;
}) {
  const { t } = useTranslation('factory');
  return <Button size="sm" variant="primary" aria-keyshortcuts={shortcutAria('Enter')} disabled={!state?.canStart}
    aria-busy={state?.busy || undefined} onClick={() => startFromRow({ state, content, onReview })}>
    <span className="min-w-0 truncate">{state?.busy ? t('startBox.preparing') : label ?? t('startBox.start')}</span><kbd aria-hidden="true" className="ml-1 text-xs opacity-75">{shortcut('↵')}</kbd>
  </Button>;
}

/** "Start is off", in red with its dot, as the boards draw it beside a row's Details. */
export function StartOffNote() {
  const { t } = useTranslation('factory');
  return <span className="factory-ask-row__off"><i aria-hidden="true" />{t('asks.rows.startOff')}</span>;
}

/**
 * The rows list: "N need you", then the rows in the order the caller
 * gives, errors first. Four rows show; a fifth makes the list scroll, with a
 * scrollbar that always shows (ask-cards.css).
 */
export function AskRows({ count, children }: { count: number; children: ReactNode }) {
  const { t } = useTranslation('factory');
  const list = useRef<HTMLDivElement>(null);
  /* With a fifth row, the list ends at the fourth row's foot, whatever the
     rows' heights, such as a repeated agent's row under its heading; with
     four or fewer, it takes them all. Before it measures, ask-cards.css caps
     it at four rows of the usual height. */
  useLayoutEffect(() => {
    const element = list.current;
    if (!element) return;
    const fit = () => {
      const rows = [...element.children].filter((child): child is HTMLElement => child instanceof HTMLElement && child.offsetParent !== null);
      const fourth = rows[3];
      element.style.maxHeight = rows.length > 4 && fourth ? `${fourth.offsetTop + fourth.offsetHeight + element.clientTop * 2}px` : 'none';
    };
    fit();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(fit);
    for (const child of element.children) observer.observe(child);
    return () => observer.disconnect();
  });
  if (count === 0) return null;
  return <section className="factory-ask-rows" aria-label={t('asks.rows.waiting', { count })}>
    <p className="factory-ask-rows__head"><b>{t('asks.rows.waiting', { count })}</b> <span>{t('asks.rows.order')}</span></p>
    <div ref={list} className="factory-ask-rows__list">{children}</div>
  </section>;
}

/**
 * A node that holds the card's body for as long as its row is mounted, so
 * the popup can show it without mounting it again. Its children render
 * through `createPortal`, and the node itself moves between the row's
 * hidden holder and the open popup.
 */
export function useKeptContent(): HTMLDivElement {
  const [node] = useState(() => {
    const element = document.createElement('div');
    element.className = 'factory-ask-details__content';
    return element;
  });
  return node;
}

/* The popup takes its content's height, up to the window's height less a 24 px margin above and below. */
const DETAILS_MAX_HEIGHT = 'calc(100dvh - 48px)';

export interface AskDetailsProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  /* Words beside the title on its baseline, such as who suggested a
     hand-off's picks. */
  aside?: ReactNode;
  subtitle?: ReactNode;
  /* The kept node from useKeptContent, and what renders into it. */
  content: HTMLDivElement;
  children: ReactNode;
  /* Where the focus goes as the popup opens, such as the card's Sign off
     when a row's Review and sign off opens it, or the note box when a row's
     Revise opens it. Without one, Modal's own first focus. */
  initialFocus?: () => HTMLElement | null;
}

/**
 * Details: the card's whole body in a popup, with × in its header. Esc
 * closes it too (Modal). While closed, the body waits in a hidden holder
 * beside the row.
 */
export function AskDetails({ open, onClose, title, aside, subtitle, content, children, initialFocus }: AskDetailsProps) {
  const holder = useRef<HTMLDivElement>(null);
  const titleId = useId();
  /* Closing moves the body back before the popup unmounts, so nothing in it
     unmounts with the popup. */
  useLayoutEffect(() => {
    if (!open && content.parentElement !== holder.current) holder.current?.appendChild(content);
  }, [open, content]);
  return <>
    <div ref={holder} hidden className="factory-ask-details__holder" />
    {/* A modal hides the stage from assistive technology, so its Details must show the refusal locally. */}
    {createPortal(<AskCardsInFull.Provider value={null}>{children}</AskCardsInFull.Provider>, content)}
    <Modal open={open} onClose={onClose} labelledBy={titleId} width="min(900px, 92vw)" maxHeight={DETAILS_MAX_HEIGHT} closesForSignInTab
      initialFocus={initialFocus && (() => initialFocus() ?? true)}>
      <ModalHeader id={titleId} title={<div className="factory-ask-details__head">
        <h2 className="factory-ask-details__title">{title}</h2>{aside}
      </div>} subtitle={subtitle} onClose={onClose} />
      <div className="factory-ask-details" ref={slot => { if (slot && open && content.parentElement !== slot) slot.appendChild(content); }} />
    </Modal>
  </>;
}
