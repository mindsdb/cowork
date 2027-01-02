/* Send report to {agent}, on a session's page, or Add report to the findings
   once that agent has ended. It waits, off, while the
   session writes the report, and says why it is off when the session can't. */
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { Tooltip } from '../../components/ui/Tooltip';
import type { InboxAgent } from '../inbox/inboxModel';
import { askForReportLabel, reportBlock, reportFailureLine, reportOnItsWay } from './sessionReport';
import { useAskForReport } from './useAskForReport';

export function SendReportButton({ agent, parent }: { agent: InboxAgent; parent: InboxAgent }) {
  const { t } = useTranslation('factoryAgents');
  const { asking, failure, ask } = useAskForReport(agent);
  const block = reportBlock(agent);
  const waiting = reportOnItsWay(agent);
  const off = block !== null || waiting || asking;
  const button = <Button size="sm" aria-disabled={off || undefined} onClick={() => { if (!off) void ask(); }}>
    {waiting ? t('session.waitingForReport') : askForReportLabel(t, parent)}
  </Button>;
  return <>
    {failure && !waiting && <span className="factory-agent-tab__resume-failed" role="alert">{reportFailureLine(t, failure, agent)}</span>}
    {block ? <Tooltip content={t('session.cannotReport.' + block)}>{button}</Tooltip> : button}
  </>;
}
