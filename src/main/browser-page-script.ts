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
 * self-contained. The one thing it takes from this module besides a
 * request, the card-field rule (CARD_FIELD_RULE), comes in with the world's
 * state (WORLD_STATE).
 *
 * Secret fields (password, current-password, new-password, one-time-code and
 * cc-* autocomplete, a field the card-field rule names for a card, and any
 * field once seen as one of those) never return their value; they carry
 * `value_hidden`, and a type, a select or an editing key into one is
 * refused. The `watch` request marks every secret field and
 * starts a MutationObserver, so a "show password" toggle after it still
 * counts. The tab sends it for each new document and when the person takes
 * the browser, but Electron runs no isolated-world script while the page is
 * still loading, so the watch starts only once the page stops loading: a
 * password the person shows before then, with no read in between, reads as
 * an ordinary field. It watches the document and the open shadow roots it
 * finds, and a toggle in a closed shadow root counts only once a read has
 * seen the field as secret. A secret editor's text (a contenteditable field
 * with a secret autocomplete) stays out of the page text and out of every
 * name. Challenge frames are reported when the person can see them: the page
 * lists its frame elements and whether each one shows, and main joins them
 * with the frame tree's URLs (`challengesFrom`), which counts a check frame
 * with no element in the DOM by its presence. A frame owner (an iframe, a
 * frame, an object or an embed) is never an element, and each click by number
 * presses a point whose hit test reaches its element (`hitTest`) without
 * landing in a frame owner or in a custom element sealed from this world, so
 * a click by number never lands inside a frame.
 *
 * Each agent step runs a change watch (`changeStart`, `changeMark`,
 * `changeStop`) under the step's token: a MutationObserver over the document
 * and its open shadow roots, and scroll, input, change and toggle listeners.
 * It counts records and events and never reads text, a value or an
 * attribute's content. A style change counts, but doesn't keep the page from
 * going quiet, so an animation can't hold a step. Focus doesn't count.
 *
 * A page read lists every child frame a click can land in, a transparent
 * one included, with its content box, and reads the ones it may: a
 * same-origin frame the person sees (enough of it in view, drawn near its
 * size, not faint, masked, blended or filtered out of sight, and found by a
 * hit test at most of its sample points), big enough, reached within the
 * frames phase, on no payment, sign-in or consent address, and holding no
 * secret, card or sign-in field; main then keeps the first five read where
 * its box, as the page draws it, shows more than one color
 * (browser-view.ts). A read
 * frame's elements have no id and no field value, and no editor's text
 * reaches its text or a name there; each frame inside it is listed, unread.
 * Every frame it lists, read or not, is looked into for page.json's frame
 * `secret`: a payment frame, or a secret, card-named or sign-in field, in
 * it or in a frame inside it at any depth; main looks through the debugger
 * where this world meets a frame of another origin or may miss a closed
 * shadow root (browser-frames.ts), and only that look says a frame is
 * clean. The page's frames it doesn't list as they aren't rendered, inside
 * a form, are looked into the same way for page.json's
 * `unlisted_secret_frame` (`unlisted`).
 * A frame from another site can't be read
 * from here: this world runs in the view's main frame, and the page's DOM
 * gives it no way into another site's document, and a page read opens no
 * world there to read its text, so that frame is listed unread. A step, a
 * screenshot and a page read's `focus`, which attach the debugger, read its
 * focus and its secret fields in that frame's own isolated world
 * (browser-frames.ts).
 * `secretBoxes` finds what every screenshot blacks out.
 */

import {
  CARD_FIELD_APART,
  CARD_FIELD_ARTICLE,
  CARD_FIELD_ATTRIBUTES,
  CARD_FIELD_EXACT_EXEMPT,
  CARD_FIELD_EXACT_JOIN,
  CARD_FIELD_EXACT_NAMES,
  CARD_FIELD_EXEMPT,
  CARD_FIELD_EXEMPT_NAME,
  CARD_FIELD_JOIN,
  CARD_FIELD_LENGTH_TYPES,
  CARD_FIELD_NAME,
  CARD_FIELD_PAYMENT,
  CARD_FIELD_SKIPPED_TYPES,
  CARD_FIELD_WORD_BREAKS,
  CARD_NUMBER_MIN_DIGITS,
  type Challenge,
  ELEMENTS_PER_FRAME,
  type FocusOn,
  FAINT_OPACITY,
  type FrameBox,
  FRAME_MIN_READ_PX,
  FRAME_MIN_SCALE,
  FRAMES_PHASE_MS,
  FRAMES_READ,
  PAYMENT_FRAME_EXEMPT,
  PAYMENT_FRAME_HOSTS,
  type PageElement,
  type PageFrame,
  type PageFrameElement,
  type PageScroll,
  type PageSnapshot,
  READABLE_BLUR_PX,
  READABLE_SPREAD,
  SAMPLE_GRID,
  SIGN_IN_FRAME_HOSTS,
  TEXT_PER_FRAME,
} from '../shared/browser-contract';
import { screenshotScale } from './browser-screenshot';

/** The isolated world every read runs in: not 0 (the page's) and not 999 (Electron's preload world). */
export const PAGE_WORLD_ID = 1031;

/** A read that takes longer than this answers 409 page_busy. */
export const PAGE_READ_TIMEOUT_MS = 10_000;

/** How many same-origin frames deep a screenshot's search for secrets goes
    (`secretBoxes`). The frame tree is counted to the same depth
    (browser-view.ts), so the two can be compared. */
export const SECRET_SEARCH_DEPTH = 8;

export interface PageWorldState {
  /** The card-field rule (CARD_FIELD_RULE), which the world's source text
      carries in (WORLD_STATE), since the world takes nothing from this
      module. */
  cardField: CardFieldRule;
  ids: Map<number, Element>;
  byElement: WeakMap<Element, number>;
  next: number;
  secret: WeakSet<Element>;
  /** The secret-field watch, once `watch` has started it on this document. */
  observer: MutationObserver | null;
  /** The document and the open shadow roots the watch observes. */
  watched: WeakSet<Node>;
  /** The running step's change watch. */
  change: ChangeWatch | null;
}

/** What a step's change watch counted since the step began. */
export interface ChangeWatch {
  token: number;
  changes: number;
  /** performance.now() of the last change to content: nodes, text, or an
      attribute other than style. */
  lastContentAt: number;
  observer: MutationObserver;
  /** The document and the open shadow roots it observes. */
  roots: Node[];
  observed: WeakSet<Node>;
  listener: () => void;
}

/** A step's change watch as read while the step settles. `busy`: the page
    marks something aria-busy. `opaque`: a change could happen where the
    watch can't see it (a frame, canvas or media element in view, or a custom
    element with no open shadow root under the step's pointer or focus). */
export interface ChangeMark {
  changes: number;
  sinceLastMs: number;
  busy: boolean;
  opaque: boolean;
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

/** A frame owner in the page's DOM: the address it names, whether the person
    can see it, and whether it holds one of the document's child frames
    (`framed`): an HTML iframe or frame always does, an object only while it
    shows a page, and an embed never says. */
export interface DomFrame {
  url: string;
  visible: boolean;
  framed: boolean;
}

export interface ViewPoint {
  x: number;
  y: number;
}

/** How a page read reads its child frames: the contract's limits and host
    lists. A screenshot's read passes none and reads no frame. The page's
    world reads every frame its rules let it, starting none past `phaseMs`
    from its first, and ElectronTab.read keeps the first `read` of them its
    look finds the person sees (browser-view.ts), so a frame the world or
    the look leaves unread takes none of those reads. The last five are the
    bounds the world tells a frame the person can't see by, under the names
    page.json's `limits` and the web pod give them. */
export interface FrameReadRules {
  read: number;
  phaseMs: number;
  elements: number;
  text: number;
  minPx: number;
  payment: PaymentFrameRule;
  signInHosts: readonly string[];
  /** FRAME_MIN_SCALE: the least share of its laid-out size, either way, a
      frame is drawn at. */
  frameMinScale: number;
  /** FAINT_OPACITY: drawn at this opacity or under, all its ancestors'
      multiplied in, a frame is too faint. */
  faintOpacity: number;
  /** READABLE_SPREAD: the share of a color channel's range filters must
      leave. */
  readableSpread: number;
  /** READABLE_BLUR_PX: how far, in CSS pixels, filters may blur it. */
  readableBlurPx: number;
  /** SAMPLE_GRID: a frame's hit test samples one point in each cell of a
      grid this many cells each way. */
  sampleGrid: number;
}

/** The card-field rule as the page's world reads it: CARD_FIELD_NAME's,
    CARD_FIELD_EXEMPT's, CARD_FIELD_JOIN's, CARD_FIELD_EXEMPT_NAME's,
    CARD_FIELD_ARTICLE's, CARD_FIELD_APART's and CARD_FIELD_PAYMENT's
    sources, which it reads ignoring case (the exempt name pattern sticky
    too, and the apart pattern for every match),
    CARD_FIELD_WORD_BREAKS' sources, which it reads case-sensitive,
    CARD_FIELD_ATTRIBUTES, CARD_FIELD_SKIPPED_TYPES, the input types it
    never names, CARD_FIELD_EXACT_NAMES, the names and ids that name a
    field for a card on their own, CARD_FIELD_EXACT_EXEMPT's source, what
    the other values of a field so named say when it holds India's PAN
    instead, which it reads ignoring case, CARD_FIELD_EXACT_JOIN, what
    joins those values, and the texts of several labels or aria-labelledby
    elements where the exact-name step's exempt checks read them, and
    CARD_FIELD_LENGTH_TYPES and CARD_NUMBER_MIN_DIGITS, which say when the
    browser holds a field so named to a maxlength no card's number fits.
    The world's state carries it (PageWorldState), since the world takes
    nothing from this module. */
export interface CardFieldRule {
  name: string;
  exempt: string;
  join: string;
  exemptName: string;
  article: string;
  apart: string;
  payment: string;
  wordBreaks: readonly string[];
  attributes: readonly string[];
  skippedTypes: readonly string[];
  exactNames: readonly string[];
  exactExempt: string;
  exactJoin: string;
  lengthTypes: readonly string[];
  minDigits: number;
}

export const CARD_FIELD_RULE: CardFieldRule = {
  name: CARD_FIELD_NAME.source,
  exempt: CARD_FIELD_EXEMPT.source,
  join: CARD_FIELD_JOIN.source,
  exemptName: CARD_FIELD_EXEMPT_NAME.source,
  article: CARD_FIELD_ARTICLE.source,
  apart: CARD_FIELD_APART.source,
  payment: CARD_FIELD_PAYMENT.source,
  wordBreaks: CARD_FIELD_WORD_BREAKS.map((wordBreak) => wordBreak.source),
  attributes: CARD_FIELD_ATTRIBUTES,
  skippedTypes: CARD_FIELD_SKIPPED_TYPES,
  exactNames: CARD_FIELD_EXACT_NAMES,
  exactExempt: CARD_FIELD_EXACT_EXEMPT.source,
  exactJoin: CARD_FIELD_EXACT_JOIN,
  lengthTypes: CARD_FIELD_LENGTH_TYPES,
  minDigits: CARD_NUMBER_MIN_DIGITS,
};

/** page.json's payment-host rule as the page's world reads it: a frame
    is on a payment host when its address's host, any trailing dot
    dropped, is one of PAYMENT_FRAME_HOSTS or a name under one, unless
    PAYMENT_FRAME_EXEMPT's source, read case-sensitive, matches the
    address's origin and path (onPaymentHost in the world, and
    isPaymentAddress here). The world takes nothing from this module, so a
    request carries it. */
export interface PaymentFrameRule {
  hosts: readonly string[];
  exempt: string;
}

export const PAYMENT_FRAME_RULE: PaymentFrameRule = { hosts: PAYMENT_FRAME_HOSTS, exempt: PAYMENT_FRAME_EXEMPT.source };

export const FRAME_READ_RULES: FrameReadRules = {
  read: FRAMES_READ,
  phaseMs: FRAMES_PHASE_MS,
  elements: ELEMENTS_PER_FRAME,
  text: TEXT_PER_FRAME,
  minPx: FRAME_MIN_READ_PX,
  payment: PAYMENT_FRAME_RULE,
  signInHosts: SIGN_IN_FRAME_HOSTS,
  frameMinScale: FRAME_MIN_SCALE,
  faintOpacity: FAINT_OPACITY,
  readableSpread: READABLE_SPREAD,
  readableBlurPx: READABLE_BLUR_PX,
  sampleGrid: SAMPLE_GRID,
};

/** A child frame a click can land in, as a page read finds it: its address
    (the document's own for a frame the read reaches, else its owner's src), its
    content box in viewport CSS pixels, its content box's top-left in its own
    document's content in CSS pixels, which no scroll changes (page.json's
    `at`), and what a read frame holds. `secret` is what this world found
    of page.json's frame `secret`: true when the frame, or one inside it at
    any depth, is on a payment host or holds a private field, null when it
    found neither but met a frame it can't look into (another origin's),
    and false otherwise, a frame still loading its page by the address its
    owner names alone. The debugger looks into each frame not found secret
    (FrameReads.frameSecrets in browser-frames.ts), since none is seen into
    a closed shadow root here, so only its look says a frame is clean, but
    for a frame still loading its page (`loading`, awaitingLoad), which
    holds no field yet: page.json judges it by that address, which its
    `secret` already says. A first document the page wrote into, as one a
    frame keeps when its page answered 204, is no page still loading, so
    it is read as any other. `path` names its owner for that look: its place
    among the frame owners of the page's document, then among those of the
    frame read it sits in (`frameOwner`). */
export type RawFrame =
  | { url: string; read: false; box: Box; at: ViewPoint; offscreen: boolean; secret: boolean | null; path: number[]; loading?: true }
  | {
    url: string;
    read: true;
    box: Box;
    at: ViewPoint;
    offscreen: boolean;
    secret: boolean | null;
    path: number[];
    elements: PageFrameElement[];
    text: string;
    truncated: boolean;
  };

/** A child frame of the page that a read doesn't list as it isn't rendered
    (inside a display: none, hidden or closed details element), whose owner
    sits inside a form element, a shadow root's host counted as the parent
    of what the root holds: the address it names or shows (addressOf), its
    owner's path (RawFrame's `path`), and what this world found of it as it
    finds a listed frame's `secret` (secretInside), a frame still loading
    its page marked as a listed one is (RawFrame's `loading`). The page's
    `unlisted_secret_frame` comes from these (pageAnswer). */
export interface UnlistedFrame {
  url: string;
  path: number[];
  secret: boolean | null;
  loading?: true;
}

/** Where the focus is for a key: on a secret field, in a frame from
    another site, whose fields this world can't read, or on an element that
    may keep a closed shadow root (`sealed`), which no world sees into, so
    the focus may sit on a field inside it. */
export interface FocusedSecret {
  secret: boolean;
  otherSite: boolean;
  sealed: boolean;
}

/** What a type with focused true reads where the focus rests besides the
    text entry it types into: whether the page names the focused element
    for a card by the card-field rule page.json pins (CARD_FIELD_RULE, as
    for a secret field and a frame read's card-named field), which it never
    types into and refuses as a secret field (403 password_field), on an
    element that is no field too (an editor CSS alone makes); and whether a key
    there reaches a control a Space key may click (a button around the
    field), so a space goes in as text. */
export interface FocusedTyping {
  cardNamed: boolean;
  inControl: boolean;
}

/** What holds the focus as the page's world sees it, for page.json's
    `focus_on` (FocusOn): `on`, followed through open shadow roots and into
    a frame the read read; and `sealed`, whether the element it rests on
    may keep a closed shadow root, which no world sees into, so the focus
    may go on inside it, as only the debugger can follow it
    (FrameReads.focusRead in browser-frames.ts, and focusOnOf). */
export interface WorldFocus {
  on: FocusOn;
  sealed: boolean;
}

/** Where the debugger found the focus resting past what the page's world
    sees (FrameReads.focusRead in browser-frames.ts): `outside` when no
    closed shadow root holds it, so the world's own read says where it is;
    `closed root` when it rests on a node inside a closed shadow root,
    whose host is as far as the world sees; and `frame` when it went on
    into a frame from there, a frame of another site included, or past what
    the debugger follows. */
export type FocusPlace = 'outside' | 'closed root' | 'frame';

/** What the debugger found of the focus past what the page's world sees
    (FrameReads.focusRead in browser-frames.ts): its place, and, at a
    `frame`, the addresses of the frames it sits in below the page's main
    frame, outermost first, as far as the debugger names them ([] when it
    names none). */
export interface FocusPast {
  place: FocusPlace;
  frames: string[];
}

/** What a screenshot must not show, in viewport CSS pixels: secret fields
    (in the page, its open shadow roots and its same-origin frames, placed
    where each frame draws them, or the whole frame where a transform or an
    offset path turns it) and the copies -webkit-box-reflect draws of them,
    payment frames by address, every frame the search doesn't enter (one
    from another site, or a same-origin one past SECRET_SEARCH_DEPTH, an
    embed included but not an object showing an image), and
    the copies -webkit-box-reflect draws of any frame (`mirroredFrames`),
    whole. `owners` counts the frame owners that hold a frame (DomFrame's
    `framed`) in the documents it searched. */
export interface FoundSecrets {
  secrets: Box[];
  paymentFrames: Box[];
  otherSiteFrames: Box[];
  mirroredFrames: Box[];
  owners: number;
  viewport: { width: number; height: number };
}

export type PageWorldRequest =
  | { kind: 'snapshot'; maxText: number; maxElements: number; frames: FrameReadRules | null }
  | { kind: 'locate'; id: number; reveal: boolean }
  | { kind: 'focusedSecret' }
  /* The frame owner the focus rests on where this world reaches no further
     (a frame of another site), or null. It answers an element, which only a
     read through the debugger takes (browser-frames.ts). */
  | { kind: 'focusedFrame' }
  /* The element the focus rests on, followed as far as this world sees, or
     null. It answers an element, for the debugger to look inside. */
  | { kind: 'focusedElement' }
  /* The text entry that isn't secret where the focus rests, which a type
     with focused true types into, or null. It answers an element, which the
     debugger names by its node (browser-frames.ts). */
  | { kind: 'focusedEntry' }
  /* What else a type with focused true reads where the focus rests, by
     value (FocusedTyping). */
  | { kind: 'focusedTyping' }
  /* The node the focus rests on, for a page read's `focus`: the element,
     followed as far as this world sees; from a closed shadow root that holds
     no focus, its host; or null while nothing has the focus. It answers an
     element, which the debugger names by its node
     (FrameReads.focusRead in browser-frames.ts). */
  | { kind: 'focusedNode' }
  /* The element of the frame the focus is in nearest the document or the
     closed shadow root the request starts at, followed as far as this world
     sees: the frame whose page holds the focus, or whose body has it; null
     when the focus rests in that document or root itself. For a page read's
     focus_on (FrameReads.focusRead in browser-frames.ts). It answers an
     element, which the debugger names the frame of. */
  | { kind: 'focusedOwner' }
  /* The element of the frame the focus rests in, followed as far as this
     world sees: the frame element nearest the focus whose document it
     enters; null when it rests in the document or the closed shadow root
     the request starts at. For the frames around the focus
     (FrameReads.heldAround in browser-frames.ts). It answers an element,
     which the debugger names the frame of. */
  | { kind: 'focusedFrameOwner' }
  /* Where the focus is while a type step types into element `id`. */
  | { kind: 'typingFocus'; id: number }
  | { kind: 'viewport' }
  /* Focuses a text field for typing; with `select`, selects its text so typing replaces it. */
  | { kind: 'focusField'; id: number; select: boolean }
  /* Focuses an element for a key press; `editing` when the key edits text. */
  | { kind: 'focus'; id: number; editing: boolean }
  | { kind: 'select'; id: number; values: string[] }
  /* Which of `points` (viewport CSS pixels) a click reaches element `id` at.
     `childFrames`: how many child frames the frame tree gives the main frame. */
  | { kind: 'hitTest'; id: number; points: ViewPoint[]; childFrames: number }
  /* Whether a press at `at` (viewport CSS pixels) lands on a secret field
     (isSecret), followed into open shadow roots but not into a frame (a
     point over a frame lands on its frame element, never secret), for a
     drag's start and drop point. It answers a boolean. */
  | { kind: 'secretAt'; at: ViewPoint }
  /* A step's change watch, under the step's token. `at` is where the step's
     pointer ended, or null for a step without one. */
  | { kind: 'changeStart'; token: number }
  | { kind: 'changeMark'; token: number; at: ViewPoint | null }
  | { kind: 'changeStop'; token: number }
  | { kind: 'secretBoxes'; payment: PaymentFrameRule; depth: number }
  /* The document, for the debugger to find the closed shadow roots in it
     and in the documents of its process inside it (browser-frames.ts). It
     answers a node. */
  | { kind: 'document' }
  /* page.json's frame `secret` for this document, as the debugger reads it
     in a frame's own world (FrameReads.frameSecrets): true when it, or a
     frame inside it this world enters, is on a payment host (`payment`) or
     holds a private field; null when it finds neither but meets a frame it
     can't look into; false otherwise. It answers by value. */
  | { kind: 'frameSecret'; payment: PaymentFrameRule }
  /* Whether a screenshot blacks out this document's frame whole where the
     search of the frame around it can't reach it (FrameReads.frameMasks in
     browser-frames.ts): it shows what a screenshot blacks out (secretBoxes
     over this document alone: a shown secret field or a payment frame), or
     holds a card field, shown or not, as the web pod's holdsMaskedField
     reads one. It answers by value. */
  | { kind: 'holdsMaskedField'; payment: PaymentFrameRule }
  /* The frame owner at `path` (RawFrame's `path`), when its address is
     still `url`, or null. It answers an element, for the debugger to name
     the frame it holds (browser-frames.ts). */
  | { kind: 'frameOwner'; path: number[]; url: string }
  /* Whether this document itself holds a secret, card-named or sign-in
     field, its frames left out, as the debugger asks it of a frame a page
     read read, with the closed shadow roots it hands over
     (FrameReads.frameSecrets): such a frame is never read. It answers by
     value. */
  | { kind: 'holdsPrivateField' }
  /* Element `id`'s state for a hand-over's watch (HandbackElement), or null
     once it left the page. */
  | { kind: 'handbackElement'; id: number }
  /* The control a click at this point of the viewport lands on. */
  | { kind: 'atPoint'; x: number; y: number }
  /* What a press at this point of a frame's own viewport lands on
     (PressedAt), for a press the person approved into the frame
     (FrameReads.pressedIn in browser-frames.ts). */
  | { kind: 'pressedAt'; x: number; y: number }
  /* The element of the frame a press at this point of the viewport lands
     in, or null for none. It answers an element, which the debugger names
     the frame of. */
  | { kind: 'frameOwnerAt'; x: number; y: number }
  | { kind: 'watch' };

export interface RawSnapshot {
  url: string;
  title: string;
  scroll: PageScroll;
  elements: PageElement[];
  text: string;
  /** More shown elements exist than `elements` lists. */
  truncated: boolean;
  /** Every frame owner in the page's DOM (open shadow roots included):
      whether the person can see it (a non-empty box in the viewport, not
      hidden or transparent), and whether it holds a frame. */
  frameOwners: DomFrame[];
  /** Every frame owner inside the frames the read read (their DOM and open
      shadow roots), for main to count against the frame tree. */
  nestedOwners: DomFrame[];
  /** The ones a click can land in, on-screen first, and what a read one
      holds; then the ones a click can land in inside a frame read, unread. */
  frames: RawFrame[];
  /** The page's frames it doesn't list as they aren't rendered, inside a
      form; none for a screenshot's read. */
  unlisted: UnlistedFrame[];
  /** Boxes of the numbered elements in the viewport, in CSS pixels, for screenshot labels. */
  boxes: ElementBox[];
  viewport: { width: number; height: number };
  /** What holds the focus, by the elements and frames this read lists
      (focusHolder). */
  focus: WorldFocus;
}

export type LocateResult =
  | { found: false }
  | {
    found: true;
    box: Box;
    shown: boolean;
    inViewport: boolean;
    secret: boolean;
    disabled: boolean;
    tag: string;
    viewport: { width: number; height: number };
  };

export type SelectResult =
  | { ok: true; chosen: string[] }
  | { ok: false; reason: 'not_found' | 'secret' | 'not_select' | 'no_option' | 'single'; options?: string[] };

/** The control under a point that a click there would press: a button, a
    link, a menu item, a tab, an option or another clickable element, with its
    element id. Null when the point is on none of those (plain content, a text
    field, a check box, a slider) or on a frame, whose inside isn't readable. */
export type PointControl = { id: number; role: string; name: string } | null;

/** What a press at a point lands on, as a frame's own world reads it: the
    nearest element there with a role, by that role and its accessible name;
    'frame' where the element of a frame lies there, whose document the
    press enters; null for content with no role. */
export type PressedAt = { role: string; name: string } | 'frame' | null;

/** A text field focused for typing. `selected`: its text is selected, so a
    Backspace clears it. A secret field is left alone, and `unfocusable` means
    the focus didn't land in it (a disabled or hidden field). */
export type FocusFieldResult =
  | { ok: true; selected: boolean }
  | { ok: false; reason: 'not_found' | 'secret' | 'not_text' | 'unfocusable' };

/** An element focused for a key press. A secret one is left alone when the key edits text. */
export type FocusResult =
  | { ok: true }
  | { ok: false; reason: 'not_found' | 'secret' | 'unfocusable' };

/** The first of a hit test's points whose hit lands on the element, inside
    it or on one of its labels, and not in a frame there; -1 when every one
    lands on something else. `throughFrame`: the first point that lands in a
    frame owner, or in a custom element sealed from this world, inside the
    element or one of its labels; -1 when none does. */
export type HitTestResult = { found: false } | { found: true; reaches: number; throughFrame: number };

/** The focus before each key of a type step: whether it is on a secret field,
    whether it is still in the field the step types into, and whether a key
    there reaches a control a Space key may click (a button around the
    field), so a space goes in as text. */
export interface TypingFocus {
  secret: boolean;
  inField: boolean;
  inControl: boolean;
}

/** What a hand-over's watch reads of the element it waits for
    (browser-handover-watch.ts): whether it is checked, and whether it holds
    anything, a secret field included, never what. */
export interface HandbackElement {
  checked: boolean;
  filled: boolean;
}

/**
 * One read or one small DOM step, run in the isolated world. `world` is the
 * isolated world's own state object; `request` says what to do. `from`, for
 * the focus reads only, is the closed shadow root the debugger handed this
 * world (browser-frames.ts), where they start instead of at the document.
 * `handed` holds the closed shadow roots the debugger hands it besides: in
 * the documents a read walks, every walk of a document or a shadow root
 * enters each as it enters an open one (elementsIn), since no world sees
 * into a closed one by itself.
 */
export function pageWorld(
  doc: Document,
  world: PageWorldState,
  request: PageWorldRequest,
  from?: DocumentOrShadowRoot,
  handed: readonly Node[] = [],
): unknown {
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
  const viewport = { width: Math.round(win.innerWidth), height: Math.round(win.innerHeight) };
  const clean = (value: string | null | undefined, max: number): string =>
    (value || '').replace(/\s+/g, ' ').trim().slice(0, max);
  /* A cut that never splits a character in two. */
  const cut = (text: string, max: number): string => {
    const head = text.slice(0, max);
    return /[\uD800-\uDBFF]$/.test(head) ? head.slice(0, -1) : head;
  };

  const tagOf = (el: Element): string => el.tagName.toLowerCase();
  const inputType = (el: Element): string => (el.getAttribute('type') || 'text').toLowerCase();
  const editable = (el: Element): boolean => {
    const value = el.getAttribute('contenteditable');
    return value === '' || value === 'true' || value === 'plaintext-only';
  };
  /* Editable as part of an editor, its own attribute or not. */
  const contentEditable = (el: Element | null): boolean => (el as HTMLElement | null)?.isContentEditable === true;
  /* The element's own window's computed style, for an element of a frame too. */
  const styleOf = (el: Element): CSSStyleDeclaration => (el.ownerDocument.defaultView ?? win).getComputedStyle(el);
  const boxOf = (el: Element): Box => {
    const rect = el.getBoundingClientRect();
    return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
  };
  /* Whether a click can land on the element: a non-empty box, laid out and
     not hidden. A transparent one takes clicks as any other, and its style
     can turn it back on as the pointer arrives, so neither opacity nor
     pointer-events counts. */
  const takesClicks = (el: Element, box: Box): boolean => {
    if (box.width <= 0 || box.height <= 0) return false;
    const style = win.getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none';
  };
  /* Whether the person can see it: it takes clicks, and isn't transparent. */
  const shown = (el: Element, box: Box): boolean => takesClicks(el, box) && Number(win.getComputedStyle(el).opacity || '1') > 0;
  const inView = (box: Box, view: { width: number; height: number } = viewport): boolean =>
    box.x < view.width && box.y < view.height && box.x + box.width > 0 && box.y + box.height > 0;
  /* The box inside an element's border and padding: a frame's own viewport. */
  const contentBox = (el: Element): Box => {
    const box = boxOf(el);
    const style = styleOf(el);
    const px = (value: string) => parseFloat(value) || 0;
    const left = px(style.borderLeftWidth) + px(style.paddingLeft);
    const top = px(style.borderTopWidth) + px(style.paddingTop);
    const right = px(style.borderRightWidth) + px(style.paddingRight);
    const bottom = px(style.borderBottomWidth) + px(style.paddingBottom);
    return { x: box.x + left, y: box.y + top, width: Math.max(0, box.width - left - right), height: Math.max(0, box.height - top - bottom) };
  };
  /* A frame owner's document, when this world may read it: same origin. An
     embed shows none. */
  const frameDocOf = (owner: Element): Document | null => {
    try {
      return (owner as HTMLIFrameElement).contentDocument ?? null;
    } catch {
      return null;
    }
  };
  /* The address a frame owner names: an object's data, the others' src. */
  const sourceOf = (owner: Element): string =>
    (tagOf(owner) === 'object' ? (owner as HTMLObjectElement).data : (owner as HTMLIFrameElement).src) || '';
  /* Whether frame document `inner` is still the initial about:blank one
     while its owner names an http(s) address, and nothing was written into
     it: a lazy frame that hasn't loaded yet (a scroll near it loads it), or
     one still loading. It holds nothing of that address. A first document
     the page wrote into holds what the page put there, as one a frame keeps
     when its page answered with no content (204): page.json reads it as
     any other document, never as a page still loading. Anything past its
     empty html, head and body was written into it, as the web pod's
     writtenInto reads it, and so was a shadow root on one of those: an
     open one, or a closed one the debugger handed this world
     (closedRoots). This world can't see a closed one it wasn't handed,
     which the debugger's look finds (FrameReads.frameSecrets). */
  const awaitingLoad = (owner: Element, inner: Document | null): boolean =>
    !!inner && String(inner.location?.href || '') === 'about:blank' && /^https?:/i.test(sourceOf(owner))
    && !inner.querySelector(':not(html, head, body)')
    && ![inner.documentElement, inner.head, inner.body].some((el) => el && (el.shadowRoot || closedRoots.has(el)));
  /* RawFrame's `loading` for the frame frame owner `owner` holds: present
     while its document awaits its load (awaitingLoad). */
  const loadingMark = (owner: Element): { loading?: true } => (awaitingLoad(owner, frameDocOf(owner)) ? { loading: true } : {});
  /* A frame's address as a read lists it: its document's own when this
     world reaches it, else the address its owner names, as it does for a
     document awaiting its load (awaitingLoad), so the load doesn't change
     the frame's address between two reads. */
  const addressOf = (owner: Element): string => {
    const inner = frameDocOf(owner);
    return inner && !awaitingLoad(owner, inner) ? String(inner.location?.href || sourceOf(owner)) : sourceOf(owner);
  };
  /* Whether `address`'s host is one of `hosts`, or a name under one. */
  const hostIn = (address: string, hosts: readonly string[]): boolean => {
    let host: string;
    try {
      host = new URL(address).hostname.toLowerCase().replace(/\.+$/, '');
    } catch {
      return false;
    }
    return !!host && hosts.some((domain) => host === domain || host.endsWith(`.${domain}`));
  };
  /* Whether a frame at `address` is a payment provider's by page.json's
     payment-host rule (PaymentFrameRule): its host is one of
     `payment.hosts` or a name under one, unless `payment.exempt`, read
     case-sensitive, matches its origin and path, as Stripe's pricing table
     and buy button do, which hold no card field. Main reads it so too
     (isPaymentAddress). */
  const onPaymentHost = (address: string, payment: PaymentFrameRule): boolean => {
    if (!hostIn(address, payment.hosts)) return false;
    const url = new URL(address);
    return !new RegExp(payment.exempt).test(`${url.origin}${url.pathname}`);
  };
  /* An OAuth authorization request or consent page, by its address. */
  const CONSENT_SEGMENTS = new Set(['authorize', 'authorization', 'oauth', 'oauth2', 'openid', 'openid-connect', 'login-actions']);
  const consentPage = (address: string): boolean => {
    let url: URL;
    try {
      url = new URL(address);
    } catch {
      return false;
    }
    const query = url.searchParams;
    if (query.has('client_id') && ['response_type', 'redirect_uri', 'request_uri'].some((key) => query.has(key))) return true;
    return url.pathname.toLowerCase().split('/').some((part) => CONSENT_SEGMENTS.has(part) || part.startsWith('consent'));
  };
  /* An input, a textarea, a select or an editor by its attribute. */
  const isField = (el: Element): boolean => ['input', 'textarea', 'select'].includes(tagOf(el)) || editable(el);
  /* The text inside `node`, the text inside `field` left out: every text
     node's own text, as textContent reads it, with nothing hidden, since
     isSecret asks cardNamed, which reads this. */
  const textOutside = (node: Node, field: Element): string => {
    if (node === field) return '';
    if (node.nodeType === 3) return node.textContent || '';
    return Array.from(node.childNodes).map((child) => textOutside(child, field)).join('');
  };
  /* The elements `el`'s aria-labelledby names: for each id, the element of
     that id in `el`'s own shadow root, else in `el`'s own document. That
     document is the page's for a field of the page, and a frame's for a
     field inside a frame this world reads from the page, as the frame's own
     world reads it, and as the web pod's labelledBy finds them in each
     frame's world. A read's names (nameOf) and the card rule
     (cardFieldTexts) both read these, so a field named for a card is one
     the card rule finds. */
  const labelledBy = (el: Element): Element[] => {
    const root = el.getRootNode() as Partial<NonElementParentNode>;
    return (el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean)
      .map((id) => root.getElementById?.(id) ?? el.ownerDocument.getElementById(id))
      .filter((at): at is Element => at !== null);
  };
  /* A field's value the card rule reads for one of its attributes, as
     page.json's card_field_attributes defines it, as its texts: `labels`,
     the text of each label the field's labels property lists, and
     `aria-labelledby`, the text of each element whose id that attribute
     names (labelledBy), each leaving out the text inside the field itself;
     any other, the attribute's value alone, a missing one as empty.
     cardNamed joins a value's texts with a space, or with the rule's exact
     join where the exact-name step's exempt checks read them. */
  const cardFieldTexts = (el: Element, attr: string): string[] => {
    const textsOf = (named: Element[]) => named.map((at) => textOutside(at, el));
    if (attr === 'labels') return textsOf(Array.from((el as HTMLInputElement).labels ?? []));
    if (attr === 'aria-labelledby') return textsOf(labelledBy(el));
    return [el.getAttribute(attr) || ''];
  };
  /* Whether the page names `el` for a payment card by the one card-field
     rule page.json pins for both hosts (world.cardField, CARD_FIELD_RULE).
     An input whose type, read ignoring case, is one of the rule's skipped
     types (a checkbox, a radio, a button and the like) is never one: the
     rule names only a field a person types a card's number or code in or
     picks it from. Nor is a textarea, whose text is a message, such as a
     support form's or a chat's box that warns never to share a card
     number. It reads each
     of its values (cardFieldTexts), and each value split into
     words, each word break applied in order, case-sensitive, replacing
     every match with its first group and a space.
     Unless the payment pattern (a payment word such as credit or visa),
     ignoring case, matches one of those values or split values, every match
     of the exempt pattern (another card's number, such as a gift or an ID
     card's), ignoring case, becomes a space in each value and each split
     value on its own, so an exempt match never runs from one value into the
     next. A value's several texts read as one, joined with a space, but
     apart where a match of the apart pattern (PAN, then card) runs from one
     text into the next (runsOf), so a visually hidden "PAN" label before
     "Card number" doesn't read as India's PAN card's number, while an
     "Aadhaar" heading before a "card number" label, or "Gift card" before
     "Number", reads as one; but a match stays when the text before it in that value or split
     value as read ends in a join and isn't all leading exempt names, so
     "Card or gift card number" keeps its card's number (exemptedForm). The
     name pattern, ignoring case, then tests the values joined in order with
     a space and the split values joined so. A field the pattern doesn't
     name is card-named still when its name or id, read ignoring case, is
     one of the rule's exact names (pan) and the browser holds it and the
     other fields of its form so named to no maxlengths too short together
     for a card's number (holdsNoCardNumber), unless no
     value holds a payment word and either the exempt pattern matches one of
     its values or split values, as "PAN card number" does, or the exact
     exemption, ignoring case, matches its other values (all but its name
     and id) joined in order with the rule's exact join (a bar between
     spaces, which no word of the exemption crosses), as "Permanent Account
     Number" or "PAN card" does for India's PAN. Both exempt checks read
     the texts of a field's several labels, or of the several elements its
     aria-labelledby names, joined with the exact join too, while the
     payment word check and the name pattern read them joined with a space.
     "PAN" alone doesn't free the field, nor does "PAN" in one value and
     "Card" in the next, nor two labels "PAN" and "Card" or "PAN" and "Card
     number". The payment, join, article, whole-value exempt and exact
     exemption patterns carry no g flag, which would carry lastIndex from
     one test to the next, so the payment word or the join one field held
     could hide the next field's in the same read; the exempt name pattern
     is sticky, and each form reads it from its start. */
  const CARD_NAME = new RegExp(world.cardField.name, 'i');
  const CARD_EXEMPT = new RegExp(world.cardField.exempt, 'gi');
  const CARD_EXEMPT_ANY = new RegExp(world.cardField.exempt, 'i');
  const CARD_JOIN = new RegExp(world.cardField.join, 'i');
  const CARD_EXEMPT_NAME = new RegExp(world.cardField.exemptName, 'iy');
  const CARD_ARTICLE = new RegExp(world.cardField.article, 'i');
  const CARD_APART = new RegExp(world.cardField.apart, 'gi');
  const CARD_PAYMENT = new RegExp(world.cardField.payment, 'i');
  const CARD_WORD_BREAKS = world.cardField.wordBreaks.map((source) => new RegExp(source, 'g'));
  const CARD_EXACT_EXEMPT = new RegExp(world.cardField.exactExempt, 'i');
  /* `form` with every exempt match replaced with a space, but one the text
     before it keeps, as page.json reads it in one pass: that text ends in a
     join (the join pattern, read from the end of the exempt match before),
     and isn't all leading exempt names, the names the exempt name pattern
     matches from the form's start and again where each of its matches
     ends, the last of them ending where the article pattern matches the
     rest of that text whole. A replacer's arguments end with the match's
     offset and the whole text (the exempt pattern names no group), so each
     read is of `form` as it was before any replacement. */
  const exemptedForm = (form: string): string => {
    const ends: number[] = [];
    for (CARD_EXEMPT_NAME.lastIndex = 0; CARD_EXEMPT_NAME.exec(form);) ends.push(CARD_EXEMPT_NAME.lastIndex);
    let after = 0;
    let names = 0;
    return form.replace(CARD_EXEMPT, (match: string, ...rest: unknown[]) => {
      const offset = rest[rest.length - 2] as number;
      while (names < ends.length && ends[names] <= offset) names += 1;
      const leading = names > 0 && CARD_ARTICLE.test(form.slice(ends[names - 1], offset));
      const joined = CARD_JOIN.test(form.slice(after, offset));
      after = offset + match.length;
      return joined && !leading ? match : ' ';
    });
  };
  /* How many characters the browser lets a person type into `el`, as
     page.json's exact-name step reads it: its maxLength, the browser's
     reading of its maxlength attribute (-1 for none or one it can't read),
     where it is an input whose type property (text for a missing type or
     one the browser doesn't know) is one of the rule's length types and its
     maxLength is 1 or more; no limit otherwise. A number input and a select
     hold no maxlength. The tag is checked too, as a custom element may
     define a type and a maxLength of its own. */
  const roomOf = (el: Element): number => {
    if (tagOf(el) !== 'input') return Infinity;
    const { type, maxLength } = el as HTMLInputElement;
    return world.cardField.lengthTypes.includes(type) && maxLength >= 1 ? maxLength : Infinity;
  };
  /* Whether `el`'s name or id, read ignoring case, is one of the rule's exact names. */
  const namedExactly = (el: Element): boolean =>
    ['name', 'id'].some((attr) => world.cardField.exactNames.includes((el.getAttribute(attr) || '').toLowerCase()));
  /* Whether the browser holds `el` and the other fields of its form that
     the card rule reads (a select, or an input of no skipped type) and
     names exactly to too few characters together for a card's number:
     their rooms add up to under the fewest digits a card's number holds. A
     field with no form shares the fields with no form of its document or
     shadow root. So a KYC form's field named pan held to maxlength 10 holds
     no card's number, while each of four boxes named pan held to 4 that
     split one does. */
  const holdsNoCardNumber = (el: Element): boolean => {
    if (roomOf(el) >= world.cardField.minDigits) return false;
    const form = (el as HTMLInputElement).form;
    const fields = form ? Array.from(form.elements)
      : Array.from((el.getRootNode() as ParentNode).querySelectorAll('input, select')).filter((field) => !(field as HTMLInputElement).form);
    const pan = fields.filter((field) => field !== el && namedExactly(field) && (tagOf(field) === 'select'
      || (tagOf(field) === 'input' && !world.cardField.skippedTypes.includes((field.getAttribute('type') || '').toLowerCase()))));
    return pan.reduce((sum, field) => sum + roomOf(field), roomOf(el)) < world.cardField.minDigits;
  };
  /* A value's texts in runs the exempt step reads as one: each text that a
     match of the apart pattern in the texts joined with a space runs into
     from the text before it starts a new run. The matches come in order and
     never overlap, so `next` only moves on, and a value of many texts takes
     time in step with its length. */
  const runsOf = (texts: string[]): string[][] => {
    const starts: number[] = [];
    let at = 0;
    for (const text of texts) {
      starts.push(at);
      at += text.length + 1;
    }
    const into = new Set<number>();
    let next = 1;
    for (const match of texts.join(' ').matchAll(CARD_APART)) {
      const end = match.index + match[0].length;
      while (next < starts.length && starts[next] <= match.index) next += 1;
      for (; next < starts.length && starts[next] < end; next += 1) into.add(next);
    }
    const runs: string[][] = [];
    texts.forEach((text, index) => {
      if (index === 0 || into.has(index)) runs.push([]);
      runs[runs.length - 1].push(text);
    });
    return runs;
  };
  /* A value split into words: each word break applied in order, case-sensitive. */
  const wordSplit = (value: string) => CARD_WORD_BREAKS.reduce((text, wordBreak) => text.replace(wordBreak, '$1 '), value);
  const cardNamed = (el: Element): boolean => {
    if (tagOf(el) === 'textarea') return false;
    if (tagOf(el) === 'input' && world.cardField.skippedTypes.includes((el.getAttribute('type') || '').toLowerCase())) return false;
    const texts = world.cardField.attributes.map((attr) => cardFieldTexts(el, attr));
    const values = texts.map((value) => value.join(' '));
    const splits = values.map(wordSplit);
    const payment = [...values, ...splits].some((form) => CARD_PAYMENT.test(form));
    /* A value and its split form with the exempt matches taken out: each
       run of its texts (runsOf) joined with a space and read on its own,
       then the runs joined with a space. */
    const exempted = (value: string[]): string[] => {
      const runs = runsOf(value).map((run) => run.join(' ')).map((joined) => [joined, wordSplit(joined)].map(exemptedForm));
      return [0, 1].map((i) => runs.map((pair) => pair[i]).join(' '));
    };
    const kept = payment ? values.map((value, at) => [value, splits[at]]) : texts.map(exempted);
    if ([0, 1].some((i) => CARD_NAME.test(kept.map((pair) => pair[i]).join(' ')))) return true;
    const exact = namedExactly(el) && !holdsNoCardNumber(el);
    if (!exact || payment) return exact;
    // Both exempt checks read several labels' or elements' texts apart.
    const apart = texts.map((value) => value.join(world.cardField.exactJoin));
    const others = world.cardField.attributes.flatMap((attr, at) => (attr === 'name' || attr === 'id' ? [] : [apart[at]])).join(world.cardField.exactJoin);
    return !([...apart, ...apart.map(wordSplit)].some((form) => CARD_EXEMPT_ANY.test(form)) || CARD_EXACT_EXEMPT.test(others));
  };
  /* A secret field: a password field, one whose autocomplete names a
     password, a one-time code or a card, a field the page names for a card
     (cardNamed; never an element that is no field, so a section or a label
     named for a card keeps its text), or any element once seen as one. */
  const isSecret = (el: Element): boolean => {
    if (world.secret.has(el)) return true;
    const auto = (el.getAttribute('autocomplete') || '').toLowerCase();
    if ((tagOf(el) === 'input' && inputType(el) === 'password') || SECRET_AUTOCOMPLETE.test(auto) || (isField(el) && cardNamed(el))) {
      world.secret.add(el);
      return true;
    }
    return false;
  };
  /* A card field, shown or not: a field whose autocomplete names a card,
     or one the page names for a card (cardNamed). */
  const CARD_AUTOCOMPLETE = /(^|\s)cc-[a-z-]+(\s|$)/;
  const cardField = (el: Element): boolean =>
    isField(el) && (CARD_AUTOCOMPLETE.test((el.getAttribute('autocomplete') || '').toLowerCase()) || cardNamed(el));
  /* An input or textarea a person types text into, or an editor. */
  const isTextField = (el: Element): boolean => tagOf(el) === 'textarea'
    || (tagOf(el) === 'input' && !NOT_TEXT_INPUTS.has(inputType(el)))
    || editable(el) || contentEditable(el);
  /* The inputs a type with focused true types into, by the type the input
     takes (an unknown type attribute is a text input). */
  const TEXT_ENTRY_INPUTS = new Set(['text', 'search', 'email', 'url', 'tel', 'number']);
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

  const textOf = (el: Element): string => (el as HTMLElement).innerText ?? el.textContent ?? '';

  /* Editable by CSS alone (-webkit-user-modify: read-write), which takes the
     person's typing though no attribute says so and isContentEditable
     answers false. */
  const userModifiable = (el: Element): boolean => /^read-write/.test(styleOf(el).getPropertyValue('-webkit-user-modify'));
  /* Whether no read carries `el`'s text: a secret field's (an editor marked
     as a card field holds what the person typed as its text), or, in a frame
     a read reaches, an editor's, a whole editable document's included: what
     the person typed there is a field's value, which a frame read never
     carries. */
  const hidesText = (el: Element): boolean => isSecret(el) || (el.ownerDocument !== doc && (editable(el) || contentEditable(el) || userModifiable(el)));
  /* Whether `el` is such a field or inside one. */
  const inHiddenText = (el: Element): boolean => {
    for (let at: Element | null = el; at; at = at.parentElement) if (hidesText(at)) return true;
    return false;
  };
  /* Whether `root`'s own document body, or an element below `root`, holds
     such text: in the page, an editor marked secret; in a frame, any editor,
     one that CSS alone makes editable (userModifiable) included, which no
     attribute marks. */
  const holdsHiddenText = (root: ParentNode): boolean => {
    const body = (root as Document).body;
    if (body && hidesText(body)) return true;
    const inFrame = ((root as Node).ownerDocument ?? root) !== doc;
    return inFrame
      ? Array.from(root.querySelectorAll('*')).some(hidesText)
      : Array.from(root.querySelectorAll('[contenteditable]')).some((el) => editable(el) && hidesText(el));
  };
  /* The text of `node` and below it, such a field's subtree and `skip` left
     out. */
  const textWithoutHidden = (node: Node, skip: Node | null = null): string => {
    let text = '';
    const walk = (at: Node) => {
      if (at === skip) return;
      if (at.nodeType === 3) text += at.textContent || '';
      else if (at.nodeType !== 1 || !hidesText(at as Element)) at.childNodes.forEach(walk);
    };
    walk(node);
    return text;
  };
  /* An element's text as a name may show it: none for a secret field or a
     frame's editor (hidesText) or anything inside one, and with one inside
     it, the text around it. With none inside, it is `source` as before, so
     ordinary names don't change. */
  const shownText = (el: Element, source: 'innerText' | 'textContent'): string => {
    if (inHiddenText(el)) return '';
    if (holdsHiddenText(el)) return textWithoutHidden(el);
    return source === 'innerText' ? textOf(el) : el.textContent ?? '';
  };

  /* A label's own words: a label that wraps its control would otherwise name a
     list box after every option in it. */
  const labelText = (label: Element, control: Element): string =>
    (inHiddenText(label) ? '' : textWithoutHidden(label, control));

  const nameOf = (el: Element, role: string): string => {
    const aria = clean(el.getAttribute('aria-label'), 120);
    if (aria) return aria;
    const labeled = clean(labelledBy(el).map((target) => shownText(target, 'textContent')).join(' '), 120);
    if (labeled) return labeled;
    const labels = (el as HTMLInputElement).labels;
    if (labels && labels.length) {
      const text = clean(Array.from(labels).map((label) => labelText(label, el)).join(' '), 120);
      if (text) return text;
    }
    const tag = tagOf(el);
    if (tag === 'input' && ['button', 'submit', 'reset'].includes(inputType(el))) {
      return clean((el as HTMLInputElement).value || inputType(el), 120);
    }
    if (role === 'textbox' || role === 'searchbox' || role === 'combobox' || role === 'listbox' || role === 'spinbutton') {
      const hint = clean(el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('name'), 120);
      if (hint) return hint;
    }
    const text = clean(shownText(el, 'innerText'), 120);
    if (text) return text;
    const img = el.querySelector('img[alt]');
    return clean(img?.getAttribute('alt') || el.getAttribute('title') || el.getAttribute('placeholder'), 120);
  };

  const selectValue = (select: HTMLSelectElement): string =>
    clean(Array.from(select.selectedOptions).map((o) => o.label || o.text).join(', '), MAX_VALUE_CHARS);
  const selectOptions = (select: HTMLSelectElement): string[] => Array.from(select.options).slice(0, 50).map((o) => clean(o.label || o.text, 120));
  const checkedOf = (el: Element): boolean => {
    const aria = el.getAttribute('aria-checked');
    return aria !== null ? aria === 'true' : (el as HTMLInputElement).checked === true;
  };

  const describe = (el: Element, id: number, role: string, offscreen: boolean): PageElement => {
    const entry: PageElement = { id, role, name: nameOf(el, role) };
    const tag = tagOf(el);
    if (isSecret(el)) {
      entry.value_hidden = true;
      if (tag === 'input' && inputType(el) === 'password') entry.type = 'password';
    } else if (tag === 'select') {
      entry.value = selectValue(el as HTMLSelectElement);
      entry.options = selectOptions(el as HTMLSelectElement);
    } else if (tag === 'textarea' || (tag === 'input' && role !== 'button' && role !== 'checkbox' && role !== 'radio')) {
      const value = (el as HTMLInputElement).value;
      if (value) entry.value = value.slice(0, MAX_VALUE_CHARS);
    } else if (editable(el)) {
      const value = clean(el.textContent, MAX_VALUE_CHARS);
      if (value) entry.value = value;
    }
    if (role === 'checkbox' || role === 'radio' || role === 'switch') entry.checked = checkedOf(el);
    if (isDisabled(el)) entry.disabled = true;
    if (offscreen) entry.offscreen = true;
    return entry;
  };

  /* An element of a frame as a read lists it: no id and no field value, so
     no select's chosen option and no checkbox's, radio's or switch's
     state. A select keeps its options. */
  const describeInFrame = (el: Element, role: string, offscreen: boolean): PageFrameElement => {
    const entry: PageFrameElement = { role, name: nameOf(el, role) };
    if (tagOf(el) === 'select') entry.options = selectOptions(el as HTMLSelectElement);
    if (isDisabled(el)) entry.disabled = true;
    if (offscreen) entry.offscreen = true;
    return entry;
  };

  /* The closed shadow roots the debugger handed this world, by their host. */
  const closedRoots = new Map<Element, ShadowRoot>();
  for (const node of handed) {
    if (node.nodeType === 11 && (node as ShadowRoot).host) closedRoots.set((node as ShadowRoot).host, node as ShadowRoot);
  }
  /* Every element under `root`, in tree order, each shadow root's after
     its host: the open ones, and the closed ones the debugger handed. */
  const elementsIn = (root: Node): Element[] => {
    const found: Element[] = [];
    const visit = (from: Node) => {
      const walker = (from.ownerDocument ?? (from as Document)).createTreeWalker(from, 1);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const el = node as Element;
        found.push(el);
        const inner = el.shadowRoot ?? closedRoots.get(el);
        if (inner) visit(inner);
      }
    };
    visit(root);
    return found;
  };

  /* Today's page text: innerText, with runs of spaces and blank lines folded. */
  const fullText = (d: Document): string =>
    (d.body ? textOf(d.body) : '').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();

  /* Whether the person scrolled away from the top: the page, or a scrolled
     box around the middle of the view, one that hides its scrollbar and
     scrolls by script (overflow: hidden) included, as the web pod reads it. */
  const scrolledAway = (d: Document): boolean => {
    const view = d.defaultView;
    if (!view) return false;
    if (view.scrollY > 0) return true;
    for (let el = d.elementFromPoint(view.innerWidth / 2, view.innerHeight / 2); el; el = el.parentElement) {
      if (el.scrollTop > 0) return true;
    }
    return false;
  };

  /* Elements whose text a person never reads as the page's. */
  const UNREAD_TEXT = new Set(['script', 'style', 'noscript', 'template', 'textarea', 'select', 'option', 'title']);

  /*
   * The page's text in reading order, the light DOM innerText reads, with
   * secret fields and editors, and a frame's editors, left out (hidesText).
   * On a `scrolled` page each text goes to one of three parts: `above`
   * when its every line sits above the view, or above a scrolled box it is
   * in; `below` when its every line sits below the view; `inView`
   * otherwise. On a page that isn't scrolled, all of it is in view. `shown`
   * is the text in view, then the text below it, so what the view shows
   * comes first: a fixed sidebar's links past the view's bottom come after
   * the article in view, not ahead of it. A text node that runs from above
   * the view into it, such as the one text node of a text/plain or JSON
   * page, splits where it first draws in view, so that page scrolled to its
   * end reads from the view on. Rects come from a detached Range, so
   * nothing is selected, scrolled or focused.
   *
   * It reads only as far as a read of `maxText` characters can show, so a
   * long page costs about what its view holds, as on the web pod: it stops
   * once the text in view is longer than `maxText` as pageText cleans it,
   * keeps text below the view only until the two together are, and text
   * above the view only until it is. From then on a subtree drawn wholly on
   * that side of the view, its own box and every box in it (one Range over
   * it all, which takes in a fixed or positioned box inside it), is passed
   * over whole. What it leaves out, pageText's answer never holds.
   */
  const textByView = (d: Document, maxText: number, scrolled: boolean): { all: string; shown: string; above: string } => {
    type Part = 'above' | 'inView' | 'below';
    const all: string[] = [];
    const parts: Record<Part, string[]> = { above: [], inView: [], below: [] };
    /* How long each part is so far, cleaned: no shorter than it is joined. */
    const found: Record<Part, number> = { above: 0, inView: 0, below: 0 };
    /* Whether a part takes no more text. */
    const full = (part: Part): boolean => found[part] + (part === 'below' ? found.inView : 0) > maxText;
    const add = (part: Part, text: string): void => {
      if (!text || full(part)) return;
      found[part] += clean(text, Infinity).length;
      parts[part].push(text);
    };
    const viewBottom = (d.defaultView ?? win).innerHeight;
    const range = d.createRange();
    const wholeAbove = (rects: DOMRect[], clipTop: number) => rects.every((rect) => rect.bottom <= clipTop);
    /* Where text node `node`, which runs from above `clipTop` into the
       view, first draws in view: its first character not drawn wholly
       above, found by a binary search, since its lines run down the page.
       Each step measures one character, so it costs a line's layout, not
       one of the node's start, which on a long file is most of it. A
       character that draws nothing (a collapsed space) is measured by the
       next one that draws, up to SKIP_UNDRAWN past it; one with none
       counts as in view. The cut never splits a character in two. */
    const SKIP_UNDRAWN = 256;
    const firstInView = (node: Text, clipTop: number): number => {
      const drawnAbove = (at: number): boolean => {
        for (let next = at; next < Math.min(node.length, at + SKIP_UNDRAWN); next += 1) {
          range.setStart(node, next);
          range.setEnd(node, next + 1);
          const rects = Array.from(range.getClientRects());
          if (rects.length) return wholeAbove(rects, clipTop);
        }
        return false;
      };
      let [low, high] = [0, node.length];
      while (low < high) {
        const mid = Math.floor((low + high) / 2);
        if (drawnAbove(mid)) low = mid + 1;
        else high = mid;
      }
      return low > 0 && /[\uD800-\uDBFF]/.test(node.data[low - 1]) ? low - 1 : low;
    };
    const walk = (node: Node, clipTop: number): void => {
      if (full('inView')) return;
      if (node.nodeType === 3) {
        const parent = node.parentElement;
        const visibility = parent ? styleOf(parent).visibility : 'hidden';
        if (visibility === 'hidden' || visibility === 'collapse') return;
        range.selectNodeContents(node);
        const rects = Array.from(range.getClientRects());
        if (!rects.length) return;
        const text = node.textContent || '';
        if (scrolled && rects.every((rect) => rect.top >= viewBottom)) {
          if (full('below')) return;
          all.push(text);
          add('below', text);
          return;
        }
        /* How much of it sits above the view: none, all of it, or the lines
           of one that runs into the view. */
        const aboveTo = !scrolled || !rects.some((rect) => rect.bottom <= clipTop) ? 0
          : wholeAbove(rects, clipTop) ? text.length : firstInView(node as Text, clipTop);
        if (aboveTo === text.length && full('above')) return;
        all.push(text);
        add('above', text.slice(0, aboveTo));
        add('inView', text.slice(aboveTo));
        return;
      }
      if (node.nodeType !== 1) return;
      const el = node as Element;
      if (UNREAD_TEXT.has(tagOf(el)) || hidesText(el)) return;
      if (full('above') || full('below')) {
        const box = el.getBoundingClientRect();
        const side: Part | null = box.height <= 0 ? null : box.bottom <= clipTop ? 'above' : box.top >= viewBottom ? 'below' : null;
        if (side && full(side)) {
          range.selectNodeContents(el);
          const drawn = range.getBoundingClientRect();
          if (side === 'above' ? drawn.bottom <= clipTop : drawn.top >= viewBottom) return;
        }
      }
      const style = styleOf(el);
      if (style.display === 'none') return;
      const check = (el as Element & { checkVisibility?: () => boolean }).checkVisibility;
      if (style.display !== 'contents' && typeof check === 'function' && !check.call(el)) return;
      const top = el.scrollTop > 0 ? Math.max(clipTop, el.getBoundingClientRect().top + el.clientTop) : clipTop;
      // Words in separate blocks, or either side of a line break, stay apart.
      const apart = tagOf(el) === 'br' || (style.display !== 'contents' && !style.display.startsWith('inline'));
      if (apart) for (const each of [all, parts.above, parts.inView, parts.below]) each.push(' ');
      el.childNodes.forEach((child) => walk(child, top));
      if (apart) for (const each of [all, parts.above, parts.inView, parts.below]) each.push(' ');
    };
    if (d.body) walk(d.body, 0);
    return { all: all.join(''), shown: `${parts.inView.join('')} ${parts.below.join('')}`, above: parts.above.join('') };
  };

  /*
   * The page's text, at most `maxText` characters. A page that isn't
   * scrolled, or whose text fits, reads as innerText always has. Scrolled
   * past what fits, it starts at the top of the view after a leading '…',
   * and the start of the text above the view follows when the budget allows.
   * A secret editor's text is never in it, nor, in a frame, any editor's.
   */
  const pageText = (d: Document, maxText: number): string => {
    if (maxText <= 0) return '';
    const full = fullText(d);
    const scrolled = scrolledAway(d);
    const secret = holdsHiddenText(d);
    if (!secret && (full.length <= maxText || !scrolled)) return cut(full, maxText);
    const { all, shown: inView, above } = textByView(d, maxText, scrolled);
    const everything = clean(all, Infinity);
    if (!scrolled || everything.length <= maxText) return cut(everything, maxText);
    let text = cut(clean(`… ${inView}`, Infinity), maxText);
    const before = clean(above, Infinity);
    if (before && text.length < maxText - 50) text = cut(`${text} … (above the view) ${before}`, maxText);
    return text;
  };

  /* An element's id, minted the first time a read lists it. */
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

  /* Elements that may hold another document: a click on one lands in it. */
  const FRAME_TAGS = new Set(['iframe', 'frame', 'object', 'embed']);
  const HTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';
  /* Whether a frame owner holds one of its document's child frames, as
     DomFrame's `framed` says. An SVG element named iframe holds none. */
  const holdsFrame = (owner: Element): boolean => owner.namespaceURI === HTML_NAMESPACE
    && (tagOf(owner) === 'iframe' || tagOf(owner) === 'frame' || (tagOf(owner) === 'object' && !!(owner as HTMLObjectElement).contentWindow));

  interface Candidate { el: Element; role: string; box: Box; visible: boolean }

  /* The shown elements with a role under `root` (open shadow roots
     included), each with its box and whether it is in `view`, and the frame
     owners, which are never elements. */
  const collect = (root: Node | null, view: { width: number; height: number }): { candidates: Candidate[]; owners: Element[] } => {
    const candidates: Candidate[] = [];
    const owners: Element[] = [];
    for (const el of root ? elementsIn(root) : []) {
      if (FRAME_TAGS.has(tagOf(el))) {
        owners.push(el);
        continue;
      }
      const role = roleOf(el);
      if (!role) continue;
      const box = boxOf(el);
      if (!shown(el, box)) continue;
      candidates.push({ el, role, box, visible: inView(box, view) });
    }
    return { candidates, owners };
  };

  /* Every candidate in page order when they all fit; past `max`, the ones
     in view first, then the rest, each group in page order. */
  const listed = (candidates: Candidate[], max: number): Candidate[] => (candidates.length <= max
    ? candidates
    : [...candidates.filter((c) => c.visible), ...candidates.filter((c) => !c.visible)].slice(0, max));

  /* A field that says a frame holds something only the person handles: a
     secret field (password, one-time code, card, or one named for a card:
     isSecret), or a sign-in field. */
  const SIGN_IN_AUTOCOMPLETE = /(^|\s)(username|webauthn)(\s|$)/;
  const privateField = (el: Element): boolean => isField(el) && (
    isSecret(el) || SIGN_IN_AUTOCOMPLETE.test((el.getAttribute('autocomplete') || '').toLowerCase()));
  const holdsPrivateField = (root: Node): boolean => elementsIn(root).some(privateField);

  /* page.json's frame `secret` for document `d`: true when it is on a
     payment host (onPaymentHost), or it or a frame inside it at any depth
     holds a private field or is on one (secretInside); null when it finds
     neither but meets a frame it can't look into, which the debugger looks
     into in that frame's own world (browser-frames.ts); false otherwise. */
  const secretIn = (d: Document, payment: PaymentFrameRule): boolean | null => {
    if (onPaymentHost(String(d.location?.href || ''), payment)) return true;
    let unseen = false;
    for (const el of elementsIn(d)) {
      if (!FRAME_TAGS.has(tagOf(el))) {
        if (privateField(el)) return true;
        continue;
      }
      const found = secretInside(el, payment);
      if (found) return true;
      if (found === null) unseen = true;
    }
    return unseen ? null : false;
  };
  /* secretIn for the frame that frame owner `owner` holds: true when the address
     it names is on a payment host; false for one awaiting its load
     (awaitingLoad), which holds no field yet, as page.json judges a frame
     still loading its page by that address alone; null when this world
     can't reach its document (another origin's), unless it holds no frame
     (an SVG iframe, an object showing no page); otherwise its document's.
     An embed never says whether it holds one. */
  const secretInside = (owner: Element, payment: PaymentFrameRule): boolean | null => {
    if (onPaymentHost(sourceOf(owner), payment)) return true;
    const inner = frameDocOf(owner);
    if (inner && awaitingLoad(owner, inner)) return false;
    if (inner) return secretIn(inner, payment);
    return holdsFrame(owner) || tagOf(owner) === 'embed' ? null : false;
  };

  /* Whether a read lists frame owner `owner` as a rendered frame: a click
     can land on it (takesClicks), and nothing around it hides what it draws
     (checkVisibility, which a closed details element's content-visibility
     fails though its content keeps its box). */
  const rendered = (owner: Element): boolean => takesClicks(owner, boxOf(owner))
    && (owner as Element & { checkVisibility?: () => boolean }).checkVisibility?.() !== false;
  /* Whether `el` sits inside a form element, a shadow root's host counted
     as the parent of what the root holds (parentAcross). */
  const inForm = (el: Element): boolean => {
    for (let at = parentAcross(el); at; at = parentAcross(at)) {
      if (at.nodeType === 1 && (at as Element).namespaceURI === HTML_NAMESPACE && tagOf(at as Element) === 'form') return true;
    }
    return false;
  };

  /* The frame owners under `root` in page order, as `collect` lists them. */
  const ownersIn = (root: Node | null): Element[] => (root ? elementsIn(root).filter((el) => FRAME_TAGS.has(tagOf(el))) : []);
  /* An address without its fragment, which a same-document change (a new
     hash, history.replaceState) moves without committing a page. */
  const withoutFragment = (address: string): string => {
    const hash = address.indexOf('#');
    return hash === -1 ? address : address.slice(0, hash);
  };
  /* The frame owner at `path` (RawFrame's `path`: its place among the frame
     owners of the page's document, then among those of the frame read it
     sits in), when its address (addressOf) is still `url` but for its
     fragment, or null. */
  const ownerAt = (path: number[], url: string): Element | null => {
    let owner: Element | null = null;
    for (const at of path) {
      const d: Document | null = owner ? frameDocOf(owner) : doc;
      owner = ownersIn(d && (d.body || d.documentElement))[at] ?? null;
      if (!owner) return null;
    }
    return owner && withoutFragment(addressOf(owner)) === withoutFragment(url) ? owner : null;
  };

  /* An element's parent as it is drawn: the slot it is assigned to, its
     parent, or a shadow root's host. */
  const drawnParent = (el: Element): Element | null =>
    el.assignedSlot ?? el.parentElement ?? ((el.getRootNode() as ShadowRoot).host ?? null);
  /* The opacity a filter's opacity() functions draw with ("opacity(5%)"). */
  const filterOpacity = (filter: string): number => Array.from(filter.matchAll(/opacity\(\s*([\d.]+)(%?)\s*\)/g))
    .reduce((drawn, [, value, percent]) => drawn * Math.min(1, Number(value) / (percent ? 100 : 1)), 1);
  /* The functions a computed filter applies, in order, each by name ("blur",
     "url") with its argument's text, not the functions inside it (a drop
     shadow's color). */
  const filterFunctions = (filter: string): Array<{ name: string; arg: string }> => {
    const found: Array<{ name: string; arg: string }> = [];
    let depth = 0;
    let start = 0;
    for (const match of filter.matchAll(/([a-z-]*)\(|\)/g)) {
      if (match[0] === ')') {
        depth -= 1;
        if (depth === 0 && found.length) found[found.length - 1].arg = filter.slice(start, match.index).trim();
      } else if (depth++ === 0) {
        found.push({ name: match[1], arg: '' });
        start = (match.index ?? 0) + match[0].length;
      }
    }
    return found;
  };
  /* The properties that draw an element through a mask: an image, or a
     border image (one Chromium doesn't know reads as ''), as the web pod's
     MASKS. */
  const MASKS = ['mask-image', '-webkit-mask-image', '-webkit-mask-box-image-source', 'mask-border-source'];
  /* Filter functions that leave what an element draws readable however
     strong: they tint or shade it. opacity() counts toward the rules'
     faintOpacity. */
  const TINTS = new Set(['opacity', 'grayscale', 'sepia', 'saturate', 'hue-rotate', 'drop-shadow']);
  /* How brightness(), contrast() and invert() of an amount map a color
     channel's value, 0 to 1 (Chromium clamps what each draws to that range). */
  const CHANNEL_FILTERS: Record<string, (amount: number) => (value: number) => number> = {
    brightness: (amount) => (value) => amount * value,
    contrast: (amount) => (value) => amount * (value - 0.5) + 0.5,
    invert: (amount) => (value) => Math.min(amount, 1) + (1 - 2 * Math.min(amount, 1)) * value,
  };
  /* A filter's amount: a number or a percentage, 1 when left out. */
  const amountOf = (arg: string): number => {
    const match = /^([\d.]+(?:e-?\d+)?)(%?)$/.exec(arg || '1');
    return match ? Number(match[1]) / (match[2] ? 100 : 1) : NaN;
  };
  /* Whether `el`, though in view, draws so the person can't read it, as the
     web pod's isFaint and isObscured weigh it, by the bounds `rules` carry:
     it or an ancestor draws too faint (at faintOpacity or under, its own
     opacity and its filter's opacity() functions, times each ancestor's),
     through a mask image or a mask border (MASKS), blended with what lies
     behind it, or through filters that, all together, in the order they
     draw, darken, brighten, invert or flatten it until less than
     readableSpread of a channel's range, black to white, is left (sample
     values run through each brightness(), contrast() and invert(), clamped),
     or blur it by more than readableBlurPx CSS pixels, every blur on the way
     together. A tint or a shadow (TINTS) leaves it readable, so a dark mode,
     a slight dimming or a slight blur does; any other filter (an SVG one, by
     url()) counts as hiding it. */
  const drawnUnreadable = (el: Element, rules: FrameReadRules): boolean => {
    let opacity = 1;
    let channel = [0, 0.25, 0.5, 0.75, 1];
    let blur = 0;
    for (let at: Element | null = el; at; at = drawnParent(at)) {
      const style = styleOf(at);
      const filter = style.filter || '';
      if (MASKS.some((name) => !['', 'none'].includes(style.getPropertyValue(name)))) return true;
      if (style.mixBlendMode && style.mixBlendMode !== 'normal') return true;
      for (const { name, arg } of filterFunctions(filter)) {
        if (TINTS.has(name)) continue;
        if (name === 'blur') {
          const radius = /^([\d.]+)px$/.exec(arg || '0px');
          if (!radius) return true;
          blur = Math.hypot(blur, Number(radius[1]));
          continue;
        }
        const amount = amountOf(arg);
        if (!CHANNEL_FILTERS[name] || !(amount >= 0)) return true;
        const map = CHANNEL_FILTERS[name](amount);
        channel = channel.map((value) => Math.min(1, Math.max(0, map(value))));
      }
      opacity *= Number(style.opacity || '1') * filterOpacity(filter);
    }
    return opacity <= rules.faintOpacity || blur > rules.readableBlurPx
      || Math.max(...channel) - Math.min(...channel) < rules.readableSpread;
  };
  /* The share of its laid-out size `el` is drawn at, the smaller of its
     width's and its height's, its transforms applied: 1 when it has no
     laid-out size to compare. */
  const drawnScale = (el: Element): number => {
    const { offsetWidth, offsetHeight } = el as HTMLElement;
    if (!(offsetWidth > 0) || !(offsetHeight > 0)) return 1;
    const box = boxOf(el);
    return Math.min(box.width / offsetWidth, box.height / offsetHeight);
  };
  /* Whether a hit test finds `owner` at most of its sample points over the
     part of its frame's content box `box` in view: one random point in each
     cell of a `grid` by `grid` grid (the rules' sampleGrid, as the web
     pod's SAMPLE_GRID), new at every read, so no fixed
     pattern of holes in a cover lets a hidden frame pass, while a banner
     across part of a frame leaves it seen. It stops once the answer is known.
     The world's hit test passes through an element marked pointer-events:
     none; ElectronTab.read's look at the frame's pixels finds a cover of one
     color there. */
  const hitsOwner = (owner: Element, box: Box, grid: number): boolean => {
    const [left, top] = [Math.max(box.x, 0), Math.max(box.y, 0)];
    const [width, height] = [Math.min(box.x + box.width, viewport.width) - left, Math.min(box.y + box.height, viewport.height) - top];
    const cells = grid * grid;
    const need = Math.floor(cells / 2) + 1;
    let hits = 0;
    for (let cell = 0; cell < cells; cell += 1) {
      const x = left + (((cell % grid) + Math.random()) * width) / grid;
      const y = top + ((Math.floor(cell / grid) + Math.random()) * height) / grid;
      if (hitAt(Math.floor(x), Math.floor(y)) === owner) hits += 1;
      if (hits >= need) return true;
      if (hits + cells - cell - 1 < need) return false;
    }
    return false;
  };

  /* Whether an element of style `style` holds a descendant laid out with
     `position` in its containing block chain, so that descendant scrolls
     with it: any element holds one in flow (static, relative or sticky);
     only a positioned one, or one that holds fixed ones, holds an absolute
     one; and only one a transform, a perspective, a filter, paint or layout
     containment, a container type or a will-change of those makes a
     containing block holds a fixed one. */
  const holdsLaidOut = (style: CSSStyleDeclaration, position: string): boolean => {
    if (position !== 'absolute' && position !== 'fixed') return true;
    if (position === 'absolute' && !['', 'static'].includes(style.position)) return true;
    const set = (value: string | null | undefined) => !!value && !['none', 'normal', 'auto'].includes(value);
    return ['transform', 'translate', 'rotate', 'scale', 'perspective', 'filter', 'backdrop-filter', 'container-type']
      .some((property) => set(style.getPropertyValue(property)))
      || /paint|layout|strict|content/.test(style.getPropertyValue('contain'))
      || /transform|perspective|filter/.test(style.getPropertyValue('will-change'));
  };
  /* Where frame owner `owner` sits in its own document's content, in CSS
     pixels (page.json's frame `at`): the top-left of `box`, its content box
     in its document's view, plus the scroll of each element in its
     containing block chain and the document's own scroll, which a chain that
     ends fixed to the view leaves out. So no scroll moves it, the page's or
     an inner column's, while a move in the content does. A sticky element
     counts as one in flow, so a frame stuck to the view by one moves with
     the scroll while it is stuck. */
  const contentAt = (owner: Element, box: Box): ViewPoint => {
    const ownDoc = owner.ownerDocument;
    let { x, y } = box;
    let position = styleOf(owner).position;
    for (let at = drawnParent(owner); at; at = drawnParent(at)) {
      const style = styleOf(at);
      if (!holdsLaidOut(style, position)) continue;
      // The document's own scroll is its view's, added below.
      if (at !== ownDoc.scrollingElement) {
        x += at.scrollLeft;
        y += at.scrollTop;
      }
      position = style.position;
    }
    if (position !== 'fixed') {
      const view = ownDoc.defaultView ?? win;
      x += view.scrollX || 0;
      y += view.scrollY || 0;
    }
    return { x, y };
  };

  /* The frames among `owners` a click can land in (rendered), transparent
     ones included, on-screen first, each read when the rules let it: a
     same-origin frame the person sees (at least `minPx` each way, its part
     in view too, drawn at no less than `frameMinScale` of its size, not
     drawn unreadable, and found by a hit test at most of its sample points,
     so a page can't carry a frame it hides off screen, under a box, behind
     its own CSS, or behind a cover with holes), on no payment, sign-in or
     consent address (its src's or its document's), not awaiting its load
     (awaitingLoad), holding no private
     field, and reached before `phaseMs` has passed since the first frame's
     turn, so a page of many frames can't hold the read to its timeout.
     ElectronTab.read then looks at what the page draws over each frame
     read, and keeps the first `read` it finds seen (browser-view.ts), so
     every frame read here is one the look may choose. Rules whose `read` is
     0 (the hand-over watch's) read no frame.
     Each frame owner inside a frame read (its DOM and open shadow roots) is
     listed too, after them, unread, with its content box where the page
     draws it (throughOwner): a key may reach a control there, which anton
     can see only as a frame it wasn't shown. `nestedOwners` gives main all
     of those owners, a hidden one included, to count against the frame tree
     (pageAnswer). Every frame listed, read or not, is looked into for
     page.json's frame `secret` (secretInside), and named by its owner's
     path for the debugger's look where this one meets a frame it can't
     look into. `listedOwners` gives each listed frame's owner, in the
     order `frames` lists them, for what holds the focus (focusHolder). */
  const readFrames = (owners: Element[], rules: FrameReadRules): { frames: RawFrame[]; nestedOwners: DomFrame[]; listedOwners: Element[] } => {
    const nested: RawFrame[] = [];
    const nestedOwners: DomFrame[] = [];
    const nestedListed: Element[] = [];
    const placed = owners.flatMap((owner, index) => {
      if (!rendered(owner)) return [];
      const box = contentBox(owner);
      return [{ owner, box, at: contentAt(owner, box), offscreen: !inView(box), path: [index] }];
    });
    const deadline = win.performance.now() + rules.phaseMs;
    const inOrder = [...placed.filter((f) => !f.offscreen), ...placed.filter((f) => f.offscreen)];
    const frames = inOrder.map(({ owner, box, at, offscreen, path }): RawFrame => {
      const secret = secretInside(owner, rules.payment);
      const inner = frameDocOf(owner);
      const url = addressOf(owner);
      const src = sourceOf(owner);
      const refusedAddress = (address: string) =>
        onPaymentHost(address, rules.payment) || hostIn(address, rules.signInHosts) || consentPage(address);
      const shownWidth = Math.min(box.x + box.width, viewport.width) - Math.max(box.x, 0);
      const shownHeight = Math.min(box.y + box.height, viewport.height) - Math.max(box.y, 0);
      if (rules.read <= 0 || !inner || awaitingLoad(owner, inner) || offscreen || Math.min(box.width, box.height, shownWidth, shownHeight) < rules.minPx
        || drawnScale(owner) < rules.frameMinScale || refusedAddress(src) || refusedAddress(url) || win.performance.now() > deadline
        || drawnUnreadable(owner, rules) || !hitsOwner(owner, box, rules.sampleGrid) || holdsPrivateField(inner)) {
        return { url, read: false, box, at, offscreen, secret, path, ...loadingMark(owner) };
      }
      const view = { width: inner.defaultView?.innerWidth ?? 0, height: inner.defaultView?.innerHeight ?? 0 };
      const { candidates, owners: inside } = collect(inner.body || inner.documentElement, view);
      const into = throughOwner(owner);
      inside.forEach((frame, index) => {
        const own = contentBox(frame);
        const drawn = into(own);
        const clickable = rendered(frame);
        nestedOwners.push({ url: sourceOf(frame), visible: clickable && shown(frame, boxOf(frame)) && inView(drawn), framed: holdsFrame(frame) });
        if (clickable) {
          nestedListed.push(frame);
          nested.push({
            url: addressOf(frame), read: false, box: drawn, at: contentAt(frame, own), offscreen: !inView(drawn),
            secret: secretInside(frame, rules.payment), path: [...path, index], ...loadingMark(frame),
          });
        }
      });
      return {
        url,
        read: true,
        box,
        at,
        offscreen,
        secret,
        path,
        elements: listed(candidates, rules.elements).map(({ el, role, visible }) => describeInFrame(el, role, !visible)),
        text: pageText(inner, rules.text),
        truncated: candidates.length > rules.elements,
      };
    });
    return { frames: [...frames, ...nested], nestedOwners, listedOwners: [...inOrder.map(({ owner }) => owner), ...nestedListed] };
  };

  /*
   * Every shown element is listed in page order when they all fit. Past
   * `maxElements`, the ones in view first, then the rest, each group in
   * page order, and `truncated` says more exist. Only listed elements get an
   * id. Frames are never elements: each one is a frame owner, and the ones a
   * click can land in are listed as frames.
   */
  const snapshot = (maxText: number, maxElements: number, frameRules: FrameReadRules | null): RawSnapshot => {
    for (const [id, el] of world.ids) {
      if (!el.isConnected) {
        world.ids.delete(id);
        world.byElement.delete(el);
      }
    }
    const { candidates, owners } = collect(doc.body || doc.documentElement, viewport);
    const elements: PageElement[] = [];
    const boxes: ElementBox[] = [];
    for (const { el, role, box, visible } of listed(candidates, maxElements)) {
      const id = idOf(el);
      elements.push(describe(el, id, role, !visible));
      if (visible) {
        boxes.push({
          id,
          x: Math.round(box.x),
          y: Math.round(box.y),
          width: Math.round(box.width),
          height: Math.round(box.height),
        });
      }
    }
    const frameOwners = owners.map((owner): DomFrame => {
      const box = boxOf(owner);
      return { url: sourceOf(owner), visible: shown(owner, box) && inView(box), framed: holdsFrame(owner) };
    });
    const scroller = doc.scrollingElement || doc.documentElement;
    const read = frameRules ? readFrames(owners, frameRules) : { frames: [], nestedOwners: [], listedOwners: [] };
    const unlisted = frameRules
      ? owners.flatMap((owner, index): UnlistedFrame[] => (rendered(owner) || !inForm(owner)
        ? []
        : [{ url: addressOf(owner), path: [index], secret: secretInside(owner, frameRules.payment), ...loadingMark(owner) }]))
      : [];
    return {
      url: String(doc.location?.href || ''),
      title: clean(doc.title, 300),
      scroll: {
        y: Math.round(win.scrollY || 0),
        height: Math.round(scroller ? scroller.scrollHeight : 0),
        viewport: viewport.height,
      },
      elements,
      text: pageText(doc, maxText),
      truncated: candidates.length > maxElements,
      frameOwners,
      nestedOwners: read.nestedOwners,
      frames: read.frames,
      unlisted,
      boxes,
      viewport,
      focus: focusHolder(new Set(elements.map(({ id }) => id)), read.listedOwners, new Set(read.listedOwners.filter((_, at) => read.frames[at].read))),
    };
  };

  /* Whether `el`, or an element it is drawn in, is turned, skewed or
     mirrored by a transform, so no box inside it maps through its box: a
     computed transform other than a matrix that only scales and moves it, a
     rotate, a scale that flips it, or an offset path, which turns it along
     the path (offset-rotate) while the other three stay none. */
  const turned = (el: Element): boolean => {
    for (let at: Element | null = el; at; at = drawnParent(at)) {
      const style = styleOf(at);
      const transform = style.transform || 'none';
      if (transform !== 'none') {
        const matrix = /^matrix\(([^)]*)\)$/.exec(transform);
        const [a, b, c, d] = matrix ? matrix[1].split(',').map(Number) : [NaN, NaN, NaN, NaN];
        if (!(a > 0 && d > 0 && b === 0 && c === 0)) return true;
      }
      if (!['', 'none'].includes(style.getPropertyValue('rotate'))) return true;
      if (!['', 'none'].includes(style.getPropertyValue('offset-path'))) return true;
      if (style.getPropertyValue('scale').split(/\s+/).some((value) => Number.parseFloat(value) < 0)) return true;
    }
    return false;
  };
  /* A computed -webkit-box-reflect: the edge of the element's border box it
     mirrors across, and how far beyond that edge the copy starts, in CSS
     pixels or as a percentage of the box's size that way. A mask image may
     follow, which only fades the copy. */
  const REFLECT = /^(above|below|left|right)\s+(-?[\d.]+(?:e[+-]?\d+)?)(px|%)(\s|$)/;
  /* Past this many copies of one box, a screenshot blacks out the whole
     view rather than each copy (a reflection inside a reflection doubles
     them). */
  const MAX_MIRRORS = 32;
  /* The view of the document `el` is in, in its own viewport's pixels. */
  const wholeView = (el: Element): Box => {
    const view = el.ownerDocument.defaultView ?? win;
    return { x: 0, y: 0, width: view.innerWidth, height: view.innerHeight };
  };
  /* The copies -webkit-box-reflect draws of `box`, a box drawn inside `el`
     (both in its document's viewport): one for `el`'s own reflection and for
     each element it is drawn in that reflects, a copy of a copy included,
     each mirrored across the reflecting element's border box edge, its
     offset beyond it scaled as the element is drawn (its box over its
     laid-out size). A reflection whose offset this can't read, one a
     transform or an offset path turns (turned), which mirrors across a line
     no box maps through, or more than MAX_MIRRORS copies, give the whole
     view instead. */
  const mirrored = (el: Element, box: Box): Box[] => {
    let boxes = [box];
    for (let at: Element | null = el; at; at = drawnParent(at)) {
      const reflect = styleOf(at).getPropertyValue('-webkit-box-reflect');
      if (['', 'none'].includes(reflect)) continue;
      const parsed = REFLECT.exec(reflect);
      if (!parsed || turned(at)) return [wholeView(el)];
      const [, side, amount, unit] = parsed;
      const edge = boxOf(at);
      const across = side === 'left' || side === 'right';
      const drawn = across ? edge.width : edge.height;
      const laid = across ? (at as HTMLElement).offsetWidth : (at as HTMLElement).offsetHeight;
      const offset = unit === '%' ? (Number(amount) / 100) * drawn : Number(amount) * (laid > 0 ? drawn / laid : 1);
      /* The mirror line, twice over: a copy's near edge is that minus the
         original's far edge. */
      const line = {
        above: 2 * edge.y - offset,
        below: 2 * (edge.y + edge.height) + offset,
        left: 2 * edge.x - offset,
        right: 2 * (edge.x + edge.width) + offset,
      }[side as 'above' | 'below' | 'left' | 'right'];
      boxes = [...boxes, ...boxes.map((b) => (across
        ? { ...b, x: line - b.x - b.width }
        : { ...b, y: line - b.y - b.height }))];
      if (boxes.length - 1 > MAX_MIRRORS) return [wholeView(el)];
    }
    return boxes.slice(1);
  };
  /* How a box in same-origin frame `owner`'s own viewport lands in its
     document's viewport: scaled as the frame is drawn (its box over its
     laid-out size, so a transform that scales it scales the box),
     from the corner of its content box; for a frame a transform or an
     offset path turns, the frame's whole box. */
  const throughOwner = (owner: Element): ((box: Box) => Box) => {
    const box = boxOf(owner);
    if (turned(owner)) return () => box;
    const { offsetWidth, offsetHeight } = owner as HTMLElement;
    const sx = offsetWidth > 0 ? box.width / offsetWidth : 1;
    const sy = offsetHeight > 0 ? box.height / offsetHeight : 1;
    const style = styleOf(owner);
    const px = (value: string) => parseFloat(value) || 0;
    const x = box.x + (px(style.borderLeftWidth) + px(style.paddingLeft)) * sx;
    const y = box.y + (px(style.borderTopWidth) + px(style.paddingTop)) * sy;
    return (inner) => ({ x: x + inner.x * sx, y: y + inner.y * sy, width: inner.width * sx, height: inner.height * sy });
  };

  /* What a screenshot must not show. Same-origin frames are searched in
     turn, `maxDepth` deep, each box placed where the frame draws it
     (throughOwner); a frame from another site can't be, and one past that
     depth isn't, so it is blacked out whole, an embed included, which may
     show a page, while an object showing an image holds no frame and
     stays shown. A secret field's copies that -webkit-box-reflect draws
     (mirrored) are secrets too, and so is every frame's copy, whole: a read
     of a frame's fields, here or in the frame's own world
     (browser-frames.ts), places them in the frame alone. */
  const secretBoxes = (payment: PaymentFrameRule, maxDepth: number): FoundSecrets => {
    const found: FoundSecrets = { secrets: [], paymentFrames: [], otherSiteFrames: [], mirroredFrames: [], owners: 0, viewport };
    const visit = (root: Node, place: (box: Box) => Box, depth: number) => {
      const add = (into: Box[], el: Element) => {
        const box = boxOf(el);
        if (box.width > 0 && box.height > 0) into.push(place(box));
      };
      const addMirrored = (into: Box[], el: Element) => {
        const box = boxOf(el);
        if (box.width > 0 && box.height > 0) into.push(...mirrored(el, box).map(place));
      };
      for (const el of elementsIn(root)) {
        if (!FRAME_TAGS.has(tagOf(el))) {
          if (isField(el) && isSecret(el)) {
            add(found.secrets, el);
            addMirrored(found.secrets, el);
          }
          continue;
        }
        addMirrored(found.mirroredFrames, el);
        if (holdsFrame(el)) found.owners += 1;
        const inner = frameDocOf(el);
        const onHost = onPaymentHost(sourceOf(el), payment) || (!!inner && onPaymentHost(String(inner.location?.href || ''), payment));
        if (onHost) add(found.paymentFrames, el);
        if (!inner || depth >= maxDepth) {
          // An object showing an image holds no frame, as the web pod's walk reads it; an embed may.
          if (holdsFrame(el) || tagOf(el) === 'embed') add(found.otherSiteFrames, el);
        } else if (!onHost) {
          const into = throughOwner(el);
          visit(inner, (box) => place(into(box)), depth + 1);
        }
      }
    };
    visit(doc, (box) => box, 0);
    return found;
  };

  /* The focused element, from the document or the root the request starts
     at (`from`), followed into open shadow roots and same-origin frames. A
     frame from another site keeps the focus on its owner, and a closed
     shadow root on its host. */
  const deepActive = (): Element | null => {
    let active = (from ?? doc).activeElement;
    for (;;) {
      const inFrame = active && FRAME_TAGS.has(tagOf(active)) ? frameDocOf(active) : null;
      const inner = active?.shadowRoot?.activeElement ?? inFrame?.activeElement ?? null;
      if (!inner || inner === active || inner === inner.ownerDocument.body) return active;
      active = inner;
    }
  };

  /* A node's parent, or a shadow root's host. */
  const parentAcross = (node: Node): Node | null => node.parentNode ?? (node.nodeType === 11 ? (node as ShadowRoot).host ?? null : null);

  /* Whether `node` is `el` or inside it, across shadow roots. */
  const within = (el: Node, node: Node | null): boolean => {
    for (let at = node; at; at = parentAcross(at)) if (at === el) return true;
    return false;
  };

  /* The element a click at (x, y) lands on, followed into open shadow roots. */
  const hitAt = (x: number, y: number): Element | null => {
    let hit = doc.elementFromPoint(x, y);
    while (hit?.shadowRoot) {
      const inner = hit.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    return hit;
  };

  /* Whether a click that lands on `hit` lands on `el`: it is `el`, inside
     it, or on one of its labels. */
  const landsOn = (el: Element, hit: Element): boolean =>
    within(el, hit) || Array.from((el as HTMLInputElement).labels ?? []).some((label) => within(label, hit));

  /* Whether (x, y) lies on text `el` holds itself, which a click there lands
     on. */
  const ownTextAt = (el: Element, x: number, y: number): boolean => {
    const range = el.ownerDocument.createRange();
    return Array.from(el.childNodes).some((child) => {
      if (child.nodeType !== 3) return false;
      range.selectNodeContents(child);
      return Array.from(range.getClientRects()).some((rect) => x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom);
    });
  };

  /* The elements besides custom ones a page may attach a shadow root to. */
  const SHADOW_HOSTS = new Set(['article', 'aside', 'blockquote', 'body', 'div', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'main', 'nav', 'p', 'section', 'span']);
  /* Whether the page's DOM has fewer frame owners that hold a frame than the
     main frame's `childFrames`: one sits where this world can't place it, a
     closed shadow root among them. */
  const framesHidden = (childFrames: number): boolean =>
    elementsIn(doc).filter((el) => FRAME_TAGS.has(tagOf(el)) && holdsFrame(el)).length < childFrames;
  /* Whether a click on `hit` at (x, y) lands where this world can't see: in
     a frame owner's document, or in an element that shows no open shadow
     root and has no text of its own there, whose closed shadow root may hold
     a frame. That is any custom element, and any other element a page may
     attach a shadow root to while the page holds a frame its DOM can't place
     (`hidden`, asked only when needed). */
  const opaqueHit = (hit: Element, x: number, y: number, hidden: () => boolean): boolean => {
    if (FRAME_TAGS.has(tagOf(hit))) return true;
    const host = tagOf(hit).includes('-') || SHADOW_HOSTS.has(tagOf(hit));
    if (!host || hit.shadowRoot || ownTextAt(hit, x, y)) return false;
    return tagOf(hit).includes('-') || hidden();
  };
  /* `framesHidden`, worked out once per request. */
  const hiddenOnce = (childFrames: number): (() => boolean) => {
    let hidden: boolean | null = null;
    return () => (hidden ??= framesHidden(childFrames));
  };

  /* Whether the focus is on `el` or inside it, across shadow roots, or on the
     editing host `el` is part of. */
  const focusIn = (el: Element): boolean => {
    const active = deepActive();
    if (within(el, active)) return true;
    return contentEditable(el) && contentEditable(active) && !!active?.contains(el);
  };

  const focusOnSecret = (): boolean => {
    const active = deepActive();
    return !!active && active !== doc.body && isSecret(active);
  };

  /* The frame owner the focus rests on when this world can't read its
     frame, or null. */
  const focusedFrameOwner = (): Element | null => {
    const active = deepActive();
    return active && FRAME_TAGS.has(tagOf(active)) && !frameDocOf(active) ? active : null;
  };

  /* Whether `el` may keep a closed shadow root, where the focus may sit on
     a field this world can't see: it shows no open shadow root and a page
     may attach one to it (a custom element, or one of SHADOW_HOSTS, the
     body included). */
  const mayKeepClosedRoot = (el: Element): boolean => !el.shadowRoot && (tagOf(el).includes('-') || SHADOW_HOSTS.has(tagOf(el)));
  /* Whether the focus rests on such an element. */
  const focusSealed = (): boolean => {
    const active = deepActive();
    return !!active && mayKeepClosedRoot(active);
  };

  /* The element `d`'s focus rests on, followed into open shadow roots, or
     null; the body or the root element while nothing else has it. */
  const activeIn = (d: Document): Element | null => {
    let active = d.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    return active;
  };
  const restsNowhere = (d: Document, active: Element | null): boolean => !active || active === d.body || active === d.documentElement;
  /* page.json's focus_on `picks` for an unlisted node `el` the focus rests
     on: whether its arrow keys pick. True for a select or an option, a
     radio input, a node whose role is radio, option, listbox or combobox,
     and a node whose aria-activedescendant names, in its own document or
     shadow root, a radio or an option, as a radiogroup or a listbox that
     keeps the focus does; false for any other node. */
  const PICKING_ROLES = new Set(['radio', 'option', 'listbox', 'combobox']);
  const explicitRole = (el: Element): string => (el.getAttribute('role') || '').trim().split(/\s+/)[0].toLowerCase();
  const radioOrOption = (el: Element): boolean =>
    tagOf(el) === 'option' || (tagOf(el) === 'input' && inputType(el) === 'radio') || ['radio', 'option'].includes(explicitRole(el));
  const picks = (el: Element): boolean => {
    if (radioOrOption(el) || tagOf(el) === 'select' || PICKING_ROLES.has(explicitRole(el))) return true;
    const named = el.getAttribute('aria-activedescendant');
    const active = named ? (el.getRootNode() as Partial<NonElementParentNode>).getElementById?.(named) : null;
    return !!active && radioOrOption(active);
  };
  /* page.json's focus_on as this world sees it (WorldFocus), by the
     elements a read lists (`ids`) and the owners of the frames it lists,
     in that order (`owners`), those it read among them (`read`). Nothing
     has the focus, or the page's body or root element does: none. A listed
     element: element. A frame's owner: frame, at its place in `owners`, or
     null for one it doesn't list; inside a frame the read read, the focus
     on a node of that frame's own page is still that frame, and the focus
     inside a frame there is that frame, listed after the page's frames, or
     null when it isn't listed. Anything else of the page's own document,
     its open shadow roots included: unlisted, with whether its arrow keys
     pick (`picks`). */
  const focusHolder = (ids: ReadonlySet<number>, owners: readonly Element[], read: ReadonlySet<Element>): WorldFocus => {
    const active = activeIn(doc);
    if (!active || restsNowhere(doc, active)) return { on: { kind: 'none' }, sealed: !!active && mayKeepClosedRoot(active) };
    if (!FRAME_TAGS.has(tagOf(active))) {
      const id = world.byElement.get(active);
      return { on: id !== undefined && ids.has(id) ? { kind: 'element', element: id } : { kind: 'unlisted', picks: picks(active) }, sealed: mayKeepClosedRoot(active) };
    }
    const frame = owners.indexOf(active);
    if (frame === -1) return { on: { kind: 'frame', frame: null }, sealed: false };
    const inner = read.has(active) ? frameDocOf(active) : null;
    const innerActive = inner ? activeIn(inner) : null;
    if (!inner || !innerActive || restsNowhere(inner, innerActive) || !FRAME_TAGS.has(tagOf(innerActive))) {
      return { on: { kind: 'frame', frame }, sealed: !!innerActive && mayKeepClosedRoot(innerActive) };
    }
    const nested = owners.indexOf(innerActive);
    return { on: { kind: 'frame', frame: nested === -1 ? null : nested }, sealed: false };
  };

  /* The roles of a field a person types in, where a key types rather than
     clicks. */
  const TYPING_ROLES = new Set(['textbox', 'searchbox', 'spinbutton', 'combobox']);
  /* Whether a key typed into field `el` reaches a control a Space key may
     click: an element around it in its own document, across open shadow
     roots, with a role (roleOf: a button, a link, a role a key activates,
     an onclick or a tab stop), such as a "Delete account" button around a
     text field, or the field itself with such a role and none a person
     types in. A key event there bubbles to that control, whose keyup on
     Space clicks it. */
  const inControl = (el: Element | null): boolean => {
    for (let at: Node | null = el; at && at.nodeType !== 9; at = parentAcross(at)) {
      if (at.nodeType !== 1) continue;
      const role = roleOf(at as Element);
      if (role && !(at === el && TYPING_ROLES.has(role))) return true;
    }
    return false;
  };

  /* Where a type with focused true types: the focused element, followed as
     deepActive follows it and on into a same-origin frame whose body has
     the focus there (a whole-document editor), or null. */
  const typingAt = (): Element | null => {
    const active = deepActive();
    const inner = active && FRAME_TAGS.has(tagOf(active)) ? frameDocOf(active) : null;
    return inner?.body && inner.activeElement === inner.body ? inner.body : active;
  };
  /* The text entry a type with focused true types into, or null: the
     element at typingAt when it is a text, search, email, url, tel or
     number input or a textarea that isn't disabled or read only, or an
     editor, and is neither secret nor named for a card (cardNamed, which
     reaches an editor CSS alone makes too), as the web pod's isTextEntry
     reads it. */
  const focusedEntry = (): Element | null => {
    const at = typingAt();
    if (!at || isSecret(at) || cardNamed(at)) return null;
    if (tagOf(at) === 'input' || tagOf(at) === 'textarea') {
      const field = at as HTMLInputElement;
      const takesText = tagOf(at) === 'textarea' || TEXT_ENTRY_INPUTS.has(field.type);
      return takesText && !field.disabled && !field.readOnly ? at : null;
    }
    return editable(at) || contentEditable(at) || userModifiable(at) ? at : null;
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

  /* What a change watch can't see into when it is in view. */
  const OPAQUE = 'iframe, frame, canvas, video, audio, object, embed';
  const CHANGE_EVENTS = ['scroll', 'input', 'change', 'toggle'];
  const now = (): number => win.performance.now();

  const observeRoot = (watch: ChangeWatch, root: Node): void => {
    if (watch.observed.has(root)) return;
    watch.observed.add(root);
    watch.roots.push(root);
    watch.observer.observe(root, { subtree: true, childList: true, characterData: true, attributes: true });
  };
  /* Observes every open shadow root at `node` and below it. */
  const observeShadowRoots = (watch: ChangeWatch, node: Node): void => {
    const top = node.nodeType === 1 ? [node as Element] : [];
    const own = top[0]?.shadowRoot;
    for (const el of [...top, ...elementsIn(node), ...(own ? elementsIn(own) : [])]) {
      if (el.shadowRoot) observeRoot(watch, el.shadowRoot);
    }
  };
  const countRecords = (watch: ChangeWatch, records: MutationRecord[]): void => {
    for (const record of records) {
      watch.changes += 1;
      if (record.type !== 'attributes' || record.attributeName !== 'style') watch.lastContentAt = now();
      if (record.type === 'childList') {
        record.addedNodes.forEach((node) => {
          if (node.nodeType === 1) observeShadowRoots(watch, node);
        });
      }
    }
  };
  const stopChanges = (): void => {
    const watch = world.change;
    if (!watch) return;
    watch.observer.disconnect();
    for (const type of CHANGE_EVENTS) win.removeEventListener(type, watch.listener, true);
    world.change = null;
  };
  /* A custom element that shows no open shadow root may keep a closed one,
     whose changes no observer here sees. */
  const mayBeSealed = (el: Element | null): boolean => !!el && el.localName.includes('-') && !el.shadowRoot;
  const opaqueNow = (watch: ChangeWatch, at: ViewPoint | null): boolean => {
    const inViewNow = watch.roots.some((root) => Array.from((root as ParentNode).querySelectorAll(OPAQUE)).some((el) => {
      const box = boxOf(el);
      return shown(el, box) && inView(box);
    }));
    return inViewNow || mayBeSealed(at ? hitAt(at.x, at.y) : null) || mayBeSealed(deepActive());
  };
  const busyNow = (watch: ChangeWatch): boolean => watch.roots.some((root) =>
    Array.from((root as ParentNode).querySelectorAll('[aria-busy="true"]')).some((el) => shown(el, boxOf(el))));

  switch (request.kind) {
    case 'snapshot':
      return snapshot(request.maxText, request.maxElements, request.frames);
    case 'locate': {
      const el = world.ids.get(request.id);
      if (!el || !el.isConnected) return { found: false };
      if (request.reveal) el.scrollIntoView({ block: 'center', inline: 'center' });
      const box = boxOf(el);
      return {
        found: true,
        box,
        shown: shown(el, box),
        inViewport: box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width && box.y + box.height <= viewport.height,
        secret: isSecret(el),
        disabled: isDisabled(el),
        tag: tagOf(el),
        viewport,
      };
    }
    case 'viewport':
      return viewport;
    case 'handbackElement': {
      const el = world.ids.get(request.id);
      if (!el || !el.isConnected) return null;
      const tag = tagOf(el);
      let filled: boolean;
      // A box's value is its form value ("on"), not anything the person entered.
      if (tag === 'input' && ['checkbox', 'radio'].includes(inputType(el))) filled = (el as HTMLInputElement).checked;
      else if (tag === 'select') filled = (el as HTMLSelectElement).selectedIndex >= 0 && Boolean((el as HTMLSelectElement).value);
      else if (tag === 'input' || tag === 'textarea') filled = (el as HTMLInputElement).value.trim().length > 0;
      else filled = editable(el) && (el.textContent ?? '').trim().length > 0;
      return { checked: checkedOf(el), filled } satisfies HandbackElement;
    }
    case 'focusedSecret':
      return { secret: focusOnSecret(), otherSite: !!focusedFrameOwner(), sealed: focusSealed() } satisfies FocusedSecret;
    case 'focusedFrame':
      return focusedFrameOwner();
    case 'focusedElement':
      return deepActive();
    case 'focusedEntry':
      return focusedEntry();
    case 'focusedTyping': {
      const at = typingAt();
      return { cardNamed: !!at && cardNamed(at), inControl: inControl(at) } satisfies FocusedTyping;
    }
    case 'focusedOwner': {
      // deepActive's walk, up to the first frame element on it.
      let active = (from ?? doc).activeElement;
      while (active && !FRAME_TAGS.has(tagOf(active))) {
        const inner = active.shadowRoot?.activeElement ?? null;
        active = inner === active ? null : inner;
      }
      return active;
    }
    case 'focusedFrameOwner': {
      // deepActive's walk, keeping the last frame element whose document it enters.
      let owner: Element | null = null;
      let active = (from ?? doc).activeElement;
      while (active) {
        const inFrame = FRAME_TAGS.has(tagOf(active)) ? frameDocOf(active) : null;
        const inner = active.shadowRoot?.activeElement ?? inFrame?.activeElement ?? null;
        if (!inner || inner === active || inner === inner.ownerDocument.body) break;
        if (inFrame) owner = active;
        active = inner;
      }
      return owner;
    }
    case 'focusedNode': {
      /* The top document's body, or its root without one, has the focus
         while nothing else does. In a frame of another site, whose owner
         has the page's focus, its body is where the focus rests. */
      const active = deepActive() ?? (from ? (from as ShadowRoot).host : null);
      const nothing = win.top === win && (active === doc.body || active === doc.documentElement);
      return active && !nothing ? active : null;
    }
    case 'typingFocus': {
      const el = world.ids.get(request.id);
      return { secret: focusOnSecret(), inField: !!el && el.isConnected && focusIn(el), inControl: inControl(deepActive()) } satisfies TypingFocus;
    }
    case 'focusField': {
      const el = world.ids.get(request.id);
      if (!el || !el.isConnected) return { ok: false, reason: 'not_found' };
      if (isSecret(el)) return { ok: false, reason: 'secret' };
      if (!isTextField(el)) return { ok: false, reason: 'not_text' };
      (el as HTMLElement).focus();
      if (!focusIn(el)) return { ok: false, reason: 'unfocusable' };
      return { ok: true, selected: request.select && selectContents(el) };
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
    case 'hitTest': {
      const el = world.ids.get(request.id);
      if (!el || !el.isConnected) return { found: false };
      const hidden = hiddenOnce(request.childFrames);
      const landings = request.points.map(({ x, y }) => {
        const hit = hitAt(x, y);
        if (!hit || !landsOn(el, hit)) return 'elsewhere';
        return opaqueHit(hit, x, y, hidden) ? 'frame' : 'element';
      });
      return { found: true, reaches: landings.indexOf('element'), throughFrame: landings.indexOf('frame') } satisfies HitTestResult;
    }
    case 'secretAt': {
      const hit = hitAt(request.at.x, request.at.y);
      return !!hit && isSecret(hit);
    }
    case 'changeStart': {
      stopChanges();
      const watch: ChangeWatch = {
        token: request.token,
        changes: 0,
        lastContentAt: now(),
        observer: new MutationObserver((records) => countRecords(watch, records)),
        roots: [],
        observed: new WeakSet(),
        listener: () => { watch.changes += 1; },
      };
      for (const type of CHANGE_EVENTS) win.addEventListener(type, watch.listener, { capture: true, passive: true });
      world.change = watch;
      observeRoot(watch, doc);
      observeShadowRoots(watch, doc);
      return { ok: true };
    }
    case 'changeMark': {
      const watch = world.change;
      if (!watch || watch.token !== request.token) return null;
      countRecords(watch, watch.observer.takeRecords());
      return {
        changes: watch.changes,
        sinceLastMs: Math.max(0, now() - watch.lastContentAt),
        busy: busyNow(watch),
        opaque: opaqueNow(watch, request.at),
      } satisfies ChangeMark;
    }
    case 'changeStop':
      if (world.change?.token === request.token) stopChanges();
      return { ok: true };
    case 'secretBoxes':
      return secretBoxes(request.payment, request.depth);
    case 'document':
      return doc;
    case 'frameSecret':
      return secretIn(doc, request.payment);
    case 'holdsMaskedField': {
      const found = secretBoxes(request.payment, 0);
      return found.secrets.length > 0 || found.paymentFrames.length > 0 || elementsIn(doc).some(cardField);
    }
    case 'frameOwner':
      return ownerAt(request.path, request.url);
    case 'holdsPrivateField':
      return holdsPrivateField(doc);
    case 'atPoint': {
      // The deepest element there, inside open shadow roots too.
      const el = typeof doc.elementFromPoint === 'function' ? hitAt(request.x, request.y) : null;
      /* The nearest element a person would click: a label inside a button
         is the button. Frame owners are never elements here (roleOf names
         none), so the walk stops at one that holds a frame: a click there
         lands in its document, which frameGuard holds. */
      for (let at: Node | null = el; at; at = parentAcross(at)) {
        if (at.nodeType !== 1) continue;
        if (holdsFrame(at as Element)) return null;
        const role = roleOf(at as Element);
        if (!role) continue;
        if (!POINT_CONTROL_ROLES.has(role)) return null;
        return { id: idOf(at as Element), role, name: nameOf(at as Element, role) } satisfies PointControl;
      }
      return null;
    }
    case 'pressedAt': {
      // The walk atPoint makes, stopping at the first element with any role.
      const el = typeof doc.elementFromPoint === 'function' ? hitAt(request.x, request.y) : null;
      for (let at: Node | null = el; at; at = parentAcross(at)) {
        if (at.nodeType !== 1) continue;
        if (holdsFrame(at as Element)) return 'frame' satisfies PressedAt;
        const role = roleOf(at as Element);
        if (role) return { role, name: nameOf(at as Element, role) } satisfies PressedAt;
      }
      return null;
    }
    case 'frameOwnerAt': {
      const el = typeof doc.elementFromPoint === 'function' ? hitAt(request.x, request.y) : null;
      return el && holdsFrame(el) ? el : null;
    }
    case 'watch':
      world.observer ??= new MutationObserver(onMutations);
      watchRoot(doc);
      markSecrets(doc);
      return { ok: true };
  }
}

/** The longest frame address a page answer carries. */
const MAX_FRAME_ADDRESS = 1024;

/** A frame's address as a page answer gives it (page.json): origin and path
    for http and https, about:blank or about:srcdoc, otherwise the scheme
    alone, and '' for one that doesn't parse. An owner with no src (an empty
    address) shows about:blank. */
export function frameAddress(address: string): string {
  if (!address) return 'about:blank';
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return '';
  }
  if (url.protocol === 'http:' || url.protocol === 'https:') return `${url.origin}${url.pathname}`.slice(0, MAX_FRAME_ADDRESS);
  if (url.protocol === 'about:' && (url.pathname === 'blank' || url.pathname === 'srcdoc')) return `about:${url.pathname}`;
  return url.protocol;
}

/** Whether a frame address is a payment provider's: its host, any
    trailing dot dropped, is one of PAYMENT_FRAME_HOSTS or a name under one,
    unless PAYMENT_FRAME_EXEMPT matches its origin and path, as the page's
    world reads it (onPaymentHost). */
export function isPaymentAddress(address: string): boolean {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase().replace(/\.+$/, '');
  return !!host && PAYMENT_FRAME_HOSTS.some((domain) => host === domain || host.endsWith(`.${domain}`))
    && !PAYMENT_FRAME_EXEMPT.test(`${url.origin}${url.pathname}`);
}

/** An address without its fragment, which Chromium's frame tree leaves out
    of a frame's url while the page's own frame list keeps it, and which a
    same-document change (a new hash, history.replaceState) moves without
    committing a page. The page's world keeps its own copy, since its source
    is sent alone. */
export function withoutFragment(address: string): string {
  const hash = address.indexOf('#');
  return hash === -1 ? address : address.slice(0, hash);
}

/* The addresses of the main frame's child frames the page read can't place.
   Each owner that holds a frame (`framed`) holds one of them, so the two
   number the same unless the DOM hides one (in a closed shadow root, or
   behind an embed) or the tree and the DOM disagree. Then it gives the
   children no such owner's address matches, its fragment aside, or every
   child when each one matched, so that a count off in either direction
   holds every click by position on the page. */
function unplacedFrames(childFrameUrls: string[], owners: DomFrame[]): string[] {
  const framed = owners.filter((owner) => owner.framed);
  if (framed.length === childFrameUrls.length) return [];
  const sources = framed.map((owner) => withoutFragment(owner.url));
  const unmatched = childFrameUrls.filter((url) => {
    const at = sources.indexOf(withoutFragment(url));
    if (at === -1) return true;
    sources.splice(at, 1);
    return false;
  });
  return unmatched.length ? unmatched : childFrameUrls;
}

/* For each of the main frame's frames the answer lists unplaced
   (unplacedFrames), the place among the page's frames it doesn't list
   (`unlisted`) of one of the same address, its fragment aside, each taken
   once, or undefined when none is left. page.json counts a frame frames
   lists only there, never toward unlisted_secret_frame. */
function unlistedOfUnplaced(unplaced: string[], unlisted: UnlistedFrame[]): Array<number | undefined> {
  const taken = new Set<number>();
  return unplaced.map((url) => {
    const at = unlisted.findIndex((frame, index) => !taken.has(index) && withoutFragment(frame.url) === withoutFragment(url));
    if (at === -1) return undefined;
    taken.add(at);
    return at;
  });
}

/** A frame owner a page read names for the debugger's look (SecretLook):
    its place among the read's frames, or among the page's frames it
    doesn't list, its owner's path (RawFrame's `path`) and its address as
    the world listed it, which the main frame's world follows back to the
    owner (frameOwner), and whether the world read its frame as still
    loading its page (RawFrame's `loading`), whose first document the look
    checks for what the page wrote there. */
export interface LookedOwner {
  at: number;
  path: number[];
  url: string;
  loading?: true;
}

/** A frame the read lists, for the debugger's look: whether the world read
    it, and whether the world found it secret already (`worldSecret`), so
    the look asks only whether its own document holds a field. */
export interface LookedFrame extends LookedOwner {
  read: boolean;
  worldSecret: boolean;
}

/** What a page read leaves to the debugger's look for page.json's frame
    `secret` (FrameReads.frameSecrets in browser-frames.ts): each frame the
    page's world listed and didn't find secret (RawFrame's `secret` null,
    where it met a frame it can't look into, or false, since it can't see
    into a closed shadow root, where the frame may keep a card field or a
    payment frame), and each frame it read, since a frame that holds such a
    field itself in a closed shadow root is listed unread (LookedFrame);
    the page's frames it doesn't list and didn't find secret (`unlisted`,
    UnlistedFrame), but for one the answer lists unplaced all the same
    (unlistedOfUnplaced), which the look by its address covers; and the
    frames the answer lists unplaced
    (unplacedFrames), but for a payment provider's, which its address
    marks: the main frame's own by address (`unplaced`), and those inside
    the frames the read read (`nestedUnplaced`), with those frames'
    addresses (`readUrls`). */
export interface SecretLook {
  frames: LookedFrame[];
  unlisted: LookedOwner[];
  unplaced: string[];
  nestedUnplaced: string[];
  readUrls: string[];
}

/** What the debugger's look decided for page.json's frame `secret`: the
    read's frames by their place in its list, the unplaced frames by their
    addresses, and the page's frames it doesn't list by their place among
    those, each true when it found one secret and false when it looked into
    it and every frame inside it and found none; a frame it couldn't look
    into in time is missing. A frame the world read as still loading is
    null (`frames` and `unlisted`) when the look found the page wrote into
    its first document and couldn't look into that document: it is no page
    still loading, and its secret is left out. `fieldless`: the frames the
    world read that are secret whose own document the look found holds no
    secret, card-named or sign-in field, its closed shadow roots included,
    where the world couldn't see one. */
export interface LookedFrames {
  frames: ReadonlyMap<number, boolean | null>;
  unplaced: ReadonlyMap<string, boolean>;
  nestedUnplaced: ReadonlyMap<string, boolean>;
  unlisted: ReadonlyMap<number, boolean | null>;
  fieldless: ReadonlySet<number>;
}

export const NOTHING_LOOKED: LookedFrames = { frames: new Map(), unplaced: new Map(), nestedUnplaced: new Map(), unlisted: new Map(), fieldless: new Set() };

/** The look a page read leaves to the debugger (SecretLook) for the frames
    `pageAnswer` lists from the same arguments, or null when none is left. */
export function secretLook(raw: RawSnapshot, childFrameUrls: string[], nestedFrameUrls: string[]): SecretLook | null {
  const unplaced = unplacedFrames(childFrameUrls, raw.frameOwners);
  const listed = new Set(unlistedOfUnplaced(unplaced, raw.unlisted));
  const look: SecretLook = {
    frames: raw.frames.flatMap((frame, at): LookedFrame[] => (frame.secret !== true || frame.read
      ? [{ at, path: frame.path, url: frame.url, read: frame.read, worldSecret: frame.secret === true, ...(!frame.read && frame.loading ? { loading: true as const } : {}) }]
      : [])),
    unlisted: raw.unlisted.flatMap((frame, at): LookedOwner[] => (frame.secret !== true && !listed.has(at)
      ? [{ at, path: frame.path, url: frame.url, ...(frame.loading ? { loading: true as const } : {}) }]
      : [])),
    unplaced: unplaced.filter((url) => !isPaymentAddress(url)),
    nestedUnplaced: unplacedFrames(nestedFrameUrls, raw.nestedOwners).filter((url) => !isPaymentAddress(url)),
    readUrls: raw.frames.filter((frame) => frame.read).map((frame) => frame.url),
  };
  return look.frames.length || look.unlisted.length || look.unplaced.length || look.nestedUnplaced.length ? look : null;
}

/** The page answer anton reads: the read without main's own fields, with the
    checks the person can see, and the page's child frames (`childFrameUrls`,
    the main frame's direct children) in screenshot pixels, with the frames
    inside the frames the read read (`nestedFrameUrls`, by the frame tree)
    that the read couldn't place, as one in a closed shadow root there,
    listed unread with no box. A check frame's content never leaves main.
    Each frame's `secret` (page.json's) is true when the page's world found
    it secret, or `looked` does, or, for one the read couldn't place, it is
    on a payment provider's address or the world found the frame of its
    address it doesn't list secret; false when `looked` found it clean, or
    when `looked` decided nothing of a frame still loading its page
    (RawFrame's `loading`), which page.json judges by the address its owner
    names; and left out otherwise, since the world's own look can't see
    into a closed shadow root, so it never says a frame is clean, as for a
    frame the world read as still loading whose first document `looked`
    found the page wrote into (null there). A frame
    the world read that is secret stays read only when `looked` found its
    own document holds no field (`fieldless`), as one whose secret is a
    frame inside it; one whose own document `looked` found a field in,
    couldn't ask in time or didn't look into is listed unread, since the
    field may sit in a closed shadow root the world couldn't see.
    `unlisted_secret_frame` is true when one of the page's frames it doesn't
    list is secret so, false when each is clean, still loading so, or there
    is none, and left out otherwise. A frame the answer lists unplaced all
    the same, matched by its address (unlistedOfUnplaced), never counts
    toward it, as page.json says, since that listed frame's `secret` covers
    it. */
export function pageAnswer(raw: RawSnapshot, challenges: Challenge[], childFrameUrls: string[], nestedFrameUrls: string[], looked: LookedFrames = NOTHING_LOOKED): PageSnapshot {
  const scale = screenshotScale(raw.viewport.width);
  /* Outward to whole pixels, as renderScreenshot's masks: a click at any
     screenshot point that lands in the frame is inside its box. */
  const inShot = (box: Box): FrameBox => {
    const x = Math.floor(box.x / scale);
    const y = Math.floor(box.y / scale);
    return { x, y, width: Math.ceil((box.x + box.width) / scale) - x, height: Math.ceil((box.y + box.height) / scale) - y };
  };
  const marked = (secret: boolean | undefined) => (secret === undefined ? {} : { secret });
  /* What the world found, else what the look decided (null: nothing, for
     a first document the page wrote into that it couldn't look into), else,
     for a frame still loading, the world's false by its owner's address. */
  const decided = (frame: { secret: boolean | null; loading?: true }, lookedSecret: boolean | null | undefined): boolean | undefined => {
    if (frame.secret === true) return true;
    if (lookedSecret === undefined) return frame.loading ? false : undefined;
    return lookedSecret ?? undefined;
  };
  const frames = raw.frames.map((frame, at): PageFrame => {
    const secret = decided(frame, looked.frames.get(at));
    const where = {
      url: frameAddress(frame.url),
      box: inShot(frame.box),
      // Whole CSS pixels, so a fraction a layout or a zoom leaves never reads as a move.
      at: { x: Math.round(frame.at.x), y: Math.round(frame.at.y) },
      ...(frame.offscreen ? { offscreen: true as const } : {}),
      ...marked(secret),
    };
    if (!frame.read || challengeKind(frame.url) !== null || (secret === true && !looked.fieldless.has(at))) return { ...where, read: false };
    return { ...where, read: true, elements: frame.elements, text: frame.text, truncated: frame.truncated };
  });
  const unplaced = unplacedFrames(childFrameUrls, raw.frameOwners);
  const listedAt = unlistedOfUnplaced(unplaced, raw.unlisted);
  unplaced.forEach((url, index) => {
    const at = listedAt[index];
    const worldSecret = at !== undefined && raw.unlisted[at].secret === true;
    frames.push({ url: frameAddress(url), read: false, box: null, ...marked(isPaymentAddress(url) || worldSecret || looked.unplaced.get(url)) });
  });
  for (const url of unplacedFrames(nestedFrameUrls, raw.nestedOwners)) {
    frames.push({ url: frameAddress(url), read: false, box: null, ...marked(isPaymentAddress(url) || looked.nestedUnplaced.get(url)) });
  }
  const listed = new Set(listedAt);
  const unlisted = raw.unlisted.flatMap((frame, at) => (listed.has(at) ? [] : [decided(frame, looked.unlisted.get(at))]));
  const unlistedSecret = unlisted.includes(true) ? true : unlisted.every((secret) => secret === false) ? false : undefined;
  return {
    url: raw.url,
    title: raw.title,
    scroll: raw.scroll,
    elements: raw.elements,
    text: raw.text,
    truncated: raw.truncated,
    challenges,
    frames,
    ...(unlistedSecret === undefined ? {} : { unlisted_secret_frame: unlistedSecret }),
  };
}

/** page.json's `focus_on` from what the page's world saw (`world`), what
    the debugger found of the focus past it (`past`, null when it couldn't
    say in time) and the frames the page answer lists (`frames`). Where the
    focus can't go on into a closed shadow root, the world's view alone.
    Else, where the debugger found it: on the host itself (`outside`), the
    world's view; inside its closed root (`closed root`), a node the read
    doesn't list (unlisted, with picks true, since no world reads what that
    node is), or the frame the world found it in, whose own page that root
    is; in a frame there (`frame`), the frame it went into
    from that root (unplacedFrame). Left out when it may go on and the
    debugger couldn't say. */
export function focusOnOf(world: WorldFocus, past: FocusPast | null, frames: readonly PageFrame[]): FocusOn | undefined {
  if (!world.sealed || past?.place === 'outside') return world.on;
  if (past === null) return undefined;
  if (past.place === 'frame') return { kind: 'frame', frame: unplacedFrame(world, past.frames, frames) };
  return world.on.kind === 'frame' ? world.on : { kind: 'unlisted', picks: true };
}

/* The place in `frames` of the frame a focus the debugger followed from a
   closed shadow root went into, by the addresses of the frames it sits in,
   outermost first (`line`): the page's own frame when the root sits in the
   page's document, or, when the world found it in a frame the read read
   (the only frame a host it may follow on from sits in), the frame inside
   that one. The read can't place a frame a closed root keeps, so it lists
   it with no box, by its address alone: the one frame listed so at that
   address, or null when none or several are. */
function unplacedFrame(world: WorldFocus, line: readonly string[], frames: readonly PageFrame[]): number | null {
  const entered = line[world.on.kind === 'frame' ? 1 : 0];
  if (entered === undefined) return null;
  const address = frameAddress(entered);
  const at = frames.flatMap((frame, index) => (frame.box === null && frame.url === address ? [index] : []));
  return at.length === 1 ? at[0] : null;
}

/** What a screenshot blacks out of what the page's search found (secretBoxes):
    secret fields, payment frames and the copies a reflection draws of them
    and of every frame. The page's frames and its closed shadow roots, a
    payment frame the search can't place among them, are the debugger's to
    read (ElectronTab.screenshot in browser-view.ts). */
export function screenshotMasks(found: FoundSecrets): Box[] {
  return [...found.secrets, ...found.paymentFrames, ...found.mirroredFrames];
}

/* The isolated world's own global holds the state between reads. That global
   belongs to the isolated world, not to the page, so the page never sees it. */
const WORLD_STATE_KEY = '__coworkBrowserWorld';

const WORLD_STATE = `globalThis[${JSON.stringify(WORLD_STATE_KEY)}] ??= { cardField: ${JSON.stringify(CARD_FIELD_RULE)}, ids: new Map(), byElement: new WeakMap(), next: 1, secret: new WeakSet(), observer: null, watched: new WeakSet(), change: null }`;

/** The source text that runs `request` in the isolated world. */
export function pageWorldSource(request: PageWorldRequest): string {
  return `(${pageWorld.toString()})(document, ${WORLD_STATE}, ${JSON.stringify(request)})`;
}

/** The source text of a function that runs `request` in the isolated world
    with the nodes the debugger passes it (Runtime.callFunctionOn): first a
    closed shadow root to read the focus inside, or nothing (pageWorld's
    `from`), then the closed shadow roots its walks enter (pageWorld's
    `handed`). */
export function pageWorldFunction(request: PageWorldRequest): string {
  return `function (from, ...handed) { return (${pageWorld.toString()})(document, ${WORLD_STATE}, ${JSON.stringify(request)}, from, handed); }`;
}

/** The source text of a function that runs `request` in the isolated world
    of the frame that holds a frame's element, over the document that frame
    keeps, which it reaches through the element (contentDocument), with the
    closed shadow roots the debugger hands it (pageWorld's `handed`): the
    first document of a frame Chromium names '', where no world of its own
    opens (DebuggerSession's firstDocumentScan in browser-frames.ts), as the
    web pod's withFirstDocument reads it. That document is of the origin of
    the frame that holds it, so the world reaches it whenever that frame's
    script can, and it throws when it can't, as for a sandboxed frame's. */
export function firstDocumentFunction(request: PageWorldRequest): string {
  return `function (owner, ...handed) { const inner = owner.contentDocument; if (!inner) throw new Error("the frame's document can't be reached"); return (${pageWorld.toString()})(inner, ${WORLD_STATE}, ${JSON.stringify(request)}, undefined, handed); }`;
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
