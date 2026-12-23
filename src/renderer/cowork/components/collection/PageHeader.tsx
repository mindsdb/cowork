import { Fragment } from 'react';
import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { Crumb, CrumbSep, CrumbCurrent } from '../ui/Crumb';
import { useTranslation } from '../../../lib/i18n';

// The one page-header for every main view. Two shapes so depth and placement
// read the same everywhere:
//
//   • title    top-level collection pages (Projects, Live Artifacts, Connect
//              Apps and Data, Scheduled, Tasks, Skills) — a display-font title,
//              an optional subtitle, and a right-aligned `actions` slot.
//   • trail    drill-down surfaces (a schedule, a project, a skill) — pass
//              `crumbs` and/or `current`, or `onBack` for a "← label" link.
//              Add `title` (and optionally `subtitle`) for a drill-down page
//              that names itself: the trail sits above the title, the trail
//              holds only the ancestors (the title is the current page), and
//              `actions` move beside the title.
//
// Both shapes own the titlebar-safe inset: paddingTop honours
// --titlebar-safe-top (set on <main> by the shell) so the header drops below
// the macOS traffic lights + the floating open-sidebar button when the sidebar
// isn't docked over that corner, falling back to the normal padding via max().
// Reserving the space on top (rather than the left) keeps the title/crumb left-
// aligned with the body beneath it instead of pushing it into a lopsided gutter.
//
// The subtitle has no width cap of its own: it wraps at the edge of the text
// column (left of `actions`, or the full page without them), the same width
// as the body below it. A character cap left it stopping short of a line that
// isn't on screen (ENG-3998).
//
// Styling note: Tailwind utilities + `cn`, token colours from tailwind.config.
// Neither shape draws a divider — the header floats above the body. cva isn't
// used here — the two shapes are structural, not style-variants-on-one-element.

export interface PageHeaderCrumb {
  key?: string;
  label: string;
  onClick?: () => void;
  title?: string;
  maxWidth?: number;
}

export interface PageHeaderProps {
  // title shape
  title?: ReactNode;
  subtitle?: ReactNode;
  // trail shape
  crumbs?: PageHeaderCrumb[];
  current?: string;
  onBack?: () => void;
  backLabel?: string;
  // both
  actions?: ReactNode;
}

export function PageHeader({
  title, subtitle,
  crumbs, current, onBack, backLabel: backLabelProp,
  actions,
}: PageHeaderProps) {
  const { t } = useTranslation('library');
  const backLabel = backLabelProp ?? t('collection.back');
  const hasCrumbs = !!crumbs && crumbs.length > 0;
  const isTrail = hasCrumbs || !!onBack || current != null;

  if (isTrail) {
    const leadingSep = !!onBack || hasCrumbs;
    const trail = (
      <div className="flex items-center gap-2 min-w-0 flex-1 overflow-hidden">
        {onBack && (
          <Crumb label={`← ${backLabel}`} onClick={onBack} title={backLabel} />
        )}
        {(crumbs || []).map((c, i) => (
          <Fragment key={c.key ?? i}>
            {(i > 0 || onBack) && <CrumbSep />}
            <Crumb label={c.label} onClick={c.onClick} title={c.title} maxWidth={c.maxWidth} />
          </Fragment>
        ))}
        {current != null && (
          <>
            {leadingSep && <CrumbSep />}
            <CrumbCurrent label={current} maxWidth={360} />
          </>
        )}
      </div>
    );

    if (title != null) {
      return (
        <header className="flex flex-col gap-1.5 shrink-0 min-w-0 pb-5 pt-[max(var(--space-4),var(--titlebar-safe-top,0px))]">
          {/* The crumb's own inline padding lines its text up with the title. */}
          <nav aria-label={t('collection.breadcrumb')} className="flex min-w-0 pl-[26px] pr-8 max-sm:pl-2.5 max-sm:pr-4">{trail}</nav>
          <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 min-w-0 px-8 max-sm:px-4">
            <div className="min-w-0 flex-[1_1_18rem] flex flex-col gap-1">
              <h1 className="s-h1 m-0 text-ink [overflow-wrap:anywhere]">{title}</h1>
              {subtitle && (
                <div className="m-0 text-base leading-normal text-ink-3">{subtitle}</div>
              )}
            </div>
            {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
          </div>
        </header>
      );
    }

    return (
      <header
        className={cn(
          'flex items-center justify-between gap-3 shrink-0 min-w-0',
          'pb-4 pr-8 pl-8 max-sm:px-4 pt-[max(var(--space-4),var(--titlebar-safe-top,0px))]',
        )}
      >
        {trail}
        {actions && (
          <div className="flex items-center gap-2 shrink-0">{actions}</div>
        )}
      </header>
    );
  }

  return (
    <div className="flex flex-col gap-5 pr-8 pb-6 pl-8 pt-[max(var(--space-8),var(--titlebar-safe-top,0px))] max-sm:px-4 max-sm:pb-2 max-sm:pt-4">
      {/* Wraps the actions below the title once the title column would drop
          under 18rem, so narrow windows stack instead of crushing the title. */}
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 min-w-0">
        <div className="min-w-0 flex-[1_1_18rem] flex flex-col gap-1">
          <h1 className="s-h1 m-0 text-ink">{title}</h1>
          {subtitle && (
            <p className="m-0 text-base leading-normal text-ink-3">{subtitle}</p>
          )}
        </div>
        {actions && <div className="shrink-0 max-w-full">{actions}</div>}
      </div>
    </div>
  );
}
