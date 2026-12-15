/*
 * A card in a page's right panel, such as the work item page's Properties or
 * a Library page's Comments and notes: a title that folds the card from its
 * caret, an optional muted count after it, an optional action at the head's
 * end, and the card's body. With a `countLabel`, a screen reader reads the
 * count by it, "Findings 4 pages", rather than the bare number.
 */
import { useId, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { Icon } from '../../components/ui/Icon';
import './parts.css';

export interface PanelCardProps {
  title: string;
  /* A muted count after the title, such as the Library page's notes. */
  count?: number;
  /* What the count counts, for a screen reader: "4 pages". */
  countLabel?: string;
  action?: ReactNode;
  /* The fold, when the page holds it: Properties unfolds for P and D. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}

export function PanelCard({ title, count, countLabel, action, open: held, onOpenChange, children }: PanelCardProps) {
  const [own, setOwn] = useState(true);
  const open = held ?? own;
  const setOpen = onOpenChange ?? setOwn;
  const id = useId();
  /* A group, not a region: the panel is the landmark, and the Description
     card's text is its own region. */
  return <section role="group" className="factory-panel-card" aria-labelledby={id + 'title'}>
    <div className="factory-panel-card__head">
      <button type="button" className="factory-panel-card__toggle" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <Icon of={ChevronDown} size={14} className="factory-panel-card__caret" />
        <b id={id + 'title'}>{title}</b>
        {count !== undefined && <span className="factory-panel-card__count" aria-hidden={countLabel ? true : undefined}>{count}</span>}
        {count !== undefined && countLabel && <span className="sr-only">{' ' + countLabel}</span>}
      </button>
      {action}
    </div>
    <div id={id} hidden={!open} className="factory-panel-card__body">{children}</div>
  </section>;
}
