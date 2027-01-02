/* An SVG whose width and height are both relative or absent has no intrinsic
   size, so an image of it shows at 0x0 in a shrink-to-fit box and reports the
   300x150 default. Mermaid's responsive output and `mmdc` exports carry a
   viewBox and width="100%". These helpers set the width and height from the
   viewBox. Parsing as image/svg+xml runs no script and loads nothing, so they
   are safe on a page's own files as well as inside the Mermaid sandbox. */

const relativeSize = (value: string | null) => !value || value === 'auto' || value.endsWith('%');

/** Sets an SVG root's width and height from its viewBox when both are relative or absent. True when it changed the root. */
export function setIntrinsicSize(root: Element): boolean {
  if (!relativeSize(root.getAttribute('width')) || !relativeSize(root.getAttribute('height'))) return false;
  const box = root.getAttribute('viewBox')?.trim().split(/[\s,]+/).map(Number);
  if (box?.length !== 4 || !box.every(Number.isFinite) || box[2] <= 0 || box[3] <= 0) return false;
  root.setAttribute('width', String(box[2]));
  root.setAttribute('height', String(box[3]));
  return true;
}

/** The markup with its intrinsic size set, or unchanged when it does not parse as SVG or needs no size. */
export function withIntrinsicSize(markup: string): string {
  const parsed = new DOMParser().parseFromString(markup, 'image/svg+xml');
  const root = parsed.documentElement;
  if (root?.localName !== 'svg' || parsed.getElementsByTagName('parsererror').length > 0) return markup;
  return setIntrinsicSize(root) ? new XMLSerializer().serializeToString(root) : markup;
}
