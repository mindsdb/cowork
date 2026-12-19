import { useId } from 'react';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { LibraryDiff } from './LibraryDiff';
import { LoadError } from './LoadError';
import { useVersionLabels } from './versionLabels';
import { useVersionPair } from './useVersionList';

interface VersionDiffProps {
  pageId: string;
  /* The older version, drawn on the left. */
  before: number;
  after: number;
  agent: string | null;
  writerSessionId: string | null;
  /* The version an open edit's draft started from, whose side reads
     "Version 5 · you". Absent while the page shows in Read. */
  editBase?: number;
  /* Draws a Close the diff button that leaves the diff. Edit leaves it out:
     there the line that opened the diff closes it again. */
  onClose?: () => void;
}

/* Two stored versions of the page side by side, in the reader's place. */
export function VersionDiff({ pageId, before, after, agent, writerSessionId, editBase, onClose }: VersionDiffProps) {
  const { t } = useTranslation('factoryLibrary');
  const titleId = useId();
  const labels = useVersionLabels({ agent, writerSessionId, editBase });
  const { pair, failed, retry } = useVersionPair(pageId, before, after);
  return <section aria-labelledby={titleId} className="flex min-h-0 flex-1 flex-col gap-2">
    <h2 id={titleId} className="sr-only">{t('diff.title', { before, after })}</h2>
    {/* This button and the page's Read and Edit switch both leave the diff. */}
    {onClose && <Button size="sm" variant="subtle" className="self-end" onClick={onClose}>{t('diff.close')}</Button>}
    {failed ? <LoadError retry={retry} message={t('diff.loadError')} />
      : pair ? <LibraryDiff before={{ label: labels.side(pair[0]), text: pair[0].body_markdown }}
        after={{ label: labels.side(pair[1]), text: pair[1].body_markdown }} />
      : <p role="status" className="m-0 font-body text-sm text-ink-3">{t('diff.loading')}</p>}
  </section>;
}
