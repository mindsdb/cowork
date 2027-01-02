import fs from 'node:fs';
import path from 'node:path';
import type { PlaywrightTestConfig } from '@playwright/test';

export interface FixtureConfig {
  /** `artifact-card` for `playwright.artifact-card.config.ts`. */
  name: string;
  config: PlaywrightTestConfig;
}

/** The suites that CI runs apart from the rest. Each group gets a machine of its own
 *  (`browser-fixtures` in tests-unit.yml), so they are split to take about the same time. */
export const FIXTURE_GROUPS: Readonly<Record<string, readonly string[]>> = {
  'work-item-page': ['work-item-page'],
  'library-reader': ['library-reader'],
  factory: ['factory-fit', 'factory-parts', 'factory-start'],
  pages: ['doc-canvas', 'home-top', 'library-list', 'library-headings', 'library-mermaid'],
};

/** The group of every suite that FIXTURE_GROUPS doesn't name, so a new suite runs in CI
 *  by adding its config alone. */
export const REST_GROUP = 'rest';

/** The suites of `group`, or every suite when no group is asked for. Throws on a group
 *  that doesn't exist, and on groups that name a missing suite or one suite twice, since
 *  its tests would then never run, or run twice. */
export function suitesInGroup<T extends { name: string }>(
  suites: readonly T[], group?: string, groups: Readonly<Record<string, readonly string[]>> = FIXTURE_GROUPS,
): T[] {
  const named = Object.values(groups).flat();
  const missing = named.filter((name) => !suites.some((suite) => suite.name === name));
  if (missing.length) throw new Error(`Browser fixture groups name suites with no config: ${missing.join(', ')}.`);
  const repeated = named.filter((name, index) => named.indexOf(name) !== index);
  if (repeated.length) throw new Error(`Browser fixture groups name a suite more than once: ${repeated.join(', ')}.`);
  if (!group) return [...suites];
  if (group === REST_GROUP) return suites.filter(({ name }) => !named.includes(name));
  if (!Object.hasOwn(groups, group)) {
    throw new Error(`No browser fixture group is named ${group}. The groups are ${[...Object.keys(groups), REST_GROUP].join(', ')}.`);
  }
  return suites.filter(({ name }) => groups[group].includes(name));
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
