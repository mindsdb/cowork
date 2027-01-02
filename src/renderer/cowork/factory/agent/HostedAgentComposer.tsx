/*
 * The composer at the foot of a hosted Claude Code or Codex tab agent's
 * Chat: Cowork's own Composer, with the agent's picks beside Send and what
 * waits in its queue below.
 *
 * Send types the text into the agent's tab through desktop main's send
 * queue (box `chat_view`), which types it at once or queues it until the
 * agent can take it, and never writes to the terminal itself. Text that
 * comes back from the queue, as by Remove, a restart or the agent's end,
 * goes back into the box with a line that says why.
 *
 * A Claude Code agent's picks are the control its info line shows too
 * (AgentPicks), over the picks the page passes (useRunningPicks), and the
 * line under the box says where they stand (PicksNote). A work item's page
 * keeps its line over the Chat as well, so its box shows no second control.
 * A Codex tab keeps the picks it started on, which show locked.
 *
 * An image pasted or dropped into the box goes into the project's Library,
 * and its quoted path into the text (chatImages.ts), which the queue types
 * as a paste. Send waits while an image saves.
 *
 * Desktop main keeps the unsent text (chatDrafts.ts) while the agent runs or
 * can resume. An agent that ended for good keeps its box, for words the
 * queue returns, but sends nothing and keeps no text.
 */
import { useEffect, useRef, useState } from 'react';
import type { HostedHarness } from '../../../../shared/factory-contract';
import type { SendTypeOutcome } from '../../../../shared/factory-send-queue';
import { useTranslation } from '../../../lib/i18n';
import Composer from '../../components/Composer';
import type { InboxAgent } from '../inbox/inboxModel';
import { draftHolds, FAILURE_LINES, REFUSAL_LINES, sendFootText, type SendFootLine } from '../queue/queueModel';
import { SendQueueList } from '../queue/SendQueueList';
import { returnedTo, useSendQueueStore } from '../queue/sendQueueStore';
import { StartPicks, type StartCatalog } from '../start/StartPicks';
import { AgentPicks } from './AgentPicks';
import { useChatImages } from './chatImages';
import { chatDraftStore, useChatDraft } from './chatDrafts';
import { PicksNote } from './PicksNote';
import type { RunningPicks } from './useRunningPicks';

export interface HostedAgentComposerProps extends StartCatalog {
  sessionId: string;
  harness: HostedHarness;
  /* The agent's title, as its page names it: "Build". */
  agentName: string;
  /* The agent runs or can resume: it takes sends, and desktop main keeps
     its unsent text. */
  live: boolean;
  /* The page's one useRunningPicks, which its info line shows too. */
  picks: RunningPicks;
  /* The page keeps the info line and its control over this Chat. */
  picksOnLine?: boolean;
  /* The agent's Inbox row, whose queue shows under the box. */
  row: InboxAgent | null | undefined;
  /* The project whose Library stores a pasted or dropped image, or null
     while the page doesn't know it, when the box takes no image. */
  projectId: string | null;
}

export function HostedAgentComposer({
  sessionId, harness, agentName, live, picks, picksOnLine = false, row, projectId, models, modelMeta,
}: HostedAgentComposerProps) {
  const { t } = useTranslation('factory');
  /* An agent that Cowork restarts comes back in a moment. Its box stays as it
     is, so the words in it and the keyboard focus stay too. */
  const draft = useChatDraft(sessionId, live || picks.note?.kind === 'restarting');
  const loading = draft.status === 'loading';
  const queue = useSendQueueStore();
  const [prefill, setPrefill] = useState<{ text: string; bump: number; append: true; generation: number } | null>(null);
  const [footLine, setFootLine] = useState<SendFootLine | null>(null);
  /* The send on its way, and the count of sends that settled, as the
     coordinator's panel keeps them: returned words wait for the Composer's
     clear after a send. */
  const inFlight = useRef<Promise<void> | null>(null);
  const [settled, setSettled] = useState(0);
  /* A stored image's path joins the box's text after what the user typed. */
  const images = useChatImages(live ? projectId : null, (text) => {
    setPrefill(current => ({ text, bump: (current?.bump ?? 0) + 1, append: true, generation: draft.generation }));
  });

  /* Text that came back to this agent's Chat box goes into its draft, after
     what the user typed, with the line of the last to come. Words the draft
     already holds are taken and not added again. It waits for the draft's
     read, so the read's text doesn't take its place. */
  useEffect(() => {
    if (loading) return;
    let subscribed = true;
    let checking = false;
    const check = () => {
      if (!subscribed || checking || inFlight.current) return;
      const back = returnedTo(queue.getState(), 'chat_view').filter(text => text.sessionId === sessionId);
      if (back.length === 0) return;
      checking = true;
      try {
        for (const text of back) void queue.take(text.id);
      } finally {
        checking = false;
      }
      const held = chatDraftStore.get(sessionId);
      const added = back.filter(text => !draftHolds(held, text.text));
      if (added.length > 0) {
        setPrefill(current => ({
          text: added.map(text => text.text).join('\n'), bump: (current?.bump ?? 0) + 1, append: true, generation: draft.generation,
        }));
      }
      setFootLine({ kind: 'returned', cause: back[back.length - 1].cause });
    };
    const stop = queue.subscribe(check);
    void Promise.resolve().then(check);
    return () => {
      subscribed = false;
      stop();
    };
  }, [queue, sessionId, loading, draft.generation, settled]);

  function send(text: string): Promise<void> {
    if (inFlight.current) return inFlight.current;
    const sending = sendNow(text).finally(() => {
      inFlight.current = null;
      setTimeout(() => { setSettled(count => count + 1); }, 0);
    });
    inFlight.current = sending;
    return sending;
  }
  async function sendNow(text: string) {
    setFootLine(null);
    let outcome: SendTypeOutcome;
    try {
      outcome = await queue.type({ sessionId, box: 'chat_view', text });
    } catch {
      outcome = { kind: 'failed', failure: 'unavailable' };
    }
    if (outcome.kind === 'typed') {
      setFootLine({ kind: 'typed', state: outcome.state });
    } else if (outcome.kind === 'refused' || outcome.kind === 'failed') {
      setFootLine(outcome);
      throw new Error(outcome.kind === 'refused'
        ? t(REFUSAL_LINES[outcome.refusal], { agent: agentName }) : t(FAILURE_LINES[outcome.failure], { agent: agentName }));
    }
  }

  /* The composer draws its own model picker for no `modelControl`, so a page
     that shows the control on its line passes an empty one. */
  let modelControl = <></>;
  if (harness === 'codex_tab') modelControl = <span className="flex min-w-0 items-center justify-end gap-1">
    <StartPicks inComposer harnessLocked agent={agentName} pick={picks.pick} onChange={() => {}} supported flexibleUltracode={false} disabled models={models} modelMeta={modelMeta} />
  </span>;
  else if (!picksOnLine) modelControl = <AgentPicks place="composer" agentName={agentName} picks={picks} models={models} modelMeta={modelMeta} />;

  return <footer className="factory-hosted-chat__composer chat-column"
    onPasteCapture={images.onPasteCapture} onDragOverCapture={images.onDragOverCapture} onDropCapture={images.onDropCapture}>
    <Composer key={`${sessionId}:${draft.generation}`} placeholder={t('agent.chatView.composer.placeholder', { agent: agentName })}
      canSend={text => live && !images.saving && Boolean(text.trim())} onSend={send} disabled={loading}
      prefill={prefill?.generation === draft.generation ? prefill : null} hideMeta hideUsage
      draftKey={sessionId} draftStore={chatDraftStore}
      modelControl={modelControl} />
    <SendQueueList sessionId={sessionId} session={row} className="factory-send-queue--chat" />
    <p role="status" className={'factory-hosted-chat__foot' + (!images.line ? '' : images.line.kind === 'refused' ? ' text-warning-text' : ' text-ink-3')}>
      {images.line?.text}
    </p>
    {/* Mounted throughout, so a screen reader hears each line when it comes. */}
    <p role="status" className={'factory-hosted-chat__foot ' + (footLine?.kind === 'typed' ? 'text-ink-3' : 'text-warning-text')}>
      {footLine && sendFootText(t, footLine, agentName)}
    </p>
    {harness === 'codex_tab' ? <p role="status" className="factory-hosted-chat__foot text-ink-3">
      {live && t('agent.chatView.composer.picksLocked', { agent: agentName })}
    </p> : <PicksNote agentName={agentName} note={picks.note} />}
    {draft.status === 'unread' && <p role="status" className="factory-hosted-chat__foot text-warning-text">
      {t('agent.chatView.composer.draftUnread', { agent: agentName })}
    </p>}
  </footer>;
}
