import { useRef, useState } from 'react';
import type { InboxAgent } from '../inbox/inboxModel';
import { askForReport } from './subSessionRequests';

/* The press of Send report to {agent}, one at a time. `failed` stands until the next press. */
export function useAskForReport(agent: InboxAgent) {
  const [state, setState] = useState<'idle' | 'asking' | 'failed'>('idle');
  const sending = useRef(false);
  async function ask() {
    if (sending.current) return;
    sending.current = true;
    setState('asking');
    const asked = await askForReport(agent);
    sending.current = false;
    setState(asked.kind === 'asked' || asked.kind === 'queued' ? 'idle' : 'failed');
  }
  return { state, ask };
}
