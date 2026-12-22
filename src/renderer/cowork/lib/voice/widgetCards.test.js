import { describe, expect, it, vi } from 'vitest';
import { floatWorkWidget, widgetCardFor } from './widgetCards';

const widget = (path, title) => ({ path, title, display: 'widget', ext: '.html' });

describe('widgetCardFor', () => {
  it('takes the task latest widget artifact as a floating card', () => {
    const task = { id: 't1', project_id: 'p1', messages: [
      { artifact: widget('/w/old.html', 'Old') },
      { steps: [{ id: 's1', badge: 'Artifact', data: widget('/w/summary.html', 'Launch summary') }] },
    ] };
    expect(widgetCardFor(task, { request: 'summarize the launch email' })).toEqual({
      card_id: 't1:/w/summary.html', goal_id: 't1', project: 'p1', kind: 'summary', title: 'Launch summary', artifact: { path: '/w/summary.html' },
    });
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
