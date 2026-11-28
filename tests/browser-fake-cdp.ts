/*
 * A fake of Electron's webContents.debugger for the in-app browser's
 * main-process tests: it answers the reads src/main/browser-frames.ts makes
 * over the debugger the way Chromium does, from a small model of the page
 * and its frames, and records every command it was sent.
 */

import { vi } from 'vitest';
import type { CdpDebugger } from '../src/main/browser-frames';
import type { Box, FocusedSecret, FoundSecrets, PressedAt } from '../src/main/browser-page-script';

/** One frame of the page: in the page's own process unless `remote` (a
    frame of another site, which gets its own session once auto-attached). */
export interface FakeFrame {
  id: string;
  url: string;
  parentId: string | null;
  /** The frame's security origin, for a frame in the page's process. */
  origin?: string;
  remote?: boolean;
  /** The address Target.attachedToTarget gives a frame of another process,
      as while its navigation commits: `url` unless it says otherwise. Its
      frame tree gives `url`. */
  attachedAt?: string;
  /** Where the focus is, as the frame's own world reads it from its document. */
  focus?: FocusedSecret;
  /** Where the focus is inside each closed shadow root it passes, in turn:
      the first is inside the root of the element `focus` stops on (`sealed`),
      the next inside the root of the element that one stops on. */
  closedRoots?: FocusedSecret[];
  /** The backend node id of the text entry that isn't secret where the
      focus rests in this frame, as the frame's own world answers a type
      with focused true (focusedEntry); none when it rests on anything else.
      A test changes it to move the focus to another field. */
  entry?: number;
  /** The backend node id of the node the focus rests on in this frame, as
      the frame's own world answers a page read's focus (focusedNode); none
      while nothing has the focus there. A test changes it to move the
      focus. */
  focused?: number;
  /** Past the closed shadow roots it passes, the focus rests in a frame of
      this frame's own origin, which its world follows: the id of the frame
      whose element is the first it passes there, as the frame's own world
      answers a page read's focus_on (focusedOwner), or '' for an element
      the debugger names no frame of. The fake holds that frame one level
      deep, so it is also the frame the focus rests in (focusedFrameOwner). */
  focusInFrame?: string;
  /** The frame that the owner holding the focus in this frame's document
      holds, when the focus rests on a frame of another site there
      (`focus.otherSite`), as DOM.describeNode names it: a frame of yet
      another site inside this one. The page's main frame takes it from
      FakeCdpPage's `focusedOwnerOf`. */
  focusedOwnerOf?: string | null;
  /** The focus rests on a field the page names for a card, as the frame's
      own world answers a type with focused true (focusedTyping). */
  cardNamed?: boolean;
  /** That field sits in a control a Space key clicks (focusedTyping). */
  inControl?: boolean;
  /** What the frame's own world finds for a screenshot, in its own viewport's pixels. */
  secrets?: Partial<FoundSecrets>;
  /** Its document holds a card field, shown or not (a collapsed card
      section's), as the frame's own world reads one for a screenshot
      (holdsMaskedField). */
  cardField?: boolean;
  /** The frame's owner element: its content and border boxes in the
      viewport of the process that holds it, as DOM.getBoxModel gives them on
      that process's session (the page's viewport for an owner in the page's
      process, that frame's own for one inside a frame of another site), or
      null when it draws nothing. `quad` is its content quad when a transform
      turns it. The frame's own viewport is its content box's size unless
      `secrets.viewport` says otherwise. */
  owner?: { content: Box; border: Box; quad?: number[] } | null;
  /** The address the frame's owner element names (an iframe's src, an
      object's data), as DOM.describeNode gives its attributes on the
      session of the process that holds it; `url` unless it says otherwise,
      as while the frame still loads it at about:blank or ''. */
  src?: string;
  /** The owner element's tag: iframe unless it says otherwise. */
  ownerTag?: 'iframe' | 'frame' | 'object' | 'embed';
  /** Its owner holds no frame, as a plugin's embed or an object showing an
      image holds none: DOM.describeNode of the element the main frame's
      world answers for its path names no frame. */
  frameless?: boolean;
  /** The frame's world never answers. */
  hangs?: boolean;
  /** The frame's world answers every read with an exception. */
  throws?: boolean;
  /** The page dropped the frame just after the debugger listed it: frame
      trees and auto-attach still list it, while Page.createIsolatedWorld
      and DOM.getFrameOwner find no such frame, as Chromium answers for a
      removed frame. */
  gone?: boolean;
  /** Chromium lists the frame in the process the debugger asks, but its
      owner element sits in another one, so DOM.getFrameOwner answers that
      the frame doesn't belong to that target. */
  unplaced?: boolean;
  /** What the frame's own world answers a look for a secret (frameSecret):
      true when it finds a secret, card-named or sign-in field or a payment
      frame in its document or a frame it enters, null when it finds none
      but meets a frame it can't enter, false (the default) otherwise. */
  holds?: boolean | null;
  /** Its document holds a secret, card-named or sign-in field of its own
      outside its closed shadow roots, as its world answers whether its
      document itself holds one (holdsPrivateField). */
  privateField?: boolean;
  /** Where its owner sits as a page read lists it (RawFrame's `path`): the
      main frame's world answers that owner for this path and the frame's
      address (frameOwner). */
  path?: number[];
  /** What the frame's document keeps in a closed shadow root, which its
      world reads only once the debugger hands it that root (DOM.describeNode
      of the document names it, DOM.resolveNode hands it over): what its
      search finds there for a screenshot, in the frame's own viewport's
      pixels; whether a look for a secret finds one there (frameSecret);
      whether a card field sits there (holdsMaskedField); and whether a
      secret, card-named or sign-in field of the document's own sits there
      (holdsPrivateField). */
  sealed?: { secrets?: Partial<FoundSecrets>; holds?: boolean; cardField?: boolean; field?: boolean };
  /** How the debugger's describe of the frame's whole document goes
      (DOM.describeNode, depth -1, `pierce`): it answers after `ms`, as on
      a long page, or fails (`throws`); its body holds `children` more
      elements, as a long table or log holds one row or line each. */
  described?: { ms?: number; throws?: boolean; children?: number };
  /** What the page wrote into the first document of a frame still at it
      ('' or about:blank), as one a frame keeps when its page answered 204:
      an element in its body, or a closed shadow root on its body itself;
      nothing when absent. The describe of its owner element (depth -1,
      `pierce`) gives that document, as it gives a frame's document in the
      owner's own process, with the closed shadow root `sealed` names on
      the element or the body. For a frame at '', the world of the frame
      that holds its owner reads that document through the owner
      (DOM.resolveNode of the owner into that world, then
      Runtime.callFunctionOn with it first): `secrets`, `holds`,
      `cardField` and `sealed` say what that read finds there. */
  firstDocument?: 'element' | 'bodyRoot';
  /** The world of the frame that holds it can't reach its first document,
      as a sandboxed frame's opaque one: the read through its owner throws. */
  firstDocumentUnreachable?: boolean;
  /** What a press at a point of the frame's own viewport lands on, as its
      world reads it (pressedAt): content with no role (null) unless it says
      otherwise. */
  pressedAt?: (x: number, y: number) => PressedAt;
  /** The frame whose element lies there when `pressedAt` answers 'frame', as
      its world answers that element (frameOwnerAt): an element that holds no
      frame unless it says otherwise. */
  frameUnderPoint?: string;
}

/** What DOM.getNodeForLocation finds at a document point: the node's frame,
    its tag, and the frame it holds when it is a frame owner. */
export interface FakeNode {
  frameId: string;
  localName: string;
  ownsFrame?: string;
}

export interface FakeCdpPage {
  frames: FakeFrame[];
  /** The page's own main frame, beyond its address. */
  main?: Partial<FakeFrame>;
  /** The node at viewport point (x, y). The default is a button of the main frame. */
  nodeAt?: (x: number, y: number) => FakeNode | null;
  /** The frame the owner holding the focus holds, when the page's focus rests on one: in the
      main frame's document, unless `main.focus` says otherwise, or inside a closed root there. */
  focusedOwnerOf?: string | null;
  scroll?: { x: number; y: number };
}

export type SentCommand = [method: string, params: Record<string, unknown>, sessionId: string | undefined];

type Listener = (event: unknown, method: string, params: unknown, sessionId: string) => void;

export type FakeCdpDebugger = CdpDebugger & {
  page: FakeCdpPage;
  sent: SentCommand[];
  attaches: number;
  detaches: number;
  sendCommand(method: string, params?: Record<string, unknown>, sessionId?: string): Promise<unknown>;
  on(event: 'message', listener: Listener): unknown;
  removeListener(event: 'message', listener: Listener): unknown;
  /** Moves frame `id` within its document to `url`, as a new fragment,
      history.pushState or history.replaceState does, and reports the move
      as Chromium does (Page.navigatedWithinDocument) on the session that
      holds the frame once that session was sent Page.enable. */
  moveWithin(id: string, url: string): void;
};

export const MAIN_FRAME = 'main';

const quad = (box: Box) => [box.x, box.y, box.x + box.width, box.y, box.x + box.width, box.y + box.height, box.x, box.y + box.height];

const FOCUS_NONE: FocusedSecret = { secret: false, otherSite: false, sealed: false };

const SECRETS_NONE: FoundSecrets = { secrets: [], paymentFrames: [], otherSiteFrames: [], mirroredFrames: [], owners: 0, viewport: { width: 400, height: 100 } };

/** A plain page at https://a.test/ with a button everywhere and no frames, unless `page` says otherwise. */
export function fakeCdpDebugger(page: Partial<FakeCdpPage> = {}): FakeCdpDebugger {
  const model: FakeCdpPage = {
    frames: [{ id: MAIN_FRAME, url: 'https://a.test/', parentId: null, origin: 'https://a.test', ...page.main }, ...(page.frames ?? [])],
    nodeAt: page.nodeAt,
    focusedOwnerOf: page.focusedOwnerOf ?? null,
    scroll: page.scroll ?? { x: 0, y: 0 },
  };
  let attached = false;
  let nextWorld = 1;
  const worlds = new Map<string, string>();
  const nodes = new Map<number, FakeNode>();
  /* The closed shadow roots resolveNode hands out, by backend node id. */
  const closedRoots = new Map<number, { frame: FakeFrame; level: number }>();
  const listeners: Listener[] = [];
  /* The sessions sent Page.enable in this attach ('' for the page's own). */
  const reporting = new Set<string>();
  const sessionOf = (frame: FakeFrame) => `session-${frame.id}`;
  const frameOfSession = (sessionId: string | undefined) => model.frames.find((f) => f.remote && sessionOf(f) === sessionId);
  const frame = (id: unknown) => model.frames.find((f) => f.id === id);
  /* The nearest frame of another process a frame sits in, whose session
     auto-attaches it, or none for one the page's own session does. */
  const remoteAbove = (inner: FakeFrame): FakeFrame | undefined => {
    for (let at = frame(inner.parentId); at; at = frame(at.parentId)) if (at.remote) return at;
    return undefined;
  };
  /* The frame of another process whose session reaches a frame's owner
     element: the frame it sits in when that is one, else the nearest one
     above, none for an owner in the page's own process. */
  const ownerProcess = (owned: FakeFrame): FakeFrame | undefined => {
    const parent = frame(owned.parentId);
    return parent?.remote ? parent : parent && remoteAbove(parent);
  };
  /* The owner element of frame `owned`, by the backend node id
     DOM.getFrameOwner gives it, which only the session of the process that
     holds it finds. */
  const ownerOf = (backendNodeId: unknown, sessionId: string | undefined): FakeFrame | undefined => {
    const owned = model.frames[Number(backendNodeId) - 1000];
    return owned && ownerProcess(owned) === frameOfSession(sessionId) ? owned : undefined;
  };
  /* The frame the owner holding the focus in frame `holder`'s document
     holds, or null for none. */
  const heldByFocus = (holder: FakeFrame): string | null => (holder.id === MAIN_FRAME ? model.focusedOwnerOf : holder.focusedOwnerOf) ?? null;
  /* A frame as Page.getFrameTree gives it: its address without the
     fragment, and the fragment apart ('#' included) when it has one. */
  const tree = (root: FakeFrame): unknown => {
    const hash = root.url.indexOf('#');
    const address = hash === -1 ? { url: root.url } : { url: root.url.slice(0, hash), urlFragment: root.url.slice(hash) };
    return {
      frame: { id: root.id, ...address, ...(root.parentId ? { parentId: root.parentId } : {}), securityOrigin: root.origin ?? (URL.canParse(root.url) ? new URL(root.url).origin : '') },
      childFrames: model.frames.filter((f) => f.parentId === root.id && !f.remote).map(tree),
    };
  };
  /* The backend node ids of a frame's document and of the closed shadow
     root it keeps (`sealed`). */
  const documentNode = (owned: FakeFrame) => 9000 + model.frames.indexOf(owned);
  const sealedRoot = (owned: FakeFrame) => 7000 + model.frames.indexOf(owned);
  /* A frame's document as DOM.describeNode gives it with `pierce`: a body
     holding a widget with an open shadow root, and, for a frame that keeps
     one, a host with a closed one. */
  const describedDocument = (owned: FakeFrame) => {
    const host = (type: string, backendNodeId: number) => ({
      backendNodeId: backendNodeId + 100, localName: `x-${type}`, nodeName: `X-${type.toUpperCase()}`, shadowRoots: [{ backendNodeId, nodeName: '#document-fragment', shadowRootType: type, children: [] }],
    });
    const rows = Array.from({ length: owned.described?.children ?? 0 }, (_, at) => ({ backendNodeId: 100_000 + at, localName: 'div', nodeName: 'DIV' }));
    const body = {
      backendNodeId: documentNode(owned) + 200,
      localName: 'body',
      nodeName: 'BODY',
      children: [host('open', documentNode(owned) + 300), ...rows, ...(owned.sealed ? [host('closed', sealedRoot(owned))] : [])],
    };
    return { backendNodeId: documentNode(owned), nodeName: '#document', children: [{ backendNodeId: documentNode(owned) + 100, localName: 'html', nodeName: 'HTML', children: [body] }] };
  };
  /* A first document as DOM.describeNode gives it with `pierce`: an empty
     html, head and body, with what the page wrote there (`firstDocument`),
     the closed shadow root on the element it wrote or on the body itself
     named as the frame's sealed root. */
  const firstDocumentOf = (owned: FakeFrame) => {
    const at = 8000 + model.frames.indexOf(owned) * 10;
    const written = owned.firstDocument;
    const closedRoot = { shadowRoots: [{ backendNodeId: sealedRoot(owned), nodeName: '#document-fragment', shadowRootType: 'closed', children: [] }] };
    const body = {
      backendNodeId: at + 3,
      localName: 'body',
      nodeName: 'BODY',
      children: written === 'element' ? [{ backendNodeId: at + 4, localName: 'div', nodeName: 'DIV', children: [], ...(owned.sealed ? closedRoot : {}) }] : [],
      ...(written === 'bodyRoot' ? closedRoot : {}),
    };
    const head = { backendNodeId: at + 2, localName: 'head', nodeName: 'HEAD', children: [] };
    return { backendNodeId: at, localName: '', nodeName: '#document', children: [{ backendNodeId: at + 1, localName: 'html', nodeName: 'HTML', children: [head, body] }] };
  };

  const answer = (method: string, params: Record<string, unknown>, sessionId: string | undefined): unknown => {
    switch (method) {
      case 'Target.setAutoAttach': {
        /* As Chromium attaches them: each frame of another process whose
           nearest such frame above it is this session's, none for the
           page's own. */
        const above = sessionId === undefined ? undefined : frameOfSession(sessionId);
        if (sessionId !== undefined && !above) throw new Error('No session with given id');
        for (const remote of model.frames.filter((f) => f.remote && remoteAbove(f) === above)) {
          const event = { sessionId: sessionOf(remote), targetInfo: { targetId: remote.id, type: 'iframe', url: remote.attachedAt ?? remote.url, parentFrameId: remote.parentId } };
          for (const listener of listeners) listener({}, 'Target.attachedToTarget', event, sessionId ?? '');
        }
        return {};
      }
      case 'Page.enable':
        if (sessionId !== undefined && !frameOfSession(sessionId)) throw new Error('No session with given id');
        reporting.add(sessionId ?? '');
        return {};
      case 'Page.getFrameTree': {
        const root = sessionId === undefined ? frame(MAIN_FRAME)! : frameOfSession(sessionId);
        if (!root) throw new Error('No session with given id');
        return { frameTree: tree(root) };
      }
      case 'Page.getLayoutMetrics':
        return { cssLayoutViewport: { pageX: model.scroll!.x, pageY: model.scroll!.y, clientWidth: 800, clientHeight: 600 } };
      case 'DOM.getNodeForLocation': {
        const found = (model.nodeAt ?? (() => ({ frameId: MAIN_FRAME, localName: 'button' })))(Number(params.x) - model.scroll!.x, Number(params.y) - model.scroll!.y);
        if (!found) throw new Error('No node found at given location');
        const id = nodes.size + 1;
        nodes.set(id, found);
        return { backendNodeId: id, frameId: found.frameId };
      }
      case 'DOM.describeNode': {
        const focusedOwner = /^focused-owner:(.+)$/.exec(String(params.objectId ?? ''));
        if (focusedOwner) return { node: { localName: 'iframe', nodeName: 'IFRAME', frameId: heldByFocus(frame(focusedOwner[1])!) } };
        const listed = /^owner:(.*)$/.exec(String(params.objectId ?? ''));
        if (listed) return { node: listed[1] ? { localName: 'iframe', nodeName: 'IFRAME', frameId: listed[1] } : { localName: 'embed', nodeName: 'EMBED' } };
        const entry = /^(?:entry|focused):(.+):(\d+)$/.exec(String(params.objectId ?? ''));
        if (entry) return { node: { localName: 'input', nodeName: 'INPUT', backendNodeId: Number(entry[2]) } };
        // A frame's document: its closed shadow roots only with the whole tree, `pierce` set.
        const document = /^doc:(.+)$/.exec(String(params.objectId ?? ''));
        if (document) {
          const owned = frame(document[1])!;
          const described = describedDocument(owned);
          const whole = params.depth === -1 && params.pierce === true;
          const answered = { node: whole ? described : { ...described, children: [] } };
          if (whole && owned.described?.throws) throw new Error('Document needs to be requested first');
          return whole && owned.described?.ms ? new Promise((resolve) => setTimeout(() => resolve(answered), owned.described!.ms)) : answered;
        }
        // The element the focus stops on in a frame, at a closed-root level: its closed root, when it keeps one.
        const host = /^focus:(.+):(\d+)$/.exec(String(params.objectId ?? ''));
        if (host) {
          const [, frameId, level] = host;
          const owner = frame(frameId)!;
          if (!owner.closedRoots?.[Number(level)]) return { node: { localName: 'x-host', nodeName: 'X-HOST' } };
          const backendNodeId = 5000 + closedRoots.size;
          closedRoots.set(backendNodeId, { frame: owner, level: Number(level) });
          return { node: { localName: 'x-host', nodeName: 'X-HOST', shadowRoots: [{ nodeName: '#document-fragment', shadowRootType: 'closed', backendNodeId }] } };
        }
        if (Number(params.backendNodeId) >= 1000) {
          // A frame's owner element (DOM.getFrameOwner), with the address it names among its attributes.
          const owned = ownerOf(params.backendNodeId, sessionId);
          if (!owned) throw new Error('No node with given id found');
          const tag = owned.ownerTag ?? 'iframe';
          /* The frame's document when the owner's process holds it, as
             Chromium gives it at any depth: the whole tree with depth -1
             and `pierce` set, the document node alone otherwise. */
          const held = ['', 'about:blank'].includes(owned.url) ? firstDocumentOf(owned) : describedDocument(owned);
          const document = owned.remote ? {} : { contentDocument: params.depth === -1 && params.pierce === true ? held : { ...held, children: [] } };
          return { node: { localName: tag, nodeName: tag.toUpperCase(), frameId: owned.id, attributes: ['style', 'border:0', tag === 'object' ? 'data' : 'src', owned.src ?? owned.url], ...document } };
        }
        const node = nodes.get(Number(params.backendNodeId));
        if (!node) throw new Error('No node with given id found');
        return { node: { localName: node.localName, nodeName: node.localName.toUpperCase(), ...(node.ownsFrame ? { frameId: node.ownsFrame } : {}) } };
      }
      case 'DOM.resolveNode': {
        const backendNodeId = Number(params.backendNodeId);
        const world = `${sessionId ?? ''}/${String(params.executionContextId)}`;
        const into = frame(worlds.get(world));
        const root = closedRoots.get(backendNodeId);
        if (root) {
          if (into !== root.frame) throw new Error('Cannot find context with specified id');
          return { object: { type: 'object', subtype: 'node', objectId: `root:${root.frame.id}:${root.level}` } };
        }
        if (!into) throw new Error('Cannot find context with specified id');
        // The closed shadow root its document keeps, its own object in the world it is handed to.
        if (into.sealed && backendNodeId === sealedRoot(into)) return { object: { type: 'object', subtype: 'node', objectId: `closed:${into.id}@${world}` } };
        /* The element of a frame its document holds, and the closed shadow
           root in that frame's first document, which is of its origin. */
        const owned = model.frames[backendNodeId - 1000];
        if (backendNodeId >= 1000 && owned?.parentId === into.id) return { object: { type: 'object', subtype: 'node', objectId: `element:${owned.id}@${world}` } };
        const sealedFirst = model.frames.find((f) => sealedRoot(f) === backendNodeId && f.parentId === into.id && ['', 'about:blank'].includes(f.url));
        if (sealedFirst && (sealedFirst.firstDocument === 'bodyRoot' || sealedFirst.sealed)) return { object: { type: 'object', subtype: 'node', objectId: `closed:${sealedFirst.id}@${world}` } };
        throw new Error('No node with given id found');
      }
      case 'DOM.getFrameOwner': {
        /* As Chromium answers: a session finds only the frames of its own
           target, its frame and those inside it at any depth (the page's
           session every frame), and of those only the ones whose owner
           element its process holds; it finds a frame outside them no more
           than one that is gone, and one inside them whose owner another
           process holds (its own frame's among them) belongs to another
           target. */
        const root = sessionId === undefined ? frame(MAIN_FRAME) : frameOfSession(sessionId);
        if (!root) throw new Error('No session with given id');
        const owned = frame(params.frameId);
        let inTarget = false;
        for (let at = owned; at && !inTarget; at = frame(at.parentId)) inTarget = at === root;
        if (!owned || owned.gone || !inTarget) throw new Error('Frame with the given id was not found.');
        if (owned.unplaced || ownerProcess(owned) !== frameOfSession(sessionId)) throw new Error('Frame with the given id does not belong to the target.');
        return { backendNodeId: 1000 + model.frames.indexOf(owned) };
      }
      case 'DOM.getBoxModel': {
        const owned = ownerOf(params.backendNodeId, sessionId);
        if (!owned) throw new Error('Could not find node with given id');
        if (!owned.owner) throw new Error('Could not compute box model.');
        return { model: { content: owned.owner.quad ?? quad(owned.owner.content), border: quad(owned.owner.border) } };
      }
      case 'Page.createIsolatedWorld': {
        const target = frame(params.frameId);
        if (!target || target.gone) throw new Error('No frame for given id found');
        const id = nextWorld++;
        worlds.set(`${sessionId ?? ''}/${id}`, target.id);
        return { executionContextId: id };
      }
      case 'Runtime.evaluate':
      case 'Runtime.callFunctionOn': {
        const context = method === 'Runtime.evaluate' ? params.contextId : params.executionContextId;
        const world = `${sessionId ?? ''}/${String(context)}`;
        let target = frame(worlds.get(world));
        if (!target) throw new Error('Cannot find context with specified id');
        const expression = String(method === 'Runtime.evaluate' ? params.expression : params.functionDeclaration);
        /* Read from the document, or from inside the closed root at `level`
           the debugger handed the world first, or, through the element of a
           frame at '' the world's document holds, from that frame's first
           document; with the closed root the document keeps, when the
           debugger hands it after that. */
        let level = -1;
        let handed: string[] = [];
        if (method === 'Runtime.callFunctionOn') {
          const [from, ...rest] = params.arguments as Array<{ objectId?: string }>;
          const owner = /^element:(.+)@(.+)$/.exec(from?.objectId ?? '');
          if (owner) {
            if (owner[2] !== world || !expression.includes('contentDocument')) throw new Error('Argument should belong to the same JavaScript world as target object');
            target = frame(owner[1])!;
            if (target.firstDocumentUnreachable) return { exceptionDetails: { text: "Uncaught Error: the frame's document can't be reached" }, result: { type: 'object', subtype: 'error' } };
          } else if (from?.objectId !== undefined) {
            const root = /^root:(.+):(\d+)$/.exec(from.objectId);
            if (!root || root[1] !== target.id) throw new Error('Argument should belong to the same JavaScript world as target object');
            level = Number(root[2]);
          }
          handed = rest.map(({ objectId }) => {
            if (!objectId?.endsWith(`@${world}`)) throw new Error('Argument should belong to the same JavaScript world as target object');
            return objectId;
          });
        }
        if (target.hangs) return new Promise(() => {});
        if (target.throws) return { exceptionDetails: { text: 'Uncaught' }, result: { type: 'object', subtype: 'error' } };
        const unsealed = handed.includes(`closed:${target.id}@${world}`);
        const sealed = unsealed ? target.sealed ?? {} : {};
        /* The main frame's document holds the focus on a frame owner when the page says one has it. */
        const onOwner = target.id === MAIN_FRAME && model.focusedOwnerOf ? { ...FOCUS_NONE, otherSite: true } : undefined;
        const focus = (level < 0 ? target.focus ?? onOwner : target.closedRoots?.[level]) ?? FOCUS_NONE;
        const node = (objectId: string | null) => (objectId
          ? { result: { type: 'object', subtype: 'node', objectId } }
          : { result: { type: 'object', subtype: 'null', value: null } });
        const focusedOwner = focus.otherSite && heldByFocus(target) ? `focused-owner:${target.id}` : null;
        if (expression.includes('"kind":"focusedFrame"')) return node(focusedOwner);
        if (expression.includes('"kind":"focusedElement"')) return node(focus.sealed ? `focus:${target.id}:${level + 1}` : null);
        if (expression.includes('"kind":"focusedEntry"')) return node(target.entry === undefined ? null : `entry:${target.id}:${target.entry}`);
        if (expression.includes('"kind":"focusedNode"')) return node(target.focused === undefined ? null : `focused:${target.id}:${target.focused}`);
        if (expression.includes('"kind":"focusedSecret"')) return { result: { type: 'object', value: focus } };
        if (expression.includes('"kind":"focusedOwner"')) {
          if (target.focusInFrame !== undefined) return node(`owner:${target.focusInFrame}`);
          return node(focusedOwner);
        }
        if (expression.includes('"kind":"focusedFrameOwner"')) return node(target.focusInFrame === undefined ? null : `owner:${target.focusInFrame}`);
        const owner = /\{"kind":"frameOwner","path":(\[[\d,]*\]),"url":("(?:[^"\\]|\\.)*")\}/.exec(expression);
        if (owner) {
          const [path, url] = [owner[1], JSON.parse(owner[2]) as string];
          // The world compares addresses without their fragment, as a same-document change moves it.
          const held = model.frames.find((f) => JSON.stringify(f.path) === path && f.url.split('#')[0] === url.split('#')[0]);
          return node(held ? `owner:${held.frameless ? '' : held.id}` : null);
        }
        if (expression.includes('"kind":"frameSecret"')) {
          return { result: { type: 'object', value: sealed.holds === true ? true : target.holds ?? false } };
        }
        if (expression.includes('"kind":"holdsPrivateField"')) return { result: { type: 'object', value: target.privateField === true || sealed.field === true } };
        if (expression.includes('"kind":"focusedTyping"')) return { result: { type: 'object', value: { cardNamed: target.cardNamed === true, inControl: target.inControl === true } } };
        /* What the world's search finds: the document's, then what the closed root it was handed holds. */
        const found = (): FoundSecrets => {
          const own = { ...SECRETS_NONE, ...target.secrets };
          const inside = { ...SECRETS_NONE, ...sealed.secrets };
          return {
            secrets: [...own.secrets, ...inside.secrets],
            paymentFrames: [...own.paymentFrames, ...inside.paymentFrames],
            otherSiteFrames: [...own.otherSiteFrames, ...inside.otherSiteFrames],
            mirroredFrames: [...own.mirroredFrames, ...inside.mirroredFrames],
            owners: own.owners + inside.owners,
            viewport: target.secrets?.viewport ?? (target.owner ? { width: target.owner.content.width, height: target.owner.content.height } : SECRETS_NONE.viewport),
          };
        };
        if (expression.includes('"kind":"secretBoxes"')) return { result: { type: 'object', value: found() } };
        if (expression.includes('"kind":"holdsMaskedField"')) {
          const { secrets, paymentFrames } = found();
          return { result: { type: 'object', value: target.cardField === true || sealed.cardField === true || secrets.length > 0 || paymentFrames.length > 0 } };
        }
        if (expression.includes('"kind":"document"')) return node(`doc:${target.id}`);
        if (expression.includes('"kind":"viewport"')) return { result: { type: 'object', value: found().viewport } };
        const point = /\{"kind":"(pressedAt|frameOwnerAt)","x":(-?[\d.e+-]+),"y":(-?[\d.e+-]+)\}/.exec(expression);
        if (point?.[1] === 'pressedAt') return { result: { type: 'object', value: target.pressedAt?.(Number(point[2]), Number(point[3])) ?? null } };
        if (point?.[1] === 'frameOwnerAt') return node(`owner:${target.frameUnderPoint ?? ''}`);
        return { exceptionDetails: { text: 'Uncaught' }, result: { type: 'object', subtype: 'error' } };
      }
      default:
        return {};
    }
  };

  const dbg: FakeCdpDebugger = {
    page: model,
    sent: [],
    attaches: 0,
    detaches: 0,
    attach: vi.fn(() => {
      attached = true;
      dbg.attaches += 1;
    }),
    detach: vi.fn(() => {
      attached = false;
      reporting.clear();
      dbg.detaches += 1;
    }),
    isAttached: () => attached,
    /* A plain function, so a test can spy on it and still call it. */
    sendCommand: async (method: string, params: Record<string, unknown> = {}, sessionId?: string) => {
      if (!attached) throw new Error('not attached');
      dbg.sent.push([method, params, sessionId]);
      return answer(method, params, sessionId);
    },
    on: (_event: 'message', listener: Listener) => {
      listeners.push(listener);
      return dbg;
    },
    removeListener: (_event: 'message', listener: Listener) => {
      listeners.splice(listeners.indexOf(listener), 1);
      return dbg;
    },
    moveWithin: (id: string, url: string) => {
      const moved = frame(id);
      if (!moved) throw new Error(`no frame ${id}`);
      moved.url = url;
      // A frame's own process reports it: its own session, the nearest frame of another process above it, or the page's.
      const holder = moved.remote ? moved : remoteAbove(moved);
      const sessionId = holder ? sessionOf(holder) : '';
      if (!attached || !reporting.has(sessionId)) return;
      for (const listener of [...listeners]) listener({}, 'Page.navigatedWithinDocument', { frameId: id, url, navigationType: 'historyApi' }, sessionId);
    },
  };
  return dbg;
}

/** The commands of one method the fake was sent, with their session. */
export const sentOf = (dbg: FakeCdpDebugger, method: string) => dbg.sent.filter(([m]) => m === method).map(([, params, sessionId]) => ({ params, sessionId }));

/** How the fake answers the commands it is sent once a mouse button went
    down (answerAfterPress). */
export interface AfterPress {
  /** The commands this answers, by method, parameters and session. */
  match: (method: string, params: Record<string, unknown> | undefined, sessionId: string | undefined) => boolean;
  /** 'held': the command never reaches the page and gets no answer, as on
      the session of a frame that loads another page, until that page
      commits. 'dropped': it reaches the page and gets no answer, as
      Chromium drops the answer to an input event a frame gets while it
      swaps in another site's page. A number: it reaches the page and gets
      its answer after that many milliseconds, as on a page whose main
      thread stalls. */
  answer: 'held' | 'dropped' | number;
  /** The first matching command this answers, counting from 1 (1 by default). */
  from?: number;
  /** Whether this answers that one command alone, rather than each one from it on. */
  once?: boolean;
}

/** Answers the commands `dbg` is sent after its first mouse press as the
    AfterPress says, and passes every other one through. It returns a count
    of the commands it has answered so far. */
export function answerAfterPress(dbg: FakeCdpDebugger, { match, answer, from = 1, once = false }: AfterPress): { count: number } {
  const send = dbg.sendCommand;
  const answered = { count: 0 };
  let pressed = false;
  let matched = 0;
  dbg.sendCommand = vi.fn(async (method: string, params?: Record<string, unknown>, sessionId?: string) => {
    if (method === 'Input.dispatchMouseEvent' && params?.type === 'mousePressed') pressed = true;
    else if (pressed && match(method, params, sessionId) && ++matched >= from && !(once && answered.count > 0)) {
      answered.count += 1;
      if (answer === 'held') return new Promise(() => {});
      if (answer === 'dropped') {
        void send(method, params, sessionId);
        return new Promise(() => {});
      }
      await new Promise((resolve) => setTimeout(resolve, answer));
    }
    return send(method, params, sessionId);
  });
  return answered;
}
