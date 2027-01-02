import { useId, useRef, useState } from 'react';

import { useTranslation } from '../../../lib/i18n';
import { host } from '../../../platform/host';
import { codingApi, type SkillLibrarySource } from '../../code/api';
import Ico from '../../components/Icons';
import Alert from '../../components/ui/Alert';
import Button from '../../components/ui/Button';
import { Field } from '../../components/ui/Field';
import Input from '../../components/ui/Input';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../../components/ui/Modal';

/* The branch a new source reads when the field is left empty, as the add
   route's SkillSourceCreateRequest defaults it. */
const DEFAULT_BRANCH = 'main';

interface AddTeamSourceDialogProps {
  readonly onClose: () => void;
  /* The source the add route answered, once it is in the desktop's catalog. */
  readonly onAdded: (source: SkillLibrarySource) => void;
}

/*
 * Adds a team skill source through the add route Code mode's "Add team
 * source" uses (codingApi.addSkillSource): a Git URL or a Git folder on this
 * computer, with an optional name and a branch. The source joins the
 * desktop's one catalog, so Code mode's Skills Library lists it too, and no
 * project switches it on. The route's refusal, such as a repository that holds
 * no skills, shows in the dialog in the route's own words. The caller mounts
 * the dialog only while it shows, so each opening starts empty.
 */
export function AddTeamSourceDialog({ onClose, onAdded }: AddTeamSourceDialogProps) {
  const { t } = useTranslation('factory');
  const titleId = useId();
  const repositoryId = useId();
  const repositoryInput = useRef<HTMLInputElement>(null);
  const [repository, setRepository] = useState('');
  const [name, setName] = useState('');
  const [branch, setBranch] = useState(DEFAULT_BRANCH);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const chooseFolder = async () => {
    try {
      const picked = await host.pickCodeFolder();
      if (picked.ok && picked.path) {
        setRepository(picked.path);
        setError('');
      } else if (!picked.cancelled) {
        setError(picked.reason || t('code:projectResources.errors.chooseFolder'));
      }
    } catch {
      setError(t('code:projectResources.errors.chooseFolder'));
    }
  };

  const add = async () => {
    setBusy(true);
    setError('');
    try {
      onAdded(await codingApi.addSkillSource({
        name: name.trim() || undefined,
        repository: repository.trim(),
        branch: branch.trim() || DEFAULT_BRANCH,
      }));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('projectSettings.teamSources.addFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open onClose={onClose} size="sm" labelledBy={titleId} dismissible={!busy} initialFocus={repositoryInput}>
      <ModalHeader id={titleId} title={t('projectSettings.teamSources.addTitle')} subtitle={t('projectSettings.teamSources.addLead')} onClose={onClose} />
      <ModalBody>
        <div className="grid gap-3">
          <Field label={t('projectSettings.teamSources.repository')} htmlFor={repositoryId}>
            <div className="flex gap-1.5">
              <Input ref={repositoryInput} id={repositoryId} variant="mono" value={repository} onChange={setRepository} spellCheck={false}
                placeholder="https://github.com/acme/factory-skills" />
              <Button variant="subtle" className="shrink-0 whitespace-nowrap" disabled={busy} onClick={() => void chooseFolder()}>
                {Ico.folder(14)} {t('projectSettings.teamSources.chooseFolder')}
              </Button>
            </div>
          </Field>
          <Field label={t('projectSettings.teamSources.name')} help={t('projectSettings.teamSources.nameHelp')} optional>
            <Input value={name} onChange={setName} spellCheck={false} />
          </Field>
          <Field label={t('projectSettings.teamSources.branch')}>
            <Input variant="mono" value={branch} onChange={setBranch} placeholder={DEFAULT_BRANCH} spellCheck={false} />
          </Field>
          {error && <Alert variant="danger">{error}</Alert>}
        </div>
      </ModalBody>
      <ModalFooter cancel={<Button variant="subtle" onClick={onClose} disabled={busy}>{t('code:projectSettings.cancel')}</Button>}>
        <Button variant="primary" onClick={() => void add()} disabled={busy || !repository.trim()}>
          {busy ? t('projectSettings.teamSources.adding') : t('projectSettings.teamSources.addAction')}
        </Button>
      </ModalFooter>
    </Modal>
  );
}
