import './factory-workspace-bridge';
import { StrictMode, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { WorkItemLifecycleHost } from '../cowork/factory/inbox/WorkItemLifecycleHost';
import { FactoryWorkItemActions, useWorkItemActions } from '../cowork/factory/keys/workItemActions';
import { CLOSE_BOARDS, closeResponse, doneSamples, dropSample, markedDoneSamples } from './factory-close';
import { SYNC_JOB_ID } from './factory-sample-ids';
import {
  FACTORY_COORDINATOR_PATH, FACTORY_START_PREFILL_PATH, FACTORY_TODOS_PATH, FACTORY_TRAY_NOTES_PATH, FACTORY_TRAY_SENDS_PATH,
  FACTORY_WORK_SETTINGS_PATH, isOneOf, WORK_ITEM_MODES, WORK_KINDS, type StartPrefill, type TodoCapture, type WorkItemSuggestion,
  type TraySendList, type WorkItemComment, type WorkItemEventsPage,
} from '../../shared/factory-contract';
import { CaptureDialog } from '../cowork/factory/capture/CaptureDialog';
import { openCapture } from '../cowork/factory/capture/captureStore';
import { useTodoAddedToast } from '../cowork/factory/capture/todoAddedToast';

import '../cowork/styles/globals.css';
import '../styles.css';
import '../cowork/styles/tailwind.css';
import QuitConfirmHost from '../QuitConfirmHost';
import Sidebar from '../cowork/components/Sidebar';
import { ToastProvider } from '../cowork/components/ui/Toast';
import { WorkspaceModeSwitch, type WorkspaceMode } from '../cowork/components/WorkspaceModeSwitch';
import { InboxReconnectingLine, InboxSidebarSection, InboxSnapshotProvider, useFactoryInbox, useIgnoredEnvLines } from '../cowork/factory/inbox/FactoryInbox';
import { agent, ask, fourGroups, snapshot, workItem } from '../cowork/factory/inbox/inboxFixtures';
import type { InboxSnapshot } from '../cowork/factory/inbox/inboxModel';
import { FactoryStartBox } from '../cowork/factory/start/FactoryStartBox';
import {
  FactoryProjectSettingsProvider, useOpenFactoryProjectSettings, useOpenFactorySkill,
} from '../cowork/factory/projectSettings/FactoryProjectSettings';
import type { CodeProject } from '../cowork/code/api';
import { AUTH, AUTH_SKILL_SOURCES, skillLayerRoute } from './skill-layers-scenario';
import { FactoryRail } from '../cowork/factory/workspace/FactoryRail';
import { factorySignedOut, setFactoryServiceAnswering, useFactoryAccount } from '../cowork/factory/account/useFactoryAccount';
import { FactorySignInProvider } from '../cowork/factory/account/FactorySignIn';
import { factoryCountsOf, hasCount } from '../cowork/factory/workspace/counts';
import { FactorySideBar, START_WORK_SHORTCUT } from '../cowork/factory/workspace/FactorySideBar';
import { useLibraryRequests } from '../cowork/factory/library/libraryRequests';
import { defaultPreferences } from '../cowork/factory/library/pages';
import { useWorkspaceItems } from '../cowork/factory/workspace/useWorkspaceItems';
import { useWorkspaceRestore } from '../cowork/factory/workspace/useWorkspaceRestore';
import { FactoryViewContent } from '../cowork/factory/workspace/FactoryViewContent';
import { changeLocale, useTranslation, type AppLocale } from '../lib/i18n';
import { agentsSnapshot, mailHistory, stepsAnswers, type AgentsCase } from './factory-agents-snapshot';
import { boardLayout, boardSample, CAPTURE_QUOTE, CAPTURE_SOURCE, CAPTURE_TITLE, capturedTodo, changedSample, CODEX_ASK_CASES, codexAsk,
  codexSample, type CodexAskCase, deployKeyTodo, detailsSample, LINEAR_BOARDS, linearAnswers, linearPages, linearSample, linearVersionBody,
  linearVersions, navigationPages, samplePages, SIDE_BAR_BOARDS, TODO_BOARDS, todoBoardSample, todoPages, workspaceSample } from './factory-workspace-samples';
import { FactoryAskCards } from '../cowork/factory/asks/FactoryAskCards';
import { useWorkspaceTabs } from '../cowork/factory/workspace/useWorkspaceTabs';
import { activeView } from '../cowork/factory/workspace/workspaceModel';
import { FactoryWorkspace } from '../cowork/factory/workspace/FactoryWorkspace';
import type { FactorySideBarProps, FactoryView } from '../cowork/factory/workspace/types';

/* Factory on Cowork's switch: the side bar, its rail, Welcome with the Start
   box, and the Inbox. ?board names a canvas board, whose tabs open as the
   steps that reach it; ?board=C-Details opens the sync job's page with its
   Details open, ?board=WI-Linear-a4 the page in Linear's layout,
   ?board=WI-Linear-a-Activity the same page on its Activity view,
   ?board=WI-Linear-a-History on its History view, and ?board=RT2-History
   Build's page on its History tab. Add ?picked to a Linear board to show
   the sync job's kind as Start work's pick, and ?change to show the
   coordinator's change that made it high priority, with its Undo.
   Open with `npm run dev:renderer` at /factory-workspace-fixture.html;
   ?case=cowork shows Cowork with Factory on the switch, ?collapsed the rail,
   ?dot the amber dot of an open ask, ?raildots the rail's three dots as
   R14-Nav-Rail-eng5470 draws them (2 open asks, 4 agents working, a waiting
   coordinator), ?items an Inbox with work items in its
   groups, ?view=inbox the Inbox's list in the pane, ?before Cowork with
   Factory off the switch, ?draft a Start box draft with Feature picked,
   ?hosted the picks as they read signed in, ?ask=tab with ?items the open
   ask left to its Terminal only, ?ask=still the same ask while Claude Code's
   prompt still shows past the Inbox's Allow once, which the ask keeps, ?view=agents an empty
   Agents view in the pane, ?agents=list the Agents list with R9-Agents' rows,
   ?agents=deleted D-Delete's rows, one of them with its records deleted,
   ?agents=steps the list by work item in the Normal style, with R9-Agents-
   Linear-v9's rows, costs and earlier attempts,
   ?agents=codex-cost the Codex row of D-Cost after telemetry stops arriving,
   ?agents=mail the held-message rows. Open Build's or Anton's Messages, or
   add &mail=empty, &mail=error or &mail=stale for the history's load states.
   ?restore the Inbox's list with the card after an unexpected close at 9:41
   PM with three agents open (add ?items for rows under it), ?quit the quit
   dialog for three running agents a moment after the page loads (add
   ?stopped for one agent that stays stopped), ?folder the coordinator kept
   back by a missing extra folder (alone, as after a quit and a reopen, or on
   the card with ?restore), and ?theme=dark the dark pass. The bridge
   supplies the card, the notice and the quit ask. The to-do boards
   (TODO_BOARDS) draw Capture and a to-do's page: ?board=R10-Todo the deploy
   key's to-do page, ?board=ST-Pages-Todo&load=error the same page when the
   Inbox can't load and &load=stale while Cowork reconnects, ?board=R11-Capture
   Capture on the finding's passage with the title typed over it,
   ?board=R8-Reader the passage selected under the selection toolbar (with
   &tray=note, a note on it in the tray), and
   ?board=C-Done-Todo the Done list with a to-do that Mark done ended, under
   the "To-do added" toast.
   The project's coordinator's boards: &suggested on R10-Todo
   gives the deploy key's to-do coord-auth's suggestion of Ops and Lean;
   &added=coordinator on R10-All makes "Add retry to the sync job" a work item
   the coordinator added with work_item_create, so its rows carry the
   coordinator's mark;
   &coordinator=asks on R11-Capture has coord-auth running, so Capture says
   Add also asks it, &coordinator=queues has it a Codex tab Cowork watches
   at telemetry, and &coordinator=none has none running (add ?hosted to each); ?startbox&suggested=a opens the Start box on a
   to-do coord-auth suggested Small fix and Lean for, ?startbox&suggested=b
   on the same to-do after the user picked Opus 5.5, and
   ?startbox&coordinator=running on a new work item while the coordinator
   runs, so Start's tooltip says it prepares new work.
   ?layers draws the ENG-5314 boards in their scenario (skill-layers-scenario.ts),
   with the project auth: ?layers=start the Start box draft with Feature
   picked and its skill line under it (C-StartBox-coord-eng5314; add
   ?hosted for its picks), ?layers=project auth's Project settings scrolled
   to the Skills group's Team sources with factory-skills' Show changes open
   (R12-Project-TeamSources-eng5314), and ?layers=reader the team's
   kickoff-ticket in Factory's reader, opened from those settings
   (E-Skill-v2-eng5314).
   ?codex=held opens the sync job's page in the Normal style, filling the
   window, with its Codex tab's shell permission held for the Inbox;
   ?codex=tab the same ask left to the Terminal, and ?codex=plan a Plan mode
   question. Add &layout=card for the ask's card alone, 358 px wide as
   R7-Asks-v4 draws it, and ?lng=de for another language. ?startbox draws the
   Start box as C-StartBox-k7 does, in the Normal style with Claude on the
   user's sign-in, Opus 5.5 and Medium picked in the project cowork-server:
   ?startbox=480 sets the box's width in px, and &project= names the project.
   &sample=picked holds the sample repository in that project, and
   &sample=other in a second project, factory-sample.
   &kind= picks the box's kind, such as tests, which opens the Mode pill on
   Auto on Codex · MindsHub as the Mode board draws it, &mode= picks the pill's mode, and
   &menu=mode opens the pill's menu.
   ?view=inbox&requests draws the Inbox's list with the coordinators'
   requests: engineering's coordinator asks to run a command, offers its
   Replace after compaction and asks a question, and auth's coordinator
   stopped and offers its Restart from its note. &width= sets the pane's
   width in px, such as 300 for the narrowest.
   ?signedout draws Factory while desktop main names no Factory account, in
   the Normal style: the side bar's signed-out line with Sign in in place of
   the Inbox, no Reconnecting in the footer, and Welcome's Start box with
   Start off and its Sign in line. Add ?startbox for the box at the board's
   width with the signed-in picks, and ?theme=dark for the dark pass. Add
   ?servicedown for Cowork's service not answering: the Inbox's read fails
   and its stream drops, so the footer says Reconnecting and nothing offers
   Sign in. */

const params = new URLSearchParams(window.location.search);
const serviceDown = params.has('servicedown');
if (serviceDown) setFactoryServiceAnswering(false);
/* The kinds whose shipped rows run on Codex · MindsHub, as the Mode board's
   Tests case draws them. */
const CODEX_KINDS = new Set(['tests', 'dependency_update']);
document.body.dataset.theme = params.get('theme') === 'dark' ? 'dark' : 'light';
document.body.classList.add(document.body.dataset.theme === 'dark' ? 'gf-theme-dark' : 'gf-theme-light');

const collapsed = params.has('collapsed');
// ?before draws Cowork as it was, with Factory off the switch.
const before = params.has('before');
const openAsks = params.has('dot') ? 2 : null;
const railDots = params.has('raildots');
const agentsParam = params.get('agents');
const agentsCase: AgentsCase | null = agentsParam === 'list' || agentsParam === 'deleted' || agentsParam === 'mail'
  || agentsParam === 'steps' || agentsParam === 'codex-cost'
  ? agentsParam : null;
const viewParam = agentsCase ? 'agents' : params.get('view');
const restoreCard = params.has('restore');
const folderNotice = params.has('folder');
const quitAsk = params.has('quit');
// ?restore opens on the Inbox's list, where the card shows.
const startView: FactoryView = viewParam === 'inbox' || viewParam === 'agents' ? viewParam : restoreCard || folderNotice ? 'inbox' : 'welcome';
const layersParam = params.get('layers');
const layersCase = layersParam === 'start' || layersParam === 'project' || layersParam === 'reader' ? layersParam : null;

// The Start box's width in px with ?startbox: the board's 680 unless the value names another.
const startBoxWidth = params.has('startbox') ? Number(params.get('startbox')) || 680 : null;
/* MindsHub's catalog for the Start box: Claude Code and Codex · MindsHub both run its Claude models. */
const START_BOX_MODELS = [{ id: 'opus-5-5', name: 'Claude Opus 5.5' }, { id: 'sonnet-5-5', name: 'Claude Sonnet 5.5' }, { id: 'gpt-sol-6-1', name: 'GPT-6.1 Sol' }];
const START_BOX_EFFORTS = { efforts: ['low', 'medium', 'high', 'xhigh', 'max'] };
const START_BOX_CATALOG = {
  modelProviders: { 'opus-5-5': 'anthropic', 'sonnet-5-5': 'anthropic', 'gpt-sol-6-1': 'openai' },
  modelFamilies: { 'opus-5-5': 'opus', 'sonnet-5-5': 'sonnet', 'gpt-sol-6-1': 'gpt-sol' },
  modelEfforts: { 'opus-5-5': START_BOX_EFFORTS, 'sonnet-5-5': START_BOX_EFFORTS, 'gpt-sol-6-1': START_BOX_EFFORTS },
  engineCatalog: { defaultModel: 'gpt-sol-6-1', models: START_BOX_MODELS, source: 'live' as const },
};
/* The project's coordinator's cases: its read, the to-do the Start box opens on, and its suggestion. */
const coordinatorCase = params.get('coordinator');
/* &tray=note on R8-Reader: one note on the finding's passage waits in the
   tray, for a page whose writer the notes list no longer names, so Send
   goes to the coordinator. With &coordinator=none&hosted, the project has
   no coordinator, and Send starts one first. */
const trayNoteCase = params.get('tray') === 'note';
const TRAY_NOTE = {
  note_id: 'tray-note', page_id: 'flake', project_id: 'p1', note: 'Add this to the review checklist.', created_at: new Date().toISOString(),
  anchor: { page_id: 'flake', version: 1, block_line: 11, quote: CAPTURE_QUOTE, end_quote: null, prefix: 'Keep both parts, and ', suffix: '.' },
};
const suggestedCase = params.get('suggested');
const COORDINATOR_SESSION = '5d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const SUGGESTED_TODO = '8c41d0b7-2e5a-4f93-b1c6-0d7e9a2f4b58';
const suggestionOf = (fields: Partial<WorkItemSuggestion>): WorkItemSuggestion => ({
  work_kind: null, model: null, depth: null, reason: '', coordinator_name: 'coord-auth', stored_at: new Date().toISOString(), ...fields,
});
const board = params.get('board');
const linear = board !== null && LINEAR_BOARDS.includes(board);
const todoBoard = board !== null && TODO_BOARDS.includes(board);
const loadCase = todoBoard ? params.get('load') : null;
// The preview Project has three configured kind rows and uses the harness
// default for the rest. The Linear and to-do boards name it "general", as
// they draw it, and ?layers names it auth.
const project = layersCase ? { ...AUTH, resources: [] }
  : { id: 'p1', name: startBoxWidth ? params.get('project') ?? 'cowork-server' : linear || todoBoard ? 'general' : 'engineering', resources: [] };
const AUTH_SKILL_NAMES = ['feature', 'kickoff-ticket', 'review-own-pr', 'start-work', 'sweep', 'tests', 'triage', 'tune',
  'update-deps', 'upgrade', 'verify', 'watch-ci', 'write-docs', 'write-notes'];
/* auth as Code's project list holds it, with factory-skills' kickoff-ticket switched on. */
const codeProject: CodeProject = {
  schema_version: 1, settings_revision: 'rev-1', id: AUTH.id, name: AUTH.name, resources: [], folders: [],
  skill_sources: AUTH_SKILL_SOURCES, connections: [], environment: { variables: {}, port_names: [] },
  default_engine_id: 'claude_code', default_model: '', permission_mode: 'workspace',
  created_at: '2026-12-01T09:00:00Z', updated_at: '2026-12-12T09:00:00Z',
};

// ?draft fills the Start box as the canvas's first-open board draws it.
if (params.has('draft') || layersCase === 'start') {
  sessionStorage.setItem('factory.startBox.fixture', JSON.stringify({
    projectId: project.id, text: 'Fix the flaky login test', kind: 'feature',
    pick: { model: null, effort: null, ultracode: false }, request: null, receipt: null,
  }));
} else if (startBoxWidth) {
  /* The Welcome box and the Start work tab hold the same draft. A suggested
     case starts the to-do coord-auth suggested picks for; case b after the
     user picked Opus 5.5 there. Otherwise &kind= picks the box's kind, and a
     kind whose row runs Codex · MindsHub opens on it. &mode= picks the Mode
     pill's mode in either. */
  const kindParam = params.get('kind');
  const modeParam = params.get('mode');
  const codex = CODEX_KINDS.has(kindParam ?? '');
  const text = 'Fix the flaky login test in the auth service';
  const opus = { harness: 'claude_code', launch_mode: 'own_login', model: 'claude-opus-5-5', effort: 'medium', ultracode: false };
  const mode = isOneOf(WORK_ITEM_MODES, modeParam) ? { mode: modeParam } : {};
  const draft = JSON.stringify(suggestedCase === 'a' || suggestedCase === 'b' ? {
    projectId: project.id, text, kind: null, request: null, receipt: null, workItemId: SUGGESTED_TODO, todoTitle: text, seedText: text,
    ...(suggestedCase === 'b' ? { pick: opus, ownPicks: { model: true },
      manualOpening: { prefill_source: 'harness_default', prefill: { ...opus, model: null, effort: null, mode: 'manual' } } }
      : { pick: { model: null, effort: null, ultracode: false } }),
    ...mode,
  } : {
    projectId: project.id, text: codex ? 'Add tests for the retry in the sync job' : text,
    kind: isOneOf(WORK_KINDS, kindParam) ? kindParam : null,
    pick: codex ? { harness: 'codex_engine', launch_mode: null, model: 'gpt-sol-6-1', effort: 'medium', ultracode: false } : opus,
    request: null, receipt: null, ...mode,
  });
  sessionStorage.setItem('factory.startBox.fixture', draft);
  sessionStorage.setItem('factory.startTab.fixture', draft);
  /* The column holds the box between its two 24px gutters. */
  document.head.append(Object.assign(document.createElement('style'), {
    textContent: `.factory-start-column { max-width: ${startBoxWidth + 48}px; }`,
  }));
} else {
  sessionStorage.removeItem('factory.startBox.fixture');
}

/* ?picked with a Linear board leaves the sync job's kind as Plan's
   pick, so its Kind row is the editor that changes it. */
function pickedSample(sample: typeof linearSample): typeof linearSample {
  return { ...sample, work_items: sample.work_items.map(item => ({ ...item, work_kind_fixed: false })) };
}
const picks = new Map([
  ['feature', { model: 'claude-opus-5-5', effort: 'high' }],
  ['small_fix', { model: 'claude-sonnet-5-5', effort: 'medium' }],
  ['docs', { model: 'claude-sonnet-5-5', effort: 'low' }],
  ['tests', { model: 'gpt-sol-6-1', effort: 'medium' }],
  ['dependency_update', { model: 'gpt-sol-6-1', effort: 'low' }],
]);
/* The kinds whose shipped rows start a work item in Auto (SHIPPED_PICKS in
   cowork-server's cowork/factory/kind_of_work.py). */
const AUTO_KINDS = new Set(['tests', 'docs', 'dependency_update']);
// A to-do's Mark done, Start work, Drop and Reopen run the lifecycle host's actions.
const lifecycleBoard = board && (CLOSE_BOARDS.includes(board) || todoBoard);
const populated = board && board !== 'Main' && board !== 'Terminal';
const askCase = params.get('ask');
const navigation = board !== null && SIDE_BAR_BOARDS.includes(board);
const codexParam = params.get('codex');
const codexCase = CODEX_ASK_CASES.find(name => name === codexParam) ?? null;
const codexCard = params.get('layout') === 'card' ? codexCase : null;
/* The Codex ask opened a moment before the page loaded, so a held one shows
   most of its 30 seconds. */
const codexOpenedAt = Date.now() - 2_000;
// The Linear boards, the to-do boards, the Codex asks, the Agents list by work item, the Start box and the signed-out window draw in the Normal style.
if (linear || todoBoard || codexCase || agentsCase === 'steps' || agentsCase === 'codex-cost' || startBoxWidth
  || params.has('signedout')) document.body.dataset.skin = 'normal';
const linearPicked = params.has('picked') ? pickedSample(linearSample) : linearSample;
const plain = codexCase ? codexSample(codexCase, codexOpenedAt) : agentsCase ? agentsSnapshot(agentsCase) : todoBoard ? todoBoardSample(board)
  : navigation || lifecycleBoard ? boardSample(board) : board === 'C-Details' ? detailsSample
  : linear ? (params.has('change') ? changedSample(linearPicked) : linearPicked)
  : populated ? workspaceSample : params.has('items') ? fourGroups() : snapshot();
// ?folder lists the auth project's coordinator, whom the notice names.
if (lifecycleBoard) {
  plain.work_items.push(...(board === 'C-Done-Todo' ? markedDoneSamples : doneSamples));
  plain.sessions = plain.sessions.map((row, index) => ({ ...row, launch_seq: index + 1 }));
}
if (board === 'R10-All') plain.work_items.push(dropSample);
if (params.has('suggested') && todoBoard) {
  plain.work_items = plain.work_items.map(item => (item.id === deployKeyTodo.id
    ? { ...item, suggestion: suggestionOf({ work_kind: 'ops', depth: 'lean', reason: 'One key to rotate and one CI secret to update.' }) } : item));
}
if (params.get('added') === 'coordinator' && board === 'R10-All') {
  plain.work_items = plain.work_items.map(item => (item.title === 'Add retry to the sync job' ? { ...item,
    origin: { page_id: null, session_id: COORDINATOR_SESSION, url: null, line: null, added_by: 'coordinator' as const } } : item));
}
if (suggestedCase === 'a' || suggestedCase === 'b') {
  plain.work_items.push(workItem(90, { id: SUGGESTED_TODO, item_type: 'todo', state: 'draft', title: 'Fix the flaky login test in the auth service',
    project_id: project.id, flow_step: null, agent_step: null, work_kind: null, work_kind_fixed: false,
    suggestion: suggestionOf({ work_kind: 'small_fix', depth: 'lean', reason: 'One flaky test in one fixture.' }) }));
}
/* A Codex tab coordinator Cowork watches at telemetry, which takes no typed text. */
if (coordinatorCase === 'queues') {
  plain.sessions = [...plain.sessions, agent(COORDINATOR_SESSION, null, { name: 'coord-auth', flow_agent: 'coordinator', project_id: project.id,
    harness: 'codex_tab', watch_level: 'telemetry', group: 'idle', state: 'idle' })];
}
/* ?requests: one of each of the coordinators' requests, as the Inbox's list draws them. */
const requestsCase = params.has('requests');
const paneWidth = Number(params.get('width')) || null;
const minutesBack = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const REPLACE_PROPOSAL = { harness: 'claude_code' as const, effort: null, flow_agent: 'coordinator' as const, launch_mode: 'own_login' as const,
  model: null, ultracode: false, start_line: '', replaces: 'coord-eng', proposed_by_session_id: null, proposed_by_name: null };
/* auth's stopped coordinator and the note its Restart starts from, as GET coordinator answers. */
const AUTH_STOPPED = { session_id: 'coord-auth', name: 'coord-auth', state: 'stopped', launched_at: minutesBack(300), launch_seq: 1, harness: 'claude_code' };
const AUTH_RESTART = { ask_id: 'auth-restart', session_id: 'coord-auth', kind: 'coordinator_restart', stage: 'offer', stopped_at: minutesBack(21),
  note: { page_id: 'auth-note', version: 3, markdown: 'Rotate the deploy key, then hand the CI secret to Build.', written_at: minutesBack(22),
    writer_name: 'coord-auth', writer_kind: 'session', changed_since_stop: false } };
function withRequests(sample: InboxSnapshot): InboxSnapshot {
  return { ...sample, sessions: [...sample.sessions,
    agent('coord-eng', null, { name: 'coord-engineering', flow_agent: 'coordinator', project_id: 'p1', group: 'needs_you', state: 'needs_you' }),
    agent('coord-auth', null, { name: 'coord-auth', flow_agent: 'coordinator', project_id: 'p-auth', group: 'stopped', state: 'stopped' }),
  ], open_asks: [...sample.open_asks,
    ask('eng-permission', { session_id: 'coord-eng', agent_name: 'coord-engineering', harness: 'claude_code', opened_seq: 101, opened_at: minutesBack(4),
      summary: 'Bash', grant: { type: 'command', command: 'npm run test -- --runInBand src/billing/import.test.ts', paths: [], hosts: [], arguments: [], patch: null, withheld: null, program: null, choices: [] } }),
    ask('eng-replace', { kind: 'coordinator_replace', session_id: 'coord-eng', agent_name: 'coord-engineering', opened_seq: 102, opened_at: minutesBack(3),
      summary: 'Replace the coordinator', proposal: { ...REPLACE_PROPOSAL, replace_reason: 'compacted' } }),
    ask('eng-question', { kind: 'question', source: 'mcp', expiry_effect: 'no_answer', harness: 'claude_code', session_id: 'coord-eng',
      agent_name: 'coord-engineering', opened_seq: 103, opened_at: minutesBack(2), summary: 'Which comes first, the importer’s retry or the invoice export?',
      questions: [{ text: 'Which comes first, the importer’s retry or the invoice export?', multi_select: false, is_other: true,
        options: [{ label: 'The retry', description: null }, { label: 'The export', description: null }] }] }),
    ask('auth-restart', { kind: 'coordinator_restart', project_id: 'p-auth', session_id: 'coord-auth', agent_name: 'coord-auth', opened_seq: 104,
      opened_at: minutesBack(20), summary: 'Restart the coordinator' }),
  ] };
}
const withCoordinators = requestsCase ? withRequests(plain) : plain;
const groups = folderNotice ? { ...withCoordinators, sessions: [...withCoordinators.sessions, agent('coord-1', null, {
  name: 'coord-auth', flow_agent: 'coordinator', project_id: 'p-auth', group: 'idle', state: 'idle',
})] } : withCoordinators;
const pages = navigation ? navigationPages : linear ? linearPages : todoBoard ? [...samplePages, ...todoPages] : samplePages;
const state = askCase === 'tab' || askCase === 'still'
  ? { ...groups, open_asks: groups.open_asks.map(open => ({
    ...open, answerable_in: ['tab' as const], terminal_reason: askCase === 'still' ? 'still_asks' as const : null,
    ...(askCase === 'still' && { sent_at: open.opened_at, decision: 'allow_once' }),
  })) }
  : groups;
const answer = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
/* The to-do boards' routes: Capture's Add, which lists the new Draft to-do
   on the next read, the toast's Undo, a to-do's comments, and the tray's
   empty lists, which attach it to the reader. ?load=error answers the
   Inbox's read with a 503. */
const comments = new Map<string, WorkItemComment[]>();
function todoResponse(path: string, init: RequestInit | undefined): Response | null {
  const method = init?.method ?? 'GET';
  if (loadCase === 'error' && path.endsWith('/factory/state')) return new Response(null, { status: 503 });
  if (path.endsWith(FACTORY_TODOS_PATH) && method === 'POST') {
    const capture = JSON.parse(String(init?.body)) as TodoCapture;
    const item = workItem(70 + state.work_items.length, {
      title: capture.title, item_type: 'todo', state: 'draft', flow_step: null, agent_step: null, project_id: capture.project_id,
      priority: capture.priority, due: capture.due, origin: capture.origin, created_at: new Date().toISOString(),
      changed_seq: ++state.as_of_seq,
    });
    state.work_items.push(item);
    return Response.json(item);
  }
  const commented = /\/factory\/work-items\/([^/]+)\/comments$/.exec(path);
  if (commented) {
    const id = decodeURIComponent(commented[1]);
    const list = comments.get(id) ?? [];
    if (method !== 'POST') return Response.json({ comments: list });
    const comment = { id: 'comment-' + list.length, work_item_id: id, body: JSON.parse(String(init?.body)).body,
      created_at: new Date().toISOString() };
    comments.set(id, [...list, comment]);
    return Response.json(comment);
  }
  if (method === 'DELETE' && /\/factory\/work-items\/[^/]+$/.test(path)) return new Response(null, { status: 204 });
  if (path.endsWith(FACTORY_TRAY_NOTES_PATH)) return Response.json({ notes: trayNoteCase ? [TRAY_NOTE] : [], writer: null, returned: null });
  if (trayNoteCase && /\/factory\/library\/pages\/[^/]+\/threads$/.test(path)) return Response.json([]);
  if (path.endsWith(FACTORY_TRAY_SENDS_PATH)) return Response.json({ sends: [] });
  return null;
}
let firstMailRead: number | null = null;
/* The sample project's case: &sample=picked or &sample=other. */
const sampleCase = params.get('sample');
const sampleProject = sampleCase === 'other' ? { ...project, id: 'p-factory-sample', name: 'factory-sample' } : project;
const startProjects = sampleCase === 'other' ? [project, sampleProject] : [project];
window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : input, window.location.href);
  const path = url.pathname;
  if (serviceDown && path.endsWith('/factory/state')) return Promise.reject(new TypeError('Failed to fetch'));
  if (board === 'G-AntonTab') {
    if (path.endsWith('/conversations/answer')) return answer({ id: 'answer', projectId: project.id, project: project.name,
      harness: 'anton', model: 'claude-sonnet-5-5', reasoningEffort: 'medium' });
    if (path.endsWith('/conversations/answer/items')) return answer({ items: [
      { id: 'question', role: 'user', content: 'Do API tokens live in the same table?' },
      { id: 'response', role: 'assistant', harness: 'anton', content: 'No. A browser session is a row in the sessions table, keyed by the id in its cookie, and it expires after 14 days without use. API tokens live hashed in api_tokens, and nothing expires them on their own.' },
    ], hasMore: false });
    if (path.endsWith('/responses/in-flight')) return answer({ in_flight: false });
  }
  const history = /^\/api\/v1\/factory\/sessions\/([^/]+)\/messages$/.exec(path);
  if (history && agentsCase === 'mail') {
    firstMailRead ??= Date.now();
    const mode = params.get('mail');
    if (mode === 'error' || (mode === 'stale' && Date.now() - firstMailRead > 1_000)) {
      return Promise.resolve(new Response(null, { status: 503 }));
    }
    const messages = mode === 'empty' ? [] : mailHistory(history[1]);
    const loop = messages.find(message => message.to_session === history[1] && message.wake_blocked_reason === 'loop_stopped');
    const unchanged = url.searchParams.get('revision') === 'fixture';
    return answer({ messages: unchanged ? [] : messages, unchanged, revision: 'fixture', next_cursor: null,
      loop_sender: loop ? { name: loop.from_name } : null });
  }
  if (todoBoard) {
    const response = todoResponse(path, init);
    if (response) return Promise.resolve(response);
  }
  if (lifecycleBoard) {
    const response = closeResponse(path, init, state, params.has('dirty'));
    if (response) return Promise.resolve(response);
  }
  if (path.endsWith('/factory/library/pages')) return answer({ pages });
  if (path.endsWith('/factory/library/preferences')) return answer(defaultPreferences);
  const page = pages.find(candidate => path.endsWith('/factory/library/pages/' + candidate.page_id));
  if (page) return answer(page);
  if (/\/factory\/library\/pages\/[^/]+\/read$/.test(path)) return answer({});
  const version = linear ? /\/factory\/library\/pages\/note\/versions\/(\d+)$/.exec(path) : null;
  if (version) return answer({ ...linearVersions.find(row => row.version === Number(version[1])), body_markdown: linearVersionBody(Number(version[1])) });
  if (path.endsWith('/factory/library/versions') || path.endsWith('/versions')) return answer({ versions: linear ? linearVersions : [] });
  if (path.endsWith('/projects/' + project.id)) return answer(layersCase ? codeProject : project);
  if (layersCase) {
    /* Unified projects, as Factory's server answers, so Project settings names Repositories. */
    if (path.endsWith('/coding/projects')) return answer({ items: [codeProject], unified_projects: true });
    /* The Factory group under Skills: auth keeps every kind's picks, the
       default memory folder and no extra folders. */
    if (path.endsWith('/factory/kind-of-work')) return answer([]);
    if (path.endsWith('/factory/memory-folder')) return answer({ default: null, project: null, effective: null });
    if (path.endsWith(`/factory/projects/${project.id}/extra-folders`)) return answer({ project_id: project.id, folders: [] });
    if (path.endsWith(`/factory/projects/${project.id}/shared-context`)) return answer({ project_id: project.id, enabled: false });
    /* The Skills group's chips: four of auth's fourteen skills, then "+ 10 more". */
    if (/\/skills\/?$/.test(path)) return answer({ skills: AUTH_SKILL_NAMES.map((label) => ({ label, projects: [AUTH.name] })) });
    const scenario = skillLayerRoute(url);
    if (scenario !== undefined) return answer(scenario);
  }
  if (path.endsWith('/coding/projects')) {
    return answer({ items: sampleCase ? [{ id: sampleProject.id, resources: [{ kind: 'repository', id: 'sample', name: 'factory-sample', commands: [],
      source_url: 'https://github.com/mindsdb/factory-sample', local_path: '/Users/alex/code/sample' }] }] : [], unified_projects: true });
  }
  if (path === FACTORY_START_PREFILL_PATH) {
    const kind = url.searchParams.get('work_kind') ?? '';
    /* The kind's row runs Codex · MindsHub or Claude on the user's sign-in,
       and a read for another harness gets that harness with no row's picks. */
    const rowHarness = CODEX_KINDS.has(kind) ? 'codex_engine' : 'claude_code';
    const harness = url.searchParams.get('harness') ?? rowHarness;
    const row = harness === rowHarness ? picks.get(kind) : undefined;
    return answer({
      prefill: { ...(harness === 'codex_engine' ? { harness: 'codex_engine', launch_mode: null } : { harness: 'claude_code', launch_mode: 'own_login' }),
        mode: AUTO_KINDS.has(kind) ? 'auto' : 'manual', ultracode: false, model: row?.model ?? null, effort: row?.effort ?? null },
      prefill_source: row ? 'kind_of_work_table' : 'harness_default',
    } satisfies StartPrefill);
  }
  if (requestsCase && path.endsWith(FACTORY_COORDINATOR_PATH) && url.searchParams.get('project_id') === 'p-auth') {
    return answer({ project_id: 'p-auth', name: 'auth', replies: [], started: [], coordinator: AUTH_STOPPED, lifecycle: AUTH_RESTART });
  }
  if (coordinatorCase && path.endsWith(FACTORY_COORDINATOR_PATH)) {
    /* &coordinator=none: the project has no coordinator running. */
    return answer({ project_id: project.id, name: 'coord-auth', replies: [], started: [], coordinator: coordinatorCase === 'none' ? null : {
      session_id: COORDINATOR_SESSION, name: 'coord-auth', state: 'idle', launched_at: new Date().toISOString(), launch_seq: 1,
      harness: coordinatorCase === 'queues' ? 'codex_tab' : 'claude_code' } });
  }
  if (coordinatorCase && path.endsWith(FACTORY_WORK_SETTINGS_PATH)) return answer({ suggest_picks: true, new_work_item_mode: 'manual' });
  if (path.endsWith('/factory/agents/preferences')) return answer({ work_item_id: null, harness: null, show_cost: agentsCase === 'steps' || agentsCase === 'codex-cost' });
  if (path.endsWith('/factory/state')) return answer(state);
  /* No work item has history beyond the snapshot's: its page's Activity
     shows the snapshot's launches and finishes. */
  if (/\/factory\/work-items\/[^/]+\/events$/.test(path)) {
    return answer({ items: [], as_of_seq: 0, epoch: state.epoch, more: false } satisfies WorkItemEventsPage);
  }
  if (path === FACTORY_TRAY_SENDS_PATH && url.searchParams.has('work_item_id')) return answer({ sends: [] } satisfies TraySendList);
  /* Outside the to-do boards, no work item has comments. */
  if (/\/factory\/work-items\/[^/]+\/comments$/.test(path)) return answer({ comments: [] });
  if (path.endsWith('/factory/answers')) {
    const sessionId = url.searchParams.get('session_id');
    const workItemId = url.searchParams.get('work_item_id');
    const asks = linear ? linearAnswers.filter(row => (sessionId ? row.session_id === sessionId : row.work_item_id === workItemId))
      : agentsCase === 'steps' && workItemId ? stepsAnswers(workItemId) : [];
    return answer({ asks, next_before: null });
  }
  if (path.endsWith('/security/events')) return answer({ events: [] });
  return Promise.resolve(new Response('{}', { status: 404 }));
};
window.EventSource = class extends EventTarget {
  onopen?: () => void;
  onerror?: () => void;
  private timer: ReturnType<typeof setTimeout>;
  constructor() {
    super();
    this.timer = setTimeout(() => {
      if (serviceDown) {
        this.onerror?.();
        return;
      }
      this.onopen?.();
      if (board === 'W-Conn' || loadCase === 'stale') this.timer = setTimeout(() => this.onerror?.(), 200);
    }, 10);
  }
  close() { clearTimeout(this.timer); }
} as unknown as typeof EventSource;

/* Marks the first element matching `selector` with `data-shot` once it
   renders, for a region the fixture can't wrap: the card inside the Inbox's
   own tree, or the dialog its Modal portals to the body. */
function markShot(selector: string, shot: string) {
  const mark = () => document.querySelector(selector)?.setAttribute('data-shot', shot);
  new MutationObserver(mark).observe(document.body, { childList: true, subtree: true });
}
if (restoreCard || folderNotice) markShot('.factory-restore', 'restore-card');
if (quitAsk) markShot('[role="dialog"]', 'quit-dialog');
/* C-Details draws the work item's Details open, which the page folds: the
   fixture opens them once, as soon as the page draws them. */
if (board === 'C-Details') {
  const unfold = new MutationObserver(() => {
    const toggle = Array.from(document.querySelectorAll<HTMLButtonElement>('article button[aria-expanded="false"]'))
      .find(button => button.textContent?.startsWith('Details'));
    if (!toggle) return;
    unfold.disconnect();
    toggle.click();
  });
  unfold.observe(document.body, { childList: true, subtree: true });
  markShot('article dl', 'details');
}

/* The Close board opens the real dialog on the sync job; the All board opens
   after dropping a clean work item, with its real toast and Undo callback. */
function OpenLifecycleBoard({ ready }: { ready: boolean }) {
  const actions = useWorkItemActions();
  const shown = useRef(false);
  useEffect(() => {
    if (!ready || shown.current || !actions.close || !actions.drop) return;
    shown.current = true;
    if (board === 'R10-Close') actions.close([SYNC_JOB_ID]);
    if (board === 'R10-All') actions.drop([dropSample.id]);
  }, [ready, actions]);
  return null;
}

/* R11-Capture types the board's title over the quote Capture filled in, as
   the user does, once the box shows. */
if (board === 'R11-Capture') {
  const type = new MutationObserver(() => {
    const field = document.querySelector<HTMLInputElement>('.factory-capture__field');
    if (!field) return;
    type.disconnect();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, CAPTURE_TITLE);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  type.observe(document.body, { childList: true, subtree: true });
}
/* R8-Reader selects the passage once the reader attaches its tray, which
   shows the selection toolbar over it. */
if (board === 'R8-Reader') {
  const select = new MutationObserver(() => {
    const reader = document.querySelector('[data-reader-tray]');
    const walker = reader && document.createTreeWalker(reader, NodeFilter.SHOW_TEXT);
    for (let node = walker?.nextNode(); node; node = walker?.nextNode()) {
      const start = node.textContent?.indexOf(CAPTURE_QUOTE) ?? -1;
      if (start < 0) continue;
      select.disconnect();
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + CAPTURE_QUOTE.length);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
      return;
    }
  });
  select.observe(document.body, { childList: true, subtree: true, characterData: true });
}

/* The to-do boards' first step once the Inbox has read: R10-Todo and
   ST-Pages-Todo open the to-do as its side bar row does, R11-Capture opens
   Capture on the finding's passage, and C-Done-Todo shows the toast Capture's
   Add shows. ST-Pages-Todo's load error opens the to-do once the read fails. */
function OpenTodoBoard({ inbox }: { inbox: ReturnType<typeof useFactoryInbox> }) {
  const shown = useRef(false);
  const showAdded = useTodoAddedToast('fixture', id => inbox.showItem(id, 'todo'));
  const ready = Boolean(inbox.load.snapshot) || inbox.load.failed;
  useEffect(() => {
    if (!ready || shown.current) return;
    shown.current = true;
    if (board === 'R10-Todo' || board === 'ST-Pages-Todo') inbox.showItem(deployKeyTodo.id, 'todo');
    if (board === 'R11-Capture') {
      openCapture({ quote: CAPTURE_QUOTE, sourceLabel: CAPTURE_SOURCE, origin: { page_id: 'flake', session_id: null, url: null, line: 11 } });
    }
    if (board === 'C-Done-Todo') showAdded(capturedTodo);
  }, [ready, inbox, showAdded]);
  return null;
}

/* WI-Linear-a-Activity and WI-Linear-a-History draw the page on that view,
   and RT2-History Build's page on its History tab: the fixture picks the
   pill or the tab once it renders, with its count. */
const pickedView = board === 'WI-Linear-a-Activity' ? 'Activity' : board === 'WI-Linear-a-History' || board === 'RT2-History' ? 'History' : null;
if (pickedView) {
  const pick = new MutationObserver(() => {
    const pill = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
      .find(tab => tab.textContent === pickedView || (pickedView === 'History' && /^History \d/.test(tab.textContent ?? '')));
    if (!pill) return;
    pick.disconnect();
    pill.click();
  });
  pick.observe(document.body, { childList: true, subtree: true });
}

/* &menu=mode opens the Start box's Mode pill once it shows. Base UI opens a
   Select on mousedown. */
if (startBoxWidth && params.get('menu') === 'mode') {
  const openMode = new MutationObserver(() => {
    const pill = document.querySelector<HTMLElement>('.factory-start__mode');
    if (!pill) return;
    openMode.disconnect();
    pill.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    pill.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
  });
  openMode.observe(document.body, { childList: true, subtree: true });
}

/* ?layers=project opens auth's Project settings once the page mounts, and
   ?layers=reader opens the team's kickoff-ticket from them, so the reader
   has its back link. */
function OpenLayersBoard() {
  const openProjectSettings = useOpenFactoryProjectSettings();
  const openSkill = useOpenFactorySkill();
  useEffect(() => {
    openProjectSettings(AUTH.id);
    if (layersCase === 'reader') openSkill('kickoff-ticket', { projectId: AUTH.id });
  }, [openProjectSettings, openSkill]);
  return null;
}

/* ?layers=project opens factory-skills' changes once its row shows, then
   scrolls the dialog's body to the Skills group, 13 px under the body's top
   edge, as R12-Project-TeamSources-eng5314 draws it. */
if (layersCase === 'project') {
  const showChanges = new MutationObserver(() => {
    const button = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button[aria-expanded="false"]'))
      .find(candidate => candidate.textContent === 'Show changes');
    if (!button) return;
    showChanges.disconnect();
    button.click();
  });
  showChanges.observe(document.body, { childList: true, subtree: true });
  const scroll = new MutationObserver(() => {
    const diff = document.querySelector('[role="dialog"] .factory-team-source__changes .code-diff-file');
    const group = diff?.closest('fieldset');
    /* The dialog's body is the group's nearest ancestor that scrolls. */
    let body = group?.parentElement ?? null;
    while (body && getComputedStyle(body).overflowY !== 'auto') body = body.parentElement;
    if (!group || !body) return;
    scroll.disconnect();
    body.scrollTop += group.getBoundingClientRect().top - body.getBoundingClientRect().top - 13;
  });
  scroll.observe(document.body, { childList: true, subtree: true });
  markShot('[role="dialog"]', 'project-settings');
}
if (layersCase === 'reader') markShot('[role="dialog"]', 'reader');

function Fixture() {
  const [workspace, setWorkspace] = useState<WorkspaceMode>(params.get('case') === 'cowork' || before ? 'cowork' : 'factory');
  const tabs = useWorkspaceTabs('fixture');
  // Start work gives the Start view's box the caret, as the app does.
  const [startFocus, setStartFocus] = useState<object | null>(null);
  const { open, replaceLayout } = tabs;
  const restore = useWorkspaceRestore({ scopeKey: 'fixture', enabled: board === 'R14-Relaunch',
    layout: tabs.layout, restoreLayout: tabs.restoreLayout });
  useEffect(() => {
    if (board && board !== 'R14-Relaunch') replaceLayout(boardLayout(board));
    // The Codex asks show on the sync job's page alone, as C-Details opens it.
    else if (codexCase) replaceLayout(boardLayout('C-Details'));
    else if (startView !== 'welcome') open({ kind: startView });
  }, [open, replaceLayout]);
  const route = tabs.route;
  const view = route.kind === 'workItem' ? 'inbox'
    : route.kind === 'inbox' || route.kind === 'library' || route.kind === 'agents' ? route.kind : 'welcome';
  const inbox = useFactoryInbox({ enabled: !before, storeKey: 'fixture',
    onOpen: next => open(next.kind === 'item' ? { kind: 'workItem', id: next.id } : { kind: 'inbox' }) });
  const { t } = useTranslation('factory');
  const account = useFactoryAccount();
  const requests = useLibraryRequests('fixture');
  const items = useWorkspaceItems('fixture', tabs, inbox, restore.restoredTabs, workspace === 'factory', !before, () => setWorkspace('factory'));
  const selection = { workItemId: items.describe(activeView(tabs.layout)).workItem?.id,
    agentId: route.kind === 'agent' ? route.id : undefined, pageId: route.kind === 'page' ? route.id : undefined };
  const envLines = useIgnoredEnvLines(!before, true);
  const counts = populated ? factoryCountsOf(inbox)
    : railDots ? { openAsks: 2, agents: 4, agentsWaiting: 0, coordinatorWaiting: true } : { openAsks };
  const sideBar: FactorySideBarProps = {
    view,
    views: { inbox: true, agents: true, library: true },
    counts,
    onOpen: (next) => (next === 'inbox' ? inbox.showList() : open({ kind: next })),
    rowActive: { inbox: view === 'inbox' && inbox.view.kind === 'list' },
    /* The side bar boards and the signed-out board draw the Coordinator row
       on, as the app does while it has a project to run. */
    onOpenCoordinator: navigation || railDots || params.has('signedout') ? () => {} : undefined,
    onStartWork: () => { setStartFocus({}); open({ kind: 'start' }); },
    groups: <InboxSidebarSection inbox={inbox} active={view === 'inbox'} keysActive envLines={envLines} startShortcut={START_WORK_SHORTCUT}
      selection={selection} openWorkItemIds={new Set(tabs.layout.tabs.slice(1).map(tab => tab.key.slice('workItem:'.length)))} />,
    status: <InboxReconnectingLine stale={inbox.load.stale} />,
  };
  const startProps = (sourceKey: string, focusRequest: object | null = null) => ({ embedded: true, projects: startProjects, storeKey: 'fixture',
    initialProjectId: project.id, focusRequest, onStarted: items.started.bind(null, sourceKey),
    /* The kind menu ends in Edit in Skills, as in the app. */
    ...(startBoxWidth && { models: START_BOX_MODELS, modelMeta: START_BOX_CATALOG, onOpenSkills: () => {} }) });
  /* The Start box reads the to-do's suggestion and the coordinator's watch level from the Inbox snapshot. */
  const startBox = <InboxSnapshotProvider value={inbox.load.snapshot}><FactoryStartBox {...startProps('welcome')} /></InboxSnapshotProvider>;
  const modeSwitch = collapsed ? (
    <WorkspaceModeSwitch iconOnly withFactory factoryDot={hasCount(counts.openAsks)} value="factory" onChange={setWorkspace} />
  ) : null;
  return (
    <div style={{ display: 'flex', overflow: 'hidden', padding: 9, gap: 9, ...(linear || codexCase
      /* The Linear boards and the Codex asks fill the viewport as the app
         fills its window, so a 1440 by 900 shot holds the main column a
         1440 px window does. */
      ? { width: '100vw', height: '100vh' }
      : { width: 'calc(100vw - 32px)', height: 'calc(100vh - 32px)', margin: 16 }) }} data-shot="window">
      <Sidebar
        tasks={[]}
        onNavigate={() => {}}
        showWorkspaceSwitch
        activeWorkspace={workspace}
        onWorkspaceChange={setWorkspace}
        showFactory={!before}
        factoryDot={hasCount(counts.openAsks)}
        /* As App's footer: Reconnecting while the service is down, and a
           dropped stream says nothing while Factory is signed out. */
        factoryFooterNotice={serviceDown || (inbox.load.stale && !factorySignedOut(account, !serviceDown)) ? t('workspace.reconnecting') : null}
        factoryBody={<FactorySideBar {...sideBar} />}
        factoryRail={<FactoryRail {...sideBar} onOpenSearch={() => {}} />}
        collapsed={collapsed}
        onToggleCollapsed={() => {}}
        onOpenSearch={() => {}}
      />
      <main style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', ...(paneWidth && { flex: 'none', width: paneWidth }) }} data-shot="pane">
        {workspace === 'factory' && (
          <FactoryWorkspace tabs={tabs} getTabEntry={id => inbox.latest.find(entry => entry.item.id === id)} describeRoute={items.describe}
            renderRoute={(shown, context) => <FactoryViewContent route={shown} context={context} inbox={inbox} keysActive
              storeKey="fixture" serverOnline={!serviceDown && !inbox.load.stale} requests={requests} loadProjects={async () => [project]}
              startProps={startProps(context.viewKey, shown.kind === 'start' ? startFocus : null)} models={undefined} modelMeta={undefined} projectName={id => (id === 'p-auth' ? 'auth' : project.name)}
              onOpenMemories={() => {}} onOpenArtifact={() => {}} onOutcome={items.report} />}
            modeSwitch={modeSwitch} startBox={startBox} onStartWork={sideBar.onStartWork} keysActive />
        )}
      </main>
      {lifecycleBoard && <>
        <WorkItemLifecycleHost storeKey={JSON.stringify([board, inbox.load.snapshot?.epoch])} inbox={inbox} showPending />
        <OpenLifecycleBoard ready={inbox.load.live} />
      </>}
      {todoBoard && <>
        <InboxSnapshotProvider value={inbox.load.snapshot}>
          <CaptureDialog storeKey="fixture" projects={[project]} defaultProjectId={project.id} onOpenItem={id => inbox.showItem(id, 'todo')} />
        </InboxSnapshotProvider>
        <OpenTodoBoard inbox={inbox} />
      </>}
      {quitAsk && <QuitConfirmHost />}
    </div>
  );
}

/* The Codex ask's card alone, at the width of R7-Asks-v4's card, naming its
   agent and work item as an Inbox card does. */
function CodexCard({ shown }: { shown: CodexAskCase }) {
  return <main style={{ width: 358, padding: 24, boxSizing: 'content-box' }} data-shot="codex-card">
    <FactoryAskCards asks={[codexAsk(shown, codexOpenedAt)]} onAnswer={async () => {}} onOpenTerminal={() => {}}
      workItemTitle={() => state.work_items[0]?.title} />
  </main>;
}

const locale = params.get('lng');
void (locale ? changeLocale(locale as AppLocale) : Promise.resolve()).then(() => createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ToastProvider>
      {codexCard ? <CodexCard shown={codexCard} /> : folderNotice || layersCase ? (
        <FactoryProjectSettingsProvider connections={[]} defaultEngineId="" defaultModel="" models={[]} modelMeta={{}}
          skillScopeKey="fixture" onOpenConnectors={() => {}} onOpenSkills={() => {}}
          /* As App passes it wherever Factory is available, so the Factory group follows Skills. */
          onOpenProjectKinds={layersCase ? () => {} : undefined}>
          <Fixture />
          {(layersCase === 'project' || layersCase === 'reader') && <OpenLayersBoard />}
        </FactoryProjectSettingsProvider>
      ) : lifecycleBoard ? <FactoryWorkItemActions><Fixture /></FactoryWorkItemActions>
        /* Sign in shows as the desktop app offers it, and does nothing here. */
        : <FactorySignInProvider signIn={() => {}}><Fixture /></FactorySignInProvider>}
    </ToastProvider>
  </StrictMode>,
));
