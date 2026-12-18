// `<ShareDialog>`: the one Share dialog for artifacts, projects and skills
// (ENG-5283). A centered modal (a full-screen sheet on a phone) over
// whatever opened it, the artifact viewer included: Escape and the scrim
// close only this dialog, and focus goes back to the Share button.
//
//   Q4 board update                                ⚙  ✕
//   [topNotice]
//   <ShareFields>: add people, the people with access, general access
//   [notices]
//   [Copy link · footerStart ············· footer · Done]
//   (or "Let 2 new people know by email?" while that is asked)
//
// Each change saves as it is made (`onSave(next, { notify })`, which
// resolves true once saved). While it saves, the dialog shows the change and
// a spinner on its row; a failed save goes back to what is saved and shows
// `error` (the controller's reason) on the row that made it, with Try again.
// A change that adds people one by one first asks whether to email them,
// where the kind offers it (`notifyOffered`).
//
// `settings` (a password, a website, viewer analytics, always on) folds out
// under the fields as Advanced settings, from the chevron beside Copy link
// (or a More settings button where there is no link). `headerAction` (the
// artifact's Export) sits in the header, beside the close button, and
// `topNotice` (what an export left) is the first row under the title, so it
// pushes the fields down rather than covering them. Everyone who may open the
// thing but not change who has access gets the same dialog `readOnly`.
//
// The kind's own dialog (ArtifactShareDialog, ProjectShareDialog,
// SkillShareDialog) adapts its controller to these props.

import { useRef, useState } from 'react';
import Ico from '../Icons';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../ui/Modal';
import { Button, Tooltip } from '../ui';
import { LoadStatus } from '../LoadStatus';
import { LOAD_STATUS } from '../../lib/sharingContract';
import { addedIndividuals } from '../../lib/shareState';
import { GENTLE_FOLD_MS, useFold } from '../../hooks/useFold';
import { ShareFields } from './ShareFields';
import { NotifyConfirm } from './NotifyConfirm';
import { useTranslation } from '../../../lib/i18n';

/**
 * @param {{
 *   onClose: () => void,
 *   title: string,
 *   kind: string,
 *   status: string,
 *   loadWhat?: string,
 *   onRetry?: () => void,
 *   value: object | null,
 *   onSave?: (next: object, options: { notify: { userIds: string[], emails: string[] } | null }) => Promise<boolean>,
 *   error?: string,
 *   notifyOffered?: boolean,
 *   settings?: import('react').ReactNode,
 *   headerAction?: import('react').ReactNode,
 *   topNotice?: import('react').ReactNode,
 *   notices?: import('react').ReactNode,
 *   copyLink?: import('react').ReactNode,
 *   footerStart?: import('react').ReactNode,
 *   footer?: import('react').ReactNode,
 *   fields: object,
 * }} props
 *
 * `fields` goes to ShareFields as it is (kind, readOnly, rolesOn, owner,
 * orgName, teamsState, generalOptions, …), less `value`, `onChange` and
 * `status`, which the dialog owns.
 */
export function ShareDialog({
  onClose, title, kind, status, loadWhat, onRetry, value, onSave, error = '', notifyOffered = false,
  settings = null, headerAction = null, topNotice = null, notices = null, copyLink = null, footerStart = null, footer = null, fields,
}) {
  const { t } = useTranslation('artifacts');
  // Advanced settings, folded out under the fields.
  const [advanced, setAdvanced] = useState(false);
  // The change being saved, shown until its save settles.
  const [pending, setPending] = useState(null);
  // The last change that failed: `{ key, next, notify }`.
  const [failed, setFailed] = useState(null);
  // A change that adds people, waiting on whether to email them.
  const [notifyPrompt, setNotifyPrompt] = useState(null);
  const [notifyChoice, setNotifyChoice] = useState(null);

  const shown = pending?.next ?? notifyPrompt?.next ?? value;
  const readOnly = fields.readOnly === true;
  // The dialog opens with focus on its body: on the first control it would
  // pop that control's tooltip, and on the add field its suggestions would
  // cover the people list. Tab reaches the add field first.
  const bodyRef = useRef(null);

  const commit = async (next, key, notify) => {
    setPending({ next, key });
    setFailed(null);
    const ok = await onSave?.(next, { notify });
    setPending(null);
    setNotifyPrompt(null);
    if (!ok) setFailed({ key, next, notify });
  };

  const change = (next, key) => {
    if (pending || readOnly) return;
    const added = notifyOffered ? addedIndividuals(next, value) : { userIds: [], emails: [] };
    if (added.userIds.length + added.emails.length > 0) {
      setNotifyChoice(null);
      setFailed(null);
      setNotifyPrompt({ next, key, added });
      return;
    }
    setNotifyPrompt(null);
    void commit(next, key, null);
  };

  const decideNotify = (notify) => {
    if (!notifyPrompt || pending) return;
    setNotifyChoice(notify);
    void commit(notifyPrompt.next, notifyPrompt.key, notify ? notifyPrompt.added : null);
  };

  const rowStatus = {
    busyKey: pending?.key ?? null,
    failed: failed ? { key: failed.key, onRetry: () => commit(failed.next, failed.key, failed.notify) } : null,
    error,
  };

  const ready = status === LOAD_STATUS.READY && shown;
  // Advanced settings unfold and fold back (the app's `.fold`), so the
  // dialog grows and shrinks rather than jumping.
  const advancedFold = useFold(advanced && ready && !!settings, { durationMs: GENTLE_FOLD_MS });
  // The chevron that folds Advanced settings out: joined to Copy link as one
  // split button (as the viewer's Open ⌄ is), or a button of its own where
  // there is no link (a project or a skill).
  const advancedToggle = settings && (
    <Tooltip content={copyLink ? t('shareDialog.linkSettingsHint') : t('shareDialog.moreSettings')}>
      <Button
        size="sm"
        icon={!!copyLink}
        aria-label={copyLink ? t('shareDialog.linkSettingsHint') : undefined}
        aria-expanded={advanced}
        onClick={() => setAdvanced((open) => !open)}
        style={copyLink ? { borderTopLeftRadius: 0, borderBottomLeftRadius: 0, borderLeftWidth: 0 } : undefined}
        data-testid="share-advanced-toggle"
      >
        {!copyLink && t('shareDialog.moreSettings')}
        <span aria-hidden="true" className={`inline-flex transition-transform${advanced ? ' rotate-180' : ''}`}>{Ico.chevDown(14)}</span>
      </Button>
    </Tooltip>
  );
  const notifyConfirm = notifyPrompt && (
    <NotifyConfirm
      added={notifyPrompt.added}
      teamsState={fields.teamsState}
      orgName={fields.orgName}
      emailsOnly={fields.emailsOnly}
      busy={!!pending}
      choice={notifyChoice}
      onDecide={decideNotify}
      onCancel={() => setNotifyPrompt(null)}
    />
  );
  // Google Docs' footer: Copy link on the left, Done on the right, with the
  // kind's own actions (Desktop's Stop sharing, Update) beside them.
  const start = (copyLink || advancedToggle || footerStart) && (
    <div className="flex min-w-0 items-center gap-2">
      <span className="inline-flex items-center">{copyLink}{advancedToggle}</span>
      {footerStart}
    </div>
  );
  const done = <Button variant="primary" onClick={onClose}>{t('common.done')}</Button>;

  return (
    <Modal
      open
      onClose={onClose}
      size="md"
      width="min(520px, 94vw)"
      ariaLabel={t('shareDialog.ariaLabel', { name: title })}
      backdropWhenNested
      // Escape while asking about email goes back to the change, not out.
      closeOnEsc={!notifyPrompt}
      initialFocus={bodyRef}
    >
      <ModalHeader title={title} onClose={onClose} right={headerAction} />
      <ModalBody>
        <div ref={bodyRef} tabIndex={-1} className="flex min-w-0 flex-col gap-3 outline-none" data-testid="share-dialog">
          {topNotice}
          {ready ? (
            <ShareFields
              {...fields}
              kind={kind}
              value={shown}
              onChange={change}
              status={rowStatus}
            />
          ) : (
            <LoadStatus
              status={status === LOAD_STATUS.ERROR ? LOAD_STATUS.ERROR : LOAD_STATUS.LOADING}
              what={loadWhat ?? t('publish.load.currentAccess')}
              onRetry={onRetry}
            />
          )}
          {advancedFold.mounted && settings && (
            // The column's gap above it folds with it (-mt-3 out, mt-3 in),
            // so nothing snaps when it unmounts.
            <div className={`fold fold--gentle -mt-3${advancedFold.folded ? ' is-folded' : ''}`}>
              <div className="fold__inner">
                <section className="mt-3 flex min-w-0 flex-col gap-3 border-0 border-t border-solid border-line pt-3" aria-label={t('shareDialog.advancedSettings')} data-testid="share-advanced">
                  <h3 className="m-0 px-2 font-body text-[12px] font-medium text-ink-3">{t('shareDialog.advancedSettings')}</h3>
                  {settings}
                </section>
              </div>
            </div>
          )}
          {notices}
        </div>
      </ModalBody>
      {notifyConfirm
        ? <ModalFooter>{notifyConfirm}</ModalFooter>
        : <ModalFooter cancel={start || <span />}>{footer}{done}</ModalFooter>}
    </Modal>
  );
}

export default ShareDialog;
