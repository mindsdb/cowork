// A browser's tabs on Windows (ENG-5822), for the same voice tasks as
// browser-tabs.ts on a Mac ("find the tab with my email"). Windows browsers
// have no AppleScript; their tab strip is a UI Automation tab list, which the
// helper reads (every tab, not the element table's 10) and selects: helper
// request `tabs`, {app, op: "list" | "switch", window, tab}. Titles only: the
// strip doesn't carry a tab's address. Nothing to allow: a browser that
// answered once is `allowed`, as on a Mac.

import { MAX_TABS, tabOf, type BrowserTab, type BrowserTabs, type SwitchAnswer, type TabsAnswer } from './browser-tabs';
import type { HelperRequest } from './computer-platform';

/** The Windows browsers with a tab strip the helper reads, as the helper names their apps. */
export const WINDOWS_TAB_BROWSERS: readonly string[] = [
  'Google Chrome', 'Google Chrome Beta', 'Google Chrome Dev', 'Google Chrome Canary', 'Chromium',
  'Microsoft Edge', 'Microsoft Edge Beta', 'Microsoft Edge Dev', 'Microsoft Edge Canary',
  'Brave Browser', 'Brave', 'Vivaldi', 'Opera', 'Firefox', 'Mozilla Firefox',
];

export const WINDOWS_TABS_TIMEOUT_MS = 5_000;

const browserName = (app: string) => {
  const name = String(app || '').trim().replace(/\.exe$/i, '').toLowerCase();
  return WINDOWS_TAB_BROWSERS.find((b) => b.toLowerCase() === name) ?? null;
};

export function createHelperBrowserTabs({ helper }: { helper: () => HelperRequest | null }): BrowserTabs {
  const allowed = new Set<string>();

  async function call(app: string, params: Record<string, unknown>): Promise<{ answer: Record<string, unknown> } | { error: string }> {
    const name = browserName(app);
    if (!name) return { error: `I can't list ${app || 'that app'}'s tabs.` };
    const request = helper();
    if (!request) return { error: 'Computer control is off.' };
    try {
      const answer = await request('tabs', { app: name, ...params }, WINDOWS_TABS_TIMEOUT_MS);
      allowed.add(name.toLowerCase());
      return { answer };
    } catch (error) {
      const message = String((error as Error)?.message || '');
      if (/not running|isn.t open|open_not_found/i.test(message)) return { error: `${name} isn't open.` };
      if (/no such tab|no such window|element_missing/i.test(message)) return { error: "That tab isn't open anymore." };
      return { error: `I couldn't read ${name}'s tabs.` };
    }
  }

  return {
    handles: (app) => browserName(app) !== null,
    async list(app: string): Promise<TabsAnswer> {
      const got = await call(app, { op: 'list' });
      if ('error' in got) return got;
      const listed = got.answer.tabs;
      const tabs = Array.isArray(listed) ? listed.map(tabOf).filter((t): t is BrowserTab => t !== null).slice(0, MAX_TABS) : [];
      return { tabs };
    },
    async switchTo(app: string, window: number, tab: number): Promise<SwitchAnswer> {
      if (!Number.isInteger(window) || !Number.isInteger(tab) || window < 1 || tab < 1) return { error: "That tab isn't open anymore." };
      const got = await call(app, { op: 'switch', window, tab });
      return 'error' in got ? got : { ok: true };
    },
    allowed: (app) => browserName(app) !== null && allowed.has(String(browserName(app)).toLowerCase()),
  };
}
