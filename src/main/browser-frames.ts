/*
 * What the page's isolated world can't see, read through the view's debugger
 * while a step has it attached (withAgentInput in browser-input.ts), or a
 * screenshot does (ElectronTab.screenshot in browser-view.ts), or a page read
 * does for its `focus` (ElectronTab.read).
 *
 * `frameAt`: where a press at a point lands. The world's own hit test
 * (elementFromPoint) stops at the host of a closed shadow root, so a control
 * that slots its own text over a frame laid in its closed root reads as the
 * control. DOM.getNodeForLocation hit-tests inside closed roots and names the
 * frame of the node it finds, as the web pod's readPoint does. `frameUnder`
 * adds the frame's address, which binds a press the person approved into a
 * frame to that frame.
 *
 * `focusedSecret`: whether an editing key goes into a secret field the
 * world can't see: one inside a closed shadow root, where the world's focus
 * stops at the host, or inside a frame of another site, at any depth, where
 * each frame the focus passes on its way there counts by what it holds
 * beside that way (heldAround). DOM.describeNode reports a host's closed
 * shadow root, and DOM.resolveNode hands it to this browser's own isolated
 * world, which follows the focus inside it. Electron runs isolated-world
 * script only in a view's main frame's process, so a frame of another site
 * is read in its own process: Target.setAutoAttach (flat) gives each such
 * frame a session on the same debugger, and sendCommand takes its id.
 * `focusedField` follows the focus the same way for a type with focused
 * true, and names the text entry it rests on by its frame and
 * DOM.describeNode's backend node id; `focusRead` names any node it rests
 * on so, for a page read's `focus`, and the frame element where the focus
 * goes on into a frame it can't read, and says whether it went on past
 * what the page's world sees, into a closed shadow root or a frame, and
 * which frames it sits in then, for a page read's `focus_on`.
 *
 * `frameMasks`: the secret fields a screenshot blacks out inside the frames
 * below the main one, each read in its frame's own world, as the web pod's
 * frameMasks reads them: those the world can't search, and those it does,
 * since its search can't reach a frame in a closed shadow root. A frame
 * Chromium names '' (still loading its first page, or one whose page
 * answered 204 and keeps its first document) opens no world of its own, so
 * that first document is read in the world of the frame that holds its
 * element, through the element, as the web pod reads it
 * (DebuggerSession.scan). A frame that can't be read is blacked out whole.
 * Inside a frame the world can't
 * search, a frame that frame's own search doesn't enter or can't reach is
 * read too: one of its origin for its secret fields, and any other, when it
 * shows what a screenshot blacks out, holds a card field, sits on a payment
 * provider's host or can't be looked into, blacked out whole where the
 * debugger places its owner, so an ad's creative in its slot stays shown.
 * And the secret fields the page keeps in its own closed shadow roots.
 * `leftFirstDocuments`, once the screenshot's capture is taken: each frame
 * frameMasks read at its first document that has since left it, as when a
 * page of its own committed there before the capture, which may then show
 * what the read never saw (ElectronTab.screenshot takes it again).
 *
 * `frameSecrets`: page.json's frame `secret` for each frame a page read's
 * world didn't find secret, and for the page's frames it doesn't list that
 * sit in a form (`unlisted_secret_frame`): whether it, or a frame inside it
 * at any depth, is a payment provider's frame (or still loading one, by the
 * address its owner names) or holds a secret, card-named or sign-in field,
 * read in each frame's own world and in each frame the debugger knows
 * inside it, one in a closed shadow root included, a frame of yet another
 * site inside another site's attached through that frame's session, and the
 * first document of a frame Chromium names '' through its element; clean
 * only when each of those looks finished and found none. A frame the world
 * read as still loading whose look decided nothing is left out when the
 * page wrote into its first document, which the describe of its owner
 * element shows. And for each
 * frame the world read that is secret, whether its own document holds no
 * such field, its closed shadow roots included: only then it stays read.
 *
 * A world sees into no closed shadow root by itself. For every read of a
 * whole document (`DebuggerSession.scan`), DOM.describeNode names the
 * document's closed shadow roots and DOM.resolveNode hands each to the
 * world, whose walk then enters them as it enters open ones, so a card or
 * password field kept in one is blacked out and marks its frame secret.
 *
 * Every command goes out through `DebuggerSession.send`, which checks it
 * first: only the methods in ALLOWED_CDP_METHODS; input and the page reads on
 * the page's own session, a frame's session only auto-attaching its own
 * frames of other sites, opening and reading its world and the nodes that
 * world answers, and placing the elements that hold its frames and reading
 * the addresses they name;
 * Runtime.evaluate and Runtime.callFunctionOn only in an isolated world
 * this attach made with Page.createIsolatedWorld, and DOM.resolveNode only
 * into one, never in the
 * page's own world, so the page's scripts never meet them; never a world
 * with universal access, nor one in a
 * frame whose address isn't known or that is a payment provider's frame or
 * inside one (isPaymentAddress); and no auto-attach that pauses a frame.
 * Nothing here sends Runtime.enable, Network, Debugger, Console or Log
 * commands, which make Chromium report to the protocol in ways a page can
 * notice. Page.enable goes only to the session that holds a frame an
 * approved press lands in where this browser can't read what lies under
 * the point (a payment provider's frame, a frame at no address, or one
 * whose read fails or runs past FRAME_READ_MS), for that step's attach, so
 * Chromium reports that frame's moves within its document
 * (DebuggerSession.movesWithin); it opens no world and runs nothing there.
 * Chromium keeps the world Page.createIsolatedWorld opens under
 * WORLD_NAME in a frame's document from one attach to the next, as it keeps
 * the main frame's, so a field a read there once saw as secret stays secret
 * after the person shows it (e2e/in-app-browser.spec.ts checks it). No watch
 * runs there, so a field no read saw as secret before the person showed it
 * reads as an ordinary one, as it does in the main frame's world before its
 * watch starts.
 */

import { BridgeError } from '../shared/browser-contract';
import {
  type Box,
  firstDocumentFunction,
  type FocusedSecret,
  type FocusedTyping,
  type FocusPast,
  type FoundSecrets,
  isPaymentAddress,
  type LookedFrames,
  PAGE_READ_TIMEOUT_MS,
  pageWorldFunction,
  pageWorldSource,
  type PageWorldRequest,
  PAYMENT_FRAME_RULE,
  type PressedAt,
  SECRET_SEARCH_DEPTH,
  type SecretLook,
  type ViewPoint,
  withoutFragment,
} from './browser-page-script';

/** The only commands main ever sends through a view's debugger. */
export const ALLOWED_CDP_METHODS: ReadonlySet<string> = new Set([
  // A step's input (browser-input.ts).
  'Input.dispatchMouseEvent',
  'Input.dispatchKeyEvent',
  'Input.insertText',
  'Emulation.setFocusEmulationEnabled',
  // The reads the page's isolated world can't make (FrameReads).
  'Target.setAutoAttach',
  'Page.getFrameTree',
  'Page.getLayoutMetrics',
  'Page.createIsolatedWorld',
  'Runtime.evaluate',
  'Runtime.callFunctionOn',
  'Runtime.releaseObject',
  'DOM.getNodeForLocation',
  'DOM.describeNode',
  'DOM.resolveNode',
  'DOM.getFrameOwner',
  'DOM.getBoxModel',
  // The moves within its document of a frame a press can't read, a payment provider's among them (DebuggerSession.movesWithin).
  'Page.enable',
]);

/* What a frame's own session may send: its frame tree, an auto-attach to
   the frames of other sites in it (attachFrames), opening and reading the
   isolated world it reads in, the nodes that world answers, and where the
   elements that hold its own frames draw them (ownerBoxes) and the
   addresses they name (ownerAddress), which the debugger finds inside
   closed shadow roots too; and, for a frame a press can't read,
   Page.enable, so Chromium reports its moves within its document
   (movesWithin). */
const FRAME_SESSION_METHODS: ReadonlySet<string> = new Set([
  'Target.setAutoAttach',
  'Page.getFrameTree',
  'Page.createIsolatedWorld',
  'Runtime.evaluate',
  'Runtime.callFunctionOn',
  'Runtime.releaseObject',
  'DOM.describeNode',
  'DOM.resolveNode',
  'DOM.getFrameOwner',
  'DOM.getBoxModel',
  'Page.enable',
]);

/* How many closed shadow roots deep a read of the focus follows it. A focus
   deeper than that counts as one on a secret field. */
const CLOSED_ROOTS_DEEP = 8;

/** How long a read in a frame's own world may take. One that takes longer
    counts as unreadable. The web pod waits as long (FRAME_FOCUS_MS). */
export const FRAME_READ_MS = 2_000;

/** What each frame has left of its FRAME_READ_MS look limit across the
    captures of one screenshot, in ms by frame id (FrameReads.frameMasks):
    a capture and the one taken again after it share each frame's limit, so
    a frame whose look ran it out in the first is blacked out whole in the
    second at once, while a frame that answered keeps the rest of its
    limit. */
export type LookLimits = Map<string, number>;

/* The isolated worlds' name. Pages can't see it. */
const WORLD_NAME = 'page-reads';

/* What Chromium answers when a frame's owner draws nothing: DOM.getFrameOwner
   for a frame no longer in the page, and DOM.getBoxModel for an element it
   lays out no box for (display: none, or removed). Any other failure
   leaves an owner unplaced (ownerBoxes). */
const DRAWS_NOTHING: readonly string[] = ['Frame with the given id was not found', 'Could not compute box model'];

type CdpListener = (event: unknown, method: string, params: unknown, sessionId: string) => void;

/** The part of Electron's webContents.debugger this module uses. */
export interface CdpDebugger {
  attach(protocolVersion?: string): void;
  detach(): void;
  isAttached(): boolean;
  sendCommand(method: string, params?: Record<string, unknown>, sessionId?: string): Promise<unknown>;
  on(event: 'message', listener: CdpListener): unknown;
  removeListener(event: 'message', listener: CdpListener): unknown;
}

interface FrameTree {
  frame: { id: string; url: string; parentId?: string; securityOrigin?: string };
  childFrames?: FrameTree[];
}

/* A node as DOM.describeNode gives it, `pierce` set: its tag ('' for a
   node that is no element), its shadow roots, closed ones included, its
   children, and a frame owner's document when the same process holds it. */
interface DescribedNode {
  backendNodeId: number;
  localName?: string;
  shadowRootType?: string;
  children?: DescribedNode[];
  shadowRoots?: DescribedNode[];
  contentDocument?: DescribedNode;
}

/* The backend node ids of the closed shadow roots under `node`, at any
   depth, those in the documents of its process inside it included. */
function closedRootsIn(node: DescribedNode): number[] {
  const found: number[] = [];
  const left = [node];
  for (let at = left.pop(); at; at = left.pop()) {
    for (const root of at.shadowRoots ?? []) {
      if (root.shadowRootType === 'closed') found.push(root.backendNodeId);
      left.push(root);
    }
    /* One push each: a spread overflows the call stack once an element
       holds some 120,000 children, as a long table's body does. */
    for (const child of at.children ?? []) left.push(child);
    if (at.contentDocument) left.push(at.contentDocument);
  }
  return found;
}

/* The elements of a first document nothing was written into. */
const EMPTY_DOCUMENT: ReadonlySet<string> = new Set(['html', 'head', 'body']);

/* Whether the page wrote into document `doc`, a frame's first one: it
   holds an element past its empty html, head and body, or a shadow root,
   closed ones included, as the page world's awaitingLoad reads it. */
function writtenInto(doc: DescribedNode): boolean {
  const left = [...(doc.children ?? [])];
  for (let at = left.pop(); at; at = left.pop()) {
    if (at.shadowRoots?.length || (at.localName && !EMPTY_DOCUMENT.has(at.localName))) return true;
    for (const child of at.children ?? []) left.push(child);
  }
  return false;
}

interface TargetInfo {
  targetId: string;
  type: string;
  url: string;
  parentFrameId?: string;
}

/* A frame as the debugger last reported it: its address, the frame it sits
   in, its origin when its frame tree gave one, and the session of a frame of
   another site, which runs in its own process (none for a frame in the
   page's own process). */
interface KnownFrame {
  url: string;
  parentId: string | null;
  origin?: string;
  session?: string;
}

/** The frame an element that holds another document holds
    (DebuggerSession.ownerFrame): its id, or null for an element that holds
    none (a plugin's embed, an object showing an image). */
export interface OwnerFrame {
  frameId: string | null;
}

/* Where a frame's owner element draws: its content quad (x1, y1, ... x4,
   y4) and its border box. */
interface OwnerBoxes {
  content: number[];
  border: Box;
}

interface Evaluated {
  result?: { subtype?: string; objectId?: string; value?: unknown };
  exceptionDetails?: unknown;
}

/* The box around a quad's four corners (x1, y1, ... x4, y4). */
function quadBox(quad: number[]): Box {
  const xs = [quad[0], quad[2], quad[4], quad[6]];
  const ys = [quad[1], quad[3], quad[5], quad[7]];
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

/* How a box in a frame's own viewport (`view`: its innerWidth and
   innerHeight) lands in the page's viewport through its owner's content
   quad, which a CSS transform may scale or turn: scaled by the quad's size
   over the view's, from the quad's top left corner. Null when the quad is
   turned, skewed or mirrored, which no box maps through, or the view is
   empty. */
function throughQuad(quad: number[], view: { width: number; height: number }): ((box: Box) => Box) | null {
  const [x1, y1, x2, y2, x3, y3, x4, y4] = quad;
  const level = (a: number, b: number) => Math.abs(a - b) < 0.5;
  if (!level(y1, y2) || !level(x2, x3) || !level(y3, y4) || !level(x4, x1) || x2 <= x1 || y4 <= y1) return null;
  if (!(view.width > 0) || !(view.height > 0)) return null;
  const sx = (x2 - x1) / view.width;
  const sy = (y4 - y1) / view.height;
  return (box) => ({ x: x1 + box.x * sx, y: y1 + box.y * sy, width: box.width * sx, height: box.height * sy });
}

/* Where point `at` of the viewport that holds an owner's content quad lands
   in the frame's own viewport (`view`), as throughQuad maps a box the other
   way, or null when no box maps through the quad. */
function intoQuad(quad: number[], view: { width: number; height: number }, at: ViewPoint): ViewPoint | null {
  const place = throughQuad(quad, view);
  if (!place) return null;
  // A box of one pixel at the view's corner gives the quad's corner and scale.
  const { x, y, width, height } = place({ x: 0, y: 0, width: 1, height: 1 });
  return { x: (at.x - x) / width, y: (at.y - y) / height };
}

/* The part of `box` inside `within`, or null when none is. */
function clip(box: Box, within: Box): Box | null {
  const x = Math.max(box.x, within.x);
  const y = Math.max(box.y, within.y);
  const right = Math.min(box.x + box.width, within.x + within.width);
  const bottom = Math.min(box.y + box.height, within.y + within.height);
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null;
}

/** What withTimeout rejects with, unless its caller names another error. */
export class TimedOut extends Error {}

/** `work`, or a rejection with what `onTimeout` makes once `work` takes
    longer than `ms`. */
export function withTimeout<T>(work: Promise<T>, ms: number, onTimeout: () => Error = () => new TimedOut('the frame did not answer in time')): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(onTimeout()), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** One attach of the debugger: the frames it was told of, the worlds it
    made, and the checks every command passes. */
export class DebuggerSession {
  private main: Promise<string> | null = null;
  /* Each session's auto-attach, by session ('' for the page's own). */
  private readonly attached = new Map<string, Promise<unknown>>();
  private readonly frames = new Map<string, KnownFrame>();
  /* The worlds this attach made, by session ('' for the page's own). */
  private readonly worlds = new Map<string, Set<number>>();
  /* Each frame's world, opened once per attach. */
  private readonly frameWorlds = new Map<string, Promise<number>>();
  /* The closed shadow roots each frame's world holds, found once per attach. */
  private readonly roots = new Map<string, Promise<string[]>>();
  /* The backend node id of the first document each frame kept when a read
     of this attach described it there (firstDocumentScan,
     firstDocumentWritten), for leftFirstDocument. */
  private readonly firstDocuments = new Map<string, number>();
  /* The sessions sent Page.enable in this attach ('' for the page's own),
     each only for a frame it holds whose moves a press counts
     (movesWithin). */
  private readonly reporting = new Map<string, Promise<unknown>>();
  /* The frames whose moves a press counts in this attach (movesWithin). */
  private readonly counted = new Set<string>();
  /* How many moves within its document Chromium reported for each frame. */
  private readonly moves = new Map<string, number>();

  constructor(private readonly dbg: CdpDebugger) {}

  /** Chromium's events: the frames of other sites that auto-attach brings,
      the ones that go, and the moves within their documents of the frames
      in a session sent Page.enable. */
  readonly listener: CdpListener = (_event, method, params) => {
    if (method === 'Page.navigatedWithinDocument') {
      const { frameId } = params as { frameId: string };
      this.moves.set(frameId, (this.moves.get(frameId) ?? 0) + 1);
    } else if (method === 'Target.attachedToTarget') {
      const { sessionId, targetInfo } = params as { sessionId: string; targetInfo: TargetInfo };
      if (targetInfo.type === 'iframe') {
        this.frames.set(targetInfo.targetId, { url: targetInfo.url, parentId: targetInfo.parentFrameId ?? null, session: sessionId });
      }
    } else if (method === 'Target.detachedFromTarget') {
      const { sessionId } = params as { sessionId: string };
      for (const [id, frame] of this.frames) if (frame.session === sessionId) this.frames.delete(id);
      this.worlds.delete(sessionId);
    }
  };

  /** Sends `method` on the page's session, or on frame session `session`,
      once it passes the checks, and refuses it otherwise. */
  async send<T = unknown>(method: string, params: Record<string, unknown> = {}, session?: string): Promise<T> {
    const refused = this.refusal(method, params, session);
    if (refused) throw new Error(`refused to send ${method} to the page: ${refused}`);
    const answer = (await (session === undefined ? this.dbg.sendCommand(method, params) : this.dbg.sendCommand(method, params, session))) as T;
    if (method === 'Page.getFrameTree') this.learn((answer as { frameTree: FrameTree }).frameTree, session);
    if (method === 'Page.createIsolatedWorld') {
      const key = session ?? '';
      if (!this.worlds.has(key)) this.worlds.set(key, new Set());
      this.worlds.get(key)!.add((answer as { executionContextId: number }).executionContextId);
    }
    return answer;
  }

  /* Why `method` may not go out, or null when it may. */
  private refusal(method: string, params: Record<string, unknown>, session: string | undefined): string | null {
    if (!ALLOWED_CDP_METHODS.has(method)) return 'it is not one this browser sends';
    if (session !== undefined && !FRAME_SESSION_METHODS.has(method)) return "a frame's session only opens and reads its own world";
    if (session !== undefined && ![...this.frames.values()].some((frame) => frame.session === session)) return 'no frame of this attach has that session';
    const ownWorld = (id: unknown) => this.worlds.get(session ?? '')?.has(id as number) ?? false;
    switch (method) {
      case 'Runtime.evaluate':
        return ownWorld(params.contextId) ? null : 'it must name an isolated world this attach made';
      case 'Runtime.callFunctionOn':
        // Called on an object, it would run in whatever world holds the object.
        if (params.objectId !== undefined) return 'it must run in an isolated world this attach made, not on an object';
        return ownWorld(params.executionContextId) ? null : 'it must name an isolated world this attach made';
      case 'DOM.resolveNode':
        return ownWorld(params.executionContextId) ? null : 'it must resolve into an isolated world this attach made';
      case 'Page.createIsolatedWorld':
        if (params.grantUniveralAccess) return "a world with universal access reaches other sites' frames";
        return this.worldRefusal(String(params.frameId));
      case 'Target.setAutoAttach':
        return params.waitForDebuggerOnStart === false && params.flatten === true ? null : 'it must not pause a frame, and must give each one its own session';
      case 'Page.enable':
        // Only where a press can't read what lies under its point, so it counts the frame's moves (movesWithin).
        return [...this.frames].some(([id, frame]) => frame.session === session && (this.inPaymentFrame(id) || this.counted.has(id)))
          ? null
          : 'it goes only to a session that holds a frame whose moves a press counts';
      default:
        return null;
    }
  }

  /* Why no world may open in frame `frameId`: its address isn't known, or it
     or a frame it sits in is a payment provider's. The page's own main frame,
     which the page's isolated world reads anyway, always may. */
  private worldRefusal(frameId: string): string | null {
    const frame = this.frames.get(frameId);
    if (!frame?.url) return "the frame's address is not known";
    if (frame.parentId === null && frame.session === undefined) return null;
    return this.inPaymentFrame(frameId) ? "it is a payment provider's frame, or inside one" : null;
  }

  /** Whether no world opens in frame `frameId` (worldRefusal): its address
      isn't known, as while it keeps the first document of a page that
      answered 204, or it is a payment provider's frame or inside one. */
  opensNoWorld(frameId: string): boolean {
    return this.worldRefusal(frameId) !== null;
  }

  /** Whether frame `frameId`, or a frame it sits in, is a payment
      provider's, by the addresses this attach knows, so no world opens
      there. */
  inPaymentFrame(frameId: string): boolean {
    const seen = new Set<string>();
    for (let id: string | null = frameId; id && !seen.has(id); id = this.frames.get(id)?.parentId ?? null) {
      seen.add(id);
      const frame = this.frames.get(id);
      if (frame && isPaymentAddress(frame.url)) return true;
    }
    return false;
  }

  /* Records the frames a frame tree reports. A frame of another site keeps
     its session, and the frame it sits in when its own tree leaves that out. */
  private learn(tree: FrameTree, session: string | undefined): void {
    const known = this.frames.get(tree.frame.id);
    this.frames.set(tree.frame.id, {
      url: tree.frame.url,
      parentId: tree.frame.parentId ?? known?.parentId ?? null,
      origin: tree.frame.securityOrigin ?? known?.origin,
      session: known?.session ?? session,
    });
    for (const child of tree.childFrames ?? []) this.learn(child, session);
  }

  /** The page's main frame's id, asked once per attach. */
  mainFrame(): Promise<string> {
    this.main ??= this.send<{ frameTree: FrameTree }>('Page.getFrameTree').then(({ frameTree }) => frameTree.frame.id);
    return this.main;
  }

  /** Gives each frame of another site its own session, once per attach,
      without pausing any: those the page's own process holds, or, with
      `inFrame`, those the process of frame `inFrame` holds. Chromium
      attaches to a session only the frames of another process nearest it,
      so a frame of yet another site inside another site's frame is
      attached through that frame's session. */
  async attachFrames(inFrame?: string): Promise<void> {
    const session = inFrame === undefined ? undefined : this.frames.get(inFrame)?.session;
    const key = session ?? '';
    if (!this.attached.has(key)) {
      this.attached.set(key, this.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, session));
    }
    await this.attached.get(key);
  }

  /** Frame `frameId`'s address as this attach last learned it, or null for
      a frame it doesn't know. */
  knownAddress(frameId: string): string | null {
    return this.frames.get(frameId)?.url ?? null;
  }

  /** The addresses of frame `frameId` and of each frame it sits in below
      the page's main frame `main`, outermost first, as this attach knows
      them, or [] when it doesn't know one of them. */
  frameLine(frameId: string, main: string): string[] {
    const line: string[] = [];
    const seen = new Set<string>();
    for (let id: string | null = frameId; id !== main;) {
      const frame: KnownFrame | undefined = id === null || seen.has(id) ? undefined : this.frames.get(id);
      if (id === null || !frame) return [];
      seen.add(id);
      line.unshift(frame.url);
      id = frame.parentId;
    }
    return line;
  }

  /** The frames this attach knows between frame `outer` and frame `inner`
      inside it, outermost first: [] for a frame that sits directly in
      `outer`, and null when `inner`'s parents, as this attach knows them,
      don't lead to `outer`. */
  framesBetween(outer: string, inner: string): string[] | null {
    const between: string[] = [];
    for (let id = this.frames.get(inner)?.parentId ?? null; id !== outer; id = this.frames.get(id)?.parentId ?? null) {
      if (id === null || id === inner || between.includes(id)) return null;
      between.unshift(id);
    }
    return between;
  }

  /** The frames this attach knows of that sit directly in frame `parentId`,
      with their addresses. */
  childFrames(parentId: string): Array<{ id: string; url: string }> {
    return [...this.frames].filter(([, frame]) => frame.parentId === parentId).map(([id, frame]) => ({ id, url: frame.url }));
  }

  /* The service's isolated world in frame `frameId`, opened once per attach
     on the frame's own session (none for a frame in the page's process),
     with the frame's address read first. */
  private world(frameId: string): Promise<{ id: number; session?: string }> {
    const session = this.frames.get(frameId)?.session;
    if (!this.frameWorlds.has(frameId)) {
      this.frameWorlds.set(frameId, (async () => {
        await this.send('Page.getFrameTree', {}, session);
        const { executionContextId } = await this.send<{ executionContextId: number }>('Page.createIsolatedWorld', { frameId, worldName: WORLD_NAME }, session);
        return executionContextId;
      })());
    }
    return this.frameWorlds.get(frameId)!.then((id) => ({ id, session }));
  }

  /* Runs `request` in frame `frameId`'s world, from its document, or from
     `from`, a node this attach handed that world (closedRootOf), with the
     nodes `handed` (closedRoots) for pageWorld's `handed`: its answer by
     value, or, with `node`, the id of the element it answers (null for
     none), which the caller releases. Arguments of another world are
     refused by Chromium, so these run in this world alone. */
  private async evaluate(frameId: string, request: PageWorldRequest, node: boolean, from: string | null, handed: readonly string[] = []): Promise<Evaluated['result']> {
    const { id, session } = await this.world(frameId);
    const answer = from === null && !handed.length
      ? await this.send<Evaluated>('Runtime.evaluate', { expression: pageWorldSource(request), contextId: id, returnByValue: !node }, session)
      : await this.send<Evaluated>('Runtime.callFunctionOn', {
        functionDeclaration: pageWorldFunction(request),
        executionContextId: id,
        arguments: [from === null ? {} : { objectId: from }, ...handed.map((objectId) => ({ objectId }))],
        returnByValue: !node,
      }, session);
    if (answer.exceptionDetails || !answer.result) throw new Error('the frame did not answer');
    return answer.result;
  }

  /** `request`'s answer from frame `frameId`'s own world, read from its
      document or from `from` (a closed shadow root, closedRootOf). */
  async read<T>(frameId: string, request: PageWorldRequest, from: string | null = null): Promise<T> {
    return (await this.evaluate(frameId, request, false, from))?.value as T;
  }

  /** `request`'s answer from frame `frameId`'s own world, its walk of the
      document entering each closed shadow root there as it enters an open
      one (closedRoots), so a card or password field the page keeps in one
      counts. A frame Chromium names '' opens no world of its own, so its
      first document is read in the world of the frame that holds its
      element (firstDocumentScan). A first document sits in the process of
      the frame that holds it, so a frame that runs in a process of its own
      (ownView), which auto-attach may name '' while its navigation commits,
      is read in its own world, which reads its frame tree first. */
  async scan<T>(frameId: string, request: PageWorldRequest): Promise<T> {
    if (this.frames.get(frameId)?.url === '' && !this.ownView(frameId)) return this.firstDocumentScan<T>(frameId, request);
    return (await this.evaluate(frameId, request, false, null, await this.closedRoots(frameId)))?.value as T;
  }

  /* `request`'s answer from the first document frame `frameId` keeps while
     Chromium names it '' (still loading its first page, a lazy one not
     loaded yet, or one whose page answered 204), where no world of its own
     opens (worldRefusal): read in the world of the frame that holds its
     element, through that element (firstDocumentFunction), as the web
     pod's withFirstDocument reads it. That document is of the origin of the
     frame that holds it, and a page of another origin the frame commits in
     the meantime is out of that world's reach, so no world reads a payment
     provider's page this way. DOM.describeNode of the element, the whole
     tree with `pierce`, names the document's closed shadow roots, a closed
     one on its body included, and DOM.resolveNode hands the element and
     each root to that world, as closedRoots does: one in a document of
     another origin inside it resolves to no object there, as the world
     can't reach that document anyway, and is left out. It throws when that
     world can't reach the document (a sandboxed frame's) or the element's
     process doesn't hold it. */
  private async firstDocumentScan<T>(frameId: string, request: PageWorldRequest): Promise<T> {
    const parentId = this.frames.get(frameId)?.parentId;
    if (!parentId) throw new Error('the frame sits in no frame this attach knows');
    const { backendNodeId, session } = await this.ownerOf(frameId);
    const { id } = await this.world(parentId);
    const { node } = await this.send<{ node: DescribedNode }>('DOM.describeNode', { backendNodeId, depth: -1, pierce: true }, session);
    if (!node.contentDocument) throw new Error("the frame's document is in another process");
    this.firstDocuments.set(frameId, node.contentDocument.backendNodeId);
    const handed = (await Promise.all([backendNodeId, ...closedRootsIn(node.contentDocument)].map(async (nodeId) =>
      (await this.send<{ object: { objectId?: string } }>('DOM.resolveNode', { backendNodeId: nodeId, executionContextId: id }, session)).object.objectId ?? null)));
    const objects = handed.filter((objectId): objectId is string => objectId !== null);
    try {
      if (handed[0] === null) throw new Error("the frame's element did not resolve");
      const answer = await this.send<Evaluated>('Runtime.callFunctionOn', {
        functionDeclaration: firstDocumentFunction(request),
        executionContextId: id,
        arguments: objects.map((objectId) => ({ objectId })),
        returnByValue: true,
      }, session);
      if (answer.exceptionDetails || !answer.result) throw new Error('the frame did not answer');
      return answer.result.value as T;
    } finally {
      await Promise.all(objects.map((objectId) => this.release(parentId, objectId)));
    }
  }

  /** Whether frame `frameId`'s document, or one of its process inside it,
      keeps a closed shadow root (closedRoots). */
  async keepsClosedRoots(frameId: string): Promise<boolean> {
    return (await this.closedRoots(frameId)).length > 0;
  }

  /* The closed shadow roots in frame `frameId`'s document, at any depth,
     and in the documents of its process inside it, handed to the frame's
     world, once per attach: DOM.describeNode of the whole document, with
     `pierce`, names each shadow root, closed ones included, and
     DOM.resolveNode hands each to the world. One in a document of another
     origin resolves to no object there, as the world can't reach that
     document anyway, and is left out. The attach lets go of them as it
     ends. */
  private closedRoots(frameId: string): Promise<string[]> {
    if (!this.roots.has(frameId)) {
      this.roots.set(frameId, (async () => {
        const doc = await this.evaluate(frameId, { kind: 'document' }, true, null);
        if (doc?.subtype !== 'node' || !doc.objectId) throw new Error('the frame named no document');
        const { id, session } = await this.world(frameId);
        try {
          const { node } = await this.send<{ node: DescribedNode }>('DOM.describeNode', { objectId: doc.objectId, depth: -1, pierce: true }, session);
          const roots = await Promise.all(closedRootsIn(node).map(async (backendNodeId) =>
            (await this.send<{ object: { objectId?: string } }>('DOM.resolveNode', { backendNodeId, executionContextId: id }, session)).object.objectId ?? null));
          return roots.filter((root): root is string => root !== null);
        } finally {
          await this.release(frameId, doc.objectId);
        }
      })());
    }
    return this.roots.get(frameId)!;
  }

  /** Lets go of `objectId`, a node frame `frameId`'s world holds for this attach. */
  async release(frameId: string, objectId: string): Promise<void> {
    await this.send('Runtime.releaseObject', { objectId }, this.frames.get(frameId)?.session).catch(() => {});
  }

  /** The frames whose owners sit in the documents a search for secrets in
      frame `from`'s isolated world covers (secretBoxes in
      browser-page-script.ts, `depth` deep): each frame of `from`'s origin
      in its process that is no payment frame, which it enters, marked
      `searched`, since that search can't reach one in a closed shadow root;
      and each child of a frame it searches that it doesn't search itself.
      From the main frame, these are the frames a screenshot reads in their
      own worlds (frameMasks), and the ones it searches are those
      ElectronTab.searchedFrames counts. Call it once `from`'s frame tree
      (mainFrame, or its world's read) and attachFrames(`from`) have
      answered. */
  framesToRead(from: string, depth: number): Array<{ id: string; searched: boolean }> {
    const top = this.frames.get(from);
    const found: Array<{ id: string; searched: boolean }> = [];
    const visit = (parent: string, level: number) => {
      for (const [id, frame] of this.frames) {
        if (frame.parentId !== parent) continue;
        const searched = level < depth && frame.session === top?.session && !!top?.origin && frame.origin === top.origin && !isPaymentAddress(frame.url);
        found.push({ id, searched });
        if (searched) visit(id, level + 1);
      }
    };
    visit(from, 0);
    return found;
  }

  /** Whether frame `frameId` runs in a process of its own: a frame of
      another site, which auto-attach gave its own session, so the boxes
      that session gives (ownerBoxes) are in its own viewport, not the
      page's. */
  ownView(frameId: string): boolean {
    const frame = this.frames.get(frameId);
    return frame?.session !== undefined && frame.session !== this.frames.get(frame.parentId ?? '')?.session;
  }

  /** Frame `frameId`'s address now, from its frame tree: the page's, or a
      frame of another site's own, its session given by auto-attach. '' for
      an owner that names no frame (frameAt). */
  async frameAddress(frameId: string): Promise<string> {
    if (frameId.startsWith(OWNER_NODE)) return '';
    await this.attachFrames();
    await this.send('Page.getFrameTree', {}, this.frames.get(frameId)?.session);
    const url = this.frames.get(frameId)?.url;
    if (url === undefined) throw new Error('the frame is not known');
    return url;
  }

  /** How many times frame `frameId`, where a press can't read what lies
      under its point (FrameReads.pressedIn), moved within its document (a
      new fragment, history.pushState or history.replaceState, to the same
      address too) since this attach first asked, as Chromium reports each
      move (Page.navigatedWithinDocument) once the session that holds the
      frame was sent Page.enable. Its frame tree is read first
      (frameAddress), and Chromium sends a session's events in order with
      its answers, so every move the frame made before that read counts. */
  async movesWithin(frameId: string): Promise<number> {
    this.counted.add(frameId);
    const session = this.frames.get(frameId)?.session;
    const key = session ?? '';
    if (!this.reporting.has(key)) this.reporting.set(key, this.send('Page.enable', {}, session));
    await this.reporting.get(key);
    await this.frameAddress(frameId);
    return this.moves.get(frameId) ?? 0;
  }

  /** The content quad and border box of the element that holds frame
      `frameId`, as drawn, its transforms applied, read on the session of
      the process that holds that element, inside a closed shadow root too:
      in the page's viewport for an element in the page's process, and in
      the own viewport of the frame of another site it sits in otherwise
      (ownView). Null when it draws nothing: the frame is gone since the
      debugger listed it, or its element lays out no box (display: none, or
      removed). It throws when the debugger can't place it otherwise. */
  async ownerBoxes(frameId: string): Promise<OwnerBoxes | null> {
    try {
      const { backendNodeId, session } = await this.ownerOf(frameId);
      const { model } = await this.send<{ model: { content: number[]; border: number[] } }>('DOM.getBoxModel', { backendNodeId }, session);
      return { content: model.content, border: quadBox(model.border) };
    } catch (error) {
      if (error instanceof Error && DRAWS_NOTHING.some((answer) => error.message.startsWith(answer))) return null;
      throw error;
    }
  }

  /** The address the element that holds frame `frameId` names (an object's
      data, another owner's src), resolved against the address of the frame
      it sits in, read on the session of the process that holds that
      element, inside a closed shadow root too; '' when it names none. It
      says what a frame still at its first document (about:blank, or '')
      is loading. */
  async ownerAddress(frameId: string): Promise<string> {
    const { backendNodeId, session } = await this.ownerOf(frameId);
    const { node } = await this.send<{ node: { localName?: string; attributes?: string[] } }>('DOM.describeNode', { backendNodeId, depth: 0 }, session);
    const name = node.localName === 'object' ? 'data' : 'src';
    const base = this.frames.get(this.frames.get(frameId)?.parentId ?? '')?.url || undefined;
    // DOM.describeNode gives the attributes as name, value, name, value.
    const attributes = node.attributes ?? [];
    for (let at = 0; at + 1 < attributes.length; at += 2) {
      if (attributes[at] !== name || !attributes[at + 1]) continue;
      try {
        return new URL(attributes[at + 1], base).href;
      } catch {
        return '';
      }
    }
    return '';
  }

  /** Whether the page wrote into frame `frameId`'s document (writtenInto),
      read as DOM.describeNode of its owner element gives it, the whole tree
      with `pierce`, on the session of the process that holds that element:
      a frame still at its first document, as one whose page answered with
      no content (204) keeps, where Chromium names the frame '' and no world
      opens. It throws when that process doesn't hold the document. */
  async firstDocumentWritten(frameId: string): Promise<boolean> {
    const { backendNodeId, session } = await this.ownerOf(frameId);
    const { node } = await this.send<{ node: DescribedNode }>('DOM.describeNode', { backendNodeId, depth: -1, pierce: true }, session);
    if (!node.contentDocument) throw new Error("the frame's document is in another process");
    this.firstDocuments.set(frameId, node.contentDocument.backendNodeId);
    return writtenInto(node.contentDocument);
  }

  /** The frames whose first document a read of this attach described
      (firstDocumentScan, firstDocumentWritten). */
  readAtFirstDocument(): string[] {
    return [...this.firstDocuments.keys()];
  }

  /** Whether frame `frameId`, whose first document a read of this attach
      described, has since left it: its element holds another document now,
      as when a page of its own committed there in the page's process, or
      none this process holds, as when one committed in another process.
      DOM.describeNode of the element gives the document it holds, at depth
      0 the document alone. It throws when the debugger can't say: the frame
      is gone, or its element can't be described. */
  async leftFirstDocument(frameId: string): Promise<boolean> {
    const { backendNodeId, session } = await this.ownerOf(frameId);
    const { node } = await this.send<{ node: DescribedNode }>('DOM.describeNode', { backendNodeId, depth: 0 }, session);
    return node.contentDocument?.backendNodeId !== this.firstDocuments.get(frameId);
  }

  /** The frame frame `frameId` sits in, as this attach knows it, or null
      for the page's main frame and a frame it doesn't know. */
  parentOf(frameId: string): string | null {
    return this.frames.get(frameId)?.parentId ?? null;
  }

  /* The backend node id of the element that holds frame `frameId`, and the
     session of the process that holds that element (the frame it sits in's,
     none for the page's own process), where the debugger finds it inside a
     closed shadow root too. That session's target holds the frame, so its
     answer that no such frame was found means the frame is gone
     (DRAWS_NOTHING): the session of a frame outside it answers the same
     for a frame still there. */
  private async ownerOf(frameId: string): Promise<{ backendNodeId: number; session?: string }> {
    const session = this.frames.get(this.frames.get(frameId)?.parentId ?? '')?.session;
    const { backendNodeId } = await this.send<{ backendNodeId: number }>('DOM.getFrameOwner', { frameId }, session);
    return { backendNodeId, session };
  }

  /* How the debugger describes the element `request` answers in frame
     `frameId`'s world (from `from`), or null when it answers none. */
  private async described(frameId: string, request: PageWorldRequest, from: string | null): Promise<{ frameId?: string; backendNodeId?: number } | null> {
    const found = await this.evaluate(frameId, request, true, from);
    if (found?.subtype !== 'node' || !found.objectId) return null;
    try {
      const { node } = await this.send<{ node: { frameId?: string; backendNodeId?: number } }>(
        'DOM.describeNode',
        { objectId: found.objectId, depth: 0 },
        this.frames.get(frameId)?.session,
      );
      return node;
    } finally {
      await this.release(frameId, found.objectId);
    }
  }

  /** The frame that the element `request` answers in frame `frameId`'s
      world (from `from`) holds, or null when it answers none or holds no
      frame. */
  async frameOf(frameId: string, request: PageWorldRequest, from: string | null = null): Promise<string | null> {
    return (await this.described(frameId, request, from))?.frameId ?? null;
  }

  /** What the element `request` answers in frame `frameId`'s world (from
      `from`) holds (OwnerFrame), or null when it answers no element. */
  async ownerFrame(frameId: string, request: PageWorldRequest, from: string | null = null): Promise<OwnerFrame | null> {
    const node = await this.described(frameId, request, from);
    return node === null ? null : { frameId: node.frameId ?? null };
  }

  /** The backend node id of the element `request` answers in frame
      `frameId`'s world (from `from`), which stays the same while the
      element does, or null when it answers none. It throws when the
      debugger names no node. */
  async nodeOf(frameId: string, request: PageWorldRequest, from: string | null = null): Promise<number | null> {
    const node = await this.described(frameId, request, from);
    if (node === null) return null;
    if (node.backendNodeId === undefined) throw new Error('the debugger named no node');
    return node.backendNodeId;
  }

  /** The closed shadow root of the element `request` answers in frame
      `frameId`'s world (from `from`), handed to that world, or null when it
      answers none or the element keeps no closed root. DOM.describeNode
      reports a host's shadow roots, closed ones included, and
      DOM.resolveNode hands one to the world. The caller releases it. */
  async closedRootOf(frameId: string, request: PageWorldRequest, from: string | null = null): Promise<string | null> {
    const found = await this.evaluate(frameId, request, true, from);
    if (found?.subtype !== 'node' || !found.objectId) return null;
    const { id, session } = await this.world(frameId);
    try {
      const { node } = await this.send<{ node: { shadowRoots?: Array<{ shadowRootType?: string; backendNodeId: number }> } }>(
        'DOM.describeNode',
        { objectId: found.objectId, depth: 0, pierce: true },
        session,
      );
      const root = node.shadowRoots?.find((shadow) => shadow.shadowRootType === 'closed');
      if (!root) return null;
      const { object } = await this.send<{ object: { objectId?: string } }>('DOM.resolveNode', { backendNodeId: root.backendNodeId, executionContextId: id }, session);
      if (!object.objectId) throw new Error('the closed shadow root did not resolve');
      return object.objectId;
    } finally {
      await this.release(frameId, found.objectId);
    }
  }
}

/**
 * Attaches the debugger, runs `run` and detaches, whatever happens. A
 * debugger that is already attached means something else holds it, so the
 * call is refused rather than shared.
 */
export async function withDebugger<T>(dbg: CdpDebugger, run: (session: DebuggerSession) => Promise<T>): Promise<T> {
  if (dbg.isAttached()) throw new BridgeError('page_busy', 'the page is busy with another step');
  dbg.attach('1.3');
  const session = new DebuggerSession(dbg);
  dbg.on('message', session.listener);
  try {
    return await run(session);
  } finally {
    dbg.removeListener('message', session.listener);
    if (dbg.isAttached()) dbg.detach();
  }
}

/* The elements that hold another document, as the page world's FRAME_TAGS
   names them. */
const FRAME_OWNERS: ReadonlySet<string> = new Set(['iframe', 'frame', 'object', 'embed']);

/* The addresses Chromium gives a frame still loading its first page: its
   first document's, or none before that. What it loads is the address its
   owner names (ownerAddress). */
const FIRST_DOCUMENTS: ReadonlySet<string> = new Set(['', 'about:blank']);

/* How frameAt names an owner that names no frame of its own (a plugin's
   embed): by its node, which stays the same while the node does. */
const OWNER_NODE = 'owner:';

/* What a look into frames finds (FrameReads.frameLooks): whether a frame,
   or a frame inside it at any depth, holds what the look asks, and whether
   any of several does: true when one does, false when it looked into each
   and found none, and null when it couldn't look into one of them and
   found none in the rest. */
interface FrameLook {
  holds: (frameId: string) => Promise<boolean | null>;
  anyHolds: (frameIds: string[]) => Promise<boolean | null>;
}

/* A frame's read for a screenshot (FrameReads.frameMasks): what its own
   world found, and what it holds that its search doesn't enter or can't
   reach (InnerMasks); `unread` when the read failed or took longer than
   FRAME_READ_MS; `draws nothing` when its owner draws nothing, so it
   wasn't read; `blank` when its world can't reach the first document it
   keeps at '' and nothing was written there (FrameReads.blankFirstDocument). */
type FrameRead = { found: FoundSecrets; inner: InnerMasks } | 'unread' | 'draws nothing' | 'blank';

/* What a screenshot blacks out of the frames inside a frame the page's
   world can't search (FrameReads.innerFrameMasks): the masks the debugger
   places (`masks`), null when it can't place an owner there that draws;
   and whether the frames that frame's own search found and couldn't enter
   are blacked out whole where that search places them (`searchWhole`),
   since the debugger doesn't know them all. */
interface InnerMasks {
  masks: Box[] | null;
  searchWhole: boolean;
}

/** A frame a press lands in: its id and its address then. */
export interface FramePlace {
  id: string;
  url: string;
}

/** A frame a press lands in where this browser can't read what lies under
    the point (FrameReads.pressedIn): its id and how many times it moved
    within its document (DebuggerSession.movesWithin), 0 for an owner that
    names no frame. */
export interface SealedFrame {
  id: string;
  moves: number;
}

/** What a press at a point lands on inside the frame there
    (FrameReads.pressedIn): what the own world of the frame it lands in reads
    there (PressedAt), or, where it can't read what lies there, that frame
    and its moves within its document (`sealed`). */
export type PressedIn = PressedAt | { sealed: SealedFrame };

/** What has the focus for a type with focused true (FrameReads.focusedField):
    a text entry that isn't secret, with `field` naming it by its frame and
    its node and `inControl` saying a key there reaches a control a Space key
    may click (FocusedTyping); a secret field or one named for a card;
    anything else; or a focus this browser can't read. */
export type FocusedField =
  | { kind: 'entry'; field: string; inControl: boolean }
  | { kind: 'secret' | 'other' | 'unreadable' };

/** What a page read reads of the focus through the debugger
    (FrameReads.focusRead): page.json's `focus` token, null while nothing
    has the focus, and where the focus rests past what the page's world
    sees, with the frames it sits in there (FocusPast), for page.json's
    `focus_on` (focusOnOf in browser-page-script.ts). */
export interface FocusRead extends FocusPast {
  token: string | null;
}

interface LayoutMetrics {
  cssLayoutViewport: { pageX: number; pageY: number };
}

/** The reads a step makes through the debugger. */
export class FrameReads {
  /* The border box of the owner of each frame frameMasks listed that drew
     once its reads were done, by frame, for leftFirstDocuments. */
  private readonly drawn = new Map<string, Box>();

  constructor(private readonly session: DebuggerSession) {}

  /**
   * The frame a press at viewport point `at` lands in, inside closed shadow
   * roots too, or null for none: the frame an element that holds one holds
   * (an owner that names none stands for one by its node), or the frame of
   * the node's own document when that isn't the page's. DOM.getNodeForLocation
   * takes the document's coordinates, so the page's scroll is added. It
   * throws when the debugger can't say.
   */
  async frameAt(at: ViewPoint): Promise<string | null> {
    const main = await this.session.mainFrame();
    const { cssLayoutViewport: view } = await this.session.send<LayoutMetrics>('Page.getLayoutMetrics');
    const found = await this.session.send<{ backendNodeId: number; frameId?: string }>('DOM.getNodeForLocation', {
      x: Math.round(at.x + view.pageX),
      y: Math.round(at.y + view.pageY),
    });
    const { node } = await this.session.send<{ node: { localName?: string; frameId?: string } }>('DOM.describeNode', { backendNodeId: found.backendNodeId, depth: 0 });
    if (node.frameId) return node.frameId;
    if (FRAME_OWNERS.has(node.localName ?? '')) return `${OWNER_NODE}${found.backendNodeId}`;
    if (found.frameId === main) return null;
    if (!found.frameId) throw new Error("the node's frame is not known");
    return found.frameId;
  }

  /** Whether a press at viewport point `at` lands in a frame (frameAt). A
      read that fails counts as a frame. */
  async pressLandsInFrame(at: ViewPoint): Promise<boolean> {
    return this.frameAt(at).then((frame) => frame !== null, () => true);
  }

  /** The frame a press at viewport point `at` lands in and its address now,
      null for none, or 'unread' when the debugger can't say in
      FRAME_READ_MS. Chromium holds every command a frame's session gets
      while that frame navigates, until its new page commits, so a frame
      whose new page answers late, as one a drag sets off, reads as unread
      rather than holding the step. */
  async frameUnder(at: ViewPoint): Promise<FramePlace | null | 'unread'> {
    const read = async (): Promise<FramePlace | null> => {
      const id = await this.frameAt(at);
      return id === null ? null : { id, url: await this.session.frameAddress(id) };
    };
    return withTimeout(read(), FRAME_READ_MS).catch(() => 'unread' as const);
  }

  /**
   * What a press at viewport point `at` lands on inside frame `frameId`, the
   * frame under it (frameUnder), for a press the person approved into that
   * frame (frameGuard in browser-input.ts): the nearest element there with
   * a role, by that role and its accessible name, or null for content with
   * no role, as the own world of the frame the press lands in reads it
   * (PressedAt). It follows the point into each frame whose element lies
   * under it there, at any depth, the point carried into each frame's own
   * viewport (pointIn), and answers 'frame' at a frame's element there that
   * the debugger names no frame of. Where it can't read what lies under the
   * point, it answers the frame it reached and how many times that frame
   * moved within its document (movesWithin), so any move after the step
   * began counts as a change there, a fragment's, one to the same address
   * and one away and back included: where this browser opens no world (a
   * payment provider's frame, or a frame at no address, as one that keeps
   * the first document of a page that answered 204, opensNoWorld), and
   * where the read fails or takes longer than FRAME_READ_MS, an element of
   * a frame on the way draws nothing or a transform turns it, or the frames
   * there run more than SECRET_SEARCH_DEPTH deep. An owner that names no
   * frame (frameAt) answers its node with no moves. It throws only when it
   * can't count that frame's moves either, in FRAME_READ_MS.
   */
  async pressedIn(frameId: string, at: ViewPoint): Promise<PressedIn> {
    let reached = frameId;
    // Undefined where it can't read what lies under the point in frame `reached`.
    const read = async (): Promise<PressedIn | undefined> => {
      const passed = new Set<string>();
      for (let frame = frameId; ;) {
        reached = frame;
        if (frame.startsWith(OWNER_NODE)) return { sealed: { id: frame, moves: 0 } };
        // A frame inside it may still bear the '' its auto-attach gave it while its page committed (frameUnder read the first one's).
        if (frame !== frameId) await this.session.frameAddress(frame);
        if (this.session.opensNoWorld(frame)) return undefined;
        if (passed.has(frame) || passed.size > SECRET_SEARCH_DEPTH) throw new Error('the frames under the point run too deep');
        passed.add(frame);
        const point = await this.pointIn(frame, at);
        const pressed = await this.session.read<PressedAt>(frame, { kind: 'pressedAt', x: point.x, y: point.y });
        if (pressed !== 'frame') return pressed;
        await this.session.attachFrames(frame);
        const inner = await this.session.frameOf(frame, { kind: 'frameOwnerAt', x: point.x, y: point.y });
        if (inner === null) return 'frame';
        frame = inner;
      }
    };
    const pressed = await withTimeout(read(), FRAME_READ_MS).catch(() => undefined);
    if (pressed !== undefined) return pressed;
    return { sealed: { id: reached, moves: await withTimeout(this.session.movesWithin(reached), FRAME_READ_MS) } };
  }

  /* Viewport point `at` of the page in frame `frameId`'s own viewport. The
     content quad of a frame's element (ownerBoxes) sits in the viewport of
     the process that holds that element: the page's, or that of the frame
     of another site it sits in nearest (ownView). So the point is carried
     through the quad of each such frame on the way, then through frame
     `frameId`'s, each scaled by that frame's own viewport (intoQuad). It
     throws when a frame on the way isn't known, its element draws nothing
     or a transform turns it, or the debugger can't place it. */
  private async pointIn(frameId: string, at: ViewPoint): Promise<ViewPoint> {
    const main = await this.session.mainFrame();
    const line: string[] = [];
    for (let id: string | null = frameId; id !== main; id = this.session.parentOf(id)) {
      if (id === null || line.includes(id)) throw new Error('the frame is not known');
      line.unshift(id);
    }
    let point = at;
    for (const id of line) {
      if (id !== frameId && !this.session.ownView(id)) continue;
      const owner = await this.session.ownerBoxes(id);
      const view = await this.session.read<{ width: number; height: number }>(id, { kind: 'viewport' });
      const inside = owner && intoQuad(owner.content, view, point);
      if (!inside) throw new Error("the frame's element draws nothing, or a transform turns it");
      point = inside;
    }
    return point;
  }

  /**
   * Whether an editing key now goes into a secret field the page's world
   * can't see, read where the focus rests: inside a closed shadow root,
   * whose host is as far as the world's focus goes (closedRootOf hands the
   * root to this browser's world in that frame, which follows the focus
   * inside it), and inside a frame of another site, at any depth (a frame
   * of yet another site inside it too), in that frame's own world, closed
   * roots there included, as the web pod's keysGoToSecret reads it. A key
   * into an ordinary field there still goes in, unless a frame around it on
   * the way there holds a secret beside that way (heldAround). Whatever
   * can't be read counts as a secret field: a payment provider's frame (no
   * world opens there), a frame with no owner the debugger can name or one
   * that names a frame the focus already passed, a focus more than
   * CLOSED_ROOTS_DEEP closed roots deep, and a read that fails or takes
   * longer than FRAME_READ_MS.
   */
  async focusedSecret(): Promise<boolean> {
    const read = async () => this.followFocus(await this.session.mainFrame(), true, async (focus, frameId, from, passed) =>
      focus.secret || this.heldAround(passed, frameId, from));
    return withTimeout(read(), FRAME_READ_MS).catch(() => true);
  }

  /**
   * What has the focus for a type with focused true, read where it rests as
   * `focusedSecret` reads it: a text entry that isn't secret (focusedEntry
   * in browser-page-script.ts), named by its frame and its node so a later
   * read tells whether the focus is still on the same field, with whether a
   * key there reaches a control a Space key may click; a secret field, or
   * one the card-field rule page.json pins for both hosts names for a card
   * (CARD_FIELD_RULE, which the world's state carries, and FocusedTyping);
   * anything else; or `unreadable`, for whatever `focusedSecret` counts as
   * secret because it can't read it (a payment provider's frame, a frame
   * with no owner the debugger can name or one that names a frame the
   * focus already passed, a focus past CLOSED_ROOTS_DEEP closed roots, and
   * a read that fails or takes longer than FRAME_READ_MS), and for a field
   * a frame around it holds a secret beside (heldAround). A field in a
   * frame of yet another site inside another site's is read as one in any
   * other frame of another site.
   */
  async focusedField(): Promise<FocusedField> {
    const unreadable: FocusedField = { kind: 'unreadable' };
    const read = async () => this.followFocus<FocusedField>(await this.session.mainFrame(), unreadable, async (focus, frameId, from, passed) => {
      if (focus.secret) return { kind: 'secret' };
      const typing = await this.session.read<FocusedTyping>(frameId, { kind: 'focusedTyping' }, from);
      if (typing.cardNamed) return { kind: 'secret' };
      if (await this.heldAround(passed, frameId, from)) return unreadable;
      const node = await this.session.nodeOf(frameId, { kind: 'focusedEntry' }, from);
      return node === null ? { kind: 'other' } : { kind: 'entry', field: `${frameId}/${node}`, inControl: typing.inControl };
    });
    return withTimeout(read(), FRAME_READ_MS).catch(() => unreadable);
  }

  /**
   * What a page read reads of the focus (FocusRead), followed as
   * `focusedSecret` follows it (through same-origin frames in the world,
   * closed shadow roots and frames of other sites at any depth).
   *
   * Its `token` is page.json's `focus`: an opaque token naming the node the
   * focus rests on, the deepest one through frames that this browser can
   * read, as the frame whose world reads it and DOM.describeNode's backend
   * node id, which stays the same while the node does ("frame:node"). Where
   * the focus goes on into a frame this browser can't read, it names that
   * frame's element, so a focus that moves from one such frame to another
   * changes the token: a payment provider's frame (no world opens there), a
   * frame the debugger names no frame of or one the focus already passed,
   * and a frame whose read fails. Past CLOSED_ROOTS_DEEP closed roots it
   * names the deepest node it reached. Null while nothing has the focus.
   * What the frames around the focus hold (heldAround) doesn't change it.
   *
   * Its `place` says where the focus rests past what the page's world sees,
   * for page.json's `focus_on`: `outside` when it rests in the page's own
   * frame outside any closed shadow root; `closed root` when it rests on a
   * node inside one there; and `frame` when it went on into a frame of
   * another site, or from a closed root into a frame of the page's own
   * origin, which the world follows into (focusedOwner), and wherever it
   * stops short of the focus, which may sit in a frame it can't follow.
   * At a `frame`, its `frames` name the frames the focus sits in below the
   * page's main frame, outermost first (frameLine): from the frame it went
   * on into, or, from a closed root it stopped in, the frame whose element
   * the focus passes first there, as at a frame whose read fails (a payment
   * provider's frame among them). They are [] where it names none, as past
   * CLOSED_ROOTS_DEEP closed roots, and where it can't trace one up to the
   * page, which leaves `focus_on` at a frame it can't place.
   *
   * Null when the page can't be read at all: a read that fails before it
   * reaches the focus or takes longer than FRAME_READ_MS.
   */
  async focusRead(): Promise<FocusRead | null> {
    const named = async (frameId: string, from: string | null): Promise<string | null> => {
      const node = await this.session.nodeOf(frameId, { kind: 'focusedNode' }, from);
      return node === null ? null : `${frameId}:${node}`;
    };
    const read = async () => {
      const main = await this.session.mainFrame();
      /* The frames frame `frameId` sits in, read from its own frame tree,
         which names the frame it sits in; [] for none, or when that read
         fails, as for a frame that went. */
      const line = async (frameId: string | null): Promise<string[]> => {
        if (frameId === null) return [];
        return this.session.frameAddress(frameId).then(() => this.session.frameLine(frameId, main), () => []);
      };
      /* The frame whose element the focus passes first from closed root
         `from` of the page's main frame, or null when it rests in that root
         itself: { frameId: null } for an element the debugger names no
         frame of. */
      const owner = (from: string | null) => (from === null ? Promise.resolve(null) : this.session.ownerFrame(main, { kind: 'focusedOwner' }, from));
      return this.followFocus<FocusRead | null>(
        main,
        null,
        async (_focus, frameId, from) => {
          const token = await named(frameId, from);
          if (frameId !== main) return { token, place: 'frame', frames: await line(frameId) };
          const held = await owner(from);
          if (held === null) return { token, place: from === null ? 'outside' : 'closed root', frames: [] };
          return { token, place: 'frame', frames: await line(held.frameId) };
        },
        async (frameId, from) => ({
          token: await named(frameId, from),
          place: 'frame',
          frames: await line(frameId === main ? (await owner(from))?.frameId ?? null : frameId),
        }),
      );
    };
    return withTimeout(read(), FRAME_READ_MS).catch(() => null);
  }

  /* Follows the focus from frame `frameId`'s document (the page's main
     frame first) through closed shadow roots and into a frame of another
     site, at any depth, each read in that frame's own world, and answers
     what `at` makes of the world's read where it rests (its frame, the
     closed root it is read from, null for the document, and the frames it
     passed). Where it can't follow, it answers what `stop` makes of the
     world's read where it stopped, and `unread` when no `stop` is given: at
     a frame owner the debugger names no frame of, or names a frame the
     focus already passed, a frame whose read fails (a payment provider's
     frame, where no world opens, among them), and past CLOSED_ROOTS_DEEP
     closed roots. `passed` holds the frames the focus passed to reach this
     one, the page's main frame first. */
  private async followFocus<T>(
    frameId: string,
    unread: T,
    at: (focus: FocusedSecret, frameId: string, from: string | null, passed: ReadonlySet<string>) => Promise<T>,
    stop: (frameId: string, from: string | null) => Promise<T> = async () => unread,
    passed: ReadonlySet<string> = new Set(),
  ): Promise<T> {
    let from: string | null = null;
    try {
      for (let roots = 0; roots <= CLOSED_ROOTS_DEEP; roots += 1) {
        const focus: FocusedSecret = await this.session.read<FocusedSecret>(frameId, { kind: 'focusedSecret' }, from);
        if (focus.secret) return await at(focus, frameId, from, passed);
        if (focus.otherSite) {
          const inner = await this.session.frameOf(frameId, { kind: 'focusedFrame' }, from);
          if (!inner || inner === frameId || passed.has(inner)) return await stop(frameId, from);
          await this.session.attachFrames(frameId);
          return await this.followFocus(inner, unread, at, stop, new Set([...passed, frameId])).catch(() => stop(frameId, from));
        }
        if (!focus.sealed) return await at(focus, frameId, from, passed);
        const root: string | null = await this.session.closedRootOf(frameId, { kind: 'focusedElement' }, from);
        if (root === null) return await at(focus, frameId, from, passed);
        if (from !== null) await this.session.release(frameId, from);
        from = root;
      }
      return await stop(frameId, from);
    } finally {
      if (from !== null) await this.session.release(frameId, from);
    }
  }

  /* Whether a frame around the focus holds a secret beside the way to it,
     as the web pod's readAtFocus reads the frames around the focus: each
     frame the focus passes, from the first frame of another site down to
     the frame it rests in, counts by everything it holds outside that way:
     its document, its open and closed shadow roots included
     (holdsPrivateField in browser-page-script.ts, DebuggerSession.scan),
     and each of its other frames, same-origin or not, looked into as
     secretLooks says. The frame the focus rests in counts only by its
     field, and the page's own frames before the first frame of another
     site count as the page, whose world reads them. `passed` holds the
     frames of other sites the focus passed, the page's main frame first;
     `frameId` is the frame whose world reads where it rests, from `from`,
     and the frames of its origin it sits in below that one are found by
     the element of the frame it rests in (focusedFrameOwner) and the frame
     tree. True too where that can't be told: a frame on the way the
     debugger can't name or trace to the frame around it, and a look that
     fails or can't say. */
  private async heldAround(passed: ReadonlySet<string>, frameId: string, from: string | null): Promise<boolean> {
    if (!passed.size) return false;
    const levels = [...passed].slice(1).concat(frameId);
    const rests = await this.session.ownerFrame(frameId, { kind: 'focusedFrameOwner' }, from);
    if (rests !== null) {
      if (rests.frameId === null) return true;
      levels.push(rests.frameId);
    }
    const way = [levels[0]];
    for (let at = 1; at < levels.length; at += 1) {
      const between = this.session.framesBetween(levels[at - 1], levels[at]);
      if (between === null) return true;
      way.push(...between, levels[at]);
    }
    const { anyHolds } = this.secretLooks();
    const held = await Promise.all(way.slice(0, -1).map(async (around, at) => {
      if ((await this.session.scan<boolean>(around, { kind: 'holdsPrivateField' }).catch(() => null)) !== false) return true;
      await this.session.attachFrames(around);
      const beside = this.session.childFrames(around).map(({ id }) => id).filter((id) => id !== way[at + 1]);
      return (await anyHolds(beside)) !== false;
    }));
    return held.includes(true);
  }

  /* Looks into frames this attach knows, each once per look, at any depth
     (secretLooks, maskedLooks). A frame holds what the look asks when it
     is on a payment provider's host (no world opens there, and nothing is
     sent to its session), or still at its first document (FIRST_DOCUMENTS)
     while its owner names an address on one, as the page's world reads an
     owner's address (secretInside in browser-page-script.ts), or when `own`
     finds it in the frame's own world. Where that finds none, each frame
     the debugger knows in it is looked into in turn, a frame of yet another
     site attached through its own session (attachFrames): the world can't
     look into another site's frame, nor see one in a closed shadow root.
     A frame in it that holds what the look asks counts only when `shown`
     says so of it. A frame holds none (false) only when `own` and the look
     into each frame in it say none; it is null when one of them couldn't
     look (`own` null) and none found one. A frame whose look fails answers
     what `unread` makes of it. `anyHolds` answers whether any of `frameIds`
     holds it, as soon as one does, so a frame beside it whose world never
     answers doesn't hold the answer. */
  private frameLooks(
    own: (frameId: string, address: string) => Promise<boolean | null>,
    unread: (frameId: string) => Promise<boolean | null>,
    shown: (frameId: string) => Promise<boolean>,
  ): FrameLook {
    const looks = new Map<string, Promise<boolean | null>>();
    const anyOf = async (frameIds: string[], counts: (frameId: string) => Promise<boolean | null>): Promise<boolean | null> => {
      let couldNotLook = false;
      const found = await Promise.any(frameIds.map(async (frameId) => {
        const answer = await counts(frameId);
        if (answer === true) return;
        if (answer === null) couldNotLook = true;
        throw new Error('nothing found');
      })).then(() => true, () => false);
      return found || (couldNotLook ? null : false);
    };
    const anyHolds = (frameIds: string[]): Promise<boolean | null> => anyOf(frameIds, holds);
    const holds = (frameId: string): Promise<boolean | null> => {
      let looking = looks.get(frameId);
      if (!looking) {
        looking = (async () => {
          const address = this.session.knownAddress(frameId) ?? await this.session.frameAddress(frameId);
          if (isPaymentAddress(address)) return true;
          if (FIRST_DOCUMENTS.has(address) && isPaymentAddress(await this.session.ownerAddress(frameId).catch(() => ''))) return true;
          const ownAnswer = await own(frameId, address);
          if (ownAnswer === true) return true;
          await this.session.attachFrames(frameId);
          const inside = await anyOf(this.session.childFrames(frameId).map(({ id }) => id), async (id) => {
            const answer = await holds(id);
            return answer === true ? shown(id) : answer;
          });
          if (inside === true) return true;
          return ownAnswer === null ? null : inside;
        })().catch(() => unread(frameId));
        looks.set(frameId, looking);
      }
      return looking;
    };
    return { holds, anyHolds };
  }

  /* page.json's frame `secret` for frames this attach knows (frameSecrets),
     looked into as frameLooks says: its own world finds a private field or
     a payment frame in its document, its closed shadow roots included
     (DebuggerSession.scan), or a frame it enters (frameSecret in
     browser-page-script.ts), a hidden sign-in field and a frame in it that
     draws nothing included, since the mark anticipates what the frame may
     ask for; or finds none, the frames it can't enter left to the look into
     the frames inside it. When finding the closed roots fails, the world
     reads the rest of its document as it would without them, so a sign-in
     form's password field outside one still marks its frame, but finding
     none there can't say none is in a closed root, so the frame's own
     answer is null. A frame at '' whose first document that look can't
     reach (a sandboxed frame's) holds none when nothing was written there
     (blankFirstDocument), as the screenshot shows it. A world that doesn't
     answer, and a frame whose look fails, answer null too. */
  private secretLooks(): FrameLook {
    const request: PageWorldRequest = { kind: 'frameSecret', payment: PAYMENT_FRAME_RULE };
    const own = async (frameId: string): Promise<boolean | null> => {
      let answer: boolean | null;
      try {
        answer = await this.session.scan<boolean | null>(frameId, request);
      } catch {
        if (await this.blankFirstDocument(frameId)) return false;
        return (await this.session.read<boolean | null>(frameId, request).catch(() => null)) === true ? true : null;
      }
      return answer === true;
    };
    return this.frameLooks(own, async () => null, async () => true);
  }

  /* Whether a screenshot blacks out a frame that a frame's own search
     doesn't enter or can't reach (innerFrameMasks), looked into as
     frameLooks says: on a payment provider's host, or its own
     world (holdsMaskedField in browser-page-script.ts, its closed shadow
     roots included, DebuggerSession.scan) finds what a
     screenshot blacks out elsewhere (a shown secret field, a card-named
     one included, or a payment frame by the address its owner names) or
     a card field, shown or not, as a collapsed card section holds, as the
     web pod's holdsMaskedField does; not page.json's mark, which a hidden
     sign-in field sets too. A frame Chromium names '' is looked into
     through its first document (DebuggerSession.scan), so one still
     loading shows, as its empty document does, and one whose page answered
     204 holds what the page wrote there; one whose first document that look
     can't reach (a sandboxed frame's) shows when nothing was written there
     (blankFirstDocument). One whose owner draws nothing
     (ownerBoxes: gone, or laid out no box, as a card option not picked)
     shows nothing, whatever it holds. One whose look fails counts as
     showing a secret, unless its owner draws nothing. */
  private maskedLooks(): FrameLook {
    const draws = async (frameId: string): Promise<boolean> => {
      try {
        return (await this.session.ownerBoxes(frameId)) !== null;
      } catch {
        return true;
      }
    };
    const holdsMasked = async (frameId: string): Promise<boolean> => {
      try {
        return (await this.session.scan<boolean>(frameId, { kind: 'holdsMaskedField', payment: PAYMENT_FRAME_RULE })) === true;
      } catch (error) {
        if (await this.blankFirstDocument(frameId)) return false;
        throw error;
      }
    };
    return this.frameLooks(holdsMasked, draws, draws);
  }

  /* Whether frame `frameId`, which Chromium names '' and whose first
     document the world of the frame that holds it couldn't read, keeps that
     document as it began, with nothing written into it
     (DebuggerSession.firstDocumentWritten), so it shows nothing a
     screenshot blacks out. That is a sandboxed frame's, whose origin is
     opaque, so no page's script reaches it, as an ad slot still loading or
     one whose ad server answered 204 keeps. False for a frame at any other
     address, one written into, and one the debugger can't describe. */
  private async blankFirstDocument(frameId: string): Promise<boolean> {
    return this.session.knownAddress(frameId) === '' && !(await this.session.firstDocumentWritten(frameId).catch(() => true));
  }

  /**
   * page.json's frame `secret` for what a page read's world didn't find
   * secret (SecretLook), until `deadline` (epoch ms), each frame looked into
   * as secretLooks says: a frame its own world finds nothing in is still
   * secret when the debugger knows a secret frame in it, one kept in a
   * closed shadow root there among them, and is clean (false) only when the
   * look into it and each frame in it finished and found none. A listed
   * frame, and one the page doesn't list as it isn't rendered (`unlisted`),
   * is named by its owner's path, which the main frame's world here follows
   * to the owner while its address is the one the read listed
   * (frameOwner), and DOM.describeNode names the frame it holds; an owner
   * that holds no frame holds no field either. An unplaced one is named by
   * its address among the page's own frames, or among those of the frames
   * the read read: any frame of that address found secret marks it, and it
   * is clean when each one is. What isn't decided by the deadline (a frame
   * whose world doesn't answer in time, an owner the page moved, a frame
   * the debugger can't name or doesn't know) is left out, as page.json lets
   * a host leave out a frame it can't look into within frames_phase_ms.
   * A listed frame the page's world read that is secret, as the world found
   * it (LookedFrame's `worldSecret`, not looked into again) or as the look
   * finds it, is asked whether its own document holds a secret, card-named
   * or sign-in field, its closed shadow roots included (holdsPrivateField
   * in browser-page-script.ts), as against a frame inside it. Only one
   * whose answer is no by the deadline is `fieldless`, and so stays read;
   * an owner the page moved, a read that fails and one that doesn't answer
   * in time leave the frame out of it. A listed or unlisted frame the
   * page's world read as still loading its page (LookedOwner's `loading`),
   * whose look decided nothing, as for a frame Chromium names '' whose
   * first document the world of the frame that holds it can't reach (a
   * sandboxed frame's) and that the look doesn't find as it began
   * (blankFirstDocument), is null when the page wrote into that document
   * (DebuggerSession.firstDocumentWritten) or when it can't be described:
   * it is no page still loading, so pageAnswer leaves its secret out
   * rather than judging it by its owner's address. A frame at '' the look
   * reached is decided as any other, its first document read in the world
   * of the frame that holds it (DebuggerSession.scan), a closed shadow root
   * on its body included.
   */
  async frameSecrets(look: SecretLook, deadline: number): Promise<LookedFrames> {
    const frames = new Map<number, boolean | null>();
    const unplaced = new Map<string, boolean>();
    const nestedUnplaced = new Map<string, boolean>();
    const unlisted = new Map<number, boolean | null>();
    const fieldless = new Set<number>();
    const found = (): LookedFrames => ({
      frames: new Map(frames), unplaced: new Map(unplaced), nestedUnplaced: new Map(nestedUnplaced), unlisted: new Map(unlisted), fieldless: new Set(fieldless),
    });
    if (deadline <= Date.now()) return found();
    const { holds: secretIn, anyHolds: anySecret } = this.secretLooks();
    const sameAddress = (url: string) => (frame: { url: string }) => withoutFragment(frame.url) === withoutFragment(url);
    const decide = <K>(into: Map<K, boolean>, key: K, answer: boolean | null) => {
      if (answer !== null) into.set(key, answer);
    };
    const work = async () => {
      const main = await this.session.mainFrame();
      await this.session.attachFrames();
      const own = this.session.childFrames(main);
      const insideRead = own.filter((frame) => look.readUrls.some((url) => sameAddress(url)(frame))).flatMap(({ id }) => this.session.childFrames(id));
      const ownerOf = (path: number[], url: string) => this.session.ownerFrame(main, { kind: 'frameOwner', path, url });
      /* The secret of the frame an owner holds: none for an owner that
         holds no frame, and null for one the page moved since the read. */
      const secretOfOwner = async (owner: OwnerFrame | null): Promise<boolean | null> => {
        if (owner === null) return null;
        return owner.frameId === null ? false : secretIn(owner.frameId);
      };
      const byAddress = (among: Array<{ id: string; url: string }>, url: string): Promise<boolean | null> => {
        const ids = among.filter(sameAddress(url)).map(({ id }) => id);
        return ids.length ? anySecret(ids) : Promise.resolve(null);
      };
      /* What the look decided of the frame `owner` holds, or null for one
         the world read as still loading whose first document the page
         wrote into, or that can't be described. */
      const settle = async (into: Map<number, boolean | null>, at: number, owner: OwnerFrame | null, secret: boolean | null, loading: boolean) => {
        if (secret !== null) into.set(at, secret);
        else if (loading && owner?.frameId && await this.session.firstDocumentWritten(owner.frameId).catch(() => true)) into.set(at, null);
      };
      await Promise.all([
        ...look.frames.map(async ({ at, path, url, read, worldSecret, loading }) => {
          const owner = await ownerOf(path, url);
          const secret = worldSecret || await secretOfOwner(owner);
          if (!worldSecret) await settle(frames, at, owner, secret, loading === true);
          // What the world read there may sit beside a field of its own document, in a closed shadow root it couldn't see.
          if (secret === true && read && owner?.frameId && (await this.session.scan<boolean>(owner.frameId, { kind: 'holdsPrivateField' })) === false) fieldless.add(at);
        }),
        ...look.unlisted.map(async ({ at, path, url, loading }) => {
          const owner = await ownerOf(path, url);
          await settle(unlisted, at, owner, await secretOfOwner(owner), loading === true);
        }),
        ...look.unplaced.map(async (url) => decide(unplaced, url, await byAddress(own, url))),
        ...look.nestedUnplaced.map(async (url) => decide(nestedUnplaced, url, await byAddress(insideRead, url))),
      ].map((each) => each.catch(() => {})));
    };
    await withTimeout(work(), deadline - Date.now()).catch(() => {});
    return found();
  }

  /**
   * What a screenshot blacks out that the page's own search can't find, in
   * the page's viewport: inside the frames below the main one, and in the
   * page's own closed shadow roots (pageClosedRoots).
   *
   * Each frame below the main one (`framesToRead`) is read in its own
   * world, its closed shadow roots included (DebuggerSession.scan), and
   * placed through its owner's content quad, so a frame a transform scales
   * is blacked out where it is drawn (one it turns, whole), and kept inside
   * its content box. A frame the page's world can't search: its
   * secret fields, payment frames and frames it can't search in turn. A
   * frame that world searched, which it can't reach in a closed shadow root:
   * the secret fields and payment frames of its own document, its frames
   * being read on their own. Either way, the copies -webkit-box-reflect
   * draws there of its secret fields and, whole, of its frames
   * (FoundSecrets); a copy the page's world draws of the frame itself is
   * that world's to black out. A field both reads find is blacked out twice,
   * which shows the same. A frame Chromium names '' is read through its
   * first document in the world of the frame that holds it
   * (DebuggerSession.scan), so its secret fields are blacked out where it
   * draws them, and an empty one still loading shows, as does one whose
   * first document that world can't reach (a sandboxed frame's) when
   * nothing was written there (blankFirstDocument). A frame that can't be
   * read (a payment provider's frame, where no world opens, one at '' whose
   * first document that world can't reach and that was written into or
   * can't be described, or one that doesn't answer within what it has left
   * of FRAME_READ_MS in this screenshot (`limits`, LookLimits), the look
   * into the frames it holds included) is blacked out whole. A
   * frame whose owner draws nothing has nothing to black out.
   * In a frame the page's world can't search, the frames that frame's own
   * search doesn't enter or can't reach are read too (innerFrameMasks): one
   * of its origin for the secret fields of its own document, or whole when
   * that read fails, and any other, when it shows what a screenshot blacks
   * out, holds a card field, sits on a payment provider's host or can't be
   * looked into (maskedLooks), blacked out whole where the debugger places
   * its owner, so an ad's creative a third site's frame holds stays shown.
   * One whose owner draws nothing (gone, or laid out no box) has nothing to
   * black out; the frame that holds them is blacked out whole when the
   * debugger can't place an owner there that draws. Where the debugger
   * knows fewer frames there than that frame's search counted, each frame
   * that search couldn't enter is blacked out whole where it places it.
   *
   * Every frame is read first, then every owner placed where it draws once
   * the reads are done, so a scroll or a layout shift while a frame that
   * stalls holds the reads up moves no mask off what it covers.
   *
   * It throws when nothing would say where a secret field sits: the
   * debugger can't place a frame's owner, unless it draws nothing
   * (ownerBoxes), or the page's own closed shadow roots aren't read within
   * PAGE_READ_TIMEOUT_MS, as long as any read of the page may take, the
   * describe of a long page's whole document included.
   */
  async frameMasks(limits: LookLimits = new Map()): Promise<Box[]> {
    const main = await this.session.mainFrame();
    await this.session.attachFrames();
    const { holds: masked } = this.maskedLooks();
    const frames = this.session.framesToRead(main, SECRET_SEARCH_DEPTH);
    const pageDeadline = Date.now() + PAGE_READ_TIMEOUT_MS;
    const [reads, pageKeepsRoots] = await Promise.all([
      Promise.all(frames.map(async ({ id: frameId, searched }): Promise<FrameRead> => {
        if (!(await this.session.ownerBoxes(frameId))) return 'draws nothing';
        const depth = searched ? 0 : SECRET_SEARCH_DEPTH;
        const read = async (): Promise<FrameRead> => {
          let found: FoundSecrets;
          try {
            found = await this.session.scan<FoundSecrets>(frameId, { kind: 'secretBoxes', payment: PAYMENT_FRAME_RULE, depth });
          } catch (error) {
            if (await this.blankFirstDocument(frameId)) return 'blank';
            throw error;
          }
          return { found, inner: searched ? { masks: [], searchWhole: false } : await this.innerFrameMasks(frameId, found.owners, masked) };
        };
        const limit = limits.get(frameId) ?? FRAME_READ_MS;
        if (limit <= 0) return 'unread';
        const started = Date.now();
        return withTimeout(read(), limit).catch(() => 'unread' as const).finally(() => limits.set(frameId, limit - (Date.now() - started)));
      })),
      /* Finding the page's closed roots takes a describe of its whole
         document, which a long page makes slow, so it runs beside the
         frames' reads, given as long as any read of the page. */
      withTimeout(this.session.keepsClosedRoots(main), PAGE_READ_TIMEOUT_MS),
    ]);
    const borders: Array<Box | null> = frames.map(() => null);
    const placed = Promise.all(frames.map(async ({ id: frameId, searched }, at) => {
      const answer = reads[at];
      if (answer === 'draws nothing') return [];
      const owner = await this.session.ownerBoxes(frameId);
      if (!owner) return [];
      borders[at] = owner.border;
      if (answer === 'blank') return [];
      const place = answer !== 'unread' && throughQuad(owner.content, answer.found.viewport);
      const inner = answer === 'unread' ? null : answer.inner;
      if (answer === 'unread' || !place || !inner?.masks) return [owner.border];
      const { found } = answer;
      const hidden = this.session.ownView(frameId) ? inner.masks.map(place) : inner.masks;
      const content = quadBox(owner.content);
      return [...found.secrets, ...found.paymentFrames, ...found.mirroredFrames, ...(inner.searchWhole ? found.otherSiteFrames : [])]
        .map(place)
        .concat(hidden)
        .map((box) => clip(box, content))
        .filter((box): box is Box => box !== null);
    }));
    const [masks, sealed] = await Promise.all([placed, pageKeepsRoots ? this.pageClosedRoots(main, pageDeadline) : []]);
    frames.forEach(({ id }, at) => {
      const border = borders[at];
      if (border) this.drawn.set(id, border);
    });
    return [...masks.flat(), ...sealed];
  }

  /**
   * Once a screenshot's capture is taken, the border box, as frameMasks
   * placed it, of each frame it listed (framesToRead) that is, or holds at
   * any depth, a frame it read at its first document (DebuggerSession.scan:
   * one Chromium names '', still loading its page or keeping the first
   * document its page answered 204 to) that has since left that document
   * (DebuggerSession.leftFirstDocument). A page that commits there between
   * the read and the capture may draw in the capture what the read never
   * saw, a card form among them. One the debugger can't say of (the frame
   * is gone, or the debugger let go, as when the person takes over) counts
   * as left, and so does each one when the look takes longer than
   * FRAME_READ_MS. One still at the document the read read draws what that
   * read saw, so the capture stands for it. Call it after frameMasks.
   */
  async leftFirstDocuments(): Promise<Box[]> {
    const listedAbove = (frameId: string): string | null => {
      const seen = new Set<string>();
      for (let at: string | null = frameId; at !== null && !seen.has(at); at = this.session.parentOf(at)) {
        if (this.drawn.has(at)) return at;
        seen.add(at);
      }
      return null;
    };
    const readUnder = new Map<string, string[]>();
    for (const frameId of this.session.readAtFirstDocument()) {
      const listed = listedAbove(frameId);
      if (listed !== null) readUnder.set(listed, [...(readUnder.get(listed) ?? []), frameId]);
    }
    const left = await Promise.all([...this.drawn].map(async ([listed, border]) => {
      const read = readUnder.get(listed);
      if (!read) return [];
      const looks = Promise.all(read.map((frameId) => this.session.leftFirstDocument(frameId)));
      return (await withTimeout(looks, FRAME_READ_MS).then((each) => each.includes(true), () => true)) ? [border] : [];
    }));
    return left.flat();
  }

  /* What a screenshot blacks out in the page's own closed shadow roots,
     which the page's search can't reach: the secret fields, payment frames
     and copies a reflection draws there, read in the page's own world here,
     the roots handed to it (DebuggerSession.scan), until `deadline` (epoch
     ms). The frames there are read on their own (frameMasks). It throws
     when the read fails. */
  private async pageClosedRoots(main: string, deadline: number): Promise<Box[]> {
    const found = await withTimeout(this.session.scan<FoundSecrets>(main, { kind: 'secretBoxes', payment: PAYMENT_FRAME_RULE, depth: 0 }), deadline - Date.now());
    return [...found.secrets, ...found.paymentFrames, ...found.mirroredFrames];
  }

  /* What a screenshot blacks out in frame `frameId` that its own world's
     search for secrets doesn't enter or may not have reached (InnerMasks),
     as the debugger places it (ownerBoxes: in the frame's own view when it
     runs in a process of its own, else in the page's), or null when the
     debugger can't place an owner there that draws. That search counts the
     frame owners it finds in the documents it searches (FoundSecrets'
     `owners`), enters the frames of its own origin there, and reaches none
     in a closed shadow root the debugger didn't hand it (DebuggerSession's
     closedRoots: one in a document of another origin there), while the
     debugger knows each frame there (framesToRead from the frame, its
     frames of other sites auto-attached). Each frame there the search
     doesn't enter (another origin's, a payment provider's, or one past
     SECRET_SEARCH_DEPTH) that shows what a screenshot blacks out, holds a
     card field, sits on a payment provider's host or can't be looked into
     (`masked`, maskedLooks) is blacked out whole, its owner's border box,
     and any other stays shown, an ad's creative among them. When the
     debugger knows more frames there than the search counted, the search
     missed some, so each frame of its origin the search would enter is read
     too, for the secret fields and payment frames of its own document in
     its own world, placed through its owner, so one the search did reach is
     never blacked out whole, and one whose read fails is. When it knows
     fewer, it can't look into those the search found and couldn't enter,
     so the search's own boxes of them are blacked out whole
     (`searchWhole`), and nothing more is looked into. A frame whose owner
     draws nothing (gone since the debugger listed it, or laid out no box,
     as a card option not picked) shows nothing, so it has nothing to black
     out. */
  private async innerFrameMasks(frameId: string, owners: number, masked: (frameId: string) => Promise<boolean | null>): Promise<InnerMasks> {
    await this.session.attachFrames(frameId);
    const inside = this.session.framesToRead(frameId, SECRET_SEARCH_DEPTH);
    if (inside.length < owners) return { masks: [], searchWhole: true };
    const missed = inside.length > owners;
    const masks = await Promise.all(inside.filter(({ searched }) => missed || !searched).map(async ({ id, searched }): Promise<Box[] | null> => {
      const found = searched ? await this.session.scan<FoundSecrets>(id, { kind: 'secretBoxes', payment: PAYMENT_FRAME_RULE, depth: 0 }).catch(() => null) : null;
      const shown = found ? [...found.secrets, ...found.paymentFrames, ...found.mirroredFrames] : [];
      if (found && !shown.length) return [];
      if (!searched && (await masked(id)) === false) return [];
      let owner: OwnerBoxes | null;
      try {
        owner = await this.session.ownerBoxes(id);
      } catch {
        return null;
      }
      if (!owner) return [];
      const place = found && throughQuad(owner.content, found.viewport);
      if (!place) return [owner.border];
      const content = quadBox(owner.content);
      return shown.map((box) => clip(place(box), content)).filter((box): box is Box => box !== null);
    }));
    return { masks: masks.every((mask): mask is Box[] => mask !== null) ? masks.flat() : null, searchWhole: false };
  }
}
