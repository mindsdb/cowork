import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  host: { getApiOrigin: () => 'https://cowork.example' },
  fetchAuthenticatedResponse: vi.fn(),
}));

vi.mock('../../platform/host', () => ({ host: mocks.host }));
vi.mock('./authenticatedResource', () => ({ fetchAuthenticatedResponse: mocks.fetchAuthenticatedResponse }));

import { artifactBundleDownloadUrl, artifactWorkspaceUrl, isMissingRoute, loadArtifactFiles } from './artifactBundle';

const ID = '11111111111111111111111111111111';
const WORKSPACE = `https://cowork.example/api/v1/artifacts/workspace/proj-1/${ID}`;

beforeEach(() => {
  mocks.fetchAuthenticatedResponse.mockReset();
});

describe('artifactWorkspaceUrl', () => {
  it('names the artifact its draft URL names', () => {
    expect(artifactWorkspaceUrl({ draftUrl: `/api/v1/artifacts/drafts/proj-1/${ID}/index.html` })).toBe(WORKSPACE);
  });

  it('falls back to the identity, then to the local project', () => {
    expect(artifactWorkspaceUrl({ id: ID, projectId: 'proj-1' })).toBe(WORKSPACE);
    expect(artifactWorkspaceUrl({ id: ID })).toBe(`https://cowork.example/api/v1/artifacts/workspace/local/${ID}`);
  });

  it.each([
    ['a .. project', { id: ID, projectId: '..' }],
    ['a . project', { id: ID, projectId: '.' }],
    ['an encoded .. in the draft URL', { draftUrl: `/api/v1/artifacts/drafts/%2E%2E/${ID}/index.html` }],
    ['an encoded .. artifact in the draft URL', { draftUrl: '/api/v1/artifacts/drafts/p/%2e%2e/index.html' }],
  ])('names nothing for %s, which would collapse onto another route', (_name, artifact) => {
    expect(artifactWorkspaceUrl(artifact)).toBe('');
  });

  it("never reads another origin's or an embedded draft URL", () => {
    expect(artifactWorkspaceUrl({ draftUrl: `https://evil.test/api/v1/artifacts/drafts/x/${ID}/index.html` })).toBe('');
    expect(artifactWorkspaceUrl({ draftUrl: 'data:text/html,<p>x</p>' })).toBe('');
    expect(artifactWorkspaceUrl({ title: 'no identity' })).toBe('');
  });
});

describe('artifactBundleDownloadUrl', () => {
  it('asks for the format', () => {
    expect(artifactBundleDownloadUrl({ id: ID, projectId: 'proj-1' })).toBe(`${WORKSPACE}/download?format=auto`);
    expect(artifactBundleDownloadUrl({ id: ID, projectId: 'proj-1' }, 'page')).toBe(`${WORKSPACE}/download?format=page`);
    expect(artifactBundleDownloadUrl({})).toBe('');
  });
});

describe('loadArtifactFiles', () => {
  it("reads the server's list", async () => {
    const listing = { multi_file: true, files: [{ path: 'index.html' }, { path: 'assets/logo.png' }], total_bytes: 9 };
    mocks.fetchAuthenticatedResponse.mockResolvedValue({ json: async () => listing });

    await expect(loadArtifactFiles({ id: ID, projectId: 'proj-1' })).resolves.toEqual(listing);
    expect(mocks.fetchAuthenticatedResponse).toHaveBeenCalledWith(`${WORKSPACE}/files`, { signal: undefined });
  });

  it('is null on a server without the route, or with no artifact to name', async () => {
    mocks.fetchAuthenticatedResponse.mockRejectedValue(Object.assign(new Error('nf'), { status: 404 }));
    await expect(loadArtifactFiles({ id: ID })).resolves.toBeNull();
    await expect(loadArtifactFiles({})).resolves.toBeNull();
  });

  it('rejects any other failure', async () => {
    mocks.fetchAuthenticatedResponse.mockRejectedValue(Object.assign(new Error('boom'), { status: 500 }));
    await expect(loadArtifactFiles({ id: ID })).rejects.toThrow('boom');
  });
});

describe('isMissingRoute', () => {
  it('is a 404 or a 405', () => {
    expect(isMissingRoute({ status: 404 })).toBe(true);
    expect(isMissingRoute({ status: 405 })).toBe(true);
    expect(isMissingRoute({ status: 403 })).toBe(false);
    expect(isMissingRoute(null)).toBe(false);
  });
});
