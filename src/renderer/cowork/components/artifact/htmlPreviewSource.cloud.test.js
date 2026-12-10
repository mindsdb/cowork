// A cloud artifact's HTML draft on the desktop (ENG-4938): never loaded by
// pointing the frame at the cloud pass-through (a frame navigation carries no
// window proof), but fetched and shown through srcdoc in the same frame.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const loadArtifactDraftDocument = vi.fn();
const inlineHtmlFromApi = vi.fn();

vi.mock('../../api', () => ({ mountArtifactPreview: vi.fn() }));
vi.mock('../../lib/artifactWorkspaceApi', () => ({
  artifactRef: () => null,
  createDraftLink: vi.fn(),
  loadArtifactDraftDocument: (...a) => loadArtifactDraftDocument(...a),
  loadArtifactRevision: vi.fn(),
}));
vi.mock('../../lib/inlineHtmlAssets', () => ({ inlineHtmlFromApi: (...a) => inlineHtmlFromApi(...a) }));
vi.mock('../../lib/draftLinkRules', () => ({ draftLinkUrl: (l) => l.url, draftLinksWithdrawal: vi.fn(async () => null) }));
vi.mock('../../../lib/viewSession', () => ({ publishedFrameCredential: vi.fn() }));
vi.mock('../../../platform/host', () => ({
  getAccessToken: vi.fn(),
  host: {
    isWeb: false,
    isElectron: true,
    isLocalApiOrigin: () => true,
    getApiOrigin: () => 'http://127.0.0.1:26866',
    checkConfigured: vi.fn(),
  },
}));

import { HtmlPreviewError, loadHtmlPreview } from './htmlPreviewSource';
import { toCloudArtifact } from '../../lib/cloudItems';

const base = { actionPath: '', hasActionPath: false, cacheVersion: '1' };
const cloudCard = toCloudArtifact({ id: 'a1', projectId: 'p1', type: 'html', draftUrl: '/api/v1/artifacts/drafts/p1/a1/index.html' });

beforeEach(() => vi.clearAllMocks());

describe('cloud HTML draft preview', () => {
  it('fetches the draft through the pass-through and renders it via srcdoc', async () => {
    loadArtifactDraftDocument.mockResolvedValue({ content: '<h1>Hi</h1>', isHtml: true });
    inlineHtmlFromApi.mockResolvedValue('<h1>Hi</h1><!-- inlined -->');
    const out = await loadHtmlPreview({ ...base, artifact: cloudCard });
    expect(loadArtifactDraftDocument).toHaveBeenCalledTimes(1);
    expect(loadArtifactDraftDocument.mock.calls[0][0]).toContain('http://127.0.0.1:26866/api/v1/cloud/artifacts/drafts/p1/a1/index.html');
    // No frame navigation to the pass-through.
    expect(out.url).toBe('');
    expect(out.doc).toContain('<h1>Hi</h1>');
    // Its folder's files are fetched (with the proof) from the cloud draft's folder.
    expect(inlineHtmlFromApi.mock.calls[0][1].rootUrl).toContain('/api/v1/cloud/artifacts/drafts/p1/a1/');
  });

  it('still navigates a local draft on the desktop loopback', async () => {
    const out = await loadHtmlPreview({ ...base, artifact: { draftUrl: '/api/v1/artifacts/drafts/p/a/index.html' } });
    expect(out.url).toContain('/api/v1/artifacts/drafts/p/a/index.html');
    expect(loadArtifactDraftDocument).not.toHaveBeenCalled();
  });

  it("has no preview for a non-HTML cloud draft rather than navigating to it", async () => {
    loadArtifactDraftDocument.mockResolvedValue({ content: 'x', isHtml: false });
    await expect(loadHtmlPreview({ ...base, artifact: cloudCard })).rejects.toBeInstanceOf(HtmlPreviewError);
  });
});
