/** Where an arrow, Home or End key moves from tab `index` of `count`; null for any other key. */
export function tabKeyTarget(key: string, index: number, count: number, vertical: boolean) {
  if (key === (vertical ? 'ArrowUp' : 'ArrowLeft')) return (index - 1 + count) % count;
  if (key === (vertical ? 'ArrowDown' : 'ArrowRight')) return (index + 1) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return null;
}
