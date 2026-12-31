import Ico from './Icons';
import { Button, Tooltip } from './ui';
import { useBreakpoint } from '../hooks/useBreakpoint';
import { useTranslation } from '../../lib/i18n';

/* The browser icon at the top right, beside the panel toggle in a task and
   in the header elsewhere; on a phone, in the top bar instead.
   `onShowBrowser` opens the browser pane. (A voice call starts from its own
   round button in the composer's Send slot.) */
type TopShortcutsProps = {
  onShowBrowser?: (() => void) | null;
  className?: string;
  style?: React.CSSProperties;
};

export default function TopShortcuts({ onShowBrowser = null, className = '', style }: TopShortcutsProps) {
  // On a phone it lives in the top bar (MobileShell), beside the theme toggle.
  const { isMobile } = useBreakpoint();
  const { t } = useTranslation('shell');
  if (isMobile || !onShowBrowser) return null;
  return (
    <div className={`top-shortcuts flex items-center gap-0.5 ${className}`} style={style}>
      {onShowBrowser && (
        <Tooltip content={t('shortcuts.showBrowser')}>
          <Button variant="subtle" size="sm" icon
            onClick={onShowBrowser}
            aria-label={t('shortcuts.showBrowser')}
            className="[-webkit-app-region:no-drag]"
          >
            {Ico.globe(16)}
          </Button>
        </Tooltip>
      )}
    </div>
  );
}
