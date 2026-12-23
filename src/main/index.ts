/* Entry point for the app, its packaged Factory hook, and headless HTML lint.
 *
 * First, a packaged build deletes SSLKEYLOGFILE, NODE_TLS_REJECT_UNAUTHORIZED,
 * the CA names and the other names in SCRUBBED_LAUNCH_ENV from its
 * environment, before Chromium starts the network service, and sends uv to
 * the operating system's root store. It also refuses a launch whose switches,
 * `--enable-features` value or NODE_USE_ENV_PROXY would hand the app or its
 * traffic to whoever started it (launch-guard.ts). These run before `ready`,
 * before any window exists, and before either branch below loads a module. A refused launch
 * writes a line that names the reason to stderr and a diagnostic event. A
 * launch from the Finder, the Dock or a desktop shortcut sends stderr nowhere
 * a user can find it, so the refusal also appends the diagnostic's fields as
 * one JSON line to launch-guard.log in the app's logs folder. Then it exits
 * with status 1. It shows no dialog, because a dialog waits for a click and
 * would leave a scripted launch hanging instead of exiting.
 *
 * A packaged binary always loads its own resources/app.asar and ignores a
 * script passed as an argument, so anton's artifact checker cannot
 * re-invoke this binary with its own runner the way a bare `electron` allows.
 * It asks for lint mode through the environment instead, and the branch has to
 * happen here, before a single one of the app's modules is loaded:
 * - `require`, not `import`: an `import` would load `app.ts` in lint mode too;
 * - a separate file, because a top-level `return` isn't allowed in a module. */
import { app } from 'electron';
import { PACKAGED_HOOK_SWITCH } from '../shared/factory-launch-checks';
import * as inspector from 'node:inspector';
import { diagnostic } from '../shared/diagnostics';
import {
  appendLaunchRefusalLog,
  isPackagedRun,
  LAUNCH_GUARD_LOGGER,
  launchRefusal,
  launchRefusalReport,
  prepareLaunchEnvironment,
} from './launch-guard';

const packaged = isPackagedRun({ isPackaged: app.isPackaged, defaultApp: process.defaultApp });
prepareLaunchEnvironment(process.env, packaged);
const refusal = launchRefusal({
  packaged,
  hasSwitch: (name) => app.commandLine.hasSwitch(name),
  getSwitchValue: (name) => app.commandLine.getSwitchValue(name),
  inspectorActive: inspector.url() !== undefined,
  nodeUseEnvProxy: process.env.NODE_USE_ENV_PROXY,
});

if (refusal) {
  const report = launchRefusalReport(refusal);
  process.stderr.write(report.stderrLine);
  diagnostic(LAUNCH_GUARD_LOGGER, 'ERROR', report.event);
  appendLaunchRefusalLog(() => app.getPath('logs'), report.event);
  app.exit(1);
} else if (packaged && process.argv[1] === PACKAGED_HOOK_SWITCH) {
  void import('./factory/packaged-hook').then(({ runPackagedHook }) => runPackagedHook(process.argv.slice(2)));
} else if (process.env.ANTON_HTML_LINT_TARGET) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- loaded only for an HTML lint run, before the app module would boot
  (require('./html-lint-host') as typeof import('./html-lint-host')).runHtmlLint({ packaged });
} else {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- loading the app has side effects that must not run when the launch guard refuses or for an HTML lint run
  require('./app');
}
