/*
 * The rows of the work item page's strip for the agents that wait for a
 * reply: each ended its turn on a question it only wrote in its reply, where
 * no ask opens (`reply_wait`). A row shows the question, a box for the
 * answer, Open Terminal and Send. Send goes the way the agent's Chat sends
 * (agent/chatSends.ts) and answers no ask, so it approves nothing.
 *
 * Text that didn't go stays in its box. When the agent goes on meanwhile, the
 * row stays with the text and says so, until the user drops it. A reply that
 * desktop main holds for later shows in the agent's queue under the rows, as
 * the Chat shows it.
 */
import { useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import { MessageCircle } from 'lucide-react';
import { isServiceHarness } from '../../../../shared/factory-contract';
import { writesCode } from '../../../../shared/factory-worktree';
import { useTranslation } from '../../../lib/i18n';
import { usesMacShortcuts } from '../../lib/shortcutLabel';
import Button from '../../components/ui/Button';
import { Textarea } from '../../components/ui/Input';
import { openFactoryAgentPage, openFactoryAgentTerminal } from '../agent/agentPage';
import { engineSendFailure, sendAntonText, sendEngineText, sendHostedText } from '../agent/chatSends';
import { replyingAgents, type InboxAgent, type ReplyWait } from '../inbox/inboxModel';
import { useInboxSnapshot } from '../inbox/inboxSnapshot';
import { sendFootText } from '../queue/queueModel';
import { SendQueueList } from '../queue/SendQueueList';
import { findItem, useSendQueue, useSendQueueStore } from '../queue/sendQueueStore';
import { ReclaimWorktree, useWorktreeAuthority } from '../start/WorktreeCheck';
import { AskRow, AskRowIcon, isRowKey, RowButton } from './AskRow';
import type { ExtraAskRow } from './FactoryAskCards';
import { dropReply, sendReply, useReplies, writeReply, type ReplyDraft, type ReplyOutcome } from './replies';

/** The reply rows of a work item's agents, in their order: one for each agent
 * that waits for a reply, and one for each whose text is unsent or on its way.
 * `live`: the Inbox's stream runs, without which no row sends. */
export function useReplyRows(agents: readonly InboxAgent[], nameOf: (agent: InboxAgent) => string, live: boolean): ExtraAskRow[] {
  const { drafts } = useReplies();
  const waiting = new Set<InboxAgent>(replyingAgents(agents));
  return agents.flatMap(agent => {
    const draft = drafts.get(agent.session_id);
    const wait = (waiting.has(agent) ? agent.reply_wait : undefined) ?? draft?.wait;
    if (!wait) return [];
    const wentOn = !waiting.has(agent) && !draft?.sending;
    return [{ error: wentOn, row: <ReplyRow key={'reply-' + agent.session_id} agent={agent} name={nameOf(agent)} wait={wait} draft={draft} wentOn={wentOn} live={live} /> }];
  });
}

function ReplyRow({ agent, name, wait, draft, wentOn, live }: {
  agent: InboxAgent; name: string; wait: ReplyWait; draft: ReplyDraft | undefined; wentOn: boolean; live: boolean;
}) {
  const { t } = useTranslation('factory');
  const queue = useSendQueueStore();
  const snapshot = useInboxSnapshot();
  /* The newest snapshot, which Send reads at the click. */
  const newest = useRef(snapshot);
  useLayoutEffect(() => { newest.current = snapshot; }, [snapshot]);
  const sessionId = agent.session_id;
  const text = draft?.text ?? '';
  const sending = draft?.sending ?? false;
  const mac = usesMacShortcuts();
  /* A Codex engine or Anton agent has no terminal, and one that writes code
     takes words only while it holds its branch's folder, as its Chat does. */
  const service = isServiceHarness(agent.harness);
  const writing = service && writesCode(agent.flow_agent);
  const authority = useWorktreeAuthority(writing && !wentOn ? sessionId : null);
  const mayWrite = !writing || (authority.call?.kind === 'ok' && authority.call.value.authorized);
  const sendable = live && !wentOn && !sending && mayWrite && text.trim() !== '';
  const openChat = () => openFactoryAgentPage(sessionId);

  async function deliver(): Promise<ReplyOutcome> {
    if (!service) {
      const outcome = await sendHostedText(queue, sessionId, text);
      if (outcome.kind === 'refused' || outcome.kind === 'failed') return { failure: { kind: 'send', line: outcome } };
      return { failure: null, queuedId: outcome.kind === 'queued' ? outcome.id : null };
    }
    try {
      if (agent.harness === 'anton') await sendAntonText(sessionId, agent.project_id, text, t('startBox.answerFailed'));
      else await sendEngineText(sessionId, text, t('startBox.errors.reopen'));
      return { failure: null, queuedId: null };
    } catch (cause) {
      return { failure: { kind: 'turn', message: engineSendFailure(cause, name, t) } };
    }
  }
  function send() {
    if (!sendable) return;
    const latest = newest.current?.sessions.find(row => row.session_id === sessionId)?.reply_wait;
    /* The text answers the question it was typed under, though the row shows a newer one by now. */
    void sendReply(sessionId, { wait: draft?.wait ?? wait, text, latest, deliver });
  }
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!isRowKey(event, mac) || !sendable) return;
    event.preventDefault();
    send();
  }

  const failure = draft?.failure;
  const failed = failure && !(wentOn && failure.kind === 'went_on')
    ? failure.kind === 'send' ? sendFootText(t, failure.line, name) : failure.kind === 'turn' ? failure.message : t('asks.reply.wentOn', { agent: name })
    : null;
  return <AskRow tone={wentOn ? 'error' : 'ask'}
    icon={wentOn ? <AskRowIcon tone="error" /> : <MessageCircle aria-hidden size={15} className="factory-ask-row__icon" />}
    kind={t('asks.reply.kind')} text={t(wentOn ? 'asks.reply.wentOn' : 'asks.reply.waiting', { agent: name })}
    onKeyDown={onKeyDown} data={{ 'data-reply-row': sessionId }}
    supplement={<div className="factory-reply">
      {wait.cut && <p className="factory-ask-row__why">{t('asks.reply.cut')} <Button variant="link" onClick={openChat}>{t('asks.reply.readWhole')}</Button></p>}
      <p className="factory-reply__question">{wait.question}</p>
      <Textarea className="factory-reply__box" rows={2} aria-label={t('asks.reply.label', { agent: name })}
        placeholder={t('asks.reply.placeholder', { agent: name })} value={text} readOnly={sending}
        onChange={next => writeReply(sessionId, wait, next)} />
      {writing && !wentOn && <ReclaimWorktree sessionId={sessionId} name={name} call={authority.call} refresh={authority.refresh} />}
      {failed && <p role="alert" className="factory-ask-row__why" data-failed="">{failed}</p>}
      <div className="factory-reply__actions">
        {wentOn && <Button size="sm" onClick={() => dropReply(sessionId)}>{t('asks.kept.dismiss')}</Button>}
        <Button size="sm" onClick={service ? openChat : () => openFactoryAgentTerminal(sessionId)}>
          {t(service ? 'asks.reply.openChat' : 'asks.openTerminal')}</Button>
        {!wentOn && <RowButton primary action={{ label: t('asks.reply.send'), onClick: send, disabled: !sendable, busy: sending,
          shortcut: mac ? 'Meta+Enter' : 'Control+Enter' }} />}
      </div>
    </div>} />;
}

/** The queues of the agents whose last reply from this window still waits in
 * one, with its reason, its Edit and its Remove, as their Chat shows them. */
export function HeldReplies({ agents }: { agents: readonly InboxAgent[] }) {
  const { queued } = useReplies();
  const { state } = useSendQueue();
  return agents.map(agent => {
    const item = queued.get(agent.session_id);
    return item !== undefined && findItem(state.snapshot, item)
      ? <SendQueueList key={agent.session_id} sessionId={agent.session_id} session={agent} className="factory-send-queue--chat" /> : null;
  });
}
