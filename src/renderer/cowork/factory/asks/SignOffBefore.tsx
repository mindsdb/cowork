/*
 * "Before Build starts" in a sign-off's picks menu (NextPicksPill), as
 * D-NextMore-AskFirst and D-NextMore-SettingsUnknown draw it: the checks the
 * ask the Sign off opens would show (ProposalStart), for the pick the pill
 * holds. The branch line and its name, the permission line, the Ports line,
 * the start line with Copy, and the agent's skill lines. A Sign off sends
 * none of them: the window starts the opened ask on the pill's pick, with the
 * branch name and the start line that ask proposes (useAutoAnswers), so the
 * menu shows both read-only. The agent's launch checks show under the
 * sign-off's buttons instead (NextAgentChecks).
 *
 * The permission reading also decides the primary: a settings file that
 * reads as unknown keeps "Start build" off, as it keeps the opened ask's
 * Start off (settingsStopStart), since the launcher refuses that start only
 * after the branch and the worktree exist. The card reads it
 * (useSignOffChecks) whether or not the menu is open, and passes it in.
 *
 * All of it needs a sidecar that serves `sign-off-next-start`: an older one
 * sends no start line, names no folder for the next agent and refuses the
 * worktree preview of a sign-off, so the menu shows the picks alone and the
 * primary stays on, as before.
 */
import { useId, useState } from 'react';
import { useTranslation } from '../../../lib/i18n';
import { SIGN_OFF_NEXT_START_MARKER, type FactoryStartPick, type FlowAgent, type WorkItemMode, type WorkKind } from '../../../../shared/factory-contract';
import type { LaunchCheck } from '../../../../shared/factory-launch-checks';
import { settingsStopStart } from '../../../../shared/factory-permission';
import { writesCode } from '../../../../shared/factory-worktree';
import Button from '../../components/ui/Button';
import { copyText } from '../../lib/clipboard';
import { servesFactoryApiMarker } from '../factoryVersion';
import { useFactoryVersion } from '../useFactoryVersion';
import { refusesCodexSetting } from '../launch/LaunchChecks';
import { BranchLine } from '../start/BranchLine';
import { PermissionLine, permissionTarget, usePermissionView, type PermissionView } from '../start/PermissionLine';
import { useBranchLine } from '../start/useBranchLine';
import { useQueueOffer } from '../start/QueueLine';
import { WorktreeCheck, useWorktreePreview } from '../start/WorktreeCheck';
import { skillLines } from '../skills/skillLayerLabels';
import { useSkillDependenciesSupported } from '../skills/skillDependencies';
import { useSkillLayers } from '../skills/useSkillLayers';
import type { FactoryAsk } from './types';

/** What the card reads for an open sign-off's next agent: the permission
 * view its menu shows, and whether it keeps the primary off. */
export interface SignOffChecks {
  readonly permission: PermissionView | null;
  readonly hold: boolean;
}

/** The checks of `ask`'s next agent on `pick`, or null where the sign-off
 * opens no next agent, the sidecar doesn't serve the menu's checks, or the
 * sidecar sent no pick. */
export function useSignOffChecks({ ask, nextAgent, pick }: {
  ask: FactoryAsk;
  nextAgent: FlowAgent | null;
  pick: FactoryStartPick | null;
}): SignOffChecks | null {
  const { result: version } = useFactoryVersion({ enabled: nextAgent !== null });
  const served = nextAgent !== null && pick !== null && servesFactoryApiMarker(version, SIGN_OFF_NEXT_START_MARKER);
  const target = served ? permissionTarget(ask, pick.harness ?? 'claude_code', pick.launch_mode, ask.project_id) : null;
  const { view } = usePermissionView(target, ask.agent_folder);
  if (!served) return null;
  const reading = view?.kind === 'reading' ? view.reading : null;
  return { permission: view, hold: reading !== null && settingsStopStart(reading) };
}

export function SignOffBefore({ ask, nextAgent, agent, pick, checks, startChecks, workKind, workItemMode }: {
  ask: FactoryAsk;
  nextAgent: FlowAgent;
  /** The next agent's name, as "Build". */
  agent: string;
  pick: FactoryStartPick;
  checks: SignOffChecks;
  /** The launch checks that show under the sign-off's buttons. */
  startChecks: readonly LaunchCheck[];
  workKind: WorkKind | null;
  workItemMode: WorkItemMode | undefined;
}) {
  const { t } = useTranslation('factory');
  const startLineLabel = useId();
  const [copyStatus, setCopyStatus] = useState('');
  const harness = pick.harness ?? 'claude_code';
  const branch = useBranchLine(ask.work_item_id, nextAgent, workKind);
  /* The sidecar previews the folder of the agent the Sign off opens, with no
     part, for the sign-off's own opening, and frees its ports when the
     sign-off closes, so the opened ask takes the same numbers. */
  const opening = ask.work_item_id && ask.opened_seq && writesCode(nextAgent)
    ? { ask_id: ask.ask_id, opened_seq: ask.opened_seq, work_item_id: ask.work_item_id, flow_agent: nextAgent } : null;
  const preview = useWorktreePreview(opening);
  const queueOffer = useQueueOffer(preview.call?.kind === 'ok' ? preview.call.value : null, agent);
  const hasDependencies = useSkillDependenciesSupported();
  const skillLayers = useSkillLayers({ projectId: ask.project_id, enabled: !hasDependencies });
  const skills = !hasDependencies && skillLayers.load.status === 'ready'
    ? skillLines(skillLayers.load.layers, ask.project_id, nextAgent, workKind, harness) : [];
  /* A Codex setting Codex won't start on shows under the buttons with its
     fix, and the permission line would only name it again. */
  const permission = checks.permission?.kind === 'reading' && checks.permission.reading.harness === 'codex_tab' && refusesCodexSetting(startChecks)
    ? null : checks.permission;
  const line = ask.handoff?.kind === 'sign_off' ? ask.handoff.then?.next_start_line_heads?.[harness] ?? null : null;
  const headingId = useId();
  return <>
    <p className="factory-ask__next-start-heading" id={headingId}>{t('launch.before', { agent })}</p>
    <div className="factory-ask__next-start" role="group" aria-labelledby={headingId}>
    {branch.active && <BranchLine line={branch} agent={agent} projectId={ask.project_id} launching={false} readOnly />}
    {permission && <PermissionLine view={permission} flowAgent={nextAgent} agent={agent} workItemMode={workItemMode} model={pick.model} />}
    {opening && <WorktreeCheck call={preview.call} agent={agent} busyLine={queueOffer ?? undefined} onHolderEnded={preview.refresh} />}
    {line && <div className="factory-ask__next-start-line">
      <div className="factory-ask__next-start-line-head">
        <span id={startLineLabel}>{t('handoff.startLine')}</span>
        <Button variant="link" aria-describedby={startLineLabel} onClick={async () => {
          setCopyStatus(await copyText(line) ? 'copied' : 'copyFailed');
        }}>{t('turnActions.copy', { ns: 'chat' })}</Button>
        {copyStatus && <span role="status">{t('turnActions.' + copyStatus, { ns: 'chat' })}</span>}
      </div>
      <p className="factory-ask__next-start-line-text" aria-labelledby={startLineLabel}>{line}</p>
    </div>}
    {skills.map(skill => <p key={skill.skill} className="factory-ask__next-start-skill">{skill.text}</p>)}
    </div>
  </>;
}
