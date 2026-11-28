/*
 * The browser contract's fixtures, src/main/__fixtures__/browser-contract,
 * are byte-for-byte copies of anton's tests/fixtures/browser_contract, its
 * README.md included. anton owns them: they pin the HTTP contract between
 * anton's `browser` tool and the two hosts that serve it, the browser router
 * on the web and this app's own in-app browser.
 *
 * This file reads every JSON file there. It checks each request example
 * against the guards in src/shared/browser-contract.ts and each response
 * example against the shapes in tests/browser-contract-shapes.ts, and
 * src/main/browser-bridge.contract.test.ts sends the requests through the
 * real bridge and checks the host's answers against the same shapes.
 *
 * To refresh them, copy the folder from anton again and run `npx vitest run
 * src/shared/browser-contract.test.ts src/main/browser-bridge.contract.test.ts`.
 * A failure means the contract changed: update the host, then bump
 * BROWSER_HOST_API if the shapes changed.
 */
import { readdirSync, readFileSync } from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import {
  BRIDGE_ERROR_STATUS,
  BRIDGE_URL_PATTERN,
  type BridgeErrorCode,
  bridgeUrl,
  CARD_FIELD_APART,
  CARD_FIELD_ARTICLE,
  CARD_FIELD_ATTRIBUTES,
  CARD_FIELD_EXACT_EXEMPT,
  CARD_FIELD_EXACT_JOIN,
  CARD_FIELD_EXACT_NAMES,
  CARD_FIELD_EXEMPT,
  CARD_FIELD_EXEMPT_NAME,
  CARD_FIELD_JOIN,
  CARD_FIELD_LENGTH_TYPES,
  CARD_FIELD_NAME,
  CARD_FIELD_PAYMENT,
  CARD_FIELD_SKIPPED_TYPES,
  CARD_FIELD_WORD_BREAKS,
  CARD_NUMBER_MIN_DIGITS,
  electronHostsInAppBrowser,
  ELEMENTS_PER_FRAME,
  FAINT_OPACITY,
  FRAME_MIN_READ_PX,
  FRAME_MIN_SCALE,
  FRAMES_PHASE_MS,
  FRAMES_READ,
  MAX_CONTROL_REASON,
  MAX_SAVED_TABS_PER_PROJECT,
  MIN_IN_APP_BROWSER_ELECTRON_MAJOR,
  parseControlRequest,
  parseNewTab,
  parseNoteSite,
  parseOpenSession,
  parseSaveTab,
  parseStageBounds,
  parseStepRequest,
  PAYMENT_FRAME_EXEMPT,
  PAYMENT_FRAME_HOSTS,
  READABLE_BLUR_PX,
  READABLE_SPREAD,
  SAMPLE_GRID,
  SESSION_ID_PATTERN,
  SETTLE_MAX_MS,
  SETTLE_QUIET_MS,
  SIGN_IN_FRAME_HOSTS,
  TEXT_PER_FRAME,
  type Parsed,
} from './browser-contract';
import {
  errorShape,
  type FixtureExample,
  type FixtureFile,
  problems,
  RESPONSE_SHAPES,
} from '../../tests/browser-contract-shapes';

const FIXTURES = path.resolve(__dirname, '../main/__fixtures__/browser-contract');

function fixtures(): Array<[string, string, FixtureExample]> {
  return readdirSync(FIXTURES)
    .filter((name) => name.endsWith('.json'))
    .flatMap((file) => {
      const parsed = JSON.parse(readFileSync(path.join(FIXTURES, file), 'utf-8')) as FixtureFile;
      return Object.entries(parsed.examples).map(([name, example]): [string, string, FixtureExample] => [file, name, example]);
    });
}

/* Which guard checks each request, keyed by the fixture's `where`. */
const REQUEST_GUARDS: Record<string, (body: unknown) => Parsed<unknown>> = {
  'POST /sessions': parseOpenSession,
  'POST /sessions/{id}/action': parseStepRequest,
  'POST /sessions/{id}/control': parseControlRequest,
  'POST /sessions/{id}/tabs': parseNewTab,
  'POST /sessions/{id}/sites': parseNoteSite,
  'POST /saved-tabs': parseSaveTab,
};

/* Codes only the browser router or the web pod answers. The in-app host never
   sends them: it scopes no turn keys, checks no entitlement or allowance,
   starts no pod, holds no commit step and caps no calls in flight. anton maps
   each to its own reason. */
const ROUTER_ONLY = [
  'unscoped', 'out_of_scope', 'not_entitled', 'daily_limit', 'entitlements_unavailable',
  'browser_starting', 'approval_required', 'too_many_requests', 'tab_limit',
];

describe('the browser contract fixtures', () => {
  const all = fixtures();

  it('are all here', () => {
    expect(readdirSync(FIXTURES).filter((name) => name.endsWith('.json')).sort()).toEqual([
      'action.json', 'browser_config.json', 'commit_steps.json', 'control.json', 'error.json',
      'page.json', 'saved_tabs.json', 'session_event.json', 'sessions.json', 'sites.json', 'tabs.json',
    ]);
  });

  it("caps a project's saved tabs at the contract's number", () => {
    const savedTabs = JSON.parse(readFileSync(path.join(FIXTURES, 'saved_tabs.json'), 'utf-8')) as FixtureFile;
    expect(savedTabs.limits?.saved_tabs_per_project).toBe(MAX_SAVED_TABS_PER_PROJECT);
  });

  it("settles a step at the contract's numbers", () => {
    const action = JSON.parse(readFileSync(path.join(FIXTURES, 'action.json'), 'utf-8')) as FixtureFile;
    expect(action.limits).toEqual({ settle_max_ms: SETTLE_MAX_MS, settle_quiet_ms: SETTLE_QUIET_MS });
  });

  it("reads a page's frames at the contract's numbers, never on its payment or sign-in hosts, and names a field for a card by the contract's one rule", () => {
    const page = JSON.parse(readFileSync(path.join(FIXTURES, 'page.json'), 'utf-8')) as FixtureFile;
    /* page.json writes a pattern's slashes bare, as the payment-host
       exemption's are and one of the card rule's exempt pattern is, and a
       RegExp's source escapes them, so each pattern compares as a RegExp
       source. */
    const PATTERNS = ['payment_frame_exempt', 'card_field_name', 'card_field_exempt', 'card_field_join', 'card_field_exempt_name', 'card_field_article', 'card_field_apart', 'card_field_payment', 'card_field_exact_exempt'];
    const limits = { ...page.limits, ...Object.fromEntries(PATTERNS.map((key) => [key, new RegExp(String(page.limits?.[key])).source])) };
    expect(limits).toEqual({
      frames_read: FRAMES_READ,
      elements_per_frame: ELEMENTS_PER_FRAME,
      text_per_frame: TEXT_PER_FRAME,
      frame_min_read_px: FRAME_MIN_READ_PX,
      frame_min_scale: FRAME_MIN_SCALE,
      faint_opacity: FAINT_OPACITY,
      readable_spread: READABLE_SPREAD,
      readable_blur_px: READABLE_BLUR_PX,
      sample_grid: SAMPLE_GRID,
      payment_frame_hosts: [...PAYMENT_FRAME_HOSTS],
      payment_frame_exempt: PAYMENT_FRAME_EXEMPT.source,
      sign_in_frame_hosts: [...SIGN_IN_FRAME_HOSTS],
      frames_phase_ms: FRAMES_PHASE_MS,
      card_field_name: CARD_FIELD_NAME.source,
      card_field_exempt: CARD_FIELD_EXEMPT.source,
      card_field_join: CARD_FIELD_JOIN.source,
      card_field_exempt_name: CARD_FIELD_EXEMPT_NAME.source,
      card_field_article: CARD_FIELD_ARTICLE.source,
      card_field_apart: CARD_FIELD_APART.source,
      card_field_payment: CARD_FIELD_PAYMENT.source,
      card_field_word_breaks: CARD_FIELD_WORD_BREAKS.map((wordBreak) => wordBreak.source),
      card_field_attributes: [...CARD_FIELD_ATTRIBUTES],
      card_field_skipped_types: [...CARD_FIELD_SKIPPED_TYPES],
      card_field_exact_names: [...CARD_FIELD_EXACT_NAMES],
      card_field_exact_exempt: CARD_FIELD_EXACT_EXEMPT.source,
    });
    // page.json reads the pattern ignoring case, and with nothing else.
    expect(CARD_FIELD_NAME.flags).toBe('i');
    // It reads the exempt pattern so too, and replaces every match of it.
    expect(CARD_FIELD_EXEMPT.flags).toBe('i');
    // It reads the join and article patterns so too, testing the text
    // before each exempt match afresh.
    expect(CARD_FIELD_JOIN.flags).toBe('i');
    expect(CARD_FIELD_ARTICLE.flags).toBe('i');
    // It reads the apart pattern so too, for every match in a value's texts.
    expect(CARD_FIELD_APART.flags).toBe('i');
    // It reads the exempt name pattern so too, sticky, from a form's start
    // and again where each match ends.
    expect(CARD_FIELD_EXEMPT_NAME.flags).toBe('iy');
    // It reads the payment pattern so too, testing value after value.
    expect(CARD_FIELD_PAYMENT.flags).toBe('i');
    // It reads the exact-name exemption so too, once over a field's other
    // values, joined with a bar between spaces, which none of its
    // separators crosses.
    expect(CARD_FIELD_EXACT_EXEMPT.flags).toBe('i');
    expect(page.description).toContain(`aria-labelledby, joined in that order with '${CARD_FIELD_EXACT_JOIN}' (a space, a bar and a space)`);
    // Both exempt checks read several labels' or elements' texts inside one value joined so too.
    expect(page.description).toContain(`card_field_exempt and card_field_exact_exempt both read labels and aria-labelledby with their elements' texts joined with '${CARD_FIELD_EXACT_JOIN}' too, while the payment word check reads them joined with a space`);
    // The exact-name step frees a field the browser holds, with the other fields of its form named pan, to maxlengths no card's number fits.
    const lengthTypes = `${CARD_FIELD_LENGTH_TYPES.slice(0, -1).join(', ')} or ${CARD_FIELD_LENGTH_TYPES.at(-1)}`;
    expect(page.description).toContain(`a card's number, which takes ${CARD_NUMBER_MIN_DIGITS} to 19 digits. A field's room is its maxLength, the browser's reading of its maxlength attribute, where it is an input whose type property is ${lengthTypes} (a missing type, or one the browser doesn't know, reads as text) and its maxLength is 1 or more.`);
    expect(page.description).toContain(`Below ${CARD_NUMBER_MIN_DIGITS}, the field is ordinary; at ${CARD_NUMBER_MIN_DIGITS} or more, the step reads the field's values as above.`);
    // It reads each word break case-sensitive, replacing every match.
    expect(CARD_FIELD_WORD_BREAKS.map((wordBreak) => wordBreak.flags)).toEqual(['g', 'g']);
    // It reads the payment-host exemption case-sensitive, and with nothing else.
    expect(PAYMENT_FRAME_EXEMPT.flags).toBe('');
  });

  it.each(all.filter(([, , e]) => e.kind === 'request'))('%s "%s": the request guard agrees', (_file, _name, example) => {
    const guard = REQUEST_GUARDS[example.where];
    expect(guard, `no guard for ${example.where}`).toBeDefined();
    expect(guard(example.body).ok).toBe(!example.refused);
  });

  it("reads into_frame on the fixture's one step the person approved into a frame, and on no other step", () => {
    const steps = all.filter(([file, , e]) => file === 'action.json' && e.kind === 'request' && !e.refused);
    const approved = steps.filter(([, , e]) => 'into_frame' in (e.body as Record<string, unknown>)).map(([, name]) => name);
    expect(approved).toHaveLength(1);
    for (const [, name, example] of steps) {
      expect(parseStepRequest(example.body), name).toMatchObject({ ok: true, value: { intoFrame: approved.includes(name) } });
    }
  });

  it('refuses the take-back as person_only, not as a bad request', () => {
    const refused = parseControlRequest({ holder: 'agent', reason: '' });
    expect(refused).toMatchObject({ ok: false, personOnly: true });
    expect(parseControlRequest({ holder: 'nobody' })).not.toHaveProperty('personOnly');
  });

  it('refuses a hand-over reason over 300 characters instead of cutting it', () => {
    expect(MAX_CONTROL_REASON).toBe(300);
    const longest = 'r'.repeat(MAX_CONTROL_REASON);
    expect(parseControlRequest({ holder: 'human', reason: longest })).toEqual({ ok: true, value: { holder: 'human', reason: longest } });
    expect(parseControlRequest({ holder: 'human', reason: `${longest}r` })).toEqual({ ok: false, message: 'reason must be a string of at most 300 characters' });
  });

  it.each(all.filter(([file, , e]) => e.kind === 'response' && file !== 'error.json'))(
    '%s "%s": the answer fits its shape',
    (_file, _name, example) => {
      const check = RESPONSE_SHAPES[example.where];
      expect(check, `no shape for ${example.where}`).toBeDefined();
      expect(problems(check, example.body)).toEqual([]);
    },
  );

  it("refuses a frame's element that carries a field's value or a checkbox's state, which a frame read never sends, and takes a select's options", () => {
    const page = (element: Record<string, unknown>) => ({
      url: 'https://a.test/', title: 'Shop', elements: [], frames: [{ url: 'https://a.test/prefs', read: true, box: null, elements: [element], text: '', truncated: false }],
    });
    expect(problems(RESPONSE_SHAPES['GET /sessions/{id}/page'], page({ role: 'combobox', name: 'Plan', options: ['Daily', 'Weekly'] }))).toEqual([]);
    expect(problems(RESPONSE_SHAPES['GET /sessions/{id}/page'], page({ role: 'combobox', name: 'Plan', value: 'Daily' }))).toEqual(['$.frames[0].elements[0].value is not in the contract']);
    expect(problems(RESPONSE_SHAPES['GET /sessions/{id}/page'], page({ role: 'checkbox', name: 'Remember me', checked: true }))).toEqual(['$.frames[0].elements[0].checked is not in the contract']);
  });

  it.each(all.filter(([file]) => file === 'error.json'))('error "%s" is {error, message}', (_file, name, example) => {
    expect(problems(errorShape, example.body)).toEqual([]);
    expect((example.body as { error: string }).error).toBe(name);
    if (ROUTER_ONLY.includes(name)) return;
    expect(BRIDGE_ERROR_STATUS[name as BridgeErrorCode], `${name} has no status here`).toBe(example.status);
  });

  it('names the router-only codes that the in-app host never sends', () => {
    const named = all.filter(([file]) => file === 'error.json').map(([, name]) => name);
    expect(named.filter((name) => !(name in BRIDGE_ERROR_STATUS)).sort()).toEqual([...ROUTER_ONLY].sort());
  });

  it("matches the in-app browser's address to anton's in-app form", () => {
    const constructors = all.filter(([, , e]) => e.kind === 'constructor');
    for (const [, name, example] of constructors) {
      const baseUrl = (example.body as { base_url: string }).base_url;
      const inApp = baseUrl.startsWith('http:') && !(name.includes('localhost') || name.includes('without its key'));
      if (inApp) expect(baseUrl, name).toMatch(BRIDGE_URL_PATTERN);
    }
    expect(bridgeUrl(51234)).toMatch(BRIDGE_URL_PATTERN);
    expect('http://localhost:51234').not.toMatch(BRIDGE_URL_PATTERN);
  });

  it("keeps the session event's id in the pattern the pane accepts", () => {
    const events = all.filter(([, , e]) => e.kind === 'event');
    expect(events).toHaveLength(1);
    expect((events[0][2].body as { session_id: string }).session_id).toMatch(SESSION_ID_PATTERN);
  });

  it('has a check for every example', () => {
    const unchecked = all.filter(([file, , e]) => {
      if (e.kind === 'request') return !(e.where in REQUEST_GUARDS);
      if (e.kind === 'response') return file !== 'error.json' && !(e.where in RESPONSE_SHAPES);
      // The commit list is the web pod's to enforce; the desktop holds no
      // step, so its examples are kept, not checked here. page.json's
      // card-field values go through the page world's own rule in
      // src/main/browser-page-script.test.ts.
      return !['turn_block', 'constructor', 'event', 'classification'].includes(e.kind);
    });
    expect(unchecked.map(([file, name]) => `${file}: ${name}`)).toEqual([]);
  });
});

describe('step requests', () => {
  it('reads a point over an element', () => {
    const parsed = parseStepRequest({ action: 'click', element: 3, x: 10, y: 20, coords: 'screenshot' });
    expect(parsed).toEqual({
      ok: true,
      value: { step: { action: 'click', target: { x: 10, y: 20 }, button: 'left', clicks: 1 }, coords: 'screenshot', includePage: false, intoFrame: false },
    });
  });

  it('reads into_frame, which anton sends true after the person approves a one-step card for a step that may land in a frame, and takes anything else as false', () => {
    expect(parseStepRequest({ action: 'click', x: 10, y: 20, into_frame: true })).toMatchObject({ ok: true, value: { intoFrame: true } });
    for (const into_frame of [undefined, false, 'true', 1, null]) {
      expect(parseStepRequest({ action: 'click', x: 10, y: 20, into_frame }), String(into_frame)).toMatchObject({ ok: true, value: { intoFrame: false } });
    }
  });

  it('reads a type with focused true as one into the field that has the focus, with no element, and types at the caret', () => {
    expect(parseStepRequest({ action: 'type', focused: true, text: 'ada@example.test', submit: false, include_page: true })).toEqual({
      ok: true,
      value: { step: { action: 'type', focused: true, text: 'ada@example.test', submit: false }, coords: 'page', includePage: true, intoFrame: false },
    });
    expect(parseStepRequest({ action: 'type', focused: true, text: 'x', submit: true })).toMatchObject({ ok: true, value: { step: { submit: true } } });
    expect(parseStepRequest({ action: 'type', focused: true, text: 'x' })).toMatchObject({ ok: true, value: { step: { submit: false } } });
  });

  it.each([
    [{ action: 'type', focused: true, element: 3, text: 'x' }, 'an element as well'],
    [{ action: 'type', focused: true, x: 10, y: 20, text: 'x' }, 'a point as well'],
    [{ action: 'type', focused: true, text: 'x', clear: true }, 'a clear, which it never does'],
    [{ action: 'type', focused: 'true', text: 'x' }, 'a string for true'],
    [{ action: 'type', focused: false, text: 'x' }, 'false, with no element'],
    [{ action: 'type', focused: true }, 'no text'],
    [{ action: 'press', focused: true, key: 'a' }, 'another action'],
  ] as Array<[Record<string, unknown>, string]>)('refuses a focused type %j (%s)', (body) => {
    expect(parseStepRequest(body).ok).toBe(false);
  });

  it.each([
    [{ action: 'click', element: '7' }, 'a string id'],
    [{ action: 'click', element: 0 }, 'id 0'],
    [{ action: 'click', element: 1.5 }, 'a fraction'],
    [{ action: 'type', element: 1 }, 'no text'],
    [{ action: 'navigate', url: 'file:///etc/passwd' }, 'a file URL'],
    [{ action: 'navigate', url: 'javascript:alert(1)' }, 'a javascript URL'],
    [{ action: 'navigate', url: 'data:text/html,hi' }, 'a data URL'],
    [{ action: 'navigate', url: 'chrome://settings' }, 'a chrome URL'],
    [{ action: 'click', element: 1, clicks: 4 }, 'four clicks'],
    [{ action: 'scroll', direction: 'sideways' }, 'a bad direction'],
    [{ action: 'eval', code: '1' }, 'an unknown action'],
    [{ action: 'click', element: 1, coords: 'window' }, 'unknown coords'],
    [{ action: 'drag', from: { element: 1 } }, 'a drag with no end'],
  ] as Array<[Record<string, unknown>, string]>)('refuses %j (%s)', (body) => {
    expect(parseStepRequest(body).ok).toBe(false);
  });

  it('allows the LAN and caps a wait', () => {
    expect(parseStepRequest({ action: 'navigate', url: 'http://192.168.1.10:8080/admin' }).ok).toBe(true);
    expect(parseStepRequest({ action: 'wait', ms: 600_000 })).toMatchObject({ ok: true, value: { step: { ms: 30_000 } } });
  });

  it('refuses a deeply nested action without serializing it', () => {
    let action: unknown = 1;
    for (let i = 0; i < 200_000; i += 1) action = [action];
    const parsed = parseStepRequest({ action });
    expect(parsed).toMatchObject({ ok: false });
    expect(parsed.ok ? '' : parsed.message).toContain('of type object');
  });
});

describe('stage bounds', () => {
  it('accepts a rectangle and refuses anything else', () => {
    expect(parseStageBounds({ x: 1, y: 2, width: 300, height: 400 })).toEqual({ x: 1, y: 2, width: 300, height: 400 });
    expect(parseStageBounds({ x: -1, y: 2, width: 300, height: 400 })).toBeNull();
    expect(parseStageBounds({ x: 1, y: 2, width: Number.NaN, height: 400 })).toBeNull();
    expect(parseStageBounds({ x: 1, y: 2, width: 300 })).toBeNull();
    expect(parseStageBounds(null)).toBeNull();
  });
});

describe('the Electron floor for the in-app browser', () => {
  it('never drops under Electron 44', () => {
    expect(MIN_IN_APP_BROWSER_ELECTRON_MAJOR).toBeGreaterThanOrEqual(44);
  });

  it('refuses an unsupported or unknown Electron and takes 44 and later', () => {
    for (const version of ['39.8.10', '43.9.9', '4.4.0', '', 'v45.0.0', undefined]) {
      expect(electronHostsInAppBrowser(version)).toBe(false);
    }
    for (const version of ['44.0.0', '45.0.1', '46.0.0-beta.1']) {
      expect(electronHostsInAppBrowser(version)).toBe(true);
    }
  });
});
