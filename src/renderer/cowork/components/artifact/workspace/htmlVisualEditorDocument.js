import { parse, parseFragment, serialize } from 'parse5';
import i18n from '../../../../lib/i18n';
import {
  createHtmlVisualEditorRuntime,
  HTML_VISUAL_EDITOR_ATTRIBUTE,
} from './htmlVisualEditorRuntime';
import {
  createHtmlComparisonRuntime,
  HTML_COMPARISON_ACTIVE_ATTRIBUTE,
  HTML_COMPARISON_ATTRIBUTE,
} from './htmlComparisonRuntime';
import { decodeLiteral, escapeForLiteral, scanStringLiterals } from './htmlScriptText';

const PRIMARY_TEXT_TAGS = new Set([
  'address', 'blockquote', 'button', 'caption', 'dd', 'dt', 'figcaption',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'label', 'legend', 'li', 'p', 'pre',
  'summary', 'td', 'th',
]);

// Section-level tags count too: a slide's text often sits right inside a
// <header>, <footer> or <article> card (ENG-5281). They are only editable when
// they hold text and nothing but inline content, like a <div>. Not <nav> or
// <main>: page chrome, whose links stay editable one by one.
const FALLBACK_TEXT_TAGS = new Set([
  'a', 'abbr', 'article', 'aside', 'b', 'bdi', 'bdo', 'cite', 'code', 'div',
  'em', 'figure', 'footer', 'header', 'hgroup', 'i', 'kbd', 'mark', 'q', 's',
  'section', 'small', 'span', 'strong', 'sub', 'sup', 'time', 'u',
]);

const INLINE_TAGS = new Set([
  'a', 'abbr', 'b', 'bdi', 'bdo', 'br', 'cite', 'code', 'em', 'i', 'kbd',
  'mark', 'q', 'rp', 'rt', 'ruby', 's', 'small', 'span', 'strong', 'sub',
  'sup', 'time', 'u', 'wbr',
]);

// An icon or a picture beside the text (a slide bullet's check mark, a logo in
// a footer): kept whole, never edited as text, and not counted as text, so an
// element that is only an icon stays out of the editor (ENG-5281).
const ATOM_TAGS = new Set(['img', 'svg']);

// What an icon's <svg> may keep through an edit: drawing only. Anything else
// inside it (<script>, <foreignObject>, <animate>, <set>, <style>) is dropped
// with its content. parse5 gives SVG tag names their camel case.
const SVG_TAGS = new Set([
  'svg', 'g', 'path', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'rect',
  'text', 'tspan', 'title', 'desc', 'defs', 'use', 'symbol', 'clipPath', 'mask',
  'linearGradient', 'radialGradient', 'stop',
]);

const DROP_FRAGMENT_TAGS = new Set(['base', 'embed', 'iframe', 'object', 'script', 'style']);
// Edit mode only (the runtime's Navigate / Edit switch sets the attribute):
// editable text shows a text cursor and an outline, and everything else an
// arrow, since a click there no longer does what the page would do. In
// Navigate mode the page keeps its own cursors and shows no outlines.
const EDIT_MODE = 'html[data-cowork-editor-mode="edit"]';
const EDITOR_STYLE = `
${EDIT_MODE} body, ${EDIT_MODE} body * { cursor: default !important; }
${EDIT_MODE} [${HTML_VISUAL_EDITOR_ATTRIBUTE}], ${EDIT_MODE} [${HTML_VISUAL_EDITOR_ATTRIBUTE}] * { cursor: text !important; }
${EDIT_MODE} [${HTML_VISUAL_EDITOR_ATTRIBUTE}]:hover,
${EDIT_MODE} [${HTML_VISUAL_EDITOR_ATTRIBUTE}][data-cowork-editor-hover] {
  outline: 1px dashed rgba(52, 195, 222, .92) !important;
  outline-offset: 4px !important;
}
${EDIT_MODE} [${HTML_VISUAL_EDITOR_ATTRIBUTE}][data-cowork-editor-selected] {
  outline: 2px solid rgb(52, 195, 222) !important;
  outline-offset: 4px !important;
  box-shadow: 0 0 0 5px rgba(52, 195, 222, .16) !important;
}
[${HTML_VISUAL_EDITOR_ATTRIBUTE}][contenteditable="true"] { caret-color: rgb(52, 195, 222) !important; }
[${HTML_VISUAL_EDITOR_ATTRIBUTE}]::selection { background: rgba(52, 195, 222, .28) !important; }
`;
const COMPARISON_STYLE = `
[${HTML_COMPARISON_ATTRIBUTE}] {
  outline: 2px solid rgb(38, 181, 207) !important;
  outline-offset: 5px !important;
  box-shadow: 0 0 0 5px rgba(38, 181, 207, .16) !important;
}
[${HTML_COMPARISON_ATTRIBUTE}][${HTML_COMPARISON_ACTIVE_ATTRIBUTE}] {
  outline-width: 3px !important;
  box-shadow: 0 0 0 9px rgba(38, 181, 207, .32) !important;
  transition: box-shadow .2s ease-out !important;
}
`;

function isElement(node) {
  return !!node?.tagName;
}

function getAttribute(node, name) {
  return node.attrs?.find((attribute) => attribute.name === name)?.value;
}

function meaningfulText(node) {
  if (node.nodeName === '#text') return node.value || '';
  if (ATOM_TAGS.has(node.tagName)) return '';
  return (node.childNodes || []).map(meaningfulText).join('');
}

function hasOnlyInlineContent(node) {
  return (node.childNodes || []).every((child) => {
    if (!isElement(child)) return child.nodeName !== '#documentType';
    if (ATOM_TAGS.has(child.tagName)) return true;
    return INLINE_TAGS.has(child.tagName) && hasOnlyInlineContent(child);
  });
}

function canEdit(node) {
  if (!node.sourceCodeLocation?.startTag || !node.sourceCodeLocation?.endTag) return false;
  if (getAttribute(node, 'contenteditable') === 'false') return false;
  if (getAttribute(node, 'aria-hidden') === 'true' || getAttribute(node, 'hidden') != null) return false;
  if (!meaningfulText(node).trim()) return false;
  return hasOnlyInlineContent(node);
}

function collectEditableNodes(root) {
  const candidates = [];
  const visit = (node) => {
    if (
      isElement(node)
      && (PRIMARY_TEXT_TAGS.has(node.tagName) || FALLBACK_TEXT_TAGS.has(node.tagName))
      && canEdit(node)
    ) {
      candidates.push(node);
      return;
    }
    for (const child of node.childNodes || []) {
      visit(child);
    }
    // A <template>'s content (a deck that clones its slides from one) is
    // parsed apart from its children; the page copies it with these marks.
    if (node.content) visit(node.content);
  };
  visit(root);
  return candidates;
}

function nodePath(node) {
  const parts = [];
  let current = node;
  while (current?.parentNode) {
    if (isElement(current)) {
      const siblings = (current.parentNode.childNodes || [])
        .filter((sibling) => isElement(sibling) && sibling.tagName === current.tagName);
      parts.push(`${current.tagName}:${siblings.indexOf(current)}`);
    }
    current = current.parentNode;
  }
  return parts.reverse().join('/');
}

function normalizedText(node) {
  return meaningfulText(node).replace(/\s+/g, ' ').trim();
}

function escapeAttribute(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;');
}

function editorId(index) {
  return `cowork-edit-${index}`;
}

function setAttribute(node, name, value) {
  const current = node.attrs?.find((attribute) => attribute.name === name);
  if (current) current.value = value;
  else node.attrs = [...(node.attrs || []), { name, value }];
}

function headMarkup(baseUrl, markup) {
  const canResolveRelativeAssets = baseUrl && !/^(?:blob|data):/i.test(baseUrl);
  const base = canResolveRelativeAssets ? `<base href="${escapeAttribute(baseUrl)}">` : '';
  return `${base}${markup}`;
}

function insertIntoHead(html, markup) {
  return html.replace(/<head([^>]*)>/i, `<head$1>${markup}`);
}

function insertEditorRuntime(html, { baseUrl, token, scriptTexts = [] }) {
  const runtime = createHtmlVisualEditorRuntime(token, scriptTexts);
  return insertIntoHead(
    html,
    headMarkup(baseUrl, `<script>${runtime}</script><style>${EDITOR_STYLE}</style>`),
  );
}

// Scripts whose string literals can hold the page's text: JavaScript, and
// JSON data a script reads.
const SCRIPT_TYPES = new Set(['', 'text/javascript', 'application/javascript', 'module', 'application/json']);
const HTML_IN_LITERAL = /<[a-z][\s\S]*>/i;

function scriptTextNodes(root) {
  const found = [];
  const visit = (node) => {
    if (isElement(node) && node.tagName === 'script') {
      const type = (getAttribute(node, 'type') || '').trim().toLowerCase();
      const text = node.childNodes?.[0];
      if (SCRIPT_TYPES.has(type) && !getAttribute(node, 'src') && text?.sourceCodeLocation) found.push(text);
      return;
    }
    for (const child of node.childNodes || []) visit(child);
    if (node.content) visit(node.content);
  };
  visit(root);
  return found;
}

/**
 * Text the page's scripts write onto it, where the source holds it once
 * (htmlScriptText.js). Each is `{ text, start, end, kind, quote }`:
 * `script-html`, an element written as HTML inside a literal, its range the
 * element's inside; `script-text`, a literal that is plain text, its range
 * the literal's content. Text found more than once, or also in the page's
 * own HTML, is left out: an edit could not tell which place it meant.
 */
function collectScriptCandidates(content, document, staticTexts) {
  const found = [];
  for (const textNode of scriptTextNodes(document)) {
    const base = textNode.sourceCodeLocation.startOffset;
    const code = content.slice(base, textNode.sourceCodeLocation.endOffset);
    for (const literal of scanStringLiterals(code)) {
      const value = decodeLiteral(literal.raw);
      if (value == null || !value.trim()) continue;
      const start = base + literal.start;
      if (HTML_IN_LITERAL.test(value)) {
        // Offsets in the HTML are offsets in the source only with no escapes.
        if (literal.raw.includes('\\')) continue;
        const fragment = parseFragment(value, { sourceCodeLocationInfo: true });
        for (const node of collectEditableNodes(fragment)) {
          found.push({
            text: normalizedText(node),
            start: start + node.sourceCodeLocation.startTag.endOffset,
            end: start + node.sourceCodeLocation.endTag.startOffset,
            kind: 'script-html',
            quote: literal.quote,
          });
        }
        continue;
      }
      // A piece of a template literal beside a hole is part of some text, and
      // markup the HTML parse above didn't take is no text to edit.
      if (!literal.whole || /[<>]/.test(value)) continue;
      const text = value.replace(/\s+/g, ' ').trim();
      // Words a person reads, not a key, a class or a selector.
      if (text.length < 2 || !/\p{L}/u.test(text) || !/\s/.test(text) && /^[\w$.#:-]+$/.test(text) && !/^\p{Lu}/u.test(text)) continue;
      found.push({ text, start, end: base + literal.end, kind: 'script-text', quote: literal.quote });
    }
  }
  const counts = new Map();
  for (const candidate of found) counts.set(candidate.text, (counts.get(candidate.text) || 0) + 1);
  return found.filter((candidate) => counts.get(candidate.text) === 1 && !staticTexts.has(candidate.text));
}

function scriptEditorId(index) {
  return `cowork-edit-s${index}`;
}

export function createHtmlVisualEditorDocument(content, { baseUrl = '', token }) {
  const source = String(content || '');
  const document = parse(source, { sourceCodeLocationInfo: true });
  const candidates = collectEditableNodes(document);
  const staticTexts = new Set(candidates.map(normalizedText));
  const scripted = collectScriptCandidates(source, document, staticTexts);
  candidates.forEach((node, index) => {
    setAttribute(node, HTML_VISUAL_EDITOR_ATTRIBUTE, editorId(index));
    if (getAttribute(node, 'tabindex') == null) setAttribute(node, 'tabindex', '0');
  });
  const scriptTexts = scripted.map((candidate, index) => ({ id: scriptEditorId(index), text: candidate.text }));

  return {
    content: insertEditorRuntime(serialize(document), { baseUrl, token, scriptTexts }),
    editableCount: candidates.length + scripted.length,
    elements: [
      ...candidates.map((node, index) => ({
        id: editorId(index),
        start: node.sourceCodeLocation.startTag.endOffset,
        end: node.sourceCodeLocation.endTag.startOffset,
      })),
      ...scripted.map((candidate, index) => ({
        id: scriptEditorId(index),
        start: candidate.start,
        end: candidate.end,
        kind: candidate.kind,
        quote: candidate.quote,
      })),
    ],
  };
}

export function createHtmlVisualComparisonDocuments(
  beforeContent,
  afterContent,
  { baseUrl = '', token = '' } = {},
) {
  const beforeDocument = parse(String(beforeContent || ''), { sourceCodeLocationInfo: true });
  const afterDocument = parse(String(afterContent || ''), { sourceCodeLocationInfo: true });
  const beforeNodes = collectEditableNodes(beforeDocument);
  const afterNodes = collectEditableNodes(afterDocument);
  const afterIndex = new Map(afterNodes.map((node, index) => [node, index]));
  const afterById = new Map(
    afterNodes.flatMap((node) => {
      const id = getAttribute(node, 'id');
      return id ? [[id, node]] : [];
    }),
  );
  const afterByPath = new Map(afterNodes.map((node) => [nodePath(node), node]));
  const matchedAfter = new Set();
  const found = [];
  // Where the last matched element sits in the after document, so a removal
  // is ordered right after the text it used to follow.
  let lastAfterIndex = -1;

  const recordChange = (beforeNode, afterNode, order) => {
    const before = beforeNode ? normalizedText(beforeNode) : '';
    const after = afterNode ? normalizedText(afterNode) : '';
    if (before === after) return;
    found.push({ beforeNode, afterNode, before, after, order });
  };

  for (const beforeNode of beforeNodes) {
    const beforeId = getAttribute(beforeNode, 'id');
    let afterNode = beforeId ? afterById.get(beforeId) : null;
    if (!afterNode) {
      const pathCandidate = afterByPath.get(nodePath(beforeNode));
      const afterId = pathCandidate ? getAttribute(pathCandidate, 'id') : '';
      // A newly-added id should not turn one text replacement into a
      // misleading removal plus addition. Two different explicit ids still
      // represent different authored elements, even at the same position.
      if (pathCandidate && (!beforeId || !afterId || beforeId === afterId)) {
        afterNode = pathCandidate;
      }
    }
    if (afterNode && matchedAfter.has(afterNode)) afterNode = null;
    if (afterNode) {
      matchedAfter.add(afterNode);
      lastAfterIndex = afterIndex.get(afterNode);
    }
    recordChange(beforeNode, afterNode, afterNode ? lastAfterIndex : lastAfterIndex + 0.5);
  }

  for (const afterNode of afterNodes) {
    if (!matchedAfter.has(afterNode)) recordChange(null, afterNode, afterIndex.get(afterNode));
  }

  // Changes are numbered in reading order of the updated page, so stepping
  // through them moves down the page. The number is written on whichever
  // side(s) have the element, which is how both frames find the same change.
  found.sort((a, b) => a.order - b.order);
  const changes = found.map(({ beforeNode, afterNode, before, after }, index) => {
    if (beforeNode) setAttribute(beforeNode, HTML_COMPARISON_ATTRIBUTE, String(index));
    if (afterNode) setAttribute(afterNode, HTML_COMPARISON_ATTRIBUTE, String(index));
    return { before, after, inBefore: !!beforeNode, inAfter: !!afterNode };
  });

  const runtime = token ? `<script>${createHtmlComparisonRuntime(token)}</script>` : '';
  const decorate = (document) => insertIntoHead(
    serialize(document),
    headMarkup(baseUrl, `${runtime}<style>${COMPARISON_STYLE}</style>`),
  );

  return {
    before: decorate(beforeDocument),
    after: decorate(afterDocument),
    changes,
  };
}

function safeUrl(value) {
  return !/^\s*(?:javascript|vbscript|data\s*:\s*text\/html)/i.test(value || '');
}

function safeStyle(value) {
  return !/(?:expression\s*\(|url\s*\(\s*['"]?\s*(?:javascript|data\s*:\s*text\/html)|-moz-binding|behavior\s*:)/i.test(value || '');
}

function sanitizeAttributes(node) {
  node.attrs = (node.attrs || []).filter(({ name, value }) => {
    const lowerName = name.toLowerCase();
    if (lowerName === HTML_VISUAL_EDITOR_ATTRIBUTE || lowerName.startsWith('data-cowork-editor-')) return false;
    if (lowerName === 'contenteditable' || lowerName === 'spellcheck' || lowerName === 'srcdoc') return false;
    if (lowerName.startsWith('on')) return false;
    if (['href', 'src', 'xlink:href', 'formaction'].includes(lowerName) && !safeUrl(value)) return false;
    if (lowerName === 'style' && !safeStyle(value)) return false;
    return true;
  });
}

// Keeps an icon's drawing and drops everything else inside it, content and all.
function sanitizeSvg(node) {
  sanitizeAttributes(node);
  node.childNodes = (node.childNodes || []).filter((child) => {
    if (!isElement(child)) return child.nodeName === '#text';
    if (!SVG_TAGS.has(child.tagName)) return false;
    sanitizeSvg(child);
    return true;
  });
}

function sanitizeChildren(parent) {
  const nextChildren = [];
  for (const child of parent.childNodes || []) {
    if (!isElement(child)) {
      if (child.nodeName === '#text' || child.nodeName === '#comment') nextChildren.push(child);
      continue;
    }
    if (DROP_FRAGMENT_TAGS.has(child.tagName)) continue;
    if (child.tagName === 'img') {
      sanitizeAttributes(child);
      child.childNodes = [];
      nextChildren.push(child);
      continue;
    }
    if (child.tagName === 'svg') {
      sanitizeSvg(child);
      nextChildren.push(child);
      continue;
    }
    sanitizeChildren(child);
    if (INLINE_TAGS.has(child.tagName)) {
      sanitizeAttributes(child);
      nextChildren.push(child);
    } else {
      nextChildren.push(...(child.childNodes || []));
    }
  }
  parent.childNodes = nextChildren;
  nextChildren.forEach((child) => { child.parentNode = parent; });
}

export function sanitizeHtmlVisualEdit(html) {
  const fragment = parseFragment(String(html || ''));
  sanitizeChildren(fragment);
  return serialize(fragment);
}

/** The HTML inside an editable element, as the source has it now; null when
    the element's range is gone. */
export function htmlVisualElementHtml(content, elements, elementId) {
  const range = elements?.find((element) => element.id === elementId);
  if (!range || !Number.isInteger(range.start) || !Number.isInteger(range.end)) return null;
  if (range.start < 0 || range.start > range.end || range.end > content.length) return null;
  return content.slice(range.start, range.end);
}

/* Puts `html` inside the element as is, and moves the ranges after it. */
function replaceElementHtml(content, elements, elementId, html) {
  if (htmlVisualElementHtml(content, elements, elementId) == null) {
    throw new Error(i18n.t('htmlEditor.blockGone', { ns: 'artifacts' }));
  }
  const { start, end } = elements.find((element) => element.id === elementId);
  const delta = html.length - (end - start);
  return {
    content: `${content.slice(0, start)}${html}${content.slice(end)}`,
    elements: elements.map((element) => {
      if (element.id === elementId) return { ...element, end: start + html.length };
      if (element.start >= end) {
        return { ...element, start: element.start + delta, end: element.end + delta };
      }
      return element;
    }),
  };
}

/* The text an edit leaves, for a literal that holds plain text: line breaks
   kept, markup dropped. */
function editText(html) {
  const fragment = parseFragment(String(html || '').replace(/<br\s*\/?>/gi, '\n'));
  const text = (node) => (node.nodeName === '#text' ? node.value : (node.childNodes || []).map(text).join(''));
  return text(fragment);
}

export function applyHtmlVisualEditAtRanges(content, elements, elementId, html) {
  if (htmlVisualElementHtml(content, elements, elementId) == null) {
    throw new Error(i18n.t('htmlEditor.blockGone', { ns: 'artifacts' }));
  }
  const element = elements.find((item) => item.id === elementId);
  // Text a script writes goes back into its literal, escaped so the script
  // still parses and shows exactly what was typed.
  if (element.kind === 'script-html') {
    return replaceElementHtml(content, elements, elementId, escapeForLiteral(sanitizeHtmlVisualEdit(html), element.quote));
  }
  if (element.kind === 'script-text') {
    return replaceElementHtml(content, elements, elementId, escapeForLiteral(editText(html), element.quote));
  }
  return replaceElementHtml(content, elements, elementId, sanitizeHtmlVisualEdit(html));
}

/** Undoes one element's edit: puts back the HTML it had in the source. Not
    sanitized, as that HTML came from the artifact itself, not the canvas. */
export function restoreHtmlVisualElementAtRanges(content, elements, elementId, html) {
  return replaceElementHtml(content, elements, elementId, String(html ?? ''));
}

export function applyHtmlVisualEdit(content, elementId, html) {
  const document = parse(String(content || ''), { sourceCodeLocationInfo: true });
  const candidates = collectEditableNodes(document);
  const elements = candidates.map((node, index) => ({
    id: editorId(index),
    start: node.sourceCodeLocation.startTag.endOffset,
    end: node.sourceCodeLocation.endTag.startOffset,
  }));
  return applyHtmlVisualEditAtRanges(content, elements, elementId, html).content;
}
