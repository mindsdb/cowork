import type { ReactNode } from 'react';
import type { Text } from '@codemirror/state';
import { WidgetType, type EditorView } from '@codemirror/view';
import { decodeString } from 'micromark-util-decode-string';
import { normalizeUri } from 'micromark-util-sanitize-uri';

import { sharedTranslator, useTranslation } from '../../../../lib/i18n';
import { droppedImageFiles } from '../../../factory/library/imageIntake';
import { InsideLinkContext, LibraryImage } from '../../../factory/library/LibraryImage';
import { MarkdownContent } from '../MarkdownContent';
import { PassageControl, PassageDocument } from '../ReaderPassages';
import { pagePassages, type PagePassage } from '../pagePassages';
import { ProjectFileLink } from '../markdownReader';
import type { LiveBlockKind } from './blocks';
import { previewLinks, widgetHost, type PreviewLinks, type WidgetHostStore } from './widgetHost';

/* What a block widget draws. `source` is the block's text as written, from
   its first line's start to its last line's end. `definitions` holds the
   page's link definitions the block uses, one on each line, which can sit
   anywhere on the page. The other fields are read from `source`, so two
   blocks with the same kind, source and definitions draw the same. */
export type BlockContent =
  | { kind: 'properties'; source: string; fields: number }
  | { kind: 'image'; source: string; src: string; alt: string; title: string | null }
  | { kind: 'mermaid'; source: string }
  | { kind: Exclude<LiveBlockKind, 'properties' | 'image' | 'mermaid'>; source: string; definitions: string };

const t = /*@__PURE__*/ sharedTranslator('factoryLibrary');

/* A widget's own controls, where a press acts on the control and the editor
   leaves it alone. A press anywhere else in a widget moves the caret. */
const INTERACTIVE = 'a, button, summary, input, select, textarea, [role="button"]';
/* The class every widget root carries, which INTERACTIVE matches stop at. */
const WIDGET_ROOT = 'cm-lp-widget';

/* The heights block widgets last drew at, by BlockWidget's key, so a block
   CodeMirror draws again after it scrolls back into view reserves its
   space. The least recently used entry goes first past the bound. */
const HEIGHT_CACHE_SIZE = 200;
const heights = /*@__PURE__*/ new Map<string, number>();

function knownHeight(key: string): number {
  const height = heights.get(key);
  if (height === undefined) return -1;
  heights.delete(key);
  heights.set(key, height);
  return height;
}

function rememberHeight(key: string, height: number) {
  heights.delete(key);
  heights.set(key, height);
  if (heights.size > HEIGHT_CACHE_SIZE) {
    const oldest = heights.keys().next();
    if (!oldest.done) heights.delete(oldest.value);
  }
}

/* What a mounted widget element keeps between toDOM, updateDOM and destroy. */
interface MountedWidget {
  host: WidgetHostStore | null;
  /* The heights cache key of the content the element shows now. */
  key: string;
  observer: ResizeObserver | null;
}

const mounted = /*@__PURE__*/ new WeakMap<HTMLElement, MountedWidget>();

function mount(view: EditorView, el: HTMLElement, node: ReactNode, key: string) {
  const host = view.state.facet(widgetHost);
  host?.mount(el, node);
  const known = mounted.get(el);
  if (known) {
    known.host = host;
    known.key = key;
  } else {
    mounted.set(el, { host, key, observer: null });
  }
}

function unmount(el: HTMLElement) {
  const known = mounted.get(el);
  if (!known) return;
  known.observer?.disconnect();
  known.host?.unmount(el);
  mounted.delete(el);
}

/* Whether an event's target is one of a widget's own controls. A match
   outside the widget, among the editor's own ancestors, doesn't count. */
function onControl(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const control = target.closest(INTERACTIVE);
  return !!control && !!control.closest(`.${WIDGET_ROOT}`);
}

/* Drops and drag-overs reach the editor, so an image dropped on a widget
   pastes as it does on text (pageImagePaste.ts); a block widget stops every
   other drop first (BlockWidget.toDOM). A press outside the widget's
   controls reaches the editor too, so it places the caret. Every other
   event stays with the widget's content. */
function widgetIgnores(event: Event): boolean {
  if (event.type === 'dragover' || event.type === 'drop') return false;
  if (event.type === 'mousedown') return onControl(event.target);
  return true;
}

/* An image's written source as the reader reads it: micromark decodes its
   backslash escapes and character references (decodeString), and
   mdast-util-to-hast percent-encodes what a URL can't hold (normalizeUri),
   which LibraryImage's pageImageSource decodes again. So `100%.png`,
   `a&amp;b.png` and `my\_shot.png` load the files the reader loads. */
export function readerSource(written: string): string {
  return normalizeUri(decodeString(written));
}

/* A page image as the reader draws it, from the source, alt text and title
   as written. */
function pageImage(src: string, alt: string, title: string | null, standalone: boolean): ReactNode {
  return <LibraryImage src={readerSource(src)} alt={decodeString(alt)} title={title === null ? undefined : decodeString(title)}
    standalone={standalone} />;
}

/* Puts the user's caret at the start of the block that `el` draws, which
   opens the block as source, and gives the editor focus. Nothing happens
   once the block left the editor. */
function caretToBlock(view: EditorView, el: HTMLElement) {
  if (!mounted.has(el) || !view.contentDOM.contains(el)) return;
  view.dispatch({ selection: { anchor: view.posAtDOM(el) }, userEvent: 'select.pointer' });
  view.focus();
}

function PropertiesRow({ fields }: { fields: number }) {
  const { t: translate } = useTranslation('factoryLibrary');
  return (
    <div className="cm-lp-properties inline-flex items-center rounded-md border border-solid border-line px-2 py-0.5 text-[13px] text-ink-3">
      {translate('edit.preview.properties', { count: fields })}
    </div>
  );
}

/* CodeMirror replaces Text on a change. A second copy can reuse the parse,
   while a widget kept across edits always addresses the current document. */
const documents = new WeakMap<Text, ReadonlyMap<number, PagePassage>>();
export function passageAt(view: EditorView, line: number) {
  const { doc } = view.state;
  let passages = documents.get(doc);
  if (!passages) {
    passages = pagePassages(view.state.sliceDoc(), view.state.facet(previewLinks));
    documents.set(doc, passages);
  }
  return passages.get(line);
}

function blockContent(content: BlockContent, links: PreviewLinks): ReactNode {
  switch (content.kind) {
    case 'properties':
      return <PropertiesRow fields={content.fields} />;
    case 'image':
      return pageImage(content.src, content.alt, content.title, true);
    case 'mermaid':
      /* The reader draws the fence through LibraryMermaid once
         validateMermaidSource passes it, with the fence as its fallback. */
      return <MarkdownContent text={content.source} reader />;
    default:
      /* The reader draws the block from its own Markdown: a table through
         MarkdownTable and the "Needs your word" section through
         rehypeNeedsYourWord. The definitions draw nothing. They come first,
         as the first of two with the same label counts. */
      return <MarkdownContent text={content.definitions ? `${content.definitions}\n\n${content.source}` : content.source} reader {...links} />;
  }
}

function blockNode(content: BlockContent, view: EditorView, firstLine: number): ReactNode {
  const links = view.state.facet(previewLinks);
  const node = blockContent(content, links);
  if (!links.readerPageId) return node;
  const resolve = (line: number) => passageAt(view, line);
  if ('definitions' in content) {
    /* A block's local line 1 starts after the synthetic definitions and
       their blank separator. Clicking a heading needs the whole page's id. */
    const prefix = content.definitions ? content.definitions.split(/\r\n?|\n/).length + 1 : 0;
    return <PassageDocument.Provider value={{ offset: firstLine - 1 - prefix, resolve }}>{node}</PassageDocument.Provider>;
  }
  return <>{node}<span className="cm-lp-passage library-passage">
    <PassageControl compact pageId={links.readerPageId} line={firstLine} resolve={resolve} />
  </span></>;
}

function blockLabel(content: BlockContent): string {
  switch (content.kind) {
    case 'properties': return t('edit.preview.properties', { count: content.fields });
    case 'mermaid': return t('edit.preview.diagram');
    case 'image': return t('edit.preview.image');
    case 'table': return t('edit.preview.table');
    case 'needsWord': return t('edit.preview.needsWord');
  }
}

/* A closed block drawn as the reader draws it, in place of its lines. A
   click outside the block's own controls and links puts the
   user's caret at the block's start, which opens the block as source, and
   changes no text. */
export class BlockWidget extends WidgetType {
  constructor(readonly content: BlockContent, readonly firstLine = 1, readonly targetLine?: number) {
    super();
  }

  private get key(): string {
    const definitions = 'definitions' in this.content ? this.content.definitions : '';
    return `${this.content.kind}\u0000${this.content.source}\u0000${definitions}`;
  }

  eq(other: BlockWidget): boolean {
    return other.key === this.key && other.firstLine === this.firstLine && other.targetLine === this.targetLine;
  }

  private markTarget(el: HTMLElement) {
    el.classList.toggle('library-reader-flash', this.targetLine !== undefined);
    if (this.targetLine === undefined) delete el.dataset.line;
    else el.dataset.line = String(this.targetLine);
  }

  get estimatedHeight(): number {
    return knownHeight(this.key);
  }

  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement('div');
    el.className = `cm-lp-block ${WIDGET_ROOT}`;
    el.dataset.lpKind = this.content.kind;
    this.markTarget(el);
    el.setAttribute('role', 'group');
    el.setAttribute('aria-label', blockLabel(this.content));
    mount(view, el, blockNode(this.content, view, this.firstLine), this.key);
    el.addEventListener('click', (event) => {
      if (!onControl(event.target)) caretToBlock(view, el);
    });
    /* A primary click goes through MarkdownContent and the host. Never let
       a middle click open a second window behind the host's back. */
    el.addEventListener('auxclick', event => {
      if (!(event.target instanceof Element) || !event.target.closest('a')) return;
      event.preventDefault();
      event.stopPropagation();
    }, true);
    /* A drop that holds no image, such as a drag of text or a text file,
       would go in at the block's first line's start or last line's end,
       inline, and break the block, so the block refuses it. An image's drop
       goes on to the editor, whose image paste writes its link on lines of
       its own beside the block (pageImagePaste.ts). */
    el.addEventListener('drop', (event) => {
      if (droppedImageFiles(event.dataTransfer).kind === 'images') return;
      event.preventDefault();
      event.stopPropagation();
    });
    const known = mounted.get(el);
    if (known && typeof ResizeObserver !== 'undefined') {
      known.observer = new ResizeObserver(() => {
        const current = mounted.get(el);
        if (current && el.offsetHeight > 0) rememberHeight(current.key, el.offsetHeight);
        view.requestMeasure();
      });
      known.observer.observe(el);
    }
    return el;
  }

  updateDOM(dom: HTMLElement, view: EditorView, from: BlockWidget): boolean {
    if (from.content.kind !== this.content.kind) return false;
    this.markTarget(dom);
    if (from.key === this.key && from.firstLine === this.firstLine) return true;
    dom.setAttribute('aria-label', blockLabel(this.content));
    mount(view, dom, blockNode(this.content, view, this.firstLine), this.key);
    return true;
  }

  ignoreEvent(event: Event): boolean {
    return widgetIgnores(event);
  }

  destroy(dom: HTMLElement): void {
    unmount(dom);
  }
}

/* The dot of a `-`, `*` or `+` list item. The item's text names it, so
   assistive tech skips it. */
export class BulletWidget extends WidgetType {
  eq(): boolean {
    return true;
  }

  toDOM(): HTMLElement {
    const el = document.createElement('span');
    el.className = 'cm-lp-bullet';
    el.setAttribute('aria-hidden', 'true');
    el.textContent = '\u2022';
    return el;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

/* A task item's box, as the reader draws it: disabled, checked as the text
   says. It never changes the text; the text changes it. */
export class CheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean) {
    super();
  }

  eq(other: CheckboxWidget): boolean {
    return other.checked === this.checked;
  }

  toDOM(): HTMLElement {
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.className = 'cm-lp-task';
    input.disabled = true;
    input.tabIndex = -1;
    input.checked = this.checked;
    return input;
  }

  updateDOM(dom: HTMLElement): boolean {
    if (!(dom instanceof HTMLInputElement)) return false;
    dom.checked = this.checked;
    return true;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

/* An image inside a line of text, as the reader draws it there, from its
   source, alt text and title as written. */
export class InlineImageWidget extends WidgetType {
  constructor(readonly src: string, readonly alt: string, readonly title: string | null, readonly linked = false) {
    super();
  }

  private node(): ReactNode {
    const image = pageImage(this.src, this.alt, this.title, false);
    return this.linked ? <InsideLinkContext.Provider value>{image}</InsideLinkContext.Provider> : image;
  }

  private get key(): string {
    return `inlineImage\u0000${this.src}\u0000${this.alt}\u0000${this.title ?? ''}`;
  }

  eq(other: InlineImageWidget): boolean {
    return other.src === this.src && other.alt === this.alt && other.title === this.title && other.linked === this.linked;
  }

  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement('span');
    el.className = `cm-lp-inline-image ${WIDGET_ROOT}`;
    mount(view, el, this.node(), this.key);
    return el;
  }

  updateDOM(dom: HTMLElement, view: EditorView): boolean {
    mount(view, dom, this.node(), this.key);
    return true;
  }

  ignoreEvent(event: Event): boolean {
    /* A linked image follows its label's click instead of opening zoom. */
    if (this.linked && event.type === 'click') return false;
    return widgetIgnores(event);
  }

  destroy(dom: HTMLElement): void {
    unmount(dom);
  }
}

/* ProjectFileLink checks the name with the page's attachment renderer.
   An unknown file shows its label and has no action. */
export class ProjectFileWidget extends WidgetType {
  constructor(readonly href: string, readonly label: string) {
    super();
  }

  eq(other: ProjectFileWidget): boolean {
    return this.href === other.href && this.label === other.label;
  }

  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement('span');
    el.className = WIDGET_ROOT;
    mount(view, el, <ProjectFileLink href={this.href}>{this.label}</ProjectFileLink>, this.href);
    return el;
  }

  ignoreEvent(event: Event): boolean {
    return widgetIgnores(event);
  }

  destroy(dom: HTMLElement): void {
    unmount(dom);
  }
}
