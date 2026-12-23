import { useLayoutEffect, useRef } from 'react';
import Ico from '../Icons';
import { Button } from '../ui';
import { host } from '../../../platform/host';
import { useTranslation } from '../../../lib/i18n';

const FONT_BODY = "'Inter', system-ui, sans-serif";
const COVER = { position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', padding: 'var(--space-7)' };
const MESSAGE = { color: 'var(--ink-2)', fontSize: 'var(--text-13)', textAlign: 'center', maxWidth: 460, fontFamily: FONT_BODY };
const ACTIONS = { display: 'flex', gap: 'var(--space-2)', justifyContent: 'center', flexWrap: 'wrap', marginTop: 'var(--space-3-5)' };

// Only a transient failure (rate limit, a view host not answering) may load on
// a reload; the others need the user or the app to change first.
const RELOADABLE = new Set(['retry']);

/** Why a published app has no preview, with a way to its published page. */
export function PublishedPreviewNotice({ message, reason, url, onReload }) {
  const { t } = useTranslation('artifacts');
  return (
    <div style={COVER}>
      <div role="status">
        <div style={MESSAGE}>{message}</div>
        <div style={ACTIONS}>
          {RELOADABLE.has(reason) && onReload && (
            <Button onClick={onReload}>{Ico.reload(14)} {t('header.reloadPreview')}</Button>
          )}
          {url && (
            <Button onClick={() => host.openExternal(url)}>{Ico.externalLink(14)} {t('viewer.openPublishedPage')}</Button>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Over the app's frame once its token is about to expire: from then on its
 * requests fail (after the frame script waits for a refresh nobody answers)
 * and its links open blank. The body makes the frame inert, so keys stop
 * reaching it too. Focus moves to Reload only when it was in the frame (or
 * nowhere): someone typing in the quick edit bar or a comment composer keeps
 * the caret, so Space or Enter cannot press Reload by accident.
 */
export function PublishedSessionEnded({ onReload, frameRef }) {
  const { t } = useTranslation('artifacts');
  const reloadRef = useRef(null);
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (!active || active === document.body || active === frameRef?.current) reloadRef.current?.focus();
  }, [frameRef]);
  return (
    <div data-testid="published-session-ended" style={{ ...COVER, zIndex: 2, background: 'var(--surface)' }}>
      <div role="status">
        <div style={MESSAGE}>{t('viewer.publishedSessionEnded')}</div>
        <div style={ACTIONS}>
          <Button ref={reloadRef} onClick={onReload}>{Ico.reload(14)} {t('header.reloadPreview')}</Button>
        </div>
      </div>
    </div>
  );
}
