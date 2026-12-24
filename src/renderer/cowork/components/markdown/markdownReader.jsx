/* The Library reader's additions to MarkdownContent, on only where a view
   passes `reader`: each block's source line as `data-line`, `library:` links
   that open in the reader, and images loaded from the page's own folder where
   the view provides a LibraryImageContext, and shown as their alt text where
   it doesn't. Chat and every other view never use them. The `project-file:`
   link here is drawn in every view: as a file card under a
   ProjectFileLinkContext renderer, and as inert text without one. */

import { createContext, createElement, useContext } from 'react';
import rehypeSlug from 'rehype-slug';

import i18n from '../../../lib/i18n';
import { LibraryMermaid } from '../../factory/library/mermaid/LibraryMermaid';
import { InsideHeadingContext, InsideLinkContext, LibraryImage } from '../../factory/library/LibraryImage';
import { namesMarkdownFile, namesPageFile } from '../../factory/library/relativePage';
import { passageComponents } from './ReaderPassages';
import { isLibraryHref, parseLibraryHref, parseRelativeLibraryHref } from './libraryAddresses';
import { isSafeExternalHref } from './markdownLinks';
import { rehypeNeedsYourWord } from './needsYourWord';
import { validateMermaidSource } from './utils';
export { isLibraryHref, libraryMarkdownAddress, parseLibraryHref, parseRelativeLibraryHref } from './libraryAddresses';

// The blocks a link to a line can land on, and a highlight can hold.
const _LINE_TAGS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'pre', 'blockquote', 'table']);

// rehype-katex draws a <pre> whose <code> has `language-math` as display math.
const _isDisplayMath = (node) => node.tagName === 'pre' && node.children?.some((c) => (
  c.tagName === 'code' && [].concat(c.properties?.className || []).includes('language-math')
));

// Read labels before KaTeX adds parallel HTML and MathML representations.
// An image contributes its alternative text, including in an image-only heading.
// Text only assistive tech reads, such as an item's state, isn't part of a label.
function passageText(node) {
  if (node.type === 'text') return node.value;
  if (node.tagName === 'img') return node.properties?.alt || '';
  if ([].concat(node.properties?.className || []).includes('sr-only')) return '';
  return node.children?.map(passageText).join('') || '';
}

/* rehype plugin: copy each block's first source line into `data-line`.
   It runs after rehype-sanitize, which keeps every node's `position`
   (hast-util-sanitize's `patch`), so the line comes from the parser and a
   page's author can't set one. rehype-katex, which runs next, replaces a
   display formula's <pre> with its own markup, so that <pre> moves into a
   <div> that keeps the line. */
export function rehypeSourceLines() {
  const walk = (node) => {
    const children = node.children || [];
    children.forEach((child, index) => {
      if (child.type !== 'element') return;
      const line = child.position?.start?.line;
      if (line && _LINE_TAGS.has(child.tagName)) {
        const label = passageText(child).trim();
        const displayMath = _isDisplayMath(child);
        const target = displayMath
          ? { type: 'element', tagName: 'div', properties: {}, children: [child] }
          : child;
        target.properties.dataLine = line;
        if (/^h[1-6]$/.test(child.tagName)) {
          delete child.properties.id;
          child.properties.dataHeadingLabel = label;
        } else {
          target.data = { ...target.data, passageLabel: label.split(/\r?\n/, 1)[0] };
        }
        if (displayMath) {
          children[index] = target;
          return;
        }
      }
      walk(child);
    });
  };
  return walk;
}

/* Parents a paragraph can't sit in. */
const _NO_PARAGRAPH = new Set(['ul', 'ol', 'table', 'thead', 'tbody', 'tr']);

/* rehype plugin: draw each of `labels`, a label by the number of its line,
   in bold as a paragraph of its own right before the outermost element that
   starts on that line, once. A paragraph can't sit in a list or a table, so
   there the label goes inside the child that starts on its line. The
   paragraph has no line of its own, so it takes no `data-line`. */
export function rehypeLineLabels({ labels = null } = {}) {
  return (tree) => {
    if (!labels?.size) return;
    const pending = new Map(labels);
    const walk = (node) => {
      const next = [];
      for (const child of node.children || []) {
        const line = child.type === 'element' ? child.position?.start?.line : undefined;
        if (line && pending.has(line) && !_NO_PARAGRAPH.has(node.tagName)) {
          next.push({ type: 'element', tagName: 'p', properties: {}, children: [
            { type: 'element', tagName: 'strong', properties: {}, children: [{ type: 'text', value: pending.get(line) }] },
          ] });
          pending.delete(line);
        }
        if (child.type === 'element') walk(child);
        next.push(child);
      }
      node.children = next;
    };
    walk(tree);
  };
}

/* rehype plugin: mark an image that is its paragraph's only content, so it
   keeps a block's spacing, while an image in a sentence keeps the sentence's
   line height. */
export function rehypeStandaloneImages() {
  const walk = (node) => {
    for (const child of node.children || []) {
      if (child.type !== 'element') continue;
      if (child.tagName === 'p') {
        const content = child.children.filter(c => !(c.type === 'text' && !c.value.trim()));
        if (content.length === 1 && content[0].tagName === 'img') content[0].properties.dataStandalone = true;
      }
      walk(child);
    }
  };
  return walk;
}

// Slugging here gives each Markdown document its own namespace and duplicate
// counter. The shared renderer inserts these steps immediately after sanitize.
// The Needs your word section goes first, so each block's passage label reads as drawn.
// `lineLabels` holds the labels rehypeLineLabels draws before blocks.
export function readerPlugins(lineLabels = null, asWritten = false) {
  /* The findings view removes question keys. An approval keeps them. */
  return [...(asWritten ? [] : [rehypeNeedsYourWord]), [rehypeLineLabels, { labels: lineLabels }], rehypeSourceLines, rehypeStandaloneImages,
    [rehypeSlug, { prefix: 'doc-' }]];
}

const _PROJECT_FILE_SCHEME = 'project-file:';

export function isProjectFileHref(href) {
  return typeof href === 'string' && href.startsWith(_PROJECT_FILE_SCHEME);
}

/* `project-file:<name>`, the name percent-encoded, → { name }. The name is a
   file at the root of the page's project, so only a plain file name parses:
   not empty, no `/`, `\` or NUL, and no leading dot (which also refuses `.`
   and `..`). A malformed escape or any other name → null. */
export function parseProjectFileHref(href) {
  if (!isProjectFileHref(href)) return null;
  let name;
  try {
    name = decodeURIComponent(href.slice(_PROJECT_FILE_SCHEME.length));
  } catch {
    return null;
  }
  if (!name || name.startsWith('.') || /[/\\]/.test(name) || name.includes('\0')) return null;
  return { name };
}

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

/* A `library:` link is a button, so nothing can navigate the window to the
   scheme or hand it to the OS. So is a relative link to a Markdown file or an
   image, which may be a page's file. With no handler, or for any other relative
   file, it is inert text, as an unsupported link is in chat, and an image in it
   keeps its zoom. So does an image linked to an image file, as a page links a
   screenshot to its full size. */
function LibraryLink({ href, pageId, holdsImage, children }) {
  const onLibraryLink = useContext(LibraryLinkContext);
  const relative = parseRelativeLibraryHref(href);
  const namesPage = holdsImage ? namesMarkdownFile : namesPageFile;
  if (!onLibraryLink || !(parseLibraryHref(href, pageId) || (relative && namesPage(relative.path)))) {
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
  const passages = passageComponents(components, pageId, _LINE_TAGS);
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
      if (isLibraryHref(props.href) || (props.href && !/^(?:[a-z][\w+.-]*:|\/\/)/i.test(props.href))) {
        return <LibraryLink href={props.href} pageId={pageId} holdsImage={holdsImage(props.node)}>{props.children}</LibraryLink>;
      }
      const link = components.a(props);
      return isSafeExternalHref(props.href) ? <InsideLinkContext.Provider value>{link}</InsideLinkContext.Provider> : link;
    },
    img: ({ src, alt, title, 'data-standalone': standalone }) => (
      <LibraryImage src={src} alt={alt} title={title} standalone={Boolean(standalone)} />
    ),
  };
}
