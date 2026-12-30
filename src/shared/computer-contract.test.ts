import { readFileSync } from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import {
  CONFIRM_ARM_MS,
  ConfirmClock,
  INITIAL_TALK,
  parseCallAction,
  parseCallState,
  talkInput,
  FrameGeometryRing,
  frameToGlobal,
  globalToFrame,
  isRefusedChord,
  isTalkShortcut,
  parseActRequest,
  parseCommand,
  parseConfirmRequest,
  parseObserveRequest,
  WINDOW_MAX_EDGE,
  parseOverlayRequest,
  parsePillRect,
  PRIVACY_PANE_URLS,
  toHelperCommand,
  type FrameGeometry,
  maskTerminalOutput,
  TERMINAL_PATH,
  TERMINAL_ROLE,
} from './computer-contract';

const FIXTURES = path.resolve(__dirname, '../main/__fixtures__/computer-contract');
const fixture = (name: string): unknown => JSON.parse(readFileSync(path.join(FIXTURES, name), 'utf-8'));

/* The fixture's display: 1512 x 982 pt at 2x, captured at 1280 x 832. */
const GEOMETRY: FrameGeometry = { x: 0, y: 0, width_pt: 1512, height_pt: 982, width: 1280, height: 832 };

describe('the contract fixtures', () => {
  it('parses every command of act-request.json', () => {
    const body = parseActRequest(fixture('act-request.json'));
    expect(body.ok).toBe(true);
    if (!body.ok) return;
    expect(body.value.frame_seq).toBe(42);
    expect(body.value.table_id).toBe('t42');
    expect(body.value.confirmed).toEqual([9]);
    for (const raw of body.value.commands) expect(parseCommand(raw), JSON.stringify(raw)).toMatchObject({ ok: true });
  });

  it('parses confirm-request.json', () => {
    const parsed = parseConfirmRequest(fixture('confirm-request.json'));
    expect(parsed).toEqual({
      ok: true,
      value: { id: 'c-6f1d2a', summary: 'Send email to Ana?', detail: 'Clicks "Send" in Mail', target: { x: 700, y: 120, frame_seq: 42 }, countdown_s: 10 },
    });
  });

  it('keeps the response fixtures in the shapes the bridge answers with', () => {
    expect(fixture('confirm-response.json')).toEqual({ ok: true, approved: false, reason: 'timeout' });
    const health = fixture('healthz.json') as Record<string, unknown>;
    expect(Object.keys(health).sort()).toEqual(['busy', 'displays', 'helper', 'ok', 'permissions', 'stop_controls', 'version']);
    const observe = fixture('observe.json') as { frame: Record<string, unknown>; elements: { items: unknown[] } };
    expect(observe.elements.items).toHaveLength(3);
    expect(observe.frame).not.toHaveProperty('geometry');
    // v1.1: every item says where it sits.
    for (const item of observe.elements.items) expect(typeof (item as { path?: unknown }).path).toBe('string');
    const only = fixture('observe-elements-only.json') as { frame: Record<string, unknown>; elements: { items: Array<{ path: string }> } };
    expect(only.frame.jpeg_b64).toBeNull();
    expect(only.elements.items.map((i) => i.path)).toContain('Sound > Output');
    // v1.7: an app's other windows are named, never read.
    const others = fixture('observe-other-windows.json') as { elements: { other_windows: string[]; items: Array<{ path: string }> } };
    expect(others.elements.other_windows).toEqual(['Signup form B', 'Project plan - Fixture Docs']);
    expect(others.elements.items.every((i) => i.path.startsWith('Signup form A'))).toBe(true);
    const windowed = fixture('observe-window.json') as { frame: { width: number; height: number }; elements: unknown };
    expect(Math.max(windowed.frame.width, windowed.frame.height)).toBeLessThanOrEqual(WINDOW_MAX_EDGE);
    expect(windowed.elements).toBeNull();
    // v1.7: a terminal's output, one read-only element and its last lines first, a secret masked.
    const terminal = fixture('observe-terminal.json') as { elements: { items: Array<{ role: string; name: string }>; text: { lines: Array<{ text: string; path: string }>; cut: boolean } } };
    expect(terminal.elements.items[0]).toMatchObject({ role: TERMINAL_ROLE, name: 'Terminal output' });
    expect(terminal.elements.text.lines.slice(0, 6).every((l) => l.path === TERMINAL_PATH)).toBe(true);
    expect(terminal.elements.text.lines.map((l) => l.text)).toContain('$ export OPENAI_API_KEY=[redacted]');
    expect(maskTerminalOutput(terminal.elements)).toEqual(terminal.elements);
    const credential = fixture('runtime-credential.json') as Record<string, unknown>;
    expect(Object.keys(credential).sort()).toEqual(['key', 'permissions', 'platform', 'url', 'version']);
  });
});

describe('request guards', () => {
  it('fills the observe defaults and refuses bad values', () => {
    expect(parseObserveRequest(undefined)).toEqual({ ok: true, value: { elements: true, max_edge: 1280, timeout_ms: 1500 } });
    // skip_own (v1.2): the topmost app that isn't this one.
    expect(parseObserveRequest({ frame: false, skip_own: true })).toMatchObject({ ok: true, value: { frame: false, skip_own: true } });
    expect(parseObserveRequest({ skip_own: 'yes' }).ok).toBe(false);
    // keep_stop (v1.3): report a pending stop, never clear it.
    expect(parseObserveRequest({ frame: false, keep_stop: true })).toMatchObject({ ok: true, value: { keep_stop: true } });
    expect(parseObserveRequest({ keep_stop: 1 }).ok).toBe(false);
    // text (v1.5): what the windows say, for a task that reads.
    expect(parseObserveRequest({ frame: false, text: true })).toMatchObject({ ok: true, value: { text: true } });
    expect(parseObserveRequest({ frame: false, text: false }).ok && 'text' in (parseObserveRequest({ frame: false, text: false }) as { value: object }).value).toBe(false);
    expect(parseObserveRequest({ text: 'yes' }).ok).toBe(false);
    expect(parseObserveRequest({ display: 1, target_app: 'Safari', elements: false, max_edge: 1280, after_seq: 41, timeout_ms: 1500 }))
      .toEqual({ ok: true, value: { display: 1, target_app: 'Safari', elements: false, max_edge: 1280, after_seq: 41, timeout_ms: 1500 } });
    expect(parseObserveRequest({ timeout_ms: 60_000 }).ok).toBe(false);
    expect(parseObserveRequest({ frame: false, target_app: 'Notes' })).toEqual({ ok: true, value: { elements: true, max_edge: 1280, timeout_ms: 1500, frame: false, target_app: 'Notes' } });
    expect(parseObserveRequest({ frame: true, window: true })).toEqual({ ok: true, value: { elements: true, max_edge: 1280, timeout_ms: 1500, window: true } });
    expect(parseObserveRequest({ window: false })).toEqual({ ok: true, value: { elements: true, max_edge: 1280, timeout_ms: 1500 } });
    expect(parseObserveRequest({ frame: false, window: true }).ok).toBe(false);
    expect(parseObserveRequest({ frame: 'no' }).ok).toBe(false);
    expect(parseObserveRequest({ window: 1 }).ok).toBe(false);
    expect(parseObserveRequest({ max_edge: 10 }).ok).toBe(false);
    expect(parseObserveRequest([]).ok).toBe(false);
  });

  it('caps a batch at 12 commands', () => {
    const commands = Array.from({ length: 13 }, () => ({ op: 'wait', ms: 1 }));
    expect(parseActRequest({ frame_seq: 1, commands }).ok).toBe(false);
    expect(parseActRequest({ frame_seq: 1, commands: commands.slice(0, 12) }).ok).toBe(true);
    expect(parseActRequest({ commands: commands.slice(0, 1) }).ok).toBe(false);
  });

  it.each([
    [{ op: 'click', x: 1, y: 1, count: 4 }],
    [{ op: 'type', text: 'x'.repeat(2001) }],
    [{ op: 'wait', ms: 10_001 }],
    [{ op: 'open', target: 'x'.repeat(201) }],
    [{ op: 'open', target: 'file:///etc/passwd' }],
    [{ op: 'press', keys: [] }],
    [{ op: 'el_press', n: 0 }],
    [{ op: 'el_set', n: 0, text: '5' }],
    [{ op: 'el_set', n: 3 }],
    [{ op: 'eval', code: '1' }],
  ])('refuses %j', (raw) => {
    expect(parseCommand(raw).ok).toBe(false);
  });
  it('takes el_set, a value set by Accessibility alone (contract v1.11)', () => {
    expect(parseCommand({ op: 'el_set', n: 3, text: '50' })).toEqual({ ok: true, value: { op: 'el_set', n: 3, text: '50' } });
  });

  it('accepts https and mailto links and app names for open', () => {
    for (const target of ['Safari', 'com.apple.mail', 'https://example.com', 'mailto:ana@example.com']) {
      expect(parseCommand({ op: 'open', target }).ok).toBe(true);
    }
  });

  it('parses overlay calls', () => {
    expect(parseOverlayRequest({ op: 'state', state: 'working', label: 'Clicking Reply…' })).toEqual({ ok: true, value: { op: 'state', state: 'working', label: 'Clicking Reply…' } });
    expect(parseOverlayRequest({ op: 'state', state: 'dancing' }).ok).toBe(false);
    expect(parseOverlayRequest({ op: 'preview', x: 700, y: 120, frame_seq: 42, label: 'Reply' }).ok).toBe(true);
    expect(parseOverlayRequest({ op: 'cancel_preview' })).toEqual({ ok: true, value: { op: 'cancel_preview' } });
    expect(parseOverlayRequest({ op: 'answer', text: 'Done — sent to Ana.' }).ok).toBe(true);
  });

  it('reads a pill rect, or nothing', () => {
    expect(parsePillRect({ x: 1, y: 2, width: 3, height: 4 })).toEqual({ x: 1, y: 2, width: 3, height: 4 });
    expect(parsePillRect(null)).toBeNull();
    expect(parsePillRect({ x: 1, y: 2, width: -3, height: 4 })).toBeNull();
    expect(parsePillRect('nope')).toBeNull();
  });

  it('offers only the shortcuts Settings lists', () => {
    expect(isTalkShortcut('ctrl+space')).toBe(true);
    expect(isTalkShortcut('cmd+q')).toBe(false);
  });

  it('deep-links each privacy pane', () => {
    expect(PRIVACY_PANE_URLS.screen).toBe('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
    expect(PRIVACY_PANE_URLS.accessibility).toContain('Privacy_Accessibility');
    expect(PRIVACY_PANE_URLS.microphone).toContain('Privacy_Microphone');
  });
});

describe('coordinate mapping', () => {
  it('maps frame pixels to points by the contract formula', () => {
    expect(frameToGlobal(GEOMETRY, 640, 400)).toEqual({
      x: Math.round((640.5 * 1512 / 1280) * 10) / 10,
      y: Math.round((400.5 * 982 / 832) * 10) / 10,
    });
    expect(frameToGlobal(GEOMETRY, 0, 0)).toEqual({ x: 0.6, y: 0.6 });
  });

  it('offsets a secondary display, even at negative coordinates', () => {
    const left: FrameGeometry = { x: -1920, y: -200, width_pt: 1920, height_pt: 1080, width: 1280, height: 720 };
    expect(frameToGlobal(left, 0, 0)).toEqual({ x: -1919.2, y: -199.2 });
    expect(globalToFrame(left, -1919.2, -199.2)).toEqual({ x: 0, y: 0 });
    expect(globalToFrame(left, 10, 10)).toBeNull();
  });

  it('maps pointer commands and rejects points off the frame', () => {
    expect(toHelperCommand({ op: 'click', x: 640, y: 400, button: 'left', count: 1 }, GEOMETRY))
      .toEqual({ ok: true, command: { op: 'click', ...frameToGlobal(GEOMETRY, 640, 400), button: 'left', count: 1 } });
    const drag = toHelperCommand({ op: 'drag', x1: 10, y1: 10, x2: 200, y2: 200 }, GEOMETRY);
    expect(drag.ok && drag.command).toMatchObject({ op: 'drag', x1: frameToGlobal(GEOMETRY, 10, 10).x, y2: frameToGlobal(GEOMETRY, 200, 200).y });
    expect(toHelperCommand({ op: 'scroll', x: 640, y: 400, dx: 0, dy: -400 }, GEOMETRY)).toMatchObject({ ok: true, command: { dx: 0, dy: -400 } });
    expect(toHelperCommand({ op: 'click', x: 1280, y: 10 }, GEOMETRY)).toMatchObject({ ok: false, error: 'off_screen' });
    expect(toHelperCommand({ op: 'move', x: -1, y: 10 }, GEOMETRY)).toMatchObject({ ok: false, error: 'off_screen' });
    expect(toHelperCommand({ op: 'type', text: 'hello' }, GEOMETRY)).toEqual({ ok: true, command: { op: 'type', text: 'hello' } });
  });

  it('keeps the geometry of the last 8 frames', () => {
    const ring = new FrameGeometryRing();
    for (let seq = 1; seq <= 10; seq += 1) ring.add(seq, { ...GEOMETRY, x: seq });
    expect(ring.get(2)).toBeNull();
    expect(ring.get(3)?.x).toBe(3);
    expect(ring.latest()).toEqual({ seq: 10, geometry: { ...GEOMETRY, x: 10 } });
  });
});

describe('refused chords', () => {
  it.each([
    [['ctrl', 'cmd', 'q']], [['cmd', 'shift', 'q']], [['cmd', 'opt', 'shift', 'q']], [['command', 'option', 'esc']],
    [['cmd', 'alt', 'shift', 'escape']], [['cmd', 'ctrl', 'power']], [['ctrl', 'alt', 'cmd', 'eject']], [['Q', 'Control', 'Command']],
  ])('refuses %j', (keys) => {
    expect(isRefusedChord(keys)).toBe(true);
    expect(toHelperCommand({ op: 'press', keys }, GEOMETRY)).toMatchObject({ ok: false, error: 'refused_chord' });
  });

  // The review of #2045's proofs, inverted: an extra key or modifier still sends the refused keystroke.
  it.each([
    [['cmd', 'alt', 'shift', 'q', 'a']], [['a', 'cmd', 'shift', 'q']], [['cmd', 'ctrl', 'shift', 'q']],
    [['fn', 'ctrl', 'cmd', 'q']], [['fn', 'cmd', 'alt', 'esc']],
  ])('refuses the superset %j', (keys) => {
    expect(isRefusedChord(keys)).toBe(true);
    const parsed = parseCommand({ op: 'press', keys });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(toHelperCommand(parsed.value, GEOMETRY)).toMatchObject({ ok: false, error: 'refused_chord' });
  });

  it.each([[['cmd', 'q']], [['cmd', 'shift', 't']], [['return']], [['alt', 'shift', 'q']], [['cmd', 'a']]])('allows %j', (keys) => {
    expect(isRefusedChord(keys)).toBe(false);
  });
});

describe('the confirm clock', () => {
  it('reads running out the clock as no', () => {
    const clock = new ConfirmClock(10, 0);
    expect(clock.expired(9_999)).toBe(false);
    expect(clock.expired(10_000)).toBe(true);
    expect(clock.answer).toBe('timeout');
    expect(clock.click('approve', 10_100)).toBe('timeout');
  });

  it('ignores a click in the first half second', () => {
    const clock = new ConfirmClock(10, 0);
    expect(clock.click('approve', CONFIRM_ARM_MS - 1)).toBeNull();
    expect(clock.answer).toBeNull();
    expect(clock.click('approve', CONFIRM_ARM_MS)).toBe('approve');
  });

  it('pauses for 30 s at most in all, so a resting pointer can\'t hold it open', () => {
    const clock = new ConfirmClock(10, 0);
    clock.hover(true, 100);
    expect(clock.expired(30_099)).toBe(false);
    expect(clock.expired(10_000_000)).toBe(true);
    const again = new ConfirmClock(10, 0);
    again.hover(true, 0);
    again.hover(false, 20_000);
    again.hover(true, 20_000);
    expect(again.left(30_000)).toBe(10_000);
    expect(again.left(35_000)).toBe(5000);
    again.hover(false, 35_000);
    expect(again.expired(39_999)).toBe(false);
    expect(again.expired(40_000)).toBe(true);
  });

  it('pauses the countdown while the pointer is over the pill', () => {
    const clock = new ConfirmClock(2, 0);
    clock.hover(true, 1000);
    expect(clock.expired(20_000)).toBe(false);
    expect(clock.left(20_000)).toBe(1000);
    clock.hover(false, 20_000);
    expect(clock.expired(20_999)).toBe(false);
    expect(clock.expired(21_000)).toBe(true);
  });

  it('keeps the first answer', () => {
    const clock = new ConfirmClock(10, 0);
    expect(clock.click('cancel', 600)).toBe('cancel');
    expect(clock.click('approve', 700)).toBe('cancel');
  });
});

describe('the talk key and the orb start and end a hands-free call', () => {
  it('a tap starts the call with the microphone open; letting go does nothing; a tap ends it', () => {
    let r = talkInput(INITIAL_TALK, 'down');
    expect(r).toEqual({ state: { inCall: true }, action: 'hands_free' });
    expect(talkInput(r.state, 'up')).toEqual({ state: { inCall: true }, action: null });
    r = talkInput(r.state, 'down');
    expect(r).toEqual({ state: { inCall: false }, action: 'end' });
  });

  it('a click on the orb does the same', () => {
    const on = talkInput(INITIAL_TALK, 'click');
    expect(on.action).toBe('hands_free');
    expect(talkInput(on.state, 'click').action).toBe('end');
  });

  it('takes the mute, unmute and stop-task controls', () => {
    expect(['mic_on', 'mic_off', 'stop_task', 'end', 'hands_free'].map(parseCallAction)).toEqual(['mic_on', 'mic_off', 'stop_task', 'end', 'hands_free']);
    expect(parseCallAction('hang_everything')).toBeNull();
  });

  it('checks the call state the app\'s window reports', () => {
    expect(parseCallState({ phase: 'live', micOn: true, userLevel: 4, user: 'x'.repeat(500) })).toMatchObject({ phase: 'live', micOn: true, userLevel: 1, agentLevel: 0 });
    expect(parseCallState({ phase: 'live', user: 'x'.repeat(500) })!.user).toHaveLength(300);
    expect(parseCallState({ phase: 'dancing' })).toBeNull();
    expect(parseCallState({ phase: 'live' })!.task).toBeNull();
    expect(parseCallState({ phase: 'live', detail: 'x'.repeat(3000) })!.detail).toHaveLength(2000);
    expect(parseCallState({ phase: 'live', task: { status: 'running', action: 'look' } })!.task).toMatchObject({ action: 'look' });
    expect(parseCallState({ phase: 'live', task: { status: 'running', action: 'click', target: 'New Meeting', note: '' } })!.task)
      .toEqual({ status: 'running', action: 'click', target: 'New Meeting', note: '' });
    // An unknown action is no legend; an unknown status is no task.
    expect(parseCallState({ phase: 'live', task: { status: 'running', action: 'rm -rf', target: 'x' } })!.task).toEqual({ status: 'running', action: '', target: '', note: '' });
    expect(parseCallState({ phase: 'live', task: { status: 'dancing' } })!.task).toBeNull();
    expect(parseCallAction('end')).toBe('end');
    expect(parseCallAction('open')).toBeNull();
  });
});

describe('maskTerminalOutput (v1.7)', () => {
  it("masks secrets in a terminal's lines and its item's value, and nothing else", () => {
    const elements = {
      table_id: 't1',
      items: [
        { n: 1, role: TERMINAL_ROLE, name: 'Terminal output', value: 'export GITHUB_TOKEN=ghp_abcdefghijklmnop1234' },
        { n: 2, role: 'textfield', name: 'Token', value: 'GITHUB_TOKEN=ghp_abcdefghijklmnop1234' },
      ],
      text: { lines: [
        { text: 'export GITHUB_TOKEN=ghp_abcdefghijklmnop1234', path: TERMINAL_PATH },
        { text: 'name: Ada Lovelace', path: TERMINAL_PATH },
        { text: 'GITHUB_TOKEN=ghp_abcdefghijklmnop1234', path: 'Docs' },
      ], cut: false },
    };
    const masked = maskTerminalOutput(elements);
    expect(masked.items[0].value).toBe('export GITHUB_TOKEN=[redacted]');
    expect(masked.items[1]).toBe(elements.items[1]);
    expect(masked.text.lines.map((l) => l.text)).toEqual(['export GITHUB_TOKEN=[redacted]', 'name: Ada Lovelace', 'GITHUB_TOKEN=ghp_abcdefghijklmnop1234']);
    expect(maskTerminalOutput(null)).toBeNull();
    expect(maskTerminalOutput({ table_id: 't2' })).toEqual({ table_id: 't2' });
  });
});
