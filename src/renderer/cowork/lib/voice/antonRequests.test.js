import { describe, expect, it, vi } from 'vitest';
import { answerAntonRequest } from './antonRequests';
import { P2 } from './speechArbiter';

describe('answerAntonRequest', () => {
  it('tell is said on the call at P2, and goes stale after its ttl or a new epoch', async () => {
    let at = 1_000_000;
    let epoch = 3;
    const tell = vi.fn(() => true);
    const tasks = { epoch: () => epoch };
    const reply = await answerAntonRequest({ id: 'd-tell', op: 'tell', text: 'The Q3 chart is ready.', ttl_s: 20 }, { tell, tasks, now: () => at });
    expect(reply).toEqual({ ok: true, result: { said: true, expires_at: 1020 } });
    const [content, item] = tell.mock.calls[0];
    expect(content).toContain('The Q3 chart is ready.');
    expect(item).toMatchObject({ source: 'anton', priority: P2, said: 'The Q3 chart is ready.' });
    expect(item.stale()).toBe(false);
    epoch = 4;
    expect(item.stale()).toBe(true);
    epoch = 3;
    at += 21_000;
    expect(item.stale()).toBe(true);
  });

  it('tell with no call up: said false (main shows it as a feed card)', async () => {
    expect(await answerAntonRequest({ id: 'd-tell', op: 'tell', text: 'Hi.' }, { tell: () => false, tasks: {} })).toEqual({ ok: true, result: { said: false } });
    expect((await answerAntonRequest({ id: 'd-tell', op: 'tell', text: ' ' }, { tell: () => true })).error.code).toBe('bad_request');
  });

  it('do and cancel go to the computer tasks; anything else is a bad request', async () => {
    const tasks = { antonDo: vi.fn(async () => ({ ok: true, result: { result: 'Done.', changed: [], lane: 'background' } })), antonCancel: vi.fn(() => 1) };
    expect((await answerAntonRequest({ id: 'd-do', op: 'do', request: 'open Slack', text: 'hi', group_id: 'anton:t1' }, { tasks })).ok).toBe(true);
    expect(tasks.antonDo).toHaveBeenCalledWith({ id: 'd-do', request: 'open Slack', text: 'hi', groupId: 'anton:t1' });
    expect(await answerAntonRequest({ id: 'd-c', op: 'cancel', ids: ['d-do'] }, { tasks })).toEqual({ ok: true, result: { cancelled: 1 } });
    expect((await answerAntonRequest({ id: 'd-do', op: 'do', request: 'x' }, { tasks: null })).error.code).toBe('computer_off');
    expect((await answerAntonRequest({ id: 'd-l', op: 'look' }, { tasks })).error.code).toBe('bad_request');
  });
});
