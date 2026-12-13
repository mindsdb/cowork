import { useId } from 'react';

import Ico from '../../components/Icons';
import { MarkdownContent } from '../../components/markdown/MarkdownContent';
import Alert from '../../components/ui/Alert';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import { Modal, ModalBody, ModalHeader } from '../../components/ui/Modal';
import { builtinSkillName, canAdaptSkill, FACTORY_PREFIX } from '../../lib/skillAdaptContract';
import { useSkills } from '../../lib/skillsStore';
import { useTranslation } from '../../../lib/i18n';
import type { SkillsLibraryRequestOptions } from './skillsLibraryRequest';

export interface FactorySkillViewProps {
  /** The resource label selected in Cowork's Skills library or Project settings. */
  label: string;
  /** Returns to the Project settings the skill was opened from. */
  onBack: () => void;
  /** Opens this skill in Cowork's Skills library, where it is edited, or
   *  adapted when `adapt` asks. */
  onEditInSkillsLibrary: (label: string, options?: SkillsLibraryRequestOptions) => void;
  /** The title's id, so a dialog around the view can name itself by it. */
  titleId?: string;
}

/* A skill from Cowork's Skills library, read only. The instructions show in
   the Library's reader, so they are sanitized, charts and forms stay off, and
   a Mermaid diagram draws in the sandboxed frame. A skill has no page record
   and no writer, so the view has no tray: no highlight, note or send, and no
   Copy address. Cowork's Skills library edits a skill and keeps its versions,
   so the view has no Edit of its own. A Factory built-in the user can adapt
   offers Adapt instead, which opens the Skills library's Adapt dialog. */
export function FactorySkillView({ label, onBack, onEditInSkillsLibrary, titleId }: FactorySkillViewProps) {
  const { t } = useTranslation('factorySkills');
  const fallbackId = useId();
  const headingId = titleId ?? fallbackId;
  const { skills, catalogueStatus, reload } = useSkills();
  const skill = skills?.find((entry) => entry.label === label)
    ?? skills?.find((entry) => entry.isBuiltin && entry.label === `${FACTORY_PREFIX}${label}`);
  const displayName = skill?.isBuiltin ? builtinSkillName(skill.label) : label;
  // The list keeps its last good answer through a failed refresh, so a skill
  // it still holds shows; only a skill it can't vouch for waits or fails.
  const state = skill ? 'found'
    : catalogueStatus === 'error' ? 'failed'
      : catalogueStatus === 'loaded' ? 'missing'
        : 'loading';
  const instructions = skill?.declarative?.trim() ? skill.declarative : '';
  const readOnlyBuiltin = skill?.isBuiltin && skill.capabilities?.canEdit !== true;
  const canAdapt = canAdaptSkill(skill);

  return (
    <article aria-labelledby={headingId} className="mx-auto flex w-full max-w-[720px] flex-col gap-3.5 px-8 pb-10 pt-6">
      <button type="button" onClick={onBack}
        className="inline-flex w-fit cursor-pointer items-center gap-1 border-0 bg-transparent p-0 font-body text-[12.5px] text-ink-3 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent">
        {Ico.chevLeft(14)}
        {t('view.back')}
      </button>
      <div className="flex flex-wrap items-center gap-2.5 text-[12.5px] text-ink-3">
        <Badge variant="default" size="md">{t('view.kind')}</Badge>
        <span>{t('view.source', { skill: displayName })}</span>
      </div>
      <h1 id={headingId} className="m-0 break-words text-[24px] font-semibold leading-[1.3] tracking-[-0.01em] text-ink">{displayName}</h1>
      {state === 'found' && <>
        <div className="flex flex-wrap items-center gap-2.5 rounded-[9px] border border-solid border-line-2 bg-surface-2 px-3 py-2 text-[12.5px] text-ink-2"
          data-testid="skill-read-only">
          <span className="min-w-0 flex-[1_1_16rem]">
            {canAdapt ? t('view.adaptNote')
              : readOnlyBuiltin ? t('library:skills.readOnly.builtin') : t('view.readOnly')}
          </span>
          {canAdapt
            ? <Button size="sm" variant="default" onClick={() => onEditInSkillsLibrary(skill?.label ?? label, { adapt: true })}>
              {t('view.adapt')}
            </Button>
            : <Button size="sm" variant="default" onClick={() => onEditInSkillsLibrary(skill?.label ?? label)}>
              {readOnlyBuiltin ? t('code:projectSkills.openSkills') : t('view.edit')}
            </Button>}
        </div>
        {/* A section like the instructions' own, in the reader's heading and
            paragraph styles, outside the reader so it carries no `doc-` id. */}
        {skill?.description && <section>
          <h2 className="s-h3 mb-2 mt-5 text-ink">{t('view.whatItDoes')}</h2>
          <p className="m-0 select-text font-body text-body text-ink-2">{skill.description}</p>
        </section>}
        {instructions
          ? <div className="select-text" data-testid="skill-instructions">
            <MarkdownContent text={instructions} id={`factory-skill-${label}`} complete reader />
          </div>
          : <p className="m-0 text-[13.5px] text-ink-3">{t('view.noInstructions')}</p>}
      </>}
      {state === 'loading' && <p role="status" className="m-0 text-[13.5px] text-ink-3">{t('view.loading')}</p>}
      {state === 'missing' && <Alert>{t('view.notFound', { skill: label })}</Alert>}
      {state === 'failed' && <Alert variant="danger" role="alert"
        actions={<Button size="sm" variant="subtle" onClick={() => { void reload(); }}>{t('view.retry')}</Button>}>
        {t('view.loadFailed')}
      </Alert>}
    </article>
  );
}

export interface FactorySkillDialogProps extends Omit<FactorySkillViewProps, 'titleId'> {
  onClose: () => void;
}

/* Factory's read-only skill view, opened from Project settings: a
   reader-sized dialog that takes the place of Project settings while it
   shows, as the provider in FactoryProjectSettings arranges. */
export function FactorySkillDialog({ onClose, ...view }: FactorySkillDialogProps) {
  const titleId = useId();
  return (
    <Modal open onClose={onClose} size="lg" labelledBy={titleId}>
      <ModalHeader onClose={onClose} />
      <ModalBody padding="0" background="var(--bg)">
        <FactorySkillView {...view} titleId={titleId} />
      </ModalBody>
    </Modal>
  );
}
