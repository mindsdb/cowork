/*
 * The New mark a row shows while its entry is New: the dot, named "New"
 * for a screen reader, and the one line on what changed. The side bar's row
 * and the Work items row place them; new-and-reminded.css draws them.
 */
import { useTranslation } from '../../../lib/i18n';
import { newLineText } from './inboxLabels';
import type { InboxEntry } from './inboxModel';
import './new-and-reminded.css';

export function NewDot() {
  const { t } = useTranslation('factoryInbox');
  return <span className="factory-new-dot" role="img" aria-label={t('newLine.label')} />;
}

/* The entry's New line in words, or null when it isn't New or its code is
   one this build doesn't know. */
export function useNewLineText(entry: InboxEntry): string | null {
  const { t } = useTranslation('factoryInbox');
  return entry.newLine ? newLineText(t, entry.newLine) : null;
}

export function NewLineText({ text }: { text: string }) {
  return <span className="factory-new-line" title={text}>{text}</span>;
}
