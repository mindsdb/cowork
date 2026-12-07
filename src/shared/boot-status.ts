// The progress line under the welcome orb while the loading screen is held open
// through a boot-time update. It names only what the boot gate itself applies:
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

/** The loading-screen status line, or null when no boot-time update is in
 *  flight (the welcome orb shows with no sub-line). */
export function deriveBootStatus(
  state: Pick<UpdateCoordinatorState, 'applying'> | null | undefined,
  t: Translate = english,
): string | null {
  switch (state?.applying) {
    // The app is about to quit, so this outranks any OTA line.
    case 'installing': return t('bootStatus.installing');
    case 'downloading': return t('bootStatus.downloading');
    case 'reloading': return t('bootStatus.finishing');
    default: return null;
  }
}
