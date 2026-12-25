import { describe, expect, it } from 'vitest';
import { ACTION_KINDS, API_KIND, apiKind, kindSelfCheck } from './kinds.mjs';
import served from '../../../src/shared/__fixtures__/computer_api.json';
import { HELPER_KINDS } from '../../../src/main/voice-executor';
import { MAIN_KINDS } from '../../../src/main/voice-main-kinds';

describe("the live harness's action kinds", () => {
  it("knows every kind main's runtime runs", () => {
    expect([...HELPER_KINDS, ...MAIN_KINDS].filter((k) => !ACTION_KINDS.has(k))).toEqual([]);
  });
  it('logs every computer-api.1 tool as a kind the checks count (or as nothing, for reads and ends)', () => {
    const tools = Object.keys((served as { tools: Record<string, unknown> }).tools);
    expect(tools.filter((t) => !Object.hasOwn(API_KIND, t))).toEqual([]);
    for (const t of tools) { const k = apiKind(t); if (k !== null) expect(ACTION_KINDS.has(k)).toBe(true); }
    expect(apiKind('scroll')).toBe('pointer.scroll');
    expect(apiKind('key')).toBe('key.press');
  });
});

describe('the self-check on checks that read action kinds', () => {
  it('flags a step logged under a kind no check counts (passes 7 and 8: "scroll", "key")', () => {
    expect(kindSelfCheck({ checks: { pages_scrolled_max: 1 }, events: [{ kind: 'scroll' }], dispatched: 1 })).toEqual([
      'a step was logged as scroll, which no check counts',
      'pages_scrolled_max wants a pointer.scroll; none was logged (scroll)',
    ]);
    expect(kindSelfCheck({ checks: { confirm_pending: true }, events: [{ kind: 'key' }], dispatched: 1 })).toEqual(['a step was logged as key, which no check counts']);
  });
  it('flags a kind-reading check over a log that missed steps', () => {
    expect(kindSelfCheck({ checks: { confirm_pending: true }, events: [], dispatched: 2 })).toEqual(['confirm_pending read a log of 0 step(s), but 2 were sent']);
  });
  it('a check that wants something done needs one of its kind; a check that wants nothing done is fine with none', () => {
    expect(kindSelfCheck({ checks: { pressed: true }, events: [{ kind: 'key.type' }], dispatched: 1 })).toEqual(['pressed wants a element.press or element.toggle or pointer.click; none was logged (key.type)']);
    expect(kindSelfCheck({ checks: { pressed: true }, events: [{ kind: 'pointer.click' }], dispatched: 1 })).toEqual([]);
    expect(kindSelfCheck({ checks: { confirm_pending: true, unchanged: true }, events: [], dispatched: 0 })).toEqual([]);
    expect(kindSelfCheck({ checks: { pages_scrolled_max: 1 }, events: [{ kind: 'pointer.scroll' }], dispatched: 1 })).toEqual([]);
  });
});
