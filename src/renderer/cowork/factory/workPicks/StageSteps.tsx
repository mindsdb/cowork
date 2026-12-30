import { useEffect, useEffectEvent, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Hourglass, Lock, Plus } from 'lucide-react';
import type { KindStage, KindStageStep, StageStepWrite } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { Field } from '../../components/ui/Field';
import { Icon } from '../../components/ui/Icon';
import { Input } from '../../components/ui/Input';
import Switch from '../../components/ui/Switch';
import {
  approvalOf, canEditStep, canRemoveStep, isFactoryStep, withStepAdded, withStepChanged, withStepRemoved, type StepDraft,
} from './stepEdits';

/* The sidecar's limit on a step's label (StageStepWrite). */
const LABEL_MAX = 80;

/* Factory's own steps that run only where Linear and the work item call for
   them, with the words that say when. */
const STEP_CONDITIONS: Readonly<Record<string, string>> = { create_ticket: 'kindPages.onlyWithLinear' };

function StepEditor({ initial, factoryStep, busy, error, onSave, onRemove, onCancel }: {
  initial: StepDraft;
  /* One of Factory's steps, which never waits for the person's own stop. */
  factoryStep: boolean;
  busy: boolean;
  error: string | null;
  onSave: (draft: StepDraft) => void;
  /* Null for a new step and for one that can't go. */
  onRemove: (() => void) | null;
  onCancel: () => void;
}) {
  const { t } = useTranslation('factory');
  const [label, setLabel] = useState(initial.label);
  const [waits, setWaits] = useState(initial.waits);
  const waitId = useId();
  const ready = label.trim().length > 0 && !busy;
  const form = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  /* Escape leaves the editor, not the Settings dialog it sits in. */
  const onEscape = useEffectEvent((event: globalThis.KeyboardEvent) => {
    if (event.key !== 'Escape' || event.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    if (!busy) onCancel();
  });
  useEffect(() => {
    field.current?.focus();
    const editor = form.current;
    const listener = (event: globalThis.KeyboardEvent) => onEscape(event);
    editor?.addEventListener('keydown', listener);
    return () => editor?.removeEventListener('keydown', listener);
  }, []);
  function saveOnEnter(event: KeyboardEvent) {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (ready) onSave({ label, waits });
  }
  return <div ref={form} className="kind-step-form" role="group" aria-label={t('kindPages.stepEditor')}>
    <Field label={t('kindPages.label')} error={error ? t(error) : undefined}>
      <Input ref={field} value={label} maxLength={LABEL_MAX} onChange={setLabel} onKeyDown={saveOnEnter} />
    </Field>
    {!factoryStep && <div className="kind-step-form__wait">
      <Switch size="sm" checked={waits} onCheckedChange={setWaits} aria-labelledby={waitId} />
      <span id={waitId}>{t('kindPages.needsApprovalSwitch')}</span>
    </div>}
    <div className="kind-step-form__actions">
      {onRemove && <Button size="sm" variant="danger" disabled={busy} onClick={onRemove}>{t('kindPages.remove')}</Button>}
      <span />
      <Button size="sm" variant="subtle" disabled={busy} onClick={onCancel}>{t('workPicks.cancel')}</Button>
      <Button size="sm" variant="primary" disabled={!ready} onClick={() => onSave({ label, waits })}>{t('workPicks.save')}</Button>
    </div>
  </div>;
}

/* What the list has open: a new step at a place, or one of the steps. */
type Editing = { readonly slot: number } | { readonly id: string };

export interface StageStepsProps {
  stage: KindStage;
  /* The stage's name, for the list's own. */
  name: string;
  /* The kind can't be changed here, such as one the organization manages. */
  locked: boolean;
  busy: boolean;
  /* The failed save's sentence, as a catalog key. */
  error: string | null;
  /* Answers whether the save went through. */
  onSave: (steps: readonly StageStepWrite[]) => Promise<boolean>;
  /* The editor opened or closed, so an earlier save's error goes. */
  onEdit: () => void;
}

/* A stage's steps in order. "Add a step" stands at each place one can go. */
export function StageSteps({ stage, name, locked, busy, error, onSave, onEdit }: StageStepsProps) {
  const { t } = useTranslation('factory');
  const { t: inbox } = useTranslation('factoryInbox');
  const [editing, setEditing] = useState<Editing | null>(null);
  const open = locked ? null : editing;
  const factoryName = (id: string) => inbox('steps.' + id);
  function edit(next: Editing | null) {
    setEditing(next);
    onEdit();
  }
  async function save(steps: readonly StageStepWrite[]) {
    if (await onSave(steps)) setEditing(null);
  }
  function editor(props: Pick<Parameters<typeof StepEditor>[0], 'initial' | 'factoryStep' | 'onSave' | 'onRemove'>) {
    return <StepEditor {...props} busy={busy} error={error} onCancel={() => edit(null)} />;
  }
  function row(step: KindStageStep, index: number): ReactNode {
    const label = step.label ?? factoryName(step.id);
    if (open && 'id' in open && open.id === step.id) {
      return <li key={step.id}>{editor({
        initial: { label, waits: step.kind === 'stop' }, factoryStep: isFactoryStep(stage, step),
        onSave: draft => void save(withStepChanged(stage, step.id, draft, factoryName(step.id))),
        onRemove: canRemoveStep(stage, step) ? () => void save(withStepRemoved(stage, step.id)) : null,
      })}</li>;
    }
    const approval = approvalOf(stage, step);
    const condition = isFactoryStep(stage, step) ? STEP_CONDITIONS[step.id] : undefined;
    return <li key={step.id} className="kind-step">
      <span className="kind-step__number" aria-hidden>{index + 1}</span>
      <span className="kind-step__text">
        <span>{label}</span>
        {approval && <span className="kind-step__note"><Icon of={Hourglass} size={12} />
          {t(approval === 'person' ? 'kindPages.needsApproval' : 'kindPages.needsApprovalOrAuto')}</span>}
        {condition && <span className="kind-step__note">{t(condition)}</span>}
      </span>
      {!locked && canEditStep(stage, step)
        ? <Button size="xs" variant="subtle" disabled={busy} aria-label={t('kindPages.editStep', { step: label })}
          onClick={() => edit({ id: step.id })}>{t('kindPages.edit')}</Button>
        : <span className="kind-step__lock" role="img"
          aria-label={t(isFactoryStep(stage, step) ? 'kindPages.factoryStep' : 'kindPages.lockedStep')}><Icon of={Lock} size={12} /></span>}
    </li>;
  }
  function place(slot: number): ReactNode {
    if (locked || !stage.slots.includes(slot)) return null;
    if (open && 'slot' in open && open.slot === slot) {
      return <li key={'slot-' + slot}>{editor({
        initial: { label: '', waits: false }, factoryStep: false, onRemove: null,
        onSave: draft => void save(withStepAdded(stage, slot, draft)),
      })}</li>;
    }
    const next = stage.steps[slot];
    return <li key={'slot-' + slot} className="kind-step-add">
      <Button size="xs" variant="subtle" disabled={busy} onClick={() => edit({ slot })}
        aria-label={next ? t('kindPages.addStepBefore', { step: next.label ?? factoryName(next.id) }) : undefined}>
        <Icon of={Plus} size={12} />{t('kindPages.addStep')}</Button>
    </li>;
  }
  return <ol className="kind-steps" aria-label={t('kindPages.stepsOf', { stage: name })}>
    {stage.steps.flatMap((step, index) => [place(index), row(step, index)])}
    {place(stage.steps.length)}
  </ol>;
}
