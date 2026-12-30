import Ico from '../Icons';
import { Button } from '../ui';
import { useTranslation } from '../../../lib/i18n';

// The reward state — shown once every step is done, until the user
// dismisses the checklist for good.
type OnboardingCompleteProps = { onDismiss: () => void };

export default function OnboardingComplete({ onDismiss }: OnboardingCompleteProps) {
  const { t } = useTranslation('setup');
  return (
    <div className="flex flex-col items-center text-center gap-3.5 pt-2.5 px-1 pb-0.5">
      <span className="w-[56px] h-[56px] rounded-full grid place-items-center bg-accent-bg text-accent">
        {Ico.taskCheck(32)}
      </span>
      <div className="text-md font-[650] text-strong">
        {t('checklist.completeHeading')}
      </div>
      <Button block onClick={onDismiss}>{t('checklist.close')}</Button>
    </div>
  );
}
