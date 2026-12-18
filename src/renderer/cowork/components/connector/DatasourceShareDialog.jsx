// `<DatasourceShareDialog>`: whoever manages a cloud database connection picks
// who may use it, checks what those people will see, and shares it.
//
// Two steps. First the audience, in the people and teams fields every Share
// dialog uses, without roles or outside emails: a connection reaches only
// people in the org, and they may only use it. Then a review
// with the name and description they will see, both editable, and what they
// will not see. Restricted with nobody listed saves without the review: nobody
// else will see anything. An org-managed connection has no owner row: every
// admin manages it. Auth decides who may share, and a refusal is shown in
// its own words. An owner who may no longer share is offered only to stop
// sharing, which auth allows without the permission.

import { useState } from 'react';
import { Alert, Button, Field, Input, Textarea } from '../ui';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../ui/Modal';
import { ShareFields } from '../share/ShareFields';
import { shareDatasourceConnection } from '../../api';
import { useMindsHubTeams } from '../../hooks/useOrgSharing';
import { SHARED_KIND } from '../../lib/orgSharing';
import { GENERAL_ACCESS, shareStateFromSkill, skillAccessFromShareState } from '../../lib/shareState';
import { useTranslation } from '../../../lib/i18n';

const NAME_MAX = 128;
const DESCRIPTION_MAX = 500;
const NOBODY = { orgAllowed: false, allowedTeamIds: [], allowedUserIds: [] };
const NO_TEAMS = Object.freeze([]);
const GENERAL_OPTIONS = [GENERAL_ACCESS.RESTRICTED, GENERAL_ACCESS.ORG];

const isNobody = (audience) => !audience.orgAllowed
  && audience.allowedTeamIds.length === 0 && audience.allowedUserIds.length === 0;

/**
 * @param {{
 *   connection: { datasourceId: number, name: string, description?: string, managedBy?: string | null,
 *     audience: { orgAllowed: boolean, allowedTeamIds: string[], allowedUserIds: string[] } | null },
 *   orgName?: string | null,
 *   canWiden?: boolean,
 *   onClose: () => void,
 *   onShared: () => void,
 * }} props
 */
export default function DatasourceShareDialog({ connection, orgName = null, canWiden = true, onClose, onShared }) {
  const { t } = useTranslation('library');
  const teamsState = useMindsHubTeams(true);
  const [audience, setAudience] = useState(() => ({ ...(connection.audience || NOBODY), alwaysOn: false }));
  const [step, setStep] = useState('audience');
  const [name, setName] = useState(connection.name || '');
  const [description, setDescription] = useState(connection.description || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const save = async ({ withDetails, to = audience }) => {
    setBusy(true);
    setError('');
    try {
      await shareDatasourceConnection(connection.datasourceId, {
        orgAllowed: to.orgAllowed,
        allowedTeamIds: to.allowedTeamIds,
        allowedUserIds: to.allowedUserIds,
        ...(withDetails ? { name: name.trim(), description: description.trim() } : {}),
      });
      onShared();
    } catch (e) {
      setError(e?.message || t('datasource.failed'));
    } finally {
      setBusy(false);
    }
  };

  const nobody = isNobody(audience);
  const reviewing = step === 'review';
  const nameMissing = name.trim() === '';

  return (
    <Modal open onClose={busy ? undefined : onClose} size="md" width="min(520px, 94vw)" labelledBy="datasource-share-title">
      <ModalHeader
        id="datasource-share-title"
        title={reviewing ? t('datasourceShare.reviewTitle') : t('datasourceShare.title', { name: connection.name })}
        onClose={busy ? undefined : onClose}
      />
      <ModalBody>
        <div className="flex flex-col gap-3">
          {error && <Alert variant="danger">{error}</Alert>}
          {!canWiden ? (
            <p className="text-[13px] leading-[1.6] text-ink-2">{t('datasourceShare.stopOnly')}</p>
          ) : reviewing ? (
            <>
              <Field label={t('datasourceShare.nameLabel')} required>
                <Input value={name} onChange={setName} maxLength={NAME_MAX} disabled={busy} autoComplete="off" />
              </Field>
              <Field label={t('datasourceShare.descriptionLabel')} optional>
                <Textarea
                  value={description}
                  onChange={setDescription}
                  maxLength={DESCRIPTION_MAX}
                  rows={3}
                  disabled={busy}
                  placeholder={t('datasourceShare.descriptionPlaceholder')}
                />
              </Field>
              <p className="text-[12.5px] leading-[1.6] text-ink-3">{t('datasourceShare.whatTheySee')}</p>
            </>
          ) : (
            <section aria-label={t('datasourceShare.whoCanUse', { name: connection.name })}>
              <ShareFields
                kind={SHARED_KIND.DATASOURCE}
                value={shareStateFromSkill(audience, { teams: teamsState.teams || NO_TEAMS })}
                onChange={(next) => setAudience(skillAccessFromShareState(next))}
                owner={connection.managedBy === 'org_admins' ? null : { you: true }}
                orgName={orgName}
                teamsState={teamsState}
                generalOptions={GENERAL_OPTIONS}
              />
            </section>
          )}
        </div>
      </ModalBody>
      <ModalFooter
        cancel={reviewing ? (
          <Button variant="subtle" onClick={() => { setError(''); setStep('audience'); }} disabled={busy}>
            {t('datasourceShare.back')}
          </Button>
        ) : (
          <Button variant="subtle" onClick={onClose} disabled={busy}>{t('datasourceShare.cancel')}</Button>
        )}
      >
        {!canWiden ? (
          <Button variant="primary" onClick={() => save({ withDetails: false, to: NOBODY })} disabled={busy}>
            {busy ? t('datasource.working') : t('datasourceShare.stopSharing')}
          </Button>
        ) : reviewing ? (
          <Button variant="primary" onClick={() => save({ withDetails: true })} disabled={busy || nameMissing}>
            {busy ? t('datasource.working') : t('datasourceShare.share')}
          </Button>
        ) : nobody ? (
          <Button variant="primary" onClick={() => save({ withDetails: false })} disabled={busy}>
            {busy ? t('datasource.working') : t('datasourceShare.save')}
          </Button>
        ) : (
          <Button variant="primary" onClick={() => { setError(''); setStep('review'); }}>
            {t('datasourceShare.next')}
          </Button>
        )}
      </ModalFooter>
    </Modal>
  );
}
