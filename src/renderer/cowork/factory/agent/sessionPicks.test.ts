import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionPicksWrite } from '../../../../shared/factory-contract';
import { MalformedBody } from '../health/parseHelpers';

vi.mock('../../api', async importActual => ({ ...await importActual<typeof import('../../api')>(), authFetch: vi.fn() }));

import { authFetch } from '../../api';
import { parseSessionPicks, saveSessionPicks, sessionPicksPath } from './sessionPicks';

const SESSION = '3b2f6a9e-1c44-4d5e-9e8a-6f0b2a1c7d55';
const PICKS: SessionPicksWrite = { model: 'claude-opus-5-5', effort: 'max', ultracode: false };

function answer(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

beforeEach(() => {
  vi.mocked(authFetch).mockReset();
});

describe('a hosted agent’s picks save', () => {
  it('PUTs the picks as JSON to the session’s picks route, and answers the saved picks', async () => {
    vi.mocked(authFetch).mockResolvedValue(answer(200, { ...PICKS, effort: 'high' }));
    expect(await saveSessionPicks(SESSION, PICKS)).toEqual({ ok: true, picks: { ...PICKS, effort: 'high' } });
    const [url, init] = vi.mocked(authFetch).mock.calls[0] as [string, RequestInit];
    expect(sessionPicksPath(SESSION)).toBe(`/factory/sessions/${SESSION}/picks`);
    expect(url.endsWith(sessionPicksPath(SESSION))).toBe(true);
    expect(init).toMatchObject({ method: 'PUT', headers: { 'Content-Type': 'application/json' } });
    expect(JSON.parse(String(init.body))).toEqual(PICKS);
  });

  /* Only `failed` is a failure a later try can get past; the sidecar
     answers each refusal the same way again. */
  it.each([
    ['a 409 picks_locked', answer(409, { detail: 'picks_locked' }), 'locked'],
    ['a 409 with another detail', answer(409, { detail: 'conflict' }), 'failed'],
    ['a 422 effort_required', answer(422, { detail: 'effort_required' }), 'effort_required'],
    ['the standard 422 for an effort Claude Code doesn’t take', answer(422, { detail: [{ type: 'literal_error', loc: ['body', 'effort'] }] }), 'refused'],
    ['a 422 with no JSON body', new Response('bad', { status: 422 }), 'refused'],
    ['another status with the lock’s detail', answer(422, { detail: 'picks_locked' }), 'refused'],
    ['another status with the effort detail', answer(409, { detail: 'effort_required' }), 'failed'],
    ['a 404', answer(404, { detail: 'session_not_found' }), 'not_found'],
    ['a 409 with no JSON body', new Response('busy', { status: 409 }), 'failed'],
    ['a 500', answer(500, { detail: 'boom' }), 'failed'],
    ['a 503 with no JSON body', new Response('down', { status: 503 }), 'failed'],
    ['an answer of another shape', answer(200, { ...PICKS, ultracode: 'yes' }), 'failed'],
  ])('reads %s as %s', async (_name, response, reason) => {
    vi.mocked(authFetch).mockResolvedValue(response);
    expect(await saveSessionPicks(SESSION, PICKS)).toEqual({ ok: false, reason });
  });

  it('answers failed when the request rejects, and never rejects itself', async () => {
    vi.mocked(authFetch).mockRejectedValue(new Error('offline'));
    expect(await saveSessionPicks(SESSION, PICKS)).toEqual({ ok: false, reason: 'failed' });
  });

  it('reads null model and effort, and refuses a missing Ultracode or a model of another type', () => {
    expect(parseSessionPicks({ model: null, effort: null, ultracode: true })).toEqual({ model: null, effort: null, ultracode: true });
    expect(() => parseSessionPicks({ model: null, effort: null })).toThrow(MalformedBody);
    expect(() => parseSessionPicks({ model: 7, effort: null, ultracode: false })).toThrow(MalformedBody);
    expect(() => parseSessionPicks(null)).toThrow(MalformedBody);
  });
});
