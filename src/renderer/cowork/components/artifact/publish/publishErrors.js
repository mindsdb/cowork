// Publish failures a user can act on, shared by every Share surface: the
// usePublish hook (viewer, rail) and the Artifacts view toast. A module of its
// own so the view does not pull in the hook.

import { PUBLISH_SHELL_TOO_OLD_CODE, SHARE_ORG_REQUIRED_CODE } from '../../../lib/sharingContract';
import { NO_SERVER_ANSWER_CODE } from '../../../lib/httpRefusal';
import i18n from '../../../../lib/i18n';

// The upload service answers HTTP 409 with this code when the artifact's report
// belongs to another account. cowork-server passes it on as `detail.code`, and
// both request helpers (`req()` in api.js, `request()` in
// artifactWorkspaceApi.js) put it on the thrown error as `code`.
export const OWNED_BY_OTHER_USER_CODE = 'artifact_owned_by_other_user';
export const OWNED_BY_OTHER_USER_MESSAGE = 'This artifact was published by another owner.';

export function isOwnedByOtherUserError(e) {
  return e?.code === OWNED_BY_OTHER_USER_CODE;
}

/* cowork-server answers HTTP 403 with SHARE_ORG_REQUIRED_CODE when a save
   would newly share the artifact with everyone in the organization and the
   person lacks artifacts.share_org: from its own check before anything
   publishes, or from MindsHub's refusal of the rule. The body's string
   `detail` is the reason, which both request helpers make the thrown error's
   message. Asking again gets the same answer. */
export function isShareOrgRequiredError(e) {
  return e?.code === SHARE_ORG_REQUIRED_CODE;
}

// A full-stack publish would send credentials of connections the person
// hasn't approved; `detail.pending` lists them.
export const DATASOURCE_APPROVAL_REQUIRED_CODE = 'datasource_approval_required';

export function isDatasourceApprovalError(e) {
  return e?.code === DATASOURCE_APPROVAL_REQUIRED_CODE;
}

export function pendingDatasourcesFromError(e) {
  const pending = e?.body?.detail?.pending;
  return Array.isArray(pending) ? pending : [];
}

/** Connections as the server labels them, for a sentence. */
export function datasourceList(items) {
  return items.map((d) => d.label || `${d.engine}/${d.name}`).join(', ');
}

/** The warning for an app published without some connections' credentials, or ''. */
export function unapprovedDatasourcesNotice(r) {
  const items = Array.isArray(r?.unapprovedDatasources) ? r.unapprovedDatasources : [];
  return items.length
    ? i18n.t('publish.datasources.unapproved', { ns: 'artifacts', list: datasourceList(items) })
    : '';
}

// The sentence usePublish shows for a missing MindsHub key, matched on the
// message because the server answers that refusal with no code of its own.
const MISSING_KEY_MESSAGE = /minds[_ ]?api[_ ]?key/i;

export function isMissingKeyError(e) {
  return MISSING_KEY_MESSAGE.test(e?.message || String(e ?? ''));
}

// The server's own sentences for a publish with no key ("Configure your
// provider API key in Settings before publishing", "Publishing requires an API
// key"), which carry no code. Kept apart from MISSING_KEY_MESSAGE so that
// recording them does not change what the person is shown.
const NO_KEY_REFUSAL = /provider API key in Settings|requires an API key/i;

function isNoKeyRefusal(e) {
  return isMissingKeyError(e) || NO_KEY_REFUSAL.test(e?.message || String(e ?? ''));
}

/**
 * Why a save failed, for analytics: a reason from a fixed list and the HTTP
 * status when the server answered. The refusals a person is told about each
 * have their own reason; the rest are told apart by status. The message is
 * never returned, since it can name people or paths.
 *
 * @param {unknown} e
 * @returns {{ reason: 'share_org_not_allowed' | 'owned_by_other' | 'datasource_review' | 'app_too_old'
 *   | 'missing_key' | 'no_response' | 'server_error' | 'refused' | 'error', status: number | null }}
 */
export function publishFailure(e) {
  const status = Number.isInteger(e?.status) ? e.status : null;
  return { reason: failureReason(e, status), status };
}

function failureReason(e, status) {
  if (isShareOrgRequiredError(e)) return 'share_org_not_allowed';
  if (isOwnedByOtherUserError(e)) return 'owned_by_other';
  if (isDatasourceApprovalError(e)) return 'datasource_review';
  if (e?.code === PUBLISH_SHELL_TOO_OLD_CODE) return 'app_too_old';
  if (isNoKeyRefusal(e)) return 'missing_key';
  if (e?.code === NO_SERVER_ANSWER_CODE) return 'no_response';
  if (status === null && (e instanceof TypeError || e?.name === 'AbortError' || e?.name === 'TimeoutError')) return 'no_response';
  if (status !== null && status >= 500) return 'server_error';
  if (status !== null && status >= 400) return 'refused';
  return 'error';
}

/**
 * The sentence a refused publish or update shows as it is, with no "Sharing
 * failed:" in front: the owner message, or the reason a share with everyone
 * was refused. Asking again gets the same answer to either, so a surface
 * that shows it offers no Try again. Null for any other failure, which the
 * caller words itself.
 *
 * @param {unknown} e
 * @returns {string | null}
 */
export function publishRefusalMessage(e) {
  if (isOwnedByOtherUserError(e)) return i18n.t('publish.ownedByOther', { ns: 'artifacts' });
  if (isShareOrgRequiredError(e)) return e.message;
  if (isDatasourceApprovalError(e)) return i18n.t('publish.datasources.review', { ns: 'artifacts' });
  if (e?.code === PUBLISH_SHELL_TOO_OLD_CODE) return i18n.t('publish.datasources.updateApp', { ns: 'artifacts' });
  return null;
}
