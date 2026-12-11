import { describe, it, expect } from 'vitest';

import { navItemsForHost, SIDECAR_FREE_SECTION_IDS } from './settingsNavigation';

/* The Factory group shows on desktop only, and only when the sidecar's
   Factory route answered (`factory`). */

const ids = (items) => items.map((i) => i.id);

describe('navItemsForHost — the Factory group', () => {
  it('never shows on web, even when the route answered', () => {
    for (const mobileShell of [false, true]) {
      const web = ids(navItemsForHost(true, true, true, { factory: true, mobileShell }));
      expect(web).not.toContain('factoryWork');
      expect(web).not.toContain('factoryKinds');
      expect(web).not.toContain('factoryProjects');
      expect(web).not.toContain('factoryHealth');
      expect(web).not.toContain('factoryNotifications');
      expect(web).not.toContain('factoryTerminal');
      expect(web).not.toContain('factoryRecords');
    }
  });

  it('stays hidden on desktop without `factory`', () => {
    for (const desktop of [navItemsForHost(false, true, true), navItemsForHost(false, true, true, { factory: false })]) {
      expect(desktop.some((item) => item.group === 'Factory')).toBe(false);
    }
  });

  it('puts the Factory group right after General, before Code, on desktop with `factory`', () => {
    const items = navItemsForHost(false, true, true, { factory: true });
    expect(ids(items)).toEqual([
      'agent', 'factoryWork', 'factoryKinds', 'factoryProjects', 'factoryNotifications', 'factoryTerminal', 'factoryRecords',
      'factoryHealth', 'factoryStandards', 'codingAgent', 'computers',
      'appearance', 'desktop', 'channels', 'updates', 'backend', 'usage', 'account',
    ]);
    const groups = [...new Set(items.map((item) => item.group))];
    expect(groups).toEqual(['General', 'Factory', 'Code', 'App', 'System']);
    const factory = items.filter((item) => item.group === 'Factory');
    expect(factory.map((item) => item.id)).toEqual([
      'factoryWork', 'factoryKinds', 'factoryProjects', 'factoryNotifications', 'factoryTerminal', 'factoryRecords', 'factoryHealth',
      'factoryStandards',
    ]);
    expect(factory.every((item) => typeof item.icon === 'string' && item.icon.length > 0)).toBe(true);
  });

  it('keeps the other groups in order when the Factory group is hidden', () => {
    const groups = [...new Set(navItemsForHost(false, true, true).map((item) => item.group))];
    expect(groups).toEqual(['General', 'Code', 'App', 'System']);
  });

  it('leaves out Terminal on a desktop without terminal tabs, and keeps the rest of the group', () => {
    const without = ids(navItemsForHost(false, true, true, { factory: true, terminal: false }));
    expect(without).not.toContain('factoryTerminal');
    expect(without).toContain('factoryNotifications');
    expect(without).toContain('factoryHealth');
    expect(ids(navItemsForHost(false, true, true, { factory: true, terminal: true }))).toContain('factoryTerminal');
  });

  it('keeps Terminal usable while the local server is down, as Coding agent and Backend are', () => {
    expect([...SIDECAR_FREE_SECTION_IDS].sort()).toEqual(['backend', 'codingAgent', 'factoryTerminal']);
  });

  it('gives Terminal its own icon', () => {
    const items = navItemsForHost(false, true, true, { factory: true });
    expect(items.find((item) => item.id === 'factoryTerminal').icon).toBe('terminal');
    expect(items.find((item) => item.id === 'codingAgent').icon).toBe('code');
  });

  it('follows General when Code mode is unavailable', () => {
    expect(ids(navItemsForHost(false, false, false, { factory: true })).slice(0, 8)).toEqual([
      'agent', 'factoryWork', 'factoryKinds', 'factoryProjects', 'factoryNotifications', 'factoryTerminal', 'factoryRecords',
      'factoryHealth',
    ]);
  });
});
