import type { JSX } from 'react';

/** The live frame of an inline or widget artifact (ArtifactInlinePreview.jsx). */
export function ArtifactInlinePreview(props: {
  artifact: object;
  title?: string;
  revisionId?: string;
  onSubmit?: ((artifact: object, submission: { state: unknown; message: string }) => void) | null;
  onView?: (() => void) | null;
  /** The most the frame grows to (default INLINE_MAX_HEIGHT); a floating widget lets it grow. */
  maxHeight?: number;
}): JSX.Element;
export function clampInlineHeight(content: unknown, most?: number): number | null;
export const INLINE_MIN_HEIGHT: number;
export const INLINE_MAX_HEIGHT: number;
export const INLINE_SANDBOX: string;
