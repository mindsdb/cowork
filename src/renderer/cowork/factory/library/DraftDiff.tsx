import { useId, useMemo, type Ref } from 'react';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { splitFileText } from '../../components/markdown/markdownEditorText';
import { LibraryDiff, type DiffMarks } from './LibraryDiff';
import { EditNotice } from './EditNotice';
import type { PageVersionDetail } from './pages';
import type { MergeClash } from './threeWayMerge';
import { useVersionLabels } from './versionLabels';

export interface DraftDiffProps {
  /* The editor's text, as Merge read it. */
  draft: string;
  /* The newer version Merge stopped on, as stored. */
  theirs: PageVersionDetail;
  /* The page's agent, which names the writer's `session` versions, and the
     writer's session. Another session's version names its own agent. */
  agent: string | null;
  writerSessionId: string | null;
  clashes: MergeClash[];
  onClose: () => void;
  /* Drops the draft and opens the newer version. Passed while the draft
     can't save over the plan the user signed off, so the user has a way on
     from a clash that Merge can't settle. */
  onDiscard?: () => void;
  /* Back to the draft, which the page focuses while the clash shows. */
  backRef?: Ref<HTMLButtonElement>;
}

/* Where Merge stopped, in the editor's place: the draft on the left and the
   newer version on the right, each clash marked on both sides. The line that
   says so sits outside the page's status region, so it announces itself as
   an alert when Merge stops. */
export function DraftDiff({ draft, theirs, agent, writerSessionId, clashes, onClose, onDiscard, backRef }: DraftDiffProps) {
  const { t } = useTranslation('factoryLibrary');
  const lineId = useId();
  const labels = useVersionLabels({ agent, writerSessionId });
  /* One marks object per set of clashes, so the diff keeps its view. */
  const marks = useMemo<DiffMarks>(() => ({
    before: clashes.map(clash => clash.draft),
    after: clashes.map(clash => clash.theirs),
  }), [clashes]);
  function stoppedLine(): string {
    switch (theirs.actor.kind) {
      case 'session':
      case 'auto': return t('edit.clash.session', { writer: labels.who(theirs) });
      case 'external': return t('edit.clash.external');
      case 'user': return t('edit.clash.user');
    }
  }
  /* The draft holds no byte order mark, so the stored version drops its own
     and line 1 shows no change that no one can see. */
  const theirText = splitFileText(theirs.body_markdown).text;
  return <section aria-labelledby={lineId} className="flex min-h-0 flex-1 flex-col gap-2">
    <EditNotice tone="warning" role="alert" actions={<>
      <Button ref={backRef} size="sm" onClick={onClose}>{t('edit.clash.back')}</Button>
      {onDiscard && <Button size="sm" onClick={onDiscard}>{t('edit.discard')}</Button>}
    </>}>
      <span id={lineId}>{stoppedLine()}</span>
      {onDiscard && <span className="block">{t('edit.clash.copyFirst')}</span>}
    </EditNotice>
    <LibraryDiff before={{ label: t('edit.clash.yourDraft'), text: draft }}
      after={{ label: labels.side(theirs), text: theirText }} marks={marks} />
  </section>;
}
