/*
 * The Live Artifacts an Anton agent made, for its row on the Agents list. An
 * Anton agent's session is its Cowork chat, and every artifact names the chat
 * that made it (originConversationId), so a row lists the artifacts of its
 * project's list that its own chat made (isFromConversation, as the chat
 * rail's Artifacts card tells them apart). An artifact the user made in
 * another chat never shows.
 */
import { useEffect, useRef, useState } from 'react';
import { fetchArtifactsStrict } from '../../api';
import type { ArtifactViewerArtifact } from '../../components/artifact';
import { isFromConversation } from '../../lib/railArtifacts';
import type { InboxAgent } from '../inbox/inboxModel';
import { isCoordinator } from './agentsModel';

/* Each project's artifacts, by the project's id. */
export type ProjectArtifacts = ReadonlyMap<string, readonly ArtifactViewerArtifact[]>;

const NONE: readonly ArtifactViewerArtifact[] = [];

/* A project whose list the Agents view reads, with its Anton agents' states. */
interface ProjectRead {
  projectId: string;
  states: string;
}

/* The projects whose lists the Agents view reads: each project with an Anton
   agent's row, with its Anton agents' states, so a project reads again when
   one of them changes state, as at a turn's end. The states are sorted, so
   the same rows in another order read nothing. */
function projectReads(rows: readonly InboxAgent[]): ProjectRead[] {
  const states = new Map<string, string[]>();
  for (const row of rows) {
    if (row.harness !== 'anton' || isCoordinator(row) || !row.project_id) continue;
    states.set(row.project_id, [...states.get(row.project_id) ?? [], row.session_id + ':' + row.state]);
  }
  return [...states].map(([projectId, list]) => ({ projectId, states: list.sort().join(' ') }));
}

/*
 * The artifact lists of the projects the snapshot's Anton agents work in,
 * read once per project, and again when one of its Anton agents changes
 * state. No Anton row, no read, and no read while Cowork's service is
 * offline. A read that fails keeps the list the last one returned, and its
 * project reads again on the next snapshot or once the service answers
 * again. Only the latest read of a project lands, so a slow earlier answer
 * never replaces a later one.
 */
export function useProjectArtifacts(rows: readonly InboxAgent[], serverOnline: boolean): ProjectArtifacts {
  const [lists, setLists] = useState<ProjectArtifacts>(() => new Map());
  /* The states each project's latest read was asked for. */
  const asked = useRef(new Map<string, string>());
  useEffect(() => {
    if (!serverOnline) return;
    for (const { projectId, states } of projectReads(rows)) {
      if (asked.current.get(projectId) === states) continue;
      asked.current.set(projectId, states);
      fetchArtifactsStrict({ projectId }).then(list => {
        if (asked.current.get(projectId) === states) setLists(prev => new Map(prev).set(projectId, list));
      }, () => {
        if (asked.current.get(projectId) === states) asked.current.delete(projectId);
      });
    }
  }, [rows, serverOnline]);
  return lists;
}

/* The artifacts an Anton agent's own chat made, in its project's order, or
   none for an agent of another harness. */
export function agentArtifacts(lists: ProjectArtifacts, agent: InboxAgent): readonly ArtifactViewerArtifact[] {
  const list = agent.harness === 'anton' ? lists.get(agent.project_id) : undefined;
  return list ? list.filter(artifact => isFromConversation(artifact, agent.session_id)) : NONE;
}
