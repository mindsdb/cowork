import { createContext, useContext, useLayoutEffect, useMemo, useRef, type MouseEvent, type ReactNode } from 'react';
import type { EditorView } from '@codemirror/view';
import { currentLocale, useTranslation } from '../../../lib/i18n';
import { MarkdownContent } from '../../components/markdown/MarkdownContent';
import Button from '../../components/ui/Button';
import type { Translate } from '../inbox/inboxLabels';
import { useInboxSnapshot } from '../inbox/inboxSnapshot';
import { readRenderedSegments, type RenderedSegment, type TextRange } from './anchorResolver';
import type { MergedChanges } from './clashPlaces';
import type { PageVersion } from './pages';
import { suspectedWriter, useVersionLabels } from './versionLabels';
import { paintWords } from './wordChanges';

/* What a clash shows around the user's own lines: the line that says what
   happened, with its buttons, and the other side's column. clashView.tsx
   places them in the editor. */

/* What the clash's parts need from the page. They render inside the editor's
   React tree, so the page gives it to them through context. */
export interface ClashActions {
  /* The page's agent, which names the writer's `session` versions, and the
     writer's session. Another session's version names its own agent. */
  agent: string | null;
  writerSessionId: string | null;
  showDiff(): void;
  keepYours(id: string): void;
  takeTheirs(id: string): void;
}

export const ClashActionsContext = createContext<ClashActions | null>(null);

/* The other side's lines and how the column shows them. */
export interface OtherSide {
  /* The newer version, whose lines these are. */
  version: PageVersion;
  /* The lines without the blank ones at their end, or '' when that side
     deleted them or left only blank ones. */
  theirs: string;
  /* The column shows the text as written, because either side's lines are
     only part of something, such as a table's row, or the editor shows the
     page's Markdown. */
  asSource: boolean;
  /* The words that differ from the user's, as offsets in the text the
     column shows. */
  changed: readonly TextRange[];
}

function useNames() {
  const actions = useContext(ClashActionsContext);
  return useVersionLabels({ agent: actions?.agent ?? null, writerSessionId: actions?.writerSessionId ?? null });
}

/* What the newer version did to the rest of the page and to this paragraph. */
function clashWords(t: Translate, merged: MergedChanges): string {
  if (merged.kind !== 'sections') return t(`join.clash.${merged.kind}`);
  const { headings } = merged;
  const sections = new Intl.ListFormat(currentLocale(), { type: 'conjunction' }).format(headings);
  return t('join.clash.sections', { count: headings.length, sections });
}

/* The other side's lines of one clash, which describe its buttons: two open
   clashes have buttons with the same names. */
function theirsId(id: string): string {
  return `library-clash-theirs-${encodeURIComponent(id)}`;
}

export interface ClashLineProps {
  id: string;
  version: PageVersion;
  merged: MergedChanges;
  view: EditorView;
}

/* A press of the mouse on a button leaves the focus and the caret in the text. */
function leaveFocus(event: MouseEvent) {
  event.preventDefault();
}

/* The amber line over a clash: who saved the newer version while the user
   was typing, what of it is in the text, and the three ways on. It has no
   role of its own, since the page announces the clash in its status region.
   A press of the keyboard on a button that closes the clash gives the text the
   focus the button had. */
export function ClashLine({ id, version, merged, view }: ClashLineProps) {
  const { t } = useTranslation('factoryLibrary');
  const actions = useContext(ClashActionsContext);
  const sessions = useInboxSnapshot()?.sessions ?? [];
  const names = useNames();
  function savedWords(): string {
    switch (version.actor.kind) {
      case 'session':
      case 'auto': return t('join.saved.session', { writer: names.who(version), version: version.version });
      case 'external': {
        const writer = suspectedWriter(t, sessions, version);
        return writer === null
          ? t('join.saved.external', { version: version.version })
          : t('join.saved.externalSuspected', { writer, version: version.version });
      }
      case 'user': return t('join.saved.user', { version: version.version });
    }
  }
  function takeWords(): string {
    switch (version.actor.kind) {
      case 'session':
      case 'auto': return t('join.use.session', { writer: names.who(version) });
      case 'external': return t('join.use.external');
      case 'user': return t('join.use.user', { version: version.version });
    }
  }
  const about = { size: 'sm', onMouseDown: leaveFocus, 'aria-describedby': theirsId(id) } as const;
  return <div className="library-clash-line">
    <span>{t('join.line', { saved: savedWords(), clash: clashWords(t, merged) })}</span>
    {actions && <span className="library-clash-line__actions">
      <Button {...about} onClick={() => actions.showDiff()}>{t('join.showDiff')}</Button>
      <Button {...about} onClick={() => { actions.keepYours(id); view.focus(); }}>{t('join.keep')}</Button>
      <Button {...about} onClick={() => { actions.takeTheirs(id); view.focus(); }}>{takeWords()}</Button>
    </span>}
  </div>;
}

/* The heading over the user's column, whose id names the group around it. */
export function YourHead({ id }: { id: string }) {
  const { t } = useTranslation('factoryLibrary');
  return <div id={id} className="library-clash__head">{t('join.yours')}</div>;
}

/* The one text node of a column that shows its text as written. */
function sourceSegments(element: HTMLElement): RenderedSegment[] {
  const node = element.firstChild;
  return node?.nodeValue ? [{ node, nodeStart: 0, start: 0, length: node.nodeValue.length, atom: false }] : [];
}

export interface TheirColumnProps extends OtherSide {
  id: string;
  onLibraryLink?: (href: string) => void;
  view: EditorView;
}

/* The other side's column: the newer version's name over its lines, as the
   reader draws them or as written, with the words that differ marked. An
   image that loads in it changes its height, so the editor measures again. */
export function TheirColumn({ id, version, theirs, asSource, changed, onLibraryLink, view }: TheirColumnProps) {
  const { t } = useTranslation('factoryLibrary');
  const names = useNames();
  const column = useRef<HTMLDivElement>(null);
  const text = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!column.current || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => view.requestMeasure());
    observer.observe(column.current);
    return () => observer.disconnect();
  }, [view]);
  /* Each word the user types redraws the marks, and the lines stay. */
  const lines = useMemo<ReactNode>(
    () => (asSource ? theirs : <MarkdownContent text={theirs} reader onLibraryLink={onLibraryLink} />),
    [asSource, theirs, onLibraryLink],
  );
  useLayoutEffect(() => {
    if (!text.current) return;
    const segments = asSource ? sourceSegments(text.current) : readRenderedSegments(text.current).segments;
    return paintWords('library-clash-word', segments, changed);
  }, [asSource, theirs, changed]);
  function removedWords(): string {
    switch (version.actor.kind) {
      case 'session':
      case 'auto': return t('join.removed.session', { writer: names.who(version) });
      case 'external': return t('join.removed.external');
      case 'user': return t('join.removed.user', { version: version.version });
    }
  }
  const label = names.side(version);
  return <div ref={column} role="group" aria-label={label} className="library-clash__theirs">
    <div className="library-clash__head">{label}</div>
    {theirs
      ? <div ref={text} id={theirsId(id)} className={`library-clash__text${asSource ? ' library-clash__source' : ''}`}>{lines}</div>
      : <div id={theirsId(id)} className="library-clash__text library-clash__removed">{removedWords()}</div>}
  </div>;
}

export interface RemovedClashProps extends ClashLineProps, TheirColumnProps {}

/* A whole clash whose paragraph the user deleted. No line of the text is the
   user's side of it, so both columns are drawn here. */
export function RemovedClash({ id, merged, ...side }: RemovedClashProps) {
  const { t } = useTranslation('factoryLibrary');
  return <>
    <ClashLine id={id} version={side.version} merged={merged} view={side.view} />
    <div className="library-clash-removed">
      <div role="group" aria-label={t('join.yours')}>
        <div className="library-clash__head">{t('join.yours')}</div>
        <div className="library-clash__text library-clash__removed">{t('join.removed.you')}</div>
      </div>
      <TheirColumn id={id} {...side} />
    </div>
  </>;
}
