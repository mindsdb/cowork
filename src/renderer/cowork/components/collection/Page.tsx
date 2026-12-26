import type { ComponentPropsWithoutRef } from 'react';
import { cn } from '../../lib/cn';
import { InPageContext } from '../appHeader';

// The scroller every collection and detail page sits in: a centred column with
// the side gutter, the fade under the titlebar and the space at the end
// (`.page` in globals.css). Its children fill the column, so none of them set
// a gutter of their own. A breadcrumb rendered inside it (AppHeader, PageHeader)
// starts on the same left edge up in the titlebar. What goes inside is up to
// the page.
export function Page({ as: Tag = 'div', className, ...rest }: ComponentPropsWithoutRef<'div'> & {
  as?: 'div' | 'main' | 'section';
}) {
  return (
    <InPageContext.Provider value>
      <Tag className={cn('page scroll-clean titlebar-fade titlebar-fade--page', className)} {...rest} />
    </InPageContext.Provider>
  );
}
