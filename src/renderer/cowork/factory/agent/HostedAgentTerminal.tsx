import type { HostedAgentInfo } from '../../../../shared/factory-launch';
import { useId } from 'react';
import { Info } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import Tooltip from '../../components/ui/Tooltip';
import { writesCode } from '../../../../shared/factory-worktree';
import { ReclaimWorktree, useWorktreeAuthority } from '../start/WorktreeCheck';
import { AgentTerminal } from './AgentTerminal';
import { agentFolderLine, agentTopLine } from './agentPage';
import './agent-page.css';

/* One line above a hosted agent's Terminal names the version, the picks and
   the folder. Its info button holds the two notes about this Terminal. The
   page puts it above the agent's open cards. */
export function HostedAgentLine({ agent }: { agent: HostedAgentInfo }) {
  const { t } = useTranslation('factory');
  const notesId = useId();
  const notes = `${t('agent.backgroundOff')} ${t('agent.messagesUnchecked')}`;
  return <p className="factory-agent__line">
    {agentTopLine(agent, t)} · <span>{agentFolderLine(agent, t)}</span>
    <Tooltip content={notes}>
      <button type="button" className="factory-agent__about" aria-label={t('agent.aboutTerminal')} aria-describedby={notesId}>
        <Info aria-hidden size={13} />
      </button>
    </Tooltip>
    <span id={notesId} hidden>{notes}</span>
  </p>;
}

export function HostedAgentTerminal({ agent, focused }: { agent: HostedAgentInfo; focused?: boolean }) {
  const { t } = useTranslation('factory');
  const writer = agent.running && writesCode(agent.flowAgent);
  const state = useWorktreeAuthority(writer ? agent.sessionId : null);
  return <>
    {agent.setupOutput && <div className="factory-agent__lines">
      <details className="factory-agent__setup" open>
        <summary>{t('projectResources.setup', { ns: 'code' })}</summary>
        <pre>{agent.setupOutput}</pre>
      </details>
    </div>}
    {writer && <ReclaimWorktree sessionId={agent.sessionId} name={agent.name} call={state.call} refresh={state.refresh} />}
    {/* While Cowork can't answer, keys stay on: desktop main holds them until it does. */}
    <AgentTerminal key={agent.launchSeq} sessionId={agent.sessionId} launchSeq={agent.launchSeq} focused={focused}
      readOnly={writer && state.call?.kind !== 'unreachable' && !(state.call?.kind === 'ok' && state.call.value.authorized)} />
  </>;
}
