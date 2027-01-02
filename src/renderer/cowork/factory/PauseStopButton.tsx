/*
 * The button an agent's row and its work item's stage row share for Pause and
 * the Stop that takes its place while the agent pauses. It stays one button,
 * so it keeps the focus, also while it is off. Pause is off while either
 * request is on its way, and Stop while its own is. A Pause's request can take
 * seconds, and the row reads Pausing before it ends, so the Stop that took its
 * place works meanwhile. A second press meant for Pause must not stop the agent
 * before it wrote its note, so a new Stop ignores presses for a second, and a
 * key held down presses the button once.
 */
import { useEffect, useId, useRef } from 'react';
import { useTranslation } from '../../lib/i18n';
import Button from '../components/ui/Button';
import { Tooltip } from '../components/ui/Tooltip';
import type { AgentButton } from './inbox/agentControl';
import type { StopRequests } from './useStopNow';

/* How long a Stop that took Pause's place ignores presses. */
export const STOP_SETTLES_MS = 1000;

export interface PauseStopButtonProps {
  button: Extract<AgentButton, { kind: 'pause' | 'stop' }>;
  /* The agent's own name, for the button's accessible name. */
  name: string;
  requests: StopRequests;
  size?: 'sm' | 'md';
  disabled?: boolean;
  className?: string;
}

export function PauseStopButton({ button, name, requests, size = 'sm', disabled = false, className }: PauseStopButtonProps) {
  const { t } = useTranslation('factoryAgents');
  const hintId = useId();
  const { kind } = button;
  const shown = useRef(kind);
  const tookPlaceAt = useRef(-Infinity);
  useEffect(() => {
    if (shown.current === 'pause' && kind === 'stop') tookPlaceAt.current = performance.now();
    shown.current = kind;
  }, [kind]);
  const hint = t(kind === 'pause' ? 'row.pauseHint' : 'row.stopHint');
  const sending = requests.state === 'sending' && (kind === 'pause' || requests.verb === 'stop');

  function press() {
    if (button.kind === 'pause') void requests.pause();
    else if (performance.now() - tookPlaceAt.current >= STOP_SETTLES_MS) void requests.stop(button.options);
  }

  return <>
    <Tooltip content={hint}>
      <Button size={size} className={className} disabled={disabled || sending} focusableWhenDisabled
        aria-label={t(kind === 'pause' ? 'row.pauseLabel' : 'row.stopLabel', { agent: name })} aria-describedby={hintId}
        onKeyDown={event => { if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault(); }}
        onClick={press}>
        {t(kind === 'pause' ? 'row.pause' : 'row.stop')}
      </Button>
    </Tooltip>
    <span id={hintId} hidden>{hint}</span>
  </>;
}
