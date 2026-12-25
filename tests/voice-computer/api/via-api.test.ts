import { describe, expect, it } from 'vitest';
import { createApiPort, findArea, findElement, findField, findNth, recordedName } from './via-api.mjs';
import { found, needOf } from '../map/accuracy.mjs';

// A made-up chat window's map (computer-map.1): a sidebar of channels, a main pane, a search box and a dialog.
const MAP = {
  version: 'computer-map.1', today: '2026-12-23', displays: [], installed: [], digest: 'x',
  apps: [{ ref: 'A1', name: 'Chrome', front: true, windows: [{ ref: 'W1', title: 'Slack – acme-example' }, { ref: 'W2', title: 'Inbox – Example Co' }] }],
  focus: { app: 'A1', window: 'W1' },
  window: {
    title: 'Slack – acme-example',
    structure: [
      { ref: 'S1', kind: 'pane', label: 'Channels', name: 'sidebar', parent: 'W1', frame: [0, 80, 260, 800] },
      { ref: 'S2', kind: 'pane', label: '', name: 'main', parent: 'W1', frame: [260, 80, 1100, 800] },
      { ref: 'S3', kind: 'tab', label: 'Northwind board', parent: 'W1', frame: [0, 0, 200, 30] },
      { ref: 'S4', kind: 'dialog', label: 'Discard draft?', parent: 'W1', frame: [500, 300, 300, 200] },
    ],
    elements: [
      { ref: 'E1', role: 'link', label: '#acmehub_daily_stats', in: 'S1', actions: ['press'] },
      { ref: 'E2', role: 'statictext', label: 'acmehub_daily_stats', in: 'S2', actions: [] },
      { ref: 'E3', role: 'searchfield', label: 'Search acme-example', in: 'W1', actions: [], settable: ['value'] },
      { ref: 'E4', role: 'checkbox', label: 'Mute', in: 'S2', actions: ['press'], value: '1' },
      { ref: 'E5', role: 'button', label: 'Cancel', in: 'S4', actions: ['press'] },
      { ref: 'E6', role: 'button', label: 'Cancel', in: 'S2', actions: ['press'] },
      { ref: 'E7', role: 'cell', label: 'B6', in: 'S2', actions: [], settable: ['value'] },
    ],
  },
};

function harness({ ask = null as null | ((c: { tool: string }) => string | null), front = 'Slack – acme-example' } = {}) {
  const sent: Array<{ tool: string; args?: Record<string, unknown>; confirmed: boolean }> = [];
  const port = createApiPort({
    call: async (call: { tool: string; args?: Record<string, unknown> }, { confirmed }: { confirmed: boolean }) => {
      sent.push({ ...call, confirmed });
      const q = !confirmed && ask ? ask(call) : null;
      return q ? { ask: q, ok: false, verified: false, line: '' } : { ok: true, verified: true, line: `${call.tool} done.` };
    },
    map: async () => MAP,
    windowFor: (app: string) => ({ Slack: 'Slack – acme-example', Gmail: 'Inbox – Example Co' } as Record<string, string>)[app] ?? null,
    frontTitle: () => front,
  });
  return { port, sent };
}

describe('the eval port to computer-api.1', () => {
  it('finds a sidebar row over the same words in the main pane, and real controls before text', async () => {
    expect(findElement(MAP, 'acmehub daily stats')?.ref).toBe('E1');
    expect(findElement(MAP, 'Cancel', { within: new Set(['S4']) })?.ref).toBe('E5');
    // A row that holds the words before text that reads them exactly (a mail's sender inside its row).
    const inbox = { ...MAP, window: { ...MAP.window, elements: [{ ref: 'R1', role: 'statictext', label: 'Kenzie Example', in: 'S2', actions: [] }, { ref: 'R2', role: 'row', label: 'Kenzie Example, Lunch on Friday?', in: 'S2', actions: ['press'] }] } };
    expect(findElement(inbox, 'kenzie example')?.ref).toBe('R2');
    const sent: string[] = [];
    const r = await createApiPort({ call: async (c: { tool: string }) => { sent.push(c.tool); return { ok: true, verified: true, line: '' }; }, map: async () => inbox, windowFor: () => null, frontTitle: () => '' }).step({ macro: 'click', params: { label: 'Kenzie Example' } });
    expect(r?.params).toMatchObject({ label: 'Kenzie Example', row: 'Kenzie Example, Lunch on Friday?', item: 'Lunch on Friday?' });
    expect(findArea(MAP, 'channels')?.ref).toBe('S1');
    expect(findArea(MAP, '')?.ref).toBe('S2');
  });

  it('a sheet cell is a field ("cell B6"), and map accuracy asks the map for what a case names', () => {
    expect(findField(MAP, 'cell B6')?.ref).toBe('E7');
    expect(found(MAP, needOf({ macro: 'type_text', params: { field: 'cell B6', text: '42' } }))).toBe(true);
    expect(found(MAP, needOf({ macro: 'open_conversation', params: { name: 'launch-q1' } }))).toBe(false);
    expect(needOf({ macro: 'window_state', params: {} })).toBeNull();
  });

  it('opens a channel by its sidebar row', async () => {
    const { port, sent } = harness();
    const r = await port.step({ macro: 'open_place', params: { app: 'Slack', name: 'acmehub_daily_stats', kind: 'channel' } });
    expect(sent.map((c) => [c.tool, c.args])).toEqual([['section.open', { section: 'E1' }]]);
    expect(r).toMatchObject({ ok: true, asks: false, calls: ['section.open'] });
  });

  it("brings the pick's app to the front first when another window is", async () => {
    const { port, sent } = harness({ front: 'Inbox – Example Co' });
    await port.step({ macro: 'search', params: { app: 'Slack', text: 'budget' } });
    expect(sent.map((c) => c.tool)).toEqual(['window.focus', 'replace', 'key']);
    expect(sent[0].args).toEqual({ window: 'W1' });
    expect(sent[1].args).toEqual({ element: 'E3', text: 'budget' });
  });

  it('scrolls the area named, and says when a switch is already as asked', async () => {
    const { port, sent } = harness();
    await port.step({ macro: 'scroll', params: { area: 'channels', dir: 'down' } });
    expect(sent[0]).toMatchObject({ tool: 'scroll', args: { area: 'S1', direction: 'down', amount: 'page' } });
    const r = await port.step({ macro: 'toggle', params: { label: 'Mute', on: true } });
    expect(r).toMatchObject({ ok: true, line: 'Mute is already on.', calls: [] });
  });

  it("keeps a guarded call's question and runs it, confirmed, on the next yes", async () => {
    const { port, sent } = harness({ ask: (c) => (c.tool === 'dialog.dismiss' ? 'Discard the draft?' : null) });
    const first = await port.step({ macro: 'dialog', params: { button: 'cancel' } });
    expect(first).toMatchObject({ asks: true, line: 'Discard the draft?' });
    expect(sent[0].args).toEqual({ dialog: 'S4', button: 'E5' });
    const yes = await port.step({ macro: 'yes', params: {} });
    expect(yes).toMatchObject({ ok: true, calls: ['dialog.dismiss'] });
    expect(sent[1]).toMatchObject({ tool: 'dialog.dismiss', confirmed: true });
    // Nothing waits any more: a second yes is the current path's.
    expect(await port.step({ macro: 'yes', params: {} })).toBeNull();
  });

  it('leaves picks it has no tools for to the current path (null)', async () => {
    const { port } = harness();
    expect(port.ported('widget_show')).toBe(false);
    expect(await port.step({ macro: 'widget_show', params: {} })).toBeNull();
    expect(await port.step({ macro: 'tab', params: { op: 'new' } })).toBeNull();
  });
});

describe('the port as the current path resolves a pick', () => {
  const page = (elements: Array<Record<string, unknown>>) => ({ ...MAP, window: { ...MAP.window, elements } });
  it('the nth result of a search page, past its tabs; slides by their number; from the end', () => {
    const results = page([
      { ref: 'E1', role: 'link', label: 'All', in: 'S2', actions: ['press'] },
      { ref: 'E2', role: 'statictext', label: 'https://weather.example.com', in: 'S2', actions: [] },
      { ref: 'E3', role: 'link', label: 'Lisbon weather – Weather Example', in: 'S2', actions: ['press'] },
      { ref: 'E4', role: 'statictext', label: 'https://acme.example.com', in: 'S2', actions: [] },
      { ref: 'E5', role: 'link', label: 'Acme Docs – Getting started', in: 'S2', actions: ['press'] },
    ]);
    expect(findNth(results, 2, 'result')?.label).toBe('Acme Docs – Getting started');
    expect(findNth(results, -1, 'result')?.label).toBe('Acme Docs – Getting started');
    const slides = page([1, 2, 3].map((n) => ({ ref: `E${n}`, role: 'group', label: `Slide ${n}: Metrics`, in: 'S2', actions: ['press'] })));
    expect(findNth(slides, 3, 'slide')?.ref).toBe('E3');
    expect(findNth(slides, 4, 'slide')).toBeNull();
  });
  it('a cell said by its reference goes by the Name box, replaced, then the text and Return', async () => {
    const sent: Array<{ tool: string; args?: Record<string, unknown> }> = [];
    const sheet = page([{ ref: 'E1', role: 'textfield', label: 'Name box', value: 'A1', in: 'S2', actions: [], settable: ['value'] }]);
    const port = createApiPort({ call: async (c: { tool: string; args?: Record<string, unknown> }) => { sent.push(c); return { ok: true, verified: true, line: '' }; }, map: async () => sheet, windowFor: () => null, frontTitle: () => '' });
    await port.step({ macro: 'type_text', params: { field: 'B4', text: '42' } });
    expect(sent).toEqual([{ tool: 'replace', args: { element: 'E1', text: 'B4' } }, { tool: 'key', args: { keys: 'return' } }, { tool: 'type', args: { text: '42' } }, { tool: 'key', args: { keys: 'return' } }]);
  });
  it('records the name the words resolved to ("eng oncall" is #eng-oncall)', async () => {
    const chat = page([{ ref: 'E1', role: 'link', label: '#eng-oncall', in: 'S1', actions: ['press'] }]);
    const port = createApiPort({ call: async () => ({ ok: true, verified: true, line: '' }), map: async () => chat, windowFor: () => null, frontTitle: () => '' });
    expect((await port.step({ macro: 'click', params: { label: 'eng oncall' } }))?.params).toEqual({ label: '#eng-oncall' });
  });
});

describe('a yes the port did not ask for', () => {
  it("goes to the current path (its confirm macro asked it)", async () => {
    const { port } = harness();
    expect(port.ported('yes')).toBe(false);
    expect(await port.step({ macro: 'yes', params: {} })).toBeNull();
  });
});

describe("a search on a page", () => {
  it("goes in the page's search box, not the browser's address bar", async () => {
    const sent: Array<{ tool: string; args?: Record<string, unknown> }> = [];
    const page = { ...MAP, window: { ...MAP.window, elements: [
      { ref: 'E1', role: 'textfield', label: 'Address and search bar', in: 'W1', actions: [], settable: ['value'] },
      { ref: 'E2', role: 'combobox', label: 'Search', in: 'S2', actions: [], settable: ['value'] },
    ] } };
    const port = createApiPort({ call: async (c: { tool: string; args?: Record<string, unknown> }) => { sent.push(c); return { ok: true, verified: true, line: '' }; }, map: async () => page, windowFor: () => null, frontTitle: () => '' });
    await port.step({ macro: 'search', params: { text: 'weather in lisbon' } });
    expect(sent[0]).toEqual({ tool: 'replace', args: { element: 'E2', text: 'weather in lisbon' } });
  });

  it('a search scoped to the direct messages opens them first (section.open), then searches on the map they show', async () => {
    const sent: Array<{ tool: string; args?: Record<string, unknown> }> = [];
    let open = false;
    const before = { ...MAP, window: { ...MAP.window, elements: [...MAP.window.elements, { ref: 'E8', role: 'row', label: 'Direct messages', in: 'S1', actions: ['press'] }] } };
    const after = { ...MAP, window: { ...MAP.window, elements: [{ ref: 'E9', role: 'heading', label: 'Direct messages', in: 'S2', actions: [] }, { ref: 'E10', role: 'searchfield', label: 'Search direct messages', in: 'S2', actions: [] }] } };
    const deps = (verified: boolean, map = () => (open ? after : before)) => ({ call: async (c: { tool: string; args?: Record<string, unknown> }) => { sent.push(c); if (c.tool === 'section.open') open = true; return { ok: true, verified, line: '' }; }, map: async () => map(), windowFor: () => null, frontTitle: () => '' });
    await createApiPort(deps(true)).step({ macro: 'search', params: { text: 'M', scope: 'direct_messages' } });
    expect(sent.map((c) => c.tool)).toEqual(['section.open', 'replace', 'key']);
    expect(sent[0].args).toEqual({ section: 'E8' });
    expect(sent[1].args).toEqual({ element: 'E10', text: 'M' });
    // Not seen open: nothing searched.
    sent.length = 0; open = false;
    const r = await createApiPort(deps(false)).step({ macro: 'search', params: { text: 'M', scope: 'direct_messages' } });
    expect(sent.map((c) => c.tool)).toEqual(['section.open']);
    expect(r).toMatchObject({ ok: false, line: expect.stringContaining("I can't see the direct messages open, so I didn't search.") });
    // None on screen: said; no scope: the app's own search, as before.
    sent.length = 0;
    expect(await createApiPort(deps(true, () => MAP)).step({ macro: 'search', params: { text: 'M', scope: 'direct_messages' } })).toMatchObject({ ok: false, line: "I don't see the direct messages in this app, so I didn't search." });
    expect(sent).toEqual([]);
  });

  it('a divider goes a way by an amount; a drag between two elements goes to the second', async () => {
    const sent: Array<{ tool: string; args?: Record<string, unknown> }> = [];
    const map = { ...MAP, window: { ...MAP.window, elements: [...MAP.window.elements, { ref: 'E11', role: 'divider', label: '', in: 'W1', frame: [258, 80, 4, 800], actions: [] }] } };
    const port = createApiPort({ call: async (c: { tool: string; args?: Record<string, unknown> }) => { sent.push(c); return { ok: true, verified: true, line: '' }; }, map: async () => map, windowFor: () => null, frontTitle: () => '' });
    await port.step({ macro: 'drag', params: { what: 'sidebar divider', to: 'right', amount: 'lot' } });
    expect(sent.at(-1)).toEqual({ tool: 'drag', args: { element: 'E11', direction: 'right', amount: 'lot' } });
    await port.step({ macro: 'drag', params: { what: 'Mute', to: 'acmehub daily stats' } });
    expect(sent.at(-1)).toEqual({ tool: 'drag', args: { element: 'E4', to: 'E1' } });
    expect(await createApiPort({ call: async () => ({ ok: true, verified: true, line: '' }), map: async () => MAP, windowFor: () => null, frontTitle: () => '' }).step({ macro: 'drag', params: { what: 'sidebar divider', to: 'left', amount: 'bit' } })).toMatchObject({ ok: false, line: "I don't see the sidebar divider on screen." });
  });

  it("records the screen's name when the words are written another way or absent, the words when the name holds them", () => {
    expect(recordedName('launch q1', '#launch-q1')).toBe('#launch-q1');
    expect(recordedName('the pricing one', 'Pricing – Acme Example')).toBe('Pricing – Acme Example');
    expect(recordedName('body', 'Message Body')).toBe('body');
    expect(recordedName('Metrics', 'Slide 3: Metrics')).toBe('Metrics');
    expect(recordedName('C', 'Column C')).toBe('C');
  });

  it("goes to the app the pick's place names (not a browser), types into a document, and picks a field's suggestion", async () => {
    const sent: Array<{ tool: string; args?: Record<string, unknown> }> = [];
    const doc = { ...MAP, window: { ...MAP.window, elements: [...MAP.window.elements, { ref: 'E12', role: 'textarea', label: 'Document content', value: 'Q3 plan', in: 'S2', actions: [] }, { ref: 'E13', role: 'menuitem', label: 'Minura Testperson <minura@example.com>', in: 'S2', actions: ['press'] }] } };
    const port = createApiPort({ call: async (c: { tool: string; args?: Record<string, unknown> }) => { sent.push(c); return { ok: true, verified: true, line: '' }; }, map: async () => doc, windowFor: (app: string) => ({ Gmail: 'Inbox – Example Co', Chrome: 'Inbox – Example Co' } as Record<string, string>)[app] ?? null, frontTitle: () => 'Slack – acme-example' });
    await port.step({ macro: 'click', params: { label: 'Mute' }, place: { app: 'Gmail' } });
    expect(sent[0]).toEqual({ tool: 'window.focus', args: { window: 'W2' } });
    sent.length = 0;
    await port.step({ macro: 'click', params: { label: 'Mute' }, place: { app: 'Chrome' } });
    expect(sent.map((c) => c.tool)).toEqual(['click']);
    sent.length = 0;
    await port.step({ macro: 'type_text', params: { field: 'Document content', text: 'we will hire' } });
    expect(sent[0]).toEqual({ tool: 'type', args: { element: 'E12', text: 'we will hire' } });
    sent.length = 0;
    await port.step({ macro: 'pick_option', params: { menu: 'To', option: 'Minura Testperson' } });
    expect(sent[0]).toEqual({ tool: 'click', args: { element: 'E13' } });
    // A page row that starts with the name is no suggestion: nothing pressed.
    const rows = { ...MAP, window: { ...MAP.window, elements: [...MAP.window.elements, { ref: 'E14', role: 'row', label: 'Minura Testperson, Launch checklist', in: 'S2', actions: ['press'] }] } };
    sent.length = 0;
    const none = await createApiPort({ call: async (c: { tool: string; args?: Record<string, unknown> }) => { sent.push(c); return { ok: true, verified: true, line: '' }; }, map: async () => rows, windowFor: () => null, frontTitle: () => '' }).step({ macro: 'pick_option', params: { menu: 'To', option: 'Minura Testperson' } });
    expect(sent).toEqual([]);
    expect(none).toMatchObject({ ok: false, line: "There's no To menu here." });
  });

  it('a tab by its exact name before one whose name holds the words', async () => {
    const sent: Array<{ tool: string; args?: Record<string, unknown> }> = [];
    const tabs = { ...MAP, window: { ...MAP.window, structure: [...MAP.window.structure, { ref: 'T1', kind: 'tab', label: 'Q3 plan – Google Docs', parent: 'W1', frame: [0, 0, 200, 30] }, { ref: 'T2', kind: 'tab', label: 'Google', parent: 'W1', frame: [200, 0, 200, 30] }] } };
    await createApiPort({ call: async (c: { tool: string; args?: Record<string, unknown> }) => { sent.push(c); return { ok: true, verified: true, line: '' }; }, map: async () => tabs, windowFor: () => null, frontTitle: () => '' }).step({ macro: 'tab', params: { op: 'title', title: 'Google' } });
    expect(sent).toEqual([{ tool: 'tab.select', args: { tab: 'T2' } }]);
  });
});
