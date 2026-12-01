import i18n from '../../lib/i18n';

const tr = (key, vars) => i18n.t(`messages.connectionIdentity.${key}`, { ns: 'projects', ...vars });
// Pure derivations for how a saved connection names itself in the UI —
// unit-testable without rendering CustomizeView.

// "google_calendar" → "Google Calendar". Moved here verbatim from
// CustomizeView so the card and the detail panel's field labels share one.
export function humanLabel(name) {
  return String(name || '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

// Older servers saved some connections under a generated form id, exactly
// "fm_" and 10 hex digits; such a record can only be disconnected and redone.
export function isLegacyEngine(engine) {
  return /^fm_[0-9a-f]{10}$/.test(String(engine || ''));
}

// A custom connector has no bundled icon, so it shows its own initials.
export function connectorInitials(label) {
  const words = String(label || '').trim().split(/\s+/).filter(Boolean);
  return words.slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
}

// A user_label can restate the title as the engine id (anton's connect_datasource
// still defaults to it, as older cowork-server saves did) or as typed by hand.
const normalize = (value) => value.toLowerCase().replace(/[^a-z0-9]/g, '');

// user_label uniqueness is deliberately global — across every engine, not
// scoped to one (ensure_unique_user_label() in anton/utils/datasources.py) —
// so a label that collides with another connection's anywhere in the vault
// gets " <n>" appended to stay unique. That's common whenever default_label
// is a real provider identity rather than an opaque per-engine id: the same
// Google account connected to both Gmail and Drive gets the same email as
// both connections' default label, and two different org-based connectors
// (Linear, PostHog, Supabase) can easily share an org/workspace name. Strip
// that counter before comparing a user_label against the connection's own
// identity, so "MindsDB 2" still reads as "MindsDB, again" instead of a
// second, meaningful value.
const stripDisambiguationCounter = (value) => value.replace(/\s+\d+$/, '');

// Lead with the app; follow with the user's label and account, without
// repeating either. Keep the slug as a last resort for records with no human
// identity, so otherwise indistinguishable connections still have a name.
export function connectionIdentity(connection) {
  const c = connection || {};
  const slug = c.name || c.slug || 'unnamed';
  // A custom MCP server is known by the name its user gave it; its engine
  // and random id mean nothing to a reader. The subtitle reads like other
  // connections' names (a slug of the name and a short tail of the id, which
  // keeps two servers of one name apart); the stored id stays as it is.
  if (c.engine === 'custom_mcp') {
    const label = typeof c.user_label === 'string' ? c.user_label.trim() : '';
    const nameSlug = label.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 24).replace(/-+$/, '') || 'mcp';
    return { title: label || tr('mcpServer'), subtitle: `${tr('mcpServer')} · ${nameSlug}-${slug.slice(-6)}` };
  }
  const identity = c.display_name || c.displayName || null;
  const title = c.label
    || (isLegacyEngine(c.engine) ? tr('unrecognizedConnector') : humanLabel(c.engine || 'unknown'));

  const isTitleAgain = (value) => normalize(stripDisambiguationCounter(value)) === normalize(title);
  const isIdentityAgain = (value) => (
    typeof identity === 'string' && !!identity
    && normalize(stripDisambiguationCounter(value)) === normalize(identity)
  );

  const userLabel = typeof c.user_label === 'string' && c.user_label
    && !isTitleAgain(c.user_label) && !isIdentityAgain(c.user_label)
    ? c.user_label
    : null;
  const identityValue = typeof identity === 'string' && identity && !isTitleAgain(identity)
    ? identity
    : null;

  const details = [userLabel, identityValue].filter((value, index, values) => (
    value != null && values.findIndex((other) => other != null && other.toLowerCase() === value.toLowerCase()) === index
  ));
  // `identity` comes from the provider and is effectively unique per account;
  // `user_label` is free text a user can reuse across connections. Only trust
  // the join to be collision-free when identity backs it — otherwise append
  // the slug (the one field guaranteed unique per connection) so two
  // same-engine connections sharing just a label never render identical cards.
  const subtitle = identityValue
    ? (details.join(' · ') || slug)
    : (details.length ? `${details.join(' · ')} · ${slug}` : slug);
  return { title, subtitle };
}

// A picking list names a connection by app and account alone. Its slug stays
// only when a person chose it (a database's or custom connection's name), or
// to tell apart two connections that would otherwise read the same.
function withoutSlug(connection) {
  const own = connectionIdentity(connection);
  const slug = connection?.name || connection?.slug;
  if (!slug || connection.datasourceId != null || connection.custom) return own;
  return { title: own.title, subtitle: own.subtitle === slug ? null : own.subtitle.replace(` · ${slug}`, '') };
}

export function listedConnectionIdentity(connection, list) {
  const short = withoutSlug(connection);
  const same = (other) => {
    const o = withoutSlug(other);
    return o.title === short.title && o.subtitle === short.subtitle;
  };
  return (list || []).some((other) => other !== connection && same(other)) ? connectionIdentity(connection) : short;
}
