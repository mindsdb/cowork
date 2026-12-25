import type { FactorySearchHit } from '../../../../shared/factory-contract';
import type { WorkspaceTabs } from '../workspace/useWorkspaceTabs';

/** Unowned ended agents open as rows in Agents. The list focuses the revealed row. */
export function revealsAgentRow(result: FactorySearchHit): boolean {
  return result.type === 'agent' && result.group === 'ended' && !result.work_item_title;
}

/** Opens a ⌘K result in its owning tab. */
export function openFactorySearchResult(result: FactorySearchHit, open: WorkspaceTabs['open']): void {
  switch (result.type) {
    case 'work_item':
      /* The window's list can leave a dropped item out, so its tab takes its name and kind from the result. */
      open({ kind: 'workItem', id: result.id, title: result.title, ...(result.work_kind && { workKind: result.work_kind }) }, { focusExisting: true });
      break;
    case 'page':
      open({ kind: 'page', id: result.id, title: result.title });
      break;
    case 'agent':
      if (revealsAgentRow(result)) {
        open({ kind: 'agents', revealAgent: { id: result.id } });
      } else {
        open({ kind: 'agent', id: result.id });
      }
      break;
    case 'message':
      /* The agent's page hosts its sender while the Messages pane has no message list. */
      open({ kind: 'agent', id: result.sender_id });
      break;
  }
}
