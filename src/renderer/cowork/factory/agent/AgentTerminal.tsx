import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Terminal } from '@xterm/xterm';
import { attestTerminalInput, TerminalDraft } from './inputOrigins';
import { factoryLaunch, getApiOrigin, isMac } from '../../../platform/host';
import { useTranslation } from '../../../lib/i18n';
import Alert from '../../components/ui/Alert';
import Button from '../../components/ui/Button';
import { TerminalFindBar } from '../../terminal/TerminalFindBar';
import { PROMPT_CONTEXT_ROWS, promptJumpFrom, promptJumpTarget, promptRows, terminalFindKey, type PromptLanding } from '../../terminal/terminalFind';
import { TerminalView, type TerminalInputWatch, type TerminalSource } from '../../terminal/TerminalView';
import { dialogOwnsFactoryKeys, isFactoryField } from '../keys/factoryKeys';
import { watchTerminalImages, type TerminalImageLine } from './terminalImages';
import type { TerminalKeyboard } from './terminalKeyboard';
import Menu from '../../components/ui/Menu';
import { menuItem } from '../../components/ui/MoreMenu';
import { copyText } from '../../lib/clipboard';
import { copyHint } from '../subSessions/copyHint';
import { useNewSession, useNewSessionItem } from '../subSessions/newSession';
import { watchTerminalMenu, type TerminalMenuAt } from '../subSessions/terminalMenu';

/* Feeds the line draft what produced each input: a trusted key, a paste or an
   IME commit. */
function watchTerminalInput(draft: TerminalDraft, term: Terminal, root: HTMLElement): () => void {
  const onPaste = (event: ClipboardEvent) => {
    draft.clipboard(event.isTrusted ? event.clipboardData?.getData('text/plain') ?? null : null);
    window.setTimeout(() => draft.forgetDispatch(), 0);
  };
  /* xterm emits an IME commit via onData without onKey. Chromium may
     dispatch compositionend with isTrusted=false even for native IME
     input. Trust the preceding textarea input and match its exact text
     at both compositionend and onData. */
  let composing = false;
  let compositionText: string | null = null;
  const compositionStart = (event: CompositionEvent) => {
    composing = event.isTrusted && event.target === term.textarea;
    compositionText = null;
  };
  const compositionInput = (event: Event) => {
    const input = event as InputEvent;
    compositionText = composing && input.isTrusted && input.target === term.textarea
      && input.inputType === 'insertCompositionText' ? input.data : null;
  };
  const compositionEnd = (event: CompositionEvent) => {
    draft.composition(event.target === term.textarea && compositionText === event.data ? compositionText : null);
    composing = false;
    compositionText = null;
    /* xterm scheduled its write in the textarea handler before this
       bubbling event. Expire the exact commit immediately afterward. */
    window.setTimeout(() => draft.forgetDispatch(), 0);
  };
  root.addEventListener('paste', onPaste, true);
  root.addEventListener('compositionstart', compositionStart);
  root.addEventListener('input', compositionInput, true);
  root.addEventListener('compositionend', compositionEnd);
  const keys = term.onKey?.(({ key, domEvent }) => {
    draft.keyboard(key, domEvent.isTrusted);
    queueMicrotask(() => draft.forgetDispatch());
  });
  return () => {
    root.removeEventListener('paste', onPaste, true);
    root.removeEventListener('compositionstart', compositionStart);
    root.removeEventListener('input', compositionInput, true);
    root.removeEventListener('compositionend', compositionEnd);
    keys?.dispose();
  };
}

/* Whether the user may type into the agent now. `readOnly` sends nothing
   from the view; `keysOff` sends only xterm's answers to the program's
   queries (TerminalDraft.queryAnswer), which a starting program may wait on. The epoch
   moves on each change, so a keystroke queued behind a slow receipt is
   dropped when the tab turned read-only while it waited. */
interface InputGate { readOnly: boolean; keysOff: boolean; epoch: number }
type InputGateState = Omit<InputGate, 'epoch'>;

/* What the Terminal's image intake (terminalImages.ts) reads from the page
   at each paste, drop and upload. Until the page sets it, the intake knows
   no project and takes no image. */
interface ImageIntakeState {
  projectId: string | null;
  running: boolean;
  show: (line: TerminalImageLine | null) => void;
}

/* The agent's buffer as a terminal source. For a launch, a line the user
   submits is registered before its Enter reaches the pty, and a slow receipt
   holds later keystrokes in order for this tab only. */
function agentTerminalSource(sessionId: string, launchSeq: number | undefined): {
  source: TerminalSource; watchInput: TerminalInputWatch; setGate: (state: InputGateState) => void;
  setImageIntake: (state: ImageIntakeState) => void;
} {
  const draft = new TerminalDraft();
  const images: ImageIntakeState = { projectId: null, running: true, show: () => {} };
  const gate: InputGate = { readOnly: false, keysOff: false, epoch: 0 };
  const closed = (data: string) => gate.readOnly || (gate.keysOff && !draft.queryAnswer(data));
  let pendingInput: Promise<void> | null = null;
  const send = (data: string) => {
    if (launchSeq === undefined) factoryLaunch.write(sessionId, data);
    else factoryLaunch.write(sessionId, data, launchSeq);
  };
  const source: TerminalSource = {
    page: (after) => factoryLaunch.page(sessionId, after),
    subscribe: (onChunk) => factoryLaunch.onData((id, chunk) => { if (id === sessionId) onChunk(chunk); }),
    write: (data) => {
      if (closed(data)) return;
      const epoch = gate.epoch;
      const current = () => !closed(data) && gate.epoch === epoch;
      const submit = launchSeq ? draft.write(data) : null;
      if (!submit && !pendingInput) {
        send(data);
        return;
      }
      const next = (pendingInput ?? Promise.resolve()).then(async () => {
        if (!current()) return;
        if (submit && launchSeq !== undefined) {
          try {
            await attestTerminalInput(getApiOrigin(), sessionId, launchSeq, submit);
          } catch { /* An unavailable receipt leaves the submitted turn unmarked. */ }
        }
        if (current()) send(data);
      });
      pendingInput = next;
      void next.finally(() => { if (pendingInput === next) pendingInput = null; });
    },
    resize: (cols, rows) => factoryLaunch.resize(sessionId, cols, rows),
  };
  const setGate = ({ readOnly, keysOff }: InputGateState) => {
    if (readOnly !== gate.readOnly || keysOff !== gate.keysOff) Object.assign(gate, { readOnly, keysOff, epoch: gate.epoch + 1 });
  };
  const watchInput: TerminalInputWatch = (term, root) => {
    const stopInput = watchTerminalInput(draft, term, root);
    const stopImages = watchTerminalImages(term, root, {
      projectId: () => images.projectId,
      input: () => (!images.running ? 'stopped' : gate.readOnly || gate.keysOff ? 'closed' : 'open'),
      expectPaste: (text) => draft.expectPaste(text),
      forgetPaste: () => draft.forgetDispatch(),
      show: (line) => images.show(line),
    }, isMac());
    return () => {
      stopImages();
      stopInput();
    };
  };
  return { source, watchInput, setGate, setImageIntake: (state) => { Object.assign(images, state); } };
}

/* Scrolls the terminal to Claude Code's prompt before (-1) or after (1)
   the top of the view, or to the end past the last one. */
function jumpToPrompt(term: Terminal, direction: -1 | 1, landing: { current: PromptLanding | null }): void {
  const buffer = term.buffer.active;
  const rows = promptRows(buffer);
  const from = promptJumpFrom(rows, buffer.viewportY, buffer.viewportY >= buffer.baseY, landing.current);
  const prompt = promptJumpTarget(rows, from, direction);
  if (prompt !== null) {
    term.scrollToLine(Math.max(0, prompt - PROMPT_CONTEXT_ROWS));
    landing.current = { prompt, viewportTop: term.buffer.active.viewportY };
  } else if (direction > 0) {
    term.scrollToBottom();
    landing.current = null;
  }
}

/* A hosted agent's Terminal over desktop main's buffer, through the shared
   terminal view. Unmounting closes only the view: the agent keeps running.
   Only the focused terminal sizes the pty and passes on the answers to its
   queries. A Terminal that opens leaves the keyboard where it is, unless
   `keyboard` owes it to this one (terminalKeyboard.ts). A view that can't open, such as when xterm fails to load, says
   the Terminal is unavailable and offers Retry, which opens the view again.
   A read-only view shows the agent's output and sends none of the user's
   keys. A view with `keysOff` sends none of them either, but still passes
   xterm's answers to the program's queries on, so a process that starts
   meanwhile, as a plan's restart's does, gets them.

   A findable Terminal, a Claude Code agent's, opens its find bar on Cmd+F
   while it shows, and Cmd+↑ and Cmd+↓ in it or its bar step between the
   prompts Claude Code took (terminalFind.ts).

   An image pasted or dropped into the Terminal goes into the project's
   Library and its path into the agent's prompt (terminalImages.ts), with a
   line above the Terminal while it saves or when it isn't added.
   `projectId` names the project, null while the page doesn't know it, and
   `running` says whether the agent's process still runs.

   A right-click on selected text offers New session and Copy, where the
   agent takes a session. Any other right-click is the terminal's own. */
export function AgentTerminal({ sessionId, launchSeq, projectId = null, running = true, focused = true, readOnly = false, keysOff = false, findable = false, keyboard }: {
  sessionId: string; launchSeq?: number; projectId?: string | null; running?: boolean; focused?: boolean; readOnly?: boolean; keysOff?: boolean;
  findable?: boolean;
  /* The page's. Without it, the Terminal takes the keyboard only from a click. */
  keyboard?: TerminalKeyboard;
}) {
  const { t } = useTranslation('factory');
  const [imageLine, setImageLine] = useState<TerminalImageLine | null>(null);
  const { source, watchInput: watchSource, setGate, setImageIntake } = useMemo(() => agentTerminalSource(sessionId, launchSeq), [sessionId, launchSeq]);
  const session = useNewSession(sessionId);
  const sessionOffered = useRef(false);
  useLayoutEffect(() => { sessionOffered.current = session !== null; });
  const [menu, setMenu] = useState<TerminalMenuAt | null>(null);
  /* New session's box takes the keyboard from the menu. */
  const opensBox = useRef(false);
  const newSession = useNewSessionItem(session, () => {
    if (!menu) return;
    opensBox.current = true;
    session?.open(menu.selection, { text: menu.text, source: 'terminal' });
  });
  const watchInput = useCallback<TerminalInputWatch>((term, root) => {
    const stopSource = watchSource(term, root);
    const stopMenu = watchTerminalMenu(term, root, { mac: isMac(), offered: () => sessionOffered.current, open: setMenu });
    return () => {
      stopMenu();
      stopSource();
    };
  }, [watchSource]);
  useLayoutEffect(() => { setImageIntake({ projectId, running, show: setImageLine }); }, [setImageIntake, projectId, running]);
  /* Before the terminal opens, so no key reaches a read-only view. */
  useLayoutEffect(() => { setGate({ readOnly, keysOff }); }, [setGate, readOnly, keysOff]);
  const [failedSource, setFailedSource] = useState<TerminalSource | null>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const focusTerminal = useRef<(() => void) | null>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const findInput = useRef<HTMLInputElement>(null);
  const landing = useRef<PromptLanding | null>(null);
  const [terminal, setTerminal] = useState<{ source: TerminalSource; term: Terminal } | null>(null);
  const [finding, setFinding] = useState(false);
  /* Counts the asks to find, so each one focuses the input again. */
  const [findAsks, setFindAsks] = useState(0);
  const term = terminal?.source === source ? terminal.term : null;

  /* The pill's press may come while another view hides the Terminal, which
     can't take focus until the page has drawn it. */
  const takeKeyboard = useCallback(() => {
    const focus = focusTerminal.current;
    if (focused && focus && keyboard?.take(sessionId)) focus();
  }, [focused, keyboard, sessionId]);
  useEffect(() => {
    takeKeyboard();
    return keyboard?.onPress(takeKeyboard);
  }, [keyboard, takeKeyboard]);
  /* A layout effect's cleanup runs before the closed view leaves the page, while it still holds focus. */
  useLayoutEffect(() => () => {
    const input = terminalRef.current?.textarea;
    if (input && input === document.activeElement) keyboard?.replaced(sessionId);
  }, [keyboard, sessionId]);

  useEffect(() => {
    if (!findable || !focused || !term) return;
    const handle = (event: KeyboardEvent) => {
      const action = terminalFindKey(event);
      if (!action || event.defaultPrevented || event.isComposing || dialogOwnsFactoryKeys(event.composedPath()[0])) return;
      if (action === 'find') {
        /* A field beside the terminal, such as a work item's document on its
           Overview, keeps its own Cmd+F. */
        const field = event.composedPath()[0];
        if (isFactoryField(field) && !(field instanceof Node && frameRef.current?.contains(field))) return;
        event.preventDefault();
        setFinding(true);
        setFindAsks(asks => asks + 1);
        return;
      }
      /* Cmd+↑ and Cmd+↓ move the caret in a field elsewhere on the page. */
      const target = event.composedPath()[0];
      if (!(target instanceof Node) || !frameRef.current?.contains(target)) return;
      event.preventDefault();
      jumpToPrompt(term, action === 'previousPrompt' ? -1 : 1, landing);
    };
    window.addEventListener('keydown', handle);
    return () => window.removeEventListener('keydown', handle);
  }, [findable, focused, term]);

  useEffect(() => {
    if (!finding || findAsks === 0) return;
    findInput.current?.focus();
    findInput.current?.select();
  }, [finding, findAsks]);

  if (failedSource === source) return <Alert role="alert" variant="danger"
    actions={<Button size="sm" onClick={() => setFailedSource(null)}>{t('launch.retry')}</Button>}>{t('agent.terminalUnavailable')}</Alert>;
  const processKey = launchSeq === undefined ? sessionId : `${sessionId}:${launchSeq}`;
  const view = <TerminalView source={source} foreground="--ink" watchInput={watchInput} focusOnReady={() => focused && keyboard?.take(sessionId) === true} sizesProcess={focused} processKey={processKey}
    className="factory-agent__terminal" label={t('agent.terminal')} onError={() => setFailedSource(source)}
    terminalRef={terminalRef} focusRef={focusTerminal}
    {...findable && { findKeys: true,
      onReady: () => { if (terminalRef.current) setTerminal({ source, term: terminalRef.current }); } }} />;
  /* Mounted throughout, so a screen reader hears each line when it comes. */
  const line = <p role="status" className={'factory-agent__image-line ' + (imageLine?.kind === 'refused' ? 'text-warning-text' : 'text-ink-3')}>
    {imageLine?.text}
  </p>;
  const leaveMenu = () => {
    if (!opensBox.current) focusTerminal.current?.();
    opensBox.current = false;
    return false;
  };
  const selectionMenu = menu && newSession && <Menu open anchor={menu.pointer} align="start" onClose={() => setMenu(null)} finalFocus={leaveMenu} items={[
    menuItem(newSession), { id: 'copy', label: t('asks.copy'), hint: copyHint(true), onClick: () => { void copyText(menu.text); } },
  ]} />;
  if (!findable) return <>{line}{view}{selectionMenu}</>;
  const closeFind = () => {
    setFinding(false);
    focusTerminal.current?.();
  };
  return <div ref={frameRef} className="factory-agent__terminal-frame">
    {line}
    {finding && term && <TerminalFindBar terminal={term} inputRef={findInput} onClose={closeFind}
      onPrompt={direction => jumpToPrompt(term, direction, landing)} />}
    {view}
    {selectionMenu}
  </div>;
}
