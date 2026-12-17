import { execFileSync } from 'node:child_process';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CONTINUE_DELIVERIES, CONTINUE_LINES, CONTINUE_NOT_DUE, CONTINUE_UNAVAILABLE, ENGINE_RECORDS_DELETED, LINE_HARNESSES, SESSION_CONTINUE_PATH,
} from '../../../../shared/factory-contract';

vi.mock('../../api', async importActual => ({ ...await importActual<typeof import('../../api')>(), authFetch: vi.fn() }));

import { authFetch } from '../../api';
import { parseContinueAnswer, parseContinueDue, postContinue, readContinueDue, sessionContinuePath } from './sessionContinue';

const SESSION = '3b2f6a9e-1c44-4d5e-9e8a-6f0b2a1c7d55';

function answer(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

beforeEach(() => {
  vi.mocked(authFetch).mockReset();
});

describe("Continue's read", () => {
  it('GETs the session’s continue route and answers whether the line is due, with its ask and line', async () => {
    vi.mocked(authFetch).mockResolvedValue(answer(200, { due: true, ask_id: 'so-1', line: 'sign_off' }));
    expect(await readContinueDue(SESSION, new AbortController().signal)).toEqual({ due: true, ask_id: 'so-1', line: 'sign_off' });
    expect(sessionContinuePath(SESSION)).toBe(`/factory/sessions/${SESSION}/continue`);
    const [url, init] = vi.mocked(authFetch).mock.calls[0] as [string, RequestInit];
    expect(url.endsWith(sessionContinuePath(SESSION))).toBe(true);
    expect(init.method).toBeUndefined();
  });

  it('reads a session the sidecar does not know as not due', async () => {
    vi.mocked(authFetch).mockResolvedValue(answer(404, { detail: 'session_not_found' }));
    expect(await readContinueDue(SESSION, new AbortController().signal)).toEqual({ due: false, ask_id: null, line: null });
  });

  it.each(['plan_approved', 'keep_planning'] as const)('reads the line of a plan’s answer (%s)', async line => {
    vi.mocked(authFetch).mockResolvedValue(answer(200, { due: true, ask_id: 'plan-1', line }));
    expect(await readContinueDue(SESSION, new AbortController().signal)).toEqual({ due: true, ask_id: 'plan-1', line });
  });

  it.each([
    ['a 500', answer(500, { detail: 'boom' })],
    ['an answer with no due', answer(200, { ask_id: 'so-1', line: 'sign_off' })],
    ['an answer whose ask is not a string', answer(200, { due: true, ask_id: 7, line: 'sign_off' })],
    ['an answer with no line', answer(200, { due: true, ask_id: 'so-1' })],
    ['an answer of another line', answer(200, { due: true, ask_id: 'so-1', line: 'go_on' })],
  ])('rejects %s', async (_name, response) => {
    vi.mocked(authFetch).mockResolvedValue(response);
    await expect(readContinueDue(SESSION, new AbortController().signal)).rejects.toThrow();
  });
});

describe("Continue's click", () => {
  it.each(['window', 'sent'] as const)('POSTs to the session’s continue route and answers how the line went (%s)', async delivery => {
    vi.mocked(authFetch).mockResolvedValue(answer(200, { delivery, ask_id: 'so-1', line: 'sign_off' }));
    expect(await postContinue(SESSION)).toEqual({ ok: true, answer: { delivery, ask_id: 'so-1', line: 'sign_off' } });
    const [url, init] = vi.mocked(authFetch).mock.calls[0] as [string, RequestInit];
    expect(url.endsWith(sessionContinuePath(SESSION))).toBe(true);
    expect(init.method).toBe('POST');
    expect(init.body).toBeUndefined();
  });

  /* Only `unavailable` is a failure a later try can get past. */
  it.each([
    ['a 409 continue_not_due', answer(409, { detail: CONTINUE_NOT_DUE }), 'not_due'],
    ['a 409 records_deleted', answer(409, { detail: ENGINE_RECORDS_DELETED }), 'records_deleted'],
    ['a 409 with another detail', answer(409, { detail: 'conflict' }), 'unavailable'],
    ['a 409 with no JSON body', new Response('busy', { status: 409 }), 'unavailable'],
    ['a 503 continue_unavailable', answer(503, { detail: CONTINUE_UNAVAILABLE }), 'unavailable'],
    ['a 404', answer(404, { detail: 'session_not_found' }), 'unavailable'],
    ['an answer of another shape', answer(200, { delivery: 'typed', ask_id: 'so-1', line: 'sign_off' }), 'unavailable'],
    ['an answer with no line', answer(200, { delivery: 'window', ask_id: 'so-1' }), 'unavailable'],
  ])('reads %s as %s', async (_name, response, refusal) => {
    vi.mocked(authFetch).mockResolvedValue(response);
    expect(await postContinue(SESSION)).toEqual({ ok: false, refusal });
  });

  it('reads a failed request as unavailable, and never rejects', async () => {
    vi.mocked(authFetch).mockRejectedValue(new TypeError('Failed to fetch'));
    expect(await postContinue(SESSION)).toEqual({ ok: false, refusal: 'unavailable' });
  });
});

/* The window's continue route, its answers' shapes, its refusal details
   and the harnesses with a line sender, each checked against the paired
   sidecar's own constant, model and router. */
describe("Continue's contract with the sidecar", () => {
  const sidecar = process.env.FACTORY_SIDECAR_CHECKOUT;
  it.skipIf(!sidecar)("matches the paired sidecar's continue route, its methods, answers, refusal details and line harnesses", () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, typing',
      'from cowork.factory import contract',
      'from cowork.factory.launch_routes import FACTORY_PREFIX',
      'from cowork.factory.router import router',
      'from cowork.factory.sign_off_line import LINE_HARNESSES',
      'methods = sorted(method for route in router.routes',
      '                 if FACTORY_PREFIX + getattr(route, "path", "") == contract.SESSION_CONTINUE_PATH for method in route.methods)',
      'print(json.dumps([',
      '    [contract.SESSION_CONTINUE_PATH, contract.CONTINUE_NOT_DUE, contract.CONTINUE_UNAVAILABLE],',
      '    methods, sorted(LINE_HARNESSES),',
      '    sorted(contract.SessionContinue.model_fields), sorted(contract.SessionContinueSent.model_fields),',
      '    list(typing.get_args(contract.ContinueDelivery)),',
      '    list(typing.get_args(contract.ContinueLine)),',
      ']))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    const [constants, methods, harnesses, due, sent, deliveries, lines] = JSON.parse(output) as string[][];
    expect(constants).toEqual([SESSION_CONTINUE_PATH, CONTINUE_NOT_DUE, CONTINUE_UNAVAILABLE]);
    expect(methods).toEqual(['GET', 'POST']);
    expect(harnesses).toEqual([...LINE_HARNESSES].sort());
    expect(due).toEqual(Object.keys(parseContinueDue({ due: false, ask_id: null, line: null })).sort());
    expect(sent).toEqual(Object.keys(parseContinueAnswer({ delivery: 'sent', ask_id: 'so-1', line: 'sign_off' })).sort());
    expect(deliveries).toEqual([...CONTINUE_DELIVERIES]);
    expect(lines).toEqual([...CONTINUE_LINES]);
  }, 30_000);
});
