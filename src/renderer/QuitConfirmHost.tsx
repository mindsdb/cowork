import { useEffect, useRef, useState } from 'react';
import { diagnostic } from '../shared/diagnostics';
import type { QuitAsk } from '../shared/factory-launch';
import { Modal, ModalHeader, ModalBody, ModalFooter } from './cowork/components/ui/Modal';
import Button from './cowork/components/ui/Button';
import { agentTitle } from './cowork/factory/agents/agentsLabels';
import { useTranslation } from './lib/i18n';
import { factoryLaunch } from './platform/host';

/*
 * The question desktop main asks before a quit while hosted agents run. Each
 * agent that comes back at the next open is named by its kind, with its work
 * item's title or, for the coordinator, its project, and one line counts the
 * stopped agents, which stay stopped. Once the dialog is drawn it tells main
 * so, and main waits for Quit, which lets the quit go on, or Cancel, which
 * keeps Cowork running. Main quits on its own only when no dialog says it was
 * drawn, and withdraws the ask, which closes the dialog. Mounted by App.tsx
 * beside RestartConfirmHost, so the question reaches every page.
 */
export default function QuitConfirmHost() {
  const { t } = useTranslation('factory');
  const [ask, setAsk] = useState<QuitAsk | null>(null);
  /* The dialog opens with focus on Quit. */
  const quitButton = useRef<HTMLButtonElement>(null);
  useEffect(() => factoryLaunch.onQuitAsk?.(setAsk), []);
  useEffect(() => factoryLaunch.onQuitAskClosed?.((id) => {
    setAsk((current) => (current?.id === id ? null : current));
  }), []);
  /* Tells main the dialog is drawn, for each ask it pushes, the same ask pushed again included. */
  useEffect(() => {
    if (!ask) return;
    void factoryLaunch.quitAskShown?.(ask.id).catch((error: unknown) => {
      diagnostic('renderer.factory', 'WARNING', 'quit_ask_shown_failed', error);
    });
  }, [ask]);
  if (!ask) return null;

  const answer = (quit: boolean) => {
    setAsk(null);
    void factoryLaunch.answerQuit?.(ask.id, quit).catch((error: unknown) => {
      diagnostic('renderer.factory', 'WARNING', 'quit_answer_failed', error);
    });
  };
  const cancel = () => answer(false);
  return (
    <Modal open size="sm" layer="system" labelledBy="quit-confirm-title" onClose={cancel} initialFocus={quitButton}>
      <ModalHeader id="quit-confirm-title" title={t('quitDialog.title')} onClose={cancel} />
      <ModalBody>
        {ask.agents.length > 0 && <>
          <p className="s-body" style={{ margin: 0 }}>{t('quitDialog.body', { count: ask.agents.length })}</p>
          <ul className="mb-0 mt-3 flex list-disc flex-col gap-[3px] pl-[18px] text-[13px] leading-normal text-ink">
            {ask.agents.map((agent, index) => {
              const detail = agent.workItemTitle ?? agent.projectLabel;
              return <li key={index}>
                <span className="text-ink">{agentTitle(t, { name: agent.name, flow_agent: agent.flowAgent })}</span>
                {detail && <span className="text-ink-3"> · {detail}</span>}
              </li>;
            })}
          </ul>
        </>}
        {ask.stoppedCount > 0 && <p className="s-body" style={{ margin: ask.agents.length > 0 ? '12px 0 0' : 0 }}>
          {t('quitDialog.stopped', { count: ask.stoppedCount })}
        </p>}
      </ModalBody>
      <ModalFooter cancel={<Button variant="subtle" onClick={cancel}>{t('quitDialog.cancel')}</Button>}>
        <Button ref={quitButton} variant="primary" onClick={() => answer(true)}>{t('quitDialog.quit')}</Button>
      </ModalFooter>
    </Modal>
  );
}
