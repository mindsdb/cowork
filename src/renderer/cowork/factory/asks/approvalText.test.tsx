/* A write Anton asks to approve shows its text wherever the Inbox draws it,
   and wraps what is fenced in it, so the user reads a long message whole with
   no sideways scrolling. A question's fenced text keeps its lines. The styles
   come from the CSS files the app loads. */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeScrollBox } from '../../../../../tests/helpers/scrollBox';
import { ask } from '../inbox/inboxFixtures';
import { AskCardCompact } from './askCardCompact';
import { openDetails } from './askRowsTesting';
import { FactoryAskCard } from './FactoryAskCard';
import { FactoryAskCards } from './FactoryAskCards';
import type { FactoryAsk } from './types';

const STYLES = ['../../styles/globals.css', 'ask-cards.css'];

beforeEach(() => {
  for (const file of STYLES) {
    const style = document.createElement('style');
    style.dataset.file = file;
    style.textContent = readFileSync(join(__dirname, file), 'utf8');
    document.head.appendChild(style);
  }
});
afterEach(() => { document.head.querySelectorAll('style[data-file]').forEach(style => style.remove()); });

const COMMENT = 'The cart drops an item when two tabs save at once. '.repeat(12).trim();
const PROMPT = `**Allow this browser step?**\n\nThis step may send something to the site:\n\n\`\`\`\n${COMMENT}\nSecond line\n\`\`\``;
const anton = (fields: Partial<FactoryAsk>): FactoryAsk => ask('anton-1', {
  kind: 'question', source: 'anton_stream', harness: 'anton', agent_name: 'Anton', conversation_id: 'conv-1', question_id: 'write:1',
  summary: 'click button "Comment" on code.example', expiry_effect: 'deny',
  questions: [{ text: PROMPT, multi_select: false, is_other: false, options: [
    { label: 'Allow', description: null, value: 'approve' }, { label: "Don't allow", description: null, value: 'cancel' }] }],
  ...fields,
});

/* A question's summary is its text, and an approval's a line of its own. */
const question = () => anton({ summary: PROMPT, expiry_effect: 'model_told' });

const cards = (row: FactoryAsk, layout: 'cards' | 'rows') =>
  <FactoryAskCards asks={[row]} layout={layout} onAnswer={vi.fn()} onOpenTerminal={vi.fn()} />;
/* Draws `card` with a text its box cuts, as a long one is, and opens the
   Details that the link under the box offers. */
const openWhole = async (card: ReactElement) => {
  const box = fakeScrollBox(el => el.classList.contains('factory-ask__summary'));
  Object.assign(box, { height: 900, client: 96 });
  try {
    render(card);
    await userEvent.click(screen.getByRole('button', { name: /^Details/ }));
  } finally {
    box.restore();
  }
};
const compact = (row: FactoryAsk) => <AskCardCompact.Provider value>{cards(row, 'cards')}</AskCardCompact.Provider>;
const SURFACES = {
  'the card': async (row: FactoryAsk) => { render(cards(row, 'cards')); },
  'the compact card': async (row: FactoryAsk) => { render(compact(row)); },
  "the card's Details": (row: FactoryAsk) => openWhole(cards(row, 'cards')),
  "the compact card's Details": (row: FactoryAsk) => openWhole(compact(row)),
  "a row's Details": async (row: FactoryAsk) => {
    render(cards(row, 'rows'));
    await openDetails();
  },
  "an expired card's Details": async (row: FactoryAsk) => {
    render(cards({ ...row, state: 'expired', closed_at: '2026-12-01T09:31:00Z' }, 'cards'));
    await userEvent.click(screen.getByRole('button', { name: /^Details/ }));
  },
  "History's Details": async (row: FactoryAsk) => {
    render(<div role="list"><FactoryAskCard layout="history" ask={{ ...row, state: 'answered', closed_at: '2026-12-01T09:31:00Z', decision: 'Allow' }}
      onAnswer={vi.fn()} onOpenTerminal={vi.fn()} announce={false} /></div>);
    await userEvent.click(screen.getByRole('button', { name: /^Details/ }));
  },
};

describe.each(Object.entries(SURFACES))('fenced text on %s', (surface, show) => {
  const fence = () => {
    const scope = surface.endsWith('card') ? document.body : screen.getByRole('dialog');
    const fences = scope.querySelectorAll('pre.anton-code-block-pre');
    expect(fences).toHaveLength(1);
    expect(fences[0]).toHaveTextContent(COMMENT);
    return getComputedStyle(fences[0]);
  };

  it('wraps on an approval', async () => {
    await show(anton({}));
    expect(fence().whiteSpace).toBe('pre-wrap');
    expect(fence().overflowWrap).toBe('anywhere');
  });

  it('keeps its lines on a question', async () => {
    await show(question());
    expect(fence().whiteSpace).toBe('pre');
  });
});

describe.each([['the card', (row: FactoryAsk) => cards(row, 'cards')], ['the compact card', compact]])("an approval's text on %s", (_, card) => {
  it('scrolls in a box of its own under the heading, so Allow and Don’t allow stay in view', () => {
    render(card(anton({})));
    const box = document.querySelector('.factory-ask__body > .factory-ask__summary-frame > [role="region"]')!;
    expect(box).toHaveTextContent('Allow this browser step?');
    expect(box).toHaveTextContent('Second line');
    for (const name of ['Allow', "Don't allow"]) expect(box).not.toContainElement(screen.getByRole('button', { name }));
    expect(screen.getByRole('group', { name: 'Anton asks: click button "Comment" on code.example' })).toBeVisible();
    // The box holds all of the text, so nothing repeats it.
    expect(screen.getAllByText('Allow this browser step?')).toHaveLength(1);
  });
});

it('reads an approval with no summary of its own once', () => {
  render(cards(anton({ summary: PROMPT }), 'cards'));
  expect(screen.getAllByText(/Allow this browser step\?/)).toHaveLength(1);
  expect(document.querySelectorAll('pre.anton-code-block-pre')).toHaveLength(1);
});

it("leaves the text of an approval that only the agent's page answers to that page", () => {
  render(cards(anton({ answerable_in: ['tab'], session_id: 'anton-7' }), 'cards'));
  expect(screen.getByRole('button', { name: 'Open the agent' })).toBeVisible();
  expect(document.querySelector('pre.anton-code-block-pre')).toBeNull();
});

it("names an approval's file as it is on its History row and in the row's tooltip", () => {
  render(<div role="list"><FactoryAskCard layout="history" onAnswer={vi.fn()} onOpenTerminal={vi.fn()} announce={false}
    ask={anton({ summary: 'delete_file on `github` (path="src/__init__.py")', state: 'answered', closed_at: '2026-12-01T09:31:00Z', decision: 'Allow' })} /></div>);
  const heading = 'Anton asked: delete_file on github (path="src/__init__.py")';
  expect(screen.getByText(heading)).toHaveAttribute('title', heading);
});

it("leaves an engine's approval as it is", () => {
  render(cards(anton({ source: 'engine', harness: 'codex_engine' }), 'cards'));
  expect(document.querySelector('.approval-text')).toBeNull();
});
