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
 * The picks show the agent's harness as its own pill, then its model and
 * effort, with Ultracode in the effort menu for Claude Code. A pick saves to
 * the sidecar, and the agent takes it when its process next starts
 * (useRunningPicks.ts).
 * A Codex tab keeps its picks, and so does the coordinator while it runs, as
 * its panel's do. Ultracode needs an effort to ride on, so the composer
 * never saves it with Default effort, and asks for an effort instead.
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
import type { HostedAgentInfo } from '../../../../shared/factory-launch';
import type { SendTypeOutcome } from '../../../../shared/factory-send-queue';
import { useTranslation } from '../../../lib/i18n';
import Composer from '../../components/Composer';
import type { InboxAgent } from '../inbox/inboxModel';
import { draftHolds, FAILURE_LINES, REFUSAL_LINES, sendFootText, type SendFootLine } from '../queue/queueModel';
import { SendQueueList } from '../queue/SendQueueList';
import { returnedTo, useSendQueueStore } from '../queue/sendQueueStore';
import { StartPicks, type StartCatalog } from '../start/StartPicks';
import { useChatImages } from './chatImages';
import { chatDraftStore, useChatDraft } from './chatDrafts';
import { claudePath, PICKS_FAILURE_LINES, useRunningPicks } from './useRunningPicks';

export interface HostedAgentComposerProps extends StartCatalog {
  sessionId: string;
  harness: HostedHarness;
  /* The agent's title, as its page names it: "Build". */
  agentName: string;
  /* The agent runs or can resume: it takes sends and picks, and desktop
     main keeps its unsent text. */
  live: boolean;
  /* The coordinator while it runs: its picks stay as they are. */
  picksHeld: boolean;
  /* The agent's Inbox row, whose pick shows once it loads. */
  row: InboxAgent | null | undefined;
  /* The agent's tab in this run, whose go's pick shows until the row loads. */
  hosted: HostedAgentInfo | null;
  /* The project whose Library stores a pasted or dropped image, or null
     while the page doesn't know it, when the box takes no image. */
  projectId: string | null;
}

export function HostedAgentComposer({
  sessionId, harness, agentName, live, picksHeld, row, hosted, projectId, models, modelMeta,
}: HostedAgentComposerProps) {
  const { t } = useTranslation('factory');
  const draft = useChatDraft(sessionId, live);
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

  const picks = useRunningPicks({ sessionId, harness, row, hosted });
  const { pick } = picks;
  /* A Codex tab keeps its own picks. The sidecar's picks_locked answer
     doesn't turn the picks off: it also covers a launch whose process hasn't
     registered yet, which a later try gets past. */
  const picksOff = !live || harness === 'codex_tab' || picksHeld || picks.saving;

  /* Why a running agent's picks are off: a Codex tab keeps its own, and the
     coordinator keeps its own while it runs. Neither saves, so the line
     never meets a save's. */
  const lockedKey = !live ? null : harness === 'codex_tab' ? 'picksLocked' : picksHeld ? 'picksHeld' : null;
  const failureKey = picks.failure && PICKS_FAILURE_LINES[picks.failure];
  const picksKey = lockedKey ?? failureKey ?? (picks.runsOn ? 'nextTurn' : picks.savedForResume ? 'nextResume' : null);

  return <footer className="factory-hosted-chat__composer chat-column"
    onPasteCapture={images.onPasteCapture} onDragOverCapture={images.onDragOverCapture} onDropCapture={images.onDropCapture}>
    <Composer key={`${sessionId}:${draft.generation}`} placeholder={t('agent.chatView.composer.placeholder', { agent: agentName })}
      canSend={text => live && !images.saving && Boolean(text.trim())} onSend={send} disabled={loading}
      prefill={prefill?.generation === draft.generation ? prefill : null} hideMeta hideUsage
      draftKey={sessionId} draftStore={chatDraftStore}
      modelControl={<span className="flex min-w-0 items-center justify-end gap-1">
        <StartPicks inComposer harnessLocked pathUnknown={harness === 'claude_code' && claudePath(harness, row, hosted) === null} agent={agentName} pick={pick} onChange={next => { void picks.change(next); }} supported
          flexibleUltracode={picks.flexibleUltracode} disabled={picksOff} models={models} modelMeta={modelMeta} />
      </span>} />
    <SendQueueList sessionId={sessionId} session={row} className="factory-send-queue--chat" />
    <p role="status" className={'factory-hosted-chat__foot' + (!images.line ? '' : images.line.kind === 'refused' ? ' text-warning-text' : ' text-ink-3')}>
      {images.line?.text}
    </p>
    {/* Mounted throughout, so a screen reader hears each line when it comes. */}
    <p role="status" className={'factory-hosted-chat__foot ' + (footLine?.kind === 'typed' ? 'text-ink-3' : 'text-warning-text')}>
      {footLine && sendFootText(t, footLine, agentName)}
    </p>
    <p role="status" className={'factory-hosted-chat__foot ' + (lockedKey || !failureKey ? 'text-ink-3' : 'text-warning-text')}>
      {picksKey && t('agent.chatView.composer.' + picksKey, { agent: agentName })}
    </p>
    {draft.status === 'unread' && <p role="status" className="factory-hosted-chat__foot text-warning-text">
      {t('agent.chatView.composer.draftUnread', { agent: agentName })}
    </p>}
  </footer>;
}
