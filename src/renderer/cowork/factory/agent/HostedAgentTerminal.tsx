import type { HostedAgentInfo } from '../../../../shared/factory-launch';
import { useId, useState } from 'react';
import { Info } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import { homeDir } from '../../../platform/host';
import Tooltip from '../../components/ui/Tooltip';
import { writesCode } from '../../../../shared/factory-worktree';
import { ReclaimWorktree, useWorktreeAuthority } from '../start/WorktreeCheck';
import { AgentTerminal } from './AgentTerminal';
import { agentFolderLine, agentTopLine } from './agentPage';
import './agent-page.css';

/* One line above a hosted agent's Terminal names the version, the picks, the
   folder and the branch a writer works on. Its info button holds the two
   notes about this Terminal, on hover or focus, and a click or a key opens
   them too, so a click never closes what it should show. The page puts it
   above the agent's open cards. */
export function HostedAgentLine({ agent, branch }: { agent: HostedAgentInfo; branch?: string | null }) {
  const { t } = useTranslation('factory');
  const notesId = useId();
  const [aboutOpen, setAboutOpen] = useState(false);
  const notes = `${t('agent.backgroundOff')} ${t('agent.messagesUnchecked')}`;
  return <p className="factory-agent__line">
    {agentTopLine(agent, t)} · <span>{agentFolderLine(agent, homeDir, writesCode(agent.flowAgent) ? branch : null)}</span>
    <Tooltip content={notes} open={aboutOpen} onOpenChange={setAboutOpen} closeOnClick={false}>
      <button type="button" className="factory-agent__about" aria-label={t('agent.aboutTerminal')} aria-describedby={notesId}
        aria-expanded={aboutOpen} onClick={() => setAboutOpen(true)}>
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
