import { useRef, useState } from 'react';
import type { InboxAgent } from '../inbox/inboxModel';
import { reportFailure, type ReportFailure } from './sessionReport';
import { askForReport } from './subSessionRequests';

/* The press of Send report to {agent}, one at a time. `failure` stands until the next press. */
export function useAskForReport(agent: InboxAgent) {
  const [asking, setAsking] = useState(false);
  const [failure, setFailure] = useState<ReportFailure | null>(null);
  const sending = useRef(false);
  async function ask() {
    if (sending.current) return;
    sending.current = true;
    setAsking(true);
    setFailure(null);
    const asked = await askForReport(agent);
    sending.current = false;
    setAsking(false);
    setFailure(reportFailure(asked));
  }
  return { asking, failure, ask };
}
