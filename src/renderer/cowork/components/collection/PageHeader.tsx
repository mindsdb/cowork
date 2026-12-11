import { Fragment } from 'react';
import type { ReactNode } from 'react';
import { Crumb, CrumbSep, CrumbCurrent } from '../ui/Crumb';
import { ViewHeader } from '../ViewHeader';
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
//              holds only the ancestors (the title is the current page).
//
// Both shapes put their first line (the title, or the trail) and `actions`
// in the shared ViewHeader row, so a page's buttons sit where every other
// view's do and its top padding clears the macOS window buttons the same way.
// A trail page's own title goes under that row.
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
        <>
          {/* The crumb's own inline padding (6px) is pulled back so its text
              lines up with the title under it. */}
          <ViewHeader wide actions={actions}>
            <nav aria-label={t('collection.breadcrumb')} className="flex min-w-0 flex-1 -ml-1.5">{trail}</nav>
          </ViewHeader>
          <div className="flex flex-col gap-1 min-w-0 px-8 pb-5">
            <h1 className="s-h1 m-0 text-ink [overflow-wrap:anywhere]">{title}</h1>
            {subtitle && (
              <div className="m-0 text-[13.5px] leading-[1.5] text-ink-3">{subtitle}</div>
            )}
          </div>
        </>
      );
    }

    return <ViewHeader actions={actions}>{trail}</ViewHeader>;
  }

  // The subtitle sits 4px under the title, pulled up into the row's bottom
  // padding, and the body starts 24px below the title block either way.
  return (
    <>
      <ViewHeader wide actions={actions}>
        <h1 className="s-h1 m-0 text-ink truncate">{title}</h1>
      </ViewHeader>
      <div className="px-8 pb-2.5">
        {subtitle && (
          <p className="-mt-2.5 mb-3.5 text-[13.5px] leading-[1.5] text-ink-3">{subtitle}</p>
        )}
      </div>
    </>
  );
}
