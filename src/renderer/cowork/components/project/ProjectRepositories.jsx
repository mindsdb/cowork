import { useEffect, useState } from 'react';
import { useTranslation } from '../../../lib/i18n';
import { codingApi } from '../../code/api';
import { applyCommandDrafts, ProjectResourcesEditor, resourceLocation } from '../../code/ProjectResourcesEditor';
import { RailCard } from '../rail/RailCard';
import { Alert, Button } from '../ui';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../ui/Modal';

export default function ProjectRepositories({ project, connections }) {
  const { t } = useTranslation('code');
  const [resources, setResources] = useState(null);
  const [draft, setDraft] = useState(null);
  const [commands, setCommands] = useState({});
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const refresh = () => setRevision((value) => value + 1);
    window.addEventListener('anton:projects-changed', refresh);
    return () => window.removeEventListener('anton:projects-changed', refresh);
  }, []);

  useEffect(() => {
    let active = true;
    codingApi.project(project.id).then((result) => {
      if (active) {
        setResources(result.resources);
        setLoadError('');
      }
    }).catch((reason) => {
      if (active) setLoadError(reason.message || t('projects.loadFailed'));
    });
    return () => { active = false; };
  }, [project.id, revision, t]);

  const close = () => { setDraft(null); setError(''); };
  const save = async () => {
    setSaving(true);
    try {
      const result = await codingApi.updateProject(project.id, { resources: applyCommandDrafts(draft, commands) });
      setResources(result.resources);
      window.dispatchEvent(new Event('anton:projects-changed'));
      close();
    } catch (reason) {
      setError(reason.message || t('projectSettings.errors.save'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <RailCard title={t('projectMerge.repositories')} defaultOpen>
      <div className="flex flex-col items-start gap-2">
        <span className="text-sm text-ink-3 break-all">
          {project.capabilities?.directoryIsExternal ? project.path : t('projectMerge.noFolder')}
        </span>
        {resources?.length > 0 && <ul className="m-0 flex w-full list-none flex-col gap-2 p-0">
          {resources.map((resource) => {
            const location = resourceLocation(resource);
            return <li key={resource.id} className="min-w-0 text-sm text-ink-2">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span className="break-all font-medium">{resource.name}</span>
                {resource.default_branch && <code className="text-xs text-ink-3">{resource.default_branch}</code>}
              </div>
              {location !== resource.name && <code className="block break-all text-xs text-ink-3">{location}</code>}
            </li>;
          })}
        </ul>}
        {loadError && <Alert variant="danger">{loadError}</Alert>}
        {resources && <Button size="sm" variant="subtle" onClick={() => {
          setDraft(resources); setCommands({}); setError('');
        }}>{t('projectSettings.title')}</Button>}
        {!resources && loadError && <Button size="sm" variant="subtle" onClick={() => {
          setLoadError(''); setRevision((value) => value + 1);
        }}>{t('repositoryPicker.tryAgain')}</Button>}
      </div>
      {draft && <Modal open onClose={close} labelledBy="project-repositories-title" size="md" dismissible={!saving}>
        <ModalHeader id="project-repositories-title" title={t('projectSettings.title')} onClose={close} />
        <ModalBody>
          <ProjectResourcesEditor
            title={t('projectMerge.repositories')}
            resources={draft} connections={connections} computers={[]} availability={[]}
            commandDrafts={commands} disabled={saving}
            onChange={setDraft}
            onCommandChange={(id, phase, value) => setCommands((current) => ({ ...current, [`${id}:${phase}`]: value }))}
            onError={setError}
          />
          {error && <Alert variant="danger">{error}</Alert>}
        </ModalBody>
        <ModalFooter cancel={<Button variant="subtle" onClick={close} disabled={saving}>{t('projectSettings.cancel')}</Button>}>
          <Button variant="primary" onClick={save} disabled={saving}>{t('projectSettings.save')}</Button>
        </ModalFooter>
      </Modal>}
    </RailCard>
  );
}
