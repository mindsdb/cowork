/*
 * X1 single step first (ENG-5836, the owner's ask): a one-step command never reaches the planner. The
 * server's route and resolve answers for X1's 40 commands are replayed (recorded/x1-replay.jsonl, from
 * cowork-server on its X1 stages) through the client's plan loop; the planner is a spy.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error -- the renderer's plan loop is plain JS
import { runPlan } from '../../../src/renderer/cowork/lib/voice/planLoop.js';

type Row = { case_id: string; event_index: number; job: 'route' | 'resolve'; request: { say: string }; response: Record<string, unknown> };
const rows: Row[] = readFileSync(join(__dirname, '../recorded/x1-replay.jsonl'), 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
const lines = [...new Map(rows.map((r) => [`${r.case_id}#${r.event_index}`, r.request.say])).entries()];
const answer = (key: string, job: string) => rows.find((r) => `${r.case_id}#${r.event_index}` === key && r.job === job)?.response ?? null;

async function play(key: string, say: string, { fail = false } = {}) {
  const plan = vi.fn(async () => ({ actions: [] }));
  const nav = vi.fn(async (op: string, body: { actions?: { id: string }[] }) => (op === 'plan_given' ? { given: { stage: {} } }
    : op === 'run_actions' ? { results: (body.actions ?? []).map((a) => ({ id: a.id, status: fail ? 'failed' : 'done', ...(fail ? { error: 'no such element' } : {}) })) } : { ok: true }));
  const out = await runPlan({ goal: say, nav, plan, route: async () => answer(key, 'route'), resolve: async () => answer(key, 'resolve') });
  return { out, planCalls: plan.mock.calls.length, plan };
}

describe('X1, single step first, on the recorded server answers', () => {
  it('no planner call for any line the route calls a command (and every one is done)', async () => {
    let commands = 0;
    for (const [key, say] of lines) {
      if ((answer(key, 'route') as { route?: string })?.route !== 'command') continue;
      commands += 1;
      const { out, planCalls } = await play(key, say);
      expect({ say, planCalls, done: out.done }).toEqual({ say, planCalls: 0, done: true });
    }
    expect(commands).toBeGreaterThanOrEqual(37);
  });
  it('a goal goes to the planner directly', async () => {
    const goals = lines.filter(([key]) => (answer(key, 'route') as { route?: string })?.route === 'goal');
    expect(goals.length).toBeGreaterThan(0);
    for (const [key, say] of goals) expect((await play(key, say)).planCalls).toBeGreaterThan(0);
  });
  it('a command whose step fails escalates to the planner once, with what was tried', async () => {
    const [key, say] = lines.find(([k]) => (answer(k, 'route') as { route?: string })?.route === 'command')!;
    const { planCalls, plan } = await play(key, say, { fail: true });
    expect(planCalls).toBe(1);
    expect(JSON.stringify((plan.mock.calls[0] as unknown[])[0])).toContain('no such element');
  });
});
