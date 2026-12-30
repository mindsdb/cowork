import { useState } from 'react';

import Ico from './Icons';
import ProviderIcon from './ProviderIcon';
import Button from './ui/Button';
import { Tooltip } from './ui/Tooltip';
import { useTranslation } from '../../lib/i18n';

// A logo at least this many times wider than it is tall is read as a lockup:
// the name is part of the image, so it stands alone.
const WIDE_LOGO_RATIO = 2;

export function isWideLogo(width, height) {
  return width > 0 && height > 0 && width / height >= WIDE_LOGO_RATIO;
}

// The product's name and logo, in their own row at the top of the sidebar so
// a deployment's own name has the sidebar's width rather than what the
// titlebar leaves. A name too long for the row fades out at its end. A wide
// logo is shown alone, with the name as its text alternative. The org's logo
// (`logoWide`) is a wordmark, so it gets a wider box; when the org chose logo
// only (`titleHidden`) no name shows at all, not even the product's. The stock
// product shows its own mark. App-wide controls sit at the row's end: the
// workspace's bell and search.
export function SidebarBrand({
  wordmark, logo, stockMark = false, logoWide = false, titleHidden = false, bell = null,
  onOpenSearch = null, searchShortcut = '',
}) {
  const { t } = useTranslation('shell');
  const [wideLogo, setWideLogo] = useState(null);
  const wide = Boolean(logo) && wideLogo === logo;
  const showName = !wide && !titleHidden;
  return (
    <div className="app-brand">
      {logo && (
        <img
          src={logo}
          alt={wide && !titleHidden ? wordmark : ''}
          aria-hidden={wide && !titleHidden ? undefined : 'true'}
          className={`anton-sidebar__logo${logoWide ? ' anton-sidebar__logo--wide' : ''}${wide ? ' is-wide' : ''}`}
          onLoad={(event) => {
            const { naturalWidth, naturalHeight } = event.currentTarget;
            setWideLogo(isWideLogo(naturalWidth, naturalHeight) ? logo : null);
          }}
        />
      )}
      {/* The bear's ink sits low in its box; the nudge centres it on the
          wordmark's capitals. */}
      {!logo && stockMark && !titleHidden && <ProviderIcon maker="mindshub" size={26} nudgeY={-1.5} className="app-brand__mark" />}
      {showName && <span className="anton-sidebar__wordmark">{wordmark}</span>}
      <div className="app-brand__actions">
        {bell}
        {onOpenSearch && (
          <Tooltip content={searchShortcut ? `${t('search.ariaLabel')}  (${searchShortcut})` : t('search.ariaLabel')}>
            <Button variant="subtle" size="sm" icon onClick={onOpenSearch} aria-label={t('search.ariaLabel')}>
              {Ico.search(16)}
            </Button>
          </Tooltip>
        )}
      </div>
    </div>
  );
}
