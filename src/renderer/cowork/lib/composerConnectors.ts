/* The composer's per-conversation connection toggles, from the three lists
   the app keeps: OAuth connections, cloud databases and custom API
   connections. Each entry is keyed by (engine, name), the pair the server
   filters a turn's grants on. Pure, so the merge is testable on its own. */

type Connector = { engine: string; name: string; status?: string };
type Rows = Connector[] | null | undefined;

/**
 * Rows that are verified: the producer grants exactly those, so listing a
 * pending or failed one with its toggle on would say a chat can use it.
 */
function verified(rows: Rows): Connector[] {
  return Array.isArray(rows) ? rows.filter((row) => row && row.status === 'connected') : [];
}

/**
 * Every connection the composer offers a toggle for.
 * @param oauth The OAuth connections, offered as listed.
 * @param datasources Cloud database rows.
 * @param customs Custom API connection rows (`engine` is the connector id).
 */
export function composerConnectorList(oauth: Rows, datasources: Rows, customs: Rows): Connector[] {
  return [...(Array.isArray(oauth) ? oauth : []), ...verified(datasources), ...verified(customs)];
}
