import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import type { Terminal } from '@xterm/xterm';
import type { TerminalChunk, TerminalPage } from '../../../shared/factory-launch';
import { shortcutKey } from '../../../shared/letter-key';
import { ctrlTerminalChord } from '../../../shared/user-terminal-chords';
import { useTranslation } from '../../lib/i18n';
import { usesMacShortcuts } from '../lib/shortcutLabel';
import { FACTORY_TERMINAL_FONT_SIZE, FACTORY_TERMINAL_LINE_HEIGHT, loadTerminalFont, terminalFontFamily } from './terminalFont';
import { terminalFindKey } from './terminalFind';
import { isFactoryField, terminalOwnsLetterChord } from '../factory/keys/factoryKeys';
import { loadTerminalLinks } from './terminalLinks';
import { TERMINAL_SCROLLBACK_LINES, terminalTheme, type TerminalForeground } from './terminalTheme';

/* One chunk of output: text, or the process's raw bytes. xterm decodes bytes
   as one UTF-8 stream, so a character may span two chunks. */
export interface TerminalViewChunk extends Omit<TerminalChunk, 'data'> {
  readonly data: string | Uint8Array;
}

/* The buffered output a view replays. */
export interface TerminalBacklog extends Pick<TerminalPage, 'firstSeq' | 'nextSeq'> {
  readonly items: readonly TerminalViewChunk[];
}

/* Where a view's output comes from and its input goes: one process's buffer,
   in desktop main or, for Code mode, in the sidecar. A caller keeps the same
   source for the same process, and a new source remounts the view. */
export interface TerminalSource {
  page(after: number): Promise<TerminalBacklog | null>;
  /* Returns its unsubscribe. */
  subscribe(onChunk: (chunk: TerminalViewChunk) => void): () => void;
  write(data: string): void;
  resize(cols: number, rows: number): void;
}

/* Watches an open terminal's input before it reaches the source: gets the
   terminal and the element it draws in, and returns its cleanup. */
export type TerminalInputWatch = (term: Terminal, root: HTMLElement) => () => void;

export type TerminalKeyAction = 'copy' | 'leave' | 'window' | 'terminal';

export type TerminalKey = Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>;

/* What a view tells its caller once it has drawn the replay and takes input. */
export interface TerminalReadyInfo {
  /* The user pressed a key, pressed the pointer or moved focus outside the
     view while it replayed, so the view left focus where it was. */
  readonly interrupted: boolean;
}

/*
 * What a key pressed in a terminal does. Cmd+Esc leaves the terminal.
 * Cmd+C copies a selection, and Ctrl+C always reaches the process, as in a
 * macOS terminal app. Every other Cmd chord but Cmd+A reaches the window's
 * shortcuts, and xterm leaves Cmd+V's paste to the browser. Everything else,
 * Tab and Esc included, goes to the process.
 *
 * Off a Mac, Ctrl+Shift+Esc leaves and Ctrl+Shift+C copies, as in a Linux
 * terminal app, and the Terminal panel's own keys reach the window too. xterm
 * leaves the pastes of Ctrl+Shift+V and Shift+Insert, and Ctrl+Insert's copy,
 * to the browser.
 */
export function terminalKeyAction(event: TerminalKey, hasSelection: boolean, mac = usesMacShortcuts()): TerminalKeyAction {
  const key = mac ? event.key.toLowerCase() : shortcutKey(event);
  const command = mac ? event.metaKey : event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey;
  if (command && key === 'escape') return 'leave';
  if (command && key === 'c' && hasSelection) return 'copy';
  if (event.metaKey && key !== 'a') return 'window';
  if (!mac && ctrlTerminalChord(event)) return 'window';
  return 'terminal';
}

/* Control characters, C0 but the newline, DEL and C1, that would make xterm
   run a sequence from text meant only to be read. */
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g;

/* The events that show the user moved on while a view replayed. */
const INTERRUPTIONS = ['keydown', 'pointerdown', 'focusin'] as const;

/* The pointer events xterm turns into input without taking focus: a wheel
   over a program in the alternate buffer sends arrow keys, and with mouse
   reporting on, a wheel or a move sends a report. */
const POINTER_INPUT = ['wheel', 'mousemove'] as const;

/* How many mounted views show each process a caller names, so a view knows
   when another view of its process answers the same queries. */
const viewsOfProcess = new Map<string, number>();

interface TerminalViewProps {
  source: TerminalSource;
  label: string;
  className: string;
  /* Text drawn dim above the replay, such as a restored tab's notice. */
  preface?: string | null;
  screenReaderMode?: boolean;
  /* Moves focus into the terminal once it has drawn the replay, unless the
     user moved on meanwhile. A function is asked then, once per view. */
  focusOnReady?: boolean | (() => boolean);
  /* Sizes the process to this view. When one process shows in two views, as
     an agent does in both panes of the split, only the focused one sizes it,
     and it sizes the process again when it takes over. */
  sizesProcess?: boolean;
  /* Names the process, for a caller that can show one process in two views
     at once. While another mounted view names the same process, only the
     view that sizes it or holds focus passes on xterm's answers to live
     queries. A view without a name, or alone with its name, passes on every
     answer to a live query. */
  processKey?: string;
  /* Lets xterm's answers to queries in the replay reach the process when the
     replay starts at the run's first output. A caller sets it only for the
     first view of a run, since no view has answered the queries a shell or
     its rc file sent at startup. Read when the page arrives. */
  answersStartupQueries?: boolean;
  /* Gets a function that moves focus into the terminal once it is open. */
  focusRef?: RefObject<(() => void) | null>;
  /* Gets the terminal once it has drawn the replay, for a caller that adds
     to it, such as a find bar. */
  terminalRef?: RefObject<Terminal | null>;
  /* Lets the find keys (terminalFind.ts) pass to the caller's find bar
     instead of the process. Read when the terminal opens. */
  findKeys?: boolean;
  /* Holds the element the leave key returns focus to, for a caller whose views
     mount again over the same place, such as a tab's Restart. The view starts
     from the element it holds, and writes back each origin it remembers or
     clears. A caller keeps the same holder. */
  returnFocusRef?: RefObject<HTMLElement | null>;
  /* Called once the view draws the replay and takes input. */
  onReady?: (info: TerminalReadyInfo) => void;
  /* Watches the input, as a hosted agent's Terminal does to register a
     submitted line. Read when the terminal opens. */
  watchInput?: TerminalInputWatch;
  /* The app color the output draws in: an agent's Terminal uses --ink, as
     Code mode's terminals do, and the user's own panel --ink-2. */
  foreground?: TerminalForeground;
  /* What a key does, for a caller whose keys differ from terminalKeyAction's.
     Read when the terminal opens. */
  keyAction?: (event: TerminalKey, hasSelection: boolean) => TerminalKeyAction;
  /* The row height, as a multiple of the font's own line. Read when the
     terminal opens. */
  lineHeight?: number;
  /* The contrast xterm raises a color to when the program's own falls below
     it. Read when the terminal opens. */
  minimumContrastRatio?: number;
  /* Draws live output while the view is hidden too, so xterm answers a
     program's queries then and keeps output the buffer may drop before the
     view shows. Off by default, since each character a hidden view draws
     costs a layout of the window. Read as each chunk arrives. */
  drawsWhileHidden?: boolean;
  /* Called when the terminal can't open, such as when xterm fails to load,
     or when a step after the replay throws. */
  onError?: (reason: unknown) => void;
}

/*
 * One process's terminal over its buffer. It listens first, reads the
 * buffered page, then draws the chunks that arrived meanwhile past the page's
 * last seq.
 * xterm's answers to terminal queries in the replay reach the process only
 * from a view that answers startup queries over a replay that starts at the
 * run's first output; every other view drops them. The view stays inert, so
 * it takes no focus and no input, until xterm has drawn the replay. Only then
 * does it turn on screen reader mode, which would otherwise read the replay
 * out, take focus unless the user moved on meanwhile, and call onReady. A
 * press on the view while it replays gives it focus then, whatever
 * focusOnReady says. A page that fails to load replays nothing. Unmounting closes only the view:
 * the process keeps running.
 *
 * Cmd+Esc, or Ctrl+Shift+Esc off a Mac, returns focus to the element that had
 * it before the terminal, or leaves the terminal when none did, and the
 * process gets no keystroke. A
 * program that turned on focus reporting gets its focus-out report.
 */
export function TerminalView({ source, label, className, preface = null, screenReaderMode = false, focusOnReady = true, sizesProcess = true, processKey, answersStartupQueries = false, focusRef, terminalRef, findKeys = false, returnFocusRef, onReady, watchInput, onError, foreground = '--ink-2', keyAction = terminalKeyAction, lineHeight = FACTORY_TERMINAL_LINE_HEIGHT, minimumContrastRatio = 4.5, drawsWhileHidden = false }: TerminalViewProps) {
  const { t } = useTranslation('factory');
  const containerRef = useRef<HTMLDivElement>(null);
  /* The terminal once it has drawn the replay. Screen reader mode reaches it
     only then. */
  const readyTerminalRef = useRef<Terminal | null>(null);
  const screenReaderRef = useRef(screenReaderMode);
  const focusOnReadyRef = useRef(focusOnReady);
  const answersStartupQueriesRef = useRef(answersStartupQueries);
  const translateRef = useRef(t);
  const onReadyRef = useRef(onReady);
  const watchInputRef = useRef(watchInput);
  const onErrorRef = useRef(onError);
  const foregroundRef = useRef(foreground);
  const findKeysRef = useRef(findKeys);
  const keyActionRef = useRef(keyAction);
  const lineHeightRef = useRef(lineHeight);
  const minimumContrastRatioRef = useRef(minimumContrastRatio);
  const drawsWhileHiddenRef = useRef(drawsWhileHidden);
  const sizesProcessRef = useRef(sizesProcess);
  const resizeProcessRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    focusOnReadyRef.current = focusOnReady;
    answersStartupQueriesRef.current = answersStartupQueries;
    translateRef.current = t;
    onReadyRef.current = onReady;
    watchInputRef.current = watchInput;
    onErrorRef.current = onError;
    foregroundRef.current = foreground;
    findKeysRef.current = findKeys;
    keyActionRef.current = keyAction;
    lineHeightRef.current = lineHeight;
    minimumContrastRatioRef.current = minimumContrastRatio;
    drawsWhileHiddenRef.current = drawsWhileHidden;
  });

  useLayoutEffect(() => {
    sizesProcessRef.current = sizesProcess;
    if (sizesProcess) resizeProcessRef.current?.();
  }, [sizesProcess]);

  useEffect(() => {
    screenReaderRef.current = screenReaderMode;
    const term = readyTerminalRef.current;
    if (term) term.options.screenReaderMode = screenReaderMode;
  }, [screenReaderMode]);

  useEffect(() => {
    let disposed = false;
    let terminal: Terminal | null = null;
    let resizeObserver: ResizeObserver | null = null;
    let themeObserver: MutationObserver | null = null;
    let resizeTimer: number | undefined;
    let windowFocusTimer: number | undefined;
    const unsubscribe: Array<() => void> = [];
    const container = containerRef.current;
    /* The caller's holder when it gives one, so the origin outlives the view. */
    const originRef: RefObject<HTMLElement | null> = returnFocusRef ?? { current: null };

    /* Focus arriving from outside replaces the element Cmd+Esc returns to,
       and focus from no element, such as the body, clears it. Two kinds of
       focus from no element keep it. One is the first focus into a view,
       which comes from no element when the view it replaced held focus, as
       after a Restart. The other is focus that comes back with the window,
       from another app or the in-app browser. */
    let focusedYet = false;
    let windowJustFocused = false;
    const rememberWhereFocusCameFrom = (event: FocusEvent) => {
      const from = event.relatedTarget;
      const first = !focusedYet;
      focusedYet = true;
      if (from instanceof Node && container?.contains(from)) return;
      if (from === null && (first || windowJustFocused)) return;
      originRef.current = from instanceof HTMLElement ? from : null;
    };
    /* The window gets its focus event before the element it gives focus back
       to gets focusin, and the timer clears the flag once that has passed. */
    const noteWindowFocus = () => {
      windowJustFocused = true;
      window.clearTimeout(windowFocusTimer);
      windowFocusTimer = window.setTimeout(() => { windowJustFocused = false; }, 0);
    };
    container?.addEventListener('focusin', rememberWhereFocusCameFrom);
    window.addEventListener('focus', noteWindowFocus);

    /* Until the replay is drawn, a key, a pointer press or focus outside the
       view means the user moved on, so the view leaves focus where it is. An
       event on one of the view's own ancestors doesn't count: a press on the
       inert terminal lands on the element under it. Nor does the focus the
       window gives back to an element when it comes back, as it does when
       the panel takes the keyboard from the in-app browser. A press inside
       the view's own box is the user's click in the terminal, so the view
       takes focus once it can. */
    let interrupted = false;
    let pressed = false;
    const noteInterruption = (event: Event) => {
      const target = event.target;
      if (event instanceof PointerEvent && container && target instanceof Node && target.contains(container)) {
        const box = container.getBoundingClientRect();
        if (event.clientX >= box.left && event.clientX < box.right && event.clientY >= box.top && event.clientY < box.bottom) {
          pressed = true;
          interrupted = false;
        }
      }
      if (!(target instanceof Node) || container?.contains(target) || target.contains(container)) return;
      if (event.type === 'focusin' && windowJustFocused) return;
      interrupted = true;
    };
    const stopWatchingInterruptions = () => {
      for (const type of INTERRUPTIONS) window.removeEventListener(type, noteInterruption, true);
    };
    for (const type of INTERRUPTIONS) window.addEventListener(type, noteInterruption, true);

    if (processKey !== undefined) viewsOfProcess.set(processKey, (viewsOfProcess.get(processKey) ?? 0) + 1);
    const sharesProcess = () => processKey !== undefined && (viewsOfProcess.get(processKey) ?? 0) > 1;

    /* The wheel or mouse move the browser dispatches over the view. xterm
       makes its input while the event is dispatched, and stops a wheel it
       handles before the event bubbles back up, so the view reads the
       event's phase, which returns to none once the dispatch ends. */
    let pointerEvent: Event | null = null;
    const notePointerInput = (event: Event) => { pointerEvent = event; };
    const duringPointerInput = () => pointerEvent !== null && pointerEvent.eventPhase !== Event.NONE;
    for (const type of POINTER_INPUT) container?.addEventListener(type, notePointerInput, { capture: true, passive: true });

    /* An element that refuses focus leaves the terminal blurred, so focus
       never stays in it after Cmd+Esc. */
    const leave = () => {
      const target = originRef.current;
      originRef.current = null;
      if (target?.isConnected) target.focus();
      if (!target?.isConnected || container?.contains(document.activeElement)) terminal?.blur();
    };

    const connect = async () => {
      const [xterm, { FitAddon }, { WebLinksAddon }] = await Promise.all([
        import('@xterm/xterm'),
        import('@xterm/addon-fit'),
        import('@xterm/addon-web-links'),
        import('@xterm/xterm/css/xterm.css'),
      ]);
      const fontFamily = terminalFontFamily();
      await loadTerminalFont(fontFamily, FACTORY_TERMINAL_FONT_SIZE);
      if (disposed || !container) return;
      /* xterm keeps the label of its input and its screen reader notice on
         the class, for every terminal. */
      const translate = translateRef.current;
      xterm.Terminal.strings.promptLabel = translate('userTerminal.screenReaderPrompt');
      xterm.Terminal.strings.tooMuchOutput = translate('userTerminal.screenReaderTooMuch');
      const term = new xterm.Terminal({
        allowProposedApi: true,
        cursorBlink: true,
        fontFamily,
        fontSize: FACTORY_TERMINAL_FONT_SIZE,
        lineHeight: lineHeightRef.current,
        /* xterm's default ANSI palette, its white and bright yellow among
           it, is made for a dark background, so by default xterm adjusts any
           color the light theme would draw below WCAG AA's contrast. */
        minimumContrastRatio: minimumContrastRatioRef.current,
        scrollback: TERMINAL_SCROLLBACK_LINES,
        screenReaderMode: false,
        theme: terminalTheme({ foreground: foregroundRef.current, element: container }),
      });
      terminal = term;
      const fitAddon = new FitAddon();
      term.loadAddon(fitAddon);
      loadTerminalLinks(term, WebLinksAddon);
      term.open(container);
      /* The view drops typed keys until the replay ends, so it takes no
         focus until then, not even from a click, which xterm turns into
         focus. */
      container.inert = true;
      fitAddon.fit();
      const passesFindKeys = findKeysRef.current;
      const actionOf = keyActionRef.current;
      term.attachCustomKeyEventHandler((event) => {
        if (passesFindKeys && terminalFindKey(event)) return false;
        const action = actionOf(event, term.hasSelection());
        if (action === 'terminal') {
          /* xterm always cancels a Tab, but it cancels Shift+Tab only with
             screen reader mode off, so with the mode on the browser would
             also move focus back out. */
          if (event.type === 'keydown' && event.key === 'Tab') event.preventDefault();
          return true;
        }
        if (event.type !== 'keydown') return false;
        if (action === 'copy') void navigator.clipboard.writeText(term.getSelection());
        if (action === 'leave') {
          /* Window Escape handlers, such as a side panel's close, never see it. */
          event.preventDefault();
          event.stopPropagation();
          leave();
        }
        return false;
      });
      /* xterm sends nothing for the key after a lone AltGr or a dead key,
         since it waits for the character the two make. A Ctrl chord makes
         none, so the view sends the control character xterm makes from its
         keyCode. A chord xterm took is prevented by the time it gets here, and
         a chord that is itself a dead key makes no control character. */
      const sendDroppedChord = (event: KeyboardEvent) => {
        if (event.defaultPrevented || event.key === 'Dead' || event.target !== term.textarea || !terminalOwnsLetterChord(event)
          || actionOf(event, term.hasSelection()) !== 'terminal') return;
        event.preventDefault();
        term.input(String.fromCharCode(event.keyCode - 64));
      };
      container.addEventListener('keydown', sendDroppedChord);
      unsubscribe.push(() => container.removeEventListener('keydown', sendDroppedChord));
      /* A key pressed in the list xterm draws for a screen reader never
         reaches xterm's key handler, so off a Mac the view copies there
         itself. xterm makes text selected in the list its own selection. */
      const copyFromList = (event: KeyboardEvent) => {
        if (usesMacShortcuts() || event.defaultPrevented || event.target === term.textarea
          || actionOf(event, term.hasSelection()) !== 'copy') return;
        event.preventDefault();
        void navigator.clipboard.writeText(term.getSelection());
      };
      container.addEventListener('keydown', copyFromList);
      unsubscribe.push(() => container.removeEventListener('keydown', copyFromList));

      let drawnSeq = 0;
      let pending: TerminalViewChunk[] | null = [];
      const isNew = (chunk: TerminalViewChunk) => {
        if (chunk.seq <= drawnSeq) return false;
        drawnSeq = chunk.seq;
        return true;
      };
      /* A hidden view, such as a kept Terminal under another tab, section
         or mode, has no size: it neither fits nor sizes the process until it
         shows again. Unless its caller sets drawsWhileHidden, it doesn't draw
         live output either. xterm's DOM renderer caches a character's width
         only once it measures above 0, and every width a hidden view measures
         is 0, so each character it drew forced a layout of the whole window.
         The view notes that it fell behind, and catches up from the buffer
         when it shows again (see catchUp). */
      const hidden = () => container.closest('[hidden]') !== null;
      let behind = false;
      unsubscribe.push(source.subscribe((chunk) => {
        if (pending) pending.push(chunk);
        else if (hidden() && !drawsWhileHiddenRef.current) behind = true;
        else if (isNew(chunk)) term.write(chunk.data);
      }));

      const page = await source.page(0).catch(() => null);
      if (disposed) return;
      /* A run's seqs start at 1, so a page whose oldest seq is at most 1
         holds the run's first output, or no output yet. A page that failed
         to load can't say. */
      let answersReplay = answersStartupQueriesRef.current && page !== null && page.firstSeq <= 1;
      const replay: TerminalViewChunk[] = [];
      for (const chunk of page?.items ?? []) if (isNew(chunk)) replay.push(chunk);
      drawnSeq = Math.max(drawnSeq, page?.nextSeq ?? 0);

      const watch = watchInputRef.current;
      if (watch) unsubscribe.push(watch(term, container));
      let replaying = replay.length > 0 || pending.length > 0 || Boolean(preface);
      /* xterm answers each query it parses. A view drops its answers while
         it replays, since an earlier view answered those queries when they
         arrived, unless it answers startup queries over the run's first
         output. While another view shows the same process, only the one
         that sizes it or holds focus passes on its answers, so the process
         gets one answer to each live query. A wheel or a mouse move reaches
         one view only, so the input xterm makes from it always passes on. A
         view without focus gets no typed keys. */
      term.onData((data) => {
        if (replaying && !answersReplay) return;
        if (sharesProcess() && !sizesProcessRef.current && !container.contains(document.activeElement) && !duringPointerInput()) return;
        source.write(data);
      });
      const ready = () => {
        if (disposed) return;
        stopWatchingInterruptions();
        container.inert = false;
        readyTerminalRef.current = term;
        term.options.screenReaderMode = screenReaderRef.current;
        /* A field outside the view that holds focus as the view opens, such
           as the document beside a work item's terminal when its agent
           relaunches, keeps it, so the user's next keys never reach the agent. */
        const typing = isFactoryField(document.activeElement) && !container.contains(document.activeElement);
        const wanted = typeof focusOnReadyRef.current === 'function' ? focusOnReadyRef.current() : focusOnReadyRef.current;
        if ((pressed || (wanted && !typing)) && !interrupted) term.focus();
        if (focusRef) focusRef.current = () => term.focus();
        if (terminalRef) terminalRef.current = term;
        onReadyRef.current?.({ interrupted });
      };
      /* The steps after the replay run outside xterm's write loop, so a
         throw in a caller's onReady reaches onError and can't stop the
         terminal drawing. */
      const settle = () => {
        try {
          ready();
        } catch (reason) {
          onErrorRef.current?.(reason);
        }
      };
      /* Resolves once xterm has parsed the write, and with it every write
         before it, so a resize lands between the chunks drawn before and
         after it. */
      const write = (data: string | Uint8Array) => new Promise<void>((resolve) => { term.write(data, resolve); });
      /* Draws the page, each chunk at the pty's size when the program wrote
         it, then the chunks that arrived meanwhile, in order, and only then
         hands the live stream to the subscription. A chunk with no size
         draws at the view's own size. */
      let drawing = true;
      const drawReplay = async (chunks: readonly TerminalViewChunk[], before: string | null) => {
        let written = before ? write(before) : null;
        let queue = chunks;
        for (;;) {
          for (const chunk of queue) {
            const size = chunk.size;
            if (size && (size.cols !== term.cols || size.rows !== term.rows)) {
              await written;
              if (disposed) return;
              term.resize(size.cols, size.rows);
            }
            written = write(chunk.data);
          }
          await written;
          if (disposed || !pending) return;
          queue = pending.filter(isNew);
          pending.length = 0;
          if (queue.length === 0) {
            pending = null;
            return;
          }
        }
      };
      let lastSize = `${term.cols}x${term.rows}`;
      const resizeProcess = () => {
        if (!sizesProcessRef.current || drawing || hidden()) return;
        fitAddon.fit();
        lastSize = `${term.cols}x${term.rows}`;
        source.resize(term.cols, term.rows);
      };
      /* The process takes a size only once the pane has held it for 80 ms. A
         pane that just showed can measure a few rows short for a frame, and
         Claude Code redraws its screen on every resize, so a size held for one
         frame would cost it the rows that redraw drops. */
      const sizeProcessSoon = () => {
        window.clearTimeout(resizeTimer);
        resizeTimer = window.setTimeout(resizeProcess, 80);
      };
      /* A view that shows again draws the output it skipped while hidden: the
         buffer's chunks after the last one it drew, then those that arrive
         meanwhile, as the first replay does. When the buffer has already
         dropped some of them, the view starts over from the buffer's oldest
         chunk, as a new view would. It drops xterm's answers to queries in
         those chunks, since the process asked them while the view was hidden,
         even in a view that answered the run's startup queries. */
      const catchUp = async () => {
        behind = false;
        answersReplay = false;
        drawing = true;
        replaying = true;
        pending = [];
        const missed = await source.page(drawnSeq).catch(() => null);
        if (disposed) return;
        if (missed && missed.firstSeq > drawnSeq + 1) {
          term.reset();
          drawnSeq = missed.firstSeq - 1;
        }
        const chunks = (missed?.items ?? []).filter(isNew);
        drawnSeq = Math.max(drawnSeq, missed?.nextSeq ?? 0);
        /* A page that failed to load leaves the view behind, so its next show tries again. */
        if (!missed) behind = true;
        await drawReplay(chunks, null);
        if (disposed) return;
        drawing = false;
        replaying = false;
        fit();
      };
      const fit = () => {
        if (drawing || hidden()) return;
        fitAddon.fit();
        const size = `${term.cols}x${term.rows}`;
        if (size === lastSize) return;
        lastSize = size;
        sizeProcessSoon();
      };
      const refit = () => {
        if (drawing || hidden()) return;
        if (behind) void catchUp().catch((reason: unknown) => { if (!disposed) onErrorRef.current?.(reason); });
        else fit();
      };
      /* A theme or skin change recolors the terminal. A language change can
         change --font-mono, and a new font changes the cell, so the terminal
         refits and resizes the process. */
      themeObserver = new MutationObserver(() => {
        term.options.theme = terminalTheme({ foreground: foregroundRef.current, element: container });
        const family = terminalFontFamily();
        if (family === term.options.fontFamily) return;
        void loadTerminalFont(family, FACTORY_TERMINAL_FONT_SIZE).then(() => {
          if (disposed) return;
          term.options.fontFamily = family;
          refit();
        });
      });
      themeObserver.observe(document.body, { attributes: true, attributeFilter: ['data-theme', 'data-skin'] });
      themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
      resizeObserver = new ResizeObserver(refit);
      resizeObserver.observe(container);
      await drawReplay(replay, preface ? `\x1b[2m${preface.replace(CONTROL_CHARACTERS, '')}\x1b[0m\r\n` : null);
      if (disposed) return;
      drawing = false;
      replaying = false;
      if (!hidden()) fitAddon.fit();
      lastSize = `${term.cols}x${term.rows}`;
      resizeProcessRef.current = sizeProcessSoon;
      sizeProcessSoon();
      settle();
    };
    connect().catch((reason: unknown) => { if (!disposed) onErrorRef.current?.(reason); });
    return () => {
      disposed = true;
      resizeProcessRef.current = null;
      container?.removeEventListener('focusin', rememberWhereFocusCameFrom);
      window.removeEventListener('focus', noteWindowFocus);
      window.clearTimeout(windowFocusTimer);
      stopWatchingInterruptions();
      for (const type of POINTER_INPUT) container?.removeEventListener(type, notePointerInput, true);
      if (processKey !== undefined) {
        const views = (viewsOfProcess.get(processKey) ?? 1) - 1;
        if (views > 0) viewsOfProcess.set(processKey, views);
        else viewsOfProcess.delete(processKey);
      }
      if (container) container.inert = false;
      for (const stop of unsubscribe) stop();
      window.clearTimeout(resizeTimer);
      resizeObserver?.disconnect();
      themeObserver?.disconnect();
      if (focusRef) focusRef.current = null;
      if (terminalRef) terminalRef.current = null;
      readyTerminalRef.current = null;
      terminal?.dispose();
    };
  }, [source, preface, focusRef, terminalRef, returnFocusRef, processKey]);

  return <div ref={containerRef} role="group" className={className} aria-label={label} />;
}
