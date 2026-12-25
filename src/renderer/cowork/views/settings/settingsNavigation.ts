import { PLATFORM_UI } from '../../../lib/deployment';

const NAV_ITEMS = [
  { id: 'agent', label: 'Agent', icon: 'robot', group: 'General' },
  /* The Factory group follows General. Its panes keep the screens' order:
     Work, Kinds of work, Projects, Notifications, Library, Terminal, Records,
     Health and Standards and learning, so each new pane goes in its place. */
  { id: 'factoryWork', label: 'Work', icon: 'slider', group: 'Factory' },
  { id: 'factoryKinds', label: 'Kinds of work', icon: 'cube', group: 'Factory' },
  { id: 'factoryProjects', label: 'Projects', icon: 'folder', group: 'Factory' },
  { id: 'factoryNotifications', label: 'Notifications', icon: 'bell', group: 'Factory' },
  { id: 'factoryTerminal', label: 'Terminal', icon: 'terminal', group: 'Factory' },
  { id: 'factoryRecords', label: 'Records', icon: 'clock', group: 'Factory' },
  { id: 'factoryHealth', label: 'Health', icon: 'taskCheck', group: 'Factory' },
  { id: 'factoryStandards', label: 'Standards and learning', icon: 'graduationCap', group: 'Factory' },
  { id: 'codingAgent', label: 'Coding agent', icon: 'code', group: 'Code' },
  { id: 'computers', label: 'Computers', icon: 'computer', group: 'Code' },
  { id: 'appearance', label: 'Appearance', icon: 'palette', group: 'App' },
  { id: 'branding', label: 'Branding', icon: 'building', group: 'App' },
  { id: 'desktop', label: 'Desktop', icon: 'computer', group: 'App' },
  { id: 'channels', label: 'Channels', icon: 'chats', group: 'App' },
  { id: 'updates', label: 'Updates', icon: 'refresh', group: 'System' },
  { id: 'backend', label: 'Backend', icon: 'database', group: 'System' },
  { id: 'usage', label: 'Usage', icon: 'chartColumn', group: 'System' },
  { id: 'account', label: 'Account', icon: 'people', group: 'System' },
];

// Hosted does not expose controls for local processes, app updates, account
// bootstrap, or desktop coding runtimes. Those surfaces would be misleading
// or unsafe without their tenant-aware service counterparts.
// Usage is none of those: it reads the same sidecar route both hosts already
// call and its every control opens the console in a browser, so a hosted user
// gets a working surface rather than a misleading one.
const WEB_NAV_IDS = new Set(['agent', 'appearance', 'branding', 'channels', 'usage']);

/* The Factory group's sections. Only a Factory sidecar serves the routes they
   read, so they show on desktop alone, and only while that sidecar answers. */
export const FACTORY_SECTION_IDS = new Set(
  NAV_ITEMS.filter((item) => item.group === 'Factory').map((item) => item.id),
);

/* The sections that stay usable on desktop while the local server is down:
   Backend can recover it, and desktop main itself keeps Coding agent's
   switch and the Terminal settings. */
export const SIDECAR_FREE_SECTION_IDS = new Set(['backend', 'codingAgent', 'factoryTerminal']);

/**
 * `mobileShell` adds Account inside the mobile app, which is a web build: the
 * app stores require that deleting an account can start inside the app. The
 * website does not offer it. A build without the MindsHub platform has no
 * MindsHub account to show or delete.
 *
 * `branding` is the org's look: offered only to an org admin (the
 * org-branding read said `canEdit`), on web or on desktop signed in to the
 * org. Members never see it; their own look is under Appearance.
 *
 * `factory` is whether the sidecar's Factory route answered
 * (useFactoryAvailable). It adds the Factory group on desktop; web never
 * shows it.
 *
 * `terminal` is whether this desktop has the user's terminal tabs
 * (`host.userTerminal` is set). Without it the Factory group leaves out
 * Terminal, whose settings it could never read.
 */
export function navItemsForHost(isWeb: boolean, codeModeAvailable: boolean, codeModeEnabled = false, { branding = false, mobileShell = false, factory = false, terminal = true } = {}) {
  if (isWeb) {
    return NAV_ITEMS.filter((item) => (WEB_NAV_IDS.has(item.id) || (item.id === 'account' && mobileShell && PLATFORM_UI))
      && (PLATFORM_UI || item.id !== 'usage')
      && (branding || item.id !== 'branding'));
  }
  // Desktop signed in to an org: Branding too, for its admins.
  const desktop = NAV_ITEMS.filter((item) => (branding || item.id !== 'branding')
    && (factory || !FACTORY_SECTION_IDS.has(item.id))
    && (terminal || item.id !== 'factoryTerminal'));
  if (!codeModeAvailable) {
    return desktop.filter((item) => item.id !== 'codingAgent' && item.id !== 'computers');
  }
  if (!codeModeEnabled) return desktop.filter((item) => item.id !== 'computers');
  return desktop;
}
