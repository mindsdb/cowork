import { useId, useState } from 'react';
import { Info, TriangleAlert } from 'lucide-react';
import type { HostedAgentInfo } from '../../../../shared/factory-launch';
import { useTranslation } from '../../../lib/i18n';
import { homeDir } from '../../../platform/host';
import Tooltip from '../../components/ui/Tooltip';
import { writesCode } from '../../../../shared/factory-worktree';
import Button from '../../components/ui/Button';
import { agentTitle } from '../agents/agentsLabels';
import type { InboxAgent } from '../inbox/inboxModel';
import { StartLine } from '../start/StartLine';
import type { StartCatalog } from '../start/StartPicks';
import { ReclaimWorktree, useWorktreeAuthority } from '../start/WorktreeCheck';
import { AgentTerminal } from './AgentTerminal';
import { agentFolderLine, agentTopLine, claudeVersion, modeLabel, restartingLine } from './agentPage';
import { AgentPicks } from './AgentPicks';
import { startAgainFailedLine } from './resumeFailedLine';
import { tookHeldGo } from './sessionEvents';
import type { TerminalKeyboard } from './terminalKeyboard';
import type { Relaunch } from './useRelaunch';
import { lineShowsPicks, type RunningPicks } from './useRunningPicks';
import { useSessionEvents } from './useSessionEvents';
import './agent-page.css';

/* What the agent's process runs on, or ran on last, where its row knows: a
   /model or /effort typed in the Terminal reaches the row, and never the
   launch that desktop main holds. */
function lastRanOn(row: InboxAgent | null | undefined): Partial<Pick<HostedAgentInfo, 'model' | 'effort' | 'ultracode'>> {
  const ran = row?.runs_on ?? row?.pick;
  return { ...(ran?.model && { model: ran.model }), ...(ran?.effort && { effort: ran.effort, ultracode: ran.ultracode === true }) };
}

/* One line above a Claude Code agent's Terminal names its harness, its picks,
   the version, the mode, the folder and the branch a writer works on. The
   page passes its one useRunningPicks, which the agent's Chat shows too.
   While the agent takes no pick at all, the line is text and names what its
   process ran on last. With no tab in this run (`agent` null), nothing knows
   the version, the mode or the folder, so the branch follows the picks.
   Its info button holds the two notes about this Terminal, on hover or focus,
   and a click or a key opens them too, so a click never closes what it should
   show. The page puts the line above the agent's open cards. A Codex tab's own
   lines sit in its Terminal (HostedAgentTerminal). The line keeps to one line:
   its text ends with … first, and the picks and the info button stay whole. */
export function HostedAgentLine({ agent, agentName, flowAgent, branch, row, picks, models, modelMeta }: StartCatalog & {
  agent: HostedAgentInfo | null; agentName: string; flowAgent: string; branch?: string | null; row?: InboxAgent | null; picks: RunningPicks;
}) {
  const { t } = useTranslation('factory');
  const notesId = useId();
  const [aboutOpen, setAboutOpen] = useState(false);
  const notes = `${t('agent.backgroundOff')} ${t('agent.messagesUnchecked')}`;
  const ownBranch = writesCode(agent?.flowAgent ?? flowAgent) ? branch : null;
  const folder = agent ? agentFolderLine(agent, homeDir, ownBranch) : ownBranch;
  const controls = lineShowsPicks(picks.control, flowAgent);
  let parts = [folder];
  if (agent && controls) parts = [claudeVersion(agent, t), modeLabel(agent, t), folder];
  else if (agent) parts = [agentTopLine({ ...agent, ...lastRanOn(row) }, t), folder];
  const line = parts.filter(Boolean).join(' · ');
  return <div className="factory-agent__line">
    {controls && <AgentPicks place="line" agentName={agentName} picks={picks} models={models} modelMeta={modelMeta} />}
    <span className="factory-agent__line-rest">
      {line && <span className="factory-agent__line-text" title={line}>{line}</span>}
      <Tooltip content={notes} open={aboutOpen} onOpenChange={setAboutOpen} closeOnClick={false}>
        <Button icon variant="subtle" size="sm" className="factory-agent__about" aria-label={t('agent.aboutTerminal')} aria-describedby={notesId}
          aria-expanded={aboutOpen} onClick={() => setAboutOpen(true)}>
          <Info aria-hidden size={13} />
        </Button>
      </Tooltip>
    </span>
    <span id={notesId} hidden>{notes}</span>
  </div>;
}

/* The trust line, by why Codex didn't run Cowork's hooks or what they can't
   ask in this folder, and by what its button does: Start or Resume. */
const TRUST_LINES = {
  untrusted: { startLine: 'agent.trustHooks', resume: 'agent.trustHooksResume' },
  notListed: { startLine: 'agent.trustHooksNotListed', resume: 'agent.trustHooksNotListedResume' },
  noWriteAsks: { startLine: 'agent.trustHooksNoWriteAsks', resume: 'agent.trustHooksNoWriteAsksResume' },
} as const;

/* A Codex tab's trust step: Codex opened with Cowork's hook definitions and
   no start line, for the user to trust the hooks in Codex's prompt or in
   /hooks. Codex runs the shell check only once it trusts them, so Start
   again waits for that trust, then stops it and starts the agent. The
   agent's tab also shows it alone, with no Terminal, for a trust step whose
   process exited before Cowork restarted. `hooksNotListed`: Codex listed
   none of Cowork's hooks when the step opened, so its line says to turn
   Codex's hooks on, since Codex offers no trust to pick. `noWriteAsks`:
   Cowork wrote no rules into the agent's folder, so the line says that
   Codex's sandbox and the user's own Codex rules decide what asks.
   `resumes`: a trust step opened in place of a resume, whose button reads
   Resume, resumes the conversation and owes no start line; after a go's
   launch the button reads Start and sends the start line. */
export function TrustStep({ startAgain, hooksNotListed = false, noWriteAsks = false, resumes = false }: {
  startAgain: Relaunch; hooksNotListed?: boolean; noWriteAsks?: boolean; resumes?: boolean;
}) {
  const { t } = useTranslation('factory');
  const line = useId();
  const refusal = startAgainFailedLine(startAgain, t);
  return <div className="factory-agent__trust" role="status" aria-labelledby={line}>
    <TriangleAlert aria-hidden size={15} className="factory-agent__trust-icon" />
    <p id={line}>{t(TRUST_LINES[hooksNotListed ? 'notListed' : noWriteAsks ? 'noWriteAsks' : 'untrusted'][resumes ? 'resume' : 'startLine'])}</p>
    {startAgain.failed && <span className="factory-agent__trust-failed" role="alert">{refusal}</span>}
    <Button size="sm" className="factory-agent__trust-action" disabled={startAgain.pending} onClick={() => void startAgain.relaunch()}>
      {t(resumes ? 'agent.trustResume' : 'agent.trustStart')}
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

/* A Claude Code agent that Cowork started again for a held approval of its
   plan, whose go Cowork didn't type: the agent waits at its prompt with its
   plan approved, so the Terminal shows the go's line, with the approval's
   note, for the user to paste. */
function UntypedPlanGo({ agent, line }: { agent: string; line: string }) {
  const { t } = useTranslation('factory');
  return <div className="factory-agent__pick-hint">
    <p className="factory-agent__note" role="status">{t('agent.planGoNotTyped', { agent })}</p>
    <StartLine text={line} />
  </div>;
}

/* `startAgain`: the trust step's Start or Resume, given while the agent's tab
   shows its trust step, which an ended agent no longer offers. The tab holds
   it, so a pending click outlives this Terminal while the tab is hidden. */
export function HostedAgentTerminal({ agent, startAgain, focused, keyboard, projectId = null }: {
  agent: HostedAgentInfo; startAgain?: Relaunch; focused?: boolean; keyboard?: TerminalKeyboard;
  /* The agent's project, whose Library stores the images pasted or dropped
     into its Terminal; null while the page doesn't know it. */
  projectId?: string | null;
}) {
  const { t } = useTranslation('factory');
  const writer = agent.running && writesCode(agent.flowAgent);
  const state = useWorktreeAuthority(writer ? agent.sessionId : null);
  const codex = agent.harness === 'codex_tab';
  const name = agentTitle(t, { name: agent.name, flow_agent: agent.flowAgent });
  /* The go that didn't type waits only while the launch it was for runs,
     and only until that launch's first prompt from the user or Cowork: a
     turn that started after the launch's own seq, other than one another
     session's message opened (tookHeldGo). That prompt, the pasted go or
     the user's own words, ends the held go
     (ClaudeRelaunchAnswer.held_plan_go). The Terminal reads the agent's
     events only while such a go shows. */
  const untypedGo = agent.running && agent.untypedPlanGo ? agent.untypedPlanGo : null;
  /* Desktop main is starting the agent again, for its plan or for saved
     picks: from before it ends the process until the agent runs again, and
     for a plan until the new launch's go typed. The Terminal sends
     none of the user's keys meanwhile, so nothing the user types lands in
     the process that ends, or ahead of the go in the one that starts. The
     page's PicksNote says so under the Terminal. */
  const restarting = restartingLine(t, name, agent) !== null;
  const { launchSeq } = agent;
  const events = useSessionEvents(agent.sessionId, { active: untypedGo !== null && launchSeq !== undefined, recordsDeleted: null, store: null });
  const prompted = launchSeq !== undefined && tookHeldGo(events.events, launchSeq);
  return <>
    {codex && startAgain && <TrustStep startAgain={startAgain} hooksNotListed={agent.hooksNotListed === true}
      noWriteAsks={agent.noWriteAsks === true} resumes={agent.resumesConversation === true} />}
    {/* A Claude Code agent's notes sit behind its line's info button (HostedAgentLine). */}
    {codex && <p className="factory-agent__note">{t('agent.ownCodex', { agent: name })}</p>}
    {/* The picker shows only while Codex runs. */}
    {codex && agent.running && agent.pickHint && <PickHint line={agent.pickHint} />}
    {untypedGo !== null && !prompted && <UntypedPlanGo agent={name} line={untypedGo} />}
    {agent.projectSkillsOff && <p className="factory-agent__top-line">{t('agent.messagesUnchecked')}</p>}
    {(codex || agent.setupOutput) && <div className="factory-agent__lines">
      {/* Codex's top line names its folder, and it has no SendMessage, so no
          messages note: other agents reach it only through the sidecar's
          mail_send tool. */}
      {codex && <p className="factory-agent__top-line">{agentTopLine(agent, t)}</p>}
      {agent.setupOutput && <details className="factory-agent__setup" open>
        <summary>{t('projectResources.setup', { ns: 'code' })}</summary>
        <pre>{agent.setupOutput}</pre>
      </details>}
    </div>}
    {writer && <ReclaimWorktree sessionId={agent.sessionId} name={name} call={state.call} refresh={state.refresh} />}
    {/* While Cowork can't answer, keys stay on: desktop main holds them until it does. */}
    <AgentTerminal key={agent.launchSeq} sessionId={agent.sessionId} launchSeq={agent.launchSeq} focused={focused} keyboard={keyboard}
      projectId={projectId} running={agent.running}
      findable={(agent.harness ?? 'claude_code') === 'claude_code'}
      readOnly={writer && state.call?.kind !== 'unreachable' && !(state.call?.kind === 'ok' && state.call.value.authorized)}
      keysOff={restarting} />
  </>;
}
