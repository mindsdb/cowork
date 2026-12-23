import Button from '../ui/Button';
import Ico from '../Icons';
import { useTranslation } from '../../../lib/i18n';
import { sampleLabel } from './taskModes';

// Sample prompts for a selected task mode (ENG-1594). Two presentations,
// mirroring Manus: 'cards' (a labelled grid — slides, visualization) and
// 'rows' (a plain list). Picking a sample fills the composer with the
// sample's FULL prompt (the visible label is just the list text) via
// onPick; it never sends — the user edits first.
//
// Both layouts stagger in with the composer's motion tokens.
export default function TaskModeSamples({ mode, onPick }) {
  const { t } = useTranslation('chat');
  const isCards = mode.samplesVariant === 'cards';
  return (
    <div className="mt-6 w-full max-w-[var(--composer-max-width,640px)]">
      {isCards && (
        <div className="mx-0.5 mb-3 text-13 font-semibold text-[var(--ink)] opacity-0 [animation:fadein-up_var(--dur-layout)_var(--ease-out)_var(--dur-stagger)_both]">
          {t('taskModes.samplePrompts')}
        </div>
      )}
      <div className={isCards ? 'grid grid-cols-[repeat(auto-fit,minmax(140px,1fr))] gap-2.5' : 'flex flex-col'}>
        {mode.samples.map((sample, i) => (
          <Button
            key={sample.label}
            variant="menu-item"
            style={{ '--stagger': `calc(${2 + i} * var(--dur-stagger))` }}
            className="group task-sample opacity-0 [animation:fadein-up_var(--dur-layout)_var(--ease-out)_var(--stagger)_both]"
            data-layout={isCards ? 'card' : 'row'}
            onClick={() => onPick(sample.prompt)}
          >
            <span className="min-w-0 flex-1">{sampleLabel(sample)}</span>
            <span
              className={isCards
                ? 'mt-auto inline-flex shrink-0 self-end text-[var(--ink-4)] opacity-70 [transition:opacity_var(--dur-hover)_ease,color_var(--dur-hover)_ease] [@media(hover:hover)_and_(pointer:fine)]:group-hover:text-[var(--ink-2)] [@media(hover:hover)_and_(pointer:fine)]:group-hover:opacity-100'
                : 'inline-flex shrink-0 text-[var(--ink-4)] opacity-70 [transition:opacity_var(--dur-hover)_ease,color_var(--dur-hover)_ease] [@media(hover:hover)_and_(pointer:fine)]:group-hover:text-[var(--ink-2)] [@media(hover:hover)_and_(pointer:fine)]:group-hover:opacity-100'}
              aria-hidden
            >
              {Ico.arrowUpLeft(14)}
            </span>
          </Button>
        ))}
      </div>
    </div>
  );
}
