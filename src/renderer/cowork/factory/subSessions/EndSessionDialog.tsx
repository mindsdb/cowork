/*
 * End agent's dialog on a session. It offers the report first: Send report,
 * then end waits for the report to arrive (reportThenEnd) and says so, with
 * End now without report beside it. A session that can't write one, because
 * it isn't running or waits for an answer, offers only End without report and
 * says why. One that sent its report ends as any agent does, and one that
 * worked since can send a new one first. The dialog lists the uncommitted
 * files the end loses and the folders Cowork couldn't read.
 *
 * Closing it while it waits keeps the session open; the report it writes
 * still goes to the agent it was started from.
 */
import { useEffect, useRef, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import { Alert } from '../../components/ui';
import Button from '../../components/ui/Button';
import { Icon } from '../../components/ui/Icon';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../../components/ui/Modal';
import { useCloseCheck, useEndAgent, type CloseCheckRead } from '../agents/useEndAgent';
import { agentTitle } from '../agents/agentsLabels';
import { closeCheckAskLine } from '../asks/askHeading';
import { LostFiles } from './LostFiles';
import { forgetReportThenEnd, reportThenEnd, useReportThenEndPhase } from './reportThenEnd';
import { reportBlock, reportCovers, reportFailure, reportFailureLine, type ReportFailure, type SessionAndParent } from './sessionReport';

/* What the end closes and loses: the session's open asks, its uncommitted files and its unread folders. */
export function SessionLosses({ name, check: { load, reload } }: { name: string; check: CloseCheckRead }) {
  const { t } = useTranslation('factoryAgents');
  if (load.state === 'loading') return <p role="status" className="m-0 text-ink-3">{t('end.checking')}</p>;
  if (load.state === 'failed') return <div className="flex flex-wrap items-center gap-2">
    <p className="m-0 text-ink-3">{t('end.checkFailed', { name })}</p>
    <Button size="xs" variant="subtle" onClick={() => reload()}>{t('load.retry')}</Button>
  </div>;
  const { open_asks: asks, uncommitted_files: files = [], uncommitted_count: count = 0, unread_folders: unread = [] } = load.check;
  return <>
    {asks.length > 0 && <div>
      <p className="m-0">{t('end.asksOpen', { count: asks.length })}</p>
      <ul aria-label={t('end.asksOpenList')} className="m-0 pl-5">{asks.map(ask => <li key={ask.ask_id}>{closeCheckAskLine(ask, t)}</li>)}</ul>
    </div>}
    <LostFiles files={files} count={count} unreadFolders={unread} />
  </>;
}

/* What the session's end means for its report. */
export function SessionEndLine({ agent, parent }: SessionAndParent) {
  const { t } = useTranslation('factoryAgents');
  const to = parent ? agentTitle(t, parent) : '';
  const parentEnded = parent?.group === 'ended';
  const report = agent.sub_session_report;
  let line = parentEnded ? 'noReportParentEnded' : 'noReport';
  if (report?.arrived_at) line = report.to === 'findings' ? 'reportInFindings' : parentEnded ? 'reportedParentEnded' : 'reported';
  return <p className="m-0">{t('session.end.' + line, { agent: to })}</p>;
}

export interface EndSessionDialogProps {
  session: SessionAndParent;
  onClose: () => void;
  /* A successful end, before the dialog closes. */
  onEnded?: () => void;
}

/* Shown while mounted. */
export function EndSessionDialog({ session, onClose, onEnded }: EndSessionDialogProps) {
  const { t } = useTranslation('factoryAgents');
  const { agent, parent } = session;
  const name = agentTitle(t, agent);
  const to = parent ? agentTitle(t, parent) : '';
  const check = useCloseCheck(agent.session_id);
  const phase = useReportThenEndPhase(agent.session_id);
  const waiting = phase === 'waiting' || phase === 'ending';
  const [asking, setAsking] = useState(false);
  const [failure, setFailure] = useState<ReportFailure | null>(null);
  const closed = useRef(false);
  const close = (ended: boolean) => {
    if (closed.current) return;
    closed.current = true;
    forgetReportThenEnd(agent.session_id);
    if (ended) onEnded?.();
    onClose();
  };
  const ending = useEndAgent(agent.session_id, name, check, () => close(true));
  /* The wait ended the session, or something else did. */
  const ended = agent.group === 'ended';
  const closeEnded = useRef(close);
  useEffect(() => { closeEnded.current = close; });
  useEffect(() => { if (ended) closeEnded.current(true); }, [ended]);
  /* What would be lost may have changed while it waited: read it again before the next click. */
  const { reload } = check;
  useEffect(() => waiting ? () => reload() : undefined, [waiting, reload]);

  const reported = Boolean(agent.sub_session_report?.arrived_at);
  const covered = reportCovers(agent);
  const block = reported ? null : reportBlock(agent);
  const loaded = check.load.state === 'loaded' ? check.load.check : null;
  const off = ending.busy || ending.gone || asking || check.load.state === 'loading';
  async function sendThenEnd() {
    if (!loaded || off) return;
    setAsking(true);
    setFailure(null);
    const asked = await reportThenEnd(agent, loaded);
    setAsking(false);
    /* Closed meanwhile: the person kept the session, so nothing ends it. */
    if (closed.current) forgetReportThenEnd(agent.session_id);
    else setFailure(reportFailure(asked));
  }
  let error = ending.error;
  if (!error && failure) error = reportFailureLine(t, failure, agent);
  else if (!error && phase === 'not_asked') error = t('session.askFailed');
  else if (!error && phase === 'failed') error = t('end.failed', { name });
  const endNow = (label: string) => <Button variant="danger" disabled={off} onClick={() => void ending.end()}>{ending.busy ? t('end.ending') : label}</Button>;

  return <Modal open onClose={() => close(false)} size="sm" width="min(500px, 92vw)" labelledBy="end-session-title" dismissible={!ending.busy}>
    <ModalHeader id="end-session-title" title={t('end.title', { name })} onClose={() => close(false)} />
    <ModalBody>
      <div className="s-body grid gap-2">
        {(ending.changed || phase === 'changed') && <p role="status" className="m-0">{t('end.changed')}</p>}
        {waiting ? <>
          <p role="status" className="m-0 flex items-center gap-2 text-ink"><Icon of={LoaderCircle} size={14} className="text-accent" />{t('session.waitingForReport')}</p>
          <p className="m-0">{parent?.group === 'ended' ? t('session.end.endsWhenInFindings') : t('session.end.endsWhen', { agent: to })}</p>
        </> : <>
          {phase === 'no_report' && <p role="status" className="m-0">{t('session.end.noReportCame')}</p>}
          <SessionEndLine agent={agent} parent={parent} />
          {reported && !covered && <p className="m-0">{t('session.end.workedSince')}</p>}
          {block && <p className="m-0">{t('session.cannotReport.' + block)}</p>}
        </>}
        <SessionLosses name={name} check={check} />
        {error && <Alert variant="danger">{error}</Alert>}
      </div>
    </ModalBody>
    <ModalFooter cancel={<Button variant="subtle" disabled={ending.busy} onClick={() => close(false)}>{t('end.cancel')}</Button>}>
      {waiting ? endNow(t('session.end.now')) : covered ? endNow(t('end.confirm')) : <div className="flex flex-wrap justify-end gap-2 whitespace-nowrap">
        {block === null && <Button variant="primary" disabled={off || !loaded} onClick={() => void sendThenEnd()}>{t('session.end.sendThenEnd')}</Button>}
        {endNow(t(reported ? 'end.confirm' : 'session.end.withoutReport'))}
      </div>}
    </ModalFooter>
  </Modal>;
}
