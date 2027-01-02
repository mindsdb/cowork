import { useId, useState, type FocusEvent, type KeyboardEvent } from 'react';
import { WORK_KINDS, type WorkKind } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import { cn } from '../../lib/cn';
import Ico from '../../components/Icons';
import { badgeVariants } from '../../components/ui/Badge';
import Select from '../../components/ui/Select';
import { flowFor } from '../flow';
import { ChipIcon } from '../parts/Chip';
import { ChecklistGlyph } from '../parts/glyphs';
import { WORK_KIND_ICONS } from '../parts/kindIcons';

const CHIP_CLASS = cn(badgeVariants({ shape: 'chip' }), 'factory-start__kind-choice px-[6px] leading-normal');
const CHIPS: readonly (WorkKind | null)[] = [null, 'feature', 'small_fix', 'debug', 'pr_review', 'security', 'general'];
const MORE_KINDS = WORK_KINDS.filter(kind => !CHIPS.includes(kind));

interface StartKindPickerProps {
  kind: WorkKind | null;
  /* `stepped` says an arrow key reached the kind, so the next key may pass it. */
  onChange: (kind: WorkKind | null, stepped: boolean) => void;
  /* Focus left the kinds, so the kind the arrows stopped on is the pick. */
  onLeave: () => void;
  onOpenSkills?: () => void;
  disabled: boolean;
}

export function StartKindPicker({ kind, onChange, onLeave, onOpenSkills, disabled }: StartKindPickerProps) {
  const { t } = useTranslation('factory');
  const { t: writer } = useTranslation('factoryLibrary');
  const heading = useId();
  const [moreFocused, setMoreFocused] = useState(false);
  const fromMenu = kind !== null && MORE_KINDS.includes(kind);
  const moreLabel = fromMenu ? t('startBox.kindLabels.' + kind) : t('startBox.moreKinds');
  const agents = (value: WorkKind) => flowFor(value).map(agent => writer('writers.' + agent)).join(' → ');

  /* One Tab stop. Reaching More gives it focus without changing the draft.
     Leave the open listbox's keys to Select, including Escape. */
  function move(event: KeyboardEvent<HTMLDivElement>) {
    if (disabled || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const target = event.target;
    if (!(target instanceof HTMLButtonElement) || target.getAttribute('aria-expanded') === 'true') return;
    const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
    const index = buttons.indexOf(target);
    if (index < 0) return;
    event.preventDefault();
    event.stopPropagation();
    const next = (index + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next].focus();
    if (next < CHIPS.length) onChange(CHIPS[next], true);
  }

  /* More's open menu holds the focus outside this group's element. */
  function leave(event: FocusEvent<HTMLDivElement>) {
    const group = event.currentTarget;
    if (!group.contains(event.relatedTarget) && !group.querySelector('[aria-expanded="true"]')) onLeave();
  }

  const chips = CHIPS.map(value => (
    <button key={value ?? 'plan'} type="button" className={CHIP_CLASS} disabled={disabled}
      aria-pressed={kind === value} tabIndex={kind === value && !moreFocused ? 0 : -1}
      title={value ? agents(value) : t('startBox.noKindLead')} onClick={() => onChange(value, false)}>
      <ChipIcon icon={value ? WORK_KIND_ICONS[value] : ChecklistGlyph} />
      {value ? t('startBox.kindLabels.' + value) : t('startBox.noKind')}
    </button>
  ));

  return (
    <div role="group" aria-labelledby={heading} className="factory-start__kinds" onKeyDownCapture={move} onBlurCapture={leave}>
      <span id={heading} className="factory-start__kind-question">{t('startBox.kindQuestion')}</span>
      {chips.slice(0, -1)}
      {/* Wrap the last chip with More so the menu never sits on a line by itself. */}
      <span className="factory-start__kind-pair">
        {chips.at(-1)}
        <Select variant="quiet" className={CHIP_CLASS} disabled={disabled}
          value={fromMenu ? kind : ''} placeholder={t('startBox.moreKinds')} ariaLabel={moreLabel}
          leading={fromMenu && <ChipIcon icon={WORK_KIND_ICONS[kind]} />} aria-current={fromMenu || undefined}
          tabIndex={fromMenu || moreFocused ? 0 : -1} onFocus={() => setMoreFocused(true)} onBlur={() => setMoreFocused(false)}
          menuWidth={340} menuMaxHeight={380} menuItemClassName="py-[6px] data-[highlighted]:text-ink"
          menuAlign="start" menuLabel={t('startBox.kind')}
          onValueChange={value => {
            if (value === 'edit-in-skills') return onOpenSkills?.();
            const picked = MORE_KINDS.find(entry => entry === value);
            if (picked) onChange(picked, false);
          }}
          options={[
            ...MORE_KINDS.map(value => ({
              value, label: t('startBox.kindLabels.' + value),
              meta: <span className="truncate">{agents(value)}</span>,
              textClassName: 'flex-none',
              metaClassName: 'flex-1 min-w-0 justify-end text-[11.5px] text-ink-3',
            })),
            ...(onOpenSkills ? [
              { separator: true, pinned: true },
              {
                value: 'edit-in-skills',
                icon: <span className="inline-flex text-accent">{Ico.cube(14)}</span>,
                label: <span className="text-accent">{t('startBox.editInSkills')}</span>,
                meta: t('startBox.forThisProject'),
                metaClassName: 'text-ink-3',
                pinned: true,
              },
            ] : []),
          ]} />
      </span>
    </div>
  );
}
