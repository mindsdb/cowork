import type { FactorySearchHit } from '../../../../shared/factory-contract';
import type { WorkspaceTabs } from '../workspace/useWorkspaceTabs';

export function openFactorySearchResult(result: FactorySearchHit, open: WorkspaceTabs['open']): void {
  switch (result.type) {
    case 'work_item':
      open({ kind: 'workItem', id: result.id }, { atRoot: true });
      break;
    case 'page':
      open({ kind: 'page', id: result.id });
      break;
    case 'agent':
      if (result.group === 'ended') {
        open({ kind: 'agents', revealAgent: { id: result.id } }, { atRoot: true });
      } else {
        open({ kind: 'agent', id: result.id }, { atRoot: true });
      }
      break;
    case 'message':
      /* The agent tab hosts its sender while the Messages pane has no message list. */
      open({ kind: 'agent', id: result.sender_id }, { atRoot: true });
      break;
  }
}
