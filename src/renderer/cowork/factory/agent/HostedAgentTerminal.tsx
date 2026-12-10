import { useId } from 'react';
import { TriangleAlert } from 'lucide-react';
import type { HostedAgentInfo, ResumeFailure } from '../../../../shared/factory-launch';
import { useTranslation } from '../../../lib/i18n';
import { writesCode } from '../../../../shared/factory-worktree';
import Button from '../../components/ui/Button';
import { agentTitle } from '../agents/agentsLabels';
import { StartLine } from '../start/StartLine';
import { ReclaimWorktree, useWorktreeAuthority } from '../start/WorktreeCheck';
import { AgentTerminal } from './AgentTerminal';
import { agentFolderLine, agentTopLine } from './agentPage';
import type { Relaunch } from './useRelaunch';
import './agent-page.css';

/* Start again's refusal line: the hook trust it waits for, or a plain no. */
const START_AGAIN_REFUSALS: Partial<Record<ResumeFailure, string>> = {
  hooks_untrusted: 'agent.startAgainUntrusted',
  hooks_not_listed: 'agent.startAgainNotListed',
  hooks_unread: 'agent.startAgainUnread',
};

/* A Codex tab's trust step: Codex opened with Cowork's hook definitions and
   no start line, for the user to trust the hooks in Codex's prompt or in
   /hooks. Codex runs the shell check only once it trusts them, so Start
   again waits for that trust, then stops it and starts the agent. The
   agent's tab also shows it alone, with no Terminal, for a trust step whose
   process exited before Cowork restarted. `hooksNotListed`: Codex listed
   none of Cowork's hooks when the step opened, so its line says to turn
   Codex's hooks on, since Codex offers no trust to pick. */
export function TrustStep({ startAgain, hooksNotListed = false }: { startAgain: Relaunch; hooksNotListed?: boolean }) {
  const { t } = useTranslation('factory');
  const line = useId();
  const refusal = (startAgain.reason && START_AGAIN_REFUSALS[startAgain.reason]) ?? 'agent.startAgainFailed';
  return <div className="factory-agent__trust" role="status" aria-labelledby={line}>
    <TriangleAlert aria-hidden size={15} className="factory-agent__trust-icon" />
    <p id={line}>{t(hooksNotListed ? 'agent.trustHooksNotListed' : 'agent.trustHooks')}</p>
    {startAgain.failed && <span className="factory-agent__trust-failed" role="alert">{t(refusal)}</span>}
    <Button size="sm" className="factory-agent__trust-action" disabled={startAgain.pending} onClick={() => void startAgain.relaunch()}>
      {t('agent.startAgain')}
    </Button>
  </div>;
}

/* A Codex restore or Resume with no conversation id opens Codex's picker,
   which lists each conversation in the folder by its first message. The
   agent's own conversation starts with the go's start line, and when no row
   does, the line never ran, so the user starts a new conversation and pastes
   it. */
function PickHint({ line }: { line: string }) {
  const { t } = useTranslation('factory');
  return <div className="factory-agent__pick-hint">
    <p className="factory-agent__note">{t('agent.pickHint')}</p>
    <StartLine text={line} />
  </div>;
}

/* `startAgain`: the trust step's Start again, given while the agent's tab
   shows its trust step, which an ended agent no longer offers. The tab holds
   it, so a pending click outlives this Terminal while the tab is hidden. */
export function HostedAgentTerminal({ agent, startAgain, focused }: { agent: HostedAgentInfo; startAgain?: Relaunch; focused?: boolean }) {
  const { t } = useTranslation('factory');
  const writer = agent.running && writesCode(agent.flowAgent);
  const state = useWorktreeAuthority(writer ? agent.sessionId : null);
  const codex = agent.harness === 'codex_tab';
  const name = agentTitle(t, { name: agent.name, flow_agent: agent.flowAgent });
  return <>
    {codex && startAgain && <TrustStep startAgain={startAgain} hooksNotListed={agent.hooksNotListed === true} />}
    {/* Claude Code's line also says background sessions are off and what /fork does. */}
    <p className="factory-agent__note">{t(codex ? 'agent.ownCodex' : 'agent.ownClaudeCode', { agent: name })}</p>
    {/* The picker shows only while Codex runs. */}
    {codex && agent.running && agent.pickHint && <PickHint line={agent.pickHint} />}
    <div className="factory-agent__lines">
      {/* Claude Code's SendMessage peer messages reach its tab unchecked. Codex
          has no SendMessage: other agents reach it only through the sidecar's
          mail_send tool. */}
      {!codex && <p>{t('agent.messagesUnchecked')}</p>}
      <p className="factory-agent__top-line">{agentTopLine(agent, t)}</p>
      {/* Codex's top line already names its folder. */}
      {!codex && <p className="factory-agent__folder">{agentFolderLine(agent, t)}</p>}
      {agent.setupOutput && <details className="factory-agent__setup" open>
        <summary>{t('projectResources.setup', { ns: 'code' })}</summary>
        <pre>{agent.setupOutput}</pre>
      </details>}
    </div>
    {writer && <ReclaimWorktree sessionId={agent.sessionId} name={agent.name} call={state.call} refresh={state.refresh} />}
    {/* While Cowork can't answer, keys stay on: desktop main holds them until it does. */}
    <AgentTerminal key={agent.launchSeq} sessionId={agent.sessionId} launchSeq={agent.launchSeq} focused={focused}
      readOnly={writer && state.call?.kind !== 'unreachable' && !(state.call?.kind === 'ok' && state.call.value.authorized)} />
  </>;
}
