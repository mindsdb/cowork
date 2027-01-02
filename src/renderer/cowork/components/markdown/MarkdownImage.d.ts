/* Hand-written types for MarkdownImage.jsx. Only the members imported from
   TypeScript are declared: extend as TS callers need more of the surface. */

import type { ReactElement } from 'react';

/** An image shown as its alt text, in an inline `role="img"` span; nothing when the alt text is empty. */
export function ImageAlt(props: { alt?: string; title?: string; className?: string }): ReactElement | null;
