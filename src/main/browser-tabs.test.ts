import { describe, expect, it, vi } from 'vitest';
import { MAX_TITLE_CHARS, TABS_SCRIPT, TABS_TIMEOUT_MS, automationDenied, browserFlavor, isBrowserApp, createBrowserTabs, tabOf, tabsSummary, type RunFile } from './browser-tabs';

const TABS = [
  { window: 1, tab: 1, title: 'News', url: 'https://news.example.com', active: false },
  { window: 1, tab: 2, title: 'Inbox', url: 'https://mail.example.com', active: true },
  { window: 2, tab: 1, title: 'Docs', url: 'https://docs.example.com', active: true },
];
const answering = (stdout: unknown): RunFile => vi.fn(async () => ({ stdout: typeof stdout === 'string' ? stdout : JSON.stringify(stdout) }));
const failing = (err: Record<string, unknown>): RunFile => vi.fn(async () => { throw Object.assign(new Error(String(err.message || 'failed')), err); });

describe('isBrowserApp (ENG-5770 owner retest)', () => {
  it.each(['Google Chrome', 'Safari', 'Arc', 'Firefox', 'Microsoft Edge', 'msedge.exe', 'Zen Browser', 'Brave Browser'])('%s is a browser', (app) => expect(isBrowserApp(app)).toBe(true));
  it.each(['Terminal', 'Slack', 'Finder', '', 'Chrome Remote Desktop'])('%s is not', (app) => expect(isBrowserApp(app)).toBe(false));
});

describe('browserFlavor', () => {
  it.each([
    ['Google Chrome', 'chrome'], ['google chrome', 'chrome'], ['Microsoft Edge', 'chrome'], ['Brave Browser', 'chrome'],
    ['Google Chrome for Testing', 'chrome'], ['Safari', 'safari'], ['Safari.app', 'safari'], ['Arc', 'arc'],
  ])('%s speaks %s', (app, flavor) => expect(browserFlavor(app)).toBe(flavor));
  it.each(['Firefox', 'Slack', '', 'Chrome'])('%j has no tabs to list', (app) => expect(browserFlavor(app)).toBeNull());
});

describe('createBrowserTabs', () => {
  it('lists through osascript with the script and its arguments apart, and remembers the browser answered', async () => {
    const run = answering({ tabs: TABS });
    const tabs = createBrowserTabs({ run, appName: 'Cowork' });
    expect(tabs.allowed('Google Chrome')).toBe(false);
    expect(await tabs.list('Google Chrome')).toEqual({ tabs: TABS });
    expect(run).toHaveBeenCalledWith('/usr/bin/osascript', ['-l', 'JavaScript', '-e', TABS_SCRIPT, 'list', 'Google Chrome', 'chrome'], { timeout: TABS_TIMEOUT_MS });
    expect(tabs.allowed('google chrome')).toBe(true);
  });

  it('switches by window and tab, 1-based, and refuses anything else unasked', async () => {
    const run = answering({ ok: true });
    const tabs = createBrowserTabs({ run, appName: 'Cowork' });
    expect(await tabs.switchTo('Safari', 2, 3)).toEqual({ ok: true });
    expect((run as ReturnType<typeof vi.fn>).mock.calls[0][1].slice(4)).toEqual(['switch', 'Safari', 'safari', '2', '3']);
    expect(await tabs.switchTo('Safari', 0, 1)).toEqual({ error: "That tab isn't open anymore." });
    expect(await tabs.switchTo('Safari', 1.5, 1)).toEqual({ error: "That tab isn't open anymore." });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('never runs anything for an app it cannot script', async () => {
    const run = answering({});
    const tabs = createBrowserTabs({ run, appName: 'Cowork' });
    expect(await tabs.list('Firefox')).toEqual({ error: "I can't list Firefox's tabs." });
    expect(run).not.toHaveBeenCalled();
  });

  it('a browser that is not running is not started: it says so', async () => {
    const tabs = createBrowserTabs({ run: answering({ error: 'not_running' }), appName: 'Cowork' });
    expect(await tabs.list('Arc')).toEqual({ error: "Arc isn't open." });
    const missing = createBrowserTabs({ run: failing({ stderr: "execution error: Error: Can't get application \"Arc\". (-2700)" }), appName: 'Cowork' });
    expect(await missing.list('Arc')).toEqual({ error: "Arc isn't open." });
  });

  it('a denied Automation permission says how to turn it on, and forgets the browser was allowed', async () => {
    const run = vi.fn<RunFile>()
      .mockResolvedValueOnce({ stdout: JSON.stringify({ tabs: [] }) })
      .mockRejectedValueOnce(Object.assign(new Error('Command failed'), { stderr: 'execution error: Not authorized to send Apple events to Google Chrome. (-1743)' }));
    const tabs = createBrowserTabs({ run, appName: 'MindsHub Cowork' });
    await tabs.list('Google Chrome');
    expect(tabs.allowed('Google Chrome')).toBe(true);
    const answer = await tabs.list('Google Chrome');
    expect(answer).toEqual({ error: automationDenied('Google Chrome', 'MindsHub Cowork'), denied: true });
    expect(automationDenied('Google Chrome', 'MindsHub Cowork')).toMatch(/Privacy & Security, then Automation, turn on Google Chrome under MindsHub Cowork/);
    expect(tabs.allowed('Google Chrome')).toBe(false);
  });

  it('a prompt nobody answered in time reads as not allowed', async () => {
    const tabs = createBrowserTabs({ run: failing({ killed: true, signal: 'SIGTERM' }), appName: 'Cowork' });
    expect(await tabs.list('Safari')).toMatchObject({ denied: true });
  });

  it('any other failure, or a tab gone, in plain words', async () => {
    expect(await createBrowserTabs({ run: failing({ stderr: 'boom' }), appName: 'Cowork' }).list('Safari')).toEqual({ error: "I couldn't read Safari's tabs." });
    expect(await createBrowserTabs({ run: answering({ error: 'no_tab' }), appName: 'Cowork' }).switchTo('Safari', 1, 9)).toEqual({ error: "That tab isn't open anymore." });
    expect(await createBrowserTabs({ run: answering({ error: 'bad_op' }), appName: 'Cowork' }).list('Safari')).toEqual({ error: "I couldn't use Safari's tabs." });
    expect(await createBrowserTabs({ run: answering('not json'), appName: 'Cowork' }).list('Safari')).toEqual({ error: "I couldn't read Safari's tabs." });
  });
});

describe('tabOf and tabsSummary', () => {
  it('keeps a well-formed tab, clipped, and drops anything else', () => {
    expect(tabOf({ window: 1, tab: 2, title: `  ${'t'.repeat(500)} `, url: 'u', active: 1 })).toMatchObject({ window: 1, tab: 2, active: false });
    expect(tabOf({ window: 1, tab: 2, title: 'x'.repeat(500), url: '' })?.title).toHaveLength(MAX_TITLE_CHARS);
    for (const bad of [null, 'x', { window: 0, tab: 1 }, { window: 1, tab: 1.5 }, { window: '1', tab: 1 }]) expect(tabOf(bad)).toBeNull();
  });

  it("is the front window's titles, at most 15, and the one shown", () => {
    expect(tabsSummary(TABS)).toEqual({ titles: ['News', 'Inbox'], active: 'Inbox' });
    const many = Array.from({ length: 30 }, (_, i) => ({ window: 1, tab: i + 1, title: `T${i}`, url: '', active: false }));
    expect(tabsSummary(many).titles).toHaveLength(15);
    expect(tabsSummary(many).active).toBe('');
  });
});
