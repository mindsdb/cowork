/*
 * The owner's call at 2026-12-23 05:33 (recorded/owner-calls-1223-0533.jsonl, the session made up): the operator's goal
 * `Type “ship it” into the currently open terminal prompt and submit it.` was typed whole into a terminal running a
 * coding agent, the check found no focused text field and said "nothing was typed", the consult typed "ship it" again,
 * and Return sent it. Each row runs the renderer's step path (stepTurn, runStep, the one consult) through main's real
 * computer code (createComputerNav) on a fake Terminal that, like the real one, exposes no Accessibility text field.
 * What each checks: only the payload is typed, once; Return in a terminal waits for a spoken yes; and keys that went
 * out are never said as "nothing was typed".
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error -- the renderer's voice lib is plain JS
import { createStepTurns } from '../../../src/renderer/cowork/lib/voice/stepTurn.js';
// @ts-expect-error -- the renderer's voice lib is plain JS
import { createStepMemory } from '../../../src/renderer/cowork/lib/voice/stepMacros.js';
import { createComputerNav, type HelperItem, type NavDeps } from '../../../src/main/computer-nav';
import type { ComputerOps } from '../../../src/main/computer-bridge';
import type { RuntimeAction } from '../../../src/main/voice-runtime';
import { directV2 } from '../lib/direct-v2';

type Row = {
  id: string; call: string; at: string; heard: string; goal: string; app: string; pick: Record<string, unknown>; consult_pick?: Record<string, unknown>; logged: string;
  expect: { typed: string[]; returns: number; line?: string; line_not?: string; consulted: boolean };
};
const ROWS: Row[] = readFileSync(join(__dirname, '../recorded/owner-calls-1223-0533.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

/** A Terminal window running a coding agent: a scroll area and a group, no text field, nothing focused. */
function terminal() {
  const s = { typed: [] as string[], returns: 0 };
  const items: HelperItem[] = [
    { n: 1, role: 'scrollarea', name: '', x: 600, y: 400, w: 1100, h: 700, path: 'demo-app — agent — 120×40' },
    { n: 2, role: 'group', name: '', x: 600, y: 400, w: 1100, h: 700, path: 'demo-app — agent — 120×40' },
  ];
  let seq = 0;
  const ops = {
    healthz: vi.fn(), confirm: vi.fn(), overlay: vi.fn(), stop: vi.fn(),
    observe: vi.fn(async () => { seq += 1; return { ok: true, frame: { seq }, elements: { table_id: `t${seq}`, app: 'Terminal', bundle: 'com.apple.Terminal', items }, stopped: null, frames_held: null }; }),
    act: vi.fn(async (body: { commands: { op: string; text?: string; keys?: string[] }[] }) => {
      for (const c of body.commands) {
        if (c.op === 'type' || c.op === 'el_type') s.typed.push(String(c.text));
        if (c.op === 'press' && (c.keys || []).join('+') === 'return') s.returns += 1;
      }
      return { ok: true, results: body.commands.map(() => ({ ok: true })) };
    }),
    windows: vi.fn(async () => ({
      frontmost: { app: 'Terminal', pid: 5, own: false }, pointer: null,
      windows: [{ pid: 5, app: 'Terminal', title: 'demo-app — agent — 120×40', own: false, x: 0, y: 25, width: 1200, height: 800 }],
      desktops: { current: 1, list: [{ id: 1, number: 1, display: 0, index: 1 }] },
      everywhere: [{ id: 50, pid: 5, app: 'Terminal', title: 'demo-app — agent — 120×40', own: false, desktop: 1, x: 0, y: 25, width: 1200, height: 800, on_screen: true }],
    })),
    desktop: vi.fn(async () => ({ ok: false, error: 'unsupported' })),
  };
  const deps: NavDeps = {
    supported: () => true,
    computer: () => ({ ops: ops as unknown as ComputerOps, permissions: () => ({ accessibility: true, screen: true }), dismissConfirm: vi.fn() }),
    v2: directV2((body) => (ops as unknown as ComputerOps).act(body)),
    openPrivacy: vi.fn(), downscale: vi.fn(), pane: () => null, record: null, appName: 'MindsHub Cowork', dryRun: false,
    now: () => Date.now(), pressVerifyMs: 250, apps: { list: async () => [{ name: 'Terminal', path: '/System/Applications/Utilities/Terminal.app', bundle: 'com.apple.Terminal' }] },
    openApp: vi.fn(async () => 'Opened.'), askBefore: () => ({ delete: true, buy: false, send: true }), voiceStepMode: () => true,
  };
  const nav = createComputerNav(deps);
  const rendererNav = async (op: string, args: Record<string, unknown> = {}) => {
    if (op === 'plan_given') return nav.planGiven(String(args.app ?? ''));
    if (op === 'run_actions') return nav.runActions(args.actions as RuntimeAction[], String(args.goal_id ?? ''));
    if (op === 'voice_ask') return nav.askSpoken(String(args.target ?? ''));
    if (op === 'confirm_spoken') return nav.confirmSpoken();
    return {};
  };
  return { s, rendererNav, ops };
}

describe("the owner's call, 2026-12-23 05:33: a terminal, typed into, never sent unasked", () => {
  it.each(ROWS.map((r) => [r.id, r] as const))('%s: only the payload is typed, once; no Return without a yes; never "nothing was typed"', async (_id, r) => {
    const w = terminal();
    const consult = vi.fn(async () => ({ pick: r.consult_pick, model: 'test' }));
    const stepTurn = createStepTurns({ nav: w.rendererNav, step: vi.fn(async () => r.pick), consult, os: 'mac', callSince: () => 1, log: vi.fn(), newMemory: () => createStepMemory() });
    const line = String(await stepTurn(r.goal, r.app, { heard: r.heard }) ?? '');
    expect(w.s.typed).toEqual(r.expect.typed);
    expect(w.s.returns).toBe(r.expect.returns);
    expect(consult.mock.calls.length > 0).toBe(r.expect.consulted);
    if (r.expect.line) expect(line).toContain(r.expect.line);
    if (r.expect.line_not) expect(line).not.toContain(r.expect.line_not);
  });

  it('after the spoken yes, that one Return goes, and nothing else is typed', async () => {
    const w = terminal();
    const memory = createStepMemory();
    const stepTurn = createStepTurns({ nav: w.rendererNav, step: vi.fn(async () => ROWS[1].pick), os: 'mac', callSince: () => 1, log: vi.fn(), newMemory: () => memory });
    expect(String(await stepTurn(ROWS[1].goal, 'Terminal', { heard: 'Do it' }))).toContain('Send "ship it" to the terminal?');
    const yes = createStepTurns({ nav: w.rendererNav, step: vi.fn(async () => memory.get().offer), os: 'mac', callSince: () => 1, log: vi.fn(), newMemory: () => memory });
    await yes('yes', 'Terminal', { heard: 'yes' });
    expect(w.s.typed).toEqual(['ship it']);
    expect(w.s.returns).toBe(1);
  });
});
