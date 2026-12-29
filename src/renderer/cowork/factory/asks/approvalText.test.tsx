/* A write Anton asks to approve wraps its fenced text wherever the Inbox
   draws it, so the user reads a long message whole with no sideways
   scrolling. A question's fenced text keeps its lines. The styles come from
   the CSS files the app loads. */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeScrollBox } from '../../../../../tests/helpers/scrollBox';
import { ask } from '../inbox/inboxFixtures';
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

const cards = (row: FactoryAsk, layout: 'cards' | 'rows') =>
  render(<FactoryAskCards asks={[row]} layout={layout} onAnswer={vi.fn()} onOpenTerminal={vi.fn()} />);
const SURFACES = {
  'the card': async (row: FactoryAsk) => { cards(row, 'cards'); },
  /* A card with no summary of its own draws the text in a box, whose Details
     link shows while the box cuts it. */
  "the card's Details": async (row: FactoryAsk) => {
    const box = fakeScrollBox(el => el.classList.contains('factory-ask__summary'));
    Object.assign(box, { height: 900, client: 96 });
    try {
      cards({ ...row, summary: PROMPT }, 'cards');
      await userEvent.click(screen.getByRole('button', { name: /^Details/ }));
    } finally {
      box.restore();
    }
  },
  "a row's Details": async (row: FactoryAsk) => {
    cards(row, 'rows');
    await openDetails();
  },
  "History's Details": async (row: FactoryAsk) => {
    render(<div role="list"><FactoryAskCard layout="history" ask={{ ...row, summary: PROMPT, state: 'answered', closed_at: '2026-12-01T09:31:00Z', decision: 'Allow' }}
      onAnswer={vi.fn()} onOpenTerminal={vi.fn()} announce={false} /></div>);
    await userEvent.click(screen.getByRole('button', { name: /^Details/ }));
  },
};

describe.each(Object.entries(SURFACES))('fenced text on %s', (surface, show) => {
  const fence = () => {
    const scope = surface === 'the card' ? document.body : screen.getByRole('dialog');
    const pre = scope.querySelector('pre.anton-code-block-pre')!;
    expect(pre).toHaveTextContent(COMMENT);
    return getComputedStyle(pre);
  };

  it('wraps on an approval', async () => {
    await show(anton({}));
    expect(fence().whiteSpace).toBe('pre-wrap');
    expect(fence().overflowWrap).toBe('anywhere');
  });

  it('keeps its lines on a question', async () => {
    await show(anton({ expiry_effect: 'model_told' }));
    expect(fence().whiteSpace).toBe('pre');
  });
});

it("leaves an engine's approval as it is", () => {
  cards(anton({ source: 'engine', harness: 'codex_engine' }), 'cards');
  expect(document.querySelector('.approval-text')).toBeNull();
});
