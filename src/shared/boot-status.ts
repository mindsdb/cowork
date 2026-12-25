// The status line on the launch screen: the boot step in progress, or a
// boot-time update when one is held open. The update line names only what the
// boot gate itself applies:
// an OTA, or a shell update an earlier launch downloaded and this launch
// installs. A shell download in flight is named only while the gate holds for
// it (`launchHold`): naming one the gate leaves alone announced an update the
// app then asked the user to apply by hand. The copy is never completion-shaped.
//
// Presentation only — it never decides *whether* to update.

import type { UpdateCoordinatorState } from './update-coordinator';

import { sourceTranslator, type Translate } from './i18n/translate';
import appSource from './i18n/locales/en/app.json';

/* The copy lives in the `app` catalog under `bootStatus`. The renderer passes its
   `app` translator; without one the copy is English. */
const english: Translate = sourceTranslator(appSource);

/** Where the boot is: Keycloak sign-in (web), the local server starting
 *  (desktop), then the install check and boot gate. */
export type BootPhase = 'signingIn' | 'starting' | 'workspace';

type BootUpdate = Pick<UpdateCoordinatorState, 'applying'> & Partial<Pick<UpdateCoordinatorState, 'launchHold' | 'shell'>>;

/** Percent of the app download the launch is waiting on, or null when it waits
 *  on none. Null until bytes move, so replaying a cached download is not named
 *  a download. */
export function launchDownloadPercent(state: BootUpdate | null | undefined): number | null {
  if (!state?.launchHold || state.applying || state.shell?.status !== 'downloading') return null;
  return state.shell.progress ? state.shell.progress.percent ?? 0 : null;
}

/** The launch-screen status line. A boot-time update outranks the phase. */
export function deriveBootStatus(
  state: BootUpdate | null | undefined,
  phase: BootPhase | null = null,
  t: Translate = english,
): string | null {
  switch (state?.applying) {
    // The app is about to quit, so this outranks any OTA line.
    case 'installing': return t('bootStatus.installing');
    case 'downloading': return t('bootStatus.downloading');
    case 'reloading': return t('bootStatus.finishing');
    default:
      if (launchDownloadPercent(state) !== null) return t('bootStatus.downloadingApp');
      return phase && t(`bootStatus.${phase}`);
  }
}
