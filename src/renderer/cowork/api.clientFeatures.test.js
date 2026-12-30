// Every send tells the server this client shows web sources (ENG-6076), so it
// cites them inline as [n] and sends response.web_sources; a client that
// doesn't say so gets the answer without either.
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('../lib/deployment', () => ({ PLATFORM_UI: false }));
vi.mock('../platform/host', () => ({
  host: { getApiOrigin: () => 'https://cowork.example.test', getAccessToken: vi.fn(async () => null), isWeb: true },
}));
import { streamMessage, streamNewSession } from './api';

afterEach(() => {
  vi.restoreAllMocks();
});

async function questionBody(conversationId) {
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(
    'data: {"type":"response.completed"}\n\n',
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
  ));
  await new Promise((resolve, reject) => {
    const all = { onDone: resolve, onError: reject };
    if (conversationId) streamMessage(conversationId, 'weather in SF today', all);
    else streamNewSession('weather in SF today', all);
  });
  return JSON.parse(fetch.mock.calls[0][1].body);
}

it.each([
  ['new', null],
  ['continued', 'conversation-1'],
])('announces web sources on a %s task', async (_kind, conversationId) => {
  expect((await questionBody(conversationId)).client_features).toEqual(['web_sources']);
});
