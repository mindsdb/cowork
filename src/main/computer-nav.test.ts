import { describe, expect, it, vi } from 'vitest';
import {
  CONFIRM_COUNTDOWN_S,
  CONTROL_OFF,
  MAX_CANDIDATES,
  axRole,
  createComputerNav,
  cutCandidates,
  frameSize,
  hintWords,
  relevance,
  stem,
  isRisky,
  needsAccessibility,
  needsScreen,
  paneCandidates,
  registerComputerNav,
  type HelperItem,
  type NavDeps,
} from './computer-nav';
import type { PageSnapshot } from '../shared/browser-contract';
import { ComputerError } from '../shared/computer-contract';
import type { ComputerOps } from './computer-bridge';

let order = 0;
const item = (role: string, name: string, extra: Partial<HelperItem> = {}): HelperItem => {
  order += 1;
  return { n: order, role, name, value: null, enabled: true, layer: null, dialog: null, x: 10 * order, y: 20, w: 40, h: 20, path: '', ...extra };
};

describe('axRole', () => {
  it("maps the helper's roles to their AX names, in one place", () => {
    expect(['button', 'searchfield', 'textfield', 'checkbox', 'popupbutton', 'menuitem', 'row', 'statictext', 'disclosuretriangle'].map(axRole))
      .toEqual(['AXButton', 'AXSearchField', 'AXTextField', 'AXCheckBox', 'AXPopUpButton', 'AXMenuItem', 'AXRow', 'AXStaticText', 'AXDisclosureTriangle']);
    expect(axRole('AXButton')).toBe('AXButton');
    expect(axRole('levelindicator')).toBe('AXLevelindicator');
    expect(axRole('')).toBe('AXUnknown');
  });

  it('feeds the guard: a helper button whose label sends is risky, a checkbox is not', () => {
    expect(isRisky(axRole('button'), 'Send')).toBe(true);
    expect(isRisky(axRole('checkbox'), 'Send me a copy')).toBe(false);
  });
});

describe('cutCandidates', () => {
  const table = (): HelperItem[] => [
    item('button', 'Home', { path: 'Zoom Workplace > Top' }),
    item('button', 'Contacts', { path: 'Zoom Workplace > Top' }),
    item('statictext', 'Welcome', { path: 'Zoom Workplace' }),
    item('searchfield', '', { value: 'Ale', path: 'Zoom Workplace' }),
    item('button', '', { path: 'Zoom Workplace' }),
    item('button', 'Home', { path: 'Zoom Workplace' }),
    item('image', 'Avatar', { path: 'Zoom Workplace' }),
    item('button', 'Archived', { enabled: false, path: 'Zoom Workplace > Old' }),
  ];

  it('keeps controls with a label or that take text, in reading order, with ids c1... mapped to table items', () => {
    const items = table();
    const { candidates, ids } = cutCandidates(items);
    expect(candidates.map((c) => [c.id, c.role, c.label])).toEqual([
      ['c1', 'AXButton', 'Home'],
      ['c2', 'AXButton', 'Contacts'],
      ['c3', 'AXSearchField', ''],
      ['c4', 'AXButton', 'Home'],
      ['c5', 'AXButton', 'Archived'],
    ]);
    // Plain text, an unlabelled button and an image are not offered.
    expect(ids.get('c3')).toBe(items[3]);
  });

  it("says where a control sits (the helper's path) and its state", () => {
    const { candidates } = cutCandidates(table());
    expect(candidates[0].path).toBe('Zoom Workplace > Top');
    expect(candidates[2]).toMatchObject({ value: 'Ale', focused: false });
    expect(candidates[4]).toMatchObject({ enabled: false, path: 'Zoom Workplace > Old' });
  });

  it('offers controls that read the same in the same place once', () => {
    expect(cutCandidates([item('button', 'OK', { path: 'W' }), item('button', 'OK', { path: 'W' })]).candidates).toHaveLength(1);
  });

  it('keeps at most 25, an open sheet first, then the enabled in screen order, then renumbers in reading order', () => {
    const many: HelperItem[] = [];
    for (let i = 0; i < 40; i += 1) many.push(item('button', `Row ${i}`, { enabled: i % 2 === 0, path: 'W' }));
    many.push(item('button', 'Save', { layer: 'sheet', path: 'W > Sheet' }));
    const { candidates } = cutCandidates(many);
    expect(candidates).toHaveLength(MAX_CANDIDATES);
    expect(candidates.map((c) => c.id)).toEqual(Array.from({ length: MAX_CANDIDATES }, (_, i) => `c${i + 1}`));
    expect(candidates.at(-1)?.label).toBe('Save');
    expect(candidates.filter((c) => c.enabled)).toHaveLength(21);
    expect(candidates.filter((c) => !c.enabled).map((c) => c.label)).toEqual(['Row 1', 'Row 3', 'Row 5', 'Row 7']);
  });
});

describe('cutCandidates, with more controls than places', () => {
  const settings = (): HelperItem[] => {
    const items: HelperItem[] = [];
    ['Wi-Fi', 'Bluetooth', 'Network', 'Battery', 'General', 'Accessibility', 'Appearance', 'Control Center', 'Desktop & Dock', 'Displays',
      'Screen Saver', 'Spotlight', 'Wallpaper', 'Notifications', 'Sound', 'Focus', 'Screen Time', 'Lock Screen', 'Keyboard', 'Mouse',
      'Trackpad', 'Printers', 'Game Center', 'Wallet', 'Passwords', 'Users'].forEach((label) => items.push(item('row', label, { path: 'Sidebar' })));
    ['Light', 'Dark', 'Auto'].forEach((label) => items.push(item('button', label, { path: 'Pane' })));
    return items;
  };

  it('lets no one container take more than a third while others have controls', () => {
    const { candidates } = cutCandidates(settings());
    expect(candidates).toHaveLength(MAX_CANDIDATES);
    expect(candidates.filter((c) => c.path === 'Pane').map((c) => c.label)).toEqual(['Light', 'Dark', 'Auto']);
    expect(candidates.filter((c) => c.path === 'Sidebar')).toHaveLength(22);
  });

  it("keeps the controls the objective's words name", () => {
    expect(cutCandidates(settings()).candidates.map((c) => c.label)).not.toContain('Users');
    expect(cutCandidates(settings(), MAX_CANDIDATES, 'Add a new user to this Mac').candidates.map((c) => c.label)).toContain('Users');
  });

  it('reads an objective as its own words, stemmed, without the common ones, with the synonyms that name a place', () => {
    expect([...hintWords('Turn the sound volume down, then show Wi-Fi')]).toEqual(['sound', 'volum', 'down']);
    expect([...hintWords('Mute my Mac')]).toEqual(['mut', 'sound', 'mac']);
    expect([...hintWords('Turn on dark mode')]).toEqual(['dark', 'appearanc', 'mod']);
  });

  it('stems plurals and verb endings to one word', () => {
    expect(['notifications', 'Notification', 'muted', 'mute', 'files', 'searches', 'starting', 'class'].map(stem))
      .toEqual(['notification', 'notification', 'mut', 'mut', 'fil', 'search', 'start', 'class']);
  });

  it('counts the objective words a label and its place share', () => {
    const hint = hintWords('Show me which microphone is in use');
    expect(relevance('Sound', hint)).toBe(1);
    expect(relevance('Input Sound', hint)).toBe(2);
    expect(relevance('Wallpaper', hint)).toBe(0);
    expect(relevance('anything', new Set())).toBe(0);
    expect(relevance('Auto', hintWords('Switch between light and dark automatically'))).toBe(1);
    expect(relevance('Date Modified', hintWords('Sort these files so the newest are first'))).toBe(1);
  });

  it('fills the places left one container at a time, so a long sidebar first on screen does not take them all', () => {
    const items: HelperItem[] = [];
    for (let i = 0; i < 30; i += 1) items.push(item('row', `Pane ${i}`, { path: 'Sidebar' }));
    for (let i = 0; i < 12; i += 1) items.push(item('popupbutton', `Setting ${i}`, { path: '' }));
    const { candidates } = cutCandidates(items);
    expect(candidates.filter((c) => c.path === '')).toHaveLength(12);
    expect(candidates.filter((c) => c.path === 'Sidebar')).toHaveLength(13);
  });

  it("keeps the control a synonym points to, and the pane under a matching place (the item's path), over the sidebar", () => {
    const items: HelperItem[] = [];
    for (let i = 0; i < 30; i += 1) items.push(item('row', i === 25 ? 'Sound' : `Pane ${i}`, { path: 'Sidebar' }));
    for (let i = 0; i < 30; i += 1) items.push(item('checkbox', i === 28 ? 'Mute' : `Option ${i}`, { path: 'Sound > Output' }));
    const labels = cutCandidates(items, MAX_CANDIDATES, 'Mute my Mac').candidates.map((c) => c.label);
    expect(labels).toContain('Sound');
    expect(labels).toContain('Mute');
    expect(cutCandidates(items, MAX_CANDIDATES, '').candidates.map((c) => c.label)).not.toContain('Mute');
  });
});

describe('isRisky', () => {
  it.each(['Start Meeting', 'Call', 'Send', 'Join', 'Buy now', 'Move to Trash', 'Delete', 'Video call', 'Place order', 'Order', 'Order now', 'Yes, delete'])('a button %j is risky', (label) => {
    expect(isRisky('AXButton', label)).toBe(true);
  });
  it.each(['Home', 'Contacts', 'Search', 'Calendar', 'Settings', 'Callout', 'Phone, 4 of 6', 'Video', 'Order history', 'Call history', 'Shared with you'])('a button %j is not', (label) => {
    expect(isRisky('AXButton', label)).toBe(false);
  });
  it('only a button, link or menu item acts: a checkbox, a tab or a row only selects', () => {
    expect(isRisky('AXLink', 'Delete account')).toBe(true);
    expect(isRisky('AXMenuItem', 'Move to Trash')).toBe(true);
    expect(isRisky('AXCheckBox', 'Send me a copy')).toBe(false);
    expect(isRisky('AXTab', 'Phone')).toBe(false);
    expect(isRisky('AXRow', 'Delete')).toBe(false);
  });
});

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

type Ops = { [K in 'healthz' | 'observe' | 'act' | 'confirm' | 'overlay' | 'stop']: ReturnType<typeof vi.fn> };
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
  };
  const dismissConfirm = vi.fn();
  const openPrivacy = vi.fn();
  const deps: NavDeps = {
    platform: 'darwin',
    computer: () => ({ ops: ops as unknown as ComputerOps, permissions: () => perms, dismissConfirm }),
    openPrivacy,
    downscale: vi.fn(async (_image, size) => ({ base64: 'QUJD', ...size(2880, 1800) })),
    pane: () => null,
    record: null,
    appName: 'MindsHub Cowork',
    dryRun: false,
    now: () => { t += 5; return t; },
    ...overrides,
  };
  return { deps, ops, dismissConfirm, openPrivacy };
}

describe('createComputerNav, on the helper', () => {
  it("reads the app's element table with no capture into candidates", async () => {
    const { deps, ops } = navDeps();
    const read = await createComputerNav(deps).read('zoom.us', 'open my Contacts');
    expect(ops.observe).toHaveBeenCalledWith({ frame: false, elements: true, target_app: 'zoom.us' });
    expect(read.observation).toMatchObject({ source: 'app', app: 'zoom.us', pid: 4242, window_title: 'Zoom Workplace', window_id: null, node_count: 3 });
    expect(read.observation?.candidates.map((c) => [c.id, c.role, c.label, c.path])).toEqual([
      ['c1', 'AXSearchField', 'Search', 'Zoom Workplace > Top'], ['c2', 'AXButton', 'Meet', 'Zoom Workplace'], ['c3', 'AXButton', 'Contacts', 'Zoom Workplace'],
    ]);
  });

  it('reads the front app when none is named', async () => {
    const { deps, ops } = navDeps();
    await createComputerNav(deps).read('');
    expect(ops.observe).toHaveBeenCalledWith({ frame: false, elements: true });
  });

  it('says an app that is not running is not open, though the helper read the front one', async () => {
    const { deps } = navDeps();
    expect((await createComputerNav(deps).read('Notes')).error).toBe("Notes isn't open.");
    expect((await createComputerNav(deps).read('us.zoom.xos')).observation?.app).toBe('zoom.us');
  });

  it('says an app with nothing on screen has no window', async () => {
    const { deps, ops } = navDeps();
    ops.observe.mockResolvedValueOnce({ ...OBSERVED, elements: { ...OBSERVED.elements, items: [] } });
    expect((await createComputerNav(deps).read('zoom.us')).error).toBe('zoom.us has no window open.');
  });

  it('with Computer control off says where to turn it on', async () => {
    const { deps } = navDeps({ computer: () => null });
    expect((await createComputerNav(deps).read('zoom.us')).error).toBe(CONTROL_OFF);
  });

  it('without Accessibility opens its settings and says how to grant it', async () => {
    const { deps, ops, openPrivacy } = navDeps({}, { accessibility: false, screen: true });
    expect((await createComputerNav(deps).read('')).error).toBe(needsAccessibility('MindsHub Cowork'));
    expect(openPrivacy).toHaveBeenCalledWith('accessibility');
    expect(ops.observe).not.toHaveBeenCalled();
  });

  it('a helper that finds Accessibility off says the same', async () => {
    const { deps, ops, openPrivacy } = navDeps();
    ops.observe.mockResolvedValueOnce({ ...OBSERVED, frame: null, elements: null, frames_held: { reason: 'accessibility_off', since: 1 } });
    expect((await createComputerNav(deps).read('')).error).toBe(needsAccessibility('MindsHub Cowork'));
    ops.observe.mockRejectedValueOnce(new ComputerError('permission_missing', 'off'));
    expect((await createComputerNav(deps).read('')).error).toBe(needsAccessibility('MindsHub Cowork'));
    expect(openPrivacy).toHaveBeenCalledTimes(2);
  });

  it('is only for a Mac', async () => {
    expect((await createComputerNav(navDeps({ platform: 'linux' }).deps).read('')).error).toMatch(/on a Mac/);
  });

  it("acts on the table and frame the read returned: press, type (replacing what's there), key, scroll at the control", async () => {
    const { deps, ops } = navDeps();
    const nav = createComputerNav(deps);
    await nav.read('zoom.us');
    expect(await nav.act({ action: 'click', target: 'c3' })).toEqual({ ok: true, label: 'Contacts' });
    expect(ops.act).toHaveBeenLastCalledWith({ frame_seq: 9, table_id: 't9', commands: [{ op: 'el_press', n: 3 }] });
    expect(await nav.act({ action: 'type', target: 'c1', text: 'Ana' })).toEqual({ ok: true, label: 'Search' });
    expect(ops.act).toHaveBeenLastCalledWith({
      frame_seq: 9, table_id: 't9', commands: [{ op: 'el_focus', n: 1 }, { op: 'press', keys: ['cmd', 'a'] }, { op: 'el_type', n: 1, text: 'Ana' }],
    });
    expect(await nav.act({ action: 'press_key', key: 'return' })).toEqual({ ok: true, label: 'return' });
    expect(ops.act).toHaveBeenLastCalledWith({ frame_seq: 9, table_id: 't9', commands: [{ op: 'press', keys: ['return'] }] });
    expect(await nav.act({ action: 'scroll', target: 'c3', direction: 'up' })).toEqual({ ok: true, label: 'Contacts' });
    expect(ops.act).toHaveBeenLastCalledWith({ frame_seq: 9, table_id: 't9', commands: [{ op: 'scroll', x: 400, y: 200, dx: 0, dy: -400 }] });
    expect(await nav.act({ action: 'press_key', key: 'cmd-q' })).toEqual({ error: 'There is no key called cmd-q.' });
  });

  it('by default clicks "Meet" with no question; asks when "Sending, posting or calling" is on, and acts once confirmed', async () => {
    const { deps, ops } = navDeps();
    const nav = createComputerNav(deps);
    await nav.read('zoom.us');
    expect(await nav.act({ action: 'click', target: 'c2' })).toEqual({ ok: true, label: 'Meet' });
    expect(ops.act).toHaveBeenCalledTimes(1);
    const send = { delete: true, buy: false, send: true };
    expect(await nav.act({ action: 'click', target: 'c2', ask: send })).toEqual({ ask: 'Meet', label: 'Meet' });
    expect(ops.act).toHaveBeenCalledTimes(1);
    expect(await nav.act({ action: 'click', target: 'c2', confirmed: true, ask: send })).toEqual({ ok: true, label: 'Meet' });
  });

  it('by default asks before a delete, and with "Deleting something" off clicks it', async () => {
    const { deps, ops } = navDeps();
    ops.observe.mockResolvedValue({ ...OBSERVED, elements: { ...OBSERVED.elements, items: [...TABLE, { ...TABLE[2], n: 4, name: 'Move to Trash', x: 500 }] } });
    const nav = createComputerNav(deps);
    await nav.read('zoom.us');
    expect(await nav.act({ action: 'click', target: 'c4' })).toEqual({ ask: 'Move to Trash', label: 'Move to Trash' });
    expect(await nav.act({ action: 'click', target: 'c4', ask: { delete: false, buy: false, send: false } })).toEqual({ ok: true, label: 'Move to Trash' });
  });

  it('in a dry run stops before a risky click even when confirmed', async () => {
    const { deps, ops } = navDeps({ dryRun: true });
    const nav = createComputerNav(deps);
    await nav.read('zoom.us');
    expect(await nav.act({ action: 'click', target: 'c2', confirmed: true })).toEqual({ dryRun: true, label: 'Meet' });
    expect(ops.act).not.toHaveBeenCalled();
  });

  it('refuses a control the last read did not offer, and says a changed window or a stop', async () => {
    const { deps, ops } = navDeps();
    const nav = createComputerNav(deps);
    expect(await nav.act({ action: 'click', target: 'c1' })).toEqual({ error: 'Nothing has been read yet.' });
    await nav.read('zoom.us');
    expect(await nav.act({ action: 'click', target: 'c9' })).toEqual({ error: 'There is no control c9.' });
    ops.act.mockResolvedValueOnce({ ok: true, results: [{ i: 0, ok: false, error: 'stale_target' }], stopped: null });
    expect(await nav.act({ action: 'click', target: 'c3' })).toEqual({ error: 'The window changed before I could act.', label: 'Contacts' });
    ops.act.mockResolvedValueOnce({ ok: true, results: [{ i: 0, ok: false, error: 'stopped' }], stopped: 'escape' });
    expect(await nav.act({ action: 'click', target: 'c3' })).toEqual({ error: 'Stopped by the person.', label: 'Contacts' });
    ops.act.mockRejectedValueOnce(new Error('helper gone'));
    expect(await nav.act({ action: 'click', target: 'c3' })).toEqual({ error: "That didn't work.", label: 'Contacts' });
  });

  it("captures the app's window alone, at most 768 px, through the helper", async () => {
    const { deps, ops } = navDeps();
    const nav = createComputerNav(deps);
    await nav.read('zoom.us');
    expect(await nav.capture()).toEqual({ frame: 'QUJD', width: 768, height: 499, bytes: 3, ms: expect.any(Number) });
    expect(ops.observe).toHaveBeenLastCalledWith({ window: true, elements: false, max_edge: 768, target_app: 'zoom.us' });
  });

  it('looks at nothing while a password field is on screen', async () => {
    const { deps, ops } = navDeps();
    const nav = createComputerNav(deps);
    await nav.read('zoom.us');
    ops.observe.mockResolvedValueOnce({ ...OBSERVED, frame: null, elements: null, frames_held: { reason: 'password_field_unbounded', since: 1 } });
    expect((await nav.capture()).error).toBe("A password field is on screen, so I won't look at it.");
  });

  it('without Screen Recording opens its settings and says how to grant it, unless asked quietly', async () => {
    const { deps, ops, openPrivacy } = navDeps({}, { accessibility: true, screen: false });
    const nav = createComputerNav(deps);
    await nav.read('zoom.us');
    expect(await nav.capture(true)).toEqual({ error: needsScreen('MindsHub Cowork') });
    expect(openPrivacy).not.toHaveBeenCalled();
    expect(await nav.capture()).toEqual({ error: needsScreen('MindsHub Cowork') });
    expect(openPrivacy).toHaveBeenCalledWith('screen');
    expect(ops.observe).toHaveBeenCalledTimes(1);
  });

  it('captures nothing before a read', async () => {
    expect(await createComputerNav(navDeps().deps).capture()).toEqual({ error: 'Nothing has been read yet.' });
  });

  it("shows the helper's confirm pill beside the control, and closes it", async () => {
    const { deps, ops, dismissConfirm } = navDeps();
    const nav = createComputerNav(deps);
    await nav.read('zoom.us');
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
    await nav.read('zoom.us');
    expect(CONFIRM_COUNTDOWN_S).toBe(20);
    await nav.confirm('Call Ana?', 'c2', 2);
    expect(ops.confirm).toHaveBeenLastCalledWith(expect.objectContaining({ countdown_s: 5 }));
    await nav.confirm('Call Ana?', 'c2', 600);
    expect(ops.confirm).toHaveBeenLastCalledWith(expect.objectContaining({ countdown_s: 60 }));
  });

  it("observes the helper's raw table, or the app's window, for /decide", async () => {
    const { deps, ops } = navDeps();
    const nav = createComputerNav(deps);
    expect(await nav.observe('zoom.us')).toEqual({ observation: OBSERVED });
    expect(ops.observe).toHaveBeenLastCalledWith({ frame: false, elements: true, target_app: 'zoom.us' });
    // The window: the app last read when none is named.
    const shot = await nav.observe('', true);
    expect((shot.observation?.frame as { jpeg_b64: string }).jpeg_b64).toBe('QUJD');
    expect(ops.observe).toHaveBeenLastCalledWith({ window: true, elements: false, max_edge: 768, target_app: 'zoom.us' });
  });

  it('runs an /act body /decide returned on the last table, guarding a risky press or click', async () => {
    const { deps, ops } = navDeps();
    const nav = createComputerNav(deps);
    const body = (commands: unknown[], table = 't9') => ({ frame_seq: 9, table_id: table, commands });
    expect(await nav.actBody(body([{ op: 'el_press', n: 3 }]))).toEqual({ error: 'The window changed before I could act.' });
    await nav.observe('zoom.us');
    expect(await nav.actBody(body([{ op: 'el_press', n: 3 }]))).toEqual({ ok: true, results: [{ i: 0, ok: true }] });
    expect(ops.act).toHaveBeenLastCalledWith(body([{ op: 'el_press', n: 3 }]));
    // "Meet" starts a call: asked first, by its number or by a click inside it.
    const send = { delete: true, buy: false, send: true };
    expect(await nav.actBody(body([{ op: 'el_press', n: 2 }]), false, send)).toEqual({ ask: 'Meet', label: 'Meet' });
    expect(await nav.actBody(body([{ op: 'click', x: 310, y: 205 }]), false, send)).toEqual({ ask: 'Meet', label: 'Meet' });
    expect(ops.act).toHaveBeenCalledTimes(1);
    expect(await nav.actBody(body([{ op: 'el_press', n: 2 }]), true, send)).toMatchObject({ ok: true });
    // By default a call goes ahead with no question.
    expect(await nav.actBody(body([{ op: 'el_press', n: 2 }]))).toMatchObject({ ok: true });
    expect(await nav.actBody(body([{ op: 'el_press', n: 3 }], 't8'))).toEqual({ error: 'The window changed before I could act.' });
    ops.act.mockResolvedValueOnce({ ok: true, results: [{ i: 0, ok: false, error: 'stale_target' }] });
    expect(await nav.actBody(body([{ op: 'el_press', n: 3 }]))).toMatchObject({ error: 'The window changed before I could act.' });
  });

  it('in a dry run stops a risky body even when confirmed', async () => {
    const { deps, ops } = navDeps({ dryRun: true });
    const nav = createComputerNav(deps);
    await nav.observe('zoom.us');
    expect(await nav.actBody({ frame_seq: 9, table_id: 't9', commands: [{ op: 'el_press', n: 2 }] }, true)).toEqual({ dryRun: true, label: 'Meet' });
    expect(ops.act).not.toHaveBeenCalled();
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

  it('offers the page elements on screen as candidates', () => {
    const { candidates, ids } = paneCandidates(page);
    expect(candidates.map((c) => [c.id, c.role, c.label, c.value, c.enabled])).toEqual([
      ['c1', 'AXTextField', 'Search', '', true],
      ['c2', 'AXButton', 'Go', '', true],
      ['c3', 'AXTextField', 'Password', '', true],
      ['c4', 'AXButton', 'Send', '', false],
    ]);
    expect(ids.get('c2')).toBe(4);
  });

  it("keeps the elements the objective's words name when the page has more than 25", () => {
    const many: PageSnapshot = { ...page, elements: Array.from({ length: 40 }, (_, i) => ({ id: i + 1, role: 'link', name: i === 39 ? 'Pricing' : `Link ${i}` })) };
    expect(paneCandidates(many).candidates.map((c) => c.label)).not.toContain('Pricing');
    const { candidates, ids } = paneCandidates(many, MAX_CANDIDATES, 'open the pricing page');
    expect(candidates).toHaveLength(MAX_CANDIDATES);
    expect(candidates.at(-1)?.label).toBe('Pricing');
    expect(ids.get(candidates.at(-1)!.id)).toBe(40);
  });

  it('reads and acts through the pane, with the same guard', async () => {
    const act = vi.fn(async () => ({ ok: true }));
    const { deps, ops } = navDeps({ pane: () => ({ page: async () => page, act }) });
    const nav = createComputerNav(deps);
    const read = await nav.read('browser');
    expect(read.observation).toMatchObject({ source: 'pane', app: 'Browser', window_title: 'Example' });
    expect(await nav.act({ action: 'type', target: 'c1', text: 'hello' })).toEqual({ ok: true, label: 'Search' });
    expect(act).toHaveBeenCalledWith({ step: { action: 'type', element: 3, text: 'hello', clear: true, submit: false }, coords: 'page', includePage: false });
    expect(await nav.act({ action: 'press_key', key: 'return' })).toEqual({ ok: true, label: 'return' });
    expect(act).toHaveBeenLastCalledWith({ step: { action: 'press', key: 'Enter' }, coords: 'page', includePage: false });
    expect(await nav.act({ action: 'click', target: 'c4', ask: { delete: true, buy: false, send: true } })).toEqual({ ask: 'Send', label: 'Send' });
    expect(ops.act).not.toHaveBeenCalled();
  });

  it("captures the page beside the chat from the pane's own screenshot, scaled to at most 768 px", async () => {
    const jpeg = Buffer.from('page');
    const screenshot = vi.fn(async () => ({ jpeg, width: 1024, height: 640 }));
    const { deps, ops } = navDeps({ pane: () => ({ page: async () => page, act: vi.fn(), screenshot }) });
    const nav = createComputerNav(deps);
    await nav.read('browser');
    expect(await nav.capture()).toMatchObject({ frame: 'QUJD', width: 768, height: 480, bytes: 3 });
    expect(screenshot).toHaveBeenCalledWith(60);
    expect(deps.downscale).toHaveBeenCalledWith(jpeg, expect.any(Function), 60);
    expect(ops.act).not.toHaveBeenCalled();
  });

  it('says so with no browser beside the chat', async () => {
    expect((await createComputerNav(navDeps().deps).read('browser')).error).toBe("The browser isn't open beside the chat.");
  });
});

describe('registerComputerNav', () => {
  function setup() {
    let handler: ((event: { senderFrame: unknown }, ...args: unknown[]) => unknown) | null = null;
    const mainFrame = {};
    const nav = {
      read: vi.fn(async () => ({})), act: vi.fn(async () => ({})), capture: vi.fn(async () => ({})), record: vi.fn(async () => ({})),
      confirm: vi.fn(async () => ({})), dismissConfirm: vi.fn(() => ({ ok: true })),
      observe: vi.fn(async () => ({})), actBody: vi.fn(async () => ({})),
    };
    registerComputerNav(
      { handle: (_c, fn) => { handler = fn; } },
      'voice:computer-nav',
      () => ({ isDestroyed: () => false, webContents: { mainFrame } }),
      nav as unknown as ReturnType<typeof createComputerNav>,
    );
    return { call: (frame: unknown, ...args: unknown[]) => handler!({ senderFrame: frame }, ...args), mainFrame, nav };
  }

  it('answers the main frame only', async () => {
    const { call, nav } = setup();
    await expect(call({}, 'read', { app: 'zoom' })).rejects.toThrow('refused');
    expect(nav.read).not.toHaveBeenCalled();
  });

  it('passes typed arguments through and refuses unknown operations', async () => {
    const { call, mainFrame, nav } = setup();
    await call(mainFrame, 'read', { app: 'zoom', hint: 'start a call' });
    expect(nav.read).toHaveBeenCalledWith('zoom', 'start a call');
    await call(mainFrame, 'act', { action: 'click', target: 'c1', confirmed: 'yes', extra: 1 });
    expect(nav.act).toHaveBeenCalledWith({ action: 'click', target: 'c1', text: '', key: undefined, direction: undefined, confirmed: false, ask: { delete: true, buy: false, send: false } });
    await call(mainFrame, 'act', { action: 'click', target: 'c1', ask: { delete: false, send: true, buy: 'x' } });
    expect(nav.act).toHaveBeenLastCalledWith(expect.objectContaining({ ask: { delete: false, buy: false, send: true } }));
    await call(mainFrame, 'capture', { quiet: true });
    expect(nav.capture).toHaveBeenLastCalledWith(true);
    await call(mainFrame, 'capture', { quiet: 'yes' });
    expect(nav.capture).toHaveBeenLastCalledWith(false);
    await call(mainFrame, 'confirm', { summary: 'click "Meet" in zoom.us', target: 'c2' });
    expect(nav.confirm).toHaveBeenCalledWith('click "Meet" in zoom.us', 'c2', CONFIRM_COUNTDOWN_S);
    await call(mainFrame, 'confirm', { summary: 5, countdown_s: 'x' });
    expect(nav.confirm).toHaveBeenLastCalledWith('', '', CONFIRM_COUNTDOWN_S);
    await call(mainFrame, 'confirm', { summary: 'Call Ana?', target: 'c2', countdown_s: 30 });
    expect(nav.confirm).toHaveBeenLastCalledWith('Call Ana?', 'c2', 30);
    await call(mainFrame, 'observe', { app: 'Notes', window: true });
    expect(nav.observe).toHaveBeenCalledWith('Notes', true, false);
    await call(mainFrame, 'act_body', { body: { frame_seq: 1 }, confirmed: true });
    expect(nav.actBody).toHaveBeenCalledWith({ frame_seq: 1 }, true, { delete: true, buy: false, send: false });
    await call(mainFrame, 'dismiss_confirm', {});
    expect(nav.dismissConfirm).toHaveBeenCalled();
    expect(await call(mainFrame, 'shell', {})).toEqual({ error: 'There is no operation shell.' });
  });
});
