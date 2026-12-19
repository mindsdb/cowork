import type { FactorySearchHit } from '../../../../shared/factory-contract';
import type { WorkspacePanes } from '../workspace/useWorkspacePanes';

/** Opens a ⌘K result as one step in the active pane. */
export function openFactorySearchResult(result: FactorySearchHit, open: WorkspacePanes['open']): void {
  switch (result.type) {
    case 'work_item':
      open({ kind: 'workItem', id: result.id });
      break;
    case 'page':
      open({ kind: 'page', id: result.id, title: result.title });
      break;
    case 'agent':
      if (result.group === 'ended') {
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
