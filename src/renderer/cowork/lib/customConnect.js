/* Connecting a member's own custom connector in the cloud: the form it opens,
   what a refused connect says, and the stored connections as connection rows.

   The template is model-written, so its field labels and help are marked as
   Anton's, and the API address field is ours: empty, with fixed help, so a
   template cannot suggest where the key goes. The form is dedicated entry,
   kept out of the chat like the cloud database form. Pure, so each shape is
   testable on its own. */

import { isCloudDatasourceSpec, toCloudSpec, toOrgConnectorSpec } from './cloudConnectorSpec';
import { SHAREPOINT_ENGINE } from './connectorIds';

export const ADDRESS_FIELD = '_api_address';

const ADDRESS_HELP = "Only the host your provider's documentation gives for its API, such as api.example.com, with no path or version.";
const TEMPLATE_NOTE = 'Anton wrote the field names and help below. Check them against your provider before entering a key.';
const NO_CHECK_NOTE = 'This connector has no connection check, so it cannot be connected. If the API takes a key, ask Anton to build it again; if it takes none, Anton can use it without a connector.';

const SUCCESS_SUBTITLE = 'The check passed and your credentials are stored. You can see them in Connect Apps and Data.';
const KEYLESS_SUCCESS_SUBTITLE = 'The check passed and the connection is stored. With no key, the check proved only that the API answers, not that a key works. You can see it in Connect Apps and Data.';

const MARKER = '__custom_connection__';

/**
 * Where the connector sends the member's key, in one sentence, from the
 * server's summary (an auth type and the names that carry a value).
 * @param {{type?: string, names?: string[]}|null|undefined} summary
 * @returns {string} The sentence, or '' when there is no usable summary.
 */
export function keySentAs(summary) {
  const names = Array.isArray(summary?.names) ? summary.names.filter((n) => typeof n === 'string' && n) : [];
  if (summary?.type === 'basic') return 'Sent as HTTP Basic sign-in.';
  if (summary?.type === 'header' && names.length) {
    return `Sent as the ${names.join(', ')} header${names.length > 1 ? 's' : ''}.`;
  }
  if (summary?.type === 'query' && names.length) {
    return `Sent in the request URL as ${names.join(', ')}.`;
  }
  return '';
}

/**
 * Shape a custom connector's spec into its cloud connect form.
 * @param {object} spec The connect spec App builds from the connector's form.
 * @param {object|null} check The connector's check, or null when it has none.
 * @param {string} label The connector's label, the connection's default name.
 * @param {{type?: string, names?: string[]}|null} [authSummary] Where the key is sent.
 * @returns {object}
 */
export function toCustomConnectSpec(spec, check, label, authSummary = null) {
  const templateFields = Array.isArray(spec?.fields) ? spec.fields : [];
  const hasCheck = Boolean(check && typeof check === 'object');
  const sentAs = keySentAs(authSummary);
  return {
    ...spec,
    _custom_connect: { connectorId: spec?._connector_id || spec?.engine, label, hasCheck },
    form_warning: hasCheck ? [TEMPLATE_NOTE, sentAs].filter(Boolean).join(' ') : NO_CHECK_NOTE,
    actions: hasCheck
      ? [{ id: 'submit', label: 'Connect', kind: 'primary' }, { id: 'cancel', label: 'Cancel', kind: 'cancel' }]
      : [{ id: 'cancel', label: 'Close', kind: 'cancel' }],
    fields: hasCheck
      ? [
        {
          name: ADDRESS_FIELD,
          label: 'API address',
          type: 'text',
          required: true,
          secret: false,
          skipable: false,
          placeholder: '',
          description: ADDRESS_HELP,
        },
        // The connect route refuses an empty value except for a field the
        // template marks optional, and only a secret one, offers Skip.
        ...templateFields.map((f) => {
          const optional = f.required === false && f.secret === true;
          return { ...f, required: !optional, skipable: optional };
        }),
      ]
      : [],
  };
}

/**
 * The connect form a picked connector opens. In cloud, a member's own custom
 * connector connects through its own check, never through a chat turn; a
 * cloud datasource gets its cloud form (toCloudSpec); any other built-in
 * offers only the methods cloud runs (toOrgConnectorSpec). Desktop takes the
 * spec as is. `sharingOn` is whether connection sharing is on for the caller:
 * a manager's database form then offers the two budget limits.
 * @param {{full: object, baseSpec: object, label: string, orgMode: boolean, editingConnection?: object|null, sharingOn?: boolean}} args
 * @returns {object}
 */
export function connectSpecFor({ full, baseSpec, label, orgMode, editingConnection = null, sharingOn = false }) {
  if (!orgMode) return baseSpec;
  if (full?.custom) return toCustomConnectSpec(baseSpec, full.check || null, label, full.auth_summary || null);
  if (!isCloudDatasourceSpec(baseSpec)) return toOrgConnectorSpec(baseSpec);
  // A new connection is the caller's to manage; an edit, only when auth says so.
  const budget = editingConnection ? editingConnection.editable === true : sharingOn;
  return toCloudSpec(baseSpec, editingConnection, { budget });
}

/**
 * Whether a connector whose form could not be loaded may fall back to a
 * connect chat. Not a custom connector in cloud: nothing in that chat can
 * connect it, so the turn could only invite its key into the conversation.
 * @param {{orgMode: boolean, connector: {custom?: boolean}}} args
 * @returns {boolean}
 */
export function mayConnectThroughChat({ orgMode, connector }) {
  return !(orgMode && connector?.custom === true);
}

/**
 * The connect request body from the form's values: the address apart, the
 * template's own fields as values, empty or blank ones left out.
 * @param {Record<string, unknown>} values
 * @param {string} name
 * @returns {{name: string, address: string, values: Record<string, string>}}
 */
export function customConnectPayload(values, name) {
  const fieldValues = {};
  for (const [key, value] of Object.entries(values || {})) {
    if (key === ADDRESS_FIELD) continue;
    if (typeof value === 'string' && value.trim() !== '') fieldValues[key] = value;
  }
  const address = typeof values?.[ADDRESS_FIELD] === 'string' ? values[ADDRESS_FIELD].trim() : '';
  return { name, address, values: fieldValues };
}

const CHECK_FAILURES = {
  public_check_failed: 'The public check path did not answer, and no key was sent. Check the address, or connect with a key.',
  check_not_protected: 'The check answered without your key, so it cannot prove the key works. Ask Anton to build the connector again with an endpoint that needs the key.',
  authentication_failed: 'The provider refused these credentials.',
  provider_error: 'The provider answered with an error.',
  check_path_not_found: "The provider has no such path. The connector's paths may be missing a version such as /v2; ask Anton to build the connector again.",
  host_unresolved: 'That address could not be found.',
  host_not_public: 'That address is not on the public internet.',
  address_refused: 'That address cannot be used.',
  timed_out: 'The provider did not answer in time.',
  unreachable: 'The provider could not be reached.',
};

/**
 * What a refused connect says: the server's sentence, or ours for a check
 * that ran, with the provider's status and its scrubbed excerpt as plain text.
 * @param {Error & {code?: string|null, body?: object|null}} err
 * @returns {string}
 */
export function describeConnectFailure(err) {
  const detail = err?.body?.detail && typeof err.body.detail === 'object' ? err.body.detail : {};
  const sentence = CHECK_FAILURES[err?.code] || err?.message || 'Could not connect.';
  const parts = [sentence];
  if (Number.isInteger(detail.provider_status)) parts.push(`The provider answered ${detail.provider_status}.`);
  if (err?.code !== 'public_check_failed' && typeof detail.excerpt === 'string' && detail.excerpt.trim()) parts.push(`It said: ${detail.excerpt}`);
  return parts.join(' ');
}

/**
 * The success screen's subtitle. The connection is keyless when the form had
 * an optional field and every secret field was left out (skipped, empty or
 * blank); then it says the check proved only that the API answers. A secret
 * the member entered always gives the plain text.
 * @param {{fields?: object[]}} spec The custom connect form's spec.
 * @param {Record<string, unknown>} values The values the form submitted.
 * @param {string[]} [skipped] The names of the fields the member skipped.
 * @returns {string}
 */
export function connectSuccessSubtitle(spec, values, skipped = []) {
  const fields = (spec?.fields || []).filter((f) => f.name !== ADDRESS_FIELD);
  const leftOut = (f) => skipped.includes(f.name) || !(typeof values?.[f.name] === 'string' && values[f.name].trim() !== '');
  const keyless = fields.some((f) => f.required === false)
    && fields.filter((f) => f.secret === true).every(leftOut);
  return keyless ? KEYLESS_SUCCESS_SUBTITLE : SUCCESS_SUBTITLE;
}

export function isCustomConnectionRow(row) {
  return Boolean(row && row[MARKER]);
}

/**
 * A member's stored custom API connections in the shape the connections page renders.
 * @param {unknown} connections The relay's list.
 * @returns {object[]}
 */
export function toCustomConnectionRows(connections) {
  if (!Array.isArray(connections)) return [];
  return connections
    .filter((c) => c && typeof c === 'object')
    .map((c) => ({
      [MARKER]: true,
      connectionId: c.id,
      engine: c.connector_id,
      name: c.name,
      custom: true,
      status: c.status === 'verified' ? 'connected' : c.status,
      templateMissing: c.template_missing === true,
      updatedAt: c.updated_at || c.created_at || null,
    }));
}

/**
 * What the "Coming soon to Cloud" dialog offers for a connector cloud doesn't
 * run: connect the member's own custom one, or build one, or nothing.
 * SharePoint has its own form, so it keeps the plain dialog.
 * @param {{connector: {id: string, label?: string}, customMatch: object|null, canBuild: boolean,
 *   connect: (connector: object) => void, build: (name: string) => void}} args
 * @returns {{kind: 'connect' | 'build', onAccept: () => void} | null}
 */
export function desktopOnlyOffer({ connector, customMatch, canBuild, connect, build }) {
  if (!connector?.id || connector.id === SHAREPOINT_ENGINE) return null;
  const label = connector.label || 'This connector';
  if (customMatch) {
    return { kind: 'connect', onAccept: () => connect(customMatch) };
  }
  if (canBuild) {
    return { kind: 'build', onAccept: () => build(label) };
  }
  return null;
}
