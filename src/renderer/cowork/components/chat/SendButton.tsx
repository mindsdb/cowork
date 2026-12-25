import type { ButtonHTMLAttributes } from 'react';
import Ico from '../Icons';
import Tooltip from '../ui/Tooltip';
import { cn } from '../../lib/cn';

/**
 * The composer's action button, in chat and Code Mode: an icon square whose
 * label names what it does ("Send", "Queue instruction", "Start task"). While
 * a turn runs, Stop keeps the corner and Send sits beside it, so a second
 * click on Send can't land on Stop once the draft clears.
 */
export default function SendButton({ label, stop = false, className, children, ...props }:
  ButtonHTMLAttributes<HTMLButtonElement> & { label: string; stop?: boolean }) {
  return (
    <Tooltip content={label}>
      {/* A disabled button fires no hover events, so only then the native title. */}
      <button
        type="button"
        {...props}
        className={cn('send-btn', stop && 'stop', className)}
        aria-label={label}
        title={props.disabled ? label : undefined}
      >
        {children ?? (stop ? Ico.stop(14) : Ico.send(16))}
      </button>
    </Tooltip>
  );
}
