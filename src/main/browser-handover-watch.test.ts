import { describe, expect, it, vi } from 'vitest';
import type { PageElement, PageFrame, PageSnapshot, WaitFor } from '../shared/browser-contract';
import { parseControlRequest } from '../shared/browser-contract';
import { BrowserSessions, type PageReadOptions, type TabHooks, type TabView } from './browser-sessions';
import { pageChanged, pageKey, WATCH_IDLE_MS, WATCH_TICK_MS, waitForMet, type WatchRead } from './browser-handover-watch';
import { type HandbackElement, isPaymentAddress, pageAnswer, type RawFrame, type RawSnapshot } from './browser-page-script';

/* A page as the host answers it once it looked: no frame it doesn't list
   may hold a payment. */
const page = (elements: PageElement[], url = 'https://united.test/minor'): PageSnapshot => ({
  url, title: 'T', scroll: { y: 0, height: 100, viewport: 100 }, elements, text: '', truncated: false, challenges: [], frames: [], unlisted_secret_frame: false,
});
const box = (checked: boolean): PageElement => ({ id: 12, role: 'checkbox', name: "I've read and understood", checked });
/* A watch's read: the page, and the watched element's state as the page's world reads it. */
const read = (now: PageSnapshot, element: HandbackElement | null = null): WatchRead => ({ page: now, element });

describe('wait_for in POST /sessions/{id}/control', () => {
  it('takes an element state or a page change, and refuses anything else', () => {
    expect(parseControlRequest({ holder: 'human', reason: 'r', wait_for: { element: 12, state: 'checked' } }))
      .toEqual({ ok: true, value: { holder: 'human', reason: 'r', waitFor: { element: 12, state: 'checked' } } });
    expect(parseControlRequest({ holder: 'human', reason: 'r', wait_for: { page: 'changes' } }))
      .toEqual({ ok: true, value: { holder: 'human', reason: 'r', waitFor: { page: 'changes' } } });
    expect(parseControlRequest({ holder: 'human', reason: 'r', wait_for: null })).toEqual({ ok: true, value: { holder: 'human', reason: 'r' } });
    for (const bad of [{ element: -1, state: 'checked' }, { element: 1.5, state: 'filled' }, { element: 3, state: 'clicked' }, { page: 'loads' }, { page: 'changes', element: 3 }, 'checked']) {
      expect(parseControlRequest({ holder: 'human', reason: 'r', wait_for: bad })).toMatchObject({ ok: false });
    }
  });
});

describe('waitForMet', () => {
  it("reads a box as checked and a field as filled from the element's state in the page, never its value, and a page as changed", () => {
    expect(waitForMet({ element: 12, state: 'checked' }, page([box(false)]), read(page([box(true)]), { checked: true, filled: true }))).toBe(true);
    expect(waitForMet({ element: 12, state: 'checked' }, page([box(false)]), read(page([box(false)]), { checked: false, filled: false }))).toBe(false);
    const field = (value?: string): PageElement => ({ id: 4, role: 'textbox', name: 'Name', ...(value === undefined ? {} : { value }) });
    expect(waitForMet({ element: 4, state: 'filled' }, null, read(page([field('Ana')]), { checked: false, filled: true }))).toBe(true);
    expect(waitForMet({ element: 4, state: 'filled' }, null, read(page([field('  ')]), { checked: false, filled: false }))).toBe(false);
    // A field's value never decides it: the state the page's world reads does.
    expect(waitForMet({ element: 4, state: 'filled' }, null, read(page([field()]), { checked: false, filled: true }))).toBe(true);
    // A secret field, a card's number among them, keeps the browser with the person, filled or not.
    const card: PageElement = { id: 4, role: 'textbox', name: 'Card number', value_hidden: true };
    expect(waitForMet({ element: 4, state: 'filled' }, null, read(page([card]), { checked: false, filled: true }))).toBe(false);
    expect(waitForMet({ element: 4, state: 'filled' }, null, read(page([card]), { checked: false, filled: false }))).toBe(false);
    // Gone because the person moved on to another page: done; gone on the same page: not yet.
    expect(waitForMet({ element: 12, state: 'checked' }, page([box(false)]), read(page([], 'https://united.test/next')))).toBe(true);
    expect(waitForMet({ element: 12, state: 'checked' }, page([box(false)]), read(page([])))).toBe(false);
    expect(waitForMet({ page: 'changes' }, page([box(false)]), read(page([box(false)], 'https://united.test/next')))).toBe(true);
  });

  /* The person may be part way through a sign-in or a checkout: the browser
     stays with them until their Done, or a page that lists neither and
     whose every frame the host looked into. */
  it("is never met while the page lists a secret field, a frame whose secret isn't false (marked secret, on a payment host, or one the host couldn't look into), or an unlisted_secret_frame that isn't false, whatever the hand-over waits for", () => {
    const cart = page([box(false)], 'https://shop.test/cart');
    const pay: PageElement = { id: 1, role: 'button', name: 'Pay' };
    const checkout = (elements: PageElement[], frames: PageFrame[] = []): PageSnapshot => ({ ...page([pay, ...elements], 'https://shop.test/checkout'), frames });
    const stripe: PageFrame = { url: 'https://js.stripe.com/v3/elements-inner-card', read: false, box: { x: 0, y: 40, width: 400, height: 60 }, at: { x: 0, y: 40 } };
    const listing: Record<string, PageSnapshot> = {
      'a card field': checkout([{ id: 3, role: 'textbox', name: 'Card number', value_hidden: true }]),
      'a password field': checkout([{ id: 3, role: 'textbox', name: 'Password', type: 'password', value_hidden: true }]),
      "a payment provider's frame": checkout([], [stripe]),
      "a payment provider's frame the read can't place": checkout([], [{ url: 'https://hooks.stripe.com/', read: false, box: null }]),
      'a frame marked secret': checkout([], [{ url: 'https://widgets.example/form', read: false, box: null, secret: true }]),
      "a frame the host couldn't look into": checkout([], [{ url: 'https://widgets.example/form', read: false, box: null }]),
      'a page whose unlisted frames may hold a payment': { ...checkout([]), unlisted_secret_frame: true },
      "a page whose unlisted frames the host couldn't look into": (({ unlisted_secret_frame: _left, ...rest }) => rest)(checkout([])),
    };
    const waits: WaitFor[] = [{ element: 12, state: 'checked' }, { page: 'changes' }];
    for (const [what, now] of Object.entries(listing)) {
      for (const waitFor of waits) expect(waitForMet(waitFor, cart, read(now)), `${what}, ${JSON.stringify(waitFor)}`).toBe(false);
      // The box ticked on a page that lists one too.
      const ticked = { ...now, url: cart.url, elements: [box(true), ...now.elements] };
      expect(waitForMet({ element: 12, state: 'checked' }, cart, read(ticked, { checked: true, filled: true })), `${what}, ticked`).toBe(false);
    }
    // The page after the checkout lists neither, so either wait is met there.
    const done = checkout([], [{ url: 'https://maps.example/embed', read: false, box: null, secret: false }]);
    for (const waitFor of waits) expect(waitForMet(waitFor, cart, read(done)), JSON.stringify(waitFor)).toBe(true);
  });

  /* page.json judges a frame still loading its page by the address its
     owner names, since it holds no field yet, and so do the hosts' watches:
     the web pod's too. One off the payment hosts reads clean though the
     debugger's look into it never finishes, so the browser may come back
     while it loads, even when it is the shop's own card frame; the agent's
     next read marks it once a card field loads in it, and refuses keys
     there. One on a payment host keeps the browser with the person. */
  it("is met while a frame off the payment hosts still loads its page, which page.json judges clean by its address, and never while one on a payment host does", () => {
    const loading = (url: string): PageSnapshot => {
      const frame: RawFrame = { url, read: false, box: { x: 0, y: 40, width: 400, height: 60 }, at: { x: 0, y: 40 }, offscreen: false, secret: isPaymentAddress(url), path: [0], loading: true };
      const raw: RawSnapshot = {
        url: 'https://shop.test/checkout', title: 'Checkout', scroll: { y: 0, height: 900, viewport: 800 }, elements: [box(true)], text: '', truncated: false,
        frameOwners: [{ url, visible: true, framed: true }], nestedOwners: [], frames: [frame], unlisted: [], boxes: [], viewport: { width: 1600, height: 800 },
        focus: { on: { kind: 'none' }, sealed: false },
      };
      // The debugger's look decided nothing in time: the frame's server answers late.
      return pageAnswer(raw, [], [url], []);
    };
    const cart = page([box(false)], 'https://shop.test/checkout');
    const checked = { checked: true, filled: true };
    const ownCard = loading('https://shop.test/pay/card-frame');
    expect(ownCard.frames.map((frame) => frame.secret)).toEqual([false]);
    expect(waitForMet({ element: 12, state: 'checked' }, cart, read(ownCard, checked))).toBe(true);
    const stripe = loading('https://js.stripe.com/v3/elements-inner-card');
    expect(stripe.frames.map((frame) => frame.secret)).toEqual([true]);
    expect(waitForMet({ element: 12, state: 'checked' }, cart, read(stripe, checked))).toBe(false);
  });

  it('counts a page as changed only when its element list differs materially', () => {
    const els = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ id: i, role: 'link', name: `L${i + from}` }));
    expect(pageChanged(page(els(20)), page(els(20)))).toBe(false);
    expect(pageChanged(page(els(20)), page([...els(19), { id: 99, role: 'link', name: 'new' }]))).toBe(false);
    expect(pageChanged(page(els(20)), page(els(20, 5)))).toBe(true);
    expect(pageChanged(page(els(3)), page(els(3, 3)))).toBe(true);
  });

  it("never puts a value in what it compares, and counts the watched element's state", () => {
    expect(pageKey(read(page([{ id: 4, role: 'textbox', name: 'Name', value: 'secret-ish' }])))).not.toContain('secret-ish');
    const card = page([{ id: 4, role: 'textbox', name: 'Card number', value_hidden: true }]);
    expect(pageKey(read(card, { checked: false, filled: true }))).not.toBe(pageKey(read(card, { checked: false, filled: false })));
  });
});

function watched() {
  let clock = 1_000_000;
  let current = page([box(false)]);
  /* What the page's world reads of each element: a box's own checked state unless a test says otherwise. */
  let states: Record<number, HandbackElement> | null = null;
  const stateOf = (id: number): HandbackElement | null => {
    if (states) return states[id] ?? null;
    const el = current.elements.find((e) => e.id === id);
    return el ? { checked: el.checked === true, filled: el.checked === true || Boolean(el.value?.trim()) } : null;
  };
  const ticks: Array<() => void> = [];
  let stopped = 0;
  let hooks: TabHooks | null = null;
  const reads: Array<PageReadOptions | undefined> = [];
  /* The signal each read that looks into the page's frames was given. */
  const signals: AbortSignal[] = [];
  let hold: Promise<void> | null = null;
  let holdLook: Promise<void> | null = null;
  /* What a read that looks into the page's frames through the debugger
     answers: the page the world reads, unless a test says otherwise. */
  let looked: PageSnapshot | null = null;
  const view = {
    url: () => current.url, title: () => 'T', loading: () => false, canGoBack: () => false, canGoForward: () => false,
    read: async (_maxText: number, options?: PageReadOptions) => {
      if (options?.look) {
        const { signal, ...rest } = options;
        reads.push(rest);
        if (signal) signals.push(signal);
        if (holdLook) await holdLook;
        return looked ?? current;
      }
      reads.push(options);
      if (hold) await hold;
      return current;
    },
    handbackElement: async (id: number) => stateOf(id),
    act: async () => {}, screenshot: async () => ({ jpeg: Buffer.from(''), width: 1, height: 1 }),
    load: async () => {}, back: async () => {}, forward: async () => {}, reload: async () => {},
    show: () => {}, park: () => {}, abortInput: () => {}, watchSecrets: () => {}, close: () => {},
  } as unknown as TabView;
  const sessions = new BrowserSessions({
    factory: { create: (h) => { hooks = h; return view; } },
    emit: () => {},
    cookies: async () => ({ present: false, expiresAt: null }),
    now: () => clock,
    every: (tick) => { ticks.push(tick); return () => { stopped += 1; }; },
  });
  sessions.setAvailable(true);
  sessions.open('t-a', null);
  return {
    sessions,
    set: (next: PageSnapshot) => { current = next; },
    setLooked: (next: PageSnapshot) => { looked = next; },
    signals,
    setStates: (next: Record<number, HandbackElement>) => { states = next; },
    input: () => hooks?.personInput('press'),
    advance: (ms: number) => { clock += ms; },
    ticks,
    stopped: () => stopped,
    reads,
    /* Holds every read until the returned function lets them go. */
    holdReads: () => {
      let release = () => {};
      hold = new Promise<void>((resolve) => { release = resolve; });
      return () => { hold = null; release(); };
    },
    /* Holds every look until the returned function lets them go. */
    holdLooks: () => {
      let release = () => {};
      holdLook = new Promise<void>((resolve) => { release = resolve; });
      return () => { holdLook = null; release(); };
    },
  };
}

/* A watched hand-over that waits for the cart's box, which the person ticks
   before going on to `next`: every condition but the look holds from the
   third tick on. */
async function tickedAndMovedOn(next: PageSnapshot) {
  const w = watched();
  w.set(page([box(false)], 'https://shop.test/cart'));
  w.sessions.control('t-a', { holder: 'human', reason: 'Accept the terms', waitFor: { element: 12, state: 'checked' } });
  await w.sessions.tickWatches();
  w.advance(500);
  w.input();
  w.set(next);
  await w.sessions.tickWatches();
  w.advance(WATCH_IDLE_MS);
  return w;
}

const looks = (reads: Array<PageReadOptions | undefined>) => reads.filter((options) => options?.look);

describe('a hand-over that comes back by itself', () => {
  it('hands back as the person once the box is checked, the person is idle and the page settled', async () => {
    const w = watched();
    w.sessions.control('t-a', { holder: 'human', reason: 'Tick the policy box', waitFor: { element: 12, state: 'checked' } });
    expect(w.ticks).toHaveLength(1);
    expect(w.sessions.stateOf('t-a')?.watching).toBe(true);
    await w.sessions.tickWatches();
    w.advance(500);
    w.input();
    w.set(page([box(true)]));
    await w.sessions.tickWatches();
    w.advance(WATCH_TICK_MS);
    await w.sessions.tickWatches();
    // Checked and settled, but the person used the browser under 3 s ago.
    expect(w.sessions.info('t-a').control.holder).toBe('human');
    w.advance(WATCH_IDLE_MS);
    await w.sessions.tickWatches();
    expect(w.sessions.info('t-a').control).toMatchObject({ holder: 'agent', by: 'person', seq: 2 });
    expect(w.sessions.stateOf('t-a')?.watching).toBe(false);
    expect(w.stopped()).toBe(1);
  });

  it('keeps the browser with the person once they fill a card field, as its page lists a secret field, until their Done', async () => {
    const w = watched();
    const card = page([{ id: 4, role: 'textbox', name: 'Card number', value_hidden: true }]);
    w.set(card);
    w.setStates({ 4: { checked: false, filled: false } });
    w.sessions.control('t-a', { holder: 'human', reason: 'Enter your card', waitFor: { element: 4, state: 'filled' } });
    await w.sessions.tickWatches();
    w.advance(500);
    w.input();
    w.setStates({ 4: { checked: false, filled: true } });
    w.advance(WATCH_IDLE_MS);
    for (let i = 0; i < 3; i += 1) {
      await w.sessions.tickWatches();
      w.advance(WATCH_TICK_MS);
    }
    expect(w.sessions.info('t-a').control.holder).toBe('human');
    w.sessions.handBack('t-a');
    expect(w.sessions.info('t-a').control).toMatchObject({ holder: 'agent', by: 'person', seq: 2 });
  });

  it("keeps the browser with the person when they tick the box and go on to a checkout that lists a payment provider's frame, and hands back once the page lists none", async () => {
    const w = watched();
    w.set(page([box(false)], 'https://shop.test/cart'));
    w.sessions.control('t-a', { holder: 'human', reason: 'Accept the terms', waitFor: { element: 12, state: 'checked' } });
    await w.sessions.tickWatches();
    w.advance(500);
    w.input();
    const stripe: PageFrame = { url: 'https://js.stripe.com/v3/elements-inner-card', read: false, box: { x: 0, y: 40, width: 400, height: 60 }, at: { x: 0, y: 40 } };
    w.set({ ...page([{ id: 1, role: 'button', name: 'Pay' }], 'https://shop.test/checkout'), frames: [stripe] });
    w.advance(WATCH_IDLE_MS);
    for (let i = 0; i < 3; i += 1) {
      await w.sessions.tickWatches();
      w.advance(WATCH_TICK_MS);
    }
    expect(w.sessions.info('t-a').control.holder).toBe('human');
    // The person paid, and the page after lists no payment frame.
    w.set(page([{ id: 1, role: 'link', name: 'Your order' }], 'https://shop.test/thanks'));
    await w.sessions.tickWatches();
    w.advance(WATCH_TICK_MS);
    await w.sessions.tickWatches();
    expect(w.sessions.info('t-a').control).toMatchObject({ holder: 'agent', by: 'person', seq: 2 });
  });

  it("looks into the page's frames through the debugger once, only when it would hand back otherwise, and keeps the browser with the person when that look marks another site's frame secret", async () => {
    // Another site's card form, off the payment hosts: the page's world can't look into it.
    const form: PageFrame = { url: 'https://forms.other.test/card', read: false, box: { x: 0, y: 40, width: 400, height: 60 }, at: { x: 0, y: 40 } };
    const checkout: PageSnapshot = { ...page([{ id: 1, role: 'button', name: 'Pay' }], 'https://shop.test/checkout'), frames: [form] };
    const w = watched();
    w.set(page([box(false)], 'https://shop.test/cart'));
    w.sessions.control('t-a', { holder: 'human', reason: 'Accept the terms', waitFor: { element: 12, state: 'checked' } });
    await w.sessions.tickWatches();
    w.advance(500);
    w.input();
    w.set(checkout);
    w.setLooked({ ...checkout, frames: [{ ...form, secret: true }] });
    await w.sessions.tickWatches();
    w.advance(WATCH_TICK_MS);
    await w.sessions.tickWatches();
    // Settled, but the person used the browser under 3 s ago: no look yet.
    expect(looks(w.reads)).toEqual([]);
    w.advance(WATCH_IDLE_MS);
    await w.sessions.tickWatches();
    expect(looks(w.reads)).toEqual([{ frames: false, look: true }]);
    expect(w.sessions.info('t-a').control.holder).toBe('human');
    w.advance(WATCH_TICK_MS);
    await w.sessions.tickWatches();
    expect(looks(w.reads)).toHaveLength(2);
    expect(w.sessions.info('t-a').control.holder).toBe('human');
    // The look finds every frame clean on the page after.
    w.setLooked({ ...checkout, frames: [{ ...form, secret: false }] });
    w.advance(WATCH_TICK_MS);
    await w.sessions.tickWatches();
    expect(w.sessions.info('t-a').control).toMatchObject({ holder: 'agent', by: 'person', seq: 2 });
  });

  it("keeps the browser with the person while its look couldn't look into a frame, or into one the page doesn't list, or finds one the page doesn't list may hold a payment", async () => {
    const frame: PageFrame = { url: 'https://maps.other.test/embed', read: false, box: { x: 0, y: 40, width: 400, height: 60 }, at: { x: 0, y: 40 } };
    const next: PageSnapshot = { ...page([{ id: 1, role: 'link', name: 'Your order' }], 'https://shop.test/thanks'), frames: [frame] };
    const { unlisted_secret_frame: _left, ...unlistedUnknown } = { ...next, frames: [{ ...frame, secret: false }] };
    const lookedAs: Record<string, PageSnapshot> = {
      "a frame it couldn't look into": next,
      "an unlisted frame it couldn't look into": unlistedUnknown,
      'an unlisted frame that may hold a payment': { ...next, frames: [{ ...frame, secret: false }], unlisted_secret_frame: true },
    };
    for (const [what, looked] of Object.entries(lookedAs)) {
      const w = await tickedAndMovedOn(next);
      w.setLooked(looked);
      for (let i = 0; i < 3; i += 1) {
        await w.sessions.tickWatches();
        w.advance(WATCH_TICK_MS);
      }
      expect(looks(w.reads).length, what).toBeGreaterThan(0);
      expect(w.sessions.info('t-a').control.holder, what).toBe('human');
    }
  });

  it("hands back only when its look reads the page as the tick before it did and the person hasn't used the browser since", async () => {
    const next: PageSnapshot = page([{ id: 1, role: 'link', name: 'Your order' }], 'https://shop.test/thanks');
    // The page changed between the tick and the look: it gained a plain button, nothing secret.
    const changed = await tickedAndMovedOn(next);
    changed.setLooked(page([{ id: 1, role: 'link', name: 'Your order' }, { id: 3, role: 'button', name: 'Track it' }], 'https://shop.test/thanks'));
    await changed.sessions.tickWatches();
    expect(looks(changed.reads)).toHaveLength(1);
    expect(changed.sessions.info('t-a').control.holder).toBe('human');
    // The person used the browser while the look ran.
    const used = await tickedAndMovedOn(next);
    const release = used.holdLooks();
    const tick = used.sessions.tickWatches();
    await vi.waitFor(() => expect(looks(used.reads)).toHaveLength(1));
    used.input();
    release();
    await tick;
    expect(used.sessions.info('t-a').control.holder).toBe('human');
    // Neither: the look agrees with the tick.
    const agreed = await tickedAndMovedOn(next);
    await agreed.sessions.tickWatches();
    expect(agreed.sessions.info('t-a').control).toMatchObject({ holder: 'agent', by: 'person', seq: 2 });
  });

  it("ends its look at once when the person hands back with Done during it, so the agent's next step finds the debugger free", async () => {
    const w = await tickedAndMovedOn(page([{ id: 1, role: 'link', name: 'Your order' }], 'https://shop.test/thanks'));
    const release = w.holdLooks();
    const tick = w.sessions.tickWatches();
    await vi.waitFor(() => expect(w.signals).toHaveLength(1));
    expect(w.signals[0].aborted).toBe(false);
    w.sessions.handBack('t-a');
    expect(w.signals[0].aborted).toBe(true);
    release();
    await tick;
    expect(w.sessions.info('t-a').control).toMatchObject({ holder: 'agent', by: 'person', seq: 2 });
  });

  it("reads the page with its frames listed unread and none looked at, and starts no read while the last one hasn't answered", async () => {
    const w = watched();
    const release = w.holdReads();
    // The hand-over reads the page at once, and that read hasn't answered when the clock ticks twice.
    w.sessions.control('t-a', { holder: 'human', reason: 'Tick the policy box', waitFor: { element: 12, state: 'checked' } });
    const ticks = [w.sessions.tickWatches(), w.sessions.tickWatches()];
    expect(w.reads).toEqual([{ frames: false }]);
    release();
    await Promise.all(ticks);
    await new Promise((resolve) => setTimeout(resolve, 0));
    await w.sessions.tickWatches();
    expect(w.reads).toEqual([{ frames: false }, { frames: false }]);
  });

  it('waits for the person: a box already checked with no input since never hands back', async () => {
    const w = watched();
    w.set(page([box(true)]));
    w.sessions.control('t-a', { holder: 'human', reason: 'r', waitFor: { element: 12, state: 'checked' } });
    for (let i = 0; i < 6; i += 1) {
      w.advance(WATCH_TICK_MS);
      await w.sessions.tickWatches();
    }
    expect(w.sessions.info('t-a').control.holder).toBe('human');
  });

  it('a page change hands back once the new page settles', async () => {
    const w = watched();
    w.sessions.control('t-a', { holder: 'human', reason: 'Solve the check', waitFor: { page: 'changes' } });
    await w.sessions.tickWatches();
    w.advance(500);
    w.input();
    w.set(page([{ id: 1, role: 'button', name: 'Continue' }], 'https://united.test/seats'));
    w.advance(WATCH_IDLE_MS);
    await w.sessions.tickWatches();
    expect(w.sessions.info('t-a').control.holder).toBe('human');
    w.advance(WATCH_TICK_MS);
    await w.sessions.tickWatches();
    expect(w.sessions.info('t-a').control.holder).toBe('agent');
  });

  it("Done first ends the watch, and a hand-over with nothing to wait for isn't watched", async () => {
    const w = watched();
    w.sessions.control('t-a', { holder: 'human', reason: 'r', waitFor: { page: 'changes' } });
    w.sessions.handBack('t-a');
    expect(w.stopped()).toBe(1);
    expect(w.sessions.info('t-a').control).toMatchObject({ holder: 'agent', seq: 2 });
    w.sessions.control('t-a', { holder: 'human', reason: 'Sign in' });
    expect(w.ticks).toHaveLength(1);
    expect(w.sessions.stateOf('t-a')?.watching).toBe(false);
  });
});
