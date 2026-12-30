import type { OnboardingStep } from './steps';
import Ico from '../Icons';
import { useTranslation } from '../../../lib/i18n';

// Small rounded checkbox — hollow while pending, accent-filled with a tick
// once the step is done.
function Checkbox({ done }: { done: boolean }) {
  return (
    <span
      aria-hidden
      className="shrink-0 mt-[1px] w-4 h-4 rounded-[5px] grid place-items-center text-white border border-solid [transition:background_var(--dur-hover)_ease,border-color_var(--dur-hover)_ease]"
      style={{
        borderColor: done ? 'var(--accent)' : 'var(--line-2, var(--line-2))',
        background: done ? 'var(--accent)' : 'transparent',
      }}
    >
      {done && Ico.check(12)}
    </span>
  );
}

// One checklist row. Pending: title + description shown. Done: title struck
// through and muted, description collapsed — revealed again on hover. Hover
// visuals live in CSS (`.onboarding-step-row`), not React state.
type OnboardingItemProps = {
  step: OnboardingStep;
  done: boolean;
  onStart: (step: OnboardingStep) => void;
};

export default function OnboardingItem({ step, done, onStart }: OnboardingItemProps) {
  const { t } = useTranslation('setup');
  // Copy comes from the catalog by step id; steps.ts keeps the English
  // source (and stays the fallback for a step the catalog doesn't know).
  const title = t(`checklist.steps.${step.id}.title`, { defaultValue: step.title });
  const description = t(`checklist.steps.${step.id}.description`, { defaultValue: step.description });
  return (
    <button
      type="button"
      className="onboarding-step-row flex gap-2.5 items-start w-full text-left font-[inherit] border-0 rounded-[var(--r-sm)] py-2 px-1.5"
      data-done={done || undefined}
      onClick={() => onStart(step)}
      style={{ cursor: done ? 'default' : 'pointer' }}
    >
      <Checkbox done={done} />
      <span className="flex-1 min-w-0">
        <span
          className="block text-13 font-[550] leading-[1.35] [text-decoration-color:var(--ink-4)]"
          style={{
            color: done ? 'var(--ink-4)' : 'var(--ink)',
            textDecoration: done ? 'line-through' : 'none',
          }}
        >
          {title}
        </span>
        {/* Collapsible description: the 0fr→1fr grid row animates height
            open/closed without hard-coding a pixel value. No `min-h-0` on
            the clipped span, as in OnboardingChecklist. */}
        <span className="onboarding-step-desc">
          <span className="overflow-hidden">
            <span className="block text-sm leading-snug text-[var(--ink-3)] mt-0.5">
              {description}
            </span>
          </span>
        </span>
      </span>
    </button>
  );
}
