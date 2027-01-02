/*
 * The filter bar: a 44px row under the pills row, its first chip on the main
 * column's 22px edge, which a screen shows only while a filter is set. It
 * holds the chips 6px apart, then the 28px "+" that opens the filter menu at
 * its property list, then "Clear" at the right end, which removes every
 * chip. The bar is a group named "Filters". A press on Clear or on a chip's ×
 * removes the button it lands on, so focus moves first: to "+" while other
 * chips stay, else to the funnel, since the screen hides the bar with the
 * last chip.
 *
 * A value chip is one 26px bordered chip, 7px round, on the panel surface,
 * cut into segments by its border color: the property's 12px icon and name,
 * the operator ("is" with one value, "is any of" with several), the values
 * joined by ", " with each value's icon, and a 26px × that removes it. The
 * values end in an ellipsis past 240px, and a press on them opens the filter
 * menu at that property's values. A flag chip, such as "Has PR", is its icon
 * and name and the ×.
 *
 * The bar opens the popover that FilterMenu renders, through the state of
 * useFilterMenu, so a screen places both with the same state and the same
 * FilterSet. FilterMenu.tsx shows the usage. While the filters can't change,
 * as while a saved view can't be read or saved, the screen passes
 * `disabled` to both: the bar keeps its chips and turns off "+", each chip's
 * values and ×, and Clear.
 */
import { useState } from 'react';
import { Plus, X } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { Icon } from '../../components/ui/Icon';
import {
  filterIsSet, type FilterMenuState, type FilterOption, type FilterProperty, type FilterSet, type ValueFilterProperty,
} from './FilterMenu';
import './parts.css';

export interface FilterBarProps extends Pick<FilterSet, 'properties' | 'onRemove' | 'onClear'> {
  menu: FilterMenuState;
  /* The filters can't change now, as while a saved view can't be read or saved. */
  disabled?: boolean;
}

export function FilterBar({ menu, properties, onRemove, onClear, disabled = false }: FilterBarProps) {
  const { t } = useTranslation('factory');
  const [add, setAdd] = useState<HTMLElement | null>(null);
  const set = properties.filter(filterIsSet);
  const remove = (propertyId: string) => {
    if (set.length > 1) add?.focus();
    else menu.focusFunnel();
    onRemove(propertyId);
  };
  const clear = () => {
    menu.focusFunnel();
    onClear();
  };
  return (
    <div className="factory-filter-bar" role="group" aria-label={t('parts.filter.filters')}>
      {set.map(property => (
        <FilterChip key={property.id} property={property} menu={menu} onRemove={remove} disabled={disabled} />
      ))}
      <Button ref={setAdd} icon variant="subtle" size="sm" aria-label={t('parts.filter.addFilter')}
        aria-haspopup="dialog" aria-expanded={menu.open && add !== null && menu.anchor === add} disabled={disabled}
        onClick={event => menu.show(event.currentTarget, null)}>
        <Icon of={Plus} size={14} />
      </Button>
      <Button variant="subtle" size="sm" className="ml-auto shrink-0" disabled={disabled} onClick={clear}>{t('parts.filter.clear')}</Button>
    </div>
  );
}

interface FilterChipProps {
  property: FilterProperty;
  menu: FilterMenuState;
  onRemove: (propertyId: string) => void;
  disabled: boolean;
}

function FilterChip({ property, menu, onRemove, disabled }: FilterChipProps) {
  const { t } = useTranslation('factory');
  return (
    <span className="factory-filter-chip">
      <span className="factory-filter-chip__segment">
        <Icon of={property.icon} size={12} className="factory-filter-chip__icon" />
        {property.label}
      </span>
      {property.kind === 'values' && <ChipValues property={property} menu={menu} disabled={disabled} />}
      <button type="button" className="factory-filter-chip__remove" aria-label={t('parts.filter.remove', { property: property.label })}
        disabled={disabled} onClick={() => onRemove(property.id)}>
        <Icon of={X} size={12} />
      </button>
    </span>
  );
}

/* The operator and the values. The values keep the order the screen checked
   them in, and a value no option names shows as itself. The values button
   carries the whole chip's words, "Kind is any of Small fix, Feature", so a
   screen reader that tabs onto it hears what it opens. */
function ChipValues({ property, menu, disabled }: { property: ValueFilterProperty; menu: FilterMenuState; disabled: boolean }) {
  const { t } = useTranslation('factory');
  const [button, setButton] = useState<HTMLButtonElement | null>(null);
  const open = menu.open && button !== null && menu.anchor === button;
  const values = property.selected.map((value): FilterOption => property.options.find(option => option.value === value) ?? { value, label: value, count: 0 });
  const operator = t(values.length > 1 ? 'parts.filter.isAnyOf' : 'parts.filter.is');
  return (
    <>
      <span className="factory-filter-chip__segment factory-filter-chip__operator">{operator}</span>
      <button ref={setButton} type="button" className="factory-filter-chip__segment factory-filter-chip__values"
        aria-label={`${property.label} ${operator} ${values.map(value => value.label).join(', ')}`}
        aria-haspopup="dialog" aria-expanded={open} disabled={disabled} onClick={event => menu.show(event.currentTarget, property.id)}>
        <span className="factory-filter-chip__values-text">
          {values.map((value, index) => (
            <span key={value.value}>
              {index > 0 && <span className="factory-filter-chip__sep">, </span>}
              <span className="factory-filter-chip__value">
                {value.icon && <span className="factory-filter-chip__value-icon" aria-hidden="true">{value.icon}</span>}
                {value.label}
              </span>
            </span>
          ))}
        </span>
      </button>
    </>
  );
}
