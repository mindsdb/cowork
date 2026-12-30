// The viewer's chat bar (ENG-4227): a thin composer at the bottom of Preview,
// styled like the review composer, with the thread of quick edits above it
// and, when the server can edit directly, the composer's model picker beside
// send. State and the stream live in useQuickEdit; this file only draws them.
//
// A message handed to the chat shows the agent's reply here as it streams,
// read from the chat's own task state (lib/quickEditPrompt chatReplyFor), in
// a chat or on Live Artifacts alike (ENG-4560), with the agent's steps as
// they happen, the chat's own step block, so a long run shows what it is
// doing (ENG-5490). Closing the viewer shows that
// chat (or the host opens it), so the bar offers "Open in chat" only while the
// turn waits for an answer there. Once the agent has answered a comment sent
// to it, the bar asks whether to resolve the comment.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ToggleGroup as BaseToggleGroup } from '@base-ui/react/toggle-group';
import { Toggle as BaseToggle } from '@base-ui/react/toggle';
import Ico from '../../Icons';
import { ArrowUpIcon } from '../comments/icons';
import { Button, Spinner, Tooltip } from '../../ui';
import { MarkdownContent } from '../../markdown/MarkdownContent';
import { chatReplyFor } from '../../../lib/quickEditPrompt';
import { ThinkingBlock } from '../../thinking/ThinkingBlock';
import { stepDisplayLabel } from '../../../lib/responseStreamAdapter';
import { useImageAttachments } from '../../../lib/imageAttachments';
import { imageRefNumbers, imageRefNumbersForAdded, insertImageRefs, removeImageRef } from '../../../lib/imageRefs';
import { FileDropOverlay } from '../../../lib/useFileDrop';
import { AttachmentStrip } from '../../AttachmentChip';
import { AttachmentThumbnail } from '../../AttachmentThumbnail';
import { useTranslation } from '../../../../lib/i18n';

const MAX_HEIGHT = 120; // px — ~5 lines before the textarea scrolls
// The thread grows to this, then scrolls (same as .artifact-quick-edit-thread).
const MAX_THREAD_HEIGHT = 168;

/*
 * Motion (ENG-4227): the thread's height follows its content through a
 * measured height transition (--dur-layout, --ease-out), so it grows instead
 * of snapping, and each message enters once with a short fade and rise
 * (.is-entering, removed on animationend so a streaming update never starts
 * it again). Both run on --dur-layout, which prefers-reduced-motion sets to
 * 0ms, and the reduced-motion rule drops the rise.
 */
// After the viewer's open animation (--dur-modal, 150ms) has settled.
export const AUTOFOCUS_DELAY_MS = 220;
const PHONE_MAX_WIDTH = 768;

/** Touch or phone width, where focusing an input pops the keyboard. */
export function isTouchViewport() {
  try {
    if (window.matchMedia?.('(pointer: coarse)')?.matches) return true;
  } catch { /* no media queries: judge by width */ }
  return (window.innerWidth || 0) > 0 && window.innerWidth < PHONE_MAX_WIDTH;
}

const isTypingTarget = (el) => !!el && (el.isContentEditable
  || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));

/*
 * Puts the caret in the bar when the viewer opens, and when Live edit is
 * turned on, so it reads as the place to type (ENG-4227). Once per
 * `focusRequest` (the viewer bumps it for those two moments, and remembers
 * the one it already used in `focusUsed`), after the open animation, and only
 * when nobody has started elsewhere: no click or key since the request, no
 * other field focused, and never on a touch or phone-width screen.
 */
function useAutoFocus(inputRef, { focusRequest, focusUsed: focusUsedRef, blocked }) {
  useEffect(() => {
    if (!focusRequest || !focusUsedRef || focusUsedRef.current === focusRequest) return undefined;
    if (blocked || isTouchViewport()) {
      focusUsedRef.current = focusRequest;
      return undefined;
    }
    let interacted = false;
    const onInteract = () => { interacted = true; };
    document.addEventListener('pointerdown', onInteract, true);
    document.addEventListener('keydown', onInteract, true);
    // Used up when the timer fires, not when it is set: StrictMode runs this
    // effect twice, and the first run's timer is cleared before it fires.
    const timer = setTimeout(() => {
      focusUsedRef.current = focusRequest;
      const input = inputRef.current;
      const active = document.activeElement;
      if (interacted || !input || input.disabled) return;
      if (active && active !== input && isTypingTarget(active)) return;
      input.focus({ preventScroll: true });
    }, AUTOFOCUS_DELAY_MS);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('pointerdown', onInteract, true);
      document.removeEventListener('keydown', onInteract, true);
    };
  }, [focusRequest, focusUsedRef, blocked, inputRef]);
}

function useThreadHeight(innerRef, active) {
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const el = innerRef.current;
    if (!active || !el) { setHeight(0); return undefined; }
    const measure = () => setHeight(Math.min(el.scrollHeight, MAX_THREAD_HEIGHT));
    // A frame later, so a thread that just appeared grows from nothing.
    const frame = requestAnimationFrame(measure);
    if (typeof ResizeObserver === 'undefined') return () => cancelAnimationFrame(frame);
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => { cancelAnimationFrame(frame); observer.disconnect(); };
  }, [innerRef, active]);
  return height;
}
const KNOWN_STAGES = new Set(['reading', 'writing', 'checking', 'fixing', 'publishing']);

// The images a sent message carried, small, under its text.
function SentImages({ images }) {
  if (!images?.length) return null;
  return (
    <span className="artifact-quick-edit-msg-images">
      {images.map((image) => (
        <AttachmentThumbnail key={image.id} file={image.pendingFile} cover size={40} alt={image.name || ''} />
      ))}
    </span>
  );
}

// A quiet action under a reply: icon and label in ink-3, filled on hover, the
// composer's ghost-button treatment at reply size.
function ReplyAction({ icon, label, onClick, disabled = false, busy = false }) {
  return (
    <Button variant="subtle" size="xxs"
      className="whitespace-nowrap"
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      onClick={onClick}
    >
      {busy ? <Spinner /> : icon}
      <span>{label}</span>
    </Button>
  );
}

function OpenInChat({ onOpenChat }) {
  const { t } = useTranslation('artifacts');
  if (!onOpenChat) return null;
  return <ReplyAction icon={Ico.arrowUpRight(14)} label={t('quickEdit.openInChat')} onClick={onOpenChat} />;
}

const CLOSED_THREAD = new Set(['resolved', 'dismissed']);

/*
 * After the agent answered a comment sent to it (Address with agent), the
 * comment is not resolved for the person: the bar asks, with Resolve beside
 * the question (ENG-4560). `choice` is this bar's own record for the reply:
 * 'resolving', 'resolved', 'failed' or 'dismissed'.
 */
function ResolveThreadPrompt({ reply, choice, threadStatus, onResolve, onDismiss }) {
  const { t } = useTranslation('artifacts');
  if (choice === 'resolved') {
    return (
      <span className="artifact-quick-edit-resolve is-done" role="status">
        {Ico.check(14)}<span>{t('quickEdit.resolveThread.resolved')}</span>
      </span>
    );
  }
  if (choice === 'dismissed') return null;
  // Resolved or dismissed some other way since: nothing left to ask.
  if (choice !== 'resolving' && CLOSED_THREAD.has(threadStatus?.(reply.threadId))) return null;
  return (
    <div className="artifact-quick-edit-resolve" role="group" aria-label={t('quickEdit.resolveThread.question')}>
      <span className="artifact-quick-edit-resolve-question">{t('quickEdit.resolveThread.question')}</span>
      <span className="artifact-quick-edit-actions">
        <ReplyAction
          icon={Ico.check(14)}
          label={t('quickEdit.resolveThread.resolve')}
          busy={choice === 'resolving'}
          onClick={onResolve}
        />
        <ReplyAction
          icon={Ico.close(14)}
          label={t('quickEdit.resolveThread.notNow')}
          disabled={choice === 'resolving'}
          onClick={onDismiss}
        />
      </span>
      {choice === 'failed' && (
        <div className="artifact-quick-edit-error" role="alert">{t('quickEdit.resolveThread.failed')}</div>
      )}
    </div>
  );
}

// The agent's steps for a message that went to the chat: the chat's step
// block, open while it works and folded to "Worked for …" after, in a box
// that scrolls (and follows the newest step) so a long run doesn't push the
// preview away.
function MirrorSteps({ mirror }) {
  const { t } = useTranslation('artifacts');
  const boxRef = useRef(null);
  const { steps, active } = mirror;
  const current = active ? [...steps].reverse().find((s) => s.status === 'in_progress') : null;
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (box && active) box.scrollTop = box.scrollHeight;
  }, [steps, active, mirror.currentThought]);
  if (!active && steps.length === 0) return null;
  return (
    <div ref={boxRef} className="artifact-quick-edit-steps">
      <ThinkingBlock
        steps={steps}
        isActive={active}
        startedAt={mirror.startedAt}
        endedAt={mirror.endedAt}
        currentThought={mirror.currentThought}
        currentLabel={(current && stepDisplayLabel(current)) || t('quickEdit.workingOnIt')}
      />
    </div>
  );
}

// The reply of a message that went to the chat, mirrored from it.
function ChatMirror({ reply, chatMessages, onOpenChat, resolve = null }) {
  const { t } = useTranslation('artifacts');
  const mirror = chatMessages ? chatReplyFor(chatMessages, reply.chatPrompt, reply.chatBefore || 0) : null;
  // A comment's message, its turn over (no live row, no question waiting,
  // no error): ask whether the comment is resolved.
  const askResolve = !!resolve && !!reply.threadId && !!mirror
    && !mirror.live && !mirror.needsAnswer && !mirror.failed;
  const resolvePrompt = askResolve ? (
    <ResolveThreadPrompt
      reply={reply}
      choice={resolve.choiceFor(reply.id)}
      threadStatus={resolve.threadStatus}
      onResolve={() => resolve.resolve(reply)}
      onDismiss={() => resolve.dismiss(reply)}
    />
  ) : null;
  const steps = mirror ? <MirrorSteps mirror={mirror} /> : null;
  // The step block's header says the agent is working; no second spinner.
  const working = !!mirror?.active;
  if (mirror?.needsAnswer) {
    return (
      <>
        {steps}
        <span className="artifact-quick-edit-muted">{t('quickEdit.needsAnswer')}</span>
        <div className="artifact-quick-edit-actions"><OpenInChat onOpenChat={onOpenChat} /></div>
      </>
    );
  }
  if (mirror?.text) {
    return (
      <>
        {steps}
        <div className="artifact-quick-edit-mirror" data-live={mirror.live || undefined}>
          <MarkdownContent text={mirror.text} id={`quick-edit-${reply.id}`} complete={!mirror.live} size="dense" isAssistant animateStreamingWords={false} />
        </div>
        {mirror.live && !working && (
          <div className="artifact-quick-edit-actions"><span className="artifact-quick-edit-status"><Spinner /></span></div>
        )}
        {resolvePrompt}
      </>
    );
  }
  // Working, or done with nothing to say beyond its steps.
  if (working || (mirror && !mirror.live && !mirror.failed && mirror.steps.length > 0)) {
    return <>{steps}{resolvePrompt}</>;
  }
  // Not in the chat yet (or its live row has not started): working on it.
  const failed = !!mirror?.failed;
  return (
    <>
      {steps}
      <span className="artifact-quick-edit-status" role="status">
        {!failed && !askResolve ? <Spinner /> : null}{failed ? t('quickEdit.chatStopped') : t('quickEdit.workingOnIt')}
      </span>
      {resolvePrompt}
    </>
  );
}

// What a finished reply offers beside its bubble, on the same row: Undo (and
// its Undoing… / Undone states) after an applied edit, "Ask the agent
// instead" after a failed one or an answer. Null for any other reply.
const hasReplySide = (reply, canUndo) => (reply.state === 'applied' && (reply.undone || canUndo))
  || reply.state === 'failed' || reply.state === 'replied';

function ReplySide({ reply, canUndo, busy, onUndo, onAskAgent }) {
  const { t } = useTranslation('artifacts');
  if (reply.state === 'applied') {
    if (reply.undone) {
      return (
        <span className="artifact-quick-edit-action is-done" role="status">
          {Ico.check(14)}<span>{t('quickEdit.undone')}</span>
        </span>
      );
    }
    if (!canUndo) return null;
    return (
      <ReplyAction
        icon={Ico.undo(14)}
        label={reply.undoing ? t('quickEdit.undoing') : t('quickEdit.undo')}
        busy={!!reply.undoing}
        disabled={busy}
        onClick={onUndo}
      />
    );
  }
  if (reply.state === 'failed' || reply.state === 'replied') {
    return <ReplyAction icon={Ico.sparkle(14)} label={t('quickEdit.askAgent')} disabled={busy} onClick={onAskAgent} />;
  }
  return null;
}

function ReplyStatus({ reply, onOpenChat, chatMessages, resolve }) {
  const { t } = useTranslation('artifacts');
  if (reply.state === 'running' || reply.state === 'handing-off') {
    const stage = reply.state === 'handing-off'
      ? t('quickEdit.handingOff')
      : KNOWN_STAGES.has(reply.stage)
        ? t(`quickEdit.stage.${reply.stage}`)
        : reply.route === 'agent'
          ? t('quickEdit.route.agent')
          : reply.route === 'reply'
            ? t('quickEdit.route.reply')
            : reply.route === 'edit'
              ? t('quickEdit.route.edit')
              : t('quickEdit.stage.routing');
    return (
      <span className="artifact-quick-edit-status" role="status">
        <Spinner /> {stage}
      </span>
    );
  }
  if (reply.state === 'applied') {
    return (
      <>
        <span>{reply.summary || t('quickEdit.applied')}</span>
        {reply.undoError && <div className="artifact-quick-edit-error" role="alert">{reply.undoError}</div>}
      </>
    );
  }
  if (reply.state === 'noop') {
    return <span>{t('quickEdit.noop')}{reply.summary ? ` ${reply.summary}` : ''}</span>;
  }
  if (reply.state === 'failed') {
    return (
      <>
        <span>{reply.summary || t('quickEdit.failed')}</span>
      </>
    );
  }
  // An answer to a question about the artifact, set like the chat's replies.
  if (reply.state === 'replied') {
    return (
      <div className="artifact-quick-edit-mirror">
        <MarkdownContent text={reply.summary} id={`quick-edit-${reply.id}`} complete size="dense" isAssistant animateStreamingWords={false} />
      </div>
    );
  }
  if (reply.state === 'chat') {
    return <ChatMirror reply={reply} chatMessages={chatMessages} onOpenChat={onOpenChat} resolve={resolve} />;
  }
  return <span className="artifact-quick-edit-error" role="alert">{reply.error || t('quickEdit.errors.failed')}</span>;
}

/**
 * `unsaved`: the code editor holds text never saved. Sending then asks first,
 * in a small confirm anchored to the bar: save and send (through
 * `onSaveUnsaved`, which resolves to the new revision's id, or null when the
 * save failed), discard and send (`onDiscardUnsaved`), or cancel.
 */
export function QuickEditBar({
  controller, onOpenChat, chatMessages = null, picker = null,
  focusRequest = 0, focusUsed = null,
  unsaved = false, onSaveUnsaved, onDiscardUnsaved,
  // `threadStatus(threadId)`: a comment's status now. `onResolveThread`
  // resolves it (truthy when it did). Together they let a comment the agent
  // answered in the chat be resolved from here (ENG-4560).
  threadStatus = null, onResolveThread = null,
  // What a request is about, on a video (ENG-6072): `{ value, options:
  // [{ value, label, ariaLabel }], onChange, resolve }`. `resolve()` answers
  // `{ anchor, line, label }` for the part chosen, or null for the whole
  // video, read as the message is sent. Absent: the bar has no scope control.
  scope = null,
}) {
  const { t } = useTranslation('artifacts');
  const {
    messages, running, direct = true, send, askAgent, undo, undoableId,
    queue = [], removeQueued,
  } = controller;
  const [text, setText] = useState('');
  const taRef = useRef(null);
  // Pasted or dropped images get `[image n]` at the caret, numbered in the
  // order they were added, like the main composer's (ENG-5498): the agent
  // they go to sees each image under the same label.
  const onImagesAdded = useCallback((added, before) => {
    const numbers = imageRefNumbersForAdded(before, added);
    if (!numbers.length) return;
    const ta = taRef.current;
    const caret = ta && typeof ta.selectionEnd === 'number' ? ta.selectionEnd : null;
    let nextCaret = null;
    setText((prev) => {
      const out = insertImageRefs(prev, caret ?? prev.length, numbers);
      nextCaret = out.caret;
      return out.text;
    });
    requestAnimationFrame(() => {
      const el = taRef.current;
      if (el && nextCaret != null) el.setSelectionRange(nextCaret, nextCaret);
    });
  }, []);
  // Pasted or dropped images, sent with the message (ENG-4410).
  const attachments = useImageAttachments({ disabled: running, onAdded: onImagesAdded });
  const imageRefs = imageRefNumbers(attachments.images);
  const removeImage = useCallback((id) => {
    const n = imageRefNumbers(attachments.images).get(id);
    if (n != null) {
      const ta = taRef.current;
      setText((prev) => removeImageRef(prev, n, ta?.selectionEnd ?? prev.length).text);
    }
    attachments.remove(id);
  }, [attachments]);
  const threadRef = useRef(null);
  const threadInnerRef = useRef(null);
  useAutoFocus(taRef, { focusRequest, focusUsed, blocked: unsaved });
  // The unsaved-changes confirm: null, 'open', or 'saving' while a save runs.
  const [confirm, setConfirm] = useState(null);
  const [sendError, setSendError] = useState('');
  // What the person chose at each reply's "Mark the comment as resolved?".
  const [resolveChoices, setResolveChoices] = useState({});
  const chooseResolve = useCallback((replyId, choice) => {
    setResolveChoices((prev) => ({ ...prev, [replyId]: choice }));
  }, []);
  const resolve = onResolveThread ? {
    threadStatus,
    choiceFor: (replyId) => resolveChoices[replyId] || null,
    dismiss: (reply) => chooseResolve(reply.id, 'dismissed'),
    resolve: async (reply) => {
      chooseResolve(reply.id, 'resolving');
      let ok;
      try { ok = await onResolveThread(reply.threadId); } catch { ok = false; }
      chooseResolve(reply.id, ok === false ? 'failed' : 'resolved');
    },
  } : null;
  const threadHeight = useThreadHeight(threadInnerRef, messages.length > 0);
  // The thread floats over the artifact rather than pushing it up (ENG-4455).
  // It opens when the pointer comes back over the bar, on a click into it
  // (even into an input that kept the focus) or the focus arriving there,
  // and when a message arrives
  // or a reply settles (applied, failed, answered, handed to the chat); it
  // folds away when the pointer goes back to the artifact, leaving the input,
  // or at once from its Hide button, for anyone who doesn't think to move
  // away, or on a click anywhere else once nothing is on its way, the
  // artifact included (ENG-4594).
  const [threadOpen, setThreadOpen] = useState(true);
  const barRef = useRef(null);
  // A change on its way: an edit running here, or a message the agent is
  // answering in the chat (its live row). The thread stays open meanwhile.
  const lastReply = [...messages].reverse().find((m) => m.role === 'assistant') || null;
  const working = running
    || lastReply?.state === 'running' || lastReply?.state === 'handing-off'
    || (lastReply?.state === 'chat' && !!chatMessages?.some((m) => m?.role === '_streaming'));
  // A click elsewhere folds it, once nothing is on its way (ENG-4594). A
  // click in the artifact never reaches this document, as the preview is
  // its own frame: the focus moving into a frame stands for it. Menus the
  // bar opens (the model picker) are portaled out of it and don't count.
  useEffect(() => {
    if (!threadOpen || working || messages.length === 0) return undefined;
    const fold = () => {
      // Folding would hide the focused Undo or Ask the agent instead.
      if (threadRef.current?.contains(document.activeElement)) return;
      setThreadOpen(false);
    };
    const onPointerDown = (e) => {
      const target = e.target;
      if (!(target instanceof Element)) return;
      if (barRef.current?.contains(target)) return;
      if (target.closest('[role="menu"], [role="listbox"], [role="option"], [role="tooltip"]')) return;
      fold();
    };
    const onWindowBlur = () => {
      // After the focus has moved: into a frame (the artifact), not to
      // another app.
      setTimeout(() => {
        if (document.activeElement?.tagName === 'IFRAME') fold();
      }, 0);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('blur', onWindowBlur);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('blur', onWindowBlur);
    };
  }, [threadOpen, working, messages.length]);
  const lastStageRef = useRef('');
  useEffect(() => {
    const last = messages[messages.length - 1];
    const stage = last ? `${messages.length}:${last.id}:${last.state || ''}` : '';
    if (stage && stage !== lastStageRef.current) setThreadOpen(true);
    lastStageRef.current = stage;
  }, [messages]);
  // Messages whose entrance has played: they never get .is-entering again.
  const [enteredIds, setEnteredIds] = useState(() => new Set());
  const entered = useCallback((id) => {
    setEnteredIds((ids) => (ids.has(id) ? ids : new Set(ids).add(id)));
  }, []);
  const entryClass = (id) => (enteredIds.has(id) ? '' : ' is-entering');

  const grow = useCallback(() => {
    const ta = taRef.current;
    if (!ta) return;
    ta.style.height = 'auto';
    const h = Math.min(MAX_HEIGHT, ta.scrollHeight);
    ta.style.height = `${h}px`;
    ta.style.overflowY = ta.scrollHeight > MAX_HEIGHT ? 'auto' : 'hidden';
  }, []);

  // Keep the newest reply in view as it moves through its stages.
  useEffect(() => {
    const el = threadRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, threadHeight]);

  // A message sent while another runs joins the queue (useQuickEdit).
  const canSend = !confirm && !!text.trim();

  const dispatch = useCallback((options) => {
    const message = text;
    const images = attachments.images;
    setText('');
    attachments.clear();
    setConfirm(null);
    requestAnimationFrame(grow);
    const scoped = scope?.resolve?.() || null;
    void send(message, {
      ...options,
      images,
      ...(scoped ? { anchor: scoped.anchor, scopeLine: scoped.line, scopeLabel: scoped.label } : {}),
    });
  }, [attachments, grow, scope, send, text]);

  const submit = useCallback(() => {
    if (!canSend) return;
    setSendError('');
    // Unsaved editor text: ask before the edit lands on top of it.
    if (unsaved) {
      setConfirm('open');
      return;
    }
    dispatch();
  }, [canSend, dispatch, unsaved]);

  const saveAndSend = useCallback(async () => {
    setConfirm('saving');
    let revisionId;
    try {
      revisionId = await onSaveUnsaved?.();
    } catch {
      revisionId = null;
    }
    if (!revisionId) {
      // Nothing is sent and the message stays in the input.
      setConfirm(null);
      setSendError(t('quickEdit.unsavedConfirm.saveFailed'));
      return;
    }
    dispatch({ expectedRevisionId: revisionId });
  }, [dispatch, onSaveUnsaved, t]);

  const discardAndSend = useCallback(() => {
    onDiscardUnsaved?.();
    dispatch();
  }, [dispatch, onDiscardUnsaved]);

  const cancelConfirm = useCallback(() => {
    setConfirm(null);
    taRef.current?.focus();
  }, []);

  return (
    <div
      ref={barRef}
      className="artifact-quick-edit"
      aria-label={t('quickEdit.ariaLabel')}
      role="region"
      onPointerEnter={() => setThreadOpen(true)}
      onPointerDown={() => setThreadOpen(true)}
      onPointerLeave={(e) => {
        if (e.pointerType === 'touch') return;
        // Folding would hide the focused Undo or Ask the agent instead.
        if (threadRef.current?.contains(document.activeElement)) return;
        // Nor while a change is on its way: the thread is where it shows.
        if (working) return;
        setThreadOpen(false);
      }}
      onFocus={() => setThreadOpen(true)}
    >
      {messages.length > 0 && (
        <div
          className="artifact-quick-edit-thread"
          ref={threadRef}
          aria-live="polite"
          data-open={threadOpen || undefined}
          style={{ height: threadHeight }}
        >
          {/* Pinned to the thread's top-right corner as it scrolls. The bar's
              own pointer and focus handlers open the thread on the way in;
              the click, which comes last, folds it. Its focus is dropped so
              the folded thread doesn't hold a hidden focused button. */}
          <div className="artifact-quick-edit-thread-head">
            <Tooltip content={t('quickEdit.hide')}>
              <Button variant="subtle" size="xxs" icon className="artifact-quick-edit-hide"
                aria-label={t('quickEdit.hide')}
                onClick={(e) => {
                  setThreadOpen(false);
                  e.currentTarget.blur();
                }}
              >
                {Ico.chevDown(14)}
              </Button>
            </Tooltip>
          </div>
          <div className="artifact-quick-edit-thread-inner" ref={threadInnerRef}>
          {messages.map((m) => (m.role === 'note' ? (
            <div
              key={m.id}
              className={`artifact-quick-edit-msg is-reply is-note${entryClass(m.id)}`}
              role="status"
              onAnimationEnd={() => entered(m.id)}
            >
              <span className="artifact-quick-edit-note">{Ico.check(14)} {m.text}</span>
            </div>
          ) : m.role === 'user' ? (
            <div
              key={m.id}
              className={`artifact-quick-edit-msg is-user${entryClass(m.id)}`}
              onAnimationEnd={() => entered(m.id)}
            >
              {m.scopeLabel && (
                <span className="artifact-quick-edit-scope-tag">
                  <span aria-hidden="true">{m.scopeLabel}</span>
                  <span className="sr-only">{t('quickEdit.scope.sentAt', { range: m.scopeLabel })}</span>
                </span>
              )}
              {m.text}<SentImages images={m.images} />
            </div>
          ) : (
            // The bubble takes the row's width; Undo or "Ask the agent instead"
            // sits beside it, centred on it, never shrinking or wrapping.
            <div
              key={m.id}
              className={`artifact-quick-edit-row${entryClass(m.id)}`}
              onAnimationEnd={(e) => { if (e.target === e.currentTarget) entered(m.id); }}
            >
              <div className="artifact-quick-edit-msg is-reply">
                <ReplyStatus
                  reply={m}
                  canUndo={m.id === undoableId}
                  busy={running}
                  onUndo={() => undo(m.id)}
                  onAskAgent={() => askAgent(m.id)}
                  onOpenChat={onOpenChat}
                  chatMessages={chatMessages}
                  resolve={resolve}
                />
              </div>
              {hasReplySide(m, m.id === undoableId) && (
                <div className="artifact-quick-edit-side">
                  <ReplySide
                    reply={m}
                    canUndo={m.id === undoableId}
                    busy={running}
                    onUndo={() => undo(m.id)}
                    onAskAgent={() => askAgent(m.id)}
                  />
                </div>
              )}
            </div>
          )))}
          </div>
        </div>
      )}
      {confirm && (
        <div
          className="artifact-quick-edit-confirm"
          role="alertdialog"
          aria-label={t('quickEdit.unsavedConfirm.title')}
          onKeyDown={(e) => { if (e.key === 'Escape' && confirm !== 'saving') { e.stopPropagation(); cancelConfirm(); } }}
        >
          <span className="artifact-html-edit-indicator is-active" aria-hidden="true" />
          <span className="artifact-quick-edit-confirm-text">{t('quickEdit.unsavedConfirm.title')}</span>
          <span className="artifact-quick-edit-confirm-actions">
            <Button size="sm" variant="subtle" onClick={cancelConfirm} disabled={confirm === 'saving'}>
              {t('quickEdit.unsavedConfirm.cancel')}
            </Button>
            <Button size="sm" onClick={discardAndSend} disabled={confirm === 'saving'}>
              {t('quickEdit.unsavedConfirm.discard')}
            </Button>
            <Button
              size="sm"
              variant="primary"
              onClick={saveAndSend}
              disabled={confirm === 'saving'}
              aria-busy={confirm === 'saving' || undefined}
              autoFocus
            >
              {confirm === 'saving' ? <Spinner /> : null}
              {t('quickEdit.unsavedConfirm.save')}
            </Button>
          </span>
        </div>
      )}
      {queue.length > 0 && (
        <ol className="artifact-quick-edit-queue" aria-label={t('quickEdit.queueLabel')}>
          {queue.map((entry) => (
            <li key={entry.id} className="artifact-quick-edit-queued">
              <span className="artifact-quick-edit-queued-tag">{t('quickEdit.queued')}</span>
              <span className="artifact-quick-edit-queued-text">{entry.text}</span>
              <Tooltip content={t('quickEdit.removeQueued')}>
                <Button variant="subtle" size="xxs" icon
                  className="shrink-0"
                  aria-label={t('quickEdit.removeQueued')}
                  onClick={() => removeQueued?.(entry.id)}
                >
                  {Ico.close(12)}
                </Button>
              </Tooltip>
            </li>
          ))}
        </ol>
      )}
      {(sendError || attachments.error) && (
        <div className="artifact-quick-edit-error artifact-quick-edit-hint" role="alert">{sendError || attachments.error}</div>
      )}
      {/* The main composer's frame, slimmer: hairline border, soft radius,
          one step stronger on hover, accent while focused (artifactWorkspace.css).
          Images dropped anywhere on it attach, as in the main composer. */}
      <div className="artifact-quick-edit-input relative shrink-0 flex flex-col" {...attachments.dropHandlers}>
        <AttachmentStrip attachments={attachments.images} onRemove={removeImage} imageRefs={imageRefs} className="artifact-image-strip" />
        {/* On a video: the whole video, the moment on screen, or the range
            selected on the timeline (ENG-6072). */}
        {scope?.options?.length > 0 && (
          <BaseToggleGroup
            value={[scope.value]}
            onValueChange={(next) => {
              // Single-select: clicking the chosen one keeps it.
              const pick = next.find((v) => v !== scope.value);
              if (pick) scope.onChange?.(pick);
            }}
            aria-label={t('quickEdit.scope.label')}
            className="artifact-quick-edit-scope"
          >
            {scope.options.map((option) => (
              <BaseToggle
                key={option.value}
                value={option.value}
                aria-label={option.ariaLabel || option.label}
                className="artifact-quick-edit-scope-option"
              >
                {option.label}
              </BaseToggle>
            ))}
          </BaseToggleGroup>
        )}
        {/* One row on a wide screen; narrow, the text gets its own line and
            the model and Send go on the line under it (artifactWorkspace.css). */}
        <div className="artifact-quick-edit-inputrow flex items-end gap-0.5 py-2 pl-2 pr-1">
          <textarea /* ds-ignore: auto-growing composer inside its own frame */
            ref={taRef}
            rows={1}
            value={text}
            // Chat only: the bar is a way into the chat, for questions too.
            placeholder={direct ? t('quickEdit.placeholder') : t('quickEdit.placeholderChat')}
            aria-label={t('quickEdit.inputLabel')}
            className="flex-1 min-w-0 resize-none outline-none border-0 bg-transparent
              text-base max-sm:text-[16px] leading-[24px] text-ink placeholder:text-ink-4 px-1 overflow-y-hidden"
            style={{ fontFamily: 'inherit', height: 24 }}
            onChange={(e) => { setText(e.target.value); requestAnimationFrame(grow); }}
            onPaste={attachments.onPaste}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent?.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
          />
          {picker && <div className="artifact-quick-edit-picker">{picker}</div>}
          <Tooltip content={t('quickEdit.send')}>
            <Button variant="primary" size="xs" icon className="shrink-0 artifact-quick-edit-send"
              aria-label={t('quickEdit.send')}
              disabled={!canSend}
              onClick={submit}
              className={[
                'artifact-quick-edit-send w-[24px] h-[24px] rounded-full flex items-center justify-center shrink-0',
                'border-0 p-0 transition-[background,opacity,transform] active:scale-[.92]',
                canSend
                  ? 'bg-[var(--accent-solid)] text-[var(--accent-solid-ink)] opacity-100 cursor-pointer'
                  : 'bg-transparent text-ink opacity-45 cursor-default',
              ].join(' ')}
            >
              <ArrowUpIcon />
            </Button>
          </Tooltip>
        </div>
        <FileDropOverlay active={attachments.isDragging} label={t('imageAttachments.drop')} />
      </div>
    </div>
  );
}

export default QuickEditBar;
