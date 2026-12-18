// The dialogs around adapting a Factory built-in or a team's skill: Adapt,
// which asks how the user's version holds what it adapts before the skill
// editor opens, and the "Reset to the built-in" confirmation, which the
// Skills library and Factory's "Your copies" both ask before they drop the
// user's version.

import { useId, useState } from 'react';

import { ConfirmModal, type ConfirmModalProps } from './ConfirmModal';
import Alert from './ui/Alert';
import Button from './ui/Button';
import { Radio, RadioGroup } from './ui/RadioGroup';
import { Modal, ModalBody, ModalFooter, ModalHeader } from './ui/Modal';
import { ADAPT_FORMS, builtinSkillName, type SkillAdaptOrigin } from '../lib/skillAdaptContract';
import type { CoworkSkill, SkillAdaptForm } from '../lib/skillsStore';
import { useTranslation } from '../../lib/i18n';

export interface AdaptSkillDialogProps {
  /** The built-in to adapt, or a team skill under its name. */
  skill: Pick<CoworkSkill, 'label'>;
  /** What the user's version follows; the hints name it. A built-in when not given. */
  origin?: SkillAdaptOrigin;
  /** A team skill's source, which Full copy's hint names. */
  sourceName?: string;
  /** The forms offered, in ADAPT_FORMS' order; both when not given. The
   *  first is picked when the dialog opens. */
  forms?: readonly SkillAdaptForm[];
  onClose: () => void;
  /** The user picked how theirs holds what it adapts; the editor opens
   *  next. A promise holds Continue busy until it settles, and a rejection
   *  shows its message in the dialog, which stays open. */
  onContinue: (form: SkillAdaptForm) => void | Promise<void>;
}

// One choice in the Adapt dialog's box: the dot, then its title and hint.
const CHOICE_ROW = 'flex w-full items-start gap-2 text-left';

/* Mounted only while it shows, so each open starts on the first form offered. */
export function AdaptSkillDialog({
  skill, origin = 'built-in', sourceName, forms = ADAPT_FORMS, onClose, onContinue,
}: AdaptSkillDialogProps) {
  const { t } = useTranslation('library');
  const titleId = useId();
  const [form, setForm] = useState<SkillAdaptForm>(forms[0] ?? 'copy');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = builtinSkillName(skill.label);
  const words = origin === 'team'
    ? {
      thin: t('skills.adapt.team.thin'),
      thinHint: t('skills.adapt.team.thinHint'),
      copyHint: sourceName ? t('skills.adapt.team.copyHintSource', { source: sourceName }) : t('skills.adapt.team.copyHint'),
    }
    : { thin: t('skills.adapt.thin'), thinHint: t('skills.adapt.thinHint'), copyHint: t('skills.adapt.copyHint') };
  const choose = async () => {
    setBusy(true);
    setError(null);
    try {
      await onContinue(form);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} size="sm" labelledBy={titleId} dismissible={!busy}>
      <ModalHeader id={titleId} title={t('skills.adapt.title', { name })} onClose={onClose} />
      <ModalBody>
        <div className="grid gap-3">
          <p className="s-body m-0">{t('skills.adapt.keepsName', { name })}</p>
          {/* The choices sit in one bordered box. */}
          <div className="rounded-[10px] border border-solid border-line bg-surface px-3 py-2.5">
            <RadioGroup
              className="grid gap-2.5"
              aria-label={t('skills.adapt.formLabel')}
              value={form}
              onValueChange={(next) => setForm(next === 'copy' ? 'copy' : 'thin')}
            >
              {forms.includes('thin') && (
                <Radio value="thin" size="sm" className={CHOICE_ROW}>
                  <span className="grid">
                    <strong className="font-body text-[13px] font-normal leading-[1.55] text-ink">{words.thin}</strong>
                    <small className="font-body text-[12px] leading-[1.55] text-ink-3">{words.thinHint}</small>
                  </span>
                </Radio>
              )}
              {forms.includes('copy') && (
                <Radio value="copy" size="sm" className={CHOICE_ROW}>
                  <span className="grid">
                    <strong className="font-body text-[13px] font-normal leading-[1.55] text-ink">{t('skills.adapt.copy')}</strong>
                    <small className="font-body text-[12px] leading-[1.55] text-ink-3">{words.copyHint}</small>
                  </span>
                </Radio>
              )}
            </RadioGroup>
          </div>
          {/* A team skill that claims no Factory skill's name offers Full copy only. */}
          {origin === 'team' && !forms.includes('thin') && (
            <p className="m-0 font-body text-[12px] text-ink-3">{t('skills.adapt.team.thinOnlyFactory')}</p>
          )}
          {error && <Alert variant="danger">{error}</Alert>}
        </div>
      </ModalBody>
      <ModalFooter cancel={<Button variant="subtle" onClick={onClose} disabled={busy}>{t('skillModal.cancel')}</Button>}>
        <Button variant="primary" onClick={() => { void choose(); }} disabled={busy}>{t('skills.adapt.continue')}</Button>
      </ModalFooter>
    </Modal>
  );
}

export interface ResetSkillDialogProps {
  /** The user's adapted skill awaiting the answer; null keeps the dialog shut. */
  skill: CoworkSkill | null;
  onClose: () => void;
  onConfirm: (skill: CoworkSkill) => void;
  /** Where focus goes when the dialog closes; the button that opened it by default. */
  finalFocus?: ConfirmModalProps['finalFocus'];
}

export function ResetSkillDialog({ skill, onClose, onConfirm, finalFocus }: ResetSkillDialogProps) {
  const { t } = useTranslation('library');
  const name = skill ? builtinSkillName(skill.label) : '';
  return (
    <ConfirmModal
      open={skill !== null}
      title={skill ? t('skills.reset.title', { name }) : ''}
      message={skill ? t('skills.reset.message', { name }) : undefined}
      confirmLabel={t('skills.reset.confirm')}
      destructive
      finalFocus={finalFocus}
      onClose={onClose}
      onConfirm={() => { if (skill) onConfirm(skill); }}
    />
  );
}
