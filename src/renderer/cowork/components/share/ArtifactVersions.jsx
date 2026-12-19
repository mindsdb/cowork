// An artifact's published versions, newest first, in the Share dialog's
// settings (Desktop): Make live rolls the link back to one.

import { useState } from 'react';
import { Button, Spinner } from '../ui';
import i18n, { useTranslation } from '../../../lib/i18n';

function formatWhen(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

// Newest first, so the highest version number is at index 0.
function versionLabel(v, i, total) {
  return v.title || i18n.t('publish.version', { ns: 'artifacts', number: total - i });
}

/** `pub` is the artifact's usePublish controller. */
export function ArtifactVersions({ pub }) {
  const { t } = useTranslation('artifacts');
  const [activatingMd5, setActivatingMd5] = useState('');
  const activate = async (md5) => {
    if (pub.busy) return;
    setActivatingMd5(md5);
    try { await pub.activate(md5); } finally { setActivatingMd5(''); }
  };
  const versions = pub.versions;
  return (
    <div className="flex flex-col gap-[6px]" data-testid="share-versions">
      {versions.map((v, i) => {
        const live = v.isCurrent;
        const acting = activatingMd5 === v.md5;
        return (
          <div
            key={v.md5 || i}
            className="flex items-center gap-[10px] py-2 px-[10px] rounded-card-row border border-solid"
            style={{ background: live ? 'var(--accent-bg)' : 'var(--surface-2)', borderColor: live ? 'var(--accent)' : 'var(--line)' }}
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate font-body font-semibold text-sm text-ink">{versionLabel(v, i, versions.length)}</span>
              <span className="block font-body text-xs text-ink-3 mt-px">{formatWhen(v.publishedAt) || '—'}</span>
            </span>
            {live ? (
              <span className="shrink-0 inline-flex items-center gap-[5px] font-body font-semibold text-[11.5px] text-accent">
                <span className="w-[6px] h-[6px] rounded-full bg-accent" /> {t('publish.live')}
              </span>
            ) : (
              <Button onClick={() => activate(v.md5)} disabled={pub.busy} className="shrink-0">
                {acting && <Spinner style={{ color: 'currentColor' }} />}
                {acting ? t('publish.rollingBack') : t('publish.makeLive')}
              </Button>
            )}
          </div>
        );
      })}
      <p className="m-0 mt-1 font-body text-xs leading-[1.4] text-ink-3">{t('publish.versionsNote')}</p>
    </div>
  );
}

export default ArtifactVersions;
