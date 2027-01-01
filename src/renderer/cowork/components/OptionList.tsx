// OptionList — the answers to a question the agent asks, in chat and Code Mode.
//
// Deliberately NOT role="radiogroup": that contract promises arrow keys with a
// roving tabindex, which these plain tab-stop buttons don't implement, and a
// half-kept promise reads worse to a screen reader than an honest toggle group.

import type { KeyboardEvent } from 'react';
import { Check } from 'lucide-react';
import { Icon } from './ui/Icon';
import { cn } from '../lib/cn';

export interface AnswerOption {
  value: string;
  label?: string;
  detail?: string | null;
}

export default function OptionList({ options, selected, many = false, disabled = false, labelledBy, onPick }: {
  options: AnswerOption[];
  selected: readonly string[];
  /** Pick several: the options are checkboxes. */
  many?: boolean;
  disabled?: boolean;
  labelledBy: string;
  onPick: (value: string) => void;
}) {
  // 1–9 pick an option while focus is in the options (never from the
  // composer, so typing a reply can't answer by accident).
  const pickByNumber = (e: KeyboardEvent) => {
    if (disabled || e.metaKey || e.ctrlKey || e.altKey) return;
    const n = Number(e.key);
    const option = Number.isInteger(n) && n >= 1 && n <= 9 ? options[n - 1] : null;
    if (!option) return;
    e.preventDefault();
    onPick(option.value);
  };
  return (
    <div
      className="-mx-2 flex flex-col"
      role="group"
      aria-labelledby={labelledBy}
    >
      {options.map((option, index) => {
        const on = selected.includes(option.value);
        return (
          <button
            key={`${index}:${option.value}`}
            type="button"
            disabled={disabled}
            data-chosen={on ? 'true' : 'false'}
            aria-pressed={on}
            onClick={() => onPick(option.value)}
            onKeyDown={pickByNumber}
            // Hover is `enabled:` only and the cursor resets when disabled, or
            // a held list still looks live. Only unselected options dim.
            className={cn(
              'flex w-full items-start gap-3 rounded-lg border-0 px-2 py-1.5 text-left font-body text-sm text-ink transition-colors disabled:cursor-default',
              on ? 'bg-accent-bg font-medium' : 'bg-transparent enabled:hover:bg-surface-2 disabled:opacity-60',
            )}
          >
            {/* The number is the key that picks it; a pick-several option is a checkbox. */}
            <span
              aria-hidden
              className={cn(
                'mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center text-xs',
                many && 'box-border rounded border border-solid',
                on ? 'border-accent text-accent' : 'border-line-2 text-ink-4',
              )}
            >
              {on ? <Icon of={Check} size={many ? 12 : 14} /> : !many && index < 9 ? index + 1 : null}
            </span>
            <span className="flex min-w-0 flex-col [overflow-wrap:anywhere]">
              <span>{option.label || option.value}</span>
              {option.detail ? <span className="text-xs font-normal text-ink-3">{option.detail}</span> : null}
            </span>
          </button>
        );
      })}
    </div>
  );
}
