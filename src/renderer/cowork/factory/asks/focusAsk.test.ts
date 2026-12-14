import { afterEach, describe, expect, it } from 'vitest';
import { ask } from '../inbox/inboxFixtures';
import { focusAsk } from './focusAsk';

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
