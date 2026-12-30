import type { ComponentType, Context } from 'react';
import type { PagePassage } from './pagePassages';

type ResolvePassage = (line: number) => PagePassage | undefined;

/** A block parsed in isolation still copies an address in the editor's complete page. */
export const PassageDocument: Context<{ offset: number; resolve: ResolvePassage } | null>;

export const PassageControl: ComponentType<{
  pageId: string;
  line: number;
  heading?: boolean;
  label?: string;
  resolve: ResolvePassage;
  compact: boolean;
}>;
