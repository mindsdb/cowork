// The status line on the launch screen: the boot step in progress, or a
// boot-time update when one is held open. The update line names only what the
// boot gate itself applies:
// an OTA, or a shell update an earlier launch downloaded and this launch
// installs. The gate never applies a shell download in flight, so naming one
// here announced an update the app then asked the user to apply by hand. The
// copy is never completion-shaped.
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

/** The launch-screen status line. A boot-time update outranks the phase. */
export function deriveBootStatus(
  state: Pick<UpdateCoordinatorState, 'applying'> | null | undefined,
  phase: BootPhase | null = null,
  t: Translate = english,
): string | null {
  switch (state?.applying) {
    // The app is about to quit, so this outranks any OTA line.
    case 'installing': return t('bootStatus.installing');
    case 'downloading': return t('bootStatus.downloading');
    case 'reloading': return t('bootStatus.finishing');
    default: return phase && t(`bootStatus.${phase}`);
  }
}
