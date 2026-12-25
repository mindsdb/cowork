import { setIntrinsicSize } from '../svgIntrinsicSize';

/* Mermaid's responsive SVGs have a viewBox and width="100%". Set intrinsic
   dimensions inside the sandbox so a standalone image keeps its intended size
   when the reader has room. */
export function prepareMermaidImage(markup: string): { svg: string; alt: string } {
  const root = new DOMParser().parseFromString(markup, 'image/svg+xml').documentElement;
  if (root.localName !== 'svg') throw new Error('Mermaid returned invalid SVG');

  const alt = Array.from(root.children)
    .filter(child => child.localName === 'title' || child.localName === 'desc')
    .map(child => child.textContent?.trim())
    .filter(Boolean)
    .join(' ');
  return { svg: setIntrinsicSize(root) ? new XMLSerializer().serializeToString(root) : markup, alt };
}
