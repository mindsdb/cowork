// What a refusal from the desktop's cloud pass-through (`/api/v1/cloud/…`,
// ENG-4938) means for the screen that asked.
//
// The desktop server answers for the cloud with its own codes, so the app can
// tell "this desktop has no cloud" from "sign in" from "the cloud is down" and
// never mistakes the cloud refusing the session for its own session expiring:
//   404 cloud_unavailable      no MindsHub cloud here (self-hosted, private build)
//   404 cloud_route_not_allowed the route is not on the pass-through's list
//   409 cloud_sign_in_required  not signed in, or the cloud refused the session
//   502 (or no answer)          the cloud can't be reached right now
// Pure, so each mapping is tested on its own.

export const CLOUD_STATE = Object.freeze({
  // Not probed yet.
  UNKNOWN: 'unknown',
  // No cloud on this build, or the web build: hide every cloud section.
  UNAVAILABLE: 'unavailable',
  // A cloud exists but the person must sign in to MindsHub to see it.
  SIGNED_OUT: 'signedOut',
  // The cloud didn't answer. Cloud sections say so; local work goes on.
  UNREACHABLE: 'unreachable',
  READY: 'ready',
});

export const CLOUD_ERROR_KIND = Object.freeze({
  UNAVAILABLE: 'unavailable',
  SIGNED_OUT: 'signedOut',
  UNREACHABLE: 'unreachable',
  ROUTE_NOT_ALLOWED: 'routeNotAllowed',
  // Any other refusal: the cloud's own answer, shown as it says.
  REFUSED: 'refused',
});

/**
 * Which cloud refusal an error from a cloud call is.
 * @param {unknown} err An error from `req` (status, code) or a failed fetch.
 * @returns {string|null} A CLOUD_ERROR_KIND value, or null for no error.
 */
export function cloudErrorKind(err) {
  if (!err) return null;
  const e = /** @type {{status?: number, code?: string|null, name?: string}} */ (err);
  const status = typeof e.status === 'number' ? e.status : null;
  const code = typeof e.code === 'string' ? e.code : null;
  if (code === 'cloud_unavailable') return CLOUD_ERROR_KIND.UNAVAILABLE;
  if (code === 'cloud_sign_in_required') return CLOUD_ERROR_KIND.SIGNED_OUT;
  if (code === 'cloud_route_not_allowed') return CLOUD_ERROR_KIND.ROUTE_NOT_ALLOWED;
  // No status at all is a fetch that never got an answer.
  if (status == null || status === 502 || status === 503 || status === 504) return CLOUD_ERROR_KIND.UNREACHABLE;
  return CLOUD_ERROR_KIND.REFUSED;
}

/**
 * Stamps a cloud call's error with its kind, keeping its status, code and
 * message, so a caller branches on `err.cloudKind` (or `cloudErrorKind`).
 * @template {Error} T
 * @param {T} err
 * @returns {T & {cloudKind: string|null}}
 */
export function asCloudError(err) {
  const e = /** @type {any} */ (err instanceof Error ? err : new Error(String(err)));
  e.cloudKind = cloudErrorKind(e);
  return e;
}

/**
 * The cloud's state, from how a probe ended.
 * @param {unknown} err The probe's error, or null when it answered.
 * @returns {string} A CLOUD_STATE value.
 */
export function cloudStateFromProbe(err) {
  if (!err) return CLOUD_STATE.READY;
  switch (cloudErrorKind(err)) {
    // A desktop server that predates the pass-through has no such route at all.
    case CLOUD_ERROR_KIND.UNAVAILABLE:
    case CLOUD_ERROR_KIND.ROUTE_NOT_ALLOWED:
      return CLOUD_STATE.UNAVAILABLE;
    case CLOUD_ERROR_KIND.SIGNED_OUT:
      return CLOUD_STATE.SIGNED_OUT;
    case CLOUD_ERROR_KIND.UNREACHABLE:
      return CLOUD_STATE.UNREACHABLE;
    default: {
      // A plain 404 is a desktop server without the pass-through: no cloud.
      const status = /** @type {{status?: number}} */ (err).status;
      return status === 404 ? CLOUD_STATE.UNAVAILABLE : CLOUD_STATE.UNREACHABLE;
    }
  }
}

/**
 * Whether a cloud database connection was refused for the address it names:
 * the cloud connects from MindsHub's servers, so a localhost, private-network
 * or VPN-only host can't be reached from there. The cloud's own check decides
 * (its gateway code `destination_forbidden`); Desktop never runs one itself.
 * @param {unknown} errOrConnection A refusal error, or the connection answered.
 * @returns {boolean}
 */
export function isCloudAddressRefusal(errOrConnection) {
  const v = /** @type {any} */ (errOrConnection);
  if (!v) return false;
  return v.validation_code === 'destination_forbidden'
    || v.validationCode === 'destination_forbidden'
    || v.code === 'destination_forbidden'
    || v.detail?.code === 'destination_forbidden'
    || v.body?.detail?.code === 'destination_forbidden';
}
