import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { load } from 'js-yaml';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api', () => ({ authFetch: vi.fn(), BASE: '/api/v1' }));

import {
  artifactRef,
  canUseArtifactWorkspace,
  createDraftFileLink,
  createDraftLink,
  deleteArtifactStats,
  loadArtifactAudience,
  loadArtifactDraftText,
  loadArtifactDraftDocument,
  loadArtifactStats,
  loadArtifactStatsViewer,
  renameArtifact,
  requestArtifactExport,
  setArtifactAccess,
  setArtifactTracking,
  streamQuickEdit,
  undoQuickEdit,
} from './artifactWorkspaceApi';
import { authFetch } from '../api';

const exportCases = load(readFileSync(resolve(__dirname, 'artifactWorkspaceApi.test.yaml'), 'utf8'));

// The workspace API addresses an artifact by its one identity. A card built
// before ids were widened cannot address it at all, so the viewer has to fall
// back to preview instead of issuing a request that would 404.
describe('artifact workspace addressing', () => {
  it('addresses the workspace by the artifact id', () => {
    const ref = artifactRef({
      id: '7db94eb8f0a54c7e9c1d2b3a4f5e6d70',
      projectId: 'proj-1',
    });

    expect(ref.base).toBe('/artifacts/workspace/proj-1/7db94eb8f0a54c7e9c1d2b3a4f5e6d70');
  });

  it('falls back to the local project ref on desktop', () => {
    const ref = artifactRef({ id: '7db94eb8f0a54c7e9c1d2b3a4f5e6d70' });

    expect(ref.base).toBe('/artifacts/workspace/local/7db94eb8f0a54c7e9c1d2b3a4f5e6d70');
  });

  it('addresses a replayed pre-widening card through its stableId', () => {
    const ref = artifactRef({
      id: '7db94eb8',
      stableId: '7db94eb8-f0a5-4c7e-9c1d-2b3a4f5e6d70',
    });

    expect(ref.base).toBe('/artifacts/workspace/local/7db94eb8f0a54c7e9c1d2b3a4f5e6d70');
  });

  it('reports unsupported for a card with no resolvable identity', () => {
    expect(canUseArtifactWorkspace({ id: '7db94eb8' })).toBe(false);
    expect(canUseArtifactWorkspace({})).toBe(false);
    expect(canUseArtifactWorkspace(null)).toBe(false);
  });
});

/*
 * The org-mode text preview reads the draft endpoint, which streams the whole
 * file. Every click on every surface opens it now, so the ceiling and the
 * "there is more" flag both have to live here — the desktop endpoint applies
 * its own 200k cut server-side and this path had neither.
 */
describe('loadArtifactDraftText', () => {
  const respond = (body) => {
    authFetch.mockResolvedValueOnce({
      ok: true,
      text: () => Promise.resolve(body),
      headers: { get: () => 'text/plain' },
    });
  };

  it('caps the body at the same 200k the desktop preview uses', async () => {
    respond('x'.repeat(200_001));

    const preview = await loadArtifactDraftText('/api/v1/artifacts/drafts/p/1/log.txt');

    expect(preview.content).toHaveLength(200_000);
    expect(preview.truncated).toBe(true);
  });

  it('reports a body under the cap as whole', async () => {
    respond('# Report\n');

    const preview = await loadArtifactDraftText('/api/v1/artifacts/drafts/p/1/report.md');

    expect(preview.content).toBe('# Report\n');
    expect(preview.truncated).toBe(false);
  });

  it('counts rows over the whole body when it cuts a body and is asked to', async () => {
    const body = `id\n${'1\n'.repeat(150_000)}`;
    respond(body);
    const countRows = vi.fn(() => 150_001);

    const preview = await loadArtifactDraftText('/api/v1/artifacts/drafts/p/1/data.csv', { countRows });

    expect(countRows).toHaveBeenCalledWith(body);
    expect(preview.content).toHaveLength(200_000);
    expect(preview.total_rows).toBe(150_000);
  });

  it('leaves the total out when the body is whole', async () => {
    respond('id\n1\n');
    const countRows = vi.fn(() => 2);

    const preview = await loadArtifactDraftText('/api/v1/artifacts/drafts/p/1/data.csv', { countRows });

    expect(countRows).not.toHaveBeenCalled();
    expect(preview).not.toHaveProperty('total_rows');
  });

  it('leaves the total out when nobody asked for one', async () => {
    respond('x'.repeat(200_001));

    const preview = await loadArtifactDraftText('/api/v1/artifacts/drafts/p/1/log.txt');

    expect(preview).not.toHaveProperty('total_rows');
  });

  it('refuses to attach credentials to a cross-origin draft URL', async () => {
    authFetch.mockClear();
    await expect(loadArtifactDraftText('https://evil.example/report.md')).rejects.toThrow();
    expect(authFetch).not.toHaveBeenCalled();
  });

  /*
   * The status has to travel on the error, not only inside its message. The
   * viewer maps 401 and 403 to their own copy and cannot read a number back
   * out of a sentence, so a CSV used to show every failure as raw text while
   * the HTML branch showed the mapped one.
   */
  it('carries the status on the error for a non-ok response', async () => {
    authFetch.mockResolvedValueOnce({ ok: false, status: 403 });

    await expect(loadArtifactDraftText('/api/v1/artifacts/drafts/p/1/data.csv'))
      .rejects.toMatchObject({ message: 'Could not load private draft (403)', status: 403 });
  });

  /*
   * The text path's equivalent of the draft-HTML branch's plain `src=`
   * navigation. An embedded or cross-origin draft is read without the bearer
   * rather than refused, which is how the same URL already renders as HTML.
   */
  describe('without credentials', () => {
    it('fetches bare, so an embedded draft renders instead of erroring', async () => {
      authFetch.mockClear();
      const bareFetch = vi.fn(async () => ({
        ok: true,
        text: async () => 'id,name\n1,Ada\n',
        headers: { get: () => 'text/csv' },
      }));
      vi.stubGlobal('fetch', bareFetch);

      const preview = await loadArtifactDraftText('data:text/csv,id%2Cname', { withCredentials: false });

      expect(preview.content).toBe('id,name\n1,Ada\n');
      expect(bareFetch).toHaveBeenCalledWith('data:text/csv,id%2Cname');
      expect(authFetch).not.toHaveBeenCalled();
      vi.unstubAllGlobals();
    });

    it('still reports a non-ok response with its status', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404 })));

      await expect(loadArtifactDraftText('https://cdn.example/data.csv', { withCredentials: false }))
        .rejects.toMatchObject({ status: 404 });

      vi.unstubAllGlobals();
    });
  });

  /*
   * Embedded content is refused by name now, not by accident. It used to fail
   * only because the URL was concatenated onto the origin and the result would
   * not parse, so the reader was told the URL was invalid.
   */
  it('names an embedded draft URL as the reason it will not send credentials', async () => {
    authFetch.mockClear();
    await expect(loadArtifactDraftText('data:text/csv,id%2Cname'))
      .rejects.toThrow('Refusing to send credentials to an embedded draft URL');
    expect(authFetch).not.toHaveBeenCalled();
  });

  it('reads a protocol-relative draft URL as the other origin it is', async () => {
    authFetch.mockClear();
    await expect(loadArtifactDraftText('//evil.example/report.md'))
      .rejects.toThrow('Refusing to send credentials to a cross-origin draft URL');
    expect(authFetch).not.toHaveBeenCalled();
  });
});

/*
 * The draft-HTML preview branch in ArtifactViewer feeds this straight into an
 * iframe's `srcdoc`. loadArtifactDraftText's 200k cap (added for the text
 * preview, ENG-2066) would silently truncate any HTML document over 200KB
 * before it reached the DOM — this helper exists specifically to not do that.
 */
describe('loadArtifactDraftDocument', () => {
  const respond = (body, contentType = 'text/html; charset=utf-8') => {
    authFetch.mockResolvedValueOnce({
      ok: true,
      text: () => Promise.resolve(body),
      headers: { get: () => contentType },
    });
  };

  it('does not cap the body the way loadArtifactDraftText does', async () => {
    const big = `<html>${'x'.repeat(250_000)}</html>`;
    respond(big);

    const doc = await loadArtifactDraftDocument('/api/v1/artifacts/drafts/p/1/index.html');

    expect(doc.content).toBe(big);
    expect(doc.content.length).toBeGreaterThan(200_000);
  });

  it('reports HTML content by prefix, ignoring the charset suffix', async () => {
    respond('<html></html>', 'text/html; charset=utf-8');

    const doc = await loadArtifactDraftDocument('/api/v1/artifacts/drafts/p/1/index.html');

    expect(doc.isHtml).toBe(true);
    expect(doc.contentType).toBe('text/html; charset=utf-8');
  });

  it('reports non-HTML content as such', async () => {
    respond('plain text', 'text/plain; charset=utf-8');

    const doc = await loadArtifactDraftDocument('/api/v1/artifacts/drafts/p/1/notes.txt');

    expect(doc.isHtml).toBe(false);
  });

  it('throws a readable error carrying the status on a non-ok response', async () => {
    authFetch.mockResolvedValueOnce({ ok: false, status: 401 });

    await expect(loadArtifactDraftDocument('/api/v1/artifacts/drafts/p/1/index.html'))
      .rejects.toMatchObject({ message: 'Could not load private draft (401)', status: 401 });
  });

  /*
   * The viewer already routes data:/blob: and cross-origin draft URLs around
   * this function entirely (canFetchDraftWithCredentials in
   * artifactPreviewUtils.js) — this is the defense-in-depth backstop for the
   * one function that actually attaches the bearer token, so the invariant
   * holds even if some future caller forgets to gate first.
   */
  it('refuses to attach credentials to a cross-origin draft URL', async () => {
    authFetch.mockClear();
    await expect(loadArtifactDraftDocument('https://evil.example/index.html')).rejects.toThrow();
    expect(authFetch).not.toHaveBeenCalled();
  });
});

describe('createDraftLink', () => {
  // A failing test must not leave its queued response to the next describe.
  afterEach(() => { authFetch.mockReset(); });

  it('asks the server for a signed draft link with a POST', async () => {
    const link = { url: 'https://draft-staging.mindshub.co/_t/v1.a.b/index.html', expiresAt: 1_900_000_000 };
    authFetch.mockResolvedValueOnce({ ok: true, status: 200, json: () => Promise.resolve(link) });

    await expect(createDraftLink('proj 1', '7db94eb8f0a54c7e9c1d2b3a4f5e6d70')).resolves.toEqual(link);

    expect(authFetch).toHaveBeenLastCalledWith(
      '/api/v1/artifacts/drafts/proj%201/7db94eb8f0a54c7e9c1d2b3a4f5e6d70/link',
      { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } },
    );
  });

  it('names the revision the link is for', async () => {
    authFetch.mockResolvedValueOnce({ ok: true, status: 200, json: () => Promise.resolve({}) });

    await createDraftLink('p', 'a', { revision: 'r1' });

    expect(authFetch.mock.calls.at(-1)[1]).toMatchObject({ method: 'POST', body: '{"revision":"r1"}' });
  });

  it('carries the server status and detail on failure', async () => {
    authFetch.mockResolvedValueOnce({
      ok: false,
      status: 404,
      json: () => Promise.resolve({ detail: 'Draft links are not available' }),
    });

    await expect(createDraftLink('proj-1', '7db94eb8f0a54c7e9c1d2b3a4f5e6d70')).rejects.toMatchObject({
      status: 404,
      message: 'Draft links are not available',
    });
  });

  it('refuses to call without a full identity', async () => {
    await expect(createDraftLink('', 'x')).rejects.toThrow('Artifact has no full identity');
  });

  // A web <video> (ENG-6072): a link to one file of the draft, by its draft URL.
  it('links one file of a draft by its path, and takes only a draft host link', async () => {
    const link = { url: 'https://draft.mindshub.co/_t/v1.a.b/cuts/promo%209x16.mp4', expiresAt: 1_900_000_000 };
    authFetch.mockResolvedValueOnce({ ok: true, status: 200, json: () => Promise.resolve(link) });

    await expect(createDraftFileLink('/api/v1/artifacts/drafts/p1/7db94eb8f0a54c7e9c1d2b3a4f5e6d70/cuts/promo%209x16.mp4?v=3'))
      .resolves.toEqual(link);
    const [url, options] = authFetch.mock.calls.at(-1);
    expect(url).toBe('/api/v1/artifacts/drafts/p1/7db94eb8f0a54c7e9c1d2b3a4f5e6d70/link');
    expect(JSON.parse(options.body)).toEqual({ path: 'cuts/promo 9x16.mp4' });

    authFetch.mockResolvedValueOnce({ ok: true, status: 200, json: () => Promise.resolve({ url: 'https://elsewhere.example/_t/x/a.mp4' }) });
    await expect(createDraftFileLink('/api/v1/artifacts/drafts/p1/7db94eb8f0a54c7e9c1d2b3a4f5e6d70/a.mp4')).rejects.toThrow();
  });
});

// The read-only audience (ENG-4455): any previewer may ask it, and it is a
// GET of its own, never the owner-only `/access`.
describe('loadArtifactAudience', () => {
  afterEach(() => { authFetch.mockReset(); });

  it('reads the audience route for the artifact', async () => {
    const answer = { accessMode: 'restricted', ownerOnly: false, orgAllowed: false, allowedTeamIds: [], allowedUserIds: ['u1'], accessEmails: [], names: true };
    authFetch.mockResolvedValueOnce({ ok: true, status: 200, json: () => Promise.resolve(answer) });

    await expect(loadArtifactAudience({ id: '7db94eb8f0a54c7e9c1d2b3a4f5e6d70', projectId: 'proj 1' })).resolves.toEqual(answer);

    expect(authFetch).toHaveBeenLastCalledWith(
      '/api/v1/artifacts/workspace/proj%201/7db94eb8f0a54c7e9c1d2b3a4f5e6d70/audience',
      { headers: { 'Content-Type': 'application/json' } },
    );
  });

  it('refuses to call without a full identity', async () => {
    await expect(loadArtifactAudience({ id: 'x' })).rejects.toThrow('Artifact has no full identity');
    expect(authFetch).not.toHaveBeenCalled();
  });
});

// Callers branch on a refusal's code (409 artifact_owned_by_other_user), so it
// sits on the error as `code`, the same field the desktop request helper sets.
describe('workspace request errors', () => {
  const ARTIFACT = { id: '7db94eb8f0a54c7e9c1d2b3a4f5e6d70', projectId: 'proj-1' };
  const refuse = (status, body) => {
    authFetch.mockResolvedValueOnce({ ok: false, status, json: () => Promise.resolve(body) });
  };

  it('puts a structured detail code on the error', async () => {
    const detail = {
      code: 'artifact_owned_by_other_user',
      message: 'This artifact was published by another owner.',
    };
    refuse(409, { detail });

    await expect(setArtifactAccess(ARTIFACT, { mode: 'public' })).rejects.toMatchObject({
      status: 409,
      code: 'artifact_owned_by_other_user',
      message: 'This artifact was published by another owner.',
      detail,
    });
  });

  it('leaves the code null for a string detail', async () => {
    refuse(400, { detail: 'Bad access' });

    await expect(setArtifactAccess(ARTIFACT, { mode: 'public' })).rejects.toMatchObject({
      status: 400,
      code: null,
      message: 'Bad access',
    });
  });

  // A share with everyone the caller may not make: a string detail beside a
  // top-level code (cowork.services.publish.ShareOrgRequired.refusal).
  it("puts a refused share's top-level code beside its string detail", async () => {
    const reason = 'Sharing an artifact with everyone in the organization requires the artifacts.share_org permission or an organization admin.';
    refuse(403, { detail: reason, code: 'share_org_required' });

    await expect(setArtifactAccess(ARTIFACT, { mode: 'restricted', org_allowed: true })).rejects.toMatchObject({
      status: 403,
      code: 'share_org_required',
      message: reason,
    });
  });
});

// Stats are owner-only and addressed like every other workspace route, so a
// refusal has to keep its code: the panel picks its copy from it.
describe('artifact stats routes', () => {
  const ARTIFACT = { id: '7db94eb8f0a54c7e9c1d2b3a4f5e6d70', projectId: 'proj-1' };
  const BASE_PATH = '/api/v1/artifacts/workspace/proj-1/7db94eb8f0a54c7e9c1d2b3a4f5e6d70';
  const ok = (body) => ({ ok: true, status: 200, json: async () => body });

  it('reads stats from the workspace stats route', async () => {
    authFetch.mockResolvedValueOnce(ok({ tracking: true, total_views: 3 }));

    const stats = await loadArtifactStats(ARTIFACT);

    expect(authFetch.mock.calls.at(-1)[0]).toBe(`${BASE_PATH}/stats`);
    expect(stats.total_views).toBe(3);
  });

  it('switches tracking with a PUT that carries only the new value', async () => {
    authFetch.mockResolvedValueOnce(ok({ tracking: false }));

    await expect(setArtifactTracking(ARTIFACT, false)).resolves.toEqual({ tracking: false });

    const [url, options] = authFetch.mock.calls.at(-1);
    expect(url).toBe(`${BASE_PATH}/stats/tracking`);
    expect(options.method).toBe('PUT');
    expect(JSON.parse(options.body)).toEqual({ enabled: false });
  });

  it('keeps the code, status and message of a refusal', async () => {
    authFetch.mockResolvedValueOnce({
      ok: false,
      status: 409,
      json: async () => ({
        detail: { code: 'stats_owned_by_other_account', message: 'Published under another account.' },
      }),
    });

    const err = await loadArtifactStats(ARTIFACT).catch((e) => e);

    expect(err.status).toBe(409);
    expect(err.code).toBe('stats_owned_by_other_account');
    expect(err.message).toBe('Published under another account.');
  });

  it('refuses an artifact with no full identity', async () => {
    await expect(loadArtifactStats({ id: '7db94eb8' })).rejects.toThrow('Artifact has no full identity');
    await expect(setArtifactTracking({}, true)).rejects.toThrow('Artifact has no full identity');
    await expect(loadArtifactStatsViewer({}, 'v_1')).rejects.toThrow('Artifact has no full identity');
    await expect(deleteArtifactStats({})).rejects.toThrow('Artifact has no full identity');
  });

  // ENG-4455: the email gate travels with the analytics switch, or alone.
  it.each([
    [{ tracking: true, require_email: true }, { enabled: true, require_email: true }],
    [{ require_email: false }, { require_email: false }],
  ])('saves analytics settings %j as %j', async (settings, body) => {
    authFetch.mockResolvedValueOnce(ok({ tracking: true, require_email: false }));

    await setArtifactTracking(ARTIFACT, settings);

    const [url, options] = authFetch.mock.calls.at(-1);
    expect(url).toBe(`${BASE_PATH}/stats/tracking`);
    expect(JSON.parse(options.body)).toEqual(body);
  });

  it('keeps the credits refusal code when turning analytics on', async () => {
    authFetch.mockResolvedValueOnce({
      ok: false,
      status: 402,
      json: async () => ({ detail: { code: 'credits_required', message: 'Add credits to collect viewer analytics.' } }),
    });

    const err = await setArtifactTracking(ARTIFACT, true).catch((e) => e);

    expect(err.status).toBe(402);
    expect(err.code).toBe('credits_required');
  });

  it('reads one viewer from the viewers route, its id escaped', async () => {
    authFetch.mockResolvedValueOnce(ok({ viewer: { id: 'v/1' }, visits: [] }));

    const detail = await loadArtifactStatsViewer(ARTIFACT, 'v/1');

    expect(authFetch.mock.calls.at(-1)[0]).toBe(`${BASE_PATH}/stats/viewers/v%2F1`);
    expect(detail.visits).toEqual([]);
  });

  it('deletes analytics with a DELETE on the stats route', async () => {
    authFetch.mockResolvedValueOnce({ ok: true, status: 204 });

    await expect(deleteArtifactStats(ARTIFACT)).resolves.toEqual({ ok: true });

    const [url, options] = authFetch.mock.calls.at(-1);
    expect(url).toBe(`${BASE_PATH}/stats`);
    expect(options.method).toBe('DELETE');
  });
});

/*
 * The export route is addressed by the project and artifact segments of the
 * card's draft URL, and its body names the format alone: the route always
 * exports the primary file and answers 422 to a path or any other field.
 */
describe('requestArtifactExport', () => {
  const ARTIFACT_ID = '7db94eb8f0a54c7e9c1d2b3a4f5e6d70';
  const RESULT = {
    filename: 'report.docx',
    draftUrl: `/api/v1/artifacts/drafts/proj-1/${ARTIFACT_ID}/report.docx`,
    serveUrl: '',
    omittedCount: 0,
    scriptsDropped: false,
  };

  it('posts only the format to the route named by the draft URL', async () => {
    authFetch.mockClear();
    authFetch.mockResolvedValueOnce({ ok: true, status: 200, json: () => Promise.resolve(RESULT) });

    const result = await requestArtifactExport(`/api/v1/artifacts/drafts/proj-1/${ARTIFACT_ID}/docs/report.md`, 'docx');

    expect(result).toEqual(RESULT);
    const [url, options] = authFetch.mock.calls[0];
    expect(url).toBe(`/api/v1/artifacts/workspace/proj-1/${ARTIFACT_ID}/export`);
    expect(options.method).toBe('POST');
    expect(JSON.parse(options.body)).toStrictEqual({ format: 'docx' });
  });

  it('addresses a local-tenancy artifact through the local project ref', async () => {
    authFetch.mockClear();
    authFetch.mockResolvedValueOnce({ ok: true, status: 200, json: () => Promise.resolve(RESULT) });

    await requestArtifactExport(`/api/v1/artifacts/drafts/local/${ARTIFACT_ID}/report.md`, 'html');

    expect(authFetch.mock.calls[0][0]).toBe(`/api/v1/artifacts/workspace/local/${ARTIFACT_ID}/export`);
  });

  it('keeps an encoded segment one segment', async () => {
    authFetch.mockClear();
    authFetch.mockResolvedValueOnce({ ok: true, status: 200, json: () => Promise.resolve(RESULT) });

    await requestArtifactExport(`/api/v1/artifacts/drafts/a%2Fb/${ARTIFACT_ID}/report.md`, 'html');

    expect(authFetch.mock.calls[0][0]).toBe(`/api/v1/artifacts/workspace/a%2Fb/${ARTIFACT_ID}/export`);
  });

  it('carries the status of a refusal on the error', async () => {
    authFetch.mockResolvedValueOnce({ ok: false, status: 429, json: () => Promise.resolve({ detail: 'busy' }) });

    await expect(requestArtifactExport(`/api/v1/artifacts/drafts/proj-1/${ARTIFACT_ID}/report.md`, 'docx'))
      .rejects.toMatchObject({ status: 429 });
  });

  it.each(exportCases.unaddressableDraftUrls)('sends nothing for $label', async ({ draftUrl }) => {
    authFetch.mockClear();

    await expect(requestArtifactExport(draftUrl, 'docx')).rejects.toThrow();

    expect(authFetch).not.toHaveBeenCalled();
  });
});

// The viewer's chat bar (ENG-4227) streams one quick edit as named SSE events.
describe('streamQuickEdit', () => {
  const artifact = { id: '7db94eb8f0a54c7e9c1d2b3a4f5e6d70', projectId: 'proj-1' };
  const sseResponse = (frames) => new Response(new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder();
      // Split mid-frame so the parser has to carry a partial frame over.
      const text = frames.join('');
      controller.enqueue(encoder.encode(text.slice(0, 30)));
      controller.enqueue(encoder.encode(text.slice(30)));
      controller.close();
    },
  }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  const frame = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

  afterEach(() => { authFetch.mockReset(); });

  it('posts the request and hands every event over by name', async () => {
    authFetch.mockResolvedValue(sseResponse([
      frame('route', { route: 'edit', confidence: 0.93, ms: 120 }),
      frame('progress', { stage: 'writing' }),
      frame('done', { status: 'applied', summary: 'Made the title blue.', revisionId: 'r2', previousRevisionId: 'r1', changed: ['index.html'], check: null, ms: 900 }),
    ]));
    const events = [];
    const body = { message: 'Make the title blue', history: [], expectedRevisionId: 'r1', conversationId: null, forceRoute: null };

    await streamQuickEdit(artifact, body, { onEvent: (event) => events.push(event) });

    const [url, init] = authFetch.mock.calls[0];
    expect(url).toBe('/api/v1/artifacts/workspace/proj-1/7db94eb8f0a54c7e9c1d2b3a4f5e6d70/quick-edits');
    expect(init.method).toBe('POST');
    expect(init.headers.Accept).toBe('text/event-stream');
    expect(JSON.parse(init.body)).toEqual(body);
    expect(events.map((event) => event.type)).toEqual(['route', 'progress', 'done']);
    expect(events[2]).toMatchObject({ status: 'applied', revisionId: 'r2', previousRevisionId: 'r1' });
  });

  it('throws a refusal with its status and detail before any event', async () => {
    authFetch.mockResolvedValue(new Response(
      JSON.stringify({ detail: { message: 'stale', currentRevision: { id: 'r3' } } }),
      { status: 409, headers: { 'Content-Type': 'application/json' } },
    ));
    const onEvent = vi.fn();

    await expect(streamQuickEdit(artifact, { message: 'x' }, { onEvent })).rejects.toMatchObject({
      status: 409,
      detail: { currentRevision: { id: 'r3' } },
    });
    expect(onEvent).not.toHaveBeenCalled();
  });
});

describe('undoQuickEdit', () => {
  const artifact = { id: '7db94eb8f0a54c7e9c1d2b3a4f5e6d70', projectId: 'proj-1' };
  afterEach(() => { authFetch.mockReset(); });

  it('posts the edit id and the expected revision to the undo route', async () => {
    authFetch.mockResolvedValue(new Response(JSON.stringify({
      editId: 'qe1', restored: ['index.html'], removed: [], revision: { id: 'r3' },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));

    await expect(undoQuickEdit(artifact, 'qe1', { expectedRevisionId: 'r2' })).resolves.toMatchObject({ revision: { id: 'r3' } });

    const [url, init] = authFetch.mock.calls[0];
    expect(url).toBe('/api/v1/artifacts/workspace/proj-1/7db94eb8f0a54c7e9c1d2b3a4f5e6d70/quick-edits/qe1/undo');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ expectedRevisionId: 'r2' });
  });

  it('keeps the reason and paths of a refusal', async () => {
    authFetch.mockResolvedValue(new Response(JSON.stringify({
      detail: { message: 'changed', reason: 'files_changed', paths: ['app.js'] },
    }), { status: 409, headers: { 'Content-Type': 'application/json' } }));

    await expect(undoQuickEdit(artifact, 'qe1')).rejects.toMatchObject({
      status: 409, detail: { reason: 'files_changed', paths: ['app.js'] },
    });
    expect(JSON.parse(authFetch.mock.calls[0][1].body)).toEqual({ expectedRevisionId: null });
  });
});

describe('renameArtifact', () => {
  afterEach(() => { authFetch.mockReset(); });

  it('renames through PATCH on the workspace route', async () => {
    authFetch.mockResolvedValueOnce(new Response(JSON.stringify({ name: 'New', linkTitle: 'updated' }), { status: 200 }));
    const result = await renameArtifact({ id: 'aaaaaaaaaaaa4aaa8aaaaaaaaaaaaaaa', projectId: 'p1' }, 'New');
    expect(result).toEqual({ name: 'New', linkTitle: 'updated' });
    const [url, init] = authFetch.mock.calls.at(-1);
    expect(url).toMatch(/\/artifacts\/workspace\/p1\/aaaaaaaaaaaa4aaa8aaaaaaaaaaaaaaa$/);
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body)).toEqual({ name: 'New' });
  });

  it('turns a 422 detail into the error text', async () => {
    authFetch.mockResolvedValueOnce(new Response(JSON.stringify({ detail: "The name can't be empty." }), { status: 422 }));
    await expect(renameArtifact({ id: 'aaaaaaaaaaaa4aaa8aaaaaaaaaaaaaaa', projectId: 'p1' }, ' '))
      .rejects.toThrow("The name can't be empty.");
  });
});
