// Search input for collection toolbars: `<Input>` with a leading magnifier and
// a trailing shortcut hint (⌘K, or Ctrl+K off a Mac, by default; pass "" or null to hide it, e.g.
// when the page doesn't wire `useCollectionShortcut`). Width flexes within
// FilterRow's flex container; pass a custom `placeholder` per view.

import type { Ref } from 'react';
import Ico from '../Icons';
import { Input } from '../ui/Input';
import { Kbd } from '../ui/Kbd';
import { shortcut as shortcutHint } from '../../lib/shortcutLabel';
import { useTranslation } from '../../../lib/i18n';

export interface SearchInputProps {
  value: string;
  onChange: (value: string) => void;
  inputRef?: Ref<HTMLInputElement>;
  placeholder?: string;
  ariaLabel?: string;
  /** Shortcut hint; "" or null hides it. */
  shortcut?: string | null;
  disabled?: boolean;
}

export function SearchInput({
  value,
  onChange,
  inputRef,
  placeholder: placeholderProp,
  ariaLabel: ariaLabelProp,
  shortcut = shortcutHint('K'),
  disabled,
}: SearchInputProps) {
  const { t } = useTranslation('library');
  const placeholder = placeholderProp ?? t('collection.search');
  const ariaLabel = ariaLabelProp ?? placeholder;
  return (
    <Input
      ref={inputRef}
      type="text"
      aria-label={ariaLabel}
      value={value || ''}
      onChange={(next) => onChange?.(next)}
      placeholder={placeholder}
      disabled={disabled}
      leading={Ico.search(14)}
      trailing={shortcut && <Kbd>{shortcut}</Kbd>}
      wrapperClassName="flex-[0_1_320px] min-w-[220px] max-sm:basis-full max-sm:min-w-0 max-sm:min-h-11 max-sm:[&>span:has(kbd)]:hidden"
    />
  );
}
