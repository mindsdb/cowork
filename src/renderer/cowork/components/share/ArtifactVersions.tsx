// An artifact's published versions, newest first, in the Share dialog's
// settings (Desktop): Make live rolls the link back to one.

import { useState } from 'react';
import { Button, Spinner } from '../ui';
import i18n, { useTranslation } from '../../../lib/i18n';

type Version = { md5: string; title?: string; publishedAt?: string; isCurrent?: boolean };

function formatWhen(iso?: string) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

// Newest first, so the highest version number is at index 0.
function versionLabel(v: Version, i: number, total: number) {
  return v.title || i18n.t('publish.version', { ns: 'artifacts', number: total - i });
}

type ArtifactVersionsProps = {
  pub: { versions: readonly Version[]; busy: boolean; activate: (md5: string) => Promise<unknown> };
};

/** `pub` is the artifact's usePublish controller. */
export function ArtifactVersions({ pub }: ArtifactVersionsProps) {
  const { t } = useTranslation('artifacts');
  const [activatingMd5, setActivatingMd5] = useState('');
  const activate = async (md5: string) => {
    if (pub.busy) return;
    setActivatingMd5(md5);
    try { await pub.activate(md5); } finally { setActivatingMd5(''); }
  };
  const versions = pub.versions;
  return (
    <div className="flex flex-col gap-1.5" data-testid="share-versions">
      {versions.map((v, i) => {
        const live = v.isCurrent;
        const acting = activatingMd5 === v.md5;
        return (
          <div
            key={v.md5 || i}
            className="flex items-center gap-2.5 py-2 px-2.5 rounded-card-row border border-solid"
            style={{ background: live ? 'var(--accent-bg)' : 'var(--surface-2)', borderColor: live ? 'var(--accent)' : 'var(--line)' }}
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate font-body font-semibold text-sm text-ink">{versionLabel(v, i, versions.length)}</span>
              <span className="block font-body text-xs text-ink-3 mt-px">{formatWhen(v.publishedAt) || '—'}</span>
            </span>
            {live ? (
              <span className="shrink-0 inline-flex items-center gap-1 font-body font-semibold text-sm text-accent">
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
      <p className="m-0 mt-1 font-body text-xs leading-snug text-ink-3">{t('publish.versionsNote')}</p>
    </div>
  );
}

export default ArtifactVersions;
