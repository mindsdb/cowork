import { defineConfig, type PlaywrightTestConfig } from '@playwright/test';
import { browserFixtureConfigs, suitesInGroup } from './e2e/helpers/fixture-configs';

/*
 * Every browser fixture suite in one run, for CI (`npm run test:fixtures`).
 *
 * Each `playwright.<name>.config.ts` that points at e2e/ becomes one project here,
 * with its own page server, base URL and viewport, so a new suite runs in CI by
 * adding its config alone. Each still runs on its own with its own config.
 *
 * FIXTURE_GROUP runs one group of them (FIXTURE_GROUPS), and starts only that group's
 * servers. CI runs each group on its own machine. Unset, every suite runs.
 *
 * document-preview is left out: document-preview.yml runs it, with an Electron
 * project this run has no build for. The suites' servers all start together, so
 * each needs its own port and its own Vite dependency cache (`cacheDir`).
 */
const suites = suitesInGroup(
  browserFixtureConfigs(__dirname, ['fixtures']).filter(({ name }) => name !== 'document-preview'),
  process.env.FIXTURE_GROUP,
);

const webServers = (config: PlaywrightTestConfig) => [config.webServer ?? []].flat();

/* Two servers on one port fail the whole run with "already used", so name the suites instead. */
const ports = suites.flatMap(({ name, config }) => webServers(config).flatMap((server) => {
  const port = server.port ?? (server.url ? Number(new URL(server.url).port) : undefined);
  return port ? [{ name, port }] : [];
}));
for (const { port } of ports) {
  const owners = ports.filter((other) => other.port === port).map((other) => other.name);
  if (owners.length > 1) throw new Error(`Browser fixture suites ${owners.join(' and ')} share port ${port}; give each its own.`);
}

export default defineConfig({
  testDir: './e2e',
  // playwright.config.ts excludes the specs a fixture config claims.
  testMatch: suites.flatMap(({ config }) => [config.testMatch!].flat()),
  workers: 1,
  reporter: process.env.CI ? [['list'], ['github']] : 'list',
  projects: suites.map(({ name, config }) => ({
    name,
    testMatch: config.testMatch,
    timeout: config.timeout,
    use: config.use,
  })),
  webServer: suites.flatMap(({ config }) => webServers(config)),
});
