import { useEffect, useRef, useState } from 'react';
import { diagnostic } from '../shared/diagnostics';
import type { KeptOnQuit } from '../shared/factory-contract';
import type { QuitAsk } from '../shared/factory-launch';
import { Modal, ModalHeader, ModalBody, ModalFooter } from './cowork/components/ui/Modal';
import Button from './cowork/components/ui/Button';
import { agentTitle } from './cowork/factory/agents/agentsLabels';
import type { TFunction } from 'i18next';
import { currentLocale, useTranslation } from './lib/i18n';
import { factoryLaunch } from './platform/host';

/* The line that counts what waits for the user after the quit: "2 plans
   and a question are waiting for you. They'll wait on their agents' pages." Its
   parts are the non-zero counts, in the order plans, questions, requests,
   joined as the locale joins a list, with the first letter upper-cased. */
function keptLine(t: TFunction, kept: KeptOnQuit, locale: string): string {
  const parts = [
    kept.plans > 0 && t('quitDialog.keptPlans', { count: kept.plans }),
    kept.questions > 0 && t('quitDialog.keptQuestions', { count: kept.questions }),
    kept.requests > 0 && t('quitDialog.keptRequests', { count: kept.requests }),
  ].filter((part): part is string => typeof part === 'string');
  const listed = new Intl.ListFormat(locale, { type: 'conjunction' }).format(parts);
  const items = listed.charAt(0).toLocaleUpperCase(locale) + listed.slice(1);
  return t('quitDialog.kept', { items, count: kept.plans + kept.questions + kept.requests });
}

/*
 * The question desktop main asks before a quit while hosted agents run. Each
 * agent that comes back at the next open is named by its kind, with its work
 * item's title or, for the coordinator, its project, and one line counts the
 * stopped agents, which stay stopped. Another counts the plans, questions,
 * and draft PR or Linear requests that wait for the user as kept cards. Once the dialog is drawn it tells main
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
        {/* An older shell's ask carries no count, which reads as none. */}
        {ask.kept && <p className="s-body" style={{ margin: ask.agents.length > 0 || ask.stoppedCount > 0 ? '12px 0 0' : 0 }}>
          {keptLine(t, ask.kept, currentLocale())}
        </p>}
      </ModalBody>
      <ModalFooter cancel={<Button variant="subtle" onClick={cancel}>{t('quitDialog.cancel')}</Button>}>
        <Button ref={quitButton} variant="primary" onClick={() => answer(true)}>{t('quitDialog.quit')}</Button>
      </ModalFooter>
    </Modal>
  );
}
