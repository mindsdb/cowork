/*
 * The parts of `GET /api/v1/factory/state` that Factory health reads: the
 * `sessions` part (one SessionRow per agent, from the sidecar's state
 * reducer) and the `work_items` part, for each row's work item title.
 *
 * Each part shows from the build that carries it. A snapshot without a part
 * reads that part as `null`, which leaves it out of the pane with no error.
 * A part that is there but doesn't match its shape makes the whole read fail,
 * so a contract drift shows as "Couldn't load Factory health", never as an
 * empty list. The pane never builds a row from events: the sidecar's reducer
 * stays the only source of an agent's state.
 */
import { SESSION_STATES, type SessionState } from '../../../../shared/factory-contract';
import { HARNESSES, type Harness } from './coverage';
import { MalformedBody, oneOf, record, text } from './parseHelpers';

/* Relative to BASE (/api/v1). Factory health, the asks and the Library read it. */
export const FACTORY_STATE_PATH = '/factory/state';

/* How fully Cowork sees a session. Mirrors SessionRow.watch_level in the
   factory design's records appendix. */
export const WATCH_LEVELS = ['full', 'agent_list', 'telemetry', 'none'] as const;
export type WatchLevel = typeof WATCH_LEVELS[number];

export interface OpenAgentRow {
  session_id: string;
  harness: Harness;
  /* Its session name, such as build-3f9a1c2e. */
  name: string;
  /* Its kind, such as build; empty from a sidecar that sends none. */
  flow_agent: string;
  work_item_id: string | null;
  /* Never `done`: the pane lists open agents only. */
  state: SessionState;
  watch_level: WatchLevel;
  /* ISO 8601: the time of the session's newest signal. */
  last_signal_at: string;
}

export interface HealthSnapshot {
  /* null when the snapshot has no `sessions` part. */
  agents: OpenAgentRow[] | null;
  /* Work item id to title; null when the snapshot has no `work_items` part. */
  workItemTitles: Map<string, string> | null;
}

function timestamp(value: unknown): string {
  const stamp = text(value);
  if (!Number.isFinite(Date.parse(stamp))) throw new MalformedBody();
  return stamp;
}

/* null for an ended agent: the pane lists open agents only. */
function agent(value: unknown): OpenAgentRow | null {
  const row = record(value);
  const state = oneOf(SESSION_STATES, row.state);
  if (state === 'done') return null;
  const workItem = row.work_item_id;
  if (workItem !== undefined && workItem !== null && typeof workItem !== 'string') throw new MalformedBody();
  return {
    session_id: text(row.session_id),
    harness: oneOf(HARNESSES, row.harness),
    name: text(row.name),
    flow_agent: typeof row.flow_agent === 'string' ? row.flow_agent : '',
    work_item_id: workItem || null,
    state,
    watch_level: oneOf(WATCH_LEVELS, row.watch_level),
    last_signal_at: timestamp(row.last_signal_at),
  };
}

function titles(value: unknown): Map<string, string> {
  if (!Array.isArray(value)) throw new MalformedBody();
  const byId = new Map<string, string>();
  for (const item of value) {
    const workItem = record(item);
    byId.set(text(workItem.id), text(workItem.title));
  }
  return byId;
}

/** The checked parts, or null when a part is there but malformed. */
export function parseHealthSnapshot(body: unknown): HealthSnapshot | null {
  try {
    const snapshot = record(body);
    let agents: OpenAgentRow[] | null = null;
    if (snapshot.sessions !== undefined) {
      if (!Array.isArray(snapshot.sessions)) throw new MalformedBody();
      agents = snapshot.sessions.map(agent).filter((row): row is OpenAgentRow => row !== null);
    }
    return {
      agents,
      workItemTitles: snapshot.work_items === undefined ? null : titles(snapshot.work_items),
    };
  } catch (error) {
    if (error instanceof MalformedBody) return null;
    throw error;
  }
}
