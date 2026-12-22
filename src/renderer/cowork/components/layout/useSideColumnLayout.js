// How one chat's right-hand column is laid out, whichever item (a doc or an
// artifact) it shows. `expanded` drops when the column empties, not inside an
// item's close: a swap closes one item and opens the other in the same event,
// so the column never commits empty and keeps its expanded state.
import { useCallback, useState } from 'react';

export function useSideColumnLayout({ taskId, occupied }) {
  // null until the person drags the divider (docLayout holds the default).
  const [share, setShare] = useState(/** @type {number | null} */ (null));
  const [expanded, setExpanded] = useState(false);
  const [resizing, setResizing] = useState(false);
  const [seen, setSeen] = useState({ taskId, occupied });
  if (seen.taskId !== taskId || seen.occupied !== occupied) {
    setSeen({ taskId, occupied });
    if (seen.taskId !== taskId) {
      setExpanded(false);
      setResizing(false);
    } else if (!occupied) {
      setExpanded(false);
    }
  }
  const toggleExpand = useCallback(() => setExpanded((v) => !v), []);
  return { share, setShare, expanded, setExpanded, toggleExpand, resizing, setResizing };
}
