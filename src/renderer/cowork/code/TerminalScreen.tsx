import { useEffect, useRef, useState } from 'react';
import type { Terminal } from '@xterm/xterm';
import type { TerminalSize } from '../../../shared/factory-launch';
import { shortcutKey } from '../../../shared/letter-key';
import {
  codingApi,
  openCodingTerminalStream,
  type TerminalChunk,
  type TerminalPage,
} from './api';
import { getTerminalShellPreference } from './terminalPreferences';
import {
  TerminalView,
  type TerminalBacklog,
  type TerminalKey,
  type TerminalKeyAction,
  type TerminalSource,
  type TerminalViewChunk,
} from '../terminal/TerminalView';
import { isFactoryField } from '../factory/keys/factoryKeys';
import { usesMacShortcuts } from '../lib/shortcutLabel';
import i18n from '../../lib/i18n';


function decodeBase64(value: string): Uint8Array {
  const binary = window.atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}


function encodeBase64(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return window.btoa(binary);
}


/* The sidecar's chunks as the view draws them, without any invalid one. */
function viewChunks(chunks: readonly TerminalChunk[]): TerminalViewChunk[] {
  return chunks.flatMap(({ seq, data_base64: data }) => {
    try { return [{ seq, data: decodeBase64(data) }]; } catch { return []; }
  });
}


function viewBacklog(page: TerminalPage): TerminalBacklog {
  return { items: viewChunks(page.items), firstSeq: page.first_seq, nextSeq: page.next_seq };
}


/* The last run of each terminal that a view has shown. sessionStorage keeps
   it when the window reloads, since the sidecar's shells outlive the reload. */
const shownRunKey = (terminalId: string) => `mindshub-code-terminal-run:${terminalId}`;


function noteShownRun(terminalId: string, page: TerminalPage) {
  if (!page.process_id) return;
  try { window.sessionStorage.setItem(shownRunKey(terminalId), page.process_id); } catch { /* See isFirstView. */ }
}


/* Whether no view has shown this page's run yet, as after Restart or a project
   action. Without storage nothing can say, so the answer is no: a query left
   unanswered costs a shell a short wait, and a second answer reaches it as
   typed text. */
function isFirstView(terminalId: string, page: TerminalPage): boolean {
  if (page.status !== 'running' || !page.process_id) return false;
  try { return window.sessionStorage.getItem(shownRunKey(terminalId)) !== page.process_id; } catch { return false; }
}


/* Cmd+C or Ctrl+C copies a selection, on every platform. Every other key goes
   to the shell, Ctrl+C with nothing selected included. */
function codeTerminalKeyAction(event: TerminalKey, hasSelection: boolean): TerminalKeyAction {
  const key = usesMacShortcuts() ? event.key.toLowerCase() : shortcutKey(event);
  return (event.metaKey || event.ctrlKey) && key === 'c' && hasSelection ? 'copy' : 'terminal';
}


interface TerminalScreenProps {
  sessionId: string;
  terminalId: string;
  onState: (state: TerminalPage) => void;
  onError: (message: string) => void;
  isDisconnectExpected: (terminalId: string) => boolean;
}


interface TerminalConnection {
  readonly source: TerminalSource;
  readonly answersStartupQueries: boolean;
  /* Called once the view is ready, with its size. Starts the shell when the
     terminal had no process as it opened, and nothing else here starts one. */
  opened(size: TerminalSize): void;
}


/* One view's connection to a task's terminal in the sidecar, from the first
   page read of it. */
function connectTerminal(first: TerminalPage, { sessionId, terminalId, onState, onError, isDisconnectExpected }: TerminalScreenProps): TerminalConnection {
  let status = first.status;
  /* From opening a terminal with no process until its shell runs. Input and a
     new size wait, since the sidecar refuses both without a process. */
  let starting = first.status === 'stopped';
  /* The page the view's first read gets. */
  let unread: TerminalPage | null = first;
  /* The view's listener, null once the view unmounts. */
  let draw: ((chunk: TerminalViewChunk) => void) | null = null;
  let closeStream = () => {};
  let latestSize: TerminalSize | null = null;
  let pendingInput = '';
  let inputInFlight = false;

  const flushInput = () => {
    if (starting || inputInFlight || !pendingInput) return;
    const data = pendingInput;
    pendingInput = '';
    inputInFlight = true;
    codingApi.terminalInput(sessionId, terminalId, encodeBase64(data))
      .catch((reason) => {
        if (draw) onError(reason instanceof Error ? reason.message : i18n.t('terminal.errors.write', { ns: 'code' }));
      })
      .finally(() => {
        inputInFlight = false;
        flushInput();
      });
  };

  const sendSize = ({ cols, rows }: TerminalSize) => {
    codingApi.resizeTerminal(sessionId, terminalId, cols, rows).catch(() => {});
  };

  /* Reports the page's state, then follows the output after it. */
  const follow = (page: TerminalPage) => {
    status = page.status;
    onState(page);
    closeStream = openCodingTerminalStream(
      sessionId,
      terminalId,
      page.next_seq,
      (chunk) => viewChunks([chunk]).forEach((item) => draw?.(item)),
      (next) => {
        status = next.status;
        if (draw) onState(next);
      },
      () => {
        if (draw && status === 'running' && !isDisconnectExpected(terminalId)) {
          onError(i18n.t('terminal.errors.interrupted', { ns: 'code' }));
        }
      },
    );
  };

  const start = async (size: TerminalSize) => {
    let page: TerminalPage;
    try {
      page = await codingApi.startTerminal(sessionId, terminalId, size.cols, size.rows, getTerminalShellPreference());
    } catch (reason) {
      starting = false;
      pendingInput = '';
      if (draw) onError(reason instanceof Error ? reason.message : i18n.t('terminal.errors.unavailable', { ns: 'code' }));
      return;
    }
    starting = false;
    flushInput();
    if (!draw) return;
    noteShownRun(terminalId, page);
    if (latestSize && (latestSize.cols !== size.cols || latestSize.rows !== size.rows)) sendSize(latestSize);
    viewChunks(page.items).forEach((item) => draw?.(item));
    follow(page);
  };

  return {
    answersStartupQueries: isFirstView(terminalId, first),
    opened: (size) => {
      if (starting) void start(size);
      else noteShownRun(terminalId, first);
    },
    source: {
      page: async (after) => {
        const page = unread ?? await codingApi.terminal(sessionId, terminalId, after);
        unread = null;
        return viewBacklog(page);
      },
      subscribe: (onChunk) => {
        draw = onChunk;
        if (!starting) follow(first);
        return () => {
          draw = null;
          closeStream();
        };
      },
      write: (data) => {
        pendingInput += data;
        flushInput();
      },
      resize: (cols, rows) => {
        latestSize = { cols, rows };
        if (!starting) sendSize(latestSize);
      },
    },
  };
}


/* A task's terminal in Code mode: the shared TerminalView over the sidecar's
   buffer and stream. It reads the terminal first, so the view knows as it
   opens whether an earlier view showed this run. Opening a terminal with no
   process starts its shell at the view's size. Unmounting closes only the
   view: the shell keeps running. */
export function TerminalScreen({ sessionId, terminalId, onState, onError, isDisconnectExpected }: TerminalScreenProps) {
  const terminalRef = useRef<Terminal | null>(null);
  const [connection, setConnection] = useState<TerminalConnection | null>(null);
  const label = i18n.t('terminal.output', { ns: 'code' });

  useEffect(() => {
    let disposed = false;
    codingApi.terminal(sessionId, terminalId).then((page) => {
      if (!disposed) setConnection(connectTerminal(page, { sessionId, terminalId, onState, onError, isDisconnectExpected }));
    }).catch((reason) => {
      if (!disposed) onError(reason instanceof Error ? reason.message : i18n.t('terminal.errors.unavailable', { ns: 'code' }));
    });
    return () => {
      disposed = true;
      setConnection(null);
    };
  }, [isDisconnectExpected, onError, onState, sessionId, terminalId]);

  if (!connection) return <div className="code-terminal__screen" role="group" aria-label={label} />;
  return (
    <TerminalView
      source={connection.source}
      className="code-terminal__screen"
      label={label}
      foreground="--ink"
      /* xterm's own row height and colors. */
      lineHeight={1}
      minimumContrastRatio={1}
      /* Code stays mounted while another mode shows, and a program that runs
         meanwhile still gets its answers and keeps its scrollback. */
      drawsWhileHidden
      keyAction={codeTerminalKeyAction}
      answersStartupQueries={connection.answersStartupQueries}
      terminalRef={terminalRef}
      /* onReady moves focus instead, since the view leaves focus in a field,
         and the composer's /terminal command opens a terminal to type in. Focus
         stays only in a field the user turned to meanwhile. A key pressed on
         the tab that opened the terminal still leads into it. */
      focusOnReady={false}
      onReady={({ interrupted }) => {
        const terminal = terminalRef.current;
        if (!terminal) return;
        if (!interrupted || !isFactoryField(document.activeElement)) terminal.focus();
        connection.opened({ cols: terminal.cols, rows: terminal.rows });
      }}
      onError={(reason) => onError(reason instanceof Error ? reason.message : i18n.t('terminal.errors.unavailable', { ns: 'code' }))}
    />
  );
}
