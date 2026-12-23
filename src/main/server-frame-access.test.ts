import { EventEmitter } from 'events';
import { describe, expect, it } from 'vitest';

import { PROJECT_HTML_PREVIEW_FRAME_NAME } from '../shared/document-preview';
import { disposedFrame as disposedFrameWithId } from './__fixtures__/guarded-frames';
import { guardDocumentPreviewFrames, type GuardedFrame } from './document-preview-guard';
import { createServerFrameAccess, type FrameAccess } from './server-frame-access';

const SERVER = 'http://127.0.0.1:26866';
const MAIN_ID = 1;
const WIDGET_ID = 2;
const DRAFT = `${SERVER}/api/v1/artifacts/drafts/local/a1/index.html`;

let nextFrameId = 1;

function frame(parent: GuardedFrame | null, name = ''): GuardedFrame {
  return { frameTreeNodeId: nextFrameId++, name, url: '', parent };
}

const disposedFrame = (): GuardedFrame => disposedFrameWithId(nextFrameId++);

function setup({ projectPreview = new Set<GuardedFrame>() } = {}) {
  let n = 0;
  const access = createServerFrameAccess({
    inProjectHtmlPreview: (f) => projectPreview.has(f),
    newName: () => `name-${++n}`,
  });
  const windows = new Map<number, EventEmitter & { id: number }>();
  const tops = new Map<number, GuardedFrame>();
  for (const id of [MAIN_ID, WIDGET_ID]) {
    const contents = Object.assign(new EventEmitter(), { id });
    access.attachShellWindow(contents);
    windows.set(id, contents);
    tops.set(id, frame(null));
  }
  const top = (id = MAIN_ID) => tops.get(id)!;
  /* Creates a frame in the window, where the frame access sees it. */
  const create = (parent: GuardedFrame, name = '', windowId = MAIN_ID): GuardedFrame => {
    const created = frame(parent, name);
    windows.get(windowId)!.emit('frame-created', {}, { frame: created });
    return created;
  };
  /* Registers `url` from the window's top-level frame and mounts a frame with the name. */
  const mount = (url: string, windowId = MAIN_ID): GuardedFrame => {
    const name = access.registerFrame(windowId, top(windowId), url);
    expect(name).toBeTruthy();
    return create(top(windowId), name ?? '', windowId);
  };
  const destroy = (id: number) => windows.get(id)!.emit('destroyed');
  return { access, top, create, mount, destroy };
}

/* Whether the access lets `method` reach `path` on the server. */
function lets(access: FrameAccess, method: string, path: string): boolean {
  return access.kind === 'shell' || (access.kind === 'scoped' && access.allows(method, new URL(`${SERVER}${path}`)));
}

describe('what a frame may do', () => {
  it("gives a shell window's top-level frame everything, the widget window's too", () => {
    const { access, top } = setup();
    expect(access.accessFor(top(MAIN_ID), MAIN_ID).kind).toBe('shell');
    expect(access.accessFor(top(WIDGET_ID), WIDGET_ID).kind).toBe('shell');
  });

  it("refuses a top-level frame of contents the shell never attached, or once its window is gone", () => {
    const { access, top, destroy } = setup();
    expect(access.accessFor(frame(null), 99).kind).toBe('refused');
    expect(access.accessFor(top(), undefined).kind).toBe('refused');
    destroy(WIDGET_ID);
    expect(access.accessFor(top(WIDGET_ID), WIDGET_ID).kind).toBe('refused');
  });

  it('refuses any frame inside a window that the shell did not register', () => {
    const { access, top, create } = setup();
    const sub = create(top());
    expect(access.accessFor(sub, MAIN_ID).kind).toBe('refused');
    expect(access.accessFor(create(sub), MAIN_ID).kind).toBe('refused');
  });

  it('refuses a request with no frame, as a service or shared worker sends', () => {
    const { access } = setup();
    expect(access.accessFor(null, undefined).kind).toBe('refused');
    expect(access.accessFor(undefined, MAIN_ID).kind).toBe('refused');
  });

  it('refuses a frame it cannot read', () => {
    const { access } = setup();
    expect(access.accessFor(disposedFrame(), MAIN_ID).kind).toBe('refused');
    expect(access.accessFor(frame(disposedFrame()), MAIN_ID).kind).toBe('refused');
  });

  it('lets the project HTML preview frame read the project preview-asset route only', () => {
    const projectPreview = new Set<GuardedFrame>();
    const { access, top, create } = setup({ projectPreview });
    const preview = create(top());
    projectPreview.add(preview);
    const granted = access.accessFor(preview, MAIN_ID);
    expect(lets(granted, 'GET', '/api/v1/projects/preview-asset/t1/report.html')).toBe(true);
    expect(lets(granted, 'POST', '/api/v1/projects/preview-asset/t1/report.html')).toBe(false);
    expect(lets(granted, 'GET', '/api/v1/projects/acme/files')).toBe(false);
  });
});

describe('a frame that takes the project preview name', () => {
  const ASSET = '/api/v1/projects/preview-asset/t1/report.html';

  /* The real guard and frame access on one window, as app.ts wires them. */
  function wire() {
    const contents = Object.assign(new EventEmitter(), { id: MAIN_ID });
    const guard = guardDocumentPreviewFrames(contents);
    const access = createServerFrameAccess({ inProjectHtmlPreview: (f) => guard.mayReadPreviewAssets(f) });
    access.attachShellWindow(contents);
    const top = frame(null);
    const create = (parent: GuardedFrame, name = ''): GuardedFrame => {
      const created = frame(parent, name);
      contents.emit('frame-created', {}, { frame: created });
      return created;
    };
    return { access, top, create };
  }

  it('reads preview assets directly under the top-level frame', () => {
    const { access, top, create } = wire();
    const preview = create(top, PROJECT_HTML_PREVIEW_FRAME_NAME);
    expect(lets(access.accessFor(preview, MAIN_ID), 'GET', ASSET)).toBe(true);
  });

  it('is refused preview assets when nested under an unregistered frame', () => {
    const { access, top, create } = wire();
    const nested = create(create(top), PROJECT_HTML_PREVIEW_FRAME_NAME);
    expect(lets(access.accessFor(nested, MAIN_ID), 'GET', ASSET)).toBe(false);
  });
});

describe('a registered artifact frame', () => {
  it("reads its own draft and its own revisions' files, and nothing else", () => {
    const { access, mount } = setup();
    const granted = access.accessFor(mount(DRAFT), MAIN_ID);
    expect(lets(granted, 'GET', '/api/v1/artifacts/drafts/local/a1/index.html')).toBe(true);
    expect(lets(granted, 'HEAD', '/api/v1/artifacts/drafts/local/a1/assets/app.js')).toBe(true);
    expect(lets(granted, 'GET', '/api/v1/artifacts/workspace/local/a1/revisions/r1/files/logo.png')).toBe(true);
    expect(lets(granted, 'POST', '/api/v1/artifacts/drafts/local/a1/link')).toBe(false);
    expect(lets(granted, 'GET', '/api/v1/artifacts/drafts/local/a2/index.html')).toBe(false);
    expect(lets(granted, 'GET', '/api/v1/artifacts/drafts/other/a1/index.html')).toBe(false);
    expect(lets(granted, 'GET', '/api/v1/artifacts/workspace/local/a2/revisions/r1/files/logo.png')).toBe(false);
    expect(lets(granted, 'GET', '/api/v1/artifacts/workspace/local/a1/revisions/r1/content')).toBe(false);
    expect(lets(granted, 'GET', '/api/v1/conversations')).toBe(false);
  });

  it.each([
    '/api/v1/artifacts/drafts/local/a1/..%2Fa2/index.html',
    '/api/v1/artifacts/drafts/local/a1/..%5Ca2/index.html',
    '/api/v1/artifacts/drafts/local/a1/%2E%2E/a2/index.html',
  ])('refuses an escaped separator the server would decode: %s', (path) => {
    const { access, mount } = setup();
    expect(lets(access.accessFor(mount(DRAFT), MAIN_ID), 'GET', path)).toBe(false);
  });

  it('refuses a dot segment the URL parser resolves out of the draft', () => {
    const { access, mount } = setup();
    expect(lets(access.accessFor(mount(DRAFT), MAIN_ID), 'GET', '/api/v1/artifacts/drafts/local/a1/../a2/index.html')).toBe(false);
  });

  it('reads the folder its mounted page is served from', () => {
    const { access, mount } = setup();
    const served = access.accessFor(mount(`${SERVER}/api/v1/artifacts/serve/acme/report/index.html`), MAIN_ID);
    expect(lets(served, 'GET', '/api/v1/artifacts/serve/acme/report/style.css')).toBe(true);
    expect(lets(served, 'GET', '/api/v1/artifacts/serve/acme/other/index.html')).toBe(false);
    const snapshot = access.accessFor(mount(`${SERVER}/api/v1/artifacts/preview-asset/t1/index.html`), MAIN_ID);
    expect(lets(snapshot, 'GET', '/api/v1/artifacts/preview-asset/t1/a.png')).toBe(true);
    expect(lets(snapshot, 'GET', '/api/v1/artifacts/preview-asset/t2/a.png')).toBe(false);
  });

  it('sends anything to its own proxy prefix only', () => {
    const { access, mount } = setup();
    const app = access.accessFor(mount(`${SERVER}/api/v1/artifacts/proxy/p1/`), MAIN_ID);
    expect(lets(app, 'POST', '/api/v1/artifacts/proxy/p1/api/items')).toBe(true);
    expect(lets(app, 'DELETE', '/api/v1/artifacts/proxy/p1/api/items/3')).toBe(true);
    expect(lets(app, 'GET', '/api/v1/artifacts/proxy/p2/')).toBe(false);
  });

  it('passes its access to every frame inside it', () => {
    const { access, mount, create } = setup();
    const inner = create(create(mount(DRAFT)));
    expect(lets(access.accessFor(inner, MAIN_ID), 'GET', '/api/v1/artifacts/drafts/local/a1/_anton_pdf/viewer.html')).toBe(true);
  });

  it('keeps its access after it renames itself', () => {
    const { access, mount } = setup();
    const mounted = mount(DRAFT) as { name: string } & GuardedFrame;
    mounted.name = 'renamed';
    expect(access.accessFor(mounted, MAIN_ID).kind).toBe('scoped');
  });

  it('gives the name to every frame the shell mounts with it, directly under its top-level frame', () => {
    const { access, top, create } = setup();
    const name = access.registerFrame(MAIN_ID, top(), DRAFT) ?? '';
    const first = create(top(), name);
    const again = create(top(), name);
    expect(access.accessFor(first, MAIN_ID).kind).toBe('scoped');
    expect(access.accessFor(again, MAIN_ID).kind).toBe('scoped');
  });

  it('gives nothing to a frame deeper down, or in another window, that takes the name', () => {
    const { access, top, create } = setup();
    const name = access.registerFrame(MAIN_ID, top(), DRAFT) ?? '';
    const page = create(top());
    expect(access.accessFor(create(page, name), MAIN_ID).kind).toBe('refused');
    expect(access.accessFor(create(top(WIDGET_ID), name, WIDGET_ID), WIDGET_ID).kind).toBe('refused');
  });

  it('forgets the window\'s registrations when the window is gone', () => {
    const { access, top, create, destroy } = setup();
    const name = access.registerFrame(WIDGET_ID, top(WIDGET_ID), DRAFT) ?? '';
    const mounted = create(top(WIDGET_ID), name, WIDGET_ID);
    destroy(WIDGET_ID);
    expect(access.accessFor(mounted, WIDGET_ID).kind).toBe('refused');
  });
});

describe('registration', () => {
  it('names a frame for a widget window too', () => {
    const { access, mount } = setup();
    expect(access.accessFor(mount(DRAFT, WIDGET_ID), WIDGET_ID).kind).toBe('scoped');
  });

  it.each([
    ['a URL that names no artifact route', `${SERVER}/api/v1/conversations`],
    ['a published app', 'https://apps.example.com/_t/credential/'],
    ['a draft URL with an escaped slash', `${SERVER}/api/v1/artifacts/drafts/local%2Fa1/x/index.html`],
    ['a draft URL with no artifact', `${SERVER}/api/v1/artifacts/drafts/local/`],
    ['text that is not a URL', 'not a url'],
    ['a value that is not a string', 42],
  ])('names nothing for %s', (_label, url) => {
    const { access, top } = setup();
    expect(access.registerFrame(MAIN_ID, top(), url)).toBeNull();
  });

  it('names nothing for contents the shell never attached, or for a frame below the top', () => {
    const { access, top, create } = setup();
    expect(access.registerFrame(99, frame(null), DRAFT)).toBeNull();
    expect(access.registerFrame(MAIN_ID, create(top()), DRAFT)).toBeNull();
    expect(access.registerFrame(MAIN_ID, null, DRAFT)).toBeNull();
    expect(access.registerFrame(MAIN_ID, disposedFrame(), DRAFT)).toBeNull();
  });

  it('keeps one random name per artifact and window', () => {
    const access = createServerFrameAccess({ inProjectHtmlPreview: () => false });
    for (const id of [MAIN_ID, WIDGET_ID]) access.attachShellWindow(Object.assign(new EventEmitter(), { id }));
    const first = access.registerFrame(MAIN_ID, frame(null), DRAFT);
    expect(first).toMatch(/^cowork-artifact-frame-[0-9a-f]{32}$/);
    expect(access.registerFrame(MAIN_ID, frame(null), `${SERVER}/api/v1/artifacts/drafts/local/a1/pages/two.html`)).toBe(first);
    expect(access.registerFrame(MAIN_ID, frame(null), `${SERVER}/api/v1/artifacts/drafts/local/a2/index.html`)).not.toBe(first);
    expect(access.registerFrame(WIDGET_ID, frame(null), DRAFT)).not.toBe(first);
  });
});
