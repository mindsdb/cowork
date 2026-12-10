import type { HostedAgentInfo } from '../../../../shared/factory-launch';
import { useTranslation } from '../../../lib/i18n';
import { writesCode } from '../../../../shared/factory-worktree';
import { ReclaimWorktree, useWorktreeAuthority } from '../start/WorktreeCheck';
import { AgentTerminal } from './AgentTerminal';
import { agentFolderLine, agentTopLine } from './agentPage';
import './agent-page.css';

export function HostedAgentTerminal({ agent, focused }: { agent: HostedAgentInfo; focused?: boolean }) {
  const { t } = useTranslation('factory');
  const writer = agent.running && writesCode(agent.flowAgent);
  const state = useWorktreeAuthority(writer ? agent.sessionId : null);
  return <>
    <div className="factory-agent__lines">
      <p>{t('agent.backgroundOff')}</p>
      <p>{t('agent.messagesUnchecked')}</p>
      <p className="factory-agent__top-line">{agentTopLine(agent, t)}</p>
      <p className="factory-agent__folder">{agentFolderLine(agent, t)}</p>
      {agent.setupOutput && <details className="factory-agent__setup" open>
        <summary>{t('projectResources.setup', { ns: 'code' })}</summary>
        <pre>{agent.setupOutput}</pre>
      </details>}
    </div>
    {writer && <ReclaimWorktree sessionId={agent.sessionId} name={agent.name} call={state.call} refresh={state.refresh} />}
    {/* While Cowork can't answer, keys stay on: desktop main holds them until it does. */}
    <AgentTerminal key={agent.launchSeq} sessionId={agent.sessionId} launchSeq={agent.launchSeq} focused={focused}
      findable={(agent.harness ?? 'claude_code') === 'claude_code'}
      readOnly={writer && state.call?.kind !== 'unreachable' && !(state.call?.kind === 'ok' && state.call.value.authorized)} />
  </>;
}
