/* Vitest's globalSetup for the tests that read the paired sidecar through
   `uv run --locked --directory $FACTORY_SIDECAR_CHECKOUT`. Unless the run
   names an environment in UV_PROJECT_ENVIRONMENT, uv uses make test's own,
   .venv-make-test in that checkout (TEST_VENV in the Makefile). So a direct
   `npx vitest run` never syncs the checkout's .venv, which a running make dev
   sidecar uses, back to the lock. */
import path from 'node:path';
import type { TestProject } from 'vitest/node';

export const MAKE_TEST_VENV = '.venv-make-test';

declare module 'vitest' {
  export interface ProvidedContext {
    /* The UV_PROJECT_ENVIRONMENT the setup left for the workers, null for none. */
    pairedSidecarUvEnvironment: string | null;
  }
}

/* The environment the run's uv calls use, or null when the run names one or
   pairs no sidecar. */
export function pairedSidecarEnvironment(env: NodeJS.ProcessEnv): string | null {
  const checkout = env.FACTORY_SIDECAR_CHECKOUT;
  if (!checkout || env.UV_PROJECT_ENVIRONMENT) return null;
  return path.join(path.resolve(checkout), MAKE_TEST_VENV);
}

/* Runs before Vitest starts its workers, which inherit the environment. It
   also hands the tests the value it left, null for none, so a test can tell a
   run without this setup from one that named its own environment. Vitest
   passes only the project, so `env` is the process's own. */
export function setup(project: Pick<TestProject, 'provide'>, env: NodeJS.ProcessEnv = process.env): void {
  const environment = pairedSidecarEnvironment(env);
  if (environment !== null) env.UV_PROJECT_ENVIRONMENT = environment;
  project.provide('pairedSidecarUvEnvironment', env.UV_PROJECT_ENVIRONMENT ?? null);
}
