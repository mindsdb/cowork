import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { syncSettingsToDb, syncModelsToDb, syncModelsToDbWithRetry, modelLinesFrom } from './syncSettings';

// syncSettingsToDb PUTs each mapped key to `${BASE}/settings/:key`. We stub
// fetch and inspect which setting keys it wrote.
function settingKeysWritten(calls: any[]): string[] {
  return calls.map(([url]) => String(url).split('/settings/')[1]).filter(Boolean);
}

describe('syncSettingsToDb', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn(async () => ({ ok: true }) as Response);
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  // ─── ENG-739 regression: models must never be bulk-synced from .env ──
  it('never PUTs planning_model / coding_model / image_model, even when present in the lines', async () => {
    await syncSettingsToDb([
      'ANTON_MINDS_API_KEY=mdb_abc',
      'ANTON_PLANNING_PROVIDER=minds-cloud',
      'ANTON_PLANNING_MODEL=latest:sonnet',
      'ANTON_CODING_MODEL=latest:haiku',
      'ANTON_IMAGE_MODEL=gpt-image-2.6-sunburst',
    ]);
    const keys = settingKeysWritten(fetchMock.mock.calls);
    expect(keys).not.toContain('planning_model');
    expect(keys).not.toContain('coding_model');
    expect(keys).not.toContain('image_model');
    // The credential + provider still sync (only the model keys are excluded).
    expect(keys).toContain('minds_api_key');
    expect(keys).toContain('planning_provider');
  });

  // Memory settings change in the product and never reach .env, so a .env line
  // is stale by construction and must not overwrite the user's choice.
  it('never PUTs memory_mode / episodic_memory, even when present in the lines', async () => {
    await syncSettingsToDb([
      'ANTON_PLANNING_PROVIDER=minds-cloud',
      'ANTON_MEMORY_MODE=autopilot',
      'ANTON_EPISODIC_MEMORY=true',
    ]);
    const keys = settingKeysWritten(fetchMock.mock.calls);
    expect(keys).not.toContain('memory_mode');
    expect(keys).not.toContain('episodic_memory');
    expect(keys).toContain('planning_provider');
  });

  it('translates a minds-cloud provider to the minds_cloud enum when a minds key is present', async () => {
    await syncSettingsToDb([
      'ANTON_MINDS_API_KEY=mdb_abc',
      'ANTON_PLANNING_PROVIDER=openai-compatible',
    ]);
    const providerCall = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/settings/planning_provider'));
    expect(providerCall).toBeTruthy();
    expect(JSON.parse((providerCall![1] as any).body).value).toBe('minds_cloud');
  });

  // ─── A real BYO endpoint is never rewritten to MindsHub ──────────────
  //
  // A MindsHub key is not evidence of MindsHub routing: everyone who reaches
  // BYOK through MindsHub has both. Rewriting on the key alone stored
  // minds_cloud beside the user's own base URL and model, so prompts meant for
  // a local model went to the hosted gateway.
  const providerValueFor = (calls: any[], key: string) => {
    const call = calls.find(([url]) => String(url).endsWith(`/settings/${key}`));
    return call ? JSON.parse((call[1] as any).body).value : undefined;
  };

  it('never copies the legacy MindsHub host to settings on setup or retry', async () => {
    await syncSettingsToDb([
      'ANTON_MINDS_URL=https://old.example.test',
      'ANTON_OPENAI_BASE_URL=http://local.example.test:8080/v1',
    ]);
    expect(settingKeysWritten(fetchMock.mock.calls)).toEqual(['openai_base_url']);
  });

  it('keeps openai_compatible for a LAN endpoint even when a minds key is present', async () => {
    await syncSettingsToDb([
      'ANTON_MINDS_API_KEY=mdb_abc',
      'ANTON_MINDS_URL=https://api.mindshub.ai',
      'ANTON_OPENAI_API_KEY=not-needed',
      'ANTON_OPENAI_BASE_URL=http://192.168.1.100:1234/v1',
      'ANTON_PLANNING_PROVIDER=openai-compatible',
      'ANTON_CODING_PROVIDER=openai-compatible',
      'ANTON_ROUTER_PROVIDER=openai-compatible',
    ]);
    const calls = fetchMock.mock.calls;
    expect(providerValueFor(calls, 'planning_provider')).toBe('openai_compatible');
    expect(providerValueFor(calls, 'coding_provider')).toBe('openai_compatible');
    // The router runs turn routing and history summarization. Left out of the
    // key map it was never restored, so it stayed on the hosted gateway.
    expect(providerValueFor(calls, 'router_provider')).toBe('openai_compatible');
    // The base URL is the slot the server reads for openai-compatible; without
    // it the provider cannot route anywhere.
    expect(providerValueFor(calls, 'openai_base_url')).toBe('http://192.168.1.100:1234/v1');
  });

  // Each branch of the predicate gets a case that ONLY it can satisfy, so a
  // test staying green actually pins that branch.
  it('maps a public MindsHub host to minds_cloud with no minds_url to match on', async () => {
    await syncSettingsToDb([
      'ANTON_MINDS_API_KEY=mdb_abc',
      'ANTON_OPENAI_BASE_URL=https://api.mindshub.ai/v1',
      'ANTON_PLANNING_PROVIDER=openai-compatible',
    ]);
    expect(providerValueFor(fetchMock.mock.calls, 'planning_provider')).toBe('minds_cloud');
  });

  it('maps a self-hosted gateway to minds_cloud by matching minds_url', async () => {
    await syncSettingsToDb([
      'ANTON_MINDS_API_KEY=mdb_abc',
      'ANTON_MINDS_URL=http://gateway.internal:8080',
      'ANTON_OPENAI_BASE_URL=http://gateway.internal:8080/v1',
      'ANTON_PLANNING_PROVIDER=openai-compatible',
    ]);
    expect(providerValueFor(fetchMock.mock.calls, 'planning_provider')).toBe('minds_cloud');
  });

  it('distinguishes a self-hosted gateway from a local model on the same host', async () => {
    await syncSettingsToDb([
      'ANTON_MINDS_API_KEY=mdb_abc',
      'ANTON_MINDS_URL=http://gateway.internal:8080',
      'ANTON_OPENAI_BASE_URL=http://gateway.internal:1234/v1',
      'ANTON_PLANNING_PROVIDER=openai-compatible',
    ]);
    expect(providerValueFor(fetchMock.mock.calls, 'planning_provider')).toBe('openai_compatible');
  });

  it('classifies a schemeless base URL by its host, not as unparseable', async () => {
    await syncSettingsToDb([
      'ANTON_MINDS_API_KEY=mdb_abc',
      'ANTON_OPENAI_BASE_URL=api.mindshub.ai/v1',
      'ANTON_PLANNING_PROVIDER=openai-compatible',
    ]);
    expect(providerValueFor(fetchMock.mock.calls, 'planning_provider')).toBe('minds_cloud');
  });

  it('treats an unparseable base URL as the user\'s, never MindsHub', async () => {
    await syncSettingsToDb([
      'ANTON_MINDS_API_KEY=mdb_abc',
      'ANTON_OPENAI_BASE_URL=not a url',
      'ANTON_PLANNING_PROVIDER=openai-compatible',
    ]);
    expect(providerValueFor(fetchMock.mock.calls, 'planning_provider')).toBe('openai_compatible');
  });

  it('does not treat a lookalike host as MindsHub', async () => {
    await syncSettingsToDb([
      'ANTON_MINDS_API_KEY=mdb_abc',
      'ANTON_OPENAI_BASE_URL=https://notmindshub.ai/v1',
      'ANTON_PLANNING_PROVIDER=openai-compatible',
    ]);
    expect(providerValueFor(fetchMock.mock.calls, 'planning_provider')).toBe('openai_compatible');
  });

  // No base URL is ambiguous, and the API keys settle it. anton derives the
  // MindsHub base from minds_url when only a MindsHub key is set...
  it('maps a bare minds-key config to minds_cloud (anton derives the base)', async () => {
    await syncSettingsToDb([
      'ANTON_MINDS_API_KEY=mdb_abc',
      'ANTON_MINDS_URL=https://api.mindshub.ai',
      'ANTON_PLANNING_PROVIDER=openai-compatible',
    ]);
    expect(providerValueFor(fetchMock.mock.calls, 'planning_provider')).toBe('minds_cloud');
  });

  // ...but once an OpenAI key is set it does not, so nothing identifies the
  // endpoint and the turn must stop at the server's gate instead of routing
  // to the hosted gateway.
  it('fails closed when an OpenAI key is set but no base URL is', async () => {
    await syncSettingsToDb([
      'ANTON_MINDS_API_KEY=mdb_abc',
      'ANTON_OPENAI_API_KEY=sk-x',
      'ANTON_PLANNING_PROVIDER=openai-compatible',
    ]);
    expect(providerValueFor(fetchMock.mock.calls, 'planning_provider')).toBe('openai_compatible');
  });
});

describe('modelLinesFrom', () => {
  it('returns only the ANTON_*_MODEL lines (BYOK)', () => {
    expect(
      modelLinesFrom([
        'ANTON_OPENAI_API_KEY=sk-x',
        'ANTON_OPENAI_BASE_URL=https://api.openai.com/v1',
        'ANTON_PLANNING_PROVIDER=openai-compatible',
        'ANTON_PLANNING_MODEL=gpt-5.5',
        'ANTON_CODING_MODEL=gpt-5.5-mini',
      ]),
    ).toEqual(['ANTON_PLANNING_MODEL=gpt-5.5', 'ANTON_CODING_MODEL=gpt-5.5-mini']);
  });

  // ENG-4024 / ENG-739: onboarding never picks an image model, so an image line
  // in its lines came over from a hand-edited .env and must not reach the DB.
  it('leaves out the image model line, which onboarding never chooses', () => {
    expect(
      modelLinesFrom([
        'ANTON_MINDS_API_KEY=mdb_abc',
        'ANTON_IMAGE_MODEL=gpt-image-2.6-sunburst',
        'ANTON_PLANNING_MODEL=gpt-5.5',
      ]),
    ).toEqual(['ANTON_PLANNING_MODEL=gpt-5.5']);
  });

  // The minds/SSO path writes no model line (backend resolves the tier default),
  // so there is nothing to hand up / replay on defer.
  it('returns [] when there is no model line (minds/SSO path)', () => {
    expect(
      modelLinesFrom([
        'ANTON_MINDS_API_KEY=mdb_abc',
        'ANTON_PLANNING_PROVIDER=minds-cloud',
      ]),
    ).toEqual([]);
  });

  // Guard: `key in obj` / `obj[key]` also match inherited Object.prototype names.
  it('does not treat inherited prototype names (toString, constructor) as model keys', () => {
    expect(
      modelLinesFrom(['toString=evil', 'constructor=x', 'ANTON_CODING_MODEL=haiku']),
    ).toEqual(['ANTON_CODING_MODEL=haiku']);
  });
});

describe('syncModelsToDb', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn(async () => ({ ok: true }) as Response);
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('PUTs planning_model + coding_model via the dedicated endpoint', async () => {
    await syncModelsToDb([
      'ANTON_PLANNING_MODEL=gpt-5.5',
      'ANTON_CODING_MODEL=gpt-5.5-mini',
    ]);
    const keys = settingKeysWritten(fetchMock.mock.calls);
    expect(keys).toContain('planning_model');
    expect(keys).toContain('coding_model');
    const planning = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/settings/planning_model'));
    expect(JSON.parse((planning![1] as any).body).value).toBe('gpt-5.5');
  });

  it('PUTs image_model via the same dedicated endpoint (ENG-4024)', async () => {
    await syncModelsToDb(['ANTON_IMAGE_MODEL=gpt-image-2.6-sunburst']);
    expect(settingKeysWritten(fetchMock.mock.calls)).toEqual(['image_model']);
    const image = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/settings/image_model'));
    expect(JSON.parse((image![1] as any).body).value).toBe('gpt-image-2.6-sunburst');
  });

  it('ignores non-model keys — it must never write credentials/providers', async () => {
    await syncModelsToDb([
      'ANTON_OPENAI_API_KEY=sk-x',
      'ANTON_PLANNING_PROVIDER=openai-compatible',
      'ANTON_PLANNING_MODEL=gpt-5.5',
    ]);
    const keys = settingKeysWritten(fetchMock.mock.calls);
    expect(keys).toEqual(['planning_model']);
  });

  it('is a no-op when there are no model lines (minds/SSO path)', async () => {
    await syncModelsToDb(['ANTON_MINDS_API_KEY=mdb_abc']);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // Guard against inherited prototype names resolving to a function via bracket
  // access and producing a garbage PUT.
  it('skips inherited prototype names, writing only real model keys', async () => {
    await syncModelsToDb(['toString=evil', 'constructor=x', 'ANTON_PLANNING_MODEL=gpt-5.5']);
    expect(settingKeysWritten(fetchMock.mock.calls)).toEqual(['planning_model']);
  });

  // #455 review: callers must be able to tell a write succeeded before dropping
  // their retry payload — a lost model write is not self-healing.
  it('returns true when every model PUT is 2xx', async () => {
    expect(await syncModelsToDb(['ANTON_PLANNING_MODEL=gpt-5.5'])).toBe(true);
  });

  it('returns false when a model PUT is not 2xx', async () => {
    fetchMock.mockResolvedValue({ ok: false });
    expect(await syncModelsToDb(['ANTON_PLANNING_MODEL=gpt-5.5'])).toBe(false);
  });

  it('returns true (vacuously) when there is nothing to write', async () => {
    expect(await syncModelsToDb(['ANTON_MINDS_API_KEY=mdb_abc'])).toBe(true);
  });

  // ENG-1358: the server now refuses a model id the live catalog doesn't list.
  // That refusal is permanent — retrying it forever would strand onboarding on
  // a write that can never succeed, so it must NOT read as a transient failure.
  it('treats a 400 rejection as permanent, not a retryable failure', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    fetchMock.mockResolvedValue({ ok: false, status: 400 });
    expect(await syncModelsToDb(['ANTON_PLANNING_MODEL=deepseek-v4-flash'])).toBe(true);
    expect(JSON.parse(String(warn.mock.calls[0][0]))).toMatchObject({ event: 'setting_value_refused', status_code: 400, setting_key: 'planning_model' });
    expect(JSON.stringify(warn.mock.calls)).not.toContain('deepseek-v4-flash');
    warn.mockRestore();
  });

  it('still reports a 5xx as a retryable failure', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 503 });
    expect(await syncModelsToDb(['ANTON_PLANNING_MODEL=gpt-5.5'])).toBe(false);
  });

  // Only 400/422 mean "the server refused this VALUE". A 401 is an auth state a
  // later attempt can clear, so treating the whole 4xx class as permanent would
  // silently drop a model write that would have succeeded. 401 is also the only
  // other 4xx actually reachable on this route.
  it('treats a 401 as retryable, not a permanent refusal', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 401 });
    expect(await syncModelsToDb(['ANTON_PLANNING_MODEL=gpt-5.5'])).toBe(false);
  });

  // The refusal diagnostic names which model setting was refused, so the image
  // key has to be on the diagnostic's setting_key allowlist too.
  it('names image_model in the refusal diagnostic', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    fetchMock.mockResolvedValue({ ok: false, status: 400 });
    expect(await syncModelsToDb(['ANTON_IMAGE_MODEL=not-an-image-model'])).toBe(true);
    expect(JSON.parse(String(warn.mock.calls[0][0]))).toMatchObject({ event: 'setting_value_refused', setting_key: 'image_model' });
    expect(JSON.stringify(warn.mock.calls)).not.toContain('not-an-image-model');
    warn.mockRestore();
  });

  it('treats a 422 as a permanent refusal, like 400', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    fetchMock.mockResolvedValue({ ok: false, status: 422 });
    expect(await syncModelsToDb(['ANTON_PLANNING_MODEL=bad'])).toBe(true);
    warn.mockRestore();
  });
});

describe('syncModelsToDbWithRetry', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn(async () => ({ ok: true }) as Response);
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('recovers from a transient failure (fails once, then succeeds on retry)', async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: false } as Response) // attempt 1
      .mockResolvedValue({ ok: true } as Response);      // retry
    expect(await syncModelsToDbWithRetry(['ANTON_PLANNING_MODEL=gpt-5.5'], 3, 0)).toBe(true);
  });

  it('returns false after exhausting all attempts', async () => {
    fetchMock.mockResolvedValue({ ok: false } as Response);
    expect(await syncModelsToDbWithRetry(['ANTON_PLANNING_MODEL=gpt-5.5'], 2, 0)).toBe(false);
  });

  it('returns true without any request when there is nothing to write', async () => {
    expect(await syncModelsToDbWithRetry(['ANTON_MINDS_API_KEY=x'])).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
