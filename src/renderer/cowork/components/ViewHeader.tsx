import type { ReactNode } from 'react';
import { cn } from '../lib/cn';

// The top row of every main view: what you're looking at on the left
// (breadcrumbs or a page title), the view's own buttons on the right.
// Every view shares its top padding, height and button spot, so moving
// between pages doesn't shift the header or the buttons. The top padding
// clears the macOS window buttons whenever the sidebar doesn't cover them
// (--titlebar-safe-top, set by the shell).
//
// `wide` is for pages whose body is inset 32px rather than 28px (the
// collection pages), so the header lines up with the content under it.
export function ViewHeader({
  children,
  actions,
  wide = false,
  className,
}: {
  children?: ReactNode;
  actions?: ReactNode;
  wide?: boolean;
  className?: string;
}) {
  return (
    <header className={cn('view-header', wide && 'view-header--wide', className)}>
      <div className="view-header__lead">{children}</div>
      {actions && <div className="view-header__actions">{actions}</div>}
    </header>
  );
}
