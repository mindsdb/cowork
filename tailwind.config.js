/** @type {import('tailwindcss').Config} */
//
// Cowork — Tailwind config.
//
// We don't use Tailwind for the existing app surfaces (those rely on
// inline styles + globals.css). Tailwind is wired in here so that
// components ported from mdb-ai (Markdown stack, ThinkingBlock, etc.)
// can use their utility classes verbatim, and so future migration of
// existing surfaces to Tailwind can happen incrementally.
//
// Three important calls:
//
//   1. corePlugins.preflight = false — Tailwind's "preflight" CSS reset
//      would aggressively reset buttons / lists / etc. That'd clobber
//      everything we already have inline-styled. Utilities still work;
//      we just skip the reset.
//
//   2. theme.extend.colors — bound to CSS variables from globals.css so
//      `bg-surface`, `text-ink`, `border-line`, etc. follow the active
//      light/dark theme without needing Tailwind's own dark-mode flag.
//      The body[data-theme="dark"] selector in globals.css already
//      flips the var values; Tailwind utilities just read them.
//
//   3. theme.extend.screens.sm — bound to PHONE_MAX from
//      lib/breakpoints.ts, the app's single source of truth for layout-mode
//      switches. Without it `sm:`/`max-sm:` sit on Tailwind's own 640px and
//      would silently stay behind if that boundary ever moved. Only `sm` is
//      bound; md and up keep Tailwind's defaults, since nothing in the
//      layout-mode scale corresponds to them.
//
import { PHONE_MAX } from './src/renderer/cowork/lib/breakpoints.ts';

export default {
  content: [
    './src/renderer/index.html',
    './src/renderer/**/*.{js,jsx,ts,tsx}',
  ],
  // Mirror our globals.css `body[data-theme="dark"]` switch so any
  // explicit `dark:` utility variants resolve correctly.
  darkMode: ['selector', 'body[data-theme="dark"]'],
  corePlugins: {
    preflight: false,
  },
  theme: {
    extend: {
      screens: {
        sm: `${PHONE_MAX}px`,
      },
      colors: {
        // Surfaces
        bg:         'var(--bg)',
        surface:    'var(--surface)',
        'surface-2':'var(--surface-2)',
        'surface-3':'var(--surface-3)',

        // Inks (text)
        ink:        'var(--ink)',
        'ink-2':    'var(--ink-2)',
        'ink-3':    'var(--ink-3)',
        'ink-4':    'var(--ink-4)',
        'ink-5':    'var(--ink-5)',

        // Lines
        line:       'var(--line)',
        'line-2':   'var(--line-2)',

        // Accent
        accent:     'var(--accent)',
        'accent-2': 'var(--accent-2)',
        'accent-3': 'var(--accent-3)',
        'accent-bg':'var(--accent-bg)',

        // Status
        danger:     'var(--danger)',
        'danger-bg':'var(--danger-bg)',
        'danger-border':'var(--danger-border)',
        'danger-text':'var(--danger-text)',
        warning:    'var(--warning)',
        'warning-bg':'var(--warning-bg)',
        'warning-border':'var(--warning-border)',
        'warning-text':'var(--warning-text)',
        'info-bg':  'var(--info-bg)',
        'info-border':'var(--info-border)',
        'info-text':'var(--info-text)',
        success:    '#1F8F5F',
        'success-bg':'var(--success-bg)',
        'success-border':'var(--success-border)',
        'success-text':'var(--success-text)',

        // Semantic aliases (ENG-1381). Key `surface-glass` → `bg-surface-glass`,
        // key `sage-500` → `text-sage-500` — resolved values in globals.css.
        // (`muted` dropped — unused.) `strong` → `text-strong` (ENG-1481): the
        // emphasis-text alias, resolves to var(--ink) in both themes.
        'surface-glass':'var(--surface-glass)',
        'sage-500':     'var(--sage-500)',
        strong:         'var(--text-strong)',

        // Aliases for mdb-ai's class names so a verbatim port works.
        // mdb-ai uses text-text-primary, bg-surface-01, border-border-02.
        // Map these to our nearest tokens.
        'text-primary': 'var(--ink)',
        'text-secondary':'var(--ink-2)',
        'text-faint':   'var(--ink-4)',
        'surface-01':   'var(--surface)',
        'surface-01-hover': 'var(--surface-2)',
        'surface-02':   'var(--surface-2)',
        'border-01':    'var(--line)',
        'border-02':    'var(--line-2)',
      },
      fontFamily: {
        body:    ['var(--font-body)'],
        display: ['var(--font-display)'],
        mono:    ['var(--font-mono)'],
      },
      fontSize: {
        // Design-system type scale (from globals.css tokens)
        '2xs':  'var(--text-2xs)',
        'xs':   'var(--text-xs)',
        'sm':   'var(--text-sm)',
        // Off-scale on purpose: see --text-13 in globals.css.
        '13':   'var(--text-13)',
        'base': 'var(--text-base)',
        'md':   'var(--text-md)',
        'lg':   'var(--text-lg)',
        'xl':   'var(--text-xl)',
        '2xl':  'var(--text-2xl)',
        '3xl':  'var(--text-3xl)',
        // mdb-ai uses text-detail, text-body, text-small. Map them onto our
        // scale so the ports don't look out of place.
        detail: ['var(--text-xs)',   { lineHeight: 'var(--leading-snug)' }],
        body:   ['var(--text-base)', { lineHeight: 'var(--leading-normal)' }],
        small:  ['var(--text-sm)',   { lineHeight: 'var(--leading-snug)' }],
      },
      spacing: {
        '0.5': 'var(--space-0-5)',
        '1':  'var(--space-1)',
        '1.5': 'var(--space-1-5)',
        '2':  'var(--space-2)',
        '2.5': 'var(--space-2-5)',
        '3':  'var(--space-3)',
        '3.5': 'var(--space-3-5)',
        '4':  'var(--space-4)',
        '5':  'var(--space-5)',
        '6':  'var(--space-6)',
        '8':  'var(--space-8)',
        '10': 'var(--space-10)',
        '12': 'var(--space-12)',
      },
      // Card-system tokens (ENG-791) — so Tailwind-styled cards can use
      // `rounded-card` / `shadow-card` instead of arbitrary `rounded-[8px]`
      // or hardcoded hex. Bound to the same CSS vars as the .card classes.
      // Tailwind's own names keep their default px but read the --r-*
      // tokens, so the 8-bit skin and custom themes (which override some
      // of those tokens) reach Tailwind-styled surfaces too.
      borderRadius: {
        sm:         'var(--r-2)',              // 2
        DEFAULT:    'var(--r-sm)',             // 4
        md:         'var(--r)',                // 6
        lg:         'var(--r-8)',              // 8
        xl:         'var(--r-12)',             // 12
        '2xl':      'var(--r-xl)',             // 16
        '3xl':      'var(--r-24)',             // 24
        full:       'var(--r-pill)',
        card:       'var(--card-radius)',      // rounded-card      → 12
        'card-row': 'var(--card-radius-row)',  // rounded-card-row  → 8
      },
      lineHeight: {
        tight:   'var(--leading-tight)',
        snug:    'var(--leading-snug)',
        normal:  'var(--leading-normal)',
        relaxed: 'var(--leading-relaxed)',
      },
      boxShadow: {
        'sh-1':       'var(--sh-1)',
        'sh-2':       'var(--sh-2)',
        'sh-3':       'var(--sh-3)',
        'sh-popup':   'var(--sh-popup)',
        card:         'var(--card-shadow-rest)',
        'card-hover': 'var(--card-shadow-hover)',
      },
      // The fade+scale a floating popup plays on open/close, driven by
      // Base UI's data-open / data-closed attributes — named generically
      // (not Menu-specific) so any Base UI popover skinned this way can
      // reuse it instead of redefining its own.
      keyframes: {
        'scale-in':  { from: { opacity: 0, transform: 'scale(0.97)' }, to: { opacity: 1, transform: 'scale(1)' } },
        'scale-out': { from: { opacity: 1, transform: 'scale(1)' },    to: { opacity: 0, transform: 'scale(0.97)' } },
        // Task-mode chip entrance (ENG-1594) — softer scale, springier curve.
        'chip-in':   { from: { opacity: 0, transform: 'scale(0.95)' }, to: { opacity: 1, transform: 'scale(1)' } },
        // Plain opacity fades for content appearing/leaving inside an
        // already-open popup (e.g. the Combobox footer slot) — no scale, so
        // the popup's own geometry doesn't appear to move twice.
        'fade-in':   { from: { opacity: 0 }, to: { opacity: 1 } },
        'fade-out':  { from: { opacity: 1 }, to: { opacity: 0 } },
      },
      // Every duration reads a motion token from globals.css :root, so one
      // stylesheet overriding the tokens retimes the whole app (and the
      // reduced-motion block zeroes them all).
      animation: {
        'scale-in':  'scale-in var(--dur-popover-in) var(--ease-out)',
        'scale-out': 'scale-out var(--dur-popover-out) var(--ease-in)',
        'chip-in':   'chip-in var(--dur-layout) var(--ease-out) both',
        'fade-in':   'fade-in var(--dur-popover-in) var(--ease-out)',
        // `forwards` holds opacity at 0 between the animation's end and the
        // moment the exiting element is actually unmounted.
        'fade-out':  'fade-out var(--dur-layout) var(--ease-in) forwards',
      },
      // `transition-colors` etc. without a `duration-*` get DEFAULT.
      transitionDuration: {
        DEFAULT:       'var(--dur-hover)',
        press:         'var(--dur-press)',
        hover:         'var(--dur-hover)',
        'popover-in':  'var(--dur-popover-in)',
        'popover-out': 'var(--dur-popover-out)',
        modal:         'var(--dur-modal)',
        layout:        'var(--dur-layout)',
      },
      transitionTimingFunction: {
        DEFAULT: 'var(--ease-in-out)',
        in:      'var(--ease-in)',
        out:     'var(--ease-out)',
        'in-out': 'var(--ease-in-out)',
      },
    },
  },
  plugins: [],
};
