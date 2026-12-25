import type { Root as HastRoot } from 'hast';
import type { Schema } from 'hast-util-sanitize';
import type { Root as MdastRoot } from 'mdast';
import type { KatexOptions } from 'katex';
import type { PluggableList } from 'unified';

/* A `project-file:<name>` link: a plain file name at the root of the page's project. */
export interface ProjectFileHref {
  name: string;
}

/* Parents whose children are blocks, where a comment on its own line sits. */
export const FLOW_PARENTS: ReadonlySet<string>;
/* The blocks a link to a line can land on, and a highlight can hold. */
export const LINE_TAGS: ReadonlySet<string>;
export const sanitizeSchema: Schema;
export const KATEX_OPTIONS: Readonly<Pick<KatexOptions, 'trust' | 'maxSize' | 'maxExpand' | 'errorColor'>>;

/**
 * Rewrites `\(…\)`, `\[…\]` and pandoc-guarded `$…$` math into the `$$…$$`
 * form the renderer parses. Anything that is not a non-empty string comes
 * back unchanged. `keepLines` moves no text to another line.
 */
export function normalizeMathDelimiters<T>(text: T, options?: { keepLines?: boolean }): T;
export function remarkHtmlComments(): (tree: MdastRoot) => void;
export function rehypeSourceLines(): (tree: HastRoot) => void;
export function rehypeLineLabels(options?: { labels?: ReadonlyMap<number, string> | null }): (tree: HastRoot) => void;
export function rehypeStandaloneImages(): (tree: HastRoot) => void;
/* The reader's rehype plugins, which run right after the sanitizer. */
export function readerPlugins(lineLabels?: ReadonlyMap<number, string> | null, asWritten?: boolean): PluggableList;
export function isProjectFileHref(href: unknown): href is string;
export function parseProjectFileHref(href: unknown): ProjectFileHref | null;
