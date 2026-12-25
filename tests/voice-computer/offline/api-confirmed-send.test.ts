/*
 * The review of #2127 (blocker 3): on the step loop's API path (COWORK_VOICE_LOOP with COWORK_VOICE_COMPUTER_API), a
 * send the person said yes to could never run: the loop parked its question without telling main, so main's own
 * guard held the confirmed call again, forever. This runs the renderer's loop (createStepLoop, api) through main's
 * real computer code (createComputerNav, its computer-api.1 and its guard, nothing mocked between them) on a fake
 * mail app with a Send button (made-up names). The yes lets that one call's Send through, once; without a yes, or
 * with step mode off, main still holds it.
 */
import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error -- the renderer's voice lib is plain JS
import { createStepLoop } from '../../../src/renderer/cowork/lib/voice/stepLoop.js';
import { createComputerNav, type HelperItem, type NavDeps } from '../../../src/main/computer-nav';
import type { ComputerOps } from '../../../src/main/computer-bridge';
import { directV2 } from '../lib/direct-v2';

const TITLE = 'Lunch on Friday - Example Mail';

function mail({ stepMode = true } = {}) {
  // `hold`: a test's pause inside the next read (the read a step's guard checks against).
  const s = { presses: [] as number[], hold: null as null | (() => Promise<void>) };
  const items: HelperItem[] = [
    { n: 1, role: 'textfield', name: 'To', value: 'dana@example.com', x: 300, y: 100, w: 400, h: 24, path: TITLE },
    { n: 2, role: 'button', name: 'Send', x: 100, y: 60, w: 60, h: 24, path: TITLE },
  ];
  let seq = 0;
  const session = {
    frontmost: { app: 'Example Mail', bundle: 'com.example.mail', pid: 7, own: false }, pointer: null,
    running: [{ app: 'Example Mail', bundle: 'com.example.mail', pid: 7 }],
    windows: [{ pid: 7, app: 'Example Mail', title: TITLE, own: false, x: 0, y: 25, width: 1200, height: 800 }],
    desktops: { current: 1, list: [{ id: 1, number: 1, display: 1, index: 1 }] },
    everywhere: [{ id: 70, pid: 7, app: 'Example Mail', title: TITLE, own: false, desktop: 1, x: 0, y: 25, width: 1200, height: 800, on_screen: true }],
  };
  const ops = {
    healthz: vi.fn(), confirm: vi.fn(), overlay: vi.fn(), stop: vi.fn(),
    observe: vi.fn(async () => { const hold = s.hold; s.hold = null; if (hold) await hold(); seq += 1; return { ok: true, frame: { seq }, elements: { table_id: `t${seq}`, app: 'Example Mail', bundle: 'com.example.mail', items }, stopped: null, frames_held: null }; }),
    act: vi.fn(async (body: { commands: { op: string; n?: number }[] }) => {
      for (const c of body.commands) if (c.op === 'el_press' && typeof c.n === 'number') s.presses.push(c.n);
      return { ok: true, results: body.commands.map(() => ({ ok: true })) };
    }),
    windows: vi.fn(async () => session),
    mapWindow: vi.fn(async () => ({
      window_title: TITLE, menus: [],
      nodes: [
        { k: ['window'], p: -1, role: 'AXWindow', title: TITLE, frame: [0, 25, 1200, 800] },
        { k: ['window', 'textfield:to'], p: 0, role: 'AXTextField', label: 'To', value: 'dana@example.com', frame: [100, 88, 400, 24] },
        { k: ['window', 'button:send'], p: 0, role: 'AXButton', title: 'Send', frame: [70, 48, 60, 24], actions: ['AXPress'] },
      ],
    })),
    desktop: vi.fn(async () => ({ ok: false, error: 'unsupported' })),
  };
  const deps: NavDeps = {
    supported: () => true,
    computer: () => ({ ops: ops as unknown as ComputerOps, permissions: () => ({ accessibility: true, screen: true }), dismissConfirm: vi.fn() }),
    openPrivacy: vi.fn(), downscale: vi.fn(), pane: () => null, record: null, appName: 'Cowork', dryRun: false,
    now: () => Date.now(), askBefore: () => ({ delete: true, buy: false, send: true }), voiceStepMode: () => stepMode,
    v2: directV2((body) => (ops as unknown as ComputerOps).act(body)),
  };
  const nav = createComputerNav(deps);
  // The renderer's ops, as registerComputerNav routes them (no guard of main's stubbed).
  const rendererNav = async (op: string, args: Record<string, unknown> = {}) => {
    if (op === 'map') return nav.map(2, false);
    if (op === 'api_call') return nav.apiCall(args.call as never, args.confirmed === true);
    if (op === 'api_ask') return nav.noteAskedCall(args.call as never);
    if (op === 'voice_ask') return nav.askSpoken(String(args.target ?? ''));
    if (op === 'confirm_spoken') return nav.confirmSpoken();
    return {};
  };
  return { s, nav, rendererNav };
}

async function sendRef(nav: ReturnType<typeof createComputerNav>): Promise<string> {
  const got = await nav.map(2, false) as { map?: { window?: { elements?: { ref: string; label?: string }[] } } };
  const ref = got.map?.window?.elements?.find((e) => e.label === 'Send')?.ref;
  if (!ref) throw new Error('no Send in the map');
  return ref;
}

describe('the step loop API path: a confirmed Send runs through main\'s own guard (review of #2127, blocker 3)', () => {
  it('asked first; after the yes, the server\'s confirmed call presses Send once', async () => {
    const w = mail();
    const send = { tool: 'click', args: { element: await sendRef(w.nav) } };
    const replies = [{ call: send, by: 'decisions' }, { call: send, by: 'confirmed' }, { call: { tool: 'answer', args: { text: 'Sent it.' } }, by: 'decisions' }];
    const loop = createStepLoop({ nav: w.rendererNav, next: vi.fn(async () => replies.shift()), api: true });
    const asked = String(await loop.run('send the lunch email'));
    expect(asked).toMatch(/Send/);
    expect(w.s.presses).toEqual([]);
    expect(await loop.answer('yes')).toBe('Sent it.');
    expect(w.s.presses).toEqual([2]);
  });

  // The server's own ask tool (main never asked): the loop tells main of the question as it puts it, so the yes counts.
  it("the server's ask about a send: told to main as it is put, so the confirmed call presses Send once", async () => {
    const w = mail();
    const send = { tool: 'click', args: { element: await sendRef(w.nav) } };
    const replies = [{ call: { tool: 'ask', args: { question: 'Send the lunch email to Dana?', confirm: send } }, by: 'decisions' }, { call: send, by: 'confirmed' }, { call: { tool: 'answer', args: { text: 'Sent it.' } }, by: 'decisions' }];
    const loop = createStepLoop({ nav: w.rendererNav, next: vi.fn(async () => replies.shift()), api: true });
    expect(String(await loop.run('send the lunch email'))).toBe('Send the lunch email to Dana?');
    expect(await loop.answer('yes')).toBe('Sent it.');
    expect(w.s.presses).toEqual([2]);
  });

  it('main still holds Send for a call not confirmed, and with step mode off even when confirmed', async () => {
    const on = mail();
    const call = { tool: 'click', args: { element: await sendRef(on.nav) } };
    expect(await on.nav.apiCall(call as never, false)).toMatchObject({ ask: expect.any(String) });
    expect(on.s.presses).toEqual([]);
    // The confirmed call (asked about above) gets one pass, used up by that call: the next unconfirmed one is held.
    await on.nav.apiCall(call as never, true);
    expect(on.s.presses).toEqual([2]);
    expect(await on.nav.apiCall(call as never, false)).toMatchObject({ ask: expect.any(String) });
    expect(on.s.presses).toEqual([2]);
    // A yes to a call never asked about is no yes: held, and asked.
    const fresh = mail();
    const freshCall = { tool: 'click', args: { element: await sendRef(fresh.nav) } };
    expect(await fresh.nav.apiCall(freshCall as never, true)).toMatchObject({ ask: expect.any(String) });
    expect(fresh.s.presses).toEqual([]);
    const off = mail({ stepMode: false });
    const offCall = { tool: 'click', args: { element: await sendRef(off.nav) } };
    expect(await off.nav.apiCall(offCall as never, false)).toMatchObject({ ask: expect.any(String) });
    expect(await off.nav.apiCall(offCall as never, true)).toMatchObject({ ask: expect.any(String) });
    expect(off.s.presses).toEqual([]);
  });

  // The pass is the confirmed call's own: a guarded press that something else sends meanwhile (Anton's lane, a step
  // from the window) is still held, and the confirmed call still presses its Send.
  it("a guarded press from outside the confirmed call can't use its pass", async () => {
    const w = mail();
    const call = { tool: 'click', args: { element: await sendRef(w.nav) } };
    expect(await w.nav.apiCall(call as never, false)).toMatchObject({ ask: expect.any(String) });
    // The confirmed call pauses in its read, its pass live; meanwhile a press of Send comes from elsewhere.
    let reached = (): void => {};
    let go = (): void => {};
    const atRead = new Promise<void>((done) => { reached = done; });
    w.s.hold = () => { reached(); return new Promise<void>((done) => { go = done; }); };
    const confirmed = w.nav.apiCall(call as never, true);
    await atRead;
    const seen = (await w.nav.observe('Example Mail')).observation as { frame: { seq: number }; elements: { table_id: string } };
    const outside = await w.nav.actBody({ table_id: seen.elements.table_id, frame_seq: seen.frame.seq, commands: [{ op: 'el_press', n: 2 }] });
    expect(outside).toMatchObject({ ask: 'Send' });
    expect(w.s.presses).toEqual([]);
    go();
    expect(await confirmed).not.toHaveProperty('ask');
    expect(w.s.presses).toEqual([2]);
  });
});
