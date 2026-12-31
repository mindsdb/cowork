/* `pageWorld` runs in the page, so it is typed against the DOM. This brings the
   DOM's types into the main process's type check; it changes nothing at run
   time. */
/// <reference lib="dom" />
/*
 * The in-app browser's page reads, written for this host.
 *
 * `pageWorld` runs inside the page, in an isolated world (one fixed world id,
 * PAGE_WORLD_ID), never in the page's own world. An isolated world shares the
 * DOM with the page but has its own JavaScript globals, so the element ids live
 * in that world's Map and WeakMap and nothing is written to the DOM or to the
 * page's globals: a page can't see that it is being read. Chromium gives each
 * document a fresh isolated world, so element numbers start over with each
 * document.
 *
 * The function is sent to the page as its own source text, so it must not use
 * anything from this module: every helper lives inside it. Tests call it
 * directly on a DOM, and also run its source text, which proves it is
 * self-contained.
 *
 * Secret fields (password, current-password, new-password, one-time-code and
 * cc-* autocomplete, and any field once seen as one of those) never return
 * their value; they carry `value_hidden`, and a type, a select or an editing
 * key into one is refused. The `watch` request marks every secret field and
 * starts a MutationObserver, so a "show password" toggle after it still
 * counts. The tab sends it for each new document and when the person takes
 * the browser, but Electron runs no isolated-world script while the page is
 * still loading, so the watch starts only once the page stops loading: a
 * password the person shows before then, with no read in between, reads as
 * an ordinary field. It watches the document and the open shadow roots it
 * finds, and a toggle in a closed shadow root counts only once a read has
 * seen the field as secret. An element under another one (a cookie banner, a
 * modal's backdrop) reads as offscreen, as one outside the viewport does, and
 * gets no screenshot label. Challenge frames are reported when the person can
 * see them: the page lists its frame elements and whether each one shows, and
 * main joins them with the frame tree's URLs (`challengesFrom`), which counts
 * a check frame with no element in the DOM by its presence.
 */

import type { Challenge, PageCardGroup, PageDialog, PageElement, PageGrid, PageScroll, PageSection, PageSnapshot } from '../shared/browser-contract';

/** The isolated world every read runs in: not 0 (the page's) and not 999 (Electron's preload world). */
export const PAGE_WORLD_ID = 1031;

/** A read that takes longer than this answers 409 page_busy. */
export const PAGE_READ_TIMEOUT_MS = 10_000;

export interface PageWorldState {
  ids: Map<number, Element>;
  byElement: WeakMap<Element, number>;
  next: number;
  secret: WeakSet<Element>;
  /** The secret-field watch, once `watch` has started it on this document. */
  observer: MutationObserver | null;
  /** The document and the open shadow roots the watch observes. */
  watched: WeakSet<Node>;
  /** Node and text changes since the first `changes` request on this document. */
  changes: number;
  changeObserver: MutationObserver | null;
  /** What `markFields` saw before a type step's click: the text fields shown
      then and the box of the field the step names. */
  marked?: { id: number; fields: WeakSet<Element>; box: Box } | null;
  /** The on-screen elements at the last page read whose role and name no
      other listed element shared, with their centre in page coordinates,
      so a node the page redraws in place keeps its number. */
  lastSeen?: Map<number, SeenElement>;
}

export interface SeenElement {
  role: string;
  name: string;
  x: number;
  y: number;
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ElementBox extends Box {
  id: number;
}

export interface DomFrame {
  url: string;
  visible: boolean;
}

export type PageWorldRequest =
  | { kind: 'snapshot'; maxText: number; maxElements: number }
  | { kind: 'locate'; id: number; reveal: boolean }
  | { kind: 'focusedSecret' }
  /* Where the focus is while a type step types into element `id`. */
  | { kind: 'typingFocus'; id: number }
  /* The suggestions field `id` offers (Suggestions). */
  | { kind: 'suggestions'; id: number }
  | { kind: 'viewport' }
  /* Focuses a text field for typing; with `select`, selects its text so typing replaces it. */
  | { kind: 'focusField'; id: number; select: boolean }
  /* Before a type step clicks text field `id`: refuses as focusField does and
     notes the fields shown now (FieldMark). */
  | { kind: 'markFields'; id: number }
  /* After that click: the field the typing goes into (TypingTarget). */
  | { kind: 'typingTarget'; id: number; select: boolean }
  /* A slider's place on its scale and what it shows (SliderReading). */
  | { kind: 'slider'; id: number }
  /* Where a slider's handle is and the track it moves along (SliderTrack). */
  | { kind: 'sliderTrack'; id: number }
  /* Focuses an element for a key press; `editing` when the key edits text. */
  | { kind: 'focus'; id: number; editing: boolean }
  | { kind: 'select'; id: number; values: string[] }
  /* The control a click at this point of the viewport lands on. */
  | { kind: 'atPoint'; x: number; y: number }
  /* A cleaned HTML fragment around element `id` or a viewport point, at most
     `maxChars` long and `maxLevels` parents up (InspectResult). */
  | { kind: 'inspect'; target: { id: number } | { x: number; y: number }; maxChars: number; maxLevels: number }
  | { kind: 'watch' }
  /* Resolves once the page's nodes and text stop changing (QuietResult).
     `again`: the page went quiet once already in this wait, so the minimum
     for a debounced fetch has passed. `maxMs`: a shorter limit, for a wait
     inside a step. */
  | { kind: 'quiet'; again: boolean; maxMs?: number }
  /* How many node or text changes the document made since its first
     `changes` request (ChangeCount). Changes inside shadow roots don't count. */
  | { kind: 'changes' };

export interface RawSnapshot {
  url: string;
  title: string;
  scroll: PageScroll;
  elements: PageElement[];
  text: string;
  truncated: boolean;
  /** Every frame element in the page's DOM (open shadow roots included), and
      whether the person can see it: a non-empty box in the viewport, not hidden. */
  frames: DomFrame[];
  /** Boxes of the numbered elements a person sees (in the viewport, not
      covered), in CSS pixels, for screenshot labels. */
  boxes: ElementBox[];
  grids: PageGrid[];
  sections: PageSection[];
  cards: PageCardGroup[];
  dialog: PageDialog | null;
  viewport: { width: number; height: number };
}

export interface ChangeCount {
  count: number;
}

/** How a `quiet` request ended: `capped` when the page still changed at its time limit. */
export interface QuietResult {
  capped: boolean;
}

export type LocateResult =
  | { found: false }
  | {
    found: true;
    box: Box;
    shown: boolean;
    inViewport: boolean;
    /** Something else is on top of its visible part (B), as `covered` finds. */
    covered: boolean;
    /** A small spot around the point where the hit test finds it, when not
        covered (in one line of a link that wraps). A click aims there. */
    part?: Box;
    secret: boolean;
    disabled: boolean;
    tag: string;
    viewport: { width: number; height: number };
    /** A block in view cuts it off with its own edge (a strip of months, a
        filter list), so the page scrolls it in. Absent when the block is out
        of view or only the page's edge cuts it. */
    cutByBlock?: true;
  };

export type SelectResult =
  | { ok: true; chosen: string[] }
  | { ok: false; reason: 'not_found' | 'secret' | 'not_select' | 'no_option' | 'single'; options?: string[] };

/** The control under a point that a click there would press: a button, a
    link, a menu item, a tab, an option or another clickable element, with its
    element id. Null when the point is on none of those (plain content, a text
    field, a check box, a slider) or on a frame, whose inside isn't readable. */
export type PointControl = { id: number; role: string; name: string } | null;

/** `inspect`'s fragment: every numbered node carries `n`, and `elements`
    holds its page list element, and only those. `not_found`: the element is
    gone; `nothing`: no element at the point. */
export type InspectResult =
  | { ok: true; url: string; html: string; elements: PageElement[]; truncated: boolean }
  | { ok: false; reason: 'not_found' | 'nothing' };

/** A text field focused for typing. `selected`: its text is selected, so a
    Backspace clears it. `inEditor`: it sits inside a larger editable area, so a
    select-all key would select that whole area. A secret field is left alone, and
    `unfocusable` means the focus didn't land in it (a disabled or hidden field). */
export type FocusFieldResult =
  | { ok: true; selected: boolean; inEditor?: true }
  | { ok: false; reason: 'not_found' | 'secret' | 'not_text' | 'unfocusable' };

/** Text field `id` checked before a type step clicks it, refused as
    FocusFieldResult refuses. `click` is false for a date or time field, whose
    click puts the caret in the part under the pointer: it is focused instead. */
export type FieldMark =
  | { ok: true; click: boolean }
  | { ok: false; reason: 'not_found' | 'secret' | 'not_text' | 'unfocusable' };

/** The field a type step types into after its click: field `id`, or a field
    the click opened over it or in a dialog and moved the focus to (a search
    overlay). `focus_elsewhere`: the focus went to another field, element `id`. */
export type TypingTarget =
  | { ok: true; id: number; selected: boolean; inEditor?: true }
  | { ok: false; reason: 'not_found' | 'secret' | 'not_text' | 'unfocusable' }
  | { ok: false; reason: 'focus_elsewhere'; id: number };

/** A slider's place on its own scale and what the site says it shows.
    `paired`: another handle of the same slider sits beside it (a range),
    `partner` is where that one is and `end` which end of the range this one sets. */
export type SliderReading =
  | { ok: true; now: number; min: number; max: number; text: string; paired?: true; partner?: number; end?: 'min' | 'max' }
  | { ok: false; reason: 'not_found' | 'not_slider' | 'no_scale' | 'disabled' };

/** Where slider `id`'s handle is and the track it moves along, in viewport
    pixels, for a drag. Only a horizontal handle that is not a native input. */
export type SliderTrack =
  | { ok: true; handle: Box; track: Box }
  | { ok: false; reason: 'not_found' | 'no_track' };

/** An element focused for a key press. A secret one is left alone when the key edits text. */
export type FocusResult =
  | { ok: true }
  | { ok: false; reason: 'not_found' | 'secret' | 'unfocusable' };

/** The focus before each key of a type step: whether it is on a secret field,
    and whether it is still in the field the step types into. */
export interface TypingFocus {
  secret: boolean;
  inField: boolean;
}

/** Whether a field offers suggestions (aria-autocomplete list or both,
    aria-controls or aria-owns naming a list, or options shown now), and the
    names of the options shown: its list's, else the page's. */
export interface Suggestions {
  offered: boolean;
  names: string[];
}

/**
 * One read or one small DOM step, run in the isolated world. `world` is the
 * isolated world's own state object; `request` says what to do.
 */
export function pageWorld(doc: Document, world: PageWorldState, request: PageWorldRequest): unknown {
  const win = doc.defaultView as Window;
  const INTERACTIVE_ROLES = new Set([
    'button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'menuitemcheckbox',
    'menuitemradio', 'option', 'combobox', 'listbox', 'textbox', 'searchbox', 'slider',
    'spinbutton', 'treeitem',
  ]);
  const SECRET_AUTOCOMPLETE = /(^|\s)(current-password|new-password|one-time-code|cc-[a-z-]+)(\s|$)/;
  /* An ordinary field's value is read up to this many characters. */
  const MAX_VALUE_CHARS = 200;
  const NOT_TEXT_INPUTS = new Set(['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit']);
  /* `quiet`: this long without a node or text change, never sooner than the
     minimum (a debounced fetch, such as suggestions, gets time to land) unless
     asked again in the same wait, never later than the maximum. */
  const QUIET_SILENCE_MS = 300;
  const QUIET_MIN_MS = 500;
  const QUIET_MAX_MS = 3_000;
  const viewport = { width: Math.round(win.innerWidth), height: Math.round(win.innerHeight) };
  const clean = (value: string | null | undefined, max: number): string =>
    (value || '').replace(/\s+/g, ' ').trim().slice(0, max);

  const tagOf = (el: Element): string => el.tagName.toLowerCase();
  /* The nearest element that matches, from the DOM's own method: a form's
     field named "closest" takes that name's place on the form. */
  const closestTo = (el: Element | null, selector: string): Element | null => (el ? Element.prototype.closest.call(el, selector) : null);
  const inputType = (el: Element): string => (el.getAttribute('type') || 'text').toLowerCase();
  const editable = (el: Element): boolean => {
    const value = el.getAttribute('contenteditable');
    return value === '' || value === 'true' || value === 'plaintext-only';
  };
  /* Editable as part of an editor, its own attribute or not. */
  const contentEditable = (el: Element | null): boolean => (el as HTMLElement | null)?.isContentEditable === true;
  const EDITABLE = '[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"]';
  const inEditor = (el: Element): { inEditor?: true } => {
    const nested = (editable(el) || contentEditable(el))
      && (contentEditable(el.parentElement) || !!closestTo(el.parentElement, EDITABLE));
    return nested ? { inEditor: true } : {};
  };
  const boxOf = (el: Element): Box => {
    const rect = el.getBoundingClientRect();
    return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
  };
  const shown = (el: Element, box: Box): boolean => {
    if (box.width <= 0 || box.height <= 0) return false;
    const style = win.getComputedStyle(el);
    if (style.visibility === 'hidden' || style.display === 'none') return false;
    /* A native range input a site lays transparent over its own handle (Google's)
       still takes the clicks and keys, and its scale is what a step reads. */
    return Number(style.opacity || '1') > 0 || (tagOf(el) === 'input' && inputType(el) === 'range');
  };
  const inView = (box: Box): boolean =>
    box.x < viewport.width && box.y < viewport.height && box.x + box.width > 0 && box.y + box.height > 0;
  /* Where an element can show: the viewport cut by each ancestor whose
     overflow is not visible (a panel, a sliding month strip), per axis. A
     fixed element escapes them all, an absolute one those below its
     containing block. A hit test can't tell this at a point on the page's
     scroll bar. Ancestors that clip or contain by filter, contain or
     will-change are not read: those cases lean to visible, as before. */
  const viewportBox: Box = { x: 0, y: 0, width: viewport.width, height: viewport.height };
  const clipOf = new Map<Element, Box>();
  const innerClipOf = new Map<Element, Box>();
  const holdsAbsolute = new Map<Element, boolean>();
  const overlapOf = (a: Box, b: Box): Box => {
    const x = Math.max(a.x, b.x);
    const y = Math.max(a.y, b.y);
    return { x, y, width: Math.min(a.x + a.width, b.x + b.width) - x, height: Math.min(a.y + a.height, b.y + b.height) - y };
  };
  const parentOf = (el: Element): Element | null => {
    const up = el.parentNode;
    return up && up.nodeType === 11 ? (up as ShadowRoot).host ?? null : (el.parentElement);
  };
  /* The axes an element cuts its contents on. An empty value (a DOM without
     layout) counts as visible. The root's overflow, and the body's while the
     root's is visible, belongs to the viewport, so neither cuts. */
  const cutAxes = (el: Element): { x: boolean; y: boolean } => {
    const axes = (style: CSSStyleDeclaration) => {
      const x = style.overflowX || style.overflow;
      const y = style.overflowY || style.overflow;
      return { x: !!x && x !== 'visible', y: !!y && y !== 'visible' };
    };
    if (el === doc.documentElement) return { x: false, y: false };
    if (el === doc.body) {
      const root = axes(win.getComputedStyle(doc.documentElement));
      if (!root.x && !root.y) return { x: false, y: false };
    }
    return axes(win.getComputedStyle(el));
  };
  /* What an element leaves its contents to show in. */
  const clipWithin = (el: Element): Box => {
    const known = innerClipOf.get(el);
    if (known) return known;
    const clip = clipFor(el);
    const cut = cutAxes(el);
    let inner = clip;
    if (cut.x || cut.y) {
      const box = boxOf(el);
      const across = overlapOf(clip, box);
      inner = {
        x: cut.x ? across.x : clip.x,
        width: cut.x ? across.width : clip.width,
        y: cut.y ? across.y : clip.y,
        height: cut.y ? across.height : clip.height,
      };
    }
    innerClipOf.set(el, inner);
    return inner;
  };
  /* Whether an absolute element inside `el` takes it as its containing block. */
  const holdsAbsoluteIn = (el: Element): boolean => {
    let holds = holdsAbsolute.get(el);
    if (holds === undefined) {
      const style = win.getComputedStyle(el);
      holds = (!!style.position && style.position !== 'static') || (!!style.transform && style.transform !== 'none');
      holdsAbsolute.set(el, holds);
    }
    return holds;
  };
  const clipFor = (el: Element): Box => {
    const known = clipOf.get(el);
    if (known) return known;
    const style = win.getComputedStyle(el);
    let clip = viewportBox;
    if (style.position !== 'fixed') {
      let parent = parentOf(el);
      if (style.position === 'absolute') {
        while (parent && !holdsAbsoluteIn(parent)) parent = parentOf(parent);
      }
      if (parent) clip = clipWithin(parent);
    }
    clipOf.set(el, clip);
    return clip;
  };
  /* Whether the nearest ancestor whose own box doesn't hold the centre of
     `box` on an axis it clips, along the chain clipFor follows, is in view. */
  const cutByBlock = (el: Element, box: Box): boolean => {
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    for (let child = el; ;) {
      const style = win.getComputedStyle(child);
      if (style.position === 'fixed') return false;
      let parent = parentOf(child);
      if (style.position === 'absolute') {
        while (parent && !holdsAbsoluteIn(parent)) parent = parentOf(parent);
      }
      if (!parent) return false;
      const cut = cutAxes(parent);
      const own = boxOf(parent);
      const pastX = cut.x && (cx < own.x || cx > own.x + own.width);
      const pastY = cut.y && (cy < own.y || cy > own.y + own.height);
      if (pastX || pastY) {
        const visible = overlapOf(own, clipFor(parent));
        return visible.width >= 1 && visible.height >= 1;
      }
      child = parent;
    }
  };
  /* Cut off whole by an ancestor's edge: the person sees none of it. */
  const clippedAway = (el: Element, box: Box): boolean => {
    const part = overlapOf(box, clipFor(el));
    return part.width < 1 || part.height < 1;
  };
  const isSecret = (el: Element): boolean => {
    if (world.secret.has(el)) return true;
    const auto = (el.getAttribute('autocomplete') || '').toLowerCase();
    if ((tagOf(el) === 'input' && inputType(el) === 'password') || SECRET_AUTOCOMPLETE.test(auto)) {
      world.secret.add(el);
      return true;
    }
    return false;
  };
  /* An input or textarea a person types text into, or an editor. */
  const isTextField = (el: Element): boolean => tagOf(el) === 'textarea'
    || (tagOf(el) === 'input' && !NOT_TEXT_INPUTS.has(inputType(el)))
    || editable(el) || contentEditable(el);
  const isDisabled = (el: Element): boolean =>
    (el as HTMLButtonElement).disabled === true || el.getAttribute('aria-disabled') === 'true';

  const roleOf = (el: Element): string => {
    const explicit = (el.getAttribute('role') || '').trim().split(/\s+/)[0].toLowerCase();
    if (explicit && INTERACTIVE_ROLES.has(explicit)) return explicit;
    const tag = tagOf(el);
    if (tag === 'a') return el.hasAttribute('href') ? 'link' : '';
    if (tag === 'button' || tag === 'summary') return 'button';
    if (tag === 'select') return (el as HTMLSelectElement).multiple ? 'listbox' : 'combobox';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'iframe') return 'clickable';
    if (tag === 'input') {
      const type = inputType(el);
      if (type === 'hidden') return '';
      if (type === 'checkbox' || type === 'radio') return type;
      if (['button', 'submit', 'reset', 'image', 'file'].includes(type)) return 'button';
      if (type === 'range') return 'slider';
      if (type === 'search') return 'searchbox';
      if (type === 'number') return 'spinbutton';
      return 'textbox';
    }
    if (editable(el)) return 'textbox';
    const tabindex = el.getAttribute('tabindex');
    if (el.hasAttribute('onclick') || (tabindex !== null && tabindex !== '-1')) return 'clickable';
    return '';
  };

  /* Roles a click by position may not land on: one of them can commit
     something (Place order, Send, Delete), and only the agent's gate can tell
     which, so the step must name the element. */
  const POINT_CONTROL_ROLES = new Set([
    'button', 'link', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab', 'option', 'treeitem', 'clickable',
  ]);

  /* How many parents up a nameless slider's label is looked for, and where
     a long one is cut: a filter's title, not a paragraph. */
  const SLIDER_LABEL_DEPTH = 5;
  const SLIDER_LABEL_CHARS = 40;
  /* How many parents up a slider's track is looked for, and how many handles
     long it is at least. */
  const TRACK_DEPTH = 4;
  const TRACK_HANDLES = 4;

  /* How far a redrawn node's centre may sit from the one it replaces. */
  const REDRAWN_PX = 8;

  /* The element's id in this document, numbering it when it has none yet. */
  const idOf = (el: Element): number => {
    let id = world.byElement.get(el);
    if (id === undefined) {
      id = world.next;
      world.next += 1;
      world.byElement.set(el, id);
      world.ids.set(id, el);
    }
    return id;
  };

  const textOf = (el: Element): string => (el as HTMLElement).innerText ?? el.textContent ?? '';

  const NO_TEXT_TAGS = new Set(['script', 'style', 'noscript', 'template']);
  const hiddenPart = (el: Element): boolean =>
    el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true' || win.getComputedStyle(el).display === 'none';

  /* Labels' words, with pictures by alt and no style sheets or the control below them. Hidden
     parts stay, since the hold reads this name for a "Delete". They go past the shown words'
     120 characters instead of taking room from them, so neither cuts the other's "Delete" off.
     A label itself counts as shown, as aria-labelledby targets are often hidden. */
  const LABEL_TEXT_CHARS = 500;
  const HIDDEN_NAME_CHARS = 40;
  const labelsText = (labels: Element[], control: Element): string => {
    let shown = '';
    let hidden = '';
    const add = (words: string, inHidden: boolean) => {
      if (inHidden && hidden.length <= LABEL_TEXT_CHARS) hidden += words;
      if (!inHidden && shown.length <= LABEL_TEXT_CHARS) shown += words;
    };
    const walk = (node: Node, top: boolean, inHidden: boolean) => {
      if ((node === control && !top) || (shown.length > LABEL_TEXT_CHARS && hidden.length > LABEL_TEXT_CHARS)) return;
      if (node.nodeType === 3) {
        add(node.textContent || '', inHidden);
        return;
      }
      if (node.nodeType !== 1) return;
      const el = node as Element;
      if (NO_TEXT_TAGS.has(tagOf(el))) return;
      const below = inHidden || (!top && hiddenPart(el));
      if (tagOf(el) === 'img') add(` ${el.getAttribute('alt') || ''} `, below);
      el.childNodes.forEach((child) => walk(child, false, below));
    };
    for (const label of labels) {
      walk(label, true, false);
      add(' ', false);
      add(' ', true);
    }
    return `${clean(shown, 120)} ${clean(hidden, HIDDEN_NAME_CHARS)}`.trim();
  };

  /* A multi-value field (several airports in "From") shows its picks as list
     items beside its input: in the nearest of its parents, up to CHIP_DEPTH
     up, that holds a pick and no other text field. A pick is a shown list
     item whose one control is an icon button, its remove; a list item with a
     checkbox, a link or a worded button is a list of something else. */
  const CHIP_DEPTH = 3;
  const MAX_CHIPS = 5;
  const CHIP_CHARS = 80;
  const textField = (el: Element): boolean =>
    tagOf(el) === 'textarea' || (tagOf(el) === 'input' && !NOT_TEXT_INPUTS.has(inputType(el)));
  const textFieldsIn = (el: Element): Element[] => Array.from(el.querySelectorAll('input, textarea')).filter(textField);
  const isPick = (item: Element): boolean => {
    if (hiddenPart(item)) return false;
    const controls = Array.from(item.querySelectorAll('*')).filter((el) => roleOf(el) !== '');
    if (controls.length !== 1 || !['button', 'clickable'].includes(roleOf(controls[0]))) return false;
    return !/[\p{L}\p{N}]/u.test(textOf(controls[0]));
  };
  const picksIn = (box: Element): Element[] => Array.from(box.querySelectorAll('[role="listitem"]')).filter(isPick);
  const chipsBoxOf = (field: Element): Element | null => {
    let around = field.parentElement;
    for (let depth = 0; around && depth < CHIP_DEPTH; depth += 1, around = around.parentElement) {
      if (textFieldsIn(around).length > 1) return null;
      if (picksIn(around).length) return around;
    }
    return null;
  };
  /* A pick's words, without its remove control or parts hidden inside it. */
  const chipText = (item: Element): string => {
    let text = '';
    const walk = (node: Node) => {
      if (node.nodeType === 3) text += ` ${node.textContent || ''}`;
      if (node.nodeType !== 1 || roleOf(node as Element) !== '' || hiddenPart(node as Element)) return;
      node.childNodes.forEach(walk);
    };
    item.childNodes.forEach(walk);
    return clean(text, CHIP_CHARS);
  };
  const chipsOf = (field: Element): string[] => {
    const box = chipsBoxOf(field);
    if (!box) return [];
    return picksIn(box)
      .filter((item) => !item.contains(field))
      .map(chipText)
      .filter(Boolean)
      .slice(0, MAX_CHIPS);
  };
  /* The pick a remove button belongs to, so two "Remove value" buttons differ. */
  const chipOfButton = (button: Element): string => {
    const item = button.closest('[role="listitem"]');
    if (!item || !isPick(item)) return '';
    let around = item.parentElement;
    for (let depth = 0; around && depth <= CHIP_DEPTH; depth += 1, around = around.parentElement) {
      const fields = textFieldsIn(around);
      if (fields.length > 1) return '';
      if (fields.length === 1) return chipsBoxOf(fields[0])?.contains(item) ? chipText(item) : '';
    }
    return '';
  };

  const nameOf = (el: Element, role: string): string => {
    const own = ownNameOf(el, role);
    const chip = role === 'button' ? chipOfButton(el) : '';
    return chip && !own.includes(chip) ? clean(`${own}: ${chip}`, 120) : own;
  };

  const ownNameOf = (el: Element, role: string): string => {
    const aria = clean(el.getAttribute('aria-label'), 120);
    if (aria) return aria;
    const labelledBy = el.getAttribute('aria-labelledby');
    if (labelledBy) {
      const targets = labelledBy.split(/\s+/).map((id) => doc.getElementById(id)).filter((target) => target !== null);
      const text = labelsText(targets, el);
      if (text) return text;
    }
    const labels = (el as HTMLInputElement).labels;
    if (labels && labels.length) {
      const text = labelsText(Array.from(labels), el);
      if (text) return text;
    }
    const tag = tagOf(el);
    if (tag === 'iframe') return clean(el.getAttribute('title') || el.getAttribute('name') || 'frame', 120);
    if (tag === 'input' && ['button', 'submit', 'reset'].includes(inputType(el))) {
      return clean((el as HTMLInputElement).value || inputType(el), 120);
    }
    if (role === 'textbox' || role === 'searchbox' || role === 'combobox' || role === 'listbox' || role === 'spinbutton') {
      const hint = clean(el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('name'), 120);
      if (hint) return hint;
    }
    const text = clean(textOf(el), 120);
    if (text) return text;
    const img = el.querySelector('img[alt]');
    const named = clean(img?.getAttribute('alt') || el.getAttribute('title') || el.getAttribute('placeholder'), 120);
    return named || role !== 'slider' ? named : sliderLabel(el);
  };

  /* A slider's place on its scale: a native range input's value, min and
     max, or an ARIA slider's aria-valuenow, -min and -max; what it shows is
     its aria-valuetext when it has one. */
  const sliderOf = (el: Element): { now: number; min: number; max: number; text: string } | null => {
    const native = tagOf(el) === 'input' && inputType(el) === 'range';
    const read = (name: string, fallback: number): number => {
      const raw = native ? (el as HTMLInputElement)[name as 'value' | 'min' | 'max'] : el.getAttribute(`aria-value${name === 'value' ? 'now' : name}`);
      return raw === null || raw === '' ? fallback : Number(raw);
    };
    if (!native && (roleOf(el) !== 'slider' || el.getAttribute('aria-valuenow') === null)) return null;
    const scale = { now: read('value', NaN), min: read('min', 0), max: read('max', 100) };
    if (![scale.now, scale.min, scale.max].every(Number.isFinite)) return null;
    return { ...scale, text: clean(el.getAttribute('aria-valuetext'), MAX_VALUE_CHARS) || String(scale.now) };
  };

  /* Whether another handle of the same slider sits beside `el`: within two
     parents, on the same line along the slider and on the same scale, as a
     range slider's two handles are. A slider stacked under it is on another
     line. A native range input moves itself on every key, so it has none. */
  const secondHandle = (el: Element, scale: { min: number; max: number }): Element | null => {
    if (tagOf(el) === 'input') return null;
    const vertical = el.getAttribute('aria-orientation') === 'vertical';
    const box = el.getBoundingClientRect();
    const across = (b: DOMRect): number => (vertical ? b.left + b.width / 2 : b.top + b.height / 2);
    const reach = Math.max(vertical ? box.width : box.height, 1) / 2;
    let around = el.parentElement;
    for (let depth = 0; around && depth < 2; depth += 1, around = around.parentElement) {
      for (const other of Array.from(around.querySelectorAll('[role="slider"], input[type="range"]'))) {
        if (other === el || Math.abs(across(other.getBoundingClientRect()) - across(box)) > reach) continue;
        const its = sliderOf(other);
        if (its && its.min === scale.min && its.max === scale.max) return other;
      }
    }
    return null;
  };

  /* A nameless slider with a scale: the first words before it in the smallest
     block around it that holds no other shown slider, and which end of a range
     it sets. One with no scale stays nameless, so the gate still holds a drag. */
  const sliderLabel = (el: Element): string => {
    const scale = sliderOf(el);
    if (!scale) return '';
    const other = secondHandle(el, scale);
    const bodyBox = doc.body ? boxOf(doc.body) : null;
    const laidOut = !!bodyBox && (bodyBox.width > 0 || bodyBox.height > 0);
    const seen = (it: Element | null): boolean => !laidOut || (!!it && shown(it, boxOf(it)));
    let label = '';
    let around = el.parentElement;
    for (let depth = 0; around && depth < SLIDER_LABEL_DEPTH && !label; depth += 1, around = around.parentElement) {
      if (around === doc.body) break;
      const sliders = Array.from(around.querySelectorAll('[role="slider"], input[type="range"]'));
      if (sliders.some((it) => it !== el && it !== other && seen(it))) break;
      const walker = doc.createTreeWalker(around, 4);
      for (let node = walker.nextNode(); node && !label; node = walker.nextNode()) {
        if (el.compareDocumentPosition(node) & 4) break;
        const holder = node.parentElement;
        // The other handle's own text (a tooltip) is its value, not a title.
        if ((other && holder && other.contains(holder)) || !seen(holder)) continue;
        const words = clean(node.textContent, SLIDER_LABEL_CHARS);
        if (/\p{L}/u.test(words)) label = words;
      }
    }
    if (!other) return label;
    const end = rangeEnd(el, other, scale);
    return label ? `${label} (${end})` : end;
  };

  /* Which end of a range handle `el` sets, beside its other handle: by value, or by order when both are equal. */
  const rangeEnd = (el: Element, other: Element, scale: { now: number }): 'min' | 'max' => {
    const its = sliderOf(other);
    const after = (other.compareDocumentPosition(el) & 4) !== 0;
    return (its && its.now !== scale.now ? scale.now > its.now : after) ? 'max' : 'min';
  };

  /* The track a slider's handle moves along: the nearest of its parents that
     spans the handle and is several handles long. */
  const sliderTrack = (el: Element): SliderTrack => {
    if (tagOf(el) === 'input' || el.getAttribute('aria-orientation') === 'vertical') return { ok: false, reason: 'no_track' };
    const handle = boxOf(el);
    const middle = handle.x + handle.width / 2;
    let around = el.parentElement;
    for (let depth = 0; around && depth < TRACK_DEPTH; depth += 1, around = around.parentElement) {
      const box = boxOf(around);
      if (box.width >= TRACK_HANDLES * Math.max(handle.width, 1) && box.x <= middle && box.x + box.width >= middle) {
        return { ok: true, handle, track: box };
      }
    }
    return { ok: false, reason: 'no_track' };
  };

  /* The facts below say what a step on an element can't do, so anton can let
     it run without asking the person, and which form the element belongs to.
     Each of the first four is given only when the page shows it: a handler a
     script adds to an element leaves no mark to read. */

  /* Attributes that send something other than a GET: a method (Rails, Turbo)
     or a request (htmx). */
  const WRITE_ATTRIBUTES = ['data-method', 'data-turbo-method', ...['post', 'put', 'patch', 'delete'].flatMap((verb) => [`hx-${verb}`, `data-hx-${verb}`])];
  const writes = (el: Element): boolean => WRITE_ATTRIBUTES.some((name) => el.hasAttribute(name));

  /* Attributes that make a click do more than open a link: a handler of a
     click or a press, inline or a framework's (Alpine, Vue, Livewire, htmx,
     AngularJS, Phoenix) with any modifiers after it, or a question to confirm. */
  const PRESS_HANDLER = /^(on|@|x-on:|v-on:|wire:|phx-|(data-)?(hx-on[:-]|ng-))(click|mouse(down|up)|pointer(down|up)|touch(start|end))(\.|$)/;
  const CONFIRMS = /^(data-(turbo-)?|(data-)?hx-)confirm$/;
  /* Stimulus (data-action) and Closure (jsaction) name the event of each
     handler in the value, and mean a click where they name none. */
  const NAMES_EVENT = new Map<string, (entry: string) => boolean>([
    ['data-action', (entry) => entry.includes('#') && /.(->|:)./.test(entry.split('#', 1)[0])],
    ['jsaction', (entry) => entry.includes(':')],
  ]);
  const PRESS_EVENT = /^(click|mouse(down|up)|pointer(down|up)|touch(start|end))/;
  /* The names come from a method, since a form's field named "attributes"
     takes that name's place on the form. */
  const actsOnPress = (el: Element): boolean => writes(el) || el.getAttributeNames().some((attribute) => {
    const name = attribute.toLowerCase();
    const value = el.getAttribute(attribute) ?? '';
    const namesEvent = NAMES_EVENT.get(name);
    if (namesEvent) return value.split(/[\s;]+/).some((entry) => entry !== '' && (!namesEvent(entry) || PRESS_EVENT.test(entry)));
    if (name === 'up-method') return value.toLowerCase() !== 'get';
    return PRESS_HANDLER.test(name) || CONFIRMS.test(name);
  });
  /* Whether a click on a link may press something it holds: a control, or an
     element with a handler of its own. A part that only takes the focus, such
     as a word with a tooltip, is neither. */
  const pressesPart = (link: Element): boolean =>
    elementsIn(link).some((part) => actsOnPress(part) || !['', 'link', 'clickable'].includes(roleOf(part)));

  /* The http(s) address a link or a form names. An empty one and one that
     starts with "#" name none, and are most often a script's. That is read
     before the address is resolved: on a page with a base address, "#"
     resolves to another document. */
  const addressOf = (attribute: string | null): URL | null => {
    const named = (attribute ?? '').trim();
    if (!named || named.startsWith('#')) return null;
    try {
      const to = new URL(named, doc.baseURI);
      return to.protocol === 'https:' || to.protocol === 'http:' ? to : null;
    } catch {
      return null;
    }
  };
  /* Where a plain link goes: an address of another document. */
  const plainHref = (el: Element, role: string): string | null => {
    if (role !== 'link' || tagOf(el) !== 'a') return null;
    const to = addressOf(el.getAttribute('href'));
    if (!to || to.href.split('#')[0] === win.location.href.split('#')[0]) return null;
    return actsOnPress(el) || pressesPart(el) ? null : to.href;
  };

  /* Whether a click opens or closes a menu, a dialog or a section. */
  const opensPart = (el: Element): boolean => {
    const popup = (el.getAttribute('aria-haspopup') || 'false').toLowerCase();
    return tagOf(el) === 'summary' || ['true', 'false'].includes((el.getAttribute('aria-expanded') || '').toLowerCase()) || popup !== 'false';
  };

  /* The form an element belongs to: its owner, which form="id" names from
     anywhere, else the form around one drawn from a plain element (a switch). */
  const formOf = (el: Element): Element | null => ('form' in el ? (el as HTMLInputElement).form : closestTo(el, 'form'));
  const isSubmit = (el: Element): boolean =>
    ['button', 'input'].includes(tagOf(el)) && ['submit', 'image'].includes((el as HTMLButtonElement).type);
  /* The forms with a submit button, numbered in document order, and whether
     one of their buttons sends something other than a GET. Read once for the
     whole request, since a page can have thousands of fields. The buttons are
     looked up from the document, not the form: a field named "elements" or
     "querySelectorAll" takes that name's place on its form. */
  let submitForms: Map<Element, { number: number; writes: boolean }> | null = null;
  const submitFormOf = (el: Element): { number: number; writes: boolean } | undefined => {
    const form = formOf(el);
    if (!form) return undefined;
    if (!submitForms) {
      const all = elementsIn(doc);
      const writing = new Map<Element, boolean>();
      for (const button of all.filter(isSubmit)) {
        const owner = formOf(button);
        const method = (button.getAttribute('formmethod') || 'get').toLowerCase();
        if (owner) writing.set(owner, writing.get(owner) || writes(button) || method !== 'get');
      }
      submitForms = new Map(all.filter((it) => writing.has(it)).map((it, at) => [it, { number: at + 1, writes: writing.get(it) === true }]));
    }
    return submitForms.get(form);
  };

  /* Whether Enter in a text field only searches. In a search landmark it
     does, unless the form there posts. Elsewhere the field is a search field
     and its form says that it sends a GET: a form with no method and no
     address is a script's, which can save anything. */
  const searchesOnEnter = (el: Element, role: string, name: string): boolean => {
    if (!textField(el) || isSecret(el)) return false;
    const form = formOf(el);
    const landmark = closestTo(form ?? el, '[role="search"], search');
    const top = form ?? landmark;
    if (!top || writes(top) || submitFormOf(el)?.writes) return false;
    for (let at: Element | null = el; at && at !== top; at = at.parentElement) if (writes(at)) return false;
    const method = form?.getAttribute('method')?.toLowerCase();
    if (landmark) return method !== 'post' && method !== 'dialog';
    const gets = method === 'get' || (method === undefined && addressOf(top.getAttribute('action')) !== null);
    return gets && (inputType(el) === 'search' || role === 'searchbox' || /^search\b/i.test(name));
  };

  /* The parts of a form a person fills in, by role. */
  const FIELD_ROLES = new Set(['textbox', 'searchbox', 'combobox', 'listbox', 'spinbutton', 'checkbox', 'radio', 'switch', 'slider']);

  const describe = (el: Element, id: number, role: string, offscreen: boolean): Record<string, unknown> => {
    const entry: Record<string, unknown> = { id, role, name: nameOf(el, role) };
    const tag = tagOf(el);
    if (isSecret(el)) {
      entry.value_hidden = true;
      if (tag === 'input' && inputType(el) === 'password') entry.type = 'password';
    } else if (tag === 'select') {
      const select = el as HTMLSelectElement;
      entry.value = clean(Array.from(select.selectedOptions).map((o) => o.label || o.text).join(', '), MAX_VALUE_CHARS);
      entry.options = Array.from(select.options).slice(0, 50).map((o) => clean(o.label || o.text, 120));
    } else if (tag === 'textarea' || (tag === 'input' && role !== 'button' && role !== 'checkbox' && role !== 'radio')) {
      const value = (el as HTMLInputElement).value;
      if (value) entry.value = value.slice(0, MAX_VALUE_CHARS);
      const chosen = textField(el) ? chipsOf(el) : [];
      if (chosen.length) entry.chosen = chosen;
    } else if (editable(el)) {
      const value = clean(el.textContent, MAX_VALUE_CHARS);
      if (value) entry.value = value;
    }
    if (role === 'checkbox' || role === 'radio' || role === 'switch') {
      const aria = el.getAttribute('aria-checked');
      entry.checked = aria !== null ? aria === 'true' : (el as HTMLInputElement).checked === true;
    }
    if (isDisabled(el)) entry.disabled = true;
    if (offscreen) entry.offscreen = true;
    if (deepActive() === el) entry.focused = true;
    const href = plainHref(el, role);
    if (href) entry.href = href;
    if (opensPart(el)) entry.opens = true;
    /* A text field whose form has a submit button: typing alone sends nothing. */
    const form = submitFormOf(el);
    if (form && textField(el)) entry.in_form = true;
    if (searchesOnEnter(el, role, String(entry.name))) entry.searches = true;
    if (form && (textField(el) || FIELD_ROLES.has(role) || isSubmit(el))) entry.form = form.number;
    const slider = role === 'slider' ? sliderOf(el) : null;
    if (slider) {
      entry.value = slider.text;
      entry.range = { now: slider.now, min: slider.min, max: slider.max };
    }
    return entry;
  };

  const elementsIn = (root: Node): Element[] => {
    const found: Element[] = [];
    const visit = (from: Node) => {
      const walker = doc.createTreeWalker(from, 1);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const el = node as Element;
        found.push(el);
        if (el.shadowRoot) visit(el.shadowRoot);
      }
    };
    visit(root);
    return found;
  };

  /* The deepest element at a point of the viewport, inside open shadow roots too. */
  const deepAt = (x: number, y: number): Element | null => {
    let el: Element | null = typeof doc.elementFromPoint === 'function' ? doc.elementFromPoint(x, y) : null;
    while (el?.shadowRoot) {
      const inner = el.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === el) break;
      el = inner;
    }
    return el;
  };

  /* The parts of `el` in the viewport: one box per line of an element that
     wraps (a link can start and end mid-line), else its box. */
  const MAX_HIT_PARTS = 4;
  const partsInView = (el: Element, box: Box): Box[] => {
    const rects = typeof el.getClientRects === 'function' ? Array.from(el.getClientRects()) : [];
    const boxes = rects.length > 1 ? rects.map((r) => ({ x: r.left, y: r.top, width: r.width, height: r.height })) : [box];
    const parts: Box[] = [];
    for (const part of boxes) {
      const x = Math.max(part.x, 0);
      const y = Math.max(part.y, 0);
      const width = Math.min(part.x + part.width, viewport.width) - x;
      const height = Math.min(part.y + part.height, viewport.height) - y;
      if (width > 0 && height > 0) parts.push({ x, y, width, height });
    }
    return parts.slice(0, MAX_HIT_PARTS);
  };

  /* How big the spot a click aims at is, around the point where the hit test
     found the element. */
  const HIT_SPOT_PX = 8;
  const TRAILING_ARROWS = /[\s▾▼▿▽⌄˅⌵↓⏷⯆]+$/u;
  /* A spot around the point where the hit test finds `el` in the viewport, at
     the centre of a part or at two more points along it; null when another
     element covers every part. A hit in one of its labels is a hit, since
     custom check boxes hide the real input under a styled label. So is a hit
     in a list box's face: an aria-hidden sibling a site draws over it that
     shows its chosen option. No element at a point means the document has no
     layout, so nothing counts as covered, and a pointer-events none element
     gives its whole part. */
  const hitPart = (el: Element, box: Box): Box | null => {
    const parts = partsInView(el, box);
    if (typeof doc.elementFromPoint !== 'function' || win.getComputedStyle(el).pointerEvents === 'none') return parts[0] ?? box;
    const enclosing = closestTo(el.parentElement, 'label');
    const chosen = tagOf(el) === 'select' ? clean((el as HTMLSelectElement).selectedOptions[0]?.text, 500) : '';
    // A face ends with the chosen option as a word of its own, an arrow after it aside: "Qty: 1 ▾", not "Only 1 left".
    const showsChosen = (text: string): boolean => {
      const want = chosen.replace(TRAILING_ARROWS, '');
      const shown = text.replace(TRAILING_ARROWS, '');
      return want !== '' && shown.endsWith(want) && !/[\p{L}\p{N}]$/u.test(shown.slice(0, -want.length));
    };
    const isFace = (at: Element): boolean => at.parentElement === el.parentElement && at.getAttribute('aria-hidden') === 'true'
      && showsChosen(clean(at.textContent, 500));
    const isOwn = (at: Node): boolean => at === el || at === enclosing
      || (at.nodeType === 1 && tagOf(at as Element) === 'label' && (at as HTMLLabelElement).control === el)
      || (chosen !== '' && at.nodeType === 1 && isFace(at as Element));
    for (const part of parts) {
      const x = part.x + part.width / 2;
      const y = part.y + part.height / 2;
      const points = part.width >= part.height
        ? [[x, y], [part.x + part.width / 4, y], [part.x + (part.width * 3) / 4, y]]
        : [[x, y], [x, part.y + part.height / 4], [x, part.y + (part.height * 3) / 4]];
      for (const [px, py] of points) {
        // Only the point the hit test found is surely the element's: a cover can sit over the rest.
        // Centred on the point and shrunk to stay inside the part, so it never slides toward a cover.
        const width = Math.min(HIT_SPOT_PX, 2 * (px - part.x), 2 * (part.x + part.width - px));
        const height = Math.min(HIT_SPOT_PX, 2 * (py - part.y), 2 * (part.y + part.height - py));
        const spot = { x: px - width / 2, y: py - height / 2, width, height };
        const hit = deepAt(px, py);
        if (!hit) return spot;
        // Through the slot a node is drawn in: a web component's icon sits in its button there.
        for (let at: Node | null = hit; at; at = (at as Element).assignedSlot ?? parentAcross(at)) {
          if (isOwn(at)) return spot;
        }
      }
    }
    return null;
  };
  const covered = (el: Element, box: Box): boolean => hitPart(el, box) === null;

  /* A check box or radio a page hides and draws in its label (a styled box
     there): what a person sees and clicks is the label, so its box stands in
     for the input's. The input keeps its number, role and state. */
  const MIN_DRAWN_PX = 4;
  const labelOf = (el: Element): Element | null => {
    const wrapping = closestTo(el.parentElement, 'label');
    if (wrapping) return wrapping;
    const id = el.getAttribute('id');
    if (!id) return null;
    const root = el.getRootNode() as Document | ShadowRoot;
    return Array.from(root.querySelectorAll('label')).find((label) => label.htmlFor === id) ?? null;
  };
  const drawnBy = (el: Element): Element => {
    if (tagOf(el) !== 'input' || (inputType(el) !== 'checkbox' && inputType(el) !== 'radio')) return el;
    const box = boxOf(el);
    const drawn = shown(el, box) && box.width >= MIN_DRAWN_PX && box.height >= MIN_DRAWN_PX;
    if (drawn && !(inView(box) && covered(el, box))) return el;
    const label = labelOf(el);
    return label && shown(label, boxOf(label)) ? label : el;
  };

  /* The text a person sees: text whose element meets the viewport, in page
     order; a new line where the next text sits on another line. Text inside
     `listed` is left out: the model reads it in the element list or a grid.
     A document with no layout (no box for its body) gives its whole text. */
  const screenText = (body: HTMLElement, listed: Set<Element>): string => {
    const bodyBox = boxOf(body);
    if (bodyBox.width <= 0 && bodyBox.height <= 0) return textOf(body);
    const inListed = new Map<Element, boolean>();
    const isListed = (el: Element | null): boolean => {
      if (!el) return false;
      if (!inListed.has(el)) inListed.set(el, listed.has(el) || isListed(el.parentElement));
      return inListed.get(el) as boolean;
    };
    const seenBoxes = new Map<Element, Box | null>();
    const seenBox = (el: Element): Box | null => {
      if (!seenBoxes.has(el)) {
        const box = boxOf(el);
        seenBoxes.set(el, inView(box) && shown(el, box) && !clippedAway(el, box) ? box : null);
      }
      return seenBoxes.get(el) ?? null;
    };
    let text = '';
    let lastTop: number | null = null;
    const walker = doc.createTreeWalker(body, 4);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const words = (node.textContent || '').replace(/\s+/g, ' ').trim();
      const parent = node.parentElement;
      if (!words || !parent || NO_TEXT_TAGS.has(tagOf(parent)) || isListed(parent)) continue;
      const box = seenBox(parent);
      if (!box) continue;
      text += (lastTop === null ? '' : Math.abs(box.y - lastTop) < 4 ? ' ' : '\n') + words;
      lastTop = box.y;
    }
    return text;
  };

  /* Grids the model reads drawn as grids (a date picker's month): a table
     with role grid, or a data table (not role presentation or none), of at
     least 2 rows and 2 columns. A listed control is a cell of it when its
     cell holds no other listed element and shows a short text; a grid of
     fewer than MIN_GRID_CELLS such cells is left as a list. So is a table
     with a body cell that shows text and holds no such control, since the
     grid would drop that text. Grids built of divs are not read. */
  const GRID_CELL_ROLES = new Set([
    'button', 'link', 'checkbox', 'radio', 'switch', 'option', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio',
    'treeitem', 'clickable',
  ]);
  const MAX_CELL_TEXT = 20;
  const MIN_GRID_CELLS = 4;
  /* Colspans can push a column index to about a million, and the agent draws
     every column up to it. A month needs 7. */
  const MAX_GRID_COLUMNS = 31;
  const headerRows = (table: HTMLTableElement): HTMLTableRowElement[] => {
    const rows = Array.from(table.rows);
    const head = rows.filter((row) => row.parentElement !== null && tagOf(row.parentElement) === 'thead');
    if (head.length) return head;
    const first = rows[0];
    return first && first.cells.length && Array.from(first.cells).every((cell) => tagOf(cell) === 'th') ? [first] : [];
  };
  /* The grid's label and the elements it was read from. */
  const gridLabel = (table: HTMLTableElement): { label: string; from: Element[] } => {
    const aria = clean(table.getAttribute('aria-label'), 120);
    if (aria) return { label: aria, from: [] };
    const labelledBy = table.getAttribute('aria-labelledby');
    const byEls = labelledBy ? labelledBy.split(/\s+/).flatMap((id) => doc.getElementById(id) ?? []) : [];
    const byIds = clean(byEls.map((el) => el.textContent || '').join(' '), 120);
    if (byIds) return { label: byIds, from: byEls };
    const caption = clean(table.caption?.textContent, 120);
    if (caption) return { label: caption, from: [] };
    const before = table.previousElementSibling;
    return before && /^h[1-6]$/.test(tagOf(before)) ? { label: clean(before.textContent, 120), from: [before] } : { label: '', from: [] };
  };
  /* Marks the cells in `entries` and returns the grids, with the tables
     (and their labels' elements) that have a cell on screen (`seen`). */
  const markGrids = (listed: Element[], entries: Record<string, unknown>[], seen: boolean[]): { grids: PageGrid[]; drawn: Element[] } => {
    const cellOf = new Map<Element, HTMLTableCellElement>();
    const inCell = new Map<HTMLTableCellElement, number>();
    for (const el of listed) {
      const cell = closestTo(el, 'td, th') as HTMLTableCellElement | null;
      if (!cell) continue;
      cellOf.set(el, cell);
      inCell.set(cell, (inCell.get(cell) ?? 0) + 1);
    }
    const byTable = new Map<HTMLTableElement, number[]>();
    listed.forEach((el, index) => {
      const cell = cellOf.get(el);
      if (!cell || inCell.get(cell) !== 1 || !GRID_CELL_ROLES.has(String(entries[index].role))) return;
      const table = cell.closest('table');
      const tableRole = (table?.getAttribute('role') || '').toLowerCase();
      if (!table || tableRole === 'presentation' || tableRole === 'none') return;
      if (clean(textOf(cell), MAX_CELL_TEXT + 1).length > MAX_CELL_TEXT) return;
      byTable.set(table, [...(byTable.get(table) ?? []), index]);
    });
    const grids: PageGrid[] = [];
    const drawn: Element[] = [];
    for (const [table, found] of byTable) {
      const header = headerRows(table);
      // A control in a header row (a month's arrows) stays a plain element.
      const indexes = found.filter((index) => !header.includes(cellOf.get(listed[index])?.parentElement as HTMLTableRowElement));
      const rows = Array.from(table.rows).filter((row) => !header.includes(row));
      const width = Math.max(0, ...rows.map((row) => row.cells.length));
      if (indexes.length < MIN_GRID_CELLS || rows.length < 2 || width < 2) continue;
      const gridCells = new Set(indexes.map((index) => cellOf.get(listed[index])));
      if (rows.some((row) => Array.from(row.cells).some((cell) => !gridCells.has(cell) && clean(textOf(cell), 1)))) continue;
      const cols = indexes.map((index) => {
        const cell = cellOf.get(listed[index]) as HTMLTableCellElement;
        let col = 0;
        for (const other of Array.from((cell.parentElement as HTMLTableRowElement).cells)) {
          if (other === cell) break;
          col += other.colSpan || 1;
        }
        return col;
      });
      if (cols.some((col) => col >= MAX_GRID_COLUMNS)) continue;
      const id = grids.length + 1;
      const headCells = header.length ? Array.from(header[header.length - 1].cells).slice(0, MAX_GRID_COLUMNS) : [];
      const columns = headCells.map((cell) => clean(textOf(cell), MAX_CELL_TEXT));
      const { label, from } = gridLabel(table);
      grids.push({ id, label, columns });
      if (indexes.some((index) => seen[index])) drawn.push(table, ...from);
      for (const [at, index] of indexes.entries()) {
        const cell = cellOf.get(listed[index]) as HTMLTableCellElement;
        const row = cell.parentElement as HTMLTableRowElement;
        entries[index].cell = { grid: id, row: rows.indexOf(row), col: cols[at] };
        const shows = clean(textOf(cell), MAX_CELL_TEXT);
        if (shows && shows !== entries[index].name) entries[index].text = shows;
      }
    }
    return { grids, drawn };
  };

  /* Months drawn as day buttons without a table (Google, Kayak): a run of
     listed controls in page order, all of one size, whose text is a day
     number, alone or with a price, the number growing (31 then 1 starts the
     next month), at least MIN_DAY_CELLS of them in two or more rows, each in
     the column its day falls on in a week of 7. Past days without a button and a month cut by
     its frame's edge still fit. The label comes from the days' own dates
     (data-iso, data-date) when they carry them, else from an aria-label or
     the text just above the month; a row of 7 short words above it gives
     the weekday columns. */
  const DAY_CELL = /^([1-9]|[12]\d|3[01])(?:\s+(.*))?$/;
  /* What may follow the day: a price, with its currency as a symbol or a
     short word ("kr", "zł", "US$", "EUR") and a word for thousands. */
  const PRICE_REST = /^(?=\D*\d)(?:[\d\s.,]|\p{Sc}|\p{L}{1,3}\.?(?!\p{L}))+$/u;
  const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})/;
  const MIN_DAY_CELLS = 7;
  const MAX_MONTH_LABEL = 40;
  const LABEL_LEVELS = 4;
  const dayOfText = (text: string): number | null => {
    const match = DAY_CELL.exec(text);
    // A vowel sign is a mark, not a letter: left in, it would split a word.
    if (!match || (match[2] && !PRICE_REST.test(match[2].replace(/\p{M}/gu, '')))) return null;
    return Number(match[1]);
  };
  const lowestCommon = (els: Element[]): Element => {
    let common = els[0].parentElement ?? els[0];
    while (!els.every((el) => common.contains(el)) && common.parentElement) common = common.parentElement;
    return common;
  };
  /* A weekday row: 7 short words with letters, never a row of past days' numbers. */
  const weekdayWords = (text: string): string[] | null => {
    const words = text.split(' ');
    return words.length === 7 && words.every((word) => word.length <= 3 && /\p{L}/u.test(word)) ? words : null;
  };
  /* The month and year the days' own dates name, in the page's language. */
  const isoLabel = (els: Element[], days: number[], within: Element): string => {
    let month = '';
    for (const [at, el] of els.entries()) {
      const holder = el.closest('[data-iso], [data-date]');
      if (!holder || !within.contains(holder)) return '';
      const match = ISO_DAY.exec(holder.getAttribute('data-iso') || holder.getAttribute('data-date') || '');
      if (!match || Number(match[3]) !== days[at]) return '';
      if (month && month !== `${match[1]}-${match[2]}`) return '';
      month = `${match[1]}-${match[2]}`;
    }
    const [year, number] = month.split('-').map(Number);
    // A local date, so no time zone moves it into the month before.
    const first = new Date(year, number - 1, 1);
    const options: Intl.DateTimeFormatOptions = { month: 'long', year: 'numeric' };
    try {
      return first.toLocaleDateString(doc.documentElement.lang || undefined, options);
    } catch (error) {
      // A lang Intl can't read ("en_US", common on PHP sites): the browser's own language.
      if (!(error instanceof RangeError)) throw error;
      return first.toLocaleDateString(undefined, options);
    }
  };
  /* Whether every text under `box` is in one of `parts` or a bare day number. */
  const onlyDays = (box: Element, parts: Element[]): boolean => {
    const walker = doc.createTreeWalker(box, 4);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const words = (node.textContent || '').trim();
      if (!words || /^\d{1,2}$/.test(words) || parts.some((part) => part.contains(node))) continue;
      return false;
    }
    return true;
  };
  const markDayGrids = (
    listed: Element[], entries: Record<string, unknown>[], orders: number[], seen: boolean[], firstId: number,
  ): { grids: PageGrid[]; drawn: Element[] } => {
    type Day = { el: Element; index: number; day: number; box: Box; shows: string };
    const days: Day[] = [];
    listed.forEach((el, index) => {
      if (entries[index].cell || !GRID_CELL_ROLES.has(String(entries[index].role))) return;
      const shows = clean(textOf(el), MAX_CELL_TEXT + 1);
      const day = shows.length <= MAX_CELL_TEXT ? dayOfText(shows) : null;
      if (day !== null) days.push({ el, index, day, box: boxOf(el), shows });
    });
    days.sort((a, b) => orders[a.index] - orders[b.index]);
    const runs: Day[][] = [];
    for (const day of days) {
      const run = runs[runs.length - 1];
      const last = run?.[run.length - 1];
      /* A new month where the number stops growing, after a jump no week row
         makes (days may sit up to their own width apart, as Skyscanner's
         do), or at a box of another size (a "1" passengers button). */
      const jumped = last && (Math.abs(day.box.y - last.box.y) > 2.5 * last.box.height || Math.abs(day.box.x - last.box.x) > 14 * last.box.width);
      const resized = last && (Math.abs(day.box.width - last.box.width) > last.box.width / 4 || Math.abs(day.box.height - last.box.height) > last.box.height / 4);
      if (!last || day.day <= last.day || jumped || resized) runs.push([day]);
      else run.push(day);
    }
    const grids: PageGrid[] = [];
    const drawn: Element[] = [];
    for (const run of runs) {
      if (run.length < MIN_DAY_CELLS) continue;
      const centerY = (day: Day) => day.box.y + day.box.height / 2;
      const rows: Day[][] = [];
      for (const day of [...run].sort((a, b) => centerY(a) - centerY(b))) {
        const row = rows[rows.length - 1];
        if (row && Math.abs(centerY(day) - centerY(row[0])) <= day.box.height / 2) row.push(day);
        else rows.push([day]);
      }
      if (rows.length < 2) continue;
      const steps: number[] = [];
      for (const row of rows) {
        row.sort((a, b) => a.box.x - b.box.x);
        for (let at = 1; at < row.length; at += 1) {
          const apart = row[at].day - row[at - 1].day;
          if (apart > 0) steps.push((row[at].box.x - row[at - 1].box.x) / apart);
        }
      }
      if (!steps.length) continue;
      const step = steps.sort((a, b) => a - b)[Math.floor(steps.length / 2)];
      if (step <= 0 || steps.some((s) => Math.abs(s - step) > step / 4)) continue;
      const within = lowestCommon(run.map((day) => day.el));
      const others = days.filter((day) => !run.includes(day)).map((day) => day.el);
      const ownBy = (el: Element) => !others.some((other) => el.contains(other));
      const top = Math.min(...run.map((day) => day.box.y));
      const left = Math.min(...run.map((day) => day.box.x));
      const right = Math.max(...run.map((day) => day.box.x + day.box.width));
      const found: { label: string; labelEl: Element | null; header: { words: string[]; el: Element } | null } = { label: '', labelEl: null, header: null };
      /* The weekday row and the name among the elements before `from`, nearest first. */
      const scanBefore = (from: Element) => {
        for (let before = from.previousElementSibling; before && !found.label; before = before.previousElementSibling) {
          const text = clean(textOf(before), MAX_MONTH_LABEL + 1);
          // Past days without buttons: neither the name nor the weekdays.
          if (!text || /^\d{1,2}( \d{1,2})*$/.test(text)) continue;
          const words = weekdayWords(text);
          if (words) {
            found.header ??= { words, el: before };
            continue;
          }
          const box = boxOf(before);
          if (text.length <= MAX_MONTH_LABEL && box.y + box.height <= top + 1 && box.x < right && left < box.x + box.width) {
            found.label = text;
            found.labelEl = before;
          }
        }
      };
      // The name and weekdays can sit in the month's own box, before its first row.
      let firstRow: Element = run[0].el;
      while (firstRow.parentElement && firstRow.parentElement !== within) firstRow = firstRow.parentElement;
      if (firstRow.parentElement === within) scanBefore(firstRow);
      for (let at: Element | null = within, level = 0; at && level < LABEL_LEVELS && ownBy(at) && !found.label; at = at.parentElement, level += 1) {
        const aria = clean(at.getAttribute('aria-label'), MAX_MONTH_LABEL + 1);
        if (aria && aria.length <= MAX_MONTH_LABEL) {
          found.label = aria;
          break;
        }
        scanBefore(at);
      }
      const { labelEl, header } = found;
      const label = isoLabel(run.map((day) => day.el), run.map((day) => day.day), within) || found.label;
      const heads = header && header.el.children.length === 7 ? Array.from(header.el.children).map((head) => boxOf(head)) : [];
      const columnOf = (day: Day): number => {
        const middle = day.box.x + day.box.width / 2;
        if (heads.length) {
          const distances = heads.map((head) => Math.abs(head.x + head.width / 2 - middle));
          return distances.indexOf(Math.min(...distances));
        }
        return Math.round((day.box.x - left) / step);
      };
      const columns = run.map(columnOf);
      const weekday = (at: number) => (((run[at].day - columns[at]) % 7) + 7) % 7;
      if (columns.some((col) => col < 0 || col > 6) || run.some((_, at) => weekday(at) !== weekday(0))) continue;
      const id = firstId + grids.length;
      grids.push({ id, label, columns: header?.words ?? [] });
      if (run.some((day) => seen[day.index])) {
        const named = [...(labelEl ? [labelEl] : []), ...(header ? [header.el] : [])];
        // The month's box leaves the page text only when it holds nothing else but past days' numbers.
        drawn.push(...named, ...(onlyDays(within, [...run.map((day) => day.el), ...named]) ? [within] : []));
      }
      run.forEach((day, at) => {
        entries[day.index].cell = { grid: id, row: rows.findIndex((row) => row.includes(day)), col: columns[at] };
        if (day.shows !== entries[day.index].name) entries[day.index].text = day.shows;
      });
    }
    return { grids, drawn };
  };

  /* What of an on-screen element the page text leaves out: the element, the
     label that draws a hidden check box, its label and aria-labelledby
     elements, each only when every word of its text is in the element's
     line ("Breakfast 57" next to "Breakfast: 57 stays"). A card wrapped in a
     link keeps its price and description. */
  const shownInLine = (el: Element, entry: Record<string, unknown>): Element[] => {
    const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    const line = new Set(wordsOf([entry.name, entry.text, entry.value].filter((part) => typeof part === 'string').join(' ')));
    const labelledBy = el.getAttribute('aria-labelledby');
    const sources = [el, drawnBy(el), labelOf(el), ...(labelledBy ? labelledBy.split(/\s+/).map((id) => doc.getElementById(id)) : [])];
    return sources.filter((source): source is Element => {
      if (!source) return false;
      const text = clean(textOf(source), MAX_VALUE_CHARS + 1);
      return text.length <= MAX_VALUE_CHARS && wordsOf(text).every((word) => line.has(word));
    });
  };

  /* Zones: the agent reads the screen in full and sums up what lies around
     it, so an element off the screen carries where it is (`y`), its section
     and its card. Past maxElements of any role come up to MAX_EXTRA_CONTROLS
     more controls, the nearest first: a filter panel stays reachable when
     cards fill the list. */
  const MAX_EXTRA_CONTROLS = 150;
  const CONTROL_ROLES = new Set(['checkbox', 'radio', 'switch', 'combobox', 'listbox', 'textbox', 'searchbox', 'slider', 'spinbutton']);
  const MAX_SECTIONS = 100;
  const MAX_SUGGESTIONS = 50;
  const MAX_SECTION_TITLE = 60;
  const MAX_CARD_TITLE = 40;
  const MAX_CARD_TITLES = 50;
  const MIN_CARDS = 3;
  const CARD_DEPTH = 10;
  /* A heading this close to the one before, with the same text, is the same
     (a legend and its h2). */
  const SAME_HEADING_PX = 50;
  const LANDMARK_SELECTOR = 'aside, nav, main, header, footer, [role=complementary], [role=navigation], [role=main], [role=banner], [role=contentinfo]';
  const LANDMARK_TITLES: Record<string, string> = {
    aside: 'Sidebar', complementary: 'Sidebar', nav: 'Navigation', navigation: 'Navigation', main: 'Main',
    header: 'Header', banner: 'Header', footer: 'Footer', contentinfo: 'Footer',
  };
  /* How far a box is from the viewport, in pixels; 0 when it meets it. */
  const distance = (box: Box): number => {
    if (box.y >= viewport.height) return box.y - viewport.height;
    if (box.y + box.height <= 0) return -(box.y + box.height);
    return 0;
  };
  const isHeading = (el: Element): boolean => {
    const tag = tagOf(el);
    if (tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'legend') return true;
    return (el.getAttribute('role') || '').toLowerCase() === 'heading' && Number(el.getAttribute('aria-level') || '2') <= 3;
  };
  const signature = (el: Element): string => `${tagOf(el)}.${Array.from(el.classList).sort().join('.')}`;

  /* Repeated blocks, such as a results list's hotels: siblings of one tag and
     class set, at least MIN_CARDS of them holding 2 listed elements each,
     at least half of those with a link (a card's title). A filter panel's
     groups (a heading and check boxes) have none, so their controls keep
     their numbers. A group found takes every such sibling, a far one whose
     only listed element is a "Compare" too. An element's card is the
     largest group around it at any depth (a card's badge may sit deeper
     than CARD_DEPTH), the outer one on a tie. Grid cells are never in
     cards: a month's rows would look like them. */
  const findCards = (listed: Element[], entries: Record<string, unknown>[]) => {
    const holds = new Map<Element, number>();
    listed.forEach((el, index) => {
      if (entries[index].cell) return;
      let up = el.parentElement;
      for (let depth = 0; up && depth < CARD_DEPTH; depth += 1, up = up.parentElement) holds.set(up, (holds.get(up) ?? 0) + 1);
    });
    const groupsByParent = new Map<Element, Map<string, Element[] | null>>();
    const groupOf = (block: Element): Element[] | null => {
      const parent = block.parentElement as Element;
      let bySignature = groupsByParent.get(parent);
      if (!bySignature) {
        const all = new Map<string, Element[]>();
        for (const child of Array.from(parent.children)) {
          const key = signature(child);
          all.set(key, [...(all.get(key) ?? []), child]);
        }
        bySignature = new Map();
        for (const [key, items] of all) {
          const full = items.filter((item) => (holds.get(item) ?? 0) >= 2);
          const linked = full.filter((item) => item.querySelector('a[href]')).length;
          bySignature.set(key, full.length >= MIN_CARDS && 2 * linked >= full.length ? items : null);
        }
        groupsByParent.set(parent, bySignature);
      }
      return bySignature.get(signature(block)) ?? null;
    };
    const cardOf = new Map<Element, Element[]>();
    listed.forEach((el, index) => {
      if (entries[index].cell) return;
      let best: Element[] | null = null;
      for (let up = el.parentElement; up; up = up.parentElement) {
        if (!up.parentElement || !holds.has(up)) continue;
        const items = groupOf(up);
        if (items && (!best || items.length >= best.length)) best = items;
      }
      if (best) cardOf.set(el, best);
    });
    return cardOf;
  };
  const cardTitle = (item: Element): string => {
    const heading = item.querySelector('h2, h3, h4');
    const link = heading ? null : item.querySelector('a[href]');
    const from = heading ?? link;
    return from ? clean(from.getAttribute('aria-label') || textOf(from), MAX_CARD_TITLE) : '';
  };

  /* Gives each listed element off the screen (not `seen`) its section and card, and
     returns the page's sections (the MAX_SECTIONS nearest the screen, ids in
     page order) and card groups. A section is the last heading before an
     element under the same landmark, else that landmark; a heading inside a
     card opens none. */
  const placeOffScreen = (
    picked: Array<{ el: Element; order: number }>,
    entries: Record<string, unknown>[],
    headings: Array<{ el: Element; order: number }>,
    seen: boolean[],
  ): { sections: PageSection[]; cards: PageCardGroup[] } => {
    const cardOf = findCards(picked.map((found) => found.el), entries);
    const cardItems = new Set<Element>();
    for (const items of cardOf.values()) items.forEach((item) => cardItems.add(item));
    const inCard = (el: Element): boolean => {
      for (let up = el.parentElement; up; up = up.parentElement) if (cardItems.has(up)) return true;
      return false;
    };
    type Draft = { title: string; y: number; order: number };
    const landmarkOf = (el: Element): Element | null => closestTo(el.parentElement, LANDMARK_SELECTOR);
    const landmarkSections = new Map<Element, Draft>();
    const drafts: Draft[] = [];
    const landmarkSection = (landmark: Element): Draft => {
      let draft = landmarkSections.get(landmark);
      if (!draft) {
        const kind = (landmark.getAttribute('role') || tagOf(landmark)).toLowerCase();
        const title = clean(landmark.getAttribute('aria-label'), MAX_SECTION_TITLE) || LANDMARK_TITLES[kind] || kind;
        draft = { title, y: Math.round(boxOf(landmark).y), order: -1 };
        landmarkSections.set(landmark, draft);
        drafts.push(draft);
      }
      return draft;
    };
    const events = [
      ...headings.filter(({ el }) => !inCard(el)).map((heading) => ({ ...heading, heading: true, index: -1 })),
      ...picked.map((found, index) => ({ el: found.el, order: found.order, heading: false, index })),
    ].sort((a, b) => a.order - b.order);
    const current = new Map<Element | null, Draft>();
    const sectionAt: Array<Draft | undefined> = [];
    for (const event of events) {
      const landmark = landmarkOf(event.el);
      if (event.heading) {
        const box = boxOf(event.el);
        const title = clean(textOf(event.el), MAX_SECTION_TITLE);
        if (!title || !shown(event.el, box)) continue;
        const last = current.get(landmark);
        if (last && last.title === title && Math.abs(last.y - box.y) <= SAME_HEADING_PX) continue;
        const draft = { title, y: Math.round(box.y), order: event.order };
        drafts.push(draft);
        current.set(landmark, draft);
      } else {
        sectionAt[event.index] = current.get(landmark) ?? (landmark ? landmarkSection(landmark) : undefined);
      }
    }
    const kept = new Set(drafts.slice().sort((a, b) => Math.abs(a.y) - Math.abs(b.y)).slice(0, MAX_SECTIONS));
    const ids = new Map<Draft, number>();
    const sections: PageSection[] = [];
    for (const draft of drafts.slice().sort((a, b) => a.y - b.y)) {
      if (!kept.has(draft)) continue;
      ids.set(draft, sections.length + 1);
      sections.push({ id: sections.length + 1, title: draft.title, y: draft.y });
    }
    const groups = new Map<Element[], PageCardGroup>();
    const cards: PageCardGroup[] = [];
    picked.forEach(({ el }, index) => {
      const items = cardOf.get(el);
      if (!items) return;
      let group = groups.get(items);
      if (!group) {
        const section = sectionAt[index] && ids.get(sectionAt[index] as Draft);
        group = { group: cards.length + 1, titles: items.slice(0, MAX_CARD_TITLES).map(cardTitle), ...(section ? { section } : {}) };
        groups.set(items, group);
        cards.push(group);
      }
      if (!seen[index]) entries[index].card = { group: group.group, item: items.findIndex((item) => item.contains(el)) };
    });
    picked.forEach((_found, index) => {
      const section = sectionAt[index] && ids.get(sectionAt[index] as Draft);
      if (!seen[index] && section) entries[index].section = section;
    });
    return { sections, cards };
  };

  /* An open dialog, and the headings that title one, as the web pod finds them. */
  const MODAL = 'dialog[open],[role=dialog],[role=alertdialog],[aria-modal="true"]';
  const HEADING = ':scope > h1,:scope > h2,:scope > h3,:scope > h4,:scope > h5,:scope > h6,:scope > [role=heading],'
    + ':scope > legend,:scope > caption,:scope > * > h2,:scope > * > h3,:scope > * > [role=heading]';
  /* Its aria-label, the text its aria-labelledby points to, or its first
     heading: a dialog labelled by a missing id is titled by its heading. */
  const dialogTitle = (dialog: Element): string => {
    let label = dialog.getAttribute('aria-label') || '';
    const labelledBy = dialog.getAttribute('aria-labelledby');
    if (!label && labelledBy) {
      label = labelledBy.split(/\s+/).map((ref) => doc.getElementById(ref)?.textContent || '').join(' ');
    }
    if (!label.trim()) label = dialog.querySelector(HEADING)?.textContent || '';
    return clean(label, 50);
  };
  /* The innermost open dialog holding the focus, else the last open one in document order. */
  const pageDialog = (): Element | null => {
    const open = Array.from(doc.querySelectorAll(MODAL)).filter((el) => shown(el, boxOf(el)));
    const holding = open.filter((el) => focusIn(el));
    return (holding.length ? holding[holding.length - 1] : open[open.length - 1]) ?? null;
  };
  /* Whether `around`, an element's nearest open dialog, is the page's `dialog` or one
     opened over it: inside it, or after it in the document, as a portalled date popover is.
     An element of a dialog opened before it (the compose window under a date picker) is not.
     A dialog in a shadow root counts by its host in the dialog's own tree: across trees the
     order the browser reports is arbitrary. */
  const overWindow = (around: Element, dialog: Element): boolean => {
    let at: Element = around;
    while (at.getRootNode() !== dialog.getRootNode()) {
      const root = at.getRootNode();
      if (root.nodeType !== 11) return false;
      at = (root as ShadowRoot).host;
    }
    if (at === dialog) return true;
    const position = dialog.compareDocumentPosition(at);
    return (position & Node.DOCUMENT_POSITION_DISCONNECTED) === 0 && (position & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  };
  const dialogAnswer = (chosen: Element): PageDialog => {
    const box = boxOf(chosen);
    const modal = chosen.getAttribute('aria-modal') === 'true' || (tagOf(chosen) === 'dialog' && chosen.matches(':modal'));
    return {
      title: dialogTitle(chosen),
      box: { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) },
      modal,
    };
  };

  /* Blocks the page reacts to that no tag or role names (a result card, a
     date cell with a price), found by the hand cursor it shows over them.
     The contract fixtures' README lists the seven conditions; `listed` is the
     role pass's shown elements. The pass looks at most MAX_POINTER_SCANNED
     elements, since it reads each one's style. */
  const MAX_POINTER_SCANNED = 20_000;
  const TICKED_CONTROLS = 'input[type="checkbox"],input[type="radio"],[role="checkbox"],[role="radio"],[role="switch"]';
  type Listed = { els: Set<Element>; boxes: Array<{ el: Element; box: Box }>; links: Element[] };
  const listedFrom = (found: Array<{ el: Element; role: string; box: Box }>): Listed => ({
    els: new Set(found.map((f) => f.el)),
    boxes: found.map(({ el, box }) => ({ el, box })),
    links: found.filter((f) => f.role === 'link').map((f) => f.el),
  });
  const cursorOf = new Map<Element, string>();
  const pointer = (el: Element | null): boolean => {
    if (!el) return false;
    let cursor = cursorOf.get(el);
    if (cursor === undefined) {
      cursor = win.getComputedStyle(el).cursor;
      cursorOf.set(el, cursor);
    }
    return cursor === 'pointer';
  };
  /* The parent a person sees: the slot a node is drawn in, else its parent or shadow host. */
  const drawnParent = (el: Element): Element | null => el.assignedSlot ?? parentOf(el);
  const underListed = new Map<Element, boolean>();
  const aroundIsListed = (el: Element, listed: Listed): boolean => {
    const up = drawnParent(el);
    if (!up) return false;
    let known = underListed.get(up);
    if (known === undefined) {
      known = listed.els.has(up) || aroundIsListed(up, listed);
      underListed.set(up, known);
    }
    return known;
  };
  const centreHitsListed = (box: Box, listed: Listed): boolean => {
    const hit = deepAt(box.x + box.width / 2, box.y + box.height / 2);
    for (let at: Node | null = hit; at; at = (at as Element).assignedSlot ?? parentAcross(at)) {
      if (listed.els.has(at as Element)) return true;
    }
    return false;
  };
  const holdsNode = (el: Element, node: Element): boolean => {
    for (let at: Element | null = node; at; at = parentOf(at)) if (at === el) return true;
    return false;
  };
  const isPointerBlock = (el: Element, box: Box, listed: Listed): boolean => {
    if (roleOf(el) || listed.els.has(el) || !pointer(el) || pointer(drawnParent(el))) return false;
    if (!shown(el, box) || aroundIsListed(el, listed)) return false;
    if (tagOf(el) === 'label' || closestTo(el.parentElement, 'label') || el.querySelector(TICKED_CONTROLS)) return false;
    if (listed.links.some((link) => holdsNode(el, link))) return false;
    let inside = 0;
    for (const { el: other, box: its } of listed.boxes) {
      if (!holdsNode(el, other)) continue;
      const part = overlapOf(box, its);
      inside += Math.max(part.width, 0) * Math.max(part.height, 0);
    }
    if (inside >= (box.width * box.height) / 2) return false;
    if (inView(box) && !clippedAway(el, box)) return !centreHitsListed(box, listed);
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    return !listed.boxes.some(({ el: other, box: its }) => !holdsNode(el, other)
      && cx >= its.x && cx <= its.x + its.width && cy >= its.y && cy <= its.y + its.height);
  };
  const pointerBlocks = (scanned: Element[], listed: Listed): Array<{ el: Element; box: Box; order: number }> => {
    const blocks: Array<{ el: Element; box: Box; order: number }> = [];
    scanned.slice(0, MAX_POINTER_SCANNED).forEach((el, index) => {
      const box = boxOf(el);
      if (isPointerBlock(el, box, listed)) blocks.push({ el, box, order: index + 1 });
    });
    return blocks;
  };

  /* The fragment `inspect` answers, by an allow list: the contract
     fixtures' README has the rules. A node shows by the page list's rule
     (the box that draws it). One hidden by style, hidden, aria-hidden or
     inert drops with all inside it; one with no box of its own (display:
     contents, a zero-height wrapper) leaves out only its own tag, since the
     page list judges what is inside it on its own. */
  const FRAGMENT_TEXT_CHARS = 80;
  const FRAGMENT_ATTR_CHARS = 120;
  const FRAGMENT_KEPT_ATTRS = new Set(['role', 'type', 'min', 'max', 'step', 'name']);
  /* Inputs whose value is no text a person typed: a file's path, a button's label. */
  const NO_FRAGMENT_VALUE = new Set(['checkbox', 'radio', 'file', 'button', 'submit', 'reset', 'image']);
  const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
  const escapeHtml = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const pathOnly = (href: string): string | null => {
    try {
      const url = new URL(href, doc.baseURI);
      return url.protocol === 'http:' || url.protocol === 'https:' ? url.pathname : null;
    } catch {
      return null;
    }
  };
  const fragmentShows = (el: Element): boolean => {
    const drawn = drawnBy(el);
    return shown(drawn, boxOf(drawn));
  };
  const fragmentDrops = (el: Element): boolean => {
    const drawn = drawnBy(el);
    if (drawn !== el) return !shown(drawn, boxOf(drawn));
    if (hiddenPart(el) || el.hasAttribute('inert')) return true;
    return Number(win.getComputedStyle(el).opacity || '1') <= 0 && !(tagOf(el) === 'input' && inputType(el) === 'range');
  };
  /* A box of no height or width that cuts what overflows it, as a collapsed panel does, hides all inside it. */
  const collapses = (el: Element): boolean => {
    if (win.getComputedStyle(el).display === 'contents') return false;
    const box = boxOf(el);
    const cuts = cutAxes(el);
    return (box.height <= 0 && cuts.y) || (box.width <= 0 && cuts.x);
  };
  type Fragment = { html: string; cut: boolean; numbered: Array<{ el: Element; role: string }> };
  const inspectFragment = (target: Element, numberOf: (el: Element) => string, maxChars: number, maxLevels: number) => {
    const attrsOf = (el: Element, role: string): string => {
      const parts: string[] = [];
      if (role) parts.push(`n="${idOf(el)}"`);
      for (const { name, value } of Array.from(el.attributes)) {
        if (FRAGMENT_KEPT_ATTRS.has(name) || name.startsWith('aria-') || (name === 'alt' && tagOf(el) === 'img')) {
          parts.push(`${name}="${escapeHtml(clean(value, FRAGMENT_ATTR_CHARS))}"`);
        }
      }
      if (tagOf(el) === 'a' && el.hasAttribute('href')) {
        const path = pathOnly(el.getAttribute('href') || '');
        if (path !== null) parts.push(`href="${escapeHtml(path)}"`);
      }
      const field = tagOf(el) === 'textarea' || (tagOf(el) === 'input' && !NO_FRAGMENT_VALUE.has(inputType(el)));
      if (field && !isSecret(el)) {
        const value = (el as HTMLInputElement).value;
        if (value) parts.push(`value="${escapeHtml(value.slice(0, MAX_VALUE_CHARS))}"`);
      }
      return parts.length ? ` ${parts.join(' ')}` : '';
    };
    /* What a slot draws: the nodes slotted into it, else its own fallback. */
    const slotted = (slot: HTMLSlotElement): Node[] => {
      const assigned = Array.from(slot.assignedNodes({ flatten: true }));
      return assigned.length ? assigned : Array.from(slot.childNodes).flatMap((node) => (
        node.nodeType === 1 && tagOf(node as Element) === 'slot' ? slotted(node as HTMLSlotElement) : [node]));
    };
    const childrenOf = (el: Element): Node[] => {
      const from = el.shadowRoot ? Array.from(el.shadowRoot.childNodes) : Array.from(el.childNodes);
      return from.flatMap((node) => (node.nodeType === 1 && tagOf(node as Element) === 'slot' ? slotted(node as HTMLSlotElement) : [node]));
    };
    const write = (node: Node, budget: number): Fragment => {
      if (node.nodeType === 3) {
        // Under a visibility:hidden node only a child that shows again is written.
        const holder = node.parentElement;
        if (holder && win.getComputedStyle(holder).visibility === 'hidden') return { html: '', cut: false, numbered: [] };
        const text = clean(node.textContent, FRAGMENT_TEXT_CHARS);
        const html = text ? escapeHtml(text) : '';
        return html.length <= budget ? { html, cut: false, numbered: [] } : { html: '', cut: true, numbered: [] };
      }
      if (node.nodeType !== 1) return { html: '', cut: false, numbered: [] };
      const el = node as Element;
      const tag = tagOf(el);
      if (NO_TEXT_TAGS.has(tag) || (tag === 'input' && inputType(el) === 'hidden') || fragmentDrops(el)) {
        return { html: '', cut: false, numbered: [] };
      }
      if (!fragmentShows(el)) return collapses(el) ? { html: '', cut: false, numbered: [] } : writeChildren(el, budget);
      const role = numberOf(el);
      const open = `<${tag}${attrsOf(el, role)}>`;
      const close = VOID_TAGS.has(tag) ? '' : `</${tag}>`;
      if (open.length + close.length > budget) return { html: '', cut: true, numbered: [] };
      const inside = tag !== 'svg' && tag !== 'textarea' && !VOID_TAGS.has(tag) ? writeChildren(el, budget - open.length - close.length) : { html: '', cut: false, numbered: [] };
      return { html: open + inside.html + close, cut: inside.cut, numbered: [...(role ? [{ el, role }] : []), ...inside.numbered] };
    };
    const writeChildren = (el: Element, budget: number): Fragment => {
      const numbered: Fragment['numbered'] = [];
      let html = '';
      for (const child of childrenOf(el)) {
        const part = write(child, budget - html.length);
        html += part.html;
        numbered.push(...part.numbered);
        if (part.cut) return { html, cut: true, numbered };
      }
      return { html, cut: false, numbered };
    };
    let kept = write(target, maxChars);
    for (let level = 0, at: Element | null = target; !kept.cut && level < maxLevels; level += 1) {
      at = parentOf(at);
      if (!at || at === doc.body || at === doc.documentElement) break;
      const wider = write(at, maxChars);
      if (wider.cut || !wider.html) break;
      kept = wider;
    }
    return kept;
  };
  const isPage = (el: Element | null): boolean => !el || el === doc.body || el === doc.documentElement;
  /* By point: a node the page list hides (an aria-hidden icon) stands for the
     shown node around it, and a node inside a link, a button, a menu item, a
     tab or an option starts from it, so a link larger than the fragment still
     carries its number. Any other listed parent (a scrolling list with a
     tabindex) is no single target. */
  const ONE_TARGET_ROLES = new Set(['link', 'button', 'menuitem', 'tab', 'option']);
  const pointRoot = (hit: Element, listRole: (el: Element) => string): Element | null => {
    let pick: Element | null = hit;
    for (let at: Element | null = hit; !isPage(at); at = parentOf(at as Element)) {
      if (fragmentDrops(at as Element)) pick = parentOf(at as Element);
    }
    while (!isPage(pick) && !fragmentShows(pick as Element)) pick = parentOf(pick as Element);
    if (isPage(pick)) return null;
    for (let at: Element | null = pick; !isPage(at); at = drawnParent(at as Element)) {
      if (ONE_TARGET_ROLES.has(listRole(at as Element))) return at;
    }
    return pick;
  };
  const inspect = (target: { id: number } | { x: number; y: number }, maxChars: number, maxLevels: number): InspectResult => {
    /* The page's background is nothing to inspect, and an element no longer
       shown is gone from what the agent can act on. */
    const hit = 'id' in target ? null : deepAt(target.x, target.y);
    const byId = 'id' in target ? world.ids.get(target.id) : undefined;
    if ('id' in target && (!byId || !byId.isConnected || !fragmentShows(byId) || fragmentDrops(byId))) return { ok: false, reason: 'not_found' };
    if (!('id' in target) && (!hit || isPage(hit))) return { ok: false, reason: 'nothing' };
    const found: Array<{ el: Element; role: string; box: Box }> = [];
    const body = doc.body || doc.documentElement;
    for (const el of body ? elementsIn(body) : []) {
      const role = roleOf(el);
      if (!role) continue;
      const box = boxOf(drawnBy(el));
      if (shown(drawnBy(el), box)) found.push({ el, role, box });
    }
    const listed = listedFrom(found);
    const roleOfListed = new Map(found.map((f) => [f.el, f.role]));
    const listRole = (el: Element): string => roleOfListed.get(el)
      ?? (isPointerBlock(el, boxOf(el), listed) ? 'clickable' : '');
    const root = byId ?? pointRoot(hit as Element, listRole);
    if (!root) return { ok: false, reason: 'nothing' };
    /* The root always carries a number: by element the target keeps its own,
       and by point a root nothing lists is numbered as clickable. */
    const numberOf = (el: Element): string => listRole(el) || (el === root ? 'clickable' : '');
    const fragment = inspectFragment(root, numberOf, maxChars, maxLevels);
    const elements = fragment.numbered.map(({ el, role }) => {
      const drawn = drawnBy(el);
      const box = boxOf(drawn);
      const seen = inView(box) && !clippedAway(drawn, box) && !covered(drawn, box);
      const entry = describe(el, idOf(el), role, !seen) as unknown as PageElement;
      if (seen) entry.box = { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) };
      else entry.y = Math.round(box.y);
      return entry;
    });
    return { ok: true, url: String(doc.location?.href || ''), html: fragment.html, elements, truncated: fragment.cut };
  };

  const snapshot = (maxText: number, maxElements: number) => {
    /* An on-screen element the page dropped since the last read keeps its
       number for a new node drawn in its place, as a person sees the same
       button: same role, name and centre (within REDRAWN_PX), and that role
       and name on no other listed element, then or now (a carousel's next
       card waits off screen with the same "Select"). A repeated
       "Delete" or "Select" gets a new number: the item beside it may have
       changed, and the approval card shows only the name. */
    const gone = new Map<number, SeenElement>();
    for (const [id, el] of world.ids) {
      if (!el.isConnected) {
        world.ids.delete(id);
        world.byElement.delete(el);
        const was = world.lastSeen?.get(id);
        if (was) gone.set(id, was);
      }
    }
    const centreOf = (box: Box) => ({ x: box.x + box.width / 2 + (win.scrollX || 0), y: box.y + box.height / 2 + (win.scrollY || 0) });
    const keyOf = (role: string, name: string) => `${role}\u0000${name}`;
    const countNames = (found: Array<{ el: Element; role: string }>): Map<string, number> => {
      const counts = new Map<string, number>();
      for (const { el, role } of found) {
        const key = keyOf(role, nameOf(el, role));
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      return counts;
    };
    let shownNames: Map<string, number> | null = null;
    const adopt = (el: Element, role: string, box: Box): number | undefined => {
      if (!gone.size || world.byElement.has(el)) return undefined;
      const at = centreOf(box);
      let name: string | null = null;
      for (const [id, was] of gone) {
        if (was.role !== role || Math.abs(was.x - at.x) > REDRAWN_PX || Math.abs(was.y - at.y) > REDRAWN_PX) continue;
        name ??= nameOf(el, role);
        if (was.name !== name) continue;
        shownNames ??= countNames(picked);
        if (shownNames.get(keyOf(role, name)) !== 1) continue;
        gone.delete(id);
        world.ids.set(id, el);
        world.byElement.set(el, id);
        return id;
      }
      return undefined;
    };
    /* What a person sees comes first, each part in page order, so the
       element limit is spent on the screen before the rest of the page. */
    type Found = { el: Element; role: string; box: Box; order: number; seen: boolean };
    const onScreen: Found[] = [];
    const offScreen: Found[] = [];
    const headings: Array<{ el: Element; order: number }> = [];
    const frames: DomFrame[] = [];
    const root = doc.body || doc.documentElement;
    const scanned = root ? elementsIn(root) : [];
    let order = 0;
    for (const el of scanned) {
      order += 1;
      if (isHeading(el)) headings.push({ el, order });
      const role = roleOf(el);
      if (!role) continue;
      const drawn = drawnBy(el);
      const box = boxOf(drawn);
      const isShown = shown(drawn, box);
      const visible = isShown && inView(box) && !clippedAway(drawn, box);
      if (tagOf(el) === 'iframe') {
        const src = (el as HTMLIFrameElement).src;
        if (src) frames.push({ url: src, visible });
      }
      if (!isShown) continue;
      const seen = visible && !covered(drawn, box);
      (seen ? onScreen : offScreen).push({ el, role, box, order, seen });
    }
    /* Off the screen, the nearest first; below before above at a tie. */
    const nearer = (a: Found, b: Found) => distance(a.box) - distance(b.box) || Number(a.box.y < 0) - Number(b.box.y < 0) || a.order - b.order;
    offScreen.sort(nearer);
    const byDistance = onScreen.concat(offScreen);
    const picked = byDistance.slice(0, maxElements);
    picked.push(...byDistance.slice(maxElements).filter((found) => CONTROL_ROLES.has(found.role)).slice(0, MAX_EXTRA_CONTROLS));
    const cut = picked.length < byDistance.length;
    /* Hand cursor blocks take only the places the role pass left, so no
       element it lists drops out; the list stays on screen first. */
    let blocksLeft = 0;
    if (picked.length < maxElements) {
      const blocks: Found[] = pointerBlocks(scanned, listedFrom(byDistance)).map(({ el, box, order: at }) => {
        const seen = inView(box) && !clippedAway(el, box) && !covered(el, box);
        return { el, role: 'clickable', box, order: at, seen };
      });
      const ranked = [...blocks.filter((b) => b.seen), ...blocks.filter((b) => !b.seen).sort(nearer)];
      const added = ranked.slice(0, maxElements - picked.length);
      blocksLeft = ranked.length - added.length;
      if (added.length) {
        const all = picked.concat(added);
        const onTop = all.filter((f) => f.seen).sort((a, b) => a.order - b.order);
        picked.splice(0, picked.length, ...onTop, ...all.filter((f) => !f.seen).sort(nearer));
      }
    }
    const elements: Record<string, unknown>[] = [];
    const dialog = pageDialog();
    const boxes: ElementBox[] = [];
    const listedEls: Element[] = [];
    // The controls past the limit can include more of the screen, so each entry says where it is.
    const seen = picked.map((found) => found.seen);
    for (const [index, { el, role, box }] of picked.entries()) {
      const id = (seen[index] ? adopt(el, role, box) : undefined) ?? idOf(el);
      elements.push(describe(el, id, role, !seen[index]));
      if (!seen[index]) elements[index].y = Math.round(box.y);
      const around = closestTo(el, MODAL);
      if (around) elements[index].in_dialog = true;
      if (around && dialog && overWindow(around, dialog)) elements[index].in_window = true;
      listedEls.push(el);
      if (seen[index]) {
        boxes.push({
          id,
          x: Math.round(box.x),
          y: Math.round(box.y),
          width: Math.round(box.width),
          height: Math.round(box.height),
        });
      }
    }
    const seenNames = new Map<string, number>();
    elements.forEach((entry) => {
      const key = keyOf(String(entry.role), String(entry.name));
      seenNames.set(key, (seenNames.get(key) ?? 0) + 1);
    });
    world.lastSeen = new Map();
    picked.forEach(({ role, box }, index) => {
      if (!seen[index]) return;
      const name = String(elements[index].name);
      if (seenNames.get(keyOf(role, name)) === 1) world.lastSeen?.set(Number(elements[index].id), { role, name, ...centreOf(box) });
    });
    const tables = markGrids(listedEls, elements, seen);
    const months = markDayGrids(listedEls, elements, picked.map((found) => found.order), seen, tables.grids.length + 1);
    const grids = [...tables.grids, ...months.grids];
    const drawn = [...tables.drawn, ...months.drawn];
    const { sections, cards } = placeOffScreen(picked, elements, headings, seen);
    const inLines = new Set<Element>(drawn);
    listedEls.forEach((el, index) => {
      if (seen[index]) for (const source of shownInLine(el, elements[index])) inLines.add(source);
    });
    const fullText = (doc.body ? screenText(doc.body, inLines) : '').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
    const scroller = doc.scrollingElement || doc.documentElement;
    return {
      url: String(doc.location?.href || ''),
      title: clean(doc.title, 300),
      scroll: {
        y: Math.round(win.scrollY || 0),
        height: Math.round(scroller ? scroller.scrollHeight : 0),
        viewport: viewport.height,
      },
      elements,
      text: fullText.slice(0, maxText),
      // The element list was cut; the text is cut at maxText without a flag.
      truncated: cut || blocksLeft > 0,
      frames,
      boxes,
      grids,
      sections,
      cards,
      dialog: dialog ? dialogAnswer(dialog) : null,
      viewport,
    };
  };

  const deepActive = (): Element | null => {
    let active = doc.activeElement;
    while (active && active.shadowRoot && active.shadowRoot.activeElement) active = active.shadowRoot.activeElement;
    return active;
  };

  /* A node's parent, or a shadow root's host. */
  const parentAcross = (node: Node): Node | null => node.parentNode ?? (node.nodeType === 11 ? (node as ShadowRoot).host ?? null : null);

  /* Whether the focus is on `el` or inside it, across shadow roots, or on the
     editing host `el` is part of. */
  const focusIn = (el: Element): boolean => {
    const active = deepActive();
    for (let at: Node | null = active; at; at = parentAcross(at)) {
      if (at === el) return true;
    }
    return contentEditable(el) && contentEditable(active) && !!active?.contains(el);
  };

  const focusOnSecret = (): boolean => {
    const active = deepActive();
    return !!active && active !== doc.body && isSecret(active);
  };

  const focusField = (id: number, select: boolean): FocusFieldResult => {
    const el = world.ids.get(id);
    if (!el || !el.isConnected) return { ok: false, reason: 'not_found' };
    if (isSecret(el)) return { ok: false, reason: 'secret' };
    if (!isTextField(el)) return { ok: false, reason: 'not_text' };
    (el as HTMLElement).focus();
    if (!focusIn(el)) return { ok: false, reason: 'unfocusable' };
    return { ok: true, selected: select && selectContents(el), ...inEditor(el) };
  };

  /* Inputs whose click picks the part under the pointer (day, month, hour). */
  const SEGMENTED_INPUTS = new Set(['date', 'time', 'month', 'week', 'datetime-local']);
  const overlap = (a: Box, b: Box): boolean =>
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  const inDialog = (el: Element): boolean => !!el.closest('[role="dialog"], [role="alertdialog"], dialog, [aria-modal="true"]');

  /* A clicked field made ready for typing: its text selected when `select`
     (true when it held some), else the caret at the end, wherever the click
     left it. */
  const readyToType = (el: Element, select: boolean): boolean => {
    if (select) return selectContents(el);
    const tag = tagOf(el);
    if (tag === 'input' || tag === 'textarea') {
      const field = el as HTMLInputElement;
      // Null on an input type without a caret (email, number): leave it.
      if (field.selectionStart !== null) field.setSelectionRange(field.value.length, field.value.length);
      return false;
    }
    const selection = win.getSelection();
    if (!selection) return false;
    const range = doc.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
    return false;
  };

  /* Selects a field's text so typing replaces it; false when it held none. */
  const selectContents = (el: Element): boolean => {
    const tag = tagOf(el);
    if (tag === 'input' || tag === 'textarea') {
      if (!(el as HTMLInputElement).value) return false;
      (el as HTMLInputElement).select();
      return true;
    }
    const selection = win.getSelection();
    if (!el.textContent || !selection) return false;
    const range = doc.createRange();
    range.selectNodeContents(el);
    selection.removeAllRanges();
    selection.addRange(range);
    return true;
  };

  /* The secret-field watch. It observes the document and each open shadow
     root it finds, once each. */
  const watchRoot = (root: Node): void => {
    if (!world.observer || world.watched.has(root)) return;
    world.watched.add(root);
    world.observer.observe(root, {
      subtree: true, childList: true, attributes: true, attributeFilter: ['type', 'autocomplete'], attributeOldValue: true,
    });
  };
  /* Marks every secret field in `node` and below it, open shadow roots
     included (isSecret remembers each), and watches each open shadow root. */
  const markSecrets = (node: Node): void => {
    const top = node.nodeType === 1 ? [node as Element] : [];
    const own = top[0]?.shadowRoot;
    for (const el of [...top, ...elementsIn(node), ...(own ? elementsIn(own) : [])]) {
      isSecret(el);
      if (el.shadowRoot) watchRoot(el.shadowRoot);
    }
  };
  /* A field that was a password, or had a secret autocomplete, stays secret
     after it changes; an added one is marked as it arrives. */
  const onMutations = (records: MutationRecord[]): void => {
    for (const record of records) {
      if (record.type === 'childList') {
        record.addedNodes.forEach((node) => {
          if (node.nodeType === 1) markSecrets(node);
        });
        continue;
      }
      const old = (record.oldValue || '').toLowerCase();
      const was = record.attributeName === 'type' ? old === 'password' : SECRET_AUTOCOMPLETE.test(old);
      if (was) world.secret.add(record.target as Element);
      else isSecret(record.target as Element);
    }
  };

  /* Attribute changes don't count: CSS and style-only animations would hold
     every step. Open shadow roots count, those added on the way too: a
     component renders its results there. */
  const quiet = (again: boolean, limitMs: number): Promise<QuietResult> => new Promise((resolve) => {
    const started = Date.now();
    const minMs = again ? 0 : QUIET_MIN_MS;
    const maxMs = Math.min(limitMs, QUIET_MAX_MS);
    let last = started;
    const observed = new WeakSet<Node>();
    /* Whether `root` is new to the wait. */
    const observe = (root: Node): boolean => {
      if (observed.has(root)) return false;
      observed.add(root);
      observer.observe(root, { childList: true, characterData: true, subtree: true });
      return true;
    };
    /* Whether it found a shadow root new to the wait in `node`. */
    const observeShadows = (node: Node): boolean => {
      let found = false;
      for (const el of node.nodeType === 1 ? [node as Element, ...elementsIn(node)] : elementsIn(node)) {
        if (el.shadowRoot && observe(el.shadowRoot)) found = true;
      }
      return found;
    };
    const observer = new MutationObserver((records) => {
      last = Date.now();
      for (const record of records) record.addedNodes.forEach(observeShadows);
    });
    observe(doc);
    observeShadows(doc);
    const check = (): void => {
      const now = Date.now();
      /* A shadow root attached to an element already in the page leaves no
         mutation record: one found now is a change. */
      if (observeShadows(doc)) last = now;
      const capped = now - started >= maxMs;
      if (capped || (now - started >= minMs && now - last >= QUIET_SILENCE_MS)) {
        observer.disconnect();
        resolve({ capped });
        return;
      }
      const next = Math.min(Math.max(started + minMs, last + QUIET_SILENCE_MS), started + maxMs);
      setTimeout(check, next - now);
    };
    setTimeout(check, Math.min(Math.max(minMs, QUIET_SILENCE_MS), maxMs));
  });

  switch (request.kind) {
    case 'snapshot':
      return snapshot(request.maxText, request.maxElements);
    case 'locate': {
      const el = world.ids.get(request.id);
      if (!el || !el.isConnected) return { found: false };
      const drawn = drawnBy(el);
      // Instant, so a page's smooth scroll-behavior doesn't leave the box moving.
      if (request.reveal) drawn.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const box = boxOf(drawn);
      const isShown = shown(drawn, box);
      const part = isShown && inView(box) ? hitPart(drawn, box) : undefined;
      const blocked = isShown && cutByBlock(drawn, box);
      return {
        found: true,
        box,
        shown: isShown,
        // Cut off by a panel's edge: the step's reveal tries to scroll the panel to it.
        inViewport: box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width && box.y + box.height <= viewport.height && !clippedAway(drawn, box),
        covered: part === null,
        ...(part ? { part } : {}),
        secret: isSecret(el),
        disabled: isDisabled(el),
        tag: tagOf(el),
        viewport,
        ...(blocked ? { cutByBlock: true as const } : {}),
      };
    }
    case 'viewport':
      return viewport;
    case 'inspect':
      return inspect(request.target, request.maxChars, request.maxLevels);
    case 'focusedSecret':
      return { secret: focusOnSecret() };
    case 'typingFocus': {
      const el = world.ids.get(request.id);
      return { secret: focusOnSecret(), inField: !!el && el.isConnected && focusIn(el) };
    }
    case 'suggestions': {
      const el = world.ids.get(request.id);
      if (!el || !el.isConnected) return { offered: false, names: [] };
      const refs = `${el.getAttribute('aria-controls') || ''} ${el.getAttribute('aria-owns') || ''}`.split(/\s+/).filter(Boolean);
      const lists = refs.flatMap((id) => doc.getElementById(id) ?? []);
      const shownOptions = (root: Node) => elementsIn(root).filter((option) => roleOf(option) === 'option' && shown(option, boxOf(option)));
      const options = lists.flatMap(shownOptions);
      const named = options.length ? options : shownOptions(doc);
      const autocomplete = (el.getAttribute('aria-autocomplete') || '').toLowerCase();
      return {
        offered: autocomplete === 'list' || autocomplete === 'both' || lists.length > 0 || named.length > 0,
        names: named.slice(0, MAX_SUGGESTIONS).map((option) => nameOf(option, 'option')),
      };
    }
    case 'focusField':
      return focusField(request.id, request.select);
    case 'slider': {
      const el = world.ids.get(request.id);
      if (!el || !el.isConnected) return { ok: false, reason: 'not_found' };
      const slider = sliderOf(el);
      if (!slider) return { ok: false, reason: roleOf(el) === 'slider' ? 'no_scale' : 'not_slider' };
      if (isDisabled(el)) return { ok: false, reason: 'disabled' };
      const other = secondHandle(el, slider);
      const its = other ? sliderOf(other) : null;
      return other && its ? { ok: true, ...slider, paired: true, partner: its.now, end: rangeEnd(el, other, slider) } : { ok: true, ...slider };
    }
    case 'sliderTrack': {
      const el = world.ids.get(request.id);
      if (!el || !el.isConnected) return { ok: false, reason: 'not_found' };
      return sliderTrack(el);
    }
    case 'markFields': {
      const el = world.ids.get(request.id);
      if (!el || !el.isConnected) return { ok: false, reason: 'not_found' };
      if (isSecret(el)) return { ok: false, reason: 'secret' };
      if (!isTextField(el)) return { ok: false, reason: 'not_text' };
      if (isDisabled(el)) return { ok: false, reason: 'unfocusable' };
      if (tagOf(el) === 'input' && SEGMENTED_INPUTS.has(inputType(el))) return { ok: true, click: false };
      const fields = new WeakSet<Element>();
      for (const field of elementsIn(doc)) {
        if (isTextField(field) && shown(field, boxOf(field))) fields.add(field);
      }
      world.marked = { id: request.id, fields, box: boxOf(drawnBy(el)) };
      return { ok: true, click: true };
    }
    case 'typingTarget': {
      const el = world.ids.get(request.id);
      if (!el || !el.isConnected) return { ok: false, reason: 'not_found' };
      if (focusOnSecret()) return { ok: false, reason: 'secret' };
      if (focusIn(el)) return { ok: true, id: request.id, selected: readyToType(el, request.select), ...inEditor(el) };
      const active = deepActive();
      if (!active || active === doc.body || !isTextField(active)) {
        const field = focusField(request.id, request.select);
        return field.ok ? { ...field, id: request.id } : field;
      }
      const mark = world.marked?.id === request.id ? world.marked : null;
      const box = boxOf(active);
      const opened = !!mark && !mark.fields.has(active) && shown(active, box) && (overlap(box, mark.box) || inDialog(active));
      if (!opened) return { ok: false, reason: 'focus_elsewhere', id: idOf(active) };
      return { ok: true, id: idOf(active), selected: readyToType(active, request.select), ...inEditor(active) };
    }
    case 'focus': {
      const el = world.ids.get(request.id);
      if (!el || !el.isConnected) return { ok: false, reason: 'not_found' };
      if (request.editing && isSecret(el)) return { ok: false, reason: 'secret' };
      if (!focusIn(el)) (el as HTMLElement).focus();
      return focusIn(el) ? { ok: true } : { ok: false, reason: 'unfocusable' };
    }
    case 'select': {
      const el = world.ids.get(request.id);
      if (!el || !el.isConnected) return { ok: false, reason: 'not_found' };
      if (isSecret(el)) return { ok: false, reason: 'secret' };
      if (tagOf(el) !== 'select') return { ok: false, reason: 'not_select' };
      const select = el as HTMLSelectElement;
      const options = Array.from(select.options);
      if (!select.multiple && request.values.length > 1) return { ok: false, reason: 'single' };
      const matches = request.values.map((wanted) =>
        options.find((o) => o.value === wanted || clean(o.label || o.text, 500) === wanted)
        || options.find((o) => clean(o.label || o.text, 500).toLowerCase() === wanted.toLowerCase()));
      if (matches.some((m) => !m)) {
        return { ok: false, reason: 'no_option', options: options.slice(0, 50).map((o) => clean(o.label || o.text, 120)) };
      }
      for (const option of options) option.selected = matches.includes(option);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true, chosen: matches.map((m) => clean((m as HTMLOptionElement).label || (m as HTMLOptionElement).text, 120)) };
    }
    case 'atPoint': {
      const el = deepAt(request.x, request.y);
      // The nearest element a person would click: a label inside a button is the button.
      for (let at: Node | null = el; at; at = parentAcross(at)) {
        if (at.nodeType !== 1) continue;
        const role = roleOf(at as Element);
        if (!role) continue;
        if (!POINT_CONTROL_ROLES.has(role) || tagOf(at as Element) === 'iframe') return null;
        return { id: idOf(at as Element), role, name: nameOf(at as Element, role) };
      }
      return null;
    }
    case 'watch':
      world.observer ??= new MutationObserver(onMutations);
      watchRoot(doc);
      markSecrets(doc);
      return { ok: true };
    case 'quiet':
      return quiet(request.again, request.maxMs ?? QUIET_MAX_MS);
    case 'changes': {
      if (!world.changeObserver) {
        world.changeObserver = new MutationObserver((records) => { world.changes += records.length; });
        world.changeObserver.observe(doc, { childList: true, characterData: true, subtree: true });
      }
      // Records not yet delivered to the callback count too.
      world.changes += world.changeObserver.takeRecords().length;
      return { count: world.changes };
    }
  }
}

/** The page answer anton reads: the read without main's own fields, with the checks the person can see. */
export function pageAnswer(raw: RawSnapshot, challenges: Challenge[]): PageSnapshot {
  const boxes = new Map(raw.boxes.map(({ id, ...box }) => [id, box]));
  return {
    url: raw.url,
    title: raw.title,
    scroll: raw.scroll,
    elements: raw.elements.map((element) => {
      const box = boxes.get(element.id);
      return box ? { ...element, box } : element;
    }),
    text: raw.text,
    truncated: raw.truncated,
    challenges,
    ...(raw.grids.length ? { grids: raw.grids } : {}),
    ...(raw.sections.length ? { sections: raw.sections } : {}),
    ...(raw.cards.length ? { cards: raw.cards } : {}),
    ...(raw.dialog ? { dialog: raw.dialog } : {}),
  };
}

/* The isolated world's own global holds the state between reads. That global
   belongs to the isolated world, not to the page, so the page never sees it. */
const WORLD_STATE_KEY = '__coworkBrowserWorld';

/** The source text that runs `request` in the isolated world. */
export function pageWorldSource(request: PageWorldRequest): string {
  const state = `globalThis[${JSON.stringify(WORLD_STATE_KEY)}] ??= { ids: new Map(), byElement: new WeakMap(), next: 1, secret: new WeakSet(), observer: null, watched: new WeakSet(), changes: 0, changeObserver: null }`;
  return `(${pageWorld.toString()})(document, ${state}, ${JSON.stringify(request)})`;
}

// ---- Challenges ------------------------------------------------------------

/** The check a frame address belongs to, or null. A reCAPTCHA anchor marked
    invisible never shows the person anything, so it is not a check here. */
export function challengeKind(address: string): string | null {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  const host = url.hostname;
  const under = (domain: string) => host === domain || host.endsWith(`.${domain}`);
  if (host === 'challenges.cloudflare.com') return 'cloudflare';
  if ((host === 'www.google.com' || host === 'recaptcha.google.com' || under('recaptcha.net')) && url.pathname.startsWith('/recaptcha/')) {
    return url.searchParams.get('size') === 'invisible' ? null : 'recaptcha';
  }
  if (under('hcaptcha.com')) return 'hcaptcha';
  if (under('arkoselabs.com') || under('funcaptcha.com')) return 'arkose';
  if (host === 'geo.captcha-delivery.com') return 'datadome';
  return null;
}

function hostOf(address: string): string | null {
  try {
    return new URL(address).hostname;
  } catch {
    return null;
  }
}

/**
 * The checks a person can see: frames in the frame tree (`frameUrls`, the
 * main frame left out) whose address is a check's, and that the page shows.
 * When the page's DOM has frame elements from that host, the check counts
 * only if one of them is visible. When it has none (a closed shadow root holds
 * the frame, or another frame does), the frame counts by being there: asking
 * its size would run script in the frame's own world, where the check's
 * script could see it. One entry per host.
 */
export function challengesFrom(frameUrls: string[], domFrames: DomFrame[]): Challenge[] {
  const domByHost = new Map<string, boolean>();
  for (const frame of domFrames) {
    const host = hostOf(frame.url);
    if (host) domByHost.set(host, (domByHost.get(host) ?? false) || frame.visible);
  }
  const found = new Map<string, Challenge>();
  for (const url of frameUrls) {
    const kind = challengeKind(url);
    const host = hostOf(url);
    if (!kind || !host || found.has(host)) continue;
    if (domByHost.get(host) ?? true) found.set(host, { host, kind });
  }
  return [...found.values()];
}
