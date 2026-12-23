import { useEffect, useState } from 'react';
import Ico from '../components/Icons';
import { Alert, Button, EmptyState } from '../components/ui';
import { PageHeader as CollectionPageHeader } from '../components/collection';
import { copyText } from '../lib/clipboard';
import { host } from '../../platform/host';
import {
  fetchPublishable,
  publishArtifact,
} from '../api';
import { trackArtifactPublished } from '../lib/analytics';
import {
  UNKNOWN_SHARE_SNAPSHOT, publishedPageId, reportAccessChangeFailed, reportAccessChanged, reportLinkCopied, shareSnapshot,
} from '../lib/artifactShareAnalytics';
import { publishFailure } from '../components/artifact/publish/publishErrors';
import { isWidgetArtifact } from '../lib/artifactKinds';
import { useTranslation } from '../../lib/i18n';

export default function UtilitiesView({ onRefreshArtifacts }) {
  const { t } = useTranslation('library');
  const [data, setData] = useState(null);
  const [status, setStatus] = useState('');

  useEffect(() => {
    fetchPublishable().then(setData).catch((err) => setStatus(err.message));
  }, []);

  return (
    <div className="scroll-clean titlebar-fade titlebar-fade--page flex-1 overflow-y-auto">
      <CollectionPageHeader title={t('publish.title')} subtitle={t('publish.subtitle')} />
      {status && <Alert variant="danger" role="status" aria-live="polite" className="mx-7 mt-4 max-sm:mx-3.5" style={{ fontSize: 12.5 }}>{status}</Alert>}
      {data
        ? <PublishView data={data} setData={setData} setStatus={setStatus} onRefreshArtifacts={onRefreshArtifacts} />
        : <EmptyState size="sm" title={t('recipients.loading')} />}
    </div>
  );
}

function PublishView({ data, setData, setStatus, onRefreshArtifacts }) {
  const { t } = useTranslation('library');
  const publish = async (artifact) => {
    // This list may not say who a published artifact reaches.
    const knowsAccess = artifact.accessMode != null || artifact.accessProtected != null;
    const before = artifact.publishedUrl && !knowsAccess ? UNKNOWN_SHARE_SNAPSHOT : shareSnapshot(artifact);
    // A throw after the save answered (the list refresh) is not a failed save
    // request, so it must not be classified like one.
    let answered = false;
    try {
      setStatus(t('publish.sharing'));
      const result = await publishArtifact(artifact.path);
      answered = true;
      if (result.url) trackArtifactPublished(result.report_id || artifact.id || '', 'public');
      if (result.url) {
        reportAccessChanged(artifact, {
          entry: 'utilities',
          before,
          after: shareSnapshot({ ...result, publishedUrl: result.url }),
          reportId: publishedPageId(result),
        });
      }
      setStatus(result.url ? t('publish.sharedUrl', { url: result.url }) : t('publish.shared'));
      const latest = await fetchPublishable();
      setData(latest);
      onRefreshArtifacts?.();
    } catch (err) {
      reportAccessChangeFailed(artifact, { entry: 'utilities', ...(answered ? { reason: 'error', status: null } : publishFailure(err)) });
      setStatus(err.message || t('publish.failed'));
    }
  };

  const copyUrl = async (artifact) => {
    const ok = await copyText(artifact.publishedUrl);
    if (ok) reportLinkCopied(artifact, { entry: 'utilities' });
    setStatus(ok ? t('publish.copied') : t('publish.copyFailed'));
  };

  // A widget (ENG-4684) is input collected in the chat, not a deliverable:
  // nothing offers to share it, whatever list the server sends.
  const artifacts = (data.artifacts || []).filter((a) => !isWidgetArtifact(a));

  return (
    <div className="p-[28px] flex flex-col gap-2.5">
      {!data.publishReady && (
        <Alert variant="warning">
          {t('publish.notReady')}
        </Alert>
      )}
      {artifacts.length ? artifacts.map((artifact) => (
        <div key={artifact.path} className="flex items-center gap-3 p-3 border border-solid border-[var(--border-01)] rounded-[9px]">
          <span className="text-accent-2 inline-flex">{Ico.upload(14)}</span>
          <div className="flex-1 min-w-0">
            <div className="text-base font-[650] text-strong">{artifact.title}</div>
            <div className="text-sm text-[var(--ink-3)] whitespace-nowrap overflow-hidden text-ellipsis">{artifact.path}</div>
            {artifact.publishedUrl && <div className="text-sm text-[var(--sage-700)] mt-1 select-text">{artifact.publishedUrl}</div>}
          </div>
          {artifact.publishedUrl && <Button variant="subtle" onClick={() => copyUrl(artifact)}>{t('publish.copyUrl')}</Button>}
          {artifact.publishedUrl && <Button variant="subtle" onClick={() => host.openExternal(artifact.publishedUrl)}>{t('publish.open')}</Button>}
          <Button variant="subtle" disabled={!data.publishReady} onClick={() => publish(artifact)}>{t('share.share')}</Button>
        </div>
      )) : <EmptyState size="sm" title={t('publish.empty')} />}
      {(data.history || []).length > 0 && (
        <div className="mt-5">
          <div className="text-13 font-[650] text-strong mb-2">{t('publish.history')}</div>
          {(data.history || []).slice(0, 10).map((item) => (
            <div key={`${item.artifact}-${item.publishedAt}`} className="py-2 border-t border-x-0 border-b-0 border-solid border-[var(--line)] text-sm">
              <strong>{item.artifactName}</strong>
              {item.url && <span className="ml-2 text-[var(--sage-700)] select-text">{item.url}</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
