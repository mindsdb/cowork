/*
 * A project's coordinator as a page (R6-Coordinator-Load): the title row
 * with "Coordinator", its project's switcher and its state once, then its section pills and the right panel's toggle. Chat is the coordinator's
 * chat (CoordinatorPanel). Terminal is the coordinator's own Terminal, which
 * the agent page keeps mounted once it showed, so this page is the one place
 * it draws: every open of the coordinator's agent lands here
 * (coordinatorRoute). Before a start, Terminal shows with one line that says
 * when it fills. The right panel holds the Load card and Properties.
 */
import { useState, type ComponentProps } from 'react';
import { Tabs as BaseTabs } from '@base-ui/react/tabs';
import { Info } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
// @ts-expect-error ProjectPicker.jsx has no declaration file.
import ProjectPicker from '../../components/ProjectPicker';
import { AgentMessages } from '../agent/AgentMessages';
import { FactoryAgentTab } from '../agent/FactoryAgentTab';
import { isWaitingChangeCard } from '../../../../shared/factory-notifications';
import { coordinatorOf } from '../agents/agentsModel';
import { agentTitle, harnessModel } from '../agents/agentsLabels';
import type { AgentGroup, AgentHarness } from '../inbox/inboxModel';
import { hoursAndMinutes } from '../inbox/inboxLabels';
import { useNow } from '../inbox/useNow';
import { EffortChip, PillsRow, StateDot, ViewPill, type DotState } from '../parts';
import { agentDot } from '../agents/AgentRow';
import { useFactoryMemorySample } from '../useFactoryMemorySample';
import type { WorkspaceRoute } from '../workspace/workspaceModel';
import { CoordinatorChat, type CoordinatorPanelProps } from './CoordinatorPanel';
import { useCoordinator } from './useCoordinator';
import Ico from '../../components/Icons';
import { NoteResumeButton, offersNoteResume } from '../resume/NoteResumeButton';
import { FoldCard, LoadCard } from './LoadCard';
import '../start/start-box.css';
import './coordinator-page.css';

type Section = NonNullable<WorkspaceRoute['section']>;
type AgentTabProps = ComponentProps<typeof FactoryAgentTab>;

/** A project the switcher offers. */
export interface CoordinatorProject {
  id: string;
  name: string;
  display_name?: string | null;
}

/** The title row's project switcher: Cowork's project pill and menu, over the
    projects Cowork can run. A pick opens that project's coordinator. */
interface ProjectSwitch {
  projects: readonly CoordinatorProject[];
  onPickProject: (projectId: string) => void;
}

function ProjectSwitcher({ projectId, projects, onPickProject }: ProjectSwitch & { projectId: string | null }) {
  const project = projects.find(row => row.id === projectId) ?? null;
  return <span className="factory-coordinator-page__switcher">
    <ProjectPicker projects={projects} project={project}
      onChange={(next: CoordinatorProject | null) => { if (next && next.id !== projectId) onPickProject(next.id); }} />
  </span>;
}

/** The page for a route that names no project Cowork can run: the title row
    with the switcher, and a line that asks for a project, never a blank pane. */
export function CoordinatorNoProject(props: ProjectSwitch) {
  const { t } = useTranslation('factory');
  return <section className="factory-coordinator-page" aria-label={t('workspace.coordinator')}>
    <div className="factory-coordinator-page__main">
      <header className="factory-coordinator-page__title">
        <h1>{t('workspace.coordinator')}</h1>
        <ProjectSwitcher projectId={null} {...props} />
      </header>
      <p role="status" className="factory-coordinator-page__empty">{t('coordinatorPage.pickProject')}</p>
    </div>
  </section>;
}

export interface CoordinatorPageProps extends Omit<CoordinatorPanelProps, 'projectName' | 'openedFor'>, ProjectSwitch {
  /* The route this visit came from: a new open with a section picks its pill. */
  route: WorkspaceRoute;
  projectName?: string;
  inbox: AgentTabProps['inbox'];
  /* The pane shows this page, and its keys reach it. */
  active: boolean;
  focused: boolean;
  /* Opens the Agents list with its Harness filter set. */
  onOpenHarness: (harness: AgentHarness) => void;
  onBack: () => void;
  onOutcome: AgentTabProps['onOutcome'];
}

export { coordinatorOf } from '../agents/agentsModel';

/* The header's state: the coordinator's group, its dot and its word. */
interface HeaderState {
  group: AgentGroup;
  dot: DotState;
  text: string;
}

export function CoordinatorPage({ route, projectId, projectName, projects, onPickProject, inbox, active, focused, onOpenHarness, onBack, onOutcome,
  ...chat }: CoordinatorPageProps) {
  const { t } = useTranslation('factory');
  const { t: agents } = useTranslation('factoryAgents');
  const { t: inboxT } = useTranslation('factoryInbox');
  const now = useNow();
  const [picked, setPicked] = useState<Section>(route.section ?? 'chat');
  const [seen, setSeen] = useState(route);
  if (seen !== route) {
    setSeen(route);
    if (route.section) setPicked(route.section);
  }
  /* An open for a request: the Inbox's, which picks Chat, or a
     notification's that picks no other section. */
  const openedFor = route.section === 'chat' || (route.notification && !route.section) ? route : null;
  const [details, setDetails] = useState(true);
  const memory = useFactoryMemorySample(active && details)?.level ?? null;
  const rows = inbox.load.snapshot?.sessions ?? [];
  const view = useCoordinator(chat.storeKey, projectId);
  const owner = view.load.status === 'loaded' ? view.load.coordinator.coordinator : null;
  const coordinator = owner ? rows.find(row => row.session_id === owner.session_id && row.project_id === projectId)
    : view.load.status === 'loaded' ? coordinatorOf(rows.filter(row => row.group === 'ended'), projectId) : undefined;
  const hasTerminal = coordinator?.harness === 'claude_code' || coordinator?.harness === 'codex_tab';
  /* The project has no coordinator, and none that ended left a Terminal. */
  const terminalWaits = view.load.status === 'loaded' && !owner && !hasTerminal;
  const section: Section = (picked === 'terminal' && !hasTerminal && !terminalWaits) || (picked === 'messages' && !coordinator) ? 'chat' : picked;
  const project = projectName ?? projectId;
  /* A change card waits on the user without blocking the coordinator, so the
     sidecar's state for it reads on; the header reads Needs you meanwhile,
     after the coordinator ends too. */
  const changeWaits = inbox.load.snapshot?.open_asks.some(ask => ask.project_id === projectId && isWaitingChangeCard(ask)) ?? false;
  const header: HeaderState | null = changeWaits ? { group: 'needs_you', dot: 'needs_you', text: agents('groups.needs_you') }
    : coordinator && coordinator.group !== 'ended' ? {
      group: coordinator.group, dot: agentDot(coordinator),
      text: coordinator.state ? inboxT('agentStates.' + coordinator.state) : agents('groups.' + coordinator.group),
    } : null;
  /* The coordinator's note Resume shows on every pill, but on Chat only
     while its Restart card, which restarts it from its note, isn't there
     (CoordinatorPanel). */
  const restartCard = view.load.status === 'loaded' && owner !== null && view.load.coordinator.lifecycle?.kind === 'coordinator_restart';
  const noteResume = offersNoteResume(coordinator) && !(section === 'chat' && restartCard);
  const openFor = coordinator?.launched_at && coordinator.group !== 'ended' && coordinator.group !== 'stopped'
    ? hoursAndMinutes(inboxT, (now - Date.parse(coordinator.launched_at)) / 1000) : null;

  return <section className="factory-coordinator-page" aria-label={t('workspace.coordinator')}>
    <div className="factory-coordinator-page__main">
      <header className="factory-coordinator-page__title">
        <h1>{t('workspace.coordinator')}</h1>
        <ProjectSwitcher projectId={projectId} projects={projects} onPickProject={onPickProject} />
        {header && <span role="status" className="factory-coordinator-page__state" data-group={header.group}>
          <StateDot state={header.dot} />{header.text}
        </span>}
        {noteResume && <NoteResumeButton agent={coordinator} name={t('workspace.coordinator')} variant="subtle" icon={Ico.refresh(12)} className="ml-auto flex-none" />}
      </header>
      <BaseTabs.Root value={section} onValueChange={value => setPicked(value as Section)} className="factory-coordinator-page__tabs">
        <PillsRow label={t('coordinatorPage.views')} actions={<button type="button" className="factory-coordinator-page__toggle"
          aria-pressed={details} aria-label={t('coordinatorPage.details')} title={t('coordinatorPage.details')}
          onClick={() => setDetails(open => !open)}>
          <Info aria-hidden="true" size={15} />
        </button>}>
          <ViewPill value="chat">{t('agent.chat')}</ViewPill>
          {(hasTerminal || terminalWaits) && <ViewPill value="terminal">{t('agent.terminal')}</ViewPill>}
          {coordinator && <ViewPill value="messages" count={coordinator.unread_mail || undefined}>{t('agent.messages')}</ViewPill>}
        </PillsRow>
        <BaseTabs.Panel value="chat" keepMounted className="factory-coordinator-page__panel">
          <CoordinatorChat key={JSON.stringify([chat.storeKey, projectId])} view={view} projectId={projectId} projectName={project} {...chat}
            active={active && section === 'chat'} openedFor={openedFor} />
        </BaseTabs.Panel>
        {hasTerminal && coordinator && <BaseTabs.Panel value="terminal" keepMounted className="factory-coordinator-page__panel">
          <FactoryAgentTab terminalAlone sessionId={coordinator.session_id} section="terminal" navigation={route}
            notification={route.notification} active={active && section === 'terminal'} focused={focused && section === 'terminal'}
            inbox={inbox} models={chat.models} modelMeta={chat.modelMeta} onOpenPage={chat.onOpenPage} onBack={onBack} onOutcome={onOutcome} />
        </BaseTabs.Panel>}
        {terminalWaits && <BaseTabs.Panel value="terminal" className="factory-coordinator-page__panel">
          <p role="status" className="factory-coordinator-page__empty">{t('coordinator.terminalWaits')}</p>
        </BaseTabs.Panel>}
        {coordinator && <BaseTabs.Panel value="messages" className="factory-coordinator-page__panel factory-mail-panel">
          <AgentMessages key={JSON.stringify([chat.storeKey, projectId, inbox.load.snapshot?.epoch, coordinator.session_id])}
            sessionId={coordinator.session_id} name={agentTitle(t, coordinator)} agent={coordinator}
            active={active && section === 'messages'} openConversation={() => setPicked('chat')} />
        </BaseTabs.Panel>}
      </BaseTabs.Root>
    </div>
    {details && <aside className="factory-coordinator-page__details" aria-label={t('coordinatorPage.details')}>
      <LoadCard rows={rows} memory={memory} onOpenHarness={onOpenHarness} />
      {coordinator && <FoldCard title={t('coordinatorPage.properties.title')}>
        <dl className="factory-properties">
          <dt>{t('coordinatorPage.properties.project')}</dt><dd title={project}>{project}</dd>
          <dt>{t('coordinatorPage.properties.harness')}</dt><dd className="factory-properties__wraps">{harnessModel(agents, coordinator, chat.models)}</dd>
          {coordinator.harness !== 'anton' && coordinator.pick?.effort && <>
            <dt>{t('coordinatorPage.properties.effort')}</dt><dd><EffortChip harness={coordinator.harness} level={coordinator.pick.effort} /></dd>
          </>}
          {openFor && <><dt>{t('coordinatorPage.properties.openFor')}</dt><dd>{openFor}</dd></>}
        </dl>
      </FoldCard>}
    </aside>}
  </section>;
}
