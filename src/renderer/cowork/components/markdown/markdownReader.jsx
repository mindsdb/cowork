/* The Library reader's additions to MarkdownContent, on only where a view
   passes `reader`: each block's source line as `data-line`, `library:` links
   that open in the reader, and images loaded from the page's own folder where
   the view provides a LibraryImageContext, and shown as their alt text where
   it doesn't. Chat and every other view never use them. The `project-file:`
   link here is drawn in every view: as a file card under a
   ProjectFileLinkContext renderer, and as inert text without one. */

import { createContext, createElement, useContext } from 'react';

import i18n from '../../../lib/i18n';
import { LibraryMermaid } from '../../factory/library/mermaid/LibraryMermaid';
import { InsideHeadingContext, InsideLinkContext, LibraryImage } from '../../factory/library/LibraryImage';
import { namesMarkdownFile, namesPageFile } from '../../factory/library/relativePage';
import { passageComponents } from './ReaderPassages';
import { isLibraryHref, parseLibraryHref, parseRelativeLibraryHref } from './libraryAddresses';
import { isSafeExternalHref } from './markdownLinks';
import { isProjectFileHref, LINE_TAGS, parseProjectFileHref } from './readerPipeline';
import { validateMermaidSource } from './utils';
export { openMarkdownHref } from './markdownLinks';
export { isProjectFileHref, parseProjectFileHref, readerPlugins } from './readerPipeline';
export { isLibraryHref, libraryMarkdownAddress, parseLibraryHref, parseRelativeLibraryHref } from './libraryAddresses';

const _LINK_CLASS = 'text-accent underline-offset-2 hover:underline focus-visible:underline '
  + 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent rounded-sm '
  + 'cursor-pointer border-0 bg-transparent p-0';

/* The reader's handler for `library:` links. MarkdownContent provides it, so a
   new handler reaches the links without remounting them. */
export const LibraryLinkContext = createContext(null);

/* Renders a `project-file:` link, called with its parsed { name }. The
   Library reader provides it for the verified attachment of the current page. What it returns keeps its element type, so a new
   renderer updates the cards in place instead of remounting them. */
export const ProjectFileLinkContext = createContext(null);

/* A link the reader doesn't follow: its text, with chat's hint on hover. */
function InertLink({ children }) {
  return <span title={i18n.t('markdown.linkBlocked', { ns: 'chat' })}>{children}</span>;
}

/* A `project-file:` link never becomes an <a>, so nothing hands the scheme to
   the OS. Without a renderer, or with a name that doesn't parse, it is inert
   text. */
export function ProjectFileLink({ href, children }) {
  const renderProjectFile = useContext(ProjectFileLinkContext);
  const link = parseProjectFileHref(href);
  const card = link && renderProjectFile?.(link);
  return card ?? <InertLink>{children}</InertLink>;
}

/* Whether the parsed link holds an image, at any depth. */
function holdsImage(node) {
  return Boolean(node?.children?.some((child) => child.tagName === 'img' || holdsImage(child)));
}

/* Shared with live preview. Only the page resolver can open a relative
   address. isSafeExternalHref alone also accepts relative paths. */
export function readerLinkKind(href, pageId, holdsImage = false) {
  if (isLibraryHref(href) || (href && !/^(?:[a-z][\w+.-]*:|\/\/)/i.test(href))) {
    const relative = parseRelativeLibraryHref(href);
    const namesPage = holdsImage ? namesMarkdownFile : namesPageFile;
    return parseLibraryHref(href, pageId) || (relative && namesPage(relative.path)) ? 'library' : null;
  }
  return isSafeExternalHref(href) ? 'external' : null;
}

/* A `library:` link is a button, so nothing can navigate the window to the
   scheme or hand it to the OS. So is a relative link to a Markdown file or an
   image, which may be a page's file. With no handler, or for any other relative
   file, it is inert text, as an unsupported link is in chat, and an image in it
   keeps its zoom. So does an image linked to an image file, as a page links a
   screenshot to its full size. */
function LibraryLink({ href, children }) {
  const onLibraryLink = useContext(LibraryLinkContext);
  if (!onLibraryLink) {
    return <InertLink>{children}</InertLink>;
  }
  return (
    <InsideLinkContext.Provider value>
      <button
        type="button"
        className={_LINK_CLASS}
        style={{ font: 'inherit' }}
        data-library-href={href}
        onClick={() => onLibraryLink(href)}
      >
        {children}
      </button>
    </InsideLinkContext.Provider>
  );
}

/* An image in a heading leaves out its Zoom button, which would join the
   heading's name. */
function headingComponents(components) {
  const result = {};
  for (const tag of ['h1', 'h2', 'h3', 'h4', 'h5', 'h6']) {
    const Heading = components[tag];
    result[tag] = ({ node, ...props }) => (
      <InsideHeadingContext.Provider value>
        {Heading ? <Heading node={node} {...props} /> : createElement(tag, props)}
      </InsideHeadingContext.Provider>
    );
  }
  return result;
}

/* The reader's component overrides, laid over MarkdownContent's own. */
export function readerComponents(components, pageId) {
  const passages = passageComponents(components, pageId, LINE_TAGS);
  return {
    ...passages,
    ...headingComponents(passages),
    code: (props) => {
      if (props.className !== 'language-mermaid') return components.code(props);
      const { source } = validateMermaidSource(props.children);
      if (!source) return components.code(props);
      return (
        <LibraryMermaid key={source} source={source} dataLine={props.dataLine}>
          {components.code({ ...props, dataLine: undefined })}
        </LibraryMermaid>
      );
    },
    // Only a link that opens something tells an image in it to offer no zoom.
    a: (props) => {
      /* GFM's footnote reference and back link point at ids GFM generates,
         never at a heading, so they stay inert text. */
      if (props['data-footnote-ref'] !== undefined || props['data-footnote-backref'] !== undefined) {
        return <InertLink>{props.children}</InertLink>;
      }
      const kind = readerLinkKind(props.href, pageId, holdsImage(props.node));
      if (kind === 'library') return <LibraryLink href={props.href}>{props.children}</LibraryLink>;
      if (kind === 'external') return <InsideLinkContext.Provider value>{components.a(props)}</InsideLinkContext.Provider>;
      if (isProjectFileHref(props.href) || props.href?.startsWith('engram:')) return components.a(props);
      return <InertLink>{props.children}</InertLink>;
    },
    img: ({ src, alt, title, 'data-standalone': standalone }) => (
      <LibraryImage src={src} alt={alt} title={title} standalone={Boolean(standalone)} />
    ),
  };
}
