// The Projects pane: the user's Cowork projects, each opening that
// project's page, where its Repositories card sits in the side panel.
// Settings' Factory group mounts it as its Projects entry and passes the
// app's own way of opening a project.
import { useId } from 'react';

import Ico from '../../components/Icons';
import { useTranslation } from '../../../lib/i18n';
import { projectLabel } from './typedShell';

export interface PaneProject {
  id?: string | null;
  name: string;
  display_name?: string | null;
}

export function FactoryProjectsPane<P extends PaneProject>({
  projects,
  onOpenProject,
}: {
  projects: P[];
  onOpenProject: (project: P) => void;
}) {
  const { t } = useTranslation('factory');
  const titleId = useId();
  return (
    <section className="flex flex-col gap-3.5" aria-labelledby={titleId}>
      <div>
        <h2 id={titleId} className="font-body text-[22px] leading-[1.5] font-semibold text-ink m-0">
          {t('projects.title')}
        </h2>
        <p className="font-body text-[13px] text-ink-3 m-0 mt-1">{t('projects.subtitle')}</p>
      </div>
      {projects.length ? (
        <ul className="flex flex-col gap-0.5 m-0 px-[18px] py-2 list-none rounded-card border border-solid border-line bg-surface">
          {projects.map((project) => {
            const label = projectLabel(project) || project.name;
            return (
              <li key={project.id || project.name}>
                <button
                  type="button"
                  className="w-full h-[38px] flex items-center gap-2.5 px-2.5 rounded-card-row bg-transparent hover:bg-surface-2 border-0 cursor-pointer text-left font-body text-[13.5px] text-ink"
                  aria-label={t('projects.openAriaLabel', { name: label })}
                  onClick={() => onOpenProject(project)}
                >
                  <span className="text-ink-3 inline-flex shrink-0" aria-hidden="true">{Ico.folder(14)}</span>
                  <span className="min-w-0 flex-1 truncate">{label}</span>
                  <span className="text-ink-3 inline-flex shrink-0" aria-hidden="true">{Ico.chevRight(14)}</span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="font-body text-sm text-ink-4 m-0">{t('projects.empty')}</p>
      )}
    </section>
  );
}
