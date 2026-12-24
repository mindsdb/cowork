type Revision = { id: string; number?: number };
type Revisions = {
  head?: Revision | null;
  live?: Revision | null;
  revisions?: readonly Revision[] | null;
};

const hasNumber = (value: number | undefined): value is number => Number.isFinite(value);

/**
 * How many saved revisions the published page is behind, or null when it
 * shows the head (or nothing is published). `revisions` is newest first, as
 * the workspace lists them; a live revision older than the list counts by
 * revision number.
 */
export function unpublishedChanges({ head, live, revisions }: Revisions) {
  if (!head?.id || !live?.id || head.id === live.id) return null;
  const index = Array.isArray(revisions) ? revisions.findIndex((item) => item?.id === live.id) : -1;
  const byNumber = hasNumber(head.number) && hasNumber(live.number) ? head.number - live.number : 0;
  const count = index > 0 ? index : byNumber;
  return { count: Math.max(count, 1), liveNumber: hasNumber(live.number) ? live.number : null };
}
