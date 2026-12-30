import { describe, expect, it, vi } from 'vitest';
import { DICTATION_PAUSE_MS, createComputerTasks } from './computerTasks';
import { NOT_SCREEN_ASK, runOperator } from './operator';
import { ASK_AGAIN, HELD_STEP_MS, LOOP_STALL_MS, REPLYING, TYPED_UNSURE, sendReplyWords, withoutSent, confirmReply, createStepLoop, lateReport, PRE_APPROVED_LINE, SEND_ASK, SENT_EARLY, sendCallFor, sendsToo, sentLine, evidenceMoved, HISTORY_READ_CHARS, readsFitted, optionSaid, SERVER_UPDATE_LINE } from './stepLoop';

/** A clock the loop's waits move (the watch after a send polls it): no real time passes in a test. */
function fakeClock(start = 1_000_000) {
  let t = start;
  return { now: () => t, sleep: async (ms) => { t += ms; } };
}

describe('the step loop over the world map (computer-api.1)', () => {
  // main scripted: a made-up map, and api_call answering as main's computer-api.1 does (a guarded Return asks first).
  function apiMain() {
    const calls = [];
    const map = { version: 'computer-map.1', today: '2026-12-23', apps: [], displays: [], focus: { app: 'A1', window: 'W1' }, window: null, digest: 'd' };
    const nav = vi.fn(async (op, args) => {
      if (op === 'map') return { map };
      if (op === 'api_call') {
        calls.push({ ...args.call, confirmed: args.confirmed });
        if (args.call.tool === 'key' && !args.confirmed) return { ask: 'Send "running late"?' };
        const changes = args.call.tool === 'key' ? { value: { ref: 'E4', from: 'running late', to: '' } } : args.call.tool === 'scroll' ? { scroll: { area: 'S1', first: 'a', last: 'b' } } : { title: 'launch-q1' };
        return { ok: true, verified: true, changed: true, changes, line: `${args.call.tool} done.`, digest: 'e' };
      }
      return { ok: true };
    });
    return { nav, calls, map };
  }

  it('sends the map, runs each tool call through api_call, and keeps {call, by, result} history', async () => {
    const { nav, calls, map } = apiMain();
    const bodies = [];
    const replies = [
      { call: { tool: 'section.open', args: { section: 'E1' } }, by: 'decisions' },
      { call: { tool: 'done', args: { evidence: 'title', say: 'launch-q1 is open.' } }, by: 'decisions' },
    ];
    const next = vi.fn(async (body) => { bodies.push(structuredClone(body)); return replies.shift(); });
    const loop = createStepLoop({ nav, next });
    expect(await loop.run('open launch q1')).toBe('launch-q1 is open.');
    expect(bodies[0]).toMatchObject({ goal: 'open launch q1', map, history: [] });
    expect(bodies[0].state).toBeUndefined();
    expect(calls).toEqual([{ tool: 'section.open', args: { section: 'E1' }, confirmed: false }]);
    expect(bodies[1].history).toEqual([{ call: { tool: 'section.open', args: { section: 'E1' } }, by: 'decisions', result: { ok: true, verified: true, changed: true, changes: { title: 'launch-q1' }, line: 'section.open done.' } }]);
    expect(nav.mock.calls.some(([op]) => op === 'plan_given' || op === 'run_actions')).toBe(false);
  });

  it("main's question for a guarded call parks the run; the yes runs the server's confirmed call, confirmed", async () => {
    const { nav, calls } = apiMain();
    const ret = { tool: 'key', args: { keys: 'return' } };
    const replies = [{ call: ret, by: 'decisions' }, { call: ret, by: 'confirmed' }, { call: { tool: 'done', args: { evidence: 'value:E4', say: 'Sent.' } }, by: 'decisions' }];
    const bodies = [];
    const next = vi.fn(async (body) => { bodies.push(structuredClone(body)); return replies.shift(); });
    const loop = createStepLoop({ nav, next, ...fakeClock() });
    expect(await loop.run('send it')).toBe('Send "running late"?');
    expect(loop.parked()).toBe(true);
    expect(await loop.answer('yes')).toBe('Sent.');
    expect(bodies[1].history.at(-1)).toMatchObject({ call: { tool: 'ask', args: { question: 'Send "running late"?', confirm: ret } }, result: { answer: 'yes' } });
    expect(calls.map((c) => c.confirmed)).toEqual([false, true]);
  });

  it('a no leaves it; a "confirmed" call nobody said yes to is not run confirmed', async () => {
    const { nav, calls } = apiMain();
    const ret = { tool: 'key', args: { keys: 'return' } };
    const loop = createStepLoop({ nav, next: vi.fn(async () => ({ call: ret, by: 'decisions' })) });
    await loop.run('send it');
    expect(await loop.answer('no')).toBe('OK, I left it.');
    const sneaky = createStepLoop({ nav, next: vi.fn().mockResolvedValueOnce({ call: ret, by: 'confirmed' }).mockResolvedValue({ call: { tool: 'fail', args: { why: 'x' } } }) });
    await sneaky.run('send it');
    expect(calls.every((c) => c.confirmed === false)).toBe(true);
  });

  it("the server's own ask parks the run, and the answer goes back in the history", async () => {
    const { nav } = apiMain();
    const bodies = [];
    const replies = [{ call: { tool: 'ask', args: { question: 'Which Dana, Dana Example or Dana Sample?' } }, by: 'decisions' }, { call: { tool: 'fail', args: { why: "There's no Dana Sample here." } } }];
    const loop = createStepLoop({ nav, next: vi.fn(async (b) => { bodies.push(structuredClone(b)); return replies.shift(); }) });
    expect(await loop.run('message dana')).toBe('Which Dana, Dana Example or Dana Sample?');
    expect(await loop.answer('Dana Sample')).toBe("There's no Dana Sample here.");
    expect(bodies[1].history[0]).toMatchObject({ call: { tool: 'ask' }, result: { answer: 'Dana Sample', yes: false } });
  });

  it('always asks the server for the simple decider, every round (no switch picks another)', async () => {
    const r = [{ call: { tool: 'ask', args: { question: 'Which one?' } }, by: 'decisions' }, { call: { tool: 'fail', args: { why: 'none' } } }];
    const { nav } = apiMain();
    const bodies = [];
    const loop = createStepLoop({ nav, next: vi.fn(async (b) => { bodies.push(structuredClone(b)); return r.shift(); }) });
    await loop.run('open it');
    await loop.answer('the first');
    // Every round, the asked call's answer included; never the legacy state body.
    expect(bodies.map((b) => b.decider)).toEqual(['simple', 'simple']);
    expect(bodies.every((b) => b.map && !Object.hasOwn(b, 'state'))).toBe(true);
  });

  it('a server without POST /voice/next (404) is said plainly as needing an update: nothing runs, never silence', async () => {
    const { nav, calls } = apiMain();
    const loop = createStepLoop({ nav, next: vi.fn(async () => ({ unavailable: true, missing: true })) });
    expect(await loop.run('open launch q1')).toBe(SERVER_UPDATE_LINE);
    expect(calls).toEqual([]);
    expect(loop.running()).toBe(false);
    // Any other failure stays the plain "couldn't get the next step".
    const other = createStepLoop({ nav, next: vi.fn(async () => ({ unavailable: true })) });
    expect(await other.run('open launch q1')).toMatch(/^I couldn't get the next step/);
  });

  it('in the call, operate_computer runs the goal as a loop; words said mid-run join it, no second run', async () => {
    const { nav } = apiMain();
    let release;
    const gate = new Promise((res) => { release = res; });
    const next = vi.fn(async ({ history, corrections }) => {
      if (!history.length) { await gate; return { call: { tool: 'scroll', args: { area: 'S1', direction: 'down' } } }; }
      return { call: { tool: 'done', args: { evidence: 'scroll:S1', say: corrections.length ? `Done, with "${corrections[0]}".` : 'Done.' } } };
    });
    const tasks = createComputerTasks({ nav, openApp: vi.fn(), tell: vi.fn(() => true), stepLoop: createStepLoop({ nav, next }) });
    const first = tasks.operateNow({ goal: 'scroll the channel list', app: 'Chat Example' });
    await vi.waitFor(() => expect(next).toHaveBeenCalledTimes(1));
    // The correction is said as taken once the run steps again (the owner's 04:54 call: never nothing for a request).
    const joined = tasks.operateNow({ goal: 'only in Northwind', app: '' });
    release();
    expect(await joined).toBe('Going on with that, with what you said.');
    expect(await first).toBe('Done, with "only in Northwind".');
    expect(new Set(next.mock.calls.map((c) => c[0].run_id)).size).toBe(1);
  });

  it("sends the map's window as the person sees it (main's capture), with its ref; nothing without Screen Recording", async () => {
    for (const [shot, want] of [[{ image: 'QUJD', width: 1024, height: 640 }, { jpeg_b64: 'QUJD', w: 1024, h: 640, window_ref: 'W1' }], [{ error: 'Screen Recording is off.' }, undefined]]) {
      const { nav: base, map } = apiMain();
      map.window = { ref: 'W1', title: 'w', structure: [], menus: [], elements: [], truncated: false };
      map.apps = [{ ref: 'A1', name: 'Chat Example', running: true, front: true, hidden: false, windows: [] }];
      const asked = [];
      const nav = vi.fn(async (op, args) => { if (op === 'window_shot') { asked.push(args); return shot; } return base(op, args); });
      const bodies = [];
      const loop = createStepLoop({ nav, next: vi.fn(async (b) => { bodies.push(structuredClone(b)); return { call: { tool: 'fail', args: { why: 'x' } } }; }) });
      await loop.run('open it');
      expect(bodies[0].screen).toEqual(want);
      expect(asked).toEqual([{ app: 'Chat Example' }]);
    }
  });

  it("the owner's simple-mode call: a run that ended short goes on with a \"yeah\" (same run, same steps, a fresh allowance); a no ends it", async () => {
    const { nav } = apiMain();
    const bodies = [];
    const replies = [{ call: { tool: 'scroll', args: { area: 'S1', direction: 'up' } } }, { call: { tool: 'fail', args: { why: "I can't find it yet." } } }, { call: { tool: 'done', args: { evidence: 'scroll:S1', say: 'There it is.' } } }];
    const loop = createStepLoop({ nav, next: vi.fn(async (b) => { bodies.push(structuredClone(b)); return replies.shift(); }) });
    expect(await loop.run('find the budget message')).toBe("I can't find it yet.");
    expect(loop.resumable()).toBe(true);
    expect(await loop.resume('Yeah')).toBe('There it is.');
    expect(new Set(bodies.map((b) => b.run_id)).size).toBe(1);
    expect(bodies[2]).toMatchObject({ corrections: ['Yeah'] });
    expect(bodies[2].history).toHaveLength(1);
    expect(loop.resumable()).toBe(false);
    const ret = { tool: 'key', args: { keys: 'return' } };
    const guarded = createStepLoop({ nav, next: vi.fn(async () => ({ call: ret, by: 'decisions' })) });
    await guarded.run('send it');
    expect(await guarded.answer('no')).toBe('OK, I left it.');
    expect(guarded.resumable()).toBe(false);
  });

  it('reads a reply to a confirm: a yes, words asking for the held step even after a no, a bare no, or a no with an instruction', () => {
    for (const w of ['yes', 'Okay. Send it', 'Okay. Send it Press enter', 'go ahead', 'hit return', 'Yes please', 'Yeah, do it now']) expect(confirmReply(w), w).toBe('yes');
    // A request in the reply is no yes (the review of #2127): "can you", "could you", "you can" and "just" start one.
    for (const w of ['Okay, can you check it', 'Okay, can you', 'Yes, could you', 'ok you can', 'Yeah just', 'just hit return']) expect(confirmReply(w), w).toBe('correction');
    // The review of #2127: a filler yes with a question, a name or more words is a correction (asked again), never a yes.
    for (const w of ['Okay, what did you type?', 'Yeah, send it to Dana not Kenzie', 'Yes, who is it going to', 'No, you just wrote a message there. Can you just press enter', 'thanks', 'ok send it?']) expect(confirmReply(w), w).toBe('correction');
    for (const w of ['no', 'No.', 'nope, leave it', 'no thanks', 'stop', "No, don't send it", 'cancel']) expect(confirmReply(w), w).toBe('no');
    for (const w of ['No, type it in the other window', 'wait, change the last word to tomorrow']) expect(confirmReply(w), w).toBe('correction');
    expect(confirmReply("don't press enter yet")).toBe('no');
  });

  it("smoke test 3 replay, a fixture terminal: the guard's yes, a yes after a no, a no with an instruction, a bare no", async () => {
    // main scripted as a terminal: what this run typed is its line; Return asks until confirmed (main's guard).
    const ret = { tool: 'key', args: { keys: 'return' } };
    const terminal = () => {
      const t = { line: '', sent: [], calls: [] };
      const map = { version: 'computer-map.1', today: '2026-12-23', apps: [], displays: [], focus: { app: 'A1', window: 'W1' }, window: null, digest: 'd' };
      const nav = vi.fn(async (op, args) => {
        if (op === 'map') return { map };
        if (op === 'fast_step') return { handled: true, error: 'The window changed before I could act.' };
        if (op === 'api_call') {
          t.calls.push({ tool: args.call.tool, confirmed: args.confirmed });
          if (args.call.tool === 'type') { t.line = args.call.args.text; return { ok: true, verified: true, changed: true, changes: { value: { ref: 'E1', from: '', to: t.line } }, line: 'Typed.', digest: 'e' }; }
          if (args.call.tool === 'key' && !args.confirmed) return { ask: `Send "${t.line}" to the terminal? Say yes to go ahead.` };
          if (args.call.tool === 'key') { t.sent.push(t.line); const was = t.line; t.line = ''; return { ok: true, verified: true, changed: true, changes: { value: { ref: 'E1', from: was, to: '' } }, line: 'Pressed return.', digest: 'f' }; }
        }
        return { ok: true };
      });
      return { t, nav };
    };
    // The server's side: type, then Return (its guard asks); a yes comes back as the confirmed Return; then done.
    const server = () => vi.fn(async (body) => {
      const last = body.history.at(-1);
      if (!body.history.length) return { call: { tool: 'type', args: { element: 'E1', text: 'Is there a ticket for this?' } }, by: 'planning' };
      if (last.call.tool === 'type') return { call: ret, by: 'planning' };
      if (last.call.tool === 'ask' && last.result.yes) return { call: ret, by: 'confirmed' };
      if (last.call.tool === 'ask') return { call: { tool: 'fail', args: { why: 'Waiting on what to type instead.' } }, by: 'planning' };
      return { call: { tool: 'done', args: { evidence: 'value:E1', say: 'Sent it.' } }, by: 'planning' };
    });
    // More than a bare yes ("No, you just wrote a message there. Can you just press enter") is a correction since the
    // review of #2127: nothing sent on it, the run goes on with it and asks again.
    for (const [reply, sent] of [['Okay. Send it Press enter', 1], ['No, you just wrote a message there. Can you just press enter', 0], ['No, type it in the other window', 0], ['No.', 0]]) {
      const { t, nav } = terminal();
      const next = server();
      const loop = createStepLoop({ nav, next, ...fakeClock() });
      const tasks = createComputerTasks({ nav, openApp: vi.fn(), tell: vi.fn(() => true), stepLoop: loop, desktopRuntime: () => true });
      expect(await tasks.operateNow({ goal: 'ask the chat if there is a ticket for this', app: 'Terminal' })).toBe('Send "Is there a ticket for this?" to the terminal? Say yes to go ahead.');
      // The words heard while the question waits run nothing of their own (no fast step: it failed as stale and
      // its failure answered the yes).
      await tasks.heard('Press enter');
      expect(nav.mock.calls.some(([op]) => op === 'fast_step')).toBe(false);
      const line = await tasks.operateNow({ goal: reply, app: 'Terminal' });
      expect(t.sent.length, reply).toBe(sent);
      if (sent) {
        expect(line).toBe('Sent it.');
        expect(t.calls.filter((c) => c.tool === 'key').map((c) => c.confirmed)).toEqual([false, true]);
      } else expect(t.calls.filter((c) => c.tool === 'key' && c.confirmed)).toEqual([]);
      if (reply === 'No.') expect(line).toBe('OK, I left it.');
      if (reply.startsWith('No, type') || reply.startsWith('No, you')) expect(next.mock.calls.at(-1)[0].corrections).toEqual([reply]);
    }
  });

  describe('smoke test 4 replay, a fixture terminal running a CLI chat', () => {
    // main scripted as Terminal with a CLI chat (made up): what the run types is its line; Return asks until
    // confirmed; after it, the chat's reply streams in over a few seconds of the loop's clock.
    const QUESTION = 'What should we test next?';
    const GOAL = 'go to terminal and ask Claude what should we test next';
    function terminal(clock) {
      const t = { line: '', sentAt: null, sent: [], returns: [], held: null, out: ['dana@example-mac ~ % chat-cli', '> '] };
      const output = () => {
        if (t.sentAt === null) return t.out;
        const since = clock.now() - t.sentAt;
        return [...t.out, `> ${t.sent.at(-1)}`, ...(since >= 1000 ? ['⠋ thinking'] : []), ...(since >= 3000 ? ['Four experiments: A, B, C, D.'] : []), ...(since >= 4000 ? ['Want me to start the first?'] : [])];
      };
      const map = () => ({ version: 'computer-map.1', today: '2026-12-23', displays: [], focus: { app: 'A1', window: 'W1' },
        apps: [{ ref: 'A1', name: 'Terminal', front: true, windows: [] }],
        window: { ref: 'W1', title: 'demo — chat-cli — 80×24', structure: [{ ref: 'S1', kind: 'scroll_area', frame: [0, 50, 900, 575] }], elements: [{ ref: 'E1', role: 'textarea', label: 'shell', value: t.line, focused: true }] },
        digest: `d${output().length}-${t.line.length}` });
      const nav = vi.fn(async (op, args) => {
        if (op === 'map') return { map: map() };
        if (op === 'fast_step') return { handled: true, error: 'The window changed before I could act.' };
        if (op !== 'api_call') return { ok: true };
        const { tool, args: a } = args.call;
        if (tool === 'type') { if (t.held) await t.held; t.line = a.text; return { ok: true, verified: true, changed: true, changes: { value: { ref: 'E1', from: '', to: t.line } }, line: 'Typed.', digest: 'e' }; }
        if (tool === 'key' && !args.confirmed) return { ask: `Send "${t.line}" to the terminal? Say yes to go ahead.` };
        if (tool === 'key') { t.returns.push(args.confirmed); t.sent.push(t.line); t.sentAt = clock.now(); t.line = ''; return { ok: true, verified: true, changed: true, changes: { value: { ref: 'E1', from: t.sent.at(-1), to: '' } }, line: 'Pressed return.', digest: 'f' }; }
        if (tool === 'read') return { ok: true, verified: true, changed: false, items: output().map((text) => ({ text })), dividers: [], reached: 'here', line: 'Read.' };
        return { ok: false, line: 'no' };
      });
      return { t, nav };
    }
    // The server: type the question, then Return (its guard asks); a yes comes back confirmed; after the watched
    // send, one short sentence from what appeared (its planning model, grounded in after.items).
    const server = () => vi.fn(async (body) => {
      const last = body.history.at(-1);
      if (!body.history.length) return { call: { tool: 'type', args: { element: 'E1', text: QUESTION } }, by: 'planning' };
      if (last.result?.after) return { call: { tool: 'answer', args: { text: last.result.after.items.some((i) => /Four experiments/.test(i.text)) ? 'Sent. Claude replied with four experiments.' : 'Sent.' } }, by: 'planning' };
      if (last.call.tool === 'ask' && last.result.yes) return { call: { tool: 'key', args: { keys: 'return' } }, by: 'confirmed' };
      return { call: { tool: 'key', args: { keys: 'return' } }, by: 'planning' };
    });
    function call(clock) {
      const { t, nav } = terminal(clock);
      const next = server();
      const told = vi.fn();
      const loop = createStepLoop({ nav, next, say: told, ...clock });
      const tasks = createComputerTasks({ nav, openApp: vi.fn(), tell: vi.fn(() => true), stepLoop: loop, desktopRuntime: () => true });
      const actions = { operate_computer: vi.fn((args) => tasks.operateNow({ goal: args.goal, app: 'Terminal' })), ask_anton: vi.fn(async () => 'Sent to Anton in "Example task".') };
      // The model would hand a bare "Send it" to Anton's old task (what it did in the call).
      const operate = vi.fn(async (messages) => {
        const lastMsg = messages.at(-1);
        if (lastMsg.role === 'tool') return { content: '', tool_calls: [] };
        const words = String(lastMsg.content);
        return { content: '', route: 'llm', tool_calls: [words === GOAL ? { id: 'c1', name: 'operate_computer', arguments: { goal: words, app: 'Terminal' } } : { id: 'c2', name: 'ask_anton', arguments: { request: words, task_id: 't-old' } }] };
      });
      const say = (request) => runOperator({ request, history: [], snapshot: () => 'Home', actions, operate, owns: (w) => tasks.owns(w), antonAsking: () => false });
      return { t, nav, next, loop, tasks, actions, say, told, operate };
    }

    it('"Send it" heard while it types answers the send it asks next: one Return, confirmed, watched, and a short report', async () => {
      const clock = fakeClock();
      const c = call(clock);
      let release;
      c.t.held = new Promise((res) => { release = res; });
      const first = c.say(GOAL);
      await vi.waitFor(() => expect(c.loop.running()).toBe(true));
      await c.tasks.heard('Send it');
      // The run takes it (its own words come when it's done): nothing is said for it here.
      expect(await c.say('Send it')).toBe('');
      release();
      // The reply streams: said as started, then reported once it settles, once (smoke test 6).
      expect(await first).toBe(SENT_EARLY);
      await vi.waitFor(() => expect(c.told).toHaveBeenCalledWith('Claude replied with four experiments.', expect.objectContaining({ background: true })));
      expect(c.told).toHaveBeenCalledTimes(1);
      expect(c.t.returns).toEqual([true]);
      expect(c.actions.ask_anton).not.toHaveBeenCalled();
      // The client's own ask was answered by the yes said before it; the send was watched until the reply stopped.
      const bodies = c.next.mock.calls.map(([b]) => b);
      expect(bodies.at(-1).history.find((h) => h.call.tool === 'ask')).toMatchObject({ by: 'client', call: { args: { question: SEND_ASK } }, result: { yes: true, said_before: true } });
      expect(bodies.at(-1).history.at(-1).result.after).toMatchObject({ settled: true, cleared: true, moved: true });
      expect(bodies.at(-1).history.at(-1).result.after.items.map((i) => i.text)).toContain('Four experiments: A, B, C, D.');
      expect(bodies.every((b) => b.goal === GOAL)).toBe(true);
      // The run stays open: the next words go on with it, goal kept.
      expect(c.loop.continues()).toBe(true);
      // The server's "already reported" (done, evidence "sent"), or the same report again: never said twice.
      c.next.mockImplementationOnce(async () => ({ call: { tool: 'done', args: { evidence: 'sent', say: '' } }, by: 'rules' }));
      expect(await c.loop.resume('and?')).toBe('Nothing new since.');
      expect(c.loop.continues()).toBe(false);
    });

    it('the ask, then "Resender", "sent", "It is not sent", "Yes, press enter": one Return, confirmed; no Anton, no false sent, goal kept', async () => {
      const clock = fakeClock();
      const c = call(clock);
      const lines = [];
      lines.push(await c.say(GOAL));
      // Asked at once after typing, here, with no server round (smoke test 6).
      expect(lines[0]).toBe(SEND_ASK);
      expect(c.next).toHaveBeenCalledTimes(1);
      for (const heard of ['Resender', 'sent']) await c.tasks.heard(heard);
      expect(c.nav.mock.calls.some(([op]) => op === 'fast_step')).toBe(false);
      lines.push(await c.say('It is not sent'));
      expect(lines[1]).toBe(`Send "${QUESTION}" to the terminal? Say yes to go ahead.`);
      expect(c.t.returns).toEqual([]);
      // More than a bare yes (the review of #2127): the run's, never Anton's; nothing sent on it, asked again.
      lines.push(await c.say('Yes, you need to press enter, you need to type that and press enter at the end, the enter key'));
      expect(lines[2]).toBe(`Send "${QUESTION}" to the terminal? Say yes to go ahead.`);
      expect(c.t.returns).toEqual([]);
      lines.push(await c.say('Yes'));
      expect(lines[3]).toBe(SENT_EARLY);
      await vi.waitFor(() => expect(c.told).toHaveBeenCalledWith('Claude replied with four experiments.', expect.objectContaining({ background: true })));
      expect(c.t.returns).toEqual([true]);
      expect(c.actions.ask_anton).not.toHaveBeenCalled();
      // Nothing said "sent" before the Return ran, and nothing about sharing or email.
      expect(lines.slice(0, 2).some((l) => /^sent\b|\bsent\b(?!.*\?)/i.test(l))).toBe(false);
      expect(lines.some((l) => /email|share/i.test(l))).toBe(false);
      expect(c.next.mock.calls.every(([b]) => b.goal === GOAL)).toBe(true);
      expect(c.next.mock.calls.at(-1)[0].corrections).toEqual(['It is not sent', 'Yes, you need to press enter, you need to type that and press enter at the end, the enter key']);
    });

    it('smoke test 6 replay: "… and send that" types and sends with no question; a new "type …" mid-watch is a new run that types it', async () => {
      const clock = fakeClock();
      const { t, nav: inner } = terminal(clock);
      // Mid-watch: the window reads after the send wait until the new words came.
      let open;
      const gate = new Promise((res) => { open = res; });
      let after = 0;
      let holding = true;
      const nav = vi.fn(async (op, args) => {
        if (op === 'map' && holding && t.sentAt !== null) { after += 1; if (after > 3) await gate; }
        return inner(op, args);
      });
      const next = vi.fn(async (body) => {
        const last = body.history.at(-1);
        if (!body.history.length) return { call: { tool: 'type', args: { element: 'E1', text: /i like that/i.test(body.goal) ? 'I like that' : QUESTION } }, by: 'planning' };
        if (last.result?.after) return { call: { tool: 'answer', args: { text: 'Sent. Claude replied with four experiments.' } }, by: 'planning' };
        return { call: { tool: 'fail', args: { why: 'unexpected' } }, by: 'planning' };
      });
      const told = vi.fn();
      const loop = createStepLoop({ nav, next, say: told, ...clock });
      const tasks = createComputerTasks({ nav, openApp: vi.fn(), tell: vi.fn(() => true), stepLoop: loop, desktopRuntime: () => true });
      const operate_computer = vi.fn((args) => tasks.operateNow({ goal: args.goal, app: args.app || '' }));
      const operate = vi.fn(async (messages) => (messages.at(-1).role === 'tool' ? { content: '', tool_calls: [] } : { content: '', route: 'llm', tool_calls: [{ id: 'c1', name: 'operate_computer', arguments: { goal: String(messages.at(-1).content), app: 'Terminal' } }] }));
      const say = (request) => runOperator({ request, history: [], snapshot: () => 'Home', actions: { operate_computer }, operate, owns: (w) => tasks.owns(w) });
      const SEND_TOO = `go to terminal and type ${QUESTION} and send that`;
      expect(sendsToo(SEND_TOO)).toBe(true);
      expect(sendsToo("type it but don't send it")).toBe(false);
      // Typed, then Return at once: no question, one server round only (the type).
      expect(await say(SEND_TOO)).toBe(SENT_EARLY);
      expect(t.returns).toEqual([true]);
      expect(next).toHaveBeenCalledTimes(1);
      // The watch holds nothing: the next words aren't the old run's, and a new "type …" starts its own run.
      expect(loop.running()).toBe(false);
      const NEW = 'All right. Type, I like that. Do it';
      expect(tasks.owns(NEW)).toBe(false);
      holding = false;
      expect(await say(NEW)).toBe(SEND_ASK);
      expect(t.line).toBe('I like that');
      const runs = new Set(next.mock.calls.map(([b]) => b.run_id));
      expect(runs.size).toBe(2);
      expect(next.mock.calls.at(-1)[0].goal).toBe(NEW);
      // The old run let go when the new one started: its report is never said, now or later.
      open();
      await new Promise((res) => { setTimeout(res, 20); });
      expect(told).not.toHaveBeenCalled();
      // The yes sends the new text; a correction still belongs to the run ("No, type it again" is no new run).
      expect(tasks.startsNew('No, type it again', 'Terminal')).toBe(false);
      expect(await say('Yes')).toBe(SENT_EARLY);
      expect(t.sent).toEqual([QUESTION, 'I like that']);
    });

    it('smoke test 7: a yes that holds the send off or asks for a change never sends; the run takes it as a correction and asks again', async () => {
      const OWNER = 'Yes, before you send it, can you actually type as well as run... actually, delete what you have there, delete what you have there';
      const holds = [OWNER, 'Yes, wait', 'Yes but change it to tomorrow', 'Yeah, first add a period', 'Okay, hold on', 'Yes, actually no', 'Sure, delete that and type hello instead',
        'Yes, before you send it, fix the typo', "Go ahead, but don't send it yet", 'Send it after I check it', 'Yes, also add the date', 'Yes, scratch that'];
      for (const reply of holds) expect(confirmReply(reply), reply).not.toBe('yes');
      for (const reply of ['Yes', 'Yes, send it', 'Go ahead', 'Do it']) expect(confirmReply(reply), reply).toBe('yes');
      // More than a bare yes: the run goes on with it and asks again.
      expect(confirmReply('Yes, you need to press enter, you need to type that and press enter at the end, the enter key')).toBe('correction');
      expect(confirmReply("No, don't send it")).toBe('no');
      expect(confirmReply("Don't send it, delete it first")).toBe('correction');
      expect(sendsToo('type hello and send that')).toBe(true);
      for (const goal of ['type hello and send it, but wait for me', 'type hello, first check it, then send it', 'type hello and send it after I read it']) expect(sendsToo(goal), goal).toBe(false);
      // The call: typed, asked at once; the owner's reply never presses Return, goes to the run as a correction, and
      // the run asks again before any send.
      const clock = fakeClock();
      const c = call(clock);
      expect(await c.say(GOAL)).toBe(SEND_ASK);
      const before = c.next.mock.calls.length;
      const line = await c.say(OWNER);
      expect(c.t.returns).toEqual([]);
      expect(c.next.mock.calls.length).toBeGreaterThan(before);
      expect(c.next.mock.calls[before][0].corrections).toEqual([OWNER]);
      expect(c.next.mock.calls[before][0].history.find((h) => h.call.tool === 'ask').result.yes).toBe(false);
      expect(line).toMatch(/\?/);
      // A held yes said while it types is no pre-approval either.
      const typing = createStepLoop({ nav: c.nav, next: vi.fn(() => new Promise(() => {})), ...fakeClock() });
      void typing.run('type hello in the terminal');
      await vi.waitFor(() => expect(typing.running()).toBe(true));
      const tasks = createComputerTasks({ nav: c.nav, openApp: vi.fn(), tell: vi.fn(() => true), stepLoop: typing });
      const preApprove = vi.spyOn(typing, 'preApprove');
      // (The run never steps here: the words wait for its step, so they're not awaited.)
      void tasks.operateNow({ goal: 'Yes, wait', app: 'Terminal' });
      expect(preApprove).not.toHaveBeenCalled();
    });

    it('smoke test 8: "Thank you" after "Sent. It\'s replying" never touches the run, and the report adds only what it adds, once', async () => {
      // The call: pre-approved send, said as replying, then "Thank you" while it watches.
      const clock = fakeClock();
      const c = call(clock);
      const SEND_TOO = `${GOAL} and send it`;
      c.operate.mockImplementation(async (messages) => (messages.at(-1).role === 'tool' ? { content: '', tool_calls: [] } : { content: '', route: 'llm', tool_calls: [{ id: 'c1', name: 'operate_computer', arguments: { goal: String(messages.at(-1).content), app: 'Terminal' } }] }));
      expect(await c.say(SEND_TOO)).toBe(SENT_EARLY);
      for (const thanks of ['Thank you', 'Thanks!', 'Great', 'Cool', 'OK']) {
        expect(c.tasks.owns(thanks), thanks).toBe(false);
        expect(await c.tasks.operateNow({ goal: thanks, app: 'Terminal' })).toBe('Nothing is waiting on that. Answer in a few words.');
      }
      // The report, once settled: the reply's summary without "Sent" again.
      await vi.waitFor(() => expect(c.told).toHaveBeenCalledTimes(1));
      expect(c.told).toHaveBeenCalledWith('Claude replied with four experiments.', expect.objectContaining({ background: true }));
      expect(c.t.returns).toEqual([true]);
    });

    // The owner's 05:49 call (2026-12-24; the words made up): the fixes for its smoke test.
    describe("the owner's 05:49 call", () => {
      it('"Say it" (speech-to-text for "send it") answers an open send question as a yes; elsewhere it is no yes', async () => {
        expect(sendReplyWords('Say it')).toBe('send it');
        expect(sendReplyWords('Okay, say it')).toBe('Okay, send it');
        expect(sendReplyWords('Say it again')).toBe('send it again');
        expect(confirmReply('Say it')).not.toBe('yes');
        const clock = fakeClock();
        const c = call(clock);
        expect(await c.tasks.operateNow({ goal: GOAL, app: 'Terminal' })).toBe(SEND_ASK);
        expect(c.tasks.owns('Say it')).toBe(true);
        expect(await c.tasks.operateNow({ goal: 'Say it', app: 'Terminal' })).toBe(SENT_EARLY);
        expect(c.t.returns).toEqual([true]);
      });

      it('after the grace line, "Sent" is never said again: "It\'s replying…", or the report without it', () => {
        expect(withoutSent('Sent.')).toBe('');
        expect(withoutSent("Sent, but I don't see a change yet.")).toBe("I don't see a change yet.");
        expect(withoutSent('Sent. Claude agreed.')).toBe('Claude agreed.');
        expect(withoutSent('Claude agreed.')).toBe('Claude agreed.');
        expect(REPLYING).not.toMatch(/^sent/i);
      });

      it('a report is spoken whole, and a step cap is never a report', () => {
        const long = `Sent. The chat says the north garden needs three more trays of seedlings, two bags of compost and a watering plan before the frost arrives next week.`;
        expect(lateReport(long)).toBe(long.replace(/^Sent\. /, ''));
        expect(lateReport(long, { late: true })).not.toMatch(/…$/);
        expect(lateReport('I stopped after 4 steps.')).toBe('');
        expect(lateReport('Sent. I stopped after 4 steps. The window still shows it.')).toBe('');
      });

      it('a new request while the run only watches its send is a run of its own; the watch ends quietly, its report never said', async () => {
        const clock = fakeClock();
        const c = call(clock);
        c.operate.mockImplementation(async (messages) => (messages.at(-1).role === 'tool' ? { content: '', tool_calls: [] } : { content: '', route: 'llm', tool_calls: [{ id: 'c1', name: 'operate_computer', arguments: { goal: String(messages.at(-1).content), app: 'Terminal' } }] }));
        expect(await c.say(`${GOAL} and send it`)).toBe(SENT_EARLY);
        expect(c.loop.watching()).toBe(true);
        const NEW = 'Can you type the following as well? Bring the blue folder.';
        expect(c.tasks.owns(NEW)).toBe(false);
        expect(c.tasks.owns("It's not sent")).toBe(true);
        c.tasks.noteRequest(NEW);
        expect(c.loop.watching()).toBe(false);
        expect(await c.say(NEW)).toBe(SEND_ASK);
        expect(new Set(c.next.mock.calls.map(([b]) => b.run_id)).size).toBe(2);
        await new Promise((res) => { setTimeout(res, 30); });
        expect(c.told).not.toHaveBeenCalled();
      });

      it('"Can you also type here in Terminal, \'…\'" starts a run of its own (smoke 5/6, again)', async () => {
        const clock = fakeClock();
        const c = call(clock);
        expect(await c.tasks.operateNow({ goal: `${GOAL} and send it`, app: 'Terminal' })).toBe(SENT_EARLY);
        for (const said of ['Can you also type here in Terminal, "The kettle is on"', 'Could you please type "hello there"', 'Can you type the following as well? Bring the blue folder.']) {
          expect(c.tasks.startsNew(said, 'Terminal'), said).toBe(true);
        }
        for (const said of ['Can you type it again', 'Yes', 'Did it send?']) expect(c.tasks.startsNew(said, 'Terminal'), said).toBe(false);
      });

      it('a reply that never settles ends the watch quietly: no "still running", no step cap', async () => {
        const clock = fakeClock();
        const { nav: inner } = terminal(clock);
        let n = 0;
        // The window keeps changing: it never settles.
        const nav = vi.fn(async (op, args) => {
          const got = await inner(op, args);
          if (op === 'map' && got?.map) got.map.digest = `moving-${(n += 1)}`;
          return got;
        });
        const next = vi.fn(async (body) => (!body.history.length ? { call: { tool: 'type', args: { element: 'E1', text: QUESTION } }, by: 'planning' } : { call: { tool: 'answer', args: { text: 'Sent. Claude is still running.' } }, by: 'planning' }));
        const told = vi.fn();
        const log = vi.fn();
        const loop = createStepLoop({ nav, next, say: told, log, ...clock });
        expect(await loop.run(`${GOAL} and send it`)).toBe(SENT_EARLY);
        await vi.waitFor(() => expect(log).toHaveBeenCalledWith(expect.objectContaining({ intent: 'step_loop_watch_quiet' })));
        expect(next).toHaveBeenCalledTimes(1);
        expect(told).not.toHaveBeenCalled();
      });

      it('typing comes back at once: the question is asked, the field is checked meanwhile; text it can\'t confirm keeps the send asked, honestly, and a yes sends (the owner\'s 04:52 call)', async () => {
        const clock = fakeClock();
        const { t, nav: inner } = terminal(clock);
        let lands = true;
        const nav = vi.fn(async (op, args) => {
          if (op === 'api_call' && args.call.tool === 'type' && args.quick) { t.line = lands ? args.call.args.text : ''; return { ok: true, verified: false, changed: true, line: 'Typed.', digest: 'e', pending: true }; }
          return inner(op, args);
        });
        const next = vi.fn(async () => ({ call: { tool: 'type', args: { element: 'E1', text: QUESTION } }, by: 'planning' }));
        const told = vi.fn();
        const loop = createStepLoop({ nav, next, say: told, ...clock });
        expect(await loop.run(GOAL)).toBe(SEND_ASK);
        expect(loop.typedAt()).toBeGreaterThan(0);
        expect(loop.typedAt()).toBe(0);
        await new Promise((res) => { setTimeout(res, 10); });
        expect(loop.parked()).toBe(true);
        expect(told).not.toHaveBeenCalled();
        lands = false;
        expect(await loop.run(GOAL)).toBe(SEND_ASK);
        // Never taken back silently: the send stays asked, in words that say what is known, as a question.
        await vi.waitFor(() => expect(told).toHaveBeenCalledWith(TYPED_UNSURE, { asks: true }));
        expect(loop.parked()).toBe(true);
        expect(loop.asksToSend()).toBe(true);
        expect(loop.status()).toEqual({ line: `Not yet. ${TYPED_UNSURE}`, asks: true });
        expect(t.returns).toEqual([]);
        // "Yeah" to it sends, by the same yes path as "Done. Want me to send it?".
        expect(await loop.answer('yeah')).toBe(SENT_EARLY);
        expect(t.returns).toEqual([true]);
      });

      it('"type the following" opens a dictation: the next words until a pause are the text, nothing asked', async () => {
        let at = 0;
        let timers = [];
        const dictationClock = { now: () => at, setTimer: (fn, ms) => { const h = { fn, at: at + ms }; timers.push(h); return h; }, clearTimer: (h) => { timers = timers.filter((x) => x !== h); } };
        const advance = (ms) => { at += ms; for (const h of timers.filter((x) => x.at <= at)) { timers = timers.filter((x) => x !== h); h.fn(); } };
        const clock = fakeClock();
        const { nav } = terminal(clock);
        const next = vi.fn(async () => ({ call: { tool: 'type', args: { element: 'E1', text: 'x' } }, by: 'planning' }));
        const loop = createStepLoop({ nav, next, ...clock });
        const tasks = createComputerTasks({ nav, openApp: vi.fn(), tell: vi.fn(() => true), stepLoop: loop, desktopRuntime: () => true, dictationClock });
        const OPENER = 'Can you please type the following as well';
        expect(tasks.owns(OPENER)).toBe(true);
        const going = tasks.operateNow({ goal: OPENER, app: 'Terminal' });
        await tasks.heard('The tulips open in April.');
        advance(1_000);
        await tasks.heard('Water them weekly.');
        // The voice hands the same words over: taken, nothing said, nothing added.
        expect(tasks.owns('Water them weekly.')).toBe(true);
        expect(await tasks.operateNow({ goal: 'Water them weekly.', app: 'Terminal' })).toEqual({ text: '', narrated: true });
        advance(DICTATION_PAUSE_MS + 10);
        expect(await going).toBe(SEND_ASK);
        expect(next).toHaveBeenCalledTimes(1);
        expect(next.mock.calls[0][0].goal).toBe(`${OPENER} The tulips open in April. Water them weekly.`);
        // Just after: the voice's late hand-over of the dictated words is taken too.
        expect(await tasks.operateNow({ goal: 'The tulips open in April.', app: 'Terminal' })).toEqual({ text: '', narrated: true });
      });

      it('"type what I just said": the request before it goes with it as the text', async () => {
        const clock = fakeClock();
        const { nav } = terminal(clock);
        const next = vi.fn(async () => ({ call: { tool: 'type', args: { element: 'E1', text: 'x' } }, by: 'planning' }));
        const loop = createStepLoop({ nav, next, ...clock });
        const tasks = createComputerTasks({ nav, openApp: vi.fn(), tell: vi.fn(() => true), stepLoop: loop, desktopRuntime: () => true });
        tasks.noteRequest('Can you type the following as well? Bring the blue folder.');
        const ASK = 'Can you please type what I just said?';
        tasks.noteRequest(ASK);
        expect(await tasks.operateNow({ goal: ASK, app: 'Terminal' })).toBe(SEND_ASK);
        expect(next.mock.calls[0][0].goal).toBe(`${ASK} Bring the blue folder.`);
      });

      it("the run's own line is said as it is: no operator round after it", async () => {
        const clock = fakeClock();
        const c = call(clock);
        const said = await runOperator({ request: GOAL, history: [], snapshot: () => 'Home', actions: c.actions, operate: c.operate, asIs: (name, result) => name === 'operate_computer' && c.tasks.spokenAsIs(result) });
        expect(said).toBe(SEND_ASK);
        expect(c.operate).toHaveBeenCalledTimes(1);
        // Without it, the round after composes it (as before).
        const c2 = call(fakeClock());
        await runOperator({ request: GOAL, history: [], snapshot: () => 'Home', actions: c2.actions, operate: c2.operate });
        expect(c2.operate).toHaveBeenCalledTimes(2);
      });
    });

    // The owner's 04:52 and 04:54 calls (2026-12-25; the words made up): what is said and what waits always match.
    describe("the owner's 04:52 and 04:54 calls", () => {
      // A terminal whose field never shows what was typed (a full-screen program): the read-back can't find it.
      function tui(clock) {
        const { t, nav: inner } = terminal(clock);
        const nav = vi.fn(async (op, args) => {
          if (op === 'api_call' && args.call.tool === 'type' && args.quick) return { ok: true, verified: false, changed: true, line: 'Typed.', digest: 'e', pending: true };
          return inner(op, args);
        });
        return { t, nav };
      }
      const typeIt = () => vi.fn(async () => ({ call: { tool: 'type', args: { element: 'E1', text: QUESTION } }, by: 'planning' }));

      it('typed and said to send too, but the text can\'t be confirmed: asked first, honestly, nothing sent', async () => {
        const clock = fakeClock();
        const { t, nav } = tui(clock);
        const loop = createStepLoop({ nav, next: typeIt(), ...clock });
        expect(await loop.run(`go to terminal and type ${QUESTION} and send that`)).toBe(TYPED_UNSURE);
        expect(t.returns).toEqual([]);
        expect(loop.asksToSend()).toBe(true);
        expect(await loop.answer('yes')).toBe(SENT_EARLY);
        expect(t.returns).toEqual([true]);
      });

      it('"did you send it?" and "no, you didn\'t" are answered from what was done: no run, no goal, the send still asked; then "yeah" sends', async () => {
        const clock = fakeClock();
        const c = call(clock);
        expect(await c.say(GOAL)).toBe(SEND_ASK);
        const rounds = c.next.mock.calls.length;
        const modelRounds = c.operate.mock.calls.length;
        const NOT_YET = "Not yet: I typed it, but I haven't sent it. Want me to send it?";
        expect(c.tasks.owns('Did you send it')).toBe(true);
        expect(await c.say('Did you send it')).toBe(NOT_YET);
        expect(await c.tasks.operateNow({ goal: "Mm no, you didn't", app: 'Terminal' })).toBe(NOT_YET);
        expect(await c.tasks.operateNow({ goal: "that's wrong", app: 'Terminal' })).toBe(NOT_YET);
        expect(c.next.mock.calls.length).toBe(rounds);
        expect(c.loop.asksToSend()).toBe(true);
        expect(c.t.returns).toEqual([]);
        expect(await c.say('Yeah')).toBe(SENT_EARLY);
        expect(c.t.returns).toEqual([true]);
        expect(await c.tasks.operateNow({ goal: 'did it send?', app: 'Terminal' })).toBe('Yes, I sent it.');
        // No model picked a tool for any of them: the run's own.
        expect(c.operate.mock.calls.length).toBe(modelRounds);
      });

      it('a correction with no run to check is never a goal', async () => {
        const clock = fakeClock();
        const { nav } = terminal(clock);
        const next = typeIt();
        const tasks = createComputerTasks({ nav, openApp: vi.fn(), tell: vi.fn(() => true), stepLoop: createStepLoop({ nav, next, ...clock }) });
        expect(tasks.owns("no, you didn't")).toBe(false);
        expect(await tasks.operateNow({ goal: "no, you didn't", app: '' })).toMatch(/never say something was done/);
        expect(await tasks.operateNow({ goal: 'Did you send it', app: '' })).toMatch(/never say something was done/);
        expect(next).not.toHaveBeenCalled();
      });

      // A server whose first round never answers (a run left hanging), then answers the new request.
      const hangsFirst = () => {
        let rounds = 0;
        return vi.fn(async () => { rounds += 1; return rounds === 1 ? new Promise(() => {}) : { call: { tool: 'answer', args: { text: 'On the third tab.' } }, by: 'planning' }; });
      };
      const THIRD = 'go to the third tab on the terminal';

      it('the call\'s end ends its run: the next call\'s request starts its own, never joins the old one', async () => {
        const clock = fakeClock();
        const { nav } = terminal(clock);
        const next = hangsFirst();
        const loop = createStepLoop({ nav, next, ...clock });
        const tasks = createComputerTasks({ nav, openApp: vi.fn(), tell: vi.fn(() => true), stepLoop: loop });
        void tasks.operateNow({ goal: 'type hello in the terminal', app: 'Terminal' });
        await vi.waitFor(() => expect(next).toHaveBeenCalledTimes(1));
        expect(loop.running()).toBe(true);
        tasks.end();
        expect(loop.running()).toBe(false);
        expect(loop.open()).toBe(false);
        expect(loop.status()).toBe(null);
        expect(await tasks.operateNow({ goal: THIRD, app: 'Terminal' })).toBe('On the third tab.');
        expect(next.mock.calls[1][0]).toMatchObject({ goal: THIRD, corrections: [] });
        expect(next.mock.calls[1][0].run_id).not.toBe(next.mock.calls[0][0].run_id);
      });

      it('a person\'s stop ends the run at once: it isn\'t running, and it says it stopped', async () => {
        const clock = fakeClock();
        const { nav } = terminal(clock);
        const loop = createStepLoop({ nav, next: hangsFirst(), ...clock });
        void loop.run('type hello in the terminal');
        await vi.waitFor(() => expect(loop.running()).toBe(true));
        loop.stop();
        expect(loop.running()).toBe(false);
        expect(loop.status()).toEqual({ line: 'No, I stopped it.' });
      });

      it('a run that took no step for a while is stuck: the words start their own run', async () => {
        const clock = fakeClock();
        const { nav } = terminal(clock);
        const next = hangsFirst();
        const loop = createStepLoop({ nav, next, ...clock });
        const tasks = createComputerTasks({ nav, openApp: vi.fn(), tell: vi.fn(() => true), stepLoop: loop });
        void tasks.operateNow({ goal: 'type hello in the terminal', app: 'Terminal' });
        await vi.waitFor(() => expect(next).toHaveBeenCalledTimes(1));
        await clock.sleep(LOOP_STALL_MS + 1);
        expect(loop.stalled()).toBe(true);
        expect(await tasks.operateNow({ goal: THIRD, app: 'Terminal' })).toBe('On the third tab.');
        expect(next.mock.calls[1][0].goal).toBe(THIRD);
      });

      it('words that join a working run wait for its next step; none within a few seconds, and they start their own run (never nothing said)', async () => {
        const clock = fakeClock();
        const { nav } = terminal(clock);
        const next = hangsFirst();
        const loop = createStepLoop({ nav, next, ...clock });
        const tasks = createComputerTasks({ nav, openApp: vi.fn(), tell: vi.fn(() => true), stepLoop: loop });
        void tasks.operateNow({ goal: 'type hello in the terminal', app: 'Terminal' });
        await vi.waitFor(() => expect(next).toHaveBeenCalledTimes(1));
        const started = clock.now();
        const line = await tasks.operateNow({ goal: THIRD, app: 'Terminal' });
        expect(line).toBe('On the third tab.');
        expect(clock.now() - started).toBeGreaterThanOrEqual(HELD_STEP_MS);
        expect(next.mock.calls[1][0]).toMatchObject({ goal: THIRD });
      });
    });

    it('a late report with nothing to add says nothing; one after the person moved on is its first sentence', async () => {
      for (const plain of ['Sent.', "Sent, but I don't see a change yet.", "Sent. There's new output on screen.", '']) expect(lateReport(plain), plain).toBe('');
      expect(lateReport("Sent; it's still running. Want me to keep watching?")).toBe("It's still running. Want me to keep watching?");
      const two = 'Sent. Claude replied with four experiments. It asks whether to start the first.';
      expect(lateReport(two)).toBe('Claude replied with four experiments. It asks whether to start the first.');
      expect(lateReport(two, { late: true })).toBe('Claude replied with four experiments.');
      // In the loop: a plain "Sent." after "It's replying" is never said.
      const clock = fakeClock();
      const { nav } = terminal(clock);
      const next = vi.fn(async (body) => (!body.history.length ? { call: { tool: 'type', args: { element: 'E1', text: QUESTION } }, by: 'planning' } : { call: { tool: 'answer', args: { text: 'Sent.' } }, by: 'planning' }));
      const told = vi.fn();
      const loop = createStepLoop({ nav, next, say: told, ...clock });
      expect(await loop.run(`${GOAL} and send it`)).toBe(SENT_EARLY);
      await vi.waitFor(() => expect(next).toHaveBeenCalledTimes(2));
      await new Promise((res) => { setTimeout(res, 20); });
      expect(told).not.toHaveBeenCalled();
    });

    describe("the owner's grace on a yes: \"OK, sending it.\" first, the words said while it plays read before the send", () => {
      // The call with the grace wired as App wires it: the line told, the voice speaking 800 ms, words heard meanwhile.
      function graced(clock, { during = null, classify = vi.fn(async () => ({ unavailable: true })) } = {}) {
        const { t, nav } = terminal(clock);
        const next = server();
        let spoke = 0;
        const lines = [];
        let tasks;
        const tell = vi.fn((content, item) => {
          if (item?.source !== 'grace') return true;
          lines.push(item.said);
          spoke = clock.now() + 800;
          if (during) void tasks.heard(during);
          return true;
        });
        const loop = createStepLoop({ nav, next, grace: (a) => tasks.confirmGrace(a), say: vi.fn(), ...clock });
        tasks = createComputerTasks({ nav, openApp: vi.fn(), tell, stepLoop: loop, spokeAt: () => spoke, classifyConfirm: classify, graceClock: clock });
        return { t, next, loop, tasks, lines, classify };
      }
      const OWNER = 'Yes, before you send it, can you actually type as well as run... actually, delete what you have there, delete what you have there';

      it('yes, then silence: the line, then the send right after it, with no check', async () => {
        const clock = fakeClock();
        const c = graced(clock);
        expect(await c.tasks.operateNow({ goal: GOAL, app: 'Terminal' })).toBe(SEND_ASK);
        const at = clock.now();
        expect(await c.tasks.operateNow({ goal: 'Yes', app: 'Terminal' })).toBe(REPLYING);
        expect(c.lines).toEqual(['OK, sending it.']);
        expect(c.t.returns).toEqual([true]);
        expect(c.classify).not.toHaveBeenCalled();
        // Sent within the line and its half-second tail.
        expect(c.t.sentAt - at).toBeLessThan(2500);
      });

      it('yes, then "wait, no" while it plays: nothing sent, and said so', async () => {
        const c = graced(fakeClock(), { during: 'wait, no' });
        await c.tasks.operateNow({ goal: GOAL, app: 'Terminal' });
        expect(await c.tasks.operateNow({ goal: 'Yes', app: 'Terminal' })).toBe("OK, I won't send it.");
        expect(c.t.returns).toEqual([]);
        expect(c.classify).not.toHaveBeenCalled();
        expect(c.loop.open()).toBe(false);
      });

      it('yes, then "actually change it to tomorrow": the change goes to the run, which asks again before any send', async () => {
        const c = graced(fakeClock(), { during: 'actually change it to tomorrow' });
        await c.tasks.operateNow({ goal: GOAL, app: 'Terminal' });
        const before = c.next.mock.calls.length;
        await c.tasks.operateNow({ goal: 'Yes', app: 'Terminal' });
        expect(c.t.returns).toEqual([]);
        expect(c.next.mock.calls[before][0].corrections).toEqual(['actually change it to tomorrow']);
        expect(c.next.mock.calls[before][0].history.find((h) => h.call.tool === 'ask').result).toMatchObject({ yes: false, changed_mind: 'actually change it to tomorrow' });
      });

      it('the owner\'s "Yes, before you send it… delete" is no yes at all: no grace line, a correction', async () => {
        const c = graced(fakeClock());
        await c.tasks.operateNow({ goal: GOAL, app: 'Terminal' });
        await c.tasks.operateNow({ goal: OWNER, app: 'Terminal' });
        expect(c.lines).toEqual([]);
        expect(c.t.returns).toEqual([]);
        expect(c.next.mock.calls.at(-1)[0].corrections).toEqual([OWNER]);
      });

      it('words the check must read, and it fails: nothing sent, asked again; its proceed sends', async () => {
        const c = graced(fakeClock(), { during: 'mm, the Northwind one' });
        await c.tasks.operateNow({ goal: GOAL, app: 'Terminal' });
        expect(await c.tasks.operateNow({ goal: 'Yes', app: 'Terminal' })).toBe(ASK_AGAIN);
        expect(c.classify).toHaveBeenCalledWith({ action: 'send', question: SEND_ASK, yes: 'Yes', said: 'OK, sending it.', heard: ['mm, the Northwind one'] });
        expect(c.t.returns).toEqual([]);
        const ok = graced(fakeClock(), { during: 'yeah go', classify: vi.fn(async () => ({ choice: 'proceed' })) });
        await ok.tasks.operateNow({ goal: GOAL, app: 'Terminal' });
        expect(await ok.tasks.operateNow({ goal: 'Yes', app: 'Terminal' })).toBe(REPLYING);
        expect(ok.t.returns).toEqual([true]);
      });

      it("the server's fail-closed stop (no model, a timeout, unsure) is the check failing: asked again; a plain stop stops", async () => {
        for (const why of ['no_model', 'timeout', 'model_failed: 502', 'unsure']) {
          const c = graced(fakeClock(), { during: 'mm, the Northwind one', classify: vi.fn(async () => ({ choice: 'stop', why })) });
          await c.tasks.operateNow({ goal: GOAL, app: 'Terminal' });
          expect(await c.tasks.operateNow({ goal: 'Yes', app: 'Terminal' }), why).toBe(ASK_AGAIN);
          expect(c.t.returns).toEqual([]);
        }
        const no = graced(fakeClock(), { during: 'mm, the Northwind one', classify: vi.fn(async () => ({ choice: 'stop', why: 'the person held it' })) });
        await no.tasks.operateNow({ goal: GOAL, app: 'Terminal' });
        expect(await no.tasks.operateNow({ goal: 'Yes', app: 'Terminal' })).toBe("OK, I won't send it.");
        expect(no.t.returns).toEqual([]);
      });

      it('"… and send that": the same grace, said as "Typed it. Sending now."', async () => {
        const c = graced(fakeClock());
        expect(await c.tasks.operateNow({ goal: `${GOAL} and send that`, app: 'Terminal' })).toBe(REPLYING);
        expect(c.lines).toEqual([PRE_APPROVED_LINE]);
        expect(c.t.returns).toEqual([true]);
        const held = graced(fakeClock(), { during: 'no wait' });
        expect(await held.tasks.operateNow({ goal: `${GOAL} and send that`, app: 'Terminal' })).toBe("OK, I won't send it.");
        expect(held.t.returns).toEqual([]);
      });
    });

    it('the field that sends: a terminal and a chat box press Return, a mail body clicks Send, a search field none', () => {
      const map = (app, el, extra = []) => ({ apps: [{ name: app, front: true }], window: { title: 'w', elements: [el, ...extra] } });
      expect(sendCallFor(map('Terminal', { ref: 'E1', role: 'textarea', label: 'shell' }), 'E1')).toEqual({ tool: 'key', args: { keys: 'return' } });
      expect(sendCallFor(map('Slack', { ref: 'E1', role: 'textarea', label: 'Message #acmehub_daily_stats' }), 'E1')).toEqual({ tool: 'key', args: { keys: 'return' } });
      expect(sendCallFor(map('Mail', { ref: 'E1', role: 'webarea', label: 'message body' }, [{ ref: 'E9', role: 'button', label: 'Send' }]), 'E1')).toEqual({ tool: 'click', args: { element: 'E9' } });
      expect(sendCallFor(map('Google Chrome', { ref: 'E1', role: 'textarea', label: 'Write your prompt' }, [{ ref: 'E9', role: 'button', label: 'Send message' }]), 'E1')).toEqual({ tool: 'click', args: { element: 'E9' } });
      expect(sendCallFor(map('Google Chrome', { ref: 'E1', role: 'textfield', label: 'Search' }, [{ ref: 'E9', role: 'button', label: 'Send' }]), 'E1')).toBeNull();
      expect(sendCallFor(map('Notes', { ref: 'E1', role: 'textarea', label: 'note' }), 'E1')).toBeNull();
    });

    it('a reply still streaming at the cap is said as still running; a bare yes never goes to Anton unless Anton asked', async () => {
      expect(sentLine({ settled: false, items: [{ text: 'x' }] })).toBe("Sent; it's still running. Want me to keep watching?");
      expect(sentLine({ settled: true, items: [], cleared: true })).toBe('Sent.');
      expect(sentLine({ settled: true, items: [], cleared: false, moved: false })).toBe("Sent, but I don't see a change yet.");
      const ask = vi.fn(async () => 'Sent to Anton.');
      const operate = vi.fn().mockResolvedValueOnce({ content: '', tool_calls: [{ id: 'a', name: 'ask_anton', arguments: { request: 'Send it', task_id: 't-old' } }] }).mockResolvedValueOnce({ content: "Okay, it's sent.", tool_calls: [] });
      const said = await runOperator({ request: 'Send it', history: [], snapshot: () => 'Home', actions: { ask_anton: ask }, operate, antonAsking: () => false, canOperate: () => true });
      expect(ask).not.toHaveBeenCalled();
      expect(said).not.toMatch(/sent/i);
      // Anton asking: the yes is its; a claim backed only by Anton's work is said as passed to Anton.
      const asking = vi.fn().mockResolvedValueOnce({ content: '', tool_calls: [{ id: 'a', name: 'ask_anton', arguments: { request: 'Send it', task_id: 't-old' } }] }).mockResolvedValueOnce({ content: "Okay, it's sent.", tool_calls: [] });
      expect(await runOperator({ request: 'Send it', history: [], snapshot: () => 'Home', actions: { ask_anton: ask }, operate: asking, antonAsking: () => true })).toBe('I passed that to Anton.');
      expect(ask).toHaveBeenCalledTimes(1);
    });
  });

  describe('smoke test 5: a new request is not swallowed by an old run; Cowork work goes back to the operator', () => {
    const ret = { tool: 'key', args: { keys: 'return' } };
    // A terminal run left waiting on its question (made up), as the call before left it.
    function parkedTerminal({ showApp = vi.fn(async () => "Cowork's up.") } = {}) {
      const { nav } = apiMain();
      const next = vi.fn(async (body) => (body.goal.startsWith('ask the chat') ? { call: ret, by: 'planning' } : { call: { tool: 'fail', args: { why: 'x' } }, by: 'planning' }));
      const loop = createStepLoop({ nav, next, ...fakeClock() });
      const tasks = createComputerTasks({ nav, openApp: vi.fn(), tell: vi.fn(() => true), stepLoop: loop, showApp });
      return { nav, next, loop, tasks, showApp };
    }
    const WIDGET = 'Hey, can you create a widget that checks my email, um, go to connected apps and data on Minds Hub... and... let\'s connect my email first';

    it('Cowork work named while a terminal run waits goes back to the operator, never into that run; ask_anton takes it', async () => {
      const c = parkedTerminal();
      await c.tasks.operateNow({ goal: 'ask the chat what to run', app: 'Terminal' });
      expect(c.loop.parked()).toBe(true);
      const calls = c.next.mock.calls.length;
      const back = await c.tasks.operateNow({ goal: WIDGET, app: 'Example Cowork' });
      expect(back).toMatchObject({ notScreen: true });
      expect(c.next.mock.calls.length).toBe(calls);
      // The operator: its next round routes it to Anton with the note; a second operate_computer is never run.
      const ask_anton = vi.fn(async () => 'Anton is on it.');
      const operate_computer = vi.fn(async (a) => c.tasks.operateNow({ goal: a.goal, app: 'Example Cowork' }));
      const operate = vi.fn()
        .mockResolvedValueOnce({ content: '', route: 'llm', tool_calls: [{ id: 'o1', name: 'operate_computer', arguments: { goal: WIDGET } }] })
        .mockResolvedValueOnce({ content: '', route: 'llm', tool_calls: [{ id: 'a1', name: 'ask_anton', arguments: { request: WIDGET } }] })
        .mockResolvedValueOnce({ content: 'Anton is on it.', tool_calls: [] });
      expect(await runOperator({ request: WIDGET, history: [], snapshot: () => 'Home', actions: { operate_computer, ask_anton }, operate })).toBe('Anton is on it.');
      expect(String(operate.mock.calls[1][0].at(-1).content)).toMatch(/^Not screen work/);
      expect(ask_anton).toHaveBeenCalledTimes(1);
      const bounce = vi.fn()
        .mockResolvedValueOnce({ content: '', route: 'llm', tool_calls: [{ id: 'o1', name: 'operate_computer', arguments: { goal: WIDGET } }] })
        .mockResolvedValueOnce({ content: '', route: 'llm', tool_calls: [{ id: 'o2', name: 'operate_computer', arguments: { goal: WIDGET } }] });
      expect(await runOperator({ request: WIDGET, history: [], snapshot: () => 'Home', actions: { operate_computer, ask_anton }, operate: bounce })).toBe(NOT_SCREEN_ASK);
      expect(operate_computer).toHaveBeenCalledTimes(2);
    });

    it('a request for another app starts its own run; a yes or a correction still goes to the open one', async () => {
      const c = parkedTerminal();
      await c.tasks.operateNow({ goal: 'ask the chat what to run', app: 'Terminal' });
      const first = c.next.mock.calls[0][0].run_id;
      await c.tasks.operateNow({ goal: 'Go to connected apps and data and connect Gmail first', app: 'Google Chrome' });
      const last = c.next.mock.calls.at(-1)[0];
      expect(last.goal).toBe('Go to connected apps and data and connect Gmail first');
      expect(last.run_id).not.toBe(first);
      expect(c.tasks.startsNew('yes', 'Terminal')).toBe(false);
      expect(c.tasks.startsNew('No, type it again', 'Terminal')).toBe(false);
    });

    it("a call's end, or Stop, clears a run left waiting, so the next call's words start fresh", async () => {
      const c = parkedTerminal();
      await c.tasks.operateNow({ goal: 'ask the chat what to run', app: 'Terminal' });
      c.tasks.end();
      expect(c.loop.parked()).toBe(false);
      await c.tasks.operateNow({ goal: 'ask the chat what to run', app: 'Terminal' });
      c.tasks.stop();
      expect(c.loop.parked()).toBe(false);
    });

    it('bringing up MindsHub Cowork itself shows Cowork, never "which window", and runs nothing', async () => {
      const c = parkedTerminal();
      for (const app of ['Example Cowork', 'Cowork']) expect(await c.tasks.operateNow({ goal: 'bring it up', app })).toBe("Cowork's up.");
      expect(await c.tasks.operateNow({ goal: 'open Minds Hub', app: '' })).toBe("Cowork's up.");
      // A mention that isn't a place stays the computer's.
      expect(await c.tasks.operateNow({ goal: 'ask the chat what to run about cowork tests', app: 'Terminal' })).not.toBe("Cowork's up.");
      expect(c.showApp).toHaveBeenCalledTimes(3);
    });

    it('a send the server reports as already reported (done, evidence "sent") is never said again', async () => {
      const { nav } = apiMain();
      const loop = createStepLoop({ nav, next: vi.fn(async () => ({ call: { tool: 'done', args: { evidence: 'sent', say: '' } }, by: 'rules' })), ...fakeClock() });
      expect(await loop.run('x')).toBe("I did those steps, but I can't see that it's done.");
    });

    it("the decider's not_screen ends the run and hands it back: nothing left open", async () => {
      const { nav } = apiMain();
      const next = vi.fn(async () => ({ call: { tool: 'not_screen', args: { why: 'cowork_app' } }, by: 'rules' }));
      const loop = createStepLoop({ nav, next, ...fakeClock() });
      expect(await loop.run('bring up the app')).toEqual({ notScreen: true, text: 'cowork_app' });
      expect(loop.open()).toBe(false);
      expect(loop.resumable()).toBe(false);
    });
  });

  it('in the call, a reaction ("Yeah", "Great", "Are you sure?") never starts a run: it goes on with one that ended short, else is said as nothing waiting', async () => {
    const { nav } = apiMain();
    const next = vi.fn(async () => ({ call: { tool: 'fail', args: { why: "I can't find it yet." } } }));
    const loop = createStepLoop({ nav, next });
    const tasks = createComputerTasks({ nav, openApp: vi.fn(), tell: vi.fn(() => true), stepLoop: loop });
    for (const goal of ['Yeah', 'Great', 'Are you sure']) expect(await tasks.operateNow({ goal, app: '' })).toBe('Nothing is waiting on that. Answer in a few words.');
    expect(next).not.toHaveBeenCalled();
    expect(await tasks.operateNow({ goal: 'find the budget message', app: '' })).toBe("I can't find it yet.");
    expect(await tasks.operateNow({ goal: 'Yeah', app: '' })).toBe("I can't find it yet.");
    expect(new Set(next.mock.calls.map((c) => c[0].run_id)).size).toBe(1);
  });

  it("smoke test 2: a read's items stay in the run's history for the server; a note is kept with nothing run; the answer is the last words", async () => {
    const { nav: base } = apiMain();
    const items = [{ text: '', divider: 'Yesterday' }, { author: 'Report Bot', time: '9:00 AM', text: 'Daily stats for Dec 22: signups 140' }, { text: '', divider: 'Today' }, { author: 'Report Bot', time: '9:00 AM', text: 'Daily stats for Dec 23: signups 155' }];
    const ran = [];
    const nav = vi.fn(async (op, args) => {
      if (op === 'api_call') { ran.push(args.call.tool); return { ok: true, verified: true, changed: true, line: 'Read 2 items, past Yesterday, Today (divider).', items, dividers: ['Yesterday', 'Today'], reached: 'divider' }; }
      return base(op, args);
    });
    const bodies = [];
    const replies = [
      { call: { tool: 'read', args: { ref: 'S1', direction: 'up', until: { divider: 'Yesterday' } } }, by: 'planning' },
      { call: { tool: 'note', args: { text: 'signups up 15 since yesterday' } }, by: 'planning' },
      { call: { tool: 'answer', args: { text: 'Today 155 signups, yesterday 140: up 15.' } }, by: 'planning' },
    ];
    const loop = createStepLoop({ nav, next: vi.fn(async (b) => { bodies.push(structuredClone(b)); return replies.shift(); }) });
    expect(await loop.run("today's report vs yesterday's")).toBe('Today 155 signups, yesterday 140: up 15.');
    expect(ran).toEqual(['read']);
    expect(bodies[1].history[0].result).toMatchObject({ items, dividers: ['Yesterday', 'Today'], reached: 'divider' });
    expect(bodies[2].history[1]).toMatchObject({ call: { tool: 'note' }, result: { ok: true, line: 'Noted.' } });
  });

  it('the history sends every read while it fits; older reads go by their count', () => {
    const big = (n) => ({ call: { tool: 'read' }, result: { ok: true, items: Array.from({ length: n }, () => ({ text: 'x'.repeat(480) })) } });
    const out = readsFitted([big(60), { call: { tool: 'scroll' }, result: { ok: true } }, big(60)]);
    expect(out[2].result.items).toHaveLength(60);
    expect(out[0].result.items).toBeUndefined();
    expect(out[0].result.items_dropped).toBe(60);
    expect(JSON.stringify(out).length).toBeLessThan(HISTORY_READ_CHARS + 2000);
  });

  it("smoke test 2: \"Yes, if you scroll down\" keeps the question asked as the goal, with itself as the correction", async () => {
    const { nav } = apiMain();
    const next = vi.fn(async () => ({ call: { tool: 'fail', args: { why: 'x' } } }));
    const loop = createStepLoop({ nav, next });
    const tasks = createComputerTasks({ nav, openApp: vi.fn(), tell: vi.fn(() => true), stepLoop: loop });
    tasks.noteRequest("Tell me everything about today's performance compared to yesterday");
    tasks.noteRequest('Yes, if you scroll down');
    await tasks.operateNow({ goal: 'Yes, if you scroll down', app: '' });
    expect(next.mock.calls[0][0]).toMatchObject({ goal: "Tell me everything about today's performance compared to yesterday", corrections: ['Yes, if you scroll down'] });
  });

  it('a map the server holds goes by its digest; on map_resend it goes whole, once', async () => {
    const { nav, map } = apiMain();
    const sent = [];
    const replies = [
      { call: { tool: 'scroll', args: { area: 'S1', direction: 'down' } } },
      { unavailable: true, resend: true },
      { call: { tool: 'scroll', args: { area: 'S1', direction: 'down' } } },
      { call: { tool: 'done', args: { evidence: 'scroll:S1', say: 'Scrolled.' } } },
    ];
    const next = vi.fn(async (body) => { sent.push(structuredClone(body.map)); return replies.shift(); });
    expect(await createStepLoop({ nav, next }).run('scroll down twice')).toBe('Scrolled.');
    expect(sent).toEqual([map, { digest: 'd' }, map, { digest: 'd' }]);
  });

  it("a done whose evidence no step of the run changed is not said as done", async () => {
    const { nav } = apiMain();
    const replies = [
      { call: { tool: 'click', args: { element: 'E2' } }, by: 'decisions' },
      { call: { tool: 'done', args: { evidence: 'value:E9', say: 'The cell says 42.' } }, by: 'decisions' },
    ];
    const line = await createStepLoop({ nav, next: vi.fn(async () => replies.shift()) }).run('put 42 in B6');
    expect(line).toBe("I did those steps, but I can't see that it's done. click done.");
    expect(evidenceMoved('title', [{ call: { tool: 'click' }, result: { changes: { title: ['a', 'b'] } } }])).toBe(true);
    expect(evidenceMoved('value:E4', [{ call: { tool: 'type' }, result: { changes: { value: { ref: 'E5' } } } }])).toBe(false);
    const appeared = [{ call: { tool: 'key' }, result: { changes: { content: { added: 3, first: 'Lisbon weather – Weather Example' } } } }];
    expect(evidenceMoved('content', appeared, 'weather in lisbon')).toBe(true);
    expect(evidenceMoved('content', appeared, 'find the pricing page')).toBe(false);
    expect(evidenceMoved('content', appeared)).toBe(false);
  });

  it("an answer to a question with options is the option it means", async () => {
    expect(optionSaid('the exponential one', ['Square', 'Exponential'])).toBe('Exponential');
    expect(optionSaid('SQUARE', ['Square', 'Exponential'])).toBe('Square');
    expect(optionSaid('both', ['Square', 'Exponential'])).toBe('');
    expect(optionSaid('dana', ['Dana Example', 'Dana Sample'])).toBe('');
    const { nav } = apiMain();
    const bodies = [];
    const replies = [{ call: { tool: 'ask', args: { question: 'Square or Exponential?', options: ['Square', 'Exponential'] } } }, { call: { tool: 'fail', args: { why: 'x' } } }];
    const loop = createStepLoop({ nav, next: vi.fn(async (b) => { bodies.push(structuredClone(b)); return replies.shift(); }) });
    await loop.run('pick the function');
    await loop.answer('the exponential one');
    expect(bodies[1].history[0].result).toMatchObject({ answer: 'Exponential', said: 'the exponential one' });
  });
});
