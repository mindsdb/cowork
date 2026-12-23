import { describe, expect, it } from 'vitest';
import { checkCall, diffMaps, guardQuestion, refsFor, toolDefinitions, TOOLS, verifyCall } from './computer-api';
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
    expect(TOOLS.every((t) => ['go_to', 'do', 'system', 'end'].includes(t.group))).toBe(true);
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
    expect(guardQuestion({ tool: 'key', args: { keys: 'return' } }, chat)).toBe('Send "see you at 3" in Slack? Say yes to go ahead.');
    const term = mapOf('Terminal', [{ role: 'AXTextArea', label: 'shell', value: 'rm -rf build', focused: true, frame: [1, 1, 500, 400] }]);
    expect(guardQuestion({ tool: 'key', args: { keys: 'return' } }, term)).toBe('Run "rm -rf build" in Terminal? Say yes to go ahead.');
    const web = mapOf('Google Chrome', [{ role: 'AXTextField', label: 'Address', value: 'example.org', focused: true, frame: [1, 1, 500, 30] }]);
    expect(guardQuestion({ tool: 'key', args: { keys: 'return' } }, web)).toBe(null);
    expect(guardQuestion({ tool: 'key', args: { keys: 'cmd+k' } }, term)).toBe(null);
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
