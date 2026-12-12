import { useEffect, useRef, useState } from 'react';
import { useTranslation } from '../../../lib/i18n';
import { cancelResponse, fetchInFlightStatus, fetchOlderMessages, fetchSessionResult, streamMessage, tailInFlight } from '../../api';
import { answerBody, initialStreamState, reduceStream, roundText, visibleFirstTake } from '../../lib/responseStreamAdapter';
import { applySessionMessages } from '../../lib/conversationHistory';
import { mergeMessagePage, reconcilePaginationState } from '../../lib/mergeMessagePage';
import ChatView from '../../views/ChatView';
import Composer from '../../components/Composer';
import { StartPicks } from '../start/StartPicks';
import { ReclaimWorktree, useWorktreeAuthority } from '../start/WorktreeCheck';
import { writesCode } from '../../../../shared/factory-worktree';

function streamingMessage(state) {
  return { role: '_streaming', content: answerBody(state), _roundText: roundText(state),
    steps: state.steps, currentThought: state.currentThought, firstTake: visibleFirstTake(state.firstTake),
    startedAt: state.startedAt, streamStatus: state.status, harness: state.harness };
}

/** The conversation id comes from the Factory launch. The sidecar owns its first
 * turn, including across a lost launch receipt. Opening the tab only observes it. */
export function AntonAgentChat({ sessionId, projectId, active, ended, stopped, onOpenWorkItem, flowAgent, name, models = [], modelMeta }) {
  const { t } = useTranslation('factory');
  const [task, setTask] = useState(null);
  const [pick, setPick] = useState(null);
  const [phase, setPhase] = useState('loading');
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const olderRequest = useRef(null);
  const failedCursor = useRef(null);
  const actions = useRef(null);
  const writing = writesCode(flowAgent);
  const authority = useWorktreeAuthority(active && writing && !ended ? sessionId : null);
  const maySend = !ended && (!writing || (authority.call?.kind === 'ok' && authority.call.value.authorized));

  useEffect(() => {
    if (!active) return;
    let current = true;
    let stream = null;
    let recheck = null;
    let rejectSend = null;
    let reading = false;
    let ready = false;
    let emptyReads = 0;

    function mark(next) {
      ready = next === 'idle';
      setPhase(next);
    }
    function follow(open, sentText, accepted, refused) {
      let state = initialStreamState();
      let first = true;
      mark('streaming');
      stream = open({
        onEvent(event) {
          if (!current) return;
          state = reduceStream(state, event);
          const initial = first;
          first = false;
          accepted?.();
          rejectSend = null;
          const row = streamingMessage(state);
          setTask(previous => previous && { ...previous, messages: [
            ...previous.messages.filter(message => message.role !== '_streaming'),
            ...(initial && sentText ? [{ role: 'user', content: sentText }] : []), row,
          ] });
        },
        onDone() {
          if (!current) return;
          accepted?.();
          rejectSend = null;
          stream = null;
          void refresh();
        },
        onError(message, detail) {
          if (!current) return;
          refused?.(new Error(message));
          rejectSend = null;
          stream = null;
          if (detail?.type === 'response.failed') void refresh();
          else {
            setError(message);
            mark('failed');
          }
        },
      });
    }
    async function refresh() {
      if (!current || stream || reading) return;
      clearTimeout(recheck);
      reading = true;
      mark('loading');
      try {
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
        const status = await fetchInFlightStatus(sessionId, { strict: true });
        if (!current) return;
        setTask(previous => {
          const fresh = result.task;
          if (!previous) return fresh;
          const saved = previous.messages.filter(message => message.role !== '_streaming');
          return { ...fresh, messages: mergeMessagePage(saved, fresh.messages), ...reconcilePaginationState(previous, fresh) };
        });
        setError('');
        if (status.in_flight) follow(callbacks => tailInFlight(sessionId, callbacks));
        else if (result.task.messages.length === 0 && !ended) {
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
      send(text, selected) {
        if (!ready || !current) return Promise.reject(new Error(t('startBox.answerFailed')));
        return new Promise((accept, refuse) => {
          rejectSend = refuse;
          follow(callbacks => streamMessage(sessionId, text, { projectId, harness: 'anton',
            model: selected.model, reasoningEffort: selected.effort,
            resetPicks: [...(selected.model === null ? ['model'] : []), ...(selected.effort === null ? ['reasoning_effort'] : [])],
            ...callbacks }), text, accept, refuse);
        });
      },
    };
    void refresh();
    window.addEventListener('focus', refresh);
    return () => {
      current = false;
      clearTimeout(recheck);
      stream?.abort();
      rejectSend?.(new Error(t('startBox.answerFailed')));
      actions.current = null;
      window.removeEventListener('focus', refresh);
    };
  }, [sessionId, projectId, active, retry, ended, stopped, t]);

  async function loadEarlier({ auto = false } = {}) {
    const cursor = task?.messagesCursor;
    if (!task?.hasMoreMessages || !cursor || olderRequest.current || (auto && failedCursor.current === cursor)) return;
    olderRequest.current = cursor;
    setLoadingEarlier(true);
    try {
      const page = await fetchOlderMessages(sessionId, cursor);
      if (!page) {
        failedCursor.current = cursor;
        setError(t('tasks.loadEarlierFailed', { ns: 'app' }));
        return;
      }
      failedCursor.current = null;
      setError('');
      const older = applySessionMessages(sessionId, page.messages);
      setTask(previous => previous?.messagesCursor === cursor
        ? { ...previous, ...page, messages: [...older, ...previous.messages] } : previous);
    } finally {
      olderRequest.current = null;
      setLoadingEarlier(false);
    }
  }
  const project = task && { id: projectId, name: task.projectName, path: task.projectPath };
  const selected = pick ?? { harness: 'anton', model: task?.model ?? null, effort: task?.reasoningEffort ?? null, ultracode: false };
  return <section className="flex min-h-0 flex-1 flex-col" aria-label={name}>
    {error && <p role="alert">{error}{' '}
      {phase === 'missing' && onOpenWorkItem
        ? <button type="button" className="factory-ask__link" onClick={onOpenWorkItem}>{t('handoff.openWorkItem')}</button>
        : <button type="button" className="factory-ask__link" onClick={() => setRetry(n => n + 1)}>{t('startBox.retry')}</button>}</p>}
    {task && <ChatView pane task={task} project={project} agentLabel={name}
      onLoadEarlierMessages={loadEarlier} loadingEarlierMessages={loadingEarlier} />}
    {writing && !ended && <ReclaimWorktree sessionId={sessionId} name={name} call={authority.call} refresh={authority.refresh} />}
    {task && !ended && <div className="mx-4 mb-3 [--composer-max-width:100%]">
      <Composer conversationId={sessionId} draftKey={sessionId} project={project} hideMeta hideUsage
        placeholder={t('chatView.composer.replyPlaceholder', { ns: 'chat' })}
        canSend={value => Boolean(value.trim()) && maySend && phase === 'idle'} streaming={phase === 'streaming'}
        onStop={() => cancelResponse(sessionId).catch(reason => setError(reason.message))}
        onSend={text => maySend && actions.current ? actions.current.send(text, selected) : Promise.reject(new Error(t('startBox.answerFailed')))}
        modelControl={<StartPicks fixedHarness pick={selected} onChange={setPick} supported={false} engineSupported
          models={models} modelMeta={modelMeta} flexibleUltracode={false} disabled={phase !== 'idle'} />} />
    </div>}
  </section>;
}
