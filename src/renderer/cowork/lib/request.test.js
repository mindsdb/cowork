import { describe, it, expect } from 'vitest';
import { jsonInit, readJson } from './request';

const answer = (status, body) => new Response(body === undefined ? null : JSON.stringify(body), { status });

describe('readJson', () => {
  it('reads a 2xx answer as JSON', async () => {
    await expect(readJson(answer(200, { id: 1 }))).resolves.toEqual({ id: 1 });
  });

  it('answers a 204 with { ok: true }, or what the caller names', async () => {
    await expect(readJson(answer(204))).resolves.toEqual({ ok: true });
    await expect(readJson(answer(204), { noContent: null })).resolves.toBeNull();
  });

  it('answers a 404 with notFound when the caller gives one, and throws otherwise', async () => {
    await expect(readJson(answer(404, { detail: 'Not Found' }), { notFound: null })).resolves.toBeNull();
    await expect(readJson(answer(404, { detail: 'Not Found' }))).rejects.toMatchObject({ status: 404 });
  });

  it('throws one shape for every refusal: message, status, code and detail', async () => {
    const body = { detail: { code: 'name_taken', message: 'You already have one.' } };
    await expect(readJson(answer(409, body))).rejects.toMatchObject({
      message: 'You already have one.', status: 409, code: 'name_taken', detail: body.detail, body,
    });
  });

  it("uses the caller's fallback when the body names nothing readable", async () => {
    const html = new Response('<html>Bad gateway</html>', { status: 502 });
    await expect(readJson(html, { fallback: (status) => `Doc request failed (${status})` }))
      .rejects.toMatchObject({ message: 'Doc request failed (502)', status: 502, code: null, detail: null });
  });
});

describe('jsonInit', () => {
  it('sends JSON unless the caller set the type', () => {
    expect(jsonInit({ method: 'POST' }).headers).toEqual({ 'Content-Type': 'application/json' });
    expect(jsonInit({ headers: { 'Content-Type': 'text/plain' } }).headers).toEqual({ 'Content-Type': 'text/plain' });
  });

  it('leaves a form alone, so the browser writes its boundary', () => {
    const form = new FormData();
    expect(jsonInit({ method: 'POST', body: form })).toEqual({ method: 'POST', body: form });
  });
});
