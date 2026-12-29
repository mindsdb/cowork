// The panel's context groups: project files, task uploads, working folders
// and memories. Each group carries its own label, so in the side panel they
// sit as sections of their own, with no "Context" heading over them.
// `collapsible` folds them under one closed "Context" heading instead, for
// the phone-width project page, where they sit above the task list.

import { RailCard } from './RailCard';
import { ContextCard } from './ContextCard';
import { useTranslation } from '../../../lib/i18n';

export function ContextBox({
  /** For resolving a stored project slug to its label (ENG-1676). */
  projects = [],
  project,
  /** Conversation / task id — with `project`, lists uploads (GET /v1/attachments/{project}/{session}). */
  conversationId,
  /** Bumps when the task transcript changes (turn finish, send, etc.) so attachments and memory stay in sync. */
  refreshKey,
  collapsible = false,
  onAddGoogleDriveFiles,
  onAddSharePointFiles,
  onFetchGoogleDriveFiles,
  onRemoveGoogleDriveFile,
  onAddNotionPages,
  onFetchNotionPages,
  onRemoveNotionPage,
  /** A chat's connections, its turned-off list, the switch handler and the Manage tools link; a chat passes them, a project page does not. */
  connections,
  disabledConnections,
  onToggleConnection,
  onManageTools,
}) {
  const { t } = useTranslation('shell');
  const card = (
    <ContextCard
      projects={projects}
      project={project}
      conversationId={conversationId}
      refreshKey={refreshKey}
      onAddGoogleDriveFiles={onAddGoogleDriveFiles}
      onAddSharePointFiles={onAddSharePointFiles}
      onFetchGoogleDriveFiles={onFetchGoogleDriveFiles}
      onRemoveGoogleDriveFile={onRemoveGoogleDriveFile}
      onAddNotionPages={onAddNotionPages}
      onFetchNotionPages={onFetchNotionPages}
      onRemoveNotionPage={onRemoveNotionPage}
      connections={connections}
      disabledConnections={disabledConnections}
      onToggleConnection={onToggleConnection}
      onManageTools={onManageTools}
    />
  );
  return collapsible ? <RailCard title={t('rail.context.title')}>{card}</RailCard> : card;
}
