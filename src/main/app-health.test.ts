import { describe, expect, it, vi } from 'vitest';
import { LAG_MS, pageOf, watchContents, watchMainLag } from './app-health';

describe('why the app stopped answering', () => {
  it('logs a renderer that stops answering, answers again (with how long), or goes away', () => {
    const handlers: Record<string, (...a: unknown[]) => void> = {};
    const contents = { id: 4, getURL: () => 'http://localhost:5193/artifact-widget.html?card=abc', on: (e: string, fn: (...a: unknown[]) => void) => { handlers[e] = fn; } };
    const log = vi.fn();
    let t = 1000;
    watchContents(contents, log, () => t);
    handlers.unresponsive();
    t = 6000;
    handlers.responsive();
    handlers['render-process-gone']({}, { reason: 'oom', exitCode: 9 });
    expect(log.mock.calls.map((c) => c[0])).toEqual([
      { event: 'renderer_unresponsive', id: 4, page: 'artifact-widget.html' },
      { event: 'renderer_responsive', id: 4, page: 'artifact-widget.html', stalled_ms: 5000 },
      { event: 'renderer_gone', id: 4, page: 'artifact-widget.html', reason: 'oom', exit_code: 9 },
    ]);
  });

  it("names a window by its page's file, never its query", () => {
    expect(pageOf('file:///Applications/Cowork.app/dist/renderer/index.html?token=x')).toBe('index.html');
    expect(pageOf('not a url')).toBe('unknown');
  });

  it('logs the main thread held up a second or more, and nothing for a timer on time', () => {
    let t = 0;
    let tick = () => {};
    const log = vi.fn();
    watchMainLag({ now: () => t, every: (fn) => { tick = fn; return null; }, log });
    t = 250; tick();
    t = 600; tick();
    expect(log).not.toHaveBeenCalled();
    t = 600 + 250 + LAG_MS + 200; tick();
    expect(log).toHaveBeenCalledWith({ event: 'main_thread_stall', stalled_ms: LAG_MS + 200 });
  });
});
