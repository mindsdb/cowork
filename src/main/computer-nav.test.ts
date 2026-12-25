import { describe, expect, it, vi } from 'vitest';
import {
  callLogPath,
  CONFIRM_COUNTDOWN_S,
  CONTROL_OFF,
  createComputerNav,
  DEV_TEXT_MAX,
  devTextRow,
  frameSize,
  needsAccessibility,
  needsScreen,
  ownWindowMayShowSecret,
  pointedAt,
  paneTable,
  registerComputerNav,
  screenContext,
  STOPPED,
  type HelperItem,
  ELEVATED,
  heldMessage,
  type NavDeps,
} from './computer-nav';
import type { PageSnapshot } from '../shared/browser-contract';
import { ComputerError } from '../shared/computer-contract';
import { runningApps } from './computer-screen';
import { createFocusHistory, fastFailure, scrollPoints } from './computer-nav';
import WINDOWS_SAMPLE from './__fixtures__/computer-contract/windows.json';
import type { ComputerOps } from './computer-bridge';
import { readFileSync } from 'fs';
import * as path from 'path';
import { parseStartApps, WINDOWS_APP_MATCH } from './computer-platform-win32';
import { createResultStore } from './computer-results';
import { directV2 } from '../../tests/voice-computer/lib/direct-v2';

describe('frameSize', () => {
  it('fits the longest side to 768 and keeps the aspect', () => {
    expect(frameSize(2880, 1800)).toEqual({ width: 768, height: 480 });
    expect(frameSize(1800, 2880)).toEqual({ width: 480, height: 768 });
  });
  it('leaves a small frame alone', () => {
    expect(frameSize(600, 400)).toEqual({ width: 600, height: 400 });
  });
  it('keeps each side at least 280 when the longest side allows it', () => {
    expect(frameSize(3000, 600)).toEqual({ width: 768, height: 154 });
    expect(frameSize(1400, 500)).toEqual({ width: 768, height: 274 });
    expect(frameSize(500, 200)).toEqual({ width: 700, height: 280 });
  });
  it('answers nothing for an empty frame', () => {
    expect(frameSize(0, 100)).toEqual({ width: 0, height: 0 });
  });
});


const TABLE: HelperItem[] = [
  { n: 1, role: 'searchfield', name: 'Search', value: '', enabled: true, layer: null, dialog: null, x: 100, y: 40, w: 200, h: 22, path: 'Zoom Workplace > Top' },
  { n: 2, role: 'button', name: 'Meet', value: null, enabled: true, layer: null, dialog: null, x: 300, y: 200, w: 60, h: 30, path: 'Zoom Workplace' },
  { n: 3, role: 'button', name: 'Contacts', value: null, enabled: true, layer: null, dialog: null, x: 400, y: 200, w: 60, h: 30, path: 'Zoom Workplace' },
];
const OBSERVED = {
  ok: true,
  frame: { seq: 9, captured_at: 1, width: 1512, height: 982, display: 1, changed: true, changed_rect: null, jpeg_b64: null },
  elements: { table_id: 't9', truncated: false, app: 'zoom.us', bundle: 'us.zoom.xos', pid: 4242, items: TABLE },
  frontmost: { app: 'zoom.us', bundle: 'us.zoom.xos', pid: 4242 }, pointer: null, frames_held: null, stopped: null,
};

type Ops = { [K in 'healthz' | 'observe' | 'act' | 'confirm' | 'overlay' | 'stop' | 'windows']: ReturnType<typeof vi.fn> };
function navDeps(overrides: Partial<NavDeps> = {}, perms = { accessibility: true, screen: true }) {
  let t = 1000;
  const ops: Ops = {
    healthz: vi.fn(),
    observe: vi.fn(async (body: Record<string, unknown>) => (body.window
      ? { ...OBSERVED, frame: { ...OBSERVED.frame, seq: 10, width: 768, height: 499, jpeg_b64: 'QUJD' }, elements: null }
      : OBSERVED)),
    act: vi.fn(async (body: { commands: unknown[] }) => ({ ok: true, results: body.commands.map((_, i) => ({ i, ok: true })), stopped: null, last_seq: 9 })),
    confirm: vi.fn(async () => ({ ok: true, approved: true, reason: 'approve' })),
    overlay: vi.fn(),
    stop: vi.fn(),
    // A helper from before contract v1.4 has no window list.
    windows: vi.fn(async (): Promise<Record<string, unknown>> => { throw new Error('unknown method windows'); }),
  };
  const dismissConfirm = vi.fn();
  const openPrivacy = vi.fn();
  const deps: NavDeps = {
    supported: () => true,
    computer: () => ({ ops: ops as unknown as ComputerOps, permissions: () => perms, dismissConfirm }),
    openPrivacy,
    downscale: vi.fn(async (_image, size) => ({ base64: 'QUJD', ...size(2880, 1800) })),
    pane: () => null,
    record: null,
    appName: 'MindsHub Cowork',
    dryRun: false,
    now: () => { t += 5; return t; },
    v2: directV2((body) => (ops as unknown as ComputerOps).act(body)),
    ...overrides,
  };
  return { deps, ops, dismissConfirm, openPrivacy };
}

describe('createComputerNav: observe', () => {
  it("answers the helper's element table, no capture, as /decide takes it, with the window's title", async () => {
    const { deps, ops } = navDeps();
    const read = await createComputerNav(deps).observe('zoom.us');
    expect(ops.observe).toHaveBeenCalledWith({ frame: false, elements: true, keep_stop: true, target_app: 'zoom.us' });
    expect(read).toEqual({
      observation: { ...OBSERVED, elements: { ...OBSERVED.elements, items: TABLE.map((i) => ({ ...i, value: i.value ?? '' })) } },
      window_title: 'Zoom Workplace', read_ms: 5,
    });
  });

  it("clips names and values, and never sends a secret field's value", async () => {
    const { deps, ops } = navDeps();
    const long = 'x'.repeat(300);
    ops.observe.mockResolvedValueOnce({ ...OBSERVED, elements: { ...OBSERVED.elements, items: [
      { ...TABLE[0], name: long, value: long }, { ...TABLE[1], role: 'securetextfield', secure: true, value: 'hunter2' },
    ] } });
    const items = ((await createComputerNav(deps).observe('zoom.us')).observation?.elements as { items: HelperItem[] }).items;
    expect(items[0].name).toHaveLength(120);
    expect(items[0].value).toHaveLength(80);
    expect(items[1].value).toBe('');
  });

  it('reads the front app when none is named', async () => {
    const { deps, ops } = navDeps();
    await createComputerNav(deps).observe('');
    expect(ops.observe).toHaveBeenCalledWith({ frame: false, elements: true, keep_stop: true });
  });

  it('says an app that is not running is not open, though the helper read the front one', async () => {
    const { deps } = navDeps();
    expect((await createComputerNav(deps).observe('Notes')).error).toBe("Notes isn't open.");
    expect((await createComputerNav(deps).observe('us.zoom.xos')).observation).toBeTruthy();
  });

  it('says an app with nothing on screen has no window', async () => {
    const { deps, ops } = navDeps();
    ops.observe.mockResolvedValueOnce({ ...OBSERVED, elements: { ...OBSERVED.elements, items: [] } });
    expect((await createComputerNav(deps).observe('zoom.us')).error).toBe('zoom.us has no window open.');
  });

  it('with Computer control off says where to turn it on', async () => {
    const { deps } = navDeps({ computer: () => null });
    expect((await createComputerNav(deps).observe('zoom.us')).error).toBe(CONTROL_OFF);
  });

  it('without Accessibility opens its settings and says how to grant it', async () => {
    const { deps, ops, openPrivacy } = navDeps({}, { accessibility: false, screen: true });
    expect((await createComputerNav(deps).observe('')).error).toBe(needsAccessibility('MindsHub Cowork'));
    expect(openPrivacy).toHaveBeenCalledWith('accessibility');
    expect(ops.observe).not.toHaveBeenCalled();
  });

  it('a helper that finds Accessibility off says the same', async () => {
    const { deps, ops, openPrivacy } = navDeps();
    ops.observe.mockResolvedValueOnce({ ...OBSERVED, frame: null, elements: null, frames_held: { reason: 'accessibility_off', since: 1 } });
    expect((await createComputerNav(deps).observe('')).error).toBe(needsAccessibility('MindsHub Cowork'));
    ops.observe.mockRejectedValueOnce(new ComputerError('permission_missing', 'off'));
    expect((await createComputerNav(deps).observe('')).error).toBe(needsAccessibility('MindsHub Cowork'));
    expect(openPrivacy).toHaveBeenCalledTimes(2);
  });

  it('is only for a Mac', async () => {
    expect((await createComputerNav(navDeps({ supported: () => false }).deps).observe('')).error).toMatch(/on a Mac or a PC/);
  });

  it("with `window`, captures the app last read alone, at most 768 px", async () => {
    const { deps, ops } = navDeps();
    const nav = createComputerNav(deps);
    await nav.observe('zoom.us');
    const shot = await nav.observe('', true);
    expect((shot.observation?.frame as { jpeg_b64: string }).jpeg_b64).toBe('QUJD');
    expect(ops.observe).toHaveBeenLastCalledWith({ window: true, elements: false, max_edge: 768, keep_stop: true, target_app: 'zoom.us' });
  });

  it('looks at nothing while a password field is on screen', async () => {
    const { deps, ops } = navDeps();
    const nav = createComputerNav(deps);
    ops.observe.mockResolvedValueOnce({ ...OBSERVED, frame: null, elements: null, frames_held: { reason: 'password_field_unbounded', since: 1 } });
    expect((await nav.observe('zoom.us', true)).error).toBe("A password field is on screen, so I won't look at it.");
  });

  it('without Screen Recording opens its settings and says how to grant it, unless asked quietly', async () => {
    const { deps, ops, openPrivacy } = navDeps({}, { accessibility: true, screen: false });
    const nav = createComputerNav(deps);
    expect(await nav.observe('zoom.us', true, true)).toEqual({ error: needsScreen('MindsHub Cowork') });
    expect(openPrivacy).not.toHaveBeenCalled();
    expect(await nav.observe('zoom.us', true)).toEqual({ error: needsScreen('MindsHub Cowork') });
    expect(openPrivacy).toHaveBeenCalledWith('screen');
    expect(ops.observe).not.toHaveBeenCalled();
  });
});

describe('createComputerNav: act_body', () => {
  const body = (commands: unknown[], table = 't9') => ({ frame_seq: 9, table_id: table, commands });

  it('a pop-up option opens its menu with a press that names the read (live eval: no frame_seq, the contract refused it)', async () => {
    const { deps, ops } = navDeps();
    const nav = createComputerNav(deps);
    await nav.observe('zoom.us');
    expect(await nav.selectOption(3, 'Team')).toEqual({ error: "There's no Team option." });
    expect(ops.act).toHaveBeenCalledWith(body([{ op: 'el_press', n: 3 }]));
    // The menu it opened is closed again: no option by that name.
    expect(ops.act).toHaveBeenLastCalledWith(expect.objectContaining({ commands: [{ op: 'press', keys: ['escape'] }] }));
  });
  it('runs the body /decide answered on the table last read', async () => {
    const { deps, ops } = navDeps();
    const nav = createComputerNav(deps);
    expect(await nav.actBody(body([{ op: 'el_press', n: 3 }]))).toEqual({ error: 'The window changed before I could act.' });
    await nav.observe('zoom.us');
    expect(await nav.actBody(body([{ op: 'el_press', n: 3 }]))).toEqual({ ok: true, label: 'Contacts', results: [{ i: 0, ok: true }] });
    expect(ops.act).toHaveBeenLastCalledWith(body([{ op: 'el_press', n: 3 }]));
    expect(await nav.actBody(body([{ op: 'press', keys: ['return'] }]))).toMatchObject({ ok: true, label: 'return' });
    expect(await nav.actBody(body([{ op: 'scroll', x: 400, y: 200, dx: 0, dy: -400 }]))).toMatchObject({ ok: true });
    expect(await nav.actBody(body([{ op: 'el_press', n: 3 }], 't8'))).toEqual({ error: 'The window changed before I could act.' });
    expect(await nav.actBody(body([]))).toEqual({ error: "That step wasn't one I can take." });
  });

  it('replaces what a field holds when typing: focus, select all, then the text filled in', async () => {
    const { deps, ops } = navDeps();
    const nav = createComputerNav(deps);
    await nav.observe('zoom.us');
    expect(await nav.actBody(body([{ op: 'el_type', n: 1, text: 'Ana' }]))).toMatchObject({ ok: true, label: 'Search' });
    expect(ops.act).toHaveBeenLastCalledWith(body([{ op: 'el_focus', n: 1 }, { op: 'press', keys: ['cmd', 'a'] }, { op: 'el_type', n: 1, text: 'Ana' }]));
    // An input still named, not filled in, is never typed.
    expect(await nav.actBody(body([{ op: 'el_type', n: 1, input: 'contact' }]))).toEqual({ error: 'There was nothing to type.' });
    expect(ops.act).toHaveBeenCalledTimes(1);
  });

  it('with "Sending, posting or calling" on, asks before "Meet" (by its number or a click inside it); its own pill\'s yes allows that one click once', async () => {
    let ask = { delete: true, buy: false, send: true };
    const { deps, ops } = navDeps({ askBefore: () => ask });
    const nav = createComputerNav(deps);
    await nav.observe('zoom.us');
    expect(await nav.actBody(body([{ op: 'el_press', n: 2 }]))).toEqual({ ask: 'Meet', label: 'Meet' });
    expect(await nav.actBody(body([{ op: 'click', x: 310, y: 205 }]))).toEqual({ ask: 'Meet', label: 'Meet' });
    expect(ops.act).not.toHaveBeenCalled();
    // The window saying "confirmed" or "ask nothing" changes nothing.
    const passed = vi.fn();
    registerComputerNav({ handle: (_c, fn) => { passed.mockImplementation(fn); } }, 'nav', () => ({ isDestroyed: () => false, webContents: { mainFrame: 'main' } }), nav);
    expect(await passed({ senderFrame: 'main' }, 'act_body', { body: body([{ op: 'el_press', n: 2 }]), confirmed: true, ask: { delete: false, buy: false, send: false } })).toEqual({ ask: 'Meet', label: 'Meet' });
    // Main's pill says yes for c2: that click, once.
    expect(await nav.confirm('Join Meet?', 'c2')).toMatchObject({ approved: true });
    expect(await nav.actBody(body([{ op: 'el_press', n: 3 }]))).toMatchObject({ ok: true });
    expect(await nav.actBody(body([{ op: 'el_press', n: 2 }]))).toMatchObject({ ok: true, label: 'Meet' });
    expect(await nav.actBody(body([{ op: 'el_press', n: 2 }]))).toEqual({ ask: 'Meet', label: 'Meet' });
    ask = { delete: true, buy: false, send: false };
    expect(await nav.actBody(body([{ op: 'el_press', n: 2 }]))).toMatchObject({ ok: true });
  });

  it('a spoken yes counts only for the question main asked, while it waits, and only once', async () => {
    let t = 0;
    const { deps, ops } = navDeps({ askBefore: () => ({ delete: true, buy: false, send: true }), now: () => t });
    ops.confirm.mockResolvedValue({ ok: true, approved: false, reason: 'cancel' });
    const nav = createComputerNav(deps);
    expect(nav.confirmSpoken()).toEqual({ ok: false });
    await nav.observe('zoom.us');
    await nav.confirm('Join Meet?', 'c2');
    expect(nav.confirmSpoken()).toEqual({ ok: true });
    expect(nav.confirmSpoken()).toEqual({ ok: false });
    expect(await nav.actBody(body([{ op: 'el_press', n: 2 }]))).toMatchObject({ ok: true });
    await nav.confirm('Join Meet?', 'c2');
    t += 60_000;
    expect(nav.confirmSpoken()).toEqual({ ok: false });
    // A pill that ran out or got Esc leaves nothing to approve.
    ops.confirm.mockResolvedValueOnce({ ok: true, approved: false, reason: 'timeout' });
    await nav.confirm('Join Meet?', 'c2');
    expect(nav.confirmSpoken()).toEqual({ ok: false });
  });

  it('step-by-step voice: its spoken question about a send is the one confirmation, no pill (step mode only, a send control only)', async () => {
    let t = 0;
    let stepMode = true;
    const { deps, ops } = navDeps({ askBefore: () => ({ delete: true, buy: false, send: true }), now: () => t, voiceStepMode: () => stepMode });
    const nav = createComputerNav(deps);
    await nav.observe('zoom.us');
    // Asked out loud about "Meet" (c2): the spoken yes lets that press through once, and no pill came up.
    expect(nav.askSpoken('c2')).toEqual({ ok: true });
    expect(nav.confirmSpoken()).toEqual({ ok: true });
    // The step reads the window again before it presses: the yes still holds for that Send control.
    await nav.observe('zoom.us');
    expect(await nav.actBody(body([{ op: 'el_press', n: 2 }]))).toMatchObject({ ok: true, label: 'Meet' });
    expect(ops.confirm).not.toHaveBeenCalled();
    expect(await nav.actBody(body([{ op: 'el_press', n: 2 }]))).toEqual({ ask: 'Meet', label: 'Meet' });
    // Not a send control, a question that ran out, or step mode off: nothing to approve.
    expect(nav.askSpoken('c3')).toEqual({ ok: false });
    expect(nav.askSpoken('c2')).toEqual({ ok: true });
    t += 61_000;
    expect(nav.confirmSpoken()).toEqual({ ok: false });
    stepMode = false;
    expect(nav.askSpoken('c2')).toEqual({ ok: false });
    expect(nav.confirmSpoken()).toEqual({ ok: false });
  });

  it('a spoken yes holds for the element asked about only: another control with the same label elsewhere is asked again (the review of #2127)', async () => {
    const { deps, ops } = navDeps({ askBefore: () => ({ delete: true, buy: false, send: true }), now: () => 0, voiceStepMode: () => true });
    const nav = createComputerNav(deps);
    await nav.observe('zoom.us');
    expect(nav.askSpoken('c2')).toEqual({ ok: true });
    expect(nav.confirmSpoken()).toEqual({ ok: true });
    // The next read shows a "Meet" button somewhere else (another row's): not the one asked about.
    ops.observe.mockResolvedValueOnce({ ...OBSERVED, elements: { ...OBSERVED.elements, items: TABLE.map((i) => (i.n === 2 ? { ...i, y: 600 } : i)) } } as never);
    await nav.observe('zoom.us');
    expect(await nav.actBody(body([{ op: 'el_press', n: 2 }]))).toEqual({ ask: 'Meet', label: 'Meet' });
    // Moved a little (a re-layout): still the one asked about.
    ops.observe.mockResolvedValueOnce({ ...OBSERVED, elements: { ...OBSERVED.elements, items: TABLE.map((i) => (i.n === 2 ? { ...i, y: 220 } : i)) } } as never);
    await nav.observe('zoom.us');
    expect(await nav.actBody(body([{ op: 'el_press', n: 2 }]))).toMatchObject({ ok: true, label: 'Meet' });
  });

  it('Return in a chat app\'s message box is a send: with sending asking, it stops and asks about what the box shows', async () => {
    const t = 0;
    let send = true;
    let stepMode = true;
    const { deps, ops } = navDeps({ askBefore: () => ({ delete: true, buy: false, send }), now: () => t, voiceStepMode: () => stepMode });
    const box = { n: 7, role: 'textarea', name: 'Message #general', value: 'see you at 3', enabled: true, layer: null, dialog: null, x: 600, y: 700, w: 400, h: 40, path: 'Slack', focused: true };
    ops.observe.mockResolvedValue({ ...OBSERVED, elements: { ...OBSERVED.elements, app: 'Slack', items: [...TABLE, box] } } as never);
    const nav = createComputerNav(deps);
    await nav.observe('Slack');
    const enter = body([{ op: 'press', keys: ['return'] }]);
    expect(await nav.actBody(enter)).toEqual({ ask: 'Send "see you at 3"', label: 'Message #general', target: 'c7' });
    expect(await nav.actBody(body([{ op: 'press', keys: ['cmd', 'return'] }]))).toMatchObject({ ask: 'Send "see you at 3"' });
    // A new line (shift+Return) isn't a send; nor is Return with sending not asking.
    expect(await nav.actBody(body([{ op: 'press', keys: ['shift', 'return'] }]))).toMatchObject({ ok: true });
    send = false;
    expect(await nav.actBody(enter)).toMatchObject({ ok: true });
    send = true;
    // The pill's yes (or step mode's spoken one) for that box lets one Return through.
    expect(await nav.confirm('Send it?', 'c7')).toMatchObject({ approved: true });
    expect(await nav.actBody(enter)).toMatchObject({ ok: true });
    expect(await nav.actBody(enter)).toMatchObject({ ask: 'Send "see you at 3"' });
    expect(nav.askSpoken('c7')).toEqual({ ok: true });
    expect(nav.confirmSpoken()).toEqual({ ok: true });
    expect(await nav.actBody(enter)).toMatchObject({ ok: true });
    stepMode = false;
    expect(nav.askSpoken('c7')).toEqual({ ok: false });
  });

  it('a mail app sends on cmd+Return, not Return; another app\'s Return is never a send', async () => {
    const { deps, ops } = navDeps({ askBefore: () => ({ delete: true, buy: false, send: true }) });
    const body2 = { n: 7, role: 'textarea', name: 'Message Body', value: 'Hi Dana', enabled: true, layer: null, dialog: null, x: 600, y: 700, w: 400, h: 200, path: 'Mail', focused: true };
    ops.observe.mockResolvedValue({ ...OBSERVED, elements: { ...OBSERVED.elements, app: 'Mail', items: [...TABLE, body2] } } as never);
    const nav = createComputerNav(deps);
    await nav.observe('Mail');
    expect(await nav.actBody(body([{ op: 'press', keys: ['return'] }]))).toMatchObject({ ok: true });
    expect(await nav.actBody(body([{ op: 'press', keys: ['cmd', 'return'] }]))).toMatchObject({ ask: 'Send "Hi Dana"' });
    ops.observe.mockResolvedValue({ ...OBSERVED, elements: { ...OBSERVED.elements, app: 'TextEdit', items: [...TABLE, { ...body2, path: 'TextEdit' }] } } as never);
    await nav.observe('TextEdit');
    expect(await nav.actBody(body([{ op: 'press', keys: ['cmd', 'return'] }]))).toMatchObject({ ok: true });
  });

  it('web mail in a browser sends on cmd+Return too, known by its window title; another page in the browser never', async () => {
    const { deps, ops } = navDeps({ askBefore: () => ({ delete: true, buy: false, send: true }) });
    const gmail = 'Inbox (3) – dana@example.com – Gmail';
    const page = (title: string) => [
      { n: 3, role: 'button', name: 'Send', value: null, enabled: true, layer: null, dialog: null, x: 600, y: 900, w: 60, h: 30, path: `${title} > New Message` },
      { n: 7, role: 'textarea', name: 'Message Body', value: 'Friday works', enabled: true, layer: null, dialog: null, x: 600, y: 700, w: 400, h: 200, path: `${title} > New Message`, focused: true },
    ];
    ops.observe.mockResolvedValue({ ...OBSERVED, elements: { ...OBSERVED.elements, app: 'Google Chrome', items: page(gmail) } } as never);
    const nav = createComputerNav(deps);
    await nav.observe('Google Chrome');
    expect(await nav.actBody(body([{ op: 'press', keys: ['return'] }]))).toMatchObject({ ok: true });
    expect(await nav.actBody(body([{ op: 'press', keys: ['cmd', 'return'] }]))).toEqual({ ask: 'Send "Friday works"', label: 'Message Body', target: 'c7' });
    ops.observe.mockResolvedValue({ ...OBSERVED, elements: { ...OBSERVED.elements, app: 'Google Chrome', items: page('Notes – Example Docs') } } as never);
    await nav.observe('Google Chrome');
    expect(await nav.actBody(body([{ op: 'press', keys: ['cmd', 'return'] }]))).toMatchObject({ ok: true });
  });

  // ENG-5836: the step goes to v2's runtime (each command checked first) and the stop kills it.
  it('runs the step through v2, hands it each read table, and stops it on the person\'s stop', async () => {
    const v2 = { act: vi.fn(async () => ({ results: [{ ok: true }] })), noteElements: vi.fn(), kill: vi.fn(() => ({ ok: true as const })), stop: vi.fn(), running: () => true };
    const { deps, ops } = navDeps({ v2, askBefore: () => ({ delete: true, buy: false, send: false }) });
    const nav = createComputerNav(deps);
    await nav.observe('zoom.us');
    expect(v2.noteElements).toHaveBeenCalledWith(expect.objectContaining({ table_id: 't9' }));
    expect(await nav.actBody(body([{ op: 'el_press', n: 2 }]))).toMatchObject({ ok: true, label: 'Meet' });
    expect(v2.act).toHaveBeenCalledWith(expect.objectContaining({ table_id: 't9', commands: [{ op: 'el_press', n: 2 }] }));
    expect(ops.act).not.toHaveBeenCalled();
    expect(nav.stopActions()).toEqual({ ok: true });
    expect(v2.kill).toHaveBeenCalled();
    expect(createComputerNav(navDeps().deps).stopActions()).toEqual({ ok: true });
  });

  it('by default asks before "Meet" (a call: sending asks) and "Move to Trash"; with sending off presses "Meet", with deleting off the other', async () => {
    expect(createComputerNav(navDeps().deps).askBefore()).toEqual({ delete: true, buy: false, send: true });
    let ask = { delete: true, buy: false, send: false };
    const { deps, ops } = navDeps({ askBefore: () => ask });
    ops.observe.mockResolvedValue({ ...OBSERVED, elements: { ...OBSERVED.elements, items: [...TABLE, { ...TABLE[2], n: 4, name: 'Move to Trash', x: 500 }] } });
    const nav = createComputerNav(deps);
    await nav.observe('zoom.us');
    expect(await nav.actBody(body([{ op: 'el_press', n: 2 }]))).toMatchObject({ ok: true, label: 'Meet' });
    expect(await nav.actBody(body([{ op: 'el_press', n: 4 }]))).toEqual({ ask: 'Move to Trash', label: 'Move to Trash' });
    ask = { delete: false, buy: false, send: false };
    expect(await nav.actBody(body([{ op: 'el_press', n: 4 }]))).toMatchObject({ ok: true });
  });

  it('refuses a press on nothing in the table: a missing item or a click outside every control', async () => {
    const { deps, ops } = navDeps();
    const nav = createComputerNav(deps);
    await nav.observe('zoom.us');
    expect(await nav.actBody(body([{ op: 'el_press', n: 99 }]))).toEqual({ error: 'The window changed before I could act.' });
    expect(await nav.actBody(body([{ op: 'click', x: 5000, y: 5000 }]))).toEqual({ error: 'The window changed before I could act.' });
    expect(ops.act).not.toHaveBeenCalled();
  });

  it('in a dry run stops a risky press even when approved', async () => {
    const { deps, ops } = navDeps({ dryRun: true });
    const nav = createComputerNav(deps);
    await nav.observe('zoom.us');
    await nav.confirm('Join Meet?', 'c2');
    expect(await nav.actBody(body([{ op: 'el_press', n: 2 }]))).toEqual({ dryRun: true, label: 'Meet' });
    expect(ops.act).not.toHaveBeenCalled();
  });

  it('says a changed window, a stop or a failure in words', async () => {
    const { deps, ops } = navDeps();
    const nav = createComputerNav(deps);
    await nav.observe('zoom.us');
    ops.act.mockResolvedValueOnce({ ok: true, results: [{ i: 0, ok: false, error: 'stale_target' }], stopped: null });
    expect(await nav.actBody(body([{ op: 'el_press', n: 3 }]))).toMatchObject({ error: 'The window changed before I could act.', label: 'Contacts' });
    ops.act.mockResolvedValueOnce({ ok: true, results: [{ i: 0, ok: false, error: 'stopped' }], stopped: 'escape' });
    expect(await nav.actBody(body([{ op: 'el_press', n: 3 }]))).toMatchObject({ error: 'Stopped by the person.' });
    ops.act.mockRejectedValueOnce(new ComputerError('bad_command', 'no'));
    expect(await nav.actBody(body([{ op: 'el_press', n: 3 }]))).toMatchObject({ error: "That step wasn't one I can take." });
    ops.act.mockRejectedValueOnce(new Error('helper gone'));
    expect(await nav.actBody(body([{ op: 'el_press', n: 3 }]))).toMatchObject({ error: "That didn't work." });
    // The helper couldn't bring the table's app to the front (owner retest: Slack stayed behind Cowork).
    ops.act.mockResolvedValueOnce({ ok: true, results: [{ i: 0, ok: false, error: 'not_front', message: "I couldn't bring Slack to the front." }], stopped: null });
    expect(await nav.actBody(body([{ op: 'el_press', n: 3 }]))).toMatchObject({ error: "I couldn't bring Slack to the front.", notFront: true });
    ops.act.mockResolvedValueOnce({ ok: true, results: [{ i: 0, ok: false, error: 'not_front', message: 'anything else' }], stopped: null });
    expect(await nav.actBody(body([{ op: 'el_press', n: 3 }]))).toMatchObject({ error: "I couldn't bring the app to the front.", notFront: true });
    // The helper's own reason goes with the code (ENG-5836, the owner's 18:33 call).
    ops.act.mockResolvedValueOnce({ ok: true, results: [{ i: 0, ok: false, error: 'off_screen', message: 'the row is below the fold' }], stopped: null });
    expect(await nav.actBody(body([{ op: 'el_press', n: 3 }]))).toMatchObject({ error: "That isn't on screen: the row is below the fold.", code: 'off_screen' });
  });
});

describe('createComputerNav: the pill and the recording', () => {
  it("shows the helper's confirm pill beside the control, and closes it", async () => {
    const { deps, ops, dismissConfirm } = navDeps();
    const nav = createComputerNav(deps);
    await nav.observe('zoom.us');
    expect(await nav.confirm('click "Meet" in zoom.us', 'c2')).toEqual({ approved: true, reason: 'approve', shown: true });
    expect(ops.confirm).toHaveBeenCalledWith({
      id: expect.stringMatching(/^voice-/), summary: 'click "Meet" in zoom.us', detail: '', target: { x: 300, y: 200, frame_seq: 9 }, countdown_s: CONFIRM_COUNTDOWN_S,
    });
    ops.confirm.mockResolvedValueOnce({ ok: true, approved: false, reason: 'timeout' });
    expect(await nav.confirm('click "Meet" in zoom.us')).toEqual({ approved: false, reason: 'timeout', shown: true });
    ops.confirm.mockResolvedValueOnce({ ok: true, approved: false, reason: 'no_widget' });
    expect(await nav.confirm('x')).toEqual({ approved: false, reason: 'no_widget', shown: false });
    expect(nav.dismissConfirm()).toEqual({ ok: true });
    expect(dismissConfirm).toHaveBeenCalled();
    expect(await createComputerNav(navDeps({ computer: () => null }).deps).confirm('x')).toEqual({ approved: false, reason: 'no_widget', shown: false });
  });

  it('a voice call waits 20 s on the pill by default, and the renderer may ask 5 to 60', async () => {
    const { deps, ops } = navDeps();
    const nav = createComputerNav(deps);
    await nav.observe('zoom.us');
    expect(CONFIRM_COUNTDOWN_S).toBe(20);
    await nav.confirm('Call Ana?', 'c2', 2);
    expect(ops.confirm).toHaveBeenLastCalledWith(expect.objectContaining({ countdown_s: 5 }));
    await nav.confirm('Call Ana?', 'c2', 600);
    expect(ops.confirm).toHaveBeenLastCalledWith(expect.objectContaining({ countdown_s: 60 }));
  });

  it('records a step only when recording is on', async () => {
    expect(await createComputerNav(navDeps().deps).record({ n: 1 })).toEqual({ error: 'Recording is off.' });
    const record = vi.fn(async () => {});
    expect(await createComputerNav(navDeps({ record }).deps).record({ n: 1 })).toEqual({ ok: true });
    expect(record).toHaveBeenCalledWith('{"n":1}\n');
  });
});

describe('the browser pane', () => {
  const page: PageSnapshot = {
    url: 'https://example.test/', title: 'Example', scroll: { y: 0, height: 100, viewport: 100 }, text: '', truncated: false, challenges: [],
    elements: [
      { id: 3, role: 'textbox', name: 'Search' },
      { id: 4, role: 'button', name: 'Go' },
      { id: 5, role: 'button', name: 'Hidden', offscreen: true },
      { id: 6, role: 'textbox', name: 'Password', value: 'x', value_hidden: true },
      { id: 7, role: 'button', name: 'Send', disabled: true },
    ],
  };

  it('reads as a table of the same shape: elements on screen, numbered, roles as the helper names them, no secrets', () => {
    const { items, ids } = paneTable(page);
    expect(items.map((i) => [i.n, i.role, i.name, i.value, i.enabled])).toEqual([
      [1, 'textfield', 'Search', '', true],
      [2, 'button', 'Go', '', true],
      [3, 'textfield', 'Password', '', true],
      [4, 'button', 'Send', '', false],
    ]);
    expect(ids.get(2)?.id).toBe(4);
  });

  it('observes and runs /act bodies as the pane\'s own steps, with the same guard', async () => {
    const act = vi.fn(async () => ({ ok: true }));
    let ask = { delete: true, buy: false, send: false };
    const { deps, ops } = navDeps({ pane: () => ({ page: async () => page, act }), askBefore: () => ask });
    const nav = createComputerNav(deps);
    const read = await nav.observe('browser');
    expect(read).toMatchObject({ window_title: 'Example', observation: { elements: { app: 'Browser', table_id: 'pane-1' } } });
    const body = (commands: unknown[]) => ({ frame_seq: 1, table_id: 'pane-1', commands });
    expect(await nav.actBody(body([{ op: 'el_type', n: 1, text: 'hello' }]))).toEqual({ ok: true, label: 'Search' });
    expect(act).toHaveBeenCalledWith({ step: { action: 'type', element: 3, text: 'hello', clear: true, submit: false }, coords: 'page', includePage: false });
    expect(await nav.actBody(body([{ op: 'press', keys: ['return'] }]))).toMatchObject({ ok: true });
    expect(act).toHaveBeenLastCalledWith({ step: { action: 'press', key: 'Enter' }, coords: 'page', includePage: false });
    // The new page keys; a browser chord (cmd+l) is no key of the pane's.
    expect(await nav.actBody(body([{ op: 'press', keys: ['pagedown'] }]))).toMatchObject({ ok: true });
    expect(act).toHaveBeenLastCalledWith({ step: { action: 'press', key: 'PageDown' }, coords: 'page', includePage: false });
    expect(await nav.actBody(body([{ op: 'press', keys: ['cmd', 'l'] }]))).toEqual({ error: "That step wasn't one I can take." });
    expect(await nav.actBody(body([{ op: 'scroll', x: 0, y: 0, dx: 0, dy: -400 }]))).toMatchObject({ ok: true });
    expect(act).toHaveBeenLastCalledWith({ step: { action: 'scroll', direction: 'up', amount: 600 }, coords: 'page', includePage: false });
    ask = { delete: true, buy: false, send: true };
    expect(await nav.actBody(body([{ op: 'el_press', n: 4 }]))).toEqual({ ask: 'Send', label: 'Send' });
    expect(await nav.actBody(body([{ op: 'el_press', n: 2 }]))).toEqual({ ok: true, label: 'Go' });
    expect(act).toHaveBeenLastCalledWith({ step: { action: 'click', target: { element: 4 }, button: 'left', clicks: 1 }, coords: 'page', includePage: false });
    expect(ops.act).not.toHaveBeenCalled();
  });

  it("captures the page beside the chat from the pane's own screenshot, scaled to at most 768 px", async () => {
    const jpeg = Buffer.from('page');
    const screenshot = vi.fn(async () => ({ jpeg, width: 1024, height: 640 }));
    const { deps, ops } = navDeps({ pane: () => ({ page: async () => page, act: vi.fn(), screenshot }) });
    const nav = createComputerNav(deps);
    await nav.observe('browser');
    const shot = await nav.observe('', true);
    expect(shot.observation?.frame).toMatchObject({ jpeg_b64: 'QUJD', width: 768, height: 480 });
    expect(screenshot).toHaveBeenCalledWith(60);
    expect(deps.downscale).toHaveBeenCalledWith(jpeg, expect.any(Function), 60);
    expect(ops.observe).not.toHaveBeenCalled();
  });

  it('says so with no browser beside the chat', async () => {
    expect((await createComputerNav(navDeps().deps).observe('browser')).error).toBe("The browser isn't open beside the chat.");
  });
});

describe('registerComputerNav', () => {
  function setup() {
    let handler: ((event: { senderFrame: unknown }, ...args: unknown[]) => unknown) | null = null;
    const mainFrame = {};
    const nav = {
      record: vi.fn(async () => ({})),
      confirm: vi.fn(async () => ({})), dismissConfirm: vi.fn(() => ({ ok: true })),
      observe: vi.fn(async () => ({})), actBody: vi.fn(async () => ({})), tabs: vi.fn(async () => ({})),
      devLog: vi.fn(async () => ({ ok: true })),
    };
    registerComputerNav(
      { handle: (_c, fn) => { handler = fn; } },
      'voice:computer-nav',
      () => ({ isDestroyed: () => false, webContents: { mainFrame } }),
      nav as unknown as ReturnType<typeof createComputerNav>,
    );
    return { call: (frame: unknown, ...args: unknown[]) => handler!({ senderFrame: frame }, ...args), mainFrame, nav };
  }

  // A window that hasn't read main's "Ask before" yet sends only the switch it changed: the others stay main's.
  it('set_ask_before changes only the switches given', async () => {
    const { call, mainFrame, nav } = setup();
    let kept = { delete: true, buy: false, send: true };
    Object.assign(nav, { askBefore: vi.fn(() => kept), setAskBefore: vi.fn((ask: typeof kept) => { kept = ask; return kept; }) });
    expect(await call(mainFrame, 'set_ask_before', { ask: { buy: true } })).toEqual({ ask: { delete: true, buy: true, send: true } });
    expect(await call(mainFrame, 'set_ask_before', { ask: { delete: false, buy: 'yes', send: false } })).toEqual({ ask: { delete: false, buy: true, send: false } });
  });

  it('passes the v1.10 steps through checked, and refuses a bad one', async () => {
    const { call, mainFrame, nav } = setup();
    Object.assign(nav, { windowStep: vi.fn(async () => ({ ok: true })), menuPath: vi.fn(async () => ({ ok: true })), tabTo: vi.fn(async () => ({ ok: true })), selectOption: vi.fn(async () => ({ ok: true })), stopActions: vi.fn(() => ({ ok: true })) });
    const n = nav as unknown as Record<string, ReturnType<typeof vi.fn>>;
    await call(mainFrame, 'window_step', { name: 'TextEdit', op: 'move', x: 10, y: 'no', width: 1e9 });
    expect(n.windowStep).toHaveBeenCalledWith('TextEdit', '', { op: 'move', x: 10 });
    expect(await call(mainFrame, 'window_step', { op: 'explode' })).toEqual({ error: "That step wasn't one I can take." });
    await call(mainFrame, 'menu_path', { name: 'TextEdit', path: ['Format', 3, 'Bold'] });
    expect(n.menuPath).toHaveBeenCalledWith('TextEdit', ['Format', 'Bold']);
    await call(mainFrame, 'tab_to', { app: 'Google Chrome', title: 'News' });
    expect(n.tabTo).toHaveBeenCalledWith('Google Chrome', 'News');
    expect(await call(mainFrame, 'select_option', { n: 'x' })).toEqual({ error: "That step wasn't one I can take." });
    await call(mainFrame, 'select_option', { n: 6, option: 'Team' });
    expect(n.selectOption).toHaveBeenCalledWith(6, 'Team');
    await call(mainFrame, 'stop_actions', {});
    expect(n.stopActions).toHaveBeenCalled();
  });

  it('serves computer-map.1 by level, a census only when asked', async () => {
    const { call, mainFrame, nav } = setup();
    Object.assign(nav, { map: vi.fn(async () => ({ map: {} })) });
    const n = nav as unknown as Record<string, ReturnType<typeof vi.fn>>;
    await call(mainFrame, 'map', {});
    expect(n.map).toHaveBeenLastCalledWith(2, false);
    await call(mainFrame, 'map', { level: 0, structure_only: 'yes' });
    expect(n.map).toHaveBeenLastCalledWith(0, false);
    await call(mainFrame, 'map', { level: 1, structure_only: true });
    expect(n.map).toHaveBeenLastCalledWith(1, true);
  });

  it('lists no widgets with no canvas: unknown (null), never an empty list', async () => {
    const { call, mainFrame } = setup();
    expect(await call(mainFrame, 'widget_list', {})).toEqual({ widgets: null });
  });

  it('passes a computer-api.1 call through, confirmed only when said so; refuses one without a tool', async () => {
    const { call, mainFrame, nav } = setup();
    Object.assign(nav, { apiCall: vi.fn(async () => ({ ok: true })) });
    const n = nav as unknown as Record<string, ReturnType<typeof vi.fn>>;
    await call(mainFrame, 'api_call', { call: { tool: 'scroll', args: { area: 'S2', direction: 'down' } }, confirmed: 'yes' });
    expect(n.apiCall).toHaveBeenLastCalledWith({ tool: 'scroll', args: { area: 'S2', direction: 'down' } }, false, { quick: false });
    await call(mainFrame, 'api_call', { call: { tool: 'app.quit', args: { app: 'A2' } }, confirmed: true });
    expect(n.apiCall).toHaveBeenLastCalledWith({ tool: 'app.quit', args: { app: 'A2' } }, true, { quick: false });
    // Quick only when said so plainly (the voice loop's typing).
    await call(mainFrame, 'api_call', { call: { tool: 'type', args: { text: 'hi' } }, quick: true });
    expect(n.apiCall).toHaveBeenLastCalledWith({ tool: 'type', args: { text: 'hi' } }, false, { quick: true });
    expect(await call(mainFrame, 'api_call', { call: { args: {} } })).toEqual({ error: "That step wasn't one I can take." });
  });

  it("serves the voice feed from the call's store, and nothing without one", async () => {
    const { call, mainFrame, nav } = setup();
    expect(await call(mainFrame, 'feed', {})).toEqual({ groups: [], cards: [] });
    const { createVoiceStore } = await import('./voice-store');
    const store = createVoiceStore({ now: () => Date.now() });
    store.write({ kind: 'goal', by: 'conversation', goal_id: 'g1', text: 'fill the form' });
    store.write({ kind: 'result', by: 'executor', goal_id: 'g1', result: { status: 'done' } });
    Object.assign(nav, { store });
    // A step that worked is not the goal done: only the planner's last word on it is.
    expect(await call(mainFrame, 'feed', {})).toMatchObject({ cards: [{ status: 'working' }] });
    await call(mainFrame, 'store_write', { kind: 'goal', by: 'planner', goal_id: 'g1', status: 'done' });
    store.write({ kind: 'result', by: 'executor', goal_id: 'g1', result: { status: 'done' } });
    expect(await call(mainFrame, 'feed', {})).toMatchObject({ groups: [{ project: 'Unsorted', cards: [{ id: 'card-g1', folded: false }] }], cards: [{ status: 'done', text: 'fill the form' }] });
    expect(await call(mainFrame, 'store_recent', { n: 1 })).toMatchObject({ events: [{ kind: 'result' }] });
    // draft.12: the tier the server routed the goal to labels its card; anything else is dropped.
    await call(mainFrame, 'store_write', { kind: 'goal', by: 'planner', goal_id: 'g1', tier: 'think' });
    expect(await call(mainFrame, 'feed', {})).toMatchObject({ cards: [{ tier: 'think', status: 'done' }] });
    await call(mainFrame, 'store_write', { kind: 'goal', by: 'planner', goal_id: 'g1', tier: 'boss' });
    expect(await call(mainFrame, 'feed', {})).toMatchObject({ cards: [{ tier: 'think' }] });
    // draft.13: a compound request's next part follows its goal on the feed.
    await call(mainFrame, 'store_write', { kind: 'goal', by: 'conversation', goal_id: 'anton-1', text: 'build the widget', after: 'g1' });
    expect(((await call(mainFrame, 'feed', {})) as { cards: { goal_id: string }[] }).cards.find((c) => c.goal_id === 'anton-1')).toMatchObject({ after: 'g1', status: 'working' });
  });

  it('shows a floating widget from a card (Phase 7), checked, and nothing without the canvas', async () => {
    const { call, mainFrame, nav } = setup();
    const card = { card_id: 'c1', goal_id: 'g1', kind: 'summary', title: 'Summary', width: 9999, artifact: { path: '/w/s.html', mtime: 2, evil: 1 } };
    expect(await call(mainFrame, 'widget_show', { card })).toEqual({ ok: false });
    const show = vi.fn(() => 7);
    Object.assign(nav, { canvas: { show } });
    expect(await call(mainFrame, 'widget_show', { card: { title: 'x', artifact: {} } })).toEqual({ ok: false });
    expect(await call(mainFrame, 'widget_show', { card })).toEqual({ ok: true, id: 7 });
    expect(show).toHaveBeenCalledWith(expect.objectContaining({ card_id: 'c1', kind: 'summary', width: 1600, height: 360, artifact: { path: '/w/s.html', mtime: 2 } }));
  });

  it('hands a dev text row to the text log', async () => {
    const { call, mainFrame, nav } = setup();
    await call(mainFrame, 'voice_text', { row: { event: 'heard', text: 'hi' } });
    expect(nav.devLog).toHaveBeenCalledWith('text', { event: 'heard', text: 'hi' });
  });

  it('answers the main frame only', async () => {
    const { call, nav } = setup();
    await expect(call({}, 'observe', { app: 'zoom' })).rejects.toThrow('refused');
    expect(nav.observe).not.toHaveBeenCalled();
  });

  it('passes typed arguments through and refuses unknown operations, the old ones included', async () => {
    const { call, mainFrame, nav } = setup();
    await call(mainFrame, 'confirm', { summary: 'click "Meet" in zoom.us', target: 'c2' });
    expect(nav.confirm).toHaveBeenCalledWith('click "Meet" in zoom.us', 'c2', CONFIRM_COUNTDOWN_S);
    await call(mainFrame, 'confirm', { summary: 5, countdown_s: 'x' });
    expect(nav.confirm).toHaveBeenLastCalledWith('', '', CONFIRM_COUNTDOWN_S);
    await call(mainFrame, 'confirm', { summary: 'Call Ana?', target: 'c2', countdown_s: 30 });
    expect(nav.confirm).toHaveBeenLastCalledWith('Call Ana?', 'c2', 30);
    await call(mainFrame, 'observe', { app: 'Notes', window: true });
    expect(nav.observe).toHaveBeenCalledWith('Notes', true, false, false, false);
    await call(mainFrame, 'observe', { quiet: true, window: 'yes' });
    expect(nav.observe).toHaveBeenLastCalledWith('', false, true, false, false);
    await call(mainFrame, 'observe', { app: 'Slack', text: true });
    expect(nav.observe).toHaveBeenLastCalledWith('Slack', false, false, false, true);
    // What the window says about confirming or asking is not passed on.
    await call(mainFrame, 'act_body', { body: { frame_seq: 1 }, confirmed: true, ask: { delete: false } });
    expect(nav.actBody).toHaveBeenCalledWith({ frame_seq: 1 });
    await call(mainFrame, 'dismiss_confirm', {});
    expect(nav.dismissConfirm).toHaveBeenCalled();
    for (const op of ['shell', 'read', 'act', 'capture']) expect(await call(mainFrame, op, {})).toEqual({ error: `There is no operation ${op}.` });
  });
});

describe('the screen, for the voice operator', () => {
  const ITEMS: HelperItem[] = [
    { n: 1, role: 'textfield', name: 'Address and search bar', value: 'https://example.com/report', focused: true, x: 1, y: 1, path: 'Report - Chrome' },
    { n: 2, role: 'button', name: 'Reload', value: '', x: 2, y: 1, path: 'Report - Chrome' },
    { n: 3, role: 'securetextfield', name: 'Password', value: '', secure: true, x: 3, y: 1, path: 'Report - Chrome' },
    { n: 4, role: 'statictext', name: '', value: 'secret body text', x: 4, y: 1, path: 'Report - Chrome' },
  ];

  it('names the app, window, focused control and first labelled controls, never a value but the address', () => {
    const screen = screenContext('Google Chrome', ITEMS);
    expect(screen).toEqual({
      app: 'Google Chrome', window_title: 'Report - Chrome', focused: { role: 'textfield', label: 'Address and search bar' },
      summary: [{ role: 'textfield', label: 'Address and search bar' }, { role: 'button', label: 'Reload' }, { role: 'securetextfield', label: 'Password' }],
      url: 'https://example.com/report',
    });
    expect(JSON.stringify(screen)).not.toContain('secret body text');
  });

  it('keeps 20 controls at most', () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ n: i + 1, role: 'button', name: `B${i}`, x: 0, y: 0 }));
    expect(screenContext('X', many).summary).toHaveLength(20);
  });

  it('reads the frontmost app that is not this one, elements only, and opens no settings when a permission is off', async () => {
    const { deps, ops, openPrivacy } = navDeps();
    ops.observe.mockResolvedValueOnce({ ...OBSERVED, elements: { ...OBSERVED.elements, app: 'Notes', items: ITEMS } } as never);
    const nav = createComputerNav(deps);
    const answer = await nav.screen();
    expect(ops.observe).toHaveBeenCalledWith({ frame: false, elements: true, keep_stop: true });
    expect(answer.screen?.app).toBe('Notes');
    const off = createComputerNav(navDeps({ computer: () => ({ ops: ops as unknown as ComputerOps, permissions: () => ({ accessibility: false, screen: false }), dismissConfirm: vi.fn() }) }).deps);
    expect(await off.screen()).toEqual({ error: 'Accessibility is off.' });
    expect(openPrivacy).not.toHaveBeenCalled();
    expect(await createComputerNav(navDeps({ computer: () => null }).deps).screen()).toEqual({ error: CONTROL_OFF });
  });

  it('look_at_screen captures the frontmost window that is not this one, and refuses one with a password field', async () => {
    const { deps, ops } = navDeps();
    ops.observe.mockResolvedValueOnce({ frame: { seq: 3, width: 1024, height: 640, jpeg_b64: 'QUJD' }, frontmost: { app: 'Notes' }, frames_held: null } as never);
    const nav = createComputerNav(deps);
    expect(await nav.look()).toEqual({ image: 'QUJD', width: 1024, height: 640, app: 'Notes' });
    // An older helper (no window list): the frontmost that isn't this app's, as before.
    expect(ops.observe).toHaveBeenCalledWith({ window: true, elements: false, skip_own: true, keep_stop: true, max_edge: 1024 });
    ops.observe.mockResolvedValueOnce({ frame: null, frames_held: { reason: 'secure_field' } } as never);
    expect(await nav.look()).toEqual({ error: "A password field is on screen, so I won't look at it." });
  });
});

describe('"the browser", the app in front, and what tasks did lately (ENG-5770 owner retest)', () => {
  const win = (pid: number, app: string, title: string, x: number, own = false) => ({ pid, app, title, own, x, y: 0, width: 900, height: 700 });
  const list = async () => [
    { name: 'Google Chrome', path: '/Applications/Google Chrome.app', bundle: 'com.google.Chrome' },
    { name: 'Safari', path: '/Applications/Safari.app', bundle: 'com.apple.Safari' },
    { name: 'Terminal', path: '/System/Applications/Utilities/Terminal.app', bundle: 'com.apple.Terminal' },
  ];

  it('is the browser in front or nearest it, else the default one', async () => {
    const { deps, ops } = navDeps({ apps: { list }, defaultBrowser: () => 'Safari' });
    const nav = createComputerNav(deps);
    ops.windows.mockResolvedValueOnce({ frontmost: { app: 'Terminal', pid: 20, own: false }, pointer: null, windows: [win(20, 'Terminal', 'zsh', 0), win(30, 'Google Chrome', 'Contact us', 950)] });
    expect(await nav.browser()).toEqual({ app: { name: 'Google Chrome', bundle: 'com.google.Chrome' } });
    ops.windows.mockResolvedValueOnce({ frontmost: { app: 'Terminal', pid: 20, own: false }, pointer: null, windows: [win(20, 'Terminal', 'zsh', 0)] });
    expect(await nav.browser()).toEqual({ app: { name: 'Safari', bundle: 'com.apple.Safari' } });
    expect(await createComputerNav(navDeps({ computer: () => null, apps: { list } }).deps).browser()).toEqual({ none: true });
  });

  it("lists the apps switch_app can go to: running first (the front one first), then installed, never this app, capped", async () => {
    const { deps, ops } = navDeps({ apps: { list } });
    ops.windows.mockImplementation(async () => ({ frontmost: { app: 'Terminal', pid: 20, own: false }, pointer: null, windows: [win(20, 'Terminal', 'w', 0), win(21, 'Google Chrome', 'w', 1), { ...win(22, 'Cowork', 'w', 2), own: true }] }));
    const nav = createComputerNav(deps);
    const { apps: names } = await nav.apps({ running: true }) as { apps: string[] };
    expect(names.slice(0, 2)).toEqual(['Terminal', 'Google Chrome']);
    expect(new Set(names).size).toBe(names.length);
    expect(names).not.toContain('Cowork');
    expect(await nav.apps({ running: true, most: 1 })).toEqual({ apps: ['Terminal'] });
  });

  it('brings an app to the front (switch_app): matched as open_app matches it, then waited for', async () => {
    let front = 'Google Chrome';
    const openApp = vi.fn(async (name: string) => { front = name; return `Opened ${name}.`; });
    const { deps, ops } = navDeps({ apps: { list }, openApp });
    ops.windows.mockImplementation(async () => ({ frontmost: { app: front, pid: 20, own: false }, pointer: null, windows: [win(20, front, 'w', 0)] }));
    const nav = createComputerNav(deps);
    expect(await nav.bringToFront('terminal', { settleMs: 50, pollMs: 1 })).toEqual({ app: { name: 'Terminal', bundle: 'com.apple.Terminal' } });
    expect(openApp).toHaveBeenCalledWith('Terminal');
    // Already in front: nothing is opened.
    openApp.mockClear();
    expect(await nav.bringToFront('Terminal', { settleMs: 50, pollMs: 1 })).toMatchObject({ app: { name: 'Terminal' } });
    expect(openApp).not.toHaveBeenCalled();
    expect(await nav.bringToFront('Notion', { settleMs: 50, pollMs: 1 })).toEqual({ error: "I couldn't find an app called Notion on this computer." });
  });

  it("says what runs on other Spaces in the screen context (\"what's open\"): names only, this app never", async () => {
    const { deps, ops } = navDeps({ apps: { list } });
    ops.windows.mockImplementation(async () => ({
      frontmost: { app: 'Terminal', pid: 20, own: false }, pointer: null, windows: [win(20, 'Terminal', 'zsh', 0)],
      running: [{ app: 'Terminal', pid: 20 }, { app: 'Slack', pid: 41 }, { app: 'Notes', pid: 42 }],
    }));
    ops.observe.mockResolvedValue({ elements: { app: 'Terminal', items: [] } } as never);
    expect((await createComputerNav(deps).screen()).screen?.running).toEqual(['Terminal', 'Slack', 'Notes']);
  });

  it('counts the app as in front once its window is topmost, though the helper still names the app before (a stale front)', async () => {
    let opened = false;
    const openApp = vi.fn(async () => { opened = true; return 'Opened Safari.'; });
    const { deps, ops } = navDeps({ apps: { list }, openApp });
    // Owner retest: Notes in front within 80 ms, the helper's frontmost still the app before for seconds.
    ops.windows.mockImplementation(async () => ({
      frontmost: { app: 'Terminal', pid: 20, own: false }, pointer: null,
      windows: opened ? [win(40, 'Safari', 'w', 0), win(20, 'Terminal', 'w', 0)] : [win(20, 'Terminal', 'w', 0)],
    }));
    expect(await createComputerNav(deps).bringToFront('Safari', { settleMs: 50, pollMs: 1 })).toEqual({ app: { name: 'Safari', bundle: 'com.apple.Safari' } });
  });

  it('reads the contract sample of windows (v1.7): running apps from other Spaces, in order', () => {
    expect(runningApps(WINDOWS_SAMPLE as never)).toEqual(['Terminal', 'Google Chrome', 'Slack', 'Notes']);
  });

  it('goes back to where the person was: the app before, then its tab; asked again, back again (focus history)', async () => {
    const focus = createFocusHistory();
    let front = 'Google Chrome';
    const openApp = vi.fn(async (name: string) => { front = name; return `Opened ${name}.`; });
    const tabs = { handles: (a: string) => a === 'Google Chrome', allowed: () => true,
      list: vi.fn(async () => ({ tabs: [{ window: 1, tab: 1, title: 'Docs', url: 'https://docs.example', active: false }, { window: 1, tab: 2, title: 'GitHub', url: 'https://github.example', active: true }] })),
      switchTo: vi.fn(async () => ({ ok: true as const })) };
    const { deps, ops } = navDeps({ apps: { list }, openApp, focus, tabs });
    ops.windows.mockImplementation(async () => ({ frontmost: { app: front, pid: 20, own: false }, pointer: null, windows: [win(20, front, 'w', 0)] }));
    const nav = createComputerNav(deps);
    // From Chrome (on GitHub) to Terminal: Chrome and its tab are remembered.
    await nav.bringToFront('Terminal', { settleMs: 20, pollMs: 1 });
    expect(focus.all()).toEqual([{ app: 'Google Chrome', window: 'w', tab: { title: 'GitHub', url: 'https://github.example' } }]);
    // The person moved to Docs meanwhile, then asks to go back: Chrome comes up on GitHub again.
    tabs.list.mockResolvedValueOnce({ tabs: [{ window: 1, tab: 1, title: 'Docs', url: 'https://docs.example', active: true }, { window: 1, tab: 2, title: 'GitHub', url: 'https://github.example', active: false }] });
    expect(await nav.focusBack()).toMatchObject({ app: 'Google Chrome', tab: 'GitHub' });
    expect(tabs.switchTo).toHaveBeenCalledWith('Google Chrome', 1, 2);
    // Terminal was noted on the way: back again goes there.
    expect(await nav.focusBack()).toMatchObject({ app: 'Terminal' });
    focus.clear();
    expect(await nav.focusBack()).toEqual({ error: "I don't know where you were before." });
  });

  it('notes the place before an app opens outside bring_to_front, so go back works after the operator\'s open_app (ENG-5770 overnight)', async () => {
    const focus = createFocusHistory();
    const { deps, ops } = navDeps({ apps: { list }, focus });
    ops.windows.mockImplementation(async () => ({ frontmost: { app: 'Google Chrome', pid: 20, own: false }, pointer: null, windows: [win(20, 'Google Chrome', 'Docs', 0)] }));
    await createComputerNav(deps).notePlace();
    expect(focus.all()).toEqual([{ app: 'Google Chrome', window: 'Docs' }]);
  });

  it('notes a place only on a switch, never on a read; tabs listed once; a running task takes the place without a switch', async () => {
    const focus = createFocusHistory();
    let front = 'Google Chrome';
    const openApp = vi.fn(async (name: string) => { front = name; return `Opened ${name}.`; });
    const tabs = { handles: (a: string) => a === 'Google Chrome', allowed: () => true,
      list: vi.fn(async () => ({ tabs: [{ window: 1, tab: 1, title: 'GitHub', url: 'https://github.example', active: true }] })),
      switchTo: vi.fn(async () => ({ ok: true as const })) };
    const { deps, ops } = navDeps({ apps: { list }, openApp, focus, tabs });
    ops.windows.mockImplementation(async () => ({ frontmost: { app: front, pid: 20, own: false }, pointer: null, windows: [win(20, front, 'w', 0)] }));
    ops.observe.mockResolvedValue({ elements: { app: 'Google Chrome', items: [{ n: 1, role: 'button', name: 'Go', value: '', enabled: true, focused: false, path: '', x: 1, y: 1 }] } } as never);
    const nav = createComputerNav(deps);
    // A task's reads fill nothing.
    await nav.screen();
    await nav.screen();
    expect(focus.all()).toEqual([]);
    tabs.list.mockClear();
    await nav.bringToFront('Terminal', { settleMs: 20, pollMs: 1 });
    expect(tabs.list).toHaveBeenCalledTimes(1);
    expect(focus.all()).toEqual([{ app: 'Google Chrome', window: 'w', tab: { title: 'GitHub', url: 'https://github.example' } }]);
    // take: off the history, nothing brought up (the task goes there at its next step).
    openApp.mockClear();
    expect(await nav.focusBack({ take: true })).toEqual({ app: 'Google Chrome', window: 'w', tab: 'GitHub' });
    expect(openApp).not.toHaveBeenCalled();
    expect(focus.all()).toEqual([]);
  });

  it('compares places the same way when noting and going back: app, window and tab', () => {
    const focus = createFocusHistory();
    focus.note({ app: 'Google Chrome', window: 'w', tab: { title: 'GitHub', url: 'https://github.example' } });
    focus.note({ app: 'Google Chrome', window: 'w', tab: { title: 'GitHub', url: 'https://github.example' } });
    expect(focus.all()).toHaveLength(1);
    // Where they are now is never where "back" goes.
    expect(focus.back({ app: 'Google Chrome', window: 'w', tab: { title: 'GitHub', url: 'https://github.example' } })).toBeNull();
    focus.note({ app: 'Slack', window: 'general' });
    focus.note({ app: 'Google Chrome', window: 'w', tab: { title: 'Docs', url: '' } });
    expect(focus.back({ app: 'Google Chrome', window: 'w', tab: { title: 'Docs', url: '' } })).toEqual({ app: 'Slack', window: 'general' });
  });

  it('lists apps running on other Spaces before the installed ones (the helper\'s running, v1.7)', async () => {
    const { deps, ops } = navDeps({ apps: { list } });
    // One app on this Space; Safari and Chrome on others, or full screen.
    ops.windows.mockImplementation(async () => ({
      frontmost: { app: 'Terminal', pid: 20, own: false }, pointer: null, windows: [win(20, 'Terminal', 'w', 0)],
      running: [{ app: 'Terminal', pid: 20 }, { app: 'Safari', pid: 40 }, { app: 'Cowork', pid: 7 }, { app: 'Google Chrome', pid: 30 }],
    }));
    const nav = createComputerNav({ ...deps, appName: 'Cowork' });
    expect(await nav.apps({ running: true, most: 3 })).toEqual({ apps: ['Terminal', 'Safari', 'Google Chrome'] });
  });

  it("says not_front when the app it opened never comes to the front, or doesn't open", async () => {
    const { deps, ops } = navDeps({ apps: { list }, openApp: vi.fn(async () => 'Opened Safari.') });
    ops.windows.mockImplementation(async () => ({ frontmost: { app: 'Terminal', pid: 20, own: false }, pointer: null, windows: [win(20, 'Terminal', 'w', 0)] }));
    expect(await createComputerNav(deps).bringToFront('Safari', { settleMs: 20, pollMs: 1 })).toEqual({ error: "Safari didn't come to the front.", not_front: true });
    const failing = navDeps({ apps: { list }, openApp: vi.fn(async () => "Safari didn't open.") });
    failing.ops.windows.mockImplementation(async () => ({ frontmost: { app: 'Terminal', pid: 20, own: false }, pointer: null, windows: [] }));
    expect(await createComputerNav(failing.deps).bringToFront('Safari', { settleMs: 20, pollMs: 1 })).toEqual({ error: "Safari didn't open.", not_front: true });
  });

  it('names the app in front', async () => {
    const { deps, ops } = navDeps();
    ops.windows.mockResolvedValueOnce({ frontmost: { app: 'Google Chrome', pid: 30, own: false }, pointer: null, windows: [win(30, 'Google Chrome', 'Contact us', 0)] });
    expect(await createComputerNav(deps).front()).toEqual({ app: 'Google Chrome', own: false });
    expect(await createComputerNav(navDeps({ computer: () => null }).deps).front()).toEqual({ error: expect.stringContaining('Computer control is off') });
  });

  it("keeps a finished task's result for the account signed in, and nothing without a store", async () => {
    let account = 'acct-1';
    const results = createResultStore();
    const nav = createComputerNav(navDeps({ results, account: () => account }).deps);
    expect(nav.rememberResult({ objective: 'fill the form', app: 'Google Chrome', status: 'done', outcome: 'Filled it.', found: { name: 'Ada Lovelace' } })).toEqual({ ok: true });
    expect(nav.recentResults().results).toEqual([expect.objectContaining({ app: 'Google Chrome', found: { name: 'Ada Lovelace' } })]);
    account = 'acct-2';
    expect(nav.recentResults()).toEqual({ results: [] });
    expect(createComputerNav(navDeps({ account: () => { throw new Error('no home'); } }).deps).recentResults()).toEqual({ results: [] });
  });
});

describe('the installed apps, for the call', () => {
  const list = async () => [{ name: 'Clock', path: '/System/Applications/Clock.app', bundle: 'com.apple.clock' }, { name: 'zoom.us', path: '/Applications/zoom.us.app' }];
  it('lists them by spoken name and resolves one, with Computer control off', async () => {
    const nav = createComputerNav(navDeps({ computer: () => null, apps: { list } }).deps);
    expect(await nav.apps()).toEqual({ apps: ['Clock', 'Zoom'] });
    expect(await nav.resolve('clock')).toEqual({ app: { name: 'Clock', bundle: 'com.apple.clock' } });
    expect(await nav.resolve('alarms')).toEqual({ none: true });
    expect(await createComputerNav(navDeps({ apps: null }).deps).apps()).toEqual({ error: 'That only works in the desktop app on a Mac or a PC.' });
  });

  it("resolves with the OS's app matching", async () => {
    const start = async () => [{ name: 'Microsoft Edge', path: 'MSEdge', bundle: 'MSEdge' }, { name: 'Microsoft Edge Dev', path: 'MSEdgeDev', bundle: 'MSEdgeDev' }];
    expect(await createComputerNav(navDeps({ apps: { list: start } }).deps).resolve('edge')).toEqual({ ambiguous: ['Microsoft Edge', 'Microsoft Edge Dev'] });
    const pc = createComputerNav(navDeps({ apps: { list: start }, appMatch: { preferApps: true, shorterWins: true } }).deps);
    expect(await pc.resolve('edge')).toEqual({ app: { name: 'Microsoft Edge', bundle: 'MSEdge' } });
  });
});

describe("the person's stop is never cleared between steps", () => {
  it('reads with keep_stop and answers STOPPED while a stop is pending; a fresh first read clears one from before', async () => {
    const { deps, ops } = navDeps();
    const nav = createComputerNav(deps);
    ops.observe.mockResolvedValueOnce({ ...OBSERVED, stopped: 'user_input' } as never);
    expect(await nav.observe('zoom.us')).toEqual({ error: STOPPED, stopped: 'user_input' });
    expect(ops.observe).toHaveBeenLastCalledWith({ frame: false, elements: true, keep_stop: true, target_app: 'zoom.us' });
    ops.observe.mockResolvedValueOnce({ ...OBSERVED, stopped: 'stop_request' } as never);
    const fresh = await nav.observe('zoom.us', false, false, true);
    expect(fresh.error).toBeUndefined();
    expect(ops.observe).toHaveBeenLastCalledWith({ frame: false, elements: true, target_app: 'zoom.us' });
    ops.observe.mockResolvedValueOnce({ ...OBSERVED, frame: { ...OBSERVED.frame, jpeg_b64: 'QUJD' }, stopped: 'escape' } as never);
    expect(await nav.observe('zoom.us', true)).toEqual({ error: STOPPED, stopped: 'escape' });
    expect(ops.observe).toHaveBeenLastCalledWith(expect.objectContaining({ window: true, keep_stop: true }));
  });

  it('the screen and a look keep the stop too', async () => {
    const { deps, ops } = navDeps();
    const nav = createComputerNav(deps);
    await nav.screen();
    expect(ops.observe).toHaveBeenLastCalledWith(expect.objectContaining({ keep_stop: true }));
    await nav.look();
    expect(ops.observe).toHaveBeenLastCalledWith(expect.objectContaining({ window: true, keep_stop: true }));
  });
});

describe('the screen as the person sees it (contract v1.4 windows)', () => {
  const displays = [{ id: 1, x: 0, y: 0, width: 1512, height: 982 }, { id: 2, x: 1512, y: 0, width: 1920, height: 1080 }];
  const win = (pid: number, app: string, title: string, x: number, own = false) => ({ pid, app, title, own, x, y: 0, width: 900, height: 700 });

  it('says Cowork is in front when it is, from its own state, with the windows behind it and the displays', async () => {
    const { deps, ops } = navDeps({ displays: () => displays, ownWindow: () => ({ title: 'Q3 sales', capture: async () => null }) });
    ops.windows.mockResolvedValueOnce({
      frontmost: { app: 'Electron', pid: 10, own: true }, pointer: { x: 100, y: 100 },
      windows: [win(10, 'Electron', 'Cowork', 0, true), win(20, 'Slack', 'general', 600), win(30, 'Safari', 'Weather', 1600)],
    });
    const answer = await createComputerNav(deps).screen();
    expect(ops.observe).not.toHaveBeenCalled();
    expect(answer.screen).toMatchObject({ app: 'MindsHub Cowork', own: true, window_title: 'Q3 sales', summary: [] });
    expect(answer.screen?.visible?.map((w) => w.app)).toEqual(['Slack', 'Safari']);
    expect(answer.screen?.displays?.map((d) => [d.id, d.active])).toEqual([[1, true], [2, false]]);
  });

  it("reads the true frontmost app's elements when another app is in front", async () => {
    const { deps, ops } = navDeps({ displays: () => displays });
    ops.windows.mockResolvedValueOnce({ frontmost: { app: 'Notes', pid: 20, own: false }, pointer: null, windows: [win(20, 'Notes', 'Groceries', 1600), win(10, 'Electron', 'Cowork', 0, true)] });
    ops.observe.mockResolvedValueOnce({ ...OBSERVED, elements: { ...OBSERVED.elements, app: 'Notes' } } as never);
    const answer = await createComputerNav(deps).screen();
    expect(ops.observe).toHaveBeenCalledWith({ frame: false, elements: true, keep_stop: true, target_app: 'Notes' });
    expect(answer.screen?.app).toBe('Notes');
    // The active display is the one with the frontmost window, listed first.
    expect(answer.screen?.displays?.[0]).toMatchObject({ id: 2, active: true, windows: [{ app: 'Notes', title: 'Groceries' }] });
  });

  it('looks at the active display by default, or at the display or app asked for, and at Cowork itself when named', async () => {
    const capture = vi.fn(async () => ({ jpeg: Buffer.from('jpg'), width: 1200, height: 800 }));
    const { deps, ops } = navDeps({ displays: () => displays, ownWindow: () => ({ title: 'Cowork', capture }) });
    const read = { frontmost: { app: 'Electron', pid: 10, own: true }, pointer: null, windows: [win(10, 'Electron', 'Cowork', 0, true), win(20, 'Slack', 'general', 600), win(30, 'Safari', 'Weather', 1600)] };
    ops.windows.mockResolvedValue(read);
    const nav = createComputerNav(deps);
    expect(await nav.look()).toMatchObject({ app: 'Slack', display: 1, active_display: true, displays: 2 });
    expect(ops.observe).toHaveBeenLastCalledWith(expect.objectContaining({ window: true, target_app: 'Slack' }));
    expect(await nav.look({ display: 2 })).toMatchObject({ app: 'Safari', display: 2, active_display: false });
    expect(await nav.look({ app: 'Safari' })).toMatchObject({ app: 'Safari' });
    // Cowork itself: only when the app says nothing secret can be on it, and only while it shows.
    expect(await nav.look({ app: 'Cowork' })).toEqual({ error: "I won't capture MindsHub Cowork while Settings is open." });
    expect(await nav.look({ app: 'Cowork', ownSensitive: true })).toEqual({ error: "I won't capture MindsHub Cowork while Settings is open." });
    // Fail closed: only an explicit false lets Cowork's own window be captured.
    for (const said of [undefined, null, true, 'false', 0, {}]) expect(ownWindowMayShowSecret(said)).toBe(true);
    expect(ownWindowMayShowSecret(false)).toBe(false);
    expect(capture).not.toHaveBeenCalled();
    expect(await nav.look({ app: 'Cowork', ownSensitive: false })).toEqual({ image: 'QUJD', width: 1024, height: 640, app: 'MindsHub Cowork' });
    expect(await nav.look({ app: 'electron', ownSensitive: false })).toMatchObject({ app: 'MindsHub Cowork' });
    expect(capture).toHaveBeenCalledTimes(2);
    // Another app with Cowork in its name is not this app; an app with no window that shows isn't captured.
    expect(await nav.look({ app: 'Cowork Notes', ownSensitive: false })).toEqual({ error: "That app isn't visible on screen." });
    expect(await nav.look({ app: 'Mail' })).toEqual({ error: "That app isn't visible on screen." });
    ops.windows.mockResolvedValue({ ...read, frontmost: { app: 'Slack', pid: 20, own: false }, windows: [win(20, 'Slack', 'general', 0), win(10, 'Electron', 'Cowork', 0, true)] });
    expect(await nav.look({ app: 'Cowork', ownSensitive: false })).toEqual({ error: "MindsHub Cowork isn't visible on screen." });
    expect(capture).toHaveBeenCalledTimes(2);
  });
});

describe("Cowork's main window is described like any other (dev Electron or packaged)", () => {
  const displays = [{ id: 1, x: 0, y: 0, width: 1512, height: 982 }];
  const win = (pid: number, app: string, title: string, x: number, own = false) => ({ pid, app, title, own, x, y: 0, width: 700, height: 700 });

  it('is in front under its own name, and in the visible list when another window is in front', async () => {
    for (const process of ['Electron', 'MindsHub Cowork']) {
      const { deps, ops } = navDeps({ displays: () => displays, ownWindow: () => ({ title: 'Q3 sales', capture: async () => null }) });
      ops.windows.mockResolvedValueOnce({ frontmost: { app: process, pid: 10, own: true }, pointer: null, windows: [win(10, process, 'Q3 sales', 0, true), win(20, 'Slack', 'general', 800)] });
      expect((await createComputerNav(deps).screen()).screen).toMatchObject({ app: 'MindsHub Cowork', own: true, visible: [{ app: 'Slack' }] });
      ops.windows.mockResolvedValueOnce({ frontmost: { app: process, pid: 10, own: true }, pointer: null, windows: [win(20, 'Slack', 'general', 0), win(10, process, 'Q3 sales', 600, true)] });
      const behind = (await createComputerNav(deps).screen()).screen;
      expect(behind?.own).toBeUndefined();
      expect(behind?.visible?.map((v) => v.app)).toEqual(['MindsHub Cowork']);
    }
  });

  it('without Accessibility, still says which window is in front and what else shows', async () => {
    const { deps, ops } = navDeps({ displays: () => displays }, { accessibility: false, screen: true });
    ops.windows.mockResolvedValueOnce({ frontmost: { app: 'Slack', pid: 20, own: false }, pointer: null, windows: [win(20, 'Slack', 'general', 0), win(30, 'Safari', 'Weather', 800)] });
    const answer = await createComputerNav(deps).screen();
    expect(ops.observe).not.toHaveBeenCalled();
    expect(answer.screen).toMatchObject({ app: 'Slack', window_title: 'general', summary: [], visible: [{ app: 'Safari' }] });
  });
});

describe('the dev logs, in the recording folder', () => {
  it('writes a start\'s timing and a turn\'s screen with known fields only, and nothing when recording is off', async () => {
    const recordDev = vi.fn(async () => {});
    const nav = createComputerNav(navDeps({ recordDev }).deps);
    expect(await nav.devLog('timing', { total_ms: 812.4, mic_ms: 'x', said: 'hello' })).toEqual({ ok: true });
    const [file, line] = recordDev.mock.calls[0] as unknown as [string, string];
    expect(file).toBe('call-timing.jsonl');
    expect(JSON.parse(line)).toMatchObject({ total_ms: 812, mic_ms: null });
    expect(line).not.toContain('hello');
    await nav.devLog('turn', { screen_sent: false, why: 'Accessibility is off.', capabilities: ['open_app', 3], registered: true, server_reason: 'not_registered', title: 'Secret' });
    const [turnFile, turnLine] = recordDev.mock.calls[1] as unknown as [string, string];
    expect(turnFile).toBe('voice-turns.jsonl');
    expect(JSON.parse(turnLine)).toMatchObject({ screen_sent: false, why: 'Accessibility is off.', capabilities: ['open_app'], registered: true, server_reason: 'not_registered' });
    expect(turnLine).not.toContain('Secret');
    await nav.devLog('speech', { event: 'speech_cut', source: 'gpt-live', by: 'task-failed', why: 'sentence end', priority: 2, waited_ms: 310.6, content: 'Secret' });
    const [speechFile, speechLine] = recordDev.mock.calls[2] as unknown as [string, string];
    expect(speechFile).toBe('voice-turns.jsonl');
    expect(JSON.parse(speechLine)).toMatchObject({ event: 'speech_cut', source: 'gpt-live', by: 'task-failed', why: 'sentence end', priority: 2, waited_ms: 311 });
    expect(speechLine).not.toContain('Secret');
    expect(await nav.devLog('other', {})).toEqual({ error: 'There is no such log.' });
    recordDev.mockRejectedValueOnce(new Error('disk'));
    expect(await nav.devLog('timing', {})).toEqual({ error: "I couldn't write the log." });
    expect(await createComputerNav(navDeps().deps).devLog('timing', {})).toEqual({ error: 'Recording is off.' });
  });

  it('writes the words said and heard to voice-text.jsonl only when text recording is on as well', async () => {
    const recordDev = vi.fn(async () => {});
    expect(await createComputerNav(navDeps({ recordDev }).deps).devLog('text', { event: 'said', text: 'On it.' })).toEqual({ error: 'Recording is off.' });
    expect(recordDev).not.toHaveBeenCalled();
    const nav = createComputerNav(navDeps({ recordDev, recordText: true }).deps);
    expect(await nav.devLog('text', { event: 'said', text: 'On it.', t: 12, cut: false })).toEqual({ ok: true });
    const [file, line] = recordDev.mock.calls[0] as unknown as [string, string];
    expect(file).toBe('voice-text.jsonl');
    expect(JSON.parse(line)).toMatchObject({ event: 'said', text: 'On it.', t: 12, cut: false });
    expect(await nav.devLog('text', { text: 'no event' })).toEqual({ error: 'There is no such log.' });
    recordDev.mockRejectedValueOnce(new Error('disk'));
    expect(await nav.devLog('text', { event: 'heard' })).toEqual({ error: "I couldn't write the log." });
  });

  it('keeps a dev text row flat and short', () => {
    const row = devTextRow({ event: 'route', said: 'x'.repeat(DEV_TEXT_MAX + 10), n: Number.NaN, list: [1], nested: { a: 1 }, ok: true, none: null, at: 'forged' }, 0);
    expect(row).toEqual({ at: new Date(0).toISOString(), event: 'route', said: 'x'.repeat(DEV_TEXT_MAX), ok: true, none: null });
    expect(devTextRow(null, 0)).toBeNull();
    expect(devTextRow(['event'], 0)).toBeNull();
  });
});

describe("a browser's tabs (owner retest)", () => {
  const TABS = [
    { window: 1, tab: 1, title: 'News', url: 'https://news.example.com', active: false },
    { window: 1, tab: 2, title: 'Inbox', url: 'https://mail.example.com', active: true },
  ];
  const BROWSERS = ['google chrome', 'safari'];
  const fakeTabs = (allowed = true) => ({
    handles: vi.fn((app: string) => BROWSERS.includes(app.toLowerCase())),
    list: vi.fn(async () => ({ tabs: TABS })), switchTo: vi.fn(async () => ({ ok: true as const })), allowed: vi.fn(() => allowed),
  });

  it('lists and switches through the browser, for browsers only, where a helper ships', async () => {
    const tabs = fakeTabs();
    const nav = createComputerNav(navDeps({ tabs }).deps);
    expect(await nav.tabs('Google Chrome', 'list')).toEqual({ tabs: TABS });
    expect(await nav.tabs('Safari', 'switch', 1, 2)).toEqual({ ok: true });
    expect(tabs.switchTo).toHaveBeenCalledWith('Safari', 1, 2);
    expect(await nav.tabs('Slack', 'list')).toEqual({ error: "I can't list Slack's tabs." });
    expect(await createComputerNav(navDeps({ tabs, supported: () => false }).deps).tabs('Google Chrome', 'list')).toEqual({ error: 'That only works in the desktop app on a Mac or a PC.' });
    expect(tabs.list).toHaveBeenCalledTimes(1);
  });

  it('the screen carries a browser\'s tab titles once it let them be read; it never asks for the permission itself', async () => {
    const chrome = { ...OBSERVED, elements: { ...OBSERVED.elements, app: 'Google Chrome', items: TABLE } };
    const allowed = fakeTabs(true);
    const { deps, ops } = navDeps({ tabs: allowed });
    ops.observe.mockResolvedValue(chrome as never);
    expect((await createComputerNav(deps).screen()).screen?.tabs).toEqual({ titles: ['News', 'Inbox'], active: 'Inbox' });
    const notYet = fakeTabs(false);
    const second = navDeps({ tabs: notYet });
    second.ops.observe.mockResolvedValue(chrome as never);
    expect((await createComputerNav(second.deps).screen()).screen).not.toHaveProperty('tabs');
    expect(notYet.list).not.toHaveBeenCalled();
  });

  it('a read asks the helper for what the windows say (contract v1.5) and passes it on', async () => {
    const { deps, ops } = navDeps();
    const text = { lines: [{ text: 'Hello', path: 'Messages' }], cut: false };
    ops.observe.mockResolvedValueOnce({ ...OBSERVED, elements: { ...OBSERVED.elements, text } } as never);
    const read = await createComputerNav(deps).observe('zoom.us', false, false, false, true);
    expect(ops.observe).toHaveBeenCalledWith({ frame: false, elements: true, text: true, keep_stop: true, target_app: 'zoom.us' });
    expect((read.observation?.elements as { text: unknown }).text).toEqual(text);
  });
});

/* ENG-5822: a task that names an app on Windows. The Start menu lists "Word" under an
   AppUserModelID; the running app is "Microsoft Word", winword.exe. The renderer reads it by
   resolve's bundle, else its name (computerNav.js targetOf). */
describe('a named app on Windows, from the Start menu to an act', () => {
  const fixture = JSON.parse(readFileSync(path.join(__dirname, '__fixtures__', 'start-menu-apps.json'), 'utf8')) as { apps: unknown[] };
  const startMenu = parseStartApps(JSON.stringify(fixture.apps));
  const WORD = {
    ...OBSERVED,
    elements: { ...OBSERVED.elements, app: 'Microsoft Word', bundle: 'winword.exe', pid: 77, items: TABLE.map((i) => ({ ...i, path: 'Microsoft Word' })) },
    frontmost: { app: 'Microsoft Word', bundle: 'winword.exe', pid: 77 },
  };

  it('opens "Word", reads the running Microsoft Word as it, and acts on it', async () => {
    const { deps, ops } = navDeps({ apps: { list: async () => startMenu }, appMatch: WINDOWS_APP_MATCH });
    const nav = createComputerNav(deps);
    const resolved = await nav.resolve('Word');
    expect(resolved).toEqual({ app: { name: 'Word', bundle: '' } });
    const target = 'app' in resolved ? resolved.app.bundle || resolved.app.name : '';
    ops.observe.mockResolvedValueOnce(WORD);
    const read = await nav.observe(target);
    expect(ops.observe).toHaveBeenLastCalledWith(expect.objectContaining({ target_app: 'Word' }));
    expect(read).toMatchObject({ observation: { elements: { app: 'Microsoft Word' } } });
    expect(await nav.actBody({ frame_seq: 9, table_id: 't9', commands: [{ op: 'el_press', n: 3 }] })).toEqual({ ok: true, label: 'Contacts', results: [{ i: 0, ok: true }] });
    // "Microsoft Word" finds the Start menu's "Word" too.
    expect(await nav.resolve('Microsoft Word')).toEqual({ app: { name: 'Word', bundle: '' } });
  });

  it('reads an .exe entry by its exe name, and says so when another app answers', async () => {
    const { deps, ops } = navDeps({ apps: { list: async () => startMenu }, appMatch: WINDOWS_APP_MATCH });
    const nav = createComputerNav(deps);
    expect(await nav.resolve('notepad++')).toEqual({ app: { name: 'Notepad++', bundle: 'notepad++.exe' } });
    // Word isn't running: the helper read the front app instead.
    ops.observe.mockResolvedValueOnce({ ...WORD, elements: { ...WORD.elements, app: 'Notepad', bundle: 'notepad.exe' } });
    expect(await nav.observe('Word')).toEqual({ error: "Word isn't open." });
  });
});

/* ENG-5822: Windows asks for neither screen nor accessibility; its helper's permission_missing
   means an app running as administrator, which no Settings page can fix. */
describe('an app running as administrator, on Windows', () => {
  const pc = { asks: ['microphone'] as const };
  const elevated = new ComputerError('permission_missing', "That app is running as administrator, so Cowork can't control it.");

  it("says so in the helper's words, and opens no settings page", async () => {
    const { deps, ops } = navDeps(pc);
    const nav = createComputerNav(deps);
    ops.observe.mockRejectedValueOnce(elevated);
    expect(await nav.observe('Registry Editor')).toEqual({ error: elevated.message });
    await nav.observe('zoom.us');
    ops.act.mockRejectedValueOnce(elevated);
    expect(await nav.actBody({ frame_seq: 9, table_id: 't9', commands: [{ op: 'el_press', n: 3 }] })).toEqual({ error: elevated.message, label: 'Contacts' });
    ops.act.mockResolvedValueOnce({ ok: true, results: [{ i: 0, ok: false, error: 'permission_missing', message: elevated.message }], stopped: null, last_seq: 9 });
    expect(await nav.actBody({ frame_seq: 9, table_id: 't9', commands: [{ op: 'el_press', n: 3 }] })).toMatchObject({ error: elevated.message });
    ops.act.mockResolvedValueOnce({ ok: true, results: [{ i: 0, ok: false, error: 'permission_missing' }], stopped: null, last_seq: 9 });
    expect(await nav.actBody({ frame_seq: 9, table_id: 't9', commands: [{ op: 'el_press', n: 3 }] })).toMatchObject({ error: ELEVATED });
    expect(deps.openPrivacy).not.toHaveBeenCalled();
  });

  it('reads a blocked table and a held frame as the administrator app, not a password field', async () => {
    const { deps, ops } = navDeps(pc);
    const nav = createComputerNav(deps);
    ops.observe.mockResolvedValueOnce({ ...OBSERVED, elements: { ...OBSERVED.elements, blocked: 'elevated', items: [] } });
    expect(await nav.observe('zoom.us')).toEqual({ error: "zoom.us is running as administrator, so Cowork can't control it." });
    expect(heldMessage({ reason: 'elevated', since: 1 })).toBe("The app in front is running as administrator, so I won't look at it.");
    expect(heldMessage({ reason: 'mask_scan_incomplete', since: 1 })).toBe("A password field is on screen, so I won't look at it.");
  });

  it('still opens the pane on a Mac', async () => {
    const { deps, ops } = navDeps();
    ops.observe.mockRejectedValueOnce(new ComputerError('permission_missing', 'no ax'));
    expect(await createComputerNav(deps).observe('zoom.us')).toEqual({ error: needsAccessibility('MindsHub Cowork') });
    expect(deps.openPrivacy).toHaveBeenCalledWith('accessibility');
  });
});

describe('desktops: looking across and moving between them (contract v1.8, ENG-5822 owner retest)', () => {
  const list = async () => [
    { name: 'Terminal', path: '/System/Applications/Utilities/Terminal.app', bundle: 'com.apple.Terminal' },
    { name: 'Slack', path: '/Applications/Slack.app', bundle: 'com.tinyspeck.slackmacgap' },
    { name: 'Google Chrome', path: '/Applications/Google Chrome.app', bundle: 'com.google.Chrome' },
  ];
  // The helper, on desktop `at`: the sample's windows, those on it on screen. `ownFront`: Cowork in front until a raise.
  function desktops(start = 1, ownFront = false) {
    let at = start;
    // The window last raised: in front of its desktop's others.
    let raised = 0;
    const sample = WINDOWS_SAMPLE as unknown as { everywhere: { id: number; desktop: number | null; app: string; pid: number; title: string }[] };
    const windows = vi.fn(async () => {
      const here = sample.everywhere.filter((w) => w.desktop === at).sort((a, b) => Number(b.id === raised) - Number(a.id === raised));
      return {
        ...WINDOWS_SAMPLE,
        frontmost: ownFront && !raised ? { app: 'Cowork', pid: 1, own: true } : here[0] ? { app: here[0].app, pid: here[0].pid, own: false } : null,
        windows: [
          ...(ownFront && !raised ? [{ pid: 1, app: 'Cowork', title: 'Cowork', own: true, x: 0, y: 25, width: 1200, height: 800 }] : []),
          ...here.map((w) => ({ pid: w.pid, app: w.app, title: w.title, own: false, x: 0, y: 25, width: 1200, height: 800 })),
        ],
        desktops: { ...WINDOWS_SAMPLE.desktops, current: at },
        everywhere: [...sample.everywhere].sort((a, b) => Number(b.id === raised) - Number(a.id === raised)).map((w) => ({ ...w, on_screen: w.desktop === at })),
      };
    });
    const ids: Record<number, number> = { 1: 3, 2: 7, 3: 11 };
    const desktop = vi.fn(async (input: { op: string; to?: number; space?: number; id?: number }) => {
      const from = at;
      at = input.op === 'switch'
        ? Number(Object.keys(ids).find((n) => ids[Number(n)] === input.space) ?? input.to)
        : Number(sample.everywhere.find((w) => w.id === input.id)?.desktop);
      if (input.op === 'window') raised = Number(input.id);
      return { ok: true, from, from_space: ids[from], to: at, via: input.op === 'switch' ? 'keys' : 'activate', ms: 400 };
    });
    return { windows, desktop, at: () => at };
  }
  function setup(start = 1, extra: Partial<NavDeps> = {}, ownFront = false) {
    const focus = createFocusHistory();
    const d = desktops(start, ownFront);
    const { deps, ops } = navDeps({ apps: { list }, focus, openApp: vi.fn(async () => 'Opened.'), ...extra });
    ops.windows.mockImplementation(d.windows);
    (ops as unknown as { desktop: unknown }).desktop = d.desktop;
    ops.observe.mockImplementation(async (body: Record<string, unknown>) => ({ frame: { seq: 1 }, elements: { table_id: 't', app: body.target_app, items: [], text: { lines: [{ text: 'one' }, { text: 'two' }, { text: '' }, { text: 'three' }, { text: 'four' }] } } }) as never);
    return { nav: createComputerNav(deps), focus, ...d, ops };
  }

  it('"minimize it" changes the app\'s window in front, not its first window in the list', async () => {
    const { nav, ops } = setup(2);
    const windowStep = vi.fn(async (input: { op: string }) => ({ ok: true, op: input.op }));
    Object.assign(ops, { windowStep });
    expect(await nav.windowStep('', '', { op: 'minimize' })).toMatchObject({ ok: true, app: 'Terminal', window: 'build — zsh' });
    expect(windowStep).toHaveBeenCalledWith(expect.objectContaining({ op: 'minimize', id: 102 }));
  });

  it('a window off screen on the desktop in view is minimized in the plan\'s view (macOS 15 keeps its Space)', async () => {
    const { nav, ops, windows } = setup(2);
    const base = await windows() as unknown as { everywhere: { id: number; app: string; desktop: number | null; on_screen: boolean }[] };
    // Slack's window on desktop 2, off screen there (minimized); Terminal's stays in front.
    const hidden = base.everywhere.find((w) => w.desktop === 2 && w.app !== 'Terminal')!;
    ops.windows.mockImplementation(async () => ({ ...base, everywhere: base.everywhere.map((w) => (w.id === hidden.id ? { ...w, on_screen: false } : w)) }) as never);
    ops.observe.mockResolvedValue({ ...OBSERVED, elements: { ...OBSERVED.elements, app: 'Terminal' } } as never);
    const view = await nav.planGiven('Terminal') as { given: { windows: { id: number; minimized?: boolean; desktop: number | null }[] } };
    expect(view.given.windows.find((w) => w.id === hidden.id)).toMatchObject({ minimized: true });
    expect(view.given.windows.filter((w) => w.id !== hidden.id && w.desktop !== null).every((w) => !w.minimized)).toBe(true);
  });

  it('carries the app\'s window on this desktop to desktop N by the helper\'s carry, and says why when it can\'t', async () => {
    const { nav, desktop } = setup(2);
    desktop.mockImplementationOnce(async () => ({ ok: true, via: 'ctrl_arrow', from: 2, to: 3, on: [3], ms: 900 }) as never);
    expect(await nav.carryWindow('Terminal', '', 3)).toMatchObject({ ok: true, app: 'Terminal', window: 'build — zsh', desktop: 3, via: 'ctrl_arrow' });
    expect(desktop).toHaveBeenLastCalledWith(expect.objectContaining({ op: 'carry', id: 102, to: 3, space: 11 }));
    desktop.mockImplementationOnce(async () => ({ ok: false, error: 'no_shortcut', from: 2 }) as never);
    expect(await nav.carryWindow('Terminal', '', 3)).toEqual({ error: "I couldn't move Terminal's window to desktop 3: the desktop keys are off in System Settings › Keyboard › Shortcuts › Mission Control." });
    expect(await nav.carryWindow('Terminal', '', 9)).toEqual({ error: "There's no desktop 9." });
  });

  // ENG-5836, contract v1.10.
  it("changes the window the words name, by its number, and says when the helper can't", async () => {
    const { nav, ops } = setup();
    const windowStep = vi.fn(async (input: { op: string }) => ({ ok: true, op: input.op }));
    Object.assign(ops, { windowStep });
    expect(await nav.windowStep('Terminal', 'the build terminal', { op: 'tile', side: 'left' })).toEqual({ ok: true, app: 'Terminal', window: 'build — zsh', op: 'tile' });
    expect(windowStep).toHaveBeenCalledWith({ op: 'tile', side: 'left', id: 102, title: 'build — zsh' });
    windowStep.mockRejectedValueOnce(new ComputerError('bad_command', 'unknown method window'));
    expect(await nav.windowStep('Terminal', '', { op: 'move', x: 1, y: 2 })).toEqual({ error: 'This version of the helper cannot do that yet.' });
    windowStep.mockResolvedValueOnce({ ok: false, error: 'not_settable' } as never);
    expect(await nav.windowStep('Terminal', '', { op: 'resize' })).toMatchObject({ error: expect.stringContaining("doesn't let") });
    expect(await nav.windowStep('Nope App', '', { op: 'move' })).toHaveProperty('error');
  });

  it('the fast path: a short command runs now; anything else is not handled', async () => {
    const v2 = { act: vi.fn(async (b: { commands: unknown[] }) => ({ results: b.commands.map(() => ({ ok: true })) })), noteElements: vi.fn(), kill: vi.fn(() => ({ ok: true as const })), stop: vi.fn(), running: () => true };
    const { nav, ops } = setup(1, { v2 });
    Object.assign(ops, { windowStep: vi.fn(async (input: { op: string }) => ({ ok: true, op: input.op })) });
    expect(await nav.fastStep('write an email to Ana')).toEqual({ handled: false });
    expect(await nav.fastStep('press enter')).toEqual({ handled: true, ok: true, kind: 'key.press', line: 'Done.' });
    // A spoken key goes to whatever is in front, never matched to a window's title (smoke test 7).
    expect(v2.act).toHaveBeenLastCalledWith({ commands: [{ op: 'press', keys: ['return'] }], front: true });
    expect(await nav.fastStep('scroll down')).toMatchObject({ handled: true, ok: true, line: 'Scrolled down.' });
    expect(v2.act.mock.calls.at(-1)?.[0]).toMatchObject({ commands: [{ op: 'scroll', dy: 480, x: expect.any(Number), y: expect.any(Number) }] });
    expect(await nav.fastStep('minimize this')).toMatchObject({ handled: true, ok: true, line: 'Minimized it.' });
    // Teach: nothing shown yet, nothing to repeat.
    expect(await nav.fastStep('same for the next two')).toEqual({ handled: true, error: "I didn't see what to repeat. Show me once first." });
    v2.act.mockResolvedValueOnce({ results: [{ ok: false, error: 'stale_target' }] } as never);
    expect(await nav.fastStep('new tab')).toEqual({ handled: true, error: 'The window changed before I could act.' });
  });

  // ENG-5836, the harness's "scroll down": the helper refused the window's middle and the call said "the window changed".
  it("a scroll the helper refuses at the window's middle (Cowork over it) goes to another point; a failure says what it was", async () => {
    const v2 = { act: vi.fn(async (b: { commands: unknown[] }) => ({ results: b.commands.map(() => ({ ok: true })) })), noteElements: vi.fn(), kill: vi.fn(() => ({ ok: true as const })), stop: vi.fn(), running: () => true };
    const { nav } = setup(1, { v2 });
    v2.act.mockResolvedValueOnce({ results: [{ ok: false, code: 'self_target', error: 'That point is on a Cowork window.' }] } as never);
    expect(await nav.fastStep('scroll down')).toMatchObject({ handled: true, ok: true, line: 'Scrolled down.' });
    const [first, second] = v2.act.mock.calls.slice(-2).map((c) => (c[0] as { commands: { x: number; y: number }[] }).commands[0]);
    expect(second.y).not.toBe(first.y);
    v2.act.mockResolvedValue({ results: [{ ok: false, code: 'self_target', error: 'That point is on a Cowork window.' }] } as never);
    expect(await nav.fastStep('scroll down')).toEqual({ handled: true, error: 'Cowork is in the way of that window.' });
    expect(fastFailure({ error: 'stale_target' })).toBe('The window changed before I could act.');
    expect(fastFailure({ error: 'boom' })).toBe("That didn't go through.");
    expect(scrollPoints(undefined)).toEqual([]);
    expect(scrollPoints({ x: 0, y: 0, width: 100, height: 100 })[0]).toEqual({ x: 50, y: 50 });
  });

  it("a plan never presses a window's title-bar buttons (zoom made a live window full screen)", async () => {
    const { isWindowButton } = await import('./computer-nav');
    const { nav, ops } = setup(1);
    const items = [
      { n: 1, role: 'window_button', name: 'zoom button', x: 1, y: 1 },
      { n: 2, role: 'button', name: 'full screen button', x: 2, y: 1 },
      { n: 3, role: 'button', name: 'Close', x: 3, y: 1 },
    ];
    ops.observe.mockResolvedValue({ ...OBSERVED, elements: { ...OBSERVED.elements, app: 'TextEdit', items } } as never);
    await nav.planGiven('TextEdit');
    for (const n of [1, 2]) {
      ops.act.mockClear();
      const out = await nav.runActions([{ id: 'p', lane: 'fg', kind: 'element.press', target: { element_id: n } }, { id: 'q', lane: 'fg', kind: 'key.press', args: { combo: 'return' } }], 'g');
      expect(out).toEqual({ results: [{ id: 'p', status: 'failed', error: 'refused: a window title-bar button; use window.maximize, window.minimize or window.close' }] });
      expect(ops.act).not.toHaveBeenCalled();
    }
    // A page's own "Close" button is not a window's.
    expect(isWindowButton(items[2])).toBe(false);
    expect((await nav.runActions([{ id: 'c', lane: 'fg', kind: 'element.press', target: { element_id: 3 } }], 'g')).results).toEqual([{ id: 'c', status: 'done' }]);
  });

  // The action orb (voice-aim.ts): it flies to each step's target before the step runs; how the steps ended, then home.
  it('the action orb flies to a step before it runs, shows how the steps ended, and a stop hides it', async () => {
    const order: string[] = [];
    const aim = vi.fn(async (a: { stage: string; point: unknown }) => { order.push(`aim:${a.stage}`); });
    const aimEnd = vi.fn((how: string) => { order.push(`end:${how}`); });
    const { nav, ops } = setup(1, { aim, aimEnd });
    ops.act.mockImplementation((async (b: { commands: unknown[] }) => { order.push('act'); return { results: b.commands.map(() => ({ ok: true })) }; }) as never);
    const items = [{ n: 3, role: 'button', name: 'Bold', x: 40, y: 50 }];
    ops.observe.mockResolvedValue({ ...OBSERVED, elements: { ...OBSERVED.elements, app: 'TextEdit', items } } as never);
    await nav.planGiven('TextEdit');
    await nav.runActions([{ id: 'c', lane: 'fg', kind: 'element.press', target: { element_id: 3 } }], 'g');
    expect(aim).toHaveBeenCalledWith(expect.objectContaining({ stage: 'click', point: { x: 40, y: 50 }, label: '' }));
    expect(order.indexOf('aim:click')).toBeLessThan(order.indexOf('act'));
    expect(order.at(-1)).toBe('end:done');
    // A step with nowhere to go flies nowhere, and ends nothing.
    aim.mockClear(); aimEnd.mockClear();
    await nav.runActions([{ id: 'k', lane: 'fg', kind: 'key.press', args: { combo: 'return' } }], 'g');
    expect(aim).not.toHaveBeenCalled();
    expect(aimEnd).not.toHaveBeenCalled();
    nav.stopActions();
    expect(aimEnd).toHaveBeenLastCalledWith('stopped');
  });

  it("P3: gives the planner its view, runs its actions in order through actBody and main's tools, and records them", async () => {
    const { createVoiceStore } = await import('./voice-store');
    const store = createVoiceStore({ now: () => 1 });
    const { nav, ops } = setup(1, { store });
    Object.assign(ops, { windowStep: vi.fn(async (input: { op: string }) => ({ ok: true, op: input.op })) });
    ops.observe.mockResolvedValue({ ...OBSERVED, elements: { ...OBSERVED.elements, app: 'Terminal' } } as never);
    const view = await nav.planGiven('Terminal') as { given: { stage: { table_id: string; app: string }; windows: unknown[]; capabilities: { kinds: string[]; keys: string[] } } };
    expect(view.given.stage).toMatchObject({ app: 'Terminal', table_id: 't9' });
    // draft.11: what the executor runs goes with every plan.
    expect(view.given.capabilities.keys).toContain('quick_switcher');
    expect(view.given.capabilities.kinds).toEqual(expect.arrayContaining(['read.window', 'key.shortcut', 'window.tile', 'desktop.create']));
    expect(view.given.capabilities.kinds).not.toContain('desktop.move_window');
    expect(view.given.windows.length).toBeGreaterThan(0);
    const out = await nav.runActions([
      { id: 'a1', lane: 'fg', kind: 'window.tile', target: { app: 'Terminal' }, args: { side: 'left' } },
      { id: 'a2', lane: 'fg', kind: 'key.press', args: { combo: 'return' } },
      { id: 'a3', lane: 'fg', kind: 'desktop.move_window' },
      { id: 'a4', lane: 'fg', kind: 'key.press', args: { combo: 'return' } },
    ], 'g1');
    expect(out).toEqual({ results: [{ id: 'a1', status: 'done' }, { id: 'a2', status: 'done' }, { id: 'a3', status: 'unsupported', error: "I can't do desktop.move_window here." }] });
    expect(ops.act).toHaveBeenCalledWith(expect.objectContaining({ table_id: 't9', commands: [{ op: 'press', keys: ['return'] }] }));
    expect(store.recent(20, ['result'])).toHaveLength(3);
    // Teach: a field the person filled while showing it is skipped; one named by its label is found.
    store.write({ kind: 'demonstration', by: 'executor', steps: [{ t: 0, kind: 'click', element: { role: 'textfield', label: 'Name' } }] });
    const items = [{ n: 1, role: 'textfield', name: 'Name', value: 'Dana', x: 1, y: 1 }, { n: 2, role: 'textfield', name: 'Company', value: '', x: 1, y: 2 }];
    ops.observe.mockResolvedValue({ ...OBSERVED, elements: { ...OBSERVED.elements, app: 'Terminal', items } } as never);
    // The server reads the demonstration as {events}.
    expect(((await nav.planGiven('Terminal')) as { given: { demonstration: unknown } }).given.demonstration).toEqual({ events: [{ t: 0, kind: 'click', element: { role: 'textfield', label: 'Name' } }] });
    const filled = await nav.runActions([
      { id: 'c1', lane: 'fg', kind: 'element.set', target: { element_id: 1 }, args: { text: 'X' } },
      { id: 'c2', lane: 'fg', kind: 'element.focus', target: { label: 'company' } },
    ]);
    expect(filled.results).toEqual([{ id: 'c1', status: 'skipped', error: 'the person filled that one' }, { id: 'c2', status: 'done' }]);
    expect(ops.act).toHaveBeenLastCalledWith(expect.objectContaining({ commands: [{ op: 'el_focus', n: 2 }] }));
    // A PC: Windows key names.
    const pc = setup(1, { store, platform: 'win32' });
    pc.ops.observe.mockResolvedValue({ ...OBSERVED, elements: { ...OBSERVED.elements, app: 'Terminal' } } as never);
    await pc.nav.planGiven('Terminal');
    await pc.nav.runActions([{ id: 'b1', lane: 'fg', kind: 'key.shortcut', args: { name: 'select_all' } }]);
    expect(pc.ops.act).toHaveBeenCalledWith(expect.objectContaining({ commands: [{ op: 'press', keys: ['ctrl', 'a'] }] }));
  });

  it("Phase 7: voice reaches Cowork's floating widgets: rearranging, clearing, and window actions by their number", async () => {
    const { fakeCanvas } = await import('../../tests/voice-computer/lib/widgets-spec');
    const { canvas, made } = fakeCanvas();
    const v2 = { act: vi.fn(async (b: { commands: unknown[] }) => ({ results: b.commands.map(() => ({ ok: true })) })), noteElements: vi.fn(), kill: vi.fn(() => ({ ok: true as const })), stop: vi.fn(), running: () => true };
    const { nav, ops } = setup(1, { v2, canvas });
    const art = (title: string) => ({ goal_id: 'g1', title, width: 480, height: 320, t: 1, artifact: { path: `/w/${title}.html` } });
    const a = canvas.show({ ...art('Summary'), card_id: 'c1', kind: 'summary' })!;
    const b = canvas.show({ ...art('People'), card_id: 'c2', kind: 'diagram' })!;
    expect(await nav.fastStep('put them side by side')).toMatchObject({ handled: true, ok: true, kind: 'window.tile' });
    expect(made[0].bounds.x).toBeLessThan(made[1].bounds.x);
    expect(await nav.fastStep('make the diagram bigger')).toMatchObject({ handled: true, ok: true });
    const out = await nav.runActions([{ id: 'w1', lane: 'fg', kind: 'window.close', target: { window_id: a } }], 'g1');
    expect(out).toEqual({ results: [{ id: 'w1', status: 'done' }] });
    expect(made[0].destroyed).toBe(true);
    expect(ops.act).not.toHaveBeenCalled();
    expect(v2.act).not.toHaveBeenCalled();
    expect(await nav.fastStep('clear the widgets')).toEqual({ handled: true, ok: true, kind: 'widgets.clear', line: 'Cleared the widgets. They stay in the feed.' });
    expect(canvas.ids().has(b)).toBe(false);
    // No widgets: the words go on to the usual fast path.
    expect(await nav.fastStep('clear the widgets')).toEqual({ handled: false });
    // The owner's 22:07 call: "Can you open the widget again" shows the last one again, here, no operator turn.
    expect(await nav.fastStep('Can you open the widget again')).toEqual({ handled: true, ok: true, kind: 'widget.show', line: "The widget's back on screen." });
    expect(made.at(-1)).toMatchObject({ shownInactive: true, loaded: expect.objectContaining({ title: 'People' }) });
  });

  // W1 (ENG-5836, the owner's 03:43-03:50 smoke test, made-up titles): widget commands by voice, and the operator's tools.
  it('the owner\'s 05:29 call: "minimize the widget" folds it into the orb (never closes it); restore brings it back; the lines say what is so', async () => {
    const { fakeCanvas } = await import('../../tests/voice-computer/lib/widgets-spec');
    const { canvas, made } = fakeCanvas(() => false, { setTimer: (fn) => { fn(); return 0; }, clearTimer: () => {} });
    const v2 = { act: vi.fn(async (b: { commands: unknown[] }) => ({ results: b.commands.map(() => ({ ok: true })) })), noteElements: vi.fn(), kill: vi.fn(() => ({ ok: true as const })), stop: vi.fn(), running: () => true };
    const { nav } = setup(1, { v2, canvas });
    canvas.show({ goal_id: 't-n', card_id: 'c-n', kind: 'diagram', title: 'Northwind revenue', width: 480, height: 320, t: 1, artifact: { path: '/w/n.html' } });
    const passed = vi.fn();
    registerComputerNav({ handle: (_c, fn) => { passed.mockImplementation(fn); } }, 'nav', () => ({ isDestroyed: () => false, webContents: { mainFrame: 'main' } }), nav);
    expect(await nav.fastStep('minimize the widget')).toEqual({ handled: true, ok: true, kind: 'widget.minimize', line: 'Minimized "Northwind revenue".' });
    expect(made[0]).toMatchObject({ destroyed: false, visible: false });
    expect(canvas.docked().map((d) => d.title)).toEqual(['Northwind revenue']);
    expect(await passed({ senderFrame: 'main' }, 'widget_op', { tool: 'widget_restore', title: 'budget' })).toEqual({ handled: true, error: 'There\'s no minimized widget called "budget"; minimized: Northwind revenue.' });
    expect(await passed({ senderFrame: 'main' }, 'widget_op', { tool: 'widget_restore', title: 'Northwind' })).toEqual({ handled: true, ok: true, kind: 'widget.restore', line: '"Northwind revenue" is back.' });
    expect(made[0].visible).toBe(true);
    expect(await passed({ senderFrame: 'main' }, 'widget_op', { tool: 'widget_restore' })).toEqual({ handled: true, error: 'No widget is minimized.' });
    // "Bring the widget back" after a minimize: the same restore.
    await passed({ senderFrame: 'main' }, 'widget_op', { tool: 'widget_minimize', title: 'northwind' });
    expect(await nav.fastStep('show the Northwind widget again')).toEqual({ handled: true, ok: true, kind: 'widget.restore', line: '"Northwind revenue" is back.' });
    expect(await passed({ senderFrame: 'main' }, 'widget_op', { tool: 'widget_minimize', title: 'budget' })).toEqual({ handled: true, error: 'No widget called "budget" is open; the open ones: Northwind revenue.' });
  });
  it("W1: \"close the Acme widget\", \"open the widget about this performance again\", \"move the widget to the desktop\": main's widget commands", async () => {
    const { fakeCanvas } = await import('../../tests/voice-computer/lib/widgets-spec');
    const { canvas, made } = fakeCanvas();
    const v2 = { act: vi.fn(async (b: { commands: unknown[] }) => ({ results: b.commands.map(() => ({ ok: true })) })), noteElements: vi.fn(), kill: vi.fn(() => ({ ok: true as const })), stop: vi.fn(), running: () => true };
    const { nav, ops } = setup(1, { v2, canvas });
    canvas.show({ goal_id: 't-acme', card_id: 'c-acme', kind: 'diagram', title: 'Acme stock performance (2 weeks)', width: 480, height: 320, t: 1, artifact: { path: '/w/acme.html' } });
    // 03:43: "Can you move the widget to the desktop": this desktop, never the planner.
    expect(await nav.fastStep('Can you move the widget to the desktop')).toEqual({ handled: true, ok: true, kind: 'widget.move', line: 'The widget stays on this desktop now.' });
    expect(made[0].allSpaces).toBe(false);
    // 03:48: "Can you close the Acme's stock performance widget".
    expect(await nav.fastStep("Can you close the Acme's stock performance widget")).toEqual({ handled: true, ok: true, kind: 'widget.close', line: 'Closed "Acme stock performance (2 weeks)".' });
    expect(made[0].destroyed).toBe(true);
    // 03:50: "open the widget about this performance again": shown, and said only once it is on screen.
    expect(await nav.fastStep('Hey, can you open the widget about this performance again')).toEqual({ handled: true, ok: true, kind: 'widget.show', line: "The widget's back on screen." });
    expect(made.at(-1)).toMatchObject({ visible: true, allSpaces: true, loaded: expect.objectContaining({ title: 'Acme stock performance (2 weeks)' }) });
    // The operator's tools (draft.14), through the nav op.
    const passed = vi.fn();
    registerComputerNav({ handle: (_c, fn) => { passed.mockImplementation(fn); } }, 'nav', () => ({ isDestroyed: () => false, webContents: { mainFrame: 'main' } }), nav);
    expect(await passed({ senderFrame: 'main' }, 'widget_op', { tool: 'widget_move', title: 'the Acme one', to: 'all' })).toMatchObject({ handled: true, ok: true, line: 'The widget is on every desktop.' });
    expect(await passed({ senderFrame: 'main' }, 'widget_op', { tool: 'widget_change', title: 'performance', change: 'Make the bars blue' })).toMatchObject({ handled: true, ok: true, line: 'Sending "Make the bars blue" to "Acme stock performance (2 weeks)".' });
    expect(made.at(-1)!.sent.at(-1)).toEqual({ channel: 'voice:widget-fill', payload: { text: 'Make the bars blue' } });
    // step-macros.3: only typed in the ask box, not sent.
    expect(await passed({ senderFrame: 'main' }, 'widget_op', { tool: 'widget_change', title: 'performance', change: 'add a weekly total', send: false })).toMatchObject({ handled: true, ok: true, line: '"add a weekly total" is typed in the ask box of "Acme stock performance (2 weeks)", not sent.' });
    expect(made.at(-1)!.sent.at(-1)).toEqual({ channel: 'voice:widget-fill', payload: { text: 'add a weekly total', send: false } });
    expect(await passed({ senderFrame: 'main' }, 'widget_op', { tool: 'widget_close', title: 'budget' })).toEqual({ handled: true, error: 'No widget called "budget" is open; the open ones: Acme stock performance (2 weeks).' });
    // A widget request handed over as operate_computer (`text`): the same commands; new work is not one.
    expect(await passed({ senderFrame: 'main' }, 'widget_op', { text: 'close the widget' })).toMatchObject({ handled: true, ok: true, kind: 'widget.close' });
    expect(await passed({ senderFrame: 'main' }, 'widget_op', { text: 'make a widget of the weekly numbers' })).toEqual({ handled: false });
    // W4: a generating window for a task, its progress, and Cowork kept behind it.
    expect(await passed({ senderFrame: 'main' }, 'widget_generating', { goal_id: 't-new', title: 'ACME // COMPILING' })).toEqual({ ok: true });
    expect(await passed({ senderFrame: 'main' }, 'widget_progress', { goal_id: 't-new', lines: ['Reading prices'] })).toEqual({ ok: true });
    // Entries: each a step, updated in place by its key; the older lines that come beside them are not sent twice.
    expect(await passed({ senderFrame: 'main' }, 'widget_progress', { goal_id: 't-new', entries: [{ key: 'note-1', kind: 'message', icon: 'note', text: "I'll check", status: 'running' }, { key: 'bad' }], lines: ["I'll check"] })).toEqual({ ok: true });
    const hud = made.at(-1)!.sent.filter((m: { channel: string }) => m.channel === 'voice:widget-progress').slice(-1);
    expect(hud).toEqual([{ channel: 'voice:widget-progress', payload: expect.objectContaining({ entry: { key: 'note-1', kind: 'message', icon: 'note', text: "I'll check", status: 'running' } }) }]);
    expect(await passed({ senderFrame: 'main' }, 'widget_shows_for', { goal_id: 't-new' })).toEqual({ shows: true });
    // The open widgets for the operator: titles only, never their content.
    const listed = await passed({ senderFrame: 'main' }, 'widget_list', {}) as { widgets: Array<Record<string, unknown>> };
    expect(listed.widgets.length).toBeGreaterThan(0);
    for (const w of listed.widgets) expect(Object.keys(w).every((k) => k === 'title' || k === 'minimized')).toBe(true);
    expect(listed.widgets.map((w) => w.title)).toContain('ACME // COMPILING');
    expect(ops.act).not.toHaveBeenCalled();
    expect(v2.act).not.toHaveBeenCalled();
  });

  it('a spoken stop ends a runActions under way at its next action, on every lane, and the next one runs again', async () => {
    const v2 = { act: vi.fn(async (b: { commands: unknown[] }) => ({ results: b.commands.map(() => ({ ok: true })) })), noteElements: vi.fn(), kill: vi.fn(() => ({ ok: true as const })), stop: vi.fn(), running: () => true };
    const { nav, ops } = setup(1, { v2 });
    let stopNow = true;
    const windowStep = vi.fn(async (input: { op: string }) => { if (stopNow) { stopNow = false; nav.stopActions(); } return { ok: true, op: input.op }; });
    Object.assign(ops, { windowStep });
    const out = await nav.runActions([
      { id: 'a1', lane: 'fg', kind: 'window.tile', target: { app: 'Terminal' }, args: { side: 'left' } },
      { id: 'a2', lane: 'fg', kind: 'window.tile', target: { app: 'Terminal' }, args: { side: 'right' } },
    ], 'g1');
    expect(out).toEqual({ results: [{ id: 'a1', status: 'done' }], stopped: true });
    expect(v2.kill).toHaveBeenCalledWith('stop');
    expect(windowStep).toHaveBeenCalledTimes(1);
    expect(await nav.runActions([{ id: 'b1', lane: 'fg', kind: 'window.tile', target: { app: 'Terminal' }, args: { side: 'left' } }])).toEqual({ results: [{ id: 'b1', status: 'done' }] });
  });

  it('v1.12: makes a desktop and records it; removes only a desktop it made, never the person\'s', async () => {
    const { createDesktopRegistry } = await import('./voice-desktops');
    let file = '';
    const desktops = createDesktopRegistry({ now: () => 1, read: () => file, write: (t) => { file = t; } });
    const v2 = { act: vi.fn(async (b: { commands: unknown[] }) => ({ results: b.commands.map(() => ({ ok: true })) })), noteElements: vi.fn(), kill: vi.fn(() => ({ ok: true as const })), stop: vi.fn(), running: () => true };
    const { nav, ops } = setup(1, { v2, desktops });
    const desktop = vi.fn(async (input: { op: string; space?: number }) => (input.op === 'create' ? { ok: true, space: 6871, via: 'mission_control' } : { ok: true, space: input.space }));
    Object.assign(ops, { desktop });
    expect(await nav.fastStep('make a new desktop')).toMatchObject({ handled: true, ok: true, line: 'A new desktop is ready.' });
    expect(desktops.owns(6871)).toBe(true);
    // The person's desktop 12: refused before the helper is asked.
    expect(await nav.removeDesktop(12)).toEqual({ error: 'I only remove a desktop I made.' });
    expect(desktop).not.toHaveBeenCalledWith(expect.objectContaining({ op: 'remove', space: 12 }));
    const out = await nav.runActions([{ id: 'd1', lane: 'fg', kind: 'desktop.remove', args: {} }], 'g1');
    expect(out).toEqual({ results: [{ id: 'd1', status: 'done' }] });
    expect(desktop).toHaveBeenLastCalledWith({ op: 'remove', space: 6871 });
    expect(desktops.owns(6871)).toBe(false);
    desktop.mockResolvedValueOnce({ ok: false, error: 'not_created' } as never);
    expect(await nav.makeDesktop()).toEqual({ error: "I couldn't make a new desktop." });
    // A PC: no id; removed only right after Cowork made it.
    const pc = setup(1, { v2, desktops, platform: 'win32' });
    const pcDesk = vi.fn(async (input: { op: string }) => (input.op === 'create' ? { ok: true, space: null, via: 'keys' } : { ok: true }));
    Object.assign(pc.ops, { desktop: pcDesk });
    expect(await pc.nav.removeDesktop()).toEqual({ error: 'I only remove a desktop I made.' });
    expect(await pc.nav.makeDesktop('q1')).toEqual({ ok: true, space: null });
    expect(await pc.nav.removeDesktop()).toEqual({ ok: true });
    expect(pcDesk).toHaveBeenLastCalledWith({ op: 'remove', current: true });
  });

  it('on a PC (no desktops), a window step finds the window by the handle `windows` lists (v1.10)', async () => {
    const { nav, ops } = setup();
    const pcWindows = { frontmost: { app: 'Terminal', pid: 7, own: false }, pointer: null, windows: [{ id: 4242, pid: 7, app: 'Terminal', title: 'build — zsh', own: false, x: 0, y: 0, width: 800, height: 600 }], running: [{ app: 'Terminal', bundle: 'com.apple.Terminal', pid: 7 }] };
    ops.windows.mockResolvedValue(pcWindows as never);
    Object.assign(ops, { windowStep: vi.fn(async () => ({ ok: true, op: 'tile' })) });
    expect(await nav.windowStep('Terminal', 'tile terminal left', { op: 'tile', side: 'left' })).toMatchObject({ ok: true, app: 'Terminal' });
    expect((ops as unknown as { windowStep: ReturnType<typeof vi.fn> }).windowStep).toHaveBeenCalledWith(expect.objectContaining({ id: 4242, op: 'tile', side: 'left' }));
  });

  it('Phase 6: background work that needs the screen waits for the person to be idle, then asks (or goes, if allowed)', async () => {
    let idle = 0;
    const { nav, ops } = setup(1, { idleMs: () => idle });
    expect(nav.backgroundRoute('summarize my inbox in the background')).toEqual({ background: true, connector: true, consented: false });
    expect(nav.backgroundRoute('open the invoice email when you can')).toMatchObject({ background: true, connector: false, consented: true });
    ops.observe.mockResolvedValue({ ...OBSERVED, elements: { ...OBSERVED.elements, app: 'Terminal' } } as never);
    await nav.planGiven('Terminal');
    idle = 5000;
    const press = [{ id: 'p1', lane: 'fg' as const, kind: 'key.press', args: { combo: 'return' } }];
    expect(await nav.runActions(press, 'g', { background: true })).toEqual({ results: [], ask: 'That needs your screen for a moment. Shall I take it now?' });
    expect(ops.act).not.toHaveBeenCalled();
    expect(await nav.runActions(press, 'g', { background: true, consented: true })).toMatchObject({ results: [{ id: 'p1', status: 'done' }] });
    // A field set by Accessibility alone never waits: it doesn't take the screen.
    idle = 0;
    const set = await nav.runActions([{ id: 's1', lane: 'fg', kind: 'element.set', target: { element_id: 1 }, args: { text: 'Lighthouse', background: true } }], 'g', { background: true });
    expect(set).not.toHaveProperty('waiting');
    // Busy the whole time, then stopped: it gives up untouched.
    const busy = nav.runActions(press, 'g', { background: true, consented: true });
    nav.stopActions();
    expect(await busy).toEqual({ results: [], waiting: true });
  });

  it("Anton's desktop work (the owner's decision): once the person is quiet it goes without asking, unless \"Ask before Anton uses the screen\" is on", async () => {
    let idle = 5000;
    let askFirst = false;
    const saved: boolean[] = [];
    const { nav, ops } = setup(1, { idleMs: () => idle, askAntonScreen: () => askFirst, saveAskAntonScreen: (on: boolean) => { saved.push(on); askFirst = on; } });
    ops.observe.mockResolvedValue({ ...OBSERVED, elements: { ...OBSERVED.elements, app: 'Terminal' } } as never);
    await nav.planGiven('Terminal');
    const press = [{ id: 'p1', lane: 'fg' as const, kind: 'key.press', args: { combo: 'cmd+k' } }];
    expect(nav.askAntonScreen()).toBe(false);
    expect(await nav.runActions(press, 'g', { background: true, anton: true })).toMatchObject({ results: [{ id: 'p1', status: 'done' }] });
    // The person's own background request still asks.
    expect(await nav.runActions(press, 'g', { background: true })).toMatchObject({ ask: 'That needs your screen for a moment. Shall I take it now?' });
    // Switched on: main asks on screen itself (the confirm pill) and goes on a yes; a no ends it as a stop, nothing run.
    expect(nav.setAskAntonScreen(true)).toBe(true);
    expect(saved).toEqual([true]);
    ops.act.mockClear();
    ops.confirm.mockResolvedValueOnce({ ok: true, approved: true, reason: 'approve' } as never);
    expect(await nav.runActions(press, 'g', { background: true, anton: true })).toMatchObject({ results: [{ id: 'p1', status: 'done' }] });
    expect(ops.confirm).toHaveBeenLastCalledWith(expect.objectContaining({ summary: 'Your agent needs the screen for a moment. Go ahead?' }));
    expect(ops.act).toHaveBeenCalledTimes(1);
    ops.confirm.mockResolvedValueOnce({ ok: true, approved: false, reason: 'cancel' } as never);
    expect(await nav.runActions(press, 'g', { background: true, anton: true })).toEqual({ results: [], stopped: true, declined: true });
    expect(ops.act).toHaveBeenCalledTimes(1);
    // While the person types it still waits, whatever the switch says.
    nav.setAskAntonScreen(false);
    idle = 0;
    const busy = nav.runActions(press, 'g', { background: true, anton: true });
    nav.stopActions();
    expect(await busy).toEqual({ results: [], waiting: true });
  });

  it('presses a menu item by its path, in the app brought to the front', async () => {
    const { nav, ops } = setup();
    const menu = vi.fn(async (input: { path: string[] }) => (input.path[0] === 'Format' ? { ok: true, path: input.path } : { ok: false, error: 'element_missing' }));
    Object.assign(ops, { menu });
    expect(await nav.menuPath('Terminal', ['Format', ' Font ', 'Bold'])).toEqual({ ok: true, path: ['Format', 'Font', 'Bold'] });
    expect(await nav.menuPath('', ['View', 'Nope'])).toEqual({ error: "There's no View > Nope menu item." });
    menu.mockResolvedValueOnce({ ok: false, error: 'element_disabled' } as never);
    expect(await nav.menuPath('', ['Edit', 'Undo'])).toEqual({ error: 'Undo is greyed out right now.' });
    expect(await nav.menuPath('', [' '])).toEqual({ error: 'Which menu item?' });
  });

  it('shows a browser tab by its title', async () => {
    let active = 1;
    const tabs = {
      handles: () => true, allowed: () => true,
      list: vi.fn(async () => ({ app: 'Google Chrome', tabs: [1, 2].map((tab) => ({ window: 1, tab, title: tab === 1 ? 'Signup form' : 'News today', url: '', active: tab === active })) })),
      switchTo: vi.fn(async (_a: string, _w: number, tab: number) => { active = tab; return { ok: true as const }; }),
    };
    const { nav } = setup(1, { tabs: tabs as never });
    expect(await nav.tabTo('Google Chrome', 'news')).toEqual({ ok: true, tab: 'News today' });
    expect(await nav.tabTo('Google Chrome', 'News today')).toEqual({ ok: true, tab: 'News today' });
    expect(await nav.tabTo('Google Chrome', 'mail')).toEqual({ error: "There's no mail tab in Google Chrome." });
  });

  it('tells the operator what is on every desktop', async () => {
    const { nav, ops } = setup();
    ops.observe.mockResolvedValue({ elements: { app: 'Terminal', items: [] } } as never);
    expect((await nav.screen()).screen?.desktops?.map((d) => d.desktop)).toEqual(['Desktop 1', 'Desktop 2', 'Google Chrome, full screen', 'Minimized']);
  });

  it('"go to my other desktop": there, with what is on it, and the place before noted for "go back"', async () => {
    const { nav, desktop, focus, at } = setup();
    expect(await nav.desktop({ other: true })).toMatchObject({ desktop: 'Desktop 2', via: 'keys', front: 'Terminal', windows: ['Terminal: build — zsh', 'Slack: general'] });
    expect(desktop).toHaveBeenCalledWith({ op: 'switch', to: 2, space: 7 });
    expect(focus.all()).toEqual([{ app: 'Terminal', window: '', space: 3 }]);
    // "Go back" crosses back to desktop 1, by its Space id (numbers move as macOS rearranges Spaces).
    await nav.focusBack();
    expect(desktop).toHaveBeenLastCalledWith({ op: 'switch', space: 3 });
    expect(at()).toBe(1);
    expect(await nav.desktop({ index: 7 })).toEqual({ error: "There's no such desktop." });
  });

  it('"scan my desktops": each one on this display, timed, its front window\'s last lines, then back', async () => {
    const { nav, desktop, at } = setup();
    const scan = await nav.desktop({ scan: true }) as { desktops: Record<string, unknown>[]; back: boolean };
    expect(scan.desktops.map((d) => d.desktop)).toEqual(['Desktop 1', 'Desktop 2', 'Google Chrome, full screen']);
    expect(scan.desktops[1]).toMatchObject({ current: false, front: 'Terminal: build — zsh', lines: ['two', 'three', 'four'] });
    expect(typeof scan.desktops[1].ms).toBe('number');
    expect(scan.back).toBe(true);
    expect(desktop.mock.calls.map(([c]) => c)).toEqual([{ op: 'switch', to: 2, space: 7 }, { op: 'switch', to: 3, space: 11 }, { op: 'switch', to: 1, space: 3 }]);
    expect(at()).toBe(1);
  });

  it("reads Terminal on the other desktop, not this desktop's stray one; stays put when the one meant is here", async () => {
    const { nav, desktop } = setup();
    expect(await nav.goToWindow('Terminal', 'read my Terminal on the other desktop')).toMatchObject({ went: true, app: 'Terminal', window: 'build — zsh', desktop: 'Desktop 2', from: 1, from_space: 3, to: 2 });
    expect(desktop).toHaveBeenCalledWith({ op: 'window', id: 102, title: 'build — zsh' });
    const here = setup();
    expect(await here.nav.goToWindow('Terminal', 'read the terminal')).toMatchObject({ went: false });
    expect(here.desktop).not.toHaveBeenCalled();
  });

  it('bring_to_front with the words that name the window goes to its desktop', async () => {
    const { nav, desktop } = setup();
    expect(await nav.bringToFront('Slack', { words: 'bring up Slack general' })).toEqual({ app: { name: 'Slack', bundle: 'com.tinyspeck.slackmacgap' }, desktop: 'Desktop 2' });
    expect(desktop).toHaveBeenCalledWith({ op: 'window', id: 103, title: 'general' });
  });

  it('"bring up my terminal": the window used last, raised on its desktop though one of its windows is here; it stays, and a read after it reads that one', async () => {
    const { nav, desktop, focus, at } = setup(1, {}, true);
    focus.note({ app: 'Terminal', window: 'build — zsh', space: 7 });
    expect(await nav.bringToFront('Terminal', { words: 'bring up my terminal' })).toEqual({ app: { name: 'Terminal', bundle: 'com.apple.Terminal' }, desktop: 'Desktop 2' });
    expect(desktop.mock.calls.map(([c]) => c)).toEqual([{ op: 'window', id: 102, title: 'build — zsh' }]);
    expect(at()).toBe(2);
    // The person's next instruction acts on it: no switching away first, nothing back.
    expect(await nav.goToWindow('Terminal', 'read my terminal')).toMatchObject({ went: false, looking: true });
    expect(desktop).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['parked off the displays', { x: -4000, y: -4000, width: 800, height: 600 }],
    ['smaller than a window, on screen', { x: 0, y: 38, width: 160, height: 90 }],
    ['too small for the on-screen list, topmost of all', { x: 0, y: 38, width: 160, height: 90, listed: false }],
  ])('a go-to with only an untitled window of the app in front (%s) raises its titled window, never "already in front"', async (_why, frame) => {
    // The owner-calls Chrome case, made up: an activation left an untitled helper window in front.
    const { nav, desktop, ops } = setup(1, { displays: () => [{ id: 1, x: 0, y: 0, width: 1512, height: 982 }] });
    const { listed = true, ...bounds } = frame as typeof frame & { listed?: boolean };
    const blank = { id: 900, pid: 70, app: 'Terminal', title: '', own: false, on_screen: true, desktop: 1, ...bounds };
    const real = { id: 901, pid: 70, app: 'Terminal', title: 'Q3 — zsh', own: false, on_screen: true, desktop: 1, x: 0, y: 25, width: 1200, height: 800 };
    ops.windows.mockImplementation(async () => ({ ...WINDOWS_SAMPLE, frontmost: { app: 'Terminal', pid: 70, own: false }, windows: (listed ? [blank, real] : [real]).map(({ id: _id, on_screen: _o, desktop: _d, ...w }) => w), desktops: { ...WINDOWS_SAMPLE.desktops, current: 1 }, everywhere: [blank, real] }) as never);
    expect(await nav.bringToFront('Terminal', { words: 'go to terminal' })).toMatchObject({ app: { name: 'Terminal' } });
    expect(desktop).toHaveBeenCalledWith({ op: 'window', id: 901, title: 'Q3 — zsh' });
    // Brought up once, then the helper window takes the focus again: the next go-to raises the real one again.
    desktop.mockClear();
    await nav.bringToFront('Terminal', { words: 'go to terminal' });
    expect(desktop).toHaveBeenCalledWith({ op: 'window', id: 901, title: 'Q3 — zsh' });
  });

  it('the app\'s window topmost while another app is active (its window behind): the go-to still raises it (R2-03 live)', async () => {
    const { nav, desktop, ops } = setup(1, { displays: () => [{ id: 1, x: 0, y: 0, width: 1512, height: 982 }] });
    const term = { id: 901, pid: 70, app: 'Terminal', title: 'Q3 — zsh', own: false, on_screen: true, desktop: 1, x: 0, y: 25, width: 1200, height: 800 };
    const slack = { id: 902, pid: 71, app: 'Slack', title: 'general', own: false, on_screen: true, desktop: 1, x: 40, y: 60, width: 1100, height: 760 };
    ops.windows.mockImplementation(async () => ({ ...WINDOWS_SAMPLE, frontmost: { app: 'Slack', pid: 71, own: false }, windows: [term, slack].map(({ id: _id, on_screen: _o, desktop: _d, ...w }) => w), desktops: { ...WINDOWS_SAMPLE.desktops, current: 1 }, everywhere: [term, slack] }) as never);
    await nav.bringToFront('Terminal', { words: 'go to terminal' });
    expect(desktop).toHaveBeenCalledWith({ op: 'window', id: 901, title: 'Q3 — zsh' });
  });

  it('a window brought up earlier is no longer "looked at" once another app came in front: the go-to raises it again', async () => {
    const { nav, desktop, focus } = setup(1);
    focus.note({ app: 'Terminal', window: 'build — zsh', space: 7 });
    await nav.bringToFront('Terminal', { words: 'bring up my terminal' });
    // The person clicks Slack's window (same desktop) themselves.
    await desktop({ op: 'window', id: 103 });
    desktop.mockClear();
    await nav.bringToFront('Terminal', { words: 'switch to terminal' });
    expect(desktop).toHaveBeenCalledWith({ op: 'window', id: 102, title: 'build — zsh' });
  });

  it('"bring up my terminal" with Terminal in front already: nothing moves', async () => {
    const { nav, desktop, focus } = setup(1);
    focus.note({ app: 'Terminal', window: 'build — zsh', space: 7 });
    expect(await nav.bringToFront('Terminal', { words: 'bring up my terminal' })).toEqual({ app: { name: 'Terminal', bundle: 'com.apple.Terminal' } });
    expect(desktop).not.toHaveBeenCalled();
  });

  it('the opening phrase never moves: the app in front stays, though later words match another desktop\'s window', async () => {
    // The owner's 16:34 call, with made-up words: "open <app> and go to <place>" with the app in front here.
    const { nav, desktop, at } = setup(1);
    expect(await nav.bringToFront('Terminal', { words: 'Hey, can you open Terminal and build the project' })).toEqual({ app: { name: 'Terminal', bundle: 'com.apple.Terminal' } });
    expect(await nav.goToWindow('Terminal', 'open Terminal and go to build')).toMatchObject({ went: false, looking: true });
    expect(desktop).not.toHaveBeenCalled();
    expect(at()).toBe(1);
    // Asking for that window by name still goes there.
    expect(await nav.goToWindow('Terminal', 'go to the build window')).toMatchObject({ went: true, to: 2 });
  });

  // The owner's 17:18 call: activating the app showed its menu bar here and left its window on another Space.
  function activatesOnly(d: ReturnType<typeof desktops>, ops: { windows: { mockImplementation: (f: () => Promise<unknown>) => void } }, { switchFails = false } = {}) {
    let active = '';
    ops.windows.mockImplementation(async () => {
      const r = await d.windows() as Record<string, unknown>;
      // The desktop in view shows no window of its own: only the activated app's menu bar.
      return active ? { ...r, windows: [], frontmost: { app: active, pid: 710, own: false } } : r;
    });
    const real = d.desktop.getMockImplementation()!;
    d.desktop.mockImplementation((async (input: { op: string; id?: number; to?: number; space?: number }) => {
      if (input.op === 'window' && d.at() !== 3) { active = 'Google Chrome'; return { ok: false, from: d.at(), to: 3, via: 'activate', ms: 400 }; }
      if (input.op === 'switch' && switchFails) return { ok: false, error: 'failed' };
      active = '';
      return real(input);
    }) as never);
  }

  it('Chrome on another desktop that activation leaves there: its desktop by the keys, raised, and checked in front', async () => {
    const s0 = setup(1);
    activatesOnly(s0, s0.ops as never);
    expect(await s0.nav.bringToFront('Google Chrome', { words: 'go to Chrome' })).toMatchObject({ app: { name: 'Google Chrome' } });
    expect(s0.desktop.mock.calls.map(([c]) => c.op)).toEqual(['window', 'switch', 'window']);
    expect(s0.at()).toBe(3);
  });

  it('the helper\'s go-to: its path and check logged, and an honest line by its reason when the window isn\'t up', async () => {
    const lines: [string, Record<string, unknown>][] = [];
    for (const [reason, said] of [
      ['desktop_keys_off', 'Google Chrome is on its own full-screen desktop, and the desktop shortcuts are off in System Settings, so I can\'t switch there.'],
      ['app_not_in_front', 'I went to its own full-screen desktop, but I couldn\'t bring Google Chrome\'s window to the front.'],
      ['not_on_its_desktop', 'Google Chrome is on its own full-screen desktop, and I couldn\'t switch there.'],
    ] as const) {
      const s0 = setup(1, { callLog: async (_f: string, line: string) => { const row = JSON.parse(line); lines.push([row.event, row]); } });
      s0.desktop.mockImplementation((async () => ({ ok: false, path: ['a:activate', 'b:arrows', 'c:raise'], reason, from: 1, to: 1, via: 'none' })) as never);
      expect(await s0.nav.bringToFront('Google Chrome', { words: 'go to Chrome' })).toEqual({ error: said, not_front: true });
      expect(s0.desktop).toHaveBeenCalledTimes(1);
    }
    const row = lines.find(([e]) => e === 'go_to_window')?.[1];
    expect(row).toMatchObject({ path: 'a:activate > b:arrows > c:raise', verified: false, reason: 'desktop_keys_off', target_desktop: 3 });
    expect(String(row?.inventory)).toMatch(/^desktops=3 current=1 /);
  });

  it('replay of 17:18 with the helper\'s go-to: Chrome only on another desktop, activation fails, the keys switch, checked, up on its desktop', async () => {
    const lines: Record<string, unknown>[] = [];
    const s0 = setup(1, { callLog: async (_f: string, line: string) => { lines.push(JSON.parse(line)); } });
    const real = s0.desktop.getMockImplementation()!;
    s0.desktop.mockImplementation((async (input: { op: string; id?: number }) => {
      const r = await real(input as never) as Record<string, unknown>;
      return { ...r, ok: true, via: 'keys', path: ['a:activate', 'b:arrows', 'c:raise'], target: 3, focused_is_window: null };
    }) as never);
    // Its own full-screen Space is no desktop to name in the line.
    expect(await s0.nav.bringToFront('Google Chrome', { words: 'go to Chrome' })).toEqual({ app: { name: 'Google Chrome', bundle: 'com.google.Chrome' } });
    expect(s0.at()).toBe(3);
    expect(lines.find((r) => r.event === 'go_to_window')).toMatchObject({ verified: true, path: 'a:activate > b:arrows > c:raise', reason: null });
  });

  it('never says an app is up while its window is on another desktop', async () => {
    const s0 = setup(1, { openApp: vi.fn(async () => 'Opened.') });
    activatesOnly(s0, s0.ops as never, { switchFails: true });
    const went = await s0.nav.bringToFront('Google Chrome', { words: 'go to Chrome', settleMs: 0 } as never);
    expect(went).toMatchObject({ not_front: true });
    expect(s0.at()).toBe(1);
  });

  it('"go to my browser": the browser used last on any desktop, raised there, and it stays', async () => {
    const { nav, desktop, at } = setup(1, { defaultBrowser: () => 'Safari' }, true);
    expect(await nav.browser()).toMatchObject({ app: { name: 'Google Chrome' } });
    expect(await nav.bringToFront('Google Chrome', { words: 'go to my browser' })).toMatchObject({ app: { name: 'Google Chrome' } });
    expect(desktop.mock.calls.map(([c]) => c)).toEqual([{ op: 'window', id: 104, title: 'Docs' }]);
    expect(at()).toBe(3);
    // "Now search for flights": the task reads the browser in front, from where it is.
    expect(await nav.goToWindow('Google Chrome', 'search for flights')).toMatchObject({ went: false });
    expect(desktop).toHaveBeenCalledTimes(1);
  });

  it("writes each call's log under the home in dev: main's moves with Space ids, typed values redacted, never in the call's way", async () => {
    const lines: [string, Record<string, unknown>][] = [];
    const callLog = vi.fn(async (file: string, line: string) => { lines.push([file, JSON.parse(line)]); });
    const { nav } = setup(1, { callLog }, true);
    expect(await nav.devLog('text', { event: 'call_start', kind: 'call' })).toEqual({ ok: true });
    await nav.devLog('text', { event: 'heard', text: 'bring up my terminal' });
    await nav.devLog('text', { event: 'operator_call', name: 'type_text', value: 'hunter2' });
    await nav.bringToFront('Terminal', { words: 'bring up Terminal build' });
    const events = lines.map(([, row]) => row.event);
    expect(events).toEqual(['call_start', 'heard', 'operator_call', 'go_to_window', 'bring_to_front']);
    expect(new Set(lines.map(([file]) => file)).size).toBe(1);
    expect(lines[0][0]).toMatch(/^\d{4}-\d\d-\d\dT[\d-]+Z\.jsonl$/);
    expect(lines[1][1]).toMatchObject({ text: 'bring up my terminal' });
    expect(lines[2][1]).toMatchObject({ value: '[redacted]' });
    expect(JSON.stringify(lines)).not.toContain('hunter2');
    expect(lines[3][1]).toMatchObject({ source: 'main', app: 'Terminal', window_id: 102, raise: true, from: 1, from_space: 3, to: 2, ok: true });
    expect(lines[4][1]).toMatchObject({ app: 'Terminal', raised: true, ok: true });
    // The next call: a new file. A log that can't be written changes nothing.
    await nav.devLog('text', { event: 'call_start' });
    callLog.mockRejectedValue(new Error('disk full'));
    expect(await nav.devLog('text', { event: 'heard', text: 'hi' })).toEqual({ ok: true });
  });

  it("a call log's file stays in its folder, its name only letters, digits, - and _", () => {
    const dir = path.resolve('/home/u/.cowork/memory/voice_calls');
    expect(callLogPath(dir, '2026-12-20T15-04-05-000Z.jsonl')).toBe(path.join(dir, '2026-12-20T15-04-05-000Z.jsonl'));
    expect(callLogPath(dir, '../../.ssh/authorized_keys')).toBe(path.join(dir, 'sshauthorized_keys.jsonl'));
    expect(callLogPath(dir, '/etc/passwd')).toBe(path.join(dir, 'etcpasswd.jsonl'));
    expect(callLogPath(dir, '..')).toBeNull();
    expect(callLogPath(dir, '')).toBeNull();
  });

  it("on a helper with no desktop op (a PC's), says so plainly and reads as before", async () => {
    const { nav, ops } = setup();
    (ops as unknown as { desktop: unknown }).desktop = vi.fn(async () => { throw new ComputerError('bad_command', 'unknown method desktop'); });
    expect(await nav.desktop({ other: true })).toEqual({ error: 'I can only move between desktops on a Mac.' });
    expect(await nav.goToWindow('Terminal', 'the terminal on desktop 2')).toEqual({ went: false });
  });
});

/* Owner live test: "Ask Claude in the terminal to summarize…" failed on the terminal's read-only
   output, and the clipboard didn't work at all. */
describe('typing into a terminal, and the clipboard', () => {
  const items = [
    { n: 1, role: 'terminal', name: 'Terminal output', value: '', enabled: true, focused: true, path: 'terminal', x: 400, y: 300, w: 800, h: 600 },
    { n: 2, role: 'textfield', name: 'Email', value: 'sam@work.test', enabled: true, focused: false, path: '', x: 100, y: 100, w: 200, h: 20 },
    { n: 3, role: 'textfield', name: 'Password', value: '', secure: true, enabled: true, focused: false, path: '', x: 100, y: 140, w: 200, h: 20 },
  ];
  function setup() {
    let board = 'owner text';
    const clipboard = { readText: vi.fn(async () => board), writeText: vi.fn(async (t: string) => { board = t; }) };
    const { deps, ops } = navDeps({ clipboard });
    ops.observe.mockResolvedValue({ ...OBSERVED, elements: { ...OBSERVED.elements, app: 'Terminal', bundle: 'com.apple.Terminal', items } });
    return { nav: createComputerNav(deps), ops, clipboard, board: () => board, set: (t: string) => { board = t; } };
  }

  it("types at the terminal's prompt by keystrokes: nothing focused, selected or cleared", async () => {
    const { nav, ops } = setup();
    await nav.observe('Terminal');
    expect(await nav.actBody({ table_id: 't9', frame_seq: 9, commands: [{ op: 'el_type', n: 1, text: 'ls' }] })).toMatchObject({ ok: true });
    expect(ops.act.mock.calls[0][0].commands).toEqual([{ op: 'type', text: 'ls' }]);
    // A field still gets focus, select all, then the text.
    await nav.actBody({ table_id: 't9', commands: [{ op: 'el_type', n: 2, text: 'x' }] });
    expect(ops.act.mock.calls[1][0].commands).toEqual([{ op: 'el_focus', n: 2 }, { op: 'press', keys: ['cmd', 'a'] }, { op: 'el_type', n: 2, text: 'x' }]);
    // Where the keyboard is, with no control: the same keystrokes.
    await nav.actBody({ table_id: 't9', commands: [{ op: 'type', text: 'pwd' }] });
    expect(ops.act.mock.calls[2][0].commands).toEqual([{ op: 'type', text: 'pwd' }]);
    expect(await nav.actBody({ table_id: 't9', commands: [{ op: 'type' }] })).toEqual({ error: 'There was nothing to type.' });
  });

  it('Return after text typed in a terminal is a send: it asks about what was typed, and a spoken yes lets that one Return go (the owner\'s 05:33 call)', async () => {
    const { deps, ops } = navDeps({ askBefore: () => ({ delete: true, buy: false, send: true }), voiceStepMode: () => true });
    ops.observe.mockResolvedValue({ ...OBSERVED, elements: { ...OBSERVED.elements, app: 'Terminal', bundle: 'com.apple.Terminal', items } });
    const nav = createComputerNav(deps);
    await nav.observe('Terminal');
    // In one batch: the text, then Return.
    expect(await nav.actBody({ table_id: 't9', commands: [{ op: 'el_type', n: 1, text: 'ship it' }, { op: 'press', keys: ['return'] }] })).toEqual({ ask: 'Send "ship it" to the terminal', label: 'terminal', target: 'terminal' });
    expect(ops.act).not.toHaveBeenCalled();
    // A newline in the text is Return too.
    expect(await nav.actBody({ table_id: 't9', commands: [{ op: 'type', text: 'ship it\n' }] })).toMatchObject({ ask: 'Send "ship it" to the terminal' });
    // Typed in one step, Return in the next.
    expect(await nav.actBody({ table_id: 't9', commands: [{ op: 'el_type', n: 1, text: 'ship it' }] })).toMatchObject({ ok: true });
    expect(await nav.actBody({ table_id: 't9', commands: [{ op: 'press', keys: ['return'] }] })).toMatchObject({ ask: 'Send "ship it" to the terminal' });
    // The spoken yes: that Return goes, once; then nothing is left to send, and a bare Return is just a key.
    expect(nav.askSpoken('terminal')).toEqual({ ok: true });
    expect(nav.confirmSpoken()).toEqual({ ok: true });
    expect(await nav.actBody({ table_id: 't9', commands: [{ op: 'press', keys: ['return'] }] })).toMatchObject({ ok: true });
    expect(await nav.actBody({ table_id: 't9', commands: [{ op: 'press', keys: ['return'] }] })).toMatchObject({ ok: true });
  });

  it('a newline typed into a chat app\'s message box is a send: asked about, like Return (the review of #2127)', async () => {
    const { deps, ops } = navDeps({ askBefore: () => ({ delete: true, buy: false, send: true }) });
    const box = { n: 7, role: 'textarea', name: 'Message #general', value: '', enabled: true, layer: null, dialog: null, x: 600, y: 700, w: 400, h: 40, path: 'Slack', focused: true };
    ops.observe.mockResolvedValue({ ...OBSERVED, elements: { ...OBSERVED.elements, app: 'Slack', items: [...TABLE, box] } } as never);
    const nav = createComputerNav(deps);
    await nav.observe('Slack');
    expect(await nav.actBody({ table_id: 't9', commands: [{ op: 'type', text: 'see you at 3\n' }] })).toEqual({ ask: 'Send "see you at 3"', label: 'Message #general', target: 'c7' });
    expect(await nav.actBody({ table_id: 't9', commands: [{ op: 'el_type', n: 7, text: 'see you at 3\nthanks' }] })).toMatchObject({ ask: 'Send "see you at 3"' });
    expect(ops.act).not.toHaveBeenCalled();
    // No newline, or Sending switched off: just typing.
    expect(await nav.actBody({ table_id: 't9', commands: [{ op: 'type', text: 'see you at 3' }] })).toMatchObject({ ok: true });
  });

  it('Reply asks only when its composer holds text; Forward always asks (the review of #2127)', async () => {
    const { deps, ops } = navDeps({ askBefore: () => ({ delete: true, buy: false, send: true }) });
    const reply = { n: 5, role: 'button', name: 'Reply', value: null, enabled: true, layer: null, dialog: null, x: 50, y: 50, w: 40, h: 20, path: 'Mail' };
    const forward = { ...reply, n: 6, name: 'Forward', x: 100 };
    const body = (value: string) => ({ n: 8, role: 'textarea', name: 'message body', value, enabled: true, layer: null, dialog: null, x: 300, y: 300, w: 400, h: 200, path: 'Mail' });
    const nav = createComputerNav(deps);
    const read = async (value: string | null) => {
      ops.observe.mockResolvedValue({ ...OBSERVED, elements: { ...OBSERVED.elements, app: 'Mail', items: [reply, forward, ...(value === null ? [] : [body(value)])] } } as never);
      await nav.observe('Mail');
    };
    await read(null);
    expect(await nav.actBody({ table_id: 't9', commands: [{ op: 'el_press', n: 5 }] })).toMatchObject({ ok: true });
    await read('');
    expect(await nav.actBody({ table_id: 't9', commands: [{ op: 'el_press', n: 5 }] })).toMatchObject({ ok: true });
    await read('Lunch on Friday works.');
    expect(await nav.actBody({ table_id: 't9', commands: [{ op: 'el_press', n: 5 }] })).toEqual({ ask: 'Reply', label: 'Reply' });
    await read(null);
    expect(await nav.actBody({ table_id: 't9', commands: [{ op: 'el_press', n: 6 }] })).toEqual({ ask: 'Forward', label: 'Forward' });
  });

  // The review of #2127: a browser's Forward is its history; it is a send only with a message or a share dialog in view.
  it("a browser's Forward goes ahead, unless a message or a share dialog is in view", async () => {
    const { deps, ops } = navDeps({ askBefore: () => ({ delete: true, buy: false, send: true }) });
    const forward = { n: 6, role: 'button', name: 'Forward', value: null, enabled: true, layer: null, dialog: null as string | null, x: 100, y: 50, w: 40, h: 20, path: 'Example page' };
    const nav = createComputerNav(deps);
    const read = async (items: unknown[]) => {
      ops.observe.mockResolvedValue({ ...OBSERVED, elements: { ...OBSERVED.elements, app: 'Google Chrome', items } } as never);
      await nav.observe('Google Chrome');
    };
    await read([forward]);
    expect(await nav.actBody({ table_id: 't9', commands: [{ op: 'el_press', n: 6 }] })).toMatchObject({ ok: true });
    await read([{ ...forward, dialog: 'Share' }]);
    expect(await nav.actBody({ table_id: 't9', commands: [{ op: 'el_press', n: 6 }] })).toEqual({ ask: 'Forward', label: 'Forward' });
    await read([forward, { n: 8, role: 'textfield', name: 'To', value: '', enabled: true, layer: null, dialog: null, x: 300, y: 100, w: 300, h: 20, path: 'Example page' }]);
    expect(await nav.actBody({ table_id: 't9', commands: [{ op: 'el_press', n: 6 }] })).toEqual({ ask: 'Forward', label: 'Forward' });
  });

  it("the classic path: main's confirm about a terminal's Return holds a yes for it (the pill's, or a spoken one), once", async () => {
    // The review of #2127 (item 5): confirm() kept a question only for c<n> targets, so a yes about 'terminal' approved nothing.
    for (const spoken of [false, true]) {
      const { deps, ops } = navDeps({ askBefore: () => ({ delete: true, buy: false, send: true }) });
      ops.observe.mockResolvedValue({ ...OBSERVED, elements: { ...OBSERVED.elements, app: 'Terminal', bundle: 'com.apple.Terminal', items } });
      ops.confirm.mockResolvedValue(spoken ? { ok: true, approved: false, reason: 'cancel' } : { ok: true, approved: true, reason: 'approve' });
      const nav = createComputerNav(deps);
      await nav.observe('Terminal');
      expect(await nav.actBody({ table_id: 't9', commands: [{ op: 'el_type', n: 1, text: 'ship it' }] })).toMatchObject({ ok: true });
      expect(await nav.actBody({ table_id: 't9', commands: [{ op: 'press', keys: ['return'] }] })).toMatchObject({ ask: 'Send "ship it" to the terminal', target: 'terminal' });
      expect((await nav.confirm('Send "ship it" to the terminal?', 'terminal')).approved).toBe(!spoken);
      if (spoken) expect(nav.confirmSpoken()).toEqual({ ok: true });
      // The step reads the window again before the key: the yes still holds for that terminal, once.
      await nav.observe('Terminal');
      expect(await nav.actBody({ table_id: 't9', commands: [{ op: 'press', keys: ['return'] }] }), String(spoken)).toMatchObject({ ok: true });
      expect(await nav.actBody({ table_id: 't9', commands: [{ op: 'el_type', n: 1, text: 'again' }, { op: 'press', keys: ['return'] }] })).toMatchObject({ ask: 'Send "again" to the terminal' });
    }
  });

  it("copies a field's text, never a password's; sets and reads the clipboard", async () => {
    const { nav, ops, board } = setup();
    await nav.observe('Terminal');
    expect(await nav.clipboard({ op: 'copy', n: 2 })).toEqual({ ok: true, chars: 13 });
    expect(board()).toBe('sam@work.test');
    expect(await nav.clipboard({ op: 'copy', n: 3 })).toEqual({ error: "I won't copy a password field." });
    expect(await nav.clipboard({ op: 'write', text: 'jane@work.test' })).toEqual({ ok: true, chars: 14 });
    expect(await nav.clipboard({ op: 'read' })).toEqual({ text: 'jane@work.test' });
    expect(await nav.clipboard({ op: 'copy', n: 99 })).toEqual({ error: 'The window changed before I could act.' });
    expect(ops.act).not.toHaveBeenCalled();
  });

  it('copies the selection by the copy key and reads it back; with nothing selected, the clipboard is as it was', async () => {
    const { nav, ops, set, board } = setup();
    await nav.observe('Terminal');
    ops.act.mockImplementationOnce(async (body: { commands: unknown[] }) => { set('selected words'); return { ok: true, results: body.commands.map((_, i) => ({ i, ok: true })) }; });
    expect(await nav.clipboard({ op: 'copy' })).toEqual({ ok: true, chars: 14 });
    expect(ops.act.mock.calls[0][0].commands).toEqual([{ op: 'press', keys: ['cmd', 'c'] }]);
    set('before');
    expect(await nav.clipboard({ op: 'copy' })).toEqual({ error: 'Nothing was selected to copy.' });
    expect(board()).toBe('before');
  });

  it('pastes into a field (focused first) or at the terminal prompt', async () => {
    const { nav, ops } = setup();
    await nav.observe('Terminal');
    expect(await nav.clipboard({ op: 'paste', n: 2 })).toEqual({ ok: true });
    expect(ops.act.mock.calls[0][0].commands).toEqual([{ op: 'el_focus', n: 2 }, { op: 'press', keys: ['cmd', 'v'] }]);
    await nav.clipboard({ op: 'paste', n: 1 });
    expect(ops.act.mock.calls[1][0].commands).toEqual([{ op: 'press', keys: ['cmd', 'v'] }]);
  });

  it('without a clipboard, or when it throws, says so', async () => {
    const { deps } = navDeps();
    expect(await createComputerNav(deps).clipboard({ op: 'read' })).toEqual({ error: "I can't use the clipboard here." });
    const broken = navDeps({ clipboard: { readText: async () => { throw new Error('x'); }, writeText: async () => {} } });
    expect(await createComputerNav(broken.deps).clipboard({ op: 'read' })).toEqual({ error: "I couldn't use the clipboard." });
  });
});

describe('attention while the person speaks (contract v1.9)', () => {
  const read = (id: number, title: string) => ({
    front: { app: 'Google Chrome', pid: 710, own: false }, window: { title, id }, space: 6,
    focused: { role: 'textfield', name: 'Email' }, under_pointer: null, clipboard_count: 3, ms: 5,
  });
  function setup() {
    const lines: Record<string, unknown>[] = [];
    const { deps, ops } = navDeps({ callLog: async (_f, line) => { lines.push(JSON.parse(line)); } });
    const attention = vi.fn(async () => read(7, 'harness form'));
    const desktop = vi.fn(async () => ({ ok: true, ms: 300 }));
    Object.assign(ops as unknown as Record<string, unknown>, { attention, desktop });
    return { nav: createComputerNav(deps), attention, desktop, lines };
  }

  it('"paste what I copied into this" while another window came up: the form they looked at comes back first', async () => {
    const { nav, attention, desktop, lines } = setup();
    await nav.attention({ op: 'start' });
    attention.mockResolvedValue(read(9, 'harness decoy'));
    const took = await nav.attention({ op: 'take', words: 'paste what I copied into this' });
    expect(took).toMatchObject({ app: 'Google Chrome', deictic: true, restored: true, line: expect.stringContaining('the textfield "Email" focused') });
    expect(desktop).toHaveBeenCalledWith({ op: 'window', id: 7, title: 'harness form' });
    expect(lines.map((l) => l.event)).toEqual(expect.arrayContaining(['attention_take', 'attention_restore']));
  });

  it('a take records its anchors and demonstration for the planner (teach)', async () => {
    const { createVoiceStore } = await import('./voice-store');
    const store = createVoiceStore({ now: () => 1 });
    const { deps, ops } = navDeps({ store });
    const chart = { role: 'image', name: 'Revenue', app: 'Google Chrome', bounds: { x: 10, y: 10, width: 100, height: 50 } };
    const attention = vi.fn(async () => ({ ...read(7, 'harness chart'), focused: null, under_pointer: chart }));
    Object.assign(ops as unknown as Record<string, unknown>, { attention });
    const nav = createComputerNav(deps);
    await nav.attention({ op: 'start' });
    await nav.attention({ op: 'take', words: 'This is the revenue chart.' });
    expect(store.recent(5, ['anchor'])).toMatchObject([{ anchor: { name: 'revenue chart', element: { role: 'image', label: 'Revenue' }, crop: { x: 0, y: 0 } } }]);
  });

  it('words that point nowhere move nothing; nothing to take answers none', async () => {
    const { nav, attention, desktop } = setup();
    await nav.attention({ op: 'start' });
    attention.mockResolvedValue(read(9, 'harness decoy'));
    expect(await nav.attention({ op: 'take', words: 'go to my terminal and type ls' })).toMatchObject({ deictic: false, restored: false });
    expect(desktop).not.toHaveBeenCalled();
    expect(await nav.attention({ op: 'take', words: 'copy this' })).toEqual({ none: true });
  });

  it("a helper without attention (a PC's): the window list stands in", async () => {
    const lines: Record<string, unknown>[] = [];
    const { deps, ops } = navDeps({ callLog: async (_f, line) => { lines.push(JSON.parse(line)); } });
    Object.assign(ops as unknown as Record<string, unknown>, { attention: vi.fn(async () => { throw new ComputerError('bad_command', 'unknown method attention'); }) });
    ops.windows.mockResolvedValue({ frontmost: { app: 'Notepad', pid: 4, own: false }, pointer: { x: 1, y: 1 }, windows: [] });
    const nav = createComputerNav(deps);
    await nav.attention({ op: 'start' });
    expect(await nav.attention({ op: 'take', words: 'what is this' })).toMatchObject({ app: 'Notepad', deictic: true, restored: false });
  });
});

describe('dragAWay', () => {
  const items = new Map([[1, { n: 1, role: 'splitter', name: '', x: 260, y: 400, w: 2, h: 800 }], [2, { n: 2, role: 'row', name: 'Groceries', x: 100, y: 100, w: 200, h: 20 }], [3, { n: 3, role: 'statictext', name: 'Note', x: 900, y: 100, w: 200, h: 20 }]]);
  const drag = (args: Record<string, unknown>) => ({ id: 'd', lane: 'fg' as const, kind: 'pointer.drag', target: { element_id: 1 }, args });
  it("moves a divider by a share of its pane: bit 5%, some 15%, lot 30% of the window's elements end to end", () => {
    // Elements span 0..1000.
    expect(pointedAt(drag({ direction: 'right', amount: 'some' }), { items }, 1).args).toMatchObject({ from: { x: 260, y: 400 }, to: { x: 410, y: 400 } });
    expect(pointedAt(drag({ direction: 'left', amount: 'bit' }), { items }, 1).args).toMatchObject({ to: { x: 210, y: 400 } });
    expect(pointedAt(drag({ direction: 'right', amount: 'lot' }), { items }, 1).args).toMatchObject({ to: { x: 560, y: 400 } });
    // A split group around it is the pane.
    const split = new Map([...items, [4, { n: 4, role: 'splitgroup', name: '', x: 300, y: 400, w: 600, h: 800 }]]);
    expect(pointedAt(drag({ direction: 'right', amount: 'some' }), { items: split }, 1).args).toMatchObject({ to: { x: 350, y: 400 } });
  });
  it('leaves a drag to a place, or one with nothing read, as it is', () => {
    const to = drag({ to: { label: 'Desktop' } });
    expect(pointedAt(to, { items }, 1)).toBe(to);
    const blind = drag({ direction: 'right', amount: 'some' });
    expect(pointedAt(blind, null, null)).toBe(blind);
  });
});

describe('pointedAt', () => {
  const items = new Map([[1, { n: 1, role: 'link', name: 'Blog', x: 300, y: 200 }], [2, { n: 2, role: 'statictext', name: 'Intro', x: 700, y: 900 }]]);
  it('aims a pointer step at the element it names, and an unaimed scroll at the middle of the window read', () => {
    expect(pointedAt({ id: 'a', lane: 'fg' as const, kind: 'pointer.click', target: { label: 'Blog' }, args: { button: 'middle' } }, { items }, 1).target).toMatchObject({ point: { x: 300, y: 200 } });
    expect(pointedAt({ id: 'a', lane: 'fg' as const, kind: 'pointer.scroll', args: { direction: 'down' } }, { items }, null).target).toEqual({ point: { x: 500, y: 550 } });
  });
  it('leaves a plain click a press, a step with its own point as it is, and a scroll with nothing read unaimed', () => {
    const click = { id: 'a', lane: 'fg' as const, kind: 'pointer.click', target: { element_id: 1 } };
    expect(pointedAt(click, { items }, 1)).toBe(click);
    const own = { id: 'a', lane: 'fg' as const, kind: 'pointer.scroll', target: { point: { x: 1, y: 2 } } };
    expect(pointedAt(own, { items }, 1)).toBe(own);
    const bare = { id: 'a', lane: 'fg' as const, kind: 'pointer.scroll', args: {} };
    expect(pointedAt(bare, null, null)).toBe(bare);
  });
});
