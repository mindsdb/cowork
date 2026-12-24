/*
 * Replays of the owner's calls on 2026-12-21 (17:03, 17:56, 18:33, 19:42, 20:48 and its call-backs, 22:01-22:07; words as the owner said them, the
 * workspace's names made up). Each must reach the channel, keep one voice and one language, never splice a line
 * into GPT-Live's reply, never start a second task from a help answer, and speak the answer.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error -- the renderer's voice lib is plain JS
import { createComputerTasks } from '../../../src/renderer/cowork/lib/voice/computerTasks.js';
// @ts-expect-error -- the renderer's voice lib is plain JS
import { callLanguage } from '../../../src/renderer/cowork/lib/voice/callLanguage.js';
// @ts-expect-error -- the renderer's voice lib is plain JS
import { AGENT_TIER_LINE } from '../../../src/renderer/cowork/lib/voice/planLoop.js';
// @ts-expect-error -- the renderer's voice lib is plain JS
import { runOperator } from '../../../src/renderer/cowork/lib/voice/operator.js';
// @ts-expect-error -- the renderer's voice lib is plain JS
import { resolvePlace } from '../../../src/renderer/cowork/lib/voice/placeNames.js';
// @ts-expect-error -- the renderer's voice lib is plain JS
import { AUDIO_END_MS, createSpeechArbiter, P1 } from '../../../src/renderer/cowork/lib/voice/speechArbiter.js';
import { executorCapabilities, quickSwitcherKeys } from '../../../src/main/voice-executor';
import { MAIN_KINDS } from '../../../src/main/voice-main-kinds';
import { widgetReopen } from '../../../src/main/voice-widgets';
import { fakeCanvas } from '../lib/widgets-spec';

type Plan = Record<string, unknown>;
type Call = [{ say: string; given: { help?: { question: string; answer: string } } }];
const SIDEBAR = ['general', 'random', 'acme_daily_stats', 'acme_weekly', 'design', 'Dana Example'];
const SUMMARY = 'Last week signups rose 12% and today is on track.';
const words = (r: unknown) => (r && typeof r === 'object' ? (r as { text: string }).text : String(r));

function call(plans: Plan[]) {
  const plan = vi.fn(async () => plans.shift() ?? { actions: [] });
  const told: string[] = [];
  const nav = vi.fn(async (op: string) => {
    if (op === 'plan_given') return { given: { stage: { app: 'Slack', elements: SIDEBAR.map((label) => ({ role: 'row', label })) } } };
    if (op === 'run_actions') return { results: [{ id: 'a1', status: 'done' }] };
    if (op === 'observe') return { observation: {} };
    return { ok: true };
  });
  const decide = vi.fn();
  const consult = vi.fn(async () => ({ confident: false }));
  const tell = vi.fn((content: unknown) => { told.push(typeof content === 'function' ? String(content('')) : String(content)); return true; });
  const tasks = createComputerTasks({ nav, decide, openApp: vi.fn(), tell, endCall: vi.fn(), desktopRuntime: () => true, plan, consult });
  // One request: every plan call is for the goal the person first gave.
  const goals = () => new Set((plan.mock.calls as unknown as Call[]).map((c) => c[0].say));
  return { plan, nav, decide, consult, tasks, told, goals };
}
const press = (label: string) => ({ actions: [{ id: 'a1', kind: 'element.press', target: { label } }] });

afterEach(() => callLanguage.reset());

describe("the owner's calls, 2026-12-21", () => {
  it("17:03: stuck asks for the channel, not a key; \"you're in Slack right now\" goes on with the same request; the answer is said", async () => {
    const goal = 'Open the daily stats channel in Slack and summarize what happened last week and how it went today';
    const c = call([{ escalate: { reason: 'cannot find the channel', target: 'daily stats in Slack' } }, press('acme_daily_stats'), { actions: [], said: SUMMARY }]);
    const asked = words(await c.tasks.operate({ goal, app: 'Slack' }));
    // The question names the real row nearest what was said, never a key.
    expect(asked).toMatch(/I couldn't find daily stats in Slack\. Do you mean acme daily stats\?/);
    expect(asked).not.toMatch(/"return"/);
    const answer = words(await c.tasks.operate({ goal: "Seems like you're in Slack right now" }));
    expect(c.goals()).toEqual(new Set([goal]));
    expect((c.plan.mock.calls as unknown as Call[])[1][0].given.help?.answer).toBe("Seems like you're in Slack right now");
    expect(answer).toContain(SUMMARY);
    expect(c.decide).not.toHaveBeenCalled();
    expect(c.consult).toHaveBeenCalledTimes(1);
  });

  it('17:56: the planner reaches the channel by the quick switcher the executor has (cmd+K in Slack), and says the summary', async () => {
    const caps = executorCapabilities(MAIN_KINDS, { win: false });
    expect(caps.keys).toContain('quick_switcher');
    expect(quickSwitcherKeys('Slack')).toEqual(['cmd', 'k']);
    const goal = 'Go to the daily stats in Slack and summarize what happened last week';
    const c = call([
      { actions: [{ id: 'a1', kind: 'key.shortcut', args: { name: 'quick_switcher', app: 'Slack' }, target: { app: 'Slack' } }] },
      { actions: [{ id: 'a1', kind: 'element.set', target: { role: 'textfield' }, args: { value: 'acme_daily_stats' } }] },
      { actions: [{ id: 'a1', kind: 'key.press', args: { name: 'return' } }] },
      { actions: [], said: SUMMARY },
    ]);
    expect(words(await c.tasks.operate({ goal, app: 'Slack' }))).toContain(SUMMARY);
    expect(c.goals()).toEqual(new Set([goal]));
    expect(c.decide).not.toHaveBeenCalled();
    // One language: the person spoke English; no line asks for "the person's language".
    for (const t of ['Okay, go to Slack, go to the daily stats, and tell me what happened last week. Give me a summary',
      "But that you're looking at is the summary of last week", "Um. If you scroll up a little bit, it'll say exactly that"]) callLanguage.heard(t);
    expect(callLanguage.tag()).toBe('en');
    expect(c.told.join('\n')).not.toMatch(/person's language|their language/);
  });

  it('18:33: the split answer runs nothing on its own; the whole turn resumes the request; "daily dot" is the channel; the question waits for GPT-Live', async () => {
    const goal = 'Go to the daily stats in Slack and summarize last week';
    const c = call([{ escalate: { reason: 'no quick switcher here', target: 'daily stats in Slack' } }, press('acme_daily_stats'), { actions: [], said: SUMMARY }]);
    await c.tasks.operate({ goal, app: 'Slack' });
    // The answer came in three pieces (a pause after each); none moves, switches or runs anything.
    for (const piece of ["It's on the left side?", 'Side of the', 'daily dot']) expect(await c.tasks.heard(piece)).toEqual({ tool: null });
    expect(c.nav).not.toHaveBeenCalledWith('fast_step', expect.anything());
    // GPT-Live's one delegation of the whole turn: the answer, "?" and all, goes to the request.
    const spoken = words(await c.tasks.operate({ goal: "It's on the left side? Side of the daily dot." }));
    expect(c.goals()).toEqual(new Set([goal]));
    expect(spoken).toContain(SUMMARY);
    expect(resolvePlace('daily dot', SIDEBAR)).toEqual({ label: 'acme_daily_stats' });

    // The question to the person never lands inside GPT-Live's own reply to their turn (the 22.552 cut).
    let t = 0;
    let timers: { fn: () => void; at: number }[] = [];
    const sent: string[] = [];
    const arbiter = createSpeechArbiter({
      now: () => t,
      setTimer: (fn: () => void, ms: number) => { const h = { fn, at: t + ms }; timers.push(h); return h; },
      clearTimer: (h: unknown) => { timers = timers.filter((x) => x !== h); },
    });
    const advance = (ms: number) => {
      const end = t + ms;
      for (;;) {
        const due = timers.filter((h) => h.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        timers = timers.filter((h) => h !== due);
        t = due.at;
        due.fn();
      }
      t = end;
    };
    arbiter.personSpeech();
    advance(800); // past PERSON_HOLD_MS, a pause mid-answer
    arbiter.submit({ source: 'task-waiting_help', priority: P1, question: true, content: () => 'point me to it?', send: (x: string) => { sent.push(x); return true; } });
    advance(300);
    arbiter.agentDelta('Got it, the');
    advance(600);
    expect(sent).toEqual([]);
    arbiter.agentDelta(' left side.');
    advance(500);
    arbiter.agentQuiet();
    advance(1000);
    expect(sent).toEqual(['point me to it?']);
  });
  it('19:42: a help answer naming the channel goes on with the request; a press that did not arrive is never "Done"; the switcher gets there; one reply is one response', async () => {
    const goal = 'Read the updates from last week in the Day Map area and summarize what happened';
    let there = false;
    let switched = false;
    const plans: Plan[] = [
      { escalate: { reason: "I couldn't find a way to do that here" } },
      { actions: [{ id: 'a1', kind: 'element.press', target: { element_id: 52 } }] },
      { actions: [] },
      { actions: [{ id: 'a1', kind: 'key.shortcut', args: { name: 'quick_switcher' }, target: { app: 'Slack' } }, { id: 'a2', kind: 'key.type', args: { text: 'daily stats' } }, { id: 'a3', kind: 'key.press', args: { combo: 'return' } }] },
      { actions: [], said: SUMMARY },
    ];
    const plan = vi.fn(async () => plans.shift() ?? { actions: [] });
    const nav = vi.fn(async (op: string, args?: { actions?: { kind: string }[] }) => {
      if (op === 'plan_given') return { given: { stage: { app: 'Slack', window: there ? 'acme_daily_stats (Channel) - Acme - Slack' : '! New message - Acme - Slack', elements: SIDEBAR.map((label, n) => ({ n, role: 'row', label })) } } };
      if (op === 'run_actions') {
        const kinds = (args?.actions || []).map((a) => a.kind);
        if (kinds.includes('key.shortcut')) switched = true;
        if (switched && kinds.includes('key.press')) there = true;
        return { results: (args?.actions || []).map((a, i) => ({ id: `a${i + 1}`, status: 'done' })) };
      }
      if (op === 'observe') return { observation: {} };
      return { ok: true };
    });
    const tasks = createComputerTasks({ nav, decide: vi.fn(), openApp: vi.fn(), tell: vi.fn(() => true), endCall: vi.fn(), desktopRuntime: () => true, plan, consult: vi.fn(async () => ({ confident: null, plan: [] })) });
    const asked = words(await tasks.operate({ goal, app: 'Slack' }));
    expect(asked).toMatch(/Where should I go\?/);
    const answer = words(await tasks.operate({ goal: 'Open the channel named Daily stats in Slack.' }));
    const calls = plan.mock.calls as unknown as Call[];
    expect(new Set(calls.map((c) => c[0].say))).toEqual(new Set([goal]));
    expect(calls[1][0].given.help?.answer).toBe('Open the channel named Daily stats in Slack.');
    // The press didn't get there: it went back as changed nothing, and the planner took the switcher.
    expect((calls[3][0].given as unknown as { attempts: { changed?: string }[] }).attempts[0]).toMatchObject({ changed: 'nothing' });
    expect(answer).toContain(SUMMARY);
    expect(answer).not.toMatch(/step ran|no step fits/);

    // The reply "I'm stuck in Slack. Where should I go?" (r4-r9): its audio dipped between the sentences.
    let t = 0;
    let timers: { fn: () => void; at: number }[] = [];
    const log: { event: string; id?: string; chars?: number }[] = [];
    const arbiter = createSpeechArbiter({
      now: () => t,
      setTimer: (fn: () => void, ms: number) => { const h = { fn, at: t + ms }; timers.push(h); return h; },
      clearTimer: (h: unknown) => { timers = timers.filter((x) => x !== h); },
      log: (e: { event: string }) => log.push(e),
    });
    const advance = (ms: number) => {
      const end = t + ms;
      for (;;) {
        const due = timers.filter((h) => h.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        timers = timers.filter((h) => h !== due);
        t = due.at;
        due.fn();
      }
      t = end;
    };
    arbiter.agentAudio(true);
    arbiter.agentDelta("I'm stuck in Slack.");
    for (const gap of [120, 120, 60, 170]) { advance(60); arbiter.agentAudio(false); advance(gap); arbiter.agentAudio(true); }
    arbiter.agentDelta(' Where should I go?');
    advance(600);
    arbiter.agentAudio(false);
    advance(AUDIO_END_MS + 50);
    expect(log.filter((e) => e.event === 'response_start')).toHaveLength(1);
    expect(log.filter((e) => e.event === 'response_done' && !e.chars)).toEqual([]);
  });
  it('20:48: "Yes" to "Did you mean acme daily stats?" goes to the request at once; no stale words prepend; no "Task running."; one reply across a mid-word pause', async () => {
    const goal = 'Go to Slack, the Acme Daily Stats channel, and tell me what is concerning this week';
    // One row near the name, as in that call: "Did you mean acme daily stats?" (a yes answers it; "A or B?" it doesn't).
    const rows = SIDEBAR.filter((label) => label !== 'acme_weekly').map((label, n) => ({ n, role: 'row', label }));
    const nav = vi.fn(async (op: string) => (op === 'plan_given' ? { given: { stage: { app: 'Slack', window: 'general - Acme - Slack', elements: rows } } } : op === 'run_actions' ? { results: [{ id: 'a1', status: 'done' }] } : { ok: true }));
    const tell = vi.fn<(content: string, item?: { silent?: boolean }) => boolean>(() => true);
    const plan = vi.fn();
    const tasks = createComputerTasks({ nav, decide: vi.fn(), openApp: vi.fn(), tell, endCall: vi.fn(), desktopRuntime: () => true, plan, consult: vi.fn(async () => ({ confident: null, plan: [] })) });
    plan.mockResolvedValueOnce({ escalate: { reason: 'the last step changed nothing', target: 'acme daily stats' } });
    const asked = words(await tasks.operate({ goal, app: 'Slack' }));
    expect(asked).toMatch(/Do you mean acme daily stats/);
    plan.mockResolvedValueOnce({ actions: [], said: SUMMARY });
    await tasks.heard('Yes');
    await vi.waitFor(() => expect(plan).toHaveBeenCalledTimes(2));
    const calls = plan.mock.calls as unknown as Call[];
    expect(calls[1][0]).toMatchObject({ say: goal, given: { help: { answer: 'Yes' } } });
    // GPT-Live's hand-back 14 s later (it was cut mid-reply): the same answer, no second run.
    const back = words(await tasks.operate({ goal: 'Yes, Acme Daily Stats' }));
    expect(back).toMatch(new RegExp(`${SUMMARY.slice(0, 20)}|Already going on`));
    expect(plan).toHaveBeenCalledTimes(2);
    expect(tell.mock.calls.filter((c) => c[1]?.silent)).toEqual([]);
    // The hand-back's words (no stale ". Or a few things that hap" before them): useVoiceCall.test.jsx, freshPending.
    // The summary's audio paused ~0.4 s mid-word ("partly unme" / "asured"): one response.
    let t = 0;
    let timers: { fn: () => void; at: number }[] = [];
    const log: { event: string }[] = [];
    const arbiter = createSpeechArbiter({ now: () => t, setTimer: (fn: () => void, ms: number) => { const h = { fn, at: t + ms }; timers.push(h); return h; }, clearTimer: (h: unknown) => { timers = timers.filter((x) => x !== h); }, log: (e: { event: string }) => log.push(e) });
    const advance = (ms: number) => { const end = t + ms; for (;;) { const due = timers.filter((h) => h.at <= end).sort((a, b) => a.at - b.at)[0]; if (!due) break; timers = timers.filter((h) => h !== due); t = due.at; due.fn(); } t = end; };
    arbiter.agentAudio(true); arbiter.agentDelta('payment amount fell 34 percent, partly unme'); advance(2000); arbiter.agentAudio(false); advance(240);
    arbiter.agentAudio(true); arbiter.agentDelta('asured, while free-tier units rose.'); advance(1000); arbiter.agentAudio(false); advance(AUDIO_END_MS + 50);
    expect(log.filter((e) => e.event === 'response_start')).toHaveLength(1);
  });

  function arbiterClock() {
    let t = 0;
    let timers: { fn: () => void; at: number }[] = [];
    const log: { event: string }[] = [];
    const arbiter = createSpeechArbiter({ now: () => t, setTimer: (fn: () => void, ms: number) => { const h = { fn, at: t + ms }; timers.push(h); return h; }, clearTimer: (h: unknown) => { timers = timers.filter((x) => x !== h); }, log: (e: { event: string }) => log.push(e) });
    const advance = (ms: number) => { const end = t + ms; for (;;) { const due = timers.filter((h) => h.at <= end).sort((a, b) => a.at - b.at)[0]; if (!due) break; timers = timers.filter((h) => h !== due); t = due.at; due.fn(); } t = end; };
    const line = (text: string, ms: number, gap: number) => { arbiter.agentAudio(true); arbiter.agentDelta(text); advance(ms); arbiter.agentAudio(false); advance(gap); };
    return { line, starts: () => log.filter((e) => e.event === 'response_start').length };
  }

  it('20:51 and 20:53 (call-backs): a greeting cut by 0.1-0.4 s pauses mid-sentence is one reply, not three', () => {
    const a = arbiterClock();
    a.line("Hey, it's done. The widget separates concerns and positive developments. It's right there", 5800, 190);
    a.line('in the chat. Do you want', 1000, 130);
    a.line('me to tweak the labels or?', 1000, AUDIO_END_MS + 50);
    expect(a.starts()).toBe(1);
    const b = arbiterClock();
    b.line("Hey, it's done. The widget now has a clear chart. Do you need anything", 8100, 380);
    b.line('else, or want me to tweak the chart styling?', 1400, AUDIO_END_MS + 50);
    expect(b.starts()).toBe(1);
  });

  it('20:51: "Can you plot it" (the widget\'s chart) is Anton\'s by the server\'s tier: handed to ask_anton, never the screen', async () => {
    const c = call([]);
    const turnV2 = vi.fn(async () => ({ route: 'goal', tier: 'agent', group: { decision: 'new' } }));
    const tasks = createComputerTasks({ nav: c.nav, decide: c.decide, openApp: vi.fn(), tell: vi.fn(() => true), endCall: vi.fn(), desktopRuntime: () => true, plan: c.plan, consult: c.consult, turnV2, thinkV2: vi.fn() });
    expect(words(await tasks.operate({ goal: 'Can you plot it' }))).toBe(AGENT_TIER_LINE);
    expect(c.plan).not.toHaveBeenCalled();
    expect(c.nav).not.toHaveBeenCalledWith('run_actions', expect.anything());
  });
});


/*
 * The owner's smoke test of the merged builds, 22:01-22:07 (words as said, names made up): a compound request, Anton's
 * desktop requests, and "open the widget again".
 */
describe("the owner's calls, 2026-12-21 evening", () => {
  const SAID = "Hey, can you go to Slack and then there is a channel about daily stats, and tell me everything about the last summary that I got for the week and build me a widget with a chart of the things that changed that I should be worried and the things that I actually did well on";
  const READ = 'For Dec 14-20, web activity rose 28% and usage per user rose 22%; payments rose 25%. Concerns: the reported amount fell 34%, paid units fell 23%.';

  it('22:01: the compound request reads the channel first (srv-0), then Anton builds the widget from what was read (srv-1); Anton never goes to the screen', async () => {
    const operate = vi.fn()
      .mockResolvedValueOnce({ content: '', route: 'rule', tool_calls: [{ id: 'srv-0', name: 'operate_computer', arguments: { goal: 'go to the channel about daily stats in Slack and read the last weekly summary', app: 'Slack' } }] })
      .mockResolvedValueOnce({ content: '', route: 'rule', tool_calls: [{ id: 'srv-1', name: 'ask_anton', arguments: { task_id: 'new', separate: true, request: `build me a widget with a chart of what changed\n\nData read from the screen (use it as the input; don't open the app or go to the screen for it):\n${READ}` } }] })
      .mockResolvedValueOnce({ content: '', route: 'llm', tool_calls: [] });
    const operateComputer = vi.fn(async () => READ);
    const askAnton = vi.fn(async () => 'Sent to Anton in a new task.');
    await runOperator({ request: SAID, history: [], snapshot: () => 'Home', actions: { operate_computer: operateComputer, ask_anton: askAnton }, operate });
    expect(operateComputer).toHaveBeenCalledTimes(1);
    expect(operate.mock.calls[1][0].at(-1)).toEqual({ role: 'tool', tool_call_id: 'srv-0', content: READ });
    expect((askAnton.mock.calls[0] as unknown as [{ request: string }])[0].request).toContain(READ);
  });

  it("22:02: Anton's desktop requests run with the call hung up (the same guards), and answer Anton with what was read", async () => {
    // Main as it is by default: Anton's own work (`anton`) takes the screen without asking ("Ask before Anton uses
    // the screen" off); anything else asks unless the person allowed it.
    const nav = vi.fn(async (op: string, body: { consented?: boolean; anton?: boolean; actions?: { id: string; kind: string }[] }) => {
      if (op === 'plan_given') return { given: { stage: { app: 'Slack' } } };
      if (op === 'run_actions') return body.consented || body.anton ? { results: (body.actions ?? []).map((a) => ({ id: a.id, status: 'done', ...(a.kind === 'read.window' ? { read: READ } : {}) })) } : { results: [], ask: 'That needs your screen for a moment. Shall I take it now?' };
      return { ok: true };
    });
    const plan = vi.fn(async (body: { given: { attempts?: unknown[] } }) => (body.given.attempts?.length ? { actions: [], said: READ } : { actions: [{ id: 'a1', kind: 'app.front', args: { name: 'Slack' } }, { id: 'a2', kind: 'read.window' }] }));
    // No call: tell reaches no one.
    const tasks = createComputerTasks({ nav, decide: vi.fn(), openApp: vi.fn(), tell: vi.fn(() => false), endCall: vi.fn(), desktopRuntime: () => true, plan });
    const out = await tasks.antonDo({ id: 'd-1', request: 'open the acme_daily_stats channel in Slack and read the weekly summary' });
    expect(out).toMatchObject({ ok: true, result: { result: expect.stringContaining(READ), lane: 'background' } });
  });

  it('22:07: "Can you open the widget again" shows the last widget again, here, never look_at_screen then show_cowork', () => {
    expect(widgetReopen('Can you open the widget again')).toEqual({ name: '' });
    const { canvas, made } = fakeCanvas();
    canvas.show({ card_id: 'c1', goal_id: 'g1', kind: 'chart', title: 'Weekly numbers', width: 480, height: 320, t: 1, artifact: { path: '/w/weekly.html' } });
    made[0].close();
    expect(canvas.reshow('')).not.toBeNull();
    expect(made[1]).toMatchObject({ shownInactive: true, shownActive: false, loaded: expect.objectContaining({ title: 'Weekly numbers' }) });
  });
});
