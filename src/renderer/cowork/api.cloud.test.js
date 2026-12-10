// The cloud base switch (ENG-4938): the same calls against the desktop's
// cloud pass-through, with each refusal stamped with what it means.
import { afterEach, describe, it, expect, vi } from 'vitest';
import { BASE, CLOUD_BASE, cloudApi, fetchSchedules, moveArtifactToCloud, previewMoveArtifactToCloud } from './api';

function respond(status, body) {
  return vi.fn(async () => new Response(body == null ? null : JSON.stringify(body), {
    status, headers: { 'Content-Type': 'application/json' },
  }));
}

afterEach(() => vi.unstubAllGlobals());

describe('cloud API base', () => {
  it('sends the same call under /api/v1/cloud', async () => {
    const fetchMock = respond(200, { schedules: [] });
    vi.stubGlobal('fetch', fetchMock);
    expect(CLOUD_BASE).toBe(`${BASE}/cloud`);
    await cloudApi.fetchSchedules();
    expect(fetchMock.mock.calls[0][0]).toBe(`${BASE}/cloud/schedules/`);
    await cloudApi.pauseSchedule('s 1');
    expect(fetchMock.mock.calls[1][0]).toBe(`${BASE}/cloud/schedules/s%201/pause`);
    await cloudApi.listDatasourceConnections();
    expect(fetchMock.mock.calls[2][0]).toBe(`${BASE}/cloud/connectors/datasources/`);
    await cloudApi.fetchDatasourceCapabilities();
    expect(fetchMock.mock.calls[3][0]).toBe(`${BASE}/cloud/capabilities/datasources`);
  });

  it('leaves the local calls on the local base', async () => {
    const fetchMock = respond(200, { schedules: [] });
    vi.stubGlobal('fetch', fetchMock);
    await fetchSchedules();
    expect(fetchMock.mock.calls[0][0]).toBe(`${BASE}/schedules/`);
  });

  it('throws a cloud read with its kind instead of answering softly', async () => {
    vi.stubGlobal('fetch', respond(409, { detail: { code: 'cloud_sign_in_required' } }));
    await expect(cloudApi.fetchSchedules()).rejects.toMatchObject({ status: 409, cloudKind: 'signedOut' });
    vi.stubGlobal('fetch', respond(404, { detail: { code: 'cloud_unavailable' } }));
    await expect(cloudApi.fetchProjects()).rejects.toMatchObject({ cloudKind: 'unavailable' });
    vi.stubGlobal('fetch', respond(502, { detail: 'bad gateway' }));
    await expect(cloudApi.fetchArtifactsStrict()).rejects.toMatchObject({ cloudKind: 'unreachable' });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    await expect(cloudApi.listDatasourceConnections()).rejects.toMatchObject({ cloudKind: 'unreachable' });
  });

  it('a cloud database call needs no org mode', async () => {
    const fetchMock = respond(201, { id: 1, status: 'pending' });
    vi.stubGlobal('fetch', fetchMock);
    await expect(cloudApi.createDatasourceConnection({ name: 'x' })).resolves.toMatchObject({ id: 1 });
  });

  it('moves an artifact through the desktop routes', async () => {
    const fetchMock = respond(200, { files: 2, bytes: 10, leftBehind: [], localConnectors: [], published: false, link: null });
    vi.stubGlobal('fetch', fetchMock);
    await previewMoveArtifactToCloud({ projectId: 'p', artifactId: 'a' });
    expect(fetchMock.mock.calls[0][0]).toBe(`${BASE}/artifacts/move-to-cloud/preview`);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ projectId: 'p', artifactId: 'a' });
    vi.stubGlobal('fetch', respond(422, { detail: { code: 'bundle_refused', message: 'Too large' } }));
    await expect(moveArtifactToCloud({ projectId: 'p', artifactId: 'a' })).rejects.toMatchObject({ code: 'bundle_refused', message: 'Too large' });
  });
});

describe('cloud runs and models through the pass-through', () => {
  it('reads the cloud model catalog', async () => {
    const fetchMock = respond(200, { recommendedModels: { 'minds-cloud': ['m1'] } });
    vi.stubGlobal('fetch', fetchMock);
    await cloudApi.fetchRecommendedModels();
    expect(fetchMock.mock.calls[0][0]).toBe(`${BASE}/cloud/settings/recommended-models`);
  });

  it('reads a cloud run and stops it through responses/cancel', async () => {
    const fetchMock = vi.fn(async (url) => new Response(JSON.stringify(
      String(url).includes('/items') ? { items: [], has_more: false } : { id: 'c1', title: 'Run' },
    ), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    await cloudApi.fetchSession('c1');
    expect(fetchMock.mock.calls.every(([u]) => String(u).startsWith(`${BASE}/cloud/conversations/c1`))).toBe(true);
    await cloudApi.fetchInFlightStatus('c1');
    expect(fetchMock.mock.calls.at(-1)[0]).toBe(`${BASE}/cloud/responses/in-flight?conversation_id=c1`);
    await expect(cloudApi.cancelResponse('c1')).resolves.toMatchObject({ status: 'ok' });
    expect(fetchMock.mock.calls.at(-1)[0]).toBe(`${BASE}/cloud/responses/cancel`);
  });

  it('streams a cloud run with fetch from the cloud tail', async () => {
    const enc = new TextEncoder();
    const body = new ReadableStream({
      start(c) {
        c.enqueue(enc.encode('data: {"type":"response.output_text.delta","delta":"Hi"}\n\n'));
        c.enqueue(enc.encode('data: {"type":"response.completed"}\n\n'));
        c.close();
      },
    });
    const fetchMock = vi.fn(async () => new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }));
    vi.stubGlobal('fetch', fetchMock);
    const chunks = [];
    await new Promise((resolve) => {
      cloudApi.tailInFlight('c1', { onChunk: (d) => chunks.push(d), onDone: resolve, onError: resolve });
    });
    expect(String(fetchMock.mock.calls[0][0]).startsWith(`${BASE}/cloud/responses/tail?conversation_id=c1`)).toBe(true);
    expect(chunks).toEqual(['Hi']);
  });
});
