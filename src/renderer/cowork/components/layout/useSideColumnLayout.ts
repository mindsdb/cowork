// How one chat's right-hand column is laid out, whichever item (a doc or an
// artifact) it shows. `expanded` drops when the column empties, not inside an
// item's close: a swap closes one item and opens the other in the same event,
// so the column never commits empty and keeps its expanded state.
import { useCallback, useState } from 'react';

/** `renamedFrom`: the id this chat had before the server gave it its own. */
export function useSideColumnLayout({ taskId, renamedFrom = null, occupied }: {
  taskId?: string | null;
  renamedFrom?: string | null;
  occupied: boolean;
}) {
  // null until the person drags the divider (docLayout holds the default).
  const [share, setShare] = useState<number | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [resizing, setResizing] = useState(false);
  const [seen, setSeen] = useState({ taskId, occupied });
  if (seen.taskId !== taskId || seen.occupied !== occupied) {
    setSeen({ taskId, occupied });
    const renamed = renamedFrom != null && renamedFrom === seen.taskId;
    if (seen.taskId !== taskId && !renamed) {
      setExpanded(false);
      setResizing(false);
    } else if (!occupied) {
      setExpanded(false);
    }
  }
  const toggleExpand = useCallback(() => setExpanded((v) => !v), []);
  return { share, setShare, expanded, setExpanded, toggleExpand, resizing, setResizing };
}
