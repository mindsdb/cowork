/*
 * The server's turn and plan replies (catalog draft.7, `$defs.turn_reply`), byte-identical with
 * cowork-server's evals/voice_agent/datasets/v2/fixtures/turn_replies.json, through the client: the turn
 * parser, the plan loop (a command runs with no planner call, a goal plans, the slow cue reaches the
 * heads-up) and the request groups (the group decision applied).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error -- the renderer's plan loop is plain JS
import { runPlan, turnPlan } from '../../../src/renderer/cowork/lib/voice/planLoop.js';
// @ts-expect-error -- the renderer's request groups are plain JS
import { createRequestGroups } from '../../../src/renderer/cowork/lib/voice/requestGroups.js';

type Reply = { route?: string; slow: boolean; expected_ms: number; group?: { decision: string; target?: string }; actions?: { kind: string }[]; escalate?: unknown };
type Fixture = { name: string; job: 'turn' | 'plan'; request: { say: string; given: unknown; groups?: Record<string, unknown> }; reply: Reply };
const CASES: Fixture[] = JSON.parse(readFileSync(join(__dirname, '../recorded/turn-replies.json'), 'utf8'));
const catalog = JSON.parse(readFileSync(join(__dirname, '../../../src/main/__fixtures__/computer-contract/action-catalog.schema.json'), 'utf8'));

async function play(c: Fixture) {
  const events: { type: string; kind?: string; ms?: number | null }[] = [];
  const plan = vi.fn(async () => (c.job === 'plan' ? c.reply : { actions: [] }));
  const nav = vi.fn(async (op: string, body: { actions?: { id: string }[] }) => (op === 'plan_given' ? { given: c.request.given }
    : op === 'run_actions' ? { results: (body.actions ?? []).map((a) => ({ id: a.id, status: 'done' })) } : { ok: true }));
  const turn = vi.fn(async () => (c.job === 'turn' ? c.reply : { route: 'goal', slow: false, expected_ms: 0 }));
  const out = await runPlan({ goal: c.request.say, nav, plan, turn, onEvent: (e: { type: string }) => events.push(e) });
  return { out, plan, nav, events };
}

describe('the server\'s turn replies (draft.7), through the client', () => {
  it('the catalog is draft.15 and defines the turn reply, the heads-up fields and the said-only plan reply', () => {
    expect(catalog['x-version']).toBe('2.0.0-draft.15');
    // draft.14: the agent's work will make a widget (the generating window opens at once).
    expect(catalog.$defs.produces.properties.kind.enum).toEqual(['widget']);
    expect(catalog.$defs.produces.properties.title.maxLength).toBe(40);
    expect(JSON.stringify(catalog.$defs)).toContain('"said"');
    expect(catalog.$defs.turn_reply).toBeTruthy();
    expect(catalog.$defs.heads_up).toBeTruthy();
    // draft.10: a read that didn't all fit, and a look's picture.
    expect(catalog.$defs.attempt.properties.cut.type).toBe('boolean');
    expect(catalog.$defs.attempt.properties.image.maxLength).toBe(400000);
    // draft.11: a step the executor can't run at all.
    expect(JSON.stringify(catalog.$defs.attempt.properties.status)).toContain('unsupported');
    expect(CASES.map((c) => c.name)).toEqual(['rule_command', 'command_one_call', 'goal_slow', 'group_drop', 'stop', 'plan_consult']);
  });
  it('parses every reply: route, slow, expected_ms, actions only for a command (with ids), the group as sent', () => {
    for (const c of CASES.filter((x) => x.job === 'turn')) {
      const t = turnPlan(c.reply);
      expect(t.route).toBe(c.reply.route);
      expect(t.slow).toBe(c.reply.slow);
      expect(t.expected_ms).toBe(c.reply.expected_ms);
      expect(t.group).toEqual(c.reply.group ?? null);
      if (c.reply.route === 'command') expect(t.actions.map((a: { id: string; kind: string }) => [a.id, a.kind])).toEqual((c.reply.actions ?? []).map((a, i) => [`t${i + 1}`, a.kind]));
      else expect(t.actions).toEqual([]);
    }
    expect(turnPlan({ unavailable: true }).route).toBeNull();
  });
  it('a command runs with no planner call; a goal plans after the slow cue; a consult goes to the step task, slow', async () => {
    for (const c of CASES) {
      const { out, plan, nav, events } = await play(c);
      const slow = events.filter((e) => e.type === 'slow');
      if (c.reply.route === 'command') {
        expect({ name: c.name, plan: plan.mock.calls.length, done: out.done }).toEqual({ name: c.name, plan: 0, done: true });
        expect(nav).toHaveBeenCalledWith('run_actions', expect.objectContaining({ actions: [expect.objectContaining({ kind: c.reply.actions![0].kind })] }));
      } else if (c.name === 'goal_slow') {
        expect(slow[0]).toMatchObject({ kind: 'plan', ms: 2656 });
        expect(turnPlan(c.reply).slow_kind).toBe('plan');
        expect(plan).toHaveBeenCalled();
      } else if (c.name === 'plan_consult') {
        // A consult reply hands over: the step task starts on its stuck ladder with what was tried.
        expect(out).toMatchObject({ fallback: true, escalated: { attempts: [] } });
        expect(slow.some((e) => e.kind === (c.reply as { slow_kind?: string }).slow_kind)).toBe(true);
      }
      if (!c.reply.slow && c.job === 'turn' && c.reply.route !== 'goal') expect(slow).toEqual([]);
    }
  });
  it('applies each group decision to the client\'s groups', () => {
    for (const c of CASES.filter((x) => x.reply.group)) {
      const g = createRequestGroups({ now: () => 1e6 });
      g.load(c.request.groups ?? {});
      const before = g.epoch();
      const out = g.apply(c.reply.group, c.request.say);
      if (c.reply.group!.decision === 'independent') expect(out.said).toMatch(/^Added to the list/);
      if (c.reply.group!.decision === 'drop') expect([...g.backlog(), g.active()].map((x: { id?: string } | null) => x?.id)).not.toContain(c.reply.group!.target);
      if (c.reply.group!.decision === 'stop') expect(g.active()).toBeNull();
      if (c.reply.group!.decision !== 'independent') expect(g.epoch()).toBeGreaterThan(before);
    }
  });
});
