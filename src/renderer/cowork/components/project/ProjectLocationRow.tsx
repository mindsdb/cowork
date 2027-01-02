import { useEffect, useState } from 'react';
import { fetchProjectsStrict } from '../../api';
import type { ProjectRow } from '../../api';
import { host } from '../../../platform/host';
import { useOrgMode } from '../../../lib/orgMode';
import { useTranslation } from '../../../lib/i18n';
import { Field } from '../ui/Field';
import Input from '../ui/Input';

interface LocationProject extends ProjectRow {
  capabilities?: { directoryIsExternal?: boolean };
}

export interface ProjectLocationRowProps {
  projectId: string;
  /* The project's row of GET /projects/ when the caller already holds it;
     without it the row reads the list once. */
  project?: LocationProject | null;
}

/* Project settings' Location, read-only. No route sets a project's `path`
   after create (ProjectUpdateRequest carries no path), so the row says the
   Location is fixed and names Move to project, which carries the chats and
   their artifacts to another project. A chosen folder shows its path;
   otherwise, where New project offers a Location (its `canChooseFolder`,
   on the desktop outside org mode), the row says the project uses Cowork's
   own folder. Anywhere else, or when the project isn't in the list, it
   draws nothing. */
export function ProjectLocationRow({ projectId, project }: ProjectLocationRowProps) {
  const { t } = useTranslation('projects');
  const orgMode = useOrgMode();
  const [read, setRead] = useState<LocationProject | null>(null);

  useEffect(() => {
    if (project !== undefined) return undefined;
    const controller = new AbortController();
    fetchProjectsStrict(controller.signal)
      .then((rows) => setRead((rows as LocationProject[]).find((row) => row.id === projectId) ?? null))
      .catch(() => setRead(null));
    return () => controller.abort();
  }, [projectId, project]);

  const row = project === undefined ? read : project;
  if (!row || orgMode) return null;
  const chosen = row.capabilities?.directoryIsExternal === true;
  if (!chosen && !host.isElectron) return null;

  return (
    <Field label={t('projectLocation.label')} help={t('projectLocation.fixed')}>
      <Input
        readOnly
        value={chosen ? row.path : t('projectLocation.coworkFolder')}
        title={chosen ? row.path : undefined}
        className={chosen ? 'font-[family-name:var(--font-mono)] text-[12px]' : undefined}
      />
    </Field>
  );
}
