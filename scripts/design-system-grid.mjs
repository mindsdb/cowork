// Shared by Tailwind and the design-system check. One step is 4px.
// Zero resets a style and px is for hairlines.
export const grid = { 0: '0px', px: '1px' };
for (const step of [0.5, 1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10, 12, 16]) {
  grid[step] = `var(--space-${String(step).replace('.', '-')})`;
}
