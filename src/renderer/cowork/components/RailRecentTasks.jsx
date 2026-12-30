import { useEffect, useRef, useState } from 'react';
import { Popover } from '@base-ui/react/popover';
import { Tooltip } from './ui';
import { useTranslation } from '../../lib/i18n';
import { popupPadding } from './ui/popupPadding';

/* The collapsed rail's conversations button with a peek at the latest ones:
   hovering it opens a list of the most recent tasks, with View all at the
   top, beside the rail, styled like the usage panel. A click on the icon
   still goes to all tasks and conversations.

   The hover timing is hand-rolled, as ModelSelect's effort flyout is:
   Popover.Trigger's own `openOnHover` drives off Floating UI's async rest
   detection, which tests can't drive deterministically. A short delay keeps
   a pointer passing along the rail from opening it; a grace period lets the
   pointer cross the gap into the list.

   The list is what the app already has, shown at once; the pointer reaching
   the button asks the app for a background refresh (`onPeek`), which usually
   lands within the open delay, and a fresh list swaps in place (ENG-5491).
   A task running anywhere shows the sidebar's working dot. */

export const RAIL_RECENTS_LIMIT = 8;
const OPEN_DELAY_MS = 150;
const CLOSE_GRACE_MS = 250;

const stamp = (task) => {
  const raw = task?.updatedAt || task?.subtitle;
  if (!raw) return 0;
  if (typeof raw === 'number') return raw;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : 0;
};

/**
 * The tasks the peek lists: pinned and recent together, newest first, each
 * once, at most `limit`.
 */
export function railRecents(pinned, recents, limit = RAIL_RECENTS_LIMIT) {
  const seen = new Set();
  return [...(pinned || []), ...(recents || [])]
    .filter((task) => task?.id && !seen.has(task.id) && seen.add(task.id))
    .sort((a, b) => stamp(b) - stamp(a))
    .slice(0, limit);
}

/**
 * @param {{
 *   icon: import('react').ReactNode,
 *   label: string,
 *   active?: boolean,
 *   tasks: Array<{ id: string, title?: string, _scheduleGroup?: { scheduleId: string } }>,
 *   selectedId?: string | null,
 *   activeIds?: Set<string> | null,
 *   agentLabel?: string,
 *   onPeek?: (() => void) | null,
 *   onViewAll: () => void,
 *   onOpenTask: (task: object) => void,
 * }} props
 */
export default function RailRecentTasks({ icon, label, active = false, tasks, selectedId = null, activeIds = null, agentLabel, onPeek = null, onViewAll, onOpenTask }) {
  const { t } = useTranslation('shell');
  const [open, setOpen] = useState(false);
  const timer = useRef(null);

  useEffect(() => () => clearTimeout(timer.current), []);

  const later = (fn, ms) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(fn, ms);
  };
  const hoverIn = () => later(() => setOpen(true), open ? 0 : OPEN_DELAY_MS);
  // The pointer reached the button: refresh the list behind it, then open.
  const peek = () => {
    onPeek?.();
    if (tasks.length) hoverIn();
  };
  const hoverOut = () => later(() => setOpen(false), CLOSE_GRACE_MS);
  const go = (fn) => {
    clearTimeout(timer.current);
    setOpen(false);
    fn();
  };

  const button = (
    <button
      type="button"
      className={`icon-btn sidebar-rail__btn [-webkit-app-region:no-drag]${active || open ? ' active' : ''}`}
      aria-label={label}
      aria-current={active ? 'page' : undefined}
      onClick={() => go(onViewAll)}
      onMouseEnter={peek}
      onMouseLeave={tasks.length ? hoverOut : undefined}
    >
      {icon}
    </button>
  );
  // Nothing to peek at: the plain rail button, with its tooltip.
  if (!tasks.length) return <Tooltip content={label} side="right">{button}</Tooltip>;

  return (
    <Popover.Root open={open} onOpenChange={(next) => { if (!next) setOpen(false); }}>
      <Popover.Trigger render={button} />
      <Popover.Portal>
        <Popover.Positioner side="right" align="start" sideOffset={10} collisionPadding={popupPadding()} style={{ zIndex: 90 }}>
          <Popover.Popup
            className="bg-surface rounded-[14px] shadow-sh-popup overflow-hidden outline-none font-body"
            style={{ width: 'min(360px, 92vw)' }}
            initialFocus={false}
            onMouseEnter={hoverIn}
            onMouseLeave={hoverOut}
          >
            <div className="flex items-center justify-between gap-2 px-4 pt-3 pb-2">
              <Popover.Title className="m-0 text-sm font-medium text-ink-3">{t('search.recentTasks')}</Popover.Title>
              <button
                type="button"
                className="bg-transparent border-0 p-0 cursor-pointer font-body text-sm text-ink-3 hover:text-accent"
                onClick={() => go(onViewAll)}
              >
                {t('sidebar.viewAll')}
              </button>
            </div>
            <ul className="m-0 px-1.5 pb-1.5 list-none">
              {tasks.map((task) => (
                <li key={task.id}>
                  <button
                    type="button"
                    className={`recent-item w-full${task.id === selectedId ? ' is-selected' : ''}`}
                    // The whole title on hover, since the row cuts it short.
                    title={task.title || t('recents.untitled')}
                    onClick={() => go(() => onOpenTask(task))}
                  >
                    <span className="recent-row__title flex-1 min-w-0 text-left">{task.title || t('recents.untitled')}</span>
                    {activeIds?.has?.(task.id) && (
                      <span
                        className="pulse-dot inline-block w-[7px] h-[7px] mx-[7.5px] shrink-0 rounded-full bg-accent shadow-[0_0_0_2px_color-mix(in_srgb,var(--accent)_18%,transparent)]"
                        title={t('sidebar.agentWorking', { agent: agentLabel || 'Anton' })}
                        aria-label={t('sidebar.active')}
                      />
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
