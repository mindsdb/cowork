import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { act, fireEvent, render, screen } from '@testing-library/react';
import { useEffect, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fakeScrollBox, type FakeScrollBox } from '../../../../../tests/helpers/scrollBox';
import { ChatScroller } from './ChatScroller';
import { anchorPlan, useStickToBottom, type StickToBottom } from './useStickToBottom';

function Transcript() {
  const stick = useStickToBottom();
  return (
    <ChatScroller stick={stick} scrollProps={{ 'data-scroll': 'true' }}>
      <p>Conversation</p>
    </ChatScroller>
  );
}

const box = () => document.querySelector('[data-scroll="true"]') as HTMLElement;

describe('the scroll-to-latest button', () => {
  let fake: FakeScrollBox;
  beforeEach(() => {
    fake = fakeScrollBox((el) => el.dataset?.scroll === 'true');
    fake.height = 2000;
    fake.client = 600;
  });
  afterEach(() => fake.restore());

  it('is absent while the reader is at the end', () => {
    render(<Transcript />);
    act(() => fake.scrollReaderTo(box(), 1400));
    expect(screen.queryByRole('button', { name: /scroll to latest/i })).toBeNull();
  });

  it('waits until the reader is a screen away', () => {
    render(<Transcript />);
    act(() => fake.scrollReaderTo(box(), 1400));
    act(() => fake.scrollReaderTo(box(), 900));
    expect(screen.queryByRole('button', { name: /scroll to latest/i })).toBeNull();
    act(() => fake.scrollReaderTo(box(), 700));
    expect(screen.getByRole('button', { name: 'Scroll to latest' })).toBeInTheDocument();
  });

  it('appears once the reader scrolls up, and takes them back to the end', () => {
    render(<Transcript />);
    act(() => fake.scrollReaderTo(box(), 1400));
    act(() => fake.scrollReaderTo(box(), 200));
    const jump = screen.getByRole('button', { name: 'Scroll to latest' });
    act(() => { fireEvent.click(jump); });
    expect(box().scrollTop).toBe(1400);
    expect(screen.queryByRole('button', { name: /scroll to latest/i })).toBeNull();
  });

  it('appears when the answer grows below a reader who stopped short of the end', () => {
    let stick!: ReturnType<typeof useStickToBottom>;
    function Exposed() {
      const own = useStickToBottom();
      useEffect(() => { stick = own; });
      return <ChatScroller stick={own} scrollProps={{ 'data-scroll': 'true' }}><p>Conversation</p></ChatScroller>;
    }
    render(<Exposed />);
    act(() => fake.scrollReaderTo(box(), 1400));
    act(() => fake.scrollReaderTo(box(), 1000));
    expect(screen.queryByRole('button', { name: /scroll to latest/i })).toBeNull();
    // The answer streams on; content resizes but nothing scrolls.
    fake.height = 3000;
    act(() => stick.updateReserve());
    expect(screen.getByRole('button', { name: 'Scroll to latest' })).toBeInTheDocument();
  });

  it('comes back within reach of the end without the button', () => {
    render(<Transcript />);
    act(() => fake.scrollReaderTo(box(), 1400));
    act(() => fake.scrollReaderTo(box(), 200));
    act(() => fake.scrollReaderTo(box(), 1350));
    expect(screen.queryByRole('button', { name: /scroll to latest/i })).toBeNull();
  });
});

describe('anchorPlan', () => {
  it('rests a sent turn just below the top and reserves only the room it needs', () => {
    expect(anchorPlan({ turnTop: 2200, baseHeight: 2600, clientHeight: 600 })).toEqual({ target: 2176, reserve: 176 });
    // An answer longer than the view needs no reserved room.
    expect(anchorPlan({ turnTop: 2200, baseHeight: 3400, clientHeight: 600 })).toEqual({ target: 2176, reserve: 0 });
  });
});

describe('when following pauses', () => {
  let fake: FakeScrollBox;
  let probe: StickToBottom;
  function Probe({ children }: { children?: ReactNode }) {
    const own = useStickToBottom();
    useEffect(() => { probe = own; });
    return (
      <ChatScroller stick={own} scrollProps={{ 'data-scroll': 'true' }}>
        <p>Conversation</p>
        {children}
      </ChatScroller>
    );
  }
  beforeEach(() => {
    fake = fakeScrollBox((el) => el.dataset?.scroll === 'true');
    fake.height = 2000;
    fake.client = 600;
  });
  afterEach(() => fake.restore());

  it('unpins on a wheel scroll up, before the position moves far', () => {
    render(<Probe />);
    act(() => fake.scrollReaderTo(box(), 1400));
    act(() => { fireEvent.wheel(box(), { deltaY: -40 }); });
    expect(probe.isStuck()).toBe(false);
  });

  it('unpins on the first scroll up after following the content to its end', () => {
    render(<Probe />);
    act(() => fake.scrollReaderTo(box(), 1400));
    fake.height = 2600;
    act(() => probe.follow());
    expect(box().scrollTop).toBe(2000);
    act(() => fake.scrollReaderTo(box(), 1500));
    expect(probe.isStuck()).toBe(false);
  });

  it('unpins while the reader selects text in the transcript, and stays unpinned near the end', () => {
    render(<Probe />);
    act(() => fake.scrollReaderTo(box(), 1400));
    const text = screen.getByText('Conversation').firstChild as Node;
    const getSelection = vi.spyOn(document, 'getSelection').mockReturnValue({ isCollapsed: false, anchorNode: text } as unknown as Selection);
    try {
      act(() => { document.dispatchEvent(new Event('selectionchange')); });
      expect(probe.isStuck()).toBe(false);
      act(() => fake.scrollReaderTo(box(), 1390));
      expect(probe.isStuck()).toBe(false);
    } finally {
      getSelection.mockRestore();
    }
  });

  it('unpins when the reader opens a collapsed block', () => {
    render(<Probe><details><summary>Worked for 2m</summary><p>Steps</p></details></Probe>);
    act(() => fake.scrollReaderTo(box(), 1400));
    act(() => { fireEvent.click(screen.getByText('Worked for 2m')); });
    expect(probe.isStuck()).toBe(false);
  });

  // Paused at the end, the answer then grows below without a scroll.
  const grow = () => {
    fake.height = 3000;
    act(() => probe.updateReserve());
  };

  it('offers the way back when the answer grows past a reader selecting at the end', () => {
    render(<Probe />);
    act(() => fake.scrollReaderTo(box(), 1400));
    const text = screen.getByText('Conversation').firstChild as Node;
    const getSelection = vi.spyOn(document, 'getSelection').mockReturnValue({ isCollapsed: false, anchorNode: text } as unknown as Selection);
    try {
      act(() => { document.dispatchEvent(new Event('selectionchange')); });
      grow();
      expect(screen.getByRole('button', { name: 'Scroll to latest' })).toBeInTheDocument();
      expect(probe.isStuck()).toBe(false);
    } finally {
      getSelection.mockRestore();
    }
  });

  it('offers the way back when the answer grows past a block the reader opened at the end', () => {
    render(<Probe><details><summary>Worked for 2m</summary><p>Steps</p></details></Probe>);
    act(() => fake.scrollReaderTo(box(), 1400));
    act(() => { fireEvent.click(screen.getByText('Worked for 2m')); });
    grow();
    expect(screen.getByRole('button', { name: 'Scroll to latest' })).toBeInTheDocument();
    expect(probe.isStuck()).toBe(false);
  });
});

describe('the focused control of a card at the end', () => {
  let fake: FakeScrollBox;
  let stick: StickToBottom;
  function Card({ card = true }: { card?: boolean }) {
    const own = useStickToBottom();
    useEffect(() => { stick = own; });
    return (
      <>
        <button type="button">Messages</button>
        <ChatScroller stick={own} scrollProps={{ 'data-scroll': 'true' }} end={card && <button type="button">Add</button>}>
          <button type="button">Copy</button>
        </ChatScroller>
      </>
    );
  }
  beforeEach(() => {
    fake = fakeScrollBox((el) => el.dataset?.scroll === 'true');
    fake.height = 2000;
    fake.client = 600;
  });
  afterEach(() => fake.restore());

  // The view rests at 1400, then the content grows, so its end is at 1600.
  // `name` takes the focus, its bottom edge `bottom` pixels into the view.
  function growUnder(name: string, bottom: number, card = true) {
    render(<Card card={card} />);
    act(() => fake.scrollReaderTo(box(), 1400));
    const control = screen.getByRole('button', { name });
    control.getBoundingClientRect = () => ({ bottom } as DOMRect);
    act(() => control.focus());
    fake.height = 2200;
    act(() => stick.follow());
  }

  it('keeps its place when the end would leave it out of sight', () => {
    growUnder('Add', 200);
    expect(box().scrollTop).toBe(1400);
    act(() => fake.scrollReaderTo(box(), 1590));
    expect(stick.isStuck()).toBe(true);
  });

  // A card at the end gives way to a taller one, and for one layout between
  // them the content is short, so the browser moves the view up. Its scroll
  // event comes after the taller card is in.
  it('stays pinned as one card gives way to another', async () => {
    const view = render(<Card card={false} />);
    view.rerender(<Card />);
    act(() => fake.scrollReaderTo(box(), 1400));
    box().scrollTop = 1000;
    fake.height = 2600;
    screen.getByRole('button', { name: 'Add' }).replaceWith(document.createElement('p'));
    await act(async () => {});
    fireEvent.scroll(box());
    expect(stick.isStuck()).toBe(true);
    expect(box().scrollTop).toBe(2000);
  });

  // The transcript's own messages leave the reader's scroll to the reader.
  it('leaves the view where it is as a message changes', async () => {
    render(<Card />);
    act(() => fake.scrollReaderTo(box(), 1400));
    fake.height = 2600;
    screen.getByRole('button', { name: 'Copy' }).append(document.createElement('i'));
    await act(async () => {});
    expect(box().scrollTop).toBe(1400);
  });

  it('follows the end when the control stays in view', () => {
    growUnder('Add', 201);
    expect(box().scrollTop).toBe(1600);
  });

  it.each([['a control of the transcript itself', 'Copy', true], ['a control of a transcript without a card', 'Copy', false],
    ['a control above the transcript', 'Messages', true]])('follows the end past %s', (_case, name, card) => {
    growUnder(name, -20, card);
    expect(box().scrollTop).toBe(1600);
  });
});

describe('a sent message held at the top', () => {
  let fake: FakeScrollBox;
  let stick: ReturnType<typeof useStickToBottom>;
  // The content's height without the reserved room; the box's scroll height
  // is that plus whatever room the hook reserves.
  let base = 800;
  const reserve = () => document.querySelector('.chat-scroller__reserve') as HTMLElement;
  const reserved = () => parseFloat(reserve()?.style.height || '') || 0;

  function Sent() {
    const own = useStickToBottom();
    useEffect(() => { stick = own; });
    return (
      <ChatScroller stick={own} scrollProps={{ 'data-scroll': 'true' }}>
        <div data-turn-id="t0">Plan the launch</div>
      </ChatScroller>
    );
  }

  beforeEach(() => {
    base = 800;
    fake = fakeScrollBox((el) => el.dataset?.scroll === 'true');
    Object.defineProperty(fake, 'height', { get: () => base + reserved() });
    fake.client = 600;
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get(this: HTMLElement) { return this === reserve() ? reserved() : 0; },
    });
  });
  afterEach(() => {
    fake.restore();
    delete (HTMLElement.prototype as unknown as Record<string, unknown>).offsetHeight;
  });

  function send() {
    render(<Sent />);
    const turn = document.querySelector('[data-turn-id]') as HTMLElement;
    turn.getBoundingClientRect = () => ({ top: 300 } as DOMRect);
    act(() => fake.scrollReaderTo(box(), 200));
    act(() => stick.anchorLastTurn('auto'));
  }

  it('resumes following once the reader drags the scrollbar to the end', () => {
    send();
    expect(stick.isStuck()).toBe(false);
    act(() => { fireEvent.pointerDown(box()); });
    act(() => fake.scrollReaderTo(box(), base + reserved() - 600));
    expect(stick.isStuck()).toBe(true);
  });

  it('keeps the anchor through a press on the content', () => {
    send();
    act(() => { fireEvent.pointerDown(document.querySelector('[data-turn-id]')!); });
    act(() => fake.scrollReaderTo(box(), base + reserved() - 600));
    expect(stick.isStuck()).toBe(false);
  });

  it('keeps the anchor through a wheel nudge down near the end', () => {
    send();
    // The answer has just filled the view: the end is a few pixels below.
    base = 1100;
    act(() => stick.updateReserve());
    act(() => { fireEvent.wheel(box(), { deltaY: 8 }); });
    act(() => fake.scrollReaderTo(box(), base - 600));
    expect(stick.isStuck()).toBe(false);
  });

  it('hands control back on a wheel scroll up', () => {
    send();
    act(() => { fireEvent.wheel(box(), { deltaY: -40 }); });
    act(() => fake.scrollReaderTo(box(), base + reserved() - 600));
    expect(stick.isStuck()).toBe(true);
  });

  it('reaches the send position when the reserved room grows after the scroll', () => {
    send();
    expect(box().scrollTop).toBe(476);
    // The composer shrinks after the send: less content, so the browser
    // clamps the scroll before the reserve catches up.
    base = 700;
    box().scrollTop = box().scrollTop;
    expect(box().scrollTop).toBe(376);
    act(() => stick.updateReserve());
    expect(box().scrollTop).toBe(476);
  });
});

describe("the transcript's end", () => {
  it('follows the items and scrolls with them', () => {
    function WithEnd() {
      return <ChatScroller stick={useStickToBottom()} scrollProps={{ 'data-scroll': 'true' }} end={<p>Card</p>}><p>Conversation</p></ChatScroller>;
    }
    render(<WithEnd />);
    expect(box()).toContainElement(screen.getByText('Card'));
    expect(screen.getByText('Conversation').compareDocumentPosition(screen.getByText('Card')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe('the transcript', () => {
  it('is a log, so new entries are announced politely', () => {
    render(<Transcript />);
    expect(screen.getByRole('log')).toBe(box());
  });

  /* happy-dom has no layout, so e2e/factory-fit.spec.ts measures what this
     rule does: an open ask card's status line at the end of a long chat. */
  it('is the box its absolutely positioned content is placed in, so that content scrolls and clips with it', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/renderer/cowork/components/chat/chat.css'), 'utf8');
    const rules = [...css.matchAll(/(^|\n)\.chat-scroller__box \{([^}]*)\}/g)].map(match => match[2]);
    expect(rules.join('\n')).toMatch(/position: relative/);
  });
});
