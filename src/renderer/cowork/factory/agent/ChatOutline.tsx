/*
 * The Prompts rail beside a hosted agent's Chat (HostedAgentChat.tsx), in
 * the Library reader's Contents look: one entry per prompt in the Chat's
 * outline (chatModel.ts), each with its first line and its time. The start
 * line's entry reads "<agent> started", as its line in the Chat does.
 *
 * A click scrolls the Chat so that the prompt sits at the top of its
 * scroller, and stops following the end. The marked entry is the turn in
 * view: the last prompt at or above the scroller's top, whose turn runs to
 * the next prompt. Before the first prompt, no entry is marked.
 */
import { useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useTranslation } from '../../../lib/i18n';
import { dateTitle, dayLabel } from '../inbox/inboxLabels';
import { useNow } from '../inbox/useNow';
import { activeHeading, revealCurrent } from '../library/useReaderContents';
import type { OutlineEntry } from './chatModel';

function topOf(box: HTMLElement): number {
  return box.getBoundingClientRect().top + box.clientTop;
}

/** The seq of the turn in view: the last prompt at or above the top of `box`; null when none is. */
export function turnInView(box: HTMLElement): number | null {
  const prompts = Array.from(box.querySelectorAll<HTMLElement>('.factory-chat__prompt[data-seq]'));
  const top = topOf(box);
  /* A prompt within a pixel of the top counts as at it, as a jump leaves it. */
  const prompt = activeHeading(prompts, top, top + 1);
  return prompt ? Number(prompt.dataset.seq) : null;
}

export interface ChatOutlineProps {
  outline: readonly OutlineEntry[];
  /* The agent's name, which the start's entry reads. */
  agentName: string;
  /* The Chat's scroller, which holds each prompt's wrapper. */
  scrollRef: RefObject<HTMLDivElement | null>;
  /* Stops the scroller following its end; a jump calls it before it moves. */
  release: () => void;
}

export function ChatOutline({ outline, agentName, scrollRef, release }: ChatOutlineProps) {
  const { t, i18n } = useTranslation('factory');
  const now = useNow();
  const headingId = useId();
  const navRef = useRef<HTMLElement>(null);
  const [current, setCurrent] = useState<number | null>(null);
  /* A jump's prompt stays marked while the scroller rests where the jump
     left it, as when the end of the Chat holds that prompt below the top. */
  const pinned = useRef<{ top: number; seq: number } | null>(null);

  /* The scroll spy reads on each scroll, which the browser sends once a
     frame, and when the transcript resizes, as a step above opens or the
     text rewraps, which moves the prompts without a scroll. It starts again
     only when the prompts change, not on each new outline the Chat builds. */
  const promptSeqs = outline.map(entry => entry.seq).join(' ');
  useLayoutEffect(() => {
    const box = scrollRef.current;
    if (!box) return undefined;
    const update = () => {
      const pin = pinned.current;
      if (pin && Math.abs(box.scrollTop - pin.top) < 1) {
        setCurrent(pin.seq);
        return;
      }
      pinned.current = null;
      setCurrent(turnInView(box));
    };
    update();
    box.addEventListener('scroll', update, { passive: true });
    const resize = new ResizeObserver(update);
    if (box.firstElementChild) resize.observe(box.firstElementChild);
    return () => {
      box.removeEventListener('scroll', update);
      resize.disconnect();
    };
  }, [scrollRef, promptSeqs]);

  /* The rail scrolls on its own; it keeps the marked entry in sight. */
  useLayoutEffect(() => {
    if (navRef.current) revealCurrent(navRef.current);
  }, [current]);

  const jump = (seq: number) => {
    const box = scrollRef.current;
    const prompt = box?.querySelector<HTMLElement>(`.factory-chat__prompt[data-seq="${seq}"]`);
    if (!box || !prompt) return;
    release();
    box.scrollTop += prompt.getBoundingClientRect().top - topOf(box);
    pinned.current = { top: box.scrollTop, seq };
    setCurrent(seq);
  };

  return <nav ref={navRef} className="factory-chat-outline" aria-labelledby={headingId}>
    <h2 id={headingId} className="factory-chat-outline__heading">{t('agent.chatView.outline.title')}</h2>
    <ul className="factory-chat-outline__list">
      {outline.map(entry => <li key={entry.seq}>
        <button type="button" className="factory-chat-outline__entry" aria-current={entry.seq === current ? 'location' : undefined}
          onClick={() => jump(entry.seq)}>
          <span className="factory-chat-outline__line">
            {entry.kind === 'start_line' ? t('agent.chatView.lines.started', { agent: agentName }) : entry.line}
          </span>
          <span className="factory-chat-outline__time" title={dateTitle(entry.at, i18n.language)}>{dayLabel(entry.at, now, i18n.language)}</span>
        </button>
      </li>)}
    </ul>
  </nav>;
}
