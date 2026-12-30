import { describe, expect, it, vi } from 'vitest';
import { BridgeError, parseStepRequest, STEP_TIMEOUT_MS, type StepRequest } from '../shared/browser-contract';
import {
  AgentInput,
  ALLOWED_CDP_METHODS,
  type CdpDebugger,
  KEYED_CHARS,
  type Pacing,
  parseKeyCombo,
  type PageReader,
  runStep,
  type StepHost,
  withAgentInput,
} from './browser-input';
import type { FieldMark, LocateResult, SliderReading, SliderTrack, Suggestions, TypingFocus, TypingTarget } from './browser-page-script';

const pacing: Pacing = { sleep: async () => {}, random: () => 0.5 };

function fakeDebugger() {
  let attached = false;
  const sent: Array<[string, Record<string, unknown>]> = [];
  const dbg: CdpDebugger & { sent: typeof sent; attaches: number; detaches: number } = {
    sent,
    attaches: 0,
    detaches: 0,
    attach: vi.fn(() => {
      attached = true;
      dbg.attaches += 1;
    }),
    detach: vi.fn(() => {
      attached = false;
      dbg.detaches += 1;
    }),
    isAttached: () => attached,
    sendCommand: vi.fn(async (method: string, params?: Record<string, unknown>) => {
      if (!attached) throw new Error('not attached');
      sent.push([method, params ?? {}]);
      return {};
    }),
  };
  return dbg;
}

const VIEWPORT = { width: 1600, height: 900 };

function located(over: Partial<Extract<LocateResult, { found: true }>> = {}): LocateResult {
  return {
    found: true,
    box: { x: 100, y: 100, width: 200, height: 40 },
    shown: true,
    inViewport: true,
    covered: false,
    secret: false,
    disabled: false,
    tag: 'input',
    viewport: VIEWPORT,
    ...over,
  };
}

function host(over: Partial<PageReader> = {}, stepPacing: Pacing = pacing, platform: NodeJS.Platform = process.platform) {
  const dbg = fakeDebugger();
  const page: PageReader = {
    locate: vi.fn(async () => located()),
    quiet: vi.fn(async () => {}),
    focusedSecret: vi.fn(async () => false),
    typingFocus: vi.fn(async (): Promise<TypingFocus> => ({ secret: false, inField: true })),
    suggestions: vi.fn(async (): Promise<Suggestions> => ({ offered: false, names: [] })),
    focusField: vi.fn(async () => ({ ok: true as const, selected: true })),
    markFields: vi.fn(async (): Promise<FieldMark> => ({ ok: true, click: true })),
    typingTarget: vi.fn(async (id: number): Promise<TypingTarget> => ({ ok: true, id, selected: true })),
    focus: vi.fn(async () => ({ ok: true as const })),
    select: vi.fn(async () => ({ ok: true as const, chosen: ['x'] })),
    slider: vi.fn(async (): Promise<SliderReading> => ({ ok: false, reason: 'not_slider' })),
    sliderTrack: vi.fn(async (): Promise<SliderTrack> => ({ ok: false, reason: 'no_track' })),
    viewport: vi.fn(async () => VIEWPORT),
    atPoint: vi.fn(async () => null),
    ...over,
  };
  const nav = { load: vi.fn(async () => {}), back: vi.fn(async () => {}), forward: vi.fn(async () => {}), reload: vi.fn(async () => {}) };
  const stepHost: StepHost = {
    page,
    nav,
    pacing: stepPacing,
    withInput: async (run) => (await withAgentInput(dbg, { x: 0, y: 0 }, stepPacing, run, platform)).result,
  };
  return { dbg, page, nav, stepHost };
}

function step(body: Record<string, unknown>): StepRequest {
  const parsed = parseStepRequest(body);
  if (!parsed.ok) throw new Error(parsed.message);
  return parsed.value;
}

const events = (sent: Array<[string, Record<string, unknown>]>, method: string) =>
  sent.filter(([m]) => m === method).map(([, p]) => p);

/* The text each typed key put in, in order. */
const typedText = (sent: Array<[string, Record<string, unknown>]>) =>
  events(sent, 'Input.dispatchKeyEvent').filter((e) => e.type === 'keyDown').map((e) => e.text).join('');

/* The focus a type step finds before each key: it moves to a secret field
   once `moved` says so, as when the page or a typed line break moves it. */
const focusMovesToSecretWhen = (moved: () => boolean) => vi.fn(async (): Promise<TypingFocus> => ({ secret: moved(), inField: !moved() }));

/* The same, with the focus moving to an ordinary element outside the field. */
const focusLeavesWhen = (moved: () => boolean) => vi.fn(async (): Promise<TypingFocus> => ({ secret: false, inField: !moved() }));

describe('withAgentInput', () => {
  it('attaches for one step, sends only allowed methods and detaches', async () => {
    const dbg = fakeDebugger();
    await withAgentInput(dbg, { x: 0, y: 0 }, pacing, (input) => input.click({ x: 10, y: 10 }, 'left', 1));
    expect(dbg.attaches).toBe(1);
    expect(dbg.detaches).toBe(1);
    expect(dbg.sent.length).toBeGreaterThan(3);
    expect(dbg.sent.every(([method]) => ALLOWED_CDP_METHODS.has(method))).toBe(true);
    expect(dbg.sent[0]).toEqual(['Emulation.setFocusEmulationEnabled', { enabled: true }]);
  });

  it('detaches after a failure too', async () => {
    const dbg = fakeDebugger();
    await expect(withAgentInput(dbg, { x: 0, y: 0 }, pacing, async () => {
      throw new BridgeError('stale_element', 'gone');
    })).rejects.toMatchObject({ code: 'stale_element' });
    expect(dbg.isAttached()).toBe(false);
    expect(dbg.detaches).toBe(1);
  });

  it('refuses a method outside the allow-list before it reaches the debugger', async () => {
    const dbg = fakeDebugger();
    const sneaky = async (input: AgentInput) => {
      const send = (input as unknown as { send: (m: string, p: object) => Promise<unknown> }).send;
      await send('Runtime.evaluate', { expression: '1' });
    };
    await expect(withAgentInput(dbg, { x: 0, y: 0 }, pacing, sneaky)).rejects.toThrow(/refused to send Runtime.evaluate/);
    expect(dbg.sent.map(([m]) => m)).not.toContain('Runtime.evaluate');
    expect(dbg.isAttached()).toBe(false);
  });

  it('refuses a step while something else holds the debugger', async () => {
    const dbg = fakeDebugger();
    dbg.attach();
    await expect(withAgentInput(dbg, { x: 0, y: 0 }, pacing, async () => {})).rejects.toMatchObject({ code: 'page_busy' });
  });
});

describe('runStep', () => {
  it('clicks inside the element after an eased path, with press and release', async () => {
    const { dbg, stepHost } = host();
    await runStep(stepHost, step({ action: 'click', element: 7 }));
    const mouse = events(dbg.sent, 'Input.dispatchMouseEvent');
    const moves = mouse.filter((e) => e.type === 'mouseMoved');
    expect(moves.length).toBeGreaterThanOrEqual(5);
    const pressed = mouse.find((e) => e.type === 'mousePressed')!;
    expect(pressed).toMatchObject({ button: 'left', clickCount: 1, buttons: 1 });
    expect(pressed.x).toBeGreaterThan(100);
    expect(pressed.x).toBeLessThan(300);
    expect(pressed.y).toBeGreaterThan(100);
    expect(pressed.y).toBeLessThan(140);
    expect(mouse.at(-1)).toMatchObject({ type: 'mouseReleased', clickCount: 1 });
  });

  it('clicks inside the part the page found the element in, a line of a link that wraps', async () => {
    const box = { x: 100, y: 100, width: 250, height: 40 };
    const part = { x: 280, y: 100, width: 70, height: 20 };
    const { dbg, stepHost } = host({ locate: vi.fn(async () => located({ box, part })) });
    await runStep(stepHost, step({ action: 'click', element: 7 }));
    const pressed = events(dbg.sent, 'Input.dispatchMouseEvent').find((e) => e.type === 'mousePressed')!;
    expect(pressed.x).toBeGreaterThan(280);
    expect(pressed.x).toBeLessThan(350);
    expect(pressed.y).toBeGreaterThan(100);
    expect(pressed.y).toBeLessThan(120);
  });

  it("refuses a middle click on Linux before it attaches, since it pastes the person's selection there", async () => {
    const linux = host();
    await expect(runStep(linux.stepHost, step({ action: 'click', element: 7, button: 'middle' }), 'linux')).rejects.toMatchObject({ code: 'bad_request', status: 400 });
    await expect(runStep(linux.stepHost, step({ action: 'click', x: 10, y: 10, button: 'middle' }), 'linux')).rejects.toMatchObject({ code: 'bad_request' });
    expect(linux.dbg.attaches).toBe(0);
    await runStep(linux.stepHost, step({ action: 'click', element: 7, button: 'right' }), 'linux');
    expect(linux.dbg.attaches).toBe(1);
    for (const platform of ['darwin', 'win32'] as const) {
      const { dbg, stepHost } = host();
      await runStep(stepHost, step({ action: 'click', element: 7, button: 'middle' }), platform);
      expect(events(dbg.sent, 'Input.dispatchMouseEvent').find((e) => e.type === 'mousePressed'), platform).toMatchObject({ button: 'middle' });
    }
  });

  it('double-clicks with click counts 1 and 2', async () => {
    const { dbg, stepHost } = host();
    await runStep(stepHost, step({ action: 'click', element: 7, clicks: 2 }));
    const presses = events(dbg.sent, 'Input.dispatchMouseEvent').filter((e) => e.type === 'mousePressed');
    expect(presses.map((e) => e.clickCount)).toEqual([1, 2]);
  });

  it('scales a screenshot point back to the page', async () => {
    const { dbg, stepHost } = host();
    await runStep(stepHost, step({ action: 'click', x: 512, y: 100, coords: 'screenshot' }));
    const pressed = events(dbg.sent, 'Input.dispatchMouseEvent').find((e) => e.type === 'mousePressed')!;
    expect(pressed.x).toBeCloseTo(800);
    expect(pressed.y).toBeCloseTo(156.25);
  });

  it('refuses a click by position on a control and names its element, so the gate can hold it', async () => {
    const { dbg, page, stepHost } = host({ atPoint: vi.fn(async () => ({ id: 9, role: 'button', name: 'Place order' })) });
    await expect(runStep(stepHost, step({ action: 'click', x: 412, y: 230, coords: 'page' }))).rejects.toMatchObject({
      code: 'bad_request',
      message: 'the point (412, 230) is on button "Place order", element 9; take this step on element 9 instead of by position',
    });
    expect(page.atPoint).toHaveBeenCalledWith({ x: 412, y: 230 });
    expect(events(dbg.sent, 'Input.dispatchMouseEvent').filter((e) => e.type === 'mousePressed')).toEqual([]);
  });

  it('refuses a drag that ends on a control, and never asks about an element the step names', async () => {
    const atPoint = vi.fn(async () => ({ id: 4, role: 'link', name: '' }));
    const { dbg, stepHost } = host({ atPoint });
    await expect(runStep(stepHost, step({ action: 'drag', from: { element: 5 }, to: { x: 600, y: 300 }, coords: 'page' })))
      .rejects.toThrow('the point (600, 300) is on link, element 4; take this step on element 4 instead of by position');
    expect(atPoint).toHaveBeenCalledTimes(1);
    expect(events(dbg.sent, 'Input.dispatchMouseEvent').filter((e) => e.type === 'mousePressed')).toEqual([]);
  });

  it('types key by key, shift for capitals, and inserts what has no key', async () => {
    const { dbg, page, stepHost } = host();
    await runStep(stepHost, step({ action: 'type', element: 2, text: 'Hi é', submit: true }));
    expect(page.typingTarget).toHaveBeenCalledWith(2, true);
    const keys = events(dbg.sent, 'Input.dispatchKeyEvent');
    const typed = keys.filter((e) => e.type === 'keyDown').map((e) => e.text);
    expect(typed).toEqual(['H', 'i', ' ', '\r']);
    expect(keys.find((e) => e.text === 'H')).toMatchObject({ code: 'KeyH', modifiers: 8 });
    expect(keys.some((e) => e.type === 'rawKeyDown' && e.key === 'Shift')).toBe(true);
    expect(keys.filter((e) => e.type === 'keyUp').length).toBeGreaterThanOrEqual(4);
    expect(events(dbg.sent, 'Input.insertText')).toEqual([{ text: 'é' }]);
    // The field was cleared first: its contents selected, then Backspace.
    expect(keys.find((e) => e.key === 'Backspace')).toBeDefined();
  });

  describe('clearing the field', () => {
    const MODIFIERS = new Set(['Control', 'Meta', 'Shift', 'Alt']);
    /* Each key pressed, in order, with the modifier bits held and the editing commands sent. */
    const pressed = (sent: Array<[string, Record<string, unknown>]>) =>
      events(sent, 'Input.dispatchKeyEvent')
        .filter((e) => (e.type === 'keyDown' || e.type === 'rawKeyDown') && !MODIFIERS.has(String(e.key)))
        .map((e) => [e.key, e.modifiers, e.commands ?? []]);
    const withText = (selected: boolean) => ({ typingTarget: vi.fn(async (id: number): Promise<TypingTarget> => ({ ok: true, id, selected })) });

    it.each([
      ['linux', 2, []],
      ['darwin', 4, ['selectAll']],
    ] as const)('selects all with the keystroke, then Backspace, then types, in a filled field on %s', async (platform, bits, commands) => {
      const { dbg, stepHost } = host(withText(true), pacing, platform);
      await runStep(stepHost, step({ action: 'type', element: 7, text: '12' }), platform);
      expect(pressed(dbg.sent)).toEqual([['a', bits, commands], ['Backspace', 0, []], ['1', 0, []], ['2', 0, []]]);
    });

    it('selects all with the keystroke and types, with no Backspace, in an empty field', async () => {
      const { dbg, stepHost } = host(withText(false), pacing, 'linux');
      await runStep(stepHost, step({ action: 'type', element: 7, text: '12' }), 'linux');
      expect(pressed(dbg.sent)).toEqual([['a', 2, []], ['1', 0, []], ['2', 0, []]]);
    });

    it('sends no select-all keystroke in a field inside a larger editor, whose own text is already selected', async () => {
      const nested = { typingTarget: vi.fn(async (id: number): Promise<TypingTarget> => ({ ok: true, id, selected: true, inEditor: true })) };
      const { dbg, stepHost } = host(nested, pacing, 'linux');
      await runStep(stepHost, step({ action: 'type', element: 7, text: '12' }), 'linux');
      expect(pressed(dbg.sent)).toEqual([['Backspace', 0, []], ['1', 0, []], ['2', 0, []]]);
    });

    it('sends no select-all keystroke when the step keeps the text', async () => {
      const { dbg, stepHost } = host(withText(true), pacing, 'linux');
      await runStep(stepHost, step({ action: 'type', element: 7, text: '12', clear: false }), 'linux');
      expect(pressed(dbg.sent)).toEqual([['1', 0, []], ['2', 0, []]]);
    });
  });

  it('refuses to type into a secret field and sends no keys', async () => {
    const { dbg, stepHost } = host({ markFields: vi.fn(async () => ({ ok: false as const, reason: 'secret' as const })) });
    await expect(runStep(stepHost, step({ action: 'type', element: 3, text: 'hunter2' }))).rejects.toMatchObject({ code: 'password_field', status: 403 });
    expect(events(dbg.sent, 'Input.dispatchMouseEvent')).toEqual([]);
    expect(events(dbg.sent, 'Input.dispatchKeyEvent')).toEqual([]);
    expect(events(dbg.sent, 'Input.insertText')).toEqual([]);
    expect(dbg.isAttached()).toBe(false);
  });

  it('refuses to type when the focus lands in a secret field', async () => {
    const { dbg, stepHost } = host({ typingFocus: vi.fn(async () => ({ secret: true, inField: false })) });
    await expect(runStep(stepHost, step({ action: 'type', element: 2, text: 'x' }))).rejects.toMatchObject({ code: 'password_field' });
    expect(events(dbg.sent, 'Input.dispatchKeyEvent')).toEqual([]);
  });

  it('clears and types nothing when the page moves the focus away as the field takes it', async () => {
    const { dbg, page, stepHost } = host({ typingFocus: vi.fn(async () => ({ secret: false, inField: false })) });
    await expect(runStep(stepHost, step({ action: 'type', element: 2, text: 'shoes' }))).rejects.toMatchObject({ code: 'stale_element', status: 409 });
    expect(page.typingFocus).toHaveBeenCalledWith(2);
    expect(events(dbg.sent, 'Input.dispatchKeyEvent')).toEqual([]);
  });

  it('clicks the field after checking it, then types where the focus is', async () => {
    const order: string[] = [];
    let pressed = () => false;
    const note = (name: string) => order.push(pressed() ? `${name} after the click` : name);
    const { dbg, page, stepHost } = host({
      markFields: vi.fn(async (): Promise<FieldMark> => { note('markFields'); return { ok: true, click: true }; }),
      typingTarget: vi.fn(async (id: number): Promise<TypingTarget> => { note('typingTarget'); return { ok: true, id, selected: false }; }),
    });
    pressed = () => events(dbg.sent, 'Input.dispatchMouseEvent').some((e) => e.type === 'mousePressed');
    await runStep(stepHost, step({ action: 'type', element: 7, text: 'x', clear: false }));
    expect(order[0]).toBe('markFields');
    expect(new Set(order.slice(1))).toEqual(new Set(['typingTarget after the click']));
    expect(page.typingTarget).toHaveBeenCalledWith(7, false);
    expect(page.quiet).toHaveBeenCalledWith(800);
    expect(page.focusField).not.toHaveBeenCalled();
    expect(typedText(dbg.sent)).toBe('x');
  });

  it('types into the field the click opened over the named one, checking the focus there', async () => {
    const { dbg, page, stepHost } = host({
      typingTarget: vi.fn(async (): Promise<TypingTarget> => ({ ok: true, id: 92, selected: false })),
      suggestions: vi.fn(async (): Promise<Suggestions> => ({ offered: false, names: [] })),
    });
    await runStep(stepHost, step({ action: 'type', element: 15, text: 'New York' }));
    expect(typedText(dbg.sent)).toBe('New York');
    expect(new Set(vi.mocked(page.typingFocus).mock.calls.map(([id]) => id))).toEqual(new Set([92]));
    expect(page.suggestions).toHaveBeenCalledWith(92);
  });

  it('sends no Enter or line break to a field the click opened, which the agent\'s gate never judged', async () => {
    const opened = () => host({ typingTarget: vi.fn(async (): Promise<TypingTarget> => ({ ok: true, id: 92, selected: false })) });
    const enters = (sent: Array<[string, Record<string, unknown>]>) =>
      events(sent, 'Input.dispatchKeyEvent').filter((e) => e.key === 'Enter' && (e.type === 'keyDown' || e.type === 'rawKeyDown')).length;
    const submit = opened();
    await expect(runStep(submit.stepHost, step({ action: 'type', element: 15, text: 'x', submit: true }))).rejects.toMatchObject({
      code: 'bad_request',
      message: 'the text went into element 92, a field that opened over element 15, and no Enter or line break was sent there. Press Enter on element 92 if you mean to',
    });
    expect(typedText(submit.dbg.sent)).toBe('x');
    expect(enters(submit.dbg.sent)).toBe(0);
    const lines = opened();
    await expect(runStep(lines.stepHost, step({ action: 'type', element: 15, text: 'one\ntwo' }))).rejects.toMatchObject({
      code: 'bad_request', message: expect.stringContaining('Only the first line went in.'),
    });
    expect(typedText(lines.dbg.sent)).toBe('one');
    expect(enters(lines.dbg.sent)).toBe(0);
  });

  it('reads the focus again while it is still in the field, for a page that moves it late', async () => {
    const typingTarget = vi.fn()
      .mockResolvedValueOnce({ ok: true, id: 15, selected: false })
      .mockResolvedValue({ ok: true, id: 92, selected: false });
    const stepPacing = { sleep: vi.fn<(ms: number) => Promise<void>>(async () => {}), random: () => 0.5 };
    const { dbg, page, stepHost } = host({ typingTarget }, stepPacing);
    await runStep(stepHost, step({ action: 'type', element: 15, text: 'NY' }));
    expect(typingTarget).toHaveBeenCalledTimes(2);
    expect(stepPacing.sleep).toHaveBeenCalledWith(100);
    expect(page.typingFocus).toHaveBeenCalledWith(92);
    expect(typedText(dbg.sent)).toBe('NY');
  });

  it('types nothing when the click moved the focus to another field', async () => {
    const { dbg, stepHost } = host({ typingTarget: vi.fn(async (): Promise<TypingTarget> => ({ ok: false, reason: 'focus_elsewhere', id: 40 })) });
    await expect(runStep(stepHost, step({ action: 'type', element: 15, text: 'New York' }))).rejects.toMatchObject({
      code: 'stale_element',
      message: 'clicking element 15 moved the focus to element 40, another field, so nothing was typed; read the page again',
    });
    expect(events(dbg.sent, 'Input.dispatchKeyEvent')).toEqual([]);
  });

  it.each([
    ['a date field, whose click picks a part', { markFields: vi.fn(async (): Promise<FieldMark> => ({ ok: true, click: false })) }],
    ['a covered field', { locate: vi.fn(async () => located({ covered: true })) }],
  ])('focuses %s instead of clicking it', async (_what, over) => {
    const { dbg, page, stepHost } = host(over);
    await runStep(stepHost, step({ action: 'type', element: 7, text: 'x', clear: false }));
    expect(page.focusField).toHaveBeenCalledWith(7, false);
    expect(page.typingTarget).not.toHaveBeenCalled();
    expect(events(dbg.sent, 'Input.dispatchMouseEvent')).toEqual([]);
    expect(typedText(dbg.sent)).toBe('x');
  });

  describe('a field that offers suggestions', () => {
    /* A field whose list shows `lists[n]` at its n-th read, the last one from then on. */
    const listing = (...lists: string[][]) => {
      let read = 0;
      return vi.fn(async (): Promise<Suggestions> => ({ offered: true, names: lists[Math.min(read++, lists.length - 1)] }));
    };
    const counted = () => ({ sleep: vi.fn<(ms: number) => Promise<void>>(async () => {}), random: () => 0.5 });

    it('waits after typing until the list stops showing what it showed before', async () => {
      const suggestions = listing(['Yerevan, Armenia'], ['Yerevan, Armenia'], ['Yerevan, Armenia'], ['Yerevan, Armenia'], ['Naples Campania, Italy']);
      const stepPacing = counted();
      const { page, stepHost } = host({ suggestions }, stepPacing);
      await runStep(stepHost, step({ action: 'type', element: 13, text: 'Naples' }));
      // Whether it offers them, what it shows once open, then three reads after typing.
      expect(suggestions).toHaveBeenCalledTimes(5);
      expect(page.quiet).toHaveBeenCalledWith(300);
      expect(stepPacing.sleep.mock.calls.filter(([ms]) => ms === 150)).toHaveLength(2);
    });

    it('stops waiting after 3 s of reads when the list never changes', async () => {
      const suggestions = listing(['Yerevan, Armenia']);
      const stepPacing = counted();
      const { stepHost } = host({ suggestions }, stepPacing);
      await runStep(stepHost, step({ action: 'type', element: 13, text: 'Naples' }));
      expect(suggestions).toHaveBeenCalledTimes(22);
      expect(stepPacing.sleep.mock.calls.filter(([ms]) => ms === 150)).toHaveLength(20);
    });

    it('waits for nothing in a field without suggestions, or when the step submits', async () => {
      const plain = host();
      await runStep(plain.stepHost, step({ action: 'type', element: 13, text: 'Naples' }));
      expect(plain.page.suggestions).toHaveBeenCalledTimes(1);
      expect(plain.page.quiet).not.toHaveBeenCalledWith(300);
      const submitting = host({ suggestions: listing(['Yerevan, Armenia']) });
      await runStep(submitting.stepHost, step({ action: 'type', element: 13, text: 'Naples', submit: true }));
      expect(submitting.page.suggestions).not.toHaveBeenCalled();
    });
  });

  it('refuses to type into an element that is not a text field, or that takes no focus, before clicking it', async () => {
    const notText = host({ markFields: vi.fn(async () => ({ ok: false as const, reason: 'not_text' as const })) });
    await expect(runStep(notText.stepHost, step({ action: 'type', element: 7, text: ' ' }))).rejects.toMatchObject({ code: 'bad_request', message: 'element 7 is not a text field' });
    const hidden = host({ markFields: vi.fn(async () => ({ ok: false as const, reason: 'unfocusable' as const })) });
    await expect(runStep(hidden.stepHost, step({ action: 'type', element: 7, text: 'x' }))).rejects.toMatchObject({ code: 'stale_element' });
    expect([...notText.dbg.sent, ...hidden.dbg.sent].filter(([m]) => m !== 'Emulation.setFocusEmulationEnabled')).toEqual([]);
  });

  it('types a tab as text, never as the Tab key, so typing keeps the focus in its field', async () => {
    const { dbg, stepHost } = host();
    await runStep(stepHost, step({ action: 'type', element: 2, text: 'shoes\t ', clear: false }));
    expect(events(dbg.sent, 'Input.dispatchKeyEvent').some((e) => e.key === 'Tab')).toBe(false);
    expect(events(dbg.sent, 'Input.insertText')).toEqual([{ text: '\t' }]);
    expect(typedText(dbg.sent)).toBe('shoes ');
  });

  it('stops typing when a typed line break moves the focus into a secret field', async () => {
    const { dbg, stepHost } = host();
    stepHost.page.typingFocus = focusMovesToSecretWhen(() => typedText(dbg.sent).includes('\r'));
    await expect(runStep(stepHost, step({ action: 'type', element: 2, text: 'ada\nhunter2' }))).rejects.toMatchObject({ code: 'password_field', status: 403 });
    expect(typedText(dbg.sent)).toBe('ada\r');
  });

  it('stops typing when a typed line break moves the focus out of the field, as a search that opens a new page does', async () => {
    const { dbg, stepHost } = host();
    stepHost.page.typingFocus = focusLeavesWhen(() => typedText(dbg.sent).includes('\r'));
    await expect(runStep(stepHost, step({ action: 'type', element: 2, text: 'shoes\n buy' }))).rejects.toMatchObject({
      code: 'stale_element',
      status: 409,
      message: 'the focus left element 2, so the rest was not typed; read the page again',
    });
    expect(typedText(dbg.sent)).toBe('shoes\r');
  });

  it.each([
    ['a secret field', focusMovesToSecretWhen, 'password_field'],
    ['another element', focusLeavesWhen, 'stale_element'],
  ] as const)('checks the focus again before the submit Enter: the page moved it to %s', async (_where, moves, code) => {
    const { dbg, stepHost } = host();
    // The page moves the focus once the text is in.
    stepHost.page.typingFocus = moves(() => typedText(dbg.sent) === 'ada');
    await expect(runStep(stepHost, step({ action: 'type', element: 2, text: 'ada', clear: false, submit: true }))).rejects.toMatchObject({ code });
    expect(events(dbg.sent, 'Input.dispatchKeyEvent').some((e) => e.key === 'Enter')).toBe(false);
  });

  it('types a long text inside the step budget: the start key by key, the rest inserted', async () => {
    let elapsed = 0;
    // The longest pauses every time.
    const slowest: Pacing = { sleep: async (ms) => { elapsed += ms; }, random: () => 1 };
    const text = 'abcdefghij'.repeat(200);
    const { dbg, page, stepHost } = host({ typingTarget: vi.fn(async (id: number) => ({ ok: true as const, id, selected: false })) }, slowest);
    await runStep(stepHost, step({ action: 'type', element: 2, text }));
    /* The pauses take at most two thirds of a step's time, which leaves the
       rest for the page to answer the focus check before each key. */
    expect(elapsed).toBeLessThan((STEP_TIMEOUT_MS * 2) / 3);
    const inserted = events(dbg.sent, 'Input.insertText').map((e) => e.text);
    expect(typedText(dbg.sent)).toBe(text.slice(0, KEYED_CHARS));
    expect(inserted.every((chunk) => String(chunk).length <= 40)).toBe(true);
    expect(typedText(dbg.sent) + inserted.join('')).toBe(text);
    // The focus is checked before the clear, every key and every chunk.
    expect(page.typingFocus).toHaveBeenCalledTimes(1 + KEYED_CHARS + inserted.length);
  });

  it.each([
    ['into a secret field', focusMovesToSecretWhen, 'password_field'],
    ['out of the field', focusLeavesWhen, 'stale_element'],
  ] as const)('stops inserting a long text when the focus moves %s', async (_where, moves, code) => {
    const { dbg, stepHost } = host();
    stepHost.page.typingFocus = moves(() => typedText(dbg.sent).length === KEYED_CHARS);
    await expect(runStep(stepHost, step({ action: 'type', element: 2, text: 'x'.repeat(KEYED_CHARS + 100) }))).rejects.toMatchObject({ code });
    expect(events(dbg.sent, 'Input.insertText')).toEqual([]);
  });

  it.each(['Enter', 'Tab', 'Shift+Tab', 'Escape', 'ArrowDown'])('presses %s while a secret field has focus, since it edits no text', async (key) => {
    const { dbg, stepHost } = host({ focusedSecret: vi.fn(async () => true) });
    await runStep(stepHost, step({ action: 'press', key }));
    expect(events(dbg.sent, 'Input.dispatchKeyEvent').length).toBeGreaterThan(0);
  });

  it.each(['a', 'Backspace', 'Delete', ' ', 'Control+x', 'Meta+a'])('refuses %s while a secret field has focus, since it edits text', async (key) => {
    const { dbg, stepHost } = host({ focusedSecret: vi.fn(async () => true) });
    await expect(runStep(stepHost, step({ action: 'press', key }))).rejects.toMatchObject({ code: 'password_field', status: 403 });
    expect(events(dbg.sent, 'Input.dispatchKeyEvent')).toEqual([]);
  });

  it("focuses a press's element instead of clicking it, and leaves a secret one alone only for editing keys", async () => {
    const { dbg, page, stepHost } = host();
    await runStep(stepHost, step({ action: 'press', key: 'Enter', element: 4 }));
    expect(page.focus).toHaveBeenLastCalledWith(4, false);
    await runStep(stepHost, step({ action: 'press', key: 'Backspace', element: 4 }));
    expect(page.focus).toHaveBeenLastCalledWith(4, true);
    expect(page.locate).not.toHaveBeenCalled();
    expect(events(dbg.sent, 'Input.dispatchMouseEvent')).toEqual([]);
    const secret = host({ focus: vi.fn(async () => ({ ok: false as const, reason: 'secret' as const })) });
    await expect(runStep(secret.stepHost, step({ action: 'press', key: 'a', element: 4 }))).rejects.toMatchObject({ code: 'password_field', message: expect.stringContaining('element 4') });
    expect(events(secret.dbg.sent, 'Input.dispatchKeyEvent')).toEqual([]);
  });

  it.each(['Meta+v', 'Control+v', 'Control+Shift+V', 'Meta+Shift+v', 'Shift+Insert'])("refuses %s: the agent never pastes the person's clipboard", async (key) => {
    const { dbg, stepHost } = host();
    await expect(runStep(stepHost, step({ action: 'press', key, element: 2 }))).rejects.toMatchObject({ code: 'bad_request' });
    expect(dbg.attaches).toBe(0);
  });

  it('sends no native key code, so a key the page leaves alone never reaches the app menu', async () => {
    const { dbg, stepHost } = host();
    await runStep(stepHost, step({ action: 'press', key: 'Control+w' }));
    await runStep(stepHost, step({ action: 'type', element: 2, text: 'Hi' }));
    const keys = events(dbg.sent, 'Input.dispatchKeyEvent');
    expect(keys.length).toBeGreaterThan(4);
    expect(keys.every((e) => !('nativeVirtualKeyCode' in e))).toBe(true);
  });

  it('presses a combination with its modifiers held', async () => {
    const { dbg, stepHost } = host();
    await runStep(stepHost, step({ action: 'press', key: 'Shift+Tab' }));
    const keys = events(dbg.sent, 'Input.dispatchKeyEvent').map((e) => `${e.type}:${e.key}:${e.modifiers}`);
    expect(keys).toEqual(['rawKeyDown:Shift:8', 'rawKeyDown:Tab:8', 'keyUp:Tab:8', 'keyUp:Shift:0']);
  });

  it('reports a missing element as stale and refuses an unknown key', async () => {
    const { stepHost } = host({ locate: vi.fn(async () => ({ found: false as const })) });
    await expect(runStep(stepHost, step({ action: 'click', element: 99 }))).rejects.toMatchObject({ code: 'stale_element', message: 'element 99 is no longer on the page' });
    await expect(runStep(host().stepHost, step({ action: 'press', key: 'Hyper+q' }))).rejects.toMatchObject({ code: 'bad_request' });
    await expect(runStep(host().stepHost, step({ action: 'press', key: 'Return' }))).rejects.toMatchObject({ code: 'bad_request', message: expect.stringContaining('KeyboardEvent.key') });
  });

  it('scrolls an element into view with wheel ticks before clicking it', async () => {
    const locate = vi.fn()
      .mockResolvedValueOnce(located({ box: { x: 100, y: 2000, width: 100, height: 30 }, inViewport: false }))
      .mockResolvedValue(located());
    const { dbg, stepHost } = host({ locate });
    await runStep(stepHost, step({ action: 'click', element: 4 }));
    const wheel = events(dbg.sent, 'Input.dispatchMouseEvent').filter((e) => e.type === 'mouseWheel');
    expect(wheel.length).toBeGreaterThan(1);
    expect(wheel.reduce((sum, e) => sum + Number(e.deltaY), 0)).toBeCloseTo(2015 - 450);
    expect(locate).not.toHaveBeenCalledWith(4, true);
  });

  describe('an element a block cuts off', () => {
    // A strip of months in view; the day sits past its edge.
    const day = (x: number) => located({ box: { x, y: 380, width: 40, height: 40 }, inViewport: false, cutByBlock: true });
    const shown = located({ box: { x: 500, y: 380, width: 40, height: 40 } });
    const wheels = (sent: Array<[string, Record<string, unknown>]>) => events(sent, 'Input.dispatchMouseEvent').filter((e) => e.type === 'mouseWheel');
    const pressed = (sent: Array<[string, Record<string, unknown>]>) => events(sent, 'Input.dispatchMouseEvent').find((e) => e.type === 'mousePressed');

    it('has the page scroll a day past the strip\'s edge in, with no wheel over the strip or the screen', async () => {
      let revealed = false;
      const locate = vi.fn(async (_id: number, reveal: boolean) => {
        revealed ||= reveal;
        return revealed ? shown : day(1800);
      });
      const { dbg, stepHost } = host({ locate });
      await runStep(stepHost, step({ action: 'click', element: 4 }));
      expect(wheels(dbg.sent)).toEqual([]);
      expect(locate).toHaveBeenNthCalledWith(2, 4, true);
      expect(pressed(dbg.sent)).toMatchObject({ x: 520, y: 400 });
    });

    it('waits for the page at most half a second after scrolling a block, a second after scrolling the page', async () => {
      const inBlock = host({ locate: vi.fn().mockResolvedValueOnce(day(900)).mockResolvedValue(shown) });
      await runStep(inBlock.stepHost, step({ action: 'click', element: 4 }));
      expect(inBlock.page.quiet).toHaveBeenCalledWith(500);
      const onPage = host({ locate: vi.fn().mockResolvedValueOnce(located({ box: { x: 100, y: 2000, width: 100, height: 30 }, inViewport: false })).mockResolvedValue(located()) });
      await runStep(onPage.stepHost, step({ action: 'click', element: 4 }));
      expect(onPage.page.quiet).toHaveBeenCalledWith(1_000);
      // A list below the fold: the page wheel brings it in, its item is still past the list's edge.
      const listBelow = host({ locate: vi.fn()
        .mockResolvedValueOnce(located({ box: { x: 100, y: 2000, width: 100, height: 30 }, inViewport: false }))
        .mockResolvedValueOnce(day(900))
        .mockResolvedValue(shown) });
      await runStep(listBelow.stepHost, step({ action: 'click', element: 4 }));
      expect(listBelow.page.quiet).toHaveBeenCalledWith(1_000);
      expect(listBelow.page.quiet).not.toHaveBeenCalledWith(500);
    });

    it('refuses a day still past the strip\'s edge as outside the view, not covered by what lies under the strip', async () => {
      const { dbg, stepHost } = host({ locate: vi.fn(async () => ({ ...day(40), covered: true })) });
      await expect(runStep(stepHost, step({ action: 'click', element: 4 }))).rejects.toMatchObject({
        code: 'stale_element', message: 'element 4 is outside the view',
      });
      expect(pressed(dbg.sent)).toBeUndefined();
    });

    it('aims again when the strip snaps to its own stop while the mouse goes to the day', async () => {
      // As Google's months: once the scroll ends, the strip jumps to a whole month and the day moves 144 px left.
      let revealed = false;
      let afterReveal = 0;
      const locate = vi.fn(async (_id: number, reveal: boolean) => {
        revealed ||= reveal;
        if (!revealed) return day(1800);
        afterReveal += 1;
        return located({ box: { x: afterReveal <= 3 ? 500 : 356, y: 380, width: 40, height: 40 } });
      });
      const { dbg, stepHost } = host({ locate });
      await runStep(stepHost, step({ action: 'click', element: 4 }));
      expect(pressed(dbg.sent)).toMatchObject({ x: 376, y: 400 });
    });
  });

  it('waits after a scroll until the element holds still and clicks where it stopped', async () => {
    const ys = [2000, 500, 420, 380, 380];
    const locate = vi.fn(async () => {
      const y = ys.length > 1 ? ys.shift()! : ys[0];
      return located({ box: { x: 100, y, width: 200, height: 40 }, inViewport: y < 900 });
    });
    const { dbg, stepHost } = host({ locate });
    await runStep(stepHost, step({ action: 'click', element: 4 }));
    expect(events(dbg.sent, 'Input.dispatchMouseEvent').find((e) => e.type === 'mousePressed')).toMatchObject({ x: 200, y: 400 });
  });

  it('clicks the last place after a second of an element that keeps moving after the scroll', async () => {
    let y = 2000;
    const locate = vi.fn(async () => {
      const box = { x: 100, y, width: 200, height: 40 };
      y = y === 2000 ? 100 : y + 10;
      return located({ box, inViewport: box.y < 900 });
    });
    const sleep = vi.fn<(ms: number) => Promise<void>>(async () => {});
    const { dbg, stepHost } = host({ locate }, { sleep, random: () => 0.5 });
    await runStep(stepHost, step({ action: 'click', element: 4 }));
    expect(sleep.mock.calls.filter(([ms]) => ms === 100)).toHaveLength(10);
    const last = (await locate.mock.results.at(-1)!.value as Extract<LocateResult, { found: true }>).box;
    expect(events(dbg.sent, 'Input.dispatchMouseEvent').find((e) => e.type === 'mousePressed')).toMatchObject({ x: 200, y: last.y + 20 });
  });

  it('reads an element in view once before clicking it, with no wait', async () => {
    const sleep = vi.fn<(ms: number) => Promise<void>>(async () => {});
    const { page, stepHost } = host({}, { sleep, random: () => 0.5 });
    await runStep(stepHost, step({ action: 'click', element: 4 }));
    expect(page.locate).toHaveBeenCalledTimes(1);
    expect(sleep.mock.calls.filter(([ms]) => ms === 100)).toHaveLength(0);
  });

  it('lets the page settle after scrolling to an element, then clicks it', async () => {
    const locate = vi.fn()
      .mockResolvedValueOnce(located({ box: { x: 100, y: 2000, width: 100, height: 30 }, inViewport: false }))
      .mockResolvedValue(located());
    const { dbg, page, stepHost } = host({ locate });
    await runStep(stepHost, step({ action: 'click', element: 4 }));
    expect(page.quiet).toHaveBeenCalledWith(1_000);
    expect(events(dbg.sent, 'Input.dispatchMouseEvent').some((e) => e.type === 'mousePressed')).toBe(true);
  });

  it('refuses to click an element a sticky header covers once scrolled to', async () => {
    const locate = vi.fn()
      .mockResolvedValueOnce(located({ box: { x: 100, y: 2000, width: 100, height: 30 }, inViewport: false }))
      .mockResolvedValue(located({ covered: true }));
    const { dbg, stepHost } = host({ locate });
    await expect(runStep(stepHost, step({ action: 'click', element: 4 }))).rejects.toMatchObject({
      code: 'stale_element', message: 'element 4 is covered by another element; close what covers it or scroll it clear, then read the page again',
    });
    expect(events(dbg.sent, 'Input.dispatchMouseEvent').some((e) => e.type === 'mousePressed')).toBe(false);
  });

  it('refuses to click an element already in view that something covers, as a panel over Kayak\'s filters', async () => {
    const { dbg, page, stepHost } = host({
      locate: vi.fn(async () => located({ covered: true })),
      atPoint: vi.fn(async () => ({ id: 140, role: 'button', name: 'Close' })),
    });
    await expect(runStep(stepHost, step({ action: 'click', element: 92 }))).rejects.toMatchObject({
      code: 'stale_element',
      message: 'element 92 is covered by button "Close", element 140; close what covers it or scroll it clear, then read the page again',
    });
    // It first tried the centre of the view, where a fixed bar no longer covers it.
    expect(page.locate).toHaveBeenCalledWith(92, true);
    expect(events(dbg.sent, 'Input.dispatchMouseEvent').some((e) => e.type === 'mousePressed')).toBe(false);
  });

  it('clicks an element in view that a fixed bar covers once it is scrolled to the centre', async () => {
    let revealed = false;
    const { dbg, stepHost } = host({
      locate: vi.fn(async (_id: number, reveal: boolean) => {
        revealed ||= reveal;
        return located({ covered: !revealed });
      }),
    });
    await runStep(stepHost, step({ action: 'click', element: 7 }));
    expect(events(dbg.sent, 'Input.dispatchMouseEvent').some((e) => e.type === 'mousePressed')).toBe(true);
  });

  it('neither waits nor checks covering for an element already in view', async () => {
    const { page, stepHost } = host({ locate: vi.fn(async () => located({ covered: true })) });
    await runStep(stepHost, step({ action: 'hover', element: 4 }));
    expect(page.quiet).not.toHaveBeenCalled();
  });

  describe('a slider', () => {
    type Slider = {
      now: number; min: number; max: number; step: number; page?: number; reversed?: boolean; stuck?: boolean; paired?: boolean;
      shows?: (now: number) => string; end?: 'min' | 'max'; partner?: number;
      // The numbers an arrow stops at, in order, when its moves are uneven; a page moves none then.
      stops?: number[];
    };
    /* A slider that moves with the keys the step sends, as Kayak's layover filter does. */
    const sliding = (start: Slider) => {
      const { dbg, page, stepHost } = host();
      const pressed = () => events(dbg.sent, 'Input.dispatchKeyEvent').filter((e) => e.type === 'rawKeyDown' || e.type === 'keyDown').map((e) => String(e.key));
      page.slider = vi.fn(async (): Promise<SliderReading> => {
        let now = start.now;
        let other = false;
        for (const key of start.stuck ? [] : pressed()) {
          // A range slider's Home or End takes its first or last handle, and the later keys with it.
          if (start.paired && (key === 'Home' || key === 'End')) other = true;
          if (other) continue;
          if (start.stops) {
            const at = start.stops.indexOf(now);
            const last = start.stops.length - 1;
            if (key === 'Home') now = start.stops[0];
            else if (key === 'End') now = start.stops[last];
            else if (key === 'ArrowRight' || key === 'ArrowUp') now = start.stops[Math.min(at + 1, last)];
            else if (key === 'ArrowLeft' || key === 'ArrowDown') now = start.stops[Math.max(at - 1, 0)];
            continue;
          }
          const step = start.reversed ? -start.step : start.step;
          const moves: Record<string, number> = {
            ArrowRight: step, ArrowUp: step, ArrowLeft: -step, ArrowDown: -step,
            PageUp: start.page ?? 0, PageDown: -(start.page ?? 0),
          };
          if (key === 'Home') now = start.min;
          else if (key === 'End') now = start.max;
          else now = Math.min(Math.max(now + (moves[key] ?? 0), start.min), start.max);
        }
        return {
          ok: true, now, min: start.min, max: start.max, text: start.shows ? start.shows(now) : `${now} min`,
          ...(start.paired ? { paired: true as const } : {}),
          ...(start.end ? { end: start.end, partner: start.partner } : {}),
        };
      });
      return { dbg, page, stepHost, pressed };
    };

    it('moves the handle it was given on a slider with a second handle, without Home or End', async () => {
      // Skyscanner's layover range: the maximum handle at 2100 of 0–2100, asked for 180.
      const { stepHost, page, pressed } = sliding({ now: 2100, min: 0, max: 2100, step: 30, page: 300, paired: true });
      await runStep(stepHost, step({ action: 'select', element: 205, value: '180' }));
      expect(pressed()).not.toContain('Home');
      expect(await page.slider(205)).toMatchObject({ now: 180 });
      const high = sliding({ now: 0, min: 0, max: 100, step: 1, page: 10, paired: true });
      await runStep(high.stepHost, step({ action: 'select', element: 204, value: '95' }));
      expect(high.pressed()).not.toContain('End');
      expect(await high.page.slider(204)).toMatchObject({ now: 95 });
    });

    it('moves to a number on its scale: to the nearer edge, by pages while far, then by arrows', async () => {
      const { page, stepHost, pressed } = sliding({ now: 1420, min: 0, max: 1420, step: 10, page: 140 });
      await runStep(stepHost, step({ action: 'select', element: 1139, value: '180' }));
      expect(pressed()).toEqual(['Home', 'PageUp', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight']);
      expect(page.focus).toHaveBeenCalledWith(1139, false);
      expect(page.select).not.toHaveBeenCalled();
    });

    it('swaps arrows that run the other way, and goes on without pages the slider ignores', async () => {
      const { stepHost, pressed, page } = sliding({ now: 50, min: 0, max: 100, step: 1, reversed: true });
      await runStep(stepHost, step({ action: 'select', element: 3, value: '70' }));
      // The page key does nothing, the first arrow goes the wrong way (to 49), then 21 swapped arrows reach 70.
      expect(pressed().slice(0, 2)).toEqual(['PageUp', 'ArrowRight']);
      expect(pressed().filter((key) => key === 'ArrowLeft')).toHaveLength(21);
      expect(await page.slider(3)).toMatchObject({ now: 70 });
    });

    it('stops where the value stops changing, and between two steps keeps the nearer one', async () => {
      const stuck = sliding({ now: 50, min: 0, max: 100, step: 1, stuck: true });
      await runStep(stuck.stepHost, step({ action: 'select', element: 3, value: '55' }));
      expect(stuck.pressed()).toEqual(['ArrowRight']);
      const coarse = sliding({ now: 0, min: 0, max: 100, step: 4 });
      await runStep(coarse.stepHost, step({ action: 'select', element: 3, value: '9' }));
      expect(await coarse.page.slider(3)).toMatchObject({ now: 8 });
    });

    it('stops moving at two thirds of the step\'s time limit, where it got to', async () => {
      const { stepHost, page, pressed } = sliding({ now: 1420, min: 0, max: 1440, step: 1 });
      // Each look at the clock is 10 s later: the budget lasts two turns of the loop.
      let clock = 0;
      const now = vi.spyOn(Date, 'now').mockImplementation(() => (clock += 10_000));
      try {
        await runStep(stepHost, step({ action: 'select', element: 3, value: '700' }));
      } finally {
        now.mockRestore();
      }
      expect(pressed().length).toBeLessThan(60);
      expect(await page.slider(3)).not.toMatchObject({ now: 700 });
    });

    describe('set by a time it shows', () => {
      const clock12 = (minutes: number) => {
        const m = ((minutes % 1440) + 1440) % 1440;
        const hour = Math.floor(m / 60);
        return `${hour % 12 || 12}:${String(m % 60).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`;
      };
      const clock24 = (minutes: number) => {
        const m = minutes % 1440;
        return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
      };
      // A take-off scale of 0–30 whose numbers map to times unevenly: 10 and 11 are 8:40, 12 is 10:06, no 9:00.
      const takeOff = (n: number) => (n <= 10 ? n * 52 : n === 11 ? 520 : 606 + (n - 12) * 46);
      const kayak = (now = 0) => sliding({ now, min: 0, max: 30, step: 1, page: 3, shows: (n) => `Fri ${clock12(takeOff(n))}` });
      const select = async (stepHost: StepHost, value: string) => runStep(stepHost, step({ action: 'select', element: 599, value }));

      it.each([
        ['the latest time not after one the scale lacks', '9:00', 11, 'Fri 8:40 AM'],
        ['a number that shows the exact time', '8:40', 11, 'Fri 8:40 AM'],
        ['a time written as the handle shows it, day first', 'Fri 9:00 AM', 11, 'Fri 8:40 AM'],
        ['the far end for a time past it', '23:59', 30, 'Fri 11:54 PM'],
        ['its start for a time at or before it', '0:00', 0, 'Fri 12:00 AM'],
      ])('takes the handle to %s', async (_what, value, number, text) => {
        const { stepHost, page } = kayak(5);
        await select(stepHost, value);
        expect(await page.slider(599)).toMatchObject({ now: number, text });
        // One focus per move of the handle.
        expect(vi.mocked(page.focus).mock.calls.length).toBeLessThanOrEqual(6);
      });

      it('takes a time with AM or PM, 12 AM as midnight and 12 PM as noon', async () => {
        const half = (n: number) => clock12(n * 30);
        const noon = sliding({ now: 10, min: 0, max: 47, step: 1, page: 5, shows: half });
        await select(noon.stepHost, '12:30 PM');
        expect(await noon.page.slider(599)).toMatchObject({ now: 25, text: '12:30 PM' });
        const midnight = sliding({ now: 10, min: 0, max: 47, step: 1, page: 5, shows: half });
        await select(midnight.stepHost, '12:00 AM');
        expect(await midnight.page.slider(599)).toMatchObject({ now: 0, text: '12:00 AM' });
      });

      it('reads a scale that runs past midnight as rising', async () => {
        // 18:00 at 0, every half hour on to 05:30 at 23.
        const { stepHost, page } = sliding({ now: 0, min: 0, max: 23, step: 1, page: 3, shows: (n) => clock24(18 * 60 + n * 30) });
        await select(stepHost, '0:30');
        expect(await page.slider(599)).toMatchObject({ now: 13, text: '00:30' });
      });

      it.each([
        ['its start for a time before it on a scale within one day', 0, 35, 360, '5:00', 0, '06:00'],
        ['its start for a time long before it on a scale within one day', 0, 35, 360, '0:10', 0, '06:00'],
        ['its start for a time just before it on a scale past midnight', 0, 23, 1080, '17:00', 0, '18:00'],
        ['its far end for a time just past it on a scale past midnight', 0, 23, 1080, '7:00', 23, '05:30'],
      ])('takes the handle to %s', async (_what, min, max, from, value, number, text) => {
        // Every half hour from `from`.
        const { stepHost, page } = sliding({ now: 10, min, max, step: 1, page: 3, shows: (n) => clock24(from + n * 30) });
        await select(stepHost, value);
        expect(await page.slider(599)).toMatchObject({ now: number, text });
      });

      it('returns no stop for a range\'s minimum handle its other handle stopped short of the time asked', async () => {
        // The maximum handle at 8, 6:56 AM.
        const { stepHost, page } = sliding({
          now: 0, min: 0, max: 30, step: 1, page: 3, paired: true, end: 'min', partner: 8,
          shows: (n) => `${clock12(takeOff(n))} – ${clock12(takeOff(8))}`,
        });
        await expect(select(stepHost, '9:00')).resolves.toBeUndefined();
        expect(await page.slider(599)).toMatchObject({ now: 8 });
      });

      it('takes a range\'s minimum handle to the latest time not after the one asked, below its other handle', async () => {
        const { stepHost, page } = sliding({
          now: 20, min: 0, max: 30, step: 1, page: 3, paired: true, end: 'min', partner: 20,
          shows: (n) => `${clock12(takeOff(n))} – ${clock12(takeOff(20))}`,
        });
        await select(stepHost, '9:00');
        expect(await page.slider(599)).toMatchObject({ text: '8:40 AM – 4:14 PM' });
      });

      it('takes a range\'s maximum handle to the earliest time not before the one asked, by the second time in its text', async () => {
        // Every 50 minutes from 6:00; the text shows the range, minimum handle at 2.
        const at = (n: number) => 360 + n * 50;
        const { stepHost, page, pressed } = sliding({
          now: 20, min: 0, max: 20, step: 1, page: 4, paired: true, end: 'max', partner: 2,
          shows: (n) => `${clock12(at(2))} – ${clock12(at(n))}`,
        });
        await expect(select(stepHost, '18:00')).resolves.toEqual({ value: 14, text: '7:40 AM – 5:40 PM' });
        expect(await page.slider(599)).toMatchObject({ now: 15, text: '7:40 AM – 6:30 PM' });
        expect(pressed()).not.toContain('Home');
      });

      it('takes a range\'s maximum handle from its far end to the time asked on an uneven scale, in the move budget', async () => {
        // The far end's time is in the first reading: a move back there would leave the search one move short.
        const times = [330, 340, 377, 465, 683, 1109, 1134, 1139, 1207, 1223, 1244, 1275];
        const { stepHost, page } = sliding({
          now: 11, min: 0, max: 11, step: 1, page: 3, paired: true, end: 'max', partner: 0,
          shows: (n) => `${clock12(times[0])} – ${clock12(times[n])}`,
        });
        await select(stepHost, '7:49');
        expect(await page.slider(599)).toMatchObject({ now: 4, text: '5:30 AM – 11:23 AM' });
        expect(vi.mocked(page.focus).mock.calls.length).toBeLessThanOrEqual(6);
      });

      it('waits for a slider greyed while the results reload after its first move, then goes on', async () => {
        const { stepHost, page } = kayak(5);
        const read = page.slider;
        let greyed = 0;
        page.slider = vi.fn(async (id: number) => {
          const reading = await read(id);
          // Greyed for the two reads after the handle first reaches its start: the key's and the move's.
          if (reading.ok && reading.now === 0 && greyed < 2) {
            greyed += 1;
            return { ok: false, reason: 'disabled' } as const;
          }
          return reading;
        });
        await select(stepHost, '9:00');
        expect(page.quiet).toHaveBeenCalledWith(2_000);
        expect(await page.slider(599)).toMatchObject({ text: 'Fri 8:40 AM' });
      });

      it('guesses only numbers an arrow can reach when one arrow moves the handle two and a page moves it none', async () => {
        // Kayak's take-off: 0 is 1:30 AM, 2 is 3:19 AM, 10 is 8:57 AM, 12 is 10:21 AM, 20 is 3:58 PM, 30 is 11:00 PM.
        const live = (n: number) => (n <= 2 ? 90 + n * 55 : n <= 20 ? 199 + Math.round((n - 2) * 42.2) : 958 + Math.round((n - 20) * 42.2));
        const { stepHost, page } = sliding({ now: 2, min: 0, max: 30, step: 2, page: 0, shows: (n) => `Fri ${clock12(live(n))}` });
        await select(stepHost, '9:00');
        expect(await page.slider(599)).toMatchObject({ now: 10, text: 'Fri 8:57 AM' });
      });

      it('returns the stop across the time asked from the handle\'s, and none for a time it shows or past its far end', async () => {
        // Kayak's take-off as in the test above: 10 is 8:57 AM and 12 is 10:21 AM.
        const live = (n: number) => (n <= 2 ? 90 + n * 55 : n <= 20 ? 199 + Math.round((n - 2) * 42.2) : 958 + Math.round((n - 20) * 42.2));
        const kayakLive = () => sliding({ now: 2, min: 0, max: 30, step: 2, page: 0, shows: (n) => `Fri ${clock12(live(n))}` });
        await expect(select(kayakLive().stepHost, '9:00')).resolves.toEqual({ value: 12, text: 'Fri 10:21 AM' });
        await expect(select(kayakLive().stepHost, '8:57 AM')).resolves.toBeUndefined();
        await expect(select(kayak(5).stepHost, '23:59')).resolves.toBeUndefined();
      });

      it('takes the arrow move inside the span searched, where arrows move further on another part of the scale', async () => {
        // An hour per number: 1 per arrow up to 10, then 10 per arrow.
        const stops = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 20, 30];
        const { stepHost, page } = sliding({ now: 0, min: 0, max: 30, step: 1, stops, shows: (n) => clock24(n * 60) });
        await select(stepHost, '5:00');
        expect(await page.slider(599)).toMatchObject({ now: 5, text: '05:00' });
      });

      it('takes turns between a guess in proportion and halving the span, so a bent scale still ends beside the time', async () => {
        // 1:00 at 0 to 21:00 at 20, bent: 3n² minutes after 1:00, so 9 is 5:03 and 10 is 6:00.
        const { stepHost, page } = sliding({ now: 0, min: 0, max: 20, step: 1, page: 0, shows: (n) => clock24(60 + 3 * n * n) });
        await select(stepHost, '5:30');
        expect(await page.slider(599)).toMatchObject({ now: 9, text: '05:03' });
      });

      it.each([['another day', 'Sat 9:00 AM'], ['a word that is no day', 'after 9:00']])(
        'refuses a time with %s before it, without a key',
        async (_what, value) => {
          const { stepHost, page } = kayak(5);
          await expect(select(stepHost, value)).rejects.toMatchObject({ code: 'bad_request' });
          expect(vi.mocked(page.focus)).not.toHaveBeenCalled();
        },
      );

      it('refuses a time on a slider whose text shows none, without a key', async () => {
        const { stepHost, pressed } = sliding({ now: 0, min: 0, max: 1440, step: 10 });
        await expect(select(stepHost, '9:00')).rejects.toMatchObject({
          code: 'bad_request',
          message: 'element 599: this slider doesn\'t show a time; give a number on its scale, 0 to 1440; it is at 0 ("0 min")',
        });
        expect(pressed()).toEqual([]);
      });

      it('ends a range\'s maximum handle on a time not before the one asked when the budget runs out', async () => {
        const { stepHost, page } = sliding({
          now: 0, min: 0, max: 30, step: 1, page: 3, paired: true, end: 'max', partner: 0,
          shows: (n) => `12:00 AM – ${clock12(takeOff(n))}`,
        });
        // Each look at the clock is 2 s later.
        let clock = 0;
        const now = vi.spyOn(Date, 'now').mockImplementation(() => (clock += 2_000));
        let across: unknown;
        try {
          across = await select(stepHost, '9:00');
        } finally {
          now.mockRestore();
        }
        const reading = await page.slider(599);
        expect(reading.ok && takeOff(reading.now)).toBeGreaterThanOrEqual(540);
        // The search ended before it narrowed to the two stops around 9:00.
        expect(across).toBeUndefined();
      });
    });

    it('returns the stop across a number between two of its stops, from the arrow that went over it', async () => {
      const { stepHost, page } = sliding({ now: 0, min: 0, max: 300, step: 20, page: 0 });
      const across = await runStep(stepHost, step({ action: 'select', element: 3, value: '170' }));
      const end = await page.slider(3);
      expect(end.ok && [end.now, across]).toEqual([160, { value: 180 }]);
      // Past 165 at 180, the arrow goes back to 160, the nearer stop.
      const back = sliding({ now: 0, min: 0, max: 300, step: 20, page: 0 });
      await expect(runStep(back.stepHost, step({ action: 'select', element: 3, value: '165' }))).resolves.toEqual({ value: 180 });
      expect(await back.page.slider(3)).toMatchObject({ now: 160 });
      const exact = sliding({ now: 0, min: 0, max: 300, step: 20, page: 0 });
      await expect(runStep(exact.stepHost, step({ action: 'select', element: 3, value: '160' }))).resolves.toBeUndefined();
    });

    it('presses arrows in batches between reads once one arrow showed the step', async () => {
      const { stepHost, page, pressed } = sliding({ now: 0, min: 0, max: 1440, step: 1 });
      await runStep(stepHost, step({ action: 'select', element: 3, value: '120' }));
      expect(await page.slider(3)).toMatchObject({ now: 120 });
      expect(pressed()).toHaveLength(120);
      expect(vi.mocked(page.slider).mock.calls.length).toBeLessThan(20);
    });

    it('passes the target by fewer arrows with half batches when a later arrow moves further', async () => {
      const { stepHost, page } = sliding({ now: 90, min: 0, max: 1000, step: 1 });
      // 1 per arrow below 100, 10 above; the slider greys out at its second read, after the first batch.
      const slider = page.slider;
      const moves = { at: 90, reads: 0 };
      page.slider = vi.fn(async (id: number): Promise<SliderReading> => {
        const read = await slider(id);
        if (!read.ok) return read;
        const arrows = read.now - 90;
        moves.at = 90 + Math.min(arrows, 10) + Math.max(arrows - 10, 0) * 10;
        moves.reads += 1;
        return moves.reads >= 3 ? { ok: false, reason: 'disabled' } : { ...read, now: moves.at };
      });
      await runStep(stepHost, step({ action: 'select', element: 3, value: '120' }));
      // One arrow (91), then 14 of the 29 left: 150, where a batch of 28 would have left 290.
      expect(moves.at).toBe(150);
    });

    it('walks back to the target after a batch that passed it', async () => {
      const { stepHost, page, pressed } = sliding({ now: 90, min: 0, max: 1000, step: 1 });
      const slider = page.slider;
      page.slider = vi.fn(async (id: number): Promise<SliderReading> => {
        const read = await slider(id);
        if (!read.ok) return read;
        const arrows = read.now - 90;
        return { ...read, now: 90 + Math.min(arrows, 10) + Math.max(arrows - 10, 0) * 10 };
      });
      await runStep(stepHost, step({ action: 'select', element: 3, value: '120' }));
      expect(await page.slider(3)).toMatchObject({ now: 120 });
      // 1 arrow, a batch of 14 to 150, then arrows back to 120.
      expect(pressed()).toHaveLength(18);
    });

    it('refuses a number off the scale, which is likely in other units', async () => {
      const { stepHost, pressed } = sliding({ now: 0, min: 0, max: 30, step: 1 });
      await expect(runStep(stepHost, step({ action: 'select', element: 491, value: '540' }))).rejects.toMatchObject({
        code: 'bad_request',
        message: 'element 491 is a slider: 540 is outside its scale, 0 to 30; it is at 0 ("0 min")',
      });
      expect(pressed()).toEqual([]);
    });

    /* A slider moved by both keys and the mouse, in the order the step sent
       them: an arrow moves `arrow`, a drag puts it where `at` says for the
       point released (NaN: the drag moves nothing), and `snap` rounds it as
       the site does afterwards. */
    const dragged = (
      start: number, min: number, max: number, arrow: number, at: (x: number) => number, snap = (v: number) => v, partner?: number,
      reversed = false,
    ) => {
      const { dbg, page, stepHost } = host();
      const value = () => {
        let now = start;
        for (const [method, e] of dbg.sent) {
          const down = method === 'Input.dispatchKeyEvent' && (e.type === 'rawKeyDown' || e.type === 'keyDown');
          if (down && e.key === 'ArrowRight') now = Math.min(now + arrow, max);
          if (down && e.key === 'ArrowLeft') now = Math.max(now - arrow, min);
          const put = method === 'Input.dispatchMouseEvent' && e.type === 'mouseReleased' ? at(Number(e.x)) : NaN;
          if (!Number.isNaN(put)) now = Math.min(Math.max(put, min), max);
        }
        return snap(now);
      };
      const track = { x: 100, y: 500, width: 400, height: 8 };
      const share = () => (reversed ? 1 - (value() - min) / (max - min) : (value() - min) / (max - min));
      const handle = () => ({ x: track.x + share() * track.width - 6, y: 496, width: 12, height: 16 });
      page.slider = vi.fn(async (): Promise<SliderReading> => ({
        ok: true, now: value(), min, max, text: String(value()), paired: true, ...(partner === undefined ? {} : { partner }),
      }));
      page.sliderTrack = vi.fn(async (): Promise<SliderTrack> => ({ ok: true, handle: handle(), track }));
      page.locate = vi.fn(async () => located({ box: handle() }));
      const drags = () => events(dbg.sent, 'Input.dispatchMouseEvent').filter((e) => e.type === 'mouseReleased').length;
      const keys = () => events(dbg.sent, 'Input.dispatchKeyEvent').filter((e) => e.type === 'rawKeyDown' || e.type === 'keyDown').length;
      return { stepHost, page, drags, keys, dbg };
    };

    it('drags the handle where an arrow moves 1 ms on a scale of hours, as Kayak\'s take-off filter does', async () => {
      // 20 h in ms from 1:30, half-hour stops; asked for 10:00, 8.5 h in. An arrow moves 1 ms.
      const min = 1804815000000;
      const span = 72_000_000;
      const half = 1_800_000;
      const { stepHost, page, drags, keys } = dragged(min, min, min + span, 1, (x) => min + ((x - 100) / 400) * span, (v) => min + Math.round((v - min) / half) * half);
      await runStep(stepHost, step({ action: 'select', element: 186, value: String(min + 17 * half) }));
      expect(await page.slider(186)).toMatchObject({ now: min + 17 * half });
      expect(drags()).toBeLessThanOrEqual(3);
      expect(keys()).toBeLessThan(10);
    });

    it('drags toward the target on an uneven scale and ends at the nearest value read', async () => {
      // Kayak's layover: whole minutes on a scale that grows faster to the right.
      const at = (x: number) => 1420 * ((x - 100) / 400) ** 2;
      const { stepHost, page, drags } = dragged(1420, 0, 1420, 1, at, Math.round);
      await runStep(stepHost, step({ action: 'select', element: 241, value: '180' }));
      // The drag lands near 180; the arrows, which move a minute each here, finish it.
      expect(await page.slider(241)).toMatchObject({ now: 180 });
      expect(drags()).toBeLessThanOrEqual(7);
    });

    it('scrolls a handle back into view before a drag presses it', async () => {
      const { stepHost, page, drags, dbg } = dragged(1420, 0, 1420, 1, (x) => 1420 * ((x - 100) / 400));
      // As on Kayak: PageDown scrolls the page instead, taking the handle out of view until a wheel brings it back.
      const inView = page.locate;
      const sent = (test: (e: Record<string, unknown>) => boolean) => dbg.sent.some(([, e]) => test(e));
      page.locate = vi.fn(async (id: number, reveal: boolean) => (
        sent((e) => e.key === 'PageDown') && !sent((e) => e.type === 'mouseWheel') ? located({ inViewport: false }) : inView(id, reveal)
      ));
      await runStep(stepHost, step({ action: 'select', element: 241, value: '710' }));
      expect(events(dbg.sent, 'Input.dispatchMouseEvent').some((e) => e.type === 'mouseWheel')).toBe(true);
      expect(drags()).toBeGreaterThan(0);
      expect(await page.slider(241)).toMatchObject({ now: 710 });
    });

    it('drags on a scale that runs right to left', async () => {
      const at = (x: number) => 1420 * (1 - (x - 100) / 400);
      const { stepHost, page } = dragged(0, 0, 1420, 1, at, (v) => Math.round(v / 5) * 5, undefined, true);
      await runStep(stepHost, step({ action: 'select', element: 241, value: '1000' }));
      expect(await page.slider(241)).toMatchObject({ now: 1000 });
    });

    it('refuses when a drag moved the other handle of the range', async () => {
      const { stepHost, page, drags } = dragged(1420, 0, 1420, 1, (x) => 1420 * ((x - 100) / 400), (v) => v, 0);
      const read = page.slider;
      page.slider = vi.fn(async (id: number) => {
        const reading = await read(id);
        return reading.ok && drags() > 0 ? { ...reading, partner: 300 } : reading;
      });
      await expect(runStep(stepHost, step({ action: 'select', element: 241, value: '180' }))).rejects.toMatchObject({
        code: 'stale_element',
        message: 'dragging element 241 moved the other handle of its range to 300; read the page and set each handle again',
      });
    });

    it('drags nothing when the handle is covered or the target is past the other handle', async () => {
      const covered = dragged(1420, 0, 1420, 1, (x) => 1420 * ((x - 100) / 400));
      covered.page.locate = vi.fn(async () => located({ covered: true }));
      await runStep(covered.stepHost, step({ action: 'select', element: 241, value: '180' }));
      expect(covered.drags()).toBe(0);
      // The minimum handle at 0 with the maximum at 300: 600 is past it.
      const crossing = dragged(0, 0, 1420, 1, (x) => 1420 * ((x - 100) / 400), (v) => v, 300);
      await runStep(crossing.stepHost, step({ action: 'select', element: 240, value: '600' }));
      expect(crossing.drags()).toBe(0);
    });

    it('goes on with keys when the first drag moves nothing', async () => {
      const { stepHost, page, drags, keys } = dragged(1420, 0, 1420, 1, () => NaN);
      await runStep(stepHost, step({ action: 'select', element: 241, value: '1100' }));
      expect(drags()).toBe(1);
      // The keys still bring it as far as the presses allow.
      expect(keys()).toBeGreaterThan(200);
      expect(((await page.slider(241)) as Extract<SliderReading, { ok: true }>).now).toBeLessThan(1200);
    });

    it('ends the move at the next read once a slider greys out while results reload', async () => {
      const { stepHost, pressed } = sliding({ now: 0, min: 0, max: 100, step: 1 });
      const slider = stepHost.page.slider;
      stepHost.page.slider = vi.fn(async (id: number) => (pressed().length >= 3 ? { ok: false as const, reason: 'disabled' as const } : slider(id)));
      await runStep(stepHost, step({ action: 'select', element: 3, value: '9' }));
      // One arrow, then a batch of half the 8 left; the read after it finds the slider greyed out.
      expect(pressed()).toHaveLength(5);
    });

    it('names a slider that says nothing of its scale, instead of calling it a list box', async () => {
      const { stepHost } = host({ slider: vi.fn(async (): Promise<SliderReading> => ({ ok: false, reason: 'no_scale' })) });
      await expect(runStep(stepHost, step({ action: 'select', element: 3, value: '9' }))).rejects.toMatchObject({
        code: 'bad_request',
        message: 'element 3 is a slider that says nothing of its scale; drag its handle instead',
      });
    });

    it('refuses a value that is not one number, and names the scale', async () => {
      const { stepHost, pressed } = sliding({ now: 1420, min: 0, max: 1420, step: 10 });
      await expect(runStep(stepHost, step({ action: 'select', element: 1139, value: '3h' }))).rejects.toMatchObject({
        code: 'bad_request',
        message: 'element 1139 is a slider: give one number on its scale, 0 to 1420; it is at 1420 ("1420 min")',
      });
      expect(pressed()).toEqual([]);
    });
  });

  it('scrolls a field below the screen into view before typing into it or selecting in it', async () => {
    const below = () => vi.fn()
      .mockResolvedValueOnce(located({ box: { x: 100, y: 2000, width: 100, height: 30 }, inViewport: false }))
      .mockResolvedValue(located());
    const typing = host({ locate: below() });
    await runStep(typing.stepHost, step({ action: 'type', element: 4, text: 'Naples' }));
    expect(typing.page.locate).toHaveBeenCalledWith(4, true);
    expect(typing.page.quiet).toHaveBeenCalledWith(1_000);
    const selecting = host({ locate: below() });
    await runStep(selecting.stepHost, step({ action: 'select', element: 9, value: 'Blue' }));
    expect(selecting.page.locate).toHaveBeenCalledWith(9, true);
    expect(selecting.page.select).toHaveBeenCalled();
  });

  it('types into and selects in a field that a sticky header covers once scrolled to, since neither lands a pointer event', async () => {
    const coveredBelow = () => vi.fn()
      .mockResolvedValueOnce(located({ box: { x: 100, y: 2000, width: 100, height: 30 }, inViewport: false }))
      .mockResolvedValue(located({ covered: true }));
    const typing = host({ locate: coveredBelow() });
    await runStep(typing.stepHost, step({ action: 'type', element: 4, text: 'Naples' }));
    expect(typing.page.focusField).toHaveBeenCalled();
    const selecting = host({ locate: coveredBelow() });
    await runStep(selecting.stepHost, step({ action: 'select', element: 9, value: 'Blue' }));
    expect(selecting.page.select).toHaveBeenCalled();
  });

  it('drags from an element to a point with the button held on the way', async () => {
    const { dbg, stepHost } = host();
    await runStep(stepHost, step({ action: 'drag', from: { element: 5 }, to: { x: 600, y: 300 }, coords: 'page' }));
    const mouse = events(dbg.sent, 'Input.dispatchMouseEvent');
    const pressAt = mouse.findIndex((e) => e.type === 'mousePressed');
    const releaseAt = mouse.findIndex((e) => e.type === 'mouseReleased');
    expect(mouse.slice(pressAt + 1, releaseAt).every((e) => e.type === 'mouseMoved' && e.buttons === 1)).toBe(true);
    expect(mouse[releaseAt]).toMatchObject({ x: 600, y: 300 });
  });

  it('selects without the debugger and navigates through the view', async () => {
    const { dbg, nav, page, stepHost } = host();
    await runStep(stepHost, step({ action: 'select', element: 6, value: 'Canada' }));
    expect(page.select).toHaveBeenCalledWith(6, ['Canada']);
    await runStep(stepHost, step({ action: 'navigate', url: 'https://example.test/' }));
    expect(nav.load).toHaveBeenCalledWith('https://example.test/');
    expect(dbg.attaches).toBe(0);
  });

  it('refuses a select into a secret field', async () => {
    const { stepHost } = host({ select: vi.fn(async () => ({ ok: false as const, reason: 'secret' as const })) });
    await expect(runStep(stepHost, step({ action: 'select', element: 12, value: '12' }))).rejects.toMatchObject({ code: 'password_field', status: 403, message: expect.stringContaining('element 12') });
  });

  it('explains a select with no such option', async () => {
    const { stepHost } = host({ select: vi.fn(async () => ({ ok: false as const, reason: 'no_option' as const, options: ['Mexico'] })) });
    await expect(runStep(stepHost, step({ action: 'select', element: 6, value: 'Peru' }))).rejects.toMatchObject({ code: 'bad_request', message: expect.stringContaining('Mexico') });
  });
});

describe('parseKeyCombo', () => {
  it.each([
    ['Enter', [], 'Enter'],
    ['a', [], 'a'],
    ['Control+a', ['Control'], 'a'],
    ['Meta+Enter', ['Meta'], 'Enter'],
    ['Control++', ['Control'], '+'],
    ['Shift+Tab', ['Shift'], 'Tab'],
    [' ', [], ' '],
    ['F5', [], 'F5'],
  ])('%s', (combo, modifiers, key) => {
    expect(parseKeyCombo(combo)).toMatchObject({ modifiers, key: { key } });
  });

  // The web pod's parseChord refuses these spellings too, except Control+Control+a, which only the desktop refuses.
  it.each([
    'Hyper+a', 'Control+Control+a', 'NotAKey', 'Return', 'Space', 'space', 'esc', 'enter', 'ctrl+a', 'cmd+Enter',
    'Control+ a', '\n', '\t', '+', 'Shift+', 'constructor', 'toString+a',
  ])('refuses %j', (combo) => {
    expect(parseKeyCombo(combo)).toBeNull();
  });

  it('runs a macOS shortcut as its editing command, and has none for paste', async () => {
    const sent: Array<[string, Record<string, unknown>]> = [];
    const input = new AgentInput(async (m, p) => sent.push([m, p]), pacing, { x: 0, y: 0 }, 'darwin');
    await input.press(parseKeyCombo('Meta+a')!);
    expect(sent.find(([, p]) => p.key === 'a')?.[1]).toMatchObject({ commands: ['selectAll'], modifiers: 4 });
    await input.press(parseKeyCombo('Meta+v')!);
    expect(sent.find(([, p]) => p.key === 'v')?.[1]).not.toHaveProperty('commands');
  });
});
