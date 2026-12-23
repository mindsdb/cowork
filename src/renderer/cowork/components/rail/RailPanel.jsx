import Ico from '../Icons';
import { Tooltip } from '../ui';
import { cn } from '../../lib/cn';
import { SidePanel } from '../SidePanel';
import { useTranslation } from '../../../lib/i18n';

// The side panel in chat and project detail: the shared SidePanel frame
// (sized by the view's grid track when docked), holding the rail's sections,
// which scroll as one. Spaced like the sidebar opposite it, a touch roomier: 32px between
// sections, 32px rows, 13px text (`.rail-panel` in globals.css).
export function RailPanel({ children, ...rest }) {
  return (
    <SidePanel floatWidth={320} {...rest}>
      <div className="rail-panel flex-1 min-h-0 flex flex-col gap-8 p-5 overflow-x-hidden overflow-y-auto">
        {children}
      </div>
    </SidePanel>
  );
}

// The titlebar toggle that opens and closes that rail, in the same spot
// whether it is open or not. `className` carries the view's hook for the
// phone-width rule that hides it.
export function RailToggle({ open, onToggle, className }) {
  const { t } = useTranslation('shell');
  const label = open ? t('rail.toggle.collapse') : t('rail.toggle.expand');
  return (
    <Tooltip content={label}>
      <button
        type="button"
        onClick={onToggle}
        aria-label={label}
        aria-pressed={open}
        className={cn(
          'w-8 h-8 rounded-lg inline-grid place-items-center shrink-0 cursor-pointer border-0',
          // Same glyph, size and resting ink as the sidebar toggle opposite it.
          'bg-transparent text-ink-3 hover:text-ink hover:bg-surface-2 [-webkit-app-region:no-drag]',
          className,
        )}
      >
        {Ico.panel(16)}
      </button>
    </Tooltip>
  );
}
