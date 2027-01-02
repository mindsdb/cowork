import { useRef, useState } from 'react';

import type { LibraryFileAction, LibraryFileProblem } from '../../../../shared/library-attachment';
import Ico from '../../components/Icons';
import Button from '../../components/ui/Button';
import { host } from '../../../platform/host';
import { useTranslation } from '../../../lib/i18n';
import { diagnostic } from '../../../../shared/diagnostics';

export interface ProjectFileCardProps {
  /* The page whose stored attachment the native action verifies. */
  pageId: string;
  /* A plain file name at the root of the project's folder (parseProjectFileHref). */
  name: string;
}

const PROBLEM_KEYS: Record<LibraryFileProblem, string> = {
  actionFailed: 'fileCard.actionFailed',
  projectMissing: 'fileCard.projectMissing',
  fileMissing: 'fileCard.fileMissing',
  projectsLoadFailed: 'fileCard.projectsLoadFailed',
};

/* A `project-file:` link on a Library page: the file's name, with Open (the
   default app) and Show in Finder, or Show in folder off a Mac, on desktop.
   The web app has no local folder to open, so it shows the name only. Inline
   markup throughout, since the card sits inside the paragraph that held the
   link. */
export function ProjectFileCard({ pageId, name }: ProjectFileCardProps) {
  const { t } = useTranslation('factoryLibrary');
  const [problem, setProblem] = useState<LibraryFileProblem | null>(null);
  // Counts clicks, so only the last click's answer shows.
  const clicks = useRef(0);

  async function onAction(action: LibraryFileAction) {
    const click = ++clicks.current;
    setProblem(null);
    const outcome = await host.actOnLibraryAttachment(pageId, action).catch(error => {
      diagnostic('renderer.cowork.factory.library.ProjectFileCard', 'WARNING', 'attachment_action_failed', error);
      return 'actionFailed' as const;
    });
    if (click === clicks.current) setProblem(outcome);
  }

  return (
    <span
      className="project-file-card inline-flex flex-wrap items-center gap-x-3 gap-y-1 max-w-full rounded-md border border-solid border-line bg-surface-2 px-3 py-2 align-middle"
      data-project-file={name}
    >
      <span className="inline-flex text-ink-3" aria-hidden="true">{Ico.doc(16)}</span>
      <span className="inline-flex flex-col min-w-0">
        <span className="font-medium text-ink break-all">{name}</span>
        <span className="text-xs text-ink-3">{t('fileCard.label')}</span>
      </span>
      {host.supportsLibraryAttachmentActions && (
        <span className="inline-flex gap-1">
          <Button size="sm" onClick={() => onAction('open')}>
            {Ico.externalLink(14)} {t('fileCard.open')}
          </Button>
          <Button size="sm" onClick={() => onAction('reveal')}>
            {Ico.folder(14)} {t(host.isMac() ? 'fileCard.showInFinder' : 'fileCard.showInFolder')}
          </Button>
        </span>
      )}
      {/* Always in the tree, so a screen reader announces the message when it appears. */}
      <span role="status" className={problem ? 'basis-full text-xs text-danger' : 'sr-only'}>
        {problem ? t(PROBLEM_KEYS[problem]) : null}
      </span>
    </span>
  );
}
