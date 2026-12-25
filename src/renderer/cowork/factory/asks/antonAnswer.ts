/*
 * An Anton ask's answer body and its More time request. useFactoryAsks sends
 * the answer to Anton's own route, POST /api/v1/responses/answer, through the
 * chat's submitAnswer: the Factory's answer route refuses an Anton ask with
 * anton_answers_in_chat (cowork-server's AskBroker,
 * cowork/factory/ask_broker.py). More time posts to the contract's
 * ASK_MORE_TIME_PATH, its {ask_id} filled by askContractRoute, and the
 * sidecar moves the ask's expires_at and Anton's own deadline by the same
 * MORE_TIME_SECONDS. Desktop main adds the window proof to both
 * (serverTokenListener in src/main/server-token-listener.ts).
 */
import { ASK_MORE_TIME_PATH } from '../../../../shared/factory-contract';
import { authFetch, BASE, type ChatAnswer } from '../../api';
import { readRefusalObject } from '../../lib/httpRefusal';
import { askContractRoute } from './askRoute';
import type { KeptAnswerItem } from '../../../../shared/factory-contract';
import type { QuestionReply } from './types';

/** The card's reply as Anton takes it: the picked options' values, or the typed text. */
export function antonAnswer(reply: QuestionReply | KeptAnswerItem): ChatAnswer {
  return reply.values.length > 0 ? { values: [...reply.values] } : { text: reply.text?.trim() ?? '' };
}

/** How the sidecar took More time: it moved the deadline, which the next
    snapshot read brings to every view; Anton no longer waits on the ask (a
    409 `moved_on`); or it refused with another status. */
export type MoreTimeOutcome = { kind: 'extended' } | { kind: 'moved_on' } | { kind: 'refused'; status: number };

export async function postMoreTime(askId: string, signal: AbortSignal): Promise<MoreTimeOutcome> {
  const response = await authFetch(BASE + askContractRoute(ASK_MORE_TIME_PATH, askId), { method: 'POST', signal });
  if (response.ok) return { kind: 'extended' };
  if (response.status === 409 && readRefusalObject(await response.text())?.reason === 'moved_on') return { kind: 'moved_on' };
  return { kind: 'refused', status: response.status };
}
