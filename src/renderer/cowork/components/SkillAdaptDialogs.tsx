// The dialogs around adapting a Factory built-in: Adapt, which asks how the
// user's version holds the built-in before the skill editor opens, and the
// "Reset to the built-in" confirmation, which the Skills library and
// Factory's "Your copies" both ask before they drop the user's version.

import { useId, useState } from 'react';

import { ConfirmModal, type ConfirmModalProps } from './ConfirmModal';
import Button from './ui/Button';
import { Radio, RadioGroup } from './ui/RadioGroup';
import { Modal, ModalBody, ModalFooter, ModalHeader } from './ui/Modal';
import { builtinSkillName } from '../lib/skillAdaptContract';
import type { CoworkSkill, SkillAdaptForm } from '../lib/skillsStore';
import { useTranslation } from '../../lib/i18n';

export interface AdaptSkillDialogProps {
  /** The built-in to adapt. */
  skill: CoworkSkill;
  onClose: () => void;
  /** The user picked how theirs holds the built-in; the editor opens next. */
  onContinue: (form: SkillAdaptForm) => void;
}

// One choice in the Adapt dialog's box: the dot, then its title and hint.
const CHOICE_ROW = 'flex w-full items-start gap-2 text-left';

/* Mounted only while it shows, so each open starts on the thin choice. */
export function AdaptSkillDialog({ skill, onClose, onContinue }: AdaptSkillDialogProps) {
  const { t } = useTranslation('library');
  const titleId = useId();
  const [form, setForm] = useState<SkillAdaptForm>('thin');
  const name = builtinSkillName(skill.label);
  return (
    <Modal open onClose={onClose} size="sm" labelledBy={titleId}>
      <ModalHeader id={titleId} title={t('skills.adapt.title', { name })} onClose={onClose} />
      <ModalBody>
        <div className="grid gap-3">
          <p className="s-body m-0">{t('skills.adapt.keepsName', { name })}</p>
          {/* The two choices sit in one bordered box. */}
          <div className="rounded-[10px] border border-solid border-line bg-surface px-3 py-2.5">
            <RadioGroup
              className="grid gap-2.5"
              aria-label={t('skills.adapt.formLabel')}
              value={form}
              onValueChange={(next) => setForm(next === 'copy' ? 'copy' : 'thin')}
            >
              <Radio value="thin" size="sm" className={CHOICE_ROW}>
                <span className="grid">
                  <strong className="font-body text-[13px] font-normal leading-[1.55] text-ink">{t('skills.adapt.thin')}</strong>
                  <small className="font-body text-[12px] leading-[1.55] text-ink-3">{t('skills.adapt.thinHint')}</small>
                </span>
              </Radio>
              <Radio value="copy" size="sm" className={CHOICE_ROW}>
                <span className="grid">
                  <strong className="font-body text-[13px] font-normal leading-[1.55] text-ink">{t('skills.adapt.copy')}</strong>
                  <small className="font-body text-[12px] leading-[1.55] text-ink-3">{t('skills.adapt.copyHint')}</small>
                </span>
              </Radio>
            </RadioGroup>
          </div>
        </div>
      </ModalBody>
      <ModalFooter cancel={<Button variant="subtle" onClick={onClose}>{t('skillModal.cancel')}</Button>}>
        <Button variant="primary" onClick={() => onContinue(form)}>{t('skills.adapt.continue')}</Button>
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
