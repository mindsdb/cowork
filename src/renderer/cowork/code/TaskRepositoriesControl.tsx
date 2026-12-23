import { useEffect, useRef, useState } from 'react';
import { AlertCircle, ChevronDown, Folder } from 'lucide-react';
import { Icon } from '../components/ui/Icon';
import Button from '../components/ui/Button';
import { codingApi, type CodeComputer, type ProjectResource, type ProjectResourceState } from './api';
import {
  emptyRepositorySetup,
  type RepositoryStatus,
  type TaskRepositorySetup,
} from './repositorySetupModels';
import { TaskRepositoryDrawer } from './TaskRepositoryDrawer';
import i18n, { useTranslation } from '../../lib/i18n';

export function TaskRepositoriesControl({
  projectId,
  resources,
  selectedIds,
  setup,
  local,
  disabled,
  resourceStates = [],
  computers = [],
  onApply,
  onRefresh,
}: {
  projectId: string;
  resources: ProjectResource[];
  selectedIds: string[];
  setup?: TaskRepositorySetup;
  local: boolean;
  disabled?: boolean;
  onApply: (ids: string[], setup: TaskRepositorySetup | undefined) => void;
  // Refresh re-reads the checkouts here; the owner re-checks what it knows of them.
  onRefresh?: () => void;
  resourceStates?: ProjectResourceState[];
  computers?: CodeComputer[];
}) {
  const { t } = useTranslation('code');
  const [open, setOpen] = useState(false);
  const [statuses, setStatuses] = useState<RepositoryStatus[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [leftOffset, setLeftOffset] = useState(0);
  const anchor = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState({ projectId, open, local, revision });
  if (seen.projectId !== projectId || seen.open !== open || seen.local !== local || seen.revision !== revision) {
    setSeen({ projectId, open, local, revision });
    if (open && local) { setLoading(true); setError(''); }
  }
  useEffect(() => {
    if (!open || !local) return;
    let active = true;
    codingApi
      .repositoryStatus(projectId)
      .then((page) => {
        if (active) setStatuses(page.items);
      })
      .catch((reason) => {
        if (active)
          setError(
            reason instanceof Error ? reason.message : i18n.t('taskRepositories.checkFailed', { ns: 'code' }),
          );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [projectId, open, local, revision]);
  const hasChanges =
    local && statuses.some((status) => selectedIds.includes(status.resource_id) && status.change_count > 0);
  return (
    <div ref={anchor}>
      <Button
        variant="subtle"
        size="sm"
        className="code-repositories-launcher"
        aria-label={t('taskRepositories.ariaLabel')}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => {
          setLeftOffset(anchor.current?.closest('.code-new-task')?.getBoundingClientRect().left || 0);
          setOpen(true);
        }}
      >
        <Icon of={Folder} size={14} />
        <span>{t('taskRepositories.resources', { count: selectedIds.length })}</span>
        {hasChanges && (
          <Icon of={AlertCircle} size={14} className="code-repositories-launcher__warning" aria-label={t('taskRepositories.localChanges')} />
        )}
        <Icon of={ChevronDown} size={12} />
      </Button>
      {open && (
        <TaskRepositoryDrawer
          projectId={projectId}
          resources={resources}
          resourceStates={resourceStates}
          computers={computers}
          statusRevision={revision}
          selectedIds={selectedIds}
          setup={setup || emptyRepositorySetup()}
          statuses={statuses}
          loading={loading}
          error={error}
          local={local}
          leftOffset={leftOffset}
          onRefresh={() => {
            setRevision((value) => value + 1);
            onRefresh?.();
          }}
          onClose={() => setOpen(false)}
          onApply={(ids, value) => {
            onApply(ids, local ? value : undefined);
            setOpen(false);
          }}
        />
      )}
    </div>
  );
}
