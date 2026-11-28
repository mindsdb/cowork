// @vitest-environment happy-dom
import { readFileSync } from 'fs';
import path from 'path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CARD_FIELD_ATTRIBUTES, ELEMENTS_PER_FRAME, type FocusOn, FRAME_MIN_READ_PX, type PageFrame, TEXT_PER_FRAME } from '../shared/browser-contract';
import { type FixtureFile, pageShape, problems } from '../../tests/browser-contract-shapes';
import {
  CARD_FIELD_RULE,
  type FoundSecrets,
  FRAME_READ_RULES,
  frameAddress,
  type FrameReadRules,
  isPaymentAddress,
  type LookedFrames,
  NOTHING_LOOKED,
  PAYMENT_FRAME_RULE,
  type RawFrame,
  screenshotMasks,
  challengeKind,
  challengesFrom,
  type FocusFieldResult,
  type ChangeMark,
  type FocusedSecret,
  type FocusedTyping,
  focusOnOf,
  type FocusPlace,
  type FocusResult,
  type HitTestResult,
  type LocateResult,
  pageAnswer,
  pageWorld,
  pageWorldFunction,
  pageWorldSource,
  type PageWorldState,
  type PressedAt,
  type RawSnapshot,
  SECRET_SEARCH_DEPTH,
  secretLook,
  type SelectResult,
  type TypingFocus,
} from './browser-page-script';

/* happy-dom has no layout, so each test places the elements it needs. The box
   is an own property on the element object, not an attribute, so it is not a
   DOM change the observers below would see. */
function place(el: Element, x: number, y: number, width: number, height: number): void {
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ left: x, top: y, x, y, width, height, right: x + width, bottom: y + height }),
  });
}

function layout(): void {
  let y = 10;
  for (const el of Array.from(document.querySelectorAll('[data-box]'))) {
    const [w, h] = (el.getAttribute('data-box') || '100x20').split('x').map(Number);
    place(el, 10, y, w, h);
    y += h + 10;
  }
}

const freshWorld = (): PageWorldState => ({
  cardField: CARD_FIELD_RULE, ids: new Map(), byElement: new WeakMap(), next: 1, secret: new WeakSet(), observer: null, watched: new WeakSet(), change: null,
});

/* MutationObserver callbacks run after the change, as in a browser. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/* A world whose secret-field watch runs, stopped after each test. */
const watching: PageWorldState[] = [];
function watchedWorld(): PageWorldState {
  const world = freshWorld();
  pageWorld(document, world, { kind: 'watch' });
  watching.push(world);
  return world;
}

function snapshot(world: PageWorldState, maxText = 3000, maxElements = 300): RawSnapshot {
  return pageWorld(document, world, { kind: 'snapshot', maxText, maxElements, frames: FRAME_READ_RULES }) as RawSnapshot;
}

/* A srcdoc frame's document loads after it is attached. */
const framesLoad = () => new Promise((resolve) => setTimeout(resolve, 30));
const frameDoc = (id: string): Document => (document.getElementById(id) as HTMLIFrameElement).contentDocument!;

/* What a screenshot of this page must hide, the search `depth` documents deep. */
const secretBoxes = (depth = SECRET_SEARCH_DEPTH): FoundSecrets =>
  pageWorld(document, freshWorld(), { kind: 'secretBoxes', payment: PAYMENT_FRAME_RULE, depth }) as FoundSecrets;

/* The frames a read listed, by address. */
const framesByUrl = (page: RawSnapshot): Record<string, RawFrame> => Object.fromEntries(page.frames.map((f) => [f.url, f]));

/* happy-dom gives a text node no boxes, so each text node here takes its
   parent element's box, as Chromium gives a line of text its own: in this
   document, or in a frame's. A range over an element's contents is bounded
   by every placed box in it. `reads()` counts the text nodes' box reads. */
function textBoxesFromParents(doc: Document = document): (() => void) & { reads: () => number } {
  const original = doc.createRange;
  let reads = 0;
  const placedBox = (el: Element | null) => {
    const box = el?.getBoundingClientRect();
    return box && (box.width || box.height) ? box : null;
  };
  doc.createRange = () => {
    let node: Node | null = null;
    return {
      selectNodeContents: (target: Node) => { node = target; },
      getClientRects: () => {
        reads += 1;
        const box = placedBox(node?.parentElement ?? null);
        return box ? [box] : [];
      },
      getBoundingClientRect: () => {
        const boxes = [node as Element, ...Array.from((node as Element).querySelectorAll('*'))].map(placedBox).filter((box) => box !== null);
        const top = Math.min(...boxes.map((box) => box.top));
        const bottom = Math.max(...boxes.map((box) => box.bottom));
        return boxes.length ? { top, bottom, height: bottom - top } : { top: 0, bottom: 0, height: 0 };
      },
    } as unknown as Range;
  };
  return Object.assign(() => { doc.createRange = original; }, { reads: () => reads });
}

/* happy-dom has no hit test, so each test says what lies at each point. */
function hitTestBy(at: (x: number, y: number) => Element | null): () => void {
  const original = document.elementFromPoint;
  document.elementFromPoint = at;
  return () => { document.elementFromPoint = original; };
}

/* A hit test by the boxes a test places: the last frame owner in page order
   whose box holds the point, or the host of an open shadow root that holds
   one there, whose shadow root then answers its own hit test. */
function hitTestByBoxes(): () => void {
  const hitIn = (root: Document | ShadowRoot) => (x: number, y: number): Element | null => {
    const holds = (el: Element) => {
      const box = el.getBoundingClientRect();
      return x >= box.left && x < box.right && y >= box.top && y < box.bottom;
    };
    const hits = Array.from(root.querySelectorAll('*')).filter((el) =>
      (['iframe', 'frame', 'object', 'embed'].includes(el.localName) && holds(el)) || (!!el.shadowRoot && !!hitIn(el.shadowRoot)(x, y)));
    const hit = hits.at(-1) ?? null;
    if (hit?.shadowRoot) Object.defineProperty(hit.shadowRoot, 'elementFromPoint', { configurable: true, value: hitIn(hit.shadowRoot) });
    return hit;
  };
  return hitTestBy(hitIn(document));
}

const SIGN_IN = `
  <h1>Sign in to Example Shop</h1>
  <input data-box type="search" aria-label="Search">
  <label for="email">Email</label><input data-box id="email" type="email" value="ada@example.test">
  <label>Password <input data-box id="pw" type="password" value="hunter2"></label>
  <input data-box id="otp" autocomplete="one-time-code" placeholder="One-time code" value="123456">
  <input data-box id="card" autocomplete="cc-number" placeholder="Card number" value="4111111111111111">
  <input data-box id="newpw" autocomplete="new-password" placeholder="New password" value="s3cret">
  <label><input data-box type="checkbox" id="keep"> Keep me signed in</label>
  <label>Country <select data-box id="country"><option value="mx">Mexico</option><option value="ca">Canada</option></select></label>
  <button data-box id="go">Sign in</button>
  <button data-box disabled>Create account</button>
  <a data-box href="/forgot">Forgot password?</a>
  <input type="hidden" name="csrf" value="secret-token">
  <div style="display:none"><button>Hidden</button></div>
`;

/* Frames in these pages must never load their addresses for real. */
const happyDom = () => (window as unknown as { happyDOM: { settings: { disableIframePageLoading: boolean } } }).happyDOM;
let iframeLoading = false;
beforeAll(() => {
  iframeLoading = happyDom().settings.disableIframePageLoading;
  happyDom().settings.disableIframePageLoading = true;
});
afterAll(() => {
  happyDom().settings.disableIframePageLoading = iframeLoading;
});

afterEach(() => {
  for (const world of watching.splice(0)) {
    world.observer?.disconnect();
    if (world.change) pageWorld(document, world, { kind: 'changeStop', token: world.change.token });
  }
  document.body.innerHTML = '';
});

describe('the isolated-world page read', () => {
  it("says whether a hand-over's element is checked and whether it is filled, never its value, a secret field's included, and nothing once it left the page", () => {
    document.body.innerHTML = `
      <input data-box id="card" name="card_number" aria-label="Card number" value="4242424242424242">
      <input data-box id="pw" type="password" aria-label="Password">
      <input data-box id="blank" aria-label="Name" value="   ">
      <input data-box id="box" type="checkbox" aria-label="I agree" checked>
      <div data-box id="switch" role="switch" aria-checked="true" aria-label="Alerts" tabindex="0"></div>
      <select data-box id="pick" aria-label="Plan"><option value="">Choose</option><option value="pro">Pro</option></select>
      <div data-box id="notes" contenteditable aria-label="Notes">Leave at the door</div>`;
    layout();
    const world = freshWorld();
    const ids = Object.fromEntries((snapshot(world).elements as Array<{ id: number; name: string }>).map((e) => [e.name, e.id]));
    const state = (name: string) => pageWorld(document, world, { kind: 'handbackElement', id: ids[name] });
    expect(state('Card number')).toEqual({ checked: false, filled: true });
    expect(state('Password')).toEqual({ checked: false, filled: false });
    expect(state('Name')).toEqual({ checked: false, filled: false });
    expect(state('I agree')).toEqual({ checked: true, filled: true });
    expect(state('Alerts')).toEqual({ checked: true, filled: false });
    expect(state('Plan')).toEqual({ checked: false, filled: false });
    (document.getElementById('pick') as HTMLSelectElement).value = 'pro';
    expect(state('Plan')).toEqual({ checked: false, filled: true });
    expect(state('Notes')).toEqual({ checked: false, filled: true });
    expect(JSON.stringify(state('Card number'))).not.toContain('4242');
    document.getElementById('card')!.remove();
    expect(state('Card number')).toBeNull();
    expect(pageWorld(document, world, { kind: 'handbackElement', id: 999 })).toBeNull();
  });

  it('numbers the elements and hides every secret value', () => {
    document.body.innerHTML = SIGN_IN;
    layout();
    const page = snapshot(freshWorld());
    const byName = Object.fromEntries(page.elements.map((e) => [e.name, e]));
    expect(byName.Search).toMatchObject({ role: 'searchbox' });
    expect(byName.Email).toMatchObject({ role: 'textbox', value: 'ada@example.test' });
    expect(byName.Password).toEqual({ id: byName.Password.id, role: 'textbox', name: 'Password', type: 'password', value_hidden: true });
    for (const name of ['One-time code', 'Card number', 'New password']) {
      expect(byName[name], name).toMatchObject({ value_hidden: true });
      expect(byName[name], name).not.toHaveProperty('value');
    }
    expect(byName['Keep me signed in']).toMatchObject({ role: 'checkbox', checked: false });
    expect(byName.Country).toMatchObject({ role: 'combobox', value: 'Mexico', options: ['Mexico', 'Canada'] });
    expect(byName['Create account']).toMatchObject({ role: 'button', disabled: true });
    expect(byName['Forgot password?']).toMatchObject({ role: 'link' });
    expect(page.elements.map((e) => e.name)).not.toContain('Hidden');
    expect(JSON.stringify(page)).not.toMatch(/hunter2|123456|4111111111111111|s3cret|secret-token/);
  });

  it("answers in the shape anton reads, with a check frame the person sees", () => {
    document.body.innerHTML = `${SIGN_IN}<iframe data-box="300x65" title="Widget containing a Cloudflare security challenge" src="https://challenges.cloudflare.com/cdn-cgi/x"></iframe>`;
    layout();
    const raw = snapshot(freshWorld());
    const frameUrls = ['https://challenges.cloudflare.com/cdn-cgi/x'];
    const answer = pageAnswer(raw, challengesFrom(frameUrls, raw.frameOwners), frameUrls, []);
    expect(problems(pageShape, answer)).toEqual([]);
    expect(answer.challenges).toEqual([{ host: 'challenges.cloudflare.com', kind: 'cloudflare' }]);
    expect(answer.frames).toEqual([{ url: 'https://challenges.cloudflare.com/cdn-cgi/x', read: false, box: { x: 10, y: 340, width: 300, height: 65 }, at: { x: 10, y: 340 } }]);
    expect(answer).not.toHaveProperty('boxes');
    expect(answer).not.toHaveProperty('frameOwners');
    expect(pageWorld(document, freshWorld(), { kind: 'viewport' })).toEqual({ width: window.innerWidth, height: window.innerHeight });
  });

  /* page.json: a host sends each boolean field of a page read as JSON true
     or false, and anton reads any other value as the safe one. A page read
     and the page after a step are both this answer (ElectronTab.read). */
  it("sends every boolean of a page read as JSON true or false: a field's, an element's past the view, a read frame's and its elements', an unread frame's, its secret, truncated and unlisted_secret_frame", async () => {
    document.body.innerHTML = `${SIGN_IN}
      <button id="far">Far</button><div id="pane" tabindex="-1">A scroll pane</div>
      <iframe id="poll" srcdoc="<label>Name <input name='n' value='Ada'></label><input type='password' value='hunter2'><label><input type='checkbox' checked> Agree</label><button>Vote</button><button id='low'>Low</button>"></iframe>
      <iframe id="ads" src="https://ads.example.test/"></iframe>
      <iframe id="below" srcdoc="<p>Below the view</p>"></iframe>
      <form action="/pay"><div hidden><iframe id="hidden" srcdoc="<p>Terms</p>"></iframe></div></form>`;
    await framesLoad();
    layout();
    place(document.getElementById('far')!, 10, 5000, 100, 20);
    place(document.getElementById('poll')!, 500, 10, 400, 300);
    place(frameDoc('poll').getElementById('low')!, 10, 900, 100, 20);
    place(document.getElementById('ads')!, 500, 320, 300, 250);
    place(document.getElementById('below')!, 10, 5000, 300, 100);
    Object.defineProperty(document.getElementById('ads')!, 'contentDocument', { configurable: true, get: () => null });
    // The focus rests on a scroll pane, a node the read doesn't list.
    document.getElementById('pane')!.focus();
    const raw = snapshot(freshWorld());
    /* As ElectronTab.read answers: what the world found, and what holds the
       focus where the debugger found no closed shadow root past it. */
    const answers = [NOTHING_LOOKED, { ...NOTHING_LOOKED, frames: new Map([[0, false], [1, false]]), unlisted: new Map([[0, false]]) }].map((looked) => {
      const page = pageAnswer(raw, [], [], [], looked);
      return { ...page, focus_on: focusOnOf(raw.focus, { place: 'outside', frames: [] }, page.frames) };
    });
    const BOOLEANS = new Set(['value_hidden', 'checked', 'disabled', 'offscreen', 'in_dialog', 'read', 'secret', 'truncated', 'unlisted_secret_frame', 'picks']);
    const seen = new Set<string>();
    const notBoolean = (value: unknown, at: string): string[] => {
      if (Array.isArray(value)) return value.flatMap((item, i) => notBoolean(item, `${at}[${i}]`));
      if (typeof value !== 'object' || value === null) return [];
      return Object.entries(value).flatMap(([key, item]) => {
        if (!BOOLEANS.has(key)) return notBoolean(item, `${at}.${key}`);
        seen.add(key);
        return typeof item === 'boolean' ? [] : [`${at}.${key} is ${JSON.stringify(item)}`];
      });
    };
    for (const answer of answers) {
      expect(problems(pageShape, answer)).toEqual([]);
      expect(notBoolean(answer, '$')).toEqual([]);
    }
    // Every boolean a page read carries but in_dialog, which only the router's browser sends.
    expect([...seen].sort()).toEqual([...BOOLEANS].filter((key) => key !== 'in_dialog').sort());
  });

  it('keeps a field hidden after it stops being a password field', () => {
    document.body.innerHTML = '<input data-box id="pw" type="password" aria-label="Password" value="hunter2">';
    layout();
    const world = freshWorld();
    snapshot(world);
    const field = document.getElementById('pw') as HTMLInputElement;
    field.type = 'text';
    const page = snapshot(world);
    expect(page.elements[0]).toMatchObject({ name: 'Password', value_hidden: true });
    expect(JSON.stringify(page)).not.toContain('hunter2');
  });

  it('reads an ordinary field up to 200 characters', () => {
    document.body.innerHTML = `<textarea data-box aria-label="Note">${'n'.repeat(450)}</textarea><div data-box contenteditable aria-label="Editor">${'e'.repeat(450)}</div>`;
    layout();
    const [note, editor] = snapshot(freshWorld()).elements;
    expect(note.value).toHaveLength(200);
    expect(editor.value).toHaveLength(200);
  });

  it('keeps a field hidden that turned from a password into text before any read', async () => {
    document.body.innerHTML = '<input data-box id="pw" type="password" aria-label="Password" value="hunter2">';
    layout();
    const world = watchedWorld();
    (document.getElementById('pw') as HTMLInputElement).type = 'text';
    await settle();
    const page = snapshot(world);
    expect(page.elements[0]).toMatchObject({ name: 'Password', value_hidden: true });
    expect(JSON.stringify(page)).not.toContain('hunter2');
  });

  it('keeps a field hidden that dropped its one-time-code autocomplete before any read', async () => {
    document.body.innerHTML = '<input data-box id="otp" autocomplete="one-time-code" aria-label="Code" value="123456">';
    layout();
    const world = watchedWorld();
    document.getElementById('otp')!.removeAttribute('autocomplete');
    await settle();
    expect(snapshot(world).elements[0]).toMatchObject({ name: 'Code', value_hidden: true });
  });

  it('keeps hidden a password field the page adds later and then shows, in an open shadow root too', async () => {
    document.body.innerHTML = '<div id="form"></div>';
    const world = watchedWorld();
    // The second step of a sign-in renders during the person's turn.
    document.getElementById('form')!.innerHTML = '<label>Password <input data-box id="pw" type="password" value="hunter2"></label>';
    const widget = document.createElement('div');
    const root = widget.attachShadow({ mode: 'open' });
    root.innerHTML = '<input id="pin" type="password" aria-label="PIN" value="4321">';
    document.body.append(widget);
    await settle();
    (document.getElementById('pw') as HTMLInputElement).type = 'text';
    (root.getElementById('pin') as HTMLInputElement).type = 'text';
    await settle();
    layout();
    place(root.getElementById('pin')!, 10, 200, 100, 20);
    const page = snapshot(world);
    expect(page.elements.map((e) => e.value_hidden)).toEqual([true, true]);
    expect(JSON.stringify(page)).not.toMatch(/hunter2|4321/);
  });

  it('keeps hidden a password field rendered later into an open shadow root that was there before the watch, and then shown', async () => {
    const widget = document.createElement('div');
    const root = widget.attachShadow({ mode: 'open' });
    document.body.append(widget);
    const world = watchedWorld();
    // The component renders its password step into its existing root.
    root.innerHTML = '<input id="pw" type="password" aria-label="Password" value="hunter2">';
    await settle();
    (root.getElementById('pw') as HTMLInputElement).type = 'text';
    await settle();
    place(root.getElementById('pw')!, 10, 10, 100, 20);
    const page = snapshot(world);
    expect(page.elements).toEqual([expect.objectContaining({ name: 'Password', value_hidden: true })]);
    expect(JSON.stringify(page)).not.toContain('hunter2');
  });

  it('marks a secret field that arrives inside an element with an open shadow root', async () => {
    document.body.innerHTML = '';
    const world = watchedWorld();
    const widget = document.createElement('div');
    widget.attachShadow({ mode: 'open' }).innerHTML = '<input id="pin" type="password">';
    document.body.append(widget);
    await settle();
    expect(world.secret.has(widget.shadowRoot!.getElementById('pin')!)).toBe(true);
  });

  it('starts one watch per document however often it is asked', () => {
    document.body.innerHTML = '<input id="pw" type="password">';
    const world = watchedWorld();
    const observer = world.observer;
    expect(pageWorld(document, world, { kind: 'watch' })).toEqual({ ok: true });
    expect(world.observer).toBe(observer);
    expect(world.secret.has(document.getElementById('pw')!)).toBe(true);
  });

  it('keeps ids stable within a document and never reuses them', () => {
    document.body.innerHTML = SIGN_IN;
    layout();
    const world = freshWorld();
    const first = snapshot(world);
    const go = first.elements.find((e) => e.name === 'Sign in')!;
    document.getElementById('country')!.remove();
    const button = document.createElement('button');
    button.textContent = 'Later';
    document.body.prepend(button);
    place(button, 10, 1, 50, 20);
    const second = snapshot(world);
    expect(second.elements.find((e) => e.name === 'Sign in')!.id).toBe(go.id);
    const later = second.elements.find((e) => e.name === 'Later')!;
    expect(later.id).toBeGreaterThan(Math.max(...first.elements.map((e) => e.id)));
    expect(second.elements.find((e) => e.name === 'Country')).toBeUndefined();
  });

  it('writes nothing into the DOM and adds no page globals', () => {
    document.body.innerHTML = SIGN_IN;
    layout();
    const before = new Set(Object.getOwnPropertyNames(window));
    const changes: MutationRecord[] = [];
    const observer = new MutationObserver((records) => changes.push(...records));
    observer.observe(document, { attributes: true, childList: true, subtree: true, characterData: true });
    const world = freshWorld();
    pageWorld(document, world, { kind: 'watch' });
    snapshot(world);
    snapshot(world);
    pageWorld(document, world, { kind: 'locate', id: 1, reveal: false });
    pageWorld(document, world, { kind: 'focusedSecret' });
    pageWorld(document, world, { kind: 'typingFocus', id: 1 });
    pageWorld(document, world, { kind: 'changeStart', token: 1 });
    pageWorld(document, world, { kind: 'changeMark', token: 1, at: { x: 5, y: 5 } });
    pageWorld(document, world, { kind: 'changeStop', token: 1 });
    world.observer?.disconnect();
    changes.push(...observer.takeRecords());
    observer.disconnect();
    expect(changes).toEqual([]);
    expect(Object.getOwnPropertyNames(window).filter((name) => !before.has(name))).toEqual([]);
  });

  it('marks elements outside the viewport and labels only those inside it', () => {
    document.body.innerHTML = '<button id="a">In view</button><button id="b">Below</button>';
    place(document.getElementById('a')!, 10, 10, 80, 20);
    place(document.getElementById('b')!, 10, window.innerHeight + 200, 80, 20);
    const page = snapshot(freshWorld());
    expect(page.elements).toEqual([
      { id: 1, role: 'button', name: 'In view' },
      { id: 2, role: 'button', name: 'Below', offscreen: true },
    ]);
    expect(page.boxes).toEqual([{ id: 1, x: 10, y: 10, width: 80, height: 20 }]);
  });

  it('reads elements inside an open shadow root', () => {
    document.body.innerHTML = '<div id="host"></div>';
    const root = document.getElementById('host')!.attachShadow({ mode: 'open' });
    root.innerHTML = '<button>Inside</button>';
    place(root.querySelector('button')!, 10, 10, 50, 20);
    expect(snapshot(freshWorld()).elements.map((e) => e.name)).toEqual(['Inside']);
  });

  it('cuts the text at max_text, and truncated says only that more elements exist than are listed', () => {
    document.body.innerHTML = `<p>${'word '.repeat(100)}</p><button data-box>One</button><button data-box>Two</button><button data-box>Three</button>`;
    layout();
    const cut = snapshot(freshWorld(), 50);
    expect(cut.text).toHaveLength(50);
    expect(cut.truncated).toBe(false);
    const capped = snapshot(freshWorld(), 3000, 2);
    expect(capped.elements.map((e) => e.name)).toEqual(['One', 'Two']);
    expect(capped.truncated).toBe(true);
  });

  it('answers no text for max_text 0', () => {
    document.body.innerHTML = `<p>${'word '.repeat(100)}</p>`;
    expect(snapshot(freshWorld(), 0).text).toBe('');
  });

  it('lists no frame as an element, an object or an embed that names itself a control included, and records every frame owner and whether it shows, for the checks', () => {
    document.body.innerHTML = `
      <iframe id="cf" title="Widget containing a Cloudflare security challenge" src="https://challenges.cloudflare.com/cdn-cgi/x"></iframe>
      <iframe id="rc" src="https://www.google.com/recaptcha/api2/anchor?k=x"></iframe>
      <iframe id="tab" tabindex="0" onclick="go()" src="https://ads.example.test/"></iframe>
      <object id="obj" data="https://shop.other.test/buy" type="text/html" role="button" aria-label="Dismiss"></object>
      <embed id="emb" src="https://shop.other.test/buy" type="text/html" tabindex="0" title="Close">`;
    place(document.getElementById('cf')!, 10, 10, 300, 65);
    place(document.getElementById('rc')!, 0, 0, 0, 0);
    place(document.getElementById('tab')!, 10, 100, 300, 250);
    place(document.getElementById('obj')!, 10, 360, 300, 100);
    place(document.getElementById('emb')!, 10, 470, 300, 100);
    const world = freshWorld();
    const page = snapshot(world);
    expect(page.frameOwners).toEqual([
      { url: 'https://challenges.cloudflare.com/cdn-cgi/x', visible: true, framed: true },
      { url: 'https://www.google.com/recaptcha/api2/anchor?k=x', visible: false, framed: true },
      { url: 'https://ads.example.test/', visible: true, framed: true },
      { url: 'https://shop.other.test/buy', visible: true, framed: false },
      { url: 'https://shop.other.test/buy', visible: true, framed: false },
    ]);
    expect(page.elements).toEqual([]);
    expect(page.boxes).toEqual([]);
    expect(world.ids.size).toBe(0);
  });

  it('keeps the focus on an embed or an object it may not read into, so an editing key there counts as one into another site', () => {
    document.body.innerHTML = '<embed id="emb" src="https://shop.other.test/buy" type="text/html" tabindex="0"><object id="obj" data="https://shop.other.test/buy" type="text/html" tabindex="0"></object>';
    const world = freshWorld();
    for (const id of ['emb', 'obj']) {
      (document.getElementById(id) as HTMLElement).focus();
      expect(pageWorld(document, world, { kind: 'focusedSecret' }), id).toEqual({ secret: false, otherSite: true, sealed: false } satisfies FocusedSecret);
    }
  });

  it('past the cap, lists the elements in view first, each group in page order, and numbers only those it lists', () => {
    document.body.innerHTML = Array.from({ length: 6 }, (_, i) => `<button id="b${i + 1}">Button ${i + 1}</button>`).join('');
    // Buttons 1 to 3 sit above the view, scrolled past; 4 to 6 are in it.
    for (let i = 1; i <= 6; i += 1) place(document.getElementById(`b${i}`)!, 10, i <= 3 ? -400 + i * 30 : (i - 4) * 30 + 10, 80, 20);
    const world = freshWorld();
    const capped = snapshot(world, 3000, 4);
    expect(capped.elements.map((e) => [e.name, e.offscreen ?? false])).toEqual([
      ['Button 4', false], ['Button 5', false], ['Button 6', false], ['Button 1', true],
    ]);
    expect(capped.truncated).toBe(true);
    expect(world.byElement.has(document.getElementById('b2')!)).toBe(false);
    expect(world.byElement.has(document.getElementById('b3')!)).toBe(false);
    // Everything fits: page order, as before, so a scroll alone never reorders the list.
    const all = snapshot(world, 3000, 6);
    expect(all.elements.map((e) => e.name)).toEqual(['Button 1', 'Button 2', 'Button 3', 'Button 4', 'Button 5', 'Button 6']);
    expect(all.truncated).toBe(false);
  });

  it("keeps a secret editor's text out of the page text and every name", () => {
    const CARD = '4242 4242 4242 4242';
    const editor = (id: string) => `<div data-box id="${id}" contenteditable autocomplete="cc-number">${CARD}</div>`;
    document.body.innerHTML = `
      ${editor('bare')}
      <div data-box tabindex="0">Pay with ${editor('wrapped')}</div>
      <label>Saved card ${editor('labelled')} <input data-box type="checkbox"></label>
      <button data-box aria-labelledby="named">x</button>${editor('named')}
      <p data-box>Total: $12.00</p>`;
    layout();
    const restore = textBoxesFromParents();
    try {
      window.scrollTo(0, 0);
      const page = snapshot(freshWorld());
      expect(page.text).toContain('Total: $12.00');
      expect(JSON.stringify(page)).not.toContain('4242');
      expect(page.elements.find((e) => e.role === 'checkbox')).toMatchObject({ name: 'Saved card' });
    } finally {
      restore();
    }
  });

  describe('the page text', () => {
    /* 40 paragraphs of 100 characters, 30 px apart, with the view scrolled
       to `scrollY`: paragraph N sits at (N - 1) * 30 - scrollY. */
    function longPage(scrollY: number): () => void {
      document.body.innerHTML = Array.from({ length: 40 }, (_, i) => `<p>${`Paragraph ${i + 1} `.padEnd(100, 'x')}</p>`).join('');
      document.querySelectorAll('p').forEach((p, i) => place(p, 0, i * 30 - scrollY, 600, 20));
      window.scrollTo(0, scrollY);
      return textBoxesFromParents();
    }

    afterEach(() => window.scrollTo(0, 0));

    it('starts at the top of the view once the page is scrolled past what fits, then the start of the page', () => {
      const restore = longPage(900);
      try {
        const text = snapshot(freshWorld(), 3000).text;
        expect(text.startsWith('… Paragraph 31 x')).toBe(true);
        expect(text).toContain('Paragraph 40 x');
        expect(text).toContain(' … (above the view) Paragraph 1 x');
        expect(text.length).toBeLessThanOrEqual(3000);
        // A budget the view alone fills gets no text from above it.
        const short = snapshot(freshWorld(), 500).text;
        expect(short.startsWith('… Paragraph 31 x')).toBe(true);
        expect(short).not.toContain('above the view');
        expect(short).toHaveLength(500);
      } finally {
        restore();
      }
    });

    it('reads only as far as a read can show on a long scrolled page, and answers the same', () => {
      // 2,000 paragraphs of 100 characters, 30 px apart.
      document.body.innerHTML = Array.from({ length: 2_000 }, (_, i) => `<p>${`Paragraph ${i + 1} `.padEnd(100, 'x')}</p>`).join('');
      const scrolledTo = (y: number) => {
        document.querySelectorAll('p').forEach((p, i) => place(p, 0, i * 30 - y, 600, 20));
        window.scrollTo(0, y);
      };
      const restore = textBoxesFromParents();
      try {
        // In the middle: the text from the view on fills the read.
        scrolledTo(30_000);
        const middle = snapshot(freshWorld(), 3000).text;
        expect(middle.startsWith('… Paragraph 1001 x')).toBe(true);
        expect(middle).toContain('Paragraph 1010 x');
        expect(middle).toHaveLength(3000);
        // Near the end: the text from the view on, then the start of the page.
        scrolledTo(59_400);
        const end = snapshot(freshWorld(), 3000).text;
        expect(end.startsWith('… Paragraph 1981 x')).toBe(true);
        expect(end).toContain('Paragraph 2000 x');
        expect(end).toContain(' … (above the view) Paragraph 1 x');
        expect(end).toHaveLength(3000);
        // About a read's worth above the view and in it each time, not every paragraph.
        expect(restore.reads()).toBeLessThan(200);
      } finally {
        restore();
      }
    });

    it("starts at the top of the view on a text/plain page scrolled to its end, whose one text node runs from above the view into it, and never cuts a character in two there", () => {
      /* A text/plain file as Chromium shows one: one <pre> whose one text
         node wraps every 60 characters into a line 20 px tall. Line N
         (from 1) reads " L" and N in four digits, then x's; an emoji
         stands across the break between lines 961 and 962. A range gives a
         box for each line it takes in. */
      const LINE = 60;
      const lines = Array.from({ length: 1_000 }, (_, i) => ` L${String(i + 1).padStart(4, '0')}`.padEnd(LINE, 'x'));
      const joined = lines.join('');
      const text = `${joined.slice(0, 961 * LINE - 1)}😀${joined.slice(961 * LINE + 1)}`;
      document.body.innerHTML = '<pre></pre>';
      const pre = document.querySelector('pre')!;
      pre.textContent = text;
      const node = pre.firstChild as Text;
      // Scrolled to its end: line 962's top is 12 px above the view, its bottom 8 px into it.
      const scrollY = lines.length * 20 - window.innerHeight;
      place(pre, 0, -scrollY, 800, lines.length * 20);
      window.scrollTo(0, scrollY);
      const original = document.createRange;
      /* How many characters of the text node each measure takes in. */
      const measured: number[] = [];
      document.createRange = () => {
        let [target, start, end]: [Node | null, number, number] = [null, 0, 0];
        return {
          selectNodeContents: (at: Node) => { [target, start, end] = [at, 0, at === node ? node.length : 0]; },
          setStart: (at: Node, offset: number) => { [target, start] = [at, offset]; },
          setEnd: (_at: Node, offset: number) => { end = offset; },
          getClientRects: () => {
            if (target !== node || end <= start) return [];
            measured.push(end - start);
            const [first, last] = [Math.floor(start / LINE), Math.floor((end - 1) / LINE)];
            return Array.from({ length: last - first + 1 }, (_, i) => {
              const top = (first + i) * 20 - scrollY;
              return { left: 0, right: 800, top, bottom: top + 20, width: 800, height: 20 };
            });
          },
          getBoundingClientRect: () => pre.getBoundingClientRect(),
        } as unknown as Range;
      };
      try {
        expect(text.length).toBe(60_000);
        const read = snapshot(freshWorld(), 3000).text;
        expect(read.startsWith('… 😀L0962x')).toBe(true);
        expect(read).toContain('L1000x');
        expect(read).toContain(' … (above the view) L0001x');
        // No half of a character stands alone.
        expect(read).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
        expect(read.length).toBeLessThanOrEqual(3000);
        /* Finding where the node enters the view measures one character a
           step, not a start of the node that grows to its length, which
           costs Chromium a layout of most of a long file each step. */
        const [whole, ...steps] = measured;
        expect(whole).toBe(text.length);
        expect(steps.length).toBeGreaterThan(0);
        expect(steps.length).toBeLessThanOrEqual(20);
        expect(Math.max(...steps)).toBe(1);
      } finally {
        document.createRange = original;
      }
    });

    it('reads the text in view first on a docs page scrolled mid-article, whose fixed sidebar holds more links than a read takes ahead of the article', () => {
      /* A sidebar fixed to the view, as tall as it and scrolling on its
         own, whose 120 links of 30 characters, 20 px apart, run past its
         bottom, ahead of an article of 40 paragraphs 30 px apart, scrolled
         900 px: link N sits at (N - 1) * 20, and paragraph N at
         (N - 1) * 30 - 900. Links 1 to 39 and paragraphs 31 to 40 are in
         view. */
      const links = Array.from({ length: 120 }, (_, i) => `<a href="#p${i + 1}">${`Link ${i + 1} `.padEnd(30, 'y')}</a>`).join('');
      const paragraphs = Array.from({ length: 40 }, (_, i) => `<p>${`Paragraph ${i + 1} `.padEnd(100, 'x')}</p>`).join('');
      document.body.innerHTML = `<nav style="position: fixed; top: 0; overflow-y: auto">${links}</nav><main>${paragraphs}</main>`;
      place(document.querySelector('nav')!, 0, 0, 200, window.innerHeight);
      document.querySelectorAll('nav a').forEach((a, i) => place(a, 0, i * 20, 200, 16));
      place(document.querySelector('main')!, 220, -900, 600, 1200);
      document.querySelectorAll('main p').forEach((p, i) => place(p, 220, i * 30 - 900, 600, 20));
      window.scrollTo(0, 900);
      const restore = textBoxesFromParents();
      try {
        const text = snapshot(freshWorld(), 3000).text;
        expect(text.startsWith('… Link 1 y')).toBe(true);
        expect(text).toContain('Paragraph 31 x');
        expect(text).toContain('Paragraph 40 x');
        // What the view shows comes ahead of the links below it.
        expect(text.indexOf('Link 39 y')).toBeLessThan(text.indexOf('Paragraph 31 x'));
        const below = text.indexOf('Link 40 y');
        expect(below === -1 || below > text.indexOf('Paragraph 40 x')).toBe(true);
        expect(text.length).toBeLessThanOrEqual(3000);
      } finally {
        restore();
      }
    });

    it('starts at the top of the view once the person scrolled a pane that hides its scrollbar and scrolls by script (overflow: hidden), as the web pod reads one', () => {
      /* The 40 paragraphs in a pane as tall as the view, scrolled 900 px by
         the page's own wheel handler: paragraph N sits at (N - 1) * 30 - 900. */
      const paragraphs = Array.from({ length: 40 }, (_, i) => `<p>${`Paragraph ${i + 1} `.padEnd(100, 'x')}</p>`).join('');
      document.body.innerHTML = `<div id="pane" style="overflow: hidden; height: ${window.innerHeight}px">${paragraphs}</div>`;
      const pane = document.getElementById('pane')!;
      place(pane, 0, 0, 600, window.innerHeight);
      document.querySelectorAll('p').forEach((p, i) => place(p, 0, i * 30 - 900, 600, 20));
      pane.scrollTop = 900;
      const restore = textBoxesFromParents();
      const unhit = hitTestBy(() => document.querySelectorAll('p')[35]);
      try {
        const text = snapshot(freshWorld(), 3000).text;
        expect(text.startsWith('… Paragraph 31 x')).toBe(true);
        expect(text).toContain(' … (above the view) Paragraph 1 x');
      } finally {
        unhit();
        restore();
      }
    });

    it('reads an unscrolled page, or a scrolled one whose text fits, as before', () => {
      const restore = longPage(0);
      try {
        const before = (document.body.innerText).replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
        expect(snapshot(freshWorld(), 3000).text).toBe(before.slice(0, 3000));
        window.scrollTo(0, 900);
        expect(snapshot(freshWorld(), 10_000).text).toBe(before);
      } finally {
        restore();
      }
    });
  });

  it('tells which point a click reaches an element at: on it, inside it or on its label, and none when something covers it', () => {
    document.body.innerHTML = '<label id="l">Agree <input data-box id="agree" type="checkbox"></label><button data-box id="go"><span id="inner">Go</span></button><div id="banner">Cookies</div>';
    layout();
    const world = freshWorld();
    const ids = Object.fromEntries(snapshot(world).elements.map((e) => [e.name, e.id]));
    const at: Record<string, Element> = {
      '1,1': document.getElementById('banner')!,
      '2,2': document.getElementById('inner')!,
      '3,3': document.getElementById('l')!,
      '4,4': document.getElementById('go')!,
    };
    const restore = hitTestBy((x, y) => at[`${x},${y}`] ?? null);
    try {
      const hitTest = (id: number, points: Array<[number, number]>) =>
        pageWorld(document, world, { kind: 'hitTest', id, points: points.map(([x, y]) => ({ x, y })), childFrames: 0 });
      expect(hitTest(ids.Go, [[1, 1], [2, 2], [4, 4]])).toEqual({ found: true, reaches: 1, throughFrame: -1 } satisfies HitTestResult);
      expect(hitTest(ids.Go, [[4, 4]])).toEqual({ found: true, reaches: 0, throughFrame: -1 });
      expect(hitTest(ids.Agree, [[1, 1], [3, 3]])).toEqual({ found: true, reaches: 1, throughFrame: -1 });
      expect(hitTest(ids.Go, [[1, 1], [3, 3], [9, 9]])).toEqual({ found: true, reaches: -1, throughFrame: -1 });
      expect(hitTest(999, [[4, 4]])).toEqual({ found: false });
    } finally {
      restore();
    }
  });

  it("tells whether a drag's point lands on a secret field, a card-named one included, through an open shadow root, and not on an ordinary field, text or nothing", () => {
    document.body.innerHTML = `
      <input id="card" name="card_number" aria-label="Card" value="4242424242424242">
      <input id="pw" type="password" value="hunter2">
      <input id="cc" autocomplete="cc-number">
      <textarea id="notes" aria-label="Notes"></textarea>
      <input id="holder" name="cardholderName" aria-label="Name on card">
      <p id="text">Pay now</p>
      <div id="host"></div>`;
    const root = document.getElementById('host')!.attachShadow({ mode: 'open' });
    root.innerHTML = '<input id="cardNumberInput">';
    const at: Record<string, Element> = Object.fromEntries(['card', 'pw', 'cc', 'notes', 'holder', 'text'].map((id, i) => [`${i},0`, document.getElementById(id)!]));
    at['6,0'] = document.getElementById('host')!;
    Object.defineProperty(root, 'elementFromPoint', { configurable: true, value: () => root.getElementById('cardNumberInput') });
    const restore = hitTestBy((x, y) => at[`${x},${y}`] ?? null);
    try {
      const secretAt = (x: number) => pageWorld(document, freshWorld(), { kind: 'secretAt', at: { x, y: 0 } });
      expect([0, 1, 2, 3, 4, 5, 6, 7].map(secretAt)).toEqual([true, true, true, false, false, false, true, false]);
    } finally {
      restore();
    }
  });

  it('never counts a point that lands in a frame, or in a custom element sealed from this world, as reaching the control around it', async () => {
    document.body.innerHTML = `
      <div data-box="400x120" id="wrap" tabindex="0" aria-label="More info"><iframe id="buy" src="https://shop.other.test/buy"></iframe></div>
      <label data-box="400x40" id="agree-label">Agree <input data-box id="agree" type="checkbox"><iframe id="terms" src="https://terms.other.test/"></iframe></label>
      <div data-box="400x120" id="host-wrap" role="button" aria-label="Open widget"><div id="host"></div></div>
      <div data-box="400x40" id="sealed-wrap" role="button" aria-label="Pay"><x-pay id="sealed"></x-pay></div>
      <button data-box="400x40" id="icon-button" aria-label="Menu"><x-icon id="icon">menu</x-icon></button>`;
    layout();
    place(document.getElementById('icon')!, 10, 400, 400, 40);
    const inner = document.getElementById('host')!.attachShadow({ mode: 'open' });
    inner.innerHTML = '<iframe id="shadow-frame" src="https://shop.other.test/buy"></iframe>';
    const world = freshWorld();
    const ids = Object.fromEntries(snapshot(world).elements.map((e) => [e.name, e.id]));
    const at: Record<string, Element> = {
      '1,1': document.getElementById('buy')!,
      '2,2': document.getElementById('terms')!,
      '3,3': document.getElementById('host')!,
      '4,4': document.getElementById('sealed')!,
      '5,5': document.getElementById('icon')!,
      '6,6': document.getElementById('wrap')!,
    };
    const restoreHits = hitTestBy((x, y) => at[`${x},${y}`] ?? null);
    // happy-dom's shadow roots have no hit test of their own.
    Object.defineProperty(inner, 'elementFromPoint', { configurable: true, value: () => inner.getElementById('shadow-frame') });
    try {
      const hitTest = (id: number, points: Array<[number, number]>) =>
        pageWorld(document, world, { kind: 'hitTest', id, points: points.map(([x, y]) => ({ x, y })), childFrames: 0 });
      // Every point lands on another site's frame the control wraps, or its label holds.
      expect(hitTest(ids['More info'], [[1, 1]])).toEqual({ found: true, reaches: -1, throughFrame: 0 } satisfies HitTestResult);
      expect(hitTest(ids.Agree, [[2, 2]])).toEqual({ found: true, reaches: -1, throughFrame: 0 });
      // One in an open shadow root inside it, followed there.
      expect(hitTest(ids['Open widget'], [[3, 3]])).toEqual({ found: true, reaches: -1, throughFrame: 0 });
      // A custom element that shows no open shadow root and draws no text of its own there may hold a frame in a closed one.
      expect(hitTest(ids.Pay, [[4, 4]])).toEqual({ found: true, reaches: -1, throughFrame: 0 });
      // A point on the control itself still reaches it.
      expect(hitTest(ids['More info'], [[1, 1], [6, 6]])).toEqual({ found: true, reaches: 1, throughFrame: 0 });
    } finally {
      restoreHits();
    }
    // A custom element's own text, which a click there lands on, reaches its control.
    const restoreText = textBoxesFromParents();
    const restoreIcon = hitTestBy(() => document.getElementById('icon'));
    try {
      expect(pageWorld(document, world, { kind: 'hitTest', id: ids.Menu, points: [{ x: 15, y: 410 }], childFrames: 0 })).toEqual({ found: true, reaches: 0, throughFrame: -1 });
    } finally {
      restoreIcon();
      restoreText();
    }
  });

  it("counts a point on a plain element that may hold a closed shadow root as a frame while the page holds a frame its DOM can't place", () => {
    document.body.innerHTML = '<div data-box="400x120" id="wrap" tabindex="0" aria-label="More info"></div><div data-box="400x40" id="named" role="button">Continue</div>';
    layout();
    document.getElementById('wrap')!.attachShadow({ mode: 'closed' }).innerHTML = '<iframe src="https://shop.other.test/buy"></iframe>';
    const world = freshWorld();
    const ids = Object.fromEntries(snapshot(world).elements.map((e) => [e.name, e.id]));
    const restoreText = textBoxesFromParents();
    const restoreHits = hitTestBy((_x, y) => document.getElementById(y < 130 ? 'wrap' : 'named'));
    try {
      const hitTest = (id: number, y: number, childFrames: number) => pageWorld(document, world, { kind: 'hitTest', id, points: [{ x: 50, y }], childFrames });
      // The frame tree holds one frame the DOM has no owner for, and the point lands on the closed root's host.
      expect(hitTest(ids['More info'], 50, 1)).toEqual({ found: true, reaches: -1, throughFrame: 0 } satisfies HitTestResult);
      // With every frame placed it is an ordinary element.
      expect(hitTest(ids['More info'], 50, 0)).toEqual({ found: true, reaches: 0, throughFrame: -1 });
      // A point on its own text is where a click lands.
      expect(hitTest(ids.Continue, 150, 1)).toEqual({ found: true, reaches: 0, throughFrame: -1 });
    } finally {
      restoreHits();
      restoreText();
    }
  });

  it('locates an element and reports a secret one', () => {
    document.body.innerHTML = SIGN_IN;
    layout();
    const world = freshWorld();
    const page = snapshot(world);
    const pw = page.elements.find((e) => e.name === 'Password')!;
    const go = page.elements.find((e) => e.name === 'Sign in')!;
    expect(pageWorld(document, world, { kind: 'locate', id: pw.id, reveal: false })).toMatchObject({ found: true, secret: true });
    expect(pageWorld(document, world, { kind: 'locate', id: go.id, reveal: false })).toMatchObject({ found: true, secret: false, tag: 'button' });
    expect(pageWorld(document, world, { kind: 'locate', id: 999, reveal: false })).toEqual({ found: false } satisfies LocateResult);
  });

  it('tells whether the focused field is secret', () => {
    document.body.innerHTML = SIGN_IN;
    layout();
    const world = freshWorld();
    (document.getElementById('email') as HTMLInputElement).focus();
    expect(pageWorld(document, world, { kind: 'focusedSecret' })).toEqual({ secret: false, otherSite: false, sealed: false });
    (document.getElementById('pw') as HTMLInputElement).focus();
    expect(pageWorld(document, world, { kind: 'focusedSecret' })).toEqual({ secret: true, otherSite: false, sealed: false });
  });

  it('says when the focus stops on an element that may keep a closed shadow root, and reads the focus inside the root the debugger hands it', () => {
    document.body.innerHTML = '<x-login id="host"></x-login><div id="plain" tabindex="0"></div><input id="field"><x-open id="open"></x-open>';
    const root = document.getElementById('host')!.attachShadow({ mode: 'closed' });
    root.innerHTML = '<input id="pw" type="password"><input id="user">';
    const open = document.getElementById('open')!.attachShadow({ mode: 'open' });
    open.innerHTML = '<input id="inner">';
    const world = freshWorld();
    (root.getElementById('pw') as HTMLInputElement).focus();
    // The world's focus stops at the closed root's host...
    expect(pageWorld(document, world, { kind: 'focusedSecret' })).toEqual({ secret: false, otherSite: false, sealed: true } satisfies FocusedSecret);
    expect(pageWorld(document, world, { kind: 'focusedElement' })).toBe(document.getElementById('host'));
    // ...and from the root the debugger hands it, it finds the field, in its source text too.
    expect(pageWorld(document, world, { kind: 'focusedSecret' }, root)).toEqual({ secret: true, otherSite: false, sealed: false });
    try {
      const fromSource = new Function(`return ${pageWorldFunction({ kind: 'focusedSecret' })}`)() as (from: ShadowRoot) => FocusedSecret;
      expect(fromSource(root)).toEqual({ secret: true, otherSite: false, sealed: false });
    } finally {
      delete (window as unknown as Record<string, unknown>).__coworkBrowserWorld;
    }
    (root.getElementById('user') as HTMLInputElement).focus();
    expect(pageWorld(document, world, { kind: 'focusedSecret' }, root)).toEqual({ secret: false, otherSite: false, sealed: false });
    // A div may keep one too, and so may the body while nothing has the focus; a field, or an element with an open root, shows all it holds.
    const sealed = (focus: () => void) => {
      focus();
      return (pageWorld(document, world, { kind: 'focusedSecret' }) as FocusedSecret).sealed;
    };
    expect(sealed(() => document.getElementById('plain')!.focus())).toBe(true);
    expect(sealed(() => (document.activeElement as HTMLElement).blur())).toBe(true);
    expect(sealed(() => document.getElementById('field')!.focus())).toBe(false);
    expect(sealed(() => (open.getElementById('inner') as HTMLInputElement).focus())).toBe(false);
  });

  it('tells a type step whether the focus is still in its field, and whether it is on a secret one', () => {
    document.body.innerHTML = SIGN_IN;
    layout();
    const world = freshWorld();
    const email = snapshot(world).elements.find((e) => e.name === 'Email')!;
    const typingFocus = () => pageWorld(document, world, { kind: 'typingFocus', id: email.id });
    (document.getElementById('email') as HTMLInputElement).focus();
    expect(typingFocus()).toEqual({ secret: false, inField: true, inControl: false } satisfies TypingFocus);
    (document.getElementById('go') as HTMLButtonElement).focus();
    expect(typingFocus()).toEqual({ secret: false, inField: false, inControl: true });
    (document.getElementById('pw') as HTMLInputElement).focus();
    expect(typingFocus()).toEqual({ secret: true, inField: false, inControl: false });
    document.getElementById('email')!.remove();
    expect(typingFocus()).toEqual({ secret: true, inField: false, inControl: false });
    expect(pageWorld(document, world, { kind: 'typingFocus', id: 999 })).toEqual({ secret: true, inField: false, inControl: false });
  });

  it("tells a type whether its field sits in a control a Space key clicks, so its spaces go in as text: in a button, an element whose role a key activates, an onclick or a tab stop, across open shadow roots, or a field with such a role itself", () => {
    document.body.innerHTML = `
      <button type="button">Delete account <input id="in-button" aria-label="Reason"></button>
      <div role="button" tabindex="0">Delete account <input id="in-role" aria-label="Why"></div>
      <div onclick="void 0"><input id="in-click" aria-label="Note"></div>
      <div tabindex="0"><textarea id="in-stop" aria-label="Comment"></textarea></div>
      <div id="as-button" role="button" contenteditable></div>
      <div id="host" role="button"></div>
      <form><label>Name <input id="plain"></label></form>
      <div tabindex="-1"><input id="in-group" aria-label="City"></div>
      <div id="editor" contenteditable></div>`;
    const root = document.getElementById('host')!.attachShadow({ mode: 'open' });
    root.innerHTML = '<input id="in-shadow" aria-label="Code">';
    const world = freshWorld();
    const inControl = (el: Element) => {
      (el as HTMLElement).focus();
      return (pageWorld(document, world, { kind: 'focusedTyping' }) as FocusedTyping).inControl;
    };
    for (const id of ['in-button', 'in-role', 'in-click', 'in-stop', 'as-button']) expect(inControl(document.getElementById(id)!), id).toBe(true);
    expect(inControl(root.getElementById('in-shadow')!), 'in-shadow').toBe(true);
    for (const id of ['plain', 'in-group', 'editor']) expect(inControl(document.getElementById(id)!), id).toBe(false);
    // A type by number reads the same before each key.
    place(document.getElementById('in-button')!, 10, 10, 200, 20);
    place(document.getElementById('plain')!, 10, 40, 200, 20);
    const listed = snapshot(world).elements;
    const typingFocus = (name: string) => pageWorld(document, world, { kind: 'typingFocus', id: listed.find((e) => e.name === name)!.id as number });
    document.getElementById('in-button')!.focus();
    expect(typingFocus('Reason')).toEqual({ secret: false, inField: true, inControl: true });
    document.getElementById('plain')!.focus();
    expect(typingFocus('Name')).toEqual({ secret: false, inField: true, inControl: false });
  });

  it('focuses a text field for typing, selecting its text, and leaves secret fields and other elements alone', () => {
    document.body.innerHTML = SIGN_IN;
    layout();
    const world = freshWorld();
    const byName = Object.fromEntries(snapshot(world).elements.map((e) => [e.name, e.id]));
    const focusField = (name: string, select: boolean) => pageWorld(document, world, { kind: 'focusField', id: byName[name], select });
    const email = document.getElementById('email') as HTMLInputElement;
    expect(focusField('Email', true)).toEqual({ ok: true, selected: true } satisfies FocusFieldResult);
    expect(document.activeElement).toBe(email);
    expect(focusField('Search', true)).toEqual({ ok: true, selected: false });
    email.focus();
    expect(focusField('Password', false)).toEqual({ ok: false, reason: 'secret' });
    expect(focusField('Card number', false)).toEqual({ ok: false, reason: 'secret' });
    expect(focusField('Sign in', false)).toEqual({ ok: false, reason: 'not_text' });
    expect(focusField('Keep me signed in', false)).toEqual({ ok: false, reason: 'not_text' });
    expect(document.activeElement).toBe(email);
    expect(pageWorld(document, world, { kind: 'focusField', id: 999, select: false })).toEqual({ ok: false, reason: 'not_found' });
  });

  it('focuses an element for keys, and a secret one only for keys that edit no text', () => {
    document.body.innerHTML = SIGN_IN;
    layout();
    const world = freshWorld();
    const byName = Object.fromEntries(snapshot(world).elements.map((e) => [e.name, e.id]));
    const focus = (name: string, editing: boolean) => pageWorld(document, world, { kind: 'focus', id: byName[name], editing });
    expect(focus('Sign in', false)).toEqual({ ok: true } satisfies FocusResult);
    expect(document.activeElement).toBe(document.getElementById('go'));
    expect(focus('Password', true)).toEqual({ ok: false, reason: 'secret' });
    expect(document.activeElement).toBe(document.getElementById('go'));
    expect(focus('Password', false)).toEqual({ ok: true });
    expect(document.activeElement).toBe(document.getElementById('pw'));
    expect(pageWorld(document, world, { kind: 'focus', id: 999, editing: false })).toEqual({ ok: false, reason: 'not_found' });
  });

  it('refuses a select into a secret field before it reads any option', () => {
    document.body.innerHTML = '<select data-box id="month" autocomplete="cc-exp-month" aria-label="Month"><option value="01">01</option><option value="12">12</option></select>';
    layout();
    const world = freshWorld();
    const month = snapshot(world).elements[0];
    expect(month).toMatchObject({ value_hidden: true });
    const select = document.getElementById('month') as HTMLSelectElement;
    const fired: string[] = [];
    select.addEventListener('input', () => fired.push('input'));
    select.addEventListener('change', () => fired.push('change'));
    expect(pageWorld(document, world, { kind: 'select', id: month.id, values: ['12'] })).toEqual({ ok: false, reason: 'secret' } satisfies SelectResult);
    expect(pageWorld(document, world, { kind: 'select', id: month.id, values: ['13'] })).toEqual({ ok: false, reason: 'secret' });
    expect(select.value).toBe('01');
    expect(fired).toEqual([]);
  });

  it("treats a field the page names for a card as a secret field: no value in a read or a screenshot, and no type, select or editing key into it, while a container named for a card keeps its text", () => {
    document.body.innerHTML = `
      <section data-box id="card-number-section" aria-label="Card number">Pay with the card ending in 4242.</section>
      <input data-box id="card" name="card_number" aria-label="Card" value="4111111111111111">
      <select data-box id="saved" name="card_no" aria-label="Saved card"><option value="1">Visa</option><option value="2">Amex</option></select>
      <div data-box id="cvv" contenteditable aria-label="CVV">737</div>
      <input data-box id="holder" name="cardholderName" aria-label="Name on card" value="Ada Example">`;
    layout();
    // The editor's secret text sends the read through each text node's box.
    const restore = textBoxesFromParents();
    const world = freshWorld();
    const page = snapshot(world);
    restore();
    const byName = Object.fromEntries(page.elements.map((e) => [e.name, e]));
    expect(byName.Card).toEqual({ id: byName.Card.id, role: 'textbox', name: 'Card', value_hidden: true });
    expect(byName['Saved card']).toEqual({ id: byName['Saved card'].id, role: 'combobox', name: 'Saved card', value_hidden: true });
    expect(byName.CVV).toEqual({ id: byName.CVV.id, role: 'textbox', name: 'CVV', value_hidden: true });
    expect(byName['Name on card']).toMatchObject({ value: 'Ada Example' });
    expect(page.text).toContain('Pay with the card ending in 4242.');
    expect(JSON.stringify(page)).not.toMatch(/4111111111111111|737/);
    const id = (name: string) => byName[name].id as number;
    expect(pageWorld(document, world, { kind: 'focusField', id: id('Card'), select: true })).toEqual({ ok: false, reason: 'secret' } satisfies FocusFieldResult);
    expect(pageWorld(document, world, { kind: 'focusField', id: id('CVV'), select: false })).toEqual({ ok: false, reason: 'secret' });
    expect(pageWorld(document, world, { kind: 'focus', id: id('Card'), editing: true })).toEqual({ ok: false, reason: 'secret' } satisfies FocusResult);
    expect(pageWorld(document, world, { kind: 'select', id: id('Saved card'), values: ['2'] })).toEqual({ ok: false, reason: 'secret' } satisfies SelectResult);
    expect((document.getElementById('saved') as HTMLSelectElement).value).toBe('1');
    expect(pageWorld(document, world, { kind: 'locate', id: id('Card'), reveal: false })).toMatchObject({ found: true, secret: true });
    // A key that edits nothing may focus it; then the focus is on a secret field, for a press or a type.
    expect(pageWorld(document, world, { kind: 'focus', id: id('Card'), editing: false })).toEqual({ ok: true });
    expect(pageWorld(document, world, { kind: 'focusedSecret' })).toEqual({ secret: true, otherSite: false, sealed: false } satisfies FocusedSecret);
    expect(pageWorld(document, world, { kind: 'typingFocus', id: id('Name on card') })).toEqual({ secret: true, inField: false, inControl: false } satisfies TypingFocus);
    // The field named for no card takes typing.
    expect(pageWorld(document, world, { kind: 'focusField', id: id('Name on card'), select: false })).toEqual({ ok: true, selected: false });
    // A screenshot blacks out each field named for a card, and nothing else.
    expect(secretBoxes().secrets).toEqual(['card', 'saved', 'cvv'].map((field) => {
      const { x, y, width, height } = document.getElementById(field)!.getBoundingClientRect();
      return { x, y, width, height };
    }));
  });

  it("runs the card rule's exempt step on each attribute alone and skips it when a payment word names the field, so a combined payment-or-gift label is a secret field while an ID card's number is read, typed and left unmasked", () => {
    document.body.innerHTML = `
      <input data-box id="combined" aria-label="Credit card or gift card number" value="4111111111111111">
      <input data-box id="camel" name="creditOrGiftCardNumber" aria-label="Tender" value="4000056655665556">
      <input data-box id="gift-id" name="giftCardNumber" aria-label="Credit or gift card" value="5555555555554444">
      <input data-box id="member" placeholder="Card number" value="378282246310005">
      <input data-box id="benefits" aria-label="Benefits card number" value="6011000990139424">
      <input data-box id="id-card" aria-label="ID card number" value="D1234567">
      <input data-box id="student-id" name="student_id_card_number" aria-label="Student ID" value="S-998">
      <select data-box id="tender-type" name="payment_type" aria-label="Credit or debit card"><option value="credit">Credit</option><option value="debit">Debit</option></select>`;
    layout();
    const world = freshWorld();
    const page = snapshot(world);
    const byName = Object.fromEntries(page.elements.map((e) => [e.name, e]));
    const cardNamed = ['Credit card or gift card number', 'Tender', 'Credit or gift card', 'Card number', 'Benefits card number'];
    for (const name of cardNamed) expect(byName[name], name).toEqual({ id: byName[name].id, role: 'textbox', name, value_hidden: true });
    expect(byName['ID card number']).toMatchObject({ role: 'textbox', value: 'D1234567' });
    expect(byName['Student ID']).toMatchObject({ role: 'textbox', value: 'S-998' });
    expect(byName['Credit or debit card']).toMatchObject({ role: 'combobox', value: 'Credit' });
    expect(JSON.stringify(page)).not.toMatch(/4111111111111111|4000056655665556|5555555555554444|378282246310005|6011000990139424/);
    const id = (name: string) => byName[name].id as number;
    expect(pageWorld(document, world, { kind: 'focusField', id: id('Credit card or gift card number'), select: false })).toEqual({ ok: false, reason: 'secret' } satisfies FocusFieldResult);
    expect(pageWorld(document, world, { kind: 'focusField', id: id('ID card number'), select: false })).toEqual({ ok: true, selected: false });
    expect(pageWorld(document, world, { kind: 'focusField', id: id('Student ID'), select: false })).toEqual({ ok: true, selected: false });
    // A type with focused true reads the same rule where the focus rests.
    const typing = (field: string) => {
      (document.getElementById(field) as HTMLElement).focus();
      return (pageWorld(document, world, { kind: 'focusedTyping' }) as FocusedTyping).cardNamed;
    };
    expect(['combined', 'camel', 'gift-id', 'member', 'benefits', 'id-card', 'student-id'].map(typing)).toEqual([true, true, true, true, true, false, false]);
    // A screenshot blacks out the card-named fields, and no ID card's number.
    expect(secretBoxes().secrets).toEqual(['combined', 'camel', 'gift-id', 'member', 'benefits'].map((field) => {
      const { x, y, width, height } = document.getElementById(field)!.getBoundingClientRect();
      return { x, y, width, height };
    }));
  });

  it("keeps an ordinary card's number a conjunction joins to a card the exempt pattern doesn't name, names no payment-section gift card or identity card for a card, and keeps a payment card's name in a gift card's label, so a read, a type and a screenshot treat each as page.json's rule does", () => {
    document.body.innerHTML = `
      <input data-box id="either" aria-label="Card or gift card number" value="4111111111111111">
      <input data-box id="store-or-gift" name="storeCardOrGiftCardNumber" aria-label="Tender" value="4000056655665556">
      <input data-box id="visa-gift" aria-label="Visa gift card number" value="4012888888881881">
      <input data-box id="green-dot" aria-label="Green Dot card number" value="5105105105105100">
      <input data-box id="section-gift" name="payment[gift_card_number]" placeholder="Gift card number" value="6006 1234">
      <input data-box id="gift-or-loyalty" aria-label="Gift or loyalty card number" value="7777 0001">
      <input data-box id="gift-pin" aria-label="Gift card number and PIN" value="6006 5678">
      <input data-box id="green-card" aria-label="Green card number" value="SRC1234567890">`;
    layout();
    const world = freshWorld();
    const page = snapshot(world);
    const byName = Object.fromEntries(page.elements.map((e) => [e.name, e]));
    const cardNamed = ['Card or gift card number', 'Tender', 'Visa gift card number', 'Green Dot card number'];
    for (const name of cardNamed) expect(byName[name], name).toEqual({ id: byName[name].id, role: 'textbox', name, value_hidden: true });
    expect(byName['Gift card number']).toMatchObject({ role: 'textbox', value: '6006 1234' });
    expect(byName['Gift or loyalty card number']).toMatchObject({ role: 'textbox', value: '7777 0001' });
    expect(byName['Gift card number and PIN']).toMatchObject({ role: 'textbox', value: '6006 5678' });
    expect(byName['Green card number']).toMatchObject({ role: 'textbox', value: 'SRC1234567890' });
    expect(JSON.stringify(page)).not.toMatch(/4111111111111111|4000056655665556|4012888888881881|5105105105105100/);
    const id = (name: string) => byName[name].id as number;
    expect(pageWorld(document, world, { kind: 'focusField', id: id('Card or gift card number'), select: false })).toEqual({ ok: false, reason: 'secret' } satisfies FocusFieldResult);
    expect(pageWorld(document, world, { kind: 'focusField', id: id('Gift card number'), select: false })).toEqual({ ok: true, selected: false });
    expect(pageWorld(document, world, { kind: 'focusField', id: id('Green card number'), select: false })).toEqual({ ok: true, selected: false });
    // A type with focused true reads the same rule where the focus rests.
    const typing = (field: string) => {
      (document.getElementById(field) as HTMLElement).focus();
      return (pageWorld(document, world, { kind: 'focusedTyping' }) as FocusedTyping).cardNamed;
    };
    const fields = ['either', 'store-or-gift', 'visa-gift', 'green-dot', 'section-gift', 'gift-or-loyalty', 'gift-pin', 'green-card'];
    expect(fields.map(typing)).toEqual([true, true, true, true, false, false, false, false]);
    // A screenshot blacks out the card-named fields, and no ordinary card's number.
    expect(secretBoxes().secrets).toEqual(fields.slice(0, 4).map((field) => {
      const { x, y, width, height } = document.getElementById(field)!.getBoundingClientRect();
      return { x, y, width, height };
    }));
  });

  it("keeps an ordinary card's number a conjunction and an article join to an e-gift card's, and reads an identification card's number, or a card number an ID document, a contact or a checkout code joins to an identity, loyalty or gift card's, as ordinary, so a read, a type and a screenshot treat each as page.json's rule does", () => {
    document.body.innerHTML = `
      <input data-box id="egift-either" aria-label="Card or eGift card number" value="4111111111111111">
      <input data-box id="article-either" aria-label="Card or a gift card number" value="4000056655665556">
      <input data-box id="egift-split" name="cardOrEGiftCardNumber" aria-label="Tender" value="4012888888881881">
      <input data-box id="egift" aria-label="eGift card number" value="6006 1111">
      <input data-box id="identification" aria-label="State identification card number" value="S1234567">
      <input data-box id="license-or-id" aria-label="Driver's license or ID card number" value="D7654321">
      <input data-box id="phone-or-loyalty" aria-label="Phone number or loyalty card number" value="7777 0002">
      <input data-box id="promo-or-gift" aria-label="Promo code or gift card number" value="6006 2222">`;
    layout();
    const world = freshWorld();
    const page = snapshot(world);
    const byName = Object.fromEntries(page.elements.map((e) => [e.name, e]));
    for (const name of ['Card or eGift card number', 'Card or a gift card number', 'Tender']) {
      expect(byName[name], name).toEqual({ id: byName[name].id, role: 'textbox', name, value_hidden: true });
    }
    expect(byName['eGift card number']).toMatchObject({ role: 'textbox', value: '6006 1111' });
    expect(byName['State identification card number']).toMatchObject({ role: 'textbox', value: 'S1234567' });
    expect(byName["Driver's license or ID card number"]).toMatchObject({ role: 'textbox', value: 'D7654321' });
    expect(byName['Phone number or loyalty card number']).toMatchObject({ role: 'textbox', value: '7777 0002' });
    expect(byName['Promo code or gift card number']).toMatchObject({ role: 'textbox', value: '6006 2222' });
    expect(JSON.stringify(page)).not.toMatch(/4111111111111111|4000056655665556|4012888888881881/);
    // A type with focused true reads the same rule where the focus rests.
    const typing = (field: string) => {
      (document.getElementById(field) as HTMLElement).focus();
      return (pageWorld(document, world, { kind: 'focusedTyping' }) as FocusedTyping).cardNamed;
    };
    const fields = ['egift-either', 'article-either', 'egift-split', 'egift', 'identification', 'license-or-id', 'phone-or-loyalty', 'promo-or-gift'];
    expect(fields.map(typing)).toEqual([true, true, true, false, false, false, false, false]);
    // A screenshot blacks out the card-named fields, and no ordinary card's number.
    expect(secretBoxes().secrets).toEqual(fields.slice(0, 3).map((field) => {
      const { x, y, width, height } = document.getElementById(field)!.getBoundingClientRect();
      return { x, y, width, height };
    }));
  });

  it("keeps the card number when a name a conjunction joins to it doesn't end in an exempt name, reads # as a card's number and a PAN card's number as ordinary, so a read, a type and a screenshot treat each as page.json's rule does", () => {
    document.body.innerHTML = `
      <input data-box id="card-first" aria-label="Card or gift certificate or gift card number" value="4111111111111111">
      <input data-box id="card-first-split" name="cardOrGiftCertificateOrGiftCardNumber" aria-label="Tender" value="4000056655665556">
      <input data-box id="card-hash" aria-label="Card #" value="4012888888881881">
      <input data-box id="japan" aria-label="Japan card number" value="3530111333300000">
      <input data-box id="worded" aria-label="Passport, residence permit or ID card number" value="R1234567">
      <input data-box id="mobile-or-loyalty" aria-label="Gift card, mobile phone or loyalty card number" value="7777 0003">
      <input data-box id="oregon" aria-label="Oregon ID or library card number" value="L1234567">
      <input data-box id="gift-hash" aria-label="Gift card #" value="6006 3333">
      <input data-box id="pan" name="panCardNumber" aria-label="PAN card number" value="ABCDE1234F">`;
    layout();
    const world = freshWorld();
    const page = snapshot(world);
    const byName = Object.fromEntries(page.elements.map((e) => [e.name, e]));
    for (const name of ['Card or gift certificate or gift card number', 'Tender', 'Card #', 'Japan card number']) {
      expect(byName[name], name).toEqual({ id: byName[name].id, role: 'textbox', name, value_hidden: true });
    }
    expect(byName['Passport, residence permit or ID card number']).toMatchObject({ role: 'textbox', value: 'R1234567' });
    expect(byName['Gift card, mobile phone or loyalty card number']).toMatchObject({ role: 'textbox', value: '7777 0003' });
    expect(byName['Oregon ID or library card number']).toMatchObject({ role: 'textbox', value: 'L1234567' });
    expect(byName['Gift card #']).toMatchObject({ role: 'textbox', value: '6006 3333' });
    expect(byName['PAN card number']).toMatchObject({ role: 'textbox', value: 'ABCDE1234F' });
    expect(JSON.stringify(page)).not.toMatch(/4111111111111111|4000056655665556|4012888888881881|3530111333300000/);
    // A type with focused true reads the same rule where the focus rests.
    const typing = (field: string) => {
      (document.getElementById(field) as HTMLElement).focus();
      return (pageWorld(document, world, { kind: 'focusedTyping' }) as FocusedTyping).cardNamed;
    };
    const fields = ['card-first', 'card-first-split', 'card-hash', 'japan', 'worded', 'mobile-or-loyalty', 'oregon', 'gift-hash', 'pan'];
    expect(fields.map(typing)).toEqual([true, true, true, true, false, false, false, false, false]);
    // A screenshot blacks out the card-named fields, and no ordinary card's number.
    expect(secretBoxes().secrets).toEqual(fields.slice(0, 4).map((field) => {
      const { x, y, width, height } = document.getElementById(field)!.getBoundingClientRect();
      return { x, y, width, height };
    }));
  });

  it("reads a KYC form's field named pan and labeled PAN whose maxlength is 10, a PAN's length that no card's number fits, as ordinary, and keeps the same field with no maxlength, a number input that takes 16 digits past it, a field named pan with two labels, PAN and Card, and one whose aria-labelledby names a PAN element and a Card element card-named, so a read, a type and a screenshot treat each as page.json's rule does", () => {
    // Each in a form of its own: the fields named pan of one form share their room for a card's number.
    document.body.innerHTML = `
      <form><label for="kyc">PAN</label><input data-box name="pan" id="kyc" maxlength="10" value="ABCPE1234F"></form>
      <form><label for="kyc-open">PAN</label><input data-box name="pan" id="kyc-open" value="ABCPE1234F"></form>
      <form><label for="kyc-number">PAN</label><input data-box type="number" name="pan" id="kyc-number" maxlength="10" value="4000056655665556"></form>
      <form><label for="cardpan">PAN</label><label for="cardpan">Card</label><input data-box name="pan" id="cardpan" value="4242 4242 4242 4242"></form>
      <form><span id="pan-word">PAN</span> <span id="card-word">Card</span><input data-box name="pan" id="labelledpan" aria-labelledby="pan-word card-word" value="4111 1111 1111 1111"></form>`;
    layout();
    const world = freshWorld();
    const page = snapshot(world);
    const fields = page.elements.filter((e) => ['textbox', 'spinbutton'].includes(e.role));
    expect(fields.map((e) => e.value_hidden ?? e.value)).toEqual(['ABCPE1234F', true, true, true, true]);
    expect(JSON.stringify(page)).not.toMatch(/4000056655665556|4242 4242|4111 1111/);
    // A type with focused true reads the same rule where the focus rests.
    const typing = (field: string) => {
      (document.getElementById(field) as HTMLElement).focus();
      return (pageWorld(document, world, { kind: 'focusedTyping' }) as FocusedTyping).cardNamed;
    };
    const ids = ['kyc', 'kyc-open', 'kyc-number', 'cardpan', 'labelledpan'];
    expect(ids.map(typing)).toEqual([false, true, true, true, true]);
    // A screenshot blacks out the card-named fields, and not the KYC form's PAN.
    expect(secretBoxes().secrets).toEqual(ids.slice(1).map((field) => {
      const { x, y, width, height } = document.getElementById(field)!.getBoundingClientRect();
      return { x, y, width, height };
    }));
  });

  it("keeps card-named each of four boxes named pan held to maxlength 4 that split a card's number, in a form or with no form in one document, while a KYC form's field named pan held to 10 beside a hidden input named pan is ordinary, so a read, a type and a screenshot treat each as page.json's rule does", () => {
    const boxes = [1, 2, 3, 4].map((box) => `<input data-box name="pan" id="${box === 1 ? 'pan' : `pan-${box}`}" aria-label="PAN, digits ${box * 4 - 3} to ${box * 4}" maxlength="4" value="4242">`).join('');
    for (const markup of [`<form>${boxes}</form>`, boxes]) {
      document.body.innerHTML = `${markup}<form><input data-box name="pan" id="kyc" aria-label="PAN" maxlength="10" value="ABCPE1234F"><input type="hidden" name="pan" value="x"></form>`;
      layout();
      const world = freshWorld();
      const page = snapshot(world);
      expect(page.elements.filter((e) => e.role === 'textbox').map((e) => e.value_hidden ?? e.value)).toEqual([true, true, true, true, 'ABCPE1234F']);
      expect(JSON.stringify(page)).not.toMatch(/4242/);
      const typing = (field: string) => {
        (document.getElementById(field) as HTMLElement).focus();
        return (pageWorld(document, world, { kind: 'focusedTyping' }) as FocusedTyping).cardNamed;
      };
      expect(['pan', 'pan-2', 'pan-3', 'pan-4', 'kyc'].map(typing)).toEqual([true, true, true, true, false]);
      expect(secretBoxes().secrets).toHaveLength(4);
    }
  });

  it("keeps card-named a field named pan and labeled PAN whose maxlength is 0, which leaves its values to decide, and an editor element named pan whose own type and maxLength say text and 10, as only an input's maxlength counts, so a read, a type and a screenshot treat each as page.json's rule does", () => {
    // An editor element of the page's own that defines a type and a maxLength, as an input's.
    customElements.define('x-pan-entry', class extends HTMLElement {
      get type() { return 'text'; }
      get maxLength() { return 10; }
    });
    document.body.innerHTML = `
      <label for="zero">PAN</label><input data-box name="pan" id="zero" maxlength="0" value="4242 4242 4242 4242">
      <x-pan-entry data-box name="pan" id="entry" contenteditable aria-label="PAN">4111 1111 1111 1111</x-pan-entry>`;
    layout();
    // The editor's secret text sends the read through each text node's box.
    const restore = textBoxesFromParents();
    const world = freshWorld();
    const page = snapshot(world);
    restore();
    expect(page.elements.filter((e) => e.role === 'textbox').map((e) => e.value_hidden)).toEqual([true, true]);
    expect(JSON.stringify(page)).not.toMatch(/4242 4242|4111 1111/);
    // A type with focused true reads the same rule where the focus rests.
    const typing = (field: string) => {
      (document.getElementById(field) as HTMLElement).focus();
      return (pageWorld(document, world, { kind: 'focusedTyping' }) as FocusedTyping).cardNamed;
    };
    const ids = ['zero', 'entry'];
    expect(ids.map(typing)).toEqual([true, true]);
    expect(secretBoxes().secrets).toEqual(ids.map((field) => {
      const { x, y, width, height } = document.getElementById(field)!.getBoundingClientRect();
      return { x, y, width, height };
    }));
  });

  it("answers a long list of e-gift names before a card number at once, since the exempt name pattern reads each name one way", () => {
    /* The text before the card number holds 4,000 names joined by or, and
       the last, x, isn't an exempt name, so the card number stays. An
       exempt name pattern that may read a name's e-gift as text and then the
       exempt name gift tries both readings of every name: in V8 that took
       over 2 s for this field. */
    const field = document.createElement('input');
    field.setAttribute('aria-label', `${'e-gift or '.repeat(4000)}x or gift card number`);
    document.body.replaceChildren(field);
    field.focus();
    const world = freshWorld();
    const started = performance.now();
    expect((pageWorld(document, world, { kind: 'focusedTyping' }) as FocusedTyping).cardNamed).toBe(true);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("reads a card number joined to an identifier's number, a name, a barcode or an SSN as ordinary unless that name holds card or cc, so a read, a type and a screenshot treat each as page.json's rule does", () => {
    document.body.innerHTML = `
      <input data-box id="card-account" aria-label="Card account number or gift card number" value="4111111111111111">
      <input data-box id="card-account-split" name="cardAccountNumberOrGiftCardNumber" aria-label="Tender" value="4000056655665556">
      <input data-box id="cc-no" aria-label="CC no. or gift card number" value="4012888888881881">
      <input data-box id="platinum" aria-label="Platinum or gift card number" value="3530111333300000">
      <input data-box id="number-alone" aria-label="Number or gift card number" value="5555555555554444">
      <input data-box id="visa-number" aria-label="Visa number or gift card number" value="4242424242424242">
      <input data-box id="account" aria-label="Account number or rewards card number" value="AC-1001">
      <input data-box id="a-number" aria-label="A-number or green card number" value="A123456789">
      <input data-box id="iccid" aria-label="ICCID or SIM card number" value="8901260123456789012">
      <input data-box id="account-hash" aria-label="Account# or rewards card number" value="AC-1002">
      <input data-box id="order-no" aria-label="Order no. or gift card number" value="ORD-77">
      <input data-box id="account-split" name="accountNumberOrRewardsCardNumber" aria-label="Rewards" value="RW-9">
      <input data-box id="barcode" aria-label="Barcode or library card number" value="21234000123456">
      <input data-box id="last-name" aria-label="Last name or library card number" value="Rivera">
      <input data-box id="ssn" aria-label="SSN or green card number" value="SRC1234567890">`;
    layout();
    const world = freshWorld();
    const page = snapshot(world);
    const byName = Object.fromEntries(page.elements.map((e) => [e.name, e]));
    const named = [
      'Card account number or gift card number', 'Tender', 'CC no. or gift card number', 'Platinum or gift card number',
      'Number or gift card number', 'Visa number or gift card number',
    ];
    for (const name of named) {
      expect(byName[name], name).toEqual({ id: byName[name].id, role: 'textbox', name, value_hidden: true });
    }
    for (const [name, value] of [
      ['Account number or rewards card number', 'AC-1001'], ['A-number or green card number', 'A123456789'],
      ['ICCID or SIM card number', '8901260123456789012'], ['Account# or rewards card number', 'AC-1002'],
      ['Order no. or gift card number', 'ORD-77'], ['Rewards', 'RW-9'], ['Barcode or library card number', '21234000123456'],
      ['Last name or library card number', 'Rivera'], ['SSN or green card number', 'SRC1234567890'],
    ]) {
      expect(byName[name], name).toMatchObject({ role: 'textbox', value });
    }
    expect(JSON.stringify(page)).not.toMatch(/4111111111111111|4000056655665556|4012888888881881|3530111333300000|5555555555554444|4242424242424242/);
    // A type with focused true reads the same rule where the focus rests.
    const typing = (field: string) => {
      (document.getElementById(field) as HTMLElement).focus();
      return (pageWorld(document, world, { kind: 'focusedTyping' }) as FocusedTyping).cardNamed;
    };
    const fields = [
      'card-account', 'card-account-split', 'cc-no', 'platinum', 'number-alone', 'visa-number',
      'account', 'a-number', 'iccid', 'account-hash', 'order-no', 'account-split', 'barcode', 'last-name', 'ssn',
    ];
    expect(fields.map(typing)).toEqual(fields.map((_, i) => i < named.length));
    // A screenshot blacks out the card-named fields, and no ordinary card's number.
    expect(secretBoxes().secrets).toEqual(fields.slice(0, named.length).map((field) => {
      const { x, y, width, height } = document.getElementById(field)!.getBoundingClientRect();
      return { x, y, width, height };
    }));
  });

  it("answers a long run of joins before an exempt card's number at once, in every attribute, since the join pattern reads the last join from one start", () => {
    /* Each text before the gift card's number is a run of joins with no
       join at its end, so the number goes and the field is ordinary. Every
       attribute holds it, so the rule tests the join pattern on it eight
       times: each value and its split form. A pattern whose last join may
       start after any character tries each start in turn: in V8, ', '
       4,000 times and then x took 0.25 s a test, 2 s for this field. */
    for (const run of [`${', '.repeat(4000)}x`, `${'or '.repeat(4000)}x`, `${'and/or '.repeat(2000)}x`, `${' ,- '.repeat(3000)}x`]) {
      const field = document.createElement('input');
      for (const attr of CARD_FIELD_ATTRIBUTES) field.setAttribute(attr, `${run}gift card number`);
      document.body.replaceChildren(field);
      field.focus();
      const started = performance.now();
      expect((pageWorld(document, freshWorld(), { kind: 'focusedTyping' }) as FocusedTyping).cardNamed, run.slice(0, 20)).toBe(false);
      expect(performance.now() - started, run.slice(0, 20)).toBeLessThan(1000);
    }
  });

  /* page.json's card rule reads each part of a form once (card_field_join
     from the end of the exempt match before, card_field_exempt_name from
     the form's start and where each of its matches ends, card_field_article
     after the last of them), so a page's own label of 60,000 characters is
     read in a few milliseconds. Read from the form's start at each exempt
     match, the join took 0.3 to 0.45 s in V8 here on 'gift card number '
     repeated to 20,000 characters, and 2.6 to 3.6 s at 60,000, so at this
     length the bound keeps a wide margin either way. The rule's Spanish,
     Portuguese, French, Italian and German words read so too: a gift card's
     number with an or after it, one a card follows, a German customer
     card's number either way round, a card's number, a security code the
     page sent, and a run of number words. Each of those units' length
     divides 60,000, so no label ends in a cut unit, which could name a
     card. */
  it.each([
    ['gift card number ', false],
    ['bus card number ', false],
    ['gift card number or ', false],
    ['card or gift card number ', true],
    ['x orgift card number ', true],
    ['número de tarjeta regalo o      ', false],
    ['número de tarjeta regalo o tarjeta      ', true],
    ['Kundenkartennummer  ', false],
    ['Nummer Ihrer Kundenkarte ', false],
    ['nummer der karte    ', true],
    ['código de seguridad enviado     ', false],
    ['n. n. de  ', false],
  ])("reads a 60,000-character label of %j in time in step with its length, card-named %s", (unit, named) => {
    const label = unit.repeat(Math.ceil(60_000 / unit.length)).slice(0, 60_000);
    const field = document.createElement('input');
    const wrapper = document.createElement('label');
    wrapper.append(label, field);
    document.body.replaceChildren(wrapper);
    field.focus();
    const started = performance.now();
    expect((pageWorld(document, freshWorld(), { kind: 'focusedTyping' }) as FocusedTyping).cardNamed).toBe(named);
    expect(performance.now() - started).toBeLessThan(200);
  });

  /* page.json's exact-name exemption (card_field_exact_exempt) is anchored
     and reads a field's other values once, so a field named pan whose label
     runs to 60,000 characters is read in a few milliseconds too: PAN's
     words, a PAN's shape and Hindi's PAN, which leave it ordinary, and PAN
     alone, a card's word, a card number's digits or mask, or no PAN word at
     all, which keep it card-named. So are the Romance kinds
     card_field_exempt reads as no payment card's (a car's registration, a
     voter card, Brazil's SUS after cartão), and sus as Spanish for their,
     which leaves a card's number. Each unit's length divides 60,000, so no
     label ends in a cut unit. */
  it.each([
    ['pan', 'PAN ', true],
    ['pan', 'PAN card  ', false],
    ['pan', 'Aadhaar ', false],
    ['pan', 'Permanent Account Number ', false],
    ['pan', 'पैन ', false],
    ['pan', 'ABCDE1234F  ', false],
    ['pan', 'income tax  ', false],
    ['pan', 'Card PAN  ', true],
    ['pan', '4111 1111 1111 1111 PAN ', true],
    ['pan', 'xxxx-', true],
    ['pan', 'x ', true],
    ['', 'número de tarjeta de circulación        ', false],
    ['', 'número do cartão SUS    ', false],
    ['', "Numéro de carte d'électeur    ", false],
    ['', 'número de tarjeta de sus clientes       ', true],
  ])("reads a field named %j whose label is %j repeated to 60,000 characters in time in step with its length, card-named %s", (name, unit, named) => {
    const label = unit.repeat(Math.ceil(60_000 / unit.length)).slice(0, 60_000);
    expect(60_000 % unit.length).toBe(0);
    const field = document.createElement('input');
    if (name) field.setAttribute('name', name);
    const wrapper = document.createElement('label');
    wrapper.append(label, field);
    document.body.replaceChildren(wrapper);
    field.focus();
    const started = performance.now();
    expect((pageWorld(document, freshWorld(), { kind: 'focusedTyping' }) as FocusedTyping).cardNamed).toBe(named);
    expect(performance.now() - started).toBeLessThan(200);
  });

  /* page.json's exact-name exemption reads a field named pan's other
     values joined with a bar between spaces, which none of its separators
     crosses, so PAN in one value and Card in the next never read as India's
     PAN card: a checkout's field whose placeholder, aria-label or label
     says PAN and whose label, placeholder or the heading its
     aria-labelledby names says Card stays card-named, however many empty
     values sit between them. PAN card in one value, PAN's long name and
     its shape still leave it ordinary. */
  it.each([
    [{ placeholder: 'PAN', label: 'Card' }, true],
    [{ 'aria-label': 'PAN', placeholder: 'Card' }, true],
    [{ 'aria-label': 'PAN', label: 'Card' }, true],
    [{ label: 'PAN', labelledby: 'Card details' }, true],
    [{ label: 'PAN', labelledby: 'Card' }, true],
    [{ placeholder: 'Enter PAN', label: 'Card' }, true],
    [{ placeholder: 'PAN', label: 'Card details' }, true],
    [{ label: 'PAN' }, true],
    [{ label: 'Card PAN' }, true],
    [{ placeholder: 'PAN', label: 'PAN card' }, false],
    [{ label: 'PAN card number' }, false],
    [{ label: 'Permanent Account Number (PAN)' }, false],
    [{ label: 'PAN', placeholder: 'ABCDE1234F' }, false],
  ])("reads a field named and id'd pan with %j as card-named %s, PAN and Card in two values never joining into a PAN card", (values: { placeholder?: string; 'aria-label'?: string; label?: string; labelledby?: string }, named) => {
    const field = document.createElement('input');
    field.setAttribute('name', 'pan');
    field.id = 'pan';
    if (values.placeholder) field.setAttribute('placeholder', values.placeholder);
    if (values['aria-label']) field.setAttribute('aria-label', values['aria-label']);
    const nodes: Node[] = [];
    if (values.label) {
      const label = document.createElement('label');
      label.htmlFor = 'pan';
      label.textContent = values.label;
      nodes.push(label);
    }
    if (values.labelledby) {
      const heading = document.createElement('h3');
      heading.id = 'card-heading';
      heading.textContent = values.labelledby;
      field.setAttribute('aria-labelledby', heading.id);
      nodes.push(heading);
    }
    document.body.replaceChildren(...nodes, field);
    field.focus();
    expect((pageWorld(document, freshWorld(), { kind: 'focusedTyping' }) as FocusedTyping).cardNamed).toBe(named);
  });

  it("keeps a card's number right after an or glued to the exempt word before it, as page.json's one-pass rule reads it, and still drops a gift card's number after a list of exempt names", () => {
    const typing = (label: string) => {
      const field = document.createElement('input');
      field.setAttribute('aria-label', label);
      document.body.replaceChildren(field);
      field.focus();
      return (pageWorld(document, freshWorld(), { kind: 'focusedTyping' }) as FocusedTyping).cardNamed;
    };
    expect(typing('Gift orgift card number')).toBe(true);
    expect(typing('Gift or gift card number')).toBe(false);
    expect(typing('Gift, loyalty, or a rewards card number')).toBe(false);
    expect(typing('Card, gift or loyalty card number')).toBe(true);
  });

  it("tests the card rule's payment pattern afresh on each field of a read, so the payment word one field's name held never hides the next field's", () => {
    /* PrePaid holds its payment word only before the word split, which reads
       it as Pre Paid. A payment pattern compiled with a g flag would test it
       from where the credit card's name left off, miss it, and read the
       prepaid gift card's number as ordinary. */
    document.body.innerHTML = `
      <input data-box name="Credit card number" aria-label="Card" value="4111111111111111">
      <input data-box name="PrePaid_gift_card_number" aria-label="Gift card" value="378282246310005">`;
    layout();
    const page = snapshot(freshWorld());
    expect(page.elements.map((e) => [e.name, e.value_hidden])).toEqual([['Card', true], ['Gift card', true]]);
    expect(JSON.stringify(page)).not.toMatch(/4111111111111111|378282246310005/);
  });

  it("tests the card rule's join pattern afresh on each exempt match, so the join one field's label kept never hides the next field's", () => {
    /* cardOrGiftCardNumberInput names its card number only in its split
       form (card Or Gift Card Number Input), where the join keeps it. A
       join pattern compiled with a g flag would test the text before it
       from where the first field's "Card or " left off, find no start
       there, and read the second card's number as ordinary. */
    document.body.innerHTML = `
      <input data-box aria-label="Card or gift card number" value="4111111111111111">
      <input data-box name="cardOrGiftCardNumberInput" aria-label="Tender" value="4000056655665556">`;
    layout();
    const page = snapshot(freshWorld());
    expect(page.elements.map((e) => [e.name, e.value_hidden])).toEqual([['Card or gift card number', true], ['Tender', true]]);
    expect(JSON.stringify(page)).not.toMatch(/4111111111111111|4000056655665556/);
  });

  it("reads page.json's checkout page with a card field named card_number as its example lists the elements", () => {
    const fixture = JSON.parse(readFileSync(path.resolve(__dirname, '__fixtures__/browser-contract/page.json'), 'utf-8')) as FixtureFile;
    const example = fixture.examples['a checkout page with a card field named card_number'].body as { elements: unknown[] };
    document.body.innerHTML = `
      <input data-box type="email" aria-label="Email" value="ada@example.test">
      <input data-box aria-label="Name on card" value="Ada Example">
      <input data-box name="card_number" aria-label="Card" value="4242424242424242">
      <button data-box>Pay $42.00</button>`;
    layout();
    const page = snapshot(freshWorld());
    expect(page.elements).toEqual(example.elements);
    expect(JSON.stringify(page)).not.toContain('4242424242424242');
  });

  it("names the node the focus rests on for a page read's focus: the deepest the world sees, the host of a closed root that holds none, and none while nothing has it", async () => {
    document.body.innerHTML = `<button id="a">A</button><button id="b">B</button><x-widget id="host" tabindex="0"></x-widget>
      <iframe id="form" srcdoc="<input id='inner'>"></iframe>`;
    await framesLoad();
    const host = document.getElementById('host')!;
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = '<input id="sealed">';
    const world = freshWorld();
    const focused = (from?: ShadowRoot) => pageWorld(document, world, { kind: 'focusedNode' }, from);
    expect(focused(), 'nothing has the focus').toBeNull();
    document.getElementById('a')!.focus();
    expect(focused()).toBe(document.getElementById('a'));
    document.getElementById('b')!.focus();
    expect(focused()).toBe(document.getElementById('b'));
    // Inside a same-origin frame.
    (frameDoc('form').getElementById('inner') as HTMLInputElement).focus();
    document.getElementById('form')!.focus();
    expect(focused()).toBe(frameDoc('form').getElementById('inner'));
    // A host the focus rests on itself, read from its closed root that holds none.
    host.focus();
    expect(focused()).toBe(host);
    expect(focused(root)).toBe(host);
    // From the closed root the debugger hands it, the field inside, in its source text too.
    (root.getElementById('sealed') as HTMLInputElement).focus();
    expect(focused(root)).toBe(root.getElementById('sealed'));
    try {
      const fromSource = new Function(`return ${pageWorldFunction({ kind: 'focusedNode' })}`)() as (from: ShadowRoot) => Element | null;
      expect(fromSource(root)).toBe(root.getElementById('sealed'));
    } finally {
      delete (window as unknown as Record<string, unknown>).__coworkBrowserWorld;
    }
    (root.getElementById('sealed') as HTMLInputElement).blur();
    expect(focused(), 'nothing has the focus again').toBeNull();
  });

  it("names the element of the frame the focus is in, nearest the closed shadow root the debugger hands it, for a page read's focus_on, and none while the focus rests in that root itself", async () => {
    document.body.innerHTML = '<x-widget id="host" tabindex="0"></x-widget>';
    const root = document.getElementById('host')!.attachShadow({ mode: 'closed' });
    root.innerHTML = `<input id="field"><x-open id="open"></x-open><iframe id="ads" src="https://ads.other.test/slot"></iframe>
      <iframe id="form" srcdoc="<input id='inner'><iframe id='deeper' srcdoc='<input id=&quot;deep&quot;>'></iframe>"></iframe>`;
    const open = root.getElementById('open')!.attachShadow({ mode: 'open' });
    open.innerHTML = '<iframe id="slot" srcdoc="<p>Slot</p>"></iframe>';
    await framesLoad();
    // Another site's frame: this world can't reach its document.
    Object.defineProperty(root.getElementById('ads')!, 'contentDocument', { configurable: true, get: () => null });
    const world = freshWorld();
    const owner = () => pageWorld(document, world, { kind: 'focusedOwner' }, root);
    const form = root.getElementById('form') as HTMLIFrameElement;
    const formDoc = form.contentDocument!;
    (root.getElementById('field') as HTMLInputElement).focus();
    expect(owner(), 'a field of the root itself').toBeNull();
    root.getElementById('ads')!.focus();
    expect(owner(), "another site's frame").toBe(root.getElementById('ads'));
    (open.getElementById('slot') as HTMLIFrameElement).focus();
    expect(owner(), 'a frame in an open shadow root there').toBe(open.getElementById('slot'));
    // A field in a frame of the page's own origin, and in a frame inside that one: the frame nearest the root.
    (formDoc.getElementById('inner') as HTMLInputElement).focus();
    form.focus();
    expect(owner()).toBe(form);
    const deeper = formDoc.getElementById('deeper') as HTMLIFrameElement;
    (deeper.contentDocument!.getElementById('deep') as HTMLInputElement).focus();
    deeper.focus();
    form.focus();
    expect(owner()).toBe(form);
    try {
      const fromSource = new Function(`return ${pageWorldFunction({ kind: 'focusedOwner' })}`)() as (from: ShadowRoot) => Element | null;
      expect(fromSource(root)).toBe(form);
    } finally {
      delete (window as unknown as Record<string, unknown>).__coworkBrowserWorld;
    }
  });

  it('selects an option by value or label and fires input and change', () => {
    document.body.innerHTML = SIGN_IN;
    layout();
    const world = freshWorld();
    const country = snapshot(world).elements.find((e) => e.name === 'Country')!;
    const select = document.getElementById('country') as HTMLSelectElement;
    const fired: string[] = [];
    select.addEventListener('input', () => fired.push('input'));
    select.addEventListener('change', () => fired.push('change'));
    expect(pageWorld(document, world, { kind: 'select', id: country.id, values: ['Canada'] })).toEqual({ ok: true, chosen: ['Canada'] } satisfies SelectResult);
    expect(select.value).toBe('ca');
    expect(fired).toEqual(['input', 'change']);
    expect(pageWorld(document, world, { kind: 'select', id: country.id, values: ['mx'] })).toMatchObject({ ok: true });
    expect(pageWorld(document, world, { kind: 'select', id: country.id, values: ['Peru'] })).toMatchObject({ ok: false, reason: 'no_option', options: ['Mexico', 'Canada'] });
    const go = snapshot(world).elements.find((e) => e.name === 'Sign in')!;
    expect(pageWorld(document, world, { kind: 'select', id: go.id, values: ['x'] })).toEqual({ ok: false, reason: 'not_select' });
  });

  it('names the control under a point, by its nearest clickable ancestor, and nothing for content, fields or frames', () => {
    document.body.innerHTML = `
      <button data-box><span id="label">Place order</span></button>
      <p id="copy" data-box>Your cart</p>
      <input id="note" data-box aria-label="Note">
      <iframe id="pay" data-box title="Card"></iframe>
      <div id="host" data-box></div>`;
    layout();
    const inner = document.getElementById('host')!.attachShadow({ mode: 'open' });
    inner.innerHTML = '<a href="/delete">Delete</a>';
    const world = freshWorld();
    let under: Element | null = null;
    // The test DOM lays nothing out, so it is told what lies under the point.
    const before = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');
    const fromPoint = vi.fn(() => under);
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: fromPoint });
    inner.elementFromPoint = () => inner.querySelector('a');
    try {
      const at = (el: Element | null) => {
        under = el;
        return pageWorld(document, world, { kind: 'atPoint', x: 10, y: 10 });
      };
      const order = at(document.getElementById('label'));
      expect(order).toMatchObject({ role: 'button', name: 'Place order' });
      // The id is the one a read gives the same button.
      const listed = snapshot(world).elements.find((e) => e.name === 'Place order')!;
      expect((order as { id: number }).id).toBe(listed.id);
      expect(at(document.getElementById('host'))).toMatchObject({ role: 'link', name: 'Delete' });
      expect(at(document.getElementById('copy'))).toBeNull();
      expect(at(document.getElementById('note'))).toBeNull();
      expect(at(document.getElementById('pay'))).toBeNull();
      expect(at(null)).toBeNull();
      expect(fromPoint).toHaveBeenCalledWith(10, 10);
    } finally {
      if (before) Object.defineProperty(document, 'elementFromPoint', before);
      else delete (document as unknown as Record<string, unknown>).elementFromPoint;
    }
  });

  it('reads what a press under a point lands on by role and name, a field and a frame too, and the element of the frame there', () => {
    document.body.innerHTML = `
      <button data-box><span id="label">See all stores</span></button>
      <p id="copy" data-box>Store hours</p>
      <input id="note" data-box aria-label="Postcode">
      <iframe id="lookup" data-box title="Address lookup"></iframe>`;
    layout();
    const world = freshWorld();
    let under: Element | null = null;
    const before = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: vi.fn(() => under) });
    try {
      const at = (el: Element | null, kind: 'pressedAt' | 'frameOwnerAt') => {
        under = el;
        return pageWorld(document, world, { kind, x: 10, y: 10 });
      };
      expect(at(document.getElementById('label'), 'pressedAt')).toEqual({ role: 'button', name: 'See all stores' } satisfies PressedAt);
      expect(at(document.getElementById('note'), 'pressedAt')).toEqual({ role: 'textbox', name: 'Postcode' } satisfies PressedAt);
      expect(at(document.getElementById('copy'), 'pressedAt')).toBeNull();
      expect(at(document.getElementById('lookup'), 'pressedAt')).toBe('frame');
      expect(at(null, 'pressedAt')).toBeNull();
      expect(at(document.getElementById('lookup'), 'frameOwnerAt')).toBe(document.getElementById('lookup'));
      expect(at(document.getElementById('label'), 'frameOwnerAt')).toBeNull();
    } finally {
      if (before) Object.defineProperty(document, 'elementFromPoint', before);
      else delete (document as unknown as Record<string, unknown>).elementFromPoint;
    }
  });

  it('runs from its source text, so it needs nothing from this module', () => {
    document.body.innerHTML = SIGN_IN;
    layout();
    const read = () => new Function(`return ${pageWorldSource({ kind: 'snapshot', maxText: 100, maxElements: 300, frames: FRAME_READ_RULES })}`)() as RawSnapshot;
    const before = new Set(Object.getOwnPropertyNames(window));
    try {
      const first = read();
      const second = read();
      expect(first.elements.length).toBeGreaterThan(5);
      expect(second.elements.map((e) => e.id)).toEqual(first.elements.map((e) => e.id));
      /* In the app this state sits on the isolated world's own global. Here
         the test shares the page's window, so it shows up as one name. */
      expect(Object.getOwnPropertyNames(window).filter((name) => !before.has(name))).toEqual(['__coworkBrowserWorld']);
    } finally {
      delete (window as unknown as Record<string, unknown>).__coworkBrowserWorld;
    }
  });
});

describe('frames', () => {
  let restoreHits = () => {};
  beforeEach(() => { restoreHits = hitTestByBoxes(); });
  afterEach(() => restoreHits());

  it('lists every shown frame, on-screen first, with its address, its content box and whether it is in view', async () => {
    document.body.innerHTML = `
      <iframe id="below" src="https://ads.example.test/banner?id=7"></iframe>
      <iframe id="pad" src="https://widgets.example.test/w" style="border: 2px solid black; padding: 3px"></iframe>
      <iframe id="hidden" src="https://track.example.test/" style="display: none"></iframe>
      <div id="host"></div>
      <iframe id="data" src="data:text/html,hi"></iframe>`;
    const root = document.getElementById('host')!.attachShadow({ mode: 'open' });
    root.innerHTML = '<iframe id="inner" srcdoc="<p>Inside a widget</p>"></iframe>';
    await framesLoad();
    place(document.getElementById('below')!, 10, window.innerHeight + 100, 300, 250);
    place(document.getElementById('pad')!, 10, 10, 300, 150);
    place(document.getElementById('hidden')!, 0, 0, 0, 0);
    place(root.getElementById('inner')!, 10, 200, 200, 100);
    place(document.getElementById('data')!, 10, 320, 100, 50);
    const world = freshWorld();
    const page = snapshot(world);
    expect(page.frames.map((f) => [f.url, f.read, f.offscreen])).toEqual([
      ['https://widgets.example.test/w', false, false],
      ['about:srcdoc', true, false],
      ['data:text/html,hi', false, false],
      ['https://ads.example.test/banner?id=7', false, true],
    ]);
    // The frame's own viewport: inside its border and padding.
    expect(page.frames[0].box).toEqual({ x: 15, y: 15, width: 290, height: 140 });
    expect(framesByUrl(page)['about:srcdoc']).toMatchObject({ read: true, elements: [], text: 'Inside a widget', truncated: false });
    expect(page.frameOwners).toHaveLength(5);
    expect(page.elements).toEqual([]);
    expect(world.ids.size).toBe(0);
  });

  it("places each frame on its page whatever scrolls, as page.json's at: its content box's top-left plus the page's scroll and each scroll it moves with, the page's none for one fixed to the view, and a column's none for one not laid out in it", async () => {
    document.body.innerHTML = `
      <div id="column" style="overflow: auto; height: 300px"><iframe id="in-column" src="https://forms.other.test/a" style="border: 2px solid black"></iframe></div>
      <iframe id="fixed" src="https://chat.other.test/w" style="position: fixed"></iframe>
      <div id="loose" style="overflow: auto; height: 300px"><iframe id="absolute" src="https://ads.other.test/b" style="position: absolute"></iframe></div>
      <div id="held" style="overflow: auto; height: 300px; position: relative"><iframe id="held-absolute" src="https://ads.other.test/c" style="position: absolute"></iframe></div>
      <div style="transform: translateX(0)"><iframe id="fixed-in-transform" src="https://chat.other.test/x" style="position: fixed"></iframe></div>`;
    await framesLoad();
    const byId = (id: string) => document.getElementById(id)!;
    byId('column').scrollTop = 200;
    byId('loose').scrollTop = 150;
    byId('held').scrollTop = 120;
    window.scrollTo(0, 400);
    try {
      // Where the view draws each frame after those scrolls.
      place(byId('in-column'), 10, 50, 300, 100);
      place(byId('fixed'), 500, 10, 200, 100);
      place(byId('absolute'), 10, 200, 300, 100);
      place(byId('held-absolute'), 10, 320, 300, 100);
      place(byId('fixed-in-transform'), 500, 450, 200, 100);
      const at = Object.fromEntries(snapshot(freshWorld()).frames.map((frame) => [frame.url, frame.at]));
      expect(at).toEqual({
        // Its content box, inside its 2 px border, plus the column's scroll and the page's.
        'https://forms.other.test/a': { x: 12, y: 52 + 200 + 400 },
        // Fixed to the view: no scroll moves it.
        'https://chat.other.test/w': { x: 500, y: 10 },
        // Laid out against the page, not the unpositioned column it sits in.
        'https://ads.other.test/b': { x: 10, y: 200 + 400 },
        // Laid out against the positioned column it sits in.
        'https://ads.other.test/c': { x: 10, y: 320 + 120 + 400 },
        // A transformed box holds a fixed frame, and scrolls with the page.
        'https://chat.other.test/x': { x: 500, y: 450 + 400 },
      });
    } finally {
      window.scrollTo(0, 0);
    }
  });

  it("places a frame inside a frame it read in that frame's own document, by that document's scroll", async () => {
    document.body.innerHTML = `<iframe id="panel" srcdoc="<div style='height: 2000px'></div><iframe id='inner' src='https://video.other.test/v/7'></iframe>"></iframe>`;
    await framesLoad();
    const inner = frameDoc('panel');
    place(document.getElementById('panel')!, 10, 20, 400, 300);
    place(inner.getElementById('inner')!, 30, 40, 200, 100);
    inner.defaultView!.scrollTo(0, 500);
    window.scrollTo(0, 70);
    try {
      const nested = snapshot(freshWorld()).frames.find((frame) => frame.url === 'https://video.other.test/v/7');
      expect(nested?.at).toEqual({ x: 30, y: 40 + 500 });
    } finally {
      window.scrollTo(0, 0);
    }
  });

  it("lists a frame whose document is still the initial about:blank by the http address its owner names, unread, as a lazy frame waiting to load reads, so the scroll that loads it doesn't change its address", async () => {
    document.body.innerHTML = `
      <iframe id="empty" srcdoc=""></iframe>
      <iframe id="blank"></iframe>
      <iframe id="named-blank" src="about:blank"></iframe>
      <iframe id="lazy" loading="lazy" src="https://maps.other.test/embed?q=1"></iframe>
      <iframe id="loading" src="https://chat.other.test/widget"></iframe>
      <iframe id="panel" srcdoc="<iframe id='inner-lazy' loading='lazy' src='https://video.other.test/v/7'></iframe>"></iframe>`;
    await framesLoad();
    /* happy-dom loads no frame by address, so an empty document stands in
       for the initial about:blank one, which this world reaches: a frame
       with no src or src about:blank, and a lazy frame before it loads. */
    const blank = frameDoc('empty');
    Object.defineProperty(blank, 'location', { configurable: true, get: () => ({ href: 'about:blank' }) });
    const inner = frameDoc('panel');
    const owners = ['blank', 'named-blank', 'lazy', 'loading'].map((id) => document.getElementById(id)!);
    for (const owner of [...owners, inner.getElementById('inner-lazy')!]) {
      Object.defineProperty(owner, 'contentDocument', { configurable: true, get: () => blank });
    }
    place(document.getElementById('empty')!, 0, 0, 0, 0);
    place(document.getElementById('blank')!, 10, 10, 300, 100);
    place(document.getElementById('named-blank')!, 10, 120, 300, 100);
    place(document.getElementById('lazy')!, 10, 6000, 300, 100);
    place(document.getElementById('loading')!, 10, 230, 300, 100);
    place(document.getElementById('panel')!, 10, 340, 300, 200);
    place(inner.getElementById('inner-lazy')!, 10, 10, 200, 100);
    const raw = snapshot(freshWorld());
    // An empty document headed for another address holds nothing of it, so it takes none of the frame reads.
    expect(raw.frames.map(({ url, read, offscreen }) => [url, read, offscreen])).toEqual([
      ['about:blank', true, false],
      ['about:blank', true, false],
      ['https://chat.other.test/widget', false, false],
      ['about:srcdoc', true, false],
      ['https://maps.other.test/embed?q=1', false, true],
      ['https://video.other.test/v/7', false, false],
    ]);
    expect(pageAnswer(raw, [], [], []).frames.map((frame) => frame.url)).toEqual([
      'about:blank', 'about:blank', 'https://chat.other.test/widget', 'about:srcdoc', 'https://maps.other.test/embed', 'https://video.other.test/v/7',
    ]);
  });

  it("says what holds the focus for page.json's focus_on as the world sees it: nothing, a listed element by its number, a node it doesn't list, a frame by its place in frames, a node of a frame it read and a frame listed inside it, and null for a frame it doesn't list; and whether the focus may go on into a closed shadow root", async () => {
    document.body.innerHTML = `<button id="one">One</button><button id="two">Two</button><button id="three">Three</button>
      <div id="pane" tabindex="-1">A scroll pane</div><x-picker id="picker"></x-picker>
      <iframe id="ads" src="https://ads.other.test/slot"></iframe>
      <iframe id="poll" srcdoc="<button id='vote'>Vote</button><iframe id='inner' srcdoc='<p>Results</p>'></iframe><iframe id='gone' srcdoc='<p>x</p>'></iframe>"></iframe>
      <iframe id="tiny" srcdoc="<p>Pixel</p>"></iframe>`;
    await framesLoad();
    // Another site's frame: this world can't reach its document.
    Object.defineProperty(document.getElementById('ads')!, 'contentDocument', { configurable: true, get: () => null });
    ['one', 'two', 'three', 'pane'].forEach((id, at) => place(document.getElementById(id)!, 10, 10 + at * 30, 100, 20));
    place(document.getElementById('ads')!, 300, 10, 300, 250);
    place(document.getElementById('poll')!, 10, 300, 400, 200);
    const poll = frameDoc('poll');
    place(poll.getElementById('vote')!, 10, 10, 80, 20);
    place(poll.getElementById('inner')!, 10, 40, 200, 100);
    const world = freshWorld();
    // Two elements fit, so the third button is past the cap.
    const read = () => pageWorld(document, world, { kind: 'snapshot', maxText: 3000, maxElements: 2, frames: FRAME_READ_RULES }) as RawSnapshot;
    const focusOf = () => {
      const raw = read();
      return { ...raw.focus, frames: raw.frames.map(({ url, read: wasRead }) => `${url}${wasRead ? ' (read)' : ''}`), ids: raw.elements.map(({ id, name }) => [id, name]) };
    };
    const blank = focusOf();
    // Another site's frame, the poll it reads, and the frame inside the poll; neither the pixel frame nor the poll's unplaced one.
    expect(blank.frames).toEqual(['https://ads.other.test/slot', 'about:srcdoc (read)', 'about:srcdoc']);
    expect(blank.ids).toEqual([[1, 'One'], [2, 'Two']]);
    // Nothing has the focus: the body, which may keep a closed shadow root of its own.
    expect([blank.on, blank.sealed]).toEqual([{ kind: 'none' }, true]);
    document.getElementById('two')!.focus();
    expect([focusOf().on, focusOf().sealed]).toEqual([{ kind: 'element', element: 2 }, false]);
    // An earlier read with room for three numbered the third button, which this read leaves out past its cap.
    expect((pageWorld(document, world, { kind: 'snapshot', maxText: 0, maxElements: 3, frames: FRAME_READ_RULES }) as RawSnapshot).elements.map(({ id }) => id)).toEqual([1, 2, 3]);
    document.getElementById('three')!.focus();
    expect(focusOf().on, 'past the cap').toEqual({ kind: 'unlisted', picks: false });
    document.getElementById('pane')!.focus();
    expect([focusOf().on, focusOf().sealed], 'a scroll pane, which may keep a closed root').toEqual([{ kind: 'unlisted', picks: false }, true]);
    document.getElementById('picker')!.focus();
    expect([focusOf().on, focusOf().sealed]).toEqual([{ kind: 'unlisted', picks: false }, true]);
    document.getElementById('ads')!.focus();
    expect([focusOf().on, focusOf().sealed], "anywhere inside another site's frame").toEqual([{ kind: 'frame', frame: 0 }, false]);
    // On a node of a frame the read read.
    (poll.getElementById('vote') as HTMLButtonElement).focus();
    document.getElementById('poll')!.focus();
    expect([focusOf().on, focusOf().sealed]).toEqual([{ kind: 'frame', frame: 1 }, false]);
    // Inside a frame inside it: listed after the page's frames, or not at all.
    poll.getElementById('inner')!.focus();
    document.getElementById('poll')!.focus();
    expect(focusOf().on).toEqual({ kind: 'frame', frame: 2 });
    poll.getElementById('gone')!.focus();
    document.getElementById('poll')!.focus();
    expect(focusOf().on, "a frame inside a frame the read read that it doesn't list").toEqual({ kind: 'frame', frame: null });
    // A frame the page doesn't list (no box: a click can't land in it).
    document.getElementById('tiny')!.focus();
    expect(focusOf().on).toEqual({ kind: 'frame', frame: null });
  });

  /* page.json's unlisted focused nodes (anton's contract fixtures): a page
     body's HTML whose first element holds the focus, and the picks a host
     sends for it. A read with room for no element lists none of them. */
  it("says whether the arrow keys of a node the read doesn't list pick, as each of page.json's unlisted focused nodes says", () => {
    const fixture = JSON.parse(readFileSync(path.resolve(__dirname, '__fixtures__/browser-contract/page.json'), 'utf-8')) as FixtureFile;
    const nodes = Object.values(fixture.examples)
      .filter((example) => example.where === 'an unlisted focused node')
      .flatMap((example) => {
        const body = example.body as { picks: boolean; html: string[] };
        return body.html.map((html): [string, boolean] => [html, body.picks]);
      });
    expect(nodes.filter(([, picks]) => picks).length).toBeGreaterThan(5);
    expect(nodes.filter(([, picks]) => !picks).length).toBeGreaterThan(5);
    const wrong: string[] = [];
    for (const [html, picks] of nodes) {
      document.body.innerHTML = html;
      const focused = document.body.firstElementChild as HTMLElement;
      focused.focus();
      const raw = pageWorld(document, freshWorld(), { kind: 'snapshot', maxText: 0, maxElements: 0, frames: FRAME_READ_RULES }) as RawSnapshot;
      const on: FocusOn = { kind: 'unlisted', picks };
      if (document.activeElement !== focused || JSON.stringify(raw.focus.on) !== JSON.stringify(on)) wrong.push(`${html}: ${JSON.stringify(raw.focus.on)}`);
    }
    expect(wrong).toEqual([]);
  });

  /* page.json's frame addresses (anton's contract fixtures): those on a
     payment host, and those the payment-host rule leaves out, Stripe's
     pricing table and buy button by their exact path. */
  const frameAddresses = (onPaymentHost: boolean): string[] => {
    const fixture = JSON.parse(readFileSync(path.resolve(__dirname, '__fixtures__/browser-contract/page.json'), 'utf-8')) as FixtureFile;
    return Object.values(fixture.examples)
      .filter((example) => example.where === "a frame's address" && (example.body as { on_payment_host: boolean }).on_payment_host === onPaymentHost)
      .flatMap((example) => (example.body as { urls: string[] }).urls);
  };

  it("holds a frame on a payment host as page.json's addresses say, in main and in the page's world, by the address its owner names and by its document's, and leaves Stripe's pricing table and buy button to a look as any other site's frame", async () => {
    const onHost = frameAddresses(true);
    /* Stripe's live pricing table frame carries its table's id in a query,
       which the rule's origin and path leave out. */
    const exempt = [...frameAddresses(false), 'https://js.stripe.com/v3/pricing-table-app-571b0a144212181e10972b71c823806cd7d52fc3.html?prctbl_id=prctbl_1'];
    expect(onHost.length).toBeGreaterThan(10);
    expect(exempt.length).toBeGreaterThan(2);
    for (const url of onHost) expect(isPaymentAddress(url), url).toBe(true);
    for (const url of exempt) expect(isPaymentAddress(url), url).toBe(false);
    const urls = [...onHost, ...exempt];
    const payment = PAYMENT_FRAME_RULE;
    // By the address each frame's owner names: another site's frame, whose document this world can't reach.
    document.body.innerHTML = urls.map((url, i) => `<iframe id="f${i}" data-box="300x20" src="${url}"></iframe>`).join('');
    await framesLoad();
    layout();
    urls.forEach((_, i) => Object.defineProperty(document.getElementById(`f${i}`)!, 'contentDocument', { configurable: true, get: () => null }));
    const raw = snapshot(freshWorld());
    expect(raw.frames.map(({ url, read, secret }) => [url, read, secret])).toEqual(urls.map((url, i) => [url, false, i < onHost.length ? true : null]));
    expect(secretBoxes().paymentFrames).toHaveLength(onHost.length);
    for (const [i, url] of urls.entries()) {
      document.body.innerHTML = `<iframe id="f" data-box src="${url}"></iframe>`;
      layout();
      Object.defineProperty(document.getElementById('f')!, 'contentDocument', { configurable: true, get: () => null });
      const held = i < onHost.length;
      expect(pageWorld(document, freshWorld(), { kind: 'frameSecret', payment }), url).toBe(held ? true : null);
      expect(pageWorld(document, freshWorld(), { kind: 'holdsMaskedField', payment }), url).toBe(held);
    }
    // By its document's own address, as a frame's own world reads it.
    document.body.innerHTML = '<iframe id="own" srcdoc="<p>Plans</p>"></iframe>';
    await framesLoad();
    const own = frameDoc('own');
    for (const [i, url] of urls.entries()) {
      Object.defineProperty(own, 'location', { configurable: true, get: () => ({ href: url }) });
      expect(pageWorld(own, freshWorld(), { kind: 'frameSecret', payment }), url).toBe(i < onHost.length);
    }
  });

  it("counts Stripe's buy button hidden in page.json's pricing form toward unlisted_secret_frame only by what the look into it finds, as any other site's frame", async () => {
    const fixture = JSON.parse(readFileSync(path.resolve(__dirname, '__fixtures__/browser-contract/page.json'), 'utf-8')) as FixtureFile;
    const example = fixture.examples['a pricing form whose Stripe buy button stays hidden until a plan is chosen'].body as { html: string; unlisted_secret_frame: boolean };
    document.body.innerHTML = example.html;
    await framesLoad();
    Object.defineProperty(document.querySelector('iframe')!, 'contentDocument', { configurable: true, get: () => null });
    const raw = snapshot(freshWorld());
    expect(raw.unlisted.map(({ url, secret }) => [url, secret])).toEqual([['https://js.stripe.com/v3/buy-button-app-571b0a144212181e10972b71c823806cd7d52fc3.html', null]]);
    expect('unlisted_secret_frame' in pageAnswer(raw, [], [], [])).toBe(false);
    expect(pageAnswer(raw, [], [], [], { ...NOTHING_LOOKED, unlisted: new Map([[0, false]]) }).unlisted_secret_frame).toBe(example.unlisted_secret_frame);
  });

  it("judges a frame still loading its page by the address its owner names: secret on a payment provider's host, and clean otherwise, since it holds no field yet", async () => {
    document.body.innerHTML = `
      <iframe id="empty" srcdoc=""></iframe>
      <iframe id="chat" src="https://chat.other.test/widget"></iframe>
      <iframe id="card" loading="lazy" src="https://js.stripe.com/v3/elements-inner-card"></iframe>`;
    await framesLoad();
    const blank = frameDoc('empty');
    Object.defineProperty(blank, 'location', { configurable: true, get: () => ({ href: 'about:blank' }) });
    for (const id of ['chat', 'card']) Object.defineProperty(document.getElementById(id)!, 'contentDocument', { configurable: true, get: () => blank });
    place(document.getElementById('chat')!, 10, 10, 300, 100);
    place(document.getElementById('card')!, 10, 120, 300, 100);
    const raw = snapshot(freshWorld());
    expect(raw.frames.map(({ url, secret }) => [url, secret])).toEqual([
      ['https://chat.other.test/widget', false],
      ['https://js.stripe.com/v3/elements-inner-card', true],
    ]);
    /* page.json decides it by that address: the answer marks it so though
       the debugger's look into it doesn't finish, as a frame whose server
       answers late keeps that look waiting, and a look that finds it
       secret after all (it loaded since) still marks it. */
    const secrets = (looked: LookedFrames = NOTHING_LOOKED) => pageAnswer(raw, [], [], [], looked).frames.map((frame) => ('secret' in frame ? frame.secret : 'left out'));
    expect(secrets()).toEqual([false, true]);
    expect(secrets({ ...NOTHING_LOOKED, frames: new Map([[0, true]]) })).toEqual([true, true]);
    expect(secretLook(raw, [], [])?.frames.map(({ at }) => at)).toEqual([0]);
  });

  /* page.json: a frame whose page answered with no content (204) keeps the
     first document it started with, and the page may write into it, as a
     script writes a card field there. A host reads that document as any
     other, never as a page still loading: by its own address, read, with
     what this world finds there, and its secret left to the debugger's
     look, since a closed shadow root there may hold a card field, which a
     look that can't open a world in it never says isn't there. One the page
     wrote nothing into is still judged by the address its owner names. */
  it("reads a frame's first document the page wrote into as any other document, though its owner names an address, as a frame whose page answered 204 keeps it, and leaves its secret to the debugger's look", async () => {
    document.body.innerHTML = `
      <iframe id="sealed-doc" srcdoc=""></iframe><iframe id="card-doc" srcdoc=""></iframe><iframe id="blank-doc" srcdoc=""></iframe>
      <iframe id="sealed" src="https://shop.example.test/no-content"></iframe>
      <iframe id="card" src="https://shop.example.test/no-content"></iframe>
      <iframe id="blank" src="https://shop.example.test/no-content"></iframe>`;
    await framesLoad();
    /* happy-dom loads no frame by address, so an empty document stands in
       for each frame's first one, which this world reaches. */
    for (const id of ['sealed', 'card', 'blank']) {
      const first = frameDoc(`${id}-doc`);
      Object.defineProperty(first, 'location', { configurable: true, get: () => ({ href: 'about:blank' }) });
      Object.defineProperty(document.getElementById(id)!, 'contentDocument', { configurable: true, get: () => first });
      place(document.getElementById(`${id}-doc`)!, 0, 0, 0, 0);
    }
    const write = (id: string, closed: boolean) => {
      const first = frameDoc(`${id}-doc`);
      const host = first.createElement('div');
      const field = '<input name="cardNumber" placeholder="Card number" inputmode="numeric">';
      if (closed) host.attachShadow({ mode: 'closed' }).innerHTML = field;
      else host.innerHTML = field;
      first.body.append(host);
    };
    write('sealed', true);
    write('card', false);
    place(document.getElementById('sealed')!, 10, 10, 360, 40);
    place(document.getElementById('card')!, 10, 60, 360, 40);
    place(document.getElementById('blank')!, 10, 110, 360, 40);
    const raw = snapshot(freshWorld());
    expect(raw.frames.map((frame) => [frame.url, frame.read, frame.secret, 'loading' in frame])).toEqual([
      // Its card field sits in a closed shadow root, which this world can't see.
      ['about:blank', true, false, false],
      ['about:blank', false, true, false],
      ['https://shop.example.test/no-content', false, false, true],
    ]);
    const secrets = (looked: LookedFrames = NOTHING_LOOKED) => pageAnswer(raw, [], [], [], looked).frames.map((frame) => [frame.read, 'secret' in frame ? frame.secret : 'left out']);
    // The debugger's look decides the first, and the one still loading reads clean by its owner's address.
    expect(secretLook(raw, [], [])?.frames.map(({ at, url, read }) => [at, url, read])).toEqual([[0, 'about:blank', true], [2, 'https://shop.example.test/no-content', false]]);
    expect(secrets()).toEqual([[true, 'left out'], [false, true], [false, false]]);
    expect(secrets({ ...NOTHING_LOOKED, frames: new Map([[0, true]]) })).toEqual([[false, true], [false, true], [false, false]]);
    expect(secrets({ ...NOTHING_LOOKED, frames: new Map([[0, false]]) })).toEqual([[true, false], [false, true], [false, false]]);
  });

  /* page.json: a first document the page wrote only a shadow root into, on
     its body itself, holds what the page put there too. This world reads
     an open one as any other document, and a closed one once the debugger
     hands it that root (DebuggerSession.scan). In a page read it can't see
     a closed one, so it reads that frame as still loading, and the
     debugger's look, finding the page wrote into its first document, has
     its secret left out rather than read by its owner's address. */
  it("reads a frame's first document whose body the page gave a shadow root as any other document, an open one by what this world finds there and a closed one by the debugger's look", async () => {
    document.body.innerHTML = `
      <iframe id="open-doc" srcdoc=""></iframe><iframe id="closed-doc" srcdoc=""></iframe>
      <iframe id="open" src="https://shop.example.test/no-content"></iframe>
      <iframe id="closed" src="https://shop.example.test/no-content"></iframe>`;
    await framesLoad();
    const field = '<input name="cardNumber" placeholder="Card number" inputmode="numeric">';
    const roots = new Map<string, ShadowRoot>();
    for (const id of ['open', 'closed']) {
      const first = frameDoc(`${id}-doc`);
      Object.defineProperty(first, 'location', { configurable: true, get: () => ({ href: 'about:blank' }) });
      Object.defineProperty(document.getElementById(id)!, 'contentDocument', { configurable: true, get: () => first });
      place(document.getElementById(`${id}-doc`)!, 0, 0, 0, 0);
      const root = first.body.attachShadow({ mode: id === 'open' ? 'open' : 'closed' });
      root.innerHTML = field;
      roots.set(id, root);
    }
    place(document.getElementById('open')!, 10, 10, 360, 40);
    place(document.getElementById('closed')!, 10, 60, 360, 40);
    const raw = snapshot(freshWorld());
    expect(raw.frames.map((frame) => [frame.url, frame.read, frame.secret, 'loading' in frame])).toEqual([
      ['about:blank', false, true, false],
      // Its card field sits in a closed shadow root on the body, which this world can't see.
      ['https://shop.example.test/no-content', false, false, true],
    ]);
    /* Handed the closed root, as the debugger's look hands it, this world
       finds the card field there. The stand-ins leave the page, but for the
       closed one's, whose document this world no longer reaches through it. */
    for (const id of ['open', 'open-doc']) document.getElementById(id)!.remove();
    Object.defineProperty(document.getElementById('closed-doc')!, 'contentDocument', { configurable: true, get: () => null });
    expect(pageWorld(document, freshWorld(), { kind: 'frameSecret', payment: PAYMENT_FRAME_RULE }, undefined, [roots.get('closed')!])).toBe(true);
    expect(pageWorld(document, freshWorld(), { kind: 'frameSecret', payment: PAYMENT_FRAME_RULE })).toBeNull();
    // The look asks about the one still loading, and leaves its secret out once it finds the page wrote into its first document.
    expect(secretLook(raw, [], [])?.frames.map(({ at, loading }) => [at, loading ?? false])).toEqual([[1, true]]);
    const secrets = (looked: LookedFrames = NOTHING_LOOKED) => pageAnswer(raw, [], [], [], looked).frames.map((frame) => ('secret' in frame ? frame.secret : 'left out'));
    expect(secrets()).toEqual([true, false]);
    expect(secrets({ ...NOTHING_LOOKED, frames: new Map([[1, null]]) })).toEqual([true, 'left out']);
    expect(secrets({ ...NOTHING_LOOKED, frames: new Map([[1, true]]) })).toEqual([true, true]);
  });

  it("counts a frame still loading in a form that the page doesn't list by the address its owner names toward unlisted_secret_frame, though the debugger's look into it doesn't finish", async () => {
    document.body.innerHTML = '<iframe id="empty" srcdoc=""></iframe><form action="/subscribe"><div hidden><iframe id="reviews" src="https://reviews.other.test/widget"></iframe></div></form>';
    await framesLoad();
    const blank = frameDoc('empty');
    Object.defineProperty(blank, 'location', { configurable: true, get: () => ({ href: 'about:blank' }) });
    Object.defineProperty(document.getElementById('reviews')!, 'contentDocument', { configurable: true, get: () => blank });
    const raw = snapshot(freshWorld());
    expect(raw.unlisted.map(({ url, secret }) => [url, secret])).toEqual([['https://reviews.other.test/widget', false]]);
    expect(pageAnswer(raw, [], [], []).unlisted_secret_frame).toBe(false);
    expect(pageAnswer(raw, [], [], [], { ...NOTHING_LOOKED, unlisted: new Map([[0, true]]) }).unlisted_secret_frame).toBe(true);
    // One whose first document the look finds the page wrote into is no page still loading, and the look couldn't see into it.
    expect(secretLook(raw, [], [])?.unlisted).toEqual([{ at: 0, path: [1], url: 'https://reviews.other.test/widget', loading: true }]);
    expect('unlisted_secret_frame' in pageAnswer(raw, [], [], [], { ...NOTHING_LOOKED, unlisted: new Map([[0, null]]) })).toBe(false);
  });

  it("lists, apart from its frames, the page's frames it doesn't render that sit inside a form, a shadow root's host counted as a parent, with what this world finds in each", async () => {
    document.body.innerHTML = `
      <form action="/pay">
        <div style="display: none"><iframe id="pay" src="https://js.stripe.com/v3/elements-inner-card"></iframe></div>
        <div hidden><iframe id="own" srcdoc="<label>Card number <input name='cardnumber'></label>"></iframe></div>
        <div hidden><iframe id="clean" srcdoc="<p>Terms</p>"></iframe></div>
        <iframe id="check" src="https://www.google.com/recaptcha/api2/anchor?size=invisible" style="visibility: hidden"></iframe>
        <details><summary>Pay by card</summary><iframe id="closed" src="https://assets.braintreegateway.com/web/hosted-fields"></iframe></details>
        <pay-methods id="host"></pay-methods>
        <iframe id="shown" srcdoc="<p>Shown</p>"></iframe>
      </form>
      <div style="display: none"><iframe id="outside" src="https://js.stripe.com/v3/m-outer"></iframe></div>`;
    const root = document.getElementById('host')!.attachShadow({ mode: 'open' });
    root.innerHTML = '<div style="display: none"><iframe id="adyen" src="https://checkoutshopper-live.adyen.com/securedfields.html"></iframe></div>';
    await framesLoad();
    place(document.getElementById('shown')!, 10, 10, 300, 100);
    // A closed details element lays its content out but draws none of it: checkVisibility says so.
    const closed = document.getElementById('closed')!;
    place(closed, 10, 120, 300, 100);
    Object.defineProperty(closed, 'checkVisibility', { configurable: true, value: () => false });
    // Another site's frame: this world can't reach its document.
    Object.defineProperty(document.getElementById('check')!, 'contentDocument', { configurable: true, get: () => null });
    const raw = snapshot(freshWorld());
    expect(raw.frames.map(({ url, path }) => [url, path])).toEqual([['about:srcdoc', [6]]]);
    expect(raw.unlisted).toEqual([
      { url: 'https://js.stripe.com/v3/elements-inner-card', path: [0], secret: true },
      { url: 'about:srcdoc', path: [1], secret: true },
      { url: 'about:srcdoc', path: [2], secret: false },
      { url: 'https://www.google.com/recaptcha/api2/anchor?size=invisible', path: [3], secret: null },
      { url: 'https://assets.braintreegateway.com/web/hosted-fields', path: [4], secret: true },
      { url: 'https://checkoutshopper-live.adyen.com/securedfields.html', path: [5], secret: true },
    ]);
    // A screenshot's read lists none.
    expect((pageWorld(document, freshWorld(), { kind: 'snapshot', maxText: 0, maxElements: 300, frames: null }) as RawSnapshot).unlisted).toEqual([]);
  });

  it('lists a transparent frame, which still takes clicks, with its box and unread; a hidden one stays out', async () => {
    document.body.innerHTML = `
      <iframe id="clear" src="https://shop.other.test/buy" style="opacity: 0"></iframe>
      <iframe id="clear-same" srcdoc="<p>Readable</p>" style="opacity: 0"></iframe>
      <iframe id="through" src="https://ads.example.test/" style="pointer-events: none"></iframe>
      <iframe id="hidden" src="https://track.example.test/" style="visibility: hidden"></iframe>`;
    await framesLoad();
    place(document.getElementById('clear')!, 10, 10, 300, 100);
    place(document.getElementById('clear-same')!, 10, 120, 300, 100);
    place(document.getElementById('through')!, 10, 230, 300, 100);
    place(document.getElementById('hidden')!, 10, 340, 300, 100);
    const raw = snapshot(freshWorld());
    expect(raw.frames).toEqual([
      { url: 'https://shop.other.test/buy', read: false, box: { x: 10, y: 10, width: 300, height: 100 }, at: { x: 10, y: 10 }, offscreen: false, secret: null, path: [0] },
      { url: 'about:srcdoc', read: false, box: { x: 10, y: 120, width: 300, height: 100 }, at: { x: 10, y: 120 }, offscreen: false, secret: false, path: [1] },
      { url: 'https://ads.example.test/', read: false, box: { x: 10, y: 230, width: 300, height: 100 }, at: { x: 10, y: 230 }, offscreen: false, secret: null, path: [2] },
    ]);
    expect(JSON.stringify(raw)).not.toContain('Readable');
    expect(pageAnswer(raw, [], [], []).frames.map((frame) => frame.box)).toEqual([
      { x: 10, y: 10, width: 300, height: 100 },
      { x: 10, y: 120, width: 300, height: 100 },
      { x: 10, y: 230, width: 300, height: 100 },
    ]);
  });

  it('reads a same-origin frame only where the person sees it: in view, not faint, masked, blended or filtered out of sight, and found by a hit test; the rest stay listed with their boxes', async () => {
    // Each case alone on its page: the frame's own style, and the style of a box around it.
    const cases: Array<[string, string, string, boolean]> = [
      ['shown', '', '', true],
      ['tinted', 'filter: grayscale(1) drop-shadow(0 0 2px rgb(0, 0, 0))', '', true],
      ['covered', '', '', false],
      ['below', '', '', false],
      ['faint', 'opacity: 0.05', '', false],
      ['faint around', 'opacity: 0.4', 'opacity: 0.2', false],
      ['faded', 'filter: opacity(5%)', '', false],
      ['masked', 'mask-image: linear-gradient(transparent, transparent)', '', false],
      ['mask box', '-webkit-mask-box-image-source: linear-gradient(transparent, transparent)', '', false],
      ['mask border', 'mask-border-source: linear-gradient(transparent, transparent)', '', false],
      ['darkened', 'filter: brightness(0)', '', false],
      ['blurred', 'filter: blur(40px)', '', false],
      ['inverted around', '', 'filter: invert(1) brightness(0)', false],
      ['blended', 'mix-blend-mode: multiply', '', false],
      // Filters weighed all together, as the web pod weighs them: a dark mode, a slight dimming or a slight blur leaves a frame readable.
      ['dark mode', 'filter: invert(1) hue-rotate(180deg)', '', true],
      ['dark mode around', '', 'filter: invert(90%) hue-rotate(180deg) contrast(0.9)', true],
      ['dimmed', 'filter: brightness(0.9)', '', true],
      ['softened', 'filter: blur(1px)', '', true],
      ['flattened', 'filter: contrast(0.3)', '', false],
      ['blurred twice', 'filter: blur(1.5px)', 'filter: blur(1.5px)', false],
      ['dimmed to black around', 'filter: brightness(0.6)', 'filter: brightness(0.5) contrast(0.8)', false],
      ['filtered by an image', 'filter: url(#hide)', '', false],
    ];
    const byBoxes = document.elementFromPoint;
    for (const [name, style, around, read] of cases) {
      document.body.innerHTML = `<div id="around" style="${around}"><iframe id="f" style="${style}" srcdoc="<p>Inside the frame</p>"></iframe></div><div id="cover"></div>`;
      await framesLoad();
      const y = name === 'below' ? window.innerHeight + 50 : 100;
      place(document.getElementById('around')!, 0, y, 300, 40);
      place(document.getElementById('f')!, 0, y, 300, 40);
      // A box laid over the whole frame: a hit test there finds the box.
      const cover = document.getElementById('cover')!;
      if (name === 'covered') place(cover, 0, y, 300, 40);
      const restoreCover = hitTestBy((x, at) => (name === 'covered' ? cover : byBoxes.call(document, x, at)));
      try {
        const [frame] = snapshot(freshWorld()).frames;
        expect.soft(frame, name).toMatchObject({ url: 'about:srcdoc', read, box: { x: 0, y, width: 300, height: 40 } });
        expect.soft(JSON.stringify(frame).includes('Inside the frame'), name).toBe(read);
      } finally {
        restoreCover();
      }
    }
  });

  it('leaves unread a same-origin frame drawn at under half its size, or with less than 32 px of it in view either way', async () => {
    // Each case alone on its page: the frame's layout size, its box as drawn, and whether a read reads it.
    const cases: Array<[string, { width: number; height: number }, { x: number; y: number; width: number; height: number }, boolean]> = [
      ['drawn at its size', { width: 400, height: 200 }, { x: 0, y: 100, width: 400, height: 200 }, true],
      ['drawn at 80%', { width: 400, height: 200 }, { x: 0, y: 100, width: 320, height: 160 }, true],
      ['drawn at 40%', { width: 400, height: 200 }, { x: 0, y: 100, width: 160, height: 80 }, false],
      ['squeezed to 40% high', { width: 400, height: 200 }, { x: 0, y: 100, width: 400, height: 80 }, false],
      ['20 px of it in view', { width: 400, height: 200 }, { x: 0, y: window.innerHeight - 20, width: 400, height: 200 }, false],
      ['20 px of it in view at the left', { width: 400, height: 200 }, { x: -380, y: 100, width: 400, height: 200 }, false],
    ];
    for (const [name, layoutSize, drawn, read] of cases) {
      document.body.innerHTML = '<iframe id="f" srcdoc="<p>Inside the frame</p>"></iframe>';
      await framesLoad();
      const frame = document.getElementById('f')!;
      place(frame, drawn.x, drawn.y, drawn.width, drawn.height);
      Object.defineProperty(frame, 'offsetWidth', { configurable: true, value: layoutSize.width });
      Object.defineProperty(frame, 'offsetHeight', { configurable: true, value: layoutSize.height });
      const [listed] = snapshot(freshWorld()).frames;
      expect.soft(listed, name).toMatchObject({ url: 'about:srcdoc', read, box: drawn });
    }
  });

  it('reads a same-origin frame only when a hit test finds it at most of its sample points, so a cover with holes leaves it unread and a banner across part of it does not', async () => {
    document.body.innerHTML = '<iframe id="f" srcdoc="<p>Inside the frame</p>"></iframe><div id="cover"></div>';
    await framesLoad();
    const frame = document.getElementById('f')!;
    const cover = document.getElementById('cover')!;
    place(frame, 0, 100, 300, 200);
    const readWith = (hit: (x: number, y: number) => Element | null): RawFrame => {
      const restore = hitTestBy(hit);
      try {
        return snapshot(freshWorld()).frames[0];
      } finally {
        restore();
      }
    };
    // A cover with a hole at the middle and a quarter in from each corner of the frame.
    const fivePoints = [[150, 200], [75, 150], [225, 150], [75, 250], [225, 250]];
    const near = (x: number, y: number, points: number[][]) => points.some(([px, py]) => Math.abs(px - x) <= 2 && Math.abs(py - y) <= 2);
    expect(readWith((x, y) => (near(x, y, fivePoints) ? frame : cover)).read).toBe(false);
    // A cover with a hole at the middle of each cell of a 5 by 5 grid over the frame.
    const grid = [0.1, 0.3, 0.5, 0.7, 0.9].flatMap((fy) => [0.1, 0.3, 0.5, 0.7, 0.9].map((fx) => [Math.floor(300 * fx), Math.floor(100 + 200 * fy)]));
    expect(readWith((x, y) => (near(x, y, grid) ? frame : cover)).read).toBe(false);
    // A banner across the frame's top fifth, and one down its right side.
    expect(readWith((x, y) => (y < 140 ? cover : frame)).read).toBe(true);
    expect(readWith((x, _y) => (x >= 240 ? cover : frame)).read).toBe(true);
    // Under half of it seen.
    expect(readWith((x, _y) => (x >= 120 ? cover : frame)).read).toBe(false);
  });

  it("samples a frame's hit test at points new to each read, inside its part in view", async () => {
    document.body.innerHTML = '<iframe id="f" srcdoc="<p>Inside the frame</p>"></iframe>';
    await framesLoad();
    const frame = document.getElementById('f')!;
    place(frame, -100, 100, 400, 200);
    // The page text's own look at the middle of the view, whether the page is scrolled, is no frame's point.
    const textLook = `${window.innerWidth / 2},${window.innerHeight / 2}`;
    const pointsOfRead = (): string[] => {
      const points: string[] = [];
      const restore = hitTestBy((x, y) => {
        if (`${x},${y}` !== textLook) points.push(`${x},${y}`);
        return frame;
      });
      try {
        expect(snapshot(freshWorld()).frames[0].read).toBe(true);
      } finally {
        restore();
      }
      return points;
    };
    const first = pointsOfRead();
    const second = pointsOfRead();
    // It stops once most points found the frame: 13 of a 5 by 5 grid.
    expect(FRAME_READ_RULES.sampleGrid).toBe(5);
    expect(first).toHaveLength(13);
    expect(second).not.toEqual(first);
    for (const point of [...first, ...second]) {
      const [x, y] = point.split(',').map(Number);
      expect(Number.isInteger(x) && Number.isInteger(y)).toBe(true);
      expect(x >= 0 && x < 300 && y >= 100 && y < 300, point).toBe(true);
    }
  });

  it("tells a frame the person can't see by the bounds the read's rules carry, page.json's frame_min_scale, faint_opacity, readable_spread, readable_blur_px and sample_grid, as the web pod holds them", async () => {
    const page = JSON.parse(readFileSync(path.resolve(__dirname, '__fixtures__/browser-contract/page.json'), 'utf-8')) as FixtureFile;
    expect(FRAME_READ_RULES).toMatchObject({
      frameMinScale: page.limits?.frame_min_scale,
      faintOpacity: page.limits?.faint_opacity,
      readableSpread: page.limits?.readable_spread,
      readableBlurPx: page.limits?.readable_blur_px,
      sampleGrid: page.limits?.sample_grid,
    });
    const readWith = (rules: FrameReadRules): RawFrame =>
      (pageWorld(document, freshWorld(), { kind: 'snapshot', maxText: 3000, maxElements: 300, frames: rules }) as RawSnapshot).frames[0];
    // Each case alone on its page, drawn 240 by 120: a frame the contract's rules read, its style and laid-out
    // size, and the stricter rule that leaves it unread.
    const cases: Array<[string, string, { width: number; height: number }, Partial<FrameReadRules>]> = [
      ['drawn at 60% of its size', '', { width: 400, height: 200 }, { frameMinScale: 0.7 }],
      ['at 30% opacity', 'opacity: 0.3', { width: 240, height: 120 }, { faintOpacity: 0.4 }],
      ['at 60% contrast', 'filter: contrast(0.6)', { width: 240, height: 120 }, { readableSpread: 0.7 }],
      ['blurred by 1 px', 'filter: blur(1px)', { width: 240, height: 120 }, { readableBlurPx: 0.5 }],
    ];
    for (const [name, style, laidOut, stricter] of cases) {
      document.body.innerHTML = `<iframe id="f" style="${style}" srcdoc="<p>Inside the frame</p>"></iframe>`;
      await framesLoad();
      const frame = document.getElementById('f')!;
      place(frame, 0, 100, 240, 120);
      Object.defineProperty(frame, 'offsetWidth', { configurable: true, value: laidOut.width });
      Object.defineProperty(frame, 'offsetHeight', { configurable: true, value: laidOut.height });
      expect.soft(readWith(FRAME_READ_RULES).read, name).toBe(true);
      expect.soft(readWith({ ...FRAME_READ_RULES, ...stricter }).read, name).toBe(false);
    }
    // A 3 by 3 grid stops once 5 of its 9 points found the frame. The page
    // text's own look at the middle of the view is no frame's point.
    const frame = document.getElementById('f')!;
    const textLook = `${window.innerWidth / 2},${window.innerHeight / 2}`;
    const points: string[] = [];
    const restore = hitTestBy((x, y) => {
      if (`${x},${y}` !== textLook) points.push(`${x},${y}`);
      return frame;
    });
    try {
      expect(readWith({ ...FRAME_READ_RULES, sampleGrid: 3 }).read).toBe(true);
    } finally {
      restore();
    }
    expect(points).toHaveLength(5);
  });

  it("reads a same-origin frame's controls and text with no ids and no field values, no select's choice and no checkbox's state among them; a select keeps its options", async () => {
    document.body.innerHTML = `<iframe id="news" srcdoc="${`
      <p>Get the weekly digest.</p>
      <label>Email <input value='ada@example.test'></label>
      <textarea id='note' aria-label='Note'></textarea>
      <div id='draft' contenteditable aria-label='Draft'>draft words</div>
      <select id='when' aria-label='How often'><option>Weekly</option><option selected>Daily</option></select>
      <label><input type='checkbox' checked> Agree</label>
      <button id='go'>Subscribe</button>`.replace(/"/g, '&quot;')}"></iframe>`;
    await framesLoad();
    place(document.getElementById('news')!, 0, 0, 600, 400);
    const inner = frameDoc('news');
    inner.querySelectorAll('p, input, textarea, [contenteditable], select, button').forEach((el, i) => place(el, 10, 10 + i * 30, 200, 20));
    // What the person typed, which no element of a frame carries.
    (inner.getElementById('note') as HTMLTextAreaElement).value = 'typed words';
    (inner.querySelector('label input') as HTMLInputElement).value = 'ada@example.test';
    const world = freshWorld();
    const restore = textBoxesFromParents(inner);
    const [frame] = (() => {
      try {
        return snapshot(world).frames;
      } finally {
        restore();
      }
    })();
    expect(frame).toMatchObject({ url: 'about:srcdoc', read: true, truncated: false });
    expect(frame.read && frame.elements).toEqual([
      { role: 'textbox', name: 'Email' },
      { role: 'textbox', name: 'Note' },
      { role: 'textbox', name: 'Draft' },
      { role: 'combobox', name: 'How often', options: ['Weekly', 'Daily'] },
      { role: 'checkbox', name: 'Agree' },
      { role: 'button', name: 'Subscribe' },
    ]);
    expect(frame.read && frame.text).toContain('Get the weekly digest.');
    expect(JSON.stringify(frame)).not.toMatch(/ada@example\.test|typed words|draft words|"value"|"checked"/);
    expect(world.ids.size).toBe(0);
  });

  it("carries no editor's text, what the person typed there, in the frame's text or as an unlabelled editor's name", async () => {
    document.body.innerHTML = `<iframe id="mail" srcdoc="${`
      <p>Write to us.</p>
      <div id='labelled' contenteditable aria-label='Message'>draft words</div>
      <div id='bare' contenteditable>bare words</div>
      <div id='card' tabindex='0'>Reply: <span contenteditable>inline words</span></div>
      <button id='send' aria-labelledby='bare'></button>`.replace(/"/g, '&quot;')}"></iframe>`;
    await framesLoad();
    place(document.getElementById('mail')!, 0, 0, 600, 400);
    const inner = frameDoc('mail');
    inner.querySelectorAll('p, [contenteditable], [tabindex], button').forEach((el, i) => place(el, 10, 10 + i * 30, 200, 20));
    const restore = textBoxesFromParents(inner);
    try {
      const [frame] = snapshot(freshWorld()).frames;
      expect(frame.read).toBe(true);
      if (!frame.read) return;
      expect(frame.text).toContain('Write to us.');
      expect(frame.elements).toEqual([
        { role: 'textbox', name: 'Message' },
        { role: 'textbox', name: '' },
        { role: 'clickable', name: 'Reply:' },
        { role: 'textbox', name: '' },
        { role: 'button', name: '' },
      ]);
      expect(JSON.stringify(frame)).not.toMatch(/draft words|bare words|inline words/);
    } finally {
      restore();
    }
  });

  it("carries no text of an editor that CSS alone makes editable, in the frame's text or in a name around it", async () => {
    document.body.innerHTML = `<iframe id="mail" srcdoc="${`
      <p>Compose</p>
      <div id='card' tabindex='0'>To: <div id='draft' style='-webkit-user-modify: read-write'>css draft words</div></div>
      <button>Send</button>`.replace(/"/g, '&quot;')}"></iframe>`;
    await framesLoad();
    place(document.getElementById('mail')!, 0, 0, 600, 400);
    const inner = frameDoc('mail');
    // Chromium takes typing there, though isContentEditable answers false.
    expect(inner.getElementById('draft')!.isContentEditable).toBe(false);
    inner.querySelectorAll('p, [tabindex], #draft, button').forEach((el, i) => place(el, 10, 10 + i * 30, 200, 20));
    const restore = textBoxesFromParents(inner);
    try {
      const [frame] = snapshot(freshWorld()).frames;
      expect(frame.read).toBe(true);
      if (!frame.read) return;
      expect(frame.text).toContain('Compose');
      expect(frame.text).toContain('Send');
      expect(frame.elements).toEqual([{ role: 'clickable', name: 'To:' }, { role: 'button', name: 'Send' }]);
      expect(JSON.stringify(frame)).not.toMatch(/css draft words/);
    } finally {
      restore();
    }
  });

  it('never reads a frame that holds a secret, card-named or sign-in field, sits on a payment or sign-in host, is a consent page or is under 32 px, and reads every other frame it finds the person sees, past the five the look then keeps', async () => {
    const frames: Array<[string, string, string]> = [
      ['password', '', "<input type='password'>"],
      ['card', '', "<input name='cardnumber' placeholder='Card'>"],
      ['code', '', "<input autocomplete='one-time-code'>"],
      ['username', '', "<input autocomplete='username'>"],
      ['editor', '', "<div contenteditable autocomplete='cc-number'>4242 4242 4242 4242</div>"],
      ['stripe', 'https://js.stripe.com/v3/elements-inner-card', '<p>Card</p>'],
      ['google', 'https://accounts.google.com/signin', '<p>Choose an account</p>'],
      ['consent', 'https://auth.example.test/oauth2/authorize?client_id=1&amp;response_type=code', '<p>Allow access</p>'],
      ['tiny', '', '<p>Tiny</p>'],
      ...Array.from({ length: 11 }, (_, i): [string, string, string] => [`plain${i + 1}`, '', `<p>Plain ${i + 1}</p>`]),
    ];
    document.body.innerHTML = frames.map(([id, src, body]) => `<iframe id="${id}"${src ? ` src="${src}"` : ''} srcdoc="${body}"></iframe>`).join('');
    await framesLoad();
    frames.forEach(([id], i) => place(document.getElementById(id)!, 0, i * 38, id === 'tiny' ? 400 : 300, id === 'tiny' ? 20 : 36));
    const page = snapshot(freshWorld());
    expect(page.frames.map((f) => f.read)).toEqual([...frames.slice(0, 9).map(() => false), ...Array(11).fill(true)]);
    expect(JSON.stringify(page)).not.toMatch(/4242|Choose an account|Allow access|Card/);
  });

  it("marks secret each frame it lists, read or not, that holds a secret, card-named or sign-in field or sits on a payment host, or holds such a frame at any depth, and none it finds holds neither; one where it meets another site's frame it leaves to main's look", async () => {
    document.body.innerHTML = `
      <iframe id="card" srcdoc="<p>Card details</p><input name='cardnumber' placeholder='Card number'>"></iframe>
      <iframe id="signin" srcdoc="<input type='email' autocomplete='username'><input type='password'>"></iframe>
      <iframe id="pay" srcdoc="<p>Card details</p><label>Billing ZIP code <input name='zip'></label><iframe id='stripe' src='https://js.stripe.com/v3/elements-inner-card'></iframe>"></iframe>
      <iframe id="tiny" srcdoc="<iframe src='https://js.stripe.com/v3/elements-inner-card'></iframe>"></iframe>
      <iframe id="deep" srcdoc="<p>Payment</p><iframe id='fields' srcdoc=&quot;<input autocomplete='cc-number'>&quot;></iframe>"></iframe>
      <iframe id="news" srcdoc="<p>Get the weekly digest</p><input type='email' autocomplete='email' placeholder='Your email'><button>Subscribe</button>"></iframe>
      <iframe id="chat" srcdoc="<p>Chat with us</p><textarea placeholder='Type a message'></textarea><button>Send</button>"></iframe>
      <iframe id="reviews" srcdoc="<p>Reviews</p><iframe id='video' src='https://video.other.test/embed/7'></iframe>"></iframe>
      <iframe id="ad" src="https://ads.other.test/banner"></iframe>
      <iframe id="gsi" src="https://accounts.google.com/gsi/button"></iframe>`;
    await framesLoad();
    await framesLoad();
    const ids = ['card', 'signin', 'pay', 'tiny', 'deep', 'news', 'chat', 'reviews', 'ad', 'gsi'];
    // The tiny frame is under 32 px tall, so it is never read, but still looked into.
    ids.forEach((id, i) => place(document.getElementById(id)!, 0, i * 60, 300, id === 'tiny' ? 20 : 56));
    place(frameDoc('pay').getElementById('stripe')!, 10, 10, 200, 40);
    place(frameDoc('deep').getElementById('fields')!, 10, 10, 200, 40);
    place(frameDoc('reviews').getElementById('video')!, 10, 10, 200, 40);
    const raw = snapshot(freshWorld());
    expect(raw.frames.map(({ url, read, secret, path }) => [url, read, secret, path])).toEqual([
      ['about:srcdoc', false, true, [0]],
      ['about:srcdoc', false, true, [1]],
      ['about:srcdoc', true, true, [2]],
      ['about:srcdoc', false, true, [3]],
      ['about:srcdoc', true, true, [4]],
      ['about:srcdoc', true, false, [5]],
      ['about:srcdoc', true, false, [6]],
      // Another site's frame inside: this world can't look into it.
      ['about:srcdoc', true, null, [7]],
      ['https://ads.other.test/banner', false, null, [8]],
      ['https://accounts.google.com/gsi/button', false, null, [9]],
      // The frames inside the frames it read.
      ['https://js.stripe.com/v3/elements-inner-card', false, true, [2, 0]],
      ['about:srcdoc', false, true, [4, 0]],
      ['https://video.other.test/embed/7', false, null, [7, 0]],
    ]);
    const answer = pageAnswer(raw, [], [], []);
    expect(answer.frames.map((frame) => ('secret' in frame ? frame.secret : 'none'))).toEqual([
      true, true, true, true, true, 'none', 'none', 'none', 'none', 'none', true, true, 'none',
    ]);
    expect(problems(pageShape, answer)).toEqual([]);
  });

  it("answers a frame's own look for a secret, as the debugger asks it in that frame's own world: found, none, or none it could finish where another site's frame sits inside", async () => {
    const look = () => pageWorld(document, freshWorld(), { kind: 'frameSecret', payment: PAYMENT_FRAME_RULE });
    const cases: Array<[string, boolean | null]> = [
      ["<p>Pay</p><label>Card number <input name='cardnumber'></label>", true],
      ["<input type='password'>", true],
      ["<input autocomplete='username'>", true],
      ["<iframe src='https://js.stripe.com/v3/elements-inner-card'></iframe>", true],
      ["<iframe srcdoc=\"<input autocomplete='cc-csc'>\"></iframe>", true],
      ["<input type='email' autocomplete='email' placeholder='Your email'><button>Subscribe</button>", false],
      ["<textarea placeholder='Type a message'></textarea><button>Send</button>", false],
      ["<div role='button'>Sign in with Google</div>", false],
      ["<p>Ad</p><iframe src='https://ads.other.test/slot'></iframe>", null],
    ];
    for (const [body, found] of cases) {
      document.body.innerHTML = body;
      await framesLoad();
      expect(look(), body).toBe(found);
    }
  });

  it("answers whether a frame's own document shows what a screenshot blacks out or holds a card field, shown or not, as the debugger asks it of a frame another site's frame keeps in a closed shadow root", () => {
    const look = () => pageWorld(document, freshWorld(), { kind: 'holdsMaskedField', payment: PAYMENT_FRAME_RULE });
    // Elements marked data-box are drawn; the rest lay out no box, as display: none does.
    const cases: Array<[string, boolean]> = [
      ["<input type='password' data-box>", true],
      ["<input autocomplete='cc-number' data-box>", true],
      ["<iframe src='https://js.stripe.com/v3/elements-inner-card' data-box></iframe>", true],
      ["<p data-box>Pay by card</p><input autocomplete='cc-number' style='display:none'>", true],
      ["<p data-box>Pay by card</p><div style='display:none'><input name='cardnumber' placeholder='Card number'></div>", true],
      ["<p data-box>Notes</p><input type='password' style='display:none'>", false],
      ["<input autocomplete='username' data-box>", false],
      ["<input name='giftCardNumber' style='display:none'>", false],
      ["<p data-box>Ad</p><iframe src='https://ads.other.test/slot' data-box></iframe>", false],
    ];
    for (const [body, found] of cases) {
      document.body.innerHTML = body;
      layout();
      expect(look(), body).toBe(found);
    }
    // A card field in an open shadow root, not shown.
    document.body.innerHTML = '<div id="host"></div>';
    document.getElementById('host')!.attachShadow({ mode: 'open' }).innerHTML = "<input autocomplete='cc-csc' style='display:none'>";
    expect(look(), 'open root').toBe(true);
  });

  it("answers the frame owner at a listed frame's path while its address is still the one the read listed, for the debugger to name the frame it holds, and none once it moved", async () => {
    document.body.innerHTML = `
      <iframe id="ad" src="https://ads.other.test/banner"></iframe>
      <iframe id="panel" srcdoc="<p>Panel</p><iframe id='vault' src='https://vault.other.test/card'></iframe>"></iframe>`;
    await framesLoad();
    place(document.getElementById('ad')!, 0, 0, 300, 100);
    place(document.getElementById('panel')!, 0, 120, 300, 200);
    place(frameDoc('panel').getElementById('vault')!, 10, 10, 200, 40);
    const raw = snapshot(freshWorld());
    const ownerOf = (frame: RawFrame) => pageWorld(document, freshWorld(), { kind: 'frameOwner', path: frame.path, url: frame.url });
    const [ad, panel, vault] = raw.frames;
    expect(ownerOf(ad)).toBe(document.getElementById('ad'));
    expect(ownerOf(vault)).toBe(frameDoc('panel').getElementById('vault'));
    // A frame of the page's origin that moved only its address's fragment since the read, which commits no page.
    expect(ownerOf({ ...panel, url: `${panel.url}#view-7` })).toBe(document.getElementById('panel'));
    expect(ownerOf({ ...ad, url: `${ad.url}#view-7` })).toBe(document.getElementById('ad'));
    expect(ownerOf({ ...ad, url: `${ad.url}/other#view-7` })).toBeNull();
    // The page put another frame first: the path now names another address.
    document.body.insertAdjacentHTML('afterbegin', '<iframe src="https://chat.other.test/w"></iframe>');
    expect(ownerOf(ad)).toBeNull();
    expect(pageWorld(document, freshWorld(), { kind: 'frameOwner', path: [7], url: ad.url })).toBeNull();
  });

  it("starts no frame read once FRAME_READ_RULES.phaseMs has passed since its first, and lists the rest unread with their boxes", async () => {
    document.body.innerHTML = Array.from({ length: 6 }, (_, i) => `<iframe id="f${i}" srcdoc="<p>Plain ${i}</p>"></iframe>`).join('');
    await framesLoad();
    for (let i = 0; i < 6; i += 1) place(document.getElementById(`f${i}`)!, 0, i * 40, 300, 36);
    // Each look at the clock comes 0.7 s after the last.
    let clock = 0;
    const ticking = vi.spyOn(window.performance, 'now').mockImplementation(() => (clock += 700));
    try {
      const page = snapshot(freshWorld());
      expect(page.frames.map((f) => f.read)).toEqual([true, true, false, false, false, false]);
      expect(page.frames.every((f) => f.box.width === 300)).toBe(true);
    } finally {
      ticking.mockRestore();
    }
    expect(FRAME_READ_RULES.phaseMs).toBe(2_000);
  });

  it('lists each frame inside a same-origin frame it reads as a frame of its own, unread, with its box where the page draws it, and gives main every frame owner it found there', async () => {
    document.body.innerHTML = `<iframe id="panel" srcdoc="<p>Embedded account panel</p><iframe id='radios' src='https://other.test/radios'></iframe><iframe id='later' src='https://other.test/more'></iframe><iframe id='gone' src='https://other.test/gone'></iframe>"></iframe>`;
    await framesLoad();
    place(document.getElementById('panel')!, 20, 100, 400, 300);
    const inner = frameDoc('panel');
    place(inner.getElementById('radios')!, 10, 50, 200, 100);
    place(inner.getElementById('later')!, 10, 1000, 200, 100);
    place(inner.getElementById('gone')!, 0, 0, 0, 0);
    const page = snapshot(freshWorld());
    expect(page.frames.map(({ url, read, box, offscreen }) => ({ url, read, box, offscreen }))).toEqual([
      { url: 'about:srcdoc', read: true, box: { x: 20, y: 100, width: 400, height: 300 }, offscreen: false },
      { url: 'https://other.test/radios', read: false, box: { x: 30, y: 150, width: 200, height: 100 }, offscreen: false },
      { url: 'https://other.test/more', read: false, box: { x: 30, y: 1100, width: 200, height: 100 }, offscreen: true },
    ]);
    // Each in its own document's content: a frame inside the panel, in the panel's.
    expect(page.frames.map(({ at }) => at)).toEqual([{ x: 20, y: 100 }, { x: 10, y: 50 }, { x: 10, y: 1000 }]);
    expect(page.frames[0]).toMatchObject({ text: 'Embedded account panel', elements: [] });
    expect(page.nestedOwners).toEqual([
      { url: 'https://other.test/radios', visible: true, framed: true },
      { url: 'https://other.test/more', visible: false, framed: true },
      { url: 'https://other.test/gone', visible: false, framed: true },
    ]);
    // A frame it doesn't read lists nothing inside it.
    place(document.getElementById('panel')!, 20, 100, 400, 20);
    const small = snapshot(freshWorld());
    expect(small.frames.map(({ url, read }) => [url, read])).toEqual([['about:srcdoc', false]]);
    expect(small.nestedOwners).toEqual([]);
  });

  it("caps a frame's elements, in-view first, and its text", async () => {
    const buttons = Array.from({ length: 60 }, (_, i) => `<button>Button ${i + 1}</button>`).join('');
    document.body.innerHTML = `<iframe id="many" srcdoc="<p>${'word '.repeat(400)}</p>${buttons}"></iframe>`;
    await framesLoad();
    place(document.getElementById('many')!, 0, 0, 600, 400);
    frameDoc('many').querySelectorAll('button').forEach((el, i) => place(el, 10, i < 10 ? 2000 + i * 30 : (i - 10) * 10, 80, 8));
    const [frame] = snapshot(freshWorld()).frames;
    expect(frame.read).toBe(true);
    if (!frame.read) return;
    expect(frame.elements).toHaveLength(ELEMENTS_PER_FRAME);
    expect(frame.elements[0]).toEqual({ role: 'button', name: 'Button 11' });
    expect(frame.truncated).toBe(true);
    expect(frame.text).toHaveLength(TEXT_PER_FRAME);
  });

  it("reads no frame when asked for none, as a screenshot's labels are", async () => {
    document.body.innerHTML = '<iframe id="f" srcdoc="<p>Inside</p>"></iframe>';
    await framesLoad();
    place(document.getElementById('f')!, 0, 0, 300, 200);
    const page = pageWorld(document, freshWorld(), { kind: 'snapshot', maxText: 0, maxElements: 300, frames: null }) as RawSnapshot;
    expect(page.frames).toEqual([]);
    expect(page.frameOwners).toHaveLength(1);
  });

  it("follows the focus into a same-origin frame, so an editing key into its password field is refused; another site's frame can't be read", async () => {
    document.body.innerHTML = '<iframe id="login" srcdoc="<input id=\'pw\' type=\'password\'><input id=\'user\'>"></iframe><iframe id="other" src="https://pay.example.test/"></iframe>';
    await framesLoad();
    const world = freshWorld();
    (frameDoc('login').getElementById('pw') as HTMLInputElement).focus();
    document.getElementById('login')!.focus();
    expect(pageWorld(document, world, { kind: 'focusedSecret' })).toEqual({ secret: true, otherSite: false, sealed: false } satisfies FocusedSecret);
    (frameDoc('login').getElementById('user') as HTMLInputElement).focus();
    expect(pageWorld(document, world, { kind: 'focusedSecret' })).toEqual({ secret: false, otherSite: false, sealed: false });
    document.getElementById('other')!.focus();
    expect(pageWorld(document, world, { kind: 'focusedSecret' })).toEqual({ secret: false, otherSite: true, sealed: false });
    // The frame the debugger then reads the focus in: the owner of the one this world can't read, and none while the focus is in reach.
    expect(pageWorld(document, world, { kind: 'focusedFrame' })).toBe(document.getElementById('other'));
    (frameDoc('login').getElementById('user') as HTMLInputElement).focus();
    document.getElementById('login')!.focus();
    expect(pageWorld(document, world, { kind: 'focusedFrame' })).toBeNull();
  });

  it('answers the text entry a type with focused true types into: a text, search, email, url, tel or number input, a textarea or an editor that is not secret, in the page or a same-origin frame', async () => {
    document.body.innerHTML = `
      <input id="text"><input id="odd" type="nonsense"><input id="search" type="search"><input id="email" type="email">
      <input id="url" type="url"><input id="tel" type="tel"><input id="number" type="number"><textarea id="note"></textarea>
      <div id="editor" contenteditable></div><x-editor id="custom" contenteditable="plaintext-only" tabindex="0"></x-editor>
      <input id="pw" type="password"><input id="otp" autocomplete="one-time-code"><input id="card" autocomplete="cc-number">
      <div id="card-editor" contenteditable autocomplete="cc-number"></div>
      <input id="card-hint" placeholder="Card number"><input id="card-name" name="cardnumber"><input id="cvc" aria-label="CVC">
      <input id="fixed" readonly value="Fixed"><textarea id="fixed-note" readonly></textarea>
      <input id="date" type="date"><input id="box" type="checkbox"><input id="range" type="range"><button id="go">Go</button>
      <select id="pick"><option>A</option></select><a id="link" href="/x">Link</a>
      <iframe id="form" srcdoc="<input id='inner' type='email'><input id='innerpw' type='password'>"></iframe>
      <iframe id="whole" srcdoc="<body contenteditable='true'>draft</body>"></iframe>
      <iframe id="plain" srcdoc="<p>Nothing to type into</p>"></iframe>`;
    await framesLoad();
    const world = freshWorld();
    const entry = () => pageWorld(document, world, { kind: 'focusedEntry' });
    for (const id of ['text', 'odd', 'search', 'email', 'url', 'tel', 'number', 'note', 'editor', 'custom']) {
      (document.getElementById(id) as HTMLElement).focus();
      expect(entry(), id).toBe(document.getElementById(id));
    }
    for (const id of ['pw', 'otp', 'card', 'card-editor', 'card-hint', 'card-name', 'cvc', 'fixed', 'fixed-note', 'date', 'box', 'range', 'go', 'pick', 'link']) {
      (document.getElementById(id) as HTMLElement).focus();
      expect(entry(), id).toBeNull();
    }
    (document.activeElement as HTMLElement).blur();
    expect(entry(), 'nothing focused').toBeNull();
    // Inside a same-origin frame: its field, never its password field.
    (frameDoc('form').getElementById('inner') as HTMLInputElement).focus();
    document.getElementById('form')!.focus();
    expect(entry()).toBe(frameDoc('form').getElementById('inner'));
    (frameDoc('form').getElementById('innerpw') as HTMLInputElement).focus();
    document.getElementById('form')!.focus();
    expect(entry()).toBeNull();
    // A frame whose whole document is an editor types into its body; a frame with none takes no typing.
    document.getElementById('whole')!.focus();
    expect(entry()).toBe(frameDoc('whole').body);
    document.getElementById('plain')!.focus();
    expect(entry()).toBeNull();
  });

  it('says a type with focused true finds the focus on a field the page names for a card, by its name, id, label or placeholder, in the page or a same-origin frame, so the type is refused as a secret field', async () => {
    document.body.innerHTML = `
      <input id="hint" placeholder="Card number"><input id="name" name="cardnumber"><input id="cvc" aria-label="CVC">
      <input id="code" name="security_code"><input id="email" type="email" aria-label="Email"><button id="go">Go</button>
      <iframe id="form" srcdoc="<input id='inner-card' placeholder='Card number'><input id='inner-name' aria-label='Name'>"></iframe>`;
    await framesLoad();
    const world = freshWorld();
    const typing = () => pageWorld(document, world, { kind: 'focusedTyping' }) as FocusedTyping;
    for (const id of ['hint', 'name', 'cvc', 'code']) {
      (document.getElementById(id) as HTMLElement).focus();
      expect(typing().cardNamed, id).toBe(true);
    }
    for (const id of ['email', 'go']) {
      (document.getElementById(id) as HTMLElement).focus();
      expect(typing().cardNamed, id).toBe(false);
    }
    (frameDoc('form').getElementById('inner-card') as HTMLInputElement).focus();
    document.getElementById('form')!.focus();
    expect(typing()).toEqual({ cardNamed: true, inControl: false } satisfies FocusedTyping);
    (frameDoc('form').getElementById('inner-name') as HTMLInputElement).focus();
    document.getElementById('form')!.focus();
    expect(typing()).toEqual({ cardNamed: false, inControl: false });
  });

  /* page.json's card-field examples (anton's tests/fixtures/browser_contract,
     copied byte for byte into __fixtures__/browser-contract): values of a
     field's name, id, aria-label, placeholder or label text that name it
     for a card, or don't, a field named for one only by two of them
     together, a field's type with its name and label text (a checkbox
     or a radio the rule never names), a field's tag with its name,
     placeholder and label text (a textarea the rule never names), and a
     field's tag, type, name, id, maxlength and label text (a field named
     pan that the browser holds to a maxlength no card's number fits), with
     the other fields of its form where form_fields lists them. Each field
     below carries the values one example gives it, its type and maxlength
     attributes like the rest, its labels and aria-labelledby as one text or
     as a list of texts, one for each label or element in order, and is the
     element its tag names, an input when the example names none, in a form
     of its own with the other fields of its form. */
  type CardFieldAttributes = Record<string, string | string[]>;
  interface CardFormField {
    tag?: string;
    attributes: Record<string, string>;
  }
  interface CardFieldExample {
    card_named: boolean;
    tag?: string;
    values?: string[];
    attributes?: CardFieldAttributes;
    form_fields?: CardFormField[];
  }
  interface CardField {
    tag: string;
    attributes: CardFieldAttributes;
    formFields: CardFormField[];
    cardNamed: boolean;
  }
  /* page.json's card-field examples. */
  const cardFieldExamples = (): CardFieldExample[] => {
    const page = JSON.parse(readFileSync(path.resolve(__dirname, '__fixtures__/browser-contract/page.json'), 'utf-8')) as FixtureFile;
    return Object.values(page.examples)
      .filter((example) => example.kind === 'classification' && example.where.startsWith("a field's"))
      .map((example) => example.body as CardFieldExample);
  };
  /* The fields page.json's examples give: each of an example's values in
     the attributes `placed` puts it in, and an example's attributes
     together. */
  const cardFields = (placed: (value: string, index: number) => CardFieldAttributes[]): CardField[] =>
    cardFieldExamples().flatMap((body) => {
      const placedFields = (body.values ?? []).flatMap(placed).map((attributes) => ({ attributes, formFields: [] }));
      const fields = [...placedFields, ...(body.attributes ? [{ attributes: body.attributes, formFields: body.form_fields ?? [] }] : [])];
      return fields.map(({ attributes, formFields }) => ({ tag: body.tag ?? 'input', attributes, formFields, cardNamed: body.card_named }));
    });
  /* Each value in each attribute alone. */
  const inEachAttribute = (value: string) => CARD_FIELD_ATTRIBUTES.map((attr) => ({ [attr]: value }));
  /* The input types a type with focused true types into as a text entry,
     as the page's world reads them (TEXT_ENTRY_INPUTS). */
  const ENTRY_TYPES = ['text', 'search', 'email', 'url', 'tel', 'number'];
  /* Each value once, in the attributes in turn. */
  const inOneAttribute = (value: string, index: number) => [{ [CARD_FIELD_ATTRIBUTES[index % CARD_FIELD_ATTRIBUTES.length]]: value }];
  const describeField = (attributes: CardFieldAttributes) => Object.entries(attributes).map(([attr, value]) => `${attr}=${JSON.stringify(value)}`).join(' ');
  /* The nodes that give `field` an example's values in its own document:
     each attribute set on it as written, its type and maxlength among them,
     and the two texts page.json's rule reads besides them, which are no
     attributes: `labels` as the text of a label, one whose for attribute
     names the field when it has an id and one around it otherwise, a label
     for each text of a list, in order, each naming the field's id; and
     `aria-labelledby` as the text of a span the field's aria-labelledby
     names, a span for each text of a list, named in order. A label goes
     around a field with an id in no example, since happy-dom's `labels`
     lists such a label once more on each read, where a browser lists it
     once, and a field sits in one label at most, so a list of labels
     names a field with an id. All of them sit in a form of their own, with
     an element for each of `formFields`, its attributes set as written. */
  const namedField = (field: HTMLElement, attributes: CardFieldAttributes, formFields: CardFormField[] = []): Node[] => {
    const d = field.ownerDocument;
    const form = d.createElement('form');
    form.append(...namedNodes(field, attributes), ...formFields.map(({ tag = 'input', attributes: given }) => {
      const other = d.createElement(tag);
      for (const [attr, value] of Object.entries(given)) other.setAttribute(attr, value);
      return other;
    }));
    return [form];
  };
  /* The nodes namedField puts in its form. */
  const namedNodes = (field: HTMLElement, attributes: CardFieldAttributes): Node[] => {
    const d = field.ownerDocument;
    const named: Node[] = [];
    let labelTexts: string[] | null = null;
    for (const [attr, value] of Object.entries(attributes)) {
      const texts = typeof value === 'string' ? [value] : value;
      if (attr === 'labels') {
        labelTexts = texts;
      } else if (attr === 'aria-labelledby') {
        const spans = texts.map((text, at) => {
          const span = d.createElement('span');
          span.id = `card-field-label-${at}`;
          span.textContent = text;
          return span;
        });
        named.push(...spans);
        field.setAttribute('aria-labelledby', spans.map((span) => span.id).join(' '));
      } else if (typeof value === 'string') {
        field.setAttribute(attr, value);
      } else {
        throw new Error(`page.json gives ${attr} as a list, which no attribute takes`);
      }
    }
    if (labelTexts === null) return [field, ...named];
    if (!field.id) {
      if (labelTexts.length > 1) throw new Error('a field with several labels needs an id for them to name');
      const label = d.createElement('label');
      label.append(labelTexts[0], ' ', field);
      return [label, ...named];
    }
    const labels = labelTexts.map((text) => {
      const label = d.createElement('label');
      label.htmlFor = field.id;
      label.append(text);
      return label;
    });
    return [...labels, field, ...named];
  };

  it("reads a field's label text and the text its aria-labelledby names, in the field's own root, for the card rule, leaving out the field's own text, so a field labeled for a card's number is a secret field, and one labeled for a gift card's number or a security code the page sent is not", () => {
    document.body.innerHTML = `
      <label for="cc">Credit card number</label><input data-box id="cc" name="creditcard" value="4111111111111111">
      <label for="gift">Gift card number</label><input data-box id="gift" name="giftcard" value="6006 1234">
      <label>Enter the security code we sent <input data-box name="code" value="482913"></label>
      <span id="ccn-label">Card number</span><input data-box id="ccn" name="ccn" aria-labelledby="ccn-label" value="4000056655665556">
      <label>Pay with <select data-box name="tender"><option>Credit card number</option><option selected>Store credit</option></select></label>
      <textarea data-box id="note" name="note" aria-labelledby="note">Card security code</textarea>
      <div id="host"></div>`;
    const root = document.getElementById('host')!.attachShadow({ mode: 'open' });
    root.innerHTML = '<span id="shadow-label">Card number</span><input id="shadow-ccn" aria-label="Shadow field" aria-labelledby="shadow-label" value="5555555555554444">';
    layout();
    place(root.getElementById('shadow-ccn')!, 10, 400, 100, 20);
    const page = snapshot(freshWorld());
    expect(page.elements.map((e) => [e.name, e.value_hidden === true])).toEqual([
      ['Credit card number', true],
      ['Gift card number', false],
      ['Enter the security code we sent', false],
      ['Card number', true],
      // Its options sit inside its label, and name no card.
      ['Pay with', false],
      // Its aria-labelledby names the field itself, whose text adds nothing.
      ['Card security code', false],
      // Its aria-labelledby names a span in its own shadow root.
      ['Shadow field', true],
    ]);
    expect(page.elements.find((e) => e.name === 'Pay with')).toMatchObject({ role: 'combobox', value: 'Store credit', options: ['Credit card number', 'Store credit'] });
    expect(JSON.stringify(page)).not.toMatch(/4111111111111111|4000056655665556|5555555555554444/);
    expect(secretBoxes().secrets).toHaveLength(3);
  });

  it("finds the elements a field's aria-labelledby names in its own shadow root first, else in the page's document, for its name and for the card rule alike", () => {
    document.body.innerHTML = '<span id="page-label">Card number</span><div id="outside"></div><div id="inside"></div><div id="both"></div>';
    const shadow = (id: string, html: string) => {
      const root = document.getElementById(id)!.attachShadow({ mode: 'open' });
      root.innerHTML = html;
      place(root.querySelector('input')!, 10, 10, 100, 20);
    };
    // Its label sits in the page's document, outside its root.
    shadow('outside', '<input aria-labelledby="page-label" value="4111111111111111">');
    // Its label sits in its own root, which the page's document can't find.
    shadow('inside', '<span id="own-label">Card security code</span><input aria-labelledby="own-label" value="737">');
    // Both hold an element of that id; its own root's names a gift card.
    shadow('both', '<span id="page-label">Gift card number</span><input aria-labelledby="page-label" value="6006 1234">');
    const page = snapshot(freshWorld());
    expect(page.elements.map((e) => [e.name, e.value_hidden === true])).toEqual([
      ['Card number', true],
      ['Card security code', true],
      ['Gift card number', false],
    ]);
    expect(JSON.stringify(page)).not.toMatch(/4111111111111111|737/);
  });

  it("finds the elements aria-labelledby names for a field in an open shadow root of a same-origin frame in that frame's document, as the frame's own world does", async () => {
    document.body.innerHTML = '<iframe id="pay" srcdoc="<p>Pay</p>"></iframe><iframe id="promo" srcdoc="<p>Offers</p>"></iframe>';
    await framesLoad();
    const fieldIn = (id: string, label: string): HTMLInputElement => {
      const inner = frameDoc(id);
      inner.body.innerHTML = `<span id="lbl">${label}</span><div id="host"></div>`;
      const root = inner.getElementById('host')!.attachShadow({ mode: 'open' });
      root.innerHTML = '<input aria-labelledby="lbl">';
      const field = root.querySelector('input')!;
      place(field, 10, 10, 100, 20);
      return field;
    };
    const card = fieldIn('pay', 'Card number');
    fieldIn('promo', 'Promo code');
    place(document.getElementById('pay')!, 10, 10, 400, 200);
    place(document.getElementById('promo')!, 10, 220, 400, 200);
    const frames = snapshot(freshWorld()).frames;
    // The card field marks its frame secret, so it is never read; the promo field is named by its label.
    expect(frames.map((frame) => [frame.read, frame.secret])).toEqual([[false, true], [true, false]]);
    expect(frames[1].read && frames[1].elements.map((el) => el.name)).toEqual(['Promo code']);
    // A type with focused true there: the page's world, from the frame's document as deepActive reaches it, and the frame's own world.
    card.focus();
    const typing = (top: Document, from?: Document) => (pageWorld(top, freshWorld(), { kind: 'focusedTyping' }, from) as FocusedTyping).cardNamed;
    expect([typing(document, frameDoc('pay')), typing(frameDoc('pay'))]).toEqual([true, true]);
  });

  it("never names a checkbox, a radio or another input a person types no card into for a card, whatever its label says, and names a tel input", () => {
    document.body.innerHTML = `
      <label><input data-box type="checkbox" name="save"> Save my card number for next time</label>
      <label><input data-box type="RADIO" name="payment_method" value="card"> Card number</label>
      <label><input data-box type="hidden" name="card_number" value="4111111111111111"> </label>
      <label><input data-box type="tel" name="cardnumber" value="4000056655665556"> Card</label>
      <label><input data-box type="week" name="card_no" value="5555555555554444"> Card</label>
      <label>Card number <select data-box name="card"><option>Visa</option></select></label>`;
    layout();
    const page = snapshot(freshWorld());
    expect(page.elements.map((e) => [e.role, e.value_hidden === true])).toEqual([
      ['checkbox', false],
      ['radio', false],
      ['textbox', true],
      // A type the browser doesn't know reads as text.
      ['textbox', true],
      ['combobox', true],
    ]);
    expect(JSON.stringify(page)).not.toMatch(/4000056655665556|5555555555554444/);
    expect(secretBoxes().secrets).toHaveLength(3);
  });

  it("names a field for a card by page.json's one rule, each value in each attribute alone and two attributes together, so a type with focused true finds it card-named and no text entry", () => {
    // page.json as anton holds it: 73 card-field examples, 40 of them card-named.
    const examples = cardFieldExamples();
    expect([examples.length, examples.filter((example) => example.card_named).length]).toEqual([78, 41]);
    const fields = cardFields(inEachAttribute);
    expect(fields.filter((f) => f.cardNamed).length).toBeGreaterThan(fields.length / 3);
    expect(fields.some((f) => !f.cardNamed)).toBe(true);
    expect(fields.some((f) => f.attributes.type === 'checkbox' && !f.cardNamed)).toBe(true);
    expect(fields.some((f) => f.tag === 'textarea' && f.attributes.name === 'card_number' && !f.cardNamed)).toBe(true);
    const world = freshWorld();
    const wrong: string[] = [];
    for (const { tag, attributes, formFields, cardNamed } of fields) {
      const field = document.createElement(tag);
      document.body.replaceChildren(...namedField(field, attributes, formFields));
      field.focus();
      const typing = pageWorld(document, world, { kind: 'focusedTyping' }) as FocusedTyping;
      const entry = pageWorld(document, world, { kind: 'focusedEntry' });
      // A checkbox, a radio or a password takes no text as an entry, card-named or not.
      const takesText = !cardNamed && ENTRY_TYPES.includes(typeof attributes.type === 'string' ? attributes.type.toLowerCase() : 'text');
      if (typing.cardNamed !== cardNamed || (entry !== null) !== takesText) {
        wrong.push(`<${tag}> ${describeField(attributes)}: card-named ${typing.cardNamed}, text entry ${entry !== null}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it('never reads a same-origin frame that holds a field page.json names for a card, and reads one whose field it names for none, unless that field is a password field', async () => {
    const fields = cardFields(inOneAttribute);
    // Thirty frames to a row, each 33 by 33 (over frame_min_read_px either way), all in view, so a read takes 22 rows.
    const perRead = 30 * Math.floor(768 / 34);
    expect([window.innerWidth, window.innerHeight]).toEqual([1024, 768]);
    expect(30 * 34).toBeLessThanOrEqual(1024);
    expect(33).toBeGreaterThanOrEqual(FRAME_MIN_READ_PX);
    expect(fields.length).toBeGreaterThan(perRead);
    // A password field is a secret field whatever the card rule says, so its frame stays unread too.
    const secret = ({ attributes, cardNamed }: CardField) => cardNamed || attributes.type === 'password';
    expect(fields.some((field) => !field.cardNamed && secret(field))).toBe(true);
    const wrong: string[] = [];
    for (let from = 0; from < fields.length; from += perRead) {
      const batch = fields.slice(from, from + perRead);
      document.body.innerHTML = batch.map((_, i) => `<iframe id="card-${i}" srcdoc="<p></p>"></iframe>`).join('');
      await framesLoad();
      batch.forEach(({ tag, attributes, formFields }, i) => {
        const inner = frameDoc(`card-${i}`);
        const field = inner.createElement(tag);
        field.id = 'field';
        inner.body.replaceChildren(...namedField(field, attributes, formFields));
        place(document.getElementById(`card-${i}`)!, (i % 30) * 34, Math.floor(i / 30) * 34, 33, 33);
      });
      // A read of every frame, however long it takes: the frames phase has its own test.
      const page = pageWorld(document, freshWorld(), { kind: 'snapshot', maxText: 3000, maxElements: 300, frames: { ...FRAME_READ_RULES, phaseMs: 120_000 } }) as RawSnapshot;
      expect(page.frames).toHaveLength(batch.length);
      wrong.push(...batch
        .filter((field, i) => page.frames[i].read === secret(field))
        .map((field) => `<${field.tag}> ${describeField(field.attributes)}: ${secret(field) ? 'secret, yet its frame was read' : 'named for no card, yet its frame was left unread'}`));
    }
    expect(wrong).toEqual([]);
  }, 120_000);

  it('lists every frame unread, and reads none, when the read asks for no frame reads, as the hand-over watch reads the page', async () => {
    document.body.innerHTML = `<iframe id="form" srcdoc="<p>Get the weekly digest.</p><button>Subscribe</button>"></iframe>`;
    await framesLoad();
    place(document.getElementById('form')!, 10, 10, 400, 200);
    const world = freshWorld();
    expect(snapshot(world).frames.map((frame) => frame.read)).toEqual([true]);
    const watched = pageWorld(document, world, { kind: 'snapshot', maxText: 0, maxElements: 300, frames: { ...FRAME_READ_RULES, read: 0 } }) as RawSnapshot;
    expect(watched.frames).toEqual([{ url: 'about:srcdoc', read: false, box: { x: 10, y: 10, width: 400, height: 200 }, at: { x: 10, y: 10 }, offscreen: false, secret: false, path: [0] }]);
    expect(JSON.stringify(watched)).not.toMatch(/weekly digest|Subscribe/);
  });

  it('finds what a screenshot must hide: secret fields in the page, its open shadow roots and its same-origin frames, payment frames by address, and every frame from another site', async () => {
    document.body.innerHTML = `
      <input id="pw" type="password">
      <div id="host"></div>
      <iframe id="form" style="border: 2px solid black; padding: 3px" srcdoc="<input id='otp' autocomplete='one-time-code'>"></iframe>
      <iframe id="pay" src="https://js.stripe.com/v3/elements-inner-card"></iframe>
      <iframe id="ads" src="https://ads.example.test/"></iframe>`;
    const root = document.getElementById('host')!.attachShadow({ mode: 'open' });
    root.innerHTML = '<input id="card" autocomplete="cc-number">';
    await framesLoad();
    place(document.getElementById('pw')!, 10, 10, 100, 20);
    place(root.getElementById('card')!, 10, 40, 100, 20);
    place(document.getElementById('form')!, 50, 200, 300, 100);
    place(frameDoc('form').getElementById('otp')!, 5, 5, 80, 20);
    place(document.getElementById('pay')!, 10, 320, 300, 40);
    place(document.getElementById('ads')!, 10, 400, 300, 250);
    const found = secretBoxes();
    expect(found.secrets).toEqual([
      { x: 10, y: 10, width: 100, height: 20 },
      { x: 10, y: 40, width: 100, height: 20 },
      { x: 60, y: 210, width: 80, height: 20 },
    ]);
    expect(found.paymentFrames).toEqual([{ x: 10, y: 320, width: 300, height: 40 }]);
    expect(found.otherSiteFrames).toEqual([{ x: 10, y: 320, width: 300, height: 40 }, { x: 10, y: 400, width: 300, height: 250 }]);
    expect(found.owners).toBe(3);
    // A screenshot blacks out the secret fields and the payment frame; what the frames hold is the debugger's to read.
    expect(screenshotMasks(found)).toEqual([...found.secrets, ...found.paymentFrames]);
  });

  it("places a same-origin frame's secret field where the frame draws it, at twice or half its size, and blacks out whole one a transform or an offset path turns", async () => {
    const frame = (id: string, style = '') => `<iframe id="${id}" style="border: 0; ${style}" srcdoc="<input id='pw' type='password'>"></iframe>`;
    // An offset path turns a frame while its transform, rotate and scale stay none: its own, or one on an element it is drawn in.
    document.body.innerHTML = [frame('twice'), frame('half'), frame('turned'), frame('along', "offset-path: path('M 600 90 L 700 90'); offset-rotate: 30deg"),
      `<div style="offset-path: path('M 600 290 L 700 290'); offset-rotate: 30deg">${frame('inside')}</div>`].join('');
    await framesLoad();
    // Each frame is laid out 200 by 100 and drawn as its box says.
    const drawn: Record<string, [number, number, number, number]> = {
      twice: [0, 0, 400, 200], half: [0, 300, 100, 50], turned: [200, 400, 220, 120], along: [450, 0, 260, 180], inside: [450, 200, 260, 180],
    };
    for (const [id, [x, y, width, height]] of Object.entries(drawn)) {
      const frame = document.getElementById(id)!;
      place(frame, x, y, width, height);
      Object.defineProperty(frame, 'offsetWidth', { configurable: true, value: 200 });
      Object.defineProperty(frame, 'offsetHeight', { configurable: true, value: 100 });
      place(frameDoc(id).getElementById('pw')!, 10, 20, 50, 10);
    }
    document.getElementById('turned')!.style.transform = 'matrix(0.98, 0.17, -0.17, 0.98, 0, 0)';
    expect(secretBoxes().secrets).toEqual([
      { x: 20, y: 40, width: 100, height: 20 },
      { x: 5, y: 310, width: 25, height: 5 },
      { x: 200, y: 400, width: 220, height: 120 },
      { x: 450, y: 0, width: 260, height: 180 },
      { x: 450, y: 200, width: 260, height: 180 },
    ]);
  });

  it('blacks out the copy -webkit-box-reflect draws of a secret field, scaled as drawn, from the field, an element it is drawn in, or both, and every copy of a frame whole', async () => {
    document.body.innerHTML = `
      <div id="below" style="-webkit-box-reflect: below 20px"><input id="card" autocomplete="cc-number"></div>
      <input id="pw" type="password" style="-webkit-box-reflect: right 10%">
      <div id="above" style="-webkit-box-reflect: above 5px"><div id="left" style="-webkit-box-reflect: left 0px"><input id="otp" autocomplete="one-time-code"></div></div>
      <div id="framed" style="-webkit-box-reflect: below 10px"><iframe id="form" style="border: 0" srcdoc="<div id='inner' style='-webkit-box-reflect: below 4px'><input id='pw' type='password'></div>"></iframe></div>
      <iframe id="ads" src="https://ads.example.test/" style="-webkit-box-reflect: right 0px"></iframe>`;
    await framesLoad();
    // Laid out 95 by 20 and drawn at twice that, so its 20 px offset draws 40.
    place(document.getElementById('below')!, 0, 0, 190, 40);
    Object.defineProperty(document.getElementById('below')!, 'offsetWidth', { configurable: true, value: 95 });
    Object.defineProperty(document.getElementById('below')!, 'offsetHeight', { configurable: true, value: 20 });
    place(document.getElementById('card')!, 0, 0, 190, 40);
    place(document.getElementById('pw')!, 300, 0, 100, 20);
    place(document.getElementById('above')!, 0, 200, 200, 100);
    place(document.getElementById('left')!, 50, 220, 100, 40);
    place(document.getElementById('otp')!, 60, 230, 50, 20);
    place(document.getElementById('framed')!, 0, 400, 200, 100);
    place(document.getElementById('form')!, 0, 400, 200, 100);
    place(frameDoc('form').getElementById('inner')!, 0, 0, 200, 30);
    place(frameDoc('form').getElementById('pw')!, 10, 5, 50, 20);
    place(document.getElementById('ads')!, 300, 400, 300, 50);
    const found = secretBoxes();
    expect(found.secrets).toEqual([
      // Its copy starts 40 px below its box: the 20 px offset, drawn at twice its size.
      { x: 0, y: 0, width: 190, height: 40 }, { x: 0, y: 80, width: 190, height: 40 },
      // 10% of its 100 px width beyond its right edge.
      { x: 300, y: 0, width: 100, height: 20 }, { x: 410, y: 0, width: 100, height: 20 },
      // Left of its inner box's left edge, above its outer box's top edge, and the outer's copy of the inner's copy.
      { x: 60, y: 230, width: 50, height: 20 }, { x: -10, y: 230, width: 50, height: 20 }, { x: 60, y: 145, width: 50, height: 20 }, { x: -10, y: 145, width: 50, height: 20 },
      // In a same-origin frame, its copy placed through the frame as the field is.
      { x: 10, y: 405, width: 50, height: 20 }, { x: 10, y: 439, width: 50, height: 20 },
    ]);
    // The frames' copies, whole: the same-origin one under its reflected parent, and another site's.
    expect(found.mirroredFrames).toEqual([{ x: 0, y: 510, width: 200, height: 100 }, { x: 600, y: 400, width: 300, height: 50 }]);
    expect(found.otherSiteFrames).toEqual([{ x: 300, y: 400, width: 300, height: 50 }]);
    // Every screenshot blacks out the frames' copies, whatever its read of the frames finds.
    expect(screenshotMasks(found)).toEqual([...found.secrets, ...found.mirroredFrames]);
  });

  it('blacks out the whole view for a reflected secret field whose copy it can\'t place: under a turned reflection, at an offset it can\'t read, or past MAX_MIRRORS copies', async () => {
    const view = { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight };
    const cases: Array<[string, string]> = [
      ['turned', '<div id="r" style="transform: rotate(10deg); -webkit-box-reflect: below 0px"><input id="pw" type="password"></div>'],
      ['unread offset', '<div id="r" style="-webkit-box-reflect: below calc(10px + 5%)"><input id="pw" type="password"></div>'],
      ['six deep', `${'<div style="-webkit-box-reflect: below 0px">'.repeat(6)}<input id="pw" type="password">${'</div>'.repeat(6)}`],
    ];
    for (const [name, html] of cases) {
      document.body.innerHTML = html;
      document.querySelectorAll('div').forEach((el) => place(el, 0, 0, 200, 40));
      place(document.getElementById('pw')!, 10, 10, 100, 20);
      expect(secretBoxes().secrets, name).toEqual([{ x: 10, y: 10, width: 100, height: 20 }, view]);
    }
    // Five deep, 31 copies, each placed.
    document.body.innerHTML = `${'<div style="-webkit-box-reflect: below 0px">'.repeat(5)}<input id="pw" type="password">${'</div>'.repeat(5)}`;
    document.querySelectorAll('div').forEach((el) => place(el, 0, 0, 200, 40));
    place(document.getElementById('pw')!, 10, 10, 100, 20);
    expect(secretBoxes().secrets).toHaveLength(32);
  });

  it("counts the frame owners in every document it searches, and masks a same-origin frame past its depth as one it can't search", async () => {
    document.body.innerHTML = `
      <iframe id="outer" srcdoc="<iframe id='mid' srcdoc='<p>Deep</p>'></iframe>"></iframe>
      <svg><iframe></iframe></svg>
      <embed id="emb" src="https://shop.other.test/buy" type="text/html">`;
    await framesLoad();
    await framesLoad();
    place(document.getElementById('outer')!, 10, 10, 300, 100);
    place(frameDoc('outer').getElementById('mid')!, 5, 5, 50, 20);
    place(document.getElementById('emb')!, 10, 120, 300, 100);
    const found = secretBoxes(1);
    // The two iframes; an SVG element named iframe and an embed hold no frame it can count.
    expect(found.owners).toBe(2);
    expect(found.otherSiteFrames).toEqual([{ x: 15, y: 15, width: 50, height: 20 }, { x: 10, y: 120, width: 300, height: 100 }]);
  });

  it("leaves out of the frames it can't enter an object showing an image, which holds no frame, and keeps an object showing another site's page and an embed, which may", () => {
    document.body.innerHTML = `
      <object id="img" data="https://shop.other.test/logo.png" type="image/png"></object>
      <object id="page" data="https://shop.other.test/buy" type="text/html"></object>
      <embed id="emb" src="https://shop.other.test/buy" type="text/html">
      <iframe id="ads" src="https://ads.example.test/"></iframe>`;
    // The object showing a page has a window, whose document this world can't read.
    Object.defineProperty(document.getElementById('page')!, 'contentWindow', { configurable: true, value: {} });
    place(document.getElementById('img')!, 10, 10, 120, 40);
    place(document.getElementById('page')!, 10, 60, 300, 100);
    place(document.getElementById('emb')!, 10, 170, 300, 100);
    place(document.getElementById('ads')!, 10, 280, 300, 100);
    const found = secretBoxes();
    expect(found.otherSiteFrames).toEqual([{ x: 10, y: 60, width: 300, height: 100 }, { x: 10, y: 170, width: 300, height: 100 }, { x: 10, y: 280, width: 300, height: 100 }]);
    expect(found.owners).toBe(2);
  });

  it("enters the closed shadow roots the debugger hands it in every walk of the document, so a card field kept in one is blacked out, marks its frame secret and holds a mask, and none is found without them", () => {
    document.body.innerHTML = '<p>Donate</p><div id="host"></div><x-pay id="pay"></x-pay>';
    const root = document.getElementById('host')!.attachShadow({ mode: 'closed' });
    // A card field in a closed root, a closed root inside it, and one holding a payment provider's frame.
    root.innerHTML = '<label>Amount <input id="amount"></label><input id="card" autocomplete="cc-number"><div id="inner"></div>';
    const inner = root.getElementById('inner')!.attachShadow({ mode: 'closed' });
    inner.innerHTML = '<input id="cvc" name="cvc">';
    const pay = document.getElementById('pay')!.attachShadow({ mode: 'closed' });
    pay.innerHTML = '<iframe id="stripe" src="https://js.stripe.com/v3/elements-inner-card"></iframe>';
    place(root.getElementById('card')!, 10, 40, 200, 30);
    place(inner.getElementById('cvc')!, 220, 40, 60, 30);
    place(pay.getElementById('stripe')!, 10, 100, 300, 40);
    const payment = PAYMENT_FRAME_RULE;
    const read = (request: Parameters<typeof pageWorld>[2], handed: Node[] = []) => pageWorld(document, freshWorld(), request, undefined, handed);
    const roots = [root, inner, pay];
    // Without the roots, the world finds nothing there.
    expect(read({ kind: 'secretBoxes', payment, depth: 0 })).toMatchObject({ secrets: [], paymentFrames: [], owners: 0 });
    expect(read({ kind: 'frameSecret', payment })).toBe(false);
    expect(read({ kind: 'holdsMaskedField', payment })).toBe(false);
    // Handed them, it walks into each as into an open one.
    expect(read({ kind: 'secretBoxes', payment, depth: 0 }, roots)).toMatchObject({
      secrets: [{ x: 10, y: 40, width: 200, height: 30 }, { x: 220, y: 40, width: 60, height: 30 }],
      paymentFrames: [{ x: 10, y: 100, width: 300, height: 40 }],
      owners: 1,
    });
    expect(read({ kind: 'frameSecret', payment }, roots)).toBe(true);
    expect(read({ kind: 'frameSecret', payment }, [inner])).toBe(false);
    expect(read({ kind: 'holdsMaskedField', payment }, [root])).toBe(true);
    // The document it answers is the one the debugger describes to find the roots.
    expect(read({ kind: 'document' })).toBe(document);
    // From its source text too, as the debugger calls it: no root to start from, then the roots.
    const fromSource = new Function(`return ${pageWorldFunction({ kind: 'secretBoxes', payment, depth: 0 })}`)() as (from: undefined, ...handed: Node[]) => FoundSecrets;
    expect(fromSource(undefined, ...roots).secrets).toHaveLength(2);
    expect(fromSource(undefined).secrets).toEqual([]);
  });
});

describe('the page answer', () => {
  const raw = (over: Partial<RawSnapshot>): RawSnapshot => ({
    url: 'https://news.example.test/article', title: 'Article', scroll: { y: 0, height: 900, viewport: 800 }, elements: [],
    text: '', truncated: false, frameOwners: [], nestedOwners: [], frames: [], unlisted: [], boxes: [], viewport: { width: 1600, height: 800 },
    focus: { on: { kind: 'none' }, sealed: false }, ...over,
  });

  it("says what holds the focus from the world's view alone where the focus can't go on into a closed shadow root, and else from where the debugger found it: inside a closed root, a node the read doesn't list, or the same frame; in a frame there, a frame it doesn't list; left out when the debugger couldn't say", () => {
    const element: FocusOn = { kind: 'element', element: 4 };
    const frame: FocusOn = { kind: 'frame', frame: 2 };
    const none: FocusOn = { kind: 'none' };
    const unlisted: FocusOn = { kind: 'unlisted', picks: false };
    // Inside a closed root, a node the world can't see: it may pick.
    const sealedNode: FocusOn = { kind: 'unlisted', picks: true };
    const places: Array<FocusPlace | null> = [null, 'outside', 'closed root', 'frame'];
    const of = (on: FocusOn, sealed: boolean) => places.map((place) => focusOnOf({ on, sealed }, place && { place, frames: [] }, []) ?? 'left out');
    // Nothing there may keep a closed root: the world's view, whatever the debugger said, or if it said nothing.
    for (const on of [element, frame, none, unlisted, { kind: 'frame', frame: null } as FocusOn]) expect(of(on, false)).toEqual([on, on, on, on]);
    // A host that may keep one: a listed element, the page's body, a node it doesn't list.
    for (const on of [element, none, unlisted]) {
      expect(of(on, true)).toEqual(['left out', on, sealedNode, { kind: 'frame', frame: null }]);
    }
    // A host on a node of a frame the read read: a closed root there is that frame's own page.
    expect(of(frame, true)).toEqual(['left out', frame, frame, { kind: 'frame', frame: null }]);
  });

  it("places a focus the debugger followed from a closed shadow root into a frame at the one frame the read lists with no box at that frame's address: the page's own frame, or, from a closed root of a frame the read read, the frame inside that one; null for none or several", () => {
    const placed = (url: string): PageFrame => ({ url, read: false, box: { x: 0, y: 0, width: 400, height: 100 }, at: { x: 0, y: 0 } });
    const unplaced = (url: string): PageFrame => ({ url, read: false, box: null });
    const frames: PageFrame[] = [
      placed('https://ads.other.test/slot'),
      { url: 'https://a.test/poll', read: true, box: { x: 0, y: 200, width: 400, height: 100 }, at: { x: 0, y: 200 }, elements: [], text: 'Poll', truncated: false },
      // A widget in a closed root of the page, and a results frame in one of the poll's.
      unplaced('https://pay.other.test/widget'),
      unplaced('https://a.test/results'),
      unplaced('https://twice.other.test/frame'),
      unplaced('https://twice.other.test/frame'),
    ];
    const inFrame = (on: FocusOn, line: string[]) => focusOnOf({ on, sealed: true }, { place: 'frame', frames: line }, frames);
    // From a closed root of the page's own document: the page's own frame by its address, query and fragment aside, though the focus sits in a frame inside it.
    expect(inFrame({ kind: 'element', element: 4 }, ['https://pay.other.test/widget?session=7#card', 'https://js.stripe.com/v3/elements-inner-card'])).toEqual({ kind: 'frame', frame: 2 });
    expect(inFrame({ kind: 'none' }, ['https://pay.other.test/widget'])).toEqual({ kind: 'frame', frame: 2 });
    // From a closed root of the poll the read read: the frame inside the poll.
    expect(inFrame({ kind: 'frame', frame: 1 }, ['https://a.test/poll', 'https://a.test/results'])).toEqual({ kind: 'frame', frame: 3 });
    // A frame listed with a box, two of one address, an address the read doesn't list, or no frame the debugger named: null.
    for (const line of [['https://ads.other.test/slot'], ['https://twice.other.test/frame'], ['https://elsewhere.test/'], []]) {
      expect(inFrame({ kind: 'unlisted', picks: false }, line), line.join()).toEqual({ kind: 'frame', frame: null });
    }
    expect(inFrame({ kind: 'frame', frame: 1 }, ['https://a.test/poll']), 'no frame named inside the poll').toEqual({ kind: 'frame', frame: null });
  });

  it("leaves to the debugger's look each frame the world didn't find secret, one it found nothing in too, since it can't see a card frame or field the frame keeps in a closed shadow root, and none it found secret", () => {
    const at = (url: string, secret: boolean | null, path: number[]): RawFrame =>
      ({ url, read: false, box: { x: 0, y: 0, width: 400, height: 100 }, at: { x: 0, y: 0 }, offscreen: true, secret, path });
    const frames = [
      at('https://news.example.test/donate', false, [0]),
      at('https://other.test/widget', null, [1]),
      at('https://news.example.test/checkout', true, [2]),
      { ...at('https://news.example.test/panel', false, [3]), read: true as const, elements: [], text: 'Panel', truncated: false },
      { ...at('https://news.example.test/wallet', true, [4]), read: true as const, elements: [], text: 'Wallet', truncated: false },
    ];
    const owners = frames.map(({ url }) => ({ url, visible: true, framed: true }));
    expect(secretLook(raw({ frames, frameOwners: owners }), frames.map(({ url }) => url), [])?.frames).toEqual([
      { at: 0, path: [0], url: 'https://news.example.test/donate', read: false, worldSecret: false },
      { at: 1, path: [1], url: 'https://other.test/widget', read: false, worldSecret: false },
      // Each frame the world read: the look also asks whether its own document holds a field, and only that of one the world found secret.
      { at: 3, path: [3], url: 'https://news.example.test/panel', read: true, worldSecret: false },
      { at: 4, path: [4], url: 'https://news.example.test/wallet', read: true, worldSecret: true },
    ]);
    const marked = [at('https://news.example.test/checkout', true, [0])];
    expect(secretLook(raw({ frames: marked, frameOwners: [owners[2]] }), [marked[0].url], [])).toBeNull();
  });

  /* What the debugger's look decided, by place or address. */
  const lookedAs = (over: {
    frames?: Array<[number, boolean]>;
    unplaced?: Array<[string, boolean]>;
    nestedUnplaced?: Array<[string, boolean]>;
    unlisted?: Array<[number, boolean]>;
    fieldless?: number[];
  } = {}): LookedFrames => ({
    frames: new Map(over.frames),
    unplaced: new Map(over.unplaced),
    nestedUnplaced: new Map(over.nestedUnplaced),
    unlisted: new Map(over.unlisted),
    fieldless: new Set(over.fieldless),
  });

  it("marks a frame secret true when the world or the debugger's look found one, false only when that look found it clean, and leaves secret out for a frame no look finished; keeps a secret frame read only when that look found its own document holds no field", () => {
    const at = (url: string, secret: boolean | null, path: number[]): RawFrame =>
      ({ url, read: false, box: { x: 0, y: 0, width: 400, height: 100 }, at: { x: 0, y: 0 }, offscreen: true, secret, path });
    const read = (url: string, path: number[]): RawFrame => ({ ...at(url, false, path), read: true, elements: [{ role: 'button', name: 'Vote' }], text: 'Poll', truncated: false });
    const frames = [
      at('https://news.example.test/checkout', true, [0]),
      at('https://other.test/widget', null, [1]),
      at('https://news.example.test/donate', false, [2]),
      at('https://ads.example.test/', null, [3]),
      read('https://news.example.test/panel', [4]),
      read('https://news.example.test/poll', [5]),
      read('https://news.example.test/quiz', [6]),
      // Two the world read and found secret for a payment frame inside each.
      { ...read('https://news.example.test/wallet', [7]), secret: true },
      { ...read('https://news.example.test/express', [8]), secret: true },
    ];
    const childFrameUrls = [...frames.map(({ url }) => url), 'https://js.stripe.com/v3/x', 'https://sealed.other.test/', 'https://quiet.other.test/'];
    const page = raw({ frames, frameOwners: frames.map(({ url }) => ({ url, visible: true, framed: true })) });
    const looked = lookedAs({
      frames: [[1, false], [2, true], [4, true], [5, false]],
      unplaced: [['https://quiet.other.test/', false]],
      // The wallet's own document holds no field. The panel keeps a card field in a closed shadow root of its own, and the look couldn't ask the express frame in time.
      fieldless: [7],
    });
    const answer = pageAnswer(page, [], childFrameUrls, [], looked);
    expect(answer.frames.map((frame) => [frame.url, frame.read, 'secret' in frame ? frame.secret : 'left out'])).toEqual([
      ['https://news.example.test/checkout', false, true],
      ['https://other.test/widget', false, false],
      ['https://news.example.test/donate', false, true],
      ['https://ads.example.test/', false, 'left out'],
      // A frame that holds a card field itself is never read.
      ['https://news.example.test/panel', false, true],
      ['https://news.example.test/poll', true, false],
      ['https://news.example.test/quiz', true, 'left out'],
      ['https://news.example.test/wallet', true, true],
      ['https://news.example.test/express', false, true],
      ['https://js.stripe.com/v3/x', false, true],
      ['https://sealed.other.test/', false, 'left out'],
      ['https://quiet.other.test/', false, false],
    ]);
    expect(JSON.stringify([answer.frames[4], answer.frames[8]])).not.toContain('Vote');
    expect(problems(pageShape, answer)).toEqual([]);
    // With no look, only what the world found secret is marked, and no frame it found secret stays read.
    expect(pageAnswer(page, [], childFrameUrls, []).frames.map((frame) => [frame.read, 'secret' in frame ? frame.secret : 'left out'])).toEqual([
      [false, true], [false, 'left out'], [false, 'left out'], [false, 'left out'], [true, 'left out'], [true, 'left out'], [true, 'left out'],
      [false, true], [false, true], [false, true], [false, 'left out'], [false, 'left out'],
    ]);
  });

  it("says whether a frame the page doesn't list, inside a form, may hold a payment: true when the world or the look finds one, false when each was found clean or there is none, and leaves the flag out otherwise", () => {
    const unlisted = (secret: boolean | null, at: number) => ({ url: `https://pay.other.test/${at}`, path: [at], secret });
    const flag = (frames: Array<ReturnType<typeof unlisted>>, looked: LookedFrames = NOTHING_LOOKED) => {
      const answer = pageAnswer(raw({ unlisted: frames }), [], [], [], looked);
      expect(problems(pageShape, answer)).toEqual([]);
      return 'unlisted_secret_frame' in answer ? answer.unlisted_secret_frame : 'left out';
    };
    expect(flag([])).toBe(false);
    expect(flag([unlisted(true, 0), unlisted(null, 1)])).toBe(true);
    // The world's false can't see into a closed shadow root: only the look's says it is clean.
    expect(flag([unlisted(false, 0)])).toBe('left out');
    expect(flag([unlisted(false, 0), unlisted(null, 1)], lookedAs({ unlisted: [[0, false], [1, false]] }))).toBe(false);
    expect(flag([unlisted(false, 0), unlisted(null, 1)], lookedAs({ unlisted: [[0, false], [1, true]] }))).toBe(true);
    expect(flag([unlisted(false, 0), unlisted(null, 1)], lookedAs({ unlisted: [[0, false]] }))).toBe('left out');
    // Those the world found secret are left out of the look.
    expect(secretLook(raw({ unlisted: [unlisted(true, 0), unlisted(false, 1), unlisted(null, 2)] }), [], [])?.unlisted).toEqual([
      { at: 1, path: [1], url: 'https://pay.other.test/1' },
      { at: 2, path: [2], url: 'https://pay.other.test/2' },
    ]);
  });

  it("never counts a frame toward unlisted_secret_frame once the answer lists it unplaced, by its address one for one, and carries what the world found of it in that frame's own secret", () => {
    // The world sees one frame owner: a collapsed card option in a form, whose frame left the address its src names. The frame tree also holds a frame a closed shadow root keeps, so the counts differ and neither child matches an owner.
    const sealed = 'https://shop.example.test/sealed';
    const option = 'https://shop.example.test/card-b';
    const childFrameUrls = [sealed, option];
    const page = (secret: boolean | null) => raw({
      frameOwners: [{ url: 'https://shop.example.test/card-a', visible: false, framed: true }],
      unlisted: [{ url: option, path: [0], secret }],
    });
    const answer = (secret: boolean | null, looked: LookedFrames = NOTHING_LOOKED) => {
      const got = pageAnswer(page(secret), [], childFrameUrls, [], looked);
      expect(problems(pageShape, got)).toEqual([]);
      return {
        frames: got.frames.map((frame) => [frame.url, frame.box, 'secret' in frame ? frame.secret : 'left out']),
        unlisted: 'unlisted_secret_frame' in got ? got.unlisted_secret_frame : 'left out',
      };
    };
    // Listed unread with no box, its secret left out with no look: it never counts toward the flag too.
    expect(answer(null)).toEqual({ frames: [[sealed, null, 'left out'], [option, null, 'left out']], unlisted: false });
    // What the world found of it moves to its own secret.
    expect(answer(true)).toEqual({ frames: [[sealed, null, 'left out'], [option, null, true]], unlisted: false });
    // The look into each frame of its address decides it.
    expect(answer(false, lookedAs({ unplaced: [[sealed, false], [option, false]] }))).toEqual({ frames: [[sealed, null, false], [option, null, false]], unlisted: false });
    expect(answer(false, lookedAs({ unplaced: [[option, true]] }))).toEqual({ frames: [[sealed, null, 'left out'], [option, null, true]], unlisted: false });
    // The look asks about it once, by its address, and not again as a frame the page doesn't list.
    expect(secretLook(page(null), childFrameUrls, [])).toEqual({ frames: [], unlisted: [], unplaced: [sealed, option], nestedUnplaced: [], readUrls: [] });
    // One for one: a second unlisted frame of that address, whose owner names it, still counts.
    const two = raw({
      frameOwners: [{ url: 'https://shop.example.test/card-a', visible: false, framed: true }, { url: option, visible: false, framed: true }],
      unlisted: [{ url: option, path: [0], secret: null }, { url: option, path: [1], secret: null }],
    });
    const both = [sealed, option, option];
    expect(pageAnswer(two, [], both, []).frames.map((frame) => frame.url)).toEqual([sealed, option]);
    expect('unlisted_secret_frame' in pageAnswer(two, [], both, [])).toBe(false);
    expect(pageAnswer(two, [], both, [], lookedAs({ unlisted: [[1, true]] })).unlisted_secret_frame).toBe(true);
    expect(secretLook(two, both, [])?.unlisted).toEqual([{ at: 1, path: [1], url: option }]);
  });

  it("lists a frame inside a frame the read read that the frame's DOM doesn't place, as one in a closed shadow root there, by the frame tree, unread and with no box", () => {
    const panel = { url: 'https://news.example.test/panel', read: true as const, box: { x: 0, y: 0, width: 400, height: 300 }, at: { x: 0, y: 0 }, offscreen: false, secret: false, path: [0], elements: [], text: 'Embedded account panel', truncated: false };
    const owners = { frameOwners: [{ url: panel.url, visible: true, framed: true }], nestedOwners: [{ url: 'https://other.test/radios', visible: true, framed: true }] };
    const answer = pageAnswer(raw({ ...owners, frames: [panel] }), [], [panel.url], ['https://other.test/radios', 'https://other.test/sealed']);
    expect(answer.frames.slice(1)).toEqual([{ url: 'https://other.test/sealed', read: false, box: null }]);
    // Every frame there placed: none more.
    expect(pageAnswer(raw({ ...owners, frames: [panel] }), [], [panel.url], ['https://other.test/radios']).frames).toHaveLength(1);
  });

  it("puts each frame's box in screenshot pixels and its address as origin and path, or a scheme alone", () => {
    const answer = pageAnswer(raw({
      frameOwners: [{ url: 'https://forms.example.test/newsletter?u=ada', visible: true, framed: true }, { url: 'data:text/html,hi', visible: true, framed: true }],
      frames: [
        { url: 'https://forms.example.test/newsletter?u=ada#top', read: true, box: { x: 160, y: 300.4, width: 875, height: 280 }, at: { x: 160, y: 300.4 }, offscreen: false, secret: false, path: [0], elements: [{ role: 'button', name: 'Subscribe' }], text: 'Get the weekly digest.', truncated: false },
        { url: 'data:text/html,hi', read: false, box: { x: 0, y: 1600, width: 160, height: 160 }, at: { x: 0, y: 1600 }, offscreen: true, secret: null, path: [1] },
      ],
    }), [], ['https://forms.example.test/newsletter?u=ada', 'data:text/html,hi'], []);
    expect(answer.frames).toEqual([
      { url: 'https://forms.example.test/newsletter', read: true, box: { x: 102, y: 192, width: 561, height: 180 }, at: { x: 160, y: 300 }, elements: [{ role: 'button', name: 'Subscribe' }], text: 'Get the weekly digest.', truncated: false },
      { url: 'data:', read: false, box: { x: 0, y: 1024, width: 103, height: 103 }, at: { x: 0, y: 1600 }, offscreen: true },
    ]);
    expect(problems(pageShape, answer)).toEqual([]);
  });

  it('rounds a frame box outward to whole screenshot pixels, so every point a click can land on in the frame is inside it', () => {
    // 1536 CSS pixels in a 1024-pixel screenshot: 1.5 CSS pixels a screenshot pixel.
    const answer = pageAnswer(raw({
      viewport: { width: 1536, height: 900 },
      frames: [{ url: 'https://shop.other.test/buy', read: false, box: { x: 150.6, y: 75.3, width: 300, height: 150 }, at: { x: 150.6, y: 75.3 }, offscreen: false, secret: null, path: [0] }],
    }), [], [], []);
    // CSS x 150.6 to 450.6 is screenshot x 100.4 to 300.4: an integer click at 300 lands at CSS 450, in the frame.
    expect(answer.frames).toEqual([{ url: 'https://shop.other.test/buy', read: false, box: { x: 100, y: 50, width: 201, height: 101 }, at: { x: 151, y: 75 } }]);
  });

  it("gives each placed frame its at in whole CSS pixels, unscaled, and none to a frame it can't place", () => {
    const answer = pageAnswer(raw({
      viewport: { width: 1536, height: 900 },
      frameOwners: [{ url: 'https://shop.other.test/buy', visible: true, framed: true }],
      frames: [{ url: 'https://shop.other.test/buy', read: false, box: { x: 150.6, y: 75.3, width: 300, height: 150 }, at: { x: 150.6, y: 1275.3 }, offscreen: false, secret: null, path: [0] }],
    }), [], ['https://shop.other.test/buy', 'https://js.stripe.com/v3/x'], []);
    expect(answer.frames).toEqual([
      { url: 'https://shop.other.test/buy', read: false, box: { x: 100, y: 50, width: 201, height: 101 }, at: { x: 151, y: 1275 } },
      // A payment provider's frame is marked by its address.
      { url: 'https://js.stripe.com/v3/x', read: false, box: null, secret: true },
    ]);
    expect(problems(pageShape, answer)).toEqual([]);
  });

  it("lists a frame the page's DOM doesn't place, as one in a closed shadow root, unread and with no box", () => {
    const answer = pageAnswer(raw({ frameOwners: [{ url: 'https://ads.example.test/', visible: true, framed: true }] }), [], ['https://ads.example.test/', 'https://js.stripe.com/v3/x', 'about:srcdoc'], []);
    expect(answer.frames).toEqual([
      { url: 'https://js.stripe.com/v3/x', read: false, box: null, secret: true },
      { url: 'about:srcdoc', read: false, box: null },
    ]);
  });

  it('counts only the owners that hold a frame, so an SVG iframe, an embed or an object showing no page offsets no frame the DOM leaves unplaced', () => {
    document.body.innerHTML = `
      <svg><iframe id="svg"></iframe></svg>
      <embed id="emb" src="https://shop.other.test/buy" type="text/html">
      <object id="img" data="https://shop.other.test/logo.png" type="image/png"></object>
      <iframe id="real" src="https://ads.example.test/"></iframe>`;
    const raw = snapshot(freshWorld());
    expect(raw.frameOwners.map((owner) => owner.framed)).toEqual([false, false, false, true]);
    // The frame tree: the iframe's, the embed's, and one in a closed shadow root.
    const answer = pageAnswer(raw, [], ['https://ads.example.test/', 'https://shop.other.test/buy', 'https://pay.other.test/'], []);
    expect(answer.frames).toEqual([
      { url: 'https://shop.other.test/buy', read: false, box: null },
      { url: 'https://pay.other.test/', read: false, box: null },
    ]);
  });

  it('holds every frame the frame tree shows unplaced when it shows fewer frames than the DOM holds', () => {
    const answer = pageAnswer(raw({
      frameOwners: [{ url: 'https://ads.example.test/', visible: true, framed: true }, { url: 'https://pay.other.test/', visible: true, framed: true }],
    }), [], ['https://ads.example.test/'], []);
    expect(answer.frames).toEqual([{ url: 'https://ads.example.test/', read: false, box: null }]);
  });

  it("matches a frame whose fragment moved between the world's read and the frame tree's look, on a page that also keeps a frame in a closed shadow root, to its owner and to the frame the page doesn't list", () => {
    const sealed = 'https://other.test/sealed';
    // A widget of the page's origin that rewrites its fragment, read at #view-1 and in the frame tree at #view-2: only the closed root's frame is unplaced.
    const widget = raw({ frameOwners: [{ url: 'https://a.test/widget#view-1', visible: true, framed: true }] });
    const withWidget = ['https://a.test/widget#view-2', sealed];
    expect(pageAnswer(widget, [], withWidget, []).frames).toEqual([{ url: sealed, read: false, box: null }]);
    expect(secretLook(widget, withWidget, [])?.unplaced).toEqual([sealed]);
    // A collapsed card option's frame the page doesn't list, which moved its fragment too: listed unplaced, it never counts toward unlisted_secret_frame.
    const option = raw({
      frameOwners: [{ url: 'https://a.test/card-a', visible: false, framed: true }],
      unlisted: [{ url: 'https://a.test/card-b#step-1', path: [0], secret: null }],
    });
    const withOption = [sealed, 'https://a.test/card-b#step-2'];
    expect(pageAnswer(option, [], withOption, []).unlisted_secret_frame).toBe(false);
    expect(secretLook(option, withOption, [])?.unlisted).toEqual([]);
  });

  it("never passes on a check frame's content", () => {
    const answer = pageAnswer(raw({
      frameOwners: [{ url: 'https://challenges.cloudflare.com/x', visible: true, framed: true }],
      frames: [{ url: 'https://challenges.cloudflare.com/x', read: true, box: { x: 0, y: 0, width: 300, height: 65 }, at: { x: 0, y: 0 }, offscreen: false, secret: false, path: [0], elements: [{ role: 'checkbox', name: 'Verify you are human' }], text: 'Verify', truncated: false }],
    }), [], ['https://challenges.cloudflare.com/x'], []);
    expect(answer.frames).toEqual([{ url: 'https://challenges.cloudflare.com/x', read: false, box: { x: 0, y: 0, width: 192, height: 42 }, at: { x: 0, y: 0 } }]);
  });

  it.each([
    ['https://js.stripe.com/v3/x', 'https://js.stripe.com/v3/x'],
    ['https://user:pw@forms.example.test:8443/a/b?q=1#h', 'https://forms.example.test:8443/a/b'],
    ['about:srcdoc', 'about:srcdoc'],
    ['about:blank', 'about:blank'],
    ['about:blank#top', 'about:blank'],
    // An owner with no src shows about:blank.
    ['', 'about:blank'],
    ['about:version', 'about:'],
    ['not an address', ''],
    ['data:text/html,<p>hi</p>', 'data:'],
    ['blob:https://a.test/0f3c', 'blob:'],
  ])('writes the frame address %s as %s', (address, written) => {
    expect(frameAddress(address)).toBe(written);
  });

  it.each([
    ['https://js.stripe.com/v3/x', true],
    ['https://m.stripe.network/x', false],
    ['https://STRIPE.com./x', true],
    ['https://notstripe.com/x', false],
    ['https://www.paypal.com/x', true],
    ['https://pay.google.com/x', true],
    ['https://google.com/x', false],
    ['about:blank', false],
  ])('%s is a payment frame: %s', (address, payment) => {
    expect(isPaymentAddress(address)).toBe(payment);
  });
});

describe("the step's change watch", () => {
  /* happy-dom holds each observer's record hook only by a WeakRef, so a
     garbage collection between two tasks can drop it. Each test therefore
     changes the page in the task that started the watch, and reads the
     records it queued with changeMark's takeRecords. */
  function watchedStep(token = 1): { world: PageWorldState; mark: (at?: { x: number; y: number } | null) => ChangeMark | null } {
    const world = freshWorld();
    expect(pageWorld(document, world, { kind: 'changeStart', token })).toEqual({ ok: true });
    watching.push(world);
    return { world, mark: (at = null) => pageWorld(document, world, { kind: 'changeMark', token, at }) as ChangeMark | null };
  }

  afterEach(() => vi.restoreAllMocks());

  it('counts what the step changes, and a style change moves no quiet clock', () => {
    document.body.innerHTML = '<div data-box id="box">Before</div><ul id="list"></ul>';
    layout();
    let clock = 1_000;
    vi.spyOn(window.performance, 'now').mockImplementation(() => clock);
    const { mark } = watchedStep();
    expect(mark()).toEqual({ changes: 0, sinceLastMs: 0, busy: false, opaque: false });
    clock = 1_040;
    document.getElementById('box')!.setAttribute('style', 'color: red');
    expect(mark()).toMatchObject({ changes: 1, sinceLastMs: 40 });
    clock = 1_050;
    document.getElementById('list')!.append(document.createElement('li'));
    document.getElementById('box')!.firstChild!.textContent = 'After';
    expect(mark()).toMatchObject({ changes: 3, sinceLastMs: 0 });
    clock = 1_080;
    expect(mark()).toMatchObject({ changes: 3, sinceLastMs: 30 });
  });

  it('counts a scroll, an input, a change and a toggle, and not a focus', () => {
    document.body.innerHTML = '<input data-box id="field"><div data-box id="pane"></div><details data-box id="more"></details>';
    layout();
    const { mark } = watchedStep();
    (document.getElementById('field') as HTMLInputElement).focus();
    expect(mark()!.changes).toBe(0);
    // A scroll inside a box doesn't bubble; the watch hears it on the way down.
    document.getElementById('pane')!.dispatchEvent(new Event('scroll'));
    document.getElementById('field')!.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('field')!.dispatchEvent(new Event('change', { bubbles: true }));
    document.getElementById('more')!.dispatchEvent(new Event('toggle'));
    expect(mark()!.changes).toBe(4);
  });

  it('watches open shadow roots, one added during the step too', () => {
    document.body.innerHTML = '<div id="host"></div>';
    const root = document.getElementById('host')!.attachShadow({ mode: 'open' });
    root.innerHTML = '<p>Inside</p>';
    const { mark } = watchedStep();
    root.querySelector('p')!.firstChild!.textContent = 'Changed';
    expect(mark()!.changes).toBe(1);
    const later = document.createElement('div');
    later.attachShadow({ mode: 'open' }).innerHTML = '<p>Late</p>';
    document.body.append(later);
    expect(mark()!.changes).toBe(2);
    later.shadowRoot!.querySelector('p')!.firstChild!.textContent = 'Later still';
    expect(mark()!.changes).toBe(3);
  });

  it("answers can't tell for another step's token, and stops for good at changeStop", () => {
    document.body.innerHTML = '<p id="p">Text</p>';
    const { world, mark } = watchedStep(4);
    expect(pageWorld(document, world, { kind: 'changeMark', token: 3, at: null })).toBeNull();
    pageWorld(document, world, { kind: 'changeStop', token: 3 });
    expect(mark()).not.toBeNull();
    pageWorld(document, world, { kind: 'changeStop', token: 4 });
    document.getElementById('p')!.textContent = 'Changed';
    expect(mark()).toBeNull();
    expect(world.change).toBeNull();
  });

  it('tells a busy page, and one whose change it may not see: a frame, a canvas or a video in view, or a custom element with no open root under the step', () => {
    document.body.innerHTML = '<div data-box id="busy" aria-busy="true">Loading</div>';
    layout();
    expect(watchedStep().mark()).toMatchObject({ busy: true, opaque: false });
    for (const tag of ['iframe', 'canvas', 'video']) {
      document.body.innerHTML = `<${tag} id="thing"></${tag}><${tag} id="below"></${tag}>`;
      place(document.getElementById('thing')!, 10, 10, 200, 100);
      place(document.getElementById('below')!, 10, window.innerHeight + 50, 200, 100);
      expect(watchedStep().mark(), tag).toMatchObject({ busy: false, opaque: true });
      document.getElementById('thing')!.remove();
      expect(watchedStep().mark(), `${tag} out of view`).toMatchObject({ opaque: false });
    }
    document.body.innerHTML = '<pay-button id="sealed">Pay</pay-button><button id="plain">Go</button>';
    const restore = hitTestBy((x) => document.getElementById(x < 50 ? 'sealed' : 'plain'));
    try {
      expect(watchedStep().mark({ x: 10, y: 10 })).toMatchObject({ opaque: true });
      expect(watchedStep().mark({ x: 60, y: 10 })).toMatchObject({ opaque: false });
    } finally {
      restore();
    }
  });
});

describe('challenges', () => {
  it.each([
    ['https://challenges.cloudflare.com/cdn-cgi/challenge-platform/x', 'cloudflare'],
    ['https://www.google.com/recaptcha/api2/anchor?k=x&size=normal', 'recaptcha'],
    ['https://www.recaptcha.net/recaptcha/api2/bframe', 'recaptcha'],
    ['https://newassets.hcaptcha.com/captcha/v1/x', 'hcaptcha'],
    ['https://client-api.arkoselabs.com/fc/x', 'arkose'],
    ['https://geo.captcha-delivery.com/captcha/', 'datadome'],
    ['https://www.google.com/recaptcha/api2/anchor?k=x&size=invisible', null],
    ['https://www.google.com/maps', null],
    ['http://challenges.cloudflare.com/x', null],
    ['not a url', null],
  ])('%s is %s', (address, kind) => {
    expect(challengeKind(address)).toBe(kind);
  });

  const CF = 'https://challenges.cloudflare.com/cdn-cgi/x';

  it('reports a check frame the page shows', () => {
    expect(challengesFrom([CF], [{ url: CF, visible: true, framed: true }])).toEqual([{ host: 'challenges.cloudflare.com', kind: 'cloudflare' }]);
  });

  it('never reports a hidden one', () => {
    expect(challengesFrom([CF], [{ url: CF, visible: false, framed: true }])).toEqual([]);
  });

  it('counts a check frame the DOM has no element for by its presence alone', () => {
    expect(challengesFrom([CF], [])).toEqual([{ host: 'challenges.cloudflare.com', kind: 'cloudflare' }]);
  });

  it('lists each host once and skips other frames', () => {
    const frames = [CF, `${CF}/2`, 'https://ads.example.test/', 'about:blank'];
    expect(challengesFrom(frames, [{ url: CF, visible: true, framed: true }])).toHaveLength(1);
    expect(challengesFrom(['https://ads.example.test/'], [])).toEqual([]);
  });
});
