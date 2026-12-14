/* The real workspace in a pane of a set width, open on an agent of a work item,
   so the bar shows Back, Forward, the search field, the breadcrumb and Split.
   With modeSwitch, the bar also holds the mode switch as a collapsed side bar
   puts it there, with all four modes. With inbox, the pane opens on the Inbox
   instead, whose breadcrumb carries its glyph and its "Inbox options" menu. */
import React, { useEffect, useState } from 'react';
import { WorkspaceModeSwitch } from '../../src/renderer/cowork/components/WorkspaceModeSwitch';
import { createFactorySearchStore } from '../../src/renderer/cowork/factory/search/useFactorySearchQuery';
import { FactoryWorkspace } from '../../src/renderer/cowork/factory/workspace/FactoryWorkspace';
import { useWorkspacePanes } from '../../src/renderer/cowork/factory/workspace/useWorkspacePanes';
import type { ViewDescription } from '../../src/renderer/cowork/factory/workspace/types';
import type { WorkspaceRoute } from '../../src/renderer/cowork/factory/workspace/workspaceModel';

const ITEM = { id: '12', title: 'Fix the flaky login test' };

const describeRoute = (route: WorkspaceRoute): ViewDescription | undefined => route.kind === 'agent'
  ? { title: 'Review', tone: 'accent', workItem: ITEM }
  : undefined;

export function Bar({ width, query, split, modeSwitch, inbox }: {
  width: number; query: string; split: boolean; modeSwitch: boolean; inbox: boolean;
}) {
  const panes = useWorkspacePanes('fixture');
  const [searchStore] = useState(() => {
    const store = createFactorySearchStore();
    store.set(query);
    return store;
  });
  useEffect(() => {
    panes.open(inbox ? { kind: 'inbox' } : { kind: 'agent', id: 'a', title: 'Review' });
    /* The right pane gets a step before the agent too, so its Back is on, as the boards draw it. */
    if (split) {
      panes.open({ kind: 'page', id: 'p', title: 'Plan' }, { otherPane: true });
      panes.open({ kind: 'agent', id: 'b', title: 'Review' });
    }
    document.body.setAttribute('data-ready', '1');
    // Opens once, on the first draw.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div data-testid="pane" style={{ width, height: 240, display: 'flex', flexDirection: 'column' }}>
      <FactoryWorkspace panes={panes} describeRoute={describeRoute} searchStore={searchStore} onOpenSearch={() => {}}
        renderRoute={() => null} onStartWork={() => {}}
        modeSwitch={modeSwitch ? <WorkspaceModeSwitch iconOnly withCompare withFactory value="factory" onChange={() => {}} /> : null} />
    </div>
  );
}
