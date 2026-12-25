import { describe, expect, it } from 'vitest';
import { checkCall, diffMaps, GUARD_WORDS, guardQuestion, guestsOf, mainIdentity, refsFor, toolDefinitions, TOOLS, verifyCall } from './computer-api';
import { buildMap, RefTable, type RawNode, type RawWindowRead } from './computer-map';
// The server's copy of the contract (cowork-server evals/voice_agent/datasets/v2/fixtures/computer_api.json), vendored.
import served from './__fixtures__/computer_api.json';

const session = (app: string, title: string) => ({
  frontmost: { app, pid: 7 }, running: [{ app, pid: 7 }],
  desktops: { current: 1, list: [{ id: 101, number: 1, display: 1, index: 1 }] },
  everywhere: [{ id: 9, pid: 7, app, title, on_screen: true, desktop: 1, x: 0, y: 0, width: 1000, height: 800 }],
});
function read(els: Array<Omit<RawNode, 'k' | 'p'>>, title = 'w'): RawWindowRead {
  return { nodes: [{ k: ['w'], p: -1, role: 'AXWindow', title, frame: [0, 0, 1000, 800] }, ...els.map((e, i) => ({ k: ['w', `${e.role}#${i}`], p: 0, ...e }))], window_title: title, menus: [] };
}
const mapOf = (app: string, els: Array<Omit<RawNode, 'k' | 'p'>>, refs = new RefTable(), title = 'w') => buildMap({ session: session(app, title), displays: [{ id: 1, x: 0, y: 0, width_pt: 1200, height_pt: 900 }], window: read(els, title), refs, today: '2026-12-23' });

describe('computer-api.1', () => {
  it('every tool has a group; definitions give each ref argument the map\'s refs as choices', () => {
    expect(TOOLS.every((t) => ['go_to', 'do', 'system', 'read', 'end'].includes(t.group))).toBe(true);
    const m = mapOf('Chat Example', [{ role: 'AXButton', title: 'Send', actions: ['AXPress'], frame: [1, 1, 9, 9] }]);
    const click = toolDefinitions(m).find((d) => d.name === 'click')!;
    expect((click.input_schema.properties as Record<string, { enum?: string[] }>).element!.enum).toEqual([m.window!.elements[0]!.ref]);
    expect(refsFor(m, { type: 'ref', of: ['desktop'] })).toEqual(['S1']);
  });

  it("matches the server's computer-api.1: the same tools, groups and argument names", () => {
    const theirs = (served as { version: string; tools: Record<string, { group: string; args: Record<string, string> }> });
    expect(theirs.version).toBe('computer-api.1');
    expect(TOOLS.map((t) => t.name).sort()).toEqual(Object.keys(theirs.tools).sort());
    for (const t of TOOLS) {
      expect([t.name, t.group]).toEqual([t.name, theirs.tools[t.name]!.group]);
      expect([t.name, Object.keys(t.args).sort()]).toEqual([t.name, Object.keys(theirs.tools[t.name]!.args).sort()]);
    }
  });

  it('checks the additions: one volume ask, a resize by words or a size, a drag with a way, an ask\'s options', () => {
    const m = mapOf('Chat Example', [{ role: 'AXButton', title: 'Send', actions: ['AXPress'], frame: [1, 1, 9, 9] }]);
    const e = m.window!.elements[0]!.ref;
    const w = m.apps[0]!.windows[0]!.ref;
    expect(checkCall({ tool: 'system.volume', args: { step: 'up' } }, m)).toBe(null);
    expect(checkCall({ tool: 'system.volume', args: {} }, m)).toEqual({ error: 'system.volume takes exactly one of level, step or mute.' });
    expect(checkCall({ tool: 'system.volume', args: { mute: 'yes' } }, m)).toEqual({ error: 'system.volume: mute is true or false.' });
    expect(checkCall({ tool: 'window.resize', args: { window: w, by: { direction: 'smaller', amount: 'bit' } } }, m)).toBe(null);
    expect(checkCall({ tool: 'window.resize', args: { window: w, w: 800, h: 600 } }, m)).toBe(null);
    expect(checkCall({ tool: 'drag', args: { element: e, direction: 'left', amount: 'lot' } }, m)).toBe(null);
    expect(checkCall({ tool: 'ask', args: { question: 'Which one?', options: ['Square', 'Exponential'] } }, m)).toBe(null);
    expect(checkCall({ tool: 'ask', args: { question: 'Which one?', options: 'Square' } }, m)).toEqual({ error: 'ask: options is a short list of words.' });
    const defs = toolDefinitions(m);
    expect((defs.find((d) => d.name === 'system.volume')!.input_schema.properties as Record<string, { type: string }>).mute!.type).toBe('boolean');
  });

  it('checks a call against the map', () => {
    const m = mapOf('Chat Example', [{ role: 'AXButton', title: 'Send', actions: ['AXPress'], frame: [1, 1, 9, 9] }]);
    const e = m.window!.elements[0]!.ref;
    expect(checkCall({ tool: 'click', args: { element: e } }, m)).toBe(null);
    expect(checkCall({ tool: 'click', args: { element: 'E77' } }, m)).toEqual({ error: 'No element E77 on screen now.' });
    expect(checkCall({ tool: 'click', args: { element: e, how: 'triple' } }, m)).toEqual({ error: 'click: how is one of click, double, right, hover.' });
    expect(checkCall({ tool: 'tab.select', args: { tab: e } }, m)).toEqual({ error: 'No structure E1 on screen now.'.replace('E1', e) });
    expect(checkCall({ tool: 'menu.select', args: {} }, m)).toEqual({ error: 'menu.select needs menu or path.' });
  });

  it('the guard asks about a send with its text, a terminal\'s Return with its command; never a plain Return', () => {
    const chat = mapOf('Slack', [{ role: 'AXTextArea', label: 'Message #general', value: 'see you at 3', focused: true, frame: [1, 700, 500, 40] }, { role: 'AXButton', title: 'Send', actions: ['AXPress'], frame: [600, 700, 40, 30] }]);
    expect(guardQuestion({ tool: 'click', args: { element: chat.window!.elements[1]!.ref } }, chat)).toBe('Send "see you at 3" in Slack? Say yes to go ahead.');
    // Reply with nothing written opens the reply box: no question; with a draft, it sends it: asked.
    const mail = mapOf('Mail', [{ role: 'AXButton', title: 'Reply', actions: ['AXPress'], frame: [600, 100, 40, 30] }]);
    expect(guardQuestion({ tool: 'click', args: { element: mail.window!.elements[0]!.ref } }, mail)).toBeNull();
    expect(guardQuestion({ tool: 'click', args: { element: mail.window!.elements[0]!.ref } }, mail, { lastTyped: 'on my way' })).toBe('Reply "on my way" in Mail? Say yes to go ahead.');
    const drafted = mapOf('Mail', [{ role: 'AXTextArea', label: 'Message Body', value: 'on my way', frame: [1, 300, 500, 200] }, { role: 'AXButton', title: 'Reply', actions: ['AXPress'], frame: [600, 100, 40, 30] }]);
    expect(guardQuestion({ tool: 'click', args: { element: drafted.window!.elements[1]!.ref } }, drafted)).toBe('Reply "on my way" in Mail? Say yes to go ahead.');
    expect(guardQuestion({ tool: 'key', args: { keys: 'return' } }, chat)).toBe('Send "see you at 3" in Slack? Say yes to go ahead.');
    const term = mapOf('Terminal', [{ role: 'AXTextArea', label: 'shell', value: 'rm -rf build', focused: true, frame: [1, 1, 500, 400] }]);
    expect(guardQuestion({ tool: 'key', args: { keys: 'return' } }, term, { lastTyped: 'rm -rf build' })).toBe('Send "rm -rf build" to the terminal? Say yes to go ahead.');
    const web = mapOf('Google Chrome', [{ role: 'AXTextField', label: 'Address', value: 'example.org', focused: true, frame: [1, 1, 500, 30] }]);
    expect(guardQuestion({ tool: 'key', args: { keys: 'return' } }, web)).toBe(null);
    expect(guardQuestion({ tool: 'key', args: { keys: 'cmd+k' } }, term)).toBe(null);
    // "Go to the third tab" in a terminal (the owner's 04:54 call): a tab's shortcut never asks; Return still does.
    for (const keys of ['cmd+3', 'cmd+shift+]', 'cmd+shift+[']) expect(guardQuestion({ tool: 'key', args: { keys } }, term, { lastTyped: 'rm -rf build' })).toBe(null);
  });

  it('diffs two maps: title, value, focus, selection', () => {
    const refs = new RefTable();
    const a = mapOf('Notes Example', [{ role: 'AXTextField', title: 'Title', value: '', frame: [1, 1, 100, 20] }, { role: 'AXRow', title: 'Groceries', frame: [1, 50, 100, 20] }], refs, 'one');
    const b = mapOf('Notes Example', [{ role: 'AXTextField', title: 'Title', value: 'Lunch', focused: true, frame: [1, 1, 100, 20] }, { role: 'AXRow', title: 'Groceries', selected: true, frame: [1, 50, 100, 20] }], refs, 'two');
    const c = diffMaps(a, b);
    expect(c).toMatchObject({ title: ['one', 'two'], focus: a.window!.elements[0]!.ref, value: { ref: a.window!.elements[0]!.ref, from: '', to: 'Lunch' }, selected: { label: 'Groceries' } });
  });

  it('a result never claims beyond the read', () => {
    const refs = new RefTable();
    const a = mapOf('Notes Example', [{ role: 'AXTextField', title: 'Title', value: 'Lunch on Fri', frame: [1, 1, 100, 20] }], refs);
    const e = a.window!.elements[0]!.ref;
    expect(verifyCall({ tool: 'replace', args: { element: e, text: 'Lunch' } }, a, a, { ok: true })).toMatchObject({ ok: true, verified: false, line: 'Title says "Lunch on Fri", not "Lunch".' });
    expect(verifyCall({ tool: 'replace', args: { element: e, text: 'Lunch' } }, a, a, { ok: false, error: 'refused' })).toMatchObject({ ok: false, verified: false, line: "That didn't run: refused." });
  });
});

describe('tab.select in a browser', () => {
  const page = (title: string, refs: RefTable): ReturnType<typeof buildMap> => buildMap({
    session: session('Google Chrome', title), displays: [{ id: 1, x: 0, y: 0, width_pt: 1200, height_pt: 900 }], refs, today: '2026-12-23',
    window: { window_title: title, menus: [], nodes: [
      { k: ['w'], p: -1, role: 'AXWindow', title, frame: [0, 0, 1000, 800] },
      { k: ['w', 'tg'], p: 0, role: 'AXTabGroup', frame: [0, 0, 1000, 30] },
      { k: ['w', 'tg', 't1'], p: 1, role: 'AXRadioButton', subrole: 'AXTabButton', title: 'Inbox – Example Co', frame: [0, 0, 200, 30] },
      { k: ['w', 'tg', 't2'], p: 1, role: 'AXRadioButton', subrole: 'AXTabButton', title: 'Google', frame: [200, 0, 200, 30] },
    ] },
  });
  it("shows the tab when the window's title becomes the tab's, though the strip marks none selected", () => {
    const refs = new RefTable();
    const before = page('Inbox – Example Co - Google Chrome', refs);
    const tab = before.window!.structure.find((x) => x.kind === 'tab' && x.label === 'Google')?.ref;
    expect(tab).toBeTruthy();
    const after = page('Google - Google Chrome', refs);
    expect(verifyCall({ tool: 'tab.select', args: { tab } }, before, after, { ok: true })).toMatchObject({ verified: true, line: 'The Google tab is showing.' });
    expect(verifyCall({ tool: 'tab.select', args: { tab } }, before, before, { ok: true })).toMatchObject({ verified: false });
  });
});

describe('section.open on a page that keeps its title', () => {
  // A chat page: sidebar rows, and a main pane whose heading names the channel shown. The title never changes.
  const page = (heading: string, focusRow: number, refs: RefTable): ReturnType<typeof buildMap> => buildMap({
    session: session('Chat Example', 'Chat – Example Co'), displays: [{ id: 1, x: 0, y: 0, width_pt: 1200, height_pt: 900 }], refs, today: '2026-12-23',
    window: { window_title: 'Chat – Example Co', menus: [], nodes: [
      { k: ['w'], p: -1, role: 'AXWindow', title: 'Chat – Example Co', frame: [0, 0, 1000, 800] },
      { k: ['w', 'nav'], p: 0, role: 'AXGroup', subrole: 'AXLandmarkNavigation', frame: [0, 0, 200, 800] },
      { k: ['w', 'nav', 'r1'], p: 1, role: 'AXRow', title: 'general', focused: focusRow === 1, frame: [0, 10, 200, 20] },
      { k: ['w', 'nav', 'r2'], p: 1, role: 'AXRow', title: 'launch-q1', focused: focusRow === 2, frame: [0, 40, 200, 20] },
      { k: ['w', 'main'], p: 0, role: 'AXGroup', subrole: 'AXLandmarkMain', frame: [200, 0, 800, 800] },
      { k: ['w', 'main', 'h'], p: 4, role: 'AXHeading', title: heading, frame: [210, 10, 300, 30] },
    ] },
  });
  it("the main pane's heading names it", () => {
    expect(mainIdentity(page('# general', 1, new RefTable()))).toBe('# general');
  });
  it('opened when the heading changed to the one asked for; never on a focus or scroll change alone', () => {
    const refs = new RefTable();
    const before = page('# general', 1, refs);
    const row = before.window!.elements.find((e) => e.label === 'launch-q1')!.ref;
    const opened = page('# launch-q1', 2, refs);
    expect(verifyCall({ tool: 'section.open', args: { section: row } }, before, opened, { ok: true })).toMatchObject({ verified: true, line: 'Now in # launch-q1.' });
    // Only the focus moved to the row (the 11:08 call's false "opened").
    const lit = page('# general', 2, refs);
    expect(verifyCall({ tool: 'section.open', args: { section: row } }, before, lit, { ok: true })).toMatchObject({ verified: false });
    // The heading changed, but to another channel.
    const other = page('# random', 2, refs);
    expect(verifyCall({ tool: 'section.open', args: { section: row } }, before, other, { ok: true })).toMatchObject({ verified: false });
  });
});

describe('saving an event with guests', () => {
  const editor = (guest: boolean) => mapOf('Calendar Example', [
    { role: 'AXTextField', title: 'Add title', value: 'Planning', frame: [1, 1, 100, 20] },
    { role: 'AXTextField', title: 'Add guests', value: '', frame: [1, 30, 100, 20] },
    { role: 'AXGroup', title: 'Guests', frame: [1, 60, 100, 40] },
    ...(guest ? [{ role: 'AXStaticText', value: 'Dana Example', frame: [1, 70, 100, 20] as [number, number, number, number] }] : []),
    { role: 'AXTextField', title: 'Add location', value: '', frame: [1, 110, 100, 20] },
    { role: 'AXButton', title: 'Save', frame: [1, 140, 60, 20] },
  ]);
  it('asks first: Save sends the invite', () => {
    const m = editor(true);
    expect(guestsOf(m)).toEqual({ names: ['Dana Example'], invites: true, dialog: false });
    const save = m.window!.elements.find((e) => e.label === 'Save')!.ref;
    expect(guardQuestion({ tool: 'click', args: { element: save } }, m)).toBe('Save and send invites to Dana Example? Say yes to go ahead.');
  });
  it('asks first for Done on a form with recipients', () => {
    const m = mapOf('Mail Example', [
      { role: 'AXTextField', title: 'To', value: 'dana@example.com, lee@example.com', frame: [1, 1, 100, 20] },
      { role: 'AXButton', title: 'Done', frame: [1, 40, 60, 20] },
    ]);
    const done = m.window!.elements.find((e) => e.label === 'Done')!.ref;
    expect(guardQuestion({ tool: 'click', args: { element: done } }, m)).toBe('Done and send it to dana@example.com and lee@example.com? Say yes to go ahead.');
  });
  it("reads guests the server's way: a guests field's value, split, times dropped; more than 5 named as 3 and N more", () => {
    const six = 'Dana Example, Jonas Mockley; Lee Sample; Ari Placeholder, Kim Demo, Sam Testcase';
    const m = mapOf('Calendar Example', [
      { role: 'AXTextField', title: 'Add guests', value: six, frame: [1, 1, 100, 20] },
      { role: 'AXTextField', title: 'to', value: '3:30 PM', frame: [1, 30, 100, 20] },
      { role: 'AXButton', title: 'Create', frame: [1, 60, 60, 20] },
    ]);
    expect(guestsOf(m).names).toEqual(['Dana Example', 'Jonas Mockley', 'Lee Sample', 'Ari Placeholder', 'Kim Demo', 'Sam Testcase']);
    const create = m.window!.elements.find((e) => e.label === 'Create')!.ref;
    expect(guardQuestion({ tool: 'click', args: { element: create } }, m)).toBe('Create and send invites to Dana Example, Jonas Mockley, Lee Sample and 3 more? Say yes to go ahead.');
    expect(guardQuestion({ tool: 'key', args: { keys: 'cmd+s' } }, m)).toBe('Save and send invites to Dana Example, Jonas Mockley, Lee Sample and 3 more? Say yes to go ahead.');
  });
  it('does not ask for an event with no guests', () => {
    const m = editor(false);
    const save = m.window!.elements.find((e) => e.label === 'Save')!.ref;
    expect(guardQuestion({ tool: 'click', args: { element: save } }, m)).toBeNull();
  });
});

describe("a step that ran is never said as the goal done (the per-tool live run's false claims)", () => {
  it('New slide: pressed, nothing named changed -> it says it cannot see the result yet', () => {
    const refs = new RefTable();
    const a = mapOf('Slides Example', [{ role: 'AXButton', title: 'New slide', frame: [1, 1, 60, 20] }, { role: 'AXStaticText', value: 'Slide 5 of 5', frame: [1, 30, 60, 20] }], refs);
    // The digest changed (a highlight), nothing that can be named did.
    const b = { ...a, digest: 'other' };
    const btn = a.window!.elements[0]!.ref;
    expect(verifyCall({ tool: 'click', args: { element: btn } }, a, b, { ok: true })).toMatchObject({ verified: false, line: "I pressed New slide, but I can't see the result yet." });
  });
  it('the name box: a typed value that is not the one asked for is said as typed, not as done', () => {
    const refs = new RefTable();
    const a = mapOf('Sheets Example', [{ role: 'AXTextField', title: 'Name box', value: 'A1', focused: true, frame: [1, 1, 60, 20] }], refs);
    const b = mapOf('Sheets Example', [{ role: 'AXTextField', title: 'Name box', value: 'A1B4', focused: true, frame: [1, 1, 60, 20] }], refs);
    const box = a.window!.elements[0]!.ref;
    expect(verifyCall({ tool: 'type', args: { element: box, text: 'B4x' } }, a, b, { ok: true })).toMatchObject({ verified: false, line: 'I typed it, but Name box says "A1B4".' });
  });
  it('Return: said with what changed, or that the result is not seen yet', () => {
    const refs = new RefTable();
    const a = mapOf('Search Example', [{ role: 'AXTextField', title: 'Search', value: 'weather', focused: true, frame: [1, 1, 60, 20] }], refs, 'Search');
    expect(verifyCall({ tool: 'key', args: { keys: 'return' } }, a, { ...a, digest: 'other' }, { ok: true })).toMatchObject({ verified: false, line: "I pressed return, but I can't see the result yet." });
    const b = mapOf('Search Example', [{ role: 'AXTextField', title: 'Search', value: 'weather', frame: [1, 1, 60, 20] }], refs, 'weather – Results');
    expect(verifyCall({ tool: 'key', args: { keys: 'return' } }, a, b, { ok: true })).toMatchObject({ verified: true, line: 'Pressed return: the window now shows weather – Results.' });
  });
});

describe('Return in a terminal or a chat open in a browser tab', () => {
  it('asks first, by the window title (the front app is the browser)', () => {
    const term = mapOf('Google Chrome', [{ role: 'AXTextField', title: 'Command', value: 'git status', focused: true, frame: [1, 1, 100, 20] }], new RefTable(), 'demo — zsh — 80×24');
    expect(guardQuestion({ tool: 'key', args: { keys: 'return' } }, term, { lastTyped: 'git status' })).toBe('Send "git status" to the terminal in demo — zsh — 80×24? Say yes to go ahead.');
    const chat = mapOf('Google Chrome', [{ role: 'AXTextArea', title: 'Message', value: 'see you at three', focused: true, frame: [1, 1, 100, 20] }], new RefTable(), 'Slack – Example Co');
    expect(guardQuestion({ tool: 'key', args: { keys: 'return' } }, chat)).toBe('Send "see you at three" in Slack – Example Co? Say yes to go ahead.');
    // The chat's or mailbox's own search box only searches: no question. A plain field there still asks.
    const search = mapOf('Google Chrome', [{ role: 'AXTextField', subrole: 'AXSearchField', title: 'Search acme-example', value: 'budget', focused: true, frame: [1, 1, 100, 20] }], new RefTable(), 'Slack – acme-example');
    expect(guardQuestion({ tool: 'key', args: { keys: 'return' } }, search)).toBeNull();
    const mail = mapOf('Google Chrome', [{ role: 'AXTextField', title: 'Search mail', value: 'Example Co invoice', focused: true, frame: [1, 1, 100, 20] }], new RefTable(), 'Inbox (3) – dana@example.com – Gmail');
    expect(guardQuestion({ tool: 'key', args: { keys: 'return' } }, mail)).toBeNull();
    const plain = mapOf('Google Chrome', [{ role: 'AXTextField', title: 'Reply', value: 'on my way', focused: true, frame: [1, 1, 100, 20] }], new RefTable(), 'Slack – acme-example');
    expect(guardQuestion({ tool: 'key', args: { keys: 'return' } }, plain)).toBe('Send "on my way" in Slack – acme-example? Say yes to go ahead.');
    const docs = mapOf('Google Chrome', [{ role: 'AXTextField', title: 'Search', value: 'weather', focused: true, frame: [1, 1, 100, 20] }], new RefTable(), 'Search Example');
    expect(guardQuestion({ tool: 'key', args: { keys: 'return' } }, docs)).toBeNull();
  });
});

describe('Return after typed text asks by default', () => {
  const field = (role: string, title: string, extra: Array<Omit<RawNode, 'k' | 'p'>> = [], window = 'Example') =>
    mapOf('Google Chrome', [{ role, title, value: 'see you at three', focused: true, frame: [1, 1, 100, 20] }, ...extra], new RefTable(), window);
  const ret = { tool: 'key', args: { keys: 'return' } };
  it('asks in an unnamed web chat (a composer) and an unnamed web terminal (a web area), whatever the title', () => {
    expect(guardQuestion(ret, field('AXTextArea', 'Message', [], 'Acme Team'))).toBe('Press Return with "see you at three" in Acme Team? It may send or run it. Say yes to go ahead.');
    // A web terminal: its focused input is a text area that reads empty (the line lives in the page).
    const term = mapOf('Google Chrome', [{ role: 'AXTextArea', title: 'Terminal input', value: '', focused: true, frame: [1, 1, 100, 20] }], new RefTable(), 'demo-box');
    expect(guardQuestion(ret, term)).toBe('Press Return in demo-box? It may send or run it. Say yes to go ahead.');
    expect(guardQuestion(ret, field('AXTextField', 'Reply', [{ role: 'AXButton', title: 'Send', frame: [1, 30, 40, 20] }], 'Acme Team'))).toMatch(/^Press Return/);
    expect(guardQuestion({ tool: 'key', args: { keys: 'cmd+return' } }, field('AXTextArea', 'Message', [], 'Acme Team'))).toMatch(/^Press Return with "see you at three"/);
  });
  it('lets Return through where it only searches or moves on', () => {
    expect(guardQuestion(ret, field('AXSearchField', 'Search mail'))).toBeNull();
    expect(guardQuestion(ret, field('AXTextField', 'Find in page'))).toBeNull();
    expect(guardQuestion(ret, field('AXTextField', 'Address and search bar'))).toBeNull();
    expect(guardQuestion(ret, field('AXTextField', 'Name box'))).toBeNull();
    expect(guardQuestion(ret, field('AXTextField', 'B6'))).toBeNull();
    // A single-line field in a form that sends to no one.
    expect(guardQuestion(ret, field('AXTextField', 'City', [{ role: 'AXButton', title: 'Next', frame: [1, 30, 40, 20] }]))).toBeNull();
  });
});

describe("the guard's words: one list, both sides", () => {
  it("is the server's list (computer_api.json guard_words)", () => {
    expect((served as unknown as { guard_words: unknown }).guard_words).toEqual(GUARD_WORDS);
  });
  it('holds every word of both sides', () => {
    expect(GUARD_WORDS.spends).toContain('book');
    expect(GUARD_WORDS.deletes).toContain('archive');
  });
  it('matches a label that starts with one, as whole words; not a word that only begins the same', () => {
    const btn = (label: string) => { const m = mapOf('Example', [{ role: 'AXButton', title: label, frame: [1, 1, 60, 20] }]); return guardQuestion({ tool: 'click', args: { element: m.window!.elements[0]!.ref } }, m); };
    for (const label of ['Publish', 'Share with team', 'Pay now', 'Book', 'Archive', 'Leave channel', "Don't Save", 'Delete 3 files']) expect(btn(label)).toMatch(/Say yes/);
    for (const label of ['Booking details', 'Shared drives', 'Postal code', 'Payroll', 'Sender']) expect(btn(label)).toBeNull();
  });
  it("a web terminal's page is named without the browser's name", () => {
    const term = mapOf('Google Chrome for Testing', [{ role: 'AXTextArea', title: 'shell', value: 'ship it', focused: true, frame: [1, 1, 100, 20] }], new RefTable(), 'demo — zsh — 80×24 - Google Chrome for Testing');
    expect(guardQuestion({ tool: 'key', args: { keys: 'return' } }, term, { lastTyped: 'ship it' })).toBe('Send "ship it" to the terminal in demo — zsh — 80×24? Say yes to go ahead.');
  });
  it("a terminal's Return quotes what this run typed, never its text area's value (its whole scrollback)", () => {
    // The owner's call: the question quoted the start of the scrollback, not the question typed.
    const scrollback = 'Last login: Mon Dec 14 09:00:00 on ttys001\ndana@example-mac ~ % chat-cli\n> ';
    const term = mapOf('Terminal', [{ role: 'AXTextArea', title: 'shell', value: scrollback, focused: true, frame: [1, 1, 100, 20] }], new RefTable(), 'demo — ⠋ chat-cli — 80×24');
    expect(guardQuestion({ tool: 'key', args: { keys: 'return' } }, term, { lastTyped: 'Is there a ticket for this?' })).toBe('Send "Is there a ticket for this?" to the terminal? Say yes to go ahead.');
    expect(guardQuestion({ tool: 'key', args: { keys: 'return' } }, term)).toBe('Send that to the terminal? Say yes to go ahead.');
  });
  it("a terminal whose input reads empty is asked about with the text last typed", () => {
    const term = mapOf('Terminal', [{ role: 'AXTextArea', title: 'shell', value: '', focused: true, frame: [1, 1, 100, 20] }], new RefTable(), 'demo — zsh');
    expect(guardQuestion({ tool: 'key', args: { keys: 'return' } }, term, { lastTyped: 'git status' })).toBe('Send "git status" to the terminal? Say yes to go ahead.');
  });
});

describe('element refs across a title change', () => {
  it("stay the same, so the diff sees a field's new value on a page that retitled itself", () => {
    const refs = new RefTable();
    const a = mapOf('Search Example', [{ role: 'AXTextField', title: 'Search', value: '', focused: true, frame: [1, 1, 60, 20] }], refs, 'Search');
    const b = mapOf('Search Example', [{ role: 'AXTextField', title: 'Search', value: 'weather', focused: true, frame: [1, 1, 60, 20] }], refs, 'weather – Results');
    expect(b.window!.elements[0]!.ref).toBe(a.window!.elements[0]!.ref);
    expect(diffMaps(a, b).value).toMatchObject({ from: '', to: 'weather' });
  });
});

describe('something new on screen', () => {
  it('a search whose results appear in the page (the title kept) is said with what appeared', () => {
    const refs = new RefTable();
    const a = mapOf('Search Example', [{ role: 'AXTextField', title: 'Search', value: 'weather', focused: true, frame: [1, 1, 60, 20] }], refs, 'Search');
    const b = mapOf('Search Example', [{ role: 'AXTextField', title: 'Search', value: 'weather', focused: true, frame: [1, 1, 60, 20] }, { role: 'AXLink', title: 'Lisbon weather – Weather Example', frame: [1, 40, 200, 20] }, { role: 'AXLink', title: 'Porto weather', frame: [1, 70, 200, 20] }], refs, 'Search');
    expect(diffMaps(a, b).content).toEqual({ added: 2, first: 'Lisbon weather – Weather Example' });
    expect(verifyCall({ tool: 'key', args: { keys: 'return' } }, a, b, { ok: true })).toMatchObject({ verified: true, line: 'Pressed return: 2 new things on screen, first: "Lisbon weather – Weather Example".' });
  });
});

describe('Return after typing, on a page whose focus does not read', () => {
  it('lands in the field just typed into: a search field goes through, a composer asks', () => {
    const page = (role: string, title: string) => mapOf('Google Chrome', [{ role, title, value: 'budget', frame: [1, 1, 100, 20] }, { role: 'AXWebArea', title: 'Example', frame: [0, 0, 900, 700] }], new RefTable(), 'Acme Team');
    const search = page('AXSearchField', 'Search');
    expect(guardQuestion({ tool: 'key', args: { keys: 'return' } }, search, { lastField: search.window!.elements[0]!.ref })).toBeNull();
    const composer = page('AXTextArea', 'Message');
    expect(guardQuestion({ tool: 'key', args: { keys: 'return' } }, composer, { lastField: composer.window!.elements[0]!.ref })).toMatch(/^Press Return with "budget"/);
  });
});

describe("the owner's simple-mode call: a Slack row that only highlighted, and an unread badge that moved", () => {
  const rows = (selected: boolean) => [
    { role: 'AXRow', title: 'northwind-alerts', frame: [0, 10, 200, 20] as [number, number, number, number] },
    { role: 'AXRow', title: 'acmehub_daily_stats', selected, frame: [0, 40, 200, 20] as [number, number, number, number] },
  ];
  it('a title whose only change is its unread badge is no change; a new channel is', () => {
    const refs = new RefTable();
    const a = mapOf('Slack', rows(false), refs, 'northwind-alerts (Channel) - Northwind - 5 new items - Slack');
    const b = mapOf('Slack', rows(false), refs, 'northwind-alerts (Channel) - Northwind - 6 new items - Slack');
    expect(diffMaps(a, b).title).toBeUndefined();
    const c = mapOf('Slack', rows(false), refs, 'acmehub_daily_stats (Channel) - Northwind - 6 new items - Slack');
    expect(diffMaps(a, c).title).toBeTruthy();
  });
  it('a press whose row only selected itself, with the badge moving, is not verified', () => {
    const refs = new RefTable();
    const a = mapOf('Slack', rows(false), refs, 'northwind-alerts (Channel) - Northwind - 5 new items - Slack');
    const b = mapOf('Slack', rows(true), refs, 'northwind-alerts (Channel) - Northwind - 6 new items - Slack');
    const row = a.window!.elements.find((e) => e.label === 'acmehub_daily_stats')!.ref;
    for (const tool of ['press', 'click']) expect(verifyCall({ tool, args: { element: row } }, a, b, { ok: true })).toMatchObject({ verified: false });
    const opened = mapOf('Slack', rows(true), refs, 'acmehub_daily_stats (Channel) - Northwind - 5 new items - Slack');
    expect(verifyCall({ tool: 'press', args: { element: row } }, a, opened, { ok: true })).toMatchObject({ verified: true });
    expect(verifyCall({ tool: 'section.open', args: { section: row } }, a, b, { ok: true })).toMatchObject({ verified: false });
  });
});
