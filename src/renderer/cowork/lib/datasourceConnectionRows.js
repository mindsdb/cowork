// Relay connections in the shape the connections page's card already renders.
//
// The card keys on (engine, name) and reads `status`, so a datasource row
// carries its connector id as the engine: the same form auth stores, and the
// one the turn producer compares a conversation's disabled entries against.
// The row keeps its own numeric id too, because every relay route takes that.

import { AUDIENCE_CHOICE } from './orgSharing';

const DATASOURCE_MARKER = '__datasource__';

/** The page's two sections: the caller's own connections and those shared with them. */
export const DATASOURCE_SECTION = Object.freeze({ MINE: 'mine', SHARED: 'shared_with_me' });

/* Who besides its managers may use a connection, as auth sends it, or null
   when it sends none (sharing off, an older server). */
function readAudience(audience) {
  if (!audience || typeof audience !== 'object') return null;
  const ids = (value) => (Array.isArray(value) ? value.filter((id) => typeof id === 'string' && id) : []);
  return {
    orgAllowed: audience.org_allowed === true,
    allowedTeamIds: ids(audience.allowed_team_ids),
    allowedUserIds: ids(audience.allowed_user_ids),
  };
}

/**
 * The access pill a datasource row wears, or null with no audience (sharing
 * off). A connection shared with the caller is never "Only you": auth shows a
 * recipient only the parts of the audience that reach them, so anything short
 * of everyone reads as restricted.
 */
export function datasourceAudienceChoice(row) {
  const audience = row?.audience;
  if (!audience) return null;
  if (audience.orgAllowed) return AUDIENCE_CHOICE.ORG;
  if (row.sharedWithYou) return AUDIENCE_CHOICE.SPECIFIC;
  return audience.allowedTeamIds.length || audience.allowedUserIds.length
    ? AUDIENCE_CHOICE.SPECIFIC
    : AUDIENCE_CHOICE.PRIVATE;
}

/** Whether a row is a connection another member shares with the caller: read-only here. */
export function isSharedWithYouRow(row) {
  return isDatasourceRow(row) && row.sharedWithYou === true;
}

// The card's own vocabulary for a healthy connection. Every other status
// passes through untranslated: one the card does not know must read as
// itself, never as connected.
const cardStatus = (status) => (status === 'verified' ? 'connected' : status);

export function isDatasourceRow(row) {
  return Boolean(row && row[DATASOURCE_MARKER]);
}

/** The caller's own connections, from the relay's list, as rows the card renders. */
export function toDatasourceRows(connections) {
  if (!Array.isArray(connections)) return [];
  return connections
    .filter((c) => c && typeof c === 'object')
    .map((c) => ({
      [DATASOURCE_MARKER]: true,
      datasourceId: c.id,
      engine: c.connector_id,
      name: c.name,
      method: c.method,
      status: cardStatus(c.status),
      validationError: c.validation_error || '',
      // The server stores that validation failed, not why. The gateway's code
      // rides along on create, edit and retry, and it is what turns a refusal
      // into something the owner can act on here as well as in the chat form.
      validationCode: c.validation_code || '',
      revision: c.revision,
      hostMasked: c.host_masked || '',
      port: c.port ?? null,
      database: c.database || '',
      // PostgreSQL only, and optional there: absent means the role's own
      // search path decides what the connection sees.
      dbSchema: c.schema || '',
      username: c.username || '',
      tlsMode: c.tls_mode || '',
      updatedAt: c.updated_at || c.created_at || null,
      section: DATASOURCE_SECTION.MINE,
      // Present only while sharing is on.
      description: c.description || '',
      audience: readAudience(c.audience),
      editable: typeof c.editable === 'boolean' ? c.editable : null,
      managedBy: c.managed_by || null,
      maxConcurrent: c.max_concurrent ?? null,
      maxPerMinute: c.max_per_minute ?? null,
    }));
}

/**
 * Connections other members share with the caller, as rows the same card
 * renders. They carry only what the relay's shared shape has: no host, port,
 * database or username ever reaches one. `managed` makes the card read-only:
 * no Disconnect, and its details open to View.
 */
export function toSharedDatasourceRows(items) {
  if (!Array.isArray(items)) return [];
  return items
    .filter((c) => c && typeof c === 'object')
    .map((c) => ({
      [DATASOURCE_MARKER]: true,
      datasourceId: c.id,
      engine: c.connector_id,
      name: c.name,
      status: cardStatus(c.status),
      description: c.description || '',
      audience: readAudience(c.audience),
      editable: false,
      section: DATASOURCE_SECTION.SHARED,
      sharedWithYou: true,
      managed: true,
    }));
}
