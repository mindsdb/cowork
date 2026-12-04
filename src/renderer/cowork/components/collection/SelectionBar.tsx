// The bar a collection shows in select mode (ENG-4937):
//
//   [☐] 3 selected · Clear  ……………  [Move to project] [Delete] [Done]
//
// The box selects every item shown, or clears when all are; it reads
// indeterminate while only some are. Actions get the selected ids; an action
// with nothing selected is disabled rather than hidden, so the bar keeps its
// shape. It sticks to the top of the page's scroll area, so it stays in reach
// while the person scrolls a long list. Pages pass their margins in
// `className`, matching the list below it.

import type { ReactNode } from 'react';
import Button from '../ui/Button';
import { Checkbox } from '../ui/Checkbox';
import { cn } from '../../lib/cn';
import { useTranslation } from '../../../lib/i18n';
import { selectionState } from './useSelection';
import type { Selection } from './useSelection';

export interface SelectionAction {
  id: string;
  label: ReactNode;
  icon?: ReactNode;
  tone?: 'default' | 'danger';
  onClick: (ids: string[]) => void;
}

export interface SelectionBarProps {
  selection: Selection;
  actions: SelectionAction[];
  className?: string;
}

export function SelectionBar({ selection, actions, className }: SelectionBarProps) {
  const { t } = useTranslation('shell');
  const state = selectionState(selection.count, selection.total);
  const none = selection.count === 0;
  return (
    <div
      role="toolbar"
      aria-label={t('ui.selection.toolbar')}
      className={cn(
        'sticky top-0 z-20 flex flex-wrap items-center gap-2 rounded-card border border-solid border-line bg-surface px-3 py-2',
        '[box-shadow:var(--shadow-sm,0_1px_2px_rgba(0,0,0,0.06))]',
        className,
      )}
    >
      <Checkbox
        size="sm"
        checked={state === 'all'}
        indeterminate={state === 'some'}
        disabled={selection.total === 0}
        onCheckedChange={() => selection.toggleAll()}
        aria-label={state === 'all' ? t('ui.selection.clearAll') : t('ui.selection.selectAll')}
      />
      <span className="font-body text-sm text-ink" aria-live="polite">
        {t('ui.selection.count', { count: selection.count })}
      </span>
      {!none && (
        <Button size="xs" variant="subtle" onClick={selection.clear}>{t('ui.selection.clear')}</Button>
      )}
      <span className="flex-1" />
      {actions.map((action) => (
        <Button
          key={action.id}
          size="sm"
          variant={action.tone === 'danger' ? 'danger' : 'default'}
          disabled={none}
          onClick={() => action.onClick(selection.ids)}
        >
          {action.icon}{action.label}
        </Button>
      ))}
      <Button size="sm" variant="subtle" onClick={selection.stop}>{t('ui.selection.done')}</Button>
    </div>
  );
}

/** The toolbar's Select button, which turns select mode on and off. */
export function SelectToggle({ selection, disabled }: { selection: Selection; disabled?: boolean }) {
  const { t } = useTranslation('shell');
  return (
    <Button
      size="sm"
      variant={selection.active ? 'tinted' : 'subtle'}
      aria-pressed={selection.active}
      disabled={disabled}
      onClick={selection.toggleActive}
    >
      {t('ui.selection.select')}
    </Button>
  );
}
