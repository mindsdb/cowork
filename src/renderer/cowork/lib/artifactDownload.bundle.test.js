/*
 * Download of a multi-file HTML artifact (ENG-5509): the server's
 * `/download?format=auto` route answers a .zip of the folder or the page, on
 * desktop and web alike, through the authenticated fetch. A server without
 * the route falls back to today's page download, and "Download page only"
 * is that same page download.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  host: { getApiOrigin: () => 'https://cowork.example', isWeb: true, isMobileShell: false },
  downloadUrl: vi.fn(() => true),
  downloadBlob: vi.fn(() => true),
  downloadAuthenticatedResource: vi.fn(async () => true),
  fetchAuthenticatedResponse: vi.fn(),
  reportDownloaded: vi.fn(),
}));

vi.mock('../../platform/host', () => ({ host: mocks.host }));
vi.mock('./browserDownload', async (importOriginal) => ({
  ...(await importOriginal()),
  downloadUrl: mocks.downloadUrl,
  downloadBlob: mocks.downloadBlob,
}));
vi.mock('./authenticatedResource', () => ({
  downloadAuthenticatedResource: mocks.downloadAuthenticatedResource,
  fetchAuthenticatedResponse: mocks.fetchAuthenticatedResponse,
}));
vi.mock('./artifactShareAnalytics', () => ({ reportDownloaded: mocks.reportDownloaded }));

import { bundleDownloadFilename, downloadArtifactFile } from './artifactDownload';

const ID = '11111111111111111111111111111111';
const DRAFT = `/api/v1/artifacts/drafts/proj-1/${ID}/index.html`;
const DOWNLOAD = `https://cowork.example/api/v1/artifacts/workspace/proj-1/${ID}/download?format=auto`;
const deck = { id: ID, draftUrl: DRAFT, path: '/p/.anton/artifacts/q4-deck/index.html', title: 'Q4 deck' };

function zipResponse(headers = {}) {
  return {
    headers: new Headers({ 'Content-Type': 'application/zip', ...headers }),
    blob: vi.fn(async () => new Blob(['PK'], { type: 'application/zip' })),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.host.isWeb = true;
  mocks.host.isMobileShell = false;
});

describe('downloadArtifactFile: a multi-file HTML artifact', () => {
  it.each([['web', true], ['desktop', false]])('on %s, saves the download route\'s .zip under the server\'s name', async (_name, isWeb) => {
    mocks.host.isWeb = isWeb;
    mocks.fetchAuthenticatedResponse.mockResolvedValue(
      zipResponse({ 'Content-Disposition': 'attachment; filename="q4-deck.zip"' }),
    );

    await expect(downloadArtifactFile(deck, { entry: 'viewer' })).resolves.toBe(true);

    expect(mocks.fetchAuthenticatedResponse).toHaveBeenCalledWith(DOWNLOAD);
    expect(mocks.downloadBlob).toHaveBeenCalledWith(expect.any(Blob), 'q4-deck.zip');
    expect(mocks.downloadUrl).not.toHaveBeenCalled();
    expect(mocks.downloadAuthenticatedResource).not.toHaveBeenCalled();
    expect(mocks.reportDownloaded).toHaveBeenCalledWith(deck, { entry: 'viewer', kind: 'file' });
  });

  it.each([
    ['a server without the route (404)', Object.assign(new Error('nf'), { status: 404 })],
    ['a method the route lacks (405)', Object.assign(new Error('m'), { status: 405 })],
    ['another 4xx (422)', Object.assign(new Error('r'), { status: 422 })],
    ['a network error', new TypeError('Failed to fetch')],
    ['an abort', new DOMException('aborted', 'AbortError')],
  ])('falls back to the page download on %s', async (_name, error) => {
    mocks.fetchAuthenticatedResponse.mockRejectedValue(error);

    await expect(downloadArtifactFile(deck)).resolves.toBe(true);

    expect(mocks.downloadAuthenticatedResource).toHaveBeenCalledWith(
      `https://cowork.example${DRAFT}?download=1`, 'index.html',
    );
  });

  it.each([413, 500, 503])('does not save the page alone in silence when the route refuses the folder (%s)', async (status) => {
    mocks.fetchAuthenticatedResponse.mockRejectedValue(Object.assign(new Error('refused'), { status }));

    await expect(downloadArtifactFile(deck)).resolves.toBe(false);

    expect(mocks.downloadAuthenticatedResource).not.toHaveBeenCalled();
    expect(mocks.downloadBlob).not.toHaveBeenCalled();
    expect(mocks.reportDownloaded).not.toHaveBeenCalled();
  });

  it('keeps the file download for a fullstack app, whose page is only its shell', async () => {
    const app = { ...deck, type: 'fullstack-stateless-app' };

    await expect(downloadArtifactFile(app)).resolves.toBe(true);

    expect(mocks.fetchAuthenticatedResponse).not.toHaveBeenCalled();
    expect(mocks.downloadAuthenticatedResource).toHaveBeenCalledTimes(1);
  });

  it('saves the page alone for "Download page only"', async () => {
    await expect(downloadArtifactFile(deck, { pageOnly: true })).resolves.toBe(true);

    expect(mocks.fetchAuthenticatedResponse).not.toHaveBeenCalled();
    expect(mocks.downloadAuthenticatedResource).toHaveBeenCalledWith(
      `https://cowork.example${DRAFT}?download=1`, 'index.html',
    );
  });

  it('keeps the file download for anything but an HTML artifact', async () => {
    const sheet = { id: ID, draftUrl: `/api/v1/artifacts/drafts/proj-1/${ID}/model.xlsx`, path: '/p/model.xlsx' };

    await expect(downloadArtifactFile(sheet)).resolves.toBe(true);

    expect(mocks.fetchAuthenticatedResponse).not.toHaveBeenCalled();
    expect(mocks.downloadAuthenticatedResource).toHaveBeenCalledTimes(1);
  });

  it('saves nothing in the mobile shell', async () => {
    mocks.host.isMobileShell = true;

    await expect(downloadArtifactFile(deck)).resolves.toBe(false);

    expect(mocks.fetchAuthenticatedResponse).not.toHaveBeenCalled();
  });
});

describe('bundleDownloadFilename', () => {
  it("names a zip after the page when the server sends no name, and keeps a page's own name", () => {
    expect(bundleDownloadFilename(zipResponse(), 'index.html')).toBe('index.zip');
    expect(bundleDownloadFilename({ headers: new Headers({ 'Content-Type': 'text/html' }) }, 'index.html'))
      .toBe('index.html');
  });

  it('never takes a path from the server\'s name', () => {
    expect(bundleDownloadFilename(
      zipResponse({ 'Content-Disposition': 'attachment; filename="../../q4.zip"' }), 'index.html',
    )).toBe('q4.zip');
  });
});
