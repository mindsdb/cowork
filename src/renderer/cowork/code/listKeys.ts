import type { KeyboardEvent } from 'react';

/** Arrow keys move, Enter or Tab chooses, Escape closes. Returns whether the key was used. */
export function handleListKey(event: KeyboardEvent, { count, index, onIndexChange, onChoose, onDismiss }: {
  count: number;
  index: number;
  onIndexChange: (index: number) => void;
  onChoose: (index: number) => void;
  onDismiss: () => void;
}): boolean {
  if (event.key === 'Escape') onDismiss();
  else if (!count || event.shiftKey) return false;
  else if (event.key === 'ArrowDown') onIndexChange((index + 1) % count);
  else if (event.key === 'ArrowUp') onIndexChange((index - 1 + count) % count);
  else if (event.key === 'Enter' || event.key === 'Tab') onChoose(index);
  else return false;
  event.preventDefault();
  return true;
}
