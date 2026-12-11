import type { ReactNode } from 'react';

/* Hand-written types for the Composer.jsx props that TypeScript callers pass.
   Composer.jsx documents each prop; keep the two in step. */
export interface ComposerProps {
  /* Told the trimmed text on Send. Never called while `canSend` refuses. */
  onSend?: (text: string) => unknown;
  placeholder?: string;
  /* Turns the box and Send off. */
  disabled?: boolean;
  /* Whether the draft can be sent; defaults to "has text". Refusing it turns
     Send off and leaves the box open for typing. */
  canSend?: ((text: string) => boolean) | null;
  /* The surface the unsent text belongs to, so a draft survives navigation. */
  draftKey?: string | null;
  hideMeta?: boolean;
  /* Leaves out the usage bar above the box, for a surface that doesn't spend the Cowork chat's usage (Factory's coordinator panel). */
  hideUsage?: boolean;
  /* Drawn in the toolbar in place of the model and effort pickers. */
  modelControl?: ReactNode;
}

export default function Composer(props: ComposerProps): ReactNode;
