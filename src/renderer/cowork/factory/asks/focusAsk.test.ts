import { afterEach, describe, expect, it, vi } from 'vitest';
import { ask } from '../inbox/inboxFixtures';
import { focusAsk, focusAskOnceMounted, focusOpenAsk } from './focusAsk';

/* A card with the attributes FactoryAskCard sets, focusable as the card is. */
function card(attributes: Record<string, string>, parent: HTMLElement = document.body): HTMLElement {
  const element = document.createElement('article');
  element.tabIndex = -1;
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  parent.append(element);
  return element;
}

const OPEN = { 'data-factory-ask': 'ask-7', 'data-factory-opening': 'seq:7', 'data-factory-project': 'p1', 'data-factory-ask-state': 'open' };
const target = ask('ask-7', { opened_seq: 7 });

afterEach(() => { document.body.replaceChildren(); });

describe('focusAsk', () => {
  it("focuses the open card that matches the ask's id, opening, Project and epoch", () => {
    const element = card({ ...OPEN, 'data-factory-epoch': '3' });
    expect(focusAsk(document.body, target, 3, true)).toBe(true);
    expect(document.activeElement).toBe(element);
  });

  it('passes over a card of another opening, Project, epoch or state', () => {
    card({ ...OPEN, 'data-factory-opening': 'seq:8', 'data-factory-epoch': '3' });
    card({ ...OPEN, 'data-factory-project': 'p2', 'data-factory-epoch': '3' });
    card({ ...OPEN, 'data-factory-epoch': '2' });
    card({ ...OPEN, 'data-factory-ask-state': 'answered', 'data-factory-epoch': '3' });
    expect(focusAsk(document.body, target, 3, true)).toBe(false);
    expect(document.activeElement).toBe(document.body);
    const match = card({ ...OPEN, 'data-factory-epoch': '3' });
    expect(focusAsk(document.body, target, 3, true)).toBe(true);
    expect(document.activeElement).toBe(match);
  });

  it('takes a card that names no epoch only when the epoch is not required', () => {
    const element = card(OPEN);
    expect(focusAsk(document.body, target, 3, true)).toBe(false);
    expect(focusAsk(document.body, target, 3)).toBe(true);
    expect(document.activeElement).toBe(element);
  });

  it('matches an ask with no opening sequence by its id', () => {
    const element = card({ ...OPEN, 'data-factory-opening': 'id:ask-7' });
    expect(focusAsk(document.body, ask('ask-7'), 1)).toBe(true);
    expect(document.activeElement).toBe(element);
  });

  it('skips a hidden card and looks only inside its scope', () => {
    const hidden = document.createElement('div');
    hidden.hidden = true;
    document.body.append(hidden);
    card(OPEN, hidden);
    expect(focusAsk(document.body, target, 1)).toBe(false);

    const scope = document.createElement('section');
    document.body.append(scope);
    const outside = card(OPEN);
    expect(focusAsk(scope, target, 1)).toBe(false);
    expect(focusAsk(document.body, target, 1)).toBe(true);
    expect(document.activeElement).toBe(outside);
  });
});

/* MutationObserver delivers its records in a microtask. */
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

it('focusOpenAsk focuses the open card of an ask known only by its id, whatever its opening', () => {
  card({ ...OPEN, 'data-factory-ask-state': 'answered' });
  card({ ...OPEN, 'data-factory-ask': 'ask-8' });
  expect(focusOpenAsk('ask-7')).toBe(false);
  const match = card({ ...OPEN, 'data-factory-opening': 'seq:9' });
  expect(focusOpenAsk('ask-7')).toBe(true);
  expect(document.activeElement).toBe(match);
});

describe('focusAskOnceMounted', () => {
  it('waits through the repeats of a key still held, and ends on a new press', async () => {
    const onEnd = vi.fn();
    focusAskOnceMounted(() => focusOpenAsk('ask-7'), onEnd);
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, repeat: true, bubbles: true }));
    expect(onEnd).not.toHaveBeenCalled();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true }));
    expect(onEnd).toHaveBeenCalledOnce();
    const element = card(OPEN);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(document.activeElement).not.toBe(element);
  });

  it('focuses a card that mounts after the wait starts, and ends once', async () => {
    const onEnd = vi.fn();
    focusAskOnceMounted(() => focusAsk(document.body, target, 1), onEnd);
    expect(onEnd).not.toHaveBeenCalled();
    card({ ...OPEN, 'data-factory-ask-state': 'answered' });
    await settle();
    expect(onEnd).not.toHaveBeenCalled();
    const element = card(OPEN);
    await settle();
    expect(document.activeElement).toBe(element);
    expect(onEnd).toHaveBeenCalledOnce();
    card(OPEN);
    await settle();
    expect(onEnd).toHaveBeenCalledOnce();
  });

  it('focuses a card that is already mounted at once', () => {
    const element = card(OPEN);
    const onEnd = vi.fn();
    focusAskOnceMounted(() => focusAsk(document.body, target, 1), onEnd);
    expect(document.activeElement).toBe(element);
    expect(onEnd).toHaveBeenCalledOnce();
  });

  it.each([
    ['a key', () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'j' }))],
    ['a pointer press', () => document.dispatchEvent(new Event('pointerdown'))],
    ['focus moving elsewhere', () => {
      const other = document.createElement('button');
      document.body.append(other);
      other.focus();
    }],
  ])('ends the wait on %s before the card mounts', async (_, moveOn) => {
    const onEnd = vi.fn();
    focusAskOnceMounted(() => focusAsk(document.body, target, 1), onEnd);
    moveOn();
    expect(onEnd).toHaveBeenCalledOnce();
    const element = card(OPEN);
    await settle();
    expect(document.activeElement).not.toBe(element);
  });

  it('ends the wait when a field holds focus as the card mounts', async () => {
    const field = document.createElement('textarea');
    document.body.append(field);
    field.focus();
    const onEnd = vi.fn();
    const attempt = vi.fn(() => focusAsk(document.body, target, 1));
    focusAskOnceMounted(attempt, onEnd);
    expect(onEnd).toHaveBeenCalledOnce();
    expect(attempt).not.toHaveBeenCalled();
    card(OPEN);
    await settle();
    expect(document.activeElement).toBe(field);
  });

  it('stops without ending when its cleanup runs, so the caller can wait again', async () => {
    const onEnd = vi.fn();
    const stop = focusAskOnceMounted(() => focusAsk(document.body, target, 1), onEnd);
    stop();
    const element = card(OPEN);
    await settle();
    expect(document.activeElement).not.toBe(element);
    expect(onEnd).not.toHaveBeenCalled();
  });
});
