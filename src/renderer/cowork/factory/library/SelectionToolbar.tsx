/*
 * The toolbar at a selection on a Library page, in the reader and in the
 * editor: the text formats where the page can be edited, then Highlight,
 * Note, Comment and, under ⋯, To-do and, on a work item's findings, New
 * session. It sits under the selection, or above
 * it where the view has no room under it. A press on it keeps the selection,
 * which its buttons act on. It is one Tab stop: the arrow keys, Home and End
 * move along it.
 */
import { useCallback, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { Bold, ChevronDown, Code, Italic, Link, List, Type } from 'lucide-react';

import { useTranslation } from '../../../lib/i18n';
import { FormatHint } from '../../components/markdown/FormatHint';
import type { MarkdownFormat, TextStyle } from '../../components/markdown/markdownCommands';
import { FORMAT_KEYS, TEXT_STYLES } from '../../components/markdown/markdownCommands';
import Button from '../../components/ui/Button';
import { Icon } from '../../components/ui/Icon';
import Kbd from '../../components/ui/Kbd';
import Menu from '../../components/ui/Menu';
import { MoreMenu, type MoreMenuItem } from '../../components/ui/MoreMenu';
import { Tooltip } from '../../components/ui/Tooltip';
import { useKeysGiveWay } from '../../components/ui/useKeysGiveWay';
import { useElementWidthOf } from '../../hooks/useElementWidth';
import { shiftShortcut, shiftShortcutAria, usesMacShortcuts } from '../../lib/shortcutLabel';
import { visibleBand } from '../../lib/visibleBand';
import { useToolbarKeys } from './useToolbarKeys';

/* The letters the selection's actions take with Cmd and Shift, or Ctrl and
   Shift off macOS. */
export const SELECTION_KEYS = { highlight: 'H', note: 'N', todo: 'C' } as const;
export type SelectionAction = keyof typeof SELECTION_KEYS;
export const SELECTION_ACTIONS: readonly SelectionAction[] = ['highlight', 'note', 'todo'];

/* The selection's box, in the coordinates of the container that scrolls. */
export interface SelectionBox {
  top: number;
  bottom: number;
  left: number;
}

/* The formats the toolbar's buttons run, in the board's order. */
const FORMAT_BUTTONS = [
  { format: 'bold', icon: Bold }, { format: 'italic', icon: Italic }, { format: 'code', icon: Code },
  { format: 'link', icon: Link }, { format: 'bulletedList', icon: List },
] as const;
export type ToolbarFormat = typeof FORMAT_BUTTONS[number]['format'];

export interface SelectionFormats {
  /* The formats a press would take off. */
  pressed: ReadonlySet<MarkdownFormat>;
  /* The style of the selected lines, or null for a mix. */
  style: TextStyle | 'bulletedList' | null;
  onFormat: (format: ToolbarFormat) => void;
  onStyle: (style: TextStyle) => void;
}

interface SelectionToolbarProps {
  at: SelectionBox;
  /* The element the toolbar scrolls with, whose view it stays inside. */
  container: HTMLElement | null;
  /* Absent where the page can't be edited. */
  formats?: SelectionFormats;
  onHighlight: () => void;
  onNote: () => void;
  onComment?: () => void;
  onTodo: () => void;
  /* New session, where the page is a work item's findings (useNewSessionItem). */
  newSession?: MoreMenuItem | null;
  /* ⋯ opens. */
  onMore?: () => void;
  /* Puts focus back in the page's text: Esc, and a closed Text menu. */
  onLeave: () => void;
  /* Why the last action made nothing. */
  alert?: string | null;
  /* While the user picks new words for a thread or a comment, the toolbar
     holds only Attach here and Cancel. */
  picking: boolean;
  saving?: boolean;
  failed?: boolean;
  onAttach: () => Promise<void>;
  onCancel: () => void;
}

const GAP = 6;

/* Where a box of this size goes: under the selection, over it when only that
   side fits in the view, and inside the view's edge when neither does, as
   beside a selection longer than the view. */
export function placeAtSelection(at: SelectionBox, size: { width: number; height: number },
  view: { top: number; height: number; width: number }, gap = GAP): { top: number; left: number } {
  const under = at.bottom + gap;
  const over = at.top - gap - size.height;
  const lowest = view.height === 0 ? Infinity : view.top + view.height - size.height;
  return {
    top: under <= lowest ? Math.max(under, view.top) : over >= view.top ? over : Math.max(view.top, lowest - GAP),
    left: Math.max(0, view.width === 0 ? at.left : Math.min(at.left, view.width - size.width - GAP)),
  };
}

/* Under this width the toolbar takes the smaller buttons, so it keeps one row
   in a card of a 1,440px window. library-page.css drops its key hints and
   its gaps at the same width. */
const NARROW_COLUMN = 600;

/* The part of the container that shows, in the coordinates it scrolls. A
   height of 0 says the container isn't laid out, or nothing clips it. */
function viewOf(container: HTMLElement | null): { top: number; height: number; width: number } {
  if (!container) return { top: 0, height: 0, width: 0 };
  const { top, bottom } = visibleBand(container);
  if (!Number.isFinite(bottom)) return { top: 0, height: 0, width: container.clientWidth };
  return { top: top - container.getBoundingClientRect().top + container.scrollTop, height: bottom - top, width: container.clientWidth };
}

/* Puts a box, the toolbar or the note box, at the selection in the part of
   the container that shows. */
export function placeBox(box: HTMLElement, at: SelectionBox, container: HTMLElement | null, gap?: number): void {
  const place = placeAtSelection(at, { width: box.offsetWidth, height: box.offsetHeight }, viewOf(container), gap);
  box.style.top = `${place.top}px`;
  box.style.left = `${place.left}px`;
}

export function SelectionToolbar({
  at, container, formats, onHighlight, onNote, onComment, onTodo, newSession, onMore, onLeave, alert, picking, saving, failed, onAttach,
  onCancel,
}: SelectionToolbarProps) {
  const { t: library } = useTranslation('factoryLibrary');
  const { t } = useTranslation('factory');
  const { t: docs } = useTranslation('docs');
  const toolbar = useRef<HTMLDivElement | null>(null);
  const [row, setRow] = useState<HTMLElement | null>(null);
  const keysOut = useKeysGiveWay(row);
  const attach = useCallback((element: HTMLDivElement | null) => {
    toolbar.current = element;
    setRow(element);
  }, []);
  const width = useElementWidthOf(container);
  const size = width > 0 && width < NARROW_COLUMN ? 'xs' : 'sm';
  useLayoutEffect(() => {
    if (toolbar.current) placeBox(toolbar.current, at, container);
  });
  const onKeyDown = useToolbarKeys(toolbar, picking ? null : onLeave);

  const keepSelection = (event: MouseEvent) => event.preventDefault();

  const styleName = (style: TextStyle | 'bulletedList' | null) =>
    style === 'text' || style === null ? t('tray.toolbar.text')
      : style === 'taskList' ? t('tray.toolbar.checklist') : docs(`format.${style}`);
  const action = (name: SelectionAction, run: () => void) => <Button variant="subtle" size={size} onClick={run}
    aria-keyshortcuts={shiftShortcutAria(SELECTION_KEYS[name])}>
    {t(`tray.toolbar.${name}`)}<Kbd aria-hidden="true">{shiftShortcut(SELECTION_KEYS[name])}</Kbd>
  </Button>;

  return <div ref={attach} data-keys-out={keysOut ? '' : undefined} role="toolbar" aria-label={t('tray.toolbar.label')} aria-orientation="horizontal"
    className="library-tray-toolbar" tabIndex={-1} onMouseDown={keepSelection} onKeyDown={onKeyDown}>
    {picking ? <>
      <Button variant="subtle" size={size} disabled={saving} onClick={onAttach}>{library('margin.attach')}</Button>
      <Button variant="subtle" size={size} disabled={saving} onClick={onCancel}>{library('history.cancel')}</Button>
      {failed && <span role="alert">{library('margin.failed')}</span>}
      {alert && <p role="alert" className="library-tray-toolbar__alert">{alert}</p>}
    </> : <>
      {formats && <>
        <Menu ariaLabel={t('tray.toolbar.style')} align="start" finalFocus={() => {
          onLeave();
          return false;
        }} trigger={
          <Button variant="subtle" size={size} aria-label={`${t('tray.toolbar.style')}: ${styleName(formats.style)}`}>
            <Icon of={Type} size={12} />{styleName(formats.style)}<Icon of={ChevronDown} size={12} />
          </Button>}
          items={TEXT_STYLES.map(style => ({
            id: style, label: styleName(style), onClick: () => formats.onStyle(style),
            aria: { role: 'menuitemradio', 'aria-checked': formats.style === style },
          }))} />
        <span aria-hidden="true" className="library-tray-toolbar__line" />
        {FORMAT_BUTTONS.map(({ format, icon }) => {
          const name = docs(`format.${format}`);
          const key = FORMAT_KEYS[format]?.toUpperCase();
          return <Tooltip key={format} content={<FormatHint name={name} shortcutKey={key} />}>
            <Button variant="subtle" size={size} icon toggle={format !== 'link'} aria-label={name}
              aria-pressed={format === 'link' ? undefined : formats.pressed.has(format)}
              aria-keyshortcuts={key ? `${usesMacShortcuts() ? 'Meta' : 'Control'}+${key}` : undefined}
              onClick={() => formats.onFormat(format)}>
              <Icon of={icon} size={14} />
            </Button>
          </Tooltip>;
        })}
        <span aria-hidden="true" className="library-tray-toolbar__line" />
      </>}
      {action('highlight', onHighlight)}
      {action('note', onNote)}
      {onComment && <Button variant="subtle" size={size} onClick={onComment}>{library('margin.comment')}</Button>}
      <MoreMenu quiet size={size} onOpen={onMore} items={[{
        id: 'todo', label: t('tray.toolbar.todo'), hint: shiftShortcut(SELECTION_KEYS.todo), onClick: onTodo,
        aria: { 'aria-keyshortcuts': shiftShortcutAria(SELECTION_KEYS.todo) },
      }, newSession]} />
      {alert && <p role="alert" className="library-tray-toolbar__alert">{alert}</p>}
    </>}
  </div>;
}
