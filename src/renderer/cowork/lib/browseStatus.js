import { fetchBrowseStatus } from '../api';
import i18n from '../../lib/i18n';

/* GET /browse/status, read one way for Settings and the composer's + menu
   (hooks/useBrowseAvailable.js), so the two never disagree. They ask it again
   on the same saved changes (decisionsSettingsKey). Settings and both panes'
   notes say what the decisions model gets the same way too
   (decisionsModelLine). */

/**
 * @typedef {import('../api').BrowseStatus} BrowseStatus
 */

/* A read with no answer after this long has failed, and api.js aborts its
   request. cowork-server's browser client (services/browser.py) waits up to
   15 s on the browser router, so a slow router reaches the app as the
   server's own refusal, not a time-out. */
export const READ_TIMEOUT_MS = 20_000;

/**
 * What a server with no such route (a 404) means: it predates the browser,
 * so it offers none. This is the answer a server without the browser gives,
 * so Settings shows no group and the + menu offers no switch.
 * @type {BrowseStatus}
 */
const NO_STATUS_ROUTE = Object.freeze({ enabled: true, available: false, status: 'unavailable' });

/**
 * GET /browse/status. A 404 answers as a server without the browser does.
 * Any other failure rejects, and so does a read with no answer in
 * READ_TIMEOUT_MS.
 *
 * @returns {Promise<BrowseStatus>}
 */
export async function readBrowseStatus() {
  try {
    return await fetchBrowseStatus({ timeoutMs: READ_TIMEOUT_MS });
  } catch (error) {
    if (error?.status === 404) return NO_STATUS_ROUTE;
    throw error;
  }
}

/**
 * Whether the answer leaves the browser a decisions model to pick its steps:
 * Jev on MindsHub, or a decision model of the organization's own. Without one
 * the browser doesn't run (it reads as off), so nothing offers it. A server
 * that predates the field sends none, and its browser runs as before.
 *
 * @param {BrowseStatus | null | undefined} status
 * @returns {boolean}
 */
export function hasDecisionsModel(status) {
  return status?.decisions_model !== null;
}

/**
 * What picks the browser's steps, as a status answer names it, or 'unknown'
 * while no read has answered (hooks/useBrowseAvailable.js).
 *
 * @typedef {BrowseStatus['decisions_model'] | 'unknown'} DecisionsModel
 */

/**
 * What the decisions model gets, in Settings' words, for Settings and both
 * panes' notes alike: the organization's own model's line when the status
 * names it, otherwise Jev's. The web browser asks Jev on MindsHub unless the
 * organization's own model picks its steps, so on the web the line names one
 * of them once a status has answered, and before then a line that names both
 * as what may pick the steps. After a turn that used the web browser, the
 * agent asks the same model whether the task is done with it, so the web line
 * also says what that sends. The agent asks nothing after a turn on the
 * desktop's in-app browser, and there the line names Jev or the
 * organization's model only when the status does, and is empty otherwise.
 *
 * @param {DecisionsModel | undefined} decisionsModel
 * @param {{ inApp?: boolean }} [where]
 * @returns {string}
 */
export function decisionsModelLine(decisionsModel, { inApp = false } = {}) {
  if (inApp) {
    if (decisionsModel === 'own') return i18n.t('settingsTools:browser.ownDecisionsLine');
    if (decisionsModel === 'mindshub') return i18n.t('settingsTools:browser.webJevLine');
    return '';
  }
  let modelLine = i18n.t('settingsTools:browser.webJevLine');
  if (decisionsModel === 'own') modelLine = i18n.t('settingsTools:browser.ownDecisionsLine');
  else if (decisionsModel === 'unknown') modelLine = i18n.t('settingsTools:browser.unconfirmedDecisionsLine');
  return `${modelLine} ${i18n.t('settingsTools:browser.webTurnEndLine')}`;
}

/**
 * The saved settings that change what picks the browser's steps, and so the
 * status's `decisions_model`: the LLM provider, the Jev switch and the
 * organization's own decision model. App's + menu hook and Settings ask the
 * status again when a save changes it. Fields typed but not yet saved haven't
 * reached the server, so they change nothing it answers.
 *
 * @param {{ planningProvider?: string, jevDecisionsEnabled?: boolean,
 *   decisionModelUrl?: string, decisionModelApiKey?: string }} settings
 * @returns {string}
 */
export function decisionsSettingsKey(settings) {
  return `${settings.planningProvider}:${settings.jevDecisionsEnabled}:${settings.decisionModelUrl}:${settings.decisionModelApiKey}`;
}
