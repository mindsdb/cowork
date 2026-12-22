import { afterEach, describe, it, expect, vi } from 'vitest';

vi.mock('electron', () => ({ app: { isPackaged: false } }));

import {
  validateAnthropic,
  validateOpenAICompatible,
  type HttpRequestOptions,
  type RequestFn,
} from './provider-validation';
import { MINDS_REQUEST_KIND_HEADER, MINDS_REQUEST_KIND_PROBE } from './minds-urls';

/*
 * These assert what goes on the wire, which is the whole defect: MindsHub bills
 * per model, so probing a model the wallet has to pay for is denied for an
 * account with no balance, and the denial is indistinguishable from a bad key.
 * A packaged desktop build runs THIS copy of the validators, not the sidecar's,
 * so without these the desktop half of the fix was covered by nothing.
 */
function recorder(status = 200, body = '{}') {
  const calls: Array<{ url: string; payload: any; headers: Record<string, string> }> = [];
  const request = async (url: string, options: HttpRequestOptions) => {
    calls.push({
      url,
      payload: options.body ? JSON.parse(options.body) : undefined,
      headers: options.headers,
    });
    return { status, body };
  };
  return { calls, request };
}

describe('validateMinds', () => {
  afterEach(() => vi.unstubAllEnvs());

  async function probe(key: string, launchHost: string, request: RequestFn) {
    vi.stubEnv('MINDS_API_HOST', launchHost);
    vi.resetModules();
    const { validateMinds } = await import('./provider-validation');
    return validateMinds(key, request);
  }

  it('probes the model the included allowance covers, never a wallet-billed one', async () => {
    const { calls, request } = recorder();
    const result = await probe('mdb_x', 'https://api.mindshub.ai', request);
    expect(result).toEqual({ ok: true });
    expect(calls[0].payload.model).toBe('mindshub_air');
  });

  it('derives the chat path per host, matching the sidecar', async () => {
    const { calls, request } = recorder();
    await probe('mdb_x', 'https://api.mindshub.ai', request);
    await probe('mdb_x', 'https://mdb.ai', request);
    await probe('mdb_x', 'https://mdb.ai.', request);
    await probe('mdb_x', 'https://inference.mdb.ai.', request);
    await probe('mdb_x', 'https://mdb.ai.gateway.example.test', request);
    await probe('mdb_x', 'https://api.mindshub.ai/v1', request);
    await probe('mdb_x', 'http://gateway.example.test:8800', request);
    expect(calls.map((c) => c.url)).toEqual([
      'https://api.mindshub.ai/v1/chat/completions',
      'https://mdb.ai/api/v1/chat/completions',
      'https://mdb.ai./api/v1/chat/completions',
      'https://inference.mdb.ai./api/v1/chat/completions',
      'https://mdb.ai.gateway.example.test/v1/chat/completions',
      'https://api.mindshub.ai/v1/chat/completions',
      'http://gateway.example.test:8800/v1/chat/completions',
    ]);
  });

  it('reports a rejected key as a bad key, not as an opaque status', async () => {
    const { request } = recorder(401, '{}');
    expect(await probe('mdb_bad', 'https://api.mindshub.ai', request)).toEqual({
      ok: false,
      error: 'Invalid API key',
    });
  });

  it('surfaces the gateway message on any other refusal', async () => {
    // A drained wallet still fails, and the operator-readable reason is the
    // gateway's, not "HTTP 402".
    const { request } = recorder(402, '{"error":{"message":"Wallet balance is empty."}}');
    expect(await probe('mdb_x', 'https://api.mindshub.ai', request)).toEqual({
      ok: false,
      error: 'Wallet balance is empty.',
    });
  });

  it('reports an unreachable host rather than throwing', async () => {
    const request = async () => {
      throw new Error('getaddrinfo ENOTFOUND');
    };
    const result = await probe('mdb_x', 'https://api.mindshub.ai', request);
    expect(result.ok).toBe(false);
    expect(result.error).toContain('Cannot connect');
  });

  it('marks the probe so the Traces list can hide it', async () => {
    const { calls, request } = recorder();
    await probe('mdb_x', 'https://api.mindshub.ai', request);
    expect(calls[0].headers[MINDS_REQUEST_KIND_HEADER]).toBe(MINDS_REQUEST_KIND_PROBE);
  });
});

describe('validateOpenAICompatible', () => {
  it('falls back to the free MindsHub model on a MindsHub host', async () => {
    const { calls, request } = recorder();
    await validateOpenAICompatible('mdb_x', 'https://api.mindshub.ai/v1', undefined, request);
    expect(calls[0].payload.model).toBe('mindshub_air');
  });

  it('keeps the generic default off a MindsHub host', async () => {
    const { calls, request } = recorder();
    await validateOpenAICompatible('sk_x', 'https://api.openai.com/v1', undefined, request);
    expect(calls[0].payload.model).toBe('gpt-5.5');
  });

  it('sends an explicit model as asked, MindsHub host or not', async () => {
    // The negative case: validating one model must never report a pass earned
    // by a different one.
    const { calls, request } = recorder();
    await validateOpenAICompatible('mdb_x', 'https://api.mindshub.ai/v1', 'sonnet', request);
    await validateOpenAICompatible('sk_x', 'https://api.openai.com/v1', 'gpt-4.1', request);
    expect(calls.map((c) => c.payload.model)).toEqual(['sonnet', 'gpt-4.1']);
  });

  it('appends /v1 only when the base carries no version segment', async () => {
    const { calls, request } = recorder();
    await validateOpenAICompatible('k', 'http://localhost:11434', 'llama', request);
    await validateOpenAICompatible('k', 'https://generativelanguage.googleapis.com/v1beta/openai', 'gemini-3.6-flash', request);
    expect(calls.map((c) => c.url)).toEqual([
      'http://localhost:11434/v1/chat/completions',
      'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    ]);
  });

  it('marks the probe on a MindsHub host, but not on a third-party endpoint', async () => {
    // The marker is our own header — sent to MindsHub, which reads it to hide the
    // probe from the Traces list, and to no arbitrary endpoint.
    const { calls, request } = recorder();
    await validateOpenAICompatible('mdb_x', 'https://api.mindshub.ai/v1', undefined, request);
    await validateOpenAICompatible('sk_x', 'https://api.openai.com/v1', 'gpt-4o', request);
    expect(calls[0].headers[MINDS_REQUEST_KIND_HEADER]).toBe(MINDS_REQUEST_KIND_PROBE);
    expect(calls[1].headers[MINDS_REQUEST_KIND_HEADER]).toBeUndefined();
  });
});

describe('validateAnthropic', () => {
  it('sends the model the caller asked for to the messages endpoint', async () => {
    const { calls, request } = recorder();
    await validateAnthropic('sk-ant-x', 'claude-sonnet-4-6', request);
    expect(calls[0].url).toBe('https://api.anthropic.com/v1/messages');
    expect(calls[0].payload.model).toBe('claude-sonnet-4-6');
  });
});
