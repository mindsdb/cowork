import type { HostedAgentInfo } from '../../../../shared/factory-launch';
import { useTranslation } from '../../../lib/i18n';
import { writesCode } from '../../../../shared/factory-worktree';
import Button from '../../components/ui/Button';
import { agentTitle } from '../agents/agentsLabels';
import { ReclaimWorktree, useWorktreeAuthority } from '../start/WorktreeCheck';
import { AgentTerminal } from './AgentTerminal';
import { agentFolderLine, agentTopLine } from './agentPage';
import { useRelaunch } from './useRelaunch';
import './agent-page.css';

/* A Codex tab's trust step: Codex opened with Cowork's hook definitions and
   no start line, for the user to trust the hooks in /hooks. Start again
   stops it and starts the agent with its start line. */
function TrustStep({ agent }: { agent: HostedAgentInfo }) {
  const { t } = useTranslation('factory');
  const startAgain = useRelaunch(agent.sessionId, agent.launchSeq, 'startAgain');
  return <div className="factory-agent__trust" role="note">
    <p>{t('agent.trustHooks')}</p>
    {startAgain.failed && <span className="factory-agent__trust-failed" role="alert">{t('agent.startAgainFailed')}</span>}
    <Button size="sm" variant="primary" disabled={startAgain.pending} onClick={() => void startAgain.relaunch()}>
      {t('agent.startAgain')}
    </Button>
  </div>;
}

/* `trustStep`: the agent's tab shows its trust step, which an ended agent
   no longer offers. */
export function HostedAgentTerminal({ agent, trustStep = false, focused }: { agent: HostedAgentInfo; trustStep?: boolean; focused?: boolean }) {
  const { t } = useTranslation('factory');
  const writer = agent.running && writesCode(agent.flowAgent);
  const state = useWorktreeAuthority(writer ? agent.sessionId : null);
  const codex = agent.harness === 'codex_tab';
  const name = agentTitle(t, { name: agent.name, flow_agent: agent.flowAgent });
  return <>
    <div className="factory-agent__lines">
      <p>{t(codex ? 'agent.ownCodex' : 'agent.ownClaudeCode', { agent: name })}</p>
      {/* Background sessions and /fork are Claude Code's. */}
      {!codex && <p>{t('agent.backgroundOff')}</p>}
      <p>{t('agent.messagesUnchecked')}</p>
      <p className="factory-agent__top-line">{agentTopLine(agent, t)}</p>
      <p className="factory-agent__folder">{agentFolderLine(agent, t)}</p>
      {agent.setupOutput && <details className="factory-agent__setup" open>
        <summary>{t('projectResources.setup', { ns: 'code' })}</summary>
        <pre>{agent.setupOutput}</pre>
      </details>}
    </div>
    {codex && trustStep && <TrustStep agent={agent} />}
    {writer && <ReclaimWorktree sessionId={agent.sessionId} name={agent.name} call={state.call} refresh={state.refresh} />}
    {/* While Cowork can't answer, keys stay on: desktop main holds them until it does. */}
    <AgentTerminal key={agent.launchSeq} sessionId={agent.sessionId} launchSeq={agent.launchSeq} focused={focused}
      readOnly={writer && state.call?.kind !== 'unreachable' && !(state.call?.kind === 'ok' && state.call.value.authorized)} />
  </>;
}
