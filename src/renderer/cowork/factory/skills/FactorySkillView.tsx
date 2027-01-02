import { useId, useRef, type ReactNode } from 'react';

import type { SkillLayerState } from '../../../../shared/factory-contract';
import Ico from '../../components/Icons';
import { MarkdownContent } from '../../components/markdown/MarkdownContent';
import Alert from '../../components/ui/Alert';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import { Modal, ModalBody, ModalHeader } from '../../components/ui/Modal';
import { builtinSkillName, canAdaptSkill, FACTORY_PREFIX } from '../../lib/skillAdaptContract';
import { useSkills } from '../../lib/skillsStore';
import { useTranslation } from '../../../lib/i18n';
import { answerFor, readerSourceLine, skillState } from './skillLayerLabels';
import type { SkillsLibraryRequestOptions } from './skillsLibraryRequest';
import { useSkillLayers } from './useSkillLayers';
import { useTeamSkillDocument } from './useTeamSkillDocument';

export interface FactorySkillViewProps {
  /** The resource label selected in Cowork's Skills library or Project
   *  settings, or a Factory skill's bare name. */
  label: string;
  /** The Project whose winning layer the source line names, as the skill
   *  layer read (useSkillLayers) answers it; null, the default, names the
   *  one a new Project gets. Without that read, the line is today's. */
  projectId?: string | null;
  /** Returns to the Project settings the skill was opened from; without it
   *  the view has no back link. */
  onBack?: () => void;
  /** Opens this skill in Cowork's Skills library, where it is edited, or
   *  adapted when `adapt` asks. */
  onEditInSkillsLibrary: (label: string, options?: SkillsLibraryRequestOptions) => void;
  /** The title's id, so a dialog around the view can name itself by it. */
  titleId?: string;
}

type TeamLayerState = Extract<SkillLayerState, { layer: 'team' }>;

/* The note's box, in the read-only note's look. */
function NoteBox({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-2.5 rounded-[9px] border border-solid border-line-2 bg-surface-2 px-3 py-2 text-[12.5px] text-ink-2"
      data-testid="skill-read-only">
      {children}
    </div>
  );
}

/* The skill's description and instructions, in the reader. */
function SkillText({ label, description, instructions }: { label: string; description: string; instructions: string }) {
  const { t } = useTranslation('factorySkills');
  return <>
    {/* A section like the instructions' own, in the reader's heading and
        paragraph styles, outside the reader so it carries no `doc-` id. */}
    {description && <section>
      <h2 className="s-h3 mb-2 mt-5 text-ink">{t('view.whatItDoes')}</h2>
      <p className="m-0 select-text font-body text-body text-ink-2">{description}</p>
    </section>}
    {instructions.trim()
      ? <div className="select-text" data-testid="skill-instructions">
        <MarkdownContent text={instructions} id={`factory-skill-${label}`} complete reader />
      </div>
      : <p className="m-0 text-[13.5px] text-ink-3">{t('view.noInstructions')}</p>}
  </>;
}

/* A team Git source's skill, which Cowork's Skills library doesn't hold: the
   source's own text, read only, since the team edits it in its repository.
   A team skill that can't be read shows only the note; its source line
   already says so. */
function TeamSkillBody({ slug, team, projectId }: { slug: string; team: TeamLayerState; projectId: string | null }) {
  const { t } = useTranslation('factorySkills');
  const { load, retry } = useTeamSkillDocument(team.state === 'resolved' ? { sourceId: team.source_id, slug, projectId } : null);
  return <>
    <NoteBox><span className="min-w-0 flex-[1_1_16rem]">{t('skillLayers.teamReadOnly', { source: team.source_name })}</span></NoteBox>
    {team.state === 'resolved' && <>
      {load.status === 'ready' && <SkillText label={slug} description={load.description} instructions={load.instructions} />}
      {load.status === 'loading' && <p role="status" className="m-0 text-[13.5px] text-ink-3">{t('view.loading')}</p>}
      {load.status === 'failed' && <Alert variant="danger" role="alert"
        actions={<Button size="sm" variant="subtle" onClick={retry}>{t('view.retry')}</Button>}>
        {t('skillLayers.teamLoadFailed', { skill: slug, source: team.source_name })}
      </Alert>}
    </>}
  </>;
}

/* A skill from Cowork's Skills library, read only. The instructions show in
   the Library's reader, so they are sanitized, charts and forms stay off, and
   a Mermaid diagram draws in the sandboxed frame. A skill has no page record
   and no writer, so the view has no tray: no highlight, note or send, and no
   Copy address. Cowork's Skills library edits a skill and keeps its versions,
   so the view has no Edit of its own. A Factory built-in the user can adapt
   offers Adapt instead, which opens the Skills library's Adapt dialog. For a
   Factory skill, the source line names the layer that wins it for the
   Project, and a team skill's text comes from its team source. */
export function FactorySkillView({ label, projectId = null, onBack, onEditInSkillsLibrary, titleId }: FactorySkillViewProps) {
  const { t } = useTranslation('factorySkills');
  const fallbackId = useId();
  const headingId = titleId ?? fallbackId;
  const { load: layers } = useSkillLayers({ projectId, enabled: true });
  const answer = layers.status === 'ready' ? answerFor(layers.layers, projectId) : null;
  /* Null for a label the answer doesn't name, such as a skill that isn't a
     Factory skill or the packaged built-in's prefixed label. */
  const layer = answer ? skillState(answer, label) : null;
  const team = layer?.layer === 'team' ? layer : null;
  const { skills, catalogueStatus, reload } = useSkills();
  const bare = skills?.find((entry) => entry.label === label);
  const packaged = skills?.find((entry) => entry.isBuiltin && entry.label === `${FACTORY_PREFIX}${label}`);
  /* When the built-in wins, a copy of the user's own under the same name
     doesn't reach the Project, so the view shows the packaged built-in. */
  const skill = layer?.layer === 'built_in' && bare && !bare.isBuiltin ? packaged : bare ?? packaged;
  const displayName = !team && skill?.isBuiltin ? builtinSkillName(skill.label) : label;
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
      {onBack && <Button variant="link" className="inline-flex w-fit items-center gap-1" onClick={onBack}>
        {Ico.chevLeft(14)}
        {t('view.back')}
      </Button>}
      <div className="flex flex-wrap items-center gap-2.5 text-[12.5px] text-ink-3">
        <Badge variant="default" size="md">{t('view.kind')}</Badge>
        <span>{layer ? readerSourceLine(label, layer) : t('view.source', { skill: displayName })}</span>
      </div>
      <h1 id={headingId} className="m-0 break-words text-[24px] font-semibold leading-[1.3] tracking-[-0.01em] text-ink">{displayName}</h1>
      {team && <TeamSkillBody slug={label} team={team} projectId={projectId} />}
      {!team && state === 'found' && <>
        <NoteBox>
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
        </NoteBox>
        <SkillText label={label} description={skill?.description ?? ''} instructions={instructions} />
      </>}
      {!team && state === 'loading' && <p role="status" className="m-0 text-[13.5px] text-ink-3">{t('view.loading')}</p>}
      {!team && state === 'missing' && <Alert>{t('view.notFound', { skill: label })}</Alert>}
      {!team && state === 'failed' && <Alert variant="danger" role="alert"
        actions={<Button size="sm" variant="subtle" onClick={() => { void reload(); }}>{t('view.retry')}</Button>}>
        {t('view.loadFailed')}
      </Alert>}
    </article>
  );
}

export interface FactorySkillDialogProps extends Omit<FactorySkillViewProps, 'titleId'> {
  open: boolean;
  onClose: () => void;
}

/* Factory's read-only skill view, opened from Project settings or Settings'
   Kinds of work: a reader-sized dialog that takes the place of Project
   settings while it shows, as the provider in FactoryProjectSettings
   arranges. */
export function FactorySkillDialog({ open, onClose, onBack, ...view }: FactorySkillDialogProps) {
  const titleId = useId();
  /* The Project settings that the back link opens take the focus themselves. */
  const goesBack = useRef(false);
  return (
    <Modal open={open} onClose={onClose} size="lg" labelledBy={titleId} waitsForSignInTab
      finalFocus={onBack && (() => !goesBack.current)}>
      <ModalHeader onClose={onClose} />
      <ModalBody padding="0" background="var(--bg)">
        <FactorySkillView {...view} onBack={onBack && (() => { goesBack.current = true; onBack(); })} titleId={titleId} />
      </ModalBody>
    </Modal>
  );
}
