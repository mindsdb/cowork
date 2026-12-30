import { type ClassValue, clsx } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

// tailwind-merge only knows Tailwind's own font-size names, so it would read
// our off-scale text-13 as a text colour and drop it next to text-ink.
const twMerge = extendTailwindMerge({
  extend: { classGroups: { 'font-size': [{ text: ['13'] }] } },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
