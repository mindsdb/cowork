import MobileShell from './MobileShell';
import Ico from './Icons';
import { Button, Tooltip } from './ui';
import { host } from '../../platform/host';
import { useTranslation } from '../../lib/i18n';

// The desktop/tablet shell chrome, extracted from App.jsx: the floating
// "reopen sidebar" hamburger and the <main> content column (which owns the
// --titlebar-safe-top inset and opts out of the window drag region). Below
// the phone breakpoint it wraps the same content in MobileShell instead.
//
// The sidebar element and the route→view switch stay in App because they
// close over app state: App renders <Sidebar/> as a sibling before this,
// passes the route views as children, and hands the mobile drawer's
// handlers in as mobileShellProps. On desktop this returns a fragment so
// the hamburger and <main> land as direct children of App's flex frame,
// beside the sidebar.
export default function AppShell({
  isMobile,
  mainBg,
  titlebarSafeTop,
  showFloatingHamburger,
  onOpenSidebar,
  mobileShellProps,
  children,
}) {
  const { t } = useTranslation('shell');
  // Electron: left 97 clears the macOS traffic lights (they end ~x:80).
  // Web has none, so 18 sits flush with the edge.
  const hamburgerLeft = host.isWeb ? 18 : 97;
  const mainEl = (
    <main style={{
      flex: 1, minWidth: 0, minHeight: 0,
      display: 'flex', flexDirection: 'column',
      background: mainBg,
      // Top inset any view header reads (via var(--titlebar-safe-top)) to
      // clear the traffic lights + floating hamburger when the sidebar isn't
      // docked over that corner. 0 when it is.
      '--titlebar-safe-top': `${titlebarSafeTop}px`,
      // How far into the window a header that keeps its row in that corner
      // (an expanded doc) starts it instead: past the hamburger, one
      // button-step on. Window x, not main's; 0 when the sidebar is docked.
      '--titlebar-safe-left': `${titlebarSafeTop ? hamburgerLeft + 44 : 0}px`,
      // Opt the content column out of the window drag region so clicks reach
      // outside-click handlers — Electron swallows events over drag regions
      // (desktop only; the web build has no drag regions).
      WebkitAppRegion: 'no-drag',
    }}>
      {children}
    </main>
  );

  if (isMobile) {
    return <MobileShell {...mobileShellProps}>{mainEl}</MobileShell>;
  }

  return (
    <>
      {/* Floating hamburger — reopens a collapsed desktop sidebar (Cowork
          task or any Code surface). Absolute over the window frame; DOM
          order doesn't matter since it's positioned. */}
      <Tooltip content={t('appShell.openSidebar')}>
        <Button variant="subtle" size="sm" icon
          onClick={onOpenSidebar}
          aria-label={t('appShell.openSidebar')}
          style={{
            position: 'absolute',
            // Center the 28px button on the title bar at y=31.
            top: 17, left: hamburgerLeft,
            zIndex: 10,
            WebkitAppRegion: 'no-drag',
            opacity: showFloatingHamburger ? 1 : 0,
            transform: showFloatingHamburger ? 'translateX(0)' : 'translateX(-8px)',
            pointerEvents: showFloatingHamburger ? 'auto' : 'none',
            transition:
              'opacity var(--dur-layout) var(--ease-out) calc(3 * var(--dur-stagger)), ' +
              'transform var(--dur-layout) var(--ease-out) calc(2 * var(--dur-stagger))',
          }}
        >
          {Ico.sidebarExpandRight(16)}
        </Button>
      </Tooltip>
      {mainEl}
    </>
  );
}
