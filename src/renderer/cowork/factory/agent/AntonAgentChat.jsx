import { useEffect, useRef, useState } from 'react';
import { useTranslation } from '../../../lib/i18n';
import { cancelResponse, fetchInFlightStatus, fetchOlderMessages, fetchSessionResult, streamMessage, tailInFlight } from '../../api';
import { answerBody, initialStreamState, reduceStream, roundText, visibleFirstTake } from '../../lib/responseStreamAdapter';
import { applySessionMessages } from '../../lib/conversationHistory';
import { mergeMessagePage, reconcilePaginationState } from '../../lib/mergeMessagePage';
import { useDraftAttachments } from '../../hooks/useDraftAttachments';
import { localFileAttachments } from '../../lib/localFileAttachments';
import { resolveComposerAttachmentsForSend } from '../../lib/resolveComposerAttachments';
import ChatView from '../../views/ChatView';
import Composer from '../../components/Composer';
import Alert from '../../components/ui/Alert';
import Button from '../../components/ui/Button';
import { StartPicks } from '../start/StartPicks';
import { ReclaimWorktree, useWorktreeAuthority } from '../start/WorktreeCheck';
import { writesCode } from '../../../../shared/factory-worktree';
import { acceptedAntonTrayTurns } from './antonTrayTurns';
import { startLineNote } from './chatModel';
import { sessionStartText } from '../subSessions/sessionStart';
import { SessionStartLine } from '../subSessions/SessionStartLine';
import {
  composerTextChanged, holdsReopenDraft, reopenSendFailure, sendTrayReopenDraft, trayReopenDraft, unbindTrayReopenDraft, useTrayReopenDraft,
  useTrayReopenReleased,
} from '../library/trayReopenDrafts';
import './factory-chat.css';

function streamingMessage(state) {
  return { role: '_streaming', content: answerBody(state), _roundText: roundText(state),
    steps: state.steps, currentThought: state.currentThought, firstTake: visibleFirstTake(state.firstTake),
    startedAt: state.startedAt, streamStatus: state.status, harness: state.harness };
}

/** The conversation id comes from the Factory launch. The sidecar owns its first
 * turn, including across a lost launch receipt. Opening the tab only observes it. */
export function AntonAgentChat({ sessionId, projectId, active, ended, stopped, onOpenWorkItem, flowAgent, name, projectedQuestionIds, models = [], modelMeta }) {
  const { t } = useTranslation('factory');
  const { t: library } = useTranslation('factoryLibrary');
  const [task, setTask] = useState(null);
  const [pick, setPick] = useState(null);
  const [phase, setPhase] = useState('loading');
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const olderRequest = useRef(null);
  const [failedCursor, setFailedCursor] = useState(null);
  const [stopFailed, setStopFailed] = useState(false);
  const [attachments, setAttachments] = useDraftAttachments(sessionId);
  const actions = useRef(null);
  const writing = writesCode(flowAgent);
  const authority = useWorktreeAuthority(active && writing && !ended ? sessionId : null);
  const maySend = !ended && (!writing || (authority.call?.kind === 'ok' && authority.call.value.authorized));
  /* A Proposed tray send whose Reopen opened this Chat put its notes in the
     composer, which shows for them while the agent is ended. Their Send
     reopens the agent (trayReopenDrafts.ts), which takes the branch back
     itself, and an edit makes them a normal draft, which an ended agent
     can't send. The composer stays while the user edits, and goes once the
     notes left the reopen (released). */
  const reopenDraft = useTrayReopenDraft(sessionId);
  const released = useTrayReopenReleased(sessionId);
  const [reopenShown, setReopenShown] = useState(false);
  if (reopenDraft && !reopenShown) setReopenShown(true);
  /* Where the notes went after a Send the sidecar returned to the tray,
     which shows after the composer goes. */
  const [reopenNotice, setReopenNotice] = useState('');
  const sendsReopen = value => Boolean(reopenDraft && !attachments.length && holdsReopenDraft(reopenDraft, value));

  useEffect(() => {
    if (!active) return;
    let current = true;
    let stream = null;
    let recheck = null;
    let rejectSend = null;
    let reading = false;
    let ready = false;
    let sending = false;
    let emptyReads = 0;

    function mark(next) {
      ready = next === 'idle';
      sending = next === 'sending';
      setPhase(next);
      if (ready) setStopFailed(false);
    }
    function follow(open, sentMessage, accepted, refused) {
      let state = initialStreamState();
      let first = true;
      mark('streaming');
      const opened = open({
        onEvent(event) {
          accepted?.();
          rejectSend = null;
          /* A send the chat stopped showing waited only for the server to
             take its message. */
          if (!current) {
            opened.abort();
            return;
          }
          state = reduceStream(state, event);
          const initial = first;
          first = false;
          const row = streamingMessage(state);
          setTask(previous => previous && { ...previous, messages: [
            ...previous.messages.filter(message => message.role !== '_streaming'),
            ...(initial && sentMessage ? [sentMessage] : []), row,
          ] });
        },
        onDone() {
          accepted?.();
          rejectSend = null;
          if (!current) return;
          stream = null;
          void refresh();
        },
        onError(message, detail) {
          refused?.(new Error(message));
          rejectSend = null;
          if (!current) return;
          stream = null;
          if (detail?.type === 'response.failed') void refresh();
          else {
            setError(message);
            mark('failed');
          }
        },
      });
      stream = opened;
    }
    async function readTask() {
      const result = await fetchSessionResult(sessionId);
      if (!current) return;
      if (result.status === 'not_found' && stopped) {
        // A go that never saved its first question discards the chat and
        // reopens the launch ask. Only an explicit Start can try again.
        setTask(null);
        setError(t('agent.openFailed'));
        mark('missing');
        return;
      }
      if (result.status !== 'ok') throw new Error(t('agent.openFailed'));
      if (result.task.id !== sessionId || result.task.projectId !== projectId || result.task.harness !== 'anton') {
        setTask(null);
        throw new Error(t('agent.openFailed'));
      }
      return result.task;
    }
    async function refresh() {
      if (!current || stream || reading || sending) return;
      clearTimeout(recheck);
      reading = true;
      mark('loading');
      try {
        let fresh = await readTask();
        if (!fresh) return;
        const status = await fetchInFlightStatus(sessionId, { strict: true });
        if (!current) return;
        // An answer can be persisted between the history read and the idle
        // response. Read after that response before enabling a follow-up.
        if (!status.in_flight) {
          fresh = await readTask();
          if (!fresh) return;
        }
        setTask(previous => {
          if (!previous) return fresh;
          const saved = previous.messages.filter(message => message.role !== '_streaming');
          return { ...fresh, messages: mergeMessagePage(saved, fresh.messages), ...reconcilePaginationState(previous, fresh) };
        });
        setError('');
        if (status.in_flight) follow(callbacks => tailInFlight(sessionId, callbacks));
        else if (fresh.messages.length === 0 && !ended) {
          // The go may return just before its first response starts.
          if (++emptyReads >= 10) throw new Error(t('agent.openFailed'));
          recheck = setTimeout(refresh, 1000);
        } else mark('idle');
      } catch (reason) {
        if (current) {
          setError(reason.message);
          mark('failed');
        }
      } finally {
        reading = false;
      }
    }
    actions.current = {
      async send(text, selected, staged, projectName, output) {
        if (!ready || !current) throw new Error(t('startBox.answerFailed'));
        mark('sending');
        let files;
        try {
          files = await resolveComposerAttachmentsForSend(projectName, sessionId, staged);
        } catch (reason) {
          if (current) mark('idle');
          throw reason;
        }
        if (!current) throw new Error(t('startBox.answerFailed'));
        const message = { role: 'user', content: text, attachments: files.merged };
        return new Promise((accept, refuse) => {
          rejectSend = refuse;
          follow(callbacks => streamMessage(sessionId, text, { projectId, projectName, harness: 'anton',
            model: selected.model, reasoningEffort: selected.effort, attachmentIds: files.attachmentIds, output,
            resetPicks: [...(selected.model === null ? ['model'] : []), ...(selected.effort === null ? ['reasoning_effort'] : [])],
            ...callbacks }), message, accept, refuse);
        });
      },
      async stop() {
        const observed = stream;
        if (!current || !observed) return;
        let result;
        try {
          result = await cancelResponse(sessionId);
        } catch {
          result = { status: 'error' };
        }
        if (!current || stream !== observed) return;
        setStopFailed(result.status === 'error');
        // A cancel can race normal completion. Retain the reader (and Stop)
        // while the producer runs or its status cannot be confirmed.
        try {
          const status = await fetchInFlightStatus(sessionId, { strict: true });
          if (current && stream === observed && !status.in_flight && !rejectSend) {
            observed.abort();
            stream = null;
            void refresh();
          }
        } catch { /* The stream still owns the current turn. */ }
      },
    };
    void refresh();
    window.addEventListener('focus', refresh);
    // A tray turn can start while an earlier read is returning idle. Start a
    // fresh observation so the older read cannot leave the composer enabled.
    const observeTrayTurn = () => setRetry(n => n + 1);
    acceptedAntonTrayTurns.addEventListener(sessionId, observeTrayTurn);
    return () => {
      current = false;
      clearTimeout(recheck);
      /* A send the server hasn't answered yet may already hold its message,
         so its stream stays open until the server takes or refuses it. */
      if (!rejectSend) stream?.abort();
      actions.current = null;
      window.removeEventListener('focus', refresh);
      acceptedAntonTrayTurns.removeEventListener(sessionId, observeTrayTurn);
    };
  }, [sessionId, projectId, active, retry, ended, stopped, t]);

  async function loadEarlier({ auto = false, cursor = task?.messagesCursor } = {}) {
    if (!task?.hasMoreMessages || !cursor || cursor !== task.messagesCursor || olderRequest.current || (auto && failedCursor === cursor)) return;
    olderRequest.current = cursor;
    setLoadingEarlier(true);
    try {
      const page = await fetchOlderMessages(sessionId, cursor);
      if (!page) {
        setFailedCursor(cursor);
        return;
      }
      setFailedCursor(null);
      const older = applySessionMessages(sessionId, page.messages);
      setTask(previous => previous?.messagesCursor === cursor
        ? { ...previous, ...page, messages: [...older, ...previous.messages] } : previous);
    } catch {
      setFailedCursor(cursor);
    } finally {
      olderRequest.current = null;
      setLoadingEarlier(false);
    }
  }
  /* A Send of the bound notes that didn't reach the agent throws its words,
     which the composer shows, and keeps the text. One the sidecar returned
     to the tray says so in the Chat instead, since its notes are back there
     and the composer drops them. */
  async function sendReopen(bound) {
    const failure = reopenSendFailure(await sendTrayReopenDraft(bound));
    if (failure === 'reopenReturned' || failure === 'reopenOffAlone.checkout_unavailable') setReopenNotice(library('traySent.' + failure, { agent: name }));
    else if (failure) throw new Error(library('traySent.' + failure, { agent: name }));
  }
  async function send(text, options) {
    setReopenNotice('');
    /* Files attached to the bound notes make them a normal draft, since
       the reopen carries the send's notes alone. */
    const bound = trayReopenDraft(sessionId);
    if (bound && holdsReopenDraft(bound, text)) {
      if (!attachments.length) return sendReopen(bound);
      unbindTrayReopenDraft(sessionId, bound.sendId);
    }
    if (!maySend || !actions.current) throw new Error(t('startBox.answerFailed'));
    await actions.current.send(text, selected, attachments, task.projectName, options?.output);
    if (attachments.length) {
      const sentIds = new Set(attachments.map(file => file.id));
      setAttachments(current => current.filter(file => !sentIds.has(file.id)));
    }
  }
  const project = task && { id: projectId, name: task.projectName, path: task.projectPath };
  const selected = pick ?? { harness: 'anton', model: task?.model ?? null, effort: task?.reasoningEffort ?? null, ultracode: false };
  return <section className="factory-chat flex min-h-0 flex-1 flex-col" aria-label={name}>
    {error && <Alert role="alert" variant="danger" className="mx-[22px] mt-3" actions={phase === 'missing' && onOpenWorkItem
      ? <Button size="sm" onClick={onOpenWorkItem}>{t('handoff.openWorkItem')}</Button>
      : <Button size="sm" onClick={() => setRetry(n => n + 1)}>{t('startBox.retry')}</Button>}>{error}</Alert>}
    {stopFailed && <Alert role="alert" variant="danger" className="mx-[22px] mt-3">{t('tasks.stopFailed', { ns: 'app' })}</Alert>}
    {reopenNotice && <Alert role="alert" variant="danger" className="mx-[22px] mt-3">{reopenNotice}</Alert>}
    {failedCursor && failedCursor === task?.messagesCursor && <Alert role="alert" variant="danger" className="mx-[22px] mt-3"
      actions={<Button size="sm" disabled={loadingEarlier} onClick={() => loadEarlier({ cursor: failedCursor })}>{t('startBox.retry')}</Button>}>
      {t('tasks.loadEarlierFailed', { ns: 'app' })}
    </Alert>}
    {task && <ChatView pane task={task} project={project} agentLabel={name} projectedQuestionIds={projectedQuestionIds}
      onLoadEarlierMessages={loadEarlier} loadingEarlierMessages={loadingEarlier} worktreeSessionId={sessionId}
      renderStartLine={line => <SessionStartLine sessionId={sessionId} agentName={name} start={sessionStartText(line)} text={startLineNote(line)} />} />}
    {writing && !ended && <div className="chat-column">
      <ReclaimWorktree sessionId={sessionId} name={name} call={authority.call} refresh={authority.refresh} />
    </div>}
    {task && (!ended || reopenDraft || (reopenShown && !released)) && <div className="chat-column pt-2 pb-[var(--factory-chat-foot)] [--composer-max-width:100%]">
      <Composer conversationId={sessionId} draftKey={sessionId} project={project} hideMeta hideUsage
        prefill={reopenDraft && { text: reopenDraft.text, bump: reopenDraft.serial }}
        onValueChange={value => composerTextChanged(sessionId, value)}
        attachments={attachments} onAttachFiles={files => setAttachments(current => [...current, ...localFileAttachments(files)])}
        onRemoveAttachment={id => setAttachments(current => current.filter(file => file.id !== id))}
        placeholder={t('chatView.composer.replyPlaceholder', { ns: 'chat' })}
        canSend={value => Boolean(value.trim() || attachments.length) && (maySend || sendsReopen(value)) && phase === 'idle'} streaming={phase === 'streaming'}
        onStop={() => actions.current?.stop()}
        onSend={(text, _attachments, options) => send(text, options)}
        modelControl={<StartPicks inComposer fixedHarness pick={selected} onChange={setPick} supported={false} engineSupported
          models={models} modelMeta={modelMeta} flexibleUltracode={false} disabled={phase !== 'idle'} />} />
    </div>}
  </section>;
}
