/*
 * The New mark a row shows while its entry is New: the dot, named "New"
 * for a screen reader, and the one line on what changed. The side bar's row
 * and the Work items row place them; new-and-reminded.css draws them.
 */
import { useTranslation } from '../../../lib/i18n';
import { useKnownPeople } from '../../hooks/useOrgSharing';
import { ownerDisplayName } from '../../lib/sharedResourceAccess';
import { newLineText } from './inboxLabels';
import type { InboxEntry } from './inboxModel';
import './new-and-reminded.css';

export function NewDot() {
  const { t } = useTranslation('factoryInbox');
  return <span className="factory-new-dot" role="img" aria-label={t('newLine.label')} />;
}

/* The entry's New line in words, or null when it isn't New or its code is
   one this build doesn't know. Who stopped an agent is a user id, which
   MindsHub names. */
export function useNewLineText(entry: InboxEntry): string | null {
  const { t } = useTranslation('factoryInbox');
  const stopper = entry.newLine?.params.stopped_by;
  const { people } = useKnownPeople(stopper ? [stopper] : []);
  return entry.newLine ? newLineText(t, entry.newLine, ownerDisplayName(people[0], null)) : null;
}

export function NewLineText({ text }: { text: string }) {
  return <span className="factory-new-line" title={text}>{text}</span>;
}
