// A cloud conversation on the desktop, read-only (ENG-4938): a cloud task's
// run, or a cloud artifact's chat. The run happens in the person's cloud, so
// this screen reads its transcript and follows it live from there, and Stop
// asks the cloud to cancel it. Asking for changes happens in the cloud.
import Ico from '../components/Icons';
import { PageHeader } from '../components/collection';
import { Alert, Button, Spinner } from '../components/ui';
import { MarkdownContent } from '../components/markdown/MarkdownContent';
import { UserTurn } from '../components/chat/UserTurn';
import CloudBadge from '../components/cloud/CloudBadge';
import { useCloudRun } from '../hooks/useCloudRun';
import { useTranslation } from '../../lib/i18n';

function messageText(m) {
  if (typeof m?.content === 'string') return m.content;
  if (Array.isArray(m?.content)) return m.content.map((part) => part?.text || '').join('');
  return '';
}

export default function CloudRunView({ conversationId, title, onBack }) {
  const { t } = useTranslation('app');
  const { task, status, live, stopping, stopFailed, stop, reload } = useCloudRun(conversationId);
  const messages = Array.isArray(task?.messages) ? task.messages : [];

  return (
    <div className="scroll-clean flex flex-1 flex-col overflow-y-auto">
      <PageHeader
        title={(
          <span className="inline-flex items-center gap-2">
            {task?.title || title || t('cloud.run.untitled')}
            <CloudBadge />
          </span>
        )}
        subtitle={t('cloud.run.readOnly')}
        onBack={onBack}
        actions={live.running ? (
          <Button onClick={() => { void stop(); }} disabled={stopping}>
            {stopping ? <Spinner /> : Ico.stop(12)}
            {stopping ? t('cloud.run.stopping') : t('cloud.run.stop')}
          </Button>
        ) : null}
      />
      <div className="mx-8 mb-10 flex max-w-[760px] flex-col gap-4">
        {stopFailed && <Alert variant="danger">{t('cloud.run.stopFailed')}</Alert>}
        {status === 'loading' && <div className="flex items-center gap-2 text-ink-3"><Spinner /> {t('cloud.run.loading')}</div>}
        {status === 'failed' && (
          <Alert
            variant="warning"
            title={t('cloud.run.loadFailed')}
            actions={<Button size="sm" onClick={() => { void reload(); }}>{t('cloud.retry')}</Button>}
          />
        )}
        {messages.map((m, i) => {
          const text = messageText(m);
          if (!text) return null;
          const key = m.id || `${m.role}-${i}`;
          return m.role === 'user'
            ? <UserTurn key={key} content={text} />
            : <div key={key} className="text-ink"><MarkdownContent text={text} isAssistant complete /></div>;
        })}
        {live.running && (
          <div className="text-ink" aria-live="polite" data-testid="cloud-run-live">
            {live.text
              ? <MarkdownContent text={live.text} isAssistant complete={false} />
              : <span className="inline-flex items-center gap-2 text-ink-3"><Spinner /> {t('cloud.run.running')}</span>}
          </div>
        )}
      </div>
    </div>
  );
}
