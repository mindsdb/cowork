import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

/* Mirrors api.streamIdleTimeout.test.js: without a host stub, happy-dom's
   web-auth path can spend the test's budget loading Keycloak. */
const hostMock = vi.hoisted(() => ({
  isWeb: true,
  isElectron: false,
  isMac: () => false,
  getApiOrigin: () => 'http://127.0.0.1:26866',
  getAccessToken: vi.fn(async () => null),
}));
vi.mock('../platform/host', async (importOriginal) => ({
  ...(await importOriginal()),
  host: hostMock,
}));

import { ANSWER_SOURCE_HEADER } from '../../shared/factory-contract';
import { streamNewSession, submitAnswer } from './api';
import AskUserCard from './components/AskUserCard';

const accepted = () => vi.fn(async () => new Response(JSON.stringify({ accepted: true }), { status: 200 }));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("an answer's source", () => {
  it('names the Inbox in its header for an answer sent from the Inbox, and stops with the caller', async () => {
    const fetchMock = accepted();
    vi.stubGlobal('fetch', fetchMock);
    const controller = new AbortController();
    await expect(submitAnswer('conv-1', 'ask:1', { values: ['pg'] }, { source: 'inbox', signal: controller.signal }))
      .resolves.toEqual({ accepted: true });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toMatch(/\/api\/v1\/responses\/answer$/);
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({ 'Content-Type': 'application/json', [ANSWER_SOURCE_HEADER]: 'inbox' });
    expect(JSON.parse(init.body)).toEqual({ conversation_id: 'conv-1', question_id: 'ask:1', values: ['pg'] });
    expect(init.signal).toBe(controller.signal);
  });

  it("sends no source for an answer from the agent's own tab", async () => {
    const fetchMock = accepted();
    vi.stubGlobal('fetch', fetchMock);
    await submitAnswer('conv-1', 'ask:2', { text: 'Keep both' }, {});
    await submitAnswer('conv-1', 'ask:3', { skipped: true });
    for (const [, init] of fetchMock.mock.calls) {
      expect(init.headers).not.toHaveProperty(ANSWER_SOURCE_HEADER);
      expect(init.headers['Content-Type']).toBe('application/json');
    }
  });

  it("sends no source from the chat's own question card", async () => {
    const fetchMock = accepted();
    vi.stubGlobal('fetch', fetchMock);
    const onAnswered = vi.fn();
    render(<AskUserCard conversationId="conv-1" onAnswered={onAnswered} step={{
      id: 'question-ask:1', badge: 'AskUser', status: 'in_progress',
      data: { question_id: 'ask:1', prompt: 'Which database?', select: 'one', allow_custom: false, timeout_s: 300, answer: null,
        options: [{ value: 'pg', label: 'postgres', detail: '' }, { value: 'my', label: 'mysql', detail: '' }] },
    }} />);
    await userEvent.click(screen.getByRole('button', { name: /mysql/i }));
    const answers = fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/responses/answer'));
    expect(answers).toHaveLength(1);
    expect(JSON.parse(answers[0][1].body)).toEqual({ conversation_id: 'conv-1', question_id: 'ask:1', values: ['my'] });
    expect(answers[0][1].headers).not.toHaveProperty(ANSWER_SOURCE_HEADER);
  });
});

/* A body that yields each scripted frame after its delay, then goes silent
   until the caller aborts. Mirrors api.streamIdleTimeout.test.js. */
const scriptedBody = (getSignal, script) => {
  const enc = new TextEncoder();
  let i = 0;
  return {
    getReader: () => ({
      read: () => new Promise((resolve, reject) => {
        const signal = getSignal();
        let timer = null;
        const abort = () => {
          clearTimeout(timer);
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        };
        if (signal.aborted) return abort();
        signal.addEventListener('abort', abort, { once: true });
        const step = script[i];
        if (!step) return;
        i += 1;
        timer = setTimeout(() => {
          signal.removeEventListener('abort', abort);
          resolve({ done: false, value: enc.encode(`data: ${JSON.stringify(step.frame)}\n\n`) });
        }, step.after);
      }),
    }),
  };
};

describe("a question's More time", () => {
  /* More time moves an open question's deadline. Its frame states the new
     wait in timeout_s, which the stream must wait out as it waits out a new
     question's, or it cancels a healthy turn as stalled. */
  it('waits out the new deadline that a response.ask_user_extended frame states', async () => {
    let signal;
    vi.stubGlobal('fetch', vi.fn(async (_url, options) => {
      signal = options.signal;
      return {
        ok: true,
        status: 200,
        body: scriptedBody(() => signal, [
          { after: 0, frame: { type: 'response.ask_user', question_id: 'q1', timeout_s: 0.03, conversation_id: 'conv-1' } },
          { after: 20, frame: { type: 'response.ask_user_extended', question_id: 'q1', timeout_s: 0.1, expires_at: '2026-12-08T12:00:00Z' } },
          /* Silent for 3x the 20ms idle window and past the first 30ms
             deadline, inside the extended 100ms one. */
          { after: 70, frame: { type: 'response.ask_user_answered', question_id: 'q1', status: 'answered' } },
          { after: 0, frame: { type: 'response.completed', conversation_id: 'conv-1' } },
        ]),
      };
    }));

    const result = await new Promise((resolve) => {
      streamNewSession('hi', {
        idleTimeoutMs: 20,
        onError: (message, event) => resolve({ kind: 'error', message, event }),
        onDone: () => resolve({ kind: 'done' }),
      });
    });

    expect(result.kind).toBe('done');
  });
});
