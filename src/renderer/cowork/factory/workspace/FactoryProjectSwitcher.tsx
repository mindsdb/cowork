/*
 * The window's project switcher, at the foot of Factory's side bar, above
 * the footer's line and the account row. It names the open
 * project, and every Factory page follows it: the Inbox, the Agents list,
 * the Library and the Coordinator. It takes the look of Cowork's workspace
 * selector: a bordered control with the project's letter tile, its name and
 * a chevron. Its menu lists the projects Cowork can run, each with what
 * needs the user there, then the open project's settings. Settings itself
 * stays on the account row below.
 */
import { useRef } from 'react';
import { Check, ChevronDown, FolderCog } from 'lucide-react';

import { useTranslation } from '../../../lib/i18n';
import { focusAfterPopup } from '../../components/ui/focusAfterPopup';
import { Icon } from '../../components/ui/Icon';
import Menu, { type MenuItem } from '../../components/ui/Menu';
import { useOpenFactoryProjectSettingsIfMounted } from '../projectSettings/FactoryProjectSettings';
// @ts-expect-error WorkspaceSelector.jsx has no declaration file.
import { WorkspaceTile } from '../../components/WorkspaceSelector';

export interface SwitcherProject {
  readonly id: string;
  readonly name: string;
}

export interface FactoryProjectSwitcherProps {
  /** The projects Cowork can run, in the order Cowork lists them. */
  projects: readonly SwitcherProject[];
  /** The window's project; null while no project is open. */
  projectId: string | null;
  /** The open asks that need the user, by project. */
  needs: ReadonlyMap<string, number>;
  onPick: (projectId: string) => void;
  onSettings?: () => void;
}

function NeedsCount({ count, label }: { count: number; label: string }) {
  return <span className="tabular-nums text-[11px] font-semibold text-warning" aria-label={label}>{count}</span>;
}

export function FactoryProjectSwitcher({ projects, projectId, needs, onPick, onSettings }: FactoryProjectSwitcherProps) {
  const { t } = useTranslation('factory');
  /* Project settings open through the window's provider; a test of the switcher alone has none, and the row leaves. */
  const onOpenProjectSettings = useOpenFactoryProjectSettingsIfMounted();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const open = projects.find(project => project.id === projectId) ?? null;
  const name = open?.name ?? t('projectSwitcher.none');
  // What waits in the projects the window doesn't show, so a hidden ask still reads at a glance.
  const elsewhere = projects.reduce((sum, project) => (project.id === projectId ? sum : sum + (needs.get(project.id) ?? 0)), 0);
  const items: MenuItem[] = [
    { id: 'projects', heading: <div className="section-label">{t('projectSwitcher.projects')}</div> },
    ...projects.map((project): MenuItem => {
      const current = project.id === projectId;
      const count = needs.get(project.id) ?? 0;
      return {
        id: `project-${project.id}`,
        icon: <WorkspaceTile id={project.id} name={project.name} />,
        label: project.name,
        title: project.name,
        aria: current ? { 'aria-current': 'true' } : undefined,
        hint: current ? <Icon of={Check} size={14} className="text-accent" />
          : count > 0 ? <NeedsCount count={count} label={t('projectSwitcher.needsYou', { count })} /> : undefined,
        disabled: current,
        onClick: current ? undefined : () => onPick(project.id),
      };
    }),
    ...(open && onOpenProjectSettings ? [{ divider: true as const }, {
      id: 'project-settings',
      icon: <Icon of={FolderCog} size={14} />,
      label: t('projectSwitcher.projectSettings'),
      onClick: () => { onSettings?.(); onOpenProjectSettings(open.id); },
    }] : []),
  ];
  const trigger = (
    <button
      ref={triggerRef}
      type="button"
      data-factory-project-switcher=""
      aria-label={elsewhere > 0 ? t('projectSwitcher.triggerElsewhere', { name, count: elsewhere }) : t('projectSwitcher.trigger', { name })}
      className="w-full flex items-center gap-2 h-9 px-2.5 rounded-lg border border-solid border-line bg-surface text-left cursor-pointer transition-colors hover:bg-[color-mix(in_srgb,var(--ink)_6%,transparent)] [-webkit-app-region:no-drag]"
    >
      {open && <WorkspaceTile id={open.id} name={open.name} />}
      <span className="flex-1 min-w-0 truncate text-[13px] font-medium text-ink" title={name}>{name}</span>
      {elsewhere > 0 && <span aria-hidden="true" data-factory-project-elsewhere="" className="h-[7px] w-[7px] shrink-0 rounded-full bg-warning" />}
      <Icon of={ChevronDown} size={14} className="shrink-0 text-ink-3" />
    </button>
  );
  return (
    <Menu trigger={trigger} items={items} side="top" align="start" width="anchor" ariaLabel={t('projectSwitcher.label')}
      finalFocus={() => focusAfterPopup(triggerRef.current)} />
  );
}
