import type { WindowSpan } from '../../../../shared/factory-input';
import { createPortal } from 'react-dom';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { EngineAgentInfo, LaunchResult } from '../../../../shared/factory-launch';
import { ENGINE_RECORDS_DELETED, type FactoryStartPick } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import { codingApi, codingErrorCode, type EngineCommand, type InputReference, type SessionUpdateBody } from '../../code/api';
import { ApprovalCard } from '../../code/ApprovalCard';
import { PromptQueue } from '../../code/ComposerMenus';
import { writesCode } from '../../../../shared/factory-worktree';
import { ReclaimWorktree, type useWorktreeAuthority } from '../start/WorktreeCheck';
import { useQueuedInstructionResume } from '../../code/useQueuedInstructionResume';
import { CodeComposer } from '../../code/CodeComposer';
import { useComposerDraft } from '../../code/composerDrafts';
import { EventTimeline } from '../../code/EventTimeline';
import { QuestionCard } from '../../code/QuestionCard';
import { isActiveStatus } from '../../code/presentation';
import { useCodingSession } from '../../code/useCodingSession';
import { agentTitle } from '../agents/agentsLabels';
import Alert from '../../components/ui/Alert';
import Button from '../../components/ui/Button';
import { reopensOnRepositories } from '../asks/cardOpenings';
import { FactoryAskCards } from '../asks/FactoryAskCards';
import { isAgentQuestion, isExternalWriteAsk, isPageQuestion, type FactoryAsk } from '../asks/types';
import type { OpenLibraryTab } from '../library/LibraryPage';
import type { FactoryInbox } from '../inbox/useFactoryInbox';
import {
  composerTextChanged, holdsReopenDraft, reopenSendFailure, sendTrayReopenDraft, trayReopenDraft, unbindTrayReopenDraft, useTrayReopenDraft,
  type TrayReopenDraft,
} from '../library/trayReopenDrafts';
import { openFactoryAgentTerminal } from './agentPage';
import { startLineNote } from './chatModel';
import { sessionStartText } from '../subSessions/sessionStart';
import { SessionStartLine } from '../subSessions/SessionStartLine';
import { StartPicks, type StartCatalog } from '../start/StartPicks';
import './factory-chat.css';

const NO_COMMANDS: EngineCommand[] = [];

/* An engine agent's Chat once the user deleted its records. Its Code task
   and its Codex transcript went with them, so the Chat says what the
   agent's row says. */
export function EngineAgentRecordsDeleted() {
  const { t } = useTranslation('factoryAgents');
  return <p role="status" className="m-0 px-4 py-3 text-ink-2">{t('line.recordsDeleted')}</p>;
}

export function EngineAgentChat({ agent, inbox, revealedAsk, authority, active = true, announce = true, onOpenTerminal = openFactoryAgentTerminal, onOpenPage, onOutcome, models, modelMeta }: StartCatalog & {
  agent: EngineAgentInfo;
  /* Who holds a writer's branch's folder, as the agent's page reads it once
     for its Chat and its Continue. */
  authority: ReturnType<typeof useWorktreeAuthority>;
  inbox?: Pick<FactoryInbox, 'asks' | 'answer' | 'latest'> & Partial<Pick<FactoryInbox, 'showItem'>>;
  revealedAsk?: FactoryAsk;
  active?: boolean;
  announce?: boolean;
  onOpenTerminal?: (sessionId: string) => void;
  /* Opens a page question's Library page at its item. */
  onOpenPage?: OpenLibraryTab;
  onOutcome?: (result: LaunchResult) => void;
}) {
  const { t } = useTranslation('factory');
  const { t: writer } = useTranslation('factoryLibrary');
  const { t: agents } = useTranslation('factoryAgents');
  const detail = useCodingSession(agent.sessionId, active, { includeReview: false });
  const session = detail.session;
  const [draft, setDraft] = useState<{ original: string; pick: FactoryStartPick } | null>(null);
  const [busy, setBusy] = useState(false);
  const [answering, setAnswering] = useState(false);
  const [error, setError] = useState('');
  /* The transcript's end, where the agent's Factory cards sit. */
  const [cardsSlot, setCardsSlot] = useState<HTMLDivElement | null>(null);
  const model = session?.model ?? null;
  const effort = session?.reasoning_effort ?? null;
  const original = JSON.stringify([model, effort]);
  const pick = useMemo((): FactoryStartPick => draft?.original === original ? draft.pick
    : { harness: 'codex_engine', model, effort, ultracode: false }, [draft, original, model, effort]);
  /* The composer draws again for each new node, so this one holds still while
     the agent's events stream in. */
  const picksOff = busy || !session || isActiveStatus(session.status);
  const picks = useMemo(() => <StartPicks inComposer pick={pick} supported={false} engineSupported fixedHarness flexibleUltracode={false}
    disabled={picksOff} models={models} modelMeta={modelMeta} onChange={next => setDraft({ original, pick: next })} />,
  [pick, picksOff, models, modelMeta, original]);
  /* CodeComposer memoizes the actions for a session while its transcript streams.
     Its next send must see picks made since the composer last rendered. */
  const latest = useRef({ pick, session });
  useLayoutEffect(() => { latest.current = { pick, session }; });
  const name = agentTitle(writer, { name: agent.name ?? '', flow_agent: agent.flowAgent });
  /* The task's first prompt is the agent's start line, which Cowork wrote. */
  const renderStartLine = useCallback((line: string) =>
    <SessionStartLine sessionId={agent.sessionId} agentName={name} start={sessionStartText(line)} text={startLineNote(line)} />, [agent.sessionId, name]);
  /* A Proposed tray send whose Reopen opened this Chat put its notes in the
     composer. Their Send reopens the agent (trayReopenDrafts.ts), and an
     edit makes them a normal draft. The reopen takes the branch back
     itself, so a writer whose worktree authority lapsed can still send
     them. */
  const [{ prompt: composerText }] = useComposerDraft(agent.sessionId);
  const reopenBound = useTrayReopenDraft(agent.sessionId) !== null;
  useEffect(() => { composerTextChanged(agent.sessionId, composerText); }, [agent.sessionId, composerText]);

  /* Code refuses a turn of an agent whose records the user deleted
     (ENGINE_RECORDS_DELETED). A list read before the delete still shows this
     Chat, so the refusal says the send failed, why, and to start a new
     agent. */
  async function perform(action: () => Promise<unknown>, answer = false) {
    const pending = answer ? setAnswering : setBusy;
    pending(true);
    setError('');
    try {
      await action();
      await detail.refresh();
    } catch (cause) {
      setError(codingErrorCode(cause) === ENGINE_RECORDS_DELETED ? agents('chat.recordsDeleted', { name })
        : cause instanceof Error ? cause.message : t('startBox.answerFailed'));
      throw cause;
    } finally {
      pending(false);
    }
  }
  /* The Send of the bound notes goes to the reopen send route, which
     reopens the agent, or sends to it if it is back. One that didn't reach
     the agent throws, so the composer keeps the text, except one the
     sidecar returned to the tray: its notes are back there, so the composer
     drops them and only the alert says where they went. */
  async function sendReopen(bound: TrayReopenDraft) {
    setBusy(true);
    setError('');
    try {
      const failure = reopenSendFailure(await sendTrayReopenDraft(bound));
      if (failure) {
        const message = writer('traySent.' + failure, { agent: name });
        setError(message);
        if (failure === 'reopenReturned' || failure === 'reopenOffAlone.checkout_unavailable') return;
        throw new Error(message);
      }
      await detail.refresh();
    } finally {
      setBusy(false);
    }
  }
  async function send(prompt: string, delivery: 'turn' | 'steer' | 'queue', attachments: InputReference[], spans?: WindowSpan[]) {
    /* Files attached to the bound notes make them a normal draft, since
       the reopen carries the send's notes alone. */
    const bound = trayReopenDraft(agent.sessionId);
    if (bound && holdsReopenDraft(bound, prompt)) {
      if (attachments.length === 0) return sendReopen(bound);
      unbindTrayReopenDraft(agent.sessionId, bound.sendId);
    }
    const { session: current, pick: next } = latest.current;
    if (!current || current.id !== agent.sessionId || current.factory_owned !== true) throw new Error(t('startBox.errors.reopen'));
    await perform(async () => {
      const extra: [] | [WindowSpan[]] = spans?.length ? [spans] : [];
      if (delivery === 'steer') return codingApi.steer(current.id, prompt, attachments, ...extra);
      if (delivery === 'queue') return codingApi.queue(current.id, prompt, attachments, ...extra);
      const patch: SessionUpdateBody = {};
      if (next.model && current.model !== next.model) patch.model = next.model;
      if ((current.reasoning_effort ?? null) !== next.effort) patch.reasoning_effort = next.effort;
      if (Object.keys(patch).length) await codingApi.updateSession(current.id, patch);
      return codingApi.turn(current.id, prompt, attachments, ...extra);
    });
  }
  const owned = session?.id === agent.sessionId && session.factory_owned === true;
  /* The agent's open asks; its page's History keeps the closed ones. A
     hand-off that a change of the work item's repositories closed opens again
     at once, and its card stays between the two. */
  const cards = inbox?.asks.filter(ask => (ask.state === 'open' || reopensOnRepositories(ask, inbox.asks)) && (ask.handoff || ask.kind === 'skill_stop' || ask.kind === 'kept_ask'
    || (isAgentQuestion(ask) && ask.harness === 'codex_engine') || isPageQuestion(ask) || isExternalWriteAsk(ask))
    && ask.session_id === agent.sessionId && ask.project_id === session?.project_id && ask.work_item_id === agent.workItemId);
  const writing = writesCode(agent.flowAgent);
  const mayWrite = !writing || (authority.call?.kind === 'ok' && authority.call.value.authorized);
  useQueuedInstructionResume(active && owned && mayWrite ? session : null, detail.refresh, setError);
  const unavailable = !session && !detail.loading;
  const loadError = detail.error || (unavailable ? t('agent.openFailed') : '');
  return <section className="factory-agent factory-chat factory-engine-chat code-page" aria-label={name}>
    {(error || loadError) && <Alert role="alert" variant="danger" className="mx-[22px] mt-3"
      actions={loadError && <Button size="sm" onClick={() => void detail.refresh()}>{t('startBox.retry')}</Button>}>
      {error || loadError}
    </Alert>}
    {!owned && session && <Alert role="alert" variant="danger" className="mx-[22px] mt-3">{t('agent.openFailed')}</Alert>}
    {owned && <div className="code-workspace">
      <section className="code-conversation">
        <EventTimeline session={session} events={detail.events} latestEvents={detail.latestEvents} renderStartLine={renderStartLine} endSlot={setCardsSlot} />
        {inbox && cards && cardsSlot && createPortal(<div className="factory-chat__drafts">
          <FactoryAskCards signOffFirst revealedAsk={revealedAsk} retainStarts inAgentView announce={announce} onOpenWorkItem={inbox.showItem} asks={cards} onAnswer={inbox.answer} onOutcome={onOutcome} models={models} modelMeta={modelMeta}
            agentName={() => name} workItemTitle={(id, project) =>
              inbox.latest.find(entry => entry.item.id === id && entry.item.project_id === project)?.item.title}
            workItemMode={(id, project) =>
              inbox.latest.find(entry => entry.item.id === id && entry.item.project_id === project)?.item.mode}
            onOpenTerminal={onOpenTerminal} onOpenPage={onOpenPage} stopHereFailures={{ session_id: agent.sessionId }} />
        </div>, cardsSlot)}
        <div className="code-composer-dock">
          {/* The dock pads the column's gutter, so the notice takes the composer's own width. */}
          {writing && <div className="mx-auto w-full max-w-[var(--code-measure)] pb-2 empty:hidden">
            <ReclaimWorktree sessionId={agent.sessionId} name={name} call={authority.call} refresh={authority.refresh} />
          </div>}
          <PromptQueue items={session.queued_instructions ?? []} busy={busy || !mayWrite}
            active={isActiveStatus(session.status) && !session.pending_approval && !session.pending_question}
            onSteer={id => perform(() => codingApi.steerQueued(session.id, id)).catch(() => {})}
            onRemove={id => perform(() => codingApi.removeQueued(session.id, id)).catch(() => {})} />
          {session.pending_question && <QuestionCard key={session.pending_question.id} pending={session.pending_question} busy={answering}
            onAnswer={answers => perform(() => codingApi.answerQuestion(session.id, session.pending_question!.id, answers), true)} />}
          {!session.pending_question && session.pending_approval && <ApprovalCard approval={session.pending_approval} busy={answering}
            onDecision={decision => { void perform(() => codingApi.approve(session.id, session.pending_approval!.id, decision), true).catch(() => {}); }} />}
          <CodeComposer key={session.id} trackInputOrigins session={session} busy={busy || (!mayWrite && !reopenBound)} picks={picks} onSend={send} commands={NO_COMMANDS} onClientCommand={() => {}}
            onStop={() => perform(() => codingApi.cancel(session.id)).catch(() => {})}
            // An agent that writes no code stays Read only, and the sidecar refuses a change.
            // A writer the person paused in Read only can switch back.
            onPermissionChange={writing
              ? permission => perform(() => codingApi.updateSession(session.id, { permission_mode: permission })).catch(() => {})
              : undefined} />
        </div>
      </section>
    </div>}
  </section>;
}
