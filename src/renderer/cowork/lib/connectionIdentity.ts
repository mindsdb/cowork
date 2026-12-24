import i18n from '../../lib/i18n';

type Connection = {
  name?: string;
  slug?: string;
  engine?: string;
  label?: string;
  user_label?: string | null;
  display_name?: string | null;
  displayName?: string | null;
  datasourceId?: string | number;
  custom?: boolean;
  sharedWithYou?: boolean;
} | null | undefined;

const tr = (key: string) => i18n.t(`messages.connectionIdentity.${key}`, { ns: 'projects' });
// Pure derivations for how a saved connection names itself in the UI —
// unit-testable without rendering CustomizeView.

// "google_calendar" → "Google Calendar". Moved here verbatim from
// CustomizeView so the card and the detail panel's field labels share one.
export function humanLabel(name: string | null | undefined) {
  return String(name || '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

// Older servers saved some connections under a generated form id, exactly
// "fm_" and 10 hex digits; such a record can only be disconnected and redone.
export function isLegacyEngine(engine: string | null | undefined) {
  return /^fm_[0-9a-f]{10}$/.test(String(engine || ''));
}

// A custom connector has no bundled icon, so it shows its own initials.
export function connectorInitials(label: string | null | undefined) {
  const words = String(label || '').trim().split(/\s+/).filter(Boolean);
  return words.slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
}

// A user_label can restate the title as the engine id (anton's connect_datasource
// still defaults to it, as older cowork-server saves did) or as typed by hand.
const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');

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
const stripDisambiguationCounter = (value: string) => value.replace(/\s+\d+$/, '');

// Lead with the app; follow with the user's label and account, without
// repeating either. Keep the slug as a last resort for records with no human
// identity, so otherwise indistinguishable connections still have a name.
function formatConnectionIdentity(connection: Connection, includeFallbackSlug?: boolean) {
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

  const isTitleAgain = (value: string) => normalize(stripDisambiguationCounter(value)) === normalize(title);
  const isIdentityAgain = (value: string) => (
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
  if (includeFallbackSlug && !identityValue) details.push(slug);
  return { title, subtitle: details.join(' · ') || null };
}

export function connectionIdentity(connection: Connection) {
  return formatConnectionIdentity(connection, true);
}

// Database and custom connection names are chosen by the user.
function pickerIdentity(connection: Connection) {
  const keepName = connection?.datasourceId != null || connection?.custom;
  return formatConnectionIdentity(connection, keepName);
}

/**
 * A row's title and subtitle in a list of connections, told apart from any
 * other row that would read the same. A database shared with the person gets
 * `sharedLabel`, so their own "Sales" and a colleague's "Sales" differ.
 */
export function listedConnectionIdentity(connection: Connection, list: readonly Connection[], sharedLabel?: string) {
  const short = pickerIdentity(connection);
  const same = (other: Connection) => {
    const o = pickerIdentity(other);
    return o.title === short.title && o.subtitle === short.subtitle;
  };
  if (!(list || []).some((other) => other !== connection && same(other))) return short;
  if (connection?.sharedWithYou && sharedLabel) {
    return { title: short.title, subtitle: short.subtitle ? `${short.subtitle} · ${sharedLabel}` : sharedLabel };
  }
  const slug = connection?.name || connection?.slug;
  if (!slug || short.subtitle === slug) return short;
  return { title: short.title, subtitle: short.subtitle ? `${short.subtitle} · ${slug}` : slug };
}
