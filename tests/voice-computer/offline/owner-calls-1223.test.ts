/*
 * End-to-end replays of the owner's calls at 2026-12-22 22:40, 2026-12-23 02:36 and 2026-12-23 04:35
 * (recorded/owner-calls-1223.jsonl: the owner's words and each step's pick as logged, every screen name made up).
 * Each turn runs the renderer's step path (stepTurn, runStep) through main's real computer code (createComputerNav)
 * on a fake helper that behaves as the apps did: an Electron app's row takes an Accessibility press and does nothing,
 * Chrome keeps an untitled window of its own on another desktop. What each turn checks is the primitive under the
 * symptom: one verified press, the front app as the step's app, the window a go-to picks, the scroll's pane, and
 * which words are a request.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error -- the renderer's voice lib is plain JS
import { createStepTurns } from '../../../src/renderer/cowork/lib/voice/stepTurn.js';
// @ts-expect-error -- the renderer's voice lib is plain JS
import { createStepMemory } from '../../../src/renderer/cowork/lib/voice/stepMacros.js';
// @ts-expect-error -- the renderer's voice lib is plain JS
import { undelegatedRequest } from '../../../src/renderer/cowork/lib/voice/useVoiceCall.js';
import { createComputerNav, type HelperItem, type NavDeps } from '../../../src/main/computer-nav';
import type { ComputerOps } from '../../../src/main/computer-bridge';
import type { RuntimeAction } from '../../../src/main/voice-runtime';
import { directV2 } from '../lib/direct-v2';

type Row = {
  id: string; call: string; at: string; primitive: string; front?: string; channel?: string; remembered?: string;
  world?: { pointer_opens?: boolean; go_to_fails?: boolean; row_below_fold?: string };
  heard: string | string[]; goal?: string; app?: string; words?: string; pick?: Record<string, unknown>; logged: string;
  expect: { channel?: string; line?: string; line_not?: string; scroll_right_of_sidebar?: boolean; request?: string; raised?: number[]; front?: string; chrome_title?: string; error?: string };
};
const ROWS: Row[] = readFileSync(join(__dirname, '../recorded/owner-calls-1223.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const of = (primitive: string) => ROWS.filter((r) => r.primitive === primitive).map((r) => [r.id, r] as const);

const SIDEBAR = ['Threads', 'DMs', 'northwind-alerts', 'acmehub_daily_stats', 'acmehub_payments', 'dana-example', 'example-leads', 'design'];
const EMAILS = ['Notice of upcoming debit - Northwind', 'Your weekly summary', 'Team lunch on Friday'];
// Slack's layout as it is: a narrow workspace rail, a 260 pt sidebar, then the conversation.
const SIDEBAR_RIGHT = 330;
const APPS = [
  { name: 'Slack', path: '/Applications/Slack.app', bundle: 'com.tinyspeck.slackmacgap' },
  { name: 'Google Chrome', path: '/Applications/Google Chrome.app', bundle: 'com.google.Chrome' },
];

/** The owner's screen as the calls show it: Slack on desktop 1, Chrome on desktop 2 with its own untitled window. */
function world(r: Row) {
  const s = { front: r.front ?? 'Slack', channel: r.channel ?? 'northwind-alerts', mail: 'Inbox - Mail', desktop: r.front === 'Google Chrome' ? 2 : 1, raised: [] as number[], scrolls: [] as { x: number; y: number }[] };
  const pointerOpens = r.world?.pointer_opens !== false;
  const pid = (app: string) => (app === 'Slack' ? 9 : 7);
  const slackTitle = () => `${s.channel} (Channel) - Example Co - Slack`;
  const titleOf = (app: string) => (app === 'Slack' ? slackTitle() : s.mail);
  const itemsOf = (app: string): HelperItem[] => (app === 'Slack' ? [
    { n: 19, role: 'button', name: 'Home', x: 30, y: 120, w: 36, h: 36, path: slackTitle() },
    ...SIDEBAR.map((name, i) => ({ n: i + 1, role: 'row', name, x: 200, y: 150 + i * 30, w: 260, h: 24, path: slackTitle() })),
    { n: 20, role: 'button', name: 'Manage my sidebar', x: 200, y: 640, w: 260, h: 24, path: slackTitle() },
    { n: 21, role: 'heading', name: `# ${s.channel}`, x: 620, y: 90, w: 300, h: 24, path: slackTitle() },
    ...[1, 2, 3, 4].map((i) => ({ n: 30 + i, role: 'statictext', name: `${s.channel} message ${i}`, x: 620, y: 200 + i * 100, w: 560, h: 40, path: slackTitle() })),
    { n: 40, role: 'textarea', name: `Message #${s.channel}`, value: '', x: 620, y: 760, w: 560, h: 40, path: slackTitle() },
  ] : [
    // A link whose first word is the request's first word (04:39: "the first email about …" pressed "first time").
    { n: 9, role: 'link', name: 'First time here? Take the tour', x: 600, y: 200, w: 300, h: 24, path: s.mail },
    ...EMAILS.map((name, i) => ({ n: i + 1, role: 'row', name, x: 600, y: 300 + i * 40, w: 800, h: 32, path: s.mail })),
  ]);
  const everywhere = () => [
    { id: 33, pid: 9, app: 'Slack', title: slackTitle(), own: false, desktop: 1, x: 0, y: 25, width: 1200, height: 800 },
    // Chrome's own untitled window, first in the list (the call picked it three times).
    { id: 266650, pid: 7, app: 'Google Chrome', title: '', own: false, desktop: 2, x: 0, y: 0, width: 1200, height: 800 },
    { id: 2, pid: 7, app: 'Google Chrome', title: s.mail, own: false, desktop: 2, x: 0, y: 25, width: 1200, height: 800 },
  ].map((w) => ({ ...w, on_screen: w.desktop === s.desktop && (w.app === s.front || w.app === 'Slack') && w.title !== '' }));
  let seq = 0;
  const ops = {
    healthz: vi.fn(), confirm: vi.fn(), overlay: vi.fn(), stop: vi.fn(),
    observe: vi.fn(async (body: { target_app?: string }) => {
      const app = body.target_app || s.front;
      seq += 1;
      return { ok: true, frame: { seq }, elements: { table_id: `t${seq}`, app, bundle: APPS.find((a) => a.name === app)?.bundle, items: itemsOf(app) }, stopped: null, frames_held: null };
    }),
    act: vi.fn(async (body: { commands: { op: string; n?: number; x?: number; y?: number }[] }) => {
      for (const c of body.commands) {
        // el_press on a row is the helper's PressRoute: the row read again, its centre hit-tested (scrolled into view
        // first when something else is there), then a real click. A raw click lands where the read said the row was:
        // a row below the sidebar's fold (`row_below_fold`) is not there, and the click opens nothing.
        const visible = (i: HelperItem) => !(r.world?.row_below_fold && i.name === r.world.row_below_fold);
        const routed = c.op === 'el_press' ? itemsOf(s.front).find((i) => i.n === c.n && i.role === 'row') : undefined;
        const clicked = c.op === 'click' ? itemsOf(s.front).find((i) => Math.abs((c.x ?? 0) - i.x) * 2 <= (i.w ?? 0) && Math.abs((c.y ?? 0) - i.y) * 2 <= (i.h ?? 0)) : undefined;
        const hit = routed ?? (clicked && visible(clicked) ? clicked : undefined);
        // Slack takes an Accessibility press on a row as done and does nothing; a real click opens it.
        if (hit && pointerOpens && s.front === 'Slack' && hit.role === 'row') s.channel = String(hit.name);
        if (hit && s.front === 'Google Chrome' && hit.role === 'row') s.mail = String(hit.name);
        if (c.op === 'scroll') s.scrolls.push({ x: c.x ?? 0, y: c.y ?? 0 });
      }
      return { ok: true, results: body.commands.map(() => ({ ok: true })) };
    }),
    windows: vi.fn(async () => ({
      frontmost: { app: s.front, pid: pid(s.front), own: false }, pointer: null,
      windows: [{ pid: pid(s.front), app: s.front, title: titleOf(s.front), own: false, x: 0, y: 25, width: 1200, height: 800 }],
      desktops: { current: s.desktop, list: [{ id: 1, number: 1, display: 0, index: 1 }, { id: 2, number: 2, display: 0, index: 2 }] },
      everywhere: everywhere(),
    })),
    desktop: vi.fn(async (input: { op: string; id?: number }) => {
      if (input.op !== 'window') return { ok: false, error: 'unsupported' };
      s.raised.push(Number(input.id));
      const w = everywhere().find((x) => x.id === input.id);
      const from = s.desktop;
      if (!w || w.title === '' || r.world?.go_to_fails) return { ok: false, reason: 'window_not_focused', path: ['a:activate', 'c:raise', 'c:raise_again'], from, to: 2, ms: 1400 };
      s.front = w.app; s.desktop = w.desktop;
      return { ok: true, path: ['a:activate', 'c:raise'], from, to: w.desktop, via: 'activate', raised: true, ms: 400 };
    }),
  };
  const deps: NavDeps = {
    supported: () => true,
    computer: () => ({ ops: ops as unknown as ComputerOps, permissions: () => ({ accessibility: true, screen: true }), dismissConfirm: vi.fn() }),
    v2: directV2((body) => (ops as unknown as ComputerOps).act(body)),
    openPrivacy: vi.fn(), downscale: vi.fn(), pane: () => null, record: null, appName: 'MindsHub Cowork', dryRun: false,
    now: () => Date.now(), pressVerifyMs: 250, apps: { list: async () => APPS }, openApp: vi.fn(async () => 'Opened.'),
  };
  const nav = createComputerNav(deps);
  // The renderer's nav, as host.computerNav reaches main.
  const rendererNav = async (op: string, args: Record<string, unknown> = {}) => {
    if (op === 'plan_given') return nav.planGiven(String(args.app ?? ''));
    if (op === 'run_actions') return nav.runActions(args.actions as RuntimeAction[], String(args.goal_id ?? ''));
    return {};
  };
  return { s, nav, rendererNav };
}

/** One turn of step mode, from the row's pick; with `remembered`, the step before acted in that app. */
async function turn(r: Row) {
  const w = world(r);
  const log = vi.fn();
  const memory = createStepMemory();
  // The step before ran in that app: its place, and the last macro's place, as the memory keeps them.
  if (r.remembered) { memory.place({ app: r.remembered }); memory.set({ last_macro: { macro: 'open_place', params: { name: 'acmehub_daily_stats' }, place: { app: r.remembered } } }); }
  const step = vi.fn<(asked: unknown) => Promise<unknown>>(async () => r.pick);
  const stepTurn = createStepTurns({ nav: w.rendererNav, step, os: 'mac', callSince: () => 1, log, newMemory: () => memory });
  const line = String(await stepTurn(r.goal, r.app, { heard: Array.isArray(r.heard) ? r.heard.join(' ') : r.heard }) ?? '');
  return { ...w, line, log, asked: step.mock.calls[0]?.[0] as { context: { front_app: string; memory: { last_macro: { place?: { app: string } } | null } } } };
}

describe("the owner's calls, 2026-12-22 22:40, 2026-12-23 02:36 and 04:35: end-to-end replays", () => {
  it('has a row for every primitive, every call', () => {
    expect(new Set(ROWS.map((r) => r.primitive))).toEqual(new Set(['press', 'scroll', 'hand_over', 'go_to', 'step_app']));
    expect(new Set(ROWS.map((r) => r.call.slice(-5)))).toEqual(new Set(['22:40', '02:36', '04:35', '05:24']));
  });

  it.each(of('press'))('%s: a press is said only after the screen changed; a row that took the press is clicked', async (_id, r) => {
    const out = await turn(r);
    expect(out.s.channel).toBe(r.expect.channel);
    if (r.expect.line) expect(out.line).toContain(r.expect.line);
    if (r.expect.line_not) expect(out.line).not.toMatch(new RegExp(r.expect.line_not));
  });

  it.each(of('step_app'))("%s: the step acts in the app in front; nothing else is raised unless the person named it", async (_id, r) => {
    const out = await turn(r);
    expect(out.s.raised).toEqual(r.expect.raised);
    expect(out.s.front).toBe(r.expect.front);
    if (r.expect.chrome_title) expect(out.s.mail).toBe(r.expect.chrome_title);
    expect(out.log).toHaveBeenCalledWith(expect.objectContaining({ intent: 'step_app', front: r.front, chosen: r.front }));
    // The picker is told what main sees in front when the step runs, and where the last step ran.
    expect(out.asked.context.front_app).toBe(r.front);
    expect(out.asked.context.memory.last_macro?.place).toEqual({ app: r.remembered });
  });

  it.each(of('scroll'))('%s: a scroll with no pane named goes to the main content, never the sidebar', async (_id, r) => {
    const out = await turn(r);
    expect(out.s.scrolls).toHaveLength(1);
    expect(out.s.scrolls[0].x).toBeGreaterThan(SIDEBAR_RIGHT);
  });

  it.each(of('go_to'))('%s: a go-to picks a real window; a go-to that failed is never "already in front"', async (_id, r) => {
    const w = world(r);
    const out = await w.nav.bringToFront(String(r.app), { settleMs: 50, pollMs: 5, words: r.words });
    expect(w.s.raised).not.toContain(266650);
    if (r.expect.error) expect(out).toEqual({ error: r.expect.error, not_front: true });
    else {
      expect(w.s.raised).toEqual(r.expect.raised);
      expect(out).toMatchObject({ app: { name: r.expect.front } });
    }
  });

  it.each(of('hand_over'))('%s: only words that ask for something are handed over', (_id, r) => {
    const parts = (r.heard as string[]).map((text, i) => ({ text, at: 10 + i }));
    expect(undelegatedRequest(parts, 0)).toBe(r.expect.request);
  });
});
