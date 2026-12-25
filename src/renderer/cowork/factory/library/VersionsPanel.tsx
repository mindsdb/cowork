import { useId, useRef } from 'react';
import { useTranslation } from '../../../lib/i18n';
import { useVersionList } from './useVersionList';
import { VersionHistory, type VersionHistoryProps } from './VersionHistory';

type VersionsPanelProps = Omit<VersionHistoryProps, 'list' | 'restoreFocus' | 'onOpen'>;

/* The work item description's Versions panel: the note's versions, with a
   diff of a picked run of the user's saves, and a diff against the head and
   a restore for an earlier entry. A restore hands
   focus to the panel's title. */
export function VersionsPanel(props: VersionsPanelProps) {
  const { t } = useTranslation('factoryLibrary');
  const titleId = useId();
  const title = useRef<HTMLHeadingElement>(null);
  const list = useVersionList(props.pageId, props.headVersion, props.connected);
  return <aside aria-labelledby={titleId}
    className="flex w-[330px] shrink-0 flex-col gap-2 overflow-y-auto border-0 border-l border-solid border-line bg-[color:color-mix(in_srgb,var(--surface)_50%,var(--bg))] px-4 py-3.5">
    <h2 id={titleId} ref={title} tabIndex={-1} className="m-0 font-body text-[15px] font-semibold text-ink">{t('history.title')}</h2>
    <VersionHistory {...props} list={list} restoreFocus={title} />
  </aside>;
}
