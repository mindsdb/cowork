/*
 * The group bar over a list's group: the caret, the group's lead (its state
 * dot, or an icon such as a project's folder, or nothing), its name and its
 * count. With every row shown the count is the total, "3"; with a filter
 * hiding some it is "1 / 3", the rows it shows out of all of them, which a
 * screen reader hears as words, "1 of 3 shown". The caret turns while the
 * group is folded. `controls` is the id of the element that holds the
 * group's rows.
 *
 * With no link, the whole bar is one button that folds or unfolds the group.
 * With a link, as a Library group's work item has, the caret alone is the
 * fold button, named for the group and its count as the whole bar is, and
 * the name with a 12px arrow after it is a second button that opens the
 * link's target. The arrow shows muted at rest; on hover the name underlines
 * and the arrow brightens.
 *
 * With a status, the bar shows those words in the count's place, such as a
 * work item's "Needs you" on the Agents list, and a screen reader hears them
 * after the group's name. A status can also give the bar's right end
 * something to draw, such as a work item's step marks.
 *
 * A linked bar can end in an action a person presses, such as the Agents
 * list's "+" on a work item. A bar with no link is one button, which can
 * hold no other, so it takes no action.
 *
 * useGroupFolds keeps which groups are folded in the list's own state, so a
 * fold lasts until the list unmounts, or until its scope changes, such as
 * the Library's shown pill. Every group can fold.
 */
import { useState, type ReactNode } from 'react';
import { ArrowUpRight, ChevronDown, type LucideIcon } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import { Icon } from '../../components/ui/Icon';
import { cn } from '../../lib/cn';
import { StateDot, type DotState } from './StateDot';
import './parts.css';

/* What the bar's name opens, and the words a screen reader hears for it,
   such as "Open the work item Fix login". */
export interface GroupBarLink {
  onOpen: () => void;
  label: string;
}

/* The words a bar shows in its count's place. `attention` draws them in the
   warning ink, as a work item that waits on the user reads. `end` is drawn
   at the bar's right end; on a bar with no link it sits inside the fold
   button, so it holds nothing a person can press. */
export interface GroupBarStatus {
  text: string;
  attention?: boolean;
  end?: ReactNode;
}

export interface GroupBarProps {
  /* The group's state dot. Ignored when `icon` is set. */
  state?: DotState;
  /* A 14px icon in the dot's place. */
  icon?: LucideIcon;
  name: string;
  shown: number;
  total: number;
  folded: boolean;
  onToggle: () => void;
  controls: string;
  link?: GroupBarLink;
  /* Shown in the count's place. */
  status?: GroupBarStatus;
  /* Drawn at the right end of a linked bar, after the status. */
  action?: ReactNode;
}

function GroupCount({ shown, total }: { shown: number; total: number }) {
  const { t } = useTranslation('factory');
  return shown === total
    ? <span className="factory-group-bar__count">{t('parts.group.total', { total })}</span>
    : <><span className="factory-group-bar__count" aria-hidden="true">{t('parts.group.count', { shown, total })}</span>
      <span className="sr-only">{t('parts.group.countLabel', { shown, total })}</span></>;
}

export function GroupBar({ state, icon, name, shown, total, folded, onToggle, controls, link, status, action }: GroupBarProps) {
  const { t } = useTranslation('factory');
  /* The count as a screen reader hears it, "3" or "1 of 3 shown", or the
     status in its place. */
  const countWords = status ? status.text
    : shown === total ? t('parts.group.total', { total }) : t('parts.group.countLabel', { shown, total });
  const tail = status
    ? <>
      <span className={cn('factory-group-bar__status', status.attention && 'factory-group-bar__status--attention')}>{status.text}</span>
      {status.end && <span className="factory-group-bar__end">{status.end}</span>}
    </>
    : <GroupCount shown={shown} total={total} />;
  const caret = <Icon of={ChevronDown} size={14} className="factory-group-bar__caret" />;
  const lead: ReactNode = icon ? <Icon of={icon} size={14} className="factory-group-bar__icon" />
    : state ? <StateDot state={state} /> : null;
  if (!link) {
    return (
      <button type="button" className="factory-group-bar" aria-expanded={!folded} aria-controls={controls} onClick={onToggle}>
        {caret}
        {lead}
        <span className="factory-group-bar__name">{name}</span>{' '}
        {tail}
      </button>
    );
  }
  return (
    <div className="factory-group-bar factory-group-bar--linked">
      <button type="button" className="factory-group-bar__fold" aria-expanded={!folded} aria-controls={controls}
        aria-label={name + ' ' + countWords} onClick={onToggle}>
        {caret}
      </button>
      {lead}
      <button type="button" className="factory-group-bar__link" aria-label={link.label} onClick={link.onOpen}>
        <span className="factory-group-bar__name">{name}</span>
        <Icon of={ArrowUpRight} size={12} className="factory-group-bar__arrow" />
      </button>{' '}
      {tail}
      {action && <span className="factory-group-bar__action">{action}</span>}
    </div>
  );
}

export interface GroupFolds<K extends string> {
  isFolded: (key: K) => boolean;
  toggle: (key: K) => void;
}

/* `scope` names the view the folds belong to: once it changes, every group
   shows unfolded again. */
export function useGroupFolds<K extends string>(scope = ''): GroupFolds<K> {
  const [folds, setFolds] = useState<{ scope: string; folded: ReadonlySet<K> }>(() => ({ scope, folded: new Set() }));
  const folded = folds.scope === scope ? folds.folded : new Set<K>();
  return {
    isFolded: key => folded.has(key),
    toggle: key => setFolds(previous => {
      const next = new Set(previous.scope === scope ? previous.folded : []);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return { scope, folded: next };
    }),
  };
}
