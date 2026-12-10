import { useLayoutEffect, useMemo, useState } from 'react';
import type { Terminal } from '@xterm/xterm';
import { attestTerminalInput, TerminalDraft } from './inputOrigins';
import { factoryLaunch, getApiOrigin } from '../../../platform/host';
import { useTranslation } from '../../../lib/i18n';
import Alert from '../../components/ui/Alert';
import Button from '../../components/ui/Button';
import { TerminalView, type TerminalInputWatch, type TerminalSource } from '../../terminal/TerminalView';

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

/* Whether the user may type into the agent now. The epoch moves on each
   change, so a keystroke queued behind a slow receipt is dropped when the tab
   turned read-only while it waited. */
interface InputGate { readOnly: boolean; epoch: number }

/* The agent's buffer as a terminal source. For a launch, a line the user
   submits is registered before its Enter reaches the pty, and a slow receipt
   holds later keystrokes in order for this tab only. */
function agentTerminalSource(sessionId: string, launchSeq: number | undefined): {
  source: TerminalSource; watchInput: TerminalInputWatch; setReadOnly: (readOnly: boolean) => void;
} {
  const draft = new TerminalDraft();
  const gate: InputGate = { readOnly: false, epoch: 0 };
  let pendingInput: Promise<void> | null = null;
  const send = (data: string) => {
    if (launchSeq === undefined) factoryLaunch.write(sessionId, data);
    else factoryLaunch.write(sessionId, data, launchSeq);
  };
  const source: TerminalSource = {
    page: (after) => factoryLaunch.page(sessionId, after),
    subscribe: (onChunk) => factoryLaunch.onData((id, chunk) => { if (id === sessionId) onChunk(chunk); }),
    write: (data) => {
      if (gate.readOnly) return;
      const epoch = gate.epoch;
      const current = () => !gate.readOnly && gate.epoch === epoch;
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
  const setReadOnly = (readOnly: boolean) => {
    if (readOnly !== gate.readOnly) Object.assign(gate, { readOnly, epoch: gate.epoch + 1 });
  };
  return { source, watchInput: (term, root) => watchTerminalInput(draft, term, root), setReadOnly };
}

/* A hosted agent's Terminal over desktop main's buffer, through the shared
   terminal view. Unmounting closes only the view: the agent keeps running.
   When the agent shows in both panes of the split, only the focused pane
   takes focus on open, sizes the pty and passes on the answers to its
   queries. A view that can't open, such as when xterm fails to load, says
   the Terminal is unavailable and offers Retry, which opens the view again.
   A read-only view shows the agent's output and sends none of the user's
   keys. */
export function AgentTerminal({ sessionId, launchSeq, focused = true, readOnly = false }: { sessionId: string; launchSeq?: number; focused?: boolean; readOnly?: boolean }) {
  const { t } = useTranslation('factory');
  const { source, watchInput, setReadOnly } = useMemo(() => agentTerminalSource(sessionId, launchSeq), [sessionId, launchSeq]);
  /* Before the terminal opens, so no key reaches a read-only view. */
  useLayoutEffect(() => { setReadOnly(readOnly); }, [setReadOnly, readOnly]);
  const [failedSource, setFailedSource] = useState<TerminalSource | null>(null);
  if (failedSource === source) return <Alert role="alert" variant="danger"
    actions={<Button size="sm" onClick={() => setFailedSource(null)}>{t('launch.retry')}</Button>}>{t('agent.terminalUnavailable')}</Alert>;
  const processKey = launchSeq === undefined ? sessionId : `${sessionId}:${launchSeq}`;
  return <TerminalView source={source} foreground="--ink" watchInput={watchInput} focusOnReady={focused} sizesProcess={focused} processKey={processKey}
    className="factory-agent__terminal" label={t('agent.terminal')} onError={() => setFailedSource(source)} />;
}
