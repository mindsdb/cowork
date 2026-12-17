import { postWithAppSecret, type AppSecretPostResult } from './app-secret-post';

/*
 * The side panel's MCP tool sizes. The server opens a live session to each MCP
 * server with its stored token to list them, so on the desktop it requires the
 * app secret and the renderer goes through here.
 */

export type ConnectionToolContextResult = AppSecretPostResult;

// The server's own limits, so a bad request never leaves this process.
export const MAX_TURNED_OFF_CONNECTIONS = 200;

type TurnedOff = { engine: string; name: string; datasource_id?: number };

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 1;
}

/** One turned-off connection as the route takes it, or null when it is not one. */
function turnedOff(value: unknown): TurnedOff | null {
  if (!value || typeof value !== 'object') return null;
  const { engine, name, datasource_id: id } = value as Record<string, unknown>;
  if (!isText(engine) || !isText(name)) return null;
  if (id === undefined || id === null) return { engine, name };
  if (!Number.isInteger(id) || (id as number) < 1) return null;
  return { engine, name, datasource_id: id as number };
}

/**
 * Asks the server for the MCP tools each of the person's connections would send
 * with this chat's next message, leaving out `disabled`, the chat's turned-off
 * connections. Refuses a list that is not one, or longer than the server takes.
 */
export async function fetchConnectionToolContext(disabled: unknown): Promise<ConnectionToolContextResult> {
  if (!Array.isArray(disabled) || disabled.length > MAX_TURNED_OFF_CONNECTIONS) {
    return { ok: false, reason: `At most ${MAX_TURNED_OFF_CONNECTIONS} turned-off connections can be sent.` };
  }
  const list: TurnedOff[] = [];
  for (const item of disabled) {
    const entry = turnedOff(item);
    if (!entry) return { ok: false, reason: 'Each turned-off connection needs an engine and a name.' };
    list.push(entry);
  }
  return postWithAppSecret('/api/v1/connectors/connections/tool-context', { disabled_connections: list });
}
