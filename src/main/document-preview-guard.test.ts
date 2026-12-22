import { EventEmitter } from 'events';
import { describe, expect, it, vi } from 'vitest';

import { PREVIEW_FRAME_NAME, PROJECT_HTML_PREVIEW_FRAME_NAME } from '../shared/document-preview';
import { DISPOSED, disposedFrame as disposedFrameWithId } from './__fixtures__/guarded-frames';
import { guardDocumentPreviewFrames, type FrameNavigation, type GuardedFrame } from './document-preview-guard';

const openExternal = vi.hoisted(() => vi.fn());

/* The guard imports nothing from Electron today. The mock keeps it that way
   observable: a guard that started sending URLs to the OS browser would call
   this. */
vi.mock('electron', () => ({ shell: { openExternal } }));

const SERVER = 'http://127.0.0.1:26866';

interface FakeFrame extends GuardedFrame {
  name: string;
  url: string;
}

/* What a test sets on a fake frame; the rest takes the defaults below. */
interface FakeFrameInit {
  name?: string;
  url?: string;
  parent?: GuardedFrame | null;
}

let nextFrameId = 1;

function frame(init: FakeFrameInit = {}): FakeFrame {
  return { frameTreeNodeId: nextFrameId++, name: init.name ?? '', url: init.url ?? '', parent: init.parent ?? null };
}

const disposedFrame = (): GuardedFrame => disposedFrameWithId(nextFrameId++);

function setup() {
  const contents = new EventEmitter();
  guardDocumentPreviewFrames(contents);
  const create = (created: GuardedFrame | null) => contents.emit('frame-created', {}, { frame: created });
  /* Emits will-frame-navigate and reports whether the guard cancelled it. */
  const navigate = (init: Omit<FrameNavigation, 'preventDefault'>): boolean => {
    const preventDefault = vi.fn();
    contents.emit('will-frame-navigate', { ...init, preventDefault });
    return preventDefault.mock.calls.length > 0;
  };
  /* Creates a preview frame under `parent` the way the renderer mounts one:
     named at creation, then committed at about:srcdoc. */
  const preview = (parent: GuardedFrame): FakeFrame => {
    const created = frame({ name: PREVIEW_FRAME_NAME, parent });
    create(created);
    created.url = 'about:srcdoc';
    return created;
  };
  return { create, navigate, preview };
}

/* Whether the guard holds `initiator` as the preview frame or inside it: a
   main-frame navigation it starts is then cancelled. */
function startsHeld(navigate: ReturnType<typeof setup>['navigate'], initiator: GuardedFrame): boolean {
  return navigate({ url: `${SERVER}/x`, isMainFrame: true, frame: frame(), initiator });
}

describe('the preview mark', () => {
  it('marks the frame created with the preview name, and keeps it after a rename', () => {
    const { navigate, preview } = setup();
    const marked = preview(frame({ url: 'file:///app/index.html' }));
    expect(startsHeld(navigate, marked)).toBe(true);
    marked.name = 'renamed';
    expect(startsHeld(navigate, marked)).toBe(true);
  });

  it('marks only at creation, so a frame that takes the preview name later is not held', () => {
    const { navigate, create } = setup();
    const other = frame({ url: 'about:srcdoc' });
    create(other);
    other.name = PREVIEW_FRAME_NAME;

    expect(startsHeld(navigate, other)).toBe(false);
  });

  it('marks a frame whose name it cannot read at creation', () => {
    const { navigate, create } = setup();
    const unreadable = disposedFrame();
    create(unreadable);

    expect(startsHeld(navigate, { ...frame(), frameTreeNodeId: unreadable.frameTreeNodeId })).toBe(true);
  });

  it('ignores a frame-created event that carries no frame', () => {
    const { navigate, create } = setup();
    expect(() => create(null)).not.toThrow();
    expect(startsHeld(navigate, frame())).toBe(false);
  });
});

describe('the project HTML preview mark', () => {
  function mayRead(parent: (main: GuardedFrame) => GuardedFrame): boolean {
    const contents = new EventEmitter();
    const guard = guardDocumentPreviewFrames(contents);
    const main = frame({ url: 'file:///app/index.html' });
    const created = frame({ name: PROJECT_HTML_PREVIEW_FRAME_NAME, parent: parent(main) });
    contents.emit('frame-created', {}, { frame: created });
    return guard.mayReadPreviewAssets(created);
  }

  it('marks a frame with the name directly under the main frame', () => {
    expect(mayRead((main) => main)).toBe(true);
  });

  it('does not mark a frame with the name nested deeper', () => {
    expect(mayRead((main) => frame({ parent: main }))).toBe(false);
  });
});

describe('the subframe navigation guard', () => {
  it.each(['about:srcdoc', 'about:srcdoc#section-2'])('cancels a subframe navigation from %s', (current) => {
    const { navigate } = setup();
    expect(navigate({ url: `${SERVER}/api/v1/x`, isMainFrame: false, frame: frame({ url: current }) })).toBe(true);
  });

  it('cancels a subframe navigation whose frame is null', () => {
    const { navigate } = setup();
    expect(navigate({ url: 'https://example.com/', isMainFrame: false, frame: null })).toBe(true);
  });

  it('cancels a subframe navigation whose frame address cannot be read', () => {
    const { navigate } = setup();
    expect(navigate({ url: 'https://example.com/', isMainFrame: false, frame: disposedFrame() })).toBe(true);
  });

  it('cancels a renamed preview frame without reading its name', () => {
    const { navigate, preview } = setup();
    const created = preview(frame());
    let nameReads = 0;
    const renamed: GuardedFrame = {
      frameTreeNodeId: created.frameTreeNodeId,
      url: created.url,
      parent: created.parent,
      get name() { nameReads += 1; return 'renamed'; },
    };

    expect(navigate({ url: `${SERVER}/`, isMainFrame: false, frame: renamed })).toBe(true);
    expect(nameReads).toBe(0);
  });

  it('cancels a frame nested in the preview frame that is still on its initial empty document', () => {
    const { navigate, preview } = setup();
    const nested = frame({ parent: preview(frame()) });
    expect(navigate({ url: 'https://example.com/', isMainFrame: false, frame: nested })).toBe(true);
  });

  /* Electron reports no about: navigation today, so this pins the guard's
     answer for a later Electron that does. */
  it('would let the parent replace a srcdoc frame\'s document if Electron reported it', () => {
    const { navigate, preview } = setup();
    expect(navigate({ url: 'about:srcdoc', isMainFrame: false, frame: frame({ url: 'about:srcdoc' }) })).toBe(false);
    expect(navigate({ url: 'about:srcdoc', isMainFrame: false, frame: preview(frame()) })).toBe(false);
  });

  it('cancels a srcdoc frame directly under the main window, such as a comparison pane or the visual editor', () => {
    const { create, navigate } = setup();
    const main = frame({ url: 'file:///app/index.html' });
    const pane = frame({ parent: main, url: 'about:srcdoc' });
    for (const created of [main, pane]) create(created);

    expect(navigate({ url: `${SERVER}/api/v1/x`, isMainFrame: false, frame: pane })).toBe(true);
  });

  it('lets a srcdoc frame inside a page loaded by URL, such as Code mode\'s preview, navigate, and that page too', () => {
    const { create, navigate } = setup();
    const main = frame({ url: 'file:///app/index.html' });
    const devApp = frame({ parent: main, url: 'http://127.0.0.1:4173/' });
    const child = frame({ parent: devApp, url: 'about:srcdoc' });
    for (const created of [main, devApp, child]) create(created);

    expect(navigate({ url: 'http://127.0.0.1:4173/page2', isMainFrame: false, frame: child })).toBe(false);
    expect(navigate({ url: 'http://127.0.0.1:4173/about', isMainFrame: false, frame: devApp })).toBe(false);
  });

  it('lets a srcdoc frame inside another srcdoc frame of the main window navigate', () => {
    const { create, navigate } = setup();
    const main = frame({ url: 'file:///app/index.html' });
    const pane = frame({ parent: main, url: 'about:srcdoc' });
    const inner = frame({ parent: pane, url: 'about:srcdoc' });
    for (const created of [main, pane, inner]) create(created);

    expect(navigate({ url: 'https://example.com/', isMainFrame: false, frame: inner })).toBe(false);
  });

  it('cancels a srcdoc frame two levels inside the preview frame, by the mark', () => {
    const { create, navigate, preview } = setup();
    const main = frame({ url: 'file:///app/index.html' });
    create(main);
    const outer = frame({ parent: preview(main), url: 'about:srcdoc' });
    const inner = frame({ parent: outer, url: 'about:srcdoc' });
    for (const created of [outer, inner]) create(created);

    expect(navigate({ url: 'https://example.com/', isMainFrame: false, frame: inner })).toBe(true);
  });

  it('cancels a srcdoc frame whose parent chain it cannot read', () => {
    const { navigate } = setup();
    const child: GuardedFrame = {
      frameTreeNodeId: nextFrameId++,
      name: '',
      url: 'about:srcdoc',
      parent: disposedFrame(),
    };

    expect(navigate({ url: 'https://example.com/', isMainFrame: false, frame: child })).toBe(true);
  });

  it('cancels a navigation the preview frame or a frame inside it starts, whatever frame it targets', () => {
    const { create, navigate, preview } = setup();
    const main = frame({ url: 'file:///app/index.html' });
    create(main);
    const started = preview(main);
    const nested = frame({ parent: started });
    const sibling = frame({ parent: main, url: 'http://localhost:5173/' });
    for (const created of [nested, sibling]) create(created);

    expect(navigate({ url: `${SERVER}/api/v1/conversations`, isMainFrame: false, frame: sibling, initiator: started })).toBe(true);
    expect(navigate({ url: 'https://example.com/', isMainFrame: true, frame: main, initiator: started })).toBe(true);
    expect(navigate({ url: 'https://example.com/', isMainFrame: true, frame: main, initiator: nested })).toBe(true);
  });

  it('lets a navigation another frame starts through, as before', () => {
    const { create, navigate, preview } = setup();
    const main = frame({ url: 'file:///app/index.html' });
    create(main);
    preview(main);
    const sibling = frame({ parent: main, url: 'http://localhost:5173/' });
    create(sibling);

    expect(navigate({ url: `${SERVER}/api/v1/conversations`, isMainFrame: false, frame: sibling, initiator: main })).toBe(false);
    expect(navigate({ url: 'https://example.com/', isMainFrame: true, frame: main, initiator: main })).toBe(false);
    expect(navigate({ url: 'https://example.com/', isMainFrame: true, frame: main, initiator: null })).toBe(false);
  });

  it('cancels a navigation whose initiator\'s frame chain it cannot read', () => {
    const { navigate } = setup();
    expect(navigate({ url: 'https://example.com/', isMainFrame: true, frame: frame(), initiator: disposedFrame() })).toBe(true);
  });

  it('cancels a navigation whose initiator it cannot read at all', () => {
    const contents = new EventEmitter();
    guardDocumentPreviewFrames(contents);
    const preventDefault = vi.fn();
    /* Emitted directly: a spread would read the getter in the test. */
    contents.emit('will-frame-navigate', {
      url: 'https://example.com/',
      isMainFrame: true,
      frame: frame(),
      get initiator(): GuardedFrame | null { throw new Error(DISPOSED); },
      preventDefault,
    });
    expect(preventDefault).toHaveBeenCalled();
  });

  it.each([
    ['an HTML viewer frame at the server', `${SERVER}/api/v1/artifacts/drafts/local/a1/index.html`],
    ['a frame still on its initial empty document', ''],
  ])('lets %s navigate', (_label, current) => {
    const { navigate } = setup();
    expect(navigate({ url: `${SERVER}/api/v1/artifacts/drafts/local/a1/next.html`, isMainFrame: false, frame: frame({ url: current }) })).toBe(false);
  });

  it.each([
    ['a dev-server reload', 'http://localhost:5173/', 'http://localhost:5173/'],
    ['a packaged self reload', 'file:///app/index.html', 'file:///app/index.html'],
    ['an external link', 'https://example.com/', 'file:///app/index.html'],
  ])('leaves %s of the main frame to the main window guard', (_label, url, current) => {
    const { navigate } = setup();
    expect(navigate({ url, isMainFrame: true, frame: frame({ url: current }) })).toBe(false);
    expect(navigate({ url, isMainFrame: true, frame: null })).toBe(false);
  });

  it('opens nothing in the OS browser for a cancelled navigation', () => {
    const { navigate, preview } = setup();
    expect(navigate({ url: 'https://example.com/', isMainFrame: false, frame: preview(frame()) })).toBe(true);
    expect(navigate({ url: 'https://example.com/', isMainFrame: false, frame: null })).toBe(true);

    expect(openExternal).not.toHaveBeenCalled();
  });
});
