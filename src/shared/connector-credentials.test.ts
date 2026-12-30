import { describe, expect, it } from 'vitest';

import { secretNames, STATIC_CREDENTIAL_KEYS, takeConnectorSecrets } from './connector-credentials';

describe('connector credentials', () => {
  /* On macOS any process the user runs can read the server's launch
     environment, so only values that are public anyway may stay in it. */
  it('treats every key except an OAuth client id as private', () => {
    const left = STATIC_CREDENTIAL_KEYS.filter((name) => !secretNames.has(name));
    expect(left.every((name) => name.endsWith('_CLIENT_ID'))).toBe(true);
    expect(secretNames.has('GOOGLE_PICKER_API_KEY')).toBe(true);
    expect(secretNames.has('GITHUB_CLIENT_SECRET')).toBe(true);
  });

  it('takes every private key out of the environment, in any case', () => {
    const env: NodeJS.ProcessEnv = Object.fromEntries(STATIC_CREDENTIAL_KEYS.map((name) => [name, `v-${name}`]));
    env.linear_client_secret = 'lower';
    const taken = takeConnectorSecrets(env);
    expect(Object.keys(taken).sort()).toEqual([...secretNames].sort());
    expect(Object.keys(env).every((name) => name.endsWith('_CLIENT_ID'))).toBe(true);
  });
});
