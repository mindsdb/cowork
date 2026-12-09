import * as path from 'path';
import { describe, expect, it } from 'vitest';

import {
  HANDOFF_PROTOCOL,
  launchStdinLine,
  SERVER_REFUSAL_PREFIX,
  serverSecuritySwitches,
  STDIN_FLAG,
  WINDOW_PROOF_HEADER,
} from './server-launch';

/*
 * The launch contract cowork-server's cowork/app_secret.py mirrors. A change
 * to any value here is a protocol change both sides make together, so each
 * value is pinned literally.
 */

const HANDOFF = {
  appSecret: 'a1'.repeat(32),
  authToken: 'b2'.repeat(32),
  windowProof: 'c3'.repeat(32),
  mindsApiOrigin: 'https://api-pr-42.dev.mindshub.ai',
};

/* Launch environments for the security settings: no renderer port, the name
   cowork-server reads first beside the second, and the second alone. */
const SWITCH_INPUTS = [
  { serverPort: 27903, env: {} },
  { serverPort: 27903, env: { COWORK_RENDERER_PORT: '5199', VITE_RENDERER_PORT: '5288' } },
  { serverPort: 26866, env: { VITE_RENDERER_PORT: '5288' } },
];

describe('the server launch contract', () => {
  it('names the stdin flag, the protocol its value and /health carry, the proof header and the refusal prefix', () => {
    expect(STDIN_FLAG).toBe('COWORK_APP_SECRET_STDIN');
    expect(HANDOFF_PROTOCOL).toBe(2);
    expect(WINDOW_PROOF_HEADER).toBe('X-Cowork-Window-Proof');
    expect(SERVER_REFUSAL_PREFIX).toBe('cowork-server: ');
  });

  it('writes the hand-off as one JSON line with exactly the keys the server reads, and says the pipe stays open', () => {
    const line = launchStdinLine(HANDOFF);

    expect(line).toBe(`{"app_secret":"${'a1'.repeat(32)}","auth_token":"${'b2'.repeat(32)}","window_proof":"${'c3'.repeat(32)}","minds_api_origin":"https://api-pr-42.dev.mindshub.ai","stdin_held_open":true}\n`);
    expect(line.indexOf('\n')).toBe(line.length - 1);
  });

  it("fits the server's 4096-byte line with maximum-length secrets and a full-length DNS name", () => {
    const hostname = ['a'.repeat(63), 'b'.repeat(63), 'c'.repeat(63), 'd'.repeat(61)].join('.');
    const longest = {
      appSecret: 'a'.repeat(128),
      authToken: 'b'.repeat(128),
      windowProof: 'c'.repeat(128),
      mindsApiOrigin: `https://${hostname}:65535`,
    };

    expect(Buffer.byteLength(launchStdinLine(longest))).toBeLessThan(4096);
  });
});

describe('the security settings a launch environment carries', () => {
  it("pins auth on, local tenancy, no identity headers, and the loopback origins cowork-server's own default lists", () => {
    expect(serverSecuritySwitches({ serverPort: 27903, env: { COWORK_ALLOWED_ORIGINS: '["*"]' } })).toEqual({
      COWORK_REQUIRE_AUTH: 'true',
      COWORK_TENANCY_MODE: 'local',
      COWORK_TRUST_IDENTITY_HEADERS: 'false',
      COWORK_ALLOWED_ORIGINS: '["http://localhost:27903","http://127.0.0.1:27903","http://localhost:5173","http://127.0.0.1:5173"]',
    });
  });

  it('takes the renderer port from COWORK_RENDERER_PORT, then VITE_RENDERER_PORT, as cowork-server does', () => {
    const origins = (env: Record<string, string>) =>
      JSON.parse(serverSecuritySwitches({ serverPort: 26866, env }).COWORK_ALLOWED_ORIGINS) as string[];

    expect(origins({ COWORK_RENDERER_PORT: '5199', VITE_RENDERER_PORT: '5288' }).slice(2)).toEqual([
      'http://localhost:5199',
      'http://127.0.0.1:5199',
    ]);
    expect(origins({ VITE_RENDERER_PORT: '5288' }).slice(2)).toEqual(['http://localhost:5288', 'http://127.0.0.1:5288']);
  });
});

describe("scripts/start-server.mjs's copy of the contract", () => {
  it('holds the same values and writes the same line', async () => {
    const script = await import(/* @vite-ignore */ path.resolve('scripts/start-server.mjs'));

    expect(script.STDIN_FLAG).toBe(STDIN_FLAG);
    expect(script.HANDOFF_PROTOCOL).toBe(HANDOFF_PROTOCOL);
    expect(script.launchStdinLine(HANDOFF)).toBe(launchStdinLine(HANDOFF));
  });

  it.each(SWITCH_INPUTS)('sets the same security settings for a server on $serverPort with renderer env $env', async (input) => {
    const script = await import(/* @vite-ignore */ path.resolve('scripts/start-server.mjs'));

    expect(script.serverSecuritySwitches(input)).toEqual(serverSecuritySwitches(input));
  });
});
