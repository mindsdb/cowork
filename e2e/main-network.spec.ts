import { test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

test('Electron sends a default HTTP/1 request without setting socket traffic priority', () => {
  execFileSync(process.execPath, [require.resolve('electron/cli.js'), path.resolve('e2e/helpers/default-fetch.cjs')], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    timeout: 15_000,
  });
});
