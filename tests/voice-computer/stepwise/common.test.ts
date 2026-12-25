import { describe, expect, it } from 'vitest';
import { titledFront } from './common.mjs';

describe("the live harness's front window", () => {
  const APP = 'Google Chrome for Testing';
  const known = (t: string) => ['Acme Docs – Getting started', 'Form Lab – Account settings'].includes(t);
  it("takes the first titled harness window under an untitled topmost one (pass 13: R3 after R2 read the front as '')", () => {
    const screen = { app: APP, window: '', windows: [{ app: APP, title: '' }, { app: APP, title: 'Acme Docs – Getting started' }, { app: APP, title: 'Form Lab – Account settings' }] };
    expect(titledFront(screen, APP, known)).toEqual({ screen: { ...screen, window: 'Acme Docs – Getting started' }, taken: true });
  });
  it('leaves a titled front, another app, and a front with no harness window under it', () => {
    const titled = { app: APP, window: 'Form Lab – Account settings', windows: [] };
    expect(titledFront(titled, APP, known)).toEqual({ screen: titled, taken: false });
    const other = { app: 'Ledger Lab', window: '', windows: [{ app: APP, title: 'Acme Docs – Getting started' }] };
    expect(titledFront(other, APP, known).taken).toBe(false);
    const none = { app: APP, window: '', windows: [{ app: APP, title: 'Acme Docs – Getting started', minimized: true }, { app: APP, title: 'Unknown page' }] };
    expect(titledFront(none, APP, known).taken).toBe(false);
  });
});
