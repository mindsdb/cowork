// A chat's muted connections, as the composer edits them and a send carries them.
//
// A connection another member shares with the caller is muted by its id, with
// `shared: true`, and matched by that id alone, as the server matches it: it
// can carry the same engine and name as one of the caller's own, and muting
// one must never mute the other.

export type ConnectionEntry = { engine: string; name: string; datasource_id?: number; shared?: boolean };
export type Connector = { engine: string; name: string; datasourceId?: number | null; sharedWithYou?: boolean };
type StoredEntry = { engine?: unknown; name?: unknown; datasource_id?: unknown; datasourceId?: unknown; shared?: unknown };

const positiveId = (value: unknown) => (typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null);

/**
 * One stored mute or task exclusion, trimmed: `{ engine, name }`, plus
 * `datasource_id` when it names a database by id, plus `shared: true` when that
 * database is shared with the caller. Null when it has no engine or name, or
 * says shared without an id.
 */
export function normalizeConnectionEntry(item: StoredEntry): ConnectionEntry | null {
  const engine = String(item?.engine || '').trim();
  const name = String(item?.name || '').trim();
  if (!engine || !name) return null;
  const id = positiveId(item.datasource_id ?? item.datasourceId);
  if (item.shared === true && id == null) return null;
  return {
    engine,
    name,
    ...(id != null ? { datasource_id: id } : {}),
    ...(item.shared === true ? { shared: true } : {}),
  };
}

/** Trims entries and drops any without both an engine and a name. */
export function normalizeComposerDisabledConnections(list: readonly StoredEntry[] | null | undefined): ConnectionEntry[] {
  if (!Array.isArray(list)) return [];
  return list.map(normalizeConnectionEntry).filter((entry) => entry !== null);
}

/** Identity of a connection in a mute list; the engine is case-insensitive. */
export function connectionMuteKey(engine: string, name: string) {
  return `${String(engine || '').trim().toLowerCase()}\t${String(name || '').trim()}`;
}

/** The entry that mutes or leaves out `connector`, as the server stores it. */
export function connectionEntryFor(connector: Connector) {
  return normalizeConnectionEntry({
    engine: connector?.engine,
    name: connector?.name,
    datasource_id: connector?.datasourceId,
    shared: connector?.sharedWithYou === true,
  });
}

/**
 * Whether a mute or task exclusion leaves `connector` out, as the server
 * decides it (cowork-server's `_datasource_connection_refs`). An entry with an
 * id leaves out the connection with that id, whoever manages it now; a shared
 * entry never falls back to its name. A name matches only the caller's own
 * connections, never a shared one. An own database is matched by its id,
 * which survives a rename; once no listed connection (`connectors`) holds that
 * id, the database was deleted and the entry falls back to its name, so one
 * added again under that name stays left out until the user gives it back.
 */
export function matchesConnectionEntry(
  entry: ConnectionEntry,
  connector: Connector,
  connectors: readonly Connector[] = [],
) {
  const id = entry?.datasource_id;
  if (id != null && entry.engine === connector.engine && id === connector.datasourceId) return true;
  if (entry?.shared === true || connector?.sharedWithYou === true) return false;
  const sameName = connectionMuteKey(entry.engine, entry.name) === connectionMuteKey(connector.engine, connector.name);
  if (id == null) return sameName;
  if (entry.engine !== connector.engine) return false;
  const listed = connectors.some((c) => c.engine === entry.engine && c.datasourceId === id);
  return !listed && sameName;
}

/**
 * Applies one composer mute toggle to a mute list. Returns `list` itself when
 * nothing changes, so a state setter can skip the re-render.
 */
export function toggleConnectionMute(
  list: ConnectionEntry[],
  connector: Connector,
  useInChat: boolean,
) {
  const entry = connectionEntryFor(connector);
  if (!entry) return list;
  const cur = normalizeComposerDisabledConnections(list);
  const muted = cur.some((x) => matchesConnectionEntry(x, connector));
  if (muted !== useInChat) return Array.isArray(list) ? list : cur;
  if (useInChat) return cur.filter((x) => !matchesConnectionEntry(x, connector));
  // A mute names an own connection by engine and name, as it always has.
  return [...cur, entry.shared ? entry : { engine: entry.engine, name: entry.name }];
}
