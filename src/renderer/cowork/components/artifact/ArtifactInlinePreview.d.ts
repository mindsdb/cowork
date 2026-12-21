import type { JSX } from 'react';

/** The live frame of an inline or widget artifact (ArtifactInlinePreview.jsx). */
export function ArtifactInlinePreview(props: {
  artifact: object;
  title?: string;
  revisionId?: string;
  onSubmit?: ((artifact: object, submission: { state: unknown; message: string }) => void) | null;
  onView?: (() => void) | null;
}): JSX.Element;
export function clampInlineHeight(content: unknown): number | null;
export const INLINE_MIN_HEIGHT: number;
export const INLINE_MAX_HEIGHT: number;
export const INLINE_SANDBOX: string;
