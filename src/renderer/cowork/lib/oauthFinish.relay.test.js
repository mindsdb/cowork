// The finish page against the server's real refusal bodies, so the step from
// {"detail": {"code", "message"}} to the page's message is exercised.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen } from '@testing-library/react';

vi.mock('./deployment', () => ({ PLATFORM_UI: false }));
vi.mock('../platform/host', () => ({
  host: { getApiOrigin: () => 'https://cowork.example.test', getAccessToken: vi.fn(async () => null), isWeb: true },
}));

import { BASE } from '../api';
import { OAUTH_FINISH_PATH, captureOAuthCompletion } from './oauthFinish';
import OAuthFinishPage, { resetOAuthFinishForTests } from '../components/connector/OAuthFinishPage';

const ID = 'A'.repeat(21) + '_-' + 'b'.repeat(20);

function answer(status, body) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(
    JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } },
  ));
}

async function finishWith(status, body) {
  const fetch = answer(status, body);
  vi.spyOn(window, 'close').mockImplementation(() => {});
  captureOAuthCompletion({ pathname: OAUTH_FINISH_PATH, search: '', hash: `#${ID}` });
  render(createElement(OAuthFinishPage));
  return fetch;
}

beforeEach(() => {
  sessionStorage.clear();
  resetOAuthFinishForTests();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('OAuthFinishPage with the server', () => {
  it('posts the id to the finish route', async () => {
    const fetch = await finishWith(200, { status: 'success', service: 'linear', name: 'a-example-com' });

    expect(await screen.findByText('Connected. You can close this window.')).toBeTruthy();
    expect(fetch.mock.calls[0][0]).toBe(`${BASE}/connectors/oauth/finish`);
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ completion: ID });
  });

  it.each([
    [403, 'login_not_yours', 'warning', 'This sign-in link was started by someone else, so nothing was connected. Only use sign-in links you started yourself in Cowork.'],
    [409, 'wrong_organization', 'danger', 'This sign-in was started in another organization. Switch to it in Cowork and connect again.'],
    [410, 'expired', 'danger', 'This sign-in link has expired or was already used. Connect again from Cowork.'],
    [400, 'failed', 'danger', "Notion's admin must approve the app."],
  ])('reads %s %s from the relay body and shows it as %s', async (status, code, variant, message) => {
    await finishWith(status, { detail: { code, message: "Notion's admin must approve the app." } });

    const shown = await screen.findByText(message);
    expect(shown.closest('[role="alert"]').className).toContain(`bg-${variant}-bg`);
    expect(window.close).not.toHaveBeenCalled();
  });
});
