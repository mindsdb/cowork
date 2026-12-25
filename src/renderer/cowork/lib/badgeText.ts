/** A count as a badge shows it: the number, capped at 99+. */
export function badgeText(count: number): string {
  return count > 99 ? '99+' : String(count);
}
