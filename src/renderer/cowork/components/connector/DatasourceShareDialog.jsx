// `<DatasourceShareDialog>`: whoever manages a cloud database connection picks
// who may use it, checks what those people will see, and shares it.
//
// Two steps. First the audience, from the same three cards a skill uses (no
// outside emails: a connection reaches only people in the org). Then a review
// with the name and description they will see, both editable, and what they
// will not see. Choosing "Only you" saves without the review: nobody else
// will see anything. Auth decides who may share; a member whose organization
// turned member sharing off is refused, and the dialog says why.

import { useState } from 'react';
import { Alert, Button, Field, Input, Textarea } from '../ui';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../ui/Modal';
import { SkillAudienceFields } from '../SkillAudienceFields';
import { shareDatasourceConnection } from '../../api';
import { SHARED_KIND, orgNameOrGeneric } from '../../lib/orgSharing';
import { useTranslation } from '../../../lib/i18n';

const NAME_MAX = 128;
const DESCRIPTION_MAX = 500;
const NOBODY = { orgAllowed: false, allowedTeamIds: [], allowedUserIds: [] };

const isNobody = (audience) => !audience.orgAllowed
  && audience.allowedTeamIds.length === 0 && audience.allowedUserIds.length === 0;

/** The words for a refused share: auth's own for anything but member sharing being off. */
function shareErrorText(error, t) {
  if (error?.code === 'sharing_disabled') return t('datasourceShare.sharingDisabled');
  return error?.message || t('datasource.failed');
}

/**
 * @param {{
 *   connection: { datasourceId: number, name: string, description?: string,
 *     audience: { orgAllowed: boolean, allowedTeamIds: string[], allowedUserIds: string[] } | null },
 *   sharing: { can_share: boolean, shares_to_admins: boolean, members_can_share: boolean },
 *   orgName?: string | null,
 *   onClose: () => void,
 *   onShared: () => void,
 * }} props
 */
export default function DatasourceShareDialog({ connection, sharing, orgName = null, onClose, onShared }) {
  const { t } = useTranslation('library');
  const [audience, setAudience] = useState(() => ({ ...(connection.audience || NOBODY), alwaysOn: false }));
  const [pending, setPending] = useState(false);
  const [step, setStep] = useState('audience');
  const [name, setName] = useState(connection.name || '');
  const [description, setDescription] = useState(connection.description || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const save = async ({ withDetails }) => {
    setBusy(true);
    setError('');
    try {
      await shareDatasourceConnection(connection.datasourceId, {
        orgAllowed: audience.orgAllowed,
        allowedTeamIds: audience.allowedTeamIds,
        allowedUserIds: audience.allowedUserIds,
        ...(withDetails ? { name: name.trim(), description: description.trim() } : {}),
      });
      onShared();
    } catch (e) {
      setError(shareErrorText(e, t));
    } finally {
      setBusy(false);
    }
  };

  // "Specific" with nobody picked yet is unfinished, not "Only you".
  const nobody = isNobody(audience) && !pending;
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
          {reviewing ? (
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
              {sharing.shares_to_admins && (
                <Alert variant="info">{t('datasourceShare.adminNote', { org: orgNameOrGeneric(orgName) })}</Alert>
              )}
            </>
          ) : (
            <SkillAudienceFields
              value={audience}
              onChange={setAudience}
              capabilities={null}
              orgName={orgName}
              canEdit
              onPendingChange={setPending}
              kind={SHARED_KIND.DATASOURCE}
              ariaLabel={t('datasourceShare.whoCanUse', { name: connection.name })}
              alwaysOnRow={false}
            />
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
        {reviewing ? (
          <Button variant="primary" onClick={() => save({ withDetails: true })} disabled={busy || nameMissing}>
            {busy ? t('datasource.working') : t('datasourceShare.share')}
          </Button>
        ) : nobody ? (
          <Button variant="primary" onClick={() => save({ withDetails: false })} disabled={busy}>
            {busy ? t('datasource.working') : t('datasourceShare.save')}
          </Button>
        ) : (
          <Button variant="primary" onClick={() => { setError(''); setStep('review'); }} disabled={pending}>
            {t('datasourceShare.next')}
          </Button>
        )}
      </ModalFooter>
    </Modal>
  );
}
