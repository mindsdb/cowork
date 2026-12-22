import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkChannelConsistency } from './channels';

const prApi = 'https://api-pr-cowork-42.dev.mindshub.ai';
const stagingApi = 'https://api.staging.mindshub.ai';
let root: string;

beforeAll(() => {
  root = mkdtempSync(path.join(tmpdir(), 'cowork-preview-api-'));
  mkdirSync(path.join(root, 'scripts'));
  for (const name of ['gen-build-channel.mjs', 'channel-origins.mjs']) {
    copyFileSync(new URL(`../../scripts/${name}`, import.meta.url), path.join(root, 'scripts', name));
  }
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version: '1.0.0' }));
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

function build(kind: string, api: string, overrides: Record<string, string> = {}) {
  return spawnSync(process.execPath, ['scripts/gen-build-channel.mjs'], {
    cwd: root,
    encoding: 'utf8',
    env: {
      SystemRoot: process.env.SystemRoot, VITE_APP_VERSION: '1.0.0',
      GITHUB_REPOSITORY: 'mindsdb/cowork', GITHUB_EVENT_NAME: 'pull_request', GITHUB_REF: 'refs/pull/42/merge',
      COWORK_BUILD_KIND: kind, VITE_MINDS_API_URL: api, ...overrides,
    },
  });
}

describe('the installer build-channel generator', () => {
  it.each([[stagingApi, ''], [prApi, prApi]])('bakes the selected preview API %s', (api, expectedPreviewOrigin) => {
    const result = build('preview', api);
    expect(result.status, result.stderr).toBe(0);
    const generated = readFileSync(path.join(root, 'src/main/build-channel.gen.ts'), 'utf8');
    expect(generated).toContain(`export const BUILD_MINDS_API_URL = '${api}';`);
    expect(generated).toContain(`export const BUILD_PREVIEW_API_ORIGIN = '${expectedPreviewOrigin}';`);
    expect(checkChannelConsistency('preview', api, expectedPreviewOrigin).ok).toBe(true);
    expect(checkChannelConsistency('preview', 'https://api.mindshub.ai', expectedPreviewOrigin).ok).toBe(false);
  });

  it.each([
    ['preview', 'https://api-pr-cowork-24.dev.mindshub.ai', {}],
    ['preview', 'https://api-pr-cowork-42.dev.mindshub.ai.example.test', {}],
    ['preview', prApi + ':8443', {}],
    ['preview', 'https://api.mindshub.ai', {}],
    ['preview', prApi, { GITHUB_EVENT_NAME: 'push' }],
    ['preview', prApi, { GITHUB_REF: 'refs/heads/staging' }],
    ['preview', prApi, { GITHUB_REPOSITORY: 'another/cowork' }],
    ['stable', prApi, {}],
    ['prod', prApi, {}],
  ] as const)('rejects a mismatched %s build for %s (%j)', (kind, api, overrides) => {
    const result = build(kind, api, overrides);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('CHANNEL MISMATCH');
  });
});
