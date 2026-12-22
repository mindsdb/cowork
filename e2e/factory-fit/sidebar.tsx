/* Factory's side bar at its narrowest, 240px, as Cowork's side bar draws it
   (.app-sidebar), with the window's project switcher above the footer's
   line and the account row. `&name=long`
   names the open project with the longest name the side bar meets, and
   `&elsewhere=1` gives another project an ask that waits, so the switcher
   shows its dot. */
import type { ComponentProps } from 'react';
import '../../src/renderer/cowork/factory/workspace/factory-workspace.css';
import { FactoryProjectSettingsProvider } from '../../src/renderer/cowork/factory/projectSettings/FactoryProjectSettings';
import { FactorySideBar } from '../../src/renderer/cowork/factory/workspace/FactorySideBar';
import { FactoryProjectSwitcher } from '../../src/renderer/cowork/factory/workspace/FactoryProjectSwitcher';

const params = new URLSearchParams(location.search);
const LONG = 'customer-onboarding-and-billing-migration-service';
const PROJECTS = [
  { id: 'p-general', name: params.get('name') === 'long' ? LONG : 'general' },
  { id: 'p-auth', name: 'auth' },
  { id: 'p-web', name: 'web' },
];
const NEEDS = new Map(params.get('elsewhere') === '1' ? [['p-auth', 2]] : []);

/* The provider only opens a dialog on a click, which the fixture never makes: its sources stay empty. */
const settingsSources = { skillScopeKey: 'fixture', workspace: 'factory' } as unknown as Omit<ComponentProps<typeof FactoryProjectSettingsProvider>, 'children'>;

export function SideBar() {
  return <FactoryProjectSettingsProvider {...settingsSources}>
    <aside data-testid="sidebar" className="app-sidebar" style={{ width: 240, height: 520, display: 'flex', flexDirection: 'column' }}>
      {/* The side bar's body insets its rows 6px; the footer's line runs past that inset to the edges. */}
      <div className="app-sidebar__body flex-1 min-h-0 flex flex-col px-1.5 pt-1">
        <FactorySideBar view="inbox" views={{ inbox: true, agents: true, library: true, projects: true, connectors: true }} counts={{ openAsks: 1, agents: 2 }}
          onOpen={() => {}} onStartWork={() => {}} onOpenCoordinator={() => {}} />
        <div className="px-2.5 pb-2" style={{ marginTop: 'auto' }}>
          <FactoryProjectSwitcher projects={PROJECTS} projectId="p-general" needs={NEEDS} onPick={() => {}} />
        </div>
        <div className="anton-sidebar__footer">
          <div className="anton-sidebar__footer-row">Account</div>
        </div>
      </div>
    </aside>
  </FactoryProjectSettingsProvider>;
}
