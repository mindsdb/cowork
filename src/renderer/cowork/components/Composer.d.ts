import type { ReactNode } from 'react';

/* Hand-written types for the Composer.jsx props that TypeScript callers pass.
   Composer.jsx documents each prop; keep the two in step. */

/* A store of unsent text by surface, as useDraft reads and writes it. */
export interface ComposerDraftStore {
  get(key: string): string;
  set(key: string, text: string): void;
}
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
  /* Where the unsent text lives; the window's own draft store by default. */
  draftStore?: ComposerDraftStore;
  /* Told the text after each change, typed, pasted or placed, and once as the box mounts. */
  onValueChange?: (text: string) => void;
  hideMeta?: boolean;
  /* Leaves out the usage bar above the box, for a surface that doesn't spend the Cowork chat's usage (Factory's coordinator panel). */
  hideUsage?: boolean;
  /* Drawn in the toolbar in place of the model and effort pickers. */
  modelControl?: ReactNode;
  /* Words for a labeled primary button in Send's place; it follows `canSend` and runs `onSend`.
     Enter runs it only with text in the box. */
  sendLabel?: string | null;
  /* Puts `text` in the box each time `bump` changes past 0, and focuses it:
     in place of the draft, or after it on a line of its own with `append`. */
  prefill?: { text: string; bump: number; append?: boolean } | null;
}

export default function Composer(props: ComposerProps): ReactNode;
