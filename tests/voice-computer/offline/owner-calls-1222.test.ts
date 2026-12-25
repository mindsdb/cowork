/*
 * Replays of the owner's call on 2026-12-22 at 03:33 (v2 on by default; the owner's words, the workspace's names made
 * up). A Slack request for the highlights of a channel's last message: the first try came back as one element step on
 * Cowork's own window and was "done"; the question "Do you mean A or B?" was never said (its instruction logged as the
 * words, a recalled heads-up played in its place); "Okay" was taken as the answer; "you're looking right at it" was
 * answered with the failure again.
 */
import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error -- the renderer's voice lib is plain JS
import { createComputerTasks } from '../../../src/renderer/cowork/lib/voice/computerTasks.js';
// @ts-expect-error -- the renderer's voice lib is plain JS
import { personWords, planLine, runPlan } from '../../../src/renderer/cowork/lib/voice/planLoop.js';
// @ts-expect-error -- the renderer's voice lib is plain JS
import { AUDIO_END_MS, GAP_MS, P2, P3, createSpeechArbiter } from '../../../src/renderer/cowork/lib/voice/speechArbiter.js';

const SIDEBAR = ['general', 'acmehub_daily_stats', 'acmehub_payments', 'design', 'Dana Example'];
const REQUEST = "Also while you work on this, can you go to Slack? And there's a channel there called daily stats or something like that. And there is a message, the last message there, is about the performance that we had over the last week. Can you tell me the highlights";
const GOAL = 'Open the Slack channel called Acme Hub daily stats.';
const words = (r: unknown) => (r && typeof r === 'object' ? (r as { text: string }).text : String(r));
type Tell = (content: string, item?: { source?: string; said?: string; question?: boolean }) => boolean;

function slack(window: string) {
  const rows = SIDEBAR.map((label, n) => ({ n: n + 1, role: 'row', label }));
  return { given: { stage: { app: 'Slack', window, table_id: 's1', elements: rows }, windows: [{ id: 1, app: 'Slack', title: window }] } };
}

describe("the owner's call, 2026-12-22 03:33", () => {
  it("03:34:08 C3: an information goal resolved to one element step on Cowork's own window is refused, never \"Done: <the request>\"", async () => {
    const own = { given: { stage: { app: 'Cowork', window: 'Cowork', table_id: 'c1', elements: [{ n: 7, role: 'checkbox', label: 'Show steps' }] }, windows: [{ id: 1, app: 'Slack', title: 'general - Acme - Slack' }] } };
    const nav = vi.fn(async (op: string) => (op === 'plan_given' ? own : op === 'run_actions' ? { results: [{ id: 't1', status: 'done' }] } : { ok: true }));
    const toggle = [{ id: 't1', kind: 'element.toggle', target: { element_id: 7, table_id: 'c1' } }];
    const plan = vi.fn().mockResolvedValueOnce({ actions: toggle }).mockResolvedValueOnce({ escalate: { reason: "I couldn't confirm I got to the slack channel", target: 'daily stats' } });
    const out = await runPlan({ goal: REQUEST, nav, plan, turn: async () => ({ route: 'command', tier: 'act', actions: toggle }) });
    expect(nav).not.toHaveBeenCalledWith('run_actions', expect.anything());
    expect(out.done).toBeFalsy();
    expect(planLine(out, REQUEST)).not.toMatch(/^Done:/);
  });

  it('03:34:35 C1: the question is said as its own words, and asked again when a recalled line plays in its place', () => {
    const line = planLine({ ask: "I couldn't get to Acme Hub daily stats in Slack. Do you mean acmehub daily stats or acmehub payments?" }, GOAL);
    const said = personWords(line);
    expect(said).toBe("I couldn't get to Acme Hub daily stats in Slack. Do you mean acmehub daily stats or acmehub payments?");
    let t = 0;
    let timers: { fn: () => void; at: number }[] = [];
    const log: { event: string; why?: string; source?: string }[] = [];
    const recalled: string[] = [];
    const arbiter = createSpeechArbiter({ now: () => t, setTimer: (fn: () => void, ms: number) => { const h = { fn, at: t + ms }; timers.push(h); return h; }, clearTimer: (h: unknown) => { timers = timers.filter((x) => x !== h); }, log: (e: { event: string }) => log.push(e), recall: (l: string) => { recalled.push(l); return true; } });
    const advance = (ms: number) => { const end = t + ms; for (;;) { const due = timers.filter((h) => h.at <= end).sort((a, b) => a.at - b.at)[0]; if (!due) break; timers = timers.filter((h) => h !== due); t = due.at; due.fn(); } t = end; };
    let stale = false;
    const sent: string[] = [];
    arbiter.submit({ source: 'v2-heads-up', priority: P3, key: 'progress', said: 'Rethinking that.', content: 'Say only this, in English: "Rethinking that."', send: (c: string) => { sent.push(c); return true; }, stale: () => stale });
    advance(5300);
    stale = true;
    arbiter.submit({ source: 'delegation-result', priority: P2, said, asks: true, retry: true, closes: true, content: line, send: (c: string) => { sent.push(c); return true; }, resend: (c: string) => { sent.push(`again:${c}`); return true; }, resendContent: `Ask the person this now, in their words, and wait for their answer: "${said}"` });
    expect(recalled).toEqual(['Rethinking that.']);
    arbiter.agentAudio(true);
    arbiter.agentDelta('Rethinking that.');
    advance(460);
    arbiter.agentAudio(false);
    advance(AUDIO_END_MS + GAP_MS + 200);
    expect(log).toContainEqual(expect.objectContaining({ event: 'speech_retry', why: 'not_said', source: 'delegation-result' }));
    expect(sent.at(-1)).toBe(`again:Ask the person this now, in their words, and wait for their answer: "${said}"`);
  });

  it('03:35:04 C2: "Okay" to "A or B?" is no answer: asked again once, briefly; nothing replanned; the real answer goes on', async () => {
    let window = 'general - Acme - Slack';
    const nav = vi.fn(async (op: string) => (op === 'plan_given' ? slack(window) : op === 'run_actions' ? { results: [{ id: 'a1', status: 'done' }] } : op === 'observe' ? {} : { ok: true }));
    const tell = vi.fn<Tell>(() => true);
    const plan = vi.fn();
    const log = vi.fn();
    const tasks = createComputerTasks({ nav, decide: vi.fn(), openApp: vi.fn(), tell, endCall: vi.fn(), desktopRuntime: () => true, plan, log, consult: vi.fn(async () => ({ confident: null, plan: [] })) });
    plan.mockResolvedValueOnce({ escalate: { reason: "I couldn't confirm I got to the slack channel", target: 'acme hub daily stats' } });
    const asked = words(await tasks.operate({ goal: GOAL, app: 'Slack' }));
    expect(asked).toMatch(/Do you mean acmehub daily stats or acmehub payments\?/);
    expect(plan).toHaveBeenCalledTimes(1);

    await tasks.heard('Okay');
    const reask = tell.mock.calls.filter((c) => c[1]?.source === 'v2-reask');
    expect(reask).toHaveLength(1);
    expect(reask[0][1]).toMatchObject({ said: 'Do you mean acmehub daily stats or acmehub payments?', question: true });
    expect(reask[0][0]).not.toMatch(/couldn't get to/);
    expect(log).not.toHaveBeenCalledWith(expect.objectContaining({ intent: 'v2_help' }));
    // GPT-Live's hand-back of the same "Okay": claimed, nothing more said, nothing replanned.
    expect(words(await tasks.operate({ goal: 'Okay' }))).toMatch(/waiting/i);
    // A second "Mm-hm": not asked a third time.
    await tasks.heard('Mm-hm');
    expect(tell.mock.calls.filter((c) => c[1]?.source === 'v2-reask')).toHaveLength(1);
    expect(plan).toHaveBeenCalledTimes(1);

    // The real answer: the same goal, replanned with it.
    window = 'acmehub_daily_stats - Acme - Slack';
    plan.mockResolvedValueOnce({ actions: [], said: 'Signups rose 12% and payments held steady.' });
    await tasks.heard('acmehub daily stats');
    await vi.waitFor(() => expect(plan).toHaveBeenCalledTimes(2));
    expect((plan.mock.calls[1][0] as { given: { help: { answer: string } } }).given.help.answer).toBe('acmehub daily stats');
  });

  it('03:35:10 C2: "So what do you think" / "You\'re looking right at it" after the failure: the window read again, never the failure again', async () => {
    let window = 'general - Acme - Slack';
    const nav = vi.fn(async (op: string) => (op === 'plan_given' ? slack(window) : op === 'run_actions' ? { results: [{ id: 'a1', status: 'done' }] } : { ok: true }));
    const tell = vi.fn<Tell>(() => true);
    const plan = vi.fn();
    const log = vi.fn();
    const tasks = createComputerTasks({ nav, decide: vi.fn(), openApp: vi.fn(), tell, endCall: vi.fn(), desktopRuntime: () => true, plan, log });
    plan.mockResolvedValueOnce({ cannot: { reason: "I couldn't find Acme Hub daily stats in Slack" } });
    expect(words(await tasks.operate({ goal: GOAL, app: 'Slack' }))).toMatch(/can't be done/);

    // Not there yet: what the window shows, as a question (no "couldn't find" said again).
    await tasks.heard('So what do you think');
    await vi.waitFor(() => expect(tell.mock.calls.some((c) => c[1]?.source === 'v2-answer')).toBe(true));
    const looked = tell.mock.calls.find((c) => c[1]?.source === 'v2-answer')![0];
    expect(looked).toMatch(/I looked again: the window shows "general - Acme - Slack"/);
    expect(looked).not.toMatch(/couldn't find/);
    expect(plan).toHaveBeenCalledTimes(1);

    // The person brings it up and says so: it is there now; the request goes on from there and answers.
    window = 'acmehub_daily_stats - Acme - Slack';
    plan.mockResolvedValueOnce({ actions: [], said: 'Signups rose 12% and payments held steady.' });
    await tasks.heard("You're looking right at it right now");
    await vi.waitFor(() => expect(plan).toHaveBeenCalledTimes(2));
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ intent: 'v2_check_again', arrived: true }));
    expect((plan.mock.calls[1][0] as { say: string; given: { help: { answer: string } } }).given.help.answer).toMatch(/is open on screen now/);
    await vi.waitFor(() => expect(tell.mock.calls.some((c) => /Signups rose 12%/.test(c[0]))).toBe(true));
  });
});
