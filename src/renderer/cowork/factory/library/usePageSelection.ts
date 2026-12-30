import { useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { holdsCommand } from '../../lib/shortcutLabel';
import { selectedAmong, toggleId } from '../../components/collection/useSelection';

export function usePageSelection(ids: string[], epoch: number | undefined) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const anchor = useRef<string | null>(null);
  const shown = selectedAmong(selected, ids);
  const [lastEpoch, setLastEpoch] = useState(epoch);
  if (epoch !== lastEpoch) {
    setLastEpoch(epoch);
    setSelected(new Set());
  } else if (shown.length !== selected.size) setSelected(new Set(shown));

  useLayoutEffect(() => { anchor.current = null; }, [epoch]);
  useLayoutEffect(() => {
    if (anchor.current && !ids.includes(anchor.current)) anchor.current = null;
  }, [ids]);

  function clear() {
    anchor.current = null;
    setSelected(new Set());
  }
  function toggle(id: string) {
    anchor.current = id;
    setSelected(previous => toggleId(previous, id));
  }
  function rememberAnchor(event: MouseEvent<HTMLElement>) {
    if (!event.shiftKey || anchor.current) return;
    const previous = document.activeElement?.closest<HTMLElement>('[data-page-id]');
    if (previous?.dataset.pageId && event.currentTarget.contains(previous)) anchor.current = previous.dataset.pageId;
  }
  function click(event: MouseEvent<HTMLElement>, id: string) {
    if (!event.shiftKey && !holdsCommand(event)) {
      anchor.current = id;
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (event.shiftKey) {
      const start = anchor.current && ids.includes(anchor.current) ? anchor.current : id;
      const left = ids.indexOf(start);
      const right = ids.indexOf(id);
      setSelected(new Set(ids.slice(Math.min(left, right), Math.max(left, right) + 1)));
      anchor.current = start;
    } else toggle(id);
    event.currentTarget.focus();
  }
  return { ids: shown, selected, click, toggle, clear, rememberAnchor };
}
