import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// The veil runs as a classic script before the bundle; run its source the same way.
const source = fs.readFileSync(path.join(__dirname, '../public/org-switch-veil.js'), 'utf-8');
const run = () => new Function(source)();
const veil = () => document.getElementById('org-switch-veil');

const record = (over: Record<string, unknown> = {}) => JSON.stringify({
  reason: 'switch',
  startedAt: Date.now(),
  to: { id: 'a', name: 'acme' },
  from: { id: 'p', name: 'Personal' },
  title: 'Switching to acme',
  status: "Loading acme's projects, tasks and connections…",
  ...over,
});

beforeEach(() => sessionStorage.clear());
afterEach(() => {
  veil()?.remove();
  sessionStorage.clear();
});

describe('public/org-switch-veil.js', () => {
  it('shows the carried switch: marks, title and status', () => {
    sessionStorage.setItem('anton.orgSwitch', record());
    run();
    expect(veil()?.textContent).toBe("P\u2192ASwitching to acmeLoading acme's projects, tasks and connections…");
  });

  it('writes names as text, never markup', () => {
    sessionStorage.setItem('anton.orgSwitch', record({ title: '<img src=x onerror=alert(1)>' }));
    run();
    expect(veil()?.querySelector('img')).toBeNull();
  });

  it.each([
    ['missing', null],
    ['garbled', '{not json'],
    ['a string', '"hi"'],
    ['stale', record({ startedAt: Date.now() - 60_000 })],
    ['without a title', record({ title: 5 })],
  ])('shows nothing and does not throw for a %s record', (_, raw) => {
    if (raw !== null) sessionStorage.setItem('anton.orgSwitch', raw);
    expect(run).not.toThrow();
    expect(veil()).toBeNull();
  });

  it('does not throw when storage does', () => {
    const real = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')!;
    Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, get: () => { throw new Error('denied'); } });
    try {
      expect(run).not.toThrow();
    } finally {
      Object.defineProperty(globalThis, 'sessionStorage', real);
    }
  });
});
