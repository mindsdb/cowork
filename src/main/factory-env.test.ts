import { afterEach, describe, expect, it } from 'vitest';

import { AGENT_DROPPED_FACTORY_ENV_NAMES, SIDECAR_DROPPED_FACTORY_ENV_NAMES, withoutEnvNames } from './factory-env';

const originalPlatform = process.platform;
function setPlatform(value: string): void {
  Object.defineProperty(process, 'platform', { value, configurable: true });
}

describe('the factory dev run variables', () => {
  afterEach(() => {
    setPlatform(originalPlatform);
  });

  it('keeps UV_NO_SYNC for the server spawn and drops it for agents', () => {
    const both = ['COWORK_DEV_HOME', 'COWORK_FACTORY_OWNER_USER_ID', 'COWORK_SERVER_DIR', 'MINDS_API_HOST'];
    expect([...SIDECAR_DROPPED_FACTORY_ENV_NAMES].sort()).toEqual(both);
    expect([...AGENT_DROPPED_FACTORY_ENV_NAMES].sort()).toEqual([...both, 'UV_NO_SYNC']);
  });

  it('drops the named variables and keeps every other one', () => {
    const env: NodeJS.ProcessEnv = {
      PATH: '/usr/bin',
      HOME: '/Users/someone',
      COWORK_DEV_HOME: '/Users/someone/factory-home',
      COWORK_SERVER_DIR: '/Users/someone/cowork-server',
      MINDS_API_HOST: 'https://api.mindshub.ai',
      COWORK_FACTORY_OWNER_USER_ID: 'inherited-owner',
      UV_NO_SYNC: '1',
      COWORK_HOME: '/Users/someone/.cowork-dev',
      UV_CACHE_DIR: '/Users/someone/.cache/uv',
    };

    expect(withoutEnvNames(env, AGENT_DROPPED_FACTORY_ENV_NAMES)).toEqual({
      PATH: '/usr/bin',
      HOME: '/Users/someone',
      COWORK_HOME: '/Users/someone/.cowork-dev',
      UV_CACHE_DIR: '/Users/someone/.cache/uv',
    });
    expect(withoutEnvNames(env, SIDECAR_DROPPED_FACTORY_ENV_NAMES)).toEqual({
      PATH: '/usr/bin',
      HOME: '/Users/someone',
      UV_NO_SYNC: '1',
      COWORK_HOME: '/Users/someone/.cowork-dev',
      UV_CACHE_DIR: '/Users/someone/.cache/uv',
    });
  });

  it('leaves the env it was given unchanged', () => {
    const env: NodeJS.ProcessEnv = { PATH: '/usr/bin', UV_NO_SYNC: '1' };

    withoutEnvNames(env, AGENT_DROPPED_FACTORY_ENV_NAMES);

    expect(env).toEqual({ PATH: '/usr/bin', UV_NO_SYNC: '1' });
  });

  it('matches the names in any case on Windows, whose variable names ignore case', () => {
    setPlatform('win32');

    expect(withoutEnvNames({ Path: 'C:\\Windows', Cowork_Dev_Home: 'C:\\factory', Cowork_Factory_Owner_User_Id: 'inherited-owner', uv_no_sync: '1', Cowork_Server_Dir: 'C:\\server' }, AGENT_DROPPED_FACTORY_ENV_NAMES))
      .toEqual({ Path: 'C:\\Windows' });
  });

  it('matches the names by case elsewhere, where a differently cased name is another variable', () => {
    setPlatform('linux');

    expect(withoutEnvNames({ uv_no_sync: '1', UV_NO_SYNC: '1' }, AGENT_DROPPED_FACTORY_ENV_NAMES)).toEqual({ uv_no_sync: '1' });
  });
});
