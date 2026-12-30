import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { devServerDir } from './dev-server-dir';

describe('the cowork-server source an unpackaged run uses', () => {
  const parent = path.resolve('/work');
  const has = (...dirs: string[]) => (file: string) => dirs.some((d) => file === path.join(parent, d, 'pyproject.toml'));

  it('takes COWORK_SERVER_DIR first', () => {
    expect(devServerDir(parent, { COWORK_SERVER_DIR: '/elsewhere/server' }, has('cowork-server'))).toBe(path.resolve('/elsewhere/server'));
  });

  it('takes the sibling checkout, then the monorepo backend', () => {
    expect(devServerDir(parent, {}, has('cowork-server', 'backend/core_api'))).toBe(path.join(parent, 'cowork-server'));
    expect(devServerDir(parent, {}, has('backend/core_api'))).toBe(path.join(parent, 'backend', 'core_api'));
  });

  it('names the sibling when neither is there', () => {
    expect(devServerDir(parent, {}, () => false)).toBe(path.join(parent, 'cowork-server'));
  });
});
