// A two-way mode pill floating at the bottom centre of the artifact
// (ENG-4383): Live edit's Navigate / Edit text and Comments' Navigate /
// Comment. Navigate always leaves the page working as a page; the other
// mode turns clicks into editing or commenting.

import { Toolbar } from '@base-ui/react/toolbar';
import { Tooltip } from '../ui';

// A light glass pill that reads the same over any artifact.
const SHADOW =
  '0 0 0 0.5px rgba(0,0,0,0.12),0 2px 2px -1px rgba(0,0,0,0.04),'
  + '0 4px 4px -2px rgba(0,0,0,0.04),'
  + 'inset 0 0 0 0.5px rgba(255,255,255,0.24),'
  + 'inset 0 -0.5px 0 rgba(255,255,255,0.16),'
  + 'inset 0 0.5px 0 rgba(255,255,255,0.24)';

type ModeOption = { value: string; icon: React.ReactNode; label: string; hint: string };
type ModeButtonProps = Omit<ModeOption, 'value'> & { on: boolean; onClick: () => void };

function ModeButton({ on, icon, label, hint, onClick }: ModeButtonProps) {
  return (
    <Tooltip content={hint}>
      <Toolbar.Button
        aria-pressed={on}
        onClick={onClick}
        className={[
          'h-[24px] px-2.5 flex items-center gap-1.5 rounded-full border-0 cursor-pointer',
          'text-sm font-medium whitespace-nowrap font-[inherit]',
          'transition-[background,color] duration-hover',
          on ? 'bg-ink text-surface' : 'bg-transparent text-ink hover:bg-surface-2',
        ].join(' ')}
      >
        {icon}
        <span>{label}</span>
      </Toolbar.Button>
    </Tooltip>
  );
}

type ModeSwitchProps = {
  ariaLabel: string;
  value: string;
  options: readonly ModeOption[];
  onChange: (value: string) => void;
  className?: string;
};

export function ModeSwitch({ ariaLabel, value, options, onChange, className = '' }: ModeSwitchProps) {
  return (
    <Toolbar.Root
      aria-label={ariaLabel}
      className={`artifact-mode-switch absolute left-1/2 bottom-1 z-20 h-[32px]
        flex items-center gap-0.5 px-1 rounded-[46px] motion-reduce:!animate-none ${className}`}
      style={{
        transform: 'translateX(-50%)',
        background: 'color-mix(in srgb, var(--surface) 92%, transparent)',
        backdropFilter: 'blur(5.6px)',
        WebkitBackdropFilter: 'blur(5.6px)',
        boxShadow: SHADOW,
        fontFamily: 'var(--font-body)',
        animation: 'cw-act-bar-in var(--dur-layout) var(--ease-out)',
      }}
    >
      {options.map((option) => (
        <ModeButton
          key={option.value}
          on={value === option.value}
          icon={option.icon}
          label={option.label}
          hint={option.hint}
          onClick={() => { if (value !== option.value) onChange(option.value); }}
        />
      ))}
    </Toolbar.Root>
  );
}
