/*
 * How a person's words reach an agent from its Chat, by its harness: a
 * hosted tab's through desktop main's send queue, a Codex engine agent's as
 * the next turn of its Code session, and an Anton agent's as the next turn
 * of its conversation. Each Chat sends with these, and so does the work item
 * page's reply row (ReplyRow), so a reply there reaches the agent as the
 * same text typed in its Chat would, and answers no ask.
 */
import type { WindowSpan } from '../../../../shared/factory-input';
import { ENGINE_RECORDS_DELETED, type FactoryStartPick } from '../../../../shared/factory-contract';
import type { SendTypeOutcome } from '../../../../shared/factory-send-queue';
import { fetchInFlightStatus, fetchSessionResult, streamMessage, type StreamCallbacks, type TurnStreamController } from '../../api';
import { codingApi, codingErrorCode, type CodingSession, type InputReference, type SessionUpdateBody } from '../../code/api';
import type { Translate } from '../inbox/inboxLabels';
import type { SendQueueStore } from '../queue/sendQueueStore';
import { acceptedAntonTrayTurns } from './antonTrayTurns';

/** Types `text` into the hosted tab of `sessionId`, or queues it there. A
 * bridge that gave no answer reads as the queue being out of reach. */
export async function sendHostedText(queue: Pick<SendQueueStore, 'type'>, sessionId: string, text: string): Promise<SendTypeOutcome> {
  try {
    return await queue.type({ sessionId, box: 'chat_view', text });
  } catch {
    return { kind: 'failed', failure: 'unavailable' };
  }
}

/** Starts the next turn of the Codex engine agent in `session`, after saving
 * the model and effort of `pick` where they changed. */
export async function sendEngineTurn(session: CodingSession, prompt: string, pick: Pick<FactoryStartPick, 'model' | 'effort'>,
  attachments: InputReference[] = [], spans: WindowSpan[] = []): Promise<CodingSession> {
  const patch: SessionUpdateBody = {};
  if (pick.model && session.model !== pick.model) patch.model = pick.model;
  if ((session.reasoning_effort ?? null) !== pick.effort) patch.reasoning_effort = pick.effort;
  if (Object.keys(patch).length) await codingApi.updateSession(session.id, patch);
  return codingApi.turn(session.id, prompt, attachments, ...(spans.length ? [spans] : []));
}

/** What a Codex engine agent's Chat says of a send that failed: that the
 * user deleted the agent's records, or the error's own words. */
export function engineSendFailure(cause: unknown, name: string, t: Translate): string {
  if (codingErrorCode(cause) === ENGINE_RECORDS_DELETED) return t('chat.recordsDeleted', { ns: 'factoryAgents', name });
  return cause instanceof Error ? cause.message : t('startBox.answerFailed', { ns: 'factory' });
}

/** What an Anton agent's next turn carries beside its text. */
export interface AntonTurn {
  projectId: string;
  projectName: string | null | undefined;
  /* The composer's pick. A null model or effort clears the saved one. */
  pick: Pick<FactoryStartPick, 'model' | 'effort'>;
  attachmentIds?: string[];
  output?: unknown;
}

/** Starts the next turn of the Anton agent's conversation and follows it. */
export function streamAntonTurn(sessionId: string, text: string, { projectId, projectName, pick, attachmentIds, output }: AntonTurn,
  callbacks: StreamCallbacks): TurnStreamController {
  return streamMessage(sessionId, text, {
    projectId, projectName, harness: 'anton', model: pick.model, reasoningEffort: pick.effort, attachmentIds, output,
    resetPicks: [...(pick.model === null ? ['model'] : []), ...(pick.effort === null ? ['reasoning_effort'] : [])], ...callbacks,
  });
}

/** Sends `text` as the next turn of a Codex engine agent whose Chat may not
 * show, on the picks its session has. `unavailable` is what to say when
 * the session isn't the agent's any more. */
export async function sendEngineText(sessionId: string, text: string, unavailable: string): Promise<void> {
  const session = await codingApi.session(sessionId);
  if (session.id !== sessionId || session.factory_owned !== true) throw new Error(unavailable);
  await sendEngineTurn(session, text, { model: session.model ?? null, effort: session.reasoning_effort ?? null });
}

/** Sends `text` as the next turn of an Anton agent whose Chat may not show,
 * on the picks its conversation has, and returns once the server took it. An
 * open Chat of the agent then follows the turn. `unavailable` is what to say
 * when the conversation isn't the agent's or already runs a turn. */
export async function sendAntonText(sessionId: string, projectId: string, text: string, unavailable: string): Promise<void> {
  const result = await fetchSessionResult(sessionId);
  if (result.status !== 'ok' || result.task.id !== sessionId || result.task.projectId !== projectId || result.task.harness !== 'anton') {
    throw new Error(unavailable);
  }
  const { task } = result;
  if ((await fetchInFlightStatus(sessionId, { strict: true })).in_flight) throw new Error(unavailable);
  await new Promise<void>((accept, refuse) => {
    const turn = { projectId, projectName: task.projectName, pick: { model: task.model ?? null, effort: task.reasoningEffort ?? null } };
    /* The first event says the server took the words. This reader then ends,
       and the turn runs on. */
    const stream = streamAntonTurn(sessionId, text, turn, {
      onEvent: () => { accept(); stream.abort(); },
      onDone: () => accept(),
      onError: message => refuse(new Error(message)),
    });
  });
  acceptedAntonTrayTurns.dispatchEvent(new Event(sessionId));
}
