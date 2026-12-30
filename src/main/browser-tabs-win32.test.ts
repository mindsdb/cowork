import { describe, expect, it, vi } from 'vitest';
import { ComputerError } from '../shared/computer-contract';
import { createHelperBrowserTabs, WINDOWS_TABS_TIMEOUT_MS } from './browser-tabs-win32';
import { win32Platform } from './computer-platform-win32';

const TABS = [
  { window: 1, tab: 1, title: 'News', url: '', active: false },
  { window: 1, tab: 2, title: 'Inbox', url: '', active: true },
  { window: 0, tab: 1, title: 'not a tab', url: '', active: false },
];

describe("a Windows browser's tabs, from its tab strip through the helper", () => {
  it('lists and switches through the helper, for browsers only', async () => {
    const request = vi.fn(async (_method: string, params: Record<string, unknown>) => (params.op === 'list' ? { tabs: TABS } : { ok: true }));
    const tabs = createHelperBrowserTabs({ helper: () => request });
    expect(tabs.handles('Microsoft Edge')).toBe(true);
    expect(tabs.handles('chrome')).toBe(false);
    expect(tabs.handles('Notepad')).toBe(false);
    expect(tabs.allowed('Microsoft Edge')).toBe(false);
    expect(await tabs.list('microsoft edge')).toEqual({ tabs: TABS.slice(0, 2) });
    expect(request).toHaveBeenCalledWith('tabs', { app: 'Microsoft Edge', op: 'list' }, WINDOWS_TABS_TIMEOUT_MS);
    expect(tabs.allowed('Microsoft Edge')).toBe(true);
    expect(await tabs.switchTo('Google Chrome', 1, 2)).toEqual({ ok: true });
    expect(request).toHaveBeenLastCalledWith('tabs', { app: 'Google Chrome', op: 'switch', window: 1, tab: 2 }, WINDOWS_TABS_TIMEOUT_MS);
    expect(await tabs.switchTo('Google Chrome', 0, 2)).toEqual({ error: "That tab isn't open anymore." });
    expect(await tabs.list('Slack')).toEqual({ error: "I can't list Slack's tabs." });
  });

  it("says what went wrong in words: no helper, a browser that isn't open, a tab that's gone", async () => {
    expect(await createHelperBrowserTabs({ helper: () => null }).list('Firefox')).toEqual({ error: 'Computer control is off.' });
    const notOpen = createHelperBrowserTabs({ helper: () => async () => { throw new ComputerError('internal', 'Firefox is not running.'); } });
    expect(await notOpen.list('Firefox')).toEqual({ error: "Firefox isn't open." });
    const gone = createHelperBrowserTabs({ helper: () => async () => { throw new ComputerError('internal', 'No such tab.'); } });
    expect(await gone.switchTo('Firefox', 1, 9)).toEqual({ error: "That tab isn't open anymore." });
    const broken = createHelperBrowserTabs({ helper: () => async () => { throw new Error('boom'); } });
    expect(await broken.list('Firefox')).toEqual({ error: "I couldn't read Firefox's tabs." });
  });

  it("is a PC's browser tabs", async () => {
    const request = vi.fn(async () => ({ tabs: [] }));
    const tabs = win32Platform({ helper: () => request }).browserTabs();
    expect(tabs?.handles('Brave Browser')).toBe(true);
    expect(await tabs?.list('Brave Browser')).toEqual({ tabs: [] });
  });
});
