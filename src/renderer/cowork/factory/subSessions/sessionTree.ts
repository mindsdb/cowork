/*
 * Where sessions sit under the agents they were started from, for the work
 * item page's agents and the Agents list. A row indents one step per level
 * and stops at the fifth, so the deepest of ten levels still shows its name;
 * from there on the row names the agent it started from.
 */
import type { InboxAgent } from '../inbox/inboxModel';

export const MAX_INDENT = 5;

/* A session's number on its work item, which its rows sort by. */
function numberOf(agent: InboxAgent): number {
  return agent.sub_session?.numbers.at(-1) ?? 0;
}

/* The sessions started from each agent, by that agent's session, in the order
   they started. */
export function sessionsByParent(agents: readonly InboxAgent[]): Map<string, InboxAgent[]> {
  const children = new Map<string, InboxAgent[]>();
  for (const agent of agents) {
    if (!agent.sub_session) continue;
    const parent = agent.sub_session.parent_session_id;
    children.set(parent, [...children.get(parent) ?? [], agent]);
  }
  for (const under of children.values()) under.sort((a, b) => numberOf(a) - numberOf(b));
  return children;
}

export interface NestedSession {
  agent: InboxAgent;
  parent: InboxAgent;
  /* 1 for a session started from the agent whose row leads the tree. */
  depth: number;
}

/* Every session under `root`, each before the ones started from it. */
export function sessionsUnder(root: InboxAgent, children: ReadonlyMap<string, readonly InboxAgent[]>, depth = 1): NestedSession[] {
  return (children.get(root.session_id) ?? []).flatMap(agent => [
    { agent, parent: root, depth }, ...sessionsUnder(agent, children, depth + 1),
  ]);
}

/* How a nested row draws its connector (NestLines). */
export interface NestPlace {
  /* Its indent, 1 to MAX_INDENT. */
  level: number;
  /* The row above is the one it nests under, so its elbow starts there. */
  first: boolean;
  /* Another row under the same parent follows, so the line runs on past it. */
  continues: boolean;
  /* The levels whose line passes this row on its way to a later one. */
  passes: number[];
}

/* The places of the nested rows under one row, from their depths in order. */
export function nestPlaces(depths: readonly number[]): NestPlace[] {
  /* Whether a row at `depth` follows row `index` before the tree goes back above that depth. */
  const follows = (index: number, depth: number) => {
    const next = depths.findIndex((other, at) => at > index && other <= depth);
    return next !== -1 && depths[next] === depth;
  };
  return depths.map((depth, index) => {
    const level = Math.min(depth, MAX_INDENT);
    const above = Array.from({ length: depth - 1 }, (_, at) => at + 1);
    return {
      level, first: depth > (depths[index - 1] ?? 0), continues: follows(index, depth),
      passes: [...new Set(above.filter(other => follows(index, other)).map(other => Math.min(other, MAX_INDENT)))],
    };
  });
}
