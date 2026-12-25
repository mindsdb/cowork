import type { Ref } from 'react';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import type { PageVersion } from './pages';
import { EditNotice } from './EditNotice';
import { useInboxSnapshot } from '../inbox/inboxSnapshot';
import { suspectedWriter, useVersionLabels } from './versionLabels';

export interface NewerVersionBarProps {
  /* The newest version someone else saved after the draft's base. */
  newer: PageVersion;
  /* The page's agent, which names the writer's `session` versions, and the
     writer's session. Another session's version names its own agent. */
  agent: string | null;
  writerSessionId: string | null;
  /* Show diff opens the diff in the editor's place, and closes it again while
     it shows there. */
  onShowDiff: () => void;
  /* The diff with this version shows in the editor's place. */
  diffShown: boolean;
  /* Show diff, which the page focuses while its diff shows. */
  showDiffRef?: Ref<HTMLButtonElement>;
  onMerge: () => void;
  /* A merge is on its way, so Merge waits for it. */
  merging: boolean;
  /* The last Merge couldn't read the versions it merges. */
  mergeFailed: boolean;
}

/* The amber line over the editor that names a version saved while the user
   edits: by the page's agent; by another agent, such as one started to update
   the page; by an edit outside Cowork, with the session the sidecar suspects
   of it when the version names one; or by the user: a Restore, an Inbox
   answer, or an answer written back after this edit's save. It sits in the
   page's status region, so it takes no role of its own. Merge stays focusable
   while its merge loads: a disabled button would drop focus to the page's
   body. */
export function NewerVersionBar({
  newer, agent, writerSessionId, onShowDiff, diffShown, showDiffRef, onMerge, merging, mergeFailed,
}: NewerVersionBarProps) {
  const { t } = useTranslation('factoryLibrary');
  const sessions = useInboxSnapshot()?.sessions ?? [];
  const labels = useVersionLabels({ agent, writerSessionId });
  function savedLine(): string {
    switch (newer.actor.kind) {
      case 'session':
      case 'auto': return t('edit.newer.session', { writer: labels.who(newer), version: newer.version });
      case 'external': {
        const writer = suspectedWriter(t, sessions, newer);
        return writer === null
          ? t('edit.newer.external', { version: newer.version })
          : t('edit.newer.externalSuspected', { writer, version: newer.version });
      }
      case 'user': return t('edit.newer.user', { version: newer.version });
    }
  }
  /* Each language joins the failure to the saved line its own way: with a
     space in most, and with none in ja and zh-CN, which write one sentence
     after another. */
  return <EditNotice tone="warning" actions={<>
    <Button ref={showDiffRef} size="sm" aria-pressed={diffShown} onClick={onShowDiff}>{t('edit.newer.showDiff')}</Button>
    <Button size="sm" disabled={merging} focusableWhenDisabled onClick={onMerge}>{t('edit.newer.merge')}</Button>
  </>}>
    {mergeFailed
      ? t('edit.newer.withFailure', { saved: savedLine(), failure: t('edit.newer.mergeFailed') })
      : savedLine()}
  </EditNotice>;
}
