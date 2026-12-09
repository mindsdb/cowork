import type { Context, ReactNode } from 'react';

export { isLibraryHref, libraryMarkdownAddress, parseLibraryHref, parseRelativeLibraryHref } from './libraryAddresses';
export type { LibraryHref, RelativeLibraryHref } from './libraryAddresses';

/* A `project-file:<name>` link: a plain file name at the root of the page's project. */
export interface ProjectFileHref {
  name: string;
}

/* Draws a `project-file:` link as a file card. */
export type ProjectFileLinkRenderer = (link: ProjectFileHref) => ReactNode;

export function isProjectFileHref(href: unknown): href is string;
export function parseProjectFileHref(href: unknown): ProjectFileHref | null;
export const ProjectFileLinkContext: Context<ProjectFileLinkRenderer | null>;
