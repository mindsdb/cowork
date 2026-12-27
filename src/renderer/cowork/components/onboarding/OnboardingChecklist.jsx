import { useState, useEffect, useRef } from 'react';
import { useOnboarding } from './useOnboarding';
import OnboardingItem from './OnboardingItem';
import OnboardingComplete from './OnboardingComplete';
import Ico from '../Icons';
import { useToastManager } from '../ui/Toast';
import { trackOnboardingRowClicked, sendWithStartVia } from '../../lib/analytics';
import { completeStepTracked } from './track';
import { useTranslation } from '../../../lib/i18n';

// "Get to know Cowork" checklist — docked in the sidebar above the
// footer, on every screen. Each row seeds a new chat with that step's
// prompt and marks the step done; `onStartChat` is App's send-from-home
// handler (it creates the session and routes to it). A row flagged
// `opensExamples` instead takes the person to Home through `onOpenExamples`.
//
// Collapsible: click the header to hide/show the steps; the choice
// persists in localStorage. Card chrome lives in `.onboarding-card`
// (theme-aware, globals.css).
const COLLAPSE_KEY = 'anton.onboarding.sidebarCollapsed';
const STEPS_ID = 'onboarding-sidebar-steps';

export default function OnboardingChecklist({ onStartChat, onOpenExamples, onOpenOwnWork }) {
  const { steps, isComplete, completedCount, total, allDone, dismissed, dismiss } = useOnboarding();
  const toastManager = useToastManager();
  const { t } = useTranslation('setup');
  const startingSteps = useRef(new Set());

  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem(COLLAPSE_KEY) === 'true'; } catch { return false; }
  });
  useEffect(() => {
    try { localStorage.setItem(COLLAPSE_KEY, String(collapsed)); } catch { /* storage unavailable */ }
  }, [collapsed]);

  if (dismissed) return null;

  // A done step is inert — re-clicking it must not spawn another chat
  // (ENG-1502). Completion is persisted only once the chat actually
  // starts (ENG-2307). `onStartChat` answers false when the provider
  // preflight fails — App has already routed to the "Connect a provider"
  // card by then, so the still-unticked step is signal enough. A throw is
  // the silent case, so that one gets a toast.
  const start = async (step) => {
    // One start at a time: a second row clicked while one is still starting
    // would open a second chat the person never reads.
    if (isComplete(step.id) || startingSteps.current.size > 0) return;
    trackOnboardingRowClicked(step.id);
    // The examples live on Home. Nothing is sent here, so the step is not
    // completed by the click: Home completes it when an example goes out.
    if (step.opensExamples) {
      onOpenExamples?.();
      return;
    }
    if (step.opensOwnWork) {
      onOpenOwnWork?.();
      return;
    }
    startingSteps.current.add(step.id);
    try {
      if (await sendWithStartVia('checklist', () => onStartChat(step.prompt))) {
        completeStepTracked(step.id, 'checklist');
      }
    } catch {
      toastManager.add({ type: 'danger', title: t('checklist.startFailed') });
    } finally {
      startingSteps.current.delete(step.id);
    }
  };

  const header = (
    <button
      type="button"
      className="onboarding-collapse-toggle flex items-baseline gap-2 w-full font-[inherit] text-left border-0 cursor-pointer rounded-[var(--r-sm)] py-1 px-1.5"
      onClick={() => setCollapsed((c) => !c)}
      aria-expanded={!collapsed}
      aria-controls={STEPS_ID}
    >
      <span className="flex-1 text-13 font-[650] text-strong">
        {t('checklist.title')}
      </span>
      <span className="text-sm font-medium text-[var(--ink-3)] tabular-nums">
        {completedCount}/{total}
      </span>
      <span
        aria-hidden
        className="inline-flex shrink-0 self-center text-[var(--ink-3)] [transition:transform_var(--dur-layout)_ease]"
        style={{ transform: collapsed ? 'rotate(0deg)' : 'rotate(180deg)' }}
      >
        {Ico.chevDown(14)}
      </span>
    </button>
  );

  // Always-available close — dismisses the checklist for good without
  // requiring all the steps to be completed first (ENG-1502).
  const closeBtn = (
    <button
      type="button"
      className="onboarding-collapse-toggle inline-flex shrink-0 self-center border-0 cursor-pointer rounded-[var(--r-sm)] p-1 text-[var(--ink-3)]"
      aria-label={t('checklist.closeAriaLabel')}
      title={t('checklist.close')}
      onClick={dismiss}
    >
      {Ico.close(14)}
    </button>
  );

  // Thin progress track under the header — fills left-to-right as steps
  // complete. Width transition (not transform) is fine here: it changes
  // at most 4 times, ever.
  const progress = (
    <div
      aria-hidden
      className="h-1 rounded-sm mt-1.5 mx-1.5 mb-2 bg-[color-mix(in_srgb,var(--ink)_8%,transparent)] overflow-hidden"
    >
      <div
        className="h-full rounded-sm bg-accent [transition:width_var(--dur-layout)_var(--ease-out)]"
        style={{ width: `${(completedCount / total) * 100}%` }}
      />
    </div>
  );

  const body = allDone ? (
    <OnboardingComplete onDismiss={dismiss} />
  ) : (
    <>
      <div className="flex items-center gap-0.5">
        {header}
        {closeBtn}
      </div>
      {/* Collapsible body: a 0fr→1fr grid row animates height open/closed
          without hard-coding a pixel value (same idiom as OnboardingItem). */}
      <div
        id={STEPS_ID}
        className="grid min-h-0 [transition:grid-template-rows_var(--dur-layout)_ease,opacity_var(--dur-layout)_ease]"
        style={{
          gridTemplateRows: collapsed ? '0fr' : '1fr',
          opacity: collapsed ? 0 : 1,
        }}
      >
        {/* `inert` when collapsed keeps the hidden steps out of tab order
            and the accessibility tree — height/opacity alone don't.
            No `min-h-0`: `overflow-hidden` already lets the row reach 0, and
            with both, Safari keeps the height from the narrow sidebar. */}
        <div className="overflow-hidden" inert={collapsed || undefined}>
          {progress}
          <div className="flex flex-col">
            {steps.map((step) => (
              <OnboardingItem key={step.id} step={step} done={isComplete(step.id)} onStart={start} />
            ))}
          </div>
        </div>
      </div>
    </>
  );

  return (
    // Gives way in a short window, scrolling, so the footer below stays in view.
    <div className="flex min-h-0 flex-col mt-1 mx-2.5 mb-2 [animation:fadein-up_var(--dur-layout)_ease-out_both]">
      <div className="onboarding-card min-h-0 overflow-y-auto p-3">{body}</div>
    </div>
  );
}
