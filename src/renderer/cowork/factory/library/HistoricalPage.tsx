import { useEffect, useId, useReducer, useState } from 'react';
import { useTranslation } from '../../../lib/i18n';
import Modal, { ModalBody, ModalHeader } from '../../components/ui/Modal';
import { MarkdownContent } from '../../components/markdown/MarkdownContent';
import { LoadError } from './LoadError';
import { readVersion } from './pages';

interface HistoricalPageProps {
  pageId: string;
  version: number;
  title: string;
  sharedFindings?: boolean;
  onClose: () => void;
}

/* The caller keys the dialog by page and version. Closing it or opening a
   different revision abandons its read and restores focus to the reader. */
export function HistoricalPage({ pageId, version, title, sharedFindings, onClose }: HistoricalPageProps) {
  const { t } = useTranslation('factoryLibrary');
  const label = useId();
  const [body, setBody] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const controller = new AbortController();
    readVersion(pageId, version, controller.signal).then(detail => {
      if (!controller.signal.aborted) setBody(detail.body_markdown);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [pageId, version, attempt]);
  return <Modal open size="lg" height="min(80vh, 720px)" labelledBy={label} onClose={onClose}>
    <ModalHeader id={label} title={title} subtitle={t('history.version', { version })} onClose={onClose} />
    <ModalBody padding={0} style={{ display: 'flex', flexDirection: 'column' }}>
      {failed ? <LoadError message={t('pageLoadError')} retry={() => { setFailed(false); retry(); }} />
        : body === null ? <p role="status">{t('loading')}</p>
          : <div className="library-reader">
            <div className="library-reader-column select-text">
              <MarkdownContent text={body} reader sharedFindings={sharedFindings} />
            </div>
          </div>}
    </ModalBody>
  </Modal>;
}
