// `<SkillModal>`: Add a Skill / Edit Skill on the Skills page: the label,
// description and instructions on the left; the project and, where sharing
// exists, who can use it on the right. Saving the skill and then applying
// its audience (sharing inside the org) or its "Who can use it" choice both
// happen here; SkillsView only opens it and reacts to the result.
//
// With `adapt` it is the Adapt editor for the Factory built-in in `initial`,
// or with `adaptTeamItemId` too, for that team library item's skill, whose
// name and whole text `initial` carries: the name and description stay
// theirs, only the instructions change, and Save makes the user's own
// version through the adapt route.
// A thin version, made here or edited later, keeps cowork-server's thin
// rule (thinBodyProblem): Save waits until the body meets it, and says why.

import { useId, useState } from 'react';
import { projectLabel } from '../lib/projectLabel';
import Ico from './Icons';
import { Alert, Button, Checkbox, Field, Select, Input, Textarea } from './ui';
import { Modal, ModalHeader, ModalBody, ModalFooter } from './ui/Modal';
import { SkillAudienceEditor } from './share/SkillShareDialog';
import { FactorySkillReferences, skillReferenceFields, storedFactoryFields } from './FactorySkillReferences';
import { AudienceList } from './RecipientRows';
import { adaptSkillAndSync, saveSkillAndSync, setSkillAccessAndSync, setSkillSharingAndSync } from '../lib/skillsStore';
import {
  adaptationOrigin, adaptRefusalKey, adaptStartBody, builtinSkillName, thinBodyProblem,
} from '../lib/skillAdaptContract';
import {
  alwaysOnBadgeHint,
  PRIVATE_ACCESS,
  canChangeSkillAudience,
  canEditSkill,
  isOrgSharingOn,
  isPrivateAccess,
  sameSkillAccessPayload,
  skillAccess,
  skillAccessPayload,
} from '../lib/orgSharing';
import { canUseSharedResource } from '../lib/sharedResourceAccess';
import {
  skillSharingCreateHint,
  skillSharingLabel,
  skillSharingOptions,
  SKILL_SHARING_PRIVATE,
  canShareSkill,
  isOwnSharedSkill,
  sharedFromValue,
  sharingValue,
} from '../lib/skillSharing';
import { refusedStepsReasonKey, takesStageSteps } from '../factory/skills/skillDependencies';
import { useTranslation } from '../../lib/i18n';

// Sentinel for the "All projects" choice in the Project <Select>. It must
// be a non-empty string: Base UI's <Select.Value> treats an empty-string value
// as "nothing selected" and shows the placeholder, so an option with value ''
// would render as the "Select…" placeholder on the closed control even though
// its item still carries a checkmark. This value never reaches
// storage: `submit` maps it back to an empty `projects` array, and it can't
// collide with a real project name.
const ALL_PROJECTS = '__all_projects__';

/* The text fields' look, shared with the Upload modal. */
export const skillFieldStyle = {
  width: '100%',
  border: '1px solid var(--border-01)',
  borderRadius: 8,
  padding: 8,
  fontSize: 13,
  outline: 'none',
  background: 'var(--surface)',
  color: 'var(--ink)',
  fontFamily: 'var(--font-body)',
  resize: 'vertical',
  boxSizing: 'border-box',
};

// Wide enough for the form beside a ~300px settings column; capped to the
// window so a narrow one stacks the two (see the 720px breakpoint below).
const SKILL_MODAL_WIDTH = 'min(960px, 94vw)';
const SKILL_MODAL_HEIGHT = 'min(680px, 88vh)';

/* `adapt` is null, or the form ('thin' | 'copy') the Adapt dialog picked for
   the built-in in `initial`. `adaptTeamItemId` is the team library item the
   adapt is of, or null for a built-in. `finalFocus` is where focus goes when
   the dialog closes (Modal's finalFocus). `onOpenKind` opens a kind of
   work's page in Settings, or is null where there is none. */
export function SkillModal({ open, onClose, onSaved, onError, onPartialSave, initial = null, adapt = null, adaptTeamItemId = null, projects = [], canShare = false, capabilities = null, orgName = null, finalFocus, factoryReferences = false, supportsStageSteps = false, onOpenKind = null }) {
  const { t } = useTranslation('library');
  const isEdit = initial !== null;
  const isAdapt = isEdit && adapt !== null;
  /* A thin version: the Adapt editor's thin form, or an edit of the user's
     own thin version of a built-in or a team's skill. */
  const isThin = isAdapt ? adapt === 'thin' : initial?.adaptation?.form === 'thin';
  /* What the version follows, which names its thin header. */
  const origin = isAdapt ? (adaptTeamItemId ? 'team' : 'built-in') : adaptationOrigin(initial?.adaptation?.adaptedFrom);
  const editorHintId = useId();
  const thinProblemId = useId();
  const [draft, setDraft] = useState({ label: '', description: '', declarative: '', project: ALL_PROJECTS, sharing: SKILL_SHARING_PRIVATE });
  const [busy, setBusy] = useState(false);
  const [referenceEdits, setReferenceEdits] = useState({});
  const [referenceErrors, setReferenceErrors] = useState({});
  const [stepsEdit, setStepsEdit] = useState(undefined);
  // Why the sidecar refused the step declaration on the last save, or ''.
  const [stepsError, setStepsError] = useState('');
  // A skill that already stores a declaration shows it whatever its name, so the user can clear it.
  const canEditSteps = supportsStageSteps && (takesStageSteps(draft.label) || (!isAdapt && initial?.factorySteps != null))
    && (isAdapt || !isEdit || canUseSharedResource(initial, 'canEdit'));
  // A new skill's name can take the field away, and its refusal with it.
  const stepsProblem = canEditSteps ? stepsError : '';
  const storedSteps = isAdapt && isThin ? null : initial?.factorySteps ?? null;
  /* The declaration that "Use inherited steps" stands for, where this form holds it: a thin version stores none, and
     the skill it starts from is `initial`. */
  const inheritedSteps = isAdapt && isThin ? initial.factorySteps ?? null : null;
  const steps = stepsEdit === undefined ? storedSteps : stepsEdit;
  const stepsChange = canEditSteps && stepsEdit !== undefined && stepsEdit !== storedSteps
    ? { factorySteps: stepsEdit } : {};
  const references = factoryReferences && !isAdapt && (!isEdit || canUseSharedResource(initial, 'canEdit'))
    ? skillReferenceFields(initial, draft.label, referenceEdits) : null;
  const invalidReferences = references && (references.requiresInvalid || references.rows.some(row => row.invalid)
    || referenceErrors.factoryAgents || referenceErrors.factoryRequires);
  /* Sharing inside the org: both a create and an edit show who can use the
     skill with the Share dialog's audience controls, and apply the answer
     through PUT /skills/{slug}/sharing once the skill is saved: a create's
     when it isn't Only me, an edit's only when it changed. An edit opens at
     the skill's audience, and only someone the Share dialog would let
     change it (its owner or an admin) may; anyone else reads it. */
  const asksAudience = isOrgSharingOn(capabilities);
  const canChangeAudience = !isEdit || canChangeSkillAudience(initial);
  const editsAudience = asksAudience && canChangeAudience;
  const savedAccess = isEdit ? skillAccess(initial) : PRIVATE_ACCESS;
  const [access, setAccess] = useState(PRIVATE_ACCESS);
  // Set once the skill is saved but sharing it failed: the button then
  // retries only the sharing, never a second create or save.
  const [retrySlug, setRetrySlug] = useState(null);
  const [inlineError, setInlineError] = useState('');
  /* Who can use the skill: a create asks where the list grants sharing, the
     creator's own edit where this skill's own capabilities do. A create sends
     the answer as `shared`; an edit applies a changed choice through the
     sharing route after the save, and surfaces its refusal. Sharing in
     MindsHub mode replaces this select. */
  const asksSharing = !asksAudience && (isEdit ? canShareSkill(initial) : canShare);

  // Starts false, so a modal that mounts open seeds on its first render too.
  const [wasOpen, setWasOpen] = useState(false);
  if (wasOpen !== open) {
    setWasOpen(open);
    if (open) {
      if (initial && adapt) {
        setDraft({ label: builtinSkillName(initial.label), description: initial.description || '', declarative: adaptStartBody(adapt, initial, origin), project: ALL_PROJECTS, sharing: SKILL_SHARING_PRIVATE });
      } else if (initial) {
        setDraft({ label: initial.label || '', description: initial.description || '', declarative: initial.declarative || '', project: initial.projects?.[0] || ALL_PROJECTS, sharing: sharingValue(initial) });
      } else {
        setDraft({ label: '', description: '', declarative: '', project: ALL_PROJECTS, sharing: SKILL_SHARING_PRIVATE });
      }
      setAccess(initial ? skillAccess(initial) : PRIVATE_ACCESS);
      setRetrySlug(null);
      setInlineError('');
      setReferenceEdits({});
      setStepsEdit(undefined);
      setStepsError('');
      setReferenceErrors({});
    }
  }

  const setField = (key, value) =>
    setDraft((prev) => ({ ...prev, [key]: value }));
  /* The Factory settings the version holds once saved. Kinds of work writes a
     thin version of a kind's skill that holds only those. */
  const savedSettings = { ...(!isAdapt && storedFactoryFields(initial)), ...references?.changes, ...stepsChange };
  const thinProblem = isThin ? thinBodyProblem(draft.declarative, origin, {
    changesSettings: Object.values(savedSettings).some(value => value != null),
  }) : null;
  /* The kind's page takes the form's place, so its link waits while the form
     holds a change that Save hasn't taken. */
  const edited = isEdit && (draft.declarative !== (initial.declarative || '') || draft.description !== (initial.description || '')
    || draft.project !== (initial.projects?.[0] || ALL_PROJECTS) || draft.sharing !== sharingValue(initial)
    || stepsEdit !== undefined || Object.keys(referenceEdits).length > 0
    || JSON.stringify(access) !== JSON.stringify(savedAccess));

  const handleClose = () => {
    onClose();
  };

  /* Why the sidecar refused the step declaration, or '' for any other failure. A reason this build doesn't know reads
     as the general line. */
  const refusedSteps = err => {
    if (!canEditSteps || err?.status !== 422 || !Array.isArray(err.body?.detail)) return '';
    const issue = err.body.detail.find(row => row?.loc?.[1] === 'factorySteps');
    if (!issue) return '';
    const reason = refusedStepsReasonKey(issue.type);
    return reason ? t(reason, { ns: 'factorySkills' }) : t('skillModal.factory.invalidSteps');
  };

  /* The user's own version of the built-in or the team's skill, under its
     name; the adapt route takes the form, instructions, step declaration and
     team item. Each refusal of a team skill's adaptation
     (ADAPT_REFUSAL_STATUSES) reads as its own sentence. A built-in's
     refusal keeps the sidecar's sentence: its name-taken 409 shares the
     code, and the team sentence would name the team's skill. */
  const submitAdapt = async () => {
    if (!draft.declarative.trim()) return;
    setBusy(true);
    try {
      const saved = await adaptSkillAndSync(initial.label, {
        form: adapt, declarative: draft.declarative, ...stepsChange, ...(adaptTeamItemId ? { teamItemId: adaptTeamItemId } : {}),
      });
      handleClose();
      await onSaved(saved, { adapted: true });
    } catch (err) {
      const refused = refusedSteps(err);
      if (refused) {
        setStepsError(refused);
        return;
      }
      const refusal = adaptTeamItemId ? adaptRefusalKey(err?.code ?? err?.header_code, err?.status) : null;
      onError?.(refusal ? t(refusal, { name: draft.label }) : err?.message || t('skillCard.saveFailed'));
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    if (thinProblem || invalidReferences || stepsProblem) return;
    if (isAdapt) {
      await submitAdapt();
      return;
    }
    if (isEdit && !canUseSharedResource(initial, 'canEdit')) {
      onError?.(t('skillModal.noEditPermission'));
      return;
    }
    const label = isEdit ? initial.label : draft.label.trim();
    if (!label || !draft.declarative.trim()) return;
    const shareAfterSave = editsAudience && (isEdit
      ? !sameSkillAccessPayload(skillAccessPayload(access), skillAccessPayload(savedAccess))
      : !isPrivateAccess(access));
    setBusy(true);
    setInlineError('');
    /* The skill is saved; sharing it is the only thing left. A refusal keeps
       the dialog open with the reason, since the skill is already saved. */
    const shareSaved = async (slug, saved) => {
      try {
        await setSkillAccessAndSync(slug, skillAccessPayload(access));
      } catch (err) {
        const reason = err?.message || t('skillModal.unknownError');
        setRetrySlug(slug);
        setInlineError(isEdit
          ? t('skillModal.shareUpdateFailed', { reason })
          : t('skillModal.shareCreateFailed', { reason }));
        await onPartialSave?.(saved);
        return false;
      }
      handleClose();
      await onSaved(saved, isEdit ? { updatedSharing: true } : { sharedWithAudience: true });
      return true;
    };
    if (retrySlug) {
      try {
        await shareSaved(retrySlug, { label, slug: retrySlug });
      } finally {
        setBusy(false);
      }
      return;
    }
    try {
      const scopedProject = draft.project && draft.project !== ALL_PROJECTS ? [draft.project] : [];
      const payload = { label, description: draft.description, declarative: draft.declarative, ...references?.changes, ...stepsChange };
      if (!isEdit || draft.project !== (initial.projects?.[0] || ALL_PROJECTS)) payload.projects = scopedProject;
      const sharedChoice = sharedFromValue(draft.sharing);
      /* A create sends the sharing choice inline. The edit PUT never carries
         it, so an edit applies a changed choice through the sharing route. */
      if (asksSharing && !isEdit) payload.shared = sharedChoice;
      const sharingChanged = isEdit && asksSharing && draft.sharing !== sharingValue(initial);
      const saved = await saveSkillAndSync(payload, isEdit);
      if (shareAfterSave) {
        // An edit's slug is the skill's own; a create's is the server's answer.
        const slug = isEdit ? (initial.slug || label) : (saved?.slug || saved?.label || label);
        await shareSaved(slug, saved ?? { label });
        return;
      }
      if (sharingChanged) await setSkillSharingAndSync(label, sharedChoice);
      handleClose();
      await onSaved(saved, {
        shared: (!isEdit && payload.shared === true) || (sharingChanged && sharedChoice),
        stoppedSharing: sharingChanged && !sharedChoice,
      });
    } catch (err) {
      const errors = {};
      if (references && err?.status === 422 && Array.isArray(err.body?.detail)) {
        for (const issue of err.body.detail) {
          const field = issue?.loc?.[1];
          if (field === 'factoryRequires' || (field === 'factoryAgents' && references.rows.length)) errors[field] = true;
        }
      }
      if (Object.keys(errors).length) setReferenceErrors(errors);
      const refused = refusedSteps(err);
      if (refused) setStepsError(refused);
      else if (!Object.keys(errors).length) onError?.(err?.message || t('skillCard.saveFailed'));
    } finally {
      setBusy(false);
    }
  };

  const canSubmit = draft.label.trim() && draft.declarative.trim() && !busy && !thinProblem && !invalidReferences && !stepsProblem;
  const describedBy = [(isThin || isAdapt) && editorHintId, thinProblem && thinProblemId].filter(Boolean).join(' ') || undefined;

  return (
    <Modal
      open={open}
      onClose={handleClose}
      width={SKILL_MODAL_WIDTH}
      height={SKILL_MODAL_HEIGHT}
      labelledBy="skill-modal-title"
      dismissible={!busy}
      finalFocus={finalFocus}
    >
      <ModalHeader
        id="skill-modal-title"
        title={isAdapt ? t('skills.adapt.title', { name: builtinSkillName(initial.label) })
          : isEdit ? t('skillModal.editTitle') : t('skillModal.addTitle')}
        onClose={handleClose}
      />
      {/* Two columns on a wide window: what the skill says on the left, where
          it applies and who can use it on the right. Below 720px they stack,
          main first, and the body scrolls as one. */}
      <ModalBody padding="0">
        <div className="flex flex-col min-[720px]:h-full min-[720px]:min-h-0 min-[720px]:flex-row">
          <div
            data-testid="skill-modal-main"
            className="flex min-w-0 flex-col gap-3 p-5 min-[720px]:min-h-0 min-[720px]:flex-1 min-[720px]:overflow-y-auto"
          >
            {isEdit && !isAdapt && isOwnSharedSkill(initial) && (
              <p className="m-0 text-sm text-ink-3" role="note">{t('skillModal.ownSharedChangeNote')}</p>
            )}
            <Field label={t('skillModal.label')}>
              <Input
                aria-label={t('skillModal.label')}
                value={draft.label}
                onChange={(v) => setField('label', v)}
                placeholder="weekly-status-report"
                readOnly={isEdit}
                style={{ ...skillFieldStyle, height: 34, resize: 'none', ...(isEdit && { opacity: 0.5, cursor: 'default' }) }}
                autoFocus={!isEdit}
              />
            </Field>
            <Field label={t('skillModal.description')}>
              <Textarea
                aria-label={t('skillModal.description')}
                value={draft.description}
                onChange={(v) => setField('description', v)}
                placeholder={t('skillModal.descriptionPlaceholder')}
                readOnly={isAdapt}
                style={{ ...skillFieldStyle, height: 80, ...(isAdapt && { opacity: 0.5, cursor: 'default' }) }}
              />
            </Field>
            {(isThin || isAdapt) && (
              <p id={editorHintId} className="m-0 text-[12px] text-ink-3" role="note">
                {isThin ? (
                  <>{t('skills.adapt.editorThinHint.before')}<code className="font-mono">code</code>{t('skills.adapt.editorThinHint.after')}</>
                ) : t(origin === 'team' ? 'skills.adapt.team.editorCopyHint' : 'skills.adapt.editorCopyHint')}
              </p>
            )}
            {/* Instructions take whatever height the column has left, and never less than their own, so the column scrolls
                instead of drawing them over the field below. */}
            <Field label={t('skillDetail.instructions')} className="min-[720px]:flex-[1_0_auto]">
              <Textarea
                aria-label={t('skillDetail.instructions')}
                value={draft.declarative}
                onChange={(v) => setField('declarative', v)}
                placeholder={t('skillModal.instructionsPlaceholder')}
                aria-describedby={describedBy}
                className="min-[720px]:flex-1"
                style={{ ...skillFieldStyle, minHeight: 198, fontFamily: 'var(--font-mono)', fontSize: 12.5 }}
              />
            </Field>
            {canEditSteps && <div className="flex flex-col gap-1.5">
              <Field label={t('skillModal.factory.steps')}
                help={<>{t('skillModal.factory.stepsHelp')}{steps?.trim() === '' && ' ' + t('skillModal.factory.stepsEmpty')}</>}
                error={stepsProblem}>
                <Input value={steps ?? ''} disabled={steps === null} placeholder="design: Design (stop)"
                  onChange={value => { setStepsEdit(value); setStepsError(''); }}
                  style={{ ...skillFieldStyle, height: 34, fontFamily: 'var(--font-mono)' }} />
              </Field>
              <label className="flex items-center gap-2 text-xs text-ink-3">
                <Checkbox checked={steps === null} onCheckedChange={inherit => {
                  setStepsEdit(inherit ? null : storedSteps ?? inheritedSteps ?? '');
                  setStepsError('');
                }} />
                {t('skillModal.factory.inheritSteps')}
              </label>
            </div>}
            {thinProblem && (
              <p id={thinProblemId} className="m-0 text-[12px] text-danger-text">
                {t(thinProblem !== 'missing_header' ? 'skills.adapt.thinNothingAfterHeader'
                  : origin === 'team' ? 'skills.adapt.team.thinHeaderMissing' : 'skills.adapt.thinHeaderMissing')}
              </p>
            )}
            {inlineError && <Alert variant="danger">{inlineError}</Alert>}
          </div>
          {/* An adapted skill keeps the built-in's reach, so it asks neither
              where it applies nor who can use it. */}
          {!isAdapt && <aside
            aria-label={t('skillModal.settings')}
            className="flex flex-col gap-3 border-0 border-t border-solid border-line p-5 min-[720px]:w-[300px] min-[720px]:shrink-0 min-[720px]:overflow-y-auto min-[720px]:border-l min-[720px]:border-t-0"
          >
            <Field label={t('skillDetail.project')}>
              <Select
                ariaLabel={t('skillDetail.project')}
                value={draft.project}
                onValueChange={(v) => setField('project', v)}
                style={{ ...skillFieldStyle, height: 34 }}
                options={[
                  // The global scope is a mode, not a project; set it apart from
                  // the real projects (which map 1:1 to the projects page) with a
                  // leading icon and a divider.
                  { value: ALL_PROJECTS, label: t('skillDetail.allProjects'), icon: Ico.globe(14) },
                  { separator: true },
                  // value stays the slug -- it is what `submit` persists into
                  // `skill.projects`. Only the label is for reading.
                  ...projects.map((p) => ({ value: p.name, label: projectLabel(p) })),
                ]}
              />
            </Field>
            {asksAudience && (
              <Field label={skillSharingLabel()} help={canChangeAudience ? undefined : t('skillModal.ownerOnlyHint')}>
                <div role="group" aria-label={skillSharingLabel()} className="min-w-0">
                  {canChangeAudience ? (
                    <SkillAudienceEditor
                      value={access}
                      onChange={setAccess}
                      capabilities={capabilities}
                      orgName={orgName}
                      // The creator can always edit their own new skill.
                      canEdit={!isEdit || canEditSkill(initial)}
                      owner={isEdit ? initial?.owner : null}
                    />
                  ) : (
                    <div className="flex min-w-0 flex-col gap-2" data-testid="skill-audience-read-only">
                      <AudienceList
                        orgAllowed={savedAccess.orgAllowed}
                        teamIds={savedAccess.allowedTeamIds}
                        userIds={savedAccess.allowedUserIds}
                        orgName={orgName}
                        label={skillSharingLabel()}
                      />
                      {savedAccess.alwaysOn && (
                        <span className="font-body text-sm text-ink-3">{alwaysOnBadgeHint()}</span>
                      )}
                    </div>
                  )}
                </div>
              </Field>
            )}
            {asksSharing && (
              <Field label={skillSharingLabel()} help={isEdit ? undefined : skillSharingCreateHint()}>
                <Select
                  ariaLabel={skillSharingLabel()}
                  value={draft.sharing}
                  onValueChange={(v) => setField('sharing', v)}
                  style={{ ...skillFieldStyle, height: 34 }}
                  options={skillSharingOptions()}
                />
              </Field>
            )}
            {references && <FactorySkillReferences fields={references} inputStyle={skillFieldStyle} serverErrors={referenceErrors}
              kindLinkDisabled={busy || edited} onOpenKind={isEdit && onOpenKind ? kind => { handleClose(); onOpenKind(kind); } : null}
              onChange={(field, value) => {
                setReferenceEdits(previous => ({ ...previous, [field]: value }));
                setReferenceErrors(previous => ({ ...previous, [field === 'factoryRequires' ? field : 'factoryAgents']: false }));
              }} />}
          </aside>}
        </div>
      </ModalBody>
      <ModalFooter cancel={<Button variant="subtle" onClick={handleClose} disabled={busy}>{t('skillModal.cancel')}</Button>}>
        <Button variant="primary" disabled={!canSubmit} onClick={submit}>
          {!isEdit && !busy && Ico.plus(14)}
          {busy ? t('skillCard.saving') : retrySlug ? t('skillModal.retrySharing') : isEdit ? t('skillModal.save') : t('skillModal.create')}
        </Button>
      </ModalFooter>
    </Modal>
  );
}

export default SkillModal;
