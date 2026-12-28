import * as path from 'path';
import { describe, expect, it } from 'vitest';

import {
  DATA_STORE_REFUSALS,
  dataStoreRefusalOf,
  HANDOFF_PROTOCOL,
  launchStdinLine,
  SERVER_REFUSAL_PREFIX,
  serverSecuritySwitches,
  STDIN_FLAG,
  UPGRADE_UNSTAMPED_STORE_ENV,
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

describe('the data-store refusals cowork-server prints', () => {
  /* What main puts in front of the server's refusal line in a start error
     (startFailureMessage in update-logic.ts). */
  const EXITED = 'The backend exited while starting up (code 3) after 1.2s.';

  it('names the three codes and the variable that asks one start to upgrade the store', () => {
    expect(DATA_STORE_REFUSALS).toEqual({
      UNSTAMPED: 'data_store_unstamped',
      NEWER: 'data_store_newer',
      MIGRATION_FAILED: 'data_store_migration_failed',
    });
    expect(UPGRADE_UNSTAMPED_STORE_ENV).toBe('COWORK_UPGRADE_UNSTAMPED_STORE');
  });

  it.each(Object.values(DATA_STORE_REFUSALS))('reads %s from the refusal line and from a start error that ends with it', (code) => {
    const line = `cowork-server: [${code}] the local data store could not be opened`;

    expect(dataStoreRefusalOf(line)).toBe(code);
    expect(dataStoreRefusalOf(`${EXITED} ${line}`)).toBe(code);
  });

  it('reads no code from a bracketed code this build does not know', () => {
    expect(dataStoreRefusalOf('cowork-server: [data_store_locked] another program holds the store')).toBeNull();
    expect(dataStoreRefusalOf('cowork-server: [] the store could not be opened')).toBeNull();
    expect(dataStoreRefusalOf('cowork-server: [data_store_newer the store could not be opened')).toBeNull();
    expect(dataStoreRefusalOf('cowork-server: [data_store_newer.')).toBeNull();
  });

  it('reads no code from a refusal that carries none, or from a start with no refusal', () => {
    expect(dataStoreRefusalOf(`${EXITED} cowork-server: the pre-migration backup could not be written`)).toBeNull();
    expect(dataStoreRefusalOf(EXITED)).toBeNull();
    expect(dataStoreRefusalOf('')).toBeNull();
    expect(dataStoreRefusalOf(null)).toBeNull();
    expect(dataStoreRefusalOf(undefined)).toBeNull();
  });

  it('reads the code only from the bracket right after the prefix', () => {
    expect(dataStoreRefusalOf('cowork-server: the backup failed before [data_store_migration_failed] could be reported')).toBeNull();
    expect(dataStoreRefusalOf('cowork-server: data_store_newer')).toBeNull();
    expect(dataStoreRefusalOf('cowork-server:  [data_store_newer] one space too many')).toBeNull();
    expect(dataStoreRefusalOf('cowork-server: (data_store_newer] no opening bracket')).toBeNull();
    expect(dataStoreRefusalOf('[data_store_unstamped] a line without the prefix')).toBeNull();
    expect(dataStoreRefusalOf('cowork-server: the write failed. cowork-server: [data_store_newer] quoted later in the line')).toBeNull();
  });

  it('reads the last refusal line of a start error that spans lines', () => {
    const output = [
      'INFO: opening the local data store',
      'cowork-server: the launch hand-off on stdin has no auth_token',
      `${EXITED} cowork-server: [data_store_unstamped] the store has no migration version\r`,
      'uv: process exited with 3',
    ].join('\n');

    expect(dataStoreRefusalOf(output)).toBe('data_store_unstamped');
    expect(dataStoreRefusalOf(`cowork-server: [data_store_newer] first\ncowork-server: the backup could not be written\n`)).toBeNull();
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
