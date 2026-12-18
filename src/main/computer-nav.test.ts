import { describe, expect, it, vi } from 'vitest';
import {
  ACCESSIBILITY_PANE,
  MAX_CANDIDATES,
  SCREEN_PANE,
  createComputerNav,
  cutCandidates,
  frameSize,
  hintWords,
  relevance,
  stem,
  isRisky,
  labelOf,
  needsAccessibility,
  needsScreen,
  paneCandidates,
  registerComputerNav,
  type NavDeps,
  type RawNode,
} from './computer-nav';
import type { PageSnapshot } from '../shared/browser-contract';

const node = (path: number[], role: string, extra: Partial<RawNode> = {}): RawNode => ({ path, role, enabled: true, ...extra });

describe('cutCandidates', () => {
  const tree: RawNode[] = [
    node([], 'AXWindow', { title: 'Zoom Workplace' }),
    node([0], 'AXToolbar', { title: 'Top' }),
    node([0, 0], 'AXButton', { title: 'Home' }),
    node([0, 1], 'AXButton', { title: 'Contacts' }),
    node([1], 'AXGroup'),
    node([1, 0], 'AXStaticText', { value: 'Welcome' }),
    node([1, 1], 'AXSearchField', { value: 'Ale', focused: true }),
    node([1, 2], 'AXButton'),
    node([1, 3], 'AXSecureTextField', { title: 'Password', value: 'hunter2' }),
    node([1, 4], 'AXButton', { title: 'Home' }),
    node([1, 5], 'AXImage', { actions: ['AXPress'], description: 'Avatar' }),
    node([2], 'AXGroup', { title: 'Old' }),
    node([2, 0], 'AXButton', { title: 'Archived', enabled: false }),
  ];

  it('keeps controls with a label or that take text, in reading order, with ids c1...', () => {
    const { candidates, ids } = cutCandidates(tree);
    expect(candidates.map((c) => [c.id, c.role, c.label])).toEqual([
      ['c1', 'AXButton', 'Home'],
      ['c2', 'AXButton', 'Contacts'],
      ['c3', 'AXSearchField', ''],
      ['c4', 'AXSecureTextField', 'Password'],
      ['c5', 'AXButton', 'Home'],
      ['c6', 'AXImage', 'Avatar'],
      ['c7', 'AXButton', 'Archived'],
    ]);
    // An unlabelled button and plain text are not offered.
    expect(candidates.some((c) => c.role === 'AXStaticText')).toBe(false);
    expect(ids.get('c3')?.path).toEqual([1, 1]);
  });

  it('says where a control sits, its state, and never a secure field value', () => {
    const { candidates } = cutCandidates(tree);
    // The window itself is left out: its title goes beside the candidates.
    expect(candidates[0].path).toBe('Top');
    expect(candidates[2]).toMatchObject({ value: 'Ale', focused: true });
    expect(candidates[3].value).toBe('');
    expect(candidates[6]).toMatchObject({ enabled: false, path: 'Old' });
  });

  it('offers controls that read the same in the same place once', () => {
    const twice = [node([], 'AXWindow', { title: 'W' }), node([0], 'AXButton', { title: 'OK' }), node([1], 'AXButton', { title: 'OK' })];
    expect(cutCandidates(twice).candidates).toHaveLength(1);
  });

  it('keeps at most 25, the focused first, then the enabled in screen order, then renumbers in reading order', () => {
    const many: RawNode[] = [node([], 'AXWindow', { title: 'W' })];
    for (let i = 0; i < 40; i += 1) many.push(node([i], 'AXButton', { title: `Row ${i}`, enabled: i % 2 === 0 }));
    many.push(node([40], 'AXTextField', { title: 'Search', focused: true }));
    const { candidates } = cutCandidates(many);
    expect(candidates).toHaveLength(MAX_CANDIDATES);
    expect(candidates.map((c) => c.id)).toEqual(Array.from({ length: MAX_CANDIDATES }, (_, i) => `c${i + 1}`));
    expect(candidates.at(-1)?.label).toBe('Search');
    // All 20 enabled rows, then the first 4 disabled ones.
    expect(candidates.filter((c) => c.enabled)).toHaveLength(21);
    expect(candidates.filter((c) => !c.enabled).map((c) => c.label)).toEqual(['Row 1', 'Row 3', 'Row 5', 'Row 7']);
  });
});

describe('labelOf', () => {
  it("names a window's own buttons and an unlabelled search field by their subrole", () => {
    expect(labelOf(node([0], 'AXButton', { subrole: 'AXZoomButton', help: 'this button also has an action to zoom the window' }))).toBe('Zoom window');
    expect(labelOf(node([0], 'AXButton', { subrole: 'AXCloseButton' }))).toBe('Close window');
    expect(labelOf(node([0], 'AXTextField', { subrole: 'AXSearchField' }))).toBe('Search');
    // A title of its own wins.
    expect(labelOf(node([0], 'AXTextField', { subrole: 'AXSearchField', title: 'Search Notes' }))).toBe('Search Notes');
  });
});

describe('cutCandidates, with more controls than places', () => {
  const settings = (): RawNode[] => {
    const nodes: RawNode[] = [node([], 'AXWindow', { title: 'Settings' }), node([0], 'AXOutline', { title: 'Sidebar' })];
    ['Wi-Fi', 'Bluetooth', 'Network', 'Battery', 'General', 'Accessibility', 'Appearance', 'Control Center', 'Desktop & Dock', 'Displays',
      'Screen Saver', 'Spotlight', 'Wallpaper', 'Notifications', 'Sound', 'Focus', 'Screen Time', 'Lock Screen', 'Keyboard', 'Mouse',
      'Trackpad', 'Printers', 'Game Center', 'Wallet', 'Passwords', 'Users'].forEach((label, i) => nodes.push(node([0, i], 'AXRow', { description: label })));
    nodes.push(node([1], 'AXGroup', { title: 'Pane' }));
    ['Light', 'Dark', 'Auto'].forEach((label, i) => nodes.push(node([1, i], 'AXButton', { title: label })));
    return nodes;
  };

  it('lets no one container take more than a third while others have controls', () => {
    const { candidates } = cutCandidates(settings());
    expect(candidates).toHaveLength(MAX_CANDIDATES);
    // The pane the person is on stays, though the sidebar alone could fill every place.
    expect(candidates.filter((c) => c.path === 'Pane').map((c) => c.label)).toEqual(['Light', 'Dark', 'Auto']);
    expect(candidates.filter((c) => c.path === 'Sidebar')).toHaveLength(22);
  });

  it("keeps the controls the objective's words name", () => {
    const without = cutCandidates(settings()).candidates.map((c) => c.label);
    expect(without).not.toContain('Users');
    // "user" meets "Users": words are stemmed.
    const { candidates } = cutCandidates(settings(), MAX_CANDIDATES, 'Add a new user to this Mac');
    expect(candidates.map((c) => c.label)).toContain('Users');
    const named = cutCandidates(settings(), MAX_CANDIDATES, 'Show the Users settings').candidates.map((c) => c.label);
    expect(named).toContain('Users');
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
    // A word of four letters or more meets a longer one it starts.
    expect(relevance('Auto', hintWords('Switch between light and dark automatically'))).toBe(1);
    expect(relevance('Date Modified', hintWords('Sort these files so the newest are first'))).toBe(1);
  });

  it('fills the places left one container at a time, so a long sidebar first on screen does not take them all', () => {
    const nodes: RawNode[] = [node([], 'AXWindow', { title: 'Settings' }), node([0], 'AXOutline', { title: 'Sidebar' })];
    for (let i = 0; i < 30; i += 1) nodes.push(node([0, i], 'AXRow', { description: `Pane ${i}` }));
    for (let i = 0; i < 12; i += 1) nodes.push(node([1 + i], 'AXPopUpButton', { title: `Setting ${i}` }));
    const { candidates } = cutCandidates(nodes);
    expect(candidates.filter((c) => c.path === '')).toHaveLength(12);
    expect(candidates.filter((c) => c.path === 'Sidebar')).toHaveLength(13);
  });

  it('keeps the control a synonym points to, and the pane under a matching place, over the sidebar', () => {
    const nodes: RawNode[] = [node([], 'AXWindow', { title: 'Settings' }), node([0], 'AXOutline', { title: 'Sidebar' })];
    for (let i = 0; i < 30; i += 1) nodes.push(node([0, i], 'AXRow', { description: i === 25 ? 'Sound' : `Pane ${i}` }));
    nodes.push(node([1], 'AXGroup', { title: 'Sound' }));
    for (let i = 0; i < 30; i += 1) nodes.push(node([1, i], 'AXCheckBox', { title: i === 28 ? 'Mute' : `Option ${i}` }));
    const labels = cutCandidates(nodes, MAX_CANDIDATES, 'Mute my Mac').candidates.map((c) => c.label);
    expect(labels).toContain('Sound');
    expect(labels).toContain('Mute');
    expect(cutCandidates(nodes, MAX_CANDIDATES, '').candidates.map((c) => c.label)).not.toContain('Mute');
  });

  it("keeps the window's default button and the focused control, wherever they are", () => {
    const nodes: RawNode[] = [node([], 'AXWindow', { title: 'W' })];
    for (let i = 0; i < 40; i += 1) nodes.push(node([i], 'AXButton', { title: `Row ${i}` }));
    nodes.push(node([40], 'AXButton', { title: 'Save', default: true }));
    nodes.push(node([41], 'AXTextField', { title: 'Name', focused: true }));
    const labels = cutCandidates(nodes).candidates.map((c) => c.label);
    expect(labels.slice(-2)).toEqual(['Save', 'Name']);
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

const TREE = {
  app: 'zoom.us', pid: 4242, window_title: 'Zoom Workplace', window_id: 77, truncated: false, ms: 40,
  nodes: [
    { path: [], role: 'AXWindow', title: 'Zoom Workplace' },
    { path: [0], role: 'AXSearchField', title: 'Search' },
    { path: [1], role: 'AXButton', title: 'Meet' },
    { path: [2], role: 'AXButton', title: 'Contacts' },
  ],
};

type Exec = ReturnType<typeof vi.fn>;
function navDeps(overrides: Partial<NavDeps> = {}): NavDeps & { execFile: Exec } {
  let t = 1000;
  return {
    platform: 'darwin',
    execFile: vi.fn(async (file: string, args: string[]) => {
      if (file === 'osascript' && args.includes('4242')) return { stdout: '{"ok":true}', stderr: '' };
      if (file === 'osascript') return { stdout: JSON.stringify(TREE), stderr: '' };
      return { stdout: '', stderr: '' };
    }),
    isTrusted: () => true,
    screenAccess: () => 'granted',
    downscale: vi.fn(async (_file, size) => ({ base64: 'QUJD', ...size(2880, 1800) })),
    tempFile: () => '/tmp/frame.png',
    removeFile: vi.fn(async () => {}),
    pane: () => null,
    record: null,
    appName: 'MindsHub Cowork',
    dryRun: false,
    now: () => { t += 5; return t; },
    ...overrides,
  } as NavDeps & { execFile: Exec };
}

describe('createComputerNav', () => {
  it('reads the app into candidates', async () => {
    const deps = navDeps();
    const nav = createComputerNav(deps);
    const read = await nav.read('zoom');
    expect(read.observation).toMatchObject({ source: 'app', app: 'zoom.us', window_title: 'Zoom Workplace', window_id: 77, node_count: 4 });
    expect(read.observation?.candidates.map((c) => c.label)).toEqual(['Search', 'Meet', 'Contacts']);
    const [file, args] = deps.execFile.mock.calls[0];
    expect(file).toBe('osascript');
    // The app's name is an argument, never part of the script.
    expect(args.slice(-3)).toEqual(['zoom', '600', '14']);
  });

  it('without Accessibility opens its settings and says how to grant it', async () => {
    const deps = navDeps({ isTrusted: () => false });
    const read = await createComputerNav(deps).read('');
    expect(read.error).toBe(needsAccessibility('MindsHub Cowork'));
    expect(deps.execFile).toHaveBeenCalledWith('open', [ACCESSIBILITY_PANE], expect.anything());
  });

  it.each([
    ['no-app', "zoom isn't open."],
    ['no-window', 'zoom.us has no window open.'],
  ])('maps %s', async (error, said) => {
    const deps = navDeps({ execFile: vi.fn(async () => ({ stdout: JSON.stringify({ error, app: 'zoom.us' }), stderr: '' })) });
    expect((await createComputerNav(deps).read('zoom')).error).toBe(said);
  });

  it('is only for a Mac', async () => {
    expect((await createComputerNav(navDeps({ platform: 'linux' })).read('')).error).toMatch(/on a Mac/);
  });

  it('acts on a candidate by its path, with text as an argument', async () => {
    const deps = navDeps();
    const nav = createComputerNav(deps);
    await nav.read('zoom');
    expect(await nav.act({ action: 'type', target: 'c1', text: 'Alejandro "x"; rm' })).toEqual({ ok: true, label: 'Search' });
    const [, args] = deps.execFile.mock.calls[1];
    expect(args.slice(-6)).toEqual(['4242', '[0]', 'AXSearchField', 'type', 'Alejandro "x"; rm', '']);
    expect(args[3]).not.toContain('Alejandro');
  });

  it('passes the objective to the cut, and a scroll its direction', async () => {
    const deps = navDeps();
    const nav = createComputerNav(deps);
    await nav.read('zoom', 'open my Contacts');
    expect(await nav.act({ action: 'scroll', target: 'c3', direction: 'up' })).toEqual({ ok: true, label: 'Contacts' });
    expect(deps.execFile.mock.calls[1][1].slice(-6)).toEqual(['4242', '[2]', 'AXButton', 'scroll', 'up', '']);
  });

  it('presses keys by their codes and refuses others', async () => {
    const deps = navDeps();
    const nav = createComputerNav(deps);
    await nav.read('zoom');
    expect(await nav.act({ action: 'press_key', key: 'return' })).toEqual({ ok: true, label: 'return' });
    expect(deps.execFile.mock.calls[1][1].slice(-6)).toEqual(['4242', '[]', '', 'key', '', '36']);
    expect(await nav.act({ action: 'press_key', key: 'cmd-q' })).toEqual({ error: 'There is no key called cmd-q.' });
  });

  it('asks before a risky click, and acts once confirmed', async () => {
    const deps = navDeps();
    const nav = createComputerNav(deps);
    await nav.read('zoom');
    expect(await nav.act({ action: 'click', target: 'c2' })).toEqual({ ask: 'Meet', label: 'Meet' });
    expect(deps.execFile).toHaveBeenCalledTimes(1);
    expect(await nav.act({ action: 'click', target: 'c2', confirmed: true })).toEqual({ ok: true, label: 'Meet' });
    // An ordinary click needs nothing.
    expect(await nav.act({ action: 'click', target: 'c3' })).toEqual({ ok: true, label: 'Contacts' });
  });

  it('in a dry run stops before a risky click even when confirmed', async () => {
    const deps = navDeps({ dryRun: true });
    const nav = createComputerNav(deps);
    await nav.read('zoom');
    expect(await nav.act({ action: 'click', target: 'c2', confirmed: true })).toEqual({ dryRun: true, label: 'Meet' });
    expect(deps.execFile).toHaveBeenCalledTimes(1);
  });

  it('refuses a control the last read did not offer, and a changed window', async () => {
    const deps = navDeps();
    const nav = createComputerNav(deps);
    expect(await nav.act({ action: 'click', target: 'c1' })).toEqual({ error: 'Nothing has been read yet.' });
    await nav.read('zoom');
    expect(await nav.act({ action: 'click', target: 'c9' })).toEqual({ error: 'There is no control c9.' });
    deps.execFile.mockResolvedValueOnce({ stdout: '{"error":"changed"}', stderr: '' });
    expect(await nav.act({ action: 'click', target: 'c3' })).toEqual({ error: 'The window changed before I could act.', label: 'Contacts' });
  });

  it('captures the window as a JPEG at most 768 px, then removes the file', async () => {
    const deps = navDeps();
    const nav = createComputerNav(deps);
    await nav.read('zoom');
    const shot = await nav.capture();
    expect(shot).toEqual({ frame: 'QUJD', width: 768, height: 480, bytes: 3, ms: expect.any(Number) });
    expect(deps.execFile).toHaveBeenCalledWith('screencapture', ['-x', '-o', '-t', 'png', '-l', '77', '/tmp/frame.png'], expect.anything());
    expect(deps.downscale).toHaveBeenCalledWith('/tmp/frame.png', expect.any(Function), 60);
    expect(deps.removeFile).toHaveBeenCalledWith('/tmp/frame.png');
  });

  it('without Screen Recording opens its settings and says how to grant it', async () => {
    const deps = navDeps({ screenAccess: () => 'denied' });
    const nav = createComputerNav(deps);
    await nav.read('zoom');
    expect(await nav.capture()).toEqual({ error: needsScreen('MindsHub Cowork') });
    expect(deps.execFile).toHaveBeenCalledWith('open', [SCREEN_PANE], expect.anything());
  });

  it('asked quietly (the executor, mid-call), says so without opening settings', async () => {
    const deps = navDeps({ screenAccess: () => 'denied' });
    const nav = createComputerNav(deps);
    await nav.read('zoom');
    expect(await nav.capture(true)).toEqual({ error: needsScreen('MindsHub Cowork') });
    expect(deps.execFile).not.toHaveBeenCalledWith('open', expect.anything(), expect.anything());
  });

  it('captures nothing before a read', async () => {
    expect(await createComputerNav(navDeps()).capture()).toEqual({ error: 'Nothing has been read yet.' });
  });

  it('records a step only when recording is on', async () => {
    expect(await createComputerNav(navDeps()).record({ n: 1 })).toEqual({ error: 'Recording is off.' });
    const record = vi.fn(async () => {});
    expect(await createComputerNav(navDeps({ record })).record({ n: 1 })).toEqual({ ok: true });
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
    const deps = navDeps({ pane: () => ({ page: async () => page, act }) });
    const nav = createComputerNav(deps);
    const read = await nav.read('browser');
    expect(read.observation).toMatchObject({ source: 'pane', app: 'Browser', window_title: 'Example' });
    expect(await nav.act({ action: 'type', target: 'c1', text: 'hello' })).toEqual({ ok: true, label: 'Search' });
    expect(act).toHaveBeenCalledWith({ step: { action: 'type', element: 3, text: 'hello', clear: true, submit: false }, coords: 'page', includePage: false });
    expect(await nav.act({ action: 'press_key', key: 'return' })).toEqual({ ok: true, label: 'return' });
    expect(act).toHaveBeenLastCalledWith({ step: { action: 'press', key: 'Enter' }, coords: 'page', includePage: false });
    expect(await nav.act({ action: 'click', target: 'c4' })).toEqual({ ask: 'Send', label: 'Send' });
    expect(deps.execFile).not.toHaveBeenCalled();
  });

  it("captures the page beside the chat from the pane's own screenshot, scaled to at most 768 px", async () => {
    const jpeg = Buffer.from('page');
    const screenshot = vi.fn(async () => ({ jpeg, width: 1024, height: 640 }));
    const deps = navDeps({ pane: () => ({ page: async () => page, act: vi.fn(), screenshot }) });
    const nav = createComputerNav(deps);
    await nav.read('browser');
    expect(await nav.capture()).toMatchObject({ frame: 'QUJD', width: 768, height: 480, bytes: 3 });
    expect(screenshot).toHaveBeenCalledWith(60);
    expect(deps.downscale).toHaveBeenCalledWith(jpeg, expect.any(Function), 60);
    expect(deps.execFile).not.toHaveBeenCalled();
  });

  it('says so with no browser beside the chat', async () => {
    expect((await createComputerNav(navDeps()).read('browser')).error).toBe("The browser isn't open beside the chat.");
  });
});

describe('registerComputerNav', () => {
  function setup() {
    let handler: ((event: { senderFrame: unknown }, ...args: unknown[]) => unknown) | null = null;
    const mainFrame = {};
    const nav = { read: vi.fn(async () => ({})), act: vi.fn(async () => ({})), capture: vi.fn(async () => ({})), record: vi.fn(async () => ({})) };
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
    expect(nav.act).toHaveBeenCalledWith({ action: 'click', target: 'c1', text: '', key: undefined, direction: undefined, confirmed: false });
    await call(mainFrame, 'capture', { quiet: true });
    expect(nav.capture).toHaveBeenLastCalledWith(true);
    await call(mainFrame, 'capture', { quiet: 'yes' });
    expect(nav.capture).toHaveBeenLastCalledWith(false);
    expect(await call(mainFrame, 'shell', {})).toEqual({ error: 'There is no operation shell.' });
  });
});
