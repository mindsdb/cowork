import type { Context, ReactNode } from 'react';

import type { ProjectFileHref } from './readerPipeline';

export { isLibraryHref, libraryMarkdownAddress, parseLibraryHref, parseRelativeLibraryHref } from './libraryAddresses';
export { isProjectFileHref, parseProjectFileHref, readerPlugins } from './readerPipeline';
export type { ProjectFileHref } from './readerPipeline';
export type { LibraryHref, RelativeLibraryHref } from './libraryAddresses';

/* Draws a `project-file:` link as a file card. */
export type ProjectFileLinkRenderer = (link: ProjectFileHref) => ReactNode;

export const ProjectFileLinkContext: Context<ProjectFileLinkRenderer | null>;

export function readerLinkKind(href: string, pageId?: string, holdsImage?: boolean): 'library' | 'external' | null;
export function openMarkdownHref(href: string): void;
export function ProjectFileLink(props: { href: string; children: ReactNode }): ReactNode;
