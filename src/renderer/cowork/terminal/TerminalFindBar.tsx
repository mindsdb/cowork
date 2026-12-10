import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react';
import { ArrowDownToLine, ArrowUpToLine, ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import type { Terminal } from '@xterm/xterm';
import type { ISearchOptions, SearchAddon } from '@xterm/addon-search';
import { useTranslation } from '../../lib/i18n';
import { blendColor, terminalFindShortcut } from './terminalFind';
import { terminalTheme } from './terminalTheme';
import './terminal-find.css';

/* The most matches the bar highlights. Past it, the bar still steps
   through matches but can't count them. */
export const FIND_HIGHLIGHT_LIMIT = 1000;

/* The match color, as the design's find bar draws it: each match faint,
   the current one solid. */
const MATCH = '#FBBF24';

/* xterm's decorations take #RRGGBB alone, so the faint fill is the match
   color blended over the terminal's background. */
function decorations(): NonNullable<ISearchOptions['decorations']> {
  const background = terminalTheme({ foreground: '--ink-2' }).background ?? '#05080f';
  return {
    matchBackground: blendColor(MATCH, background, 0.16) ?? '#2a2414',
    matchBorder: blendColor(MATCH, background, 0.4) ?? '#6a5418',
    matchOverviewRuler: MATCH,
    activeMatchBackground: MATCH,
    activeMatchColorOverviewRuler: MATCH,
  };
}

interface FindResults {
  readonly index: number;
  readonly count: number;
}

interface TerminalFindBarProps {
  terminal: Terminal;
  /* The find input, which the caller focuses each time the user asks to
     find again. */
  inputRef: RefObject<HTMLInputElement | null>;
  onClose: () => void;
  /* Scrolls to the prompt before (-1) or after (1). */
  onPrompt: (direction: -1 | 1) => void;
}

/*
 * The bar that finds text in a terminal's screen and scrollback with
 * xterm's search addon, and steps between the prompts the program took. It
 * sits outside xterm's input, so no key typed in it reaches the process.
 * Enter finds the next match, Shift+Enter the one before, and Esc closes
 * the bar. Closing it clears the highlights.
 */
export function TerminalFindBar({ terminal, inputRef, onClose, onPrompt }: TerminalFindBarProps) {
  const { t } = useTranslation('factory');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<FindResults | null>(null);
  const [search, setSearch] = useState<SearchAddon | null>(null);
  const options = useMemo(() => ({ decorations: decorations() }), []);
  /* Whether a find selected a match: the addon selects the match it moves
     to, past the highlight limit too. */
  const [selection] = useState(() => ({ found: false }));
  const queryRef = useRef(query);
  queryRef.current = query;

  useEffect(() => {
    let disposed = false;
    let addon: SearchAddon | null = null;
    void import('@xterm/addon-search').then(({ SearchAddon }) => {
      if (disposed) return;
      addon = new SearchAddon({ highlightLimit: FIND_HIGHLIGHT_LIMIT });
      terminal.loadAddon(addon);
      addon.onDidChangeResults(({ resultIndex, resultCount }) => setResults({ index: resultIndex, count: resultCount }));
      setSearch(addon);
    });
    return () => {
      disposed = true;
      addon?.dispose();
      /* Closing the find drops the match it selected, which xterm would
         otherwise keep, and paint in the wrong row after a resize. */
      if (selection.found) terminal.clearSelection();
    };
  }, [terminal, selection]);

  /* Each change to the query finds from where the last match was, as a
     browser's find does. */
  useEffect(() => {
    if (!search) return;
    if (query === '') {
      search.clearDecorations();
      setResults(null);
      return;
    }
    if (search.findNext(query, { ...options, incremental: true })) selection.found = true;
  }, [search, query, options, selection]);

  const step = (direction: -1 | 1) => {
    if (!search || queryRef.current === '') return;
    const found = direction < 0 ? search.findPrevious(queryRef.current, options) : search.findNext(queryRef.current, options);
    if (found) selection.found = true;
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      step(event.shiftKey ? -1 : 1);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
  };

  let count = '';
  if (results && query !== '') {
    if (results.count === 0) count = t('agent.find.none');
    else if (results.index < 0) count = t('agent.find.many', { limit: FIND_HIGHLIGHT_LIMIT });
    else count = t('agent.find.count', { current: results.index + 1, total: results.count });
  }
  const button = (label: string, icon: ReactNode, onClick: () => void) =>
    <button type="button" className="terminal-find__button" title={label} aria-label={label} onClick={onClick}>{icon}</button>;
  return <div className="terminal-find" role="search" aria-label={t('agent.find.label')}>
    <label className="terminal-find__query">
      <Search aria-hidden size={13} />
      <input ref={inputRef} type="text" value={query} spellCheck={false} autoComplete="off" aria-label={t('agent.find.input')}
        onChange={event => setQuery(event.target.value)} onKeyDown={onKeyDown} />
    </label>
    <span className="terminal-find__count" aria-live="polite">{count}</span>
    {button(t('agent.find.previousMatch'), <ChevronUp aria-hidden size={14} />, () => step(-1))}
    {button(t('agent.find.nextMatch'), <ChevronDown aria-hidden size={14} />, () => step(1))}
    <span className="terminal-find__divider" aria-hidden />
    {button(t('agent.find.previousPrompt', { shortcut: terminalFindShortcut('↑') }), <ArrowUpToLine aria-hidden size={14} />, () => onPrompt(-1))}
    {button(t('agent.find.nextPrompt', { shortcut: terminalFindShortcut('↓') }), <ArrowDownToLine aria-hidden size={14} />, () => onPrompt(1))}
    {button(t('agent.find.close'), <X aria-hidden size={14} />, onClose)}
  </div>;
}
