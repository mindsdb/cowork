// The loader the artifact viewer and the inline chat card (ENG-4684) share.
// The viewer's draft-preview suites drive it end to end through the frame;
// this pins each branch's answer directly, without a viewer around it.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mountArtifactPreview = vi.fn();
const createDraftLink = vi.fn();
const loadArtifactDraftDocument = vi.fn();
const loadArtifactRevision = vi.fn();
const inlineHtmlFromApi = vi.fn();
const publishedFrameCredential = vi.fn();
const fetchAuthenticatedResponse = vi.fn();
const hostState = vi.hoisted(() => ({ isWeb: false, isElectron: true, local: true, registers: false }));
const registerArtifactFrame = vi.hoisted(() => vi.fn());
const previewListenerUsable = vi.hoisted(() => vi.fn(async () => false));
const forgetPreviewListener = vi.hoisted(() => vi.fn());
const previewListenerPossible = vi.hoisted(() => vi.fn(() => false));
const setDraftLinks = vi.hoisted(() => vi.fn());

vi.mock('../../api', () => ({ mountArtifactPreview: (...a) => mountArtifactPreview(...a) }));
vi.mock('../../lib/artifactWorkspaceApi', () => ({
  artifactRef: (a) => (a?.id && a?.projectId ? { projectRef: a.projectId, artifactId: a.id } : null),
  createDraftLink: (...a) => createDraftLink(...a),
  loadArtifactDraftDocument: (...a) => loadArtifactDraftDocument(...a),
  loadArtifactRevision: (...a) => loadArtifactRevision(...a),
}));
vi.mock('../../lib/inlineHtmlAssets', () => ({ inlineHtmlFromApi: (...a) => inlineHtmlFromApi(...a) }));
vi.mock('../../lib/authenticatedResource', () => ({
  fetchAuthenticatedResponse: (...a) => fetchAuthenticatedResponse(...a),
}));
vi.mock('../../lib/draftLinkRules', async () => {
  const { draftRouteParts, previewListenerUrl, previewListenerPage, RefusedDraftLink } = await vi.importActual('../../lib/draftLinkRules');
  return {
    draftRouteParts,
    previewListenerUrl,
    previewListenerPage,
    RefusedDraftLink,
    draftLinkUrl: (link) => link.url,
    draftLinksWithdrawal: vi.fn(async () => null),
  };
});
vi.mock('../../../lib/previewListener', () => ({
  previewListenerPossible: () => previewListenerPossible(),
  previewListenerUsable: () => previewListenerUsable(),
}));
vi.mock('../../../lib/draftLinks', () => ({ setDraftLinks: (...a) => setDraftLinks(...a) }));
vi.mock('../../../lib/viewSession', () => ({
  publishedFrameCredential: (...a) => publishedFrameCredential(...a),
}));
vi.mock('../../../platform/host', () => ({
  getAccessToken: vi.fn(),
  host: {
    get isWeb() { return hostState.isWeb; },
    get isElectron() { return hostState.isElectron; },
    isLocalApiOrigin: () => hostState.local,
    getApiOrigin: () => (hostState.isWeb ? 'https://cowork.example' : 'http://127.0.0.1:26866'),
    get registersArtifactFrames() { return hostState.registers; },
    registerArtifactFrame: (...a) => registerArtifactFrame(...a),
    checkConfigured: vi.fn(),
    forgetPreviewListener: () => forgetPreviewListener(),
  },
}));

import { HtmlPreviewError, loadHtmlPreview, loadHtmlRevision, usesDraftLink } from './htmlPreviewSource';
import { clearOnlineImageCache } from './onlineImageProxy';
import { clearArtifactFrameNames } from './useArtifactFrameName';

const base = { actionPath: '/p/.anton/artifacts/chart/index.html', hasActionPath: true, cacheVersion: '7.0' };

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(hostState, { isWeb: false, isElectron: true, local: true, registers: false });
  previewListenerUsable.mockResolvedValue(false);
  previewListenerPossible.mockReturnValue(false);
  clearArtifactFrameNames();
});

describe('usesDraftLink', () => {
  it('is only for a web draft on this server with links on', () => {
    hostState.isWeb = true;
    const a = { draftUrl: '/api/v1/artifacts/drafts/p/a/index.html' };
    expect(usesDraftLink(a, true)).toBe(true);
    expect(usesDraftLink(a, false)).toBe(false);
    expect(usesDraftLink({}, true)).toBe(false);
    expect(usesDraftLink({ draftUrl: 'data:text/html,hi' }, true)).toBe(false);
    hostState.isWeb = false;
    expect(usesDraftLink(a, true)).toBe(false);
  });
});

describe('loadHtmlPreview', () => {
  it('mounts a desktop artifact by path, versioned', async () => {
    mountArtifactPreview.mockResolvedValue({ kind: 'static', url: 'http://127.0.0.1:26866/m/tok/index.html' });
    const out = await loadHtmlPreview({ ...base, artifact: { path: base.actionPath } });
    expect(mountArtifactPreview).toHaveBeenCalledWith(base.actionPath);
    expect(out).toMatchObject({ kind: 'static', doc: '', port: null, expiresAt: null });
    expect(out.url).toContain('/m/tok/index.html');
    expect(out.url).toContain('7.0');
  });

  it('says why a mount gave no URL', async () => {
    mountArtifactPreview.mockResolvedValue({ kind: 'static', url: '' });
    await expect(loadHtmlPreview({ ...base, artifact: {} })).rejects.toBeInstanceOf(HtmlPreviewError);
  });

  it('navigates to a draft on the desktop loopback without fetching it', async () => {
    const out = await loadHtmlPreview({ ...base, artifact: { draftUrl: '/api/v1/artifacts/drafts/p/a/index.html' } });
    expect(out.url.startsWith('http://127.0.0.1:26866/api/v1/artifacts/drafts/p/a/index.html')).toBe(true);
    expect(loadArtifactDraftDocument).not.toHaveBeenCalled();
    expect(mountArtifactPreview).not.toHaveBeenCalled();
  });

  it('fetches an org draft and renders it through srcdoc', async () => {
    Object.assign(hostState, { isWeb: true, isElectron: false, local: false });
    loadArtifactDraftDocument.mockResolvedValue({ isHtml: true, content: '<p>raw</p>' });
    inlineHtmlFromApi.mockResolvedValue('<p>inlined</p>');
    const out = await loadHtmlPreview({ ...base, artifact: { draftUrl: '/api/v1/artifacts/drafts/p/a/index.html' } });
    expect(out.url).toBe('');
    expect(out.doc).toContain('<p>inlined</p>');
  });

  // ENG-5493: srcdoc inherits the shell's CSP, so online images go through
  // the server's image proxy; one the proxy refuses stays as written.
  it('shows an org draft\'s online images through the image proxy', async () => {
    clearOnlineImageCache();
    Object.assign(hostState, { isWeb: true, isElectron: false, local: false });
    const page = '<img src="https://example.com/logo.png"><div style="background:url(https://example.com/private.png)"></div>';
    loadArtifactDraftDocument.mockResolvedValue({ isHtml: true, content: page });
    inlineHtmlFromApi.mockImplementation(async (html) => html);
    fetchAuthenticatedResponse.mockImplementation(async (url) => {
      if (url.includes('private')) throw Object.assign(new Error('Forbidden'), { status: 403 });
      return new Response(new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }));
    });
    const out = await loadHtmlPreview({ ...base, artifact: { draftUrl: '/api/v1/artifacts/drafts/p/a/index.html' } });
    expect(fetchAuthenticatedResponse.mock.calls.map(([url]) => url)).toEqual([
      `https://cowork.example/api/v1/assets/image?url=${encodeURIComponent('https://example.com/logo.png')}`,
      `https://cowork.example/api/v1/assets/image?url=${encodeURIComponent('https://example.com/private.png')}`,
    ]);
    expect(out.doc).toContain('<img src="data:image/png;base64,AQID">');
    expect(out.doc).not.toContain('https://example.com/logo.png');
    expect(out.doc).toContain('url(https://example.com/private.png)');
  });

  it('opens a signed link when draft links are on, and reports when it expires', async () => {
    Object.assign(hostState, { isWeb: true, isElectron: false, local: false });
    createDraftLink.mockResolvedValue({ url: 'https://drafts.example/_t/x/index.html', expiresAt: 123 });
    const out = await loadHtmlPreview({
      ...base,
      draftLinkEnabled: true,
      artifact: { id: 'a', projectId: 'p', draftUrl: '/api/v1/artifacts/drafts/p/a/index.html' },
    });
    expect(out.url.startsWith('https://drafts.example/_t/x/index.html')).toBe(true);
    expect(out.expiresAt).toBe(123);
  });

  it('tags a refused draft link so the caller can turn links off', async () => {
    Object.assign(hostState, { isWeb: true, isElectron: false, local: false });
    const refused = Object.assign(new Error('nope'), { status: 404 });
    createDraftLink.mockRejectedValue(refused);
    const err = await loadHtmlPreview({
      ...base,
      draftLinkEnabled: true,
      artifact: { id: 'a', projectId: 'p', draftUrl: '/api/v1/artifacts/drafts/p/a/index.html' },
    }).catch((e) => e);
    expect(err).toBeInstanceOf(HtmlPreviewError);
    expect(err.stage).toBe('draft-link');
    expect(err.cause).toBe(refused);
  });

  it('returns the proxy URL and port for a fullstack app', async () => {
    mountArtifactPreview.mockResolvedValue({
      kind: 'proxy', artifactDir: '/p/app', proxyUrl: 'http://127.0.0.1:5000/', backendRunning: true, port: 5000,
    });
    const out = await loadHtmlPreview({ ...base, artifact: { type: 'fullstack-stateless-app' } });
    expect(out.kind).toBe('proxy');
    expect(out.port).toBe(5000);
  });
});

describe('the frame name on a shell that registers artifact frames', () => {
  beforeEach(() => {
    hostState.registers = true;
    registerArtifactFrame.mockImplementation(async (url) => `name-for:${url}`);
  });

  it("names a draft's frame for the draft's address, without its version", async () => {
    const out = await loadHtmlPreview({ ...base, artifact: { draftUrl: '/api/v1/artifacts/drafts/p/a/index.html' } });
    expect(registerArtifactFrame).toHaveBeenCalledWith('http://127.0.0.1:26866/api/v1/artifacts/drafts/p/a/index.html');
    expect(out.frameName).toBe('name-for:http://127.0.0.1:26866/api/v1/artifacts/drafts/p/a/index.html');
  });

  it('names a fullstack app by its own proxy address', async () => {
    mountArtifactPreview.mockResolvedValue({ kind: 'proxy', artifactDir: '/p/app', proxyUrl: 'http://127.0.0.1:26866/api/v1/artifacts/proxy/t1/', backendRunning: true, port: 4000 });
    const out = await loadHtmlPreview({ ...base, artifact: { path: base.actionPath, type: 'fullstack' } });
    expect(registerArtifactFrame).toHaveBeenCalledWith(expect.stringMatching(/:26866\/api\/v1\/artifacts\/proxy\/t1\/$/));
    expect(out.frameName).toBe(`name-for:${registerArtifactFrame.mock.calls[0][0]}`);
  });

  it("names a revision's srcdoc frame for the draft its leftover files resolve against", async () => {
    loadArtifactRevision.mockResolvedValue({ id: 'r3', content: '<p>then</p>' });
    inlineHtmlFromApi.mockResolvedValue('<p>inlined</p>');
    const out = await loadHtmlRevision({ artifact: { draftUrl: '/api/v1/artifacts/drafts/p/a1/index.html' }, revisionId: 'r3' });
    expect(out.frameName).toBe('name-for:http://127.0.0.1:26866/api/v1/artifacts/drafts/p/a1/index.html');
  });

  it('asks once for the same address, so a reload keeps the frame', async () => {
    const artifact = { draftUrl: '/api/v1/artifacts/drafts/p/a/index.html' };
    const first = await loadHtmlPreview({ ...base, artifact });
    const second = await loadHtmlPreview({ ...base, cacheVersion: '8.0', artifact });
    expect(second.frameName).toBe(first.frameName);
    expect(registerArtifactFrame).toHaveBeenCalledTimes(1);
  });

  it('mounts the frame without a name when the shell refuses or fails to name it', async () => {
    registerArtifactFrame.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('gone'));
    const refused = await loadHtmlPreview({ ...base, artifact: { draftUrl: '/api/v1/artifacts/drafts/p/a/index.html' } });
    const failed = await loadHtmlPreview({ ...base, artifact: { draftUrl: '/api/v1/artifacts/drafts/p/b/index.html' } });
    expect(refused.frameName).toBeUndefined();
    expect(failed.frameName).toBeUndefined();
  });
});

describe('loadHtmlPreview on a desktop with the preview listener', () => {
  const draft = { id: 'a', projectId: 'p', draftUrl: '/api/v1/artifacts/drafts/p/a/reports/q4.html' };
  const LINK = 'http://a1b2.localhost:41000/_t/v1.x.y/index.html';

  beforeEach(() => {
    previewListenerUsable.mockResolvedValue(true);
    hostState.registers = true;
    createDraftLink.mockResolvedValue({ url: LINK, expiresAt: 123 });
  });

  it('opens the draft page under a listener link, with no expiry and no frame name', async () => {
    const out = await loadHtmlPreview({ ...base, withCommentLayer: true, artifact: draft });
    expect(createDraftLink).toHaveBeenCalledWith('p', 'a');
    expect(out.url.startsWith('http://a1b2.localhost:41000/_t/v1.x.y/reports/q4.html?')).toBe(true);
    expect(out.url).toContain('7.0');
    expect(out.url).toContain('__antonComments=');
    expect(out.expiresAt).toBeNull();
    expect(out.frameName).toBeUndefined();
    expect(registerArtifactFrame).not.toHaveBeenCalled();
  });

  it('asks for the link of the artifact the draft URL names, not the card', async () => {
    await loadHtmlPreview({ ...base, artifact: { projectId: 'other', draftUrl: draft.draftUrl } });
    expect(createDraftLink).toHaveBeenCalledWith('p', 'a');
  });

  it('asks by the card identity when the draft URL names none', async () => {
    const out = await loadHtmlPreview({ ...base, artifact: { ...draft, draftUrl: '/api/v1/other/q4.html' } });
    expect(createDraftLink).toHaveBeenCalledWith('p', 'a');
    expect(out.url.startsWith(LINK)).toBe(true);
  });

  it('keeps the API draft URL when neither names an artifact', async () => {
    const out = await loadHtmlPreview({ ...base, artifact: { draftUrl: '/api/v1/other/q4.html' } });
    expect(createDraftLink).not.toHaveBeenCalled();
    expect(out.url.startsWith('http://127.0.0.1:26866/api/v1/other/q4.html')).toBe(true);
  });

  it.each([
    'https://a1b2.localhost:41000/_t/v1.x.y/index.html',
    'http://127.0.0.1:41000/_t/v1.x.y/index.html',
  ])('refuses the link %s without turning draft links off', async (url) => {
    createDraftLink.mockResolvedValue({ url });
    const err = await loadHtmlPreview({ ...base, artifact: draft }).catch((e) => e);
    expect(err).toBeInstanceOf(HtmlPreviewError);
    expect(err.stage).toBe('preview-link');
    expect(forgetPreviewListener).toHaveBeenCalled();
    expect(setDraftLinks).not.toHaveBeenCalled();
  });

  it('refuses a draft page that would leave the link capability', async () => {
    const err = await loadHtmlPreview({
      ...base, artifact: { ...draft, draftUrl: '/api/v1/artifacts/drafts/p/a/%2e%2e/x.html' },
    }).catch((e) => e);
    expect(err).toBeInstanceOf(HtmlPreviewError);
    expect(err.stage).toBe('preview-link');
  });

  it('fails as a preview error when the link request fails', async () => {
    const refused = Object.assign(new Error('nope'), { status: 404 });
    createDraftLink.mockRejectedValue(refused);
    const err = await loadHtmlPreview({ ...base, artifact: draft }).catch((e) => e);
    expect(err).toBeInstanceOf(HtmlPreviewError);
    expect(err.stage).toBe('preview-link');
    expect(err.cause).toBe(refused);
    expect(forgetPreviewListener).toHaveBeenCalled();
    expect(setDraftLinks).not.toHaveBeenCalled();
  });

  it('fails, without the API draft URL, when the listener check fails', async () => {
    const down = new TypeError('Failed to fetch');
    previewListenerUsable.mockRejectedValue(down);
    const err = await loadHtmlPreview({ ...base, artifact: draft }).catch((e) => e);
    expect(err).toBeInstanceOf(HtmlPreviewError);
    expect(err.stage).toBe('preview-link');
    expect(err.cause).toBe(down);
    expect(createDraftLink).not.toHaveBeenCalled();
    expect(registerArtifactFrame).not.toHaveBeenCalled();
  });

  it('fails a static mount, without its serve URL, when the listener check fails', async () => {
    mountArtifactPreview.mockResolvedValue({
      kind: 'static', url: 'http://127.0.0.1:26866/m/tok/index.html', previewUrl: LINK,
    });
    previewListenerUsable.mockRejectedValue(new TypeError('Failed to fetch'));
    const err = await loadHtmlPreview({ ...base, artifact: { path: base.actionPath } }).catch((e) => e);
    expect(err).toBeInstanceOf(HtmlPreviewError);
    expect(err.stage).toBe('preview-link');
  });

  it('loads a static mount from its preview URL', async () => {
    mountArtifactPreview.mockResolvedValue({
      kind: 'static', url: 'http://127.0.0.1:26866/m/tok/index.html', previewUrl: LINK,
    });
    const out = await loadHtmlPreview({ ...base, artifact: { path: base.actionPath } });
    expect(out.url.startsWith(`${LINK}?`)).toBe(true);
    expect(out.url).toContain('7.0');
    expect(out.frameName).toBeUndefined();
  });

  it('words a refused static mount link as a page, not a draft, failure', async () => {
    mountArtifactPreview.mockResolvedValue({
      kind: 'static', url: 'http://127.0.0.1:26866/m/tok/index.html', previewUrl: 'https://evil.example/_t/x/',
    });
    previewListenerUsable.mockResolvedValue(true);
    const err = await loadHtmlPreview({ ...base, artifact: { path: base.actionPath } }).catch((e) => e);
    expect(err.stage).toBe('preview-link');
    expect(err.message).not.toMatch(/draft/i);
  });

  it('keeps the serve URL for a static mount without a preview URL', async () => {
    mountArtifactPreview.mockResolvedValue({ kind: 'static', url: 'http://127.0.0.1:26866/m/tok/index.html', previewUrl: '' });
    const out = await loadHtmlPreview({ ...base, artifact: { path: base.actionPath } });
    expect(out.url.startsWith('http://127.0.0.1:26866/m/tok/index.html')).toBe(true);
  });

  describe('a fullstack app', () => {
    const app = { ...base, artifact: { type: 'fullstack-stateless-app' } };
    const mount = {
      kind: 'proxy', artifactDir: '/p/app', backendRunning: true, port: 5000,
      proxyUrl: 'http://127.0.0.1:26866/api/v1/artifacts/proxy/t1/',
      previewUrl: 'http://app1.localhost:41000/_t/v1.app.sig/',
    };

    it('loads from its own host, without a frame name or a question to the server', async () => {
      previewListenerPossible.mockReturnValue(true);
      mountArtifactPreview.mockResolvedValue(mount);
      const out = await loadHtmlPreview({ ...app, withCommentLayer: true });
      expect(out).toMatchObject({ kind: 'proxy', port: 5000, frameName: undefined });
      expect(out.url).toMatch(/^http:\/\/app1\.localhost:41000\/_t\/v1\.app\.sig\/\?/);
      expect(registerArtifactFrame).not.toHaveBeenCalled();
      expect(previewListenerUsable).not.toHaveBeenCalled();
    });

    it('refuses a link that is not on the listener, and still names the backend port', async () => {
      previewListenerPossible.mockReturnValue(true);
      mountArtifactPreview.mockResolvedValue({ ...mount, previewUrl: 'https://evil.example/_t/x/' });
      await expect(loadHtmlPreview(app)).rejects.toMatchObject({ stage: 'preview-link', port: 5000 });
    });

    it('keeps the proxy URL on a shell that grants it a frame name', async () => {
      registerArtifactFrame.mockResolvedValue('named');
      mountArtifactPreview.mockResolvedValue(mount);
      const out = await loadHtmlPreview(app);
      expect(out.url).toContain(':26866/api/v1/artifacts/proxy/t1/');
      expect(out.frameName).toBe('named');
    });

    it('fails with the backend port, not an empty frame, on a shell that grants the proxy nothing', async () => {
      previewListenerPossible.mockReturnValue(true);
      registerArtifactFrame.mockResolvedValue(null);
      mountArtifactPreview.mockResolvedValue({ ...mount, previewUrl: '' });
      const err = await loadHtmlPreview(app).catch((e) => e);
      expect(err).toBeInstanceOf(HtmlPreviewError);
      expect(err).toMatchObject({ stage: 'mount', port: 5000 });
    });
  });

  it('keeps the API draft URL and frame name when the listener is not usable', async () => {
    previewListenerUsable.mockResolvedValue(false);
    registerArtifactFrame.mockResolvedValue('named');
    const out = await loadHtmlPreview({ ...base, artifact: draft });
    expect(previewListenerUsable).toHaveBeenCalled();
    expect(createDraftLink).not.toHaveBeenCalled();
    expect(out.url.startsWith('http://127.0.0.1:26866/api/v1/artifacts/drafts/p/a/reports/q4.html')).toBe(true);
    expect(out.frameName).toBe('named');
  });
});

// ENG-4684: an earlier chat card opened to the page as it was.
describe('loadHtmlRevision', () => {
  const artifact = { id: 'a1', projectId: 'p', draftUrl: '/api/v1/artifacts/drafts/p/a1/index.html' };

  it("renders the revision's source with its folder files inlined", async () => {
    hostState.isWeb = true;
    loadArtifactRevision.mockResolvedValue({ id: 'r3', content: '<p>then</p>' });
    inlineHtmlFromApi.mockResolvedValue('<p>then, inlined</p>');
    const out = await loadHtmlRevision({ artifact, revisionId: 'r3' });
    expect(loadArtifactRevision).toHaveBeenCalledWith(artifact, 'r3');
    expect(inlineHtmlFromApi.mock.calls[0][0]).toBe('<p>then</p>');
    expect(out.doc).toContain('<p>then, inlined</p>');
  });

  // ENG-5509: an earlier card shows the images it had, not today's; a server
  // without the revision files route falls back to the draft's, as before.
  it("inlines the revision's own files, with the draft's as the fallback", async () => {
    hostState.isWeb = true;
    loadArtifactRevision.mockResolvedValue({ id: 'r3', content: '<img src="assets/logo.png">' });
    inlineHtmlFromApi.mockResolvedValue('<p>inlined</p>');
    await loadHtmlRevision({ artifact, revisionId: 'r3' });
    expect(inlineHtmlFromApi.mock.calls[0][1]).toMatchObject({
      rootUrl: 'https://cowork.example/api/v1/artifacts/workspace/p/a1/revisions/r3/files/',
      fallbackRootUrl: 'https://cowork.example/api/v1/artifacts/drafts/p/a1/',
      filePath: 'index.html',
    });
  });

  it('fails as a preview error when the revision cannot be read', async () => {
    loadArtifactRevision.mockRejectedValue(Object.assign(new Error('gone'), { status: 404 }));
    await expect(loadHtmlRevision({ artifact, revisionId: 'r3' })).rejects.toBeInstanceOf(HtmlPreviewError);
    loadArtifactRevision.mockResolvedValue({ id: 'r3', content: '' });
    await expect(loadHtmlRevision({ artifact, revisionId: 'r3' })).rejects.toMatchObject({ stage: 'revision' });
  });
});

describe('loadHtmlRevision on a desktop with the preview listener', () => {
  const artifact = { draftUrl: '/api/v1/artifacts/drafts/p/a1/index.html' };
  const load = () => loadHtmlRevision({ artifact, revisionId: 'r3' });

  beforeEach(() => {
    hostState.registers = true;
    registerArtifactFrame.mockResolvedValue('named');
    previewListenerPossible.mockReturnValue(true);
    previewListenerUsable.mockResolvedValue(true);
    createDraftLink.mockResolvedValue({ url: 'http://r9.localhost:41000/_t/v1.rev.sig/old/page.html' });
    loadArtifactRevision.mockResolvedValue({ id: 'r3', content: '<html><head></head><body>x</body></html>' });
    inlineHtmlFromApi.mockResolvedValue('<p>inlined</p>');
  });

  it("bases the document on the revision's folder on the listener, with no frame name", async () => {
    const out = await load();
    expect(createDraftLink).toHaveBeenCalledWith('p', 'a1', { revision: 'r3' });
    expect(inlineHtmlFromApi).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ baseUrl: 'http://r9.localhost:41000/_t/v1.rev.sig/old/' }),
    );
    expect(out.frameName).toBeUndefined();
    expect(registerArtifactFrame).not.toHaveBeenCalled();
  });

  it('shows the document with no base and no frame name when the link is refused', async () => {
    createDraftLink.mockRejectedValue(Object.assign(new Error('nope'), { status: 404 }));
    const out = await load();
    expect(inlineHtmlFromApi).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ baseUrl: '' }));
    expect(out.doc).toContain('<p>inlined</p>');
    expect(forgetPreviewListener).toHaveBeenCalled();
    expect(out.frameName).toBeUndefined();
    expect(registerArtifactFrame).not.toHaveBeenCalled();
  });

  it('keeps the frame name and the usual base when the listener is not usable', async () => {
    previewListenerUsable.mockResolvedValue(false);
    const out = await load();
    expect(createDraftLink).not.toHaveBeenCalled();
    expect(registerArtifactFrame).toHaveBeenCalled();
    expect(inlineHtmlFromApi.mock.calls[0][1]).not.toHaveProperty('baseUrl');
    expect(out.frameName).toBe('named');
  });
});

describe('loadHtmlPreview: a published full-stack app', () => {
  const app = { type: 'fullstack-stateful-app', path: '/p/.anton/artifacts/app/static/index.html' };
  const PUBLISHED = 'https://view.staging.mindshub.ai/a/k3m7q2xwp6n4tahd5rzc2bvy7e/';
  const ORIGIN = 'https://f5h8n2w6-staging.mindshub.co';
  const signal = new AbortController().signal;
  const load = () => loadHtmlPreview({ ...base, signal, hasActionPath: false, artifact: app, publishedApp: { url: PUBLISHED } });

  beforeEach(() => { Object.assign(hostState, { isWeb: true, isElectron: false, local: false }); });

  it('frames the app on its artifact host with a token, and reports when it expires', async () => {
    publishedFrameCredential.mockResolvedValue({ origin: ORIGIN, credential: 'v1.p.s', exp: 1_900_000_000 });
    expect(await load()).toEqual({
      kind: 'published', url: `${ORIGIN}/_t/v1.p.s/`, doc: '', port: null, expiresAt: 1_900_000_000, awaitingPublish: false,
      publishedFallback: '',
    });
    expect(publishedFrameCredential).toHaveBeenCalledWith(PUBLISHED, expect.any(Function), signal);
    expect(mountArtifactPreview).not.toHaveBeenCalled();
    expect(createDraftLink).not.toHaveBeenCalled();
  });

  it('versions a public app, whose responses are cached, and sets no expiry', async () => {
    publishedFrameCredential.mockResolvedValue({ origin: ORIGIN, credential: 'k3m7q2xwp6n4tahd5rzc2bvy7e', exp: null });
    const out = await load();
    expect(out.url).toBe(`${ORIGIN}/_t/k3m7q2xwp6n4tahd5rzc2bvy7e/?v=7.0`);
    expect(out.expiresAt).toBeNull();
  });

  it.each(['no_access', 'password', 'update_needed', 'retry', 'unavailable'])('fails with the reason %s', async (reason) => {
    publishedFrameCredential.mockResolvedValue({ error: reason });
    const error = await load().catch((e) => e);
    expect(error).toBeInstanceOf(HtmlPreviewError);
    expect(error.stage).toBe('published');
    expect(error.reason).toBe(reason);
    expect(error.message).not.toBe('');
  });

  it.each(['update_needed', 'retry', 'unavailable'])(
    'shows the frontend from its draft, and says why, when the published app can\'t be framed (%s)',
    async (reason) => {
      const drafted = { ...app, draftUrl: '/api/v1/artifacts/drafts/p/app/static/index.html' };
      loadArtifactDraftDocument.mockResolvedValue({ isHtml: true, content: '<p>As of 14:05</p>' });
      inlineHtmlFromApi.mockImplementation(async (html) => html);
      publishedFrameCredential.mockResolvedValue({ error: reason });
      const out = await loadHtmlPreview({ ...base, hasActionPath: false, artifact: drafted, publishedApp: { url: PUBLISHED } });
      expect(out).toMatchObject({ kind: 'static', publishedFallback: reason, awaitingPublish: false });
      expect(out.doc || out.url).toBeTruthy();
    },
  );

  it.each(['no_access', 'password'])('never shows the draft in place of an access refusal (%s)', async (reason) => {
    const drafted = { ...app, draftUrl: '/api/v1/artifacts/drafts/p/app/static/index.html' };
    publishedFrameCredential.mockResolvedValue({ error: reason });
    const error = await loadHtmlPreview({ ...base, hasActionPath: false, artifact: drafted, publishedApp: { url: PUBLISHED } })
      .catch((e) => e);
    expect(error).toBeInstanceOf(HtmlPreviewError);
    expect(error.reason).toBe(reason);
  });

  it('previews the frontend from its draft until the app is published, and says so (ENG-5126)', async () => {
    const drafted = { ...app, draftUrl: '/api/v1/artifacts/drafts/p/app/static/index.html' };
    loadArtifactDraftDocument.mockResolvedValue({ isHtml: true, content: '<p>As of 14:05</p>' });
    inlineHtmlFromApi.mockImplementation(async (html) => html);
    const out = await loadHtmlPreview({ ...base, hasActionPath: false, artifact: drafted, publishedApp: { url: '' } });
    expect(out.awaitingPublish).toBe(true);
    expect(out.kind).toBe('static');
    expect(out.doc || out.url).toBeTruthy();
    expect(publishedFrameCredential).not.toHaveBeenCalled();
    // Once published, the same app frames its artifact host again.
    publishedFrameCredential.mockResolvedValue({ origin: ORIGIN, credential: 'v1.p.s', exp: 1_900_000_000 });
    const live = await loadHtmlPreview({ ...base, hasActionPath: false, artifact: drafted, publishedApp: { url: PUBLISHED } });
    expect(live).toMatchObject({ kind: 'published', awaitingPublish: false });
  });

  it('says it shows once published, and asks nothing, without an https address', async () => {
    for (const url of ['', 'javascript:alert(1)']) {
      const error = await loadHtmlPreview({ ...base, hasActionPath: false, artifact: app, publishedApp: { url } }).catch((e) => e);
      expect(error.stage).toBe('published');
      expect(error.reason).toBe('');
    }
    expect(publishedFrameCredential).not.toHaveBeenCalled();
  });
});
