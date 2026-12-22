import type { ComponentType, ReactNode } from 'react';

/* A figure in a finished answer and where it came from, each source joined to
   its step (linkFigureSteps in lib/figureSources). */
export interface MarkdownFigureSource {
  tool_use_id: string;
  kind: 'query' | 'file' | 'web' | 'step';
  label: string;
  /* Relative to `project_id`, the project the turn ran in. */
  path: string | null;
  /* The files-store id of a file attached to the conversation; `path` is null then. */
  attachment_id: string | null;
  url: string | null;
  queries: string[];
  requests: string[];
  page: number | null;
  stepId: string | null;
  project_id: string | null;
}

export interface MarkdownFigure {
  start: number;
  end: number;
  text: string;
  origin: 'step' | 'question' | 'none' | 'earlier_answer';
  sources: MarkdownFigureSource[];
}

/** A reader control next to a span of the source, with its original rendered passage when it spans one block. */
export interface ReaderAnnotation {
  from: number;
  to: number;
  render: (original: ReactNode) => ReactNode;
}

export interface MarkdownContentProps {
  annotations?: readonly ReaderAnnotation[];
  text?: string;
  id?: string;
  complete?: boolean;
  conversationId?: string;
  dense?: boolean;
  /* 'steps' is a note in the steps list: the step rows' size and colour. */
  size?: 'default' | 'dense' | 'steps';
  variant?: string;
  enableForms?: boolean;
  enableCharts?: boolean;
  animateStreamingWords?: boolean;
  isAssistant?: boolean;
  softBreaks?: boolean;
  codeOverflowCue?: boolean;
  neutralizeLoopback?: boolean;
  /* The words the page would hide show as text: raw HTML, link reference definitions, footnotes and images as
     written, link targets and titles, code fence labels, every table cell, and no math, so dollar signs and a formula's words show. */
  asWritten?: boolean;
  /* Levels to move every heading down, to h6 at most. */
  headingShift?: number;
  figureSources?: MarkdownFigure[] | null;
  onOpenFigureStep?: ((stepId: string) => void) | null;
  onViewFigureFile?: ((source: MarkdownFigureSource) => void) | null;
  /* Loads an image from the document's own folder; null when its `src` may not load. */
  loadImage?: ((src: string) => Promise<Blob> | null) | null;
  /* The Library reader: the text parsed as written, each block's file line as
     `data-line`, charts and forms off, and images through LibraryImage, which
     loads them under a LibraryImageContext and shows their alt text without one. */
  reader?: boolean;
  /** The Library page whose headings and source lines offer a copyable address. */
  readerPageId?: string;
  /* Opens a `library:` link in the reader; without it such a link is inert. */
  onLibraryLink?: ((href: string) => void) | null;
  /* With `reader`, a label by line number, drawn in bold as a paragraph of its own before the block on that line. */
  lineLabels?: ReadonlyMap<number, string> | null;
}

export const MarkdownContent: ComponentType<MarkdownContentProps>;
export const MarkdownPlainText: ComponentType<{ children?: ReactNode }>;

/**
 * Rewrites `\(…\)`, `\[…\]` and pandoc-guarded `$…$` math into the `$$…$$`
 * form the renderer parses. Anything that is not a non-empty string comes
 * back unchanged.
 */
export function _normalizeMathDelimiters<T>(text: T): T;
