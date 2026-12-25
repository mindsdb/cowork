import type { CodingSession } from '../code/api';

/** Older sidecars only created direct Code tasks and omitted factory_owned. */
export function isDirectCodeTask(session: CodingSession): boolean {
  return session.factory_owned !== true;
}
