import fs from 'node:fs';
import path from 'node:path';
import type { PlaywrightTestConfig } from '@playwright/test';

export interface FixtureConfig {
  /** `artifact-card` for `playwright.artifact-card.config.ts`. */
  name: string;
  config: PlaywrightTestConfig;
}

/** The `playwright.<name>.config.ts` files in e2e/config whose tests live in e2e/:
 *  the browser-only fixture suites. Discovered, not listed, so a new suite needs only
 *  its config. Evaluates each config module; throws if one points at e2e/ without a
 *  testMatch, since its specs would then run under every other config too.
 *  Skip the aggregate fixture config to avoid loading it recursively. */
export function browserFixtureConfigs(): FixtureConfig[] {
  const e2eDir = path.resolve(__dirname, '..');
  const configDir = path.join(e2eDir, 'config');
  return fs
    .readdirSync(configDir)
    .map((file) => /^playwright\.(.+)\.config\.ts$/.exec(file))
    .filter((match): match is RegExpExecArray => match !== null && match[1] !== 'fixtures')
    .flatMap(([file, name]) => {
      // A runtime require is the point here: the set of configs is discovered, not listed.
      const config: PlaywrightTestConfig = require(path.join(configDir, file)).default;
      if (path.resolve(configDir, config.testDir ?? '.') !== e2eDir) return [];
      if (!config.testMatch) throw new Error(`${file} points at e2e/ without a testMatch`);
      return [{ name, config }];
    });
}
