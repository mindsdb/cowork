/*
 * The v2 planner loop (ENG-5836 P3) against recorded server answers: cowork-server's /voice/v2/plan
 * (head e5dee2c24, live, on the chrome-form stage) replayed through the client's runPlan and the
 * executor's helper mapping. Checks what the person hears and what reaches the helper.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error -- the renderer's plan loop is plain JS
import { planLine, runPlan } from '../../../src/renderer/cowork/lib/voice/planLoop.js';
import { helperCommands } from '../../../src/main/voice-executor';
import type { RuntimeAction } from '../../../src/main/voice-runtime';

type Replay = { request: { say: string; given: { stage: { elements: { n: number }[] } } }; response: Record<string, unknown> };
const REPLAY: Replay[] = readFileSync(join(__dirname, '../recorded/v2-plan-replay.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

function replay(r: Replay) {
  const sent: unknown[] = [];
  const plans: unknown[] = [];
  const nav = async (op: string, body: { actions?: RuntimeAction[] }) => {
    if (op === 'plan_given') return { given: r.request.given };
    if (op !== 'run_actions') return { ok: true };
    const known = new Set(r.request.given.stage.elements.map((e) => e.n));
    return {
      results: (body.actions ?? []).map((a) => {
        const n = typeof a.target?.element_id === 'number' ? a.target.element_id : null;
        const commands = helperCommands(a, { n });
        if (commands) sent.push(...commands);
        return { id: a.id, status: commands && (n === null || known.has(n)) ? 'done' : 'failed' };
      }),
    };
  };
  // The server's answer to the goal, then "nothing left" once its steps are in the attempts.
  const plan = async (body: unknown) => { plans.push(body); return plans.length === 1 ? r.response : { by: 'rule', ms: 0, actions: [] }; };
  return { sent, plans, run: () => runPlan({ goal: r.request.say, nav, plan }) };
}

describe('v2 plan loop on recorded planner answers', () => {
  it('fill: both fields are set through the element table, in order, and it ends done', async () => {
    const r = replay(REPLAY.find((x) => x.request.say.startsWith('fill'))!);
    const out = await r.run();
    expect(out).toEqual({ done: true, rounds: 1, ran: 2 });
    expect(r.sent).toEqual([
      { op: 'el_focus', n: 1 }, { op: 'press', keys: ['cmd', 'a'] }, { op: 'el_type', n: 1, text: 'Ana Vexler' },
      { op: 'el_focus', n: 2 }, { op: 'press', keys: ['cmd', 'a'] }, { op: 'el_type', n: 2, text: 'ana@example.com' },
    ]);
    expect((r.plans[1] as { given: { attempts: unknown[] } }).given.attempts).toHaveLength(2);
    expect(planLine(out, 'fill the signup form')).toMatch(/^Done/);
  });
  it('ask: nothing pointed at, the question is said and nothing is sent', async () => {
    const r = replay(REPLAY.find((x) => x.request.say === 'click that one')!);
    const out = await r.run();
    expect(r.sent).toEqual([]);
    expect(planLine(out, 'click that one')).toMatch(/^What should I click\? Point at it, or say its name\./);
  });
  it("cannot: a button that isn't there is said as such and nothing is sent", async () => {
    const r = replay(REPLAY.find((x) => x.request.say.startsWith('press the Export'))!);
    const out = await r.run();
    expect(r.sent).toEqual([]);
    expect(planLine(out, 'press the Export button')).toBe("That can't be done: I don't see the Export button here. Say so in a few words.");
  });
});
