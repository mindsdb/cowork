/* Render the real workspace at a fixed width for the bar and tab strip measurements. */
import React, { useEffect } from 'react';
import { WorkspaceModeSwitch } from '../../src/renderer/cowork/components/WorkspaceModeSwitch';
import { FactoryWorkspace } from '../../src/renderer/cowork/factory/workspace/FactoryWorkspace';
import { useWorkspaceTabs } from '../../src/renderer/cowork/factory/workspace/useWorkspaceTabs';
import type { ViewDescription } from '../../src/renderer/cowork/factory/workspace/types';
import type { WorkspaceRoute } from '../../src/renderer/cowork/factory/workspace/workspaceModel';

const ITEM = { id: '12', title: 'Fix the flaky login test' };

const describeRoute = (route: WorkspaceRoute): ViewDescription | undefined => route.kind === 'agent'
  ? { title: 'Review', tone: 'accent', workItem: ITEM }
  : undefined;

export function Bar({ width, secondItem, modeSwitch, inbox }: {
  width: number; secondItem?: boolean; modeSwitch: boolean; inbox: boolean;
}) {
  const tabs = useWorkspaceTabs('fixture');
  useEffect(() => {
    if (inbox) tabs.open({ kind: 'inbox' });
    else {
      tabs.open({ kind: 'workItem', ...ITEM });
      tabs.open({ kind: 'agent', id: 'a', title: 'Review', workItemId: ITEM.id });
    }
    if (secondItem) tabs.open({ kind: 'workItem', id: '13', title: 'Add retry to the sync job' });
    document.body.setAttribute('data-ready', '1');
    // Opens once, on the first draw.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div data-testid="workspace" style={{ width, height: 240, display: 'flex', flexDirection: 'column' }}>
      <FactoryWorkspace tabs={tabs} describeRoute={describeRoute} onOpenSearch={() => {}}
        renderRoute={() => null} onStartWork={() => {}}
        modeSwitch={modeSwitch ? <WorkspaceModeSwitch iconOnly withCompare withFactory value="factory" onChange={() => {}} /> : null} />
    </div>
  );
}
