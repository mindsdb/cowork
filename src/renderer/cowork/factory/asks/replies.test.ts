import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { agent, minutesAgo, snapshot, workItemUuid } from '../inbox/inboxFixtures';
import type { ReplyWait } from '../inbox/inboxModel';
import { dropReply, forgetReplies, sameReplyWait, SENT_REPLY_HOLDS_MS, sendReply, useReplies, withoutSentReplies, writeReply, type ReplyOutcome } from './replies';
import { renderHook } from '@testing-library/react';

const WAIT: ReplyWait = { question: 'Fix it here too?', cut: false, turn_index: 3, since: minutesAgo(5) };
const GONE: ReplyOutcome = { failure: null, queuedId: null };
const read = () => renderHook(() => useReplies()).result.current;

beforeEach(() => { vi.useFakeTimers(); forgetReplies(); });
afterEach(() => { vi.useRealTimers(); forgetReplies(); });

describe('a reply', () => {
  it('goes while the agent still waits on the same turn, and takes its question out of the snapshot until the sidecar had time to drop it', async () => {
    const deliver = vi.fn(async () => GONE);
    writeReply('build', WAIT, 'Yes, here.');
    await sendReply('build', { wait: WAIT, text: 'Yes, here.', latest: { ...WAIT }, deliver });
    expect(deliver).toHaveBeenCalledOnce();
    const { drafts, sent } = read();
    expect(drafts.size).toBe(0);
    const row = agent('build', workItemUuid(1), { reply_wait: WAIT });
    expect(withoutSentReplies(snapshot({ sessions: [row] }), sent).sessions[0].reply_wait).toBeUndefined();
    /* The agent's next question shows. */
    const next = { ...row, reply_wait: { ...WAIT, turn_index: 4 } };
    expect(withoutSentReplies(snapshot({ sessions: [next] }), sent).sessions[0].reply_wait).toEqual(next.reply_wait);
    /* A question the sidecar still sends after that got no answer. */
    vi.advanceTimersByTime(SENT_REPLY_HOLDS_MS);
    expect(withoutSentReplies(snapshot({ sessions: [row] }), read().sent).sessions[0].reply_wait).toEqual(WAIT);
  });

  it.each<[string, ReplyWait | undefined]>([['waits for nothing', undefined], ['asks on a later turn', { ...WAIT, turn_index: 4 }]])(
    'stays in its box and goes nowhere once the agent %s', async (_when, latest) => {
      const deliver = vi.fn(async () => GONE);
      await sendReply('build', { wait: WAIT, text: 'Yes, here.', latest, deliver });
      expect(deliver).not.toHaveBeenCalled();
      expect(read().drafts.get('build')).toEqual({ wait: latest ?? WAIT, text: 'Yes, here.', sending: false, failure: { kind: 'went_on' } });
      expect(read().sent.size).toBe(0);
      dropReply('build');
      expect(read().drafts.size).toBe(0);
    });

  it('keeps its text with the failure when the send fails', async () => {
    const failure = { kind: 'turn', message: 'The engine is out of reach.' } as const;
    await sendReply('build', { wait: WAIT, text: 'Yes, here.', latest: WAIT, deliver: async () => ({ failure }) });
    expect(read().drafts.get('build')).toEqual({ wait: WAIT, text: 'Yes, here.', sending: false, failure });
    expect(read().sent.size).toBe(0);
  });

  it('goes once, and keeps the words it took, while a send is on its way', async () => {
    let arrive!: (outcome: ReplyOutcome) => void;
    const deliver = vi.fn(() => new Promise<ReplyOutcome>(resolve => { arrive = resolve; }));
    const first = sendReply('build', { wait: WAIT, text: 'Yes, here.', latest: WAIT, deliver });
    await sendReply('build', { wait: WAIT, text: 'Yes, here.', latest: WAIT, deliver });
    writeReply('build', WAIT, 'No.');
    expect(deliver).toHaveBeenCalledOnce();
    expect(read().drafts.get('build')).toMatchObject({ text: 'Yes, here.', sending: true });
    arrive(GONE);
    await first;
    expect(read().drafts.size).toBe(0);
  });

  it('matches its question by the turn, or by when the wait began where the sidecar numbers no turn', () => {
    expect(sameReplyWait(WAIT, { ...WAIT, since: minutesAgo(1) })).toBe(true);
    expect(sameReplyWait({ ...WAIT, turn_index: null }, { ...WAIT, turn_index: null })).toBe(true);
    expect(sameReplyWait({ ...WAIT, turn_index: null }, { ...WAIT, turn_index: null, since: minutesAgo(1) })).toBe(false);
  });
});
