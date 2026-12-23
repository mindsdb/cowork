// Move a task to another project. Search the existing projects or type a
// new name to create one, and choose whether to bring the task's artifacts
// and files along ("move everything", default on). The actual move +
// (optional) object relocation happens server-side; the parent's onConfirm
// creates the project if it's new, then calls the move endpoint.
//
// `tasks` is one task from a row's menu, or several from a list's selection
// (ENG-4937); the choices apply to each.
//
// In MindsHub mode each project says who can see it, with the tag its header
// wears, and the default is marked (ENG-5823). Moving a task out of a
// private project into a shared one says who will see it before it happens.
// Projects read by the names people see, never the slug.

import { useEffect, useMemo, useRef, useState } from 'react';
import { projectLabel, projectLabelByName, projectMatches, projectNamed } from '../lib/projectLabel';
import { Modal, ModalHeader, ModalBody, ModalFooter } from './ui/Modal';
import { Button, Checkbox, Input } from './ui';
import { useTranslation } from '../../lib/i18n';
import { useMindsHubTeams, useSharingCapabilities, useSharingOrgName } from '../hooks/useOrgSharing';
import { AUDIENCE_CHOICE, isProjectSharingOn, moveRevealsTo, readProjectAccess } from '../lib/orgSharing';
import { DefaultProjectBadge, ProjectAccessTag } from './project/ProjectAccessTag';

/** What the move says about who will see the task, or null when nobody new
    will: a task from a private project going to a shared one. */
export function moveRevealLine(t, tasks, target, projects, { teams = [], orgName = null } = {}) {
  if (!target) return null;
  const sources = [...new Set(tasks.map((task) => task?.projectName || ''))]
    .map((name) => projects.find((p) => p.name === name))
    .filter(Boolean);
  const reveal = sources.map((source) => moveRevealsTo(source, target, { teams, orgName })).find(Boolean);
  if (!reveal) return null;
  if (reveal.choice === AUDIENCE_CHOICE.ORG) {
    return orgName ? t('moveToProjectModal.revealsOrg', { org: orgName }) : t('moveToProjectModal.revealsOrgGeneric');
  }
  return t('moveToProjectModal.revealsSpecific');
}

export default function MoveToProjectModal({ open, tasks = [], projects = [], onClose, onConfirm }) {
  const { t } = useTranslation('projects');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(null);   // existing project name
  const [moveEverything, setMoveEverything] = useState(true);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef(null);
  // Who can see each project (ENG-5823), read only when the server says.
  const hasAccess = projects.some((p) => readProjectAccess(p) !== null);
  const sharingOn = isProjectSharingOn(useSharingCapabilities(open && hasAccess).capabilities, projects);
  const orgName = useSharingOrgName(open && sharingOn);
  const teams = useMindsHubTeams(open && sharingOn).teams || [];

  const task = tasks.length === 1 ? tasks[0] : null;
  const taskKey = tasks.map((x) => x?.id).join(',');
  // Reset each time the modal opens for a (possibly different) task.
  const openFor = open ? taskKey : null;
  const [shownFor, setShownFor] = useState(openFor);
  if (shownFor !== openFor) {
    setShownFor(openFor);
    if (open) {
      setQuery('');
      setSelected(null);
      setMoveEverything(true);
      setBusy(false);
    }
  }
  useEffect(() => {
    if (open) {
      // focus the search after the modal paints
      const timer = setTimeout(() => inputRef.current?.focus(), 30);
      return () => clearTimeout(timer);
    }
  }, [open, taskKey]);

  // The project every task is already in, if they share one: moving there
  // would do nothing, so it isn't offered.
  const names = [...new Set(tasks.map((x) => x?.projectName || ''))];
  const currentName = names.length === 1 ? names[0] : '';
  const q = query.trim();

  const candidates = useMemo(() => {
    const others = projects.filter((p) => p.name !== currentName);
    if (!q) return others;
    const lc = q.toLowerCase();
    return others.filter((p) => projectMatches(p, lc));
  }, [projects, currentName, q]);

  // A typed name that matches no existing project (and isn't the current
  // one) becomes a "create new project" option.
  const exactMatch = projects.some((p) => projectNamed(p, q));
  const canCreateNew = q.length > 0 && !exactMatch && q !== currentName;

  const destName = selected || (canCreateNew ? q : null);
  const canConfirm = !!destName && !busy;
  const target = selected ? projects.find((p) => p.name === selected) || null : null;
  // The name people see on the button, never the slug ("Move to My workspace").
  const destLabel = target ? projectLabel(target) : destName;
  const currentLabel = currentName ? projectLabelByName(projects, currentName) : '';
  const reveal = sharingOn ? moveRevealLine(t, tasks, target, projects, { teams, orgName }) : null;

  const ROW_CLASS = 'flex items-center gap-2 w-full text-left py-2 px-3 rounded-[9px] cursor-pointer text-13';

  const submit = async () => {
    if (!canConfirm) return;
    setBusy(true);
    try {
      await onConfirm?.(destName, { isNew: !selected && canCreateNew, moveEverything });
    } finally {
      setBusy(false);
    }
  };

  // The row's active state drives border/background/colour off a color-mix and
  // `inherit`, so it stays inline; the static layout is a className constant.
  const rowStyle = (active) => ({
    border: active ? '1px solid var(--accent)' : '1px solid transparent',
    background: active ? 'color-mix(in srgb, var(--accent) 12%, transparent)' : 'transparent',
    color: active ? 'var(--accent)' : 'inherit',
  });

  return (
    <Modal open={open} onClose={onClose} size="sm" labelledBy="move-modal-title" dismissible={!busy}>
      <ModalHeader
        id="move-modal-title"
        title={t('moveToProjectModal.title')}
        subtitle={tasks.length > 1
          ? t('moveToProjectModal.subtitleMany', { count: tasks.length })
          : task?.title ? t('moveToProjectModal.subtitleNamed', { title: task.title }) : t('moveToProjectModal.subtitle')}
        onClose={onClose}
      />
      <ModalBody>
        <Input
          ref={inputRef}
          value={query}
          onChange={(v) => { setQuery(v); setSelected(null); }}
          onKeyDown={(e) => { if (e.key === 'Enter') submit(); }}
          placeholder={t('moveToProjectModal.searchPlaceholder')}
          style={{
            width: '100%', padding: 'var(--space-2-5) var(--space-3)', borderRadius: 'var(--r-lg)',
            fontSize: 'var(--text-13)',
            border: '1px solid var(--line, rgba(128,128,128,0.3))',
            background: 'var(--surface-2, transparent)', color: 'inherit', outline: 'none',
            marginBottom: 'var(--space-2-5)',
          }}
        />

        <div className="max-h-[220px] overflow-y-auto flex flex-col gap-0.5">
          {candidates.map((p) => (
            <button
              key={p.name}
              type="button"
              className={ROW_CLASS}
              style={rowStyle(selected === p.name)}
              onClick={() => { setSelected(p.name); }}
            >
              <span className="flex-1 overflow-hidden text-ellipsis whitespace-nowrap">{projectLabel(p)}</span>
              {sharingOn && <ProjectAccessTag project={p} orgName={orgName} teams={teams} testId="move-project-access-tag" />}
              <DefaultProjectBadge project={p} />
              {selected === p.name && <span aria-hidden>✓</span>}
            </button>
          ))}

          {canCreateNew && (
            <button
              type="button"
              className={ROW_CLASS}
              style={rowStyle(!selected)}
              onClick={() => setSelected(null)}
            >
              <span aria-hidden className="opacity-80">＋</span>
              <span className="flex-1 overflow-hidden text-ellipsis whitespace-nowrap">
                {t('moveToProjectModal.createNew', { name: q })}
              </span>
            </button>
          )}

          {!candidates.length && !canCreateNew && (
            <div className="py-2.5 px-1 text-sm opacity-60">
              {currentName
                ? (tasks.length > 1 ? t('moveToProjectModal.alreadyInMany', { name: currentLabel }) : t('moveToProjectModal.alreadyIn', { name: currentLabel }))
                : t('moveToProjectModal.noOtherProjects')}
            </div>
          )}
        </div>

        {reveal && (
          <p className="mt-2.5 mb-0 text-sm text-warning" role="status" data-testid="move-reveal">
            {reveal}
          </p>
        )}

        <label className="flex items-center gap-2 mt-3.5 text-13 cursor-pointer">
          <Checkbox
            checked={moveEverything}
            onCheckedChange={setMoveEverything}
            aria-label={t('moveToProjectModal.moveEverythingAriaLabel')}
          />
          <span>{t('moveToProjectModal.moveEverything')}</span>
        </label>
      </ModalBody>
      <ModalFooter cancel={<Button variant="subtle" onClick={onClose} disabled={busy}>{t('moveToProjectModal.cancel')}</Button>}>
        <Button variant="primary" onClick={submit} disabled={!canConfirm}>
          {busy ? t('moveToProjectModal.moving') : destName ? t('moveToProjectModal.moveTo', { name: destLabel }) : t('moveToProjectModal.move')}
        </Button>
      </ModalFooter>
    </Modal>
  );
}
