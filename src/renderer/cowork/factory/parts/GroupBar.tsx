/*
 * The group bar over a list's group: a full-width button with the caret, the
 * group's state dot, its name and its count. With every row shown the count is
 * the total, "3"; with a filter hiding some it is "1 / 3", the rows it shows
 * out of all of them, which a screen reader hears as words, "1 of 3 shown". A press folds or unfolds the group, and the caret turns
 * while it is folded. `controls` is the id of the element that holds the
 * group's rows.
 *
 * useGroupFolds keeps which groups are folded in the list's own state, so a
 * fold lasts until the list unmounts. Every group can fold.
 */
import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import { Icon } from '../../components/ui/Icon';
import { StateDot, type DotState } from './StateDot';
import './parts.css';

export interface GroupBarProps {
  state: DotState;
  name: string;
  shown: number;
  total: number;
  folded: boolean;
  onToggle: () => void;
  controls: string;
}

export function GroupBar({ state, name, shown, total, folded, onToggle, controls }: GroupBarProps) {
  const { t } = useTranslation('factory');
  return (
    <button type="button" className="factory-group-bar" aria-expanded={!folded} aria-controls={controls} onClick={onToggle}>
      <Icon of={ChevronDown} size={14} className="factory-group-bar__caret" />
      <StateDot state={state} />
      <span className="factory-group-bar__name">{name}</span>{' '}
      {shown === total
        ? <span className="factory-group-bar__count">{t('parts.group.total', { total })}</span>
        : <><span className="factory-group-bar__count" aria-hidden="true">{t('parts.group.count', { shown, total })}</span>
          <span className="sr-only">{t('parts.group.countLabel', { shown, total })}</span></>}
    </button>
  );
}

export interface GroupFolds<K extends string> {
  isFolded: (key: K) => boolean;
  toggle: (key: K) => void;
}

export function useGroupFolds<K extends string>(): GroupFolds<K> {
  const [folded, setFolded] = useState<ReadonlySet<K>>(() => new Set());
  return {
    isFolded: key => folded.has(key),
    toggle: key => setFolded(previous => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    }),
  };
}
