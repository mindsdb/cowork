import { useEffect, useRef, useState, type ReactNode } from 'react';

/*
 * A box of long text that the user reads before an answer, which scrolls on
 * its own once the text runs long: a Claude Code agent's plan (PlanBox), a
 * hand-off's text on its card and in its fold (FactoryAskCard), and what a
 * Linear card asks to write (LinearWritePreview). An overlay scrollbar shows
 * nothing until the user scrolls, so each edge with more of the text past it
 * fades, as the Terminal's tab strip does.
 * The box is a region named `label`. While it scrolls, it is a tab stop, so
 * the keyboard can scroll it, as axe's scrollable-region-focusable asks;
 * text that fits takes none. The fade's mask clips the box's own outline, so
 * the frame around it draws the focus ring (ask-cards.css). `more` shows
 * after the frame while the box cuts its text, such as a way to read the
 * text whole.
 */
export function ScrollBox({ label, className, frameClassName, id, text, more, children }: {
  label: string;
  className: string;
  frameClassName: string;
  id?: string;
  /* The text the box draws: the box measures itself again when it changes. */
  text: string;
  more?: ReactNode;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [cut, setCut] = useState({ start: false, end: false });
  useEffect(() => {
    const node = box.current;
    if (!node) return undefined;
    const measure = () => {
      const start = node.scrollTop > 0;
      const end = node.scrollTop + node.clientHeight < node.scrollHeight - 1;
      setCut(now => (now.start === start && now.end === end ? now : { start, end }));
    };
    measure();
    node.addEventListener('scroll', measure, { passive: true });
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    if (node.firstElementChild) observer.observe(node.firstElementChild);
    return () => {
      node.removeEventListener('scroll', measure);
      observer.disconnect();
    };
  }, [text]);
  const scrolls = cut.start || cut.end;
  const classes = [className, cut.start && 'is-cut-start', cut.end && 'is-cut-end'].filter(Boolean).join(' ');
  const tabStop = scrolls ? 0 : undefined;
  return <>
    <div className={frameClassName}>
      <div ref={box} id={id} className={classes} role="region" aria-label={label} tabIndex={tabStop}>
        {children}
      </div>
    </div>
    {scrolls && more}
  </>;
}
