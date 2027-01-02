import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';

interface TerminalStatusProps {
  agent: string;
  starting: boolean;
  restarted: boolean;
  canResume: boolean;
  onOpenChat: () => void;
}

export function StartingTerminal({ agent }: { agent: string }) {
  const { t } = useTranslation('factory');
  return <p role="status" className="m-auto px-[22px] py-3 text-center text-[13px] leading-[1.5] text-ink-3">{t('agent.terminalStarting', { agent })}</p>;
}

/* The agent page and the work item each own their own Chat tab. */
export function TerminalStatus({ agent, starting, restarted, canResume, onOpenChat }: TerminalStatusProps) {
  const { t } = useTranslation('factory');
  if (starting) return <StartingTerminal agent={agent} />;
  return <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-[22px] py-6 text-center">
    <div className="my-auto flex max-w-[440px] flex-col items-center gap-4 text-[14px] leading-[22px] text-ink-2">
      <div role="status">
        <p className="mb-1 font-medium text-ink">{t(restarted ? 'agent.terminalRestarted' : 'agent.terminalNotHere', { agent })}</p>
        <p>{t('agent.terminalSavedChat')}</p>
        {canResume && <p className="text-ink-3">{t('agent.terminalResume')}</p>}
      </div>
      <Button variant="primary" onClick={onOpenChat}>{t('agent.terminalOpenChat')}</Button>
    </div>
  </div>;
}
