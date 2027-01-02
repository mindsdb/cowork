/*
 * A work item's priority mark: the red "!" square for Urgent, three lit bars
 * for High, two for Medium, one for Low, and three dots, "···", for No
 * priority. The Work items rows and the selection bar's Priority menu both
 * draw it, so the level a user picks looks like the mark on the row.
 */
import type { WorkItem } from '../workItems';
import './PriorityMark.css';

/* With a label, the mark names its level to a screen reader. Without one, the
   word beside it does, and the mark is hidden. */
export function PriorityMark({ priority, label }: { priority: WorkItem['priority']; label?: string }) {
  return <span className="factory-work-priority" data-priority={priority}
    role={label ? 'img' : undefined} aria-label={label} title={label} aria-hidden={label ? undefined : true}>
    {priority === 0 ? '···' : priority === 1 ? '!' : <><i /><i /><i /></>}
  </span>;
}
