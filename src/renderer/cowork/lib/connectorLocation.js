// "Local or Cloud?" for a database or API-key connector on the desktop
// (ENG-4938, Part 2b).
//
// This computer saves to the desktop vault and reaches anything this computer
// can (localhost, the office network, a VPN). Cloud saves to the person's
// MindsHub cloud through the pass-through, with the cloud's own spec and form,
// and is offered only for connector types the cloud's capabilities list as
// available. OAuth connectors (Linear, GitHub, Gmail, Drive…) are never asked:
// those belong to the account (ENG-2770). Pure, so each rule is tested.

import { toCloudSpec, isCloudDatasourceSpec } from './cloudConnectorSpec';
import { cloudRunsConnector } from './cloudAvailability';
import { CLOUD_STATE } from './cloudErrors';

export const CONNECTOR_LOCATION = Object.freeze({ LOCAL: 'local', CLOUD: 'cloud' });

const isOAuthMethod = (m) => Boolean(m && (m.oauth || m.id === 'browser_oauth_builtin' || m.id === 'mcp'));

/**
 * Whether a connector's form is a database or API-key one, the only kind that
 * asks where it is saved: some method (or the bare field list) takes typed
 * credentials rather than a sign-in.
 */
export function offersLocationChoice(spec) {
  if (!spec || typeof spec !== 'object') return false;
  if (spec.custom || spec._custom_connect) return false;
  const methods = Array.isArray(spec.methods) ? spec.methods.filter(Boolean) : [];
  if (methods.length) return methods.some((m) => !isOAuthMethod(m));
  return Array.isArray(spec.fields) && spec.fields.length > 0;
}

/**
 * The cloud's form for this connector, from the cloud's own spec: its cloud
 * methods only (no OAuth, which isn't a Local/Cloud question), marked to
 * save through the pass-through. Null when the cloud offers no such method.
 */
export function cloudTargetSpec(cloudBaseSpec, editingConnection = null) {
  if (!isCloudDatasourceSpec(cloudBaseSpec)) return null;
  const shaped = toCloudSpec(cloudBaseSpec, editingConnection);
  const methods = (shaped.methods || []).filter((m) => !isOAuthMethod(m));
  if (!methods.length) return null;
  return { ...shaped, methods, _cloud_target: true };
}

/**
 * Why Cloud can't be picked for this connector, or '' when it can. Keys
 * under library:dataVault.location.
 */
export function cloudDisabledReasonKey({ cloudState, capabilities, connectorId, cloudSpec }) {
  if (cloudState === CLOUD_STATE.SIGNED_OUT) return 'signInFirst';
  if (cloudState === CLOUD_STATE.UNREACHABLE) return 'unreachable';
  if (cloudState !== CLOUD_STATE.READY) return 'notInCloud';
  if (!cloudSpec || !cloudRunsConnector(capabilities, connectorId)) return 'notInCloud';
  return '';
}

/**
 * The spec the form shows for `location`, carrying both sides so the choice
 * can switch between them.
 * @param {{local: object, cloud: object|null, disabledReasonKey: string}} choice
 * @param {string} location
 */
export function specForLocation(choice, location) {
  const wantsCloud = location === CONNECTOR_LOCATION.CLOUD && choice.cloud && !choice.disabledReasonKey;
  const base = wantsCloud ? choice.cloud : choice.local;
  return {
    ...base,
    // The same form, so the panel keeps its place; only the fields change.
    form_id: choice.local.form_id ?? base.form_id,
    form_error: null,
    _location_choice: { ...choice, location: wantsCloud ? CONNECTOR_LOCATION.CLOUD : CONNECTOR_LOCATION.LOCAL },
  };
}
