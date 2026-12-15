/*
 * The hand-off an `ask.opened` event carries, read from the work item's
 * history. Both the page's view (workItemView) and its controls
 * (workItemControlView) read it.
 */
import type { WorkItemEvent } from '../../../../shared/factory-contract';

function stringField(data: Readonly<Record<string, unknown>>, key: string): string | null {
  const value = data[key];
  return typeof value === 'string' ? value : null;
}

/* The hand-off an `ask.opened` event's ask carries (Handoff in cowork-server's
   cowork/factory/ask_records.py). */
export interface OpenedHandoff {
  /* The agent whose hand-off it is: the ask's session. */
  session: string | null;
  /* `next`, `sign_off`, `plan`, `final`, or `ended` for the card of an
     agent that ended without a hand-off. */
  kind: string;
  /* On a run again's next-agent ask, the session it runs again. */
  redoOf: string | null;
}

/** The hand-off an event opens, or null for an event that opens no hand-off ask. */
export function openedHandoff(event: WorkItemEvent): OpenedHandoff | null {
  if (event.kind !== 'ask.opened') return null;
  const handoff = event.data.handoff;
  if (!handoff || typeof handoff !== 'object' || Array.isArray(handoff)) return null;
  const fields = handoff as Readonly<Record<string, unknown>>;
  return {
    session: event.session_id ?? stringField(event.data, 'session_id'), kind: stringField(fields, 'kind') ?? '',
    redoOf: stringField(fields, 'redo_of'),
  };
}
