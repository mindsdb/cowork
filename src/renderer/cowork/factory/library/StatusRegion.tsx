import { Component, Fragment, useCallback, useEffect, useState, type ReactNode } from 'react';

/* One line of a status region, with the key that names it from render to
   render. */
export interface StatusLine {
  key: string;
  line: ReactNode;
}

/* The keys of the lines a region showed. */
export type ShownLines = ReadonlySet<string>;

/* The lines an earlier mount of a region showed, and how the region records
   the ones it shows, for a region that mounts again with lines it already
   showed. */
export interface StatusMemory {
  shown: ShownLines;
  onShown: (keys: readonly string[]) => void;
}

/* The place on screen of the text a region stands over. */
export interface TextPlace {
  /* Takes note of the place, before the page changes. */
  note: () => void;
  /* Puts the text back there. */
  putBack: () => void;
}

interface StatusRegionProps {
  /* Applies while the region shows lines. */
  className?: string;
  /* Lays the lines out in a box of their own inside the region, such as a
     grid with gaps between them. */
  linesClassName?: string;
  lines: readonly StatusLine[];
  /* Without it, the region keeps its own record for as long as it is
     mounted. */
  memory?: StatusMemory;
  /* For a region over an editor, whose text keeps its place on screen as the
     region's lines come and go. */
  place?: TextPlace;
}

/* Keeps the place of the text under a region through each change of the
   region's lines. Only a class hears from React right before a change
   reaches the page, when the text's place can still be read. */
class LinesOverText extends Component<{ shown: string; place: TextPlace; children: ReactNode }> {
  getSnapshotBeforeUpdate(before: LinesOverText['props']): null {
    if (before.shown !== this.props.shown) before.place.note();
    return null;
  }

  componentDidUpdate(before: LinesOverText['props']): void {
    if (before.shown !== this.props.shown) this.props.place.putBack();
  }

  render(): ReactNode {
    return this.props.children;
  }
}

function withKeys(shown: ShownLines, keys: readonly string[]): ShownLines {
  return new Set([...shown, ...keys]);
}

/*
 * A role=status region whose new lines arrive at least one painted frame
 * after the region is in the page. A screen reader reads the changes of a
 * live region, not what the region mounts with, and Chromium updates its
 * accessibility tree once a frame. A region that took its line in the frame
 * it mounted in, as one does when it mounts after a save's answer, would
 * show the line with nothing read. So each line the region hasn't shown
 * waits two animation frames, and a line it showed, such as Read's line when
 * the page's header moves and mounts the region again, comes back at once
 * and silently. The region is not atomic: a new line is read alone, not with
 * the lines already in it.
 */
export function StatusRegion({ className, linesClassName, lines, memory, place }: StatusRegionProps) {
  const [own, setOwn] = useState<ShownLines>(() => new Set());
  const keepOwn = useCallback((keys: readonly string[]) => setOwn(shown => withKeys(shown, keys)), []);
  const shown = memory?.shown ?? own;
  const record = memory?.onShown ?? keepOwn;
  const waiting = lines.filter(({ key }) => !shown.has(key)).map(({ key }) => key).join('\n');
  useEffect(() => {
    if (!waiting) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => record(waiting.split('\n')));
    });
    return () => cancelAnimationFrame(frame);
  }, [waiting, record]);
  const visible = lines.filter(({ key }) => shown.has(key));
  const shownLines = visible.map(({ key, line }) => <Fragment key={key}>{line}</Fragment>);
  const region = <div role="status" aria-atomic="false" className={visible.length ? className : undefined}>
    {visible.length > 0 && (linesClassName ? <div className={linesClassName}>{shownLines}</div> : shownLines)}
  </div>;
  return place ? <LinesOverText shown={visible.map(({ key }) => key).join('\n')} place={place}>{region}</LinesOverText> : region;
}
