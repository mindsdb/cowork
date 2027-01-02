// @vitest-environment happy-dom
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { pageShape, problems } from '../../tests/browser-contract-shapes';
import {
  challengeKind,
  challengesFrom,
  type ChangeCount,
  type FieldMark,
  type FocusFieldResult,
  type FocusResult,
  type InspectResult,
  type LocateResult,
  pageAnswer,
  pageWorld,
  pageWorldSource,
  type PageWorldState,
  type QuietResult,
  type RawSnapshot,
  type SelectResult,
  type SliderReading,
  type SliderTrack,
  type Suggestions,
  type TypingFocus,
  type TypingTarget,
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

/* Lays every element out on screen in one line, the body included, so the
   page has layout and all its text is near the viewport. */
function placeAll(): void {
  place(document.body, 0, 0, 800, 600);
  for (const el of Array.from(document.body.querySelectorAll('*'))) place(el, 10, 10, 30, 20);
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
  ids: new Map(), byElement: new WeakMap(), next: 1, secret: new WeakSet(), observer: null, watched: new WeakSet(), changes: 0, changeObserver: null,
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

function snapshot(world: PageWorldState, maxText = 3000): RawSnapshot {
  return pageWorld(document, world, { kind: 'snapshot', maxText, maxElements: 300 }) as RawSnapshot;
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
  for (const world of watching.splice(0)) world.observer?.disconnect();
  document.body.innerHTML = '';
  // A test that lays out the body leaves the next one a page with no layout.
  Reflect.deleteProperty(document.body, 'getBoundingClientRect');
});

describe('the isolated-world page read', () => {
  it('reads a slider\'s value and its place on its scale, ARIA or native', () => {
    document.body.innerHTML = `
      <span data-box role="slider" tabindex="0" aria-label="Maximum layover duration" aria-valuenow="1420" aria-valuemin="0" aria-valuemax="1420" aria-valuetext="23h 40m"></span>
      <span data-box role="slider" tabindex="0" aria-label="Volume" aria-valuenow="30"></span>
      <input data-box type="range" aria-label="Stops" min="0" max="2" value="1">
      <span data-box role="slider" tabindex="0" aria-label="Broken"></span>`;
    layout();
    const world = freshWorld();
    const byName = Object.fromEntries(snapshot(world).elements.map((e) => [e.name, e]));
    expect(byName['Maximum layover duration']).toMatchObject({ role: 'slider', value: '23h 40m', range: { now: 1420, min: 0, max: 1420 } });
    expect(byName.Volume).toMatchObject({ value: '30', range: { now: 30, min: 0, max: 100 } });
    expect(byName.Stops).toMatchObject({ role: 'slider', value: '1', range: { now: 1, min: 0, max: 2 } });
    expect(byName.Broken.range).toBeUndefined();
    const slider = (name: string) => pageWorld(document, world, { kind: 'slider', id: byName[name].id });
    expect(slider('Maximum layover duration')).toEqual({ ok: true, now: 1420, min: 0, max: 1420, text: '23h 40m' } satisfies SliderReading);
    expect(slider('Broken')).toEqual({ ok: false, reason: 'no_scale' });
    document.querySelector('[aria-label="Volume"]')!.setAttribute('aria-disabled', 'true');
    expect(slider('Volume')).toEqual({ ok: false, reason: 'disabled' });
    expect(pageWorld(document, world, { kind: 'slider', id: 999 })).toEqual({ ok: false, reason: 'not_found' });
  });

  it('lists a native range input a site draws transparent over its own handle, and no other transparent control', () => {
    // Google Flights: the input lies at opacity 0 over the track and a drawn thumb.
    document.body.innerHTML = `
      <input data-box type="range" style="opacity: 0" aria-label="Время в пути" min="1" max="40" step="1" value="40" aria-valuetext="Любая">
      <button data-box style="opacity: 0">Hidden</button>`;
    layout();
    const world = freshWorld();
    const page = snapshot(world);
    expect(page.elements.map((e) => e.name)).toEqual(['Время в пути']);
    expect(page.elements[0]).toMatchObject({ role: 'slider', value: 'Любая', range: { now: 40, min: 1, max: 40 } });
    expect(page.elements[0].offscreen).toBeUndefined();
    expect(pageWorld(document, world, { kind: 'locate', id: page.elements[0].id, reveal: false })).toMatchObject({ found: true, shown: true });
  });

  it('names a nameless slider after the words before it in its block, and which end of a range it sets', () => {
    // Aviasales: the title above an rc-slider pair; Kiwi: two pairs under "Departure" and "Arrival", scale marks between.
    document.body.innerHTML = `
      <div><div><div>Layover duration</div><div>Until 24 h</div></div>
        <div><div><div class="rc-slider">
          <div tabindex="0" role="slider" aria-valuemin="40" aria-valuemax="1420" aria-valuenow="40"></div>
          <div tabindex="0" role="slider" aria-valuemin="40" aria-valuemax="1420" aria-valuenow="1420"></div>
        </div></div></div></div>
      <div><p>Times</p><p>Outbound</p>
        <div><span>Departure</span><span>All day</span><div>
          <div tabindex="0" role="slider" aria-valuemin="0" aria-valuemax="24" aria-valuenow="0"></div>
          <div tabindex="0" role="slider" aria-valuemin="0" aria-valuemax="24" aria-valuenow="24"></div></div><span>00:00</span><span>23:59</span></div>
        <div><span>Arrival</span><span>All day</span><div>
          <div tabindex="0" role="slider" aria-valuemin="0" aria-valuemax="24" aria-valuenow="0"></div>
          <div tabindex="0" role="slider" aria-valuemin="0" aria-valuemax="24" aria-valuenow="24"></div></div></div></div>
      <div><span role="slider" tabindex="0" aria-valuenow="5" aria-valuemin="0" aria-valuemax="10"></span></div>`;
    const handles = Array.from(document.querySelectorAll('[role="slider"]'));
    // Each pair on its own line, the lone slider on a line of its own.
    handles.forEach((el, n) => place(el, 10 + (n % 2) * 200, 100 + Math.floor(n / 2) * 60, 20, 20));
    const names = snapshot(freshWorld()).elements.filter((e) => e.role === 'slider').map((e) => e.name);
    expect(names).toEqual([
      'Layover duration (min)', 'Layover duration (max)', 'Departure (min)', 'Departure (max)', 'Arrival (min)', 'Arrival (max)', '',
    ]);
  });

  it('names a slider past hidden copies, hidden text and a long title, and leaves one with no scale nameless', () => {
    // Aviasales keeps a hidden copy of a pair beside the shown one; tooltips hide each handle's value.
    document.body.innerHTML = `
      <div><div>Custom time</div>
        <div style="display:none"><div tabindex="0" role="slider" aria-valuemin="0" aria-valuemax="1440" aria-valuenow="0"></div></div>
        <div><div tabindex="0" role="slider" aria-valuemin="0" aria-valuemax="1440" aria-valuenow="0"><span style="display:none">6:00 am</span></div>
          <div tabindex="0" role="slider" aria-valuemin="0" aria-valuemax="1440" aria-valuenow="1440"><span style="display:none">11:00 pm</span></div></div></div>
      <div><span>Maximale Umsteigedauer zwischen allen Flügen</span><span>Bis 24 Std.</span>
        <div><div tabindex="0" role="slider" aria-valuemin="0" aria-valuemax="1440" aria-valuenow="1440"></div></div></div>
      <div><span>Slide to pay</span><div><div tabindex="0" role="slider"></div></div></div>`;
    place(document.body, 0, 0, 800, 600);
    for (const el of Array.from(document.querySelectorAll('div, span'))) {
      if (!el.closest('[style*="display:none"]')) place(el, 10, 10, 300, 20);
    }
    const handles = Array.from(document.querySelectorAll('[role="slider"]'));
    handles.slice(1, 3).forEach((el, n) => place(el, 10 + n * 200, 100, 20, 20));
    place(handles[3], 10, 200, 20, 20);
    place(handles[4], 10, 300, 20, 20);
    const names = snapshot(freshWorld()).elements.filter((e) => e.role === 'slider').map((e) => e.name);
    expect(names).toEqual(['Custom time (min)', 'Custom time (max)', 'Maximale Umsteigedauer zwischen allen Fl', '']);
  });

  it('names a control from its label by picture alt text, without style sheets', () => {
    // Amazon's colour swatch: the label holds the picture, then a style sheet and a hidden price.
    document.body.innerHTML = `
      <span><input data-box name="19" role="radio" aria-checked="true" type="submit" aria-labelledby="swatch-19">
        <span id="swatch-19" aria-hidden="true"><div><img alt="Dark Blue/Navy" src="x.jpg"></div>
          <div><style>/* Temporary CSS overrides for savings */ .x { color: red; }</style>
            <span style="display:none">$24.30 with 10 percent savings</span><span>$24.30</span></div></span></span>
      <input data-box type="checkbox" aria-labelledby="prime"><span id="prime" hidden>Prime</span>
      <label><input data-box type="checkbox"><style>.tick { color: green; }</style>Free shipping<span hidden> (filter)</span></label>
      <div id="qty">Quantity <select data-box aria-labelledby="qty"><option>1</option><option>2</option><option>30</option></select></div>
      <button data-box id="add" aria-labelledby="add shirt">Add to cart</button><h2 id="shirt">Blue Shirt</h2>`;
    layout();
    const names = snapshot(freshWorld()).elements.map((e) => e.name);
    expect(names).toEqual(['Dark Blue/Navy $24.30 $24.30 with 10 percent savings', 'Prime', 'Free shipping (filter)', 'Quantity', 'Add to cart Blue Shirt']);
  });

  it('keeps a hidden commit word of a label in the name, since the hold reads it', () => {
    const LONG_TITLE = "Amazon Essentials Men's Slim-Fit Short-Sleeve Pocket Oxford Shirt, Blue, Large, machine washable cotton blend with button down collar";
    document.body.innerHTML = `
      <button data-box aria-labelledby="rm"></button><span id="rm"><span aria-hidden="true">Delete</span> Blue Shirt</span>
      <button data-box aria-labelledby="bin"></button><span id="bin"><span style="display:none">Delete</span> Red Shirt</span>
      <label><input data-box type="checkbox"><span hidden>Delete</span> Green Shirt</label>
      <label><input data-box type="checkbox"><span hidden>${'Removes the item from your cart for good. '.repeat(4)}</span>Delete</label>
      <label><input data-box type="checkbox"><span hidden>${'Removes the item from your cart for good. '.repeat(14)}</span>Delete</label>
      <button data-box aria-labelledby="long"></button><span id="long"><span aria-hidden="true">Delete</span> ${LONG_TITLE}</span>
      <button data-box aria-labelledby="tab"></button><span id="tab">${LONG_TITLE.slice(0, 93)} Delete<span hidden>Opens in a new tab..</span></span>`;
    layout();
    const names = snapshot(freshWorld()).elements.map((e) => e.name);
    expect(names.slice(0, 3)).toEqual(['Blue Shirt Delete', 'Red Shirt Delete', 'Green Shirt Delete']);
    expect(names[3]).toMatch(/^Delete Removes the item/);
    expect(names[4]).toMatch(/^Delete Removes the item/);
    expect(names[5]).toMatch(/^Amazon Essentials .* Delete$/);
    expect(names[6]).toMatch(/^Amazon Essentials .* Delete Opens in a new tab\.\.$/);
    expect(names.every((name) => name.length <= 161)).toBe(true);
  });

  it('finds a Radix track two parents up, past the wrapper each thumb sits in', () => {
    document.body.innerHTML = `
      <span class="root"><span class="track"></span>
        <span class="wrap"><span role="slider" tabindex="0" aria-label="Maximum" aria-valuenow="2100" aria-valuemin="0" aria-valuemax="2100"></span></span></span>`;
    place(document.querySelector('.root')!, 20, 300, 240, 20);
    place(document.querySelector('.wrap')!, 240, 300, 20, 20);
    place(document.querySelector('[role="slider"]')!, 240, 300, 20, 20);
    const world = freshWorld();
    const id = snapshot(world).elements.find((e) => e.name === 'Maximum')!.id;
    expect(pageWorld(document, world, { kind: 'sliderTrack', id })).toMatchObject({ ok: true, track: { x: 20, width: 240 } });
  });

  it('finds the track a slider handle moves along, and none for a native range input', () => {
    // Kayak's take-off filter: two handles on a rail inside span.sKRe.
    document.body.innerHTML = `
      <div class="c4Lp5-slider"><span class="sKRe"><span class="sKRe-rail"></span>
        <span role="slider" tabindex="0" aria-label="Take-off 1" aria-valuenow="0" aria-valuemin="0" aria-valuemax="40" style="left: 0%"></span>
        <span role="slider" tabindex="0" aria-label="Take-off 2" aria-valuenow="40" aria-valuemin="0" aria-valuemax="40" style="left: 100%"></span></span></div>
      <input type="range" aria-label="Stops" min="0" max="2" value="1">`;
    place(document.querySelector('.c4Lp5-slider')!, 0, 480, 260, 40);
    place(document.querySelector('.sKRe')!, 30, 494, 200, 12);
    place(document.querySelector('[aria-label="Take-off 1"]')!, 24, 492, 12, 16);
    place(document.querySelector('[aria-label="Take-off 2"]')!, 224, 492, 12, 16);
    place(document.querySelector('input')!, 10, 560, 200, 20);
    const world = freshWorld();
    const byName = Object.fromEntries(snapshot(world).elements.map((e) => [e.name, e]));
    const track = (name: string) => pageWorld(document, world, { kind: 'sliderTrack', id: byName[name].id });
    expect(track('Take-off 2')).toEqual({
      ok: true, handle: { x: 224, y: 492, width: 12, height: 16 }, track: { x: 30, y: 494, width: 200, height: 12 },
    } satisfies SliderTrack);
    expect(track('Stops')).toEqual({ ok: false, reason: 'no_track' });
    expect(pageWorld(document, world, { kind: 'slider', id: byName['Take-off 2'].id })).toMatchObject({ paired: true, partner: 0, end: 'max' });
    expect(pageWorld(document, world, { kind: 'slider', id: byName['Take-off 1'].id })).toMatchObject({ paired: true, partner: 40, end: 'min' });
    expect(pageWorld(document, world, { kind: 'sliderTrack', id: 999 })).toEqual({ ok: false, reason: 'not_found' });
  });

  it('marks a slider handle with a second handle beside it on its scale, and not another slider nearby or a native input', () => {
    // Radix (Skyscanner): each handle in its own wrapper, both in one root; Kayak: both handles side by side.
    document.body.innerHTML = `
      <span id="radix"><span></span>
        <span><span role="slider" tabindex="0" aria-label="Minimum layover" aria-valuenow="0" aria-valuemin="0" aria-valuemax="2100"></span></span>
        <span><span role="slider" tabindex="0" aria-label="Maximum layover" aria-valuenow="2100" aria-valuemin="0" aria-valuemax="2100"></span></span>
      </span>
      <span><span role="slider" tabindex="0" aria-label="Take-off 1" aria-valuenow="0" aria-valuemin="0" aria-valuemax="30"></span><span role="slider" tabindex="0" aria-label="Take-off 2" aria-valuenow="30" aria-valuemin="0" aria-valuemax="30"></span></span>
      <div><div><span role="slider" tabindex="0" aria-label="Price" aria-valuenow="5" aria-valuemin="0" aria-valuemax="10"></span></div>
        <div><span role="slider" tabindex="0" aria-label="Duration" aria-valuenow="5" aria-valuemin="0" aria-valuemax="10"></span></div></div>
      <div><span><span role="slider" tabindex="0" aria-label="Outbound take-off" aria-valuenow="0" aria-valuemin="0" aria-valuemax="1439"></span></span>
        <span><span role="slider" tabindex="0" aria-label="Return take-off" aria-valuenow="0" aria-valuemin="0" aria-valuemax="1440"></span></span></div>
      <span><input type="range" aria-label="From" min="0" max="100" value="10"><input type="range" aria-label="To" min="0" max="100" value="90"></span>`;
    const at = (name: string, x: number, y: number) => place(document.querySelector(`[aria-label="${name}"]`)!, x, y, 20, 20);
    at('Minimum layover', 10, 100);
    at('Maximum layover', 200, 100);
    at('Take-off 1', 10, 200);
    at('Take-off 2', 200, 200);
    at('Price', 10, 300);
    at('Duration', 10, 360);
    at('Outbound take-off', 10, 420);
    at('Return take-off', 400, 420);
    at('From', 10, 480);
    at('To', 200, 480);
    const world = freshWorld();
    const byName = Object.fromEntries(snapshot(world).elements.map((e) => [e.name, e]));
    const slider = (name: string) => pageWorld(document, world, { kind: 'slider', id: byName[name].id });
    expect(slider('Maximum layover')).toMatchObject({ ok: true, now: 2100, paired: true });
    expect(slider('Minimum layover')).toMatchObject({ paired: true });
    expect(slider('Take-off 2')).toMatchObject({ paired: true });
    expect(slider('Price')).not.toHaveProperty('paired');
    expect(slider('Duration')).not.toHaveProperty('paired');
    // Two single sliders side by side on other scales; a native pair, whose Home moves the focused input.
    expect(slider('Outbound take-off')).not.toHaveProperty('paired');
    expect(slider('To')).toMatchObject({ ok: true, now: 90 });
    expect(slider('To')).not.toHaveProperty('paired');
  });

  it('marks the element the focus is on, and only that one', () => {
    document.body.innerHTML = SIGN_IN;
    layout();
    (document.getElementById('email') as HTMLInputElement).focus();
    const page = snapshot(freshWorld());
    expect(page.elements.filter((e) => e.focused).map((e) => e.name)).toEqual(['Email']);
    (document.activeElement as HTMLElement).blur();
    expect(snapshot(freshWorld()).elements.some((e) => e.focused)).toBe(false);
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
    const answer = pageAnswer(raw, challengesFrom(['https://challenges.cloudflare.com/cdn-cgi/x'], raw.frames));
    expect(problems(pageShape, answer)).toEqual([]);
    expect(answer.challenges).toEqual([{ host: 'challenges.cloudflare.com', kind: 'cloudflare' }]);
    expect(answer).not.toHaveProperty('boxes');
    expect(answer).not.toHaveProperty('frames');
    expect(pageWorld(document, freshWorld(), { kind: 'viewport' })).toEqual({ width: window.innerWidth, height: window.innerHeight });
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

  it('lists the picks a multi-value field shows beside its input, and names each remove button after its pick', () => {
    const pick = (text: string) => `<div role="listitem"><div>${text}</div><div role="button" data-box aria-label="Remove value"></div></div>`;
    document.body.innerHTML = `<form>
      <div class="field"><div><div role="list">${pick('Amsterdam (AMS)')}${pick('Berlin (BER)')}</div>
        <input data-box role="combobox" aria-label="Origin location"></div></div>
      <div class="field"><div><input data-box role="combobox" aria-label="Destination"></div></div>
      <div role="list">${pick('Shared')}</div>
    </form>`;
    layout();
    const page = snapshot(freshWorld());
    const named = (name: string) => page.elements.find((e) => e.name === name);
    expect(named('Origin location')?.chosen).toEqual(['Amsterdam (AMS)', 'Berlin (BER)']);
    expect(named('Destination')?.chosen).toBeUndefined();
    expect(page.elements.filter((e) => e.role === 'button').map((e) => e.name))
      .toEqual(['Remove value: Amsterdam (AMS)', 'Remove value: Berlin (BER)', 'Remove value']);
  });

  it('takes no list of filters or results beside a field for its picks, nor a hidden item or its remove mark', () => {
    document.body.innerHTML = `
      <section><div><input data-box aria-label="Search airlines">
        <div role="list"><div role="listitem"><input data-box type="checkbox" aria-label="KLM"><span>KLM</span><button data-box>Only</button></div></div></div></section>
      <section><div><input data-box type="search" aria-label="Search shoes">
        <div role="list"><div role="listitem"><a data-box href="/shoe">Blue running shoe</a><button data-box aria-label="Add to cart"></button></div></div></div></section>
      <section><div><div role="list"><div role="listitem" style="display:none">Old (OLD)<span onclick="">×</span></div>
        <div role="listitem">Amsterdam (AMS)<span data-box onclick="">×</span></div></div>
        <input data-box aria-label="From"></div></section>`;
    layout();
    const page = snapshot(freshWorld());
    const named = (name: string) => page.elements.find((e) => e.name === name);
    expect(named('Search airlines')?.chosen).toBeUndefined();
    expect(named('Search shoes')?.chosen).toBeUndefined();
    expect(named('Only')).toBeDefined();
    expect(named('Add to cart')).toBeDefined();
    expect(named('From')?.chosen).toEqual(['Amsterdam (AMS)']);
  });

  describe('what vouches that a step changes nothing', () => {
    const factsOf = (html: string) => {
      document.body.innerHTML = html;
      layout();
      const page = snapshot(freshWorld());
      expect(problems(pageShape, pageAnswer(page, []))).toEqual([]);
      const [first] = page.elements;
      return { href: first.href, opens: first.opens, in_form: first.in_form };
    };
    const withBase = (href: string, check: () => void) => {
      const base = document.createElement('base');
      base.href = href;
      document.head.appendChild(base);
      try {
        check();
      } finally {
        base.remove();
      }
    };
    const NOTHING = { href: undefined, opens: undefined, in_form: undefined };
    const here = () => window.location.href.split('#')[0];

    it.each([
      ['<a data-box href="/pull/7">Commits</a>', '/pull/7'],
      ['<a data-box href="https://code.example.test/a?b=1#c">Commits</a>', 'https://code.example.test/a?b=1#c'],
      ['<a data-box href="?page=2">Next</a>', '?page=2'],
      ['<a data-box href="/pull/7" data-hx-get="/x" class="btn">Commits</a>', '/pull/7'],
      // Preloading, a tooltip, an event that isn't a press, a GET named as one.
      ['<a data-box href="/pull/7" wire:navigate onmouseenter="warm()" @mouseenter="warm()">Commits</a>', '/pull/7'],
      ['<a data-box href="/pull/7" data-action="mouseenter->tooltip#show focus:hover-card#open">Commits</a>', '/pull/7'],
      ['<a data-box href="/pull/7" jsaction="mouseover:hint;focus:hint">Commits</a>', '/pull/7'],
      ['<a data-box href="/pull/7" up-method="get">Commits</a>', '/pull/7'],
      ['<a data-box href="/pull/7"><img src="/ada.png" alt="Ada" onerror="this.remove()"> <span tabindex="0" title="Two">2</span></a>', '/pull/7'],
      ['<a data-box href="/pull/7">Commits<input type="hidden" value="7"></a>', '/pull/7'],
    ])('gives a plain link its address: %s', (html, href) => {
      expect(factsOf(html)).toEqual({ ...NOTHING, href: new URL(href, document.baseURI).href });
    });

    it.each([
      '<a data-box href="#">Reply</a>',
      '<a data-box href="#comment">Reply</a>',
      '<a data-box href="">Reload</a>',
      '<a data-box href="javascript:void(0)">Reply</a>',
      '<a data-box href="mailto:ada@example.test">Write</a>',
      '<a data-box href="https://">Broken</a>',
      '<a data-box href="/x" onclick="save()">Save</a>',
      '<a data-box href="/x" data-method="delete">Delete</a>',
      '<a data-box href="/x" data-turbo-method="post">Star</a>',
      '<a data-box href="/x" hx-post="/star">Star</a>',
      '<a data-box href="/x" data-hx-delete="/star">Unstar</a>',
      '<a data-box href="/x" role="button">Save</a>',
      '<a data-box href="/x" onmousedown="save()">Save</a>',
      '<a data-box href="/x" onmouseup="save()">Save</a>',
      '<a data-box href="/x" onpointerdown="save()">Save</a>',
      '<a data-box href="/x" onpointerup="save()">Save</a>',
      '<a data-box href="/x" ontouchstart="save()">Save</a>',
      '<a data-box href="/x" ontouchend="save()">Save</a>',
      '<a data-box href="/x" @click="save()">Save</a>',
      '<a data-box href="/x" @click.prevent="save()">Save</a>',
      '<a data-box href="/x" x-on:click.prevent.once="save()">Save</a>',
      '<a data-box href="/x" v-on:click="save()">Save</a>',
      '<a data-box href="/x" wire:click.prevent="save">Save</a>',
      '<a data-box href="/x" ng-click="save()">Save</a>',
      '<a data-box href="/x" data-ng-click="save()">Save</a>',
      '<a data-box href="/x" phx-click="save">Save</a>',
      '<a data-box href="/x" hx-on:click="save()">Save</a>',
      '<a data-box href="/x" up-method="post">Star</a>',
      '<a data-box href="/x" data-action="click->ticket#archive">Archive</a>',
      '<a data-box href="/x" data-action="mouseenter->tooltip#show ticket#archive:prevent">Archive</a>',
      '<a data-box href="/x" data-action="click:ticket-row#archive">Archive</a>',
      '<a data-box href="/x" data-action="archive">Archive</a>',
      '<a data-box href="/x" jsaction="mouseover:hint; click:archive">Archive</a>',
      '<a data-box href="/x" jsaction="archive">Archive</a>',
      '<a data-box href="/x" data-confirm="Are you sure?">Cancel</a>',
      '<a data-box href="/x" data-turbo-confirm="Are you sure?">Cancel</a>',
      '<a data-box href="/x" hx-confirm="Are you sure?">Cancel</a>',
      '<a data-box href="/x">Oak chair <button>Add to cart</button></a>',
      '<a data-box href="/x"><span role="button">Like</span></a>',
      '<a data-box href="/x"><span role="switch">Follow</span></a>',
      '<a data-box href="/x"><span role="menuitem">Archive</span></a>',
      '<a data-box href="/x">Fix the cart <input type="checkbox"></a>',
      '<a data-box href="/x">Status <select><option>Open</option></select></a>',
      '<a data-box href="/x">Reply <textarea></textarea></a>',
      '<a data-box href="/x">A post <span onclick="like()">Like</span></a>',
      '<span data-box role="link" href="/x" tabindex="0">Save</span>',
      '<button data-box>Save</button>',
    ])('gives no address for %s', (html) => {
      expect(factsOf(html)).toEqual(NOTHING);
    });

    it('gives no address for the page\'s own address', () => {
      expect(factsOf(`<a data-box href="${here()}">Here</a>`)).toEqual(NOTHING);
      expect(factsOf(`<a data-box href="${here()}#top">Here</a>`)).toEqual(NOTHING);
    });

    it('gives no address within a page opened at one of its own sections', () => {
      window.location.hash = 'files';
      try {
        expect(factsOf('<a data-box href="#top">Top</a>')).toEqual(NOTHING);
      } finally {
        window.location.hash = '';
      }
    });

    it('reads a link against the page\'s base address, as a click does', () => {
      withBase('https://docs.example.test/guide/', () => {
        expect(factsOf('<a data-box href="setup">Setup</a>')).toEqual({ ...NOTHING, href: 'https://docs.example.test/guide/setup' });
      });
    });

    it.each([
      '<a data-box href="#">Merge</a>',
      '<a data-box href=" #comment">Reply</a>',
      '<a data-box href="">Delete ticket</a>',
      '<a data-box role="link" tabindex="0">Archive</a>',
    ])('gives no address for a button drawn as a link on a page with a base address: %s', (html) => {
      withBase('https://docs.example.test/', () => expect(factsOf(html)).toEqual(NOTHING));
    });

    it('reads a link with a long data-action in one pass over it', () => {
      const started = performance.now();
      expect(factsOf(`<a data-box href="/x" data-action="${'a:'.repeat(100_000)}">Archive</a>`)).toEqual(NOTHING);
      expect(performance.now() - started).toBeLessThan(2_000);
    });

    it('gives no address for a link around a web component\'s own button', () => {
      document.body.innerHTML = '<a data-box href="/x">Fix the cart <star-button></star-button></a>';
      document.querySelector('star-button')!.attachShadow({ mode: 'open' }).innerHTML = '<button>Star</button>';
      layout();
      expect(snapshot(freshWorld()).elements[0]).not.toHaveProperty('href');
    });

    it.each([
      '<button data-box aria-haspopup="menu">More</button>',
      '<button data-box aria-haspopup="true">More</button>',
      '<button data-box aria-expanded="false">Checks</button>',
      '<button data-box aria-expanded="true">Checks</button>',
      '<details open><summary data-box>Details</summary></details>',
    ])('marks an opener: %s', (html) => {
      expect(factsOf(html)).toEqual({ ...NOTHING, opens: true });
    });

    it.each([
      '<button data-box>More</button>',
      '<button data-box aria-haspopup="false">Save</button>',
      '<button data-box aria-haspopup="">Save</button>',
      '<button data-box aria-expanded="undefined">Save</button>',
      '<button data-box aria-controls="menu">Save</button>',
    ])('marks no opener: %s', (html) => {
      expect(factsOf(html)).toEqual(NOTHING);
    });

    it.each([
      '<form><textarea data-box aria-label="Body"></textarea><button>Comment</button></form>',
      '<form><input data-box aria-label="Title"><input type="submit" value="Save"></form>',
      '<form><input data-box aria-label="Title"><input type="image" alt="Save"></form>',
      '<input data-box aria-label="Title" form="issue"><form id="issue"><button type="submit" disabled>Create</button></form>',
      '<form id="issue"><input data-box aria-label="Title"></form><button form="issue">Create</button>',
      // A field takes a form's own names, which must not fail the read or hide the button.
      '<form><input data-box name="querySelectorAll" aria-label="Title"><input name="elements"><button>Save</button></form>',
    ])('marks a field whose form has a submit button: %s', (html) => {
      expect(factsOf(html)).toEqual({ ...NOTHING, in_form: true });
    });

    it.each([
      '<textarea data-box aria-label="Body"></textarea><button>Comment</button>',
      '<form><textarea data-box aria-label="Body"></textarea></form>',
      '<form><textarea data-box aria-label="Body"></textarea><button type="button">Comment</button><button type="reset">Clear</button></form>',
      '<form><textarea data-box aria-label="Body"></textarea></form><form><button>Search</button></form>',
      '<form><div data-box contenteditable aria-label="Body"></div><button>Comment</button></form>',
      '<form><input data-box type="checkbox" aria-label="Agree"><button>Save</button></form>',
      '<form><select data-box aria-label="Status"><option>Open</option></select><button>Save</button></form>',
    ])('marks no other field: %s', (html) => {
      expect(factsOf(html).in_form).toBeUndefined();
    });

    const searchesIn = (html: string) => {
      document.body.innerHTML = html;
      layout();
      const page = snapshot(freshWorld());
      expect(problems(pageShape, pageAnswer(page, []))).toEqual([]);
      return page.elements[0].searches;
    };

    it.each([
      '<form action="/find"><input data-box type="search" aria-label="Orders"></form>',
      '<form action="/find"><input data-box role="searchbox" aria-label="Orders"></form>',
      '<form action="/find"><input data-box type="search" role="combobox" aria-label="Orders"></form>',
      '<form action="https://find.example.test/"><input data-box name="q" placeholder="Search orders"><button>Go</button></form>',
      '<form method="GET"><input data-box type="search" aria-label="Orders"></form>',
      '<form method="get"><input data-box type="search" aria-label="Orders"><button formmethod="get">Go</button></form>',
      '<input data-box type="search" aria-label="Orders" form="find"><form id="find" action="/find"></form>',
      '<form role="search"><input data-box aria-label="Orders"></form>',
      '<form role="search" action="/find"><textarea data-box role="combobox" aria-label="Orders"></textarea></form>',
      '<div role="search"><form><input data-box aria-label="Orders"><button>Go</button></form></div>',
      '<div role="search"><input data-box aria-label="Orders"></div>',
      '<search><input data-box aria-label="Orders"></search>',
      // A form's own field names, which must not hide what it sends.
      '<form action="/find"><input data-box type="search" aria-label="Orders"><input name="method"><input name="action"></form>',
    ])('marks a field where Enter only searches: %s', (html) => {
      expect(searchesIn(html)).toBe(true);
    });

    it.each([
      // A settings form, a member picker and a script's form, whatever the field is called.
      '<form method="post" action="/settings"><input data-box aria-label="Search description"><button>Save</button></form>',
      '<form method="post" action="/settings"><input data-box type="search" aria-label="Orders"></form>',
      '<form method="dialog"><input data-box type="search" aria-label="Orders"></form>',
      '<form><input data-box type="search" aria-label="Orders"><button>Save</button></form>',
      '<form action="#"><input data-box type="search" aria-label="Orders"></form>',
      '<form action="javascript:void(0)"><input data-box type="search" aria-label="Orders"></form>',
      '<input data-box role="combobox" placeholder="Search members">',
      '<input data-box type="search" aria-label="Orders">',
      // A form that sends a GET, and a field that isn't a search field.
      '<form action="/invite"><input data-box aria-label="Email"></form>',
      '<form action="/invite"><input data-box aria-label="Searchable title"></form>',
      '<form action="/invite"><select data-box aria-label="Search in"><option>All</option></select></form>',
      '<form action="/invite"><input data-box type="search" autocomplete="one-time-code" aria-label="Search code"></form>',
      // A search landmark whose form writes, or that sits inside another form.
      '<form role="search" method="post"><input data-box aria-label="Orders"></form>',
      '<div role="search"><form method="dialog"><input data-box aria-label="Orders"></form></div>',
      '<form><div role="search"><input data-box aria-label="Orders"></div><button>Save</button></form>',
      '<div role="search" hx-post="/save"><input data-box aria-label="Orders"></div>',
      // A write marked on the field, around it, on its form or on the form's button.
      '<form action="/find"><input data-box type="search" hx-post="/save" aria-label="Orders"></form>',
      '<form action="/find"><p data-hx-put="/save"><input data-box type="search" aria-label="Orders"></p></form>',
      '<form action="/find" hx-patch="/save"><input data-box type="search" aria-label="Orders"></form>',
      '<form action="/find" data-turbo-method="delete"><input data-box type="search" aria-label="Orders"></form>',
      '<form action="/find"><input data-box type="search" aria-label="Orders"><button formmethod="post">Save</button></form>',
      '<form action="/find"><input data-box type="search" aria-label="Orders"><button hx-post="/save">Save</button></form>',
      '<form action="/find"><input data-box type="search" aria-label="Orders"><button formmethod="post">Save</button><button>Go</button></form>',
      '<input data-box type="search" aria-label="Orders" form="find"><form id="find" action="/find" data-method="post"></form>',
    ])('marks no search in %s', (html) => {
      expect(searchesIn(html)).toBeUndefined();
    });

    it('gives the controls of a form with a submit button one number, in the order of the forms', () => {
      const formsIn = (html: string) => {
        document.body.innerHTML = html;
        placeAll();
        const page = snapshot(freshWorld());
        expect(problems(pageShape, pageAnswer(page, []))).toEqual([]);
        return Object.fromEntries(page.elements.map((e) => [e.name, e.form]));
      };
      expect(formsIn(`
        <input aria-label="Before" form="second">
        <form><input aria-label="No button"></form>
        <form>
          <input aria-label="Title"><input type="password" aria-label="Password"><select aria-label="Status"><option>Open</option></select>
          <input type="checkbox" aria-label="Notify"><input type="radio" aria-label="Public"><input type="range" aria-label="Weight">
          <span role="switch" aria-label="Pin"></span><button type="button">Preview</button><a href="/x">Help</a><button>Create</button>
        </form>
        <input aria-label="Outside"><button>Loose</button>
        <form id="second"><input type="checkbox" aria-label="Agree"></form>
        <input type="submit" value="Refund" form="second">`)).toEqual({
        Before: 2, 'No button': undefined,
        Title: 1, Password: 1, Status: 1, Notify: 1, Public: 1, Weight: 1, Pin: 1, Preview: undefined, Help: undefined, Create: 1,
        Outside: undefined, Loose: undefined, Agree: 2, Refund: 2,
      });
    });

    it('looks the submit buttons up once for a page with many fields', () => {
      const buttonsRead = (fields: number) => {
        document.body.innerHTML = `<form>${'<input aria-label="Title">'.repeat(fields)}<button>Save</button></form>`;
        placeAll();
        const button = document.querySelector('button')!;
        let reads = 0;
        Object.defineProperty(button, 'form', { configurable: true, get() { reads += 1; return document.querySelector('form'); } });
        expect(snapshot(freshWorld()).elements.filter((e) => e.in_form)).toHaveLength(fields);
        return reads;
      };
      expect(buttonsRead(60)).toBe(buttonsRead(2));
    });

    it('finds the submit button beside a field in an open shadow root', () => {
      document.body.innerHTML = '<div id="host"></div>';
      const root = document.getElementById('host')!.attachShadow({ mode: 'open' });
      root.innerHTML = '<form><input aria-label="Title"><button>Save</button></form>';
      for (const el of Array.from(root.querySelectorAll('input, button'))) place(el, 10, 10, 50, 20);
      expect(snapshot(freshWorld()).elements.map((e) => e.in_form)).toEqual([true, undefined]);
    });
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
      { id: 2, role: 'button', name: 'Below', offscreen: true, y: window.innerHeight + 200 },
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

  it('cuts the text at max_text without calling the page truncated, which is about the element list', () => {
    document.body.innerHTML = `<p>${'word '.repeat(100)}</p>`;
    const page = snapshot(freshWorld(), 50);
    expect(page.text).toHaveLength(50);
    expect(page.truncated).toBe(false);
  });

  it('reads the text a person sees after a scroll, not the start of the page', () => {
    document.body.innerHTML = `
      <p id="header">Skip to main content</p>
      <h2 id="title">Hotel Sol</h2><span id="price">€120</span>
      <p id="near">Free cancellation</p>
      <p id="hidden" style="display: none">Hidden note</p>
      <script>var tracking = 1;</script>
      <p id="footer">Contact us</p>`;
    const vh = window.innerHeight;
    place(document.body, 0, -1500, 800, 4000);
    place(document.getElementById('header')!, 0, -1400, 800, 20);
    place(document.getElementById('title')!, 0, 100, 300, 30);
    place(document.getElementById('price')!, 310, 102, 60, 30);
    place(document.getElementById('near')!, 0, vh + vh * 0.2, 800, 20);
    place(document.getElementById('hidden')!, 0, 200, 800, 20);
    place(document.getElementById('footer')!, 0, vh * 2, 800, 20);
    const page = snapshot(freshWorld());
    // Only the screen: "Free cancellation" sits a fifth of a screen below it.
    expect(page.text).toBe('Hotel Sol €120');
  });

  it('leaves out of the text what the element lines show, and keeps the rest', () => {
    document.body.innerHTML = `
      <p>Free cancellation</p>
      <button>Reserve</button>
      <input type="checkbox" id="excellent"><label for="excellent">Excellent: 9+</label>
      <input type="checkbox" aria-label="Breakfast included: 57 stays" id="breakfast"><label for="breakfast">Breakfast included <span>57</span></label>
      <span id="sort-name">Sort by price</span><div role="button" tabindex="0" aria-labelledby="sort-name"></div>
      <a href="/hotel/sol" aria-label="Hotel Sol">Hotel Sol, €120 a night</a>
      <textarea>My note</textarea>`;
    placeAll();
    const page = snapshot(freshWorld());
    expect(page.elements.map((e) => e.name)).toEqual(expect.arrayContaining(['Reserve', 'Excellent: 9+', 'Sort by price', 'Hotel Sol']));
    expect(page.text).toBe('Free cancellation Hotel Sol, €120 a night');
  });

  it('lists what is on screen before what is not, so a cut list keeps the screen', () => {
    document.body.innerHTML = `${[1, 2, 3, 4, 5].map((n) => `<button class="below">Below ${n}</button>`).join('')}<button id="seen">On screen</button>`;
    document.querySelectorAll('.below').forEach((el, i) => place(el, 10, window.innerHeight + 100 + i * 30, 80, 20));
    place(document.getElementById('seen')!, 10, 10, 80, 20);
    const page = pageWorld(document, freshWorld(), { kind: 'snapshot', maxText: 100, maxElements: 3 }) as RawSnapshot;
    expect(page.elements).toEqual([
      { id: 1, role: 'button', name: 'On screen' },
      { id: 2, role: 'button', name: 'Below 1', offscreen: true, y: window.innerHeight + 100 },
      { id: 3, role: 'button', name: 'Below 2', offscreen: true, y: window.innerHeight + 130 },
    ]);
    expect(page.boxes).toEqual([{ id: 1, x: 10, y: 10, width: 80, height: 20 }]);
    expect(page.truncated).toBe(true);
    const whole = pageWorld(document, freshWorld(), { kind: 'snapshot', maxText: 100, maxElements: 6 }) as RawSnapshot;
    expect(whole.elements).toHaveLength(6);
    expect(whole.truncated).toBe(false);
  });

  it('gives no box and no number to an on-screen element cut from the list', () => {
    document.body.innerHTML = [1, 2, 3, 4].map((n) => `<button>Button ${n}</button>`).join('');
    document.querySelectorAll('button').forEach((el, i) => place(el, 10, 10 + i * 30, 80, 20));
    const world = freshWorld();
    const page = pageWorld(document, world, { kind: 'snapshot', maxText: 100, maxElements: 2 }) as RawSnapshot;
    expect(page.elements.map((e) => e.name)).toEqual(['Button 1', 'Button 2']);
    expect(page.boxes.map((b) => b.id)).toEqual(page.elements.map((e) => e.id));
    expect(world.ids.size).toBe(2);
    expect(page.truncated).toBe(true);
  });

  it('lists frame elements and whether each one shows', () => {
    document.body.innerHTML = `
      <iframe id="cf" title="Widget containing a Cloudflare security challenge" src="https://challenges.cloudflare.com/cdn-cgi/x"></iframe>
      <iframe id="rc" src="https://www.google.com/recaptcha/api2/anchor?k=x"></iframe>`;
    place(document.getElementById('cf')!, 10, 10, 300, 65);
    place(document.getElementById('rc')!, 0, 0, 0, 0);
    const page = snapshot(freshWorld());
    expect(page.frames).toEqual([
      { url: 'https://challenges.cloudflare.com/cdn-cgi/x', visible: true },
      { url: 'https://www.google.com/recaptcha/api2/anchor?k=x', visible: false },
    ]);
    expect(page.elements).toEqual([{ id: 1, role: 'clickable', name: 'Widget containing a Cloudflare security challenge' }]);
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
    expect(pageWorld(document, world, { kind: 'focusedSecret' })).toEqual({ secret: false });
    (document.getElementById('pw') as HTMLInputElement).focus();
    expect(pageWorld(document, world, { kind: 'focusedSecret' })).toEqual({ secret: true });
  });

  it("names a field's suggestions from its own list, else the page's shown options, and says when it offers none", () => {
    document.body.innerHTML = `
      <input id="city" role="combobox" aria-label="City" aria-controls="cities">
      <ul id="cities" role="listbox"><li role="option">Naples Campania, Italy</li><li role="option" style="display:none">Hidden</li></ul>
      <input id="where" aria-label="Where" aria-autocomplete="list">
      <input id="plain" aria-label="Plain">
      <ul role="listbox"><li role="option">Yerevan Armenia</li></ul>`;
    placeAll();
    const world = freshWorld();
    const ids = new Map(snapshot(world).elements.map((e) => [e.name, e.id]));
    const suggestions = (name: string) => pageWorld(document, world, { kind: 'suggestions', id: ids.get(name)! });
    expect(suggestions('City')).toEqual({ offered: true, names: ['Naples Campania, Italy'] } satisfies Suggestions);
    // No list of its own: the options the page shows.
    expect(suggestions('Where')).toEqual({ offered: true, names: ['Naples Campania, Italy', 'Yerevan Armenia'] });
    document.querySelectorAll('[role=listbox]').forEach((list) => list.remove());
    expect(suggestions('Plain')).toEqual({ offered: false, names: [] });
    expect(suggestions('Where')).toEqual({ offered: true, names: [] });
  });

  it('tells a type step whether the focus is still in its field, and whether it is on a secret one', () => {
    document.body.innerHTML = SIGN_IN;
    layout();
    const world = freshWorld();
    const email = snapshot(world).elements.find((e) => e.name === 'Email')!;
    const typingFocus = () => pageWorld(document, world, { kind: 'typingFocus', id: email.id });
    (document.getElementById('email') as HTMLInputElement).focus();
    expect(typingFocus()).toEqual({ secret: false, inField: true } satisfies TypingFocus);
    (document.getElementById('go') as HTMLButtonElement).focus();
    expect(typingFocus()).toEqual({ secret: false, inField: false });
    (document.getElementById('pw') as HTMLInputElement).focus();
    expect(typingFocus()).toEqual({ secret: true, inField: false });
    document.getElementById('email')!.remove();
    expect(typingFocus()).toEqual({ secret: true, inField: false });
    expect(pageWorld(document, world, { kind: 'typingFocus', id: 999 })).toEqual({ secret: true, inField: false });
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

  it('says a field sits inside a larger editor, where a select-all key would reach past it', () => {
    document.body.innerHTML = '<div data-box contenteditable aria-label="Story"><p>Intro</p>'
      + '<div data-box contenteditable role="textbox" aria-label="Caption">caption</div></div>';
    layout();
    const world = freshWorld();
    const byName = Object.fromEntries(snapshot(world).elements.map((e) => [e.name, e.id]));
    const focusField = (name: string) => pageWorld(document, world, { kind: 'focusField', id: byName[name], select: true });
    expect(focusField('Caption')).toEqual({ ok: true, selected: true, inEditor: true } satisfies FocusFieldResult);
    expect(window.getSelection()?.toString()).toBe('caption');
    expect(focusField('Story')).toEqual({ ok: true, selected: true });
  });

  it('checks a field before a type step clicks it, and has a date field focused instead', () => {
    document.body.innerHTML = `${SIGN_IN}<input data-box type="date" aria-label="Depart">`;
    layout();
    const world = freshWorld();
    const byName = Object.fromEntries(snapshot(world).elements.map((e) => [e.name, e.id]));
    const mark = (name: string) => pageWorld(document, world, { kind: 'markFields', id: byName[name] });
    expect(mark('Email')).toEqual({ ok: true, click: true } satisfies FieldMark);
    expect(mark('Depart')).toEqual({ ok: true, click: false });
    expect(mark('Password')).toEqual({ ok: false, reason: 'secret' });
    expect(mark('Sign in')).toEqual({ ok: false, reason: 'not_text' });
    expect(pageWorld(document, world, { kind: 'markFields', id: 999 })).toEqual({ ok: false, reason: 'not_found' });
  });

  describe('the field a type step types into after its click', () => {
    /* "Where to?" and a field shown beside it; the rest is hidden (no box) until a test places it. */
    const OVERLAY = `
      <input id="to" aria-label="Where to?" value="Ber">
      <input id="promo" aria-label="Promo code">
      <input id="pw" type="password" aria-label="Password">
      <input id="over" aria-label="Where else?">
      <div role="dialog"><input id="far" aria-label="Search places"></div>
      <input id="chat" aria-label="Message us">
    `;
    const setUp = () => {
      document.body.innerHTML = OVERLAY;
      place(document.body, 0, 0, 1000, 800);
      place(document.getElementById('to')!, 100, 100, 170, 56);
      place(document.getElementById('promo')!, 400, 100, 170, 56);
      place(document.getElementById('pw')!, 400, 300, 170, 56);
      const world = freshWorld();
      const ids = Object.fromEntries(snapshot(world).elements.map((e) => [e.name, e.id]));
      expect(pageWorld(document, world, { kind: 'markFields', id: ids['Where to?'] })).toEqual({ ok: true, click: true });
      const target = (select = false) => pageWorld(document, world, { kind: 'typingTarget', id: ids['Where to?'], select }) as TypingTarget;
      const idOf = (el: string) => world.byElement.get(document.getElementById(el)!);
      return { ids, target, idOf };
    };

    it('is the field itself while the focus stays there, with the caret moved to the end', () => {
      const { ids, target } = setUp();
      const to = document.getElementById('to') as HTMLInputElement;
      to.focus();
      to.setSelectionRange(0, 0);
      expect(target()).toEqual({ ok: true, id: ids['Where to?'], selected: false });
      expect(to.selectionStart).toBe(3);
      expect(target(true)).toEqual({ ok: true, id: ids['Where to?'], selected: true });
    });

    it.each([
      ['over the field', 'over', [120, 104, 300, 48]],
      ['in a dialog', 'far', [500, 400, 300, 48]],
    ] as const)('is a field the click opened %s and moved the focus to', (_where, id, [x, y, w, h]) => {
      const { target, idOf } = setUp();
      place(document.getElementById(id)!, x, y, w, h);
      (document.getElementById(id) as HTMLInputElement).focus();
      const got = target();
      expect(got).toMatchObject({ ok: true, selected: false });
      expect(got.ok && got.id).toBe(idOf(id));
    });

    it('is refused when the focus went to a field that was shown before, or to a new one off to a side', () => {
      const { ids, target, idOf } = setUp();
      document.getElementById('promo')!.focus();
      expect(target()).toEqual({ ok: false, reason: 'focus_elsewhere', id: ids['Promo code'] });
      place(document.getElementById('chat')!, 700, 600, 200, 40);
      document.getElementById('chat')!.focus();
      const got = target();
      expect(got).toMatchObject({ ok: false, reason: 'focus_elsewhere' });
      expect(!got.ok && 'id' in got && got.id).toBe(idOf('chat'));
    });

    it('is refused when the focus is on a secret field, and focuses the field when the focus is nowhere', () => {
      const { ids, target } = setUp();
      document.getElementById('pw')!.focus();
      expect(target()).toEqual({ ok: false, reason: 'secret' });
      (document.activeElement as HTMLElement).blur();
      expect(target()).toEqual({ ok: true, id: ids['Where to?'], selected: false });
      expect(document.activeElement).toBe(document.getElementById('to'));
    });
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

  it('runs from its source text, so it needs nothing from this module', () => {
    document.body.innerHTML = SIGN_IN;
    layout();
    const read = () => new Function(`return ${pageWorldSource({ kind: 'snapshot', maxText: 100, maxElements: 300 })}`)() as RawSnapshot;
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

describe('grids', () => {
  /* A date picker's month as Booking marks it up: a role=grid table named by
     the heading before it, weekdays in an aria-hidden head, one checkbox per
     day showing the day's number. January 2027 starts on a Friday. */
  const day = (n: number, disabled = false) => {
    const weekday = ['Friday', 'Saturday', 'Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday'][(n - 1) % 7];
    return `<td role="gridcell"><span data-box="30x30" role="checkbox" aria-checked="false" aria-disabled="${disabled}" aria-label="${weekday}, ${n} January 2027"><span>${n}</span></span></td>`;
  };
  const MONTH = `
    <h3 id="jan">January 2027</h3>
    <table role="grid" aria-labelledby="jan">
      <thead aria-hidden="true"><tr>${['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map((d) => `<th>${d}</th>`).join('')}</tr></thead>
      <tbody>
        <tr><td aria-hidden="true"></td><td></td><td></td><td></td>${day(1, true)}${day(2)}${day(3)}</tr>
        <tr>${[4, 5, 6, 7, 8, 9, 10].map((n) => day(n)).join('')}</tr>
      </tbody>
    </table>`;

  it('marks the days of a month as cells of a grid with its label and weekdays', () => {
    document.body.innerHTML = MONTH;
    layout();
    const page = snapshot(freshWorld());
    expect(page.grids).toEqual([{ id: 1, label: 'January 2027', columns: ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'] }]);
    const first = page.elements.find((e) => e.name === 'Friday, 1 January 2027')!;
    expect(first).toMatchObject({ role: 'checkbox', text: '1', disabled: true, cell: { grid: 1, row: 0, col: 4 } });
    expect(page.elements.find((e) => e.name === 'Monday, 4 January 2027')).toMatchObject({ text: '4', cell: { grid: 1, row: 1, col: 0 } });
    expect(pageAnswer(page, []).grids).toEqual(page.grids);
  });

  it('leaves the month arrows in a header row out of the grid', () => {
    document.body.innerHTML = MONTH.replace(
      '<thead aria-hidden="true">',
      '<thead><tr><th><button data-box aria-label="Previous month">‹</button></th><th colspan="5"></th><th><button data-box aria-label="Next month">›</button></th></tr>',
    );
    layout();
    const page = snapshot(freshWorld());
    expect(page.grids).toHaveLength(1);
    for (const name of ['Previous month', 'Next month']) expect(page.elements.find((e) => e.name === name)?.cell).toBeUndefined();
    expect(page.elements.filter((e) => e.cell).every((e) => e.cell!.row >= 0)).toBe(true);
  });

  it('leaves a grid on screen and its label out of the text', () => {
    document.body.innerHTML = `${MONTH}<p>Prices in euros</p>`;
    placeAll();
    const page = snapshot(freshWorld());
    expect(page.grids).toHaveLength(1);
    expect(page.text).toBe('Prices in euros');
  });

  it('leaves as a list a layout table with long cells, and a table with fewer than 4 controls', () => {
    const long = (n: number) => `<td><a data-box href="/hotel/${n}">Hotel number ${n} in the old town, near the sea</a></td>`;
    const short = (n: number) => `<td><button data-box>${n}</button></td>`;
    document.body.innerHTML = `
      <table><tr>${long(1)}${long(2)}</tr><tr>${long(3)}${long(4)}</tr></table>
      <table><tr>${short(1)}${short(2)}</tr><tr>${short(3)}<td></td></tr></table>`;
    layout();
    const page = snapshot(freshWorld());
    expect(page.grids).toEqual([]);
    expect(page.elements.every((e) => e.cell === undefined && e.text === undefined)).toBe(true);
    expect(pageAnswer(page, [])).not.toHaveProperty('grids');
  });

  it('leaves as a list a table whose colspans push a control past the column limit', () => {
    const row = (r: number) => `<tr><td colspan="1000"></td>${[1, 2, 3].map((c) => `<td><button>${r * 3 + c}</button></td>`).join('')}</tr>`;
    document.body.innerHTML = `<table>${[0, 1].map(row).join('')}</table>`;
    placeAll();
    const page = snapshot(freshWorld());
    expect(page.grids).toEqual([]);
    expect(page.elements.every((e) => e.cell === undefined)).toBe(true);
  });

  it('leaves as text a data table with one link per row, and its heading', () => {
    const names = ['Ada Lovelace', 'Alan Turing', 'Grace Hopper', 'Edsger Dijkstra', 'Barbara Liskov'];
    const rows = names.map((n, i) => `<tr><td>${n}</td><td>USD ${100 + i}</td><td><a href="/e/${i}">Edit</a></td></tr>`).join('');
    document.body.innerHTML = `<h2>Users</h2><table><thead><tr><th>Name</th><th>Price</th><th>Action</th></tr></thead><tbody>${rows}</tbody></table>`;
    placeAll();
    const page = snapshot(freshWorld());
    expect(page.grids).toEqual([]);
    expect(page.text).toContain('Users');
    expect(page.text).toContain('Ada Lovelace');
    expect(page.text).toContain('USD 100');
    expect(page.elements.filter((e) => e.name === 'Edit').every((e) => e.cell === undefined)).toBe(true);
  });
});

describe('months of day buttons without a table', () => {
  const WEEKDAYS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
  const CELL = 48;
  type Month = {
    label: string;
    /** The column of day 1, Monday first. */
    first: number;
    days: number[];
    x: number;
    y: number;
    price?: (day: number) => string;
    iso?: string;
    header?: boolean;
    /** The rows beside the name and weekdays in one box, not in a box of their own. */
    flat?: boolean;
    /** Text in the month's box after its rows, placed by `render`. */
    note?: string;
    /** A week of past days before the rows: numbers without buttons. */
    past?: number[];
    /** The distance between two days and a day's own box, when not CELL. */
    step?: number;
    size?: number;
  };
  /* A month as Google marks it up: a rowgroup holding its name, an
     aria-hidden weekday row, then a box of week rows of gridcells, each
     holding a role=button with the day and its price. */
  const monthHtml = (m: Month, key: string) => {
    const cell = (n: number) => `<div role="gridcell"${m.iso ? ` data-iso="${m.iso}-${String(n).padStart(2, '0')}"` : ''}><div role="button" tabindex="-1" id="${key}-${n}"><span>${n}</span>${m.price ? ` <span>${m.price(n)}</span>` : ''}</div></div>`;
    const weeks = new Map<number, number[]>();
    for (const n of m.days) {
      const week = Math.floor((m.first + n - 1) / 7);
      weeks.set(week, [...(weeks.get(week) ?? []), n]);
    }
    const past = m.past ? `<div role="row" id="${key}-past">${m.past.map((n) => `<div role="gridcell"><div>${n}</div></div>`).join('')}</div>` : '';
    const rows = past + [...weeks.values()].map((days) => `<div role="row">${days.map(cell).join('')}</div>`).join('');
    return `
    <div role="rowgroup">
      <div id="${key}-label">${m.label}</div>
      ${m.header === false ? '' : `<div id="${key}-head" aria-hidden="true">${WEEKDAYS.map((d) => `<div>${d}</div>`).join('')}</div>`}
      ${m.flat ? rows : `<div>${rows}</div>`}
      ${m.note ? `<p data-at="100,700">${m.note}</p>` : ''}
    </div>`;
  };
  const placeMonth = (m: Month, key: string) => {
    place(document.getElementById(`${key}-label`)!, m.x, m.y - 60, 7 * CELL, 20);
    document.getElementById(`${key}-head`)?.querySelectorAll('div').forEach((head, col) => place(head, m.x + col * CELL, m.y - 30, CELL, 20));
    // The week of past days sits just above the first row of buttons.
    const past = document.getElementById(`${key}-past`);
    if (past) place(past, m.x, m.y + (Math.floor((m.first + m.days[0] - 1) / 7) - 1) * CELL, 7 * CELL, CELL);
    const step = m.step ?? CELL;
    for (const n of m.days) {
      const at = m.first + n - 1;
      place(document.getElementById(`${key}-${n}`)!, m.x + (at % 7) * step, m.y + Math.floor(at / 7) * step, m.size ?? step, m.size ?? step);
    }
  };
  const render = (months: Month[], before = '') => {
    document.body.innerHTML = before + months.map((m, at) => monthHtml(m, `m${at}`)).join('');
    place(document.body, 0, 0, 1024, 768);
    months.forEach((m, at) => placeMonth(m, `m${at}`));
    for (const el of Array.from(document.querySelectorAll('[data-at]'))) {
      const [x, y] = el.getAttribute('data-at')!.split(',').map(Number);
      place(el, x, y, 120, 30);
    }
    return snapshot(freshWorld());
  };
  const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, at) => from + at);
  /* December 2026 from the 17th (the days before have no button), January 2027 with prices. */
  const DECEMBER: Month = { label: 'December', first: 1, days: range(17, 31), x: 100, y: 200 };
  const JANUARY: Month = { label: 'January 2027', first: 4, days: range(1, 31), x: 500, y: 200, price: (n) => `€${400 + n}` };

  it('draws each month as a grid named by the text above it, with its weekdays', () => {
    const page = render([DECEMBER, JANUARY]);
    expect(page.grids).toEqual([
      { id: 1, label: 'December', columns: WEEKDAYS },
      { id: 2, label: 'January 2027', columns: WEEKDAYS },
    ]);
    const byText = (grid: number, text: string) => page.elements.find((e) => e.cell?.grid === grid && (e.text || e.name) === text);
    expect(byText(1, '17')).toMatchObject({ role: 'button', cell: { grid: 1, row: 0, col: 3 } });
    expect(byText(2, '1 €401')).toMatchObject({ cell: { grid: 2, row: 0, col: 4 } });
    expect(byText(2, '12 €412')).toMatchObject({ cell: { grid: 2, row: 2, col: 1 } });
    expect(page.elements.filter((e) => e.cell?.grid === 2)).toHaveLength(31);
    // The names and weekdays are in the grids, so the page text leaves them out.
    expect(page.text).not.toContain('January');
    expect(page.text).not.toContain('M T W');
  });

  it.each(['1 234 kr', '1234 zł', 'US$408', 'R$ 1.234', '1,2 Tsd. €', '₹1.2 लाख'])('reads a day with a price in %s as a day', (price) => {
    expect(render([{ ...JANUARY, price: () => price }]).grids).toHaveLength(1);
  });

  it.each(['adults', 'March'])('leaves days followed by a word, %s, as a list', (word) => {
    expect(render([{ ...JANUARY, price: () => word }]).grids).toEqual([]);
  });

  it('finds the name and weekdays in the box that holds the week rows too', () => {
    const page = render([{ ...JANUARY, flat: true }]);
    expect(page.grids).toEqual([{ id: 1, label: 'January 2027', columns: WEEKDAYS }]);
  });

  it('takes the weekdays, not a week of past days, as the columns, and leaves both out of the text', () => {
    const page = render([{ ...DECEMBER, flat: true, past: range(7, 13) }]);
    expect(page.grids).toEqual([{ id: 1, label: 'December', columns: WEEKDAYS }]);
    expect(page.text).not.toContain('December');
  });

  it('keeps other text in the month\'s box in the page text, and leaves out its name and weekdays', () => {
    const page = render([{ ...JANUARY, flat: true, note: 'Prices are round trip in EUR' }]);
    expect(page.text).toContain('Prices are round trip in EUR');
    expect(page.text).not.toContain('January');
    expect(page.text).not.toContain('M T W');
  });

  it('names a month by the dates its days carry, in the page language', () => {
    document.documentElement.lang = 'de';
    try {
      const page = render([{ ...DECEMBER, iso: '2026-12' }]);
      expect(page.grids.map((grid) => grid.label)).toEqual(['Dezember 2026']);
    } finally {
      document.documentElement.lang = '';
    }
  });

  it('names a month by its dates when the page language is no language tag', () => {
    document.documentElement.lang = 'en_US';
    try {
      const page = render([{ ...DECEMBER, iso: '2026-12' }]);
      expect(page.grids.map((grid) => grid.label)).toEqual([new Date(2026, 11, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })]);
    } finally {
      document.documentElement.lang = '';
    }
  });

  it('draws a month whose days sit apart, as Skyscanner spaces them', () => {
    // Days of 36 px every 52 px: Sunday to Monday is 314 px back.
    const page = render([{ label: 'March 2027', first: 0, days: range(1, 31), x: 541, y: 200, header: false, step: 52, size: 36 }]);
    expect(page.grids.map((grid) => grid.label)).toEqual(['March 2027']);
    expect(page.elements.filter((e) => e.cell)).toHaveLength(31);
  });

  it('keeps a month cut by its frame, its days under their own weekdays', () => {
    // February 2027 starts on a Monday; only its weekend shows, or only its first two columns.
    const weekend: Month = { label: 'February 2027', first: 0, days: [6, 7, 13, 14, 20, 21, 27, 28], x: 100, y: 200 };
    const start: Month = { label: 'February 2027', first: 0, days: [1, 2, 8, 9, 15, 16, 22, 23], x: 100, y: 200 };
    for (const [month, cols] of [[weekend, [5, 6]], [start, [0, 1]]] as const) {
      const page = render([month]);
      expect(page.grids).toHaveLength(1);
      expect(new Set(page.elements.filter((e) => e.cell).map((e) => e.cell!.col))).toEqual(new Set(cols));
    }
  });

  it('keeps two months apart when the read lists them out of page order', () => {
    // February above the screen and March below it: the read lists them by distance.
    const page = render([
      { label: 'February 2027', first: 0, days: range(1, 28), x: 100, y: -400 },
      { label: 'March 2027', first: 0, days: range(1, 31), x: 100, y: 1000 },
    ]);
    expect(page.grids.map((grid) => grid.label)).toEqual(['February 2027', 'March 2027']);
    expect(page.elements.filter((e) => e.cell?.grid === 1)).toHaveLength(28);
    expect(page.elements.filter((e) => e.cell?.grid === 2)).toHaveLength(31);
  });

  it('is not misled by a button that starts with a number, next to the first days', () => {
    // In the row of December's 17th, where the 14th would be.
    const page = render([DECEMBER], '<button data-at="100,300">2 passengers</button>');
    expect(page.grids).toHaveLength(1);
    expect(page.elements.find((e) => e.name === '2 passengers')?.cell).toBeUndefined();
    expect(page.elements.filter((e) => e.cell)).toHaveLength(15);
  });

  it('is not misled by a button of another size that shows only a number, next to the first days', () => {
    const page = render([DECEMBER], '<button data-at="100,300">1</button>');
    expect(page.grids).toHaveLength(1);
    expect(page.elements.filter((e) => e.cell)).toHaveLength(15);
  });

  it('leaves one row of page numbers as a list', () => {
    expect(render([{ label: 'Pages', first: 0, days: range(1, 7), x: 100, y: 200, header: false }]).grids).toEqual([]);
  });

  it('leaves numbers in rows of five as a list', () => {
    document.body.innerHTML = monthHtml({ label: 'Seats', first: 0, days: range(1, 10), x: 100, y: 200, header: false }, 's');
    place(document.body, 0, 0, 1024, 768);
    for (const n of range(1, 10)) place(document.getElementById(`s-${n}`)!, 100 + ((n - 1) % 5) * CELL, 200 + Math.floor((n - 1) / 5) * CELL, CELL, CELL);
    expect(snapshot(freshWorld()).grids).toEqual([]);
  });
});

describe('zones', () => {
  const vh = () => window.innerHeight;
  const placeAt = (selector: string, y: number, height = 20) => {
    document.querySelectorAll(selector).forEach((el, i) => place(el, 10, y + i * (height + 10), 100, height));
  };

  it('sends a filter three screens down with where it is and its section, a legend and its h2 counted once', () => {
    document.body.innerHTML = `
      <main><h2 id="top">Search</h2><button id="go">Search</button></main>
      <aside><fieldset><legend>Review score</legend><h2 class="dup">Review score</h2>
        <input type="checkbox" id="superb" aria-label="Superb: 9+"></fieldset></aside>`;
    place(document.body, 0, 0, 800, 4 * vh());
    placeAt('#top', 0);
    placeAt('#go', 30);
    placeAt('legend', 3 * vh());
    placeAt('.dup', 3 * vh() + 2);
    placeAt('#superb', 3 * vh() + 30);
    const page = snapshot(freshWorld());
    expect(page.sections.map((section) => section.title)).toEqual(['Search', 'Review score']);
    const superb = page.elements.find((e) => e.name === 'Superb: 9+')!;
    expect(superb).toMatchObject({ offscreen: true, y: 3 * vh() + 30, section: 2 });
    // On screen: no place, section or card; the agent lists it in full.
    expect(page.elements.find((e) => e.name === 'Search')).toEqual({ id: expect.any(Number), role: 'button', name: 'Search' });
  });

  it('groups 25 like blocks as one card group titled by their headings, which open no section', () => {
    const card = (n: number) => `<div class="card hotel"><h3>Hotel ${n}</h3><a href="/h/${n}">Hotel ${n}</a><input type="checkbox" aria-label="Compare"></div>`;
    const row = (n: number) => `<div class="row"><input type="checkbox" aria-label="Filter ${n}"></div>`;
    document.body.innerHTML = `
      <h2 id="results">Search results</h2><button id="sort">Sort</button>
      <div id="list">${Array.from({ length: 25 }, (_, i) => card(i + 1)).join('')}</div>
      <fieldset><legend>Facilities</legend>${[1, 2, 3, 4, 5].map(row).join('')}</fieldset>`;
    place(document.body, 0, 0, 800, 10 * vh());
    placeAt('#results', 0);
    placeAt('#sort', 30);
    placeAt('.card h3, .card a, .card input', vh() + 10);
    placeAt('legend, .row input', 9 * vh());
    const page = snapshot(freshWorld());
    expect(page.cards).toEqual([{ group: 1, titles: Array.from({ length: 25 }, (_, i) => `Hotel ${i + 1}`), section: 1 }]);
    expect(page.sections.map((section) => section.title)).toEqual(['Search results', 'Facilities']);
    const compare = page.elements.filter((e) => e.name === 'Compare');
    expect(compare).toHaveLength(25);
    expect(compare[3].card).toEqual({ group: 1, item: 3 });
    expect(page.elements.filter((e) => e.name.startsWith('Filter')).every((e) => e.card === undefined)).toBe(true);
  });

  it('gives a card place to a badge that sits deeper in its card than the ancestors searched for groups', () => {
    const deep = (n: number) => `${'<div>'.repeat(12)}<button aria-label="Guest favourite ${n}">★</button>${'</div>'.repeat(12)}`;
    const card = (n: number) => `<div class="card hotel"><h3>Hotel ${n}</h3><a href="/h/${n}">Hotel ${n}</a><input type="checkbox" aria-label="Compare">${deep(n)}</div>`;
    document.body.innerHTML = `<h2 id="results">Search results</h2><div id="list">${Array.from({ length: 5 }, (_, i) => card(i + 1)).join('')}</div>`;
    place(document.body, 0, 0, 800, 10 * vh());
    placeAt('#results', 0);
    placeAt('.card h3, .card a, .card input, .card button', vh() + 10);
    const page = snapshot(freshWorld());
    const badges = page.elements.filter((e) => e.name.startsWith('Guest favourite'));
    expect(badges.map((e) => e.card)).toEqual(Array.from({ length: 5 }, (_, i) => ({ group: 1, item: i })));
  });

  it('keeps filter groups out of cards and takes far hotels that list only a "Compare" into the hotels', () => {
    const group = (g: number) => `<div class="group"><fieldset><legend>Group ${g}</legend><h2 class="dup">Group ${g}</h2>${
      [1, 2, 3].map((n) => `<input type="checkbox" class="filter" aria-label="Filter ${g}.${n}">`).join('')}</fieldset></div>`;
    const hotel = (n: number) => `<div class="card hotel"><h3><a class="title" href="/h/${n}">Hotel ${n}</a></h3><a class="map" href="/map/${n}">Show on map</a><input type="checkbox" class="compare" aria-label="Compare"></div>`;
    document.body.innerHTML = `
      <aside><div id="filters">${Array.from({ length: 15 }, (_, i) => group(i + 1)).join('')}</div></aside>
      <main><h2 id="results">Search results</h2><button id="sort">Sort</button>
        <div id="list">${Array.from({ length: 25 }, (_, i) => hotel(i + 1)).join('')}</div></main>`;
    place(document.body, 0, 0, 800, 40 * vh());
    placeAt('#results', 0);
    placeAt('#sort', 30);
    placeAt('legend, .dup, .filter', vh() + 10);
    // The 10 nearest hotels list their title, map link and "Compare"; the far ones only their "Compare".
    document.querySelectorAll('.card').forEach((card, i) => {
      const y = 20 * vh() + i * 200;
      place(card.querySelector('h3')!, 10, y, 100, 20);
      place(card.querySelector('.compare')!, 10, y + 60, 20, 20);
      if (i < 10) {
        place(card.querySelector('.title')!, 10, y, 100, 20);
        place(card.querySelector('.map')!, 10, y + 30, 100, 20);
      }
    });
    const page = pageWorld(document, freshWorld(), { kind: 'snapshot', maxText: 0, maxElements: 70 }) as RawSnapshot;
    const titles = new Map(page.sections.map((section) => [section.id, section.title]));
    expect([...titles.values()].sort()).toEqual([...Array.from({ length: 15 }, (_, i) => `Group ${i + 1}`), 'Search results'].sort());
    expect(page.cards).toEqual([{ group: 1, titles: Array.from({ length: 25 }, (_, i) => `Hotel ${i + 1}`), section: [...titles].find(([, t]) => t === 'Search results')![0] }]);
    const filters = page.elements.filter((e) => e.name.startsWith('Filter'));
    expect(filters).toHaveLength(45);
    expect(filters.every((e) => e.card === undefined && titles.get(e.section!)?.startsWith('Group'))).toBe(true);
    const compare = page.elements.filter((e) => e.name === 'Compare');
    expect(compare).toHaveLength(25);
    expect(compare.map((e) => e.card?.item)).toEqual(Array.from({ length: 25 }, (_, i) => i));
  });

  it('never makes cards of the rows of a table drawn as a grid', () => {
    const cell = (n: number) => `<td><button>${n}</button></td>`;
    document.body.innerHTML = `<table>${[0, 1, 2].map((r) => `<tr>${[1, 2, 3].map((c) => cell(r * 3 + c)).join('')}</tr>`).join('')}</table>`;
    place(document.body, 0, 0, 800, 3 * vh());
    placeAt('button', vh() + 50);
    const page = snapshot(freshWorld());
    expect(page.grids).toHaveLength(1);
    expect(page.cards).toEqual([]);
  });

  it('marks the controls listed past the limit below the screen offscreen when the screen alone fills the limit', () => {
    const links = Array.from({ length: 400 }, (_, n) => `<a class="on" href="/l/${n}">Link ${n}</a>`).join('');
    const boxes = Array.from({ length: 50 }, (_, n) => `<input type="checkbox" class="below" aria-label="Filter ${n}">`).join('');
    document.body.innerHTML = `${links}${boxes}`;
    place(document.body, 0, 0, 800, 10 * vh());
    document.querySelectorAll('.on').forEach((el, i) => place(el, 10 + (i % 8) * 90, 10 + Math.floor(i / 8) * 12, 80, 10));
    placeAt('.below', 3 * vh());
    const page = snapshot(freshWorld());
    const filters = page.elements.filter((e) => e.name.startsWith('Filter'));
    expect(filters).toHaveLength(50);
    expect(filters.every((e) => e.offscreen === true && typeof e.y === 'number')).toBe(true);
    const boxed = new Set(page.boxes.map((b) => b.id));
    expect(filters.some((e) => boxed.has(e.id))).toBe(false);
  });

  it('lists what is off the screen nearest first, then more controls past the limit', () => {
    document.body.innerHTML = `
      <button id="seen">Seen</button><button id="above">Above</button><button id="near">Near below</button>
      <button class="far">Far</button><button class="far">Far</button><input type="checkbox" id="filter" aria-label="Far filter">`;
    place(document.body, 0, -1000, 800, 20_000);
    placeAt('#seen', 10);
    placeAt('#above', -50);
    placeAt('#near', vh() + 10);
    placeAt('.far', vh() + 5000);
    placeAt('#filter', vh() + 9000);
    const page = pageWorld(document, freshWorld(), { kind: 'snapshot', maxText: 0, maxElements: 3 }) as RawSnapshot;
    expect(page.elements.map((e) => e.name)).toEqual(['Seen', 'Near below', 'Above', 'Far filter']);
    expect(page.truncated).toBe(true);
  });

  it('keeps the 100 sections nearest the screen, numbered in page order', () => {
    document.body.innerHTML = Array.from({ length: 120 }, (_, i) => `<h2>Part ${i}</h2>`).join('');
    place(document.body, 0, -6000, 800, 20_000);
    document.querySelectorAll('h2').forEach((h, i) => place(h, 10, (i - 110) * 50, 100, 20));
    const page = snapshot(freshWorld());
    expect(page.sections).toHaveLength(100);
    expect(page.sections[0]).toEqual({ id: 1, title: 'Part 20', y: -4500 });
    expect(page.sections[99]).toEqual({ id: 100, title: 'Part 119', y: 450 });
    expect(pageAnswer(page, []).sections).toEqual(page.sections);
  });
});

describe('an open dialog', () => {
  const byId = (id: string) => document.getElementById(id)!;
  /* A compose window labelled by an id that is missing, and a date popover the page portals after it. */
  const COMPOSE = `
    <button id="compose-button">Compose</button>
    <div id="compose" role="dialog" aria-modal="true" aria-labelledby="compose-email-dialog">
      <h2 id="compose-email-dialog-title">New Message</h2>
      <input id="to" aria-label="To">
      <button id="trash"></button>
    </div>`;
  const POPOVER = '<div id="popover" role="dialog"><button id="day">28</button></div>';
  const lay = () => {
    place(document.body, 0, 0, 1280, 800);
    place(byId('compose-button'), 16, 80, 120, 40);
    place(byId('compose'), 800, 280, 460, 480);
    place(byId('compose-email-dialog-title'), 820, 290, 200, 30);
    place(byId('to'), 820, 330, 420, 32);
    place(byId('trash'), 1216, 706, 24, 24);
    const popover = document.getElementById('popover');
    if (popover) {
      place(popover, 820, 560, 300, 200);
      place(byId('day'), 900, 600, 40, 40);
    }
  };
  const entry = (page: RawSnapshot, name: string) => page.elements.find((e) => e.name === name)!;

  it('titles a dialog labelled by a missing id with its heading, and marks the elements inside it', () => {
    document.body.innerHTML = COMPOSE;
    lay();
    const page = snapshot(freshWorld());
    expect(page.dialog).toEqual({ title: 'New Message', box: { x: 800, y: 280, width: 460, height: 480 }, modal: true });
    expect(entry(page, 'To').in_dialog).toBe(true);
    expect(page.elements.find((e) => e.role === 'button' && e.name === '')?.in_dialog).toBe(true);
    expect(entry(page, 'Compose').in_dialog).toBeUndefined();
  });

  it('marks in_window the elements of the page\'s dialog and of a dialog opened over it, not of one opened before it', () => {
    document.body.innerHTML = COMPOSE + POPOVER;
    lay();
    const page = snapshot(freshWorld());
    expect(page.dialog).toMatchObject({ box: { x: 820, y: 560 } });
    const flags = (name: string) => [entry(page, name).in_dialog, entry(page, name).in_window];
    expect(flags('28')).toEqual([true, true]);
    expect(flags('To')).toEqual([true, undefined]);
    expect(flags('Compose')).toEqual([undefined, undefined]);
    // The focus stays in the compose window's field while the date popover is open over it.
    (byId('to') as HTMLInputElement).focus();
    const typing = snapshot(freshWorld());
    expect(typing.dialog).toMatchObject({ title: 'New Message' });
    expect([entry(typing, 'To').in_window, entry(typing, '28').in_window]).toEqual([true, true]);
    // Inside the compose window's markup, the popover is still its own nearest dialog.
    byId('compose').appendChild(byId('popover'));
    (byId('day') as HTMLButtonElement).focus();
    const nested = snapshot(freshWorld());
    expect([entry(nested, '28').in_window, entry(nested, 'To').in_window]).toEqual([true, undefined]);
  });

  it('compares a dialog in a shadow root by its host: one placed before the window is under it, one inside it is in it', () => {
    document.body.innerHTML = `<div id="banner-host"></div>${COMPOSE}`;
    const banner = byId('banner-host').attachShadow({ mode: 'open' });
    banner.innerHTML = '<div role="dialog" aria-label="Cookies"><button id="accept">Accept cookies</button></div>';
    const picker = byId('compose').appendChild(document.createElement('div'));
    picker.attachShadow({ mode: 'open' }).innerHTML = '<div role="dialog"><button>29</button></div>';
    lay();
    const bannerDialog = banner.querySelector('[role="dialog"]')!;
    place(bannerDialog, 0, 700, 400, 60);
    place(banner.getElementById('accept')!, 10, 710, 120, 40);
    const pickerDialog = picker.shadowRoot!.querySelector('[role="dialog"]')!;
    place(pickerDialog, 820, 420, 200, 60);
    place(pickerDialog.querySelector('button')!, 830, 430, 40, 40);
    (byId('to') as HTMLInputElement).focus();
    const page = snapshot(freshWorld());
    expect(page.dialog).toMatchObject({ title: 'New Message' });
    expect([entry(page, 'Accept cookies').in_dialog, entry(page, 'Accept cookies').in_window]).toEqual([true, undefined]);
    expect(entry(page, '29').in_window).toBe(true);
  });

  it('gives the popover over the compose window, unless the focus is in the compose window, and modal follows aria-modal', () => {
    document.body.innerHTML = COMPOSE + POPOVER;
    lay();
    expect(snapshot(freshWorld()).dialog).toMatchObject({ title: '', modal: false, box: { x: 820, y: 560 } });
    (byId('to') as HTMLInputElement).focus();
    expect(snapshot(freshWorld()).dialog).toMatchObject({ title: 'New Message', modal: true });
    byId('compose').appendChild(byId('popover'));
    (byId('day') as HTMLButtonElement).focus();
    expect(snapshot(freshWorld()).dialog).toMatchObject({ modal: false, box: { x: 820, y: 560 } });
  });

  it('sends no dialog when none is open', () => {
    document.body.innerHTML = '<button id="compose-button">Compose</button><div id="compose" role="dialog" style="display: none"><input aria-label="To"></div>';
    place(byId('compose-button'), 16, 80, 120, 40);
    expect(snapshot(freshWorld()).dialog).toBeNull();
    expect(pageAnswer(snapshot(freshWorld()), [])).not.toHaveProperty('dialog');
  });

  it('answers with a box on each element on screen and none on those off it', () => {
    document.body.innerHTML = `${COMPOSE}<a id="archive" href="/archive">Archive</a>`;
    lay();
    place(byId('archive'), 16, 2400, 120, 32);
    const answer = pageAnswer(snapshot(freshWorld()), []);
    expect(problems(pageShape, answer)).toEqual([]);
    const byName = (name: string) => answer.elements.find((e) => e.name === name)!;
    expect(byName('To').box).toEqual({ x: 820, y: 330, width: 420, height: 32 });
    expect(byName('Archive')).toMatchObject({ offscreen: true });
    expect(byName('Archive').box).toBeUndefined();
    expect(answer.dialog).toMatchObject({ title: 'New Message', modal: true });
  });
});

describe('a node the page redraws in place', () => {
  /* A dialog's footer and two result cards, each laid out on screen. */
  const draw = (html: string) => {
    document.body.innerHTML = html;
    place(document.body, 0, 0, 1024, 768);
    for (const el of Array.from(document.querySelectorAll('[data-at]'))) {
      const [x, y] = el.getAttribute('data-at')!.split(',').map(Number);
      place(el, x, y, 120, 36);
    }
  };
  const idOfName = (page: RawSnapshot, name: string) => page.elements.filter((e) => e.name === name).map((e) => e.id);
  const footer = (button: string) => `<div><span>Press to find a round-trip ticket</span><button data-at="700,700">${button}</button></div>`;

  it('keeps the number of a button redrawn in the same place with the same name', () => {
    const world = freshWorld();
    draw(footer('Apply'));
    const [before] = idOfName(snapshot(world), 'Apply');
    draw(footer('Apply'));
    expect(idOfName(snapshot(world), 'Apply')).toEqual([before]);
  });

  it('gives a new number to another name, or the same name elsewhere', () => {
    const world = freshWorld();
    draw(footer('Apply'));
    const [before] = idOfName(snapshot(world), 'Apply');
    draw(footer('Reset'));
    expect(idOfName(snapshot(world), 'Reset')[0]).not.toBe(before);
    draw(`<div><span>Press to find a round-trip ticket</span><button data-at="700,600">Apply</button></div>`);
    expect(idOfName(snapshot(world), 'Apply')[0]).not.toBe(before);
  });

  it('gives new numbers to repeated "Delete" buttons when the rows are drawn again', () => {
    const row = (item: string, y: number) => `<div><span>${item}</span><span><button data-at="600,${y}">Edit</button><button data-at="740,${y}">Delete</button></span></div>`;
    const world = freshWorld();
    draw(row('Item A', 100) + row('Item B', 200));
    const before = idOfName(snapshot(world), 'Delete');
    // A was deleted elsewhere and the list redrawn: B sits where A was.
    draw(row('Item B', 100));
    expect(idOfName(snapshot(world), 'Delete').filter((id) => before.includes(id))).toEqual([]);
  });

  it('gives a new number to a carousel\'s next card drawn where the last one was', () => {
    const cards = (shown: string, waiting: string) => `<div id="strip" style="overflow: hidden">
      <div><span>${shown}</span><button data-at="120,120">Select</button></div>
      <div><span>${waiting}</span><button data-at="420,120">Select</button></div></div>`;
    const world = freshWorld();
    draw(cards('BA 973', 'LH 401'));
    place(document.getElementById('strip')!, 100, 100, 200, 100);
    const [before] = snapshot(world).elements.filter((e) => e.name === 'Select' && !e.offscreen).map((e) => e.id);
    draw(cards('LH 401', 'BA 973'));
    place(document.getElementById('strip')!, 100, 100, 200, 100);
    const after = snapshot(world).elements.filter((e) => e.name === 'Select' && !e.offscreen).map((e) => e.id);
    expect(after).not.toContain(before);
  });

  it('gives new numbers to "Select" buttons whose cards were re-sorted under them', () => {
    const card = (flight: string, y: number) => `<div><span>${flight}</span><button data-at="700,${y}">Select</button></div>`;
    const world = freshWorld();
    draw(card('BA 973, $510', 100) + card('LH 401, $522', 300));
    const before = idOfName(snapshot(world), 'Select');
    draw(card('LH 401, $522', 100) + card('BA 973, $510', 300));
    const after = idOfName(snapshot(world), 'Select');
    expect(after.filter((id) => before.includes(id))).toEqual([]);
  });
});

describe('elements cut off by an ancestor\'s edge', () => {
  /* A strip that shows 300 px of what it holds, as a date picker's months
     slide in one; past its edge, inside the viewport, nothing shows. */
  const setUp = (inner: string) => {
    document.body.innerHTML = `<div id="strip" style="overflow: hidden">${inner}</div>`;
    place(document.body, 0, 0, 1024, 768);
    place(document.getElementById('strip')!, 100, 100, 300, 200);
    for (const el of Array.from(document.querySelectorAll('[data-at]'))) {
      const [x, y] = el.getAttribute('data-at')!.split(',').map(Number);
      place(el, x, y, 48, 30);
    }
    return snapshot(freshWorld());
  };

  it('lists what is past the edge as not on screen, with no box, and leaves its text out', () => {
    const page = setUp(`
      <button data-at="120,120">In</button><button data-at="900,120">Past</button>
      <span data-at="120,200">Shown note</span><span data-at="900,200">Hidden note</span>`);
    const byName = Object.fromEntries(page.elements.map((e) => [e.name, e]));
    expect(byName.In.offscreen).toBeUndefined();
    expect(byName.Past).toMatchObject({ offscreen: true });
    expect(page.boxes.map((b) => b.id)).toEqual([byName.In.id]);
    expect(page.text).toContain('Shown note');
    expect(page.text).not.toContain('Hidden note');
  });

  it.each([
    ['a fixed one', 'position: fixed'],
    ['an absolute one whose containing block is outside the strip', 'position: absolute'],
  ])('keeps %s visible past the edge', (_what, style) => {
    const page = setUp(`<div style="${style}"><button data-at="900,120">Menu</button></div>`);
    expect(page.elements.find((e) => e.name === 'Menu')?.offscreen).toBeUndefined();
  });

  it('cuts on the axis that clips only: a menu below a header that clips sideways still shows', () => {
    document.body.innerHTML = '<div id="head" style="overflow-x: clip; overflow-y: visible"><button id="below">Below</button><button id="aside">Aside</button></div>';
    place(document.body, 0, 0, 1024, 768);
    place(document.getElementById('head')!, 100, 100, 300, 50);
    place(document.getElementById('below')!, 120, 500, 48, 30);
    place(document.getElementById('aside')!, 900, 120, 48, 30);
    const read = snapshot(freshWorld());
    expect(read.elements.find((e) => e.name === 'Below')?.offscreen).toBeUndefined();
    expect(read.elements.find((e) => e.name === 'Aside')).toMatchObject({ offscreen: true });
  });

  it('never takes the body or the root as an edge: their overflow is the viewport\'s', () => {
    document.body.innerHTML = '<button data-at="100,100">Search flights</button><p data-at="100,200">Cheap fares</p>';
    document.body.style.overflow = 'hidden';
    try {
      // A page with html, body { height: 100% }, scrolled 1000 px down.
      place(document.body, 0, -1000, 1024, 768);
      for (const el of Array.from(document.querySelectorAll('[data-at]'))) {
        const [x, y] = el.getAttribute('data-at')!.split(',').map(Number);
        place(el, x, y, 120, 30);
      }
      const page = snapshot(freshWorld());
      expect(page.elements.find((e) => e.name === 'Search flights')?.offscreen).toBeUndefined();
      expect(page.text).toContain('Cheap fares');
    } finally {
      document.body.style.overflow = '';
    }
  });

  it('tells a step that an element cut off by the edge is not in view, so the step scrolls to it', () => {
    setUp('<button data-at="120,120">In</button><button data-at="900,120">Past</button>');
    const world = freshWorld();
    const ids = Object.fromEntries(snapshot(world).elements.map((e) => [e.name, e.id]));
    expect(pageWorld(document, world, { kind: 'locate', id: ids.Past, reveal: false })).toMatchObject({ found: true, inViewport: false });
    expect(pageWorld(document, world, { kind: 'locate', id: ids.In, reveal: false })).toMatchObject({ found: true, inViewport: true });
  });

  it('marks a day the strip cuts off, so a step has the page scroll it in', () => {
    setUp('<button data-at="120,120">In</button><button data-at="900,120">Past</button>');
    const world = freshWorld();
    const ids = Object.fromEntries(snapshot(world).elements.map((e) => [e.name, e.id]));
    expect(pageWorld(document, world, { kind: 'locate', id: ids.Past, reveal: false })).toMatchObject({ cutByBlock: true });
    expect(pageWorld(document, world, { kind: 'locate', id: ids.In, reveal: false })).not.toHaveProperty('cutByBlock');
  });

  it('marks no strip for an element only the page\'s edge cuts off', () => {
    setUp('<button data-at="120,120">In</button>');
    const below = document.createElement('button');
    below.textContent = 'Below';
    document.body.append(below);
    place(below, 120, 2000, 48, 30);
    const world = freshWorld();
    const id = snapshot(world).elements.find((e) => e.name === 'Below')!.id;
    const read = pageWorld(document, world, { kind: 'locate', id, reveal: false });
    expect(read).toMatchObject({ found: true, inViewport: false });
    expect(read).not.toHaveProperty('cutByBlock');
  });

  it('cuts an absolute one whose containing block is inside the strip', () => {
    const page = setUp(`<div style="position: relative"><div style="position: absolute"><button data-at="900,120">Menu</button></div></div>`);
    expect(page.elements.find((e) => e.name === 'Menu')).toMatchObject({ offscreen: true });
  });
});

describe('covered elements', () => {
  /* The test DOM lays nothing out, so the hit test is faked: the last of
     `stack` whose box holds the point is on top. A shadow root answers for
     its own elements the same way. */
  let restore: (() => void) | null = null;
  function stackOf(...stack: Element[]): void {
    const contains = (el: Element, x: number, y: number) => {
      const r = el.getBoundingClientRect();
      return x >= r.left && x < r.left + r.width && y >= r.top && y < r.top + r.height;
    };
    const top = (from: Element[], x: number, y: number) => [...from].reverse().find((el) => contains(el, x, y)) ?? null;
    const before = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');
    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true,
      value: (x: number, y: number) => top(stack.filter((el) => el.getRootNode() === document), x, y) ?? document.body,
    });
    for (const el of stack) {
      const root = el.getRootNode();
      if (root instanceof ShadowRoot) root.elementFromPoint = (x: number, y: number) => top(stack.filter((e) => e.getRootNode() === root), x, y);
    }
    restore = () => {
      if (before) Object.defineProperty(document, 'elementFromPoint', before);
      else delete (document as unknown as Record<string, unknown>).elementFromPoint;
    };
  }
  afterEach(() => {
    restore?.();
    restore = null;
  });

  const byId = (id: string) => document.getElementById(id)!;
  const entry = (page: RawSnapshot, name: string) => page.elements.find((e) => e.name === name)!;
  const boxed = (page: RawSnapshot, name: string) => page.boxes.some((b) => b.id === entry(page, name).id);

  /* In a browser a form's field takes the place of the form's own member of
     that name. happy-dom keeps the member, so the test puts the field there. */
  const shadowOnForm = (name: string) => {
    const form = document.querySelector('form')!;
    Object.defineProperty(form, name, { configurable: true, value: form.querySelector(`[name="${name}"]`) });
  };

  it.each([
    ['around the other fields', '<form action="/find"><div><input data-box type="search" aria-label="Zip code"></div>#</form>'],
    ['right above the other fields', '<form action="/find"><input data-box type="search" aria-label="Zip code">#</form>'],
    ['above a check box its label draws', '<form action="/find"><div><input data-box type="search" aria-label="Zip code"></div><input data-box="0x0" id="near" type="checkbox"><label data-box for="near">Near me</label>#</form>'],
    ['above a block that takes a click', '<form action="/find"><div><input data-box type="search" aria-label="Zip code"></div><div data-box style="cursor: pointer">Near me</div>#</form>'],
    ['that takes the focus itself', '<form data-box action="/find" tabindex="0" aria-label="Stores"><div><input data-box type="search" aria-label="Zip code"></div>#</form>'],
  ])('reads a page with a field named "closest" on a form %s', (_case, html) => {
    document.body.innerHTML = html.replace('#', '<label><input data-box type="radio" name="closest">Closest</label><div><button data-box>Go</button></div>');
    shadowOnForm('closest');
    layout();
    stackOf(...document.querySelectorAll('[data-box]'));
    const page = snapshot(freshWorld());
    expect(entry(page, 'Zip code')).toMatchObject({ searches: true, in_form: true, form: 1 });
    expect(entry(page, 'Closest')).toMatchObject({ role: 'radio', form: 1 });
  });

  it('types into an editor right under a form with a field named "closest"', () => {
    document.body.innerHTML = '<form><div data-box contenteditable="true" tabindex="0" aria-label="Note"></div><input name="closest"></form>';
    shadowOnForm('closest');
    layout();
    const world = freshWorld();
    const { id } = entry(snapshot(world), 'Note');
    expect(pageWorld(document, world, { kind: 'focusField', id, select: false })).toMatchObject({ ok: true });
  });

  it('reads a link around a form with a field named "attributes"', () => {
    document.body.innerHTML = '<a data-box href="/chair">Oak chair <form><select name="attributes"><option>Oak</option></select></form></a>';
    shadowOnForm('attributes');
    layout();
    expect(entry(snapshot(freshWorld()), 'Oak chair Oak')).not.toHaveProperty('href');
  });

  it('tells a step that a sticky header covers the element it located', () => {
    document.body.innerHTML = '<button id="filter">Superb: 9+</button><div id="header"></div>';
    place(byId('filter'), 10, 10, 80, 20);
    place(byId('header'), 0, 0, 800, 60);
    stackOf(byId('filter'), byId('header'));
    const world = freshWorld();
    const id = entry(snapshot(world), 'Superb: 9+').id;
    expect(pageWorld(document, world, { kind: 'locate', id, reveal: false })).toMatchObject({ found: true, covered: true });
  });

  it('marks a button under an overlay offscreen with no box, and lists the overlay\'s controls with boxes', () => {
    document.body.innerHTML = `
      <button id="buy">Buy</button>
      <div id="overlay"><button id="accept">Accept cookies</button><button id="close">Close</button></div>`;
    place(byId('buy'), 10, 10, 80, 20);
    place(byId('overlay'), 0, 0, 800, 600);
    place(byId('accept'), 600, 500, 120, 30);
    place(byId('close'), 740, 500, 40, 30);
    stackOf(byId('buy'), byId('overlay'), byId('accept'), byId('close'));
    const page = snapshot(freshWorld());
    expect(entry(page, 'Buy')).toMatchObject({ offscreen: true });
    expect(boxed(page, 'Buy')).toBe(false);
    for (const name of ['Accept cookies', 'Close']) {
      expect(entry(page, name).offscreen).toBeUndefined();
      expect(boxed(page, name)).toBe(true);
    }
  });

  it('keeps an element visible when part of it shows past what covers it', () => {
    document.body.innerHTML = '<a id="more" href="/more">Show all results</a><div id="banner"></div>';
    place(byId('more'), 10, 100, 200, 20);
    // Covers the centre and the first quarter point, not the third.
    place(byId('banner'), 0, 90, 120, 40);
    stackOf(byId('more'), byId('banner'));
    const page = snapshot(freshWorld());
    expect(entry(page, 'Show all results').offscreen).toBeUndefined();
    expect(boxed(page, 'Show all results')).toBe(true);
  });

  it('aims a step at the free part of a button a panel half covers, not at its covered middle', () => {
    document.body.innerHTML = '<button id="stops">Stops</button><div id="panel"></div>';
    place(byId('stops'), 0, 100, 100, 32);
    // Covers the centre and the third quarter point, not the first.
    place(byId('panel'), 40, 0, 400, 400);
    stackOf(byId('stops'), byId('panel'));
    const world = freshWorld();
    const id = entry(snapshot(world), 'Stops').id;
    expect(pageWorld(document, world, { kind: 'locate', id, reveal: false })).toMatchObject({
      covered: false, part: { x: 21, y: 112, width: 8, height: 8 },
    });
  });

  it('centres the spot on the free point of a small icon button and shrinks it to stay clear of the cover', () => {
    document.body.innerHTML = '<button id="icon" aria-label="Next month"></button><div id="edge"></div>';
    place(byId('icon'), 0, 100, 12, 12);
    // Covers the centre (6) and the third quarter point (9), not the first (3).
    place(byId('edge'), 4, 0, 400, 400);
    stackOf(byId('icon'), byId('edge'));
    const world = freshWorld();
    const id = entry(snapshot(world), 'Next month').id;
    expect(pageWorld(document, world, { kind: 'locate', id, reveal: false })).toMatchObject({
      covered: false, part: { x: 0, y: 102, width: 6, height: 8 },
    });
  });

  it('keeps a link that wraps onto two lines visible and gives a step a spot in the line it is hit in', () => {
    document.body.innerHTML = '<span id="para">Read the <a id="terms" href="/terms">full terms and conditions of the booking service</a> first.</span>';
    place(byId('para'), 10, 100, 250, 40);
    // Starts mid first line and ends mid second: the box's midline is plain text.
    place(byId('terms'), 10, 100, 250, 40);
    const lines = [{ left: 210, top: 100, width: 50, height: 20 }, { left: 10, top: 120, width: 50, height: 20 }];
    Object.defineProperty(byId('terms'), 'getClientRects', { configurable: true, value: () => lines });
    const inLine = (x: number, y: number) => lines.some((r) => x >= r.left && x < r.left + r.width && y >= r.top && y < r.top + r.height);
    const before = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: (x: number, y: number) => (inLine(x, y) ? byId('terms') : byId('para')) });
    restore = () => {
      if (before) Object.defineProperty(document, 'elementFromPoint', before);
      else delete (document as unknown as Record<string, unknown>).elementFromPoint;
    };
    const world = freshWorld();
    const page = snapshot(world);
    const link = entry(page, 'full terms and conditions of the booking service');
    expect(link.offscreen).toBeUndefined();
    expect(boxed(page, link.name)).toBe(true);
    expect(pageWorld(document, world, { kind: 'locate', id: link.id, reveal: false })).toMatchObject({
      found: true, covered: false, part: { x: 231, y: 106, width: 8, height: 8 },
    });
  });

  it('tells an element in an open shadow root from what covers it', () => {
    document.body.innerHTML = '<div id="host"></div><div id="sheet"></div>';
    const root = byId('host').attachShadow({ mode: 'open' });
    root.innerHTML = '<button id="in">Inside</button><button id="under">Under the sheet</button>';
    place(byId('host'), 0, 0, 800, 200);
    place(root.getElementById('in')!, 10, 10, 80, 20);
    place(root.getElementById('under')!, 10, 150, 80, 20);
    place(byId('sheet'), 0, 140, 800, 60);
    stackOf(byId('host'), root.getElementById('in')!, root.getElementById('under')!, byId('sheet'));
    const page = snapshot(freshWorld());
    expect(entry(page, 'Inside').offscreen).toBeUndefined();
    expect(boxed(page, 'Inside')).toBe(true);
    expect(entry(page, 'Under the sheet')).toMatchObject({ offscreen: true });
  });

  it('keeps a web component\'s button visible when the icon slotted into it fills it', () => {
    document.body.innerHTML = '<div id="close-host"><span id="icon">close</span></div>';
    const root = byId('close-host').attachShadow({ mode: 'open' });
    root.innerHTML = '<button id="inner" aria-label="Close"><slot></slot></button>';
    place(byId('close-host'), 10, 10, 40, 40);
    place(root.getElementById('inner')!, 10, 10, 40, 40);
    place(byId('icon'), 10, 10, 40, 40);
    // happy-dom assigns slots but has no assignedSlot; a browser has it.
    Object.defineProperty(byId('icon'), 'assignedSlot', { configurable: true, value: root.querySelector('slot') });
    stackOf(byId('close-host'), byId('icon'), root.getElementById('inner')!);
    const page = snapshot(freshWorld());
    expect(entry(page, 'Close').offscreen).toBeUndefined();
    expect(boxed(page, 'Close')).toBe(true);
  });

  it('keeps a list box visible under the face a site draws over it, and not under someone else\'s cover', () => {
    const LONG_OPTION = 'Slim fit, stretch cotton, machine washable, '.repeat(3).trim();
    // Amazon's sort: the select sits under an aria-hidden button showing the chosen option.
    document.body.innerHTML = `
      <span id="sort"><label for="sort-select" aria-hidden="true">Sort by:</label><select id="sort-select" role="combobox" aria-label="Sort by:">
          <option value="relevanceblender" selected>Featured</option><option value="price-asc-rank">Price: Low to High</option></select><span
        id="face" aria-hidden="true"><span><span id="face-text" aria-hidden="true">Sort by: Featured</span></span></span></span>
      <span><select id="size" aria-label="Size"><option>M</option></select></span><div id="banner"><span id="banner-text" aria-hidden="true">Sale</span></div>
      <div><select id="qty" aria-label="Qty"><option>1</option></select><div id="loading" aria-hidden="true"></div></div>
      <div><select id="stock" aria-label="Stock"><option>1</option></select><span id="badge" aria-hidden="true">Only 1 left</span></div>
      <div><select id="last" aria-label="Last"><option>1</option></select><span id="shout" aria-hidden="true">Only 1!</span></div>
      <div><select id="pick" aria-label="Pick"><option>1</option></select><span id="arrow" aria-hidden="true">Qty: 1 ▾</span></div>
      <div><select id="order" aria-label="Order"><option>Price ↓</option></select><span id="order-face" aria-hidden="true">Sort: Price ↓</span></div>
      <div><select id="style" aria-label="Style"><option>${LONG_OPTION}</option></select><span id="style-face" aria-hidden="true">Style: ${LONG_OPTION}</span></div>`;
    place(byId('sort-select'), 600, 10, 150, 24);
    place(byId('face'), 600, 10, 150, 24);
    place(byId('face-text'), 600, 10, 150, 24);
    place(byId('size'), 10, 100, 80, 24);
    place(byId('banner'), 0, 90, 800, 50);
    place(byId('banner-text'), 0, 90, 800, 50);
    place(byId('qty'), 10, 200, 80, 24);
    place(byId('loading'), 0, 190, 300, 50);
    place(byId('stock'), 10, 300, 80, 24);
    place(byId('badge'), 10, 300, 80, 24);
    place(byId('last'), 10, 350, 80, 24);
    place(byId('shout'), 10, 350, 80, 24);
    place(byId('pick'), 10, 400, 80, 24);
    place(byId('arrow'), 10, 400, 80, 24);
    place(byId('order'), 10, 450, 80, 24);
    place(byId('order-face'), 10, 450, 80, 24);
    place(byId('style'), 10, 500, 80, 24);
    place(byId('style-face'), 10, 500, 80, 24);
    stackOf(byId('sort-select'), byId('face'), byId('face-text'), byId('size'), byId('banner'), byId('banner-text'), byId('qty'), byId('loading'),
      byId('stock'), byId('badge'), byId('last'), byId('shout'), byId('pick'), byId('arrow'), byId('order'), byId('order-face'), byId('style'), byId('style-face'));
    const page = snapshot(freshWorld());
    expect(entry(page, 'Sort by:')).toMatchObject({ role: 'combobox', value: 'Featured' });
    expect(entry(page, 'Sort by:').offscreen).toBeUndefined();
    expect(entry(page, 'Size').offscreen).toBe(true);
    expect(entry(page, 'Qty').offscreen).toBe(true);
    expect(entry(page, 'Stock').offscreen).toBe(true);
    expect(entry(page, 'Last').offscreen).toBe(true);
    expect(entry(page, 'Pick').offscreen).toBeUndefined();
    expect(entry(page, 'Order').offscreen).toBeUndefined();
    expect(entry(page, 'Style').offscreen).toBeUndefined();
  });

  it('keeps a check box visible that its label\'s styled box covers, wrapped or named by for', () => {
    document.body.innerHTML = `
      <label id="wrap"><input id="keep" type="checkbox"><span id="keep-box"></span> Keep me signed in</label>
      <input id="terms" type="checkbox"><label id="terms-label" for="terms"><span id="terms-box"></span> I accept the terms</label>`;
    place(byId('wrap'), 10, 10, 200, 20);
    place(byId('keep'), 12, 12, 1, 1);
    place(byId('keep-box'), 10, 10, 20, 20);
    place(byId('terms'), 12, 52, 1, 1);
    place(byId('terms-label'), 10, 50, 200, 20);
    place(byId('terms-box'), 10, 50, 20, 20);
    stackOf(byId('wrap'), byId('keep'), byId('keep-box'), byId('terms'), byId('terms-label'), byId('terms-box'));
    const page = snapshot(freshWorld());
    for (const name of ['Keep me signed in', 'I accept the terms']) {
      expect(entry(page, name)).toMatchObject({ role: 'checkbox' });
      expect(entry(page, name).offscreen).toBeUndefined();
      expect(boxed(page, name)).toBe(true);
    }
  });

  it('numbers a check box the page hides by its label, with the label\'s box', () => {
    document.body.innerHTML = `
      <label id="score"><input id="nine" type="checkbox" style="opacity: 0"><span></span> Superb: 9+</label>
      <input id="kitchen" type="checkbox" checked><label id="kitchen-label" for="kitchen"><span></span> Kitchen</label>
      <label id="pool-label"><input id="pool" type="checkbox"> Pool</label>`;
    place(byId('score'), 10, 10, 200, 24);
    place(byId('nine'), 10, 10, 20, 20);
    place(byId('kitchen'), 0, 0, 0, 0);
    place(byId('kitchen-label'), 10, 50, 200, 24);
    place(byId('pool-label'), 10, 90, 200, 24);
    place(byId('pool'), 12, 92, 16, 16);
    const world = freshWorld();
    const page = snapshot(world);
    const box = (name: string) => page.boxes.find((b) => b.id === entry(page, name).id);
    expect(entry(page, 'Superb: 9+')).toMatchObject({ role: 'checkbox', checked: false });
    expect(entry(page, 'Kitchen')).toMatchObject({ role: 'checkbox', checked: true });
    expect(box('Superb: 9+')).toMatchObject({ x: 10, y: 10, width: 200, height: 24 });
    expect(box('Kitchen')).toMatchObject({ x: 10, y: 50, width: 200, height: 24 });
    // A check box the page draws itself keeps its own box.
    expect(box('Pool')).toMatchObject({ x: 12, y: 92, width: 16, height: 16 });
    // A click on its number lands on the label.
    const located = pageWorld(document, world, { kind: 'locate', id: entry(page, 'Kitchen').id, reveal: false }) as LocateResult;
    expect(located).toMatchObject({ found: true, shown: true, box: { x: 10, y: 50, width: 200, height: 24 }, tag: 'input' });
  });

  it('numbers a check box by its label when something that is not its label covers it', () => {
    document.body.innerHTML = `
      <input id="wifi" type="checkbox"><div id="tile"></div>
      <label id="wifi-label" for="wifi">Free WiFi</label>`;
    place(byId('wifi'), 10, 10, 16, 16);
    place(byId('tile'), 0, 0, 40, 40);
    place(byId('wifi-label'), 50, 10, 100, 16);
    stackOf(byId('wifi'), byId('tile'), byId('wifi-label'));
    const page = snapshot(freshWorld());
    expect(entry(page, 'Free WiFi').offscreen).toBeUndefined();
    expect(page.boxes.find((b) => b.id === entry(page, 'Free WiFi').id)).toMatchObject({ x: 50, y: 10 });
  });

  it('keeps a pointer-events: none element visible: no hit test can land on it', () => {
    document.body.innerHTML = '<button id="go" style="pointer-events: none">Go</button><span id="icon"></span>';
    place(byId('go'), 10, 10, 80, 20);
    place(byId('icon'), 0, 0, 100, 40);
    stackOf(byId('go'), byId('icon'));
    const page = snapshot(freshWorld());
    expect(entry(page, 'Go').offscreen).toBeUndefined();
    expect(boxed(page, 'Go')).toBe(true);
  });

  it('still reports a check frame under an overlay as visible, for the person', () => {
    document.body.innerHTML = `
      <iframe id="cf" title="Security check" src="https://challenges.cloudflare.com/cdn-cgi/x"></iframe>
      <div id="banner"></div>`;
    place(byId('cf'), 10, 10, 300, 65);
    place(byId('banner'), 0, 0, 800, 100);
    stackOf(byId('cf'), byId('banner'));
    const page = snapshot(freshWorld());
    expect(page.frames).toEqual([{ url: 'https://challenges.cloudflare.com/cdn-cgi/x', visible: true }]);
    expect(entry(page, 'Security check')).toMatchObject({ offscreen: true });
  });
});

describe('the quiet wait', () => {
  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  /* Starts a quiet request; the getter tells how it ended so far. */
  function startQuiet(again = false): () => QuietResult | 'waiting' {
    let outcome: QuietResult | 'waiting' = 'waiting';
    void (pageWorld(document, freshWorld(), { kind: 'quiet', again }) as Promise<QuietResult>).then((result) => { outcome = result; });
    return () => outcome;
  }

  it('ends once nodes and text stay unchanged for 300 ms, and never before 500 ms', async () => {
    vi.useFakeTimers();
    const outcome = startQuiet();
    await vi.advanceTimersByTimeAsync(499);
    expect(outcome()).toBe('waiting');
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome()).toEqual({ capped: false });
  });

  it('ends at a shorter limit when a step asks for one, capped, while the text keeps changing', async () => {
    vi.useFakeTimers();
    let outcome: QuietResult | 'waiting' = 'waiting';
    void (pageWorld(document, freshWorld(), { kind: 'quiet', again: true, maxMs: 1_000 }) as Promise<QuietResult>).then((result) => { outcome = result; });
    const ticker = setInterval(() => document.body.append(document.createElement('i')), 100);
    await vi.advanceTimersByTimeAsync(999);
    expect(outcome).toBe('waiting');
    await vi.advanceTimersByTimeAsync(1);
    clearInterval(ticker);
    expect(outcome).toEqual({ capped: true });
  });

  it('asked again in the same wait, ends after 300 ms unchanged with no 500 ms minimum', async () => {
    vi.useFakeTimers();
    const outcome = startQuiet(true);
    await vi.advanceTimersByTimeAsync(299);
    expect(outcome()).toBe('waiting');
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome()).toEqual({ capped: false });
  });

  it('waits 300 ms past the last added node', async () => {
    vi.useFakeTimers();
    const outcome = startQuiet();
    await vi.advanceTimersByTimeAsync(400);
    document.body.append(document.createElement('li'));
    await vi.advanceTimersByTimeAsync(299);
    expect(outcome()).toBe('waiting');
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome()).toEqual({ capped: false });
  });

  it('waits for nodes added inside an open shadow root', async () => {
    document.body.innerHTML = '<div id="results"></div>';
    const root = document.getElementById('results')!.attachShadow({ mode: 'open' });
    vi.useFakeTimers();
    const outcome = startQuiet();
    await vi.advanceTimersByTimeAsync(400);
    root.append(document.createElement('li'));
    await vi.advanceTimersByTimeAsync(299);
    expect(outcome()).toBe('waiting');
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome()).toEqual({ capped: false });
  });

  it('waits for nodes added inside a shadow root that came during the wait', async () => {
    vi.useFakeTimers();
    const outcome = startQuiet();
    await vi.advanceTimersByTimeAsync(100);
    const host = document.createElement('div');
    const root = host.attachShadow({ mode: 'open' });
    document.body.append(host);
    await vi.advanceTimersByTimeAsync(300);
    root.append(document.createElement('li'));
    await vi.advanceTimersByTimeAsync(299);
    expect(outcome()).toBe('waiting');
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome()).toEqual({ capped: false });
  });

  it('waits for a shadow root attached during the wait to an element already in the page', async () => {
    document.body.innerHTML = '<div id="results"></div>';
    vi.useFakeTimers();
    const outcome = startQuiet();
    await vi.advanceTimersByTimeAsync(450);
    const root = document.getElementById('results')!.attachShadow({ mode: 'open' });
    await vi.advanceTimersByTimeAsync(50);
    // Found at 500, so the wait goes on; what renders in it then counts too.
    expect(outcome()).toBe('waiting');
    await vi.advanceTimersByTimeAsync(100);
    root.append(document.createElement('li'));
    await vi.advanceTimersByTimeAsync(299);
    expect(outcome()).toBe('waiting');
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome()).toEqual({ capped: false });
  });

  it('ends at 3 s, capped, while the text keeps changing', async () => {
    document.body.innerHTML = '<p>0</p>';
    const text = document.querySelector('p')!.firstChild as Text;
    vi.useFakeTimers();
    const ticking = setInterval(() => { text.data = String(Number(text.data) + 1); }, 100);
    try {
      const outcome = startQuiet();
      await vi.advanceTimersByTimeAsync(2_999);
      expect(outcome()).toBe('waiting');
      await vi.advanceTimersByTimeAsync(1);
      expect(outcome()).toEqual({ capped: true });
    } finally {
      clearInterval(ticking);
    }
  });

  it('does not count attribute changes, such as a style animation', async () => {
    document.body.innerHTML = '<div class="spinner"></div>';
    const spinner = document.querySelector('div')!;
    vi.useFakeTimers();
    const ticking = setInterval(() => { spinner.setAttribute('style', `opacity: ${Math.random()}`); }, 50);
    try {
      const outcome = startQuiet();
      await vi.advanceTimersByTimeAsync(500);
      expect(outcome()).toEqual({ capped: false });
    } finally {
      clearInterval(ticking);
    }
  });
});

describe('the change count', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('counts node and text changes from the first request on, and no attribute change', () => {
    const world = freshWorld();
    const count = () => (pageWorld(document, world, { kind: 'changes' }) as ChangeCount).count;
    document.body.innerHTML = '<p id="t">one</p>';
    expect(count()).toBe(0);
    const p = document.getElementById('t')!;
    p.setAttribute('class', 'x');
    expect(count()).toBe(0);
    p.firstChild!.nodeValue = 'two';
    document.body.append(document.createElement('div'));
    expect(count()).toBe(2);
    world.changeObserver!.disconnect();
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
    expect(challengesFrom([CF], [{ url: CF, visible: true }])).toEqual([{ host: 'challenges.cloudflare.com', kind: 'cloudflare' }]);
  });

  it('never reports a hidden one', () => {
    expect(challengesFrom([CF], [{ url: CF, visible: false }])).toEqual([]);
  });

  it('counts a check frame the DOM has no element for by its presence alone', () => {
    expect(challengesFrom([CF], [])).toEqual([{ host: 'challenges.cloudflare.com', kind: 'cloudflare' }]);
  });

  it('lists each host once and skips other frames', () => {
    const frames = [CF, `${CF}/2`, 'https://ads.example.test/', 'about:blank'];
    expect(challengesFrom(frames, [{ url: CF, visible: true }])).toHaveLength(1);
    expect(challengesFrom(['https://ads.example.test/'], [])).toEqual([]);
  });
});

describe('hand cursor blocks', () => {
  const byId = (id: string) => document.getElementById(id)!;
  const read = (maxElements = 300) => pageWorld(document, freshWorld(), { kind: 'snapshot', maxText: 3000, maxElements }) as RawSnapshot;
  const roles = (page: RawSnapshot) => page.elements.map((e) => e.role);
  let restore: (() => void) | null = null;
  /* The hit test is faked: the point lands on `top` wherever it is. */
  function hitsOn(top: Element): void {
    const before = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => top });
    restore = () => {
      if (before) Object.defineProperty(document, 'elementFromPoint', before);
      else delete (document as unknown as Record<string, unknown>).elementFromPoint;
    };
  }
  afterEach(() => {
    restore?.();
    restore = null;
  });

  it('lists a card with a hand cursor once, and not the parts inside it', () => {
    document.body.innerHTML = '<div id="card" style="cursor: pointer"><span id="to">Lisbon</span> <span id="price">€89</span></div>';
    place(byId('card'), 10, 10, 300, 100);
    place(byId('to'), 20, 20, 60, 20);
    place(byId('price'), 20, 50, 40, 20);
    const page = read();
    expect(page.elements).toHaveLength(1);
    expect(page.elements[0]).toMatchObject({ role: 'clickable' });
    expect(page.elements[0].name).toContain('Lisbon');
    expect(page.boxes.map((b) => b.id)).toEqual([page.elements[0].id]);
  });

  it('leaves out a label and a row around a check box, which the box itself stands for', () => {
    document.body.innerHTML = `
      <label id="direct" style="cursor: pointer"><input id="d" type="checkbox"> Direct only</label>
      <div id="row" style="cursor: pointer"><input id="n" type="checkbox" aria-label="Nonstop"><span id="t">Nonstop</span></div>`;
    place(byId('direct'), 10, 10, 200, 30);
    place(byId('d'), 10, 15, 16, 16);
    place(byId('row'), 10, 60, 200, 30);
    place(byId('n'), 10, 65, 16, 16);
    place(byId('t'), 30, 65, 80, 16);
    expect(roles(read())).toEqual(['checkbox', 'checkbox']);
  });

  it('leaves out a card that holds its own link', () => {
    document.body.innerHTML = '<div id="tile" style="cursor: pointer"><a id="title" href="/watch">Video</a><span id="views">3M views</span></div>';
    place(byId('tile'), 10, 10, 300, 200);
    place(byId('title'), 10, 180, 100, 20);
    place(byId('views'), 120, 180, 100, 20);
    expect(roles(read())).toEqual(['link']);
  });

  it('leaves out a card whose link sits in its shadow root', () => {
    document.body.innerHTML = '<div id="tile" style="cursor: pointer"></div>';
    byId('tile').attachShadow({ mode: 'open' }).innerHTML = '<a id="title" href="/watch">Video</a>';
    place(byId('tile'), 10, 10, 300, 200);
    place(byId('tile').shadowRoot!.getElementById('title')!, 10, 180, 100, 20);
    expect(roles(read())).toEqual(['link']);
  });

  it('leaves out a card under an overlay link, on the screen by the hit test', () => {
    document.body.innerHTML = '<div><div id="card" style="cursor: pointer">Pizza place</div><a id="over" href="/place" aria-label="Pizza place"></a></div>';
    place(byId('card'), 10, 10, 300, 100);
    place(byId('over'), 10, 10, 300, 100);
    hitsOn(byId('over'));
    expect(roles(read())).toEqual(['link']);
  });

  it('leaves out a card under an overlay link off the screen, by the boxes', () => {
    document.body.innerHTML = '<div><div id="card" style="cursor: pointer">Pizza place</div><a id="over" href="/place" aria-label="Pizza place"></a></div>';
    place(byId('card'), 10, window.innerHeight + 200, 300, 100);
    place(byId('over'), 10, window.innerHeight + 200, 300, 100);
    expect(roles(read())).toEqual(['link']);
  });

  it('leaves out a wrapper a listed button mostly covers', () => {
    document.body.innerHTML = '<div id="wrap" style="cursor: pointer"><button id="go">Search</button></div>';
    place(byId('wrap'), 10, 10, 100, 40);
    place(byId('go'), 12, 12, 96, 36);
    expect(roles(read())).toEqual(['button']);
  });

  it('lists a card around two small buttons, the screen first', () => {
    document.body.innerHTML = `
      <button id="far">More results</button>
      <div id="ticket" style="cursor: pointer"><span id="fare">€140 Ryanair</span><button id="fav" aria-label="Save"></button><button id="share" aria-label="Share"></button></div>`;
    place(byId('far'), 10, window.innerHeight + 400, 100, 30);
    place(byId('ticket'), 10, 10, 400, 120);
    place(byId('fare'), 20, 20, 120, 20);
    place(byId('fav'), 360, 20, 20, 20);
    place(byId('share'), 380, 20, 20, 20);
    const page = read();
    expect(page.elements.map((e) => [e.role, e.name])).toEqual([
      ['clickable', expect.stringContaining('€140 Ryanair')],
      ['button', 'Save'],
      ['button', 'Share'],
      ['button', 'More results'],
    ]);
    expect(page.elements[3].offscreen).toBe(true);
  });

  it('gives hand cursor blocks only the places the role pass leaves', () => {
    document.body.innerHTML = `
      <button id="a">One</button><button id="b">Two</button><button id="c">Three</button>
      <div id="card" style="cursor: pointer">Hotel Sol</div><div id="other" style="cursor: pointer">Casa Luna</div>`;
    place(byId('a'), 10, 10, 60, 20);
    place(byId('b'), 80, 10, 60, 20);
    place(byId('c'), 150, 10, 60, 20);
    place(byId('card'), 10, 100, 300, 100);
    place(byId('other'), 10, 220, 300, 100);
    expect(read(3).elements.map((e) => e.name)).toEqual(['One', 'Two', 'Three']);
    const one = read(4);
    expect(one.elements.map((e) => e.name)).toEqual(['One', 'Two', 'Three', 'Hotel Sol']);
    expect(one.truncated).toBe(true);
    const room = read(5);
    expect(room.elements.map((e) => e.name)).toEqual(['One', 'Two', 'Three', 'Hotel Sol', 'Casa Luna']);
    expect(room.truncated).toBe(false);
  });
});

describe('inspect', () => {
  type Found = Extract<InspectResult, { ok: true }>;
  const inspect = (world: PageWorldState, target: { id: number } | { x: number; y: number }, maxChars = 2000) =>
    pageWorld(document, world, { kind: 'inspect', target, maxChars, maxLevels: 4 }) as InspectResult;
  const found = (result: InspectResult): Found => {
    expect(result.ok).toBe(true);
    return result as Found;
  };
  const numbers = (html: string) => Array.from(html.matchAll(/ n="(\d+)"/g), (m) => Number(m[1]));
  let restore: (() => void) | null = null;
  function hitsOn(top: Element): void {
    const before = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => top });
    restore = () => {
      if (before) Object.defineProperty(document, 'elementFromPoint', before);
      else delete (document as unknown as Record<string, unknown>).elementFromPoint;
    };
  }
  afterEach(() => {
    restore?.();
    restore = null;
  });

  it('keeps the allow list and numbers what the page list would list', () => {
    document.body.innerHTML = `
      <form id="f" class="signin" data-track="x" onsubmit="go()">
        <!-- a comment -->
        <script>var token = "s3cret";</script><style>.a{}</style><noscript>enable js</noscript><template><b>t</b></template>
        <input type="hidden" name="csrf" value="csrf-token">
        <label>Email <input id="email" type="email" name="email" value="ada@example.test" data-x="1" style="color:red"></label>
        <label>Password <input id="pw" type="password" name="password" value="hunter2"></label>
        <input id="otp" autocomplete="one-time-code" value="123456" aria-label="Code">
        <img alt="Logo" src="/logo.png">
        <svg aria-label="Star"><path d="M0 0"></path><text>inner</text></svg>
        <a id="help" href="https://shop.example.test/help/faq?ref=abc#top">Help</a>
        <a id="js" href="javascript:alert(1)">Run</a>
        <input id="range" type="range" min="0" max="900" step="10" value="420" aria-label="Max price">
        <input id="file" type="file" aria-label="Attach">
        <input id="submit" type="submit" value="Send it">
        <button id="go" aria-label="Sign in">Go</button>
      </form>`;
    Object.defineProperty(document.getElementById('file')!, 'value', { value: 'C:\\fakepath\\salary.pdf' });
    placeAll();
    const world = freshWorld();
    const result = found(inspect(world, { id: 0 + snapshot(world).elements.find((e) => e.name === 'Sign in')!.id }));
    const html = result.html;
    for (const gone of ['s3cret', 'csrf-token', 'hunter2', '123456', 'comment', 'enable js', '<template', 'signin', 'data-', 'onsubmit',
      'style=', 'src=', 'id=', '?ref', '#top', 'javascript', '<path', 'inner', 'fakepath', 'Send it']) {
      expect(html, gone).not.toContain(gone);
    }
    for (const kept of ['<form>', 'value="ada@example.test"', 'type="password"', 'name="password"', 'alt="Logo"',
      '<svg aria-label="Star"></svg>', 'href="/help/faq"', 'min="0" max="900" step="10"', 'aria-label="Max price"', '>Go</button>']) {
      expect(html, kept).toContain(kept);
    }
    expect(numbers(html)).toEqual(result.elements.map((e) => e.id));
    const byName = Object.fromEntries(result.elements.map((e) => [e.name, e]));
    const password = result.elements.find((e) => e.type === 'password')!;
    expect(password).toMatchObject({ role: 'textbox', value_hidden: true });
    expect(password.value).toBeUndefined();
    expect(byName.Code).toMatchObject({ value_hidden: true });
    expect(byName['Max price']).toMatchObject({ role: 'slider', range: { now: 420, min: 0, max: 900 } });
    expect(result.truncated).toBe(false);
  });

  it('drops a field hidden from view with its value, and keeps a transparent range input', () => {
    document.body.innerHTML = `
      <div id="box">
        <input id="vis" style="visibility: hidden" value="hidden-by-visibility">
        <input id="clear" style="opacity: 0" value="hidden-by-opacity">
        <div hidden>hidden-attr</div><div aria-hidden="true">aria-hidden-text</div><div inert>inert-text</div>
        <input id="slider" type="range" style="opacity: 0" aria-label="Stops" min="0" max="2" value="1">
        <span id="label">Filters</span>
      </div>`;
    placeAll();
    const world = freshWorld();
    const result = found(inspect(world, { id: 0 + snapshot(world).elements.find((e) => e.name === 'Stops')!.id }));
    for (const gone of ['hidden-by-visibility', 'hidden-by-opacity', 'hidden-attr', 'aria-hidden-text', 'inert-text']) {
      expect(result.html).not.toContain(gone);
    }
    expect(result.html).toContain('aria-label="Stops"');
    expect(result.html).toContain('Filters');
    expect(result.elements.map((e) => e.name)).toEqual(['Stops']);
  });

  it('numbers the node under a point when nothing around it is listed, and keeps the numbers for the next page read', () => {
    document.body.innerHTML = '<nav id="nav"><div id="compose"><span id="word">Compose</span></div><a id="inbox" href="https://mail.example.test/inbox">Inbox</a></nav>';
    placeAll();
    const world = freshWorld();
    hitsOn(document.getElementById('word')!);
    const result = found(inspect(world, { x: 20, y: 20 }));
    expect(result.html).toMatch(/^<nav><div><span n="\d+">Compose<\/span><\/div><a n="\d+" href="\/inbox">Inbox<\/a><\/nav>$/);
    expect(result.elements.map((e) => [e.role, e.name])).toEqual([['clickable', 'Compose'], ['link', 'Inbox']]);
    const compose = result.elements[0].id;
    expect(pageWorld(document, world, { kind: 'locate', id: compose, reveal: false })).toMatchObject({ found: true });
    const inbox = snapshot(world).elements.find((e) => e.name === 'Inbox')!;
    expect(inbox.id).toBe(result.elements[1].id);
    // By element, the node keeps its number though the page list doesn't list it.
    expect(found(inspect(world, { id: compose })).elements.map((e) => e.id)).toContain(compose);
  });

  it('writes what is inside a node with no box of its own, and drops all inside one hidden by style', () => {
    document.body.innerHTML = `
      <div id="card" style="cursor: pointer"><div id="contents" style="display: contents"><span id="to">Lisbon</span><button id="save">Save</button></div></div>
      <div id="faded" style="opacity: 0"><input id="code" value="faded-value"></div>
      <div id="box"><span id="shown">Visible</span><div id="veil" style="visibility: hidden">Recovery code 4821<span id="again" style="visibility: visible">Shown again</span></div></div>`;
    for (const [id, y] of [['card', 10], ['to', 20], ['save', 50], ['faded', 200], ['code', 210], ['box', 300], ['shown', 300], ['veil', 330], ['again', 330]] as const) {
      place(document.getElementById(id)!, 10, y, 100, 20);
    }
    const world = freshWorld();
    const page = snapshot(world);
    const card = page.elements.find((e) => e.role === 'clickable')!;
    const save = page.elements.find((e) => e.name === 'Save')!;
    const result = found(inspect(world, { id: card.id }));
    expect(result.html).toContain(`<div n="${card.id}"><span>Lisbon</span><button n="${save.id}">Save</button></div>`);
    expect(result.elements.map((e) => e.id)).toEqual([card.id, save.id]);
    expect(result.html).not.toContain('faded-value');
    hitsOn(document.getElementById('shown')!);
    const veiled = found(inspect(world, { x: 20, y: 310 }));
    expect(veiled.html).toContain('Visible');
    expect(veiled.html).toContain('Shown again');
    expect(veiled.html).not.toContain('Recovery code');
  });

  it('cuts a fragment too long for the limit at node boundaries, its elements matching its HTML', () => {
    const items = Array.from({ length: 40 }, (_, i) => `<li><button>Result number ${i}</button></li>`).join('');
    document.body.innerHTML = `<div id="wrap"><ul id="list">${items}</ul></div>`;
    placeAll();
    const world = freshWorld();
    snapshot(world);
    hitsOn(document.getElementById('list')!);
    const cut = found(inspect(world, { x: 20, y: 20 }, 300));
    expect(cut.truncated).toBe(true);
    expect(cut.html.length).toBeLessThanOrEqual(300);
    expect(cut.html).toMatch(/^<ul n="\d+"><li><button n="\d+">Result number 0<\/button><\/li>/);
    expect(cut.html.endsWith('</ul>')).toBe(true);
    expect(numbers(cut.html)).toEqual(cut.elements.map((e) => e.id));
    expect(cut.elements.length).toBeGreaterThan(2);
    expect(cut.elements.length).toBeLessThan(40);
  });

  it('climbs parents while the fragment fits', () => {
    document.body.innerHTML = '<section><div><p><button id="b">Buy</button></p></div></section>';
    placeAll();
    const world = freshWorld();
    const id = snapshot(world).elements[0].id;
    expect(found(inspect(world, { id })).html).toBe(`<section><div><p><button n="${id}">Buy</button></p></div></section>`);
    expect(found(pageWorld(document, world, { kind: 'inspect', target: { id }, maxChars: 2000, maxLevels: 1 }) as InspectResult).html)
      .toBe(`<p><button n="${id}">Buy</button></p>`);
  });

  it('writes a shadow root with what is slotted into it, and a slot\'s own fallback when nothing is', () => {
    document.body.innerHTML = '<div id="host"><b id="light">Pay now</b></div><div id="empty"></div>';
    const host = document.getElementById('host')!;
    host.attachShadow({ mode: 'open' }).innerHTML = '<button id="inner"><slot></slot></button>';
    // happy-dom leaves assignedSlot out; Chrome sets it on a slotted node.
    Object.defineProperty(document.getElementById('light')!, 'assignedSlot', { value: host.shadowRoot!.querySelector('slot') });
    document.getElementById('empty')!.attachShadow({ mode: 'open' }).innerHTML = '<span id="fallback"><slot>Default label</slot></span>';
    placeAll();
    for (const root of [host.shadowRoot!, document.getElementById('empty')!.shadowRoot!]) {
      for (const el of Array.from(root.querySelectorAll('*'))) place(el, 10, 10, 30, 20);
    }
    const world = freshWorld();
    snapshot(world);
    hitsOn(document.getElementById('light')!);
    expect(found(inspect(world, { x: 20, y: 20 })).html).toMatch(/<button n="\d+"><b>Pay now<\/b><\/button>/);
    hitsOn(document.getElementById('empty')!.shadowRoot!.getElementById('fallback')!);
    expect(found(inspect(world, { x: 20, y: 20 })).html).toContain('Default label');
  });

  it('starts a point on an icon the page list hides from the shown node around it', () => {
    document.body.innerHTML = `
      <div id="add"><svg id="icon" aria-hidden="true"><path d="M0 0"></path></svg></div>
      <div id="compose" style="cursor: pointer"><span aria-hidden="true"><i id="plus">+</i></span><span>Compose</span></div>`;
    placeAll();
    place(document.getElementById('compose')!, 10, 100, 120, 40);
    const world = freshWorld();
    snapshot(world);
    hitsOn(document.getElementById('icon')!);
    const add = found(inspect(world, { x: 20, y: 20 }));
    expect(add.html).toMatch(/^<div n="\d+"><\/div>$/);
    expect(add.elements.map((e) => e.role)).toEqual(['clickable']);
    hitsOn(document.getElementById('plus')!);
    const compose = found(inspect(world, { x: 20, y: 110 }));
    expect(compose.html).toMatch(/^<div n="\d+"><span>Compose<\/span><\/div>$/);
    expect(compose.elements.map((e) => [e.role, e.name])).toEqual([['clickable', expect.stringContaining('Compose')]]);
  });

  it('starts a point inside a listed element from that element, so a link larger than the fragment keeps its number', () => {
    const parts = Array.from({ length: 60 }, (_, i) => `<span id="s${i}">Part ${i} of a long deal description</span>`).join('');
    document.body.innerHTML = `<div><a id="deal" href="https://shop.example.test/deal">${parts}</a></div>`;
    placeAll();
    const world = freshWorld();
    const deal = snapshot(world).elements.find((e) => e.role === 'link')!;
    hitsOn(document.getElementById('s30')!);
    const result = found(inspect(world, { x: 20, y: 20 }));
    expect(result.truncated).toBe(true);
    expect(result.html.startsWith(`<a n="${deal.id}" href="/deal">`)).toBe(true);
    expect(result.elements.map((e) => e.id)).toEqual([deal.id]);
  });

  it('starts a point inside a scrolling list with a tabindex from the row under it, not the whole list', () => {
    const rows = Array.from({ length: 40 }, (_, i) => `<div id="r${i}"><span id="t${i}">Row ${i} of the long result list</span></div>`).join('');
    document.body.innerHTML = `<div id="list" tabindex="0">${rows}</div>`;
    placeAll();
    const world = freshWorld();
    const list = snapshot(world).elements.find((e) => e.name.includes('Row 0'))!;
    hitsOn(document.getElementById('t35')!);
    const result = found(inspect(world, { x: 20, y: 20 }, 300));
    expect(result.html).toContain('Row 35');
    expect(result.html).not.toContain('Row 0 ');
    expect(result.html).toMatch(/<span n="\d+">Row 35 of the long result list<\/span>/);
    expect(result.elements.map((e) => [e.role, e.name])).toEqual([['clickable', 'Row 35 of the long result list']]);
    expect(result.elements.map((e) => e.id)).not.toContain(list.id);
  });

  it('starts a point inside a large menu item from that item', () => {
    const parts = Array.from({ length: 60 }, (_, i) => `<span id="m${i}">Part ${i} of a long menu entry</span>`).join('');
    document.body.innerHTML = `<div role="menu"><div role="menuitem" id="item" tabindex="0">${parts}</div></div>`;
    placeAll();
    const world = freshWorld();
    const item = snapshot(world).elements.find((e) => e.role === 'menuitem')!;
    hitsOn(document.getElementById('m30')!);
    const result = found(inspect(world, { x: 20, y: 20 }));
    expect(result.html.startsWith(`<div n="${item.id}" role="menuitem">`)).toBe(true);
    expect(result.elements.map((e) => e.id)).toEqual([item.id]);
  });

  it('writes a void tag with no closing tag', () => {
    document.body.innerHTML = '<form><input id="q" aria-label="Search"><img alt="Logo"><br></form>';
    placeAll();
    const world = freshWorld();
    const id = snapshot(world).elements.find((e) => e.name === 'Search')!.id;
    expect(found(inspect(world, { id })).html).toBe(`<form><input n="${id}" aria-label="Search"><img alt="Logo"><br></form>`);
  });

  it('drops what a collapsed panel hides', () => {
    document.body.innerHTML = '<div><button id="toggle">Details</button><div id="panel" style="overflow: hidden"><p>Hidden answer</p></div></div>';
    placeAll();
    place(document.getElementById('panel')!, 10, 40, 300, 0);
    const world = freshWorld();
    const id = snapshot(world).elements.find((e) => e.name === 'Details')!.id;
    const result = found(inspect(world, { id }));
    expect(result.html).toContain('Details');
    expect(result.html).not.toContain('Hidden answer');
  });

  it('answers nothing for a point on the page\'s background', () => {
    document.body.innerHTML = '<button id="b">Buy</button>';
    placeAll();
    hitsOn(document.body);
    expect(inspect(freshWorld(), { x: 500, y: 500 })).toEqual({ ok: false, reason: 'nothing' });
  });

  it('answers not_found for an unknown, hidden or detached element', () => {
    document.body.innerHTML = '<button id="b">Buy</button><button id="menu">Menu</button>';
    placeAll();
    const world = freshWorld();
    const [id, menu] = snapshot(world).elements.map((e) => e.id);
    expect(inspect(world, { id: 999 })).toEqual({ ok: false, reason: 'not_found' });
    document.getElementById('menu')!.setAttribute('aria-hidden', 'true');
    expect(inspect(world, { id: menu })).toEqual({ ok: false, reason: 'not_found' });
    document.getElementById('menu')!.removeAttribute('aria-hidden');
    document.getElementById('menu')!.style.display = 'none';
    expect(inspect(world, { id: menu })).toEqual({ ok: false, reason: 'not_found' });
    document.getElementById('b')!.remove();
    expect(inspect(world, { id })).toEqual({ ok: false, reason: 'not_found' });
  });
});
