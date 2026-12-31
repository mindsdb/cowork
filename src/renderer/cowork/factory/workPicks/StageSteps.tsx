import { useEffect, useEffectEvent, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Hourglass, Lock, Plus } from 'lucide-react';
import { STAGE_STEP_LABEL_MAX, type KindStage, type KindStageStep, type StageStepWrite } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { Field } from '../../components/ui/Field';
import { Icon } from '../../components/ui/Icon';
import { Input } from '../../components/ui/Input';
import Switch from '../../components/ui/Switch';
import {
  approvalOf, canEditStep, canRemoveStep, gapAt, isFactoryStep, isSamePlace, withStepAdded, withStepChanged, withStepRemoved,
  type StepDraft, type StepPlace,
} from './stepEdits';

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
  /* Save was off while the save ran, which takes the keyboard off it. */
  useEffect(() => { if (error && !busy) field.current?.focus(); }, [error, busy]);
  function saveOnEnter(event: KeyboardEvent) {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (ready) onSave({ label, waits });
  }
  return <div ref={form} className="kind-step-form" role="group" aria-label={t('kindPages.stepEditor')}>
    <Field label={t('kindPages.label')} error={error ? t(error) : undefined}>
      <Input ref={field} value={label} maxLength={STAGE_STEP_LABEL_MAX} onChange={setLabel} onKeyDown={saveOnEnter} />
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

/* The attribute the card finds a place's button by, once the editor closes. */
export function placeKey(place: StepPlace): string {
  return 'step' in place ? 'step ' + place.step : 'gap ' + (place.before ?? '');
}

/* Finds the place the keyboard goes to in the stage as the save left it. */
export type NextPlace = (saved: KindStage) => StepPlace | null;

export interface StageStepsProps {
  stage: KindStage;
  /* The stage's name, for the list's own. */
  name: string;
  /* The kind can't be changed here, such as one the organization manages. */
  locked: boolean;
  busy: boolean;
  /* Where the editor is open. The other places wait until it closes, since
     opening one would drop what the person typed. */
  open: StepPlace | null;
  /* The failed save's sentence, as a catalog key. */
  error: string | null;
  /* Null closes the editor with nothing saved. */
  onOpen: (place: StepPlace | null) => void;
  onSave: (steps: readonly StageStepWrite[], next: NextPlace) => void;
}

/* A stage's steps in order. "Add a step" stands at each place one can go. */
export function StageSteps({ stage, name, locked, busy, open, error, onOpen, onSave }: StageStepsProps) {
  const { t } = useTranslation('factory');
  const { t: inbox } = useTranslation('factoryInbox');
  const factoryName = (id: string) => inbox('steps.' + id);
  const off = busy || open !== null;
  function editor(props: Pick<Parameters<typeof StepEditor>[0], 'initial' | 'factoryStep' | 'onSave' | 'onRemove'>) {
    return <StepEditor {...props} busy={busy} error={error} onCancel={() => onOpen(null)} />;
  }
  function row(step: KindStageStep, index: number): ReactNode {
    const label = step.label ?? factoryName(step.id);
    const place = { step: step.id };
    if (open && isSamePlace(open, place)) {
      return <li key={step.id}>{editor({
        initial: { label, waits: step.kind === 'stop' }, factoryStep: isFactoryStep(stage, step),
        onSave: draft => onSave(withStepChanged(stage, step.id, draft, factoryName(step.id)), () => place),
        onRemove: canRemoveStep(stage, step) ? () => onSave(withStepRemoved(stage, step.id), () => gapAt(stage, index + 1)) : null,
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
        ? <Button size="xs" variant="subtle" disabled={off} data-place={placeKey(place)} aria-label={t('kindPages.editStep', { step: label })}
          onClick={() => onOpen(place)}>{t('kindPages.edit')}</Button>
        : <span className="kind-step__lock" role="img"
          aria-label={t(isFactoryStep(stage, step) ? 'kindPages.factoryStep' : 'kindPages.lockedStep')}><Icon of={Lock} size={12} /></span>}
    </li>;
  }
  function gap(slot: number): ReactNode {
    if (locked || !stage.slots.includes(slot)) return null;
    const place = gapAt(stage, slot);
    if (open && isSamePlace(open, place)) {
      const known = new Set(stage.steps.map(step => step.id));
      return <li key="new step">{editor({
        initial: { label: '', waits: false }, factoryStep: false, onRemove: null,
        onSave: draft => onSave(withStepAdded(stage, slot, draft), (saved) => {
          const added = saved.steps.find(step => !known.has(step.id));
          return added ? { step: added.id } : null;
        }),
      })}</li>;
    }
    const next = stage.steps[slot];
    return <li key={placeKey(place)} className="kind-step-add">
      <Button size="xs" variant="subtle" disabled={off} data-place={placeKey(place)} onClick={() => onOpen(place)}
        aria-label={next ? t('kindPages.addStepBefore', { step: next.label ?? factoryName(next.id) }) : undefined}>
        <Icon of={Plus} size={12} />{t('kindPages.addStep')}</Button>
    </li>;
  }
  return <ol className="kind-steps" aria-label={t('kindPages.stepsOf', { stage: name })}>
    {stage.steps.flatMap((step, index) => [gap(index), row(step, index)])}
    {gap(stage.steps.length)}
  </ol>;
}
