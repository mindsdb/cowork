import Ico from '../Icons';
import Spinner from '../ui/Spinner';
import { useTranslation } from '../../../lib/i18n';
import { sampleLabel } from './taskModes';

// Sample prompts for a selected task mode (ENG-1594). Two presentations,
// mirroring Manus: 'cards' (a labelled grid — slides, visualization) and
// 'rows' (a plain list). Picking a sample fills the composer with the
// sample's FULL prompt (the visible label is just the list text) via
// onPick; it never sends — the user edits first.
//
// `className` sets the space above, for a caller with its own heading.
//
// `busyPrompt` names the prompt whose pick is still being prepared. While it
// is set, every row reads as unavailable and takes no pick, and the row with
// that prompt shows a spinner. The rows stay enabled buttons, so the one the
// user just clicked keeps the keyboard's focus.
//
// Styling notes: Tailwind utilities (no globals.css entries). Hover rules
// are gated behind (hover:hover) and (pointer:fine) via arbitrary variants;
// the stagger delay rides a --stagger CSS var built from the motion tokens,
// so reduced motion (tokens zeroed) makes the entrance instant. Card/row class strings stay whole
// literals in each ternary branch — Tailwind's scanner can't see through
// interpolation.
export default function TaskModeSamples({ mode, onPick, className = 'mt-[28px]', busyPrompt = null }) {
  const { t } = useTranslation('chat');
  const isCards = mode.samplesVariant === 'cards';
  return (
    <div className={`${className} w-full max-w-[var(--composer-max-width,640px)]`}>
      {isCards && (
        <div className="mx-[2px] mb-3 text-[13px] font-semibold text-[var(--text-strong)] opacity-0 [animation:fadein-up_var(--dur-layout)_var(--ease-out)_var(--dur-stagger)_both]">
          {t('taskModes.samplePrompts')}
        </div>
      )}
      <div className={isCards ? 'grid grid-cols-[repeat(auto-fit,minmax(140px,1fr))] gap-[10px]' : 'flex flex-col'}>
        {mode.samples.map((sample, i) => {
          const busy = busyPrompt !== null && sample.prompt === busyPrompt;
          return (
          <button
            key={sample.label}
            type="button"
            aria-disabled={busyPrompt !== null || undefined}
            aria-busy={busy || undefined}
            style={{ '--stagger': `calc(${2 + i} * var(--dur-stagger))` }}
            className={isCards
              ? 'group flex min-h-[104px] cursor-pointer flex-col items-stretch gap-[14px] rounded-xl border border-solid border-line-2 bg-transparent px-[14px] py-3 text-left [font-family:inherit] text-[13px] leading-[1.45] text-[var(--frost-700)] opacity-0 [animation:fadein-up_var(--dur-layout)_var(--ease-out)_var(--stagger)_both] [transition:background_var(--dur-hover)_ease,color_var(--dur-hover)_ease,border-color_var(--dur-hover)_ease] active:bg-[color-mix(in_srgb,var(--ink)_7%,transparent)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-[color-mix(in_srgb,var(--ink)_4%,transparent)] [@media(hover:hover)_and_(pointer:fine)]:hover:text-[var(--text-strong)] aria-disabled:cursor-progress [&[aria-disabled]:not([aria-busy])]:text-[var(--frost-500)] aria-busy:text-[var(--text-strong)]'
              : 'group flex w-full cursor-pointer items-center gap-3 border-0 border-b border-solid border-line bg-transparent px-1 py-[13px] text-left [font-family:inherit] text-[13.5px] text-[var(--frost-700)] last:border-b-0 opacity-0 [animation:fadein-up_var(--dur-layout)_var(--ease-out)_var(--stagger)_both] [transition:background_var(--dur-hover)_ease,color_var(--dur-hover)_ease,border-color_var(--dur-hover)_ease] active:bg-[color-mix(in_srgb,var(--ink)_7%,transparent)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-[color-mix(in_srgb,var(--ink)_4%,transparent)] [@media(hover:hover)_and_(pointer:fine)]:hover:text-[var(--text-strong)] aria-disabled:cursor-progress [&[aria-disabled]:not([aria-busy])]:text-[var(--frost-500)] aria-busy:text-[var(--text-strong)]'}
            onClick={() => { if (busyPrompt === null) onPick(sample.prompt); }}
          >
            <span className="min-w-0 flex-1">{sampleLabel(sample)}</span>
            <span
              className={isCards
                ? 'mt-auto inline-flex shrink-0 self-end text-[var(--frost-500)] opacity-70 [transition:opacity_var(--dur-hover)_ease,color_var(--dur-hover)_ease] [@media(hover:hover)_and_(pointer:fine)]:group-hover:text-[var(--frost-700)] [@media(hover:hover)_and_(pointer:fine)]:group-hover:opacity-100 group-aria-busy:text-[var(--text-strong)] group-aria-busy:opacity-100'
                : 'inline-flex shrink-0 text-[var(--frost-500)] opacity-70 [transition:opacity_var(--dur-hover)_ease,color_var(--dur-hover)_ease] [@media(hover:hover)_and_(pointer:fine)]:group-hover:text-[var(--frost-700)] [@media(hover:hover)_and_(pointer:fine)]:group-hover:opacity-100 group-aria-busy:text-[var(--text-strong)] group-aria-busy:opacity-100'}
              aria-hidden
            >
              {busy ? <Spinner /> : Ico.arrowUpLeft(14)}
            </span>
          </button>
          );
        })}
      </div>
    </div>
  );
}
