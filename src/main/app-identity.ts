import { diagnostic } from '../shared/diagnostics';
// Per-channel Electron app identity, IMPORTED FOR ITS SIDE EFFECT. Must be the
// FIRST local import in src/main/app.ts: it calls app.setName() to pick the
// userData dir, and modules like token-store.ts read app.getPath('userData') at
// load time, so the name has to be set before any of them import.
//
// Each non-prod kind gets a distinct app name → its own userData dir, isolating
// localStorage, terms consent, and the token store per channel. A named dev run
// (`make dev RUN=<name>`) adds its name, so it also gets its own userData dir and
// single-instance lock, and a malformed one throws here, before anything loads.
// prod is NEVER re-set (its userData has always been "anton", where real users' data lives),
// so leaving app.name untouched keeps prod byte-for-byte as shipped.
//
// Also starts the crash reporter, which must follow the final app name (see
// crash-reporter.ts). Only this module's own imports load before it.
//
// Covers only the RUNTIME name; the packaged bundle identity (appId/productName/
// icon) is set at build time — see scripts/channel-identity.mjs.

import { app } from 'electron';
import { buildKind, devUserDataDir } from './cowork-home';
import { passStartGate } from './start-gate';
import { devRun } from './dev-run';
import { channelAppName } from './channels';
import { startCrashReporter } from './crash-reporter';

const kind = buildKind();
if (kind !== 'prod') {
  app.setName(channelAppName(kind, devRun()));
  diagnostic("main.app-identity", "INFO", "app_identity_build_kind_app_name_userdata_isolated", `[app-identity] build kind "${kind}" → app name "${app.getName()}" (userData isolated)`);
}

// An unpackaged run with its own COWORK_DEV_HOME keeps its Electron data
// there too, so its single-instance lock doesn't hand over to another
// checkout's window.
const devUserData = devUserDataDir(app.commandLine.hasSwitch('user-data-dir'));
if (devUserData && passStartGate()) {
  app.setPath('userData', devUserData);
  diagnostic("main.app-identity", "INFO", "app_identity_dev_home_userdata", `[app-identity] userData in COWORK_DEV_HOME: ${devUserData}`);
}

startCrashReporter();
