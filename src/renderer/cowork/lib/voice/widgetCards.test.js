import { describe, expect, it, vi } from 'vitest';
import { floatWorkWidget, generatingTitle, makesWidget, progressLines, updatingTitle, widgetCardFor, widgetTaskCandidates, widgetsForOperator } from './widgetCards';

const widget = (path, title) => ({ path, title, display: 'widget', ext: '.html' });

describe('widgetCardFor', () => {
  it('takes the task latest widget artifact as a floating card', () => {
    const task = { id: 't1', project_id: 'p1', messages: [
      { artifact: widget('/w/old.html', 'Old') },
      { steps: [{ id: 's1', badge: 'Artifact', data: widget('/w/summary.html', 'Launch summary') }] },
    ] };
    expect(widgetCardFor(task, { request: 'summarize the launch email' })).toEqual({
      card_id: 't1:/w/summary.html', goal_id: 't1', project: 'p1', kind: 'summary', title: 'Launch summary', artifact: { path: '/w/summary.html' }, version: '1:',
    });
  });
  it('a later turn that rewrites the widget is a new version, even at the same path', () => {
    const one = { id: 't', messages: [{ artifact: { ...widget('/w/plot.html', 'Plot'), mtime: 10 } }, { content: 'ok' }] };
    const two = { id: 't', messages: [...one.messages, { content: 'redo it' }, { artifact: { ...widget('/w/plot.html', 'Plot'), mtime: 20 } }] };
    expect(widgetCardFor(one).version).toBe('0:10');
    expect(widgetCardFor(two).version).toBe('3:20');
    // A turn that made no new widget keeps the version.
    expect(widgetCardFor({ ...two, messages: [...two.messages, { content: 'thanks' }] }).version).toBe('3:20');
  });
  it('a change\'s words as the widget\'s title while it updates; spoken math reads as math', () => {
    expect(updatingTitle('Can you redo the widget and make it y equals sine of x')).toBe('Y = SIN(X) // UPDATING');
    expect(updatingTitle('make the bars green')).toBe('MAKE THE BARS GREEN // UPDATING');
    expect(updatingTitle('')).toBe('WIDGET // UPDATING');
  });
  it('takes the kind from the widget name before the request', () => {
    const task = { id: 't', messages: [{ artifact: widget('/w/s.html', 'Summary') }] };
    expect(widgetCardFor(task, { request: 'a summary and a diagram' })?.kind).toBe('summary');
    expect(widgetCardFor({ id: 't', messages: [{ artifact: widget('/w/x.html', 'Launch') }] }, { request: 'draw a diagram' })?.kind).toBe('diagram');
  });
  it('takes an inline HTML app (what Anton makes for a summary) too, never an inline non-HTML piece', () => {
    const inline = { path: '/w/terminal-tab-summary/index.html', title: 'Terminal Tab Summary', display: 'inline', type: 'html-app', ext: '.html' };
    expect(widgetCardFor({ id: 't', projectId: 'p2', messages: [{ steps: [{ id: 'artifact-x', badge: 'Artifact', data: inline }] }] }, { request: 'build me a widget' }))
      .toMatchObject({ kind: 'summary', title: 'Terminal Tab Summary', project: 'p2', artifact: { path: '/w/terminal-tab-summary/index.html' } });
    expect(widgetCardFor({ id: 't', messages: [{ artifact: { path: '/w/chart.png', display: 'inline', ext: '.png' } }] })).toBeNull();
  });
  it('names a diagram, and gives nothing for a deliverable or no artifact', () => {
    expect(widgetCardFor({ id: 't', messages: [{ artifact: widget('/w/p.html', 'People diagram') }] })?.kind).toBe('diagram');
    expect(widgetCardFor({ id: 't', messages: [{ artifact: { path: '/w/report.html', title: 'Report', ext: '.html' } }] })).toBeNull();
    expect(widgetCardFor({ id: 't', messages: [] })).toBeNull();
    expect(widgetCardFor(null)).toBeNull();
  });
  it("floats the work's widget from the listed task, else from its session read fresh; nothing for none", async () => {
    const show = vi.fn();
    const session = { id: 't9', messages: [{ artifact: widget('/w/s.html', 'Summary') }] };
    const read = vi.fn(async () => session);
    expect(await floatWorkWidget({ taskId: 't9' }, { listed: { id: 't9' }, read, show })).toMatchObject({ card_id: 't9:/w/s.html' });
    expect(read).toHaveBeenCalledWith('t9');
    expect(show).toHaveBeenCalledWith(expect.objectContaining({ title: 'Summary' }));
    read.mockClear();
    await floatWorkWidget({ taskId: 't9' }, { listed: session, read, show });
    expect(read).not.toHaveBeenCalled();
    expect(await floatWorkWidget({ taskId: 't9' }, { listed: null, read: async () => { throw new Error('offline'); }, show })).toBeNull();
  });
});

// W4 (ENG-5836, the owner's 03:50 smoke test; made-up names).
describe('the generating widget window', () => {
  it('opens for a request that makes a widget (the server\'s produces first); never for a widget command', () => {
    expect(makesWidget("Create a widget about Acme's stock performance over the past two weeks")).toBe(true);
    expect(makesWidget('Can you make me a chart of weekly signups')).toBe(true);
    expect(makesWidget('summarize the inbox')).toBe(false);
    expect(makesWidget('close the widget')).toBe(false);
    expect(makesWidget('open the chart again')).toBe(false);
    expect(makesWidget('anything', { kind: 'widget', title: 'Acme' })).toBe(true);
    expect(makesWidget('make a chart', { kind: 'none' })).toBe(false);
  });
  it('gets a short futuristic title', () => {
    expect(generatingTitle("Create a widget about Acme's stock performance over the past two weeks")).toBe('ACME · 2-WEEK PERFORMANCE // COMPILING');
    expect(generatingTitle('make a chart of weekly signups this month')).toBe('WEEKLY · THIS MONTH SIGNUPS // COMPILING');
    expect(generatingTitle('x', { kind: 'widget', title: 'Acme revenue by region' })).toBe('ACME · REVENUE BY // COMPILING');
    expect(generatingTitle('make a widget').endsWith('// COMPILING')).toBe(true);
  });
  it('streams each step as one entry by its id: again only when its words or its state change', () => {
    const sent = new Map();
    expect(progressLines([{ id: 's1', icon: 'code', label: 'Reading prices', status: 'in_progress' }], sent)).toEqual([{ key: 's1', kind: 'code', icon: 'code', text: 'Reading prices', status: 'running' }]);
    expect(progressLines([{ id: 's1', icon: 'code', label: 'Reading prices', status: 'in_progress' }], sent)).toEqual([]);
    expect(progressLines([{ id: 's1', icon: 'code', label: 'Reading prices', status: 'completed' }, { label: 'Drawing', status: 'failed' }, { status: 'done' }], sent))
      .toEqual([{ key: 's1', kind: 'code', icon: 'code', text: 'Reading prices', status: 'done' }, { key: '#1', kind: 'other', icon: '', text: 'Drawing', status: 'failed' }]);
  });
  // The owner's retest: a streamed message made a new line per chunk.
  it('a message that streams in is the same entry, growing', () => {
    const sent = new Map();
    const note = (label, status = 'in_progress') => [{ id: 'note-1', icon: 'note', label, status }, { id: 'c1', icon: 'cube', label: 'Loading the inline-pages skill', status: 'in_progress' }];
    const first = progressLines(note("I'll"), sent);
    const grown = progressLines(note("I'll check whether Acme"), sent);
    expect(first.map((e) => e.key)).toEqual(['note-1', 'c1']);
    expect(grown).toEqual([{ key: 'note-1', kind: 'message', icon: 'note', text: "I'll check whether Acme", status: 'running' }]);
    expect(first[1].kind).toBe('skill');
  });
  it('finds the task a widget named again came from (03:50: "the widget about this performance")', () => {
    const tasks = [{ id: 'a', title: 'Weekly signups' }, { id: 'b', title: "Create a widget about Acme's stock performance over the past two weeks." }];
    expect(widgetTaskCandidates({ name: 'performance', callTaskId: 'c', workTaskIds: ['a'], tasks })).toEqual(['b', 'c', 'a']);
    expect(widgetTaskCandidates({ name: '', callTaskId: 'c', workTaskIds: ['a', 'b'], tasks })).toEqual(['c', 'b', 'a']);
  });
});

// The owner's 06:38 call: "switch tabs" went to widget_change with no widget open.
describe("the operator's view of the floating widgets", () => {
  it('titles only, [] when none is open, true when unread, false (and the switch off) when floating is off', () => {
    expect(widgetsForOperator({ floating: true, listed: [{ title: 'Garden plan', minimized: true, html: '<b>secret</b>' }] })).toEqual({ widgets: [{ title: 'Garden plan' }], floating_widgets: true });
    expect(widgetsForOperator({ floating: true, listed: [] })).toEqual({ widgets: [], floating_widgets: true });
    expect(widgetsForOperator({ floating: true, listed: null })).toEqual({ widgets: true, floating_widgets: true });
    expect(widgetsForOperator({ floating: false, listed: [{ title: 'Garden plan' }] })).toEqual({ widgets: false, floating_widgets: false });
    expect(widgetsForOperator({ floating: true, listed: [{ title: '' }, { title: 'x'.repeat(300) }] }).widgets).toEqual([{ title: 'x'.repeat(120) }]);
  });
});
