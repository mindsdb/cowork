import ProjectPicker from './components/ProjectPicker';
import { diagnostic } from '../../shared/diagnostics';
import { planFailureFields } from './lib/subscriptionPlan';
import { deckCopyLineKey, parseDeckCopyPrompt } from './lib/deckExport';
import { lazy, Suspense, useState, useEffect, useEffectEvent, useLayoutEffect, useCallback, useMemo, useRef } from 'react';
import { flushSync } from 'react-dom';
import Ico from './components/Icons';
import MoveToProjectModal from './components/MoveToProjectModal';
import { connectSpecFor, desktopOnlyOffer, mayConnectThroughChat, toCustomConnectionRows } from './lib/customConnect';
import { composerConnectorList } from './lib/composerConnectors';
import { toDatasourceRows, toSharedDatasourceRows } from './lib/datasourceConnectionRows';
import { buildCustomConnectorRequest } from './lib/customConnectorRequest';
import { isAntonConfigError, normalizeAntonError } from './lib/antonErrors';
import { mergeTasksFromServer } from './lib/mergeTasks';
import { createTaskListRefresher, startedCids } from './lib/taskListRefresh';
import { keepsTurnWithoutText } from './lib/stopReasons';
import { resolveConversationLoadState } from './lib/conversationLoadingGate';
import { mergeMessagePage, reconcilePaginationState, knownRowIds } from './lib/mergeMessagePage';
import {
  isDroppedStream, withoutDroppedRows, droppedError, stopReconnecting, historyEndsTurn,
  waitToRetry, reconnectDelayMs, retryAt, droppedTurnTakenOver,
} from './lib/droppedTurn';
import { stampUserMessageId, withTurnQuestion } from './lib/stampUserMessageId';
import { displayToggleMode, nextToggledSkin, styleToggleLabel } from './lib/displayToggle';
// OnboardingShell removed — the desktop shell's renderer handles terms/install/
// provider setup. The cowork app is mounted by CoworkApp.tsx only after
// those gates pass, so AppCore renders unconditionally here.
import Sidebar from './components/Sidebar';
import ThemeModal from './components/ThemeModal';
import AppShell from './components/AppShell';
import { dialogOwnsFactoryKeys, factoryChordKey, factoryTerminalOwnsControl, factoryTerminalTakesShift } from './factory/keys/factoryKeys';
import { FactoryViewContent } from './factory/workspace/FactoryViewContent';
import { useFactoryWindow } from './factory/workspace/useFactoryWindow';
import { usePageUpdateStart } from './factory/start/pageUpdateStart';
import { CaptureDialog } from './factory/capture/CaptureDialog';
import { useModelMenuSync } from './factory/start/modelMenuSync';
import { useFactoryCatalog } from './factory/start/useFactoryCatalog';
import { useCoordinatorOnEntry } from './factory/coordinator/useCoordinatorOnEntry';
import AppTitlebar from './components/AppTitlebar';
import WorkspaceModeSwitch from './components/WorkspaceModeSwitch';
import { overlayAppRegion } from './lib/appRegion';
import { shortcutLabel } from './lib/shortcut';
import { AppHeaderProvider, AppHeaderScope } from './components/appHeader';
import { ConfirmModal } from './components/ConfirmModal';
import { DeleteTaskWork, confirmedTaskWork, hasTaskWorkNote, removalWarning } from './components/DeleteTaskWork';
import { ProjectDeleteImpactNote, OTHERS_WORK, useProjectDeleteImpact } from './components/project/ProjectDeleteImpactNote';
import { Modal, ModalHeader, ModalBody } from './components/ui/Modal';
import { Button, EmptyState, Takeover, Tooltip } from './components/ui';
import { ToastProvider, useToastManager } from './components/ui/Toast';
import HomeView from './views/HomeView';
import GalleryColumn from './components/gallery/GalleryColumn';
import { composerPrefillHandler } from './lib/composerPrefill';
import { orgSwitchLanded } from '../lib/orgSwitch';
import { FINISHED_MAX, FINISHED_SEEN_KEY, finishedSummary, forgetContinueCard, pickFinishedTasks, sidebarFinishedMarks, touchedAtTurnEnd } from './lib/finishedTasks';
import { changedSinceSeen, useSeenMarks } from './hooks/useSeenMarks';
import { useHomeGallery } from './components/gallery/useHomeGallery';
import { homeGalleryInputs, homeGalleryProps } from './components/gallery/homeGalleryWiring';
import { siteLinkWaiting } from './lib/consoleHandoff';
import GalleryStarters from './components/gallery/GalleryStarters';
import DesktopOfferModal from './components/DesktopOfferModal';
import { desktopOfferAvailable } from './lib/desktopOffer';
import { galleryOffered, releasesUseCase } from './components/gallery/galleryRules';
import { ALL_CATEGORIES } from './components/gallery/galleryFilter';
import ChatView, { warmBrowser } from './views/ChatView';
import ProjectsView from './views/ProjectsView';
import ScheduledView from './views/ScheduledView';
import ScheduleTaskModal from './components/schedule/ScheduleTaskModal';
import { localFileAttachments } from './lib/localFileAttachments';
import { refusedUploadsSentence, splitRefusedUploads } from './lib/uploadFileTypes';
import { useScheduleFromAnswer } from './hooks/useScheduleFromAnswer';
import TasksView from './views/TasksView';
import ScheduleDetailView from './views/ScheduleDetailView';
import ArtifactsView from './views/ArtifactsView';
import CustomizeView from './views/CustomizeView';
import SettingsView from './views/settings/SettingsView';
import { LanguageHeaderSelect } from './views/settings/LanguageSection';
import i18n, { useTranslation } from '../lib/i18n';
import MemoriesView from './views/MemoriesView';
import UtilitiesView from './views/UtilitiesView';
import SkillsView from './views/SkillsView';
import CompareView, { startComparison } from './views/CompareView';
import './code/code.css';
import { codingApi } from './code/api';
import { UnifiedProjectsContext } from './code/UnifiedProjectsContext';
import { useUnifiedProjectsAvailable } from './code/useUnifiedProjectsAvailable';
import { useCodeModeAccess } from './code/codeModeAccess';
import { DEFAULT_CODING_AGENT_ENGINE, DEFAULT_CODING_AGENT_MODEL } from './code/defaults';
import { isActiveStatus } from './code/presentation';
import { useCodeWorkspace } from './code/useCodeWorkspace';
import { AgentResumeProvider } from './factory/resume/AgentResume';
import { FactoryProjectSettingsProvider } from './factory/projectSettings/FactoryProjectSettings';
import { requestSkillsLibrarySkill } from './factory/skills/skillsLibraryRequest';
import { useCodeModeLifecycle } from './code/useCodeModeLifecycle';
import { WorkspaceSearchModal } from './factory/search/WorkspaceSearchModal';
import { useFactorySearchStore } from './factory/search/useFactorySearchQuery';
import { codeTaskHits } from './code/searchHits';
import { projectLabel } from './lib/projectLabel';
import ConnectorPicker from './components/connector/ConnectorPicker';
import ServerOfflineHelpModal from './components/ServerOfflineHelpModal';
import ComingSoonModal from './components/ComingSoonModal';
import SharePointSetupModal, { SHAREPOINT_ENGINE } from './components/sharepoint/SharePointSetupModal';
import TeamsBotModal, { TEAMS_BOT_ENGINE } from './components/teams/TeamsBotModal';
import CustomMcpConnectModal from './components/connector/CustomMcpConnectModal';
import { disconnectCustomMcp, isCustomMcp } from './lib/customMcp';
import { disconnectPrompt } from './components/connector/ConnectionCard';
import { useSharePointImport } from './components/sharepoint/useSharePointImport';
import { applyConnectorTestEvent } from './components/datavault/connectorTestStore';
import { handleArtifactCheckEvent } from './lib/artifactCheck';
import { ModelPickerContext } from './lib/modelPickerContext';
import { onConversationRefresh } from './lib/conversationRefresh';
import { setForm as setDataVaultForm, getForm as getDataVaultForm, clearForm as clearDataVaultForm, patchForm as patchDataVaultForm, getFormState as getDataVaultFormState, moveForm as moveDataVaultForm } from './components/datavault/formStore';
import { extractFormSpec } from './components/datavault/parseFormSpec';
import { host } from '../platform/host';
import { applyFavicon, applyNavTitleColor, applyOrgFavicon } from '../lib/navBranding';
import { navBrand } from './lib/sidebarBrand';
import { getAgentLabel } from './lib/agentLabel';
import { resolveTaskProject } from './lib/resolveTaskProject';
import { canRunProject, canUseSharedResource, findDefaultProject, findPersonalProject } from './lib/sharedResourceAccess';
import {
  selectNextQueuedTask, mergeQueuesForAdoptedId, reservationReleaseDecision, finishedCids,
  runsAwaitingTheirStart, runStartProbeOutcome, RUN_START_PROBE_DELAYS_MS,
} from './lib/messageQueue';
import { loadCachedSettings } from './lib/settingsCache';
import { useOrgMode } from '../lib/orgMode';
import { getDocsEnabled } from '../lib/docsEnabled';
import { clearDraft, getDraft, moveDraft, setDraft } from './lib/draftStore';
import { carryToCode, codeDraftText } from './lib/modeSwitchDraft';
import { takeDocContext } from './lib/docViewContext';
import {
  isPendingFileAttachment,
  isReferenceOnlyAttachment,
  resolveComposerAttachmentsForSend,
} from './lib/resolveComposerAttachments';
import { clearDraftAttachments, getDraftAttachments, reloadDraftAttachmentsAfterPurge, setDraftAttachments } from './lib/draftAttachments';
import { connectEmail, returnToChat, useReturnToConnectors } from './hooks/useReturnToConnectors';
import { useDraftAttachments } from './hooks/useDraftAttachments';
import { useBreakpoint, useWindowWidth } from './hooks/useBreakpoint';
import { DockedPanelsProvider, panelCrowdsSidebar, useDockedPanels } from './lib/dockedPanels';
import { useBrowseAvailable } from './hooks/useBrowseAvailable';
import { useGoogleDrivePicker } from './hooks/useGoogleDrivePicker';
import { useNotionPagePicker } from './hooks/useNotionPagePicker';
import NotionPagePickerModal from './components/NotionPagePickerModal';
import { useAccountUser } from './hooks/useAccountUser';
import { LiveAppAvailabilityWatcher } from './hooks/useLiveAppAvailability';
import { useLibraryRequests } from './factory/library/libraryRequests';
import { useFactoryVersion } from './factory/useFactoryVersion';
import { FactoryWorkspace } from './factory/workspace/FactoryWorkspace';
import { FactorySideBar, START_WORK_SHORTCUT } from './factory/workspace/FactorySideBar';
import { FactoryRail } from './factory/workspace/FactoryRail';
import { useFactoryWorkspace } from './factory/workspace/useFactoryWorkspace';
import { factoryCountsOf, hasCount, waitingCoordinatorProject } from './factory/workspace/counts';
import { InboxReconnectingLine, InboxSidebarSection, InboxSnapshotProvider, useIgnoredEnvLines } from './factory/inbox/FactoryInbox';
import { factoryFooterReconnecting, setFactoryServiceAnswering, useFactoryAccount } from './factory/account/useFactoryAccount';
import { FactorySignInProvider } from './factory/account/FactorySignIn';
import { HarnessAccountProvider, useAntonRouteReread, useAntonSignInRoute } from './factory/account/HarnessAccountSignIn';
import { WorkItemLifecycleHost } from './factory/inbox/WorkItemLifecycleHost';
import { WorkItemRemindHost } from './factory/inbox/WorkItemRemindHost';
import { FactoryWorkItemActions } from './factory/keys/workItemActions';
import { FactoryKeysHost } from './factory/keys/FactoryKeysHost';
import { factorySourceProject, pickFactoryProject, useFactoryProject } from './factory/factoryProject';
import { FactoryProjectSwitcher } from './factory/workspace/FactoryProjectSwitcher';
import { coordinatorOf } from './factory/agents/agentsModel';
import { openAsksByProject, scopeInbox, scopeLoad, windowScope, withoutCoordinatorsOf } from './factory/workspace/projectScope';
import { skillScopeKey } from './lib/accountUser';
import { legacyVerdictForSession, purgeStaleAccountState, shouldReloadForAccountChange } from './lib/accountLocalState';
import { reset as resetOnboardingProgress } from './components/onboarding/onboardingStore';
import { useViewportZoomLock } from './hooks/useViewportZoomLock';
import { useBootDecisions } from './hooks/useBootDecisions';
import { usePendingDatasourceRefresh } from './hooks/usePendingDatasourceRefresh';
import { useServerControl } from './hooks/useServerControl';
import { useSidebarNav } from './hooks/useSidebarNav';
import { useFirstRun } from './lib/firstRun';
import { useSso } from './hooks/useSso';
import { useHubUsage } from './hooks/useHubUsage';
import { useOnAnyFinished } from './hooks/useOnAnyFinished';
import { useModelAvailabilityTriggers } from './hooks/useModelAvailabilityTriggers';
import { mindsHubConfigured, useModelListRetry } from './hooks/useModelListRetry';
import { HubUsageContext } from './lib/hubUsageContext';
import { gaugeModelId } from './lib/usageGauge';
import { usageBaseline, usageTransitions, walletCanPay } from './lib/usageWarnings';
import { createAvailabilityRefresher, mergeChangesNothing, REFRESH_SCOPE, serverHonorsRefreshScope } from './lib/modelRefresh';
import { currentTurnAnchorId, dropNoticesFromTurn, withUsageNotices } from './lib/usageNoticePlacement';
import { useThemeSkin } from './hooks/useThemeSkin';
import { useOrgBranding } from './hooks/useOrgBranding';
import { OrgBrandingNameContext } from './hooks/useOrgBrandingName';
import { windowTitleFor, withBrandingDraft } from '../lib/orgBranding';
import { productName } from '../lib/deploymentBrand';
import { STOCK_PRODUCT_NAME, STOCK_WORDMARK } from '../../shared/product-name';
import { takeSettingsDeepLink } from './lib/settingsDeepLink';
import { useAppUpdates } from './hooks/useAppUpdates';
import { restartUnderway } from '../../shared/update-banner';
import { useSchedules } from './hooks/useSchedules';
import { stopScheduleRun } from './lib/stopScheduleRun';
import { useAutoPauseNotifications } from './hooks/useAutoPauseNotifications';
import { useScheduleRunNotifications } from './hooks/useScheduleRunNotifications';
import { useNotices } from './hooks/useNotices';
import { shouldKeepAwake } from './lib/scheduleKeepAwake';
import { EAGER as WARMED_CONVERSATIONS, fetchSessions, fetchSession, fetchSessionResult, fetchConversationStatus, fetchOlderMessages, fetchConversationList, fetchProjects, fetchProjectsStrict, fetchArtifactsStrict, fetchSettings, fetchHealth,
         createProject, updateSettings, streamNewSession, streamMessage,
         streamDataVaultSubmission,
         allocateConversationId, openBrowserAt,
         deleteAttachment, searchCowork, fetchPins, pinTask, unpinTask,
         recordTaskVisit,
         runScheduleNow, fetchScheduleRuns, fetchDatasources,
         renameConversation, fetchConversationTitle, deleteConversation, deleteConversationTurn, moveTaskToProject,
         deleteProject, setDefaultProject, cancelScratchpad, cancelResponse, fetchConnector,
         deleteDatasource,
         fetchInFlightStatus, tailInFlight, fetchInFlightList, submitAnswer,
         fetchRecommendedModels, createConversation, revealInferenceKey,
         SHORT_REQUEST_TIMEOUT_MS, listDatasourceConnections, listSharedDatasourceConnections, listCustomConnections, fetchVoiceStatus, readBrowserApproveSteps, voiceV2, voiceAntonEpoch, voiceNext} from './api';
import { describeNotionReferencePages, loadNotionPageTexts } from './lib/notionReferencePages';
import { answerBody, initialStreamState, liveTurnEndedAt, reduceStream, roundText, settleRound, settleStreamingRow, visibleFirstTake } from './lib/responseStreamAdapter';
import { rebaseFigureSources } from './lib/figureSources';
import { frameScheduler } from './lib/frameScheduler';
import {
  stripStreaming,
  removeThinkingPlaceholder,
  withThinkingPlaceholder,
  markActivityDone,
  applySessionMessages,
  persistTurnState,
  removeConvTurnsFor,
} from './lib/conversationHistory';
import { noteArtifactsFromSteps, onArtifactChanged, onArtifactDeleted, onArtifactRenamed, revalidate as revalidateArtifactsStore } from './lib/artifactsStore';
import { createLatestLoader, withArtifactChange, withArtifactPublishChange, withArtifactTitle, withoutArtifact, withoutProjectArtifacts } from './lib/artifactList';
import { resolveRepairConversation } from './lib/artifactRepairChat';
import { OriginChatContext, checkOriginChat } from './lib/originChat';
import { originConversationId } from './lib/artifactIdentity';
import { isOrphanUser } from './lib/turnVisibility';
import { isArtifactTipDismissed, dismissArtifactTip, dismissIfUntouched } from './components/onboarding/onboardingStore';
import { recommendedModelOptions, providerValueToType,
         mergeRecommendedModels, routerPlanningModel, effectiveRoleModel, effectiveRoleProvider, jevOffForZdr } from './lib/settingsTransform';
import { trackDataSourceConnected, trackAgentSessionStarted, trackNewTaskMessageSent, sendWithStartVia, trackAppInstalled, trackFirstQuery, trackFirstResponse, classifyFirstResponse, trackTurnFailed, trackCodeViewOpened, trackViewOpened, trackProjectCreated, trackTaskOpened } from './lib/analytics';
import { addonEligibility } from './lib/addons';
import { useAddons } from './hooks/useAddons';
import { classifyStart } from './components/onboarding/completion';
import { useWorkspaceAttribute } from './lib/useWorkspaceAttribute';
import { MODEL_ROUTER_ID, MODEL_ROUTER, MINDSHUB_AIR_MODEL_ID, isClaudeCodeModel, isModelLocked, withoutRouterModelEntries } from './lib/modelCatalog';
import { modelRouterModelId, sendableModelPick, shownModelPick } from './lib/modelPickerOptions';
import { compareAvailable } from './lib/compareSides';
import { modelPickerMode } from '../lib/modelPicker';
import { PLATFORM_UI } from '../lib/deployment';
import { offerMobileTaskNotifications, setMobilePushNavigator } from '../lib/mobilePush';
import {
  CoworkProvider,
  CoworkRouterProvider,
  ConversationUnavailable,
  ConversationLoading,
  createCoworkRouter,
  initialNavState,
  markOptimisticConversation,
  clearOptimisticConversation,
  setKnownRowIdsProvider,
  loadConversation,
} from './CoworkRouter';
import { normalizeComposerDisabledConnections, toggleConnectionMute } from './lib/connectionMutes';
import { ConversationTranscriptsContext, transcriptLookup } from './lib/chatTranscriptContext';
import { rememberTaskBrowser } from './lib/taskBrowser';
import { newTaskBrowserOff, showsBrowserSwitch, taskBrowserOn } from './lib/browserSwitch';
import { useNativeOverlay } from './lib/nativeOverlay';
import VoiceCallWindow from './components/VoiceCallWindow';
import TopShortcuts from './components/TopShortcuts';
import BlankBrowserPanel from './components/browser/BlankBrowserPanel';
import { BrowserPanel } from './components/browser/BrowserPanel';
import { browserGridColumns } from './components/doc/docLayout';
import { Resizer } from './components/layout/SideColumn';
import { useBrowserPaneShare } from './lib/browserPaneWidth';
import { useVoiceCall, voiceCallRunning } from './lib/voice/useVoiceCall';
import { callSnapshot, lookingTask } from './lib/voice/callSnapshot';
import { APPS_FRESH_MS, createScreenContext, describeWork, lookedAt, ownWindowSensitive, splitAnswer, turnScreenDebug, withCowork } from './lib/voice/screenContext';
import { callActivity, describeCallActivity } from './lib/voice/callActivity';
import { ZDR_RECHECK_MS, bindZdrLatch, latchZdr, nextZdrRecheck, zdrRecheckWait, zdrRecheckWanted, onZdrRefusal, oncePerGap, releaseZdrLatch, setVoiceZdrOff, voiceServed, zdrEndsCall, zdrKnownOn, zdrLatchHolds, zdrRefusalNotice } from './lib/voice/zdrVoice';
import { askInTask, callTaskFor, createCallWork, createQueueWatch, sendForOwnTurn, sendUntilTurnEnd } from './lib/voice/callWork';
import { answerAntonRequest } from './lib/voice/antonRequests';
import { computerRecap, describeFound, describeScreen, describeSteps, findTasks, isRunning, noteHeard, noteSpoken, runOperator, seedComputerResults } from './lib/voice/operator';
import { describeMoveReveal, findCallProject, newCallTaskProject } from './lib/voice/callProjects';
import { useSharingOrgName } from './hooks/useOrgSharing';
import { VoiceCallContext } from './lib/voice/voiceCallContext';
import { artifactsOnScreen, changeArtifactOnScreen } from './lib/voice/screenArtifacts';
import { floatWorkWidget, generatingTitle, makesWidget, progressLines, updatingTitle, widgetTaskCandidates, widgetsForOperator } from './lib/voice/widgetCards';
import { useVoiceFeed } from './lib/voice/useVoiceFeed';
import VoiceFeed from './components/VoiceFeed';
import { widgetActions, widgetsOnScreen } from './lib/voice/screenWidgets';
import { createSeenCallBack } from './lib/voice/seenCallBack';
import { createComputerTasks } from './lib/voice/computerTasks';
import { SEND_ASK, createStepLoop } from './lib/voice/stepLoop';
import { sayLine } from './lib/voice/speechArbiter';
import { createAimThinking } from './lib/voice/aimThinking';
import {
  callNeedActions, createCallNeeds, openNeeds,
} from './lib/voice/callNeeds';
import { handBackBrowser } from './lib/browserHandBack';
import {
  carriedPageFor, desktopTaskSession, latestBrowserSessionIdIn, offTaskBrowserId, pageOriginForContext,
} from './lib/browserSession';
import { VOICES, activeElevenLabsVoice, getVoicePrefs, llmViaMindsHub, setElevenLabsVoices, setVoicePrefs, subscribeVoicePrefs, useVoicePrefs, voiceLabel } from './lib/voice/voicePrefs';
import { warmBrowserForSession } from './lib/browserWarmUp';
import { readBrowseStatus } from './lib/browseStatus';
import {
  approveCardsForPerson, browserApprovalIds, declineBrowserApproval, isAutoApprovedCard,
} from './lib/browserApproval';
import { forgetLegacyBrowserPrefs, setBrowserSettingSaver, syncBrowserPrefs } from './lib/browserPrefs';
import { normalizeVoice, setVoiceoverSaver } from './lib/voiceLibrary';
import { onAnyTurnEnd, reportTurnEnd, TURN_STOPPED, waitForTurnEnd } from './lib/voice/turnEnds';
import { stopEverything, voiceWorkPending } from './lib/voice/stopKeys';
import { operatorCallRow, sendDevText } from './lib/voice/devText';
import { SharedArtifactPreview } from './components/artifact/SharedArtifactPreview';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { UserTerminalDock } from './terminal/UserTerminalPanel';
import { useWaitForSignInTab } from './terminal/signInTab';
import { projectOnScreen } from './terminal/projectOnScreen';
import { TEXT_SLOT, withTextSlot } from './lib/textSlot';
import { terminalAvailable, useTerminalPanel } from './terminal/panelState';
import { useTerminalKeys } from './terminal/useTerminalKeys';

const CodeView = lazy(() => import('./code/CodeView'));

// The action orb thinks while the step picker, Jev, a consult or a compose works (one count for the whole window).
const aimThinking = createAimThinking((stage) => (host.computerCapabilities().includes('open_app') ? host.computerNav('aim_stage', { stage }) : null));

// Dev: the speech log's rows that go to the text log only (voice-text.jsonl), not to voice-turns.jsonl.
const DEV_TEXT_ONLY = new Set(['speech_submit', 'said', 'agent_audio', 'mic', 'call_start']);

/* One-of-ten encouraging follow-ups picked when a connect task is
 * created. Reads as a friendly nudge after the connect-intro card —
 * keeps the chat surface inviting and signals that the agent is
 * available for free-form questions about the form.
*/
const CONNECT_FOLLOWUPS = [
  'fields', 'credentials', 'unclear', 'fieldExpects', 'steps',
  'beforeSubmit', 'deeper', 'clarify', 'context', 'setup',
].map((key) => `connect.followups.${key}`);

/* Translate in the `app` namespace at the moment the text is needed. */
const tApp = (key, vars) => i18n.t(key, { ns: 'app', ...vars });
const tShell = (key, vars) => i18n.t(key, { ns: 'shell', ...vars });

/**
 * Renames a chat the server has just titled from `sent`. A chat whose title
 * is anything else (an older chat the message joined) keeps it. A failed read
 * or rename leaves the server's title.
 */
async function retitleNewChat(id, sent, title) {
  const current = await fetchConversationTitle(id);
  if (!current || !sent.startsWith(current.replace(/…$/, '').trim().slice(0, 40))) return;
  await renameConversation(id, title).catch(() => {});
}

/* A translated sentence with one value shown in bold, wherever the
   language puts it. */
function withBold(key, name, value) {
  return withTextSlot(tApp(key, { [name]: TEXT_SLOT }), <strong>{value}</strong>);
}

// Print a version/build banner to the browser console on startup so
// developers and QA can quickly confirm which releases are running.
// UI line prints immediately (build-time). The server lines print from the
// first health check AppCore makes (logServerVersions): a request of its own
// here ran before web sign-in, so it always failed there.
{
  const ui = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '?';
  const hash = typeof __GIT_HASH__ !== 'undefined' && __GIT_HASH__ ? __GIT_HASH__ : '';
  const built = typeof __BUILD_TIME__ !== 'undefined' ? __BUILD_TIME__ : '';
  diagnostic("renderer.cowork.App", "INFO", "c_cowork_c_build_info",
    '%c Cowork %c Build Info ',
    'background:#7CC4B6;color:#fff;font-weight:bold;padding:2px 6px;border-radius:3px 0 0 3px',
    'background:#334;color:#eee;padding:2px 6px;border-radius:0 3px 3px 0',
  );
  diagnostic("renderer.cowork.App", "INFO", "ui_cowork", `  UI (cowork):  ${ui}${hash ? ` (${hash})` : ''}${built ? `  built ${built}` : ''}`);
}

let serverVersionsLogged = false;
function logServerVersions(h) {
  if (serverVersionsLogged || !h || h.status === 'offline') return;
  serverVersionsLogged = true;
  diagnostic("renderer.cowork.App", "INFO", "server_cowork_server", `  Server (cowork-server):  ${h.server_version || '?'}`);
  diagnostic("renderer.cowork.App", "INFO", "agent_anton_agent", `  Agent (anton-agent):     ${h.anton_version || '?'}`);
}

// Build a short context block describing the user's current
// connect-form state. Sent appended to chat messages so the agent
// has continuous awareness of what the user is connecting and how
// far along they are. Secret values are mentioned as "(filled)" or
// "(redacted)" but their actual values are never included.
function describeConnectFormState(state) {
  if (!state) return '';
  const lines = [];
  if (state.title) lines.push(`Connector: ${state.title}`);
  if (state.methodLabel || state.method) {
    lines.push(`Selected method: ${state.methodLabel || state.method}`);
  } else {
    lines.push('Selected method: (none yet)');
  }
  const entries = Object.entries(state.fields || {});
  if (entries.length === 0) {
    lines.push('Filled fields: (none yet)');
  } else {
    const parts = entries.map(([k, v]) =>
      v === '__REDACTED__' ? `${k}: (filled, redacted)` : `${k}: ${v}`
    );
    lines.push(`Filled fields: ${parts.join('; ')}`);
  }
  return [
    '[connect form state — Anton-only context, do not echo back]',
    ...lines,
  ].join('\n');
}

// Activation gate (ENG-736): fire from the chat send/reply terminal handlers,
// not the shared reducer (it also drives non-chat probes and replay).
// trackFirstResponse dedupes once per user; wrapped so analytics can't break the turn.
function fireFirstResponse(result) {
  if (!result) return; // no terminal outcome observed — record nothing
  try {
    trackFirstResponse(result.outcome, result.reason);
  } catch {
    /* analytics must never break the turn */
  }
}

/**
 * The question a turn is currently blocked on, or null.
 *
 * Derived from the live stream steps rather than tracked separately, so it
 * cannot drift: the answered state arrives on an event and clears this by
 * construction.
 *
 * `allow_custom` travels with it because the composer has to know whether typed
 * text can be an answer at all. Absent means true — the same permissive default
 * the adapter applies (`event.allow_custom !== false`), so only an explicit
 * `false` counts as select-only.
 */
export function pendingQuestionFor(steps) {
  const pending = (steps || []).filter(
    // A position card is answered by the app itself, never by typed text.
    (s) => s.badge === 'AskUser' && !s.data?.answer && !isAutoApprovedCard(s.data),
  );
  if (pending.length === 0) return null;
  const last = pending[pending.length - 1];
  return {
    question_id: last.data.question_id,
    allow_custom: last.data.allow_custom !== false,
  };
}

/**
 * Text to put back in the composer when a question appears while messages
 * are queued.
 *
 * A message queued before the question existed was written for a different
 * purpose: auto-sending it as the answer would silently pick an option the
 * user never chose, and leaving it queued deadlocks (the queue drains on turn
 * completion, which cannot happen while the question is pending). So it goes
 * back to the user to decide.
 */
export function drainQueueToInput(queued) {
  return (queued || []).map((m) => m.text).filter(Boolean).join('\n');
}

/**
 * The files those same queued messages were carrying.
 *
 * `enqueueMessage` deliberately stores `attachments` with each item, because a
 * queue that held text only lost the user's files. Handing the text back to the
 * composer without the files reintroduces exactly that loss: the queue entry is
 * deleted immediately after the drain, so anything not returned here is gone
 * with no error, no chip, and no upload.
 *
 * Deduped by id — a drained item that gets re-queued reuses its own list, so
 * the same attachment object can appear under more than one queued message.
 */
export function drainQueueAttachments(queued) {
  const seen = new Set();
  const out = [];
  (queued || []).forEach((m) => {
    (m.attachments || []).forEach((a) => {
      if (!a || seen.has(a.id)) return;
      seen.add(a.id);
      out.push(a);
    });
  });
  return out;
}

/**
 * The live steps with one question removed.
 *
 * Retiring a dead card must not blank the whole mirror: if a DIFFERENT question
 * in the same conversation is genuinely live, blanking drops its interception,
 * and nothing re-arms it — the mirror is only rewritten by a stream event, and
 * while a question is pending no further events arrive. The composer would stop
 * redirecting, the next send would queue behind a turn that cannot complete,
 * and it would sit there until the server's 300 s timeout.
 *
 * No questionId (a caller that cannot say which question died) falls back to
 * the blanket clear.
 */
export function retireQuestionFromSteps(steps, questionId) {
  if (!questionId) return [];
  return (steps || []).filter(
    (s) => !(s.badge === 'AskUser' && s.data?.question_id === questionId),
  );
}

/**
 * Decides whether a freshly-appeared question should hand a task's queued
 * messages back to the composer: which key the messages sit under, and which
 * conversation the text must be handed back to.
 *
 * Those are not always the same id. `enqueueMessage` keys the queue by the id
 * the task had when the message was typed, and `adoptServerId` renames the task
 * without re-keying the queue — so a message queued before `response.created`
 * lands stays filed under a now-dead `tmp-…` id. The queue therefore has to be
 * looked up across every id the stream is known by, while the redirect must be
 * keyed by the id the task actually has now, or ChatView (which renders the
 * adopted id) would never match it and the text would be lost.
 *
 * `taskIds[0]` is the current id by construction: every caller passes the
 * stream's live `resolvedId` first, followed by the id it started with.
 *
 * Pure so the decision can be tested without a stream. Returns null when
 * nothing should happen, else {taskId, queueTaskId, questionId, text,
 * attachments, itemIds}. The
 * caller is responsible for adding `questionId` to the drained set
 * synchronously, before any setState — that is what makes the drain
 * exactly-once even though clearing the queue is async.
 */
export function planQueueDrain(steps, taskIds, queues, drainedQuestionIds) {
  const pending = pendingQuestionFor(steps);
  if (!pending) return null;
  if (drainedQuestionIds?.has(pending.question_id)) return null;
  const ids = (taskIds || []).filter(Boolean);
  // An add-on whose request is still out (ENG-4194) stays put: the server may
  // yet add it to the turn, and handing it back as well would send it twice.
  const drainable = (tid) => ((queues || {})[tid] || []).filter((q) => !q?.addonPending);
  const queueTaskId = ids.find((tid) => drainable(tid).length > 0);
  if (!queueTaskId) return null;
  const items = drainable(queueTaskId);
  return {
    taskId: ids[0],
    queueTaskId,
    questionId: pending.question_id,
    text: drainQueueToInput(items),
    attachments: drainQueueAttachments(items),
    itemIds: items.map((q) => q.id),
  };
}

/**
 * What a composer send should do when a question may be pending.
 *
 * `submitAnswer` never throws — it maps every failure onto a status — so the
 * caller cannot tell "the text became the answer" from "the answer was lost"
 * without looking at the status. This makes that exhaustive:
 *
 *   - `send`     — no question pending, or the question is gone: run the
 *                  normal send so the user's text is never discarded.
 *                  `release: true` additionally means the stale question must
 *                  be dropped from the live-steps mirror — and `questionId`
 *                  says WHICH one, so the caller retires that question instead
 *                  of blanking the mirror and taking a live sibling's
 *                  interception with it (see retireQuestionFromSteps).
 *   - `consumed` — the text became the answer; the send is over.
 *   - `fail`     — the submit failed in a way the user can retry. The caller
 *                  throws `message` so the composer surfaces it and keeps the
 *                  typed text (see Composer's handleSend).
 *   - `blocked`  — the question does not take typed answers, so nothing is sent
 *                  at all. Handled exactly like `fail` by the caller (message
 *                  surfaced, text kept), but decided before any network call.
 */
export async function resolvePendingAnswer({ steps, conversationId, text, submit }) {
  const pending = pendingQuestionFor(steps);
  if (!pending) return { action: 'send' };
  const payload = { text };
  // A select-only question rejects free text server-side (INVALID_OPTION → 400),
  // and its card deliberately renders no place to type — so the composer is the
  // only place left, and what lands here is usually not an answer at all
  // ("cancel, I changed my mind"). Submitting it produced a 400 and a toast
  // saying the answer was rejected, about a message that was never an answer,
  // with no way out. Decide it here instead, before any network call, and say
  // what does work. Sending it as a normal message is not an option: it would
  // queue behind the turn this question is blocking.
  if (pending.allow_custom === false && payload.text && !payload.values) {
    return {
      action: 'blocked',
      message: tApp('askUser.selectOnly'),
    };
  }
  const result = await submit(conversationId, pending.question_id, payload);
  const status = result?.status;
  if (status === 'not_found' || status === 'already_answered') {
    // The question died with its run (or someone else answered it). The typed
    // text was written as an answer, but it is still the user's words — send
    // it as a message rather than dropping it on the floor.
    return { action: 'send', release: true, questionId: pending.question_id };
  }
  if (status === 'error' || status === 'rejected') {
    return {
      action: 'fail',
      message: status === 'rejected'
        ? tApp('askUser.rejected')
        : tApp('askUser.sendFailed'),
    };
  }
  // A success body carries no `status` at all (`{accepted: true}`) — api.js
  // only sets one for the failures above. So "no status" means the text became
  // the answer, while any status we do NOT recognise is one the server grew
  // later: release and send it, rather than silently swallowing the text.
  if (status) return { action: 'send', release: true, questionId: pending.question_id };
  return { action: 'consumed' };
}

// Google-Drive-picked files carry no real attachment id (see
// isReferenceOnlyAttachment), so unlike a normal attachment the
// agent gets no signal at all that a message's "this file" refers to
// one of them. Named explicitly here so Anton can resolve the
// reference — same hidden-context pattern as describeConnectFormState.
/** What the agent is told about the page open in the browser a new task was
    sent beside: only the site's origin (pageOriginForContext), never text the
    site chose, so nothing the page wrote reads as the person's request. */
function describeOpenBrowserPage(origin) {
  return [
    '[The browser beside this request — Anton-only context, do not echo back]',
    `When they sent this, the user had a page from ${origin} open in the shared browser.`,
    'That page is open in this task\'s browser now; if the request is about it, read it there.',
  ].join('\n');
}

function describeGoogleDriveReferenceFiles(reference) {
  const drive = (reference || []).filter((a) => a.source === 'gdrive');
  if (!drive.length) return '';
  const lines = drive.map((f) => `- ${f.name || 'untitled'} (Drive file id: ${f.driveFileId || f.id})`);
  return [
    '[Google Drive files added via the picker for this message — Anton-only context, do not echo back]',
    'The user just added the following Google Drive file(s). When they refer to "this file"/"these files" '
      + 'in the message above, they mean these — read them with files.get(fileId=...):',
    ...lines,
  ].join('\n');
}

function describeReferenceAttachments(reference, notionTexts) {
  return [describeGoogleDriveReferenceFiles(reference), describeNotionReferencePages(reference, notionTexts)]
    .filter(Boolean).join('\n\n');
}

// Open the data-vault form modal for a form the agent just streamed.
// Called from the stream `onDone` handlers — the deterministic, fires-
// exactly-once-per-turn place to do this. We can't rely on the
// in-markdown MarkdownCode path: by the time the streamed block is
// `complete`, its message has committed to history and mounts
// already-complete, so MarkdownCode's "historical replay" guard
// (which exists to stop dismissed forms reappearing on navigation)
// suppresses the dispatch. onDone only runs for a live turn, so it
// has no such ambiguity. No-op for the overwhelming majority of turns
// that carry no form fence.
function openStreamedForm(conversationId, finalContent) {
  if (!conversationId || !finalContent) return;
  let result;
  try {
    result = extractFormSpec(finalContent);
  } catch {
    return;
  }
  if (result.found && result.spec) {
    setDataVaultForm(conversationId, result.spec);
  }
}

async function loadSessionMessagesWithRetry(
  cid,
  { isLive = false, isServerInFlight = false, skipLocalSidecar = false, timeoutMs, unmountedRef } = {},
) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt > 0) {
      await new Promise((resolve) => { setTimeout(resolve, 50 * attempt); });
    }
    if (unmountedRef?.current) return null;
    const fresh = await fetchSession(cid, { timeoutMs });
    if (unmountedRef?.current) return null;
    if (!fresh || !Array.isArray(fresh.messages)) continue;
    return {
      // Only the most recent page — the caller merges this
      // against whatever it already has, rather than replacing wholesale.
      messages: applySessionMessages(cid, fresh.messages, { isLive, isServerInFlight, skipLocalSidecar }),
      disabledConnections: fresh.disabledConnections,
      hasMoreMessages: fresh.hasMoreMessages ?? false,
      messagesCursor: fresh.messagesCursor ?? null,
    };
  }
  return null;
}

// How long to wait before the next `GET /schedules/` poll:
// - close to the soonest due schedule (so a background run shows up promptly)
// - but never more than MAX (a heartbeat for cross-client changes / clock drift)
// - and never less than MIN (so an overdue-but-not-yet-processed schedule can't turn into a busy loop).
// RUN_BUFFER gives the time to actually finish task before we go check.
// A failed read of /voice/status is tried again this many times in all,
// waiting a little longer each time.
const VOICE_STATUS_TRIES = 4;
const VOICE_STATUS_RETRY_MS = 15_000;
const SCHEDULE_POLL_MAX_DELAY_MS = 10 * 60 * 1000;
const SCHEDULE_POLL_MIN_DELAY_MS = 60 * 1000;
const SCHEDULE_POLL_RUN_BUFFER_MS = 60 * 1000;

function nextPollDelay(schedules) {
  // A run in flight: poll at the floor so the Running state clears soon
  // after the run finishes — nothing else refreshes it.
  if ((schedules || []).some((s) => s.running)) return SCHEDULE_POLL_MIN_DELAY_MS;
  const dueTimes = (schedules || [])
    .filter((s) => s.enabled && s.nextRunAt)
    .map((s) => new Date(s.nextRunAt).getTime())
    .filter(Number.isFinite);
  if (dueTimes.length === 0) return SCHEDULE_POLL_MAX_DELAY_MS;
  const earliest = Math.min(...dueTimes);
  const untilDue = earliest - Date.now() + SCHEDULE_POLL_RUN_BUFFER_MS;
  return Math.min(SCHEDULE_POLL_MAX_DELAY_MS, Math.max(untilDue, SCHEDULE_POLL_MIN_DELAY_MS));
}

/* The trailing questions the server refused with a 409 (`turn_in_progress`),
   each with the sentence under it, or [] when the transcript does not end
   with one. The server never saved them, so a refetch of saved history would
   drop them; the caller appends them after it. */
export function unsavedRefusedQuestions(messages) {
  const rows = Array.isArray(messages) ? messages : [];
  let start = rows.length;
  while (
    start >= 2
    && rows[start - 1]?.role === 'error'
    && rows[start - 1].code === 'turn_in_progress'
    && rows[start - 2]?.role === 'user'
  ) {
    start -= 2;
  }
  return rows.slice(start);
}

// Monotonic token guarding project-detail resolution. A `/projects/:id` fetch
// captures the token with begin() and applies its result only while isCurrent()
// still holds. Both starting a newer detail (begin) AND leaving detail — to the
// grid, Home, or any other route (leave) — advance the token, so a slow
// `/projects/:A` response can neither overwrite a later `/projects/:B` nor
// re-select A after the user has navigated away (e.g. Back to the grid).
export function makeProjectDetailToken() {
  let current = 0;
  return {
    begin: () => ++current,
    leave: () => { current += 1; },
    isCurrent: (captured) => captured === current,
  };
}

export default function App() {
  return (
    <ToastProvider>
      <FactoryWorkItemActions><AppCore /></FactoryWorkItemActions>
    </ToastProvider>
  );
}

// The picks a send to `task` goes back to the default on: its own Model Router
// or "Operator default" pick, and an effort the composer left on "Default"
// (''). Both go out as no value, which cowork-server reads as "keep the saved
// pick", as it must for a pinned model the picker no longer offers. Naming
// them in reset_picks makes the server clear them, so a reload shows the
// default too. A same-tick override sends a value, so it resets nothing.
export function turnResetPicks(task, { modelOverride, effortOverride } = {}) {
  return [
    ...(!modelOverride && task?.model === MODEL_ROUTER_ID ? ['model'] : []),
    ...(effortOverride == null && task?.reasoningEffort === '' ? ['reasoning_effort'] : []),
  ];
}

// Cmd+K's starting list before anything is typed: the five most recently
// updated tasks and the first three projects, from state App already holds.
export function searchRecents(tasks, projects) {
  const labelFor = (task) => {
    const project = resolveTaskProject(task, projects);
    return project ? projectLabel(project) : undefined;
  };
  return [
    ...[...tasks].sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))).slice(0, 5)
      .map((task) => ({ type: 'task', id: task.id, title: task.title || tApp('common.untitledTask'), subtitle: labelFor(task) })),
    ...projects.slice(0, 3).map((project) => ({ type: 'project', id: project.id || project.name, title: projectLabel(project) })),
  ];
}

export function RoutedArtifactsView(props) {
  const location = useLocation();
  const navigate = useNavigate();
  const target = location.state?.sharedArtifact;
  const openRequest = location.state?.openArtifact ?? null;
  /* An ask to open an artifact is taken once: after the view opens it, the
     entry drops the ask, so a later mount on the same entry opens nothing. */
  useEffect(() => {
    if (openRequest) navigate({ pathname: location.pathname, search: location.search }, { replace: true });
  }, [openRequest, navigate, location.pathname, location.search]);
  return <>
    <ArtifactsView {...props} openRequest={openRequest} />
    {target && <SharedArtifactPreview key={location.key} target={target}
      onClose={() => navigate({ pathname: location.pathname, search: location.search }, { replace: true })} />}
  </>;
}


async function loadLibraryProjects(signal) {
  return (await fetchProjectsStrict(signal)).filter(canRunProject);
}

function AppCore() {
  const { t: tSettings } = useTranslation('settings');
  // Seed from the read-through cache of the last settings fetch, not a literal
  // set of defaults — the server (GET /settings/) is the single source of truth
  // and returns every field's resolved default, so the boot fetch (below) fills
  // this. On the very first launch the cache is empty and the app renders the
  // server's values within one fetch. This removes the hard-coded copy whose
  // values could drift from the server's (e.g. showDots). See ENG-941/ENG-1125.
  const [settings, setSettings] = useState(loadCachedSettings);
  // Approve browser steps is the person's setting (lib/browserPrefs.js): the
  // cards read it as it changes here, and the old device-only copy goes.
  useEffect(() => {
    syncBrowserPrefs({
      browserApproveSteps: settings.browserApproveSteps,
      browserOnlyWhenNeeded: settings.browserOnlyWhenNeeded,
      browserApproveStepsOffAt: settings.browserApproveStepsOffAt,
    });
  }, [settings.browserApproveSteps, settings.browserOnlyWhenNeeded, settings.browserApproveStepsOffAt]);
  useEffect(() => { forgetLegacyBrowserPrefs(); }, []);
  // Whether this session's settings have arrived from the server, so a choice
  // that depends on them (such as the models an operator offers) is final.
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const { route: antonRoute, begin: beginAntonRead, invalidate: invalidateAntonRead } = useAntonSignInRoute();
  const [appearancePreview, setAppearancePreview] = useState({});
  const appearanceSettings = { ...settings, ...appearancePreview };
  const previewAppearance = useCallback((key, value) => {
    setAppearancePreview((prev) => {
      if (key === null) return {};
      if (value !== undefined) return { ...prev, [key]: value };
      const { [key]: _removed, ...rest } = prev;
      return rest;
    });
  }, []);

  const agentLabel = getAgentLabel(settings);

  /* This UI shows the desktop's in-app browser, so main may register it with
     the local server, which then offers the agent the browser tool. Once a
     load; a UI that never says so (an older one) never gets the tool. */
  const [inAppBrowserRegistered, setInAppBrowserRegistered] = useState(false);
  useEffect(() => {
    if (!host.supportsInAppBrowser) return;
    host.inAppBrowser.ready()
      .catch((error) => {
        diagnostic('renderer.app', 'WARNING', 'in_app_browser_ready_failed', error);
      })
      .finally(() => setInAppBrowserRegistered(true));
  }, []);

  const [tasks, setTasks] = useState([]);
  // 'loading' until the first list response lands, then 'ready' or 'failed'.
  // Without this an in-flight load and a genuinely empty account render the
  // same, and so does a failed one — a returning user reads that as lost
  // work rather than as a wait (ENG-2246).
  const [tasksStatus, setTasksStatus] = useState('loading');
  const tasksRef = useRef(tasks);
  // The transcript warm-up is worth doing once a session, not once per
  // refreshData: refreshData re-fires the moment serverOnline flips false->true
  // — a flip every desktop cold start makes once the backend is up — and again
  // on Retry, manual server start, and run-schedule-now. Each repeat is 50
  // requests whose results the `local.length > 0` guard then discards.
  const warmedRef = useRef(false);
  // The conversations that warm-up reads, so Home's finished tasks don't read
  // one of them a second time.
  const warmingIdsRef = useRef(new Set());
  useEffect(() => { tasksRef.current = tasks; }, [tasks]);
  // The voice call with Anton (ENG-4138): GPT-Live through MindsHub
  // Inference. Its requests go to Anton in the task callTaskIdRef names, and
  // callContextRef (set below) says what that task is about.
  const callTaskIdRef = useRef(null);
  // The page beside the browser opened from Home or Projects, and that pane's width.
  const offTaskAreaRef = useRef(null);
  const offTaskBrowserPane = useBrowserPaneShare();
  // When the call that runs started (ms): the feed and the planner's context are that call's.
  const callStartRef = useRef(0);
  const callActionsRef = useRef(null);
  // The widgets this window floated already (card ids): a piece of work never floats the same one twice.
  const floatedWidgetsRef = useRef(new Set());
  // W4: the tasks whose widget is being made in a generating window, and the progress keys each has sent.
  const generatingRef = useRef(new Map());
  // A change to a widget on screen: the tasks whose floating widget shows the update HUD now.
  const updatingWidgetRef = useRef(new Set());
  // A widget's change sent (by voice or its ask row): the update HUD over it at once; its task's turn end brings the new version.
  const startWidgetUpdateRef = useRef(() => {});
  // Cowork to the front, unless a widget window shows for the call's work (W4: never over the widget).
  const showCoworkRef = useRef(() => host.runComputerAction('show_cowork', {}));
  // What the operator knows of Cowork's own side (smoke test 5): the person's connections, and whether widgets float.
  const coworkContextRef = useRef(async () => null);
  const refreshFloatingWidgetsRef = useRef(async () => {});
  /* "Open the widget (about X) again" when main has shown none this run: the widget a task made, floated again; the
     call's task and its work first, then a task whose title has the words (the owner's 03:50: "about this performance"). */
  const reopenWorkWidgetRef = useRef(async () => null);
  const callContextRef = useRef(null);
  const [voiceAvailable, setVoiceAvailable] = useState(false);
  // Read with the rest of the app's data (refreshData): at start, and again
  // whenever the server comes online. A failed read keeps the last answer and
  // asks again a little later, a few times; only the newest read counts. A no
  // is asked again the same way (ENG-5836: at launch the server's no can be a
  // passing one, uncached there: the hub probe timed out or ZDR wasn't read yet,
  // and a window launched in the background gets no focus to re-check on).
  const voiceStatusRead = useRef({ seq: 0, timer: null });
  const readVoiceStatus = useCallback((attempt = 0) => {
    const reads = voiceStatusRead.current;
    clearTimeout(reads.timer);
    reads.seq += 1;
    const seq = reads.seq;
    fetchVoiceStatus().then((status) => {
      if (seq !== reads.seq) return;
      if (!status.failed) {
        setVoiceAvailable(status.available);
        setElevenLabsVoices((status.elevenlabsVoices || []).map(normalizeVoice).filter(Boolean), status.elevenlabsDefaultVoice || null);
      }
      if (status.available) return;
      if (attempt + 1 < VOICE_STATUS_TRIES) {
        reads.timer = setTimeout(() => readVoiceStatus(attempt + 1), VOICE_STATUS_RETRY_MS * (attempt + 1));
      }
    });
  }, []);
  useEffect(() => () => {
    clearTimeout(voiceStatusRead.current.timer);
    voiceStatusRead.current.seq += 1;
  }, []);
  // A no can be a passing one (the hub not reachable yet at launch), so coming
  // back to the window asks again while there is no call button, at most once
  // per VOICE_STATUS_RETRY_MS.
  const voiceAvailableRef = useRef(voiceAvailable);
  voiceAvailableRef.current = voiceAvailable;
  useEffect(() => {
    const recheck = oncePerGap(() => readVoiceStatus(), VOICE_STATUS_RETRY_MS);
    const onFocus = () => { if (!voiceAvailableRef.current) recheck(); };
    const onVisible = () => { if (document.visibilityState === 'visible') onFocus(); };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [readVoiceStatus]);
  // Its requests go through the operator (lib/voice/operator.js), which can
  // also run the app: projects, moving and stopping tasks, a task's steps, the
  // browser. Its history lives for one call.
  const operateFromCallRef = useRef(null);
  /* "Talk to your Mac" (ENG-5748): the call the desktop widget started or
     joined. Work this call hands Anton goes with `computer: true`, so he may
     control the Mac. Hands-free keeps the microphone open between presses. */
  const callComputerRef = useRef(false);
  const callHandsFreeRef = useRef(false);
  const callScreenRef = useRef({});
  const callWorkRef = useRef(createCallWork());
  // Queued messages something waits on (lib/voice/callWork.js): the voice
  // call's requests, and a doc's "Edit with agent" (sendUntilTurnEnd). The
  // queue's drain and every queue write report to it.
  const callQueueWatchRef = useRef(createQueueWatch());
  const voiceHistoryRef = useRef([]);
  // What the computer did on earlier calls (main keeps it 30 minutes), said to the call at its start in one line.
  const computerRecapRef = useRef('');
  // Tasks the call's search_tasks found, by id, so open_task can open one
  // older than the tasks loaded here.
  const callFoundRef = useRef(new Map());
  // The call hung up while Anton worked on its requests: it calls back with the result.
  const callBackRef = useRef(false);
  const callBackSeenRef = useRef({ canCallBack: false });
  // The call back for finished work, once the tab is in sight (lib/voice/seenCallBack.js).
  const seenCallBackRef = useRef(null);
  const [callBackPending, setCallBackPending] = useState(false);
  // What the call's work stops on the person for (lib/voice/callNeeds.js),
  // and the stream's hook for it, set each render below.
  const callNeedsRef = useRef(null);
  const callNeedsSeenRef = useRef({});
  const noteCallNeedsRef = useRef(null);
  // The call's computer task (ENG-5770, lib/voice/computerTasks.js): the
  // step loop and the quick moves said plainly.
  const computerTasksRef = useRef(null);
  // What is on the person's screen, for the operator (ENG-5770, lib/voice/screenContext.js).
  const screenContextRef = useRef(null);
  if (!screenContextRef.current) {
    screenContextRef.current = createScreenContext({
      read: () => host.computerNav('screen', {}),
      enabled: () => host.computerScreenReady(),
    });
  }
  // The installed apps' names, for the operator to pick an app that isn't running (a Mac only).
  const appListRef = useRef(null);
  if (!appListRef.current) {
    appListRef.current = createScreenContext({
      read: () => host.computerNav('apps', {}),
      enabled: () => host.computerCapabilities().includes('open_app'),
      pick: (answer) => (Array.isArray(answer?.apps) && answer.apps.length ? answer.apps : null),
      freshMs: APPS_FRESH_MS,
    });
  }
  // look_at_screen is running: the widget's legend says so.
  const lookingRef = useRef(false);
  // The whole of the operator's last long answer: shown, not spoken (the widget, or the call's card).
  const [callDetail, setCallDetail] = useState('');
  // Whether the detail is what a read found (shown a little longer, then gone: it was said).
  const [callDetailRead, setCallDetailRead] = useState(false);
  // ENG-5836: the voice feed (main's, on the desktop), shown on the call's card and, with no call up, on its own.
  const voiceFeed = useVoiceFeed();
  const callFeed = voiceFeed.cards.filter((c) => typeof c?.t === 'number' && c.t >= callStartRef.current);
  const callDetailRef = useRef('');
  callDetailRef.current = callDetail;
  // The agent's name, for the widget's legend and the stuck ladder's lines.
  const agentLabelRef = useRef(agentLabel);
  agentLabelRef.current = agentLabel;
  // When the latest operator round began: open_app keeps to what the person said after it.
  const askedAtRef = useRef(0);
  const voiceCall = useVoiceCall({
    onAsk: (request, spoken) => {
      if (import.meta.env?.DEV) sendDevText(host.computerNav, 'delegation', { request });
      return operateFromCallRef.current(request, spoken);
    },
    context: () => callContextRef.current?.() || '',
    recap: () => computerRecapRef.current,
    // What the person heard, every line, for the operator: "what did you just say?", and no repeats.
    onSaid: (line) => { noteSpoken(voiceHistoryRef.current, line); },
    // Work running for the call: a quiet call hangs up and calls back once it's done.
    busy: () => callWorkRef.current.busy(),
    // The computer run waits on its question: nothing it asks about was done, so a claim of it is unbacked.
    waitingOnYes: () => computerTasksRef.current?.waitingOnYes?.() === true,
    // The call works on the screen (its claim rule, hand-overs and quiet rules) only where it can: a desktop with
    // Computer control on. With it off, as in the browser (ENG-6038).
    screenWork: () => host.computerScreenReady(),
    onAway: () => { callBackRef.current = true; setCallBackPending(true); },
    // A tap on the card: what Anton is doing for the call, said in a sentence or two (ENG-5766).
    update: () => describeCallActivity({ works: callWorkRef.current.all(), tasks: tasksRef.current }),
    // What the person is saying, as it comes: a switch said plainly ("go to Slack") goes up before the pause ends it.
    onPartial: (soFar) => computerTasksRef.current?.partial(soFar),
    // Each segment the person finished saying: what it means for a running computer task.
    onUtterance: (said) => {
      // Where they were looking: the timeline runs a moment more, then stops (main's attention).
      if (host.computerCapabilities().includes('open_app')) void Promise.resolve(host.computerNav?.('attention', { op: 'stop' })).catch(() => {});
      // Every line said, for the operator's history: what was asked even when the voice handed nothing over.
      noteHeard(voiceHistoryRef.current, said);
      const routed = computerTasksRef.current?.heard(said);
      // Dev (the voice test harness): what was heard, and what the intent router made of it.
      if (import.meta.env?.DEV) {
        sendDevText(host.computerNav, 'heard', { text: said, task: null });
        void Promise.resolve(routed).then((verdict) => sendDevText(host.computerNav, 'route', { said, tool: verdict?.tool || null })).catch(() => {});
      }
    },
    // The person started speaking: read the screen now, so their request has it (Computer control on).
    onSpeechStart: () => {
      if (import.meta.env?.DEV) sendDevText(host.computerNav, 'person_start', {});
      void screenContextRef.current?.refresh(); void appListRef.current?.refresh();
      // Where they are looking as they start to speak, and what changes while they do (main's attention, read-only, beside the call).
      if (host.computerCapabilities().includes('open_app')) void Promise.resolve(host.computerNav?.('attention', { op: 'start' })).catch(() => {});
    },
    // How long the start took, ask to live microphone (dev: the console, and the recording folder when set).
    onTiming: (timing) => {
      if (!import.meta.env?.DEV) return;
      console.debug('[voice] start', timing);
      void host.computerNav?.('timing', { timing }).catch?.(() => {});
    },
    // The speech arbiter's starts, cuts (by whom) and drops (dev: the console, and voice-turns.jsonl).
    // Dev also: every item with its words, and what the call said and heard (voice-text.jsonl, the voice test harness).
    onSpeechLog: import.meta.env?.DEV ? (said) => {
      // The run's question after typing: how long from the keys in to its line starting (the owner's target: 500 ms).
      const typedAt = said.event === 'speech_start' && said.said === SEND_ASK ? computerTasksRef.current?.typedAt?.() || 0 : 0;
      const speech = typedAt ? { ...said, typed_to_speech_ms: Date.now() - typedAt } : said;
      sendDevText(host.computerNav, speech.event, speech);
      if (DEV_TEXT_ONLY.has(speech.event)) return;
      console.debug('[voice] speech', speech);
      void host.computerNav?.('speech_debug', { speech }).catch?.(() => {});
    } : undefined,
  });
  if (!computerTasksRef.current) {
    computerTasksRef.current = createComputerTasks({
      nav: (op, args) => host.computerNav(op, args),
      // ENG-5836: main's runtime runs the call's screen work here (the desktop with Computer control on; never the web or an older shell).
      desktopRuntime: () => host.voiceRuntimeHere(),
      // ENG-5836 P3: the server's v2 planner (POST /voice/v2/plan), on the desktop.
      plan: (body) => voiceV2('plan', body),
      // When this call started: the planner's context and the feed are this call's only.
      callSince: () => callStartRef.current,
      // "Open the widget again" when main has shown none this run: the widget the call's work made, floated again.
      reopenWidget: (name = '') => reopenWorkWidgetRef.current(name),
      // A stop (spoken, or the Stop control) ends Anton's desktop requests too: the server drops what it still had queued.
      onStop: () => { void voiceAntonEpoch({ stop: true }); },
      /* The step loop: each request is a goal the server decides one step at a time (POST /voice/next, over the
         computer map and API), each step run in front and checked. A step's own `say` is spoken as it runs, through the
         arbiter as a line it owes (never dropped as progress). */
      stepLoop: createStepLoop({
        nav: (op, args) => host.computerNav(op, args), next: aimThinking(voiceNext),
        // `background`: a report the run makes on its own (a watched send's reply): it waits for the floor and drops once
        // a newer request is made (useVoiceCall's tell); `stale`: the run let it go.
        // `asks`: the run's question said again in other words (its send can't be confirmed): asked, never dropped as
        // acknowledged after the line it corrects.
        say: (line, { background = false, stale = null, asks = false } = {}) => callNeedsSeenRef.current.voiceCall?.tell(sayLine(line, { asks }), asks
          ? { source: 'step-loop', priority: 1, question: true, said: line, line, event: `step-loop:${Date.now()}` }
          : { source: 'step-loop', priority: 2, said: line, line, ack: true, ackWithin: 1500, event: `step-loop:${Date.now()}`, ...(background ? { background: true } : {}), ...(stale ? { stale } : {}) }),
        log: import.meta.env.DEV ? (row) => sendDevText(host.computerNav, 'route_log', row) : null,
        // A yes's grace: "OK, sending it." said, the words heard while it plays read, before the step runs.
        grace: (asked) => computerTasksRef.current?.confirmGrace(asked) ?? { choice: 'failed' },
      }),
      // The person's words answered the run's question: the call never asks it again (the owner's 05:50 call).
      onAnswered: () => callNeedsSeenRef.current.voiceCall?.answered?.(),
      // When the voice last spoke, and the quick check of words said after a yes (POST /voice/v2/confirm).
      spokeAt: () => callNeedsSeenRef.current.voiceCall?.spokeAt?.() ?? 0,
      classifyConfirm: (body) => voiceV2('confirm', body),
      openApp: (name) => host.runComputerAction('open_app', { name }),
      // "clock", "Zoom": the installed app it means, with its bundle id (main's app catalog).
      resolveApp: (name) => host.computerNav('resolve_app', { name }),
      // Through the call's speech arbiter: the narrator's item says how much it matters.
      tell: (content, item) => callNeedsSeenRef.current.voiceCall?.tell(content, item),
      // This app's own window to the front: "open Cowork", and a task's result.
      showApp: () => showCoworkRef.current(),
      log: import.meta.env.DEV ? (line) => {
        console.debug('[computer-task]', line);
        sendDevText(host.computerNav, line && typeof line === 'object' && 'intent' in line ? 'route_log' : 'task_log', line && typeof line === 'object' ? line : { line: String(line) });
      } : null,
    });
  }
  if (!seenCallBackRef.current) {
    // The call as this render has it (callNeedsSeenRef, refreshed below).
    seenCallBackRef.current = createSeenCallBack({
      announce: (news, { asks }) => callNeedsSeenRef.current.voiceCall.announce(news, { asks }),
      canCallBack: () => callBackSeenRef.current.canCallBack,
      take: () => {
        callBackRef.current = false;
        setCallBackPending(false);
      },
      callBack: (news, { asks }) => { void callNeedsSeenRef.current.voiceCall.callBack(news, getVoicePrefs().voice, { asks }); },
    });
  }
  // Settings > Voice (lib/voice/voicePrefs.js): off hides every call button
  // and ends a call; a new voice moves a call to it at once, or, with no
  // call, says a short line in it.
  const voicePrefs = useVoicePrefs();
  const voicePrefsSeenRef = useRef(null);
  // After a ZDR refusal, voice stays hidden for that account and org until a fresh read says ZDR is off
  // (lib/voice/zdrVoice.js); the scope is set where the account is known, below.
  const [zdrLatch, setZdrLatch] = useState(null);
  const zdrScopeRef = useRef(null);
  const zdrLatchRef = useRef(null);
  useEffect(() => { zdrLatchRef.current = zdrLatch; }, [zdrLatch]);
  // Every settings read that carries `routing` (app data refresh, saves, availability) can lift it.
  // `scope` is the account and org when the read started.
  const noteZdrRead = useCallback((routing, startedAt, scope) => {
    setZdrLatch((latch) => releaseZdrLatch(latch, routing, startedAt, scope));
  }, []);
  // ZDR known on ends a live call, with a line saying why (ENG-5272). An unreadable ZDR state only
  // hides voice: the server refuses the next voice step if ZDR is on.
  const { cutOff: cutOffCall } = voiceCall;
  const endCallForZdr = useCallback((notice) => {
    callBackRef.current = false;
    setCallBackPending(false);
    cutOffCall(notice);
  }, [cutOffCall]);
  const voiceZdrOn = zdrKnownOn(settings.routing);
  useEffect(() => {
    if (zdrEndsCall(voiceZdrOn, voiceCall.phase)) endCallForZdr(i18n.t('voiceCall.endedZdr', { ns: 'chat' }));
  }, [voiceZdrOn, voiceCall.phase, endCallForZdr]);
  // A computer task lasts as long as its call.
  const callUp = voiceCallRunning(voiceCall.phase);
  useEffect(() => { if (callUp) callStartRef.current = Date.now(); }, [callUp]);
  // Ended at the call's end and again at its start: a new call never takes up a run from the one before.
  useEffect(() => {
    computerTasksRef.current?.end();
  }, [callUp]);
  // ZDR turning off: /voice/status still holds its ZDR answer, so read it again.
  const voiceZdrOff = jevOffForZdr(settings.routing);
  const voiceZdrOffRef = useRef(voiceZdrOff);
  useEffect(() => {
    if (voiceZdrOffRef.current && !voiceZdrOff) readVoiceStatus();
    voiceZdrOffRef.current = voiceZdrOff;
  }, [voiceZdrOff, readVoiceStatus]);
  useEffect(() => subscribeVoicePrefs((prefs, { voiceChanged }) => {
    const { voiceCall: calling, voiceAvailable: canCall } = voicePrefsSeenRef.current;
    if (!prefs.enabled) {
      if (calling.phase !== 'idle') void calling.end();
      return;
    }
    if (!voiceChanged || !canCall) return;
    if (calling.phase === 'idle' || calling.phase === 'ended' || calling.previewing) calling.preview(prefs.voice);
    else calling.switchVoice(prefs.voice);
  }), []);
  // Show browser from Home or Projects: a blank page floating over the
  // page, whose search starts a task.
  const [offTaskBrowserOpen, setOffTaskBrowserOpen] = useState(false);
  // An address typed there opens at once, with no agent, in a browser session
  // of its own (no task yet): {sessionId} once it is open.
  const [offTaskBrowser, setOffTaskBrowser] = useState(null);
  // The phone top bar's browser icon, in a task: ChatView opens its browser.
  const [taskBrowserSignal, setTaskBrowserSignal] = useState(0);
  const offTaskBrowserIdRef = useRef(null);
  // The page the off-task browser shows (the viewer reports it): a new task
  // sent beside it is about it, and takes it along.
  const offTaskPageUrlRef = useRef('');
  // The off-task browser could not open: the standalone start page shows instead.
  const [offTaskBlank, setOffTaskBlank] = useState(false);
  /* Opens the off-task browser, at `url` or (null) on a blank tab, in a
     session of its own kept while the app runs, so the next address goes to
     the same tabs. */
  // Bumped by closing it, so a browser still opening doesn't show after it.
  const offTaskOpenSeqRef = useRef(0);
  const openOffTaskBrowser = async (url) => {
    offTaskBrowserIdRef.current ||= offTaskBrowserId(allocateConversationId, accountId || '');
    const seq = offTaskOpenSeqRef.current;
    let sessionId;
    if (host.isWeb) {
      sessionId = (await openBrowserAt(offTaskBrowserIdRef.current, url))?.session_id;
    } else {
      sessionId = await desktopTaskSession(offTaskBrowserIdRef.current);
      await host.inAppBrowser.open(sessionId, url);
    }
    if (sessionId && seq === offTaskOpenSeqRef.current) {
      setOffTaskBrowser((was) => ({ sessionId, blank: url === null || Boolean(was?.blank) }));
    }
    return sessionId;
  };
  const closeOffTaskBrowser = () => {
    offTaskOpenSeqRef.current += 1;
    offTaskPageUrlRef.current = '';
    setOffTaskBrowserOpen(false);
    setOffTaskBrowser(null);
  };
  // Showing the browser opens the real one, as the agent's, with the start page over its blank tab.
  useEffect(() => {
    if (!offTaskBrowserOpen || offTaskBrowser) return;
    setOffTaskBlank(false);
    const seq = offTaskOpenSeqRef.current;
    const fallBack = () => { if (seq === offTaskOpenSeqRef.current) setOffTaskBlank(true); };
    openOffTaskBrowser(null).then((id) => { if (!id) fallBack(); }, fallBack);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offTaskBrowserOpen]);
  const sendFromOffTaskBrowser = (text) => {
    setOffTaskBrowserOpen(false);
    const inProject = route === 'projects' && canRunProject(selectedProject) ? selectedProject : null;
    void handleSendFromHome(text, { attachments: [], disabledConnections: [], ...(inProject ? { project: inProject } : {}) });
  };
  // "Show the browser" from a call: ChatView opens the pane for this task.
  const [browserRequest, setBrowserRequest] = useState(null);
  // The row ids a conversation holds before a fetch, or undefined (no
  // snapshot, today's merge rule) when it is not held under that id.
  const knownIdsOf = (id) => {
    const task = tasksRef.current.find((t) => t.id === id);
    return task ? knownRowIds(task.messages) : undefined;
  };
  // The `/c/:id` loader asks this before its fetch; see openConversation's merge.
  useEffect(() => {
    setKnownRowIdsProvider(knownIdsOf);
    return () => setKnownRowIdsProvider(null);
  }, []);
  // IDs of tasks deleted this session. Used to filter them out of
  // subsequent fetchSessions responses so zombies can't reappear.
  const deletedTaskIdsRef = useRef(new Set());
  const [projects, setProjects] = useState([]);
  // Reads the project list again and answers it. A failed read keeps the list
  // there is, since Factory's switcher and pages show it, and answers null.
  const reloadProjects = useCallback(async () => {
    try {
      const latest = await fetchProjectsStrict();
      setProjects(latest);
      return latest;
    } catch {
      return null;
    }
  }, []);
  const runnableProjects = useMemo(() => projects.filter(canRunProject), [projects]);
  // Tasks pending a move-to-project: one from a row's menu, several from a
  // list's selection (ENG-4937). Empty = no dialog.
  const [moveModalTasks, setMoveModalTasks] = useState([]);
  const [artifacts, setArtifacts] = useState([]);
  // False until the first artifacts fetch settles, so Live Artifacts shows
  // skeletons instead of a premature "No artifacts yet".
  const [artifactsLoaded, setArtifactsLoaded] = useState(false);
  // Same for Projects: skeletons, not "No projects yet", until the first fetch settles.
  const [projectsLoaded, setProjectsLoaded] = useState(false);
  // First-artifact tip (ENG-1137). Armed only when the FIRST artifacts
  // fetch of the session comes back empty — an account that already has
  // artifacts is not a first-run and must never see the tip. Once armed,
  // the 0 → ≥1 transition (the user's first artifact finishing) opens it.
  //   null  = undecided (fetch hasn't resolved yet)
  //   true  = armed (fresh account, watching for the first artifact)
  //   false = decided-off (existing account, or already fired)
  const artifactTipArmedRef = useRef(null);
  const [artifactTipOpen, setArtifactTipOpen] = useState(false);
  // Same shape, for the sidebar checklist: flipped by the session's first
  // sessions fetch (see refreshData) so the freshness call is taken once.
  const onboardingFreshnessResolvedRef = useRef(false);
  useEffect(() => {
    if (artifactTipArmedRef.current !== true) return;
    if (artifacts.length >= 1) {
      artifactTipArmedRef.current = false;
      setArtifactTipOpen(true);
    }
  }, [artifacts.length]);
  const artifactsRef = useRef(artifacts);
  useEffect(() => { artifactsRef.current = artifacts; }, [artifacts]);
  // Every load of `artifacts` goes through this loader. Strict: a failed load
  // must not read as an empty list.
  const [artifactsLoader] = useState(() => createLatestLoader(fetchArtifactsStrict, (data) => {
    // One-time arm/disarm decision for the first-artifact tip, taken on
    // the session's first successful fetch: empty list = fresh account
    // (watch for the first artifact); anything else = existing account
    // (flag it dismissed so no later session shows the tip either).
    if (artifactTipArmedRef.current === null) {
      if (data.length === 0 && !isArtifactTipDismissed()) {
        artifactTipArmedRef.current = true;
      } else {
        artifactTipArmedRef.current = false;
        if (data.length > 0) dismissArtifactTip();
      }
    }
    setArtifacts(data);
    // Loaded once a list is actually in, whichever reload brought it: a
    // superseded first load must not end the skeleton on an empty list,
    // which read as "No artifacts yet" for a moment (ENG-4585).
    setArtifactsLoaded(true);
  }, {
    // A failed load ends the skeleton too, rather than loading forever.
    onFailed: () => setArtifactsLoaded(true),
  }));
  const reloadArtifacts = artifactsLoader.reload;
  // The chat cards, the rail and open viewers read the shared store, not
  // App's list: a turn can rename an artifact without creating one.
  const reloadArtifactsAfterTurn = useCallback(() => {
    reloadArtifacts();
    revalidateArtifactsStore({ fresh: true }).catch(() => {});
  }, [reloadArtifacts]);
  // A delete from any surface (the artifacts page, a chat's viewer or working
  // folder) must reach the sidebar count.
  useEffect(() => onArtifactDeleted((card) => {
    if (artifactsRef.current.some((a) => a.path === card?.path)) {
      artifactsLoader.change(() => setArtifacts((prev) => withoutArtifact(prev, card.path)));
    } else {
      // A chat card can name another file than the server card (a fullstack
      // entry point sits under static/), so only the server can say which went.
      reloadArtifacts();
    }
  }), [artifactsLoader, reloadArtifacts]);
  // An artifact renamed from any surface, or a store load, retitles its card
  // in the library and the sidebar.
  useEffect(() => onArtifactRenamed(({ id, title }) => {
    if (withArtifactTitle(artifactsRef.current, id, title) === artifactsRef.current) return;
    artifactsLoader.change(() => setArtifacts((prev) => withArtifactTitle(prev, id, title)));
  }), [artifactsLoader]);
  // A change made in a chat's column, or saved as a viewer closed.
  useEffect(() => onArtifactChanged((change) => {
    if (withArtifactPublishChange(artifactsRef.current, change) === artifactsRef.current) return;
    artifactsLoader.change(() => setArtifacts((prev) => withArtifactPublishChange(prev, change)));
  }), [artifactsLoader]);
  // Publish state changes made on the artifacts page.
  const handleArtifactChanged = useCallback((updated) => {
    artifactsLoader.change(() => setArtifacts((prev) => withArtifactChange(prev, updated)));
  }, [artifactsLoader]);
  const handleArtifactTipDismiss = useCallback(() => {
    setArtifactTipOpen(false);
    dismissArtifactTip();
  }, []);
  // Scheduled-task data + CRUD lifecycle (list, runs index, refresh, and the
  // create/update/delete/pause/resume handlers) live in useSchedules. The
  // poll effect, selectedScheduleId, and handleRunScheduleNow stay below —
  // they cross into the task-list and routing domains.
  const {
    scheduled,
    refreshSchedules,
    handleCreateSchedule,
    handleUpdateSchedule,
    handleDeleteSchedule,
    handlePauseSchedule,
    handleResumeSchedule,
  } = useSchedules();
  const [pins, setPins] = useState([]);
  const [connectors, setConnectors] = useState([]);
  // False until a read of the list lands, so the Start box's Linear notice
  // can tell an account list that is empty from one not read yet.
  const [connectorsLoaded, setConnectorsLoaded] = useState(false);
  // Cloud database connections, held apart from `connectors`. That array is
  // the OAuth one and several paths replace it wholesale, so a datasource
  // merged into it would vanish the next time one ran — including on a visit
  // to the connections page.
  const [datasourceConnectors, setDatasourceConnectors] = useState([]);
  // Whether connection sharing is on for the caller (auth answered `sharing`):
  // a new database connection's form then offers the budget limits.
  const [datasourceSharingOn, setDatasourceSharingOn] = useState(false);
  /** Muted vault connections for the next send (all composers); persisted on stream. */
  const [composerDisabledConnections, setComposerDisabledConnections] = useState([]);
  /** The + menu's Browser switch, off for the next new task (ENG-3188). */
  const [composerBrowserOff, setComposerBrowserOff] = useState(false);
  const [composerPrefill, setComposerPrefill] = useState(null);
  // Set by the checklist's "Try an example" row; Home answers it and clears it.
  const [examplesRequest, setExamplesRequest] = useState(0);
  const [ownWorkRequest, setOwnWorkRequest] = useState(0);
  const [searchOpen, setSearchOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // Project settings stays out of sight under Settings, and while a sign-in tab needs the Terminal.
  const signInTabWaits = useWaitForSignInTab(settingsOpen);
  const projectSettingsCovered = settingsOpen || signInTabWaits;
  // null = no section selected: the mobile master-detail shows its section
  // list; desktop (no list) falls back to 'agent' where it's read.
  const [settingsSection, setSettingsSection] = useState(null);
  const [kindsEntry, setKindsEntry] = useState(null);
  const [settingsOpenedFrom, setSettingsOpenedFrom] = useState(null);
  const [connectorPickerOpen, setConnectorPickerOpen] = useState(false);
  const [sharePointSetupOpen, setSharePointSetupOpen] = useState(false);
  const [teamsBotOpen, setTeamsBotOpen] = useState(false);
  const [customMcpOpen, setCustomMcpOpen] = useState(false);
  const [serverHelpOpen, setServerHelpOpen] = useState(false);
  // Pending delete confirm — task id whose delete is awaiting user
  // confirmation in the modal. null = no modal.
  const [pendingDisconnect, setPendingDisconnect] = useState(null);
  const [disconnectBusy, setDisconnectBusy] = useState(false);
  const [disconnectError, setDisconnectError] = useState('');
  // Ids awaiting the delete confirm: one from a row's menu, several from a
  // list's selection (ENG-4937). Empty = no modal.
  const [pendingDeleteTaskIds, setPendingDeleteTaskIds] = useState([]);
  /* The work each saved Claude Code task in the pending delete would lose:
     { key, checks: { [taskId]: check } }, where key names the pending ids and
     a check is null while main inspects that task's worktree. */
  const [pendingDeleteWork, setPendingDeleteWork] = useState(null);
  // Pending project delete — same pattern but for entire projects.
  const [pendingDeleteProject, setPendingDeleteProject] = useState(null);
  // What deleting it does with other people's work in it (ENG-4943).
  const [deleteOthersWork, setDeleteOthersWork] = useState(OTHERS_WORK.RETURN);
  const deleteImpactMembers = useProjectDeleteImpact(pendingDeleteProject);
  // The projects this window deleted, whose coordinators leave Factory's lists with them.
  const [deletedProjectIds, setDeletedProjectIds] = useState(() => new Set());
  /* Keys (id, else name) of the projects whose DELETE is on the wire. The
     server cascades every conversation in the project, so the round trip runs
     long enough that a card left untouched reads as "nothing happened" and
     invites a second delete. The confirm modal still closes on confirm — the
     user has to stay free to navigate while the server works — so the waiting
     state is shown on the project itself instead. */
  const [deletingProjectKeys, setDeletingProjectKeys] = useState([]);

  /*
   * Live stream control: the active fetch's AbortController. The scratchpad
   * cell a turn opens lives on that stream's liveStreamsRef record
   * (setStreamPad), which is where Stop finds the cell to cancel.
   */
  const activeStreamCtrlRef = useRef(null);
  // Which task id (if any) the active stream belongs to. Used to
  // distinguish "this conversation is mid-flight, keep the running
  // indicators" from "this conversation has zombie running indicators
  // from a stream that died (server restart, network blip, app close
  // mid-turn)" when the user navigates back to it. See
  // `reconcileTaskMessages` for the cleanup it enables.
  const activeStreamingTaskIdRef = useRef(null);
  // Latest toast manager, reachable from callbacks (like handleStopStream)
  // defined above where useToastManager() is called. Synced in an effect below.
  const toastManagerRef = useRef(null);
  // True once the active stream's SSE socket delivers any event — client-side
  // proof the turn started, independent of when it shows up in the in-flight
  // poll (which lags Redis/replica registration). The stranded-slot self-heal
  // reads it to tell a slow-to-register turn from a never-started fast-fail.
  // Reset to false at every new stream reservation below.
  const activeStreamProducedRef = useRef(false);
  // Every live stream, keyed by conversation. Concurrent streams are intended
  // (a background task keeps draining while another is on screen), so the refs
  // above cannot own teardown: Stop has to reach the controller belonging to
  // the conversation it stops, not whichever one claimed them last.
  const liveStreamsRef = useRef(new Map()); // cid -> { ctrl, pad }
  /*
   * Conversations a send is still setting up a turn in: from its reservation
   * until its stream registers (or the send gives up), while it uploads files
   * and loads Notion pages. The shared slot above can't say this per
   * conversation, since another conversation's send takes it meanwhile, so a
   * second send into the same conversation reads this instead (ENG-4635).
   */
  const settingUpRef = useRef(new Set()); // cid
  // A send here holds the shared slot or is still setting its turn up. Reads
  // that asked only `activeStreamingTaskIdRef.current === cid` missed a send
  // whose slot another conversation's send took meanwhile.
  const settingUpHere = useCallback((cid) => (
    Boolean(cid) && (activeStreamingTaskIdRef.current === cid || settingUpRef.current.has(cid))
  ), []);
  /*
   * Conversations a Stop is ending, from its cancel request until that Stop
   * has finished. Each maps to a promise that settles true once that Stop has
   * finished, history reload included, or false when its cancel failed and
   * the turn runs on.
   */
  const stoppingRef = useRef(new Map()); // cid -> Promise<boolean>
  /*
   * Conversations whose turn delete is in flight. The server deletes the chosen
   * turn and every turn after it, so a message sent meanwhile waits for the
   * delete to finish instead of starting a turn the delete may remove.
   */
  const deletingRef = useRef(new Set());
  /*
   * Conversations whose failed turn is reloading its history, cid -> the set of
   * recovery promises still out, each settling once its rows are queued. A
   * reconnect can replay the same failure, so two can overlap. Everything that
   * writes a turn waits for all of them: they rewrite the streaming row.
   */
  const recoveringRef = useRef(new Map());
  // Number of recoveries started per conversation; only the newest rewrites rows.
  const recoveryCountRef = useRef(new Map());
  // Streams ever registered per conversation: one that attached while a
  // recovery was out, even if it has finished since, settled the turn itself.
  const streamCountRef = useRef(new Map());
  /** Waits until no recovery is out for `cid`, including any started meanwhile; true if it waited. */
  const waitForRecoveries = async (cid) => {
    let waited = false;
    for (let pending = recoveringRef.current.get(cid); pending; pending = recoveringRef.current.get(cid)) {
      waited = true;
      await Promise.all([...pending]);
    }
    return waited;
  };

  // A second stream on the SAME conversation replaces the first, which has to
  // be aborted: left attached it keeps replaying into a turn nobody reads and
  // can later cancel it on its own idle timer. A stream on a different
  // conversation is deliberately untouched.
  const registerStream = useCallback((cid, ctrl) => {
    if (!cid || !ctrl) return;
    const prev = liveStreamsRef.current.get(cid);
    if (prev?.ctrl && prev.ctrl !== ctrl) {
      try { prev.ctrl.abort(); } catch { /* already closed */ }
    }
    liveStreamsRef.current.set(cid, { ctrl, pad: prev?.pad ?? null });
    streamCountRef.current.set(cid, (streamCountRef.current.get(cid) ?? 0) + 1);
    // Its turn is live now: liveStreamsRef holds it from here.
    settingUpRef.current.delete(cid);
  }, []);

  // Drop the record only when `ctrl` is still the registered one, so a stream
  // that ends after being replaced cannot evict its successor.
  const releaseStream = useCallback((cid, ctrl) => {
    if (!cid) return;
    const rec = liveStreamsRef.current.get(cid);
    if (rec && rec.ctrl === ctrl) liveStreamsRef.current.delete(cid);
  }, []);

  const abortStream = useCallback((cid) => {
    if (!cid) return null;
    const rec = liveStreamsRef.current.get(cid);
    if (!rec) return null;
    liveStreamsRef.current.delete(cid);
    if (rec.ctrl) { try { rec.ctrl.abort(); } catch { /* already closed */ } }
    return rec;
  }, []);

  // A tmp- conversation adopts its canonical server id mid-stream, so the
  // record has to move with it or teardown looks for a key nobody holds.
  const rekeyStream = useCallback((previousId, cid) => {
    if (!previousId || !cid || previousId === cid) return;
    const rec = liveStreamsRef.current.get(previousId);
    if (!rec) return;
    const existing = liveStreamsRef.current.get(cid);
    if (existing?.ctrl && existing.ctrl !== rec.ctrl) {
      try { existing.ctrl.abort(); } catch { /* already closed */ }
    }
    liveStreamsRef.current.delete(previousId);
    liveStreamsRef.current.set(cid, rec);
  }, []);

  // Superseded means this stream is no longer the one its conversation holds:
  // either Stop reaped the record or a replacement took the key. Scoped per
  // conversation, so stopping one turn cannot silence another that is live.
  const isCurrentStream = useCallback((cid, ctrl) => (
    Boolean(cid) && liveStreamsRef.current.get(cid)?.ctrl === ctrl
  ), []);

  // The pad belongs to the turn that opened it, not to the app.
  const setStreamPad = useCallback((cid, pad) => {
    if (!cid || !pad) return;
    const rec = liveStreamsRef.current.get(cid);
    if (rec) rec.pad = pad;
  }, []);

  /*
   * Free the shared task id only for a conversation that still holds it.
   * Another conversation may have claimed the slot since, and wiping its claim
   * lets reopening it re-attach a second stream that aborts the running one.
   */
  const releaseSlotClaim = useCallback((...ids) => {
    ids.forEach((cid) => settingUpRef.current.delete(cid));
    const held = activeStreamingTaskIdRef.current;
    if (held && ids.includes(held)) activeStreamingTaskIdRef.current = null;
  }, []);

  /*
   * A conversation still has a turn here while its stream is registered, a Stop
   * is ending it, a delete is removing it, or a failed one is being recovered.
   */
  const hasLiveTurnHere = useCallback((cid) => (
    liveStreamsRef.current.has(cid) || stoppingRef.current.has(cid) || deletingRef.current.has(cid)
      || recoveringRef.current.has(cid)
  ), []);
  const prevRouteForComposerMuteRef = useRef(null);

  // Per-task queue of user messages waiting for the current turn to
  // finish before they get sent. When the user fires another message
  // while a stream is in flight we push to this queue instead of
  // trying to start a parallel turn (anton-core can't handle that
  // gracefully). After the active turn's onDone/onError fires we
  // drain one item from the queue.
  const [messageQueue, setMessageQueue] = useState({}); // { [taskId]: [{id, text, attachments}] }
  const messageQueueRef = useRef({});
  useEffect(() => { messageQueueRef.current = messageQueue; }, [messageQueue]);
  // `reconnectInFlight` is a mount-frozen useCallback (all its deps are
  // stable), so it cannot close over the render-fresh `drainNextQueuedMessage`
  // without also capturing a stale `handleSendInTask` (and its stale
  // `projects`/`health` fallbacks). It reads the latest drain through this ref
  // instead — assigned right after the drain is defined and read only from
  // async completion callbacks, never during render.
  const drainNextQueuedMessageRef = useRef(null);
  // The same for the dropped-turn recovery, which handleStreamError starts but
  // which reattaches through reconnectInFlight, declared after it.
  const recoverDroppedTurnRef = useRef(null);
  // Conversations with a dropped-turn recovery out, so a second drop waits on it.
  const droppedRecoveryRef = useRef(new Set());
  // The dropped-turn reconnects and run-start probes wait minutes between
  // tries; they read this to stop once the App is gone instead of polling and
  // reattaching for it.
  const unmountedRef = useRef(false);
  useEffect(() => {
    // Reset on mount too: StrictMode unmounts and remounts the same instance.
    unmountedRef.current = false;
    return () => { unmountedRef.current = true; };
  }, []);

  // Running tally for the stranded-reservation self-heal (reservationReleaseDecision):
  // a stream that dies with no terminal pins the slot forever, so the in-flight
  // poll releases it once the server lists then stops listing the task.
  const staleReservationRef = useRef({ cid: null, misses: 0, seen: false, lastMissAt: 0 });
  // Every stream site reserves its turn here. The tally above belongs to the
  // turn before, and nothing cleared it when that turn ended: with no poll in
  // between (the heartbeat stops once nothing is in flight), a follow-up in the
  // same conversation inherited its `seen`. The poll then read this turn's
  // registration lag as the previous turn vanishing, counted its events for
  // nothing, and reaped the live stream at two misses: the indicator went, the
  // next message started a second turn the server refused (ENG-5257).
  const reserveStreamSlot = (cid) => {
    activeStreamingTaskIdRef.current = cid;
    activeStreamProducedRef.current = false; // fresh stream: no events yet
    staleReservationRef.current = { cid: null, misses: 0, seen: false, lastMissAt: 0 };
  };

  // Serializes refreshInFlightSet so overlapping interval/focus polls can't
  // double-count a miss (see the wrapper below).
  const refreshInFlightInProgressRef = useRef(false);

  // Mirror "a reservation has an unresolved miss" into state so the 5s heartbeat
  // stays alive for the follow-up polls a release needs — the first miss empties
  // inFlightSet, which would otherwise tear down the size-gated interval before
  // the miss that releases the slot arrives.
  const [hasPendingReservationMiss, setHasPendingReservationMiss] = useState(false);

  // Live steps per task, so handleSendInTask can see a pending question
  // without threading stream state through the composer.
  const liveStepsRef = useRef({});

  // Drops any pending question these conversations were blocked on, so the
  // composer stops redirecting typed text into a question nobody can answer
  // any more. Called from every terminal path (done, error, cancel, Stop) —
  // including for `cancelled`, which the stream call sites bail out on before
  // handleStreamError ever runs.
  const releaseLiveSteps = useCallback((ids) => {
    (ids || []).forEach((tid) => { if (tid) delete liveStepsRef.current[tid]; });
  }, []);

  // Same, plus every alias of the conversation. Stop only knows the adopted
  // id, but a stream that started on a `tmp-…` id wrote its steps under BOTH
  // keys, and the pre-adoption one is unreachable by name once the task has
  // been renamed — it would leak in the map forever. The aliases hold the
  // identical steps array (the only writer is updateLiveStepsAndDrainQueue,
  // which assigns the same reference to every id), so value identity is
  // exactly the alias set.
  const releaseLiveStepsWithAliases = useCallback((taskId) => {
    if (!taskId) return;
    const dying = liveStepsRef.current[taskId];
    delete liveStepsRef.current[taskId];
    if (!dying) return;
    Object.keys(liveStepsRef.current).forEach((key) => {
      if (liveStepsRef.current[key] === dying) delete liveStepsRef.current[key];
    });
  }, []);

  // question_id values we've already drained a pre-existing queue for.
  // Explicit one-shot guard rather than relying on "the queue is already
  // empty after the first drain" — clearing the queue goes through
  // setState, which is async, so a second event landing before that state
  // commits would otherwise see the same non-empty queue and drain twice.
  const drainedQuestionsRef = useRef(new Set());

  // Pending composer redirects, keyed by conversation: a drained queue is
  // handed back to the composer of the task it came from (see
  // drainQueueToInput), never to whichever task happens to be on screen.
  // ChatView consumes its own key and calls onComposerRedirectConsumed(taskId),
  // which deletes just that entry. One slot per task, not one globally: a
  // background task's drain must be able to wait, unconsumed, while another
  // task drains, without either losing its text. Consumable rather than
  // sticky, so a consumed entry cannot re-apply when ChatView remounts.
  const [composerRedirects, setComposerRedirects] = useState({}); // { [taskId]: {text, bump} }
  const composerRedirectBumpRef = useRef(0);

  // Cross-client sync cache (Option B). Conversations that have an
  // in-flight producer task on the server, regardless of which client
  // started them. Synchronously consulted by reconcileTaskMessages so
  // the "things stopped before I wrapped up" prompt never appears for
  // a conversation that's actually still running.
  //
  // Kept fresh by four signals:
  //   1. App boot — initial fetch.
  //   2. Window focus — every return from another tab/window/client.
  //   3. Heartbeat — every 5s, but ONLY while the set is non-empty.
  //      (No polling when nothing's in flight; idle tabs cost zero.)
  //   4. Local mutation — markInFlight / markTurnEnded fire when
  //      this tab itself starts / finishes a stream, so we beat any
  //      server round-trip for our own activity.
  const [inFlightSet, setInFlightSet] = useState(() => new Set());
  const inFlightSetRef = useRef(inFlightSet);
  useEffect(() => { inFlightSetRef.current = inFlightSet; }, [inFlightSet]);
  // Runs this window started with "Run now" that the server hasn't listed yet,
  // by conversation id, with when each was started (see runsAwaitingTheirStart).
  const runsAwaitingStartRef = useRef(new Map());

  // The reconcile body. Wrapped by refreshInFlightSet below with a re-entrancy
  // guard; declared first so the wrapper can reference it without a TDZ.
  // Fetch a conversation's newest page and merge it into the task, the way a
  // run that finished elsewhere is caught up. Also asked for by the artifact
  // viewer's chat bar (ENG-4227) after a quick edit, whose group message the
  // server updates in place in the artifact's chat (lib/conversationRefresh).
  const refetchConversationMessages = useCallback((cid) => {
    const knownIds = knownIdsOf(cid);
    fetchSession(cid).then((fresh) => {
      if (!fresh || !Array.isArray(fresh.messages)) return;
      const reconciled = applySessionMessages(cid, fresh.messages);
      setTasks((tasksPrev) => tasksPrev.map((t) => {
        if (t.id !== cid) return t;
        // Only the most recent page — merge against what the task
        // already has. The server never saved refused questions, so
        // any the merge dropped go back after it.
        // With no stream of ours on it, a placeholder or live stub
        // here is left over from opening the run while the server
        // still listed it; the merge would carry it past the answer.
        const local = hasLiveTurnHere(cid)
          ? t.messages
          : removeThinkingPlaceholder(stripStreaming(t.messages));
        const merged = mergeMessagePage(local, reconciled, knownIds);
        const refused = unsavedRefusedQuestions(t.messages).filter((m) => !merged.includes(m));
        return {
          ...t,
          messages: [...merged, ...refused],
          // Same array the merge just used. Inert today — applySessionMessages
          // neither adds nor removes an id-bearing row, so both see the
          // same oldest id — but the two decisions must agree on which
          // rows the page covers, and only one of them should pick.
          ...reconcilePaginationState(t, { ...fresh, messages: reconciled }),
          status: 'idle',
        };
      }));
    }).catch(() => {});
  }, [hasLiveTurnHere]);

  // A quick edit changed the artifact's chat (ENG-4227). Skipped while a turn
  // of ours runs there: the server writes no note then, and the turn's own
  // end refetches.
  useEffect(() => onConversationRefresh((cid) => {
    if (hasLiveTurnHere(cid)) return;
    refetchConversationMessages(cid);
  }), [hasLiveTurnHere, refetchConversationMessages]);

  // The task list, refreshed in the background whenever someone is about to
  // look at it, so work done in another window or on another device shows
  // without waiting (ENG-5491). Throttled, one request at a time.
  const refreshTaskList = useMemo(() => createTaskListRefresher(() => fetchSessions().then((data) => {
    if (Array.isArray(data)) setTasks((prev) => mergeTasksFromServer(data, prev).filter((t) => !deletedTaskIdsRef.current.has(t.id)));
  })), []);

  const reconcileInFlight = useCallback(async () => {
    const reservationAtStart = staleReservationRef.current;
    const items = await fetchInFlightList();
    // Polls are serialized. A new reservation replaces the tally even for the
    // same conversation, so this snapshot could mark a later turn as seen.
    if (reservationAtStart !== staleReservationRef.current) return;
    // A failed poll returns null, NOT [] — don't reconcile: treating it as "server
    // reports nothing" would clear inFlightSet and count a false miss, so two blips
    // could abort a healthy turn. Skip; the tally is preserved for the next poll.
    if (items === null) return;
    const ids = items.map((it) => it.conversation_id).filter(Boolean);

    // Stranded-reservation self-heal (see reservationReleaseDecision). A stream
    // that dies without a terminal leaves activeStreamingTaskIdRef/CtrlRef set
    // forever, so drainNextQueuedMessage self-blocks and every later message
    // strands at "N queued"; on relaunch reconnectInFlight re-attaches and
    // re-wedges (the "stuck at Queued that survives restarts" bug). `ids` is the
    // server's authoritative list, so a task we hold but it no longer lists is
    // released and drained.
    const streaming = activeStreamingTaskIdRef.current;
    // Pre-flight = slot reserved but no controller yet (send awaiting uploads).
    // Releasing then would let the send reassign the refs into a second
    // concurrent stream on one conversation; a real strand still holds its dead
    // controller.
    // With tasks side by side the shared controller can be another
    // conversation's while this one still uploads (ENG-4635), so its own
    // setup entry counts too.
    const preflight = Boolean(streaming) && (!activeStreamCtrlRef.current || settingUpRef.current.has(streaming));
    // Suppresses the unseen reap when the turn has produced events but the poll
    // hasn't listed it yet (see reservationReleaseDecision / the ref's decl).
    const producedData = activeStreamProducedRef.current;
    // Wall-clock lets the decision space misses across real poll intervals.
    const decision = reservationReleaseDecision(
      streaming, ids, staleReservationRef.current, { preflight, producedData, now: Date.now() },
    );
    staleReservationRef.current = {
      cid: decision.cid, misses: decision.misses, seen: decision.seen, lastMissAt: decision.lastMissAt,
    };
    if (decision.release && streaming) {
      // Reap the record for the stranded conversation, not just the shared
      // ref: another conversation may legitimately be streaming behind it.
      const reaped = abortStream(streaming);
      const ctrl = activeStreamCtrlRef.current;
      // Abort the shared controller only when no conversation owns it; one
      // owned by a different conversation is legitimately still running.
      const ownedElsewhere = ctrl
        && [...liveStreamsRef.current.values()].some((r) => r.ctrl === ctrl);
      if (ctrl && !reaped && !ownedElsewhere) {
        try { ctrl.abort(); } catch { /* already closed */ }
      }
      activeStreamCtrlRef.current = null;
      activeStreamingTaskIdRef.current = null;
      settingUpRef.current.delete(streaming);
      activeStreamProducedRef.current = false;
      staleReservationRef.current = { cid: null, misses: 0, seen: false, lastMissAt: 0 };
      // Clear the dead turn's live steps like every terminal path, else a turn
      // blocked on an ask_user question stays in liveStepsRef and the next
      // message gets redirected into answering a gone run. Alias-aware so a
      // tmp->canonical pre-adoption id is cleared too.
      releaseLiveStepsWithAliases(streaming);
      // The aborted stream's own terminal never runs: whatever waits on this
      // turn's end (a voice call, a doc's locked blocks) hears it here.
      reportTurnEnd([streaming, tasksRef.current.find((t) => t.id === streaming)?.renamedFrom], { error: 'The turn was lost.' });
      // setInFlightSet below drops `streaming` and its finished-diff marks the
      // task idle, so no explicit markTurnEnded. Drain via the ref (this
      // callback is mount-frozen and would close over a stale drain).
      drainNextQueuedMessageRef.current?.();
    }
    // Keep the heartbeat alive across an unresolved miss so the releasing poll
    // fires (see hasPendingReservationMiss); a release resets the tally to 0.
    setHasPendingReservationMiss(staleReservationRef.current.misses > 0);

    // A run started here that the server hasn't listed yet hasn't finished:
    // keep it in flight through the grace period, and stop waiting once it's listed.
    const awaitingStart = runsAwaitingTheirStart(runsAwaitingStartRef.current, ids, Date.now());
    for (const cid of runsAwaitingStartRef.current.keys()) {
      if (!awaitingStart.includes(cid)) runsAwaitingStartRef.current.delete(cid);
    }
    const inFlightIds = [...ids, ...awaitingStart];

    setInFlightSet((prev) => {
      // Diff: if the server says a cid is GONE but we had it, the
      // stream just finished from elsewhere — that's the signal to
      // refetch that conversation's messages so the UI catches up.
      const next = new Set(inFlightIds);
      const finished = finishedCids(prev, inFlightIds, activeStreamingTaskIdRef.current);
      const started = startedCids(prev, inFlightIds);
      if (finished.length > 0 || started.length > 0) {
        // Defer the refetch so we don't synchronously trigger a
        // re-render storm.
        setTimeout(() => {
          finished.forEach((cid) => {
            refetchConversationMessages(cid);
          });
          // A turn that started or ended elsewhere moves its task in the list
          // (or adds it, when it is new): refresh the list too (ENG-5491).
          refreshTaskList({ force: true });
        }, 0);
      }
      return next;
    });
  }, [abortStream, refetchConversationMessages, refreshTaskList, releaseLiveStepsWithAliases]);

  const refreshInFlightSet = useCallback(async () => {
    // Coalesce overlapping polls (5s interval + focus refresh) so two concurrent
    // reconciles can't read the same pre-write tally and double-count a miss. An
    // in-flight reconcile has fresh data coming, so a concurrent caller returns.
    if (refreshInFlightInProgressRef.current) return;
    refreshInFlightInProgressRef.current = true;
    try {
      await reconcileInFlight();
    } finally {
      refreshInFlightInProgressRef.current = false;
    }
  }, [reconcileInFlight]);

  const markInFlight = useCallback((cid) => {
    if (!cid) return;
    setInFlightSet((prev) => {
      if (prev.has(cid)) return prev;
      const next = new Set(prev);
      next.add(cid);
      return next;
    });
  }, []);

  const clearInFlight = useCallback((cid) => {
    if (!cid) return;
    setInFlightSet((prev) => {
      if (!prev.has(cid)) return prev;
      const next = new Set(prev);
      next.delete(cid);
      return next;
    });
  }, []);

  // A turn that finished, failed, was stopped or was refused by the server makes
  // the task unread on Home. Re-keying a task or cleaning up a failed upload
  // doesn't: those only clear the running indicator.
  const markTurnEnded = useCallback((cid) => {
    if (!cid) return;
    clearInFlight(cid);
    const now = Date.now();
    setTasks((prev) => prev.map((t) => (t.id === cid ? touchedAtTurnEnd(t, now) : t)));
  }, [clearInFlight]);

  // Boot-time hydration of the in-flight set + focus-event refresh.
  // Must come AFTER `refreshInFlightSet` is declared — the deps array
  // is evaluated at render time and would TDZ-throw otherwise.
  useEffect(() => {
    refreshInFlightSet();
    // Coming back to the window (or to the tab, or to the phone app, where
    // there is no window focus) is when work done elsewhere is looked for:
    // refresh what is running and the task list (ENG-5491).
    const onFocus = () => { refreshInFlightSet(); refreshTaskList(); };
    const onVisible = () => { if (document.visibilityState === 'visible') onFocus(); };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refreshInFlightSet, refreshTaskList]);

  // Stray-drop guard: a file dropped OUTSIDE a registered dropzone would
  // otherwise make the (Electron) window navigate to / open the file.
  // Swallowing the default dragover+drop at the window level kills that
  // navigation; React's per-zone onDrop still fires (it stops propagation).
  useEffect(() => {
    const prevent = (e) => { e.preventDefault(); };
    window.addEventListener('dragover', prevent, false);
    window.addEventListener('drop', prevent, false);
    return () => {
      window.removeEventListener('dragover', prevent, false);
      window.removeEventListener('drop', prevent, false);
    };
  }, []);

  // Heartbeat poll — every 5 seconds, but ONLY while the set is
  // non-empty. When nothing's in flight, an idle tab makes zero
  // background HTTP calls. When something IS in flight, the poll
  // catches the "the other client just finished it" case for
  // multi-monitor users who can see both windows at once and don't
  // generate a focus event to trigger a manual refresh.
  useEffect(() => {
    // Also runs on an unresolved reservation miss even when the set is empty:
    // releasing the slot needs a follow-up poll, and the miss is what empties
    // the set.
    if (inFlightSet.size === 0 && !hasPendingReservationMiss) return undefined;
    const timer = setInterval(() => { refreshInFlightSet(); }, 5000);
    return () => clearInterval(timer);
  }, [inFlightSet.size, hasPendingReservationMiss, refreshInFlightSet]);

  // Every queue write goes through here so messageQueueRef stays in step:
  // stream events in one network read run before any commit, and the queue
  // drain reads the ref between them. `update` must be pure.
  const updateMessageQueue = (update) => {
    setMessageQueue(update);
    messageQueueRef.current = update(messageQueueRef.current);
    // A message the voice call waits on that left the queue without running.
    callQueueWatchRef.current.sweep(messageQueueRef.current);
  };

  const enqueueMessage = (taskId, text, attachments = [], disabledConnections = [], queuedReason = null, extra = null) => {
    // `attachments` rides with the queued item so a message sent while a
    // turn is in flight keeps its files — the drain re-resolves/uploads
    // them. Without this the queue stored text only and files were lost.
    // `disabledConnections` is likewise captured at enqueue so a drained
    // turn honors the connection-disable state as it was when the user hit
    // send, not whatever the composer happens to show when it finally
    // drains (which, for a cross-task drain, belongs to another task).
    // `queuedReason`: why a message sent while the task ran was queued rather
    // than added to it (ENG-4194), for the chip's hover line.
    const item = {
      id: `q_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      text, attachments, disabledConnections,
      ...(queuedReason ? { queuedReason } : {}),
      // An add-on's queue state (ENG-4194): `addonPending` while its request
      // is out, `addonOffer` for the slot a mid-task send holds from the
      // moment Enter is pressed, `addonLocalKey` to find it again, and
      // `paused` + `unconfirmed` when nobody can say whether it was added.
      // A doc message's `output` ("Write it as a doc") and `docContext` (the
      // doc beside the chat as it was when this was sent) ride here too, so
      // they belong to this message and not to whichever turn starts first.
      ...(extra || {}),
    };
    updateMessageQueue((prev) => ({ ...prev, [taskId]: [...(prev[taskId] || []), item] }));
    return item.id;
  };
  // Settle one queued item in place: `patch` merges into it, null removes it.
  const updateQueueItem = (taskId, itemId, patch) => {
    if (patch === null) { removeFromQueue(taskId, itemId); return; }
    updateMessageQueue((prev) => {
      const arr = prev[taskId];
      if (!arr || !arr.some((q) => q.id === itemId)) return prev;
      return { ...prev, [taskId]: arr.map((q) => (q.id === itemId ? { ...q, ...patch } : q)) };
    });
  };
  // A deleted chat's queued messages never run: they leave the queue, so
  // whatever follows them to their turn (queueWatch) stops waiting.
  const dropQueueOf = (taskId) => {
    if (!messageQueueRef.current[taskId]) return;
    updateMessageQueue((prev) => {
      const next = { ...prev };
      delete next[taskId];
      return next;
    });
  };
  const removeFromQueue = (taskId, itemId) => {
    updateMessageQueue((prev) => {
      const arr = (prev[taskId] || []).filter((q) => q.id !== itemId);
      const next = { ...prev };
      if (arr.length === 0) delete next[taskId];
      else next[taskId] = arr;
      return next;
    });
  };
  // The person took a queued message out. One that held its chat optimistic
  // (a request from the library or an artifact's viewer) lets the mark go
  // when no turn runs there and nothing else queued holds it.
  const removeQueuedItem = (taskId, itemId) => {
    const queued = messageQueueRef.current[taskId] || [];
    const item = queued.find((q) => q.id === itemId);
    removeFromQueue(taskId, itemId);
    if (item?.holdsOptimistic && !hasLiveTurnHere(taskId)
      && !queued.some((q) => q.id !== itemId && q.holdsOptimistic)) {
      clearOptimisticConversation(taskId);
    }
  };
  // The first item that may run: a paused one waits for the person.
  const queueHead = (taskId) => (messageQueueRef.current[taskId] || []).find((q) => !q.paused) || null;
  const popQueueHead = (taskId) => {
    const head = queueHead(taskId);
    if (!head) return null;
    callQueueWatchRef.current.ran(head.id, taskId);
    removeFromQueue(taskId, head.id);
    return head;
  };
  // When the server mints a canonical id for a task that was streaming under
  // a tmp id, move any messages queued under the old id(s) onto the new one.
  // The drain finds a task by its queue key, so a queue left under a stale
  // id would never re-match the task (ENG-1378).
  const migrateQueuedMessages = (fromIds, toId) => {
    updateMessageQueue((queues) => mergeQueuesForAdoptedId(queues, fromIds, toId));
  };

  // Messages sent while a turn runs (ENG-4194): offered to the running turn,
  // moved between it and the queue, and settled from its stream. See
  // hooks/useAddons.js.
  const addons = useAddons({
    liveStreamsRef,
    messageQueueRef,
    tasksRef,
    toastManagerRef,
    drainNextQueuedMessageRef,
    enqueueMessage,
    updateQueueItem,
    removeFromQueue,
    hasLiveTurnHere,
    agentLabel,
    tApp,
  });

  // Fans lib/stampUserMessageId out over the ids a stream can be filed under
  // (a tmp- id and the server's canonical one both reach here mid-adoption).
  const stampUserMessageIdOnTasks = (taskIds, userMessageId) => {
    if (!userMessageId) return;
    const ids = new Set(taskIds.filter(Boolean).map(String));
    // Runs on every stream event: returning `prev` when nothing changed keeps
    // it from re-rendering the app between the paced answer renders.
    setTasks((prev) => {
      let changed = false;
      const next = prev.map((t) => {
        if (!ids.has(String(t.id))) return t;
        const messages = stampUserMessageId(t.messages, userMessageId);
        if (messages === t.messages) return t;
        changed = true;
        return { ...t, messages };
      });
      return changed ? next : prev;
    });
  };

  // Called from every stream's onEvent, right after reduceStream. Keeps
  // liveStepsRef current (so handleSendInTask can see a pending question
  // without threading stream state through the composer) and, the first
  // time a question appears while messages are queued, hands them back to
  // the user as composer text instead of answering with text written for
  // something else or leaving them queued to deadlock.
  // Clicks by position are approved for the person whatever the setting,
  // and so are held browser steps with Approve browser steps off (Settings >
  // Shared browser), held after they turned it off: once per card, never
  // shown (lib/browserApproval.js approveCardsForPerson). For a held step the
  // setting is read fresh from the server first, and this tab takes what it
  // read, so approvals turned on, or off again later, on another device since
  // this tab read settings count: then the card shows.
  const autoApprovedRef = useRef(new Set());
  const readApproveStepsHere = async () => {
    const setting = await readBrowserApproveSteps();
    if (setting) setSettings((prev) => ({ ...prev, browserApproveSteps: setting.asks, browserApproveStepsOffAt: setting.offAtMs }));
    return setting;
  };

  const updateLiveStepsAndDrainQueue = (taskIds, steps) => {
    // Every stream's onEvent funnels through here (after dropping the events of
    // a superseded stream), so reaching this line means it delivered data.
    // Record it for the stranded-slot self-heal (see activeStreamProducedRef).
    activeStreamProducedRef.current = true;
    // Anything the agent just produced is alive by definition, whatever a
    // previously-loaded artifacts index says. This is the only live-stream
    // collector, and the replay paths do not call it, so registering here
    // cannot mistake a reopened conversation's old artifacts for new ones.
    noteArtifactsFromSteps(steps);
    taskIds.forEach((tid) => {
      if (tid) liveStepsRef.current[tid] = steps;
      // W4: a widget being made for this task: its generating window streams the task's own steps.
      const sent = tid ? generatingRef.current.get(String(tid)) : null;
      const entries = sent ? progressLines(steps, sent) : [];
      // `lines` for a shell older than entries (one line each); a newer one takes the entries alone.
      if (entries.length) void host.computerNav?.('widget_progress', { goal_id: String(tid), entries, lines: entries.map((e) => `${e.text.slice(0, 160)}${e.status === 'failed' ? ' — failed' : e.status === 'done' ? ' — done' : ''}`) })?.catch?.(() => {});
    });
    void approveCardsForPerson({
      taskIds, steps, seen: autoApprovedRef.current, isWeb: host.isWeb, submit: submitAnswer, readAsks: readApproveStepsHere,
    });
    noteCallNeedsRef.current?.(taskIds, steps);
    // Mid-task messages (ENG-4194): queue the ones this client added that the
    // turn handed back, and drop queued copies the turn took after all —
    // before the stream's terminal drains the queue.
    addons.onStreamSteps(taskIds, steps);
    const plan = planQueueDrain(
      steps,
      taskIds,
      messageQueueRef.current,
      drainedQuestionsRef.current,
    );
    if (!plan) return;
    // Synchronous, before any setState: clearing the queue is async, so a
    // second event landing before that commits would otherwise see the same
    // non-empty queue and drain it twice.
    drainedQuestionsRef.current.add(plan.questionId);
    // Clear under the key the messages are filed under, but redirect to the
    // conversation the task is known by now — see planQueueDrain. Only the
    // items handed back: an add-on still waiting on its request stays.
    plan.itemIds.forEach((itemId) => removeFromQueue(plan.queueTaskId, itemId));
    composerRedirectBumpRef.current += 1;
    // Only the newly restored batch, and only under this task's key — never
    // accumulated (that re-injects an earlier drain's text) and never into a
    // shared slot (that discards an earlier drain's text).
    //
    // The files those queued messages were carrying ride the SAME entry as the
    // text, so both are staged together when ChatView consumes the redirect.
    setComposerRedirects((prev) => ({
      ...prev,
      [plan.taskId]: {
        text: plan.text,
        attachments: plan.attachments,
        bump: composerRedirectBumpRef.current,
      },
    }));
  };

  // Retires ONE question from the mirror (see retireQuestionFromSteps for why
  // granularity matters), leaving anything else the conversation is blocked on
  // intact.
  //
  // Aliases share one array reference (see releaseLiveStepsWithAliases), so the
  // replacement is written under every key holding it — otherwise the aliases
  // diverge and the pre-adoption id keeps serving the retired question.
  const retireLiveQuestion = useCallback((conversationId, questionId) => {
    if (!conversationId) return;
    const steps = liveStepsRef.current[conversationId];
    if (!steps) return;
    const next = retireQuestionFromSteps(steps, questionId);
    Object.keys(liveStepsRef.current).forEach((key) => {
      if (liveStepsRef.current[key] === steps) liveStepsRef.current[key] = next;
    });
  }, []);

  // A turn's end, for a voice call waiting on it (lib/voice/turnEnds.js). A
  // turn whose Stop is under way ended stopped, whatever partial answer its
  // cancelled frame carried, so the call never hears it as finished.
  const reportTurnDone = (ids, content, finalId) => {
    const stopped = ids.some((tid) => tid && stoppingRef.current.has(tid));
    reportTurnEnd(ids, stopped ? { error: TURN_STOPPED, finalId } : { content: content || '', finalId });
  };

  const handleStopStream = useCallback(async (opts = {}) => {
    const silent = opts?.silent === true;
    /*
     * The conversation whose Stop was clicked. The shared refs name whichever
     * stream claimed them last, which with concurrent streams is another one.
     */
    const cidToCancel = opts?.taskId ?? null;
    if (!cidToCancel) return;
    /*
     * One Stop per conversation at a time. A second click has nothing to add.
     * A delete waits for the Stop in progress to finish, history reload
     * included: that reload read the conversation before the delete, so landing
     * after the delete's resync it would bring the deleted exchange back. The
     * delete stops the turn itself only when that Stop's cancel failed and left
     * the turn running.
     */
    const pending = stoppingRef.current.get(cidToCancel);
    if (pending) {
      if (!silent) return;
      if (await pending) return;
    }
    /*
     * Mark the conversation as stopping until this Stop has finished, so no
     * drain or send starts a turn there meanwhile: the turn's cancelled frame
     * can arrive before the cancel request answers, and its onDone drains.
     */
    let settleStopping;
    const stopping = new Promise((resolve) => { settleStopping = resolve; });
    stoppingRef.current.set(cidToCancel, stopping);
    const endStopping = (ended) => {
      if (stoppingRef.current.get(cidToCancel) === stopping) stoppingRef.current.delete(cidToCancel);
      settleStopping(ended);
    };
    /*
     * Read what to tear down before the cancel request. When the turn's
     * cancelled frame lands first, its onDone drops the stream record, and the
     * open cell with it. Only the messages queued by now are dropped; one sent
     * during the wait queues and goes out once this Stop has finished.
     */
    const padAtClick = liveStreamsRef.current.get(cidToCancel)?.pad ?? null;
    const queuedAtClick = new Set((messageQueueRef.current[cidToCancel] || []).map((item) => item.id));

    /*
     * A failed turn here may still be reloading its history, which rewrites
     * the streaming row; wait for it. If that ended the turn, the history
     * reload below would only undo it (status, the kept partial), so the
     * cancel still goes out but nothing is reloaded.
     */
    let endedByRecovery = false;
    if (await waitForRecoveries(cidToCancel)) {
      const after = await latestTask(cidToCancel);
      endedByRecovery = !liveStreamsRef.current.has(cidToCancel)
        && !(after?.messages || []).some((m) => m.role === '_streaming');
    }

    /*
     * Ask the server to cancel *before* any local teardown. On `error` the
     * request never landed, so the cancel flag was not written and the remote
     * turn may still be running (and spending tokens). Bail out with the
     * in-flight state (Stop control, heartbeat, live stream) fully intact so
     * the toast's "try again" is actually actionable; tearing down first would
     * strip the very UI the user needs to retry. The `silent` caller,
     * performDeleteTurn, still fires the cancel but tears down regardless of
     * the result and never toasts.
     */
    const cancelResult = await cancelResponse(cidToCancel);
    if (!silent && cancelResult?.status === 'error') {
      endStopping(false);
      toastManagerRef.current?.add({
        type: 'danger',
        title: tApp('tasks.stopFailed'),
      });
      // The turn's own terminal may have run during the wait and skipped this queue.
      drainNextQueuedMessageRef.current?.(cidToCancel);
      return;
    }

    /*
     * The turn ends stopped for whatever waits on it (a voice call's work).
     * When the cancel answers before the cancelled frame, abortStream below
     * reaps the record and the turn's own terminal never reports; when the
     * frame came first, it already reported stopped (reportTurnDone) and this
     * finds no one waiting.
     */
    const stoppedTask = tasksRef.current.find((t) => t.id === cidToCancel);
    reportTurnEnd([cidToCancel, stoppedTask?.renamedFrom], { error: TURN_STOPPED });

    /*
     * Tear down the record for the conversation being stopped, not whichever
     * one claimed the shared refs last: with concurrent streams those differ,
     * and cancelling the wrong pad kills a cell inside a still-running turn.
     * Only that record names a cell this conversation opened. Without one there
     * is no cell to cancel, even when this conversation holds the slot.
     */
    const stopped = abortStream(cidToCancel);

    const padName = stopped?.pad ?? padAtClick;
    if (padName) {
      try { await cancelScratchpad(padName); } catch {}
    }

    /*
     * With a record, the shared controller clears by identity, not by task id:
     * a finished sibling nulls the shared task id but leaves a controller it
     * does not own. Without a record, it clears only when this conversation
     * holds the slot and no live stream owns the controller.
     */
    const ctrl = activeStreamCtrlRef.current;
    if (stopped && ctrl === stopped.ctrl) {
      activeStreamCtrlRef.current = null;
    } else if (!stopped && ctrl && activeStreamingTaskIdRef.current === cidToCancel
      && ![...liveStreamsRef.current.values()].some((r) => r.ctrl === ctrl)) {
      try { ctrl.abort(); } catch { /* already closed */ }
      activeStreamCtrlRef.current = null;
    }

    setTasks((prev) => prev.map((t) => {
      if (t.id !== cidToCancel) return t;
      const streaming = (t.messages || []).some((m) => m.role === '_streaming');
      if (!streaming) return t;
      return {
        ...t,
        status: 'idle',
        messages: (t.messages || []).filter(
          (m) => m.role !== '_streaming' && m.role !== 'activity',
        ),
      };
    }));

    markTurnEnded(cidToCancel);
    /*
     * Stop kills the run, and with it any question that run was waiting
     * on. Without this the composer stays hijacked: the next send would be
     * routed into submitAnswer, 404 on the dead run, and the user's text
     * would be discarded.
     */
    releaseLiveStepsWithAliases(cidToCancel);
    const withoutQueuedAtClick = (queues) => {
      const rest = (queues[cidToCancel] || []).filter((item) => !queuedAtClick.has(item.id));
      const next = { ...queues };
      if (rest.length) next[cidToCancel] = rest;
      else delete next[cidToCancel];
      return next;
    };
    // The drain below reads messageQueueRef before the state→ref effect runs.
    updateMessageQueue(withoutQueuedAtClick);

    // Re-read after the awaits above: only the holder clears the shared slot.
    releaseSlotClaim(cidToCancel);

    /*
     * When the stopped conversation held the shared slot, Stop may free it with
     * no onDone/onError behind it (the reaped record silences the aborted run's
     * terminal once Stop gets here first), so a message queued against a
     * *different* task would strand at "N queued · waiting for Anton" with no
     * future turn to release it. Sweep the siblings now; the drain itself skips
     * a held slot and any conversation still running, this one included while
     * it is still marked. Via the ref because a memoized handleStopStream would
     * close over a stale drain (same reason reconnect uses it).
     */
    drainNextQueuedMessageRef.current?.();

    /*
     * A delete drains this conversation itself once its DELETE is done.
     * Otherwise the mark holds through the reload below, which would wipe the
     * rows of a turn started meanwhile, and only then does a message sent
     * during the wait go out.
     */
    if (silent) {
      endStopping(true);
      return;
    }
    if (endedByRecovery) {
      endStopping(true);
      drainNextQueuedMessageRef.current?.(cidToCancel);
      return;
    }

    try {
      const knownIds = knownIdsOf(cidToCancel);
      const loaded = await loadSessionMessagesWithRetry(cidToCancel, {
        skipLocalSidecar: true, timeoutMs: SHORT_REQUEST_TIMEOUT_MS,
      });
      if (loaded) {
        setTasks((prev) => prev.map((t) =>
          t.id === cidToCancel
            ? {
                ...t,
                status: 'idle',
                messages: mergeMessagePage(t.messages, loaded.messages, knownIds),
                ...reconcilePaginationState(t, loaded),
                ...(Array.isArray(loaded.disabledConnections)
                  ? { disabledConnections: loaded.disabledConnections }
                  : {}),
              }
            : t,
        ));
      }
    } catch { /* placeholders already stripped */ }
    endStopping(true);
    drainNextQueuedMessageRef.current?.(cidToCancel);
  }, [markTurnEnded, releaseLiveStepsWithAliases, abortStream, releaseSlotClaim]);

  /** @param {string[]} taskIds @param {string|null} cid @param {string} message
   *  @param {import('./api').StreamFailure} event */
  const handleStreamError = useCallback(async (taskIds, cid, message, event) => {
    const ids = [...new Set(taskIds.filter(Boolean))];
    // A dead turn must not leave a stale pending question behind — that
    // would permanently redirect the composer into a question nobody can
    // ever answer. Deliberately BEFORE the `cancelled` bail-out.
    releaseLiveSteps(ids);
    if (event?.code === 'cancelled') return;
    // Activation gate (ENG-736): chat turn failed. Shared sink for every chat
    // send/reply/reconnect error, so a failed first query records its reason.
    fireFirstResponse(classifyFirstResponse({
      failed: true,
      code: event?.code,
      isConfigError: isAntonConfigError(message, event),
    }));
    /*
     * Only this turn's own claim on the shared slot goes; each caller has
     * already cleared the shared controller if its stream held it.
     */
    releaseSlotClaim(...ids);
    /* A 409 (`turn_in_progress`) means the server is still running another
       turn in this conversation. Its entry stays in the in-flight set, so the
       heartbeat keeps polling and refetches the conversation once that turn
       finishes. The refused question survives that refetch (see
       unsavedRefusedQuestions). */
    if (event?.code !== 'turn_in_progress') ids.forEach((id) => markTurnEnded(id));

    let releaseRecovery;
    const recovery = new Promise((resolve) => { releaseRecovery = resolve; });
    const recoveryNumber = {};
    const streamsAtStart = {};
    ids.forEach((id) => {
      const pending = recoveringRef.current.get(id) ?? new Set();
      pending.add(recovery);
      recoveringRef.current.set(id, pending);
      recoveryNumber[id] = (recoveryCountRef.current.get(id) ?? 0) + 1;
      recoveryCountRef.current.set(id, recoveryNumber[id]);
      streamsAtStart[id] = streamCountRef.current.get(id) ?? 0;
    });
    const knownIds = knownIdsOf(cid);
    /* Two failures skip the history reload, so the error shows at once
       instead of after up to three rounds of two history requests:
       - A refusal before the stream (it carries an HTTP status). The server
         saved nothing, so there is no persisted ending to find.
       - A busy server (server_busy), before the stream or inside it. The
         server found no free database connection, so it saved nothing new,
         and each history request would wait on the same exhausted pool. */
    const skipReload = typeof event?.http_status === 'number' || event?.code === 'server_busy';
    let loaded = null;
    try {
      loaded = cid && !skipReload
        ? await loadSessionMessagesWithRetry(cid, { timeoutMs: SHORT_REQUEST_TIMEOUT_MS })
        : null;
    } finally {
      // Released before the rows are rewritten below, in the same synchronous
      // run: a waiter's functional update queues after that rewrite, and the
      // callers drain held sends only once this returns. A waiter must not read
      // tasksRef, which lags until the commit; it reads through latestTask.
      ids.forEach((id) => {
        const pending = recoveringRef.current.get(id);
        pending?.delete(recovery);
        if (pending?.size === 0) recoveringRef.current.delete(id);
      });
      releaseRecovery();
    }
    // A successful history GET can still contain only the pending question, or
    // an older completed turn. Only this turn's persisted terminal can replace
    // the partial text and transport error. The response.created user message
    // id ties recovery to this turn even when local history is incomplete.
    // Without that correlation, keep the error. _turnComplete comes from replaying
    // response.completed/failed in api.js's _hydrateAssistantEvents.
    const history = loaded?.messages || [];
    const lastUserIndex = history.findLastIndex((m) => m.role === 'user');
    const latestTurn = history.slice(lastUserIndex + 1);
    const currentTurnLoaded = event?.user_message_id
      && history[lastUserIndex]?.id === event.user_message_id;
    const persistedFailure = currentTurnLoaded && latestTurn.some(
      (m) => m.role === 'error' || m.role === 'provider_required',
    );
    const persistedCompletion = currentTurnLoaded && latestTurn.some(
      (m) => m.role === 'assistant' && m._turnComplete,
    );
    // A server-declared failure remains authoritative even if history lags.
    const recovered = persistedFailure
      || (event?.type !== 'response.failed' && persistedCompletion);
    const hasError = history.some((m) => m.role === 'error' || m.role === 'provider_required');
    // Only the newest recovery here writes the turn, and none once another
    // stream (a reconnect tail) attached since it started: that one settles it.
    const ownsRows = (id) => recoveryCountRef.current.get(id) === recoveryNumber[id]
      && !liveStreamsRef.current.has(id)
      && (streamCountRef.current.get(id) ?? 0) === streamsAtStart[id];
    // Judged on the server id: a replay counts only that one, not the tmp- id.
    const reportsFailure = cid != null ? ownsRows(cid) : ids.some(ownsRows);
    if (reportsFailure && (!recovered || persistedFailure)) trackTurnFailed(cid, event);
    const dropped = !recovered && Boolean(cid) && isDroppedStream(event);
    // Decided now, in the run that released the recovery: React may run the
    // updater below only after a held send's stream has registered, and that
    // stream would then disown the rows this recovery must still settle.
    const owned = new Set(ids.filter(ownsRows));
    setTasks((prev) => prev.map((t) => {
      if (!owned.has(t.id)) return t;
      if (recovered) {
        // The stream is over, so its live rows go before the merge, which
        // otherwise keeps the `_streaming` stub and leaves "Stop" on screen.
        const settled = t.messages.filter((m) => m.role !== '_streaming' && m.role !== 'activity');
        return {
          // The person may have left while the first history request was pending.
          ...touchedAtTurnEnd(t),
          status: hasError ? 'error' : 'idle',
          messages: mergeMessagePage(settled, loaded.messages, knownIds),
          ...reconcilePaginationState(t, loaded),
          ...(Array.isArray(loaded.disabledConnections)
            ? { disabledConnections: loaded.disabledConnections }
            : {}),
        };
      }
      // Keep text already received when the server has not durably sealed it.
      // The adjacent error trailer identifies this assistant row as partial.
      const msgs = markActivityDone(removeThinkingPlaceholder(t.messages.flatMap((m) => {
        if (m.role !== '_streaming') return [m];
        // Text still being written when the stream broke is its partial answer.
        const row = settleStreamingRow(m);
        if (!row.content && !row.steps?.length) return [];
        // A server-declared failure names the row it persisted; without that
        // id neither row of this turn would offer Delete.
        const id = row.id ?? event?.assistant_message_id;
        // A drop's partial answer goes once the turn is reached again: the
        // reattached stream replays it from the start.
        return [{
          ...row,
          id,
          role: 'assistant',
          streamStatus: 'error',
          // History may still contain only the question. The failure frame
          // already tells us when the server stopped the partial answer.
          ...(event?.type === 'response.failed' && Number.isFinite(event.at_ms)
            ? { endedAt: event.at_ms } : {}),
          ...(dropped && !id ? { _dropped: true, _userMessageId: event?.user_message_id ?? null } : {}),
        }];
      })));
      const configError = isAntonConfigError(message, event);
      const displayError = normalizeAntonError(message, event);
      const trailer = configError
        ? { role: 'provider_required' }
        : {
            role: 'error',
            content: displayError,
            code: event?.code,
            reconnectable: event?.reconnectable ?? null,
            providerLabel: event?.provider_label ?? null,
            failedModel: event?.model ?? null,
            /* ENG-1537 review: this local trailer is reached when
               loadSessionMessagesWithRetry gives up after 3 attempts — which is
               MORE likely precisely when the gateway is rate-limiting. Without
               these the rate-limit card loses its gate, and the allowance and
               paused cards lose the time the gate sent on a desktop or a
               hosted turn. */
            retryAfter: typeof event?.retry_after === 'number' ? event.retry_after : null,
            retryAt: typeof event?.retry_at === 'string' ? event.retry_at : null,
            resetAt: typeof event?.reset_at === 'string' ? event.reset_at : null,
            ...planFailureFields(event),
            budgetScope: typeof event?.budget_scope === 'string' ? event.budget_scope : null,
            budgetPeriod: typeof event?.budget_period === 'string' ? event.budget_period : null,
            budgetModel: typeof event?.budget_model === 'string' && event.budget_model ? event.budget_model : null,
            requestId: typeof event?.request_id === 'string' ? event.request_id : null,
            /* Client-only: a lost connection, shown with "Trying to
               reconnect" while recoverDroppedTurn tries to reach the turn,
               and removed once it does. */
            ...(dropped ? { _dropped: true, _reconnecting: true, _userMessageId: event?.user_message_id ?? null } : {}),
          };
      return {
        ...t,
        status: configError ? 'idle' : 'error',
        messages: [...msgs, trailer],
      };
    }));
    if (isAntonConfigError(message, event)) {
      fetchHealth().then((h) => setHealth(h));
    }
    // A turn that finished while the page was away: its artifacts too.
    if (recovered && reportsFailure) reloadArtifactsAfterTurn();
    if (dropped && reportsFailure) void recoverDroppedTurnRef.current?.(cid, { immediate: event?.woke === true });
  }, [markTurnEnded, releaseLiveSteps, releaseSlotClaim, reloadArtifactsAfterTurn]);

  // Per-task streaming state is derived inside ChatView (it has the
  // task object via props). Don't compute it here — `activeTaskId` is
  // declared further down and reading it before initialization throws
  // a TDZ ReferenceError at first render.
  // Composer model options for the active (planning) provider. Sourced from
  // the backend-overlaid recommendedModels map (single source of truth in
  // cowork-server) — names come from MindsHub's own label for the model where
  // it publishes one, else derived from the id, never hardcoded. Empty until
  // settings load; the composer then shows just the configured model.
  const mindsModels = useMemo(() => (
    recommendedModelOptions(settings.recommendedModels, 'minds-cloud', settings.modelLabels)
      .map((o) => ({ id: o.id, name: o.label }))
  ), [settings.recommendedModels, settings.modelLabels]);
  // Code runs one fixed model, so it never offers a router model (MindsHub's `auto`).
  const codeModels = useMemo(() => withoutRouterModelEntries(
    mindsModels, { routerModels: settings.routerModels, modelProviders: settings.modelProviders },
  ), [mindsModels, settings.routerModels, settings.modelProviders]);
  const models = useMemo(() => {
    const providerType = providerValueToType(settings.planningProvider) || 'minds-cloud';
    if (providerType === 'minds-cloud') return mindsModels;
    return recommendedModelOptions(settings.recommendedModels, providerType, settings.modelLabels)
      .map((o) => ({ id: o.id, name: o.label }));
  }, [mindsModels, settings.recommendedModels, settings.planningProvider, settings.modelLabels]);
  // The operator's picker (lib/modelPicker), read once: the page keeps the
  // mode it loaded with. Under it, a question sends only a model the picker
  // offers; any other, such as a reopened conversation's saved model the
  // operator has since removed, runs on the operator's model instead of being
  // refused. Without it this is the identity, and api.js sends no model.
  const [pickerMode] = useState(modelPickerMode);
  const sendableModelId = useCallback((id) => sendableModelPick(id, {
    pickerMode, models, modelEnabled: settings.modelEnabled, modelDisabledReasons: settings.modelDisabledReasons,
  }), [pickerMode, models, settings.modelEnabled, settings.modelDisabledReasons]);
  const showCompare = useMemo(
    () => compareAvailable({ platformUi: PLATFORM_UI, pickerMode, models, modelEnabled: settings.modelEnabled }),
    [pickerMode, models, settings.modelEnabled],
  );
  // One throttled re-check for every picker outside Settings ('all') and the availability
  // triggers ('minds'). A deferred call is queued, not dropped; stale responses are dropped.
  const availability = useRef(null);
  if (!availability.current) {
    availability.current = createAvailabilityRefresher({
      // When the read started, so the ZDR latch lets go only on one past the server's cache.
      fetch: async (scope) => {
        const startedAt = Date.now();
        const zdrScope = zdrScopeRef.current;
        const data = await fetchRecommendedModels({ refresh: true, scope });
        return data ? { data, startedAt, zdrScope } : null;
      },
      // keepOrder: a menu may be open on this list. Skipping a no-op keeps App from re-rendering per poll.
      apply: ({ data, startedAt, zdrScope }) => {
        noteZdrRead(data.routing, startedAt, zdrScope);
        setSettings((prev) => {
          const merged = mergeRecommendedModels(prev, data, { keepOrder: true });
          return merged && !mergeChangesNothing(prev, merged) ? { ...prev, ...merged } : prev;
        });
      },
    });
  }
  useEffect(() => () => availability.current?.cancel(), []);
  const refreshModelAvailability = useCallback(() => availability.current.refresh(REFRESH_SCOPE.all), []);
  const refreshMindsModels = useCallback(() => availability.current.refresh(REFRESH_SCOPE.minds), []);
  // A ZDR refusal (a turn, a call, dictation; noted in api.js) hides voice until a fresh read says
  // ZDR is off, ends a live call and dictation, and refetches settings and voice status: now, once
  // per burst, and again once the server's ZDR cache has expired.
  useEffect(() => {
    const reread = () => {
      refreshMindsModels();
      readVoiceStatus();
    };
    const refetch = oncePerGap(reread);
    // Once the server's ZDR cache has expired; while voice is held off, a read that fails or says
    // ZDR is unreadable tries again. Only the newest refusal's re-check (`generation`) reschedules.
    let recheck = null;
    let generation = 0;
    let disposed = false;
    const scheduleRecheck = (delay, failed, gen) => {
      clearTimeout(recheck);
      recheck = setTimeout(async () => {
        const scope = zdrScopeRef.current;
        if (!zdrRecheckWanted(zdrLatchRef.current, scope, scope)) return;
        readVoiceStatus();
        const startedAt = Date.now();
        const data = await fetchRecommendedModels({ refresh: true, scope: REFRESH_SCOPE.minds });
        if (data) {
          noteZdrRead(data.routing, startedAt, scope);
          setSettings((prev) => {
            const merged = mergeRecommendedModels(prev, data, { keepOrder: true });
            return merged && !mergeChangesNothing(prev, merged) ? { ...prev, ...merged } : prev;
          });
        }
        if (disposed || gen !== generation || !zdrRecheckWanted(zdrLatchRef.current, scope, zdrScopeRef.current)) return;
        const latch = data ? releaseZdrLatch(zdrLatchRef.current, data.routing, startedAt, scope) : zdrLatchRef.current;
        if (!latch) return;
        const early = zdrRecheckWait(latch, Date.now());
        if (data && early > 0) { scheduleRecheck(early, failed, gen); return; }
        // Known on: settings hide voice now, and a later read that says off lifts the hold.
        if (latch.onSeenAt !== null) return;
        const next = nextZdrRecheck(failed + 1);
        if (next !== null) scheduleRecheck(next, failed + 1, gen);
      }, delay);
    };
    const unsubscribe = onZdrRefusal((failure) => {
      setZdrLatch(latchZdr(zdrScopeRef.current, Date.now()));
      setVoiceZdrOff(true);
      const calling = voicePrefsSeenRef.current?.voiceCall;
      if (calling && zdrEndsCall(true, calling.phase)) {
        endCallForZdr(zdrRefusalNotice(failure, i18n.t('voiceCall.endedZdr', { ns: 'chat' })));
      }
      refetch();
      generation += 1;
      scheduleRecheck(ZDR_RECHECK_MS, 0, generation);
    });
    return () => {
      disposed = true;
      unsubscribe();
      clearTimeout(recheck);
    };
  }, [refreshMindsModels, readVoiceStatus, endCallForZdr, noteZdrRead]);
  const { isMobile, isNarrow, paneFloats } = useBreakpoint();
  const windowWidth = useWindowWidth();

  // iOS/Android auto-zoom workaround: toggle the viewport meta tag around
  // text-input focus so mobile browsers don't leave the app magnified.
  useViewportZoomLock(isMobile);

  // Code availability (release policy) and the user's opt-in (device-local)
  // are deliberately independent. A development fixture may override the UI
  // gate, but production web never can: it has no desktop capability bridge.
  const codeModeAccess = useCodeModeAccess();
  const codeFixtureActive = import.meta.env.DEV
    && new URLSearchParams(window.location.search).has('codeFixture');
  const codeModeEnabled = codeFixtureActive || codeModeAccess.enabled;
  // A new person's first visit, until their first task (ENG-5349): the
  // sidebar starts as the rail and shows only what starting a task needs,
  // the gallery opens, and New task drops the project picker and mode switch.
  const firstRun = useFirstRun({ tasks, tasksStatus });
  // Nav-shell layout state (collapsed rail, off-canvas popout, and the
  // derived popout flag) lives in useSidebarNav.
  const {
    sidebarCollapsed, setSidebarCollapsed,
    navPopoutOpen, setNavPopoutOpen,
    sidebarPopout,
  } = useSidebarNav({ isNarrow, firstRun, alwaysDocked: !host.isWeb });
  const orgMode = useOrgMode();
  // The org's branding: hosted org mode only. Read at startup, on
  // an org switch or sign-in, and each time Settings opens; never polled.
  // Hosted MindsHub (any org, personal ones too): the sidebar title, logo and
  // tab icon come from the org, not from per-person settings.
  const hostedMindsHub = PLATFORM_UI && host.isWeb && orgMode;
  // Desktop reads the same org-branding from its local server (passed through
  // to auth with the MindsHub credential).
  const orgBranding = useOrgBranding({ enabled: hostedMindsHub, desktop: host.isElectron, settingsOpen });
  // Where the org's logo, icon and sidebar title replace the per-person ones:
  // hosted web (any org), and desktop signed in to an org with branding.
  const orgControlled = hostedMindsHub || (host.isElectron && Boolean(orgBranding.branding?.enabled));
  // An admin's unsaved edits on Settings → Branding, previewed live in this
  // window only: the draft takes the org-look slot in the resolver. It never
  // reaches the server or the first-paint cache, and leaving the Branding page
  // (or closing Settings) clears it, which puts the saved look back.
  const [brandingDraft, setBrandingDraft] = useState(null);
  const savedOrgBranding = orgBranding.branding;
  const previewOrgBranding = useMemo(
    () => withBrandingDraft(savedOrgBranding, brandingDraft, productName(STOCK_WORDMARK)),
    [brandingDraft, savedOrgBranding],
  );
  useEffect(() => { if (!settingsOpen) setBrandingDraft(null); }, [settingsOpen]);
  /* The narrow-band sidebar popout counts as an overlay, so the desktop
     browser pane's native view steps aside rather than draw over it. */
  useNativeOverlay(sidebarPopout && navPopoutOpen);
  // Theme (light | dark), skin, the custom-skin recipe, and the Display
  // picker modal — plus the body-class / gravity-field / persistence side
  // effects that keep them applied — all live in useThemeSkin. `look` is the
  // deployment brand, the org's branding and the member's choices resolved
  // in one place (lib/orgBranding.ts): the greeting, sidebar logo and tab
  // icon below read it rather than the raw settings.
  const {
    theme, setTheme,
    skin, setSkin,
    themeModalOpen, setThemeModalOpen,
    customTheme, setCustomTheme,
    look,
  } = useThemeSkin({ orgBranding: previewOrgBranding, settings: appearanceSettings, hostedMindsHub: orgControlled });
  // Desktop's window title is the resolved sidebar title, or the stock name.
  useEffect(() => {
    if (host.isElectron) document.title = windowTitleFor(look, productName(STOCK_PRODUCT_NAME));
  }, [look]);
  // Non-null = show the "coming soon to Cloud" popup for this feature name.
  const [comingSoonFeature, setComingSoonFeature] = useState(null);
  // The custom route the "Coming soon" dialog offers for a connector cloud doesn't run.
  const [comingSoonOffer, setComingSoonOffer] = useState(null);
  const [comingSoonConnectorId, setComingSoonConnectorId] = useState(null);
  const [customConnectors, setCustomConnectors] = useState([]);
  // The connection whose settings Connect Apps and Data opens next; cleared once it has.
  const [connectionToOpen, setConnectionToOpen] = useState(null);
  const composerConnectors = useMemo(
    () => composerConnectorList(connectors, datasourceConnectors, customConnectors),
    [connectors, datasourceConnectors, customConnectors],
  );
  const refreshDatasourceConnectors = useCallback(() => {
    if (!orgMode) return Promise.resolve();
    // The caller's own databases and those shared with them, offered side by
    // side in the composer and the task dialog. The shared read never throws.
    return Promise.all([
      listDatasourceConnections().then(toDatasourceRows).catch(() => []),
      listSharedDatasourceConnections(),
    ]).then(([own, { sharedWithYou, sharing }]) => {
      setDatasourceConnectors([...own, ...toSharedDatasourceRows(sharedWithYou)]);
      setDatasourceSharingOn(sharing != null);
    });
  }, [orgMode]);
  const refreshCustomConnectors = useCallback(() => {
    if (!orgMode) return Promise.resolve();
    return listCustomConnections()
      .then((rows) => setCustomConnectors(toCustomConnectionRows(rows)))
      .catch(() => setCustomConnectors([]));
  }, [orgMode]);
  const refreshConnectors = useCallback(() => fetchDatasources()
    .then((data) => { setConnectors(Array.isArray(data?.connections) ? data.connections : []); setConnectorsLoaded(true); })
    .catch(() => {}), []);
  // Connecting or removing a database happens in two other places — the
  // connect form's panel and the connections page — and both already announce
  // it with this event, which is also what the project Context card listens
  // to. Without this the composer's toggles would keep the boot-time list for
  // the rest of the session: a connection made now would never appear, and a
  // removed one would never leave. A custom MCP server that a sign-in saved
  // after its form stopped waiting is announced the same way, and lives in
  // the connections list.
  useEffect(() => {
    const onChanged = () => { refreshConnectors(); refreshDatasourceConnectors(); refreshCustomConnectors(); };
    window.addEventListener('anton:connections-changed', onChanged);
    return () => window.removeEventListener('anton:connections-changed', onChanged);
  }, [refreshConnectors, refreshDatasourceConnectors, refreshCustomConnectors]);
  // That one refresh lands while a fresh connection can still be pending, and
  // the composer offers verified connections only, so without this a database
  // that passes its check a moment later stays absent until a reload.
  usePendingDatasourceRefresh(datasourceConnectors, refreshDatasourceConnectors, orgMode);

  // The live route, read via a ref so callbacks bound once (deletion
  // settlement below) see it without rebinding on every navigation.
  const routeRef = useRef('home');
  const coworkRouteRef = useRef('home');
  // Cmd+B opens the drawer in the narrow band, where the docked sidebar's
  // collapsed state has no visible effect; a ref for the mount-once listener.
  // Cmd+B's handler is registered once; it toggles through this.
  const toggleSidebarRef = useRef(() => {});
  const sidebarPopoutRef = useRef(sidebarPopout);
  sidebarPopoutRef.current = sidebarPopout;
  useTerminalKeys();
  // Global keyboard shortcuts. Cmd/Ctrl+B toggles the sidebar; Cmd/Ctrl+K
  // opens search; Cmd/Ctrl+N starts a new task. In a terminal off a Mac they
  // take Shift, since plain Ctrl belongs to the process.
  useEffect(() => {
    const onKey = (e) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod || e.altKey || e.shiftKey !== factoryTerminalTakesShift(e)) return;
      // A shortcut the focused control already took is not the app's: in a
      // doc, Cmd+B bolds and Cmd+K adds a link.
      if (e.defaultPrevented) return;
      const key = factoryChordKey(e);
      // The Factory panel owns B and N in capture. Its terminal and dialogs
      // may deliberately leave a chord to the focused control.
      if (routeRef.current === 'factory' && (key === 'b' || key === 'n'
        || factoryTerminalOwnsControl(e) || dialogOwnsFactoryKeys(e.target))) return;
      if (key === 'b') {
        // The sidebar collapses to its icon rail on every route (ENG-4923).
        e.preventDefault();
        if (sidebarPopoutRef.current) setNavPopoutOpen((open) => !open);
        else toggleSidebarRef.current();
      } else if (key === 'k') {
        e.preventDefault();
        setSearchOpen(true);
      } else if (key === 'n') {
        e.preventDefault();
        // Defined later in the function — access via closure (newTask).
        // Use a microtask to escape the read-before-define order issue.
        Promise.resolve().then(() => {
          if (typeof newTaskRef.current === 'function') newTaskRef.current();
        });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setNavPopoutOpen, setSidebarCollapsed]);

  // After a *mouse* click on a button, drop its keyboard focus so a later
  // stray Space/Enter doesn't re-trigger that button (e.g. clicking
  // "Projects" in the sidebar shouldn't leave Space wired to it).
  // Pure keyboard navigation (Tab → Enter/Space) is untouched because we
  // only run on mouse events; :focus-visible still draws the ring for
  // genuine keyboard focus.
  useEffect(() => {
    const onMouseUp = (e) => {
      const btn = e.target instanceof Element
        ? e.target.closest('button, [role="button"]')
        : null;
      // A button inside an element marked data-keeps-click-focus (KEEPS_CLICK_FOCUS in lib/clickFocus.ts) keeps focus.
      if (btn && !btn.matches('input, textarea, select, [contenteditable="true"]') && !btn.closest('[data-keeps-click-focus]')) {
        requestAnimationFrame(() => { try { btn.blur(); } catch {} });
      }
    };
    document.addEventListener('mouseup', onMouseUp, true);
    return () => document.removeEventListener('mouseup', onMouseUp, true);
  }, []);

  // Latest newTask handler kept in a ref so the keydown listener — bound
  // once on mount — always invokes the up-to-date function.
  const newTaskRef = useRef(null);

  // Sidebar title color — a synced Setting (like the greeting), independent
  // of the skin/CustomTheme system above, so it applies in every style.
  useEffect(() => {
    applyNavTitleColor(look.navTitleColor);
  }, [look.navTitleColor]);

  // The tab icon: the member's own, the org's, or the page's own (the
  // deployment brand's or stock), as resolved in `look`.
  const faviconHref = look.favicon?.href ?? null;
  const faviconFromOrg = look.favicon?.source === 'org';
  useEffect(() => {
    if (!host.isWeb) return;
    if (faviconFromOrg) applyOrgFavicon(faviconHref);
    else applyFavicon(faviconHref);
  }, [faviconHref, faviconFromOrg]);

  // Mirror the Dot grid setting to a body class so the gravity-field
  // canvas can be hidden via CSS. `display: none` also lets the
  // canvas's requestAnimationFrame loop idle when the user has
  // turned the pattern off — no draw cost while invisible.
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const visible = appearanceSettings.showDots === true;
    document.body.classList.toggle('gf-dots-off', !visible);
    window.gravityField?.setActive?.(visible);
  }, [appearanceSettings.showDots]);

  // The factory version route's answer is kept once known, so a later failed
  // read does not take Factory away.
  const { result: factoryVersion, refresh: refreshFactoryVersion } = useFactoryVersion();
  const factoryAvailable = factoryVersion?.kind === 'version';
  // Cowork, Code and Factory are peer workspaces, not routes within one another.
  // Keeping this separate from the Cowork route means each surface remains
  // mounted while another is visible: drafts, scroll position, selected
  // tasks, and live streams survive an instant workspace switch.
  const [workspaceMode, applyWorkspaceMode] = useState(() => (
    codeFixtureActive
      ? 'code'
      : 'cowork'
  ));
  const workspaceScope = useRef('signed-out');
  const resumedWorkspace = useRef(false);
  const [workspaceChoice, setWorkspaceChoice] = useState(null);
  const setWorkspaceMode = useCallback(mode => {
    setWorkspaceChoice({ scope: workspaceScope.current, mode });
    applyWorkspaceMode(mode);
  }, []);
  // Rendering and keyboard routing use the effective mode, so turning the
  // preference off cannot leave a single-frame Code remnant while React runs
  // the transition effect below.
  const { enabled: factoryModeEnabled, mounted: factoryMounted, mount: mountFactory } =
    useFactoryWorkspace({ codeModeEnabled, factoryAvailable, setWorkspaceMode: applyWorkspaceMode });
  const effectiveWorkspaceMode = codeModeEnabled && workspaceMode === 'code'
    ? 'code'
    : factoryModeEnabled && workspaceMode === 'factory'
      ? 'factory'
      : 'cowork';
  // Keyed on the effective mode so every entry point reports the switch, and a
  // Code preference that is off never records a visit. The tracker keeps only
  // the first per launch.
  useEffect(() => {
    if (effectiveWorkspaceMode === 'code') trackCodeViewOpened();
  }, [effectiveWorkspaceMode]);
  // Mirror the active workspace onto <html data-workspace> for workspace-scoped styles.
  useWorkspaceAttribute(effectiveWorkspaceMode);
  // Do not boot the coding workspace, its data requests, and its hidden
  // composer during an ordinary Cowork session. Mount it on first use, then
  // keep it alive so later Cowork/Code switches preserve in-progress state.
  const [codeWorkspaceMounted, setCodeWorkspaceMounted] = useState(() => codeFixtureActive);
  const changeWorkspace = useCallback((next) => {
    if (next !== 'cowork' && next !== 'code' && next !== 'factory') return;
    if (next === 'code' && !codeModeEnabled) return;
    if (next === 'factory' && !factoryModeEnabled) return;
    if (sidebarPopout) setNavPopoutOpen(false);
    if (next === 'code') setCodeWorkspaceMounted(true);
    if (next === 'factory') mountFactory();
    // The words typed so far cross the switch (lib/modeSwitchDraft): into
    // Code's box, or back into New task's when it holds none of its own.
    // Coming from Factory carries nothing, so Code's own draft stays.
    if (next === 'code' && workspaceMode === 'cowork') carryToCode(getDraft('new'));
    if (next === 'cowork' && workspaceMode === 'code') {
      const carried = codeDraftText();
      if (carried.trim() && !getDraft('new').trim()) setDraft('new', carried);
    }
    setWorkspaceMode(next);
  }, [codeModeEnabled, factoryModeEnabled, mountFactory, sidebarPopout, setNavPopoutOpen, setWorkspaceMode, workspaceMode]);
  // The workspace the user was in before Factory, so Factory's Library opens
  // on the project of the task they came from.
  // Kept as state, so the Terminal can read Factory's source project while
  // the window draws.
  const [leftForFactory, setLeftForFactory] = useState('cowork');
  if (effectiveWorkspaceMode !== 'factory' && leftForFactory !== effectiveWorkspaceMode) setLeftForFactory(effectiveWorkspaceMode);
  const openCode = useCallback(() => changeWorkspace('code'), [changeWorkspace]);
  // Code owns a separate task history, but its route-specific navigation is
  // rendered by the canonical Cowork sidebar instead of a second nested rail.
  const {
    sessions: codingSessions,
    selectedId: activeCodingSessionId,
    newTask: codeNewTask,
    projectsOpen: codeProjectsOpen,
    tasksOpen: codeTasksOpen,
    tasksProjectId: codeTasksProjectId,
    managementRoute: codeManagementRoute,
    connectorsOpen: codeConnectorsOpen,
    skillsOpen: codeSkillsOpen,
    setSessions: setCodingSessions,
    openNewTask: openNewCodingTask,
    openProjects: openCodingProjects,
    openTasks: openCodingTasks,
    openConnectors: openCodingConnectors,
    openSkills: openCodingSkills,
    selectSession: selectCodingSession,
    changeSelection: changeCodingSelection,
    setSessionPinned: setCodingSessionPinned,
    renameSession: renameCodingSession,
    setSessionArchived: setCodingSessionArchived,
    deleteSession: deleteCodingSession,
  } = useCodeWorkspace(openCode);
  const codeTaskActions = useMemo(() => ({
    onSetPinned: setCodingSessionPinned,
    onRename: renameCodingSession,
    onSetArchived: setCodingSessionArchived,
    onDelete: deleteCodingSession,
  }), [setCodingSessionPinned, renameCodingSession, setCodingSessionArchived, deleteCodingSession]);
  const disableCodeWorkspace = useCallback(() => {
    applyWorkspaceMode('cowork');
    setCodeWorkspaceMounted(false);
  }, []);
  const reportCodeStopIssue = useCallback(({ discoveryFailed, cancelFailures }) => {
    const title = discoveryFailed
      ? tApp('codeMode.stopUnchecked')
      : tApp('codeMode.stopFailed', { count: cancelFailures });
    toastManagerRef.current?.add({
      type: 'warning',
      title,
    });
  }, []);
  useCodeModeLifecycle({
    enabled: codeModeEnabled,
    fixtureActive: codeFixtureActive,
    sessions: codingSessions,
    onDisable: disableCodeWorkspace,
    onSessionsChange: setCodingSessions,
    onStopIssue: reportCodeStopIssue,
  });
  // Seed nav state from the address bar so a web deep-link / refresh paints the
  // right view instead of flashing Home. Electron's memory router starts at `/`.
  const initialNav = useRef(initialNavState()).current;
  // The router is created once (memory router on Electron, browser router on
  // web). It's stateless w.r.t. AppCore — nav state flows through context.
  const routerRef = useRef(null);
  if (!routerRef.current) routerRef.current = createCoworkRouter();
  // Mobile app (ENG-4023): a tapped push notification opens its route here,
  // including one tapped before the router existed (cold start). No-op elsewhere.
  useEffect(() => setMobilePushNavigator((path) => {
    // Only the push controller delivers a pending tap. An address-bar fragment
    // must never instruct the app to open an external destination.
    if (path.startsWith('/artifacts#shared=')) {
      const params = new URLSearchParams(path.split('#')[1]);
      const ref = params.get('ref');
      const [project_id, artifact_id] = ref?.split('/') ?? [];
      const sharedArtifact = ref ? { project_id, artifact_id } : {};
      routerRef.current.navigate('/artifacts', { state: { sharedArtifact } });
    } else {
      routerRef.current.navigate(path);
    }
  }), []);
  const [route, setRoute] = useState(initialNav.route); // home | task | projects | scheduled | schedule-detail | artifacts | channels | customize
  // Projects, Scheduled and Artifacts, from any entry point; the tracker keeps
  // the first of each per launch and ignores other routes.
  useEffect(() => {
    trackViewOpened(route);
  }, [route]);
  // Keep a ref of the live route so the keydown listener (bound
  // once on mount) can read it without a re-bind on every nav.
  routeRef.current = effectiveWorkspaceMode === 'cowork' ? route : effectiveWorkspaceMode;
  // Cowork's own route, also while Factory or Code is on screen.
  coworkRouteRef.current = route;
  // The Use Case Gallery column beside Home.
  // The mode switch's own state (ENG-4923): Compare reached from it is New
  // task with two models (ENG-5106); Code chosen from it on the web offers
  // the desktop app.
  const [homeCompare, setHomeCompare] = useState(false);
  // A comparison New task just started, for the Compare page to open (and
  // send its first message) once; it says when it took it.
  const [compareOpen, setCompareOpen] = useState(null);
  const [codeOfferOpen, setCodeOfferOpen] = useState(false);
  // A website link opens the gallery on its use case once Home has taken it;
  // until then the gallery doesn't open by itself.
  const [linkWaitingAtLoad] = useState(() => siteLinkWaiting());
  const gallery = useHomeGallery({
    ...homeGalleryInputs({ route, workspaceMode: effectiveWorkspaceMode, isMobile }),
    // Not at phone width, in the browser as in the mobile app (ENG-4923):
    // the gallery is a desktop-sized way in, and a phone's Home has no room.
    offered: galleryOffered({ isWeb: host.isWeb, platformUi: PLATFORM_UI, isMobileShell: host.isMobileShell || isMobile }),
    tasks,
    tasksStatus,
    firstRun,
    holdForLink: linkWaitingAtLoad,
  });
  // Route-aware gravity-field intensity: dense work surfaces quiet the
  // light-mode field (gf-quiet + gravity-field.css) so it never competes
  // with content; the home stage keeps the full ambient motion.
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const denseWorkspace = effectiveWorkspaceMode !== 'cowork' || route !== 'home';
    document.body.classList.toggle('gf-quiet', denseWorkspace);
    // The field is decorative, so dense work surfaces update it at a much
    // lower frequency. Its slow drift remains visible without competing with
    // typing, streaming output, or approval interactions on busy machines.
    window.gravityField?.setFrameRate?.(denseWorkspace ? 1 : 4);
    return () => document.body.classList.remove('gf-quiet');
  }, [effectiveWorkspaceMode, route]);
  // The docked sidebar collapses to its icon rail on every route, in Cowork
  // and Code alike (ENG-4923). Narrow/tablet layouts keep the overlay drawer.
  const sidebarCanCollapse = !sidebarPopout;
  // The desktop sidebar steps down to its rail, leaving the saved choice
  // alone, in a narrow window, and in a wider one while a docked right-hand
  // panel leaves the page too little room. Expanding it then keeps it open
  // until the reason changes.
  const dockedPanels = useDockedPanels();
  const panelCrowds = !host.isWeb && !isMobile && panelCrowdsSidebar(windowWidth, dockedPanels.widest);
  const crowdedBy = panelCrowds ? 'panel' : (!host.isWeb && isNarrow && !isMobile ? 'window' : null);
  const [openThoughCrowdedBy, setOpenThoughCrowdedBy] = useState(null);
  if (openThoughCrowdedBy && openThoughCrowdedBy !== crowdedBy) setOpenThoughCrowdedBy(null);
  const sidebarCollapsedEffective = sidebarCanCollapse && (sidebarCollapsed || (crowdedBy && !openThoughCrowdedBy));
  const toggleSidebarCollapsed = () => {
    if (crowdedBy) {
      setOpenThoughCrowdedBy(sidebarCollapsedEffective ? crowdedBy : null);
      if (sidebarCollapsedEffective) setSidebarCollapsed(false);
      return;
    }
    setSidebarCollapsed((c) => !c);
  };
  toggleSidebarRef.current = toggleSidebarCollapsed;
  const [activeTaskId, setActiveTaskId] = useState(initialNav.activeTaskId);
  // Long-running destructive requests must reconcile against wherever the
  // user navigated while they were in flight, not the render that launched
  // them. Keep the active task alongside routeRef for that success boundary.
  const activeTaskIdRef = useRef(activeTaskId);
  activeTaskIdRef.current = activeTaskId;
  // Set when the `/c/:id` loader hit an operational failure (not a 404): the
  // view offers a retry instead of losing the URL.
  const [conversationError, setConversationError] = useState(null);
  // Seed from a `/scheduled/:id` deep-link so refresh restores the detail view.
  // (selectedProject is resolved from its id by the project route, so null here.)
  const [selectedScheduleId, setSelectedScheduleId] = useState(initialNav.selectedScheduleId ?? null);
  const [selectedProject, setSelectedProject] = useState(null);
  const runnableSelectedProject = canRunProject(selectedProject) ? selectedProject : null;
  // The project-detail id currently being resolved from the fetched list, or
  // null once settled. Distinct from `selectedProject` (which the whole app
  // reads and the URL bridge mirrors): while this differs from the selection we
  // render the grid, not a stale project, under `/projects/:id`. Seeded so a
  // refresh on a detail URL shows the loading grid, not a flash of the list.
  const [projectDetailPending, setProjectDetailPending] = useState(
    initialNav.route === 'projects' ? (initialNav.selectedProjectId ?? null) : null
  );
  // Monotonic request token so a slow `/projects/:A` response can't overwrite a
  // later `/projects/:B` resolution, nor re-select A after the user leaves detail
  // (Back to the grid / Home / any route). See makeProjectDetailToken.
  const projectDetailTokenRef = useRef(null);
  if (projectDetailTokenRef.current === null) projectDetailTokenRef.current = makeProjectDetailToken();
  // Defaults to "Model Router" — defer to whatever this account's Settings
  // has configured — until a composer picks a concrete model for a task.
  // Never re-synced from settings after that: its whole point is that it
  // always tracks Settings live, server-side, without the renderer needing
  // to know the current planning/coding/router model.
  const [pickedModel, setSelectedModel] = useState(MODEL_ROUTER);
  // A pick ZDR now blocks shows and sends as Model Router, as a task's does; the pick comes back if ZDR goes off.
  const selectedModel = shownModelPick(pickedModel, settings, MODEL_ROUTER);
  // Reasoning-effort pick for the home/new-task composer (ENG-1940) —
  // sibling state to selectedModel. '' means "no explicit pick, use the
  // model's (or account's) default effort" — never re-synced from
  // settings, same rationale as selectedModel just above.
  const [selectedEffort, setSelectedEffort] = useState('');
  // Local cowork-server lifecycle — online/busy state, start & stop, main's
  // pushed state and the first-paint seed-and-poll — lives in useServerControl.
  // It re-fetches through refreshDataRef after a manual start (refreshData
  // writes serverOnline via setServerOnline where main pushes no state, so
  // it's wired in by ref just below).
  const refreshDataRef = useRef(null);
  const {
    serverOnline, serverStatusKnown, setServerOnline,
    serverBusy,
    serverBusyKind,
    serverRestarting,
    handleServerStart, handleServerStop,
  } = useServerControl({ refreshDataRef });

  // `config_ready` deliberately omitted from the initial state — the
  // boot-time settings redirect at line ~798 keys off `=== false` so
  // that "not yet fetched" (undefined) and "server confirmed
  // unconfigured" (false) are distinguishable. Seeding it as `false`
  // here causes a spurious redirect to Settings on first paint when
  // serverOnline starts true (the web shell), before fetchHealth has
  // even returned.
  const [health, setHealth] = useState({ status: 'offline', anton_available: false });

  // Desktop "app installed" — fire once per install, after the backend is up
  // (health 'ok'). Captured under the anonymous device id if the user hasn't
  // signed in yet, and merged into the account on first login (ENG-537).
  // trackAppInstalled self-guards with a localStorage marker, so re-running is safe.
  useEffect(() => {
    if (host.isElectron && health.status === 'ok') trackAppInstalled();
  }, [health.status]);

  const toastManager = useToastManager();
  const desktopProjects = host.isElectron && !orgMode && (health.status === 'ok' || codeFixtureActive);
  const unifiedProjects = useUnifiedProjectsAvailable(desktopProjects);
  useEffect(() => {
    if (!unifiedProjects) return;
    void codingApi.consumeProjectImportNotice().then(({ count }) => {
      if (count > 0) toastManagerRef.current?.add({
        title: i18n.t('projectMerge.notice', { ns: 'code', count }),
        type: 'success',
        timeout: 0,
      });
    }).catch(() => { /* The one-time notice may already have been consumed. */ });
  }, [unifiedProjects]);
  useEffect(() => { toastManagerRef.current = toastManager; }, [toastManager]);
  const {
    updateState,
    updateBanner,
    handleUpdateAction,
    dismissShellUpdate,
  } = useAppUpdates();
  const updateCurtainUp = updateState?.applying === 'downloading' || updateState?.applying === 'reloading';

  // Close Settings once a restart is underway. Its "Restart now" buttons wait
  // on requests that resolve only as the window reloads or the app quits, so
  // without this the modal stays up over the update overlay.
  const restartInProgress = restartUnderway(updateState);
  useEffect(() => {
    if (restartInProgress) setSettingsOpen(false);
  }, [restartInProgress]);

  // Merges a warmed transcript in without disturbing a live conversation:
  // anything mid-stream, or already filled, keeps what it has.
  // Shared by the startup warm-up and Home's finished tasks (ENG-5106).
  const warmTranscript = useCallback((id, msgs, page) => setTasks((prev) => prev.map((t) => {
    if (t.id !== id) return t;
    const local = Array.isArray(t.messages) ? t.messages : [];
    if (local.length > 0) return t;   // covers _streaming too: the placeholder is an element
    // The warm-up fetches a page, not the whole history, so the boundary has
    // to come from what it actually loaded. Hardcoding "nothing more to
    // load" here is what hid "load earlier" on every recently-opened task.
    return {
      ...t,
      messages: msgs,
      messagesStatus: 'loaded',
      hasMoreMessages: page?.hasMoreMessages ?? false,
      messagesCursor: page?.messagesCursor ?? null,
    };
  })), []);

  // null until the first known status: a first status that is already
  // online (web, or a desktop sidecar that was up) is not the server coming
  // online, and the initial load is already in flight. The effect below keeps
  // it in step afterwards.
  const wasOnlineRef = useRef(null);

  // Load data from server on mount
  const refreshData = useCallback(() => {
    const recordAntonRoute = beginAntonRead();
    const healthRead = fetchHealth();
    healthRead.then((h) => {
      setHealth(h);
      logServerVersions(h);
      const online = h.status === 'ok';
      // This refresh already sent every other read: don't let the flip it
      // causes send them all again.
      if (online) wasOnlineRef.current = true;
      // Where main pushes the sidecar's state, that state alone says whether
      // the backend runs: /health answers offline on any timeout, and a slow
      // answer from a live backend must not read as a dead one.
      if (!host.pushesServerState) setServerOnline(online);
    });
    // A retry after a failure must look like it did something; without this
    // the error copy sits there until the request resolves.
    setTasksStatus((prev) => (prev === 'failed' ? 'loading' : prev));
    // Claimed synchronously, not on resolve: refreshData can re-enter before
    // the list returns (the server coming online, a manual start), and a
    // claim taken in the .then() below would let that second entry fire the
    // fan-out again, the exact 100 requests this gate exists to prevent.
    const warming = !warmedRef.current;
    if (warming) warmedRef.current = true;
    fetchSessions(warming ? { onItems: warmTranscript } : {}).then((data) => {
      // Released again whenever nothing was actually warmed: fetchSessions
      // returns before firing a single /items both on an empty account and on
      // a failed list. Holding the claim through a failure would mean the
      // Retry that fixes it never warms anything for the rest of the session.
      if (warming && !(Array.isArray(data) && data.length > 0)) warmedRef.current = false;
      if (!Array.isArray(data)) {
        // A failed list request must not read as "no tasks". Keyed on having rows
        // on screen, not on having succeeded once: an empty
        // account's first fetch succeeds with [] -> 'ready', and every later
        // failure would then be swallowed, leaving "No tasks yet" and no Retry
        // while the server is unreachable — the exact confusion this PR fixes.
        setTasksStatus(tasksRef.current.length > 0 ? 'ready' : 'failed');
        return;
      }
      setTasksStatus('ready');
      // One-time freshness decision for the onboarding checklist, taken on the
      // session's first successful fetch: an account that already has tasks is
      // not a first run, and would otherwise sit on a permanent, undismissable
      // 0/4 card. Hence the ref guard — refreshData re-fires on the
      // serverOnline flip, Retry, SSO, manual start and run-schedule-now.
      // No timer drives it; the only setInterval here is refreshInFlightSet.
      if (!onboardingFreshnessResolvedRef.current) {
        onboardingFreshnessResolvedRef.current = true;
        if (data.length > 0) dismissIfUntouched();
      }
      if (warming) warmingIdsRef.current = new Set(data.slice(0, WARMED_CONVERSATIONS).map((t) => t.id));
      setTasks((prev) => mergeTasksFromServer(data, prev).filter((t) => !deletedTaskIdsRef.current.has(t.id)));
    });
    fetchProjects().then((data) => { if (Array.isArray(data)) setProjects(data); }).finally(() => setProjectsLoaded(true));
    reloadArtifacts();
    fetchPins().then((data) => setPins(data.pins || []));
    refreshSchedules().catch(() => {});
    fetchDatasources()
      .then((data) => { setConnectors(Array.isArray(data?.connections) ? data.connections : []); setConnectorsLoaded(true); })
      .catch(() => setConnectors([]));
    refreshDatasourceConnectors();
    refreshCustomConnectors();
    const settingsAskedAt = Date.now();
    const settingsScope = zdrScopeRef.current;
    fetchSettings().then((data) => {
      if (data && typeof data === 'object') {
        noteZdrRead(data.routing, settingsAskedAt, settingsScope);
        setSettings((prev) => ({ ...prev, ...data }));
        setSettingsLoaded(true);
        void healthRead.then(h => recordAntonRoute(data, h));
      }
    });
    readVoiceStatus();
  }, [refreshSchedules, reloadArtifacts, readVoiceStatus, warmTranscript, noteZdrRead, beginAntonRead]);

  // A switch carried across its reload holds its cover until the sidebar has
  // the new organization's tasks and projects, so the app never shows empty.
  useEffect(() => {
    if (tasksStatus !== 'loading' && projectsLoaded) orgSwitchLanded();
  }, [tasksStatus, projectsLoaded]);

  useEffect(() => {
    refreshData();
  }, [refreshData]);

  // Expose the latest refreshData to useServerControl (it re-fetches after a
  // manual start) without a definition-order cycle — refreshData writes the
  // hook's serverOnline, so the hook can't take it as a direct argument.
  useEffect(() => { refreshDataRef.current = refreshData; }, [refreshData]);

  // Allow descendants (e.g. ProjectsView's rename / create flow) to
  // ask for a fresh projects list without prop-drilling a refetch
  // handler. Also refetch sessions: a rename rewrites every
  // conversation's _meta.json with the new project name, so the
  // in-memory task list (which carries projectName per task) needs
  // to re-read or else it keeps pointing at the old project.
  useEffect(() => {
    const handler = () => {
      reloadProjects().then((data) => {
        if (!data) return;
        // A rename leaves selectedProject holding the old name; re-anchor
        // it by id so in-project sends and the breadcrumb pick up the
        // current name instead of 404ing on the stale one (ENG-1028).
        setSelectedProject((prev) => (prev?.id && data.find((p) => p.id === prev.id)) || prev);
      });
      fetchSessions().then((data) => {
      if (Array.isArray(data)) setTasks((prev) => mergeTasksFromServer(data, prev).filter((t) => !deletedTaskIdsRef.current.has(t.id)));
    });
    };
    window.addEventListener('anton:projects-changed', handler);
    return () => window.removeEventListener('anton:projects-changed', handler);
  }, [reloadProjects]);

  // Connect Apps and Data (customize) updates its own listing after
  // disconnect, but App-level `connectors` feeds the chat composer (+ →
  // Connectors). Refresh when leaving this route so the menu matches the vault.
  useEffect(() => {
    if (route !== 'customize') return undefined;
    return () => {
      fetchDatasources()
        .then((data) => setConnectors(Array.isArray(data?.connections) ? data.connections : []))
        .catch(() => {});
    };
  }, [route]);

  // Whenever serverOnline flips from false → true (boot finishing,
  // user manually starting, etc.), re-fetch everything. Without this,
  // the initial refreshData() on a slow-cold-boot returns empties and
  // the UI is stuck showing "configure anton" until the user cycles
  // the toggle by hand. A flip refreshData's own health check caused is
  // not one of those: it already sent every read alongside that check.
  useEffect(() => {
    if (!serverStatusKnown) return;
    if (serverOnline && wasOnlineRef.current === false) refreshData();
    wasOnlineRef.current = serverOnline;
  }, [serverStatusKnown, serverOnline, refreshData]);

  // Session-scoped boot decisions (skip-intro flag, offline watchdog,
  // config-redirect, default-project bootstrap) live in useBootDecisions.
  const bootIntroDone = useBootDecisions({
    serverOnline,
    serverBusy,
    health,
    route,
    projects,
    selectedProject,
    setServerHelpOpen,
    setSettingsSection,
    setSettingsOpen,
    setSelectedProject,
    setProjects,
  });

  // Listen for background OAuth refresh failures pushed from main process.
  // timeout: 0 — persists until the user manually dismisses it, same as
  // the previous hand-rolled banner (these need action, not a fade-out).
  useEffect(() => {
    return host.onOAuthRefreshError((payload) => {
      toastManagerRef.current?.add({
        type: payload.permanent ? 'danger' : 'warning',
        timeout: 0,
        title: withBold(
          payload.permanent ? 'oauth.reconnectNeeded' : 'oauth.refreshRetrying',
          'engine',
          payload.engine,
        ),
      });
    });
  }, []);

  const saveSettings = useCallback(async (patch) => {
    const savedAt = Date.now();
    const savedScope = zdrScopeRef.current;
    const recordAntonRoute = beginAntonRead();
    const result = await updateSettings(patch);
    // Only acknowledged writes or a successful canonical read enter App state.
    // Drafts and failed-read fallback values never become committed settings.
    noteZdrRead(result.settings?.routing, savedAt, savedScope);
    setSettings((prev) => ({ ...prev, ...(result.settings || result.committedPatch) }));
    fetchHealth().then((h) => {
      setHealth(h);
      recordAntonRoute(result.settings, h);
      // Main's pushed state, where there is one, says whether the backend runs.
      if (!host.pushesServerState) setServerOnline(h.status === 'ok');
    });
    return result;
  }, [noteZdrRead, setServerOnline, beginAntonRead]);
  // A held step's card can turn Approve browser steps off (its Skip approvals).
  useEffect(() => setBrowserSettingSaver(saveSettings), [saveSettings]);
  // A voice card or the voice library saves the default voice-over voice (ENG-6108).
  useEffect(() => setVoiceoverSaver(saveSettings), [saveSettings]);

  const activeTasks = tasks.filter((t) => t.status === 'active');
  const resolvedTask = tasks.find((t) => t.id === activeTaskId) || null;
  // Only fall back to a default task when no id is requested. A requested id
  // that isn't local yet (deep link / scheduled-run open) is still loading —
  // falling back to tasks[0] would flash an unrelated recent conversation.
  const currentTask = resolvedTask || (route === 'task' && !activeTaskId ? tasks[0] : null);
  // Loader hit a transient failure and there's nothing local — show the retry
  // rather than an empty (or, via the old `tasks[0]` fallback, wrong) ChatView.
  // A locally-available conversation keeps rendering during a blip.
  //
  // Requested id not resolved, or resolved but its messages haven't loaded
  // yet (every sidebar-listed task is already in `tasks` before
  // its messages fetch even starts) — show a loading state, not the wrong
  // conversation, until messagesStatus settles.
  const conversationLoadState = route === 'task' && activeTaskId != null
    ? resolveConversationLoadState({
      resolvedTask,
      conversationErrorMatches: conversationError != null && conversationError === activeTaskId,
    })
    : 'ready';
  const showConversationError = conversationLoadState === 'error';
  const showConversationLoading = conversationLoadState === 'loading';
  // A detail URL whose id isn't yet the selected project (resolving, or cold
  // deep link): show the grid, never a stale project, under `/projects/:id`.
  const projectDetailResolving =
    projectDetailPending != null &&
    !(selectedProject && (selectedProject.id === projectDetailPending || selectedProject.name === projectDetailPending));
  const selectedProjectForView = projectDetailResolving ? null : selectedProject;
  // Attachments are drafted per composer, under the same key as its text
  // (see Composer's useDraft), so they survive switching threads.
  const composerDraftKey = route === 'task'
    ? (currentTask?.id ?? activeTaskId ?? null)
    : route === 'projects' && selectedProjectForView
      ? `project:${selectedProjectForView.id || selectedProjectForView.name}`
      : 'new';
  const [composerAttachments, setComposerAttachments] = useDraftAttachments(composerDraftKey);
  // Clears only what was sent, so a file added while the send ran stays drafted.
  const clearSentComposerAttachments = (sent) => {
    const ids = new Set(sent.map((a) => a?.id));
    setComposerAttachments((prev) => prev.filter((a) => !ids.has(a.id)));
  };
  const currentTaskProject = resolveTaskProject(currentTask, runnableProjects) || runnableSelectedProject;
  const currentTaskModel = currentTask?.model
    ? (sendableModelId(currentTask.model) === MODEL_ROUTER_ID
        ? MODEL_ROUTER
        : (models.find((m) => m.id === currentTask.model) || { id: currentTask.model, name: currentTask.model, desc: tApp('tasks.configuredPlanningModel') }))
    : (currentTask ? MODEL_ROUTER : selectedModel);
  /* A task with no saved pick is on the default: Model Router and the
     "Default" effort (''), which is what the server runs a turn that sends
     neither on. The home composer's picks seed a new task when it is created;
     an existing task never borrows them, since a send would then save them
     onto the conversation. */
  const currentTaskEffort = currentTask ? (currentTask.reasoningEffort ?? '') : selectedEffort;

  /* "Switch to MindsHub Air" escape hatch on the model-denial and drained-wallet
     cards (ENG-1304): offered only while Air itself is payable — the free
     allowance covers Air, so it's the one model an empty wallet can usually
     still run. `modelEnabled` is the same availability map the Settings
     picker tags rows with (absent id ⇒ available). Whether the allowance has
     room right now is ChatView's call (BalanceEmptyCard reads the hub usage);
     this gate only says Air is offered and not locked. */
  const airAvailableForSwitch =
    (settings.recommendedModels?.['minds-cloud'] || []).includes(MINDSHUB_AIR_MODEL_ID)
    && !isModelLocked(settings.modelEnabled, MINDSHUB_AIR_MODEL_ID);
  const handleSwitchToAirAndResend = (text, attachments = null, docContext = null) => {
    if (!currentTask || !text) return;
    // Persist the switch on the task so follow-up sends stay on Air, and
    // override the same send explicitly — the state write isn't visible to
    // handleSendInTask's closure within this tick.
    setTasks((prev) => prev.map((t) => (t.id === currentTask.id ? { ...t, model: MINDSHUB_AIR_MODEL_ID } : t)));
    /* `attachments` is the failed message's own list, so its files go with the
       resend and the composer's staged files stay put. */
    handleSendInTask(text, attachments, { modelOverride: MINDSHUB_AIR_MODEL_ID, docContext });
  };

  useEffect(() => {
    const prev = prevRouteForComposerMuteRef.current;
    prevRouteForComposerMuteRef.current = route;
    if (prev === 'task' && (route === 'home' || route === 'projects')) {
      setComposerDisabledConnections([]);
      setComposerBrowserOff(false);
    }
  }, [route]);

  // A run opened before it saved its prompt, such as one just started with
  // Run now, loads with no question; the stream names it but doesn't carry it.
  const loadTurnQuestion = useCallback(async (taskId, userMessageId) => {
    const task = tasksRef.current.find((t) => t.id === taskId);
    if (task?.messages?.some((m) => m?.id === userMessageId)) return true;
    const fresh = await fetchSession(taskId).catch(() => null);
    if (unmountedRef.current || !Array.isArray(fresh?.messages)) return false;
    const question = applySessionMessages(taskId, fresh.messages)
      .find((m) => m.role === 'user' && m.id === userMessageId);
    if (!question) return false;
    setTasks((prev) => prev.map((t) => {
      if (t.id !== taskId) return t;
      const messages = withTurnQuestion(t.messages, question);
      return messages === t.messages ? t : { ...t, messages };
    }));
    return true;
  }, []);

  // Phase 2 reconnect — when the user opens a conversation whose
  // turn is still running server-side (closed-tab-and-came-back, or
  // opened from another window), re-attach to the producer's buffer
  // and resume the live stream. Idempotent + cheap on the no-op
  // path: a single GET /responses/in-flight probe, then nothing if
  // there's no live producer.
  //
  // Mirrors handleSendInTask's stream handlers verbatim — duplication
  // tolerated to keep this surgery contained. (A shared
  // buildStreamHandlers() refactor is a fine follow-up once both
  // paths have stabilised.)
  const reconnectInFlight = useCallback(async (taskId) => {
    if (!taskId || unmountedRef.current) return false;
    // A tail or send registered here, or a send holding the slot while it
    // uploads. A second stream would abort it, whoever holds the shared slot.
    const alreadyStreamingHere = () => (
      liveStreamsRef.current.has(taskId) || settingUpHere(taskId)
    );
    if (alreadyStreamingHere()) return true;
    let status;
    try {
      status = await fetchInFlightStatus(taskId);
    } catch {
      return false;
    }
    // Unmount may happen while the probe is pending. Do not open a stream
    // for an App that is gone, even when the server still has a live turn.
    if (unmountedRef.current || !status || !status.in_flight) return false;
    // A send or queued drain may have started here while the probe was out.
    if (alreadyStreamingHere()) return true;

    // Cache sync: the probe just confirmed the producer is alive.
    // Mark it now so any concurrent reconcile (e.g. switching to a
    // sibling tab) sees the right state without needing its own probe.
    markInFlight(taskId);

    let streamState = initialStreamState();
    let questionLoad;

    const flushStreaming = () => {
      if (!isCurrentStream(taskId, ctrl)) return;
      setTasks((prev) => prev.map((t) => {
        if (t.id !== taskId) return t;
        const msgs = removeThinkingPlaceholder(stripStreaming(t.messages));
        return { ...t, status: 'active', messages: [...msgs, {
          role: '_streaming',
          content: answerBody(streamState),
          _roundText: roundText(streamState),
          steps: streamState.steps,
          currentThought: streamState.currentThought,
          firstTake: visibleFirstTake(streamState.firstTake),
          webSources: streamState.webSources,
          webSearching: streamState.webSearching,
          stepSources: streamState.stepSources,
          startedAt: streamState.startedAt,
          streamStatus: streamState.status,
          harness: streamState.harness,
        }] };
      }));
    };

    const streamFlush = frameScheduler(() => flushSync(flushStreaming));

    reserveStreamSlot(taskId);
    const ctrl = tailInFlight(taskId, {
      fromSeq: 0, // Replay from the start — the reducer is idempotent
                  // over text deltas, and from_seq=0 keeps the rebuild
                  // simple. A per-task last-seen-seq optimisation is
                  // possible later if we see network overhead.
      onEvent(ev) {
        if (!isCurrentStream(taskId, ctrl)) return;
        // A preview check is answered here and left out of the steps.
        handleArtifactCheckEvent(ev);
        streamState = reduceStream(streamState, ev);
        stampUserMessageIdOnTasks([taskId], streamState.userMessageId);
        if (streamState.userMessageId && !questionLoad) {
          questionLoad = loadTurnQuestion(taskId, streamState.userMessageId);
        }
        updateLiveStepsAndDrainQueue([taskId], streamState.steps);
        const open = streamState.steps.find((s) => s.status === 'in_progress' && s._isScratchpad);
        if (open?._scratchpadTabId) {
          setStreamPad(taskId, open._scratchpadTabId);
        }
        streamFlush.request();
      },
      onDone() {
        streamFlush.flushPending();
        const superseded = !isCurrentStream(taskId, ctrl);
        releaseStream(taskId, ctrl);
        if (superseded) return;
        // The first read can still be pending when a short run finishes.
        // Retry once if it missed the prompt, without delaying the answer.
        const questionId = streamState.userMessageId;
        questionLoad?.then((loaded) => {
          if (!loaded && !unmountedRef.current) return loadTurnQuestion(taskId, questionId);
        });
        if (activeStreamCtrlRef.current === ctrl) activeStreamCtrlRef.current = null;
        releaseSlotClaim(taskId);
        markTurnEnded(taskId);
        releaseLiveSteps([taskId]);
        // Text still being written when the stream ended is the answer.
        streamState = settleRound(streamState);
        const finalContent = answerBody(streamState);
        const finalSteps = streamState.steps;
        const finalStartedAt = streamState.startedAt;
        const finalEndedAt = liveTurnEndedAt(streamState.endedAt);
        const finalHarness = streamState.harness;
        /* The figures' offsets index the answer the server saved, which keeps
           narration this message dropped before a tool call. */
        const finalFigureSources = rebaseFigureSources(streamState.figureSources, streamState.answerText, finalContent, streamState.bodyTextMap);
        // The persisted row's real id, off response.completed/
        // failed — absent for an empty turn (nothing persisted).
        const finalAssistantMessageId = streamState.assistantMessageId;
        const finalIncompleteReason = streamState.incompleteReason;
        // A completed turn (status 'done') is a real answer. Its text is never
        // read as a provider error: answers can quote those strings, and real
        // provider failures arrive as response.failed. A reconnect that saw no
        // completion records nothing.
        fireFirstResponse(classifyFirstResponse({
          completed: streamState.status === 'done' && finalIncompleteReason !== 'user_stopped',
        }));
        setTasks((prev) => prev.map((t) => {
          if (t.id !== taskId) return t;
          // A first take still on screen as the turn ends folds away on the
          // finished message instead of vanishing with the live row (ENG-3554).
          const leavingTake = t.messages.find((m) => m.role === '_streaming')?.firstTake?.text || '';
          const msgs = markActivityDone(removeThinkingPlaceholder(stripStreaming(t.messages)));
          return finalContent || keepsTurnWithoutText(finalIncompleteReason, finalSteps)
            ? { ...t, status: 'idle', messages: [...msgs, {
                role: 'assistant',
                _replyToUserId: questionId,
                content: finalContent,
                // Client-only: lets its steps fold shut instead of vanishing
                // when the live turn is swapped for this message (ENG-3554).
                _justFinishedAt: Date.now(),
                ...(leavingTake ? { _leavingTake: leavingTake } : {}),
                steps: finalSteps,
                startedAt: finalStartedAt,
                endedAt: finalEndedAt,
                harness: finalHarness,
                ...(finalFigureSources ? { figureSources: finalFigureSources } : {}),
                ...(streamState.servedModels ? { servedModels: streamState.servedModels } : {}),
                ...(streamState.webSources ? { webSources: streamState.webSources } : {}),
                ...(streamState.stepSources ? { stepSources: streamState.stepSources } : {}),
                ...(finalAssistantMessageId ? { id: finalAssistantMessageId } : {}),
                ...(finalIncompleteReason ? { incompleteReason: finalIncompleteReason } : {}),
              }] }
            : { ...t, status: 'idle', messages: msgs };
        }));
        if (finalContent) {
          persistTurnState(taskId, finalAssistantMessageId, finalSteps, finalStartedAt);
          // Open the form modal if the agent streamed a connect form.
          openStreamedForm(taskId, finalContent);
        }
        reloadArtifactsAfterTurn();
        // A reconnect tail also holds the shared stream slot, so a message
        // queued against any task while it ran must be drained here too —
        // otherwise it strands at "N queued · waiting for Anton" (ENG-1378).
        // Via the ref because this closure is mount-frozen (see its decl).
        drainNextQueuedMessageRef.current?.(taskId);
      },
      onError(message, event) {
        streamFlush.flushPending();
        // Read first, drop second: the record is what answers "am I still the
        // live stream here", so releasing before reading would make every
        // terminal look superseded. Releasing is controller-guarded, so a
        // superseded stream still cannot evict its successor.
        const superseded = !isCurrentStream(taskId, ctrl);
        releaseStream(taskId, ctrl);
        // The superseded check comes first so a stream that lost its slot cannot
        // clear liveStepsRef for a NEWER run on the same conversation, and
        // releaseLiveSteps comes before the `cancelled` bail-out because an
        // aborted run's question is dead too and leaving it behind would hijack
        // the composer.
        if (superseded) return;
        releaseLiveSteps([taskId]);
        if (event?.code === 'cancelled') return;
        if (activeStreamCtrlRef.current === ctrl) activeStreamCtrlRef.current = null;
        void (async () => {
          await handleStreamError([taskId], taskId, message, event);
          // See onDone — the reconnect slot frees here, so drain too.
          drainNextQueuedMessageRef.current?.(taskId);
        })();
      },
    });
    activeStreamCtrlRef.current = ctrl;
    registerStream(taskId, ctrl);
    return true;
  }, [markInFlight, markTurnEnded, handleStreamError, registerStream, releaseStream, setStreamPad, releaseSlotClaim, settingUpHere, loadTurnQuestion, reloadArtifactsAfterTurn]);

  /*
   * A dropped connection, not a failed turn: keep trying to reach the turn
   * until it is back, then take the error away. A turn still running is
   * reattached (its stream replays from the start); one that finished
   * meanwhile has its answer, or its saved failure, loaded in place of the
   * error: what opening the app again would show. The first tries are quiet
   * (ENG-6107): the chat says it is getting the latest updates, and only once
   * QUIET_RECONNECT_TRIES have missed does the error show, counting down to
   * the next try. It keeps trying, a few seconds apart and then every half
   * minute, tries at once when the app comes back (a phone unlocked, the
   * window focused) and, for a page that came back to a dead connection
   * (`immediate`), right away. The error stays, without the countdown,
   * once the turn is gone without an ending or another turn takes over.
   */
  const recoverDroppedTurn = useCallback(async (cid, { immediate = false } = {}) => {
    if (!cid || droppedRecoveryRef.current.has(cid)) return;
    droppedRecoveryRef.current.add(cid);
    // Gone once the App unmounts, which ends the loop at its next check.
    const current = () => (unmountedRef.current ? undefined : tasksRef.current.find((t) => t.id === cid));
    const settle = (update) => setTasks((prev) => prev.map((t) => (
      t.id === cid && droppedError(t) ? update(t) : t
    )));
    // Another path reattached to the turn while this one waited (opening
    // the task, the in-flight poll): it is reached, so the drop's rows go,
    // unless a newer question took the conversation over.
    const reachedElsewhere = () => {
      if (!liveStreamsRef.current.has(cid)) return;
      settle((t) => (droppedTurnTakenOver(t.messages, droppedError(t))
        ? t
        : { ...t, messages: withoutDroppedRows(t.messages, droppedError(t)) }));
    };
    try {
      for (let attempt = 0; ; attempt += 1) {
        // A page that came back to a dead connection tries at once.
        const delay = immediate && attempt === 0 ? 0 : reconnectDelayMs(attempt);
        settle((t) => ({ ...t, messages: retryAt(t.messages, Date.now() + delay, attempt) }));
        await waitToRetry(delay);
        if (!droppedError(current()) || hasLiveTurnHere(cid)) return reachedElsewhere();
        settle((t) => ({ ...t, messages: retryAt(t.messages, null) }));
        let status;
        try {
          status = await fetchInFlightStatus(cid, { strict: true, timeoutMs: SHORT_REQUEST_TIMEOUT_MS });
        } catch { continue; } // Still offline.
        if (!droppedError(current()) || hasLiveTurnHere(cid)) return reachedElsewhere();
        if (status?.in_flight) {
          if (await reconnectInFlight(cid).catch(() => false)) {
            settle((t) => ({ ...t, messages: withoutDroppedRows(t.messages, droppedError(t)) }));
            return;
          }
          continue;
        }
        let loaded = null;
        try {
          loaded = await loadSessionMessagesWithRetry(cid, { timeoutMs: SHORT_REQUEST_TIMEOUT_MS, unmountedRef });
        } catch { continue; }
        if (!droppedError(current()) || hasLiveTurnHere(cid)) return reachedElsewhere();
        if (!loaded) continue;
        const knownIds = knownIdsOf(cid);
        settle((t) => {
          if (!historyEndsTurn(loaded.messages, droppedError(t)?._userMessageId)) return t;
          const hasError = loaded.messages.some((m) => m.role === 'error' || m.role === 'provider_required');
          // The person may have seen the error and left: the answer is new.
          return {
            ...touchedAtTurnEnd(t),
            status: hasError ? 'error' : 'idle',
            messages: mergeMessagePage(withoutDroppedRows(t.messages, droppedError(t)), loaded.messages, knownIds),
            ...reconcilePaginationState(t, loaded),
          };
        });
        // The turn finished while the connection was down: its artifacts too.
        reloadArtifactsAfterTurn();
        return;
      }
    } finally {
      droppedRecoveryRef.current.delete(cid);
      settle((t) => ({ ...t, messages: stopReconnecting(t.messages) }));
    }
  }, [hasLiveTurnHere, reconnectInFlight, reloadArtifactsAfterTurn]);
  recoverDroppedTurnRef.current = recoverDroppedTurn;

  // Navigation intent only: flipping route + activeTaskId drives the URL to
  // `/c/:id`, whose loader + openConversation() (below) do the hydration and
  // stream reattach — so sidebar click / deep link / refresh / Back all run one
  // path.
  // `from` is set only where the person picks an existing chat. The app's own
  // moves to a chat (a resumed send, a voice call's work) pass none.
  const selectTask = (id, from) => {
    if (from && id && !(route === 'task' && activeTaskId === id)) trackTaskOpened(from);
    if (sidebarPopout) setNavPopoutOpen(false);
    // A doc or an artifact waiting to dock beside another chat (one that never
    // showed) is not brought up later, when that chat is opened for something
    // else.
    setToDock((d) => (d && ![d.taskId, d.placeholderId].includes(id) ? null : d));
    setWorkspaceMode('cowork');
    setActiveTaskId(id);
    setRoute('task');
  };
  // Nor once the person leaves the chat page before that chat showed.
  const lastRoute = useRef(route);
  useEffect(() => {
    if (lastRoute.current === 'task' && route !== 'task') setToDock(null);
    lastRoute.current = route;
  }, [route]);
  const selectTaskRef = useRef(selectTask);
  selectTaskRef.current = selectTask;
  /* A floating widget's header (ENG-5836, the owner's feedback): "Open in Cowork" shows its task (main brought the
     window up); "Ask about this" goes to the call when one is up, with the widget as context, else into its task. */
  const widgetAskRef = useRef(null);
  widgetAskRef.current = ({ card, text = '', open = false, task: toTask = false } = {}) => {
    const taskId = card?.goal_id ? String(card.goal_id) : '';
    const task = taskId ? tasksRef.current.find((t) => t.id === taskId) : null;
    if (open) { if (task) selectTaskRef.current(task.id, 'widget'); return; }
    const words = String(text || '').trim();
    if (!words) return;
    // A change said by voice and typed into the widget's ask row (W3): its task makes it, never the call again.
    if (toTask) { if (task) { startWidgetUpdateRef.current(task.id, words); void handleSendInTask(words, null, { targetTask: task, origin: 'voice' }); } return; }
    const about = `About the widget "${String(card?.title || 'widget').slice(0, 120)}"${task ? ` (in the task "${task.title}")` : ''}: ${words}`;
    if (voiceCall.isOn()) {
      void Promise.resolve(operateFromCallRef.current?.(about)).then((answer) => {
        const said = typeof answer === 'string' ? answer : answer?.text;
        if (said && String(said).trim()) voiceCall.announce(String(said));
      }).catch(() => {});
      return;
    }
    if (task) { startWidgetUpdateRef.current(task.id, words); void handleSendInTask(words, null, { targetTask: task }); }
  };
  useEffect(() => host.onWidgetAsk?.((ask) => widgetAskRef.current?.(ask)) ?? undefined, []);
  // A floating widget follows its task: at each turn's end there, the task's latest widget version replaces it in place
  // (once per new version: floatWidget skips one already floated), and a change that brought none says so over the old.
  useEffect(() => onAnyTurnEnd((ids, { error }) => { void refreshFloatingWidgetsRef.current(ids, error); }), []);
  // A preview's Open chat (lib/originChat): shows a chat, the previewed doc or
  // artifact docked beside it, and says beforehand whether it can be opened.
  const originChat = useMemo(() => ({
    open: (id, { dock } = {}) => {
      if (dock) setToDock({ taskId: id, ...dock });
      selectTaskRef.current(id, 'artifact');
    },
    check: (id) => checkOriginChat(id, {
      tasks: tasksRef.current,
      deletedIds: deletedTaskIdsRef.current,
      fetchStatus: (chatId) => fetchConversationStatus(chatId, { timeoutMs: SHORT_REQUEST_TIMEOUT_MS }),
    }),
  }), []);

  // Hydrate + reattach a conversation. `loaded` is the `/c/:id` loader result:
  // `{ task }`, `{ optimistic: true }` (new-chat mid-send — messages live
  // locally, don't clobber), or `{ unavailable: true }` (transient failure).
  // openConversation (below) runs it for the chat it shows; it also loads a
  // chat a turn is sent into while another page stays on screen (the artifact
  // viewer's hand-off, ENG-4560). `visit: false` leaves recents ordering alone
  // then, since nobody opened the chat.
  const hydrateConversation = useCallback((id, loaded, { visit = true } = {}) => {
    // Composer is cleared by selectTask (sync), not here — see there. On a
    // loader failure flag it for a retry; any resolvable result clears a stale
    // error. The render only shows it when the conversation is absent locally,
    // so a sidebar click during a blip keeps rendering.
    if (loaded?.unavailable) {
      setConversationError(id);
      // Only a task already known locally (sidebar-listed) needs its status
      // flipped here — an unresolved cold deep-link has no task record yet,
      // and showConversationError's own gate already covers that case.
      setTasks((prev) => prev.map((t) => (t.id === id ? { ...t, messagesStatus: 'unavailable' } : t)));
    } else {
      setConversationError((cur) => (cur === id ? null : cur));
    }
    // Phase 2 reconnect — fire-and-forget. If a turn is still running
    // server-side for this conversation (closed-tab-came-back, or opened
    // from another tab/device), this re-attaches the live SSE stream and
    // replays from seq 0. Cheap no-op when the producer isn't running.
    reconnectInFlight(id).catch(() => { /* probe failures are silent */ });
    if (!loaded || loaded.optimistic || loaded.unavailable || !loaded.task) return;
    const fresh = loaded.task;
    // Is this conversation actually mid-stream right now? If yes, we LEAVE
    // running indicators alone. If no, reconcile strips zombie placeholders
    // and collapses stale step state.
    const isLive = settingUpHere(id);
    // Cross-client cache (Option B): when the server says this
    // conversation's producer is still running, skip the "things stopped"
    // continuation prompt — the reconnect above attaches to the live tail.
    const isServerInFlight = inFlightSetRef.current.has(id);

    // Record the visit for recents ordering (never auto-pin), then refresh
    // pins + the capped recents list. Runs before the empty-transcript return
    // below so every successful open updates recency — matching the prior
    // selectTask path, which recorded a visit regardless of message count.
    if (visit) {
      recordTaskVisit(fresh, false).then(() => {
        fetchPins().then((data) => setPins(data.pins || []));
        fetchSessions().then((data) => {
          if (Array.isArray(data)) setTasks((prev) => mergeTasksFromServer(data, prev).filter((t) => !deletedTaskIdsRef.current.has(t.id)));
        });
      }).catch(() => {});
    }

    // A delete left unconfirmed here may have committed since; this page shows it.
    const pendingCut = unconfirmedDeletesRef.current[id];
    const cutCommitted = cutConfirmedGone(
      pendingCut, Array.isArray(fresh.messages) ? fresh.messages : [], fresh.hasMoreMessages,
    );
    const settleCut = () => setUnconfirmedDeletes((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });

    // Empty and not mid-flight: surface the record so a capped-list deep
    // link (conversation absent from the recents fetch) still renders, but
    // don't wipe any locally-restored messages.
    if ((!Array.isArray(fresh.messages) || fresh.messages.length === 0) && !isServerInFlight) {
      // Unless the page proves a pending delete took everything. A turn just
      // sent here is not on the server yet, so it keeps the rows.
      const emptiedByCut = cutCommitted
        && !settingUpHere(id) && !hasLiveTurnHere(id);
      // An empty page means every row this read knew of is gone; rows that
      // arrived after it began stay. The cut's own ids count as known: a read
      // started during the DELETE predates the rows that delete's resync wrote.
      const knownAtRead = loaded.knownIds && pendingCut
        ? new Set([...loaded.knownIds, ...pendingCut.ids])
        : null;
      // Rows arrive in order, so the newer ones are everything after the last
      // known row, less the cards that still belong to that known turn.
      const afterKnown = (msgs) => {
        const lastKnown = msgs.findLastIndex((m) => m?.id != null && knownAtRead.has(m.id));
        const tail = msgs.slice(lastKnown + 1);
        const firstNew = tail.findIndex((m) => !(m?.id == null && (m.role === 'error' || m.role === 'provider_required')));
        return firstNew === -1 ? [] : tail.slice(firstNew);
      };
      // Without a snapshot: the cut began at the top, so it covers everything
      // before the first question it did not name.
      const afterCut = (msgs) => {
        const keepFrom = msgs.findIndex((m) => m?.role === 'user' && m.id != null && !pendingCut.ids.includes(m.id));
        return keepFrom === -1 ? [] : msgs.slice(keepFrom);
      };
      const settleEmptied = (t, next) => {
        const msgs = t.messages || [];
        const kept = knownAtRead ? afterKnown(msgs) : afterCut(msgs);
        const droppedIds = msgs.filter((m) => m?.id != null && !kept.includes(m)).map((m) => m.id);
        return forgetTurnIds({ ...next, messages: kept }, [...new Set([...pendingCut.ids, ...droppedIds])]);
      };
      setTasks((prev) => (prev.some((t) => t.id === id)
        ? prev.map((t) => {
          if (t.id !== id) return t;
          const next = { ...t, messagesStatus: 'loaded', ...reconcilePaginationState(t, fresh) };
          return emptiedByCut ? settleEmptied(t, next) : next;
        })
        : [fresh, ...prev]));
      if (emptiedByCut) settleCut();
      return;
    }

    // Two layers of restoration, in order of trust: the server sidecar
    // (`{cid}_turns.json`) replayed through the live-stream reducer, then a
    // legacy localStorage sidecar. Merge into recents, inserting the
    // conversation if it wasn't in the capped fetch.
    // Opening the conversation is a fresh intent: let the scroll trigger try
    // again. Without this one transient failure suppresses auto-loading for
    // this task until a full reload, because the cursor it failed on is
    // deliberately preserved across every later refetch.
    failedOlderCursorRef.current.delete(id);
    const reconciled = applySessionMessages(id, Array.isArray(fresh.messages) ? fresh.messages : [], { isLive, isServerInFlight });
    const dc = Array.isArray(fresh.disabledConnections) ? fresh.disabledConnections : undefined;
    // fresh.messages is only the most recent page — merge it against
    // whatever the task already has rather than replacing wholesale, so an
    // older prefix loaded earlier via "load earlier messages" survives.
    const patch = (t) => {
      const next = {
        ...t,
        messages: mergeMessagePage(t.messages, reconciled, loaded.knownIds),
        messagesStatus: 'loaded',
        // Decided from the array the merge consumed, not the raw page.
        ...reconcilePaginationState(t, { ...fresh, messages: reconciled }),
        ...(dc !== undefined ? { disabledConnections: dc } : {}),
      };
      return cutCommitted ? forgetTurnIds(next, pendingCut.ids) : next;
    };
    setTasks((prev) => (prev.some((t) => t.id === id)
      ? prev.map((t) => (t.id === id ? patch(t) : t))
      : [patch(fresh), ...prev]));
    if (cutCommitted) settleCut();
  }, [reconnectInFlight, settingUpHere, hasLiveTurnHere]);

  // Show the conversation the `/c/:id` route resolved, and hydrate it.
  const openConversation = useCallback((id, loaded) => {
    setActiveTaskId(id);
    setRoute('task');
    hydrateConversation(id, loaded);
  }, [hydrateConversation]);

  const newTask = useCallback(() => {
    if (sidebarPopout) setNavPopoutOpen(false);
    setWorkspaceMode('cowork');
    setActiveTaskId(null);
    setComposerPrefill(null);
    setRoute('home');
  }, [sidebarPopout, setNavPopoutOpen, setWorkspaceMode]);

  const handleNavigateHomeWithPrefill = (text, projectName) => {
    setWorkspaceMode('cowork');
    setActiveTaskId(null);
    // The prefill starts Home's draft over.
    clearDraftAttachments('new');
    setComposerPrefill({ text, bump: Date.now() });
    // No project: the person's default. `general` names the built-in project
    // (My workspace in MindsHub mode, ENG-5823), never the org's shared
    // `general`, which a lookup by name would find.
    const proj = !projectName ? findDefaultProject(projects)
      : projectName === 'general' ? findPersonalProject(projects)
      : projects.find((p) => p.name === projectName);
    if (proj) setSelectedProject(proj);
    setRoute('home');
  };

  // "+ Connect" entry — surfaces the ConnectorPicker modal. The user
  // browses or searches the predefined registry; on pick, we kick
  // off a new task whose first user message names the chosen
  // connector ("Connect Gmail"), which the existing agent / form
  // pipeline already knows how to route. Wiring the picker straight
  // to a renderer-side DataVaultForm (no chat round-trip) is the
  // next step — for this round we keep the agent path so we can
  // validate the picker UX without rewriting the form flow.
  const handleStartConnectChat = ({ known = null } = {}) => {
    connectKnownRef.current = known;
    setConnectorPickerOpen(true);
  };
  // Connections the Connectors page had when its Connect opened the picker,
  // so the one made stands out on the way back (ENG-5106).
  const connectKnownRef = useRef(null);
  // Back on Connectors from a connect: which card glows ({ known } or { name }).
  const [connectorsHighlight, setConnectorsHighlight] = useState(null);
  // Whether Factory's Connectors shows after a click on Connectors, when it may
  // open the directory by itself. A relaunch or a step back opens no dialog.
  const [connectorsClicked, setConnectorsClicked] = useState(false);
  const factoryConnectorsShownRef = useRef(false);
  const clearConnectorsHighlight = useCallback(() => setConnectorsHighlight(null), []);
  // Cancel a modify-flow task: drop the synthetic chat task we
  // just created and route back to the Connect Apps and Data page.
  // Modify tasks are always tmp- (we never persist them server-
  // side until the user actually saves), so the local cleanup is
  // sufficient — no `/conversations` DELETE round-trip.
  const handleCancelModify = (taskId) => {
    if (taskId) {
      deletedTaskIdsRef.current.add(taskId);
      setTasks((prev) => prev.filter((t) => t.id !== taskId));
      if (activeTaskId === taskId) setActiveTaskId(null);
    }
    setRoute('customize');
  };
  // Disconnect from a modify-flow task: delete the vault entry +
  // close the task. Confirmation is on the renderer side because
  // this is destructive and easy to mis-click. After success the
  // user lands back on the Connect Apps grid where they'd expect
  // to see the connection gone.
  const handleDisconnectFromModify = (taskId, engine, name) => {
    if (!engine || !name) return;
    setPendingDisconnect({ taskId, engine, name });
  };

  const performDisconnect = async ({ taskId, engine, name }) => {
    setDisconnectError('');
    setDisconnectBusy(true);
    try {
      if (isCustomMcp(engine)) await disconnectCustomMcp(name, () => deleteDatasource(engine, name));
      else await deleteDatasource(engine, name);
    } catch (e) {
      diagnostic("renderer.cowork.App", "WARNING", "connectors_disconnect_failed", '[connectors] disconnect failed', e);
      // Answered in the dialog, which stays open: the connection is still
      // there and the next thing the person does is try again or give up.
      setDisconnectError(e?.message || String(e));
      setDisconnectBusy(false);
      return;
    }
    setDisconnectBusy(false);
    setPendingDisconnect(null);
    if (taskId) {
      deletedTaskIdsRef.current.add(taskId);
      setTasks((prev) => prev.filter((t) => t.id !== taskId));
      if (activeTaskId === taskId) setActiveTaskId(null);
    }
    // Refresh the connectors mirror so the apps page reflects the
    // removal immediately on landing.
    try {
      const fresh = await fetchDatasources();
      setConnectors(Array.isArray(fresh?.connections) ? fresh.connections : []);
    } catch { /* best-effort refresh */ }
    // Project files' Context card holds its own Google Drive file list and
    // has no other way to learn this connection (and its _picked_files
    // grant) is gone — see the matching dispatch in CustomizeView.handleDelete.
    window.dispatchEvent(new CustomEvent('anton:connections-changed'));
    setRoute('customize');
  };
  // Picker hands us a summary record (id + label + …). The user
  // wants to land in a normal chat task — not a separate modal —
  // so the scratchpad / agent loop is available for any iteration
  // beyond the initial form. We just skip the LLM round-trip for
  // *getting* the form: known id → known JSON spec → inject directly
  // into the form store, and the chat-side DataVaultFormPanel picks
  // it up. Submission goes through the existing handleSubmitDataVaultForm
  // path so the agent can probe credentials, retry, etc.
  //
  // If the registry lookup fails (network, id not in registry), we
  // fall back to the chat-agent path so picking a connector is
  // never a dead end.
  // Where the user was when they opened the connect flow, so closing the
  // connect modal BEFORE connecting returns them there (the connectors
  // panel, or the chat card they came from) instead of stranding them in
  // the throwaway "Connect X" task the flow spins up (ENG-1534). Keyed by
  // connect task id (not a single slot) so a second connect/reconnect
  // started before an earlier one is dismissed doesn't clobber the first
  // task's origin.
  const connectOriginsRef = useRef(new Map());
  // The connect chat Factory's Connectors page handed to Cowork, { taskId,
  // connected }: closing its form or finishing it goes back to that page.
  const factoryConnectChatRef = useRef(null);
  // Moving on to Factory or Code while the chat works ends its return, so its
  // form never takes the window from the page the user is on.
  useEffect(() => {
    if (effectiveWorkspaceMode !== 'cowork') factoryConnectChatRef.current = null;
  }, [effectiveWorkspaceMode]);
  const showFactoryConnectors = (highlight = null) => {
    factoryConnectChatRef.current = null;
    setConnectorsHighlight(highlight);
    changeWorkspace('factory');
    workspaceTabs.open({ kind: 'connectors' });
  };
  // A connect that runs as a chat shows in Cowork. `connected` names what the
  // connect makes, when Factory's Connectors page started it.
  const sendConnectChat = (text, connected = null) => {
    if (!connected) return sendFromApp(text);
    const taskId = allocateConversationId();
    factoryConnectChatRef.current = { taskId, connected };
    changeWorkspace('cowork');
    return sendFromApp(text, { conversationId: taskId, placeholderId: taskId, project: factoryWindowProject });
  };
  // Building a custom connector is a chat too, from the picker or its cloud offer.
  const buildCustomConnector = (name) => sendConnectChat(
    buildCustomConnectorRequest(name),
    effectiveWorkspaceMode === 'factory' ? { known: connectKnownRef.current } : null,
  );

  // Dismiss a connect form. For a not-yet-connected throwaway connect task,
  // drop the task and restore the origin route/task; otherwise just clear
  // the form (existing behavior — e.g. after a successful connect, which has
  // already turned the task into a real conversation).
  const handleConnectFormDismiss = (taskId) => {
    const origin = connectOriginsRef.current.get(taskId);
    const spec = getDataVaultForm(taskId);
    const isConnectTemp = typeof taskId === 'string' && taskId.startsWith('tmp-connect-');
    clearDataVaultForm(taskId);
    if (origin && isConnectTemp && !spec?._is_success) {
      setTasks((prev) => prev.filter((t) => t.id !== taskId));
      setActiveTaskId(origin.taskId);
      setRoute(origin.route);
      connectOriginsRef.current.delete(taskId);
    }
    if (factoryConnectChatRef.current?.taskId === taskId) showFactoryConnectors();
  };

  // A connect started on Connectors goes back there once it succeeds.
  useReturnToConnectors({
    route,
    taskId: activeTaskId,
    // The form of Factory's connect chat comes from the agent, with no return
    // of its own.
    chatTarget: (taskId) => {
      const chat = factoryConnectChatRef.current;
      return chat?.taskId === taskId ? { ...chat.connected, factory: { route: 'task', taskId } } : null;
    },
    // Moving on from that chat, or from a connect it opened, ends its return,
    // except from one of them to the other.
    onLeave: (left, next) => {
      const chatId = factoryConnectChatRef.current?.taskId;
      const inConnect = (id) => {
        if (id === chatId) return true;
        const connectId = tasksRef.current.find((t) => t.id === id)?.renamedFrom ?? id;
        return connectOriginsRef.current.get(connectId)?.taskId === chatId;
      };
      if (chatId && inConnect(left) && !inConnect(next)) factoryConnectChatRef.current = null;
    },
    onReturn: (target) => {
      // The connect task gets its server id when the success message is
      // sent, often during a fetch below; under either id it is the same
      // task, and the person is still on it.
      const connectTask = activeTaskIdRef.current;
      const onConnectTask = () => {
        const active = activeTaskIdRef.current;
        return active === connectTask
          || tasksRef.current.some((t) => t.id === active && t.renamedFrom === connectTask);
      };
      // Connected from Factory: its Connectors page, while Cowork goes back
      // to the page and task it was on.
      if (target?.factory) {
        const { factory: origin, ...connected } = target;
        showFactoryConnectors(connected);
        void refreshConnectors().then(() => {
          if (coworkRouteRef.current !== 'task' || !onConnectTask()) return;
          setActiveTaskId(origin.taskId);
          setRoute(origin.route);
        });
        return;
      }
      // Connected from a chat's next step: back to that chat, where the step
      // waits to be clicked again.
      if (target?.chat) {
        returnToChat(target.chat, {
          refresh: refreshConnectors,
          isCurrent: () => routeRef.current === 'task' && onConnectTask(),
          open: (chat) => { setActiveTaskId(chat); setRoute('task'); },
        });
        return;
      }
      setConnectorsHighlight(target);
      setRoute('customize');
    },
  });

  const handleConnectorPicked = async (connector, { existingName, editingConnection = null, returnToChat = false, isCurrent = null } = {}) => {
    setConnectorPickerOpen(false);
    if (!connector?.id) return;
    // Microsoft Teams (Bot) saves no credential: its own panel takes the
    // person's opt-in instead of a connect chat.
    if (connector.id === TEAMS_BOT_ENGINE) {
      setTeamsBotOpen(true);
      return;
    }
    // SharePoint saves only through its own routes, which check the key with
    // Microsoft first, so it opens its own form instead of a connect chat.
    if (connector.id === SHAREPOINT_ENGINE) {
      // The SharePoint routes are refused in org mode; offer the desktop app.
      if (orgMode) {
        setComingSoonOffer(null);
        setComingSoonConnectorId(connector.id);
        setComingSoonFeature(connector.label || 'SharePoint');
      }
      else setSharePointSetupOpen(true);
      return;
    }
    // Snapshot the origin now, before we switch into the connect task below.
    const originRoute = route;
    const originTaskId = activeTaskId;
    const connected = existingName || editingConnection
      ? { name: existingName || editingConnection.name, engine: connector.id }
      : { known: connectKnownRef.current };
    // What Factory's Connectors page shows once this connects: a connect it
    // started, or one opened from the chat it handed to Cowork.
    const factoryChat = factoryConnectChatRef.current;
    const factoryConnected = returnToChat ? null
      : effectiveWorkspaceMode === 'factory' ? connected
        : originRoute === 'task' && factoryChat?.taskId === originTaskId ? factoryChat.connected : null;
    const fromFactoryConnectors = factoryConnectorsShownRef.current;

    let full = null;
    try {
      full = await fetchConnector(connector.id);
    } catch (e) {
      diagnostic("renderer.cowork.App", "WARNING", "connectors_failed_to_load_full_spec_falling_back_to_chat", '[connectors] failed to load full spec, falling back to chat', e);
    }
    // A step that asked for this connect, left while the spec loaded: the
    // connect would open over wherever the person is now.
    if (isCurrent && !isCurrent()) return;
    // The same for a connector picked on Factory's Connectors page.
    if (fromFactoryConnectors && !factoryConnectorsShownRef.current) return;

    const label = full?.label || connector.label || connector.id;
    const tempId = 'tmp-connect-' + Date.now();
    const hasLiteralForm = !!(full && full.form);
    const chatBlocked = !hasLiteralForm && !mayConnectThroughChat({ orgMode, connector });
    // With no project picked, the person's default (ENG-5823), not the org's
    // General. `general` is left only for a desktop with no project at all.
    // From Factory, its own project, so Factory stays on it.
    const connectProject = (factoryConnected && factoryWindowProject) || runnableSelectedProject || findDefaultProject(runnableProjects);

    setTasks((prev) => [{
      id: tempId,
      title: tApp('connect.taskTitle', { name: label }),
      subtitle: tApp('common.justNow'),
      status: hasLiteralForm || chatBlocked ? 'idle' : 'active',
      messages: chatBlocked
        ? [
            {
              role: 'assistant',
              content: `Could not open ${label}. Try again from Connect Apps and Data.`,
              _client_only: true,
            },
          ]
        : hasLiteralForm
        ? [
            {
              role: 'assistant',
              _kind: 'connect_intro',
              connector: {
                id: full.id,
                label,
                logo: full.form?.logo || full.logo,
                logo_color: full.form?.logo_color || full.logo_color,
              },
              content: tApp('connect.taskTitle', { name: label }),
              _client_only: true,
            },
            {
              role: 'assistant',
              content: tApp(CONNECT_FOLLOWUPS[Math.floor(Math.random() * CONNECT_FOLLOWUPS.length)]),
              _client_only: true,
            },
          ]
        : [
            {
              role: 'assistant',
              content: tApp('connect.intro', { name: label }),
              _client_only: true,
            },
          ],
      projectName: connectProject?.name || 'general',
      projectPath: connectProject?.path || null,
      model: selectedModel?.id || null,
      reasoningEffort: selectedEffort || null,
      attachments: [],
    }, ...prev]);
    setActiveTaskId(tempId);
    setRoute('task');

    if (hasLiteralForm) {
      // Inject the form spec directly. DataVaultFormPanel reads
      // from the same store; no LLM ever sees the prompt. We also
      // stamp the connector id on the spec so the panel can route
      // OAuth (and any other auth shape) submits through the
      // connector-aware save endpoint instead of the legacy
      // datasources path.
      // In cloud a connector whose methods carry a `cloud` block is shaped to
      // it: that block replaces the desktop fields and copy whole, and a
      // method without one is not offered, because the relay supports exactly
      // one method per database connector and refuses the rest. OAuth methods
      // stay beside the cloud form; any other built-in offers only its OAuth
      // methods, since the server refuses its token forms (connectSpecFor).
      const baseSpec = {
        ...full.form,
        // Stamp the canonical engine slug so server-side code
        // (datavault_agent: "Trying to connect to **<engine>**…",
        // probe prompt, vault save path) has a deterministic id
        // even when the connector JSON's `form` block doesn't
        // repeat it. Connector JSONs use top-level `id` as the
        // engine slug; we treat that as the source of truth.
        engine: full.form.engine || full.id,
        _connector_id: full.id,
        // Saved before connection tests: the form shows the rebuild text, not fields.
        _needs_rebuild: !!full.needs_rebuild,
        /* Reconnecting a shared connection carries its name so the submit
           (DataVaultFormPanel reads spec._existing_name) updates that entry in
           place instead of saving a second one under a fresh random slug. */
        ...(existingName ? { _existing_name: existingName } : {}),
        logo: full.form.logo || full.logo,
        logo_color: full.form.logo_color || full.logo_color,
      };
      const connectSpec = {
        ...connectSpecFor({ full, baseSpec, label, orgMode, editingConnection, sharingOn: datasourceSharingOn }),
        // Connected from Connect Apps and Data (ENG-5106): once it succeeds,
        // back there, where the one made glows, rather than staying in the
        // connect task (useReturnToConnectors).
        ...(factoryConnected ? { _return_to_connectors: { ...factoryConnected, factory: { route: originRoute, taskId: originTaskId } } }
          : originRoute === 'customize' ? { _return_to_connectors: connected } : {}),
        ...(returnToChat && originRoute === 'task' && originTaskId ? { _return_to_connectors: { chat: originTaskId } } : {}),
      };
      connectKnownRef.current = null;
      setDataVaultForm(tempId, connectSpec);
      // Remember where to return if the user closes the connect modal
      // before actually connecting — the connect task above is throwaway
      // until then (ENG-1534).
      connectOriginsRef.current.set(tempId, { route: originRoute, taskId: originTaskId });
      // Cache the original spec on the connect_intro message so the
      // bubble can re-publish it to the form store if the user
      // closes the panel and clicks the card to bring it back.
      setTasks((prev) => prev.map((t) => t.id !== tempId ? t : {
        ...t,
        messages: t.messages.map((m) =>
          m && m._kind === 'connect_intro' ? { ...m, _form_spec: connectSpec } : m
        ),
      }));
    } else if (!chatBlocked) {
      // No registry entry — fall back to the chat-agent flow. This IS a real
      // connect attempt (anton drives it), so there's no throwaway task to
      // return from.
      Promise.resolve().then(() => sendConnectChat(`Connect ${label}`, factoryConnected));
    } else if (factoryConnected) {
      // The refusal shows in the connect task, so Cowork comes forward with it.
      changeWorkspace('cowork');
    }
    return tempId;
  };

  const {
    driveAccountChoice,
    driveConnectPrompt,
    resolveDriveAccountChoice,
    cancelDriveAccountChoice,
    confirmDriveConnect,
    cancelDriveConnect,
    handleAddGoogleDriveFiles,
    handleAddGoogleDriveProjectFiles,
    fetchGoogleDriveReferenceFiles,
    removeGoogleDriveFileReference,
  } = useGoogleDrivePicker({
    selectedProject: runnableSelectedProject,
    defaultProjectName: findDefaultProject(runnableProjects)?.name || null,
    currentTask,
    setComposerAttachments,
    setActiveTaskId,
    setRoute,
  });

  const {
    notionPicker,
    notionConnectPrompt,
    resolveNotionPicker,
    cancelNotionPicker,
    confirmNotionConnect,
    cancelNotionConnect,
    handleAddNotionPages,
    handleAddNotionProjectPages,
    fetchNotionProjectPages,
    removeNotionProjectPage,
  } = useNotionPagePicker({ selectedProject, setComposerAttachments, defaultProjectName: findDefaultProject(runnableProjects)?.name || null });
  const { startSharePointImport, sharePointModals } = useSharePointImport({
    connections: connectors,
    projects,
    orgMode,
    onConnectionsChanged: () => {
      fetchDatasources()
        .then((data) => setConnectors(Array.isArray(data?.connections) ? data.connections : []))
        .catch(() => setConnectors([]));
    },
  });


  const clearActive = useCallback(() => {
    setTasks((prev) => prev.map((t) => t.status === 'active' ? { ...t, status: 'idle' } : t));
  }, []);

  // Whether desktop main names a Factory account, which can differ from the
  // MindsHub flag below; the side bar's footer follows it.
  const factoryAccount = useFactoryAccount();
  // Factory reads as signed out only while Cowork's service answers
  // (useFactorySignedOut), so its surfaces hear serverOnline before paint.
  // Once App is gone, the store reads as answering again.
  useLayoutEffect(() => {
    setFactoryServiceAnswering(serverOnline);
    return () => { setFactoryServiceAnswering(true); };
  }, [serverOnline]);
  // MindsHub SSO — connected flag, sign-in error, and the login/provisioning
  // flow (incl. the main-process auth-changed subscription) live in useSso.
  const { ssoConnected, ssoError, handleSsoSignIn } = useSso({
    settingsOpen,
    setSettingsSection,
    setSettingsOpen,
    refreshData,
  });
  const [accountSessionRead, setAccountSessionRead] = useState({ state: 'unknown' });
  const codeAccountUser = useAccountUser(ssoConnected, { onSessionRead: setAccountSessionRead });
  // The org's name as the project header shows it, for what the voice call
  // says about who can see a project ("everyone at Acme", ENG-5823).
  const callOrgName = useSharingOrgName(orgMode);
  // Start the person's browser pod as soon as their web session opens
  // (lib/browserWarmUp.ts), not when a task first needs it.
  const warmAccount = codeAccountUser?.sub ?? null;
  useEffect(() => {
    if (!host.isWeb || !warmAccount) return undefined;
    return warmBrowserForSession({ warm: warmBrowser, readStatus: readBrowseStatus });
  }, [warmAccount]);
  const codeSkillScopeKey = skillScopeKey(codeAccountUser);
  useAntonRouteReread({ begin: beginAntonRead, invalidate: invalidateAntonRead }, accountSessionRead, codeSkillScopeKey);
  useLayoutEffect(() => {
    workspaceScope.current = codeSkillScopeKey;
    // A pick made while the native account identity was loading belongs to the
    // first resolved store. A later account switch gets its own preference.
    resumedWorkspace.current = false;
    setWorkspaceChoice(choice => {
      if (!choice || choice.scope === codeSkillScopeKey) return choice;
      return choice.scope === 'signed-out' ? { ...choice, scope: codeSkillScopeKey } : null;
    });
  }, [codeSkillScopeKey]);
  const localWorkspaceMode = workspaceChoice?.scope === codeSkillScopeKey ? workspaceChoice.mode : undefined;
  const libraryRequests = useLibraryRequests(codeSkillScopeKey);
  // Factory's search query for this account: the search modal edits it, and each workspace bar's field shows it.
  const factorySearch = useFactorySearchStore(codeSkillScopeKey);
  const factoryKeysActive = factoryModeEnabled && effectiveWorkspaceMode === 'factory' && !settingsOpen;
  const { tabs: workspaceTabs, inbox: wholeFactoryInbox, items: workspaceItems, restore: factoryRestore,
    view: activeFactoryView, itemId: factoryItemId, notificationsUnavailable: factoryNotificationsUnavailable,
    navigationKey: factoryNavigationKey, openAsk } = useFactoryWindow({
    scope: codeSkillScopeKey, enabled: factoryModeEnabled, selectedMode: localWorkspaceMode, active: factoryKeysActive,
    // A notification, an ask or an agent's open brings Factory forward on a
    // place of its own, not on New work item as a click on Factory does.
    bringToFront: () => { setSettingsOpen(false); changeWorkspace('factory'); },
    dismissDrawer: () => { if (sidebarPopout) setNavPopoutOpen(false); },
    revealSidebar: () => sidebarPopout ? setNavPopoutOpen(true) : setSidebarCollapsed(false),
  });
  const factoryInbox = useMemo(() => withoutCoordinatorsOf(wholeFactoryInbox, deletedProjectIds), [wholeFactoryInbox, deletedProjectIds]);
  // Leaving Connectors ends the glow, so it never replays on the next visit.
  const connectorsShown = effectiveWorkspaceMode === 'factory' ? workspaceTabs.route.kind === 'connectors' : route === 'customize';
  if (connectorsHighlight && !connectorsShown) setConnectorsHighlight(null);
  useEffect(() => {
    if (!factoryRestore.ready || resumedWorkspace.current) return;
    if (!localWorkspaceMode) {
      // A fresh home has no saved mode, so it opens on Cowork.
      const mode = factoryRestore.mode ?? (codeFixtureActive ? 'code' : 'cowork');
      if ((mode === 'factory' && !factoryModeEnabled) || (mode === 'code' && !codeModeEnabled)) return;
      if (mode === 'factory') mountFactory();
      if (mode === 'code') setCodeWorkspaceMounted(true);
      applyWorkspaceMode(mode);
    }
    resumedWorkspace.current = true;
  }, [codeSkillScopeKey, factoryRestore.ready, factoryRestore.mode, localWorkspaceMode, factoryModeEnabled, codeModeEnabled, mountFactory, codeFixtureActive]);
  const ignoredEnvLines = useIgnoredEnvLines(factoryModeEnabled, serverOnline);
  const [startUpdate, setStartUpdate] = useState(null);
  // A new object each time New work item (⌘N) opens, so its box takes the caret once.
  const [startFocus, setStartFocus] = useState(null);
  // In Factory the Terminal draws in the workspace's slot below its tabs.
  const { shown: terminalShown } = useTerminalPanel();
  const [terminalSlot, setTerminalSlot] = useState(null);
  const terminalInFactory = effectiveWorkspaceMode === 'factory' && terminalShown && terminalAvailable(factoryAvailable, host.userTerminal);
  // Retry the shared probe as soon as native main sees the sidecar running,
  // or when the ordinary health check succeeds after a startup failure.
  useEffect(() => {
    if (serverOnline || health.status === 'ok') refreshFactoryVersion();
  }, [serverOnline, health, codeSkillScopeKey, refreshFactoryVersion]);
  // Voice for this account and org: served, settings don't report ZDR, and no ZDR refusal holds it off.
  useEffect(() => {
    zdrScopeRef.current = codeSkillScopeKey;
    setZdrLatch((latch) => bindZdrLatch(latch, codeSkillScopeKey));
  }, [codeSkillScopeKey]);
  const zdrLatched = zdrLatchHolds(zdrLatch, codeSkillScopeKey);
  const voiceOn = voiceServed(voiceAvailable, settings.routing) && !zdrLatched;
  voicePrefsSeenRef.current = { voiceCall, voiceAvailable: voiceOn };
  // Held off for ZDR (known on, or refused) stops a running dictation.
  useEffect(() => { setVoiceZdrOff(voiceZdrOn || zdrLatched); }, [voiceZdrOn, zdrLatched]);

  // undefined (never a real accountId or the null of "signed out") so the
  // very first render always runs the check below at least once.
  const purgedAccountRef = useRef(undefined);
  // The last account this document actually rendered for. Separate from the
  // purge ref, which tracks nulls too: a sign-out and a sign-in are two steps
  // through null, and the pair is still one account change to this document.
  const renderedForAccountRef = useRef(null);

  // Drop the previous account's browser-local caches once we know who is signed
  // in. Keyed on `sub` alone, not skillScopeKey: an organization switch already
  // has its own epoch, and only a change of ACCOUNT invalidates this state.
  //
  // This handles a MARKED cache naming another account. An unmarked one is the
  // shell's ruling to make, and its snapshot is resolved in preload, so it
  // applies only while it is about this same account: a sign-in inside this
  // document is a session the snapshot predates (see legacyVerdictForSession).
  //
  // Adopted during render, not from an effect, for the same reason `useDraft`
  // adopts a changed key during render rather than an effect: a descendant
  // (the composer) seeds its state from this same storage on ITS first
  // render, which happens before an effect registered here would ever run —
  // on web there is no earlier, pre-mount purge to catch it first the way
  // Electron's main.tsx has.
  const accountId = codeAccountUser?.sub ?? null;
  // The off-task browser is kept per account: another account (or none) picks its own.
  useEffect(() => { offTaskBrowserIdRef.current = null; }, [accountId]);
  if (purgedAccountRef.current !== accountId) {
    // `undefined` only on the very first pass, which runs during this
    // component's own render and therefore BEFORE the composer below it has
    // mounted and read storage. A purge there displaces nothing that is on
    // screen; every later one does.
    const firstPass = purgedAccountRef.current === undefined;
    purgedAccountRef.current = accountId;
    const shellSession = host.accountSessionSync();
    const purgedStaleAccount = purgeStaleAccountState(accountId, legacyVerdictForSession(accountId, shellSession));
    // See main.tsx for why this has to run alongside the purge: onboardingStore
    // caches its localStorage keys into a module-level variable at import
    // time, so removing the keys alone leaves that snapshot stale.
    if (purgedStaleAccount) resetOnboardingProgress();
    // The attachment store read storage above this purge; drop what it read.
    if (purgedStaleAccount) reloadDraftAttachmentsAfterPurge();

    /**
     * A document that has already rendered for another account reloads rather
     * than trying to scrub itself.
     *
     * Clearing storage is not enough and cannot be made enough by adding
     * resets: `useAccountUser` resolves asynchronously, so the composer can
     * already hold the previous account's draft before this runs, and that
     * draft lives in `draftStore`'s module map and in `useDraft`'s state under
     * a home key every account spells the same way. `resetOnboardingProgress`
     * above is the same problem solved once by hand; a reload solves the whole
     * class by construction, including the stores nobody has thought of yet.
     *
     * Only a change BETWEEN accounts reloads. The first identity of a document
     * is not a change, and a sign-out on its own is not either, which is why
     * this tracks the last account rendered for rather than the last value
     * seen: signing out and back in as someone else passes through null and is
     * still one change.
     *
     * A document that boots SIGNED OUT has rendered for nobody, so that test
     * cannot catch the sign-in that follows — and the composer has already
     * hydrated whatever cache was lying there. The purge result is the second
     * route in: it removed another account's state from under a document that
     * was already on screen, which is the same displacement seen at the cache.
     */
    const displacedAnotherAccount = purgedStaleAccount && !firstPass;
    const previous = renderedForAccountRef.current;
    if (accountId) renderedForAccountRef.current = accountId;
    if (shouldReloadForAccountChange(previous, accountId, displacedAnotherAccount)) {
      globalThis.location?.reload();
    }
  }

  // Usage warnings (ENG-1782). One poll for the whole app; the composer notice
  // and Settings → Usage read it through HubUsageContext. Re-read when a turn
  // finishes too, so a task that just spent the last free tokens flips the
  // notice without waiting for the next tick.
  const { usage: hubUsage, refresh: refreshHubUsage } = useHubUsage(codeAccountUser);
  // Home's finished tasks (lib/finishedTasks, ENG-5106): tasks that finished
  // since the person last had them open, listed with the running ones. The
  // task on screen is marked seen up to its last change (hooks/useSeenMarks), so a
  // task opened from anywhere leaves the list.
  // On screen, not just selected: the selection survives going to Settings
  // or Projects, and a task that finishes there hasn't been seen.
  const taskOnScreen = !settingsOpen && route === 'task' && effectiveWorkspaceMode === 'cowork' ? activeTaskId : null;
  const onScreenUpdatedAt = tasks.find((t) => t.id === taskOnScreen)?.updatedAt ?? null;
  const { state: homeSeen, markSeen: markHomeSeen } = useSeenMarks(FINISHED_SEEN_KEY, taskOnScreen, onScreenUpdatedAt);
  // Every finished task the person hasn't seen; Home lists the newest few,
  // and Clear marks them all, so clearing never pulls older ones in.
  const unseenFinished = useMemo(
    () => pickFinishedTasks(tasks, {
      inFlight: inFlightSet,
      isUnseen: (t) => t.id !== taskOnScreen && changedSinceSeen(homeSeen, t.id, t.updatedAt),
      max: Infinity,
    }),
    [tasks, inFlightSet, homeSeen, taskOnScreen],
  );
  const finishedTasks = useMemo(() => unseenFinished.slice(0, FINISHED_MAX), [unseenFinished]);
  // Sidebar marks persist until seen; Home alone limits how old its rows are.
  const sidebarFinished = useMemo(() => sidebarFinishedMarks(pickFinishedTasks(tasks, {
    inFlight: inFlightSet,
    isUnseen: (t) => t.id !== taskOnScreen && changedSinceSeen(homeSeen, t.id, t.updatedAt),
    max: Infinity,
    maxAgeDays: Infinity,
  })), [tasks, inFlightSet, homeSeen, taskOnScreen]);
  // The startup warm-up reads only the newest conversations, and scheduled
  // runs count among them, so a listed task can sit past it and never load.
  // Read those transcripts here, once each, merged as the warm-up merges
  // them, so each row can say how its task ended.
  const finishedFetchedRef = useRef(new Set());
  const unloadedFinishedIds = finishedTasks
    .filter((t) => t.messagesStatus !== 'loaded')
    .map((t) => String(t.id))
    .join(',');
  useEffect(() => {
    if (!unloadedFinishedIds) return;
    for (const id of unloadedFinishedIds.split(',')) {
      if (finishedFetchedRef.current.has(id) || warmingIdsRef.current.has(id)) continue;
      finishedFetchedRef.current.add(id);
      fetchSession(id).then((fresh) => {
        if (fresh && Array.isArray(fresh.messages)) warmTranscript(id, fresh.messages, fresh);
      }).catch(() => {});
    }
  }, [unloadedFinishedIds, warmTranscript]);
  useEffect(() => { forgetContinueCard(); }, []);
  const homeFinished = useMemo(
    () => finishedTasks.map((task) => ({ task, summary: finishedSummary(task) })),
    [finishedTasks],
  );
  // Clear empties Home's list: running tasks stop showing as running, and the
  // finished ones are marked seen.
  const clearHomeTasks = () => {
    clearActive();
    markHomeSeen(unseenFinished.map((t) => [String(t.id), t.updatedAt]));
  };
  useModelAvailabilityTriggers({
    refresh: refreshMindsModels,
    modelEnabled: settings.modelEnabled,
    modelDisabledReasons: settings.modelDisabledReasons,
    mindsIds: settings.recommendedModels?.['minds-cloud'],
    usage: hubUsage,
    canNarrowRefresh: () => serverHonorsRefreshScope(REFRESH_SCOPE.minds),
  });
  /* The settings load fills the MindsHub list once. When the server's MindsHub
     listing was slow or failed, the list comes back empty, or holds the ids
     the server stored at its last good listing (`mindsCatalog` 'stored'),
     with no labels, effort levels or grouping. Where MindsHub runs this
     person's planning and is configured for them (mindsHubConfigured), App
     re-fetches the list through the availability refresher until a live one
     arrives. A stored list shows the picker meanwhile. An empty one makes the
     composer's model pill read as loading instead of sending the person to
     Settings, and as unavailable once the backoff's last retry has fired
     (MODEL_LIST_SETTLE_AFTER_MS into a visible wait). A desktop with nobody signed in and no
     provider never polls. */
  const mindsHubPlanning = llmViaMindsHub(settings)
    && mindsHubConfigured({ platformUi: PLATFORM_UI, hostedMindsHub, health });
  const mindsModelsLoading = mindsHubPlanning && mindsModels.length === 0;
  const { unavailable: mindsModelsUnavailable } = useModelListRetry({
    waiting: settingsLoaded && mindsHubPlanning && (mindsModels.length === 0 || settings.mindsCatalog === 'stored'),
    refresh: refreshMindsModels,
  });

  // What a send on Model Router runs, named under its pill.
  const planningModelId = routerPlanningModel(settings);
  const planningProviderType = effectiveRoleProvider(settings, 'planning');
  const planningModelStored = !!effectiveRoleModel(settings, 'planning');
  // Picker metadata for the composer's model menu, passed as one bag so the
  // components in between don't grow a prop each. The composer groups rather than
  // App because ChatView builds its own single-item list, which stays ungrouped.
  const modelMeta = useMemo(() => ({
    modelProviders: settings.modelProviders,
    modelFamilies: settings.modelFamilies,
    modelEnabled: settings.modelEnabled,
    // Why a row above is unavailable, so an admin- or ZDR-restricted model reads
    // "Restricted" or "Zero data retention" instead of "Needs credits"
    // (mergeRecommendedModels keeps it in step with modelEnabled).
    modelDisabledReasons: settings.modelDisabledReasons,
    // Which plan covers each model (ENG-4186), for the picker's tier tags.
    modelCoveredByTier: settings.modelCoveredByTier,
    // Router model ids (MindsHub's `auto`): listed first, with a description.
    routerModels: settings.routerModels,
    // Which models advertise reasoning-effort levels (ENG-1940) — same
    // settings key SettingsView's per-role effort picker reads, so
    // Composer's EffortSelect stays in lockstep with it.
    modelEfforts: settings.modelEfforts,
    // The effort saved beside the planning model in Settings. A turn with no
    // per-task pick sends no effort (see taskEffort in handleSendInTask) and
    // the server falls back to this one while the planning model is the one
    // running, so the composer's effort pill reads it to show the level that
    // will run.
    planningReasoningEffort: settings.planningReasoningEffort,
    planningModel: planningModelId,
    planningProvider: planningProviderType,
    planningModelStored,
    onRefresh: refreshModelAvailability,
    /* While the MindsHub list is empty and App retries it (above), the
       composer's empty-catalog pill reads as loading, then as unavailable
       once the retries have run out. A click on it retries only the MindsHub
       listing, so it never forces a custom endpoint's listing as well. */
    modelsLoading: mindsModelsLoading && !mindsModelsUnavailable,
    modelsUnavailable: mindsModelsLoading && mindsModelsUnavailable,
    onRetryModels: refreshMindsModels,
  }), [settings.modelProviders, settings.routerModels, settings.modelFamilies, settings.modelEnabled, settings.modelDisabledReasons, settings.modelCoveredByTier, settings.modelEfforts, settings.planningReasoningEffort, planningModelId, planningProviderType, planningModelStored, refreshModelAvailability, mindsModelsLoading, mindsModelsUnavailable, refreshMindsModels]);
  // The composer's catalog and picker metadata for the artifact viewer's chat
  // bar (ENG-4227), the same ones the composer gets.
  // Generating a video clip from the viewer (ENG-6075): whether video can be
  // made now (the server's answer: the org's switch, a video model, zero data
  // retention). A clip's duration and ratio are chosen in its dialog.
  const videoAvailable = settings.videoAvailability?.available === true;
  const videoGeneration = useMemo(() => ({ available: videoAvailable }), [videoAvailable]);
  const modelPickerCtx = useMemo(() => ({ models, modelMeta, video: videoGeneration }), [models, modelMeta, videoGeneration]);
  // `model` and `coveredByTier` are the pick the current view sends with, so
  // the rail's usage gauge can say when the balance, not the allowance, pays.
  // Code reports the live draft selection or the open task model. Management
  // screens keep the last task selected (as the
  // sidebar's highlight accounts for). In chat it is the open task's model on
  // a task, and the composer's own pick everywhere else (Home, Projects).
  // Model Router counts as the model it will run, which may be a paid one.
  const [codeDraftModel, setCodeDraftModel] = useState(null);
  const gaugeCodeTaskOnScreen = effectiveWorkspaceMode === 'code' && !!activeCodingSessionId && !codeNewTask && !codeManagementRoute;
  const gaugePick = gaugeModelId({
    code: effectiveWorkspaceMode === 'code',
    codeTaskOnScreen: gaugeCodeTaskOnScreen,
    codeTaskModel: gaugeCodeTaskOnScreen ? codingSessions.find((s) => s.id === activeCodingSessionId)?.model : null,
    codeDefaultModel: (!codeManagementRoute && codeDraftModel) || settings.codingAgentModel || DEFAULT_CODING_AGENT_MODEL,
    route,
    taskModel: currentTaskModel,
    composerModel: selectedModel,
  });
  const gaugeViaRouter = effectiveWorkspaceMode !== 'code' && (!gaugePick || gaugePick === MODEL_ROUTER_ID);
  const gaugeModel = gaugeViaRouter ? modelRouterModelId(models, modelMeta) : gaugePick;
  const gaugeCoveredByTier = gaugeModel ? settings.modelCoveredByTier?.[gaugeModel] ?? null : null;
  // A comparison on screen runs two models; CompareView reports them here so
  // the gauge reads both instead of the composer's pick.
  const [gaugeCompareModels, setGaugeCompareModels] = useState(null);
  const gaugeModels = useMemo(() => (
    effectiveWorkspaceMode !== 'code' && gaugeCompareModels?.length
      ? gaugeCompareModels.map((id) => ({ id, coveredByTier: settings.modelCoveredByTier?.[id] ?? null }))
      : null
  ), [effectiveWorkspaceMode, gaugeCompareModels, settings.modelCoveredByTier]);
  const hubUsageCtx = useMemo(() => ({
    usage: hubUsage,
    providerType: providerValueToType(settings.planningProvider) || 'minds-cloud',
    refresh: refreshHubUsage,
    model: gaugeModel,
    coveredByTier: gaugeCoveredByTier,
    viaRouter: gaugeViaRouter,
    models: gaugeModels,
    setCompareModels: setGaugeCompareModels,
    modelLabels: settings.modelLabels,
    // Code tasks always run on MindsHub (Codex needs a MindsHub connection),
    // whatever provider chat uses, so in Code the gauge reads MindsHub usage.
    gaugeProviderType: effectiveWorkspaceMode === 'code' ? 'minds-cloud' : null,
    // Known before any usage read answers (the poll waits for this account), so
    // per-organization dismissals never fall back to the shared key on mount.
    organizationId: codeAccountUser?.orgId ?? null,
  }), [hubUsage, settings.planningProvider, refreshHubUsage, gaugeModel, gaugeCoveredByTier, gaugeViaRouter, gaugeModels, settings.modelLabels, effectiveWorkspaceMode, codeAccountUser?.orgId]);
  // A finished turn spent allowance the cached usage predates, so it reads
  // past the sidecar's cache. A Code turn spends the same allowance and balance.
  const refreshUsageAfterTurn = useCallback(() => refreshHubUsage({ fresh: true }), [refreshHubUsage]);
  useOnAnyFinished(inFlightSet, refreshUsageAfterTurn);
  const runningCodingIds = codingSessions.filter((s) => isActiveStatus(s.status)).map((s) => s.id);
  useOnAnyFinished(runningCodingIds, refreshUsageAfterTurn);
  // A usage change DURING a task lands in that task's timeline: free tokens
  // ran out (the task went on, now on the balance) or an auto top up failed.
  // Kept on the task as `usageNotices`, not in `messages`: they are not turns,
  // and they are client-side only (gone on reload, by design). The turn is
  // stamped here because only this moment knows it (lib/usageNoticePlacement).
  const prevHubUsage = useRef(hubUsage);
  useEffect(() => {
    const before = prevHubUsage.current;
    prevHubUsage.current = usageBaseline(before, hubUsage);
    const streamingId = activeStreamingTaskIdRef.current;
    const providerType = hubUsageCtx.providerType;
    if (!streamingId || !usageTransitions(before, hubUsage, { providerType }).length) return;
    const createdAt = new Date().toISOString();
    setTasks((prev) => prev.map((t) => {
      if (t.id !== streamingId) return t;
      // The task's own pick decides which resource it spends, same as the
      // composer: a task on an explicit paid model never hears about free
      // tokens, and one outside its plan never hears about the plan's windows.
      const changes = usageTransitions(before, hubUsage, {
        model: t.model,
        providerType,
        coveredByTier: settings.modelCoveredByTier?.[t.model] ?? null,
      });
      if (!changes.length) return t;
      const anchorId = currentTurnAnchorId(t.messages);
      return { ...t, usageNotices: withUsageNotices(t.usageNotices, changes.map((c) => ({ ...c, createdAt, anchorId }))) };
    }));
  }, [hubUsage, hubUsageCtx.providerType, settings.modelCoveredByTier]);

  // Open the Settings surface. A named section drills straight to it (desktop
  // and the mobile master-detail alike). A bare open leaves desktop on its
  // last section (it has no list) but resets the mobile surface to its section
  // list — hence the isMobile-gated null. Single home for this rule so the
  // call sites don't each re-spell it.
  const focusFactoryTab = workspaceTabs.focus;
  const openSettings = useCallback((section = null, from = 'other') => {
    if (effectiveWorkspaceMode === 'factory') focusFactoryTab('home');
    setKindsEntry(null);
    setSettingsOpenedFrom(from);
    if (section) setSettingsSection(section);
    else if (isMobile) setSettingsSection(null);
    setSettingsOpen(true);
  }, [isMobile, effectiveWorkspaceMode, focusFactoryTab]);
  const openBackendSettings = useCallback(() => openSettings('backend'), [openSettings]);

  /* `focusPart` is the part of the kind's page to open on: its picks unless the caller says otherwise. */
  const openProjectKinds = useCallback((projectId, focusKind, focusPart) => {
    setKindsEntry({ store: codeSkillScopeKey, projectId, focusKind, focusPart });
    setSettingsSection('factoryKinds');
    setSettingsOpen(true);
  }, [codeSkillScopeKey]);
  const openKindPage = useCallback((kind) => openProjectKinds(null, kind, 'stages'), [openProjectKinds]);
  const projectMergeContext = useMemo(() => ({
    enabled: unifiedProjects, connections: connectors, accountScope: codeSkillScopeKey, factoryAvailable,
    onOpenProjectKinds: factoryAvailable ? openProjectKinds : undefined,
    projectSettingsSuspended: projectSettingsCovered || effectiveWorkspaceMode !== 'cowork',
  }), [unifiedProjects, connectors, codeSkillScopeKey, factoryAvailable, openProjectKinds, projectSettingsCovered, effectiveWorkspaceMode]);
  const changeSettingsSection = (section) => {
    setKindsEntry(null);
    setSettingsSection(section);
  };

  /* Settings' Factory → Projects opens a project's page the way the other
     project links do, in Cowork, and closes Settings on the way out. */
  const openFactoryProject = (project) => {
    setSettingsOpen(false);
    setWorkspaceMode('cowork');
    if (project) setSelectedProject(project);
    setRoute('projects');
  };

  // The "Talk to your Mac" menu-bar item's Settings: the Agent page, where its group lives.
  useEffect(() => host.computerControl.onOpenSettings(() => openSettings('agent')), [openSettings]);

  // A link into Settings (?settings=appearance&section=branding, captured in
  // web-main.tsx before login): open that page once, scrolled to that part.
  const [appearanceAnchor, setAppearanceAnchor] = useState(null);
  const clearAppearanceAnchor = useCallback(() => setAppearanceAnchor(null), []);
  useEffect(() => {
    const link = takeSettingsDeepLink();
    if (!link) return;
    setAppearanceAnchor(link.section);
    openSettings(link.page, 'link');
    // Once, on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Opens Connect Apps and Data with one connection's settings open (the side panel's Manage tools). */
  const openConnectionSettings = (connection) => {
    setConnectionToOpen({ engine: connection.engine, name: connection.name });
    // Factory's Connectors page when Factory shows, else Cowork's, as the Connectors link goes.
    openFactoryConnectors();
  };
  const navigate = (key) => {
    if (sidebarPopout) setNavPopoutOpen(false);
    // Compatibility for any stale internal entry point while the dedicated
    // workspace switch replaces Code as an ordinary navigation row.
    if (key === 'code') {
      openCode();
      return;
    }
    if (key === 'settings' || key.startsWith('settings:')) {
      // Targeted (settings:backend) opens that section; a bare `settings`
      // opens the mobile section list (null) / desktop's last section.
      openSettings(key.includes(':') ? key.split(':')[1] : null, 'nav');
      return;
    }
    if (key === 'projects') {
      // Clicking "Projects" in the sidebar should always land on the grid of
      // all projects, not the previously-selected project's detail. Clearing
      // here (not in enterRoute) keeps the chat-header crumb path — which
      // routes through onOpenProject and sets selectedProject AFTER routing —
      // unaffected.
      setSelectedProject(null);
    }
    setWorkspaceMode('cowork');
    // Flip route state; the URL bridge mirrors it and the route element's
    // enterRoute() (re)fetches that view's data.
    setRoute(key);
  };
  /* An Anton agent's artifact link on Factory's Agents list: Cowork's
     Artifacts view, with that artifact open in its viewer as a click on its
     card opens it. The route's state carries the ask with the link's own card
     (RoutedArtifactsView), which the viewer shows while the app's list lacks
     it, such as an artifact older than the list's newest cards. Entering the
     route reads the artifact list again; a view already on it reads it here,
     so an artifact made since its last read opens from the list too. */
  const openFactoryArtifact = (artifact) => {
    if (sidebarPopout) setNavPopoutOpen(false);
    setWorkspaceMode('cowork');
    routerRef.current.navigate('/artifacts', { state: { openArtifact: { path: artifact.path, artifact } } });
    if (route === 'artifacts') reloadArtifacts();
  };
  // Whether a coordinator's page can show this project: Cowork runs it.
  const canRunProjectId = (id) => runnableProjects.some((project) => project.id === id);
  // The project Factory's views open on (factorySourceProject): the open
  // work item's or agent's, else the route's own, else the user's last pick
  // in Factory, else the Code task's, the Cowork task's or Cowork's project.
  const factoryPickedProjectId = useFactoryProject(codeSkillScopeKey);
  const factoryOnScreenProjectId = () => {
    const itemProject = factoryItemId && factoryInbox.latest.find(({ item }) => item.id === factoryItemId)?.item.project_id;
    if (itemProject) return itemProject;
    if (workspaceTabs.route?.kind !== 'agent') return null;
    const session = factoryInbox.load.snapshot?.sessions.find(row => row.session_id === workspaceTabs.route.id);
    const workItemId = workspaceItems.receipts.get(workspaceTabs.route.id)?.workItemId;
    return session?.project_id ?? factoryInbox.latest.find(({ item }) => item.id === workItemId)?.item.project_id ?? null;
  };
  const coworkSourceProjectId = () => {
    if (leftForFactory === 'code') return codingSessions.find((session) => session.id === activeCodingSessionId)?.project_id;
    if (route === 'task') return currentTask?.projectId ?? currentTaskProject?.id ?? resolveTaskProject(currentTask, runnableProjects)?.id;
    return selectedProject?.id;
  };
  const factorySourceProjectId = () => factorySourceProject({
    onScreen: factoryOnScreenProjectId(),
    route: workspaceTabs.route?.kind !== 'library' && workspaceTabs.route?.kind !== 'start' ? workspaceTabs.route?.projectId : null,
    picked: factoryPickedProjectId,
    cowork: coworkSourceProjectId,
  }, canRunProjectId);
  // The window's project, which the side bar's switcher names and the lists
  // show alone: the user's pick in Factory, else Cowork mode's project, else
  // the default project, while Cowork can run it.
  const windowSourceProjectId = factorySourceProject({ picked: factoryPickedProjectId, cowork: coworkSourceProjectId }, canRunProjectId);
  const factoryWindowProjectId = windowSourceProjectId && canRunProjectId(windowSourceProjectId) ? windowSourceProjectId
    : findDefaultProject(runnableProjects)?.id ?? null;
  const factoryWindowProject = runnableProjects.find((project) => project.id === factoryWindowProjectId) ?? null;
  // A work item, an agent or a coordinator from another project, opened by a
  // link, a notification or ⌘K, switches the window to its project, so the
  // switcher names what shows and the lists list it.
  const factoryFollowProjectId = effectiveWorkspaceMode === 'factory'
    ? factoryOnScreenProjectId() ?? (workspaceTabs.route?.kind === 'coordinator' ? workspaceTabs.route.projectId ?? null : null)
    : null;
  const factoryFollows = factoryFollowProjectId !== null && factoryFollowProjectId !== factoryWindowProjectId && canRunProjectId(factoryFollowProjectId);
  useEffect(() => {
    if (factoryFollows) pickFactoryProject(codeSkillScopeKey, factoryFollowProjectId, { source: 'follow' });
  }, [factoryFollows, factoryFollowProjectId, codeSkillScopeKey]);
  // The project on screen, where New terminal opens (projectOnScreen).
  const factoryProjectIdOnScreen = effectiveWorkspaceMode === 'factory' ? factorySourceProjectId() ?? null : null;
  const codeSessionOnScreen = effectiveWorkspaceMode === 'code' && !codeNewTask && !codeManagementRoute
    ? codingSessions.find((session) => session.id === activeCodingSessionId) ?? null
    : null;
  const terminalProject = useMemo(() => projectOnScreen({
    mode: effectiveWorkspaceMode,
    codeSession: codeSessionOnScreen,
    factoryProjectId: factoryProjectIdOnScreen,
    taskProject: route === 'task' && currentTask ? currentTaskProject : null,
    projects: runnableProjects,
    selected: runnableSelectedProject,
  }), [effectiveWorkspaceMode, codeSessionOnScreen, factoryProjectIdOnScreen, route, currentTask, currentTaskProject, runnableProjects, runnableSelectedProject]);
  const startFactoryWork = () => {
    if (sidebarPopout) setNavPopoutOpen(false);
    setStartFocus({});
    workspaceTabs.open({ kind: 'start', projectId: factorySourceProjectId() ?? undefined });
  };
  // A click on Factory opens New work item in the first tab, over the saved
  // tabs once they load (useWorkspaceTabs replays it). A relaunch into Factory
  // and a notification keep their own place, so they only change the mode. The
  // switch ignores a click on the workspace it already shows.
  const enterFactory = () => {
    changeWorkspace('factory');
    startFactoryWork();
  };
  // New work item on screen from a pick made while the native account identity
  // was loading goes with that pick to the first resolved store, in front of
  // its saved tabs. A view the user opened after it does not.
  const pickedStart = localWorkspaceMode === 'factory' && workspaceTabs.route.kind === 'start';
  const startBeforeScope = useRef({ scope: codeSkillScopeKey, pickedStart });
  const reopenStart = useEffectEvent(() => {
    workspaceTabs.open({ kind: 'start', projectId: factorySourceProjectId() ?? undefined });
  });
  useLayoutEffect(() => {
    const before = startBeforeScope.current;
    startBeforeScope.current = { scope: codeSkillScopeKey, pickedStart };
    if (before.scope === 'signed-out' && codeSkillScopeKey !== 'signed-out' && before.pickedStart) reopenStart();
  }, [codeSkillScopeKey, pickedStart]);
  // "Update it with an agent" and a tray's start line open the Start view on
  // their project, and only that view's box gets the opening.
  const openStartTab = (projectId, opening) => {
    setStartUpdate({ store: codeSkillScopeKey, opening });
    workspaceTabs.open({ kind: 'start', projectId });
  };
  usePageUpdateStart(codeSkillScopeKey, openStartTab);
  // Cmd/Ctrl+N follows the workspace on screen while preserving the latest
  // Cowork new-task closure (which captures fresh setRoute/setTasks).
  useEffect(() => {
    newTaskRef.current = effectiveWorkspaceMode === 'code'
      ? openNewCodingTask
      : effectiveWorkspaceMode === 'factory' ? startFactoryWork : newTask;
  });
  // Factory's side bar opens its views in Factory's first tab, never through
  // navigate(), which would return the window to Cowork.
  const openFactoryView = (view) => {
    if (sidebarPopout) setNavPopoutOpen(false);
    if (view === 'connectors') setConnectorsClicked(true);
    if (view === 'inbox') factoryInbox.showList();
    else workspaceTabs.open({ kind: view, projectId: view === 'library' ? factorySourceProjectId() ?? undefined : undefined });
  };
  // Factory's Coordinator row opens the coordinator of the window's project,
  // which the side bar's switcher names.
  const coordinatorProjectId = factoryWindowProjectId;
  // While that coordinator waits on the user, the row shows its dot and opens
  // its Chat. A coordinator that waits in another project counts on the
  // switcher instead. With no project open, the window shows every project,
  // and the row opens whichever coordinator waits.
  const waitingCoordinatorProjectId = waitingCoordinatorProject(factoryInbox.load.snapshot,
    (projectId) => (factoryWindowProjectId === null || projectId === factoryWindowProjectId) && canRunProjectId(projectId), factoryWindowProjectId);
  const coordinatorToDelete = pendingDeleteProject?.id
    && coordinatorOf(factoryInbox.load.snapshot?.sessions ?? [], pendingDeleteProject.id);
  const deleteStopsCoordinator = !!coordinatorToDelete && !['stopped', 'ended'].includes(coordinatorToDelete.group);
  const openFactoryCoordinator = () => {
    if (sidebarPopout) setNavPopoutOpen(false);
    if (waitingCoordinatorProjectId) workspaceTabs.open({ kind: 'coordinator', projectId: waitingCoordinatorProjectId, section: 'chat' });
    else if (coordinatorProjectId) workspaceTabs.open({ kind: 'coordinator', projectId: coordinatorProjectId });
  };
  /* Factory's Project settings and Start box open Factory's own Connectors
     page while Factory is on screen, and Cowork's from Settings over another
     workspace. Skills open on Cowork's page. Both close Settings on the way as
     openFactoryProject does. A skill's read-only view names the
     skill, and the Skills page opens on it, with its Adapt dialog when the
     view's Adapt asked. */
  const openFactoryConnectors = () => {
    setSettingsOpen(false);
    if (effectiveWorkspaceMode === 'factory') openFactoryView('connectors');
    else navigate('customize');
  };
  const openFactorySkills = (label, options) => {
    setSettingsOpen(false);
    requestSkillsLibrarySkill(label, options);
    navigate('skills');
  };
  /* Factory's skill view draws only while Settings is closed and Factory
     shows, so a skill opened from Settings' Kinds of work closes Settings
     and brings Factory forward first (FactoryProjectSettingsProvider's
     opener calls this). */
  const showFactoryForSkill = () => {
    setSettingsOpen(false);
    changeWorkspace('factory');
  };


  // URL → state sync for the route elements. enterRoute is the single place a
  // view's entry data is (re)fetched, so in-app nav / deep link / refresh /
  // Back-Forward all run the same path.
  const enterHome = useCallback(() => {
    setRoute('home');
    setConversationError(null);
    projectDetailTokenRef.current.leave(); // supersede any in-flight detail resolve
    setProjectDetailPending(null);
  }, []);

  const enterRoute = useCallback((key) => {
    setRoute(key);
    setConversationError(null);
    projectDetailTokenRef.current.leave(); // supersede any in-flight detail resolve
    setProjectDetailPending(null); // leaving a detail route (or landing on the grid)
    if (key === 'artifacts') {
      reloadArtifacts();
    } else if (key === 'projects') {
      // Bare `/projects` is the grid — clear the selection so a Back from
      // `/projects/:id` doesn't render stale detail (detail = enterProjectDetail).
      setSelectedProject(null);
      fetchProjects().then((data) => { if (Array.isArray(data)) setProjects(data); });
    } else if (key === 'scheduled') {
      refreshSchedules().catch(() => {});
    }
  }, [refreshSchedules, reloadArtifacts]);

  // Detail routes → state (v1). No single-resource loader: resolve the entity
  // client-side from the fetched list, so refresh / deep-link restore the
  // selection with no server change.
  // Returns a promise resolving to `false` when the id isn't in the list (the
  // route element then replaces the dead URL with `/projects`), else truthy.
  const enterProjectDetail = useCallback((projectId) => {
    setRoute('projects');
    setConversationError(null);
    // Resolving this id: render the grid (not a stale project) until it settles.
    setProjectDetailPending(projectId);
    const reqId = projectDetailTokenRef.current.begin();
    return fetchProjects().then((data) => {
      if (!projectDetailTokenRef.current.isCurrent(reqId)) return true; // superseded — a newer id owns pending, or we left detail
      if (!Array.isArray(data)) { setProjectDetailPending(null); return true; }
      setProjects(data);
      const found = data.find((p) => p.id === projectId || p.name === projectId);
      if (found) { setProjectDetailPending(null); setSelectedProject(found); return true; }
      // Confirmed missing: keep `pending` set (stays on the grid) — the route
      // element replaces the URL with `/projects`, whose enterRoute clears it.
      return false;
    }).catch(() => {
      if (projectDetailTokenRef.current.isCurrent(reqId)) setProjectDetailPending(null);
      return true; // transient failure → keep the URL, don't bounce
    });
  }, []);

  const enterScheduleDetail = useCallback((scheduleId) => {
    setRoute('schedule-detail');
    setSelectedScheduleId(scheduleId);
    setConversationError(null);
    refreshSchedules().catch(() => {});
  }, [refreshSchedules]);

  const handleAttachFiles = (files) => {
    const { allowed, refused } = splitRefusedUploads(files);
    if (refused.length) toastManager.add({ type: 'danger', title: refusedUploadsSentence(refused) });
    const list = localFileAttachments(allowed);
    setComposerAttachments((prev) => [...prev, ...list]);
    // The composer numbers the images among these (lib/imageRefs).
    return list;
  };

  // Mutes for a chat that does not exist yet (Home, Projects).
  const handleComposerConnectorMute = useCallback((connector, useInChat) => {
    setComposerDisabledConnections((prev) => toggleConnectionMute(prev, connector, useInChat));
  }, []);

  // A chat's mutes live only on its record: its composer shows them, and every
  // send to it (typed, queued, from Live Artifacts) reads them from there.
  const handleTaskConnectorMute = useCallback((taskId, connector, useInChat) => {
    setTasks((prev) => {
      const i = prev.findIndex((t) => t.id === taskId);
      if (i === -1) return prev;
      const next = toggleConnectionMute(prev[i].disabledConnections, connector, useInChat);
      if (next === prev[i].disabledConnections) return prev;
      const copy = prev.slice();
      copy[i] = { ...prev[i], disabledConnections: next };
      return copy;
    });
  }, []);

  /* The + menu shows a Browser switch only where this deployment offers the
     browser (GET /browse/status answers `available: true`, never on a
     self-hosted stack) and while it is on in Settings (on by default). Off
     there, no task gets it, so no switch (lib/browserSwitch). */
  // Off unless the person turned it on in Settings (Beta).
  const browserOnInSettings = settings.browserEnabled === true;
  /* Asked again when a saved setting changes what picks the browser's steps:
     the provider, the Jev switch, the organization's own decision model. */
  const browseAvailable = useBrowseAvailable(
    `${health.status}:${inAppBrowserRegistered}:${settings.planningProvider}:${settings.jevDecisionsEnabled}:${settings.decisionModelUrl}:${settings.decisionModelApiKey}`,
  );
  const browserSwitchShown = showsBrowserSwitch({
    browserOnInSettings, browseAvailable, webWithoutMindsHub: host.isWeb && !llmViaMindsHub(settings),
  });
  const composerBrowserSwitch = browserSwitchShown
    ? { on: !composerBrowserOff, onChange: (on) => setComposerBrowserOff(!on), agentLabel }
    : null;

  // The + menu's Browser switch for one task (ENG-3188): on its record, which
  // every send to it reads, and on this device so it survives a reload.
  const handleTaskBrowserSwitch = useCallback((taskId, on) => {
    if (!taskId) return;
    rememberTaskBrowser(taskId, !on);
    setTasks((prev) => prev.map((t) => (t.id === taskId ? { ...t, browserOff: !on } : t)));
  }, []);

  const handleRemoveAttachment = async (id) => {
    const target = composerAttachments.find((a) => a.id === id);
    setComposerAttachments((prev) => prev.filter((attachment) => attachment.id !== id));
    if (target?.pendingFile || isReferenceOnlyAttachment(target)) return;
    try {
      await deleteAttachment(id);
    } catch {
      // The UI has already removed the pending attachment; stale server cleanup is harmless here.
    }
  };

  // Authoritative provider-readiness check, run right before a send.
  // We can't trust the in-memory `health` here: it's fetched at boot
  // and on focus, so right after a fresh sign-in (especially a free
  // account that lands without a key) it can still read stale —
  // config_ready=true from the previous user, or undefined before the
  // first fetch lands. Either way the old gate (`config_ready !== false`)
  // would pass and we'd start a turn against a missing/foreign key,
  // which is exactly the "it does operations then shows the upgrade
  // card" bug. Re-fetch /health synchronously so the provider-required
  // card shows immediately, before any operation runs. Falls back to
  // the cached value only if the live fetch fails.
  const ensureProviderReady = useCallback(async () => {
    try {
      const fresh = await fetchHealth();
      if (fresh && typeof fresh === 'object') {
        // Main's pushed state, where there is one, says whether the backend runs.
        if (!host.pushesServerState) setServerOnline(fresh.status === 'ok');
        // fetchHealth resolves offline on a timeout or network failure. It
        // has no readiness answer, so preserve the last config we received.
        if (fresh.status === 'offline') return health?.config_ready !== false;
        setHealth(fresh);
        return fresh.config_ready !== false;
      }
    } catch {
      // Network blip — fall through to the cached value.
    }
    return health?.config_ready !== false;
  }, [health, setServerOnline]);

  // Coding mode (MVP, ENG-1656 follow-up): the task never goes through
  // anton/`/responses` — it's recorded (harness/model) via a direct
  // conversation-create call, then ChatView renders a live embedded
  // terminal (CodingTerminal) for it instead of the normal chat transcript,
  // running `claude` in a real PTY cwd'd to the project folder. Thrown
  // errors here surface through the composer's existing inline error UI
  // (same as any other send failure) — no separate toast plumbing needed.
  const launchCodingModeTask = async (text, meta) => {
    let generalProject = findDefaultProject(runnableProjects);
    const effectiveProject = meta?.project || (canRunProject(selectedProject) ? selectedProject : null) || generalProject;
    if (!canRunProject(effectiveProject)) throw new Error(tApp('tasks.ownerOnly'));
    if (!effectiveProject?.path) {
      throw new Error(tApp('codeMode.needFolder'));
    }
    // Claude Code runs one fixed model, so Model Router and router models (`auto`) can't launch it.
    const routerMeta = { routerModels: settings.routerModels, modelProviders: settings.modelProviders };
    if (!isClaudeCodeModel(meta.model, routerMeta)) {
      throw new Error(tApp('codeMode.needModel'));
    }
    let authToken;
    try {
      authToken = await revealInferenceKey();
    } catch (err) {
      // Signed in, but the organization's turn key isn't minted yet.
      if (err?.code === 'turn_key_unavailable') throw new Error(tApp('codeMode.noTurnKey'), { cause: err });
      throw err;
    }
    if (!authToken) {
      throw new Error(tApp('codeMode.noKey'));
    }
    const conversation = await createConversation({
      project: effectiveProject.name,
      projectId: effectiveProject.id,
      topic: text.length > 60 ? text.slice(0, 57) + '…' : text,
      harness: meta.harness,
      model: meta.model,
    });
    const taskId = conversation?.id;
    if (!taskId) {
      throw new Error(tApp('codeMode.createFailed'));
    }
    setTasks((prev) => [{
      id: taskId,
      title: text.length > 60 ? text.slice(0, 57) + '…' : text,
      subtitle: tApp('common.justNow'),
      status: 'idle',
      messages: [{ role: 'user', content: text, attachments: [] }],
      projectName: effectiveProject.name,
      projectId: effectiveProject.id,
      projectPath: effectiveProject.path,
      harness: meta.harness,
      model: meta.model,
      attachments: [],
      disabledConnections: [],
      pinned: false,
      updatedAt: null,
      createdAt: null,
    }, ...prev]);
    setActiveTaskId(taskId);
    setRoute('task');
  };

  // Ensure the fallback `general` project exists and return it, or null if it
  // could not be found or created. Shared by the home and in-chat send paths so
  // the bootstrap dance (find-by-name → createProject → refetch) lives in one
  // place. Returns null rather than throwing so a caller can surface an
  // actionable error instead of sending against a project that isn't there.
  const ensureGeneralProject = async () => {
    const existing = findDefaultProject(runnableProjects);
    if (existing) return existing;
    try {
      await createProject('general');
      const fresh = await fetchProjects();
      if (Array.isArray(fresh)) setProjects(fresh);
      // createProject resolved, so `general` exists even if this refetch came
      // back stale — fall back to a name-only record so the caller adopts it.
      // Only desktop gets here: in MindsHub mode the built-in project always
      // exists, so findDefaultProject above already answered (ENG-5823).
      return findDefaultProject((fresh || []).filter(canRunProject)) || { name: 'general' };
    } catch (e) {
      diagnostic("renderer.cowork.App", "WARNING", "ensuregeneralproject_could_not_bootstrap_general_project", '[ensureGeneralProject] could not bootstrap general project', e);
      return null;
    }
  };

  // Send from the home screen — creates a new session
  /* The page the browser beside Home or a project shows, when it is a real
     page (not its blank start page): what a task sent from there is about.
     Its origin and path only: it goes into the task's context. */
  const carriedBrowserPage = () => {
    if (!offTaskBrowserOpen || !(route === 'home' || route === 'projects')) return '';
    // The whole address, so the task's browser reopens the same page (a
    // search keeps its query); prompts get only its origin and path.
    const raw = String(offTaskPageUrlRef.current || '');
    return pageOriginForContext(raw) && raw.length <= 4096 ? raw : '';
  };
  /* The new task's own browser opens at that page, and its view shows it;
     the off-task pane closes, since the task now holds the page. */
  const carryBrowserInto = async (taskId, url) => {
    closeOffTaskBrowser();
    try {
      let sessionId;
      if (host.isWeb) {
        sessionId = (await openBrowserAt(taskId, url))?.session_id;
      } else {
        sessionId = await desktopTaskSession(taskId);
        await host.inAppBrowser.open(sessionId, url);
      }
      if (sessionId) setBrowserRequest({ taskId, sessionId, at: Date.now() });
    } catch {
      // The task still knows the page; the agent opens it itself.
    }
  };

  const carriedPageRef = useRef(null);
  carriedPageRef.current = carriedBrowserPage;

  // `meta.docRequest` is a request sent from elsewhere ("Edit with agent"
  // from the library), naming the doc it is about.
  const handleSendFromHome = async (text, meta) => {
    if (!canRunProject(meta?.project) || (route === 'projects' && !meta?.project && !canRunProject(selectedProject))) {
      throw new Error(tApp('tasks.ownerOnly'));
    }
    if (meta?.harness === 'claude-code') {
      return launchCodingModeTask(text, meta);
    }
    // Every new conversation starts here, so in the operator picker's default
    // mode the next one starts on the operator's model again. This send still
    // reads the pick it rendered with.
    if (pickerMode === 'default') setSelectedModel(MODEL_ROUTER);
    // Preflight: no provider configured → render an action card task
    // instead of routing through anton's LLM path.
    if (!(await ensureProviderReady())) {
      // Sent from a page that stays on screen (meta.background): no chat
      // opens to show the card, so the caller reports the refusal.
      if (meta?.background) return false;
      // A caller that keeps something beside this chat (a doc) names the
      // placeholder's id ahead, so it finds the chat this makes.
      const taskId = meta?.placeholderId || `tmp-${Date.now()}`;
      const generalFallback = findDefaultProject(runnableProjects);
      const requestedProject = meta?.project || (canRunProject(selectedProject) ? selectedProject : null);
      const effectiveProjectName = requestedProject?.name || generalFallback?.name || 'general';
      const effectiveProjectId = (requestedProject ? requestedProject.id : generalFallback?.id) || null;
      const effectiveProjectPath = requestedProject?.path
        || generalFallback?.path
        || null;
      setTasks((prev) => [{
        id: taskId,
        title: meta?.title || (text.length > 60 ? text.slice(0, 57) + '…' : text),
        subtitle: tApp('common.justNow'),
        status: 'idle',
        messages: [
          // `_unsent`: never reached the server, so hydration drops it.
          { role: 'user', content: text, attachments: [], _unsent: true },
          { role: 'provider_required' },
        ],
        projectPath: effectiveProjectPath,
        projectName: effectiveProjectName,
        projectId: effectiveProjectId,
        model: selectedModel?.id ?? null,
        reasoningEffort: selectedEffort ?? null,
        attachments: [],
        disabledConnections: [],
        updatedAt: new Date().toISOString(),
      }, ...prev]);
      setActiveTaskId(taskId);
      setRoute('task');
      // Nothing was sent, so the drafted files stay.
      return false;
    }

    // Orphan fallback: if the user hasn't picked a project, route the
    // task into "general" (server provisions it on startup). If for
    // any reason it isn't in the projects list yet (e.g. an upgrade
    // from a build that didn't auto-create it), bootstrap it now.
    let generalProject = findDefaultProject(runnableProjects);
    const requestedProject = meta?.project || (canRunProject(selectedProject) ? selectedProject : null);
    if (!requestedProject && !generalProject) {
      generalProject = await ensureGeneralProject();
    }
    const effectiveProjectName = requestedProject?.name || generalProject?.name || 'general';
    const effectiveProjectId = (requestedProject ? requestedProject.id : generalProject?.id) || null;
    const effectiveProjectPath = requestedProject?.path || generalProject?.path || null;

    // A caller that is not the composer (the artifact viewer) passes its own
    // mutes and attachments, and leaves the composer's draft alone.
    const disabledForSend = normalizeComposerDisabledConnections(
      meta?.disabledConnections ?? composerDisabledConnections,
    );
    // Only the composer's own switch: the browser is off only when switched off.
    const browserOffForSend = newTaskBrowserOff({ callerBrowserOff: meta?.browserOff, browserOnInSettings, composerBrowserOff });

    // Only the composer's own sends carry its drafted files; other callers
    // (connect buttons, the sidebar) must not pick up a draft left on Home.
    const rawComposer = meta?.attachments ?? (meta?.fromComposer ? composerAttachments : []);
    const hasPendingFiles = rawComposer.some(isPendingFileAttachment);
    const suppliedConversationId = meta?.conversationId || null;
    // The browser open beside Home or the project on a page: the task is
    // about it, and its own browser opens there, so it needs its real id now.
    const carried = carriedPageFor(meta, carriedBrowserPage);
    const taskId = suppliedConversationId
      || (hasPendingFiles || carried ? allocateConversationId() : `tmp-${Date.now()}`);
    // Flag the not-yet-persisted id so the route loader renders from local
    // state instead of 404ing home.
    markOptimisticConversation(taskId);

    const { merged: sendingAttachments, attachmentIds, reference } = await resolveComposerAttachmentsForSend(
      effectiveProjectName,
      hasPendingFiles ? taskId : null,
      rawComposer,
    );
    const notionTexts = await loadNotionPageTexts(reference);
    const sendText = [
      text,
      reference.length ? describeReferenceAttachments(reference, notionTexts) : '',
      carried ? describeOpenBrowserPage(pageOriginForContext(carried)) : '',
    ].filter(Boolean).join('\n\n');
    if (carried) void carryBrowserInto(taskId, carried);
    // A chat started in the background leaves the composer as it was.
    if (meta?.fromComposer && !meta?.background) clearSentComposerAttachments(rawComposer);
    // A new conversation has no doc view yet: this is just the request's.
    const docContext = takeDocContext(taskId, meta?.docRequest);

    // Two-phase send so the new-task experience matches the in-chat
    // send. Previously we shipped the user message + placeholder in the
    // very same frame as the route change, which meant the activity
    // placeholder (filtered out of the chat scroll, only visible in the
    // rail) flashed in then vanished as soon as the first stream event
    // replaced it with a still-empty `_streaming` row. Now:
    //   1. Create an EMPTY task shell + route to it. ChatView mounts
    //      cleanly with no messages.
    //   2. On the next animation frame (after the chat view commits),
    //      add the user message + thinking placeholder, then kick the
    //      stream. From that point the flow is identical to
    //      handleSendInTask.
    const newT = {
      id: taskId,
      title: meta?.title || (text.length > 60 ? text.slice(0, 57) + '…' : text),
      subtitle: tApp('common.justNow'),
      status: 'active',
      messages: [],
      // Locally created: nothing is fetching history for it, because it has
      // none yet. Without an explicit status here the conversation LIST
      // fetch's 'loading' placeholder is adopted on the next background
      // refresh and the loading gate covers a working chat with a spinner
      // that nothing ever resolves.
      messagesStatus: 'loaded',
      projectPath: effectiveProjectPath,
      projectName: effectiveProjectName,
      projectId: effectiveProjectId,
      model: selectedModel?.id ?? null,
      reasoningEffort: selectedEffort ?? null,
      // The composer's harness pick — Anton here;
      // 'claude-code' never reaches this function (the top
      // of handleSendFromHome routes it to launchCodingModeTask instead).
      harness: meta?.harness || null,
      attachments: sendingAttachments,
      disabledConnections: disabledForSend,
      browserOff: browserOffForSend,
      // Stamp a client-side timestamp so the Sidebar's sort-by-
      // updatedAt sees this task as the freshest. Without it, brand-
      // new tasks would sort to the bottom (no updatedAt) until the
      // server's first response back-fills the field.
      updatedAt: new Date().toISOString(),
    };
    setTasks((prev) => [newT, ...prev]);
    // meta.background: the chat starts without being shown; the page that
    // sent it (the artifact viewer, ENG-4560) stays on screen and reads the
    // turn from `tasks`.
    if (!meta?.background) {
      setActiveTaskId(taskId);
      setRoute('task');
    }
    // Also offer for tasks sent without typing in the home composer.
    offerMobileTaskNotifications();

    let resolvedId = taskId;
    let retitled = false;
    /*
     * Server mints the canonical id on `response.created` for tmp- tasks.
     * adoptServerId renames the task, which is the id Stop cancels, and
     * moves activeStreamingTaskIdRef and the stream record with it.
     */
    const adoptServerId = (sid) => {
      if (!sid || sid === resolvedId) return;
      const previousId = resolvedId;
      resolvedId = sid;
      // The tmp- id was never stored; the task's real one is.
      if (browserOffForSend) rememberTaskBrowser(sid, true);
      // Carry over a reply the user started typing under the tmp- id.
      moveDraft(previousId, sid);
      // The canonical id isn't loadable yet either — keep the loader off it.
      markOptimisticConversation(sid);
      setTasks((prev) => prev.map((t) => (
        t.id === previousId || t.id === taskId ? { ...t, id: sid, renamedFrom: t.id } : t
      )));
      if (activeStreamingTaskIdRef.current === previousId) {
        activeStreamingTaskIdRef.current = sid;
      }
      if (settingUpRef.current.delete(previousId)) settingUpRef.current.add(sid);
      rekeyStream(previousId, sid);
      clearInFlight(previousId);
      markInFlight(sid);
      setActiveTaskId((curr) => (curr === previousId ? sid : curr));
      migrateQueuedMessages([previousId, taskId], sid);
    };
    // Adapter state — folded by every raw SSE event so the streaming
    // message can carry structured ThinkingStep[] for the UI.
    let streamState = initialStreamState();

    const flushStreamingMessage = () => {
      if (!isCurrentStream(resolvedId, sessionCtrl)) return;
      setTasks((prev) => prev.map((t) => {
        if (t.id !== resolvedId && t.id !== taskId) return t;
        const msgs = removeThinkingPlaceholder(stripStreaming(t.messages));
        return { ...t, messages: [...msgs, {
          role: '_streaming',
          content: answerBody(streamState),
          _roundText: roundText(streamState),
          steps: streamState.steps,
          currentThought: streamState.currentThought,
          firstTake: visibleFirstTake(streamState.firstTake),
          webSources: streamState.webSources,
          webSearching: streamState.webSearching,
          stepSources: streamState.stepSources,
          startedAt: streamState.startedAt,
          streamStatus: streamState.status,
          harness: streamState.harness,
        }] };
      }));
    };

    // Phase 2 — runs after ChatView has mounted with the empty task.
    // Append the user message + thinking placeholder, then start the
    // stream. Two RAFs give React a guaranteed paint between phases
    // (one to commit the route+task, one to commit the empty mount).
    let sessionCtrl = null;
    const streamFlush = frameScheduler(() => flushSync(flushStreamingMessage));
    const startConversation = () => {
      setTasks((prev) => prev.map((t) =>
        t.id === taskId
          ? {
              ...t,
              messages: withThinkingPlaceholder(
                [{
                  role: 'user', content: text, attachments: sendingAttachments, ...(docContext ? { docContext } : {}), ...(meta?.output ? { output: meta.output } : {}),
                  ...(meta?.origin === 'voice' ? { origin: 'voice' } : {}),
                }],
                // New-task path: the placeholder phase is genuinely
                // "spinning up the conversation" — anton-core has to
                // boot the LLM session, attach memories, etc. — so
                // calling it "Creating task…" is more truthful than
                // "Thinking…". The reply path (handleSendInTask)
                // uses the default label since the session is
                // already warm by then.
                { label: tApp('tasks.creating') },
              ),
            }
          : t,
      ));
      sessionCtrl = streamNewSessionFn();
      activeStreamCtrlRef.current = sessionCtrl;
      registerStream(taskId, sessionCtrl);
      // Tag which task is mid-flight so reconcileTaskMessages can
      // tell legitimate running indicators from zombies on reload.
      reserveStreamSlot(taskId);
      markInFlight(taskId);
    };
    // Before the session-start event, which clears the console attribution this reads.
    trackNewTaskMessageSent({ text, attachments: sendingAttachments.length, start: classifyStart(text), taskMode: meta?.taskMode, startVia: meta?.startVia });
    trackAgentSessionStarted({ exampleId: meta?.entryExampleId });
    trackFirstQuery();
    const streamNewSessionFn = () => streamNewSession(sendText, {
      conversationId: suppliedConversationId || (hasPendingFiles || carried ? taskId : undefined),
      projectName: effectiveProjectName,
      projectId: effectiveProjectId,
      projectPath: effectiveProjectPath,
      model: sendableModelId(selectedModel?.id),
      reasoningEffort: selectedEffort || null,
      harness: meta?.harness,
      attachmentIds,
      disabledConnections: disabledForSend,
      browserOff: browserOffForSend,
      // A turn the voice call hands Anton while it is "Talk to your Mac": he may control the Mac.
      computer: meta?.computer === true,
      output: meta?.output,
      docContext,
      origin: meta?.origin,
      onEvent(ev) {
        if (!isCurrentStream(resolvedId, sessionCtrl)) return;
        const sid = ev?.conversation_id || ev?.response?.conversation_id;
        if (sid) adoptServerId(sid);
        // The server titles a new chat from its first message; a caller's own
        // title replaces that once the chat exists.
        if (sid && meta?.title && !retitled) {
          retitled = true;
          void retitleNewChat(sid, text, meta.title);
        }
        // A preview check is answered here and left out of the steps.
        handleArtifactCheckEvent(ev);
        streamState = reduceStream(streamState, ev);
        stampUserMessageIdOnTasks([resolvedId, taskId], streamState.userMessageId);
        updateLiveStepsAndDrainQueue([resolvedId, taskId], streamState.steps);
        /*
         * Record the open scratchpad cell on this stream's record so Stop
         * can cancel anton's current cell, not just abort our stream.
         */
        const open = streamState.steps.find((s) => s.status === 'in_progress' && s._isScratchpad);
        if (open?._scratchpadTabId) {
          setStreamPad(resolvedId || taskId, open._scratchpadTabId);
        }
        streamFlush.request();
      },
      onProgress(event, sid) {
        if (!isCurrentStream(resolvedId, sessionCtrl)) return;
        if (sid) adoptServerId(sid);
        // Intentionally a no-op for messages: every `response.in_progress`
        // event already passed through onEvent → flushStreamingMessage,
        // which is the source of truth for the streaming row + steps.
      },
      onToolResult(event, sid) {
        if (sid) adoptServerId(sid);
        // See onProgress comment — same reasoning. The adapter (via
        // onEvent) captures scratchpad results into the steps array.
      },
      onDone(sid) {
        streamFlush.flushPending();
        const superseded = !isCurrentStream(resolvedId, sessionCtrl);
        releaseStream(resolvedId, sessionCtrl);
        if (superseded) return;
        if (activeStreamCtrlRef.current === sessionCtrl) activeStreamCtrlRef.current = null;
        releaseSlotClaim(resolvedId, taskId, sid);
        const finalId = sid || resolvedId;
        // Turn done → conversation persisted; drop the optimistic flag so a
        // later revisit hydrates fresh instead of replaying this snapshot.
        clearOptimisticConversation(finalId);
        // If onDone supplies the first server id, the row still has its
        // temporary id until the rename below.
        markTurnEnded(resolvedId);
        if (finalId !== resolvedId) clearInFlight(finalId);
        if (resolvedId !== taskId) clearInFlight(taskId);
        releaseLiveSteps([finalId, taskId]);
        // Text still being written when the stream ended is the answer.
        streamState = settleRound(streamState);
        const finalContent = answerBody(streamState);
        const finalSteps = streamState.steps;
        const finalStartedAt = streamState.startedAt;
        const finalEndedAt = liveTurnEndedAt(streamState.endedAt);
        const finalHarness = streamState.harness;
        /* The figures' offsets index the answer the server saved, which keeps
           narration this message dropped before a tool call. */
        const finalFigureSources = rebaseFigureSources(streamState.figureSources, streamState.answerText, finalContent, streamState.bodyTextMap);
        // The persisted row's real id, off response.completed/
        // failed — absent for an empty turn (nothing persisted).
        const finalAssistantMessageId = streamState.assistantMessageId;
        const finalIncompleteReason = streamState.incompleteReason;
        // A completed turn (status 'done') is a real answer. Its text is never
        // read as a provider error: answers can quote those strings, and real
        // provider failures arrive as response.failed. A reconnect that saw no
        // completion records nothing.
        fireFirstResponse(classifyFirstResponse({
          completed: streamState.status === 'done' && finalIncompleteReason !== 'user_stopped',
        }));
        setTasks((prev) => prev.map((t) => {
          if (t.id !== finalId && t.id !== resolvedId && t.id !== taskId) return t;
          // A first take still on screen as the turn ends folds away on the
          // finished message instead of vanishing with the live row (ENG-3554).
          const leavingTake = t.messages.find((m) => m.role === '_streaming')?.firstTake?.text || '';
          const msgs = markActivityDone(removeThinkingPlaceholder(stripStreaming(t.messages)));
          return finalContent || keepsTurnWithoutText(finalIncompleteReason, finalSteps)
            ? { ...t, id: finalId, renamedFrom: t.id, status: 'idle', messages: [...msgs, {
                role: 'assistant',
                content: finalContent,
                // Client-only: lets its steps fold shut instead of vanishing
                // when the live turn is swapped for this message (ENG-3554).
                _justFinishedAt: Date.now(),
                ...(leavingTake ? { _leavingTake: leavingTake } : {}),
                steps: finalSteps,
                startedAt: finalStartedAt,
                endedAt: finalEndedAt,
                harness: finalHarness,
                ...(finalFigureSources ? { figureSources: finalFigureSources } : {}),
                ...(streamState.servedModels ? { servedModels: streamState.servedModels } : {}),
                ...(streamState.webSources ? { webSources: streamState.webSources } : {}),
                ...(streamState.stepSources ? { stepSources: streamState.stepSources } : {}),
                ...(finalAssistantMessageId ? { id: finalAssistantMessageId } : {}),
                ...(finalIncompleteReason ? { incompleteReason: finalIncompleteReason } : {}),
              }] }
            : { ...t, id: finalId, renamedFrom: t.id, status: 'idle', messages: msgs };
        }));
        // Follow the rename only if this conversation is still on screen; the
        // person may have moved to another one while the answer ran.
        setActiveTaskId((curr) => (curr === resolvedId || curr === taskId ? finalId : curr));
        // Persist all step data (scratchpad cells, artifacts, timing)
        // so reopening the conversation restores the Thinking block,
        // inline artifact cards, and scratchpad tabs. Anton's own
        // history file doesn't carry step metadata, so this is a
        // sidecar in localStorage.
        if (finalContent) {
          persistTurnState(finalId, finalAssistantMessageId, finalSteps, finalStartedAt);
          // If the agent streamed a connect form, open the form modal
          // now (keyed to the resolved conversation id the panel reads).
          openStreamedForm(finalId, finalContent);
        }
        reportTurnDone([finalId, resolvedId, taskId], finalContent, finalId);
        reloadArtifactsAfterTurn();
        // This turn held the shared stream slot; drain anything queued
        // against any task while it ran (ENG-1378).
        drainNextQueuedMessage(finalId);
      },
      onError(message, event) {
        streamFlush.flushPending();
        const superseded = !isCurrentStream(resolvedId || taskId, sessionCtrl);
        releaseStream(resolvedId || taskId, sessionCtrl);
        if (superseded) return;
        releaseLiveSteps([resolvedId, taskId]);
        reportTurnEnd([resolvedId, taskId], { error: event?.code === 'cancelled' ? TURN_STOPPED : message });
        if (event?.code === 'cancelled') return;
        if (activeStreamCtrlRef.current === sessionCtrl) activeStreamCtrlRef.current = null;
        void (async () => {
          await handleStreamError([resolvedId, taskId], resolvedId, message, event);
          drainNextQueuedMessage(resolvedId);
        })();
      },
    });

    // Schedule phase 2 after ChatView has had a chance to mount and
    // paint with the empty task. Two RAFs is the safest pattern: the
    // first fires after React commits the route change; the second
    // fires after the browser has painted that commit. Only then do
    // we add the user message + thinking placeholder and start the
    // SSE stream — same shape as handleSendInTask from that point on.
    requestAnimationFrame(() => requestAnimationFrame(startConversation));
    return true;
  };

  // A task the app starts for the person (a connector button, an artifact
  // repair), so analytics can tell it from one they typed.
  const sendFromApp = (text, meta) => sendWithStartVia('app', () => handleSendFromHome(text, meta));

  // The home composer clears only once a send resolves, which can take ~10s
  // while attached Notion pages load, so a second Enter would open a second
  // chat with the same text. The Composer itself can't guard this: one
  // Composer serves every chat, and other chats must still queue meanwhile.
  const homeComposerSendingRef = useRef(false);
  const sendFromHomeComposer = async (text, meta) => {
    if (homeComposerSendingRef.current) return false;
    homeComposerSendingRef.current = true;
    try {
      return await handleSendFromHome(text, { ...meta, fromComposer: true });
    } finally {
      homeComposerSendingRef.current = false;
    }
  };

  // Send inside an existing task
  //
  // Answers `true` when the text is on its way — a stream started, or it was
  // queued behind the turn already running — and `false` when nothing was sent.
  // Same contract as handleSendFromHome, and the artifact viewer depends on it:
  // addressing a comment with the agent mints the repair record BEFORE sending
  // and cancels it on `false`. Without that answer a repair whose prompt never
  // left the composer sits `queued` forever, polling, showing "Agent is
  // thinking…" for a turn that will never run.
  const handleSendInTask = async (text, queuedAttachments = null, opts = {}) => {
    // opts.targetTask lets the queue drain re-send to a specific task the
    // user may not currently be viewing (ENG-1378); a fresh composer send
    // defaults to the task on screen. opts.output and opts.docRequest are
    // this message's doc choices (see enqueueMessage); a drained message
    // brings the doc context it was sent with as opts.docContext.
    // opts.onTurnEnd is called once this message's own turn is over (a doc's
    // "Edit with agent" unlocks the blocks it asked about then).
    const targetTask = opts.targetTask || currentTask;
    if (opts.onTurnEnd) {
      const { onTurnEnd, ...rest } = opts;
      return sendUntilTurnEnd({
        taskId: targetTask?.id, onTurnEnd, queueWatch: callQueueWatchRef.current,
        send: (onQueued, onStarting) => handleSendInTask(text, queuedAttachments, { ...rest, onQueued, onStarting }),
      });
    }
    if (!targetTask) return false;
    const targetProject = projects.find((project) => project.id === targetTask.projectId);
    if (targetProject && !canRunProject(targetProject)) return false;
    const id = targetTask.id;
    // The freshest record holds the chat's mutes (handleTaskConnectorMute),
    // whether the chat is on screen or not.
    const mutesForSend = opts.disabledConnections
      ?? (tasksRef.current.find((t) => t.id === id) || targetTask).disabledConnections;
    // Its Browser switch, read the same way (handleTaskBrowserSwitch).
    const browserOffForSend = !!(tasksRef.current.find((t) => t.id === id) || targetTask).browserOff;

    // Preflight: same gate as handleSendFromHome. Append the user's
    // turn + the action card and stop before any in-flight reservation.
    if (!(await ensureProviderReady())) {
      setTasks((prev) => prev.map((t) =>
        t.id === id
          ? {
              ...t,
              status: 'idle',
              updatedAt: new Date().toISOString(),
              messages: [
                ...t.messages,
                // `_unsent`: never reached the server, so hydration drops it.
                { role: 'user', content: text, attachments: [], _unsent: true },
                { role: 'provider_required' },
              ],
            }
          : t,
      ));
      // Nothing was sent, so the drafted files stay.
      return false;
    }

    // A pending question owns the composer: typed text is the answer, not a
    // new message. Queuing it instead would deadlock — the queue drains on
    // turn completion, and the turn cannot complete until this is answered.
    // A prompt that is not the user's reply (a repair from the artifact viewer)
    // must not become the answer; it queues behind the asking turn below.
    const answerOutcome = opts.skipPendingAnswer
      ? { action: 'send' }
      : await resolvePendingAnswer({
        steps: liveStepsRef.current[id],
        conversationId: id,
        text,
        submit: submitAnswer,
      });
    if (answerOutcome.action === 'consumed') {
      // The text became the answer — but `submitAnswer` sends `{text}` only, so
      // no file travelled with it. Clearing the staged attachments here would
      // destroy them: never uploaded, never sent, never mentioned. So leave
      // them staged for the next real message (a drained queued item's files
      // have no composer entry of their own, so put them back), and say out
      // loud that they did not go — silence is the failure this whole path
      // exists to prevent.
      const orphaned = queuedAttachments ?? composerAttachments;
      if (queuedAttachments != null && queuedAttachments.length > 0) {
        // Back to the drained task's own draft, not whichever one is on screen.
        const prev = getDraftAttachments(id);
        const have = new Set(prev.map((a) => a.id));
        const back = queuedAttachments.filter((a) => a && !have.has(a.id));
        if (back.length > 0) setDraftAttachments(id, [...prev, ...back]);
      }
      if (orphaned.length > 0) {
        toastManager.add({
          type: 'warning',
          title: tApp('attachments.notSent', { count: orphaned.length }),
        });
      }
      // The text became the answer to the agent's question, so it did not start
      // a turn of its own — a caller waiting on this prompt gets `false`.
      return false;
    }
    if (answerOutcome.action === 'fail' || answerOutcome.action === 'blocked') {
      // Two mechanisms, both already used in this file: a toast so the user
      // actually sees the failure, and a throw so Composer's handleSend keeps
      // the typed text instead of clearing it (it only clears after onSend
      // resolves). The interception stays armed — liveStepsRef is untouched —
      // so the retry goes to the same question.
      //
      // `blocked` (a select-only question) rides the same path on purpose: the
      // user's text must survive so they can copy it out, and nothing was sent.
      toastManager.add({ type: 'danger', title: answerOutcome.message });
      throw new Error(answerOutcome.message);
    }
    if (answerOutcome.release) {
      // The question is gone. Release the composer and fall through to the
      // normal send below, so the typed text becomes a message instead of
      // being silently dropped.
      //
      // Retire exactly the question that was answered, never the whole mirror:
      // a blanket clear would also drop a live sibling question's interception,
      // and nothing re-arms it while that sibling blocks the turn (see
      // retireQuestionFromSteps). retireLiveQuestion also rewrites every alias,
      // which a direct assignment to this one id would not.
      retireLiveQuestion(id, answerOutcome.questionId);
    }

    // The doc open beside this chat as it is now, taken for this message: it
    // goes with it, through the queue if a turn is running, and the passage
    // picked in it goes with this message only. Taken any later (as the queue
    // drains, say), it would be whatever the pane shows then, or nothing once
    // the person has moved to another chat.
    const docContext = opts.docContext !== undefined ? opts.docContext : takeDocContext(id, opts.docRequest);

    // Anton-core can't run two turns in parallel against the same
    // conversation, so if this task has a turn in flight (or one is about to
    // start) we queue the new message and let that turn's onDone/onError
    // drain it. Turns in OTHER conversations don't matter: they run side by
    // side (ENG-4635). This used to queue whenever any conversation held the
    // shared slot (the ENG-1378 hotfix), so a follow-up in an idle task waited
    // for every other running task to finish.
    //
    // The check covers:
    //   1) A send into this task still setting up its turn (settingUpRef):
    //      between its reservation and its stream registering it awaits
    //      uploads and Notion pages. Two rapid sends, or a manual send that
    //      lands while a drain into this task is in that window, would
    //      otherwise start a second stream on one conversation. The entry is
    //      cleared when the stream registers or the send gives up
    //      (releaseSlotClaim), so it cannot wedge later sends.
    //   2) This task has a live stream (hasLiveTurnHere). A send now would
    //      register over that stream and abort it mid-answer; the stream's
    //      own terminal drops the record and drains this queue. Likewise
    //      while a Stop on this task is running, which would abort the new
    //      stream and leave its server turn running, or a turn delete is,
    //      which may remove the new turn. The message waits, and that Stop or
    //      delete drains it once it has finished.
    if (settingUpRef.current.has(id) || hasLiveTurnHere(id)) {
      // A message typed into a task that is working right now may belong to
      // that task ("use the sales DB instead"): offer it to the running turn
      // first (ENG-4194). Only the person's own composer sends: a drained or
      // machine-written prompt (a repair) always queues, as before.
      let queuedReason = null;
      // A message that asks for a doc ("Write it as a doc") or acts on a
      // passage ("Edit with agent") needs its own turn with that context:
      // an add-on reaches the running turn as text alone. Without doc tools
      // the request carries no doc context, so such a message is like any other.
      const asksForDoc = getDocsEnabled() && Boolean(opts.output || docContext?.request || docContext?.selection);
      if (!opts.targetTask && !opts.skipPendingAnswer && !asksForDoc && hasLiveTurnHere(id)) {
        const eligibility = addonEligibility({
          conversationId: id,
          text,
          attachments: queuedAttachments ?? composerAttachments,
          liveStream: Boolean(addons.liveAddonCtrl(id)),
          ending: stoppingRef.current.has(id) || deletingRef.current.has(id) || recoveringRef.current.has(id),
        });
        if (eligibility.ok) {
          addons.offerAddon(id, text, mutesForSend);
          return true;
        }
        addons.noteQueued(eligibility.reason);
        queuedReason = eligibility.reason;
      }
      // Queue with the files attached so a mid-stream send doesn't drop
      // them. A fresh send takes the composer's attachments and clears
      // them (the queued item now owns them); a re-enqueued queued item
      // reuses its own and leaves the live composer untouched.
      const queuedId = enqueueMessage(
        id,
        text,
        queuedAttachments ?? composerAttachments,
        mutesForSend,
        queuedReason,
        {
          ...(opts.output ? { output: opts.output } : {}),
          ...(docContext ? { docContext } : {}),
          ...(opts.origin === 'voice' ? { origin: 'voice' } : {}),
          // Its sender marked the chat optimistic until this turn runs; removed
          // from the queue, no turn comes to drop the mark (removeQueuedItem).
          ...(opts.holdsOptimistic ? { holdsOptimistic: true } : {}),
        },
      );
      // A voice call that sent it follows its queue item to its own turn.
      opts.onQueued?.(queuedId);
      if (queuedAttachments == null) clearSentComposerAttachments(composerAttachments);
      // Queued counts as sent: the drain runs it when the slot frees, so a
      // repair waiting on this prompt will get its turn.
      return true;
    }
    // Synchronous reservation so a second invocation that fires
    // before our awaits resolve sees us as "in flight." That check reads this
    // conversation's own entry: another conversation's send may take the
    // shared slot before this stream registers.
    reserveStreamSlot(id);
    settingUpRef.current.add(id);
    // The next turn to end here is this message's own (sendForOwnTurn).
    opts.onStarting?.();
    // Cross-client cache: we know this conversation is about to be
    // mid-stream. Marking immediately (rather than waiting for the
    // /in-flight-list poll to discover it) means reconcileTaskMessages
    // never has to lie when another tab opens this conversation.
    markInFlight(id);

    const disabledForSend = normalizeComposerDisabledConnections(mutesForSend);

    // A drained item's target task may not be the one on screen, so resolve
    // its project independently rather than reusing the current view's
    // `currentTaskProject`. Keep the same `|| selectedProject` last-resort
    // that `currentTaskProject` has, so a project-less task's drained send
    // resolves the same project a live send to it would (parity — otherwise
    // even the on-screen task's own follow-up loses the fallback on drain).
    const taskProject = opts.targetTask
      ? (resolveTaskProject(targetTask, runnableProjects) || runnableSelectedProject)
      : currentTaskProject;
    let taskProjectName = targetTask.projectName
      || (taskProject?.name)
      || null;
    let taskProjectId = targetTask.projectId
      || taskProject?.id
      || null;
    let taskProjectPath = targetTask.projectPath
      || taskProject?.path
      || null;

    // A file upload needs a project (uploadAttachments writes the bytes under
    // one). An existing task with no project — the user never picked a working
    // folder — would otherwise throw in resolveComposerAttachmentsForSend and
    // strand the image at "Queued" with the send going nowhere. A home send
    // already bootstraps `general` in this case; do the same here so an
    // in-chat attachment send doesn't dead-end where a home send wouldn't.
    const attachmentsForSend = queuedAttachments ?? composerAttachments;
    if (!taskProjectName && (attachmentsForSend || []).some(isPendingFileAttachment)) {
      const general = await ensureGeneralProject();
      // Only adopt `general` if it actually exists now. If the bootstrap
      // failed, leave the project unset so resolveComposerAttachmentsForSend
      // throws the actionable "Pick a project…" error (surfaced via the toast
      // below) rather than sending against a project that isn't there.
      if (general) {
        taskProjectName = general.name;
        taskProjectId = general.id || null;
        taskProjectPath = general.path || null;
      }
    }
    // opts.modelOverride carries a same-tick model switch (the "Switch to
    // MindsHub Air" card action, ENG-1304) — targetTask is a render-scope
    // closure, so a setTasks({...model}) just before this call would not be
    // visible here yet. A task with no pick sends none and runs on the
    // server default, as currentTaskModel shows it; it never borrows the
    // home composer's pick, which the server would then save on the chat.
    const taskModel = sendableModelId(opts.modelOverride || targetTask.model || null);
    // Sibling precedence chain to taskModel (ENG-1940): a same-tick
    // override, else the task's own saved pick. The "Default" effort ('')
    // collapses to null, so it sends no effort.
    const taskEffort = (opts.effortOverride ?? targetTask.reasoningEffort) || null;

    let sendingAttachments, attachmentIds, referenceAttachments;
    try {
      ({ merged: sendingAttachments, attachmentIds, reference: referenceAttachments } = await resolveComposerAttachmentsForSend(
        taskProjectName,
        id,
        // A drained queued item carries its own attachments; only a
        // fresh send pulls from the live composer.
        queuedAttachments ?? composerAttachments,
      ));
    } catch (err) {
      // Attachment resolution failed before we ever started the
      // stream — release the reservation so the user's next send
      // doesn't get stuck in the queue forever.
      releaseSlotClaim(id);
      // The send marked the task in flight before uploading. Nothing ran, so
      // clear it now rather than leave the sidebar's running dot on until the
      // next in-flight poll.
      clearInFlight(id);
      // No drain here. Only this task's own messages can wait on this send
      // (another task's never queue behind it: ENG-4635), and retrying its
      // failed upload straight away would fail again; its next turn to finish
      // drains them. (Before ENG-4635 every task's queue waited on this
      // reservation, so a failure had to drain the next task's.)
      // Make the failure impossible to miss. The inline composer error alone
      // was easy to overlook, so a file that couldn't upload just sat at
      // "Queued" with no visible reason (the exact shape of the stuck-upload
      // report). Surface a toast too, then re-throw so Composer keeps the text
      // and the staged file for a retry.
      toastManager.add({
        type: 'danger',
        title: err?.message || tApp('attachments.sendFailed'),
      });
      throw err;
    }
    // Before the Thinking placeholder: its Stop button can't cancel this
    // wait, and the turn would start once it ended.
    const notionTexts = await loadNotionPageTexts(referenceAttachments);

    setTasks((prev) => prev.map((t) =>
      t.id === id
        ? {
            ...t,
            status: 'active',
            attachments: [...(t.attachments || []), ...sendingAttachments],
            messages: withThinkingPlaceholder([...t.messages, {
              role: 'user', content: text, attachments: sendingAttachments, ...(docContext ? { docContext } : {}),
              ...(opts.output ? { output: opts.output } : {}),
              ...(opts.origin === 'voice' ? { origin: 'voice' } : {}),
            }]),
            // "Reviving" a task (replying in an existing one) must
            // bump updatedAt locally — the server only rewrites
            // _meta.json when the turn completes, but we want
            // Sidebar's sort-by-updatedAt to move this task to the
            // top the instant the user hits send. mergeTasksFromServer
            // keeps the higher of (local, server) updatedAt so a
            // mid-stream fetchSessions can't regress this.
            updatedAt: new Date().toISOString(),
          }
        : t,
    ));
    // A fresh send just consumed the live composer's attachments; a
    // drained queued item brought its own, so don't wipe whatever the
    // user may have started composing since.
    if (queuedAttachments == null) clearSentComposerAttachments(composerAttachments);

    let streamState = initialStreamState();
    // `id` is the local task id we started with. If it's a temporary
    // (`tmp-connect-…`), the server replaces it with a fresh canonical
    // id and returns the new value via `response.created`. We adopt
    // that id everywhere the local task is keyed — without this the
    // server has a real conversation but the client keeps showing
    // (and persisting in-flight refs against) the tmp- id, and the
    // next fetchSessions would surface BOTH rows.
    let resolvedId = id;
    const adoptServerId = (sid) => {
      if (!sid || sid === resolvedId) return;
      const previousId = resolvedId;
      resolvedId = sid;
      // Carry over a reply the user started typing under the tmp- id.
      moveDraft(previousId, sid);
      markOptimisticConversation(sid);
      setTasks((prev) => prev.map((t) => (
        t.id === previousId || t.id === id ? { ...t, id: sid, renamedFrom: t.id } : t
      )));
      // Move the in-flight + active refs onto the new id so cancel /
      // reconcile passes look at the right key.
      if (activeStreamingTaskIdRef.current === previousId) {
        activeStreamingTaskIdRef.current = sid;
      }
      if (settingUpRef.current.delete(previousId)) settingUpRef.current.add(sid);
      rekeyStream(previousId, sid);
      clearInFlight(previousId);
      markInFlight(sid);
      setActiveTaskId((curr) => (curr === previousId ? sid : curr));
      migrateQueuedMessages([previousId, id], sid);
      // Migrate the form store so a success-state panel (e.g. the
      // OAuth success screen set just before onContinue was called)
      // survives the ID change and stays visible under the new task id.
      moveDataVaultForm(previousId, sid);
    };

    const flushStreaming = () => {
      if (!isCurrentStream(resolvedId || id, ctrl)) return;
      setTasks((prev) => prev.map((t) => {
        if (t.id !== id && t.id !== resolvedId) return t;
        const msgs = removeThinkingPlaceholder(stripStreaming(t.messages));
        return { ...t, messages: [...msgs, {
          role: '_streaming',
          content: answerBody(streamState),
          _roundText: roundText(streamState),
          steps: streamState.steps,
          currentThought: streamState.currentThought,
          firstTake: visibleFirstTake(streamState.firstTake),
          webSources: streamState.webSources,
          webSearching: streamState.webSearching,
          stepSources: streamState.stepSources,
          startedAt: streamState.startedAt,
          streamStatus: streamState.status,
          harness: streamState.harness,
        }] };
      }));
    };

    // If a connect form is active for this conversation, append a
     // redacted snapshot of its state to the *sent* text so the agent
     // sees what the user has selected / filled. The on-screen bubble
     // keeps the original text — Anton-only context, never shown.
    const connectFormState = getDataVaultFormState(id);
    const connectContext = describeConnectFormState(connectFormState);
    const referenceContext = describeReferenceAttachments(referenceAttachments, notionTexts);
    const hiddenContext = [connectContext, referenceContext].filter(Boolean).join('\n\n');
    const sendText = hiddenContext ? `${text}\n\n${hiddenContext}` : text;

    // Tag this task as currently streaming so reconcileTaskMessages
    // can distinguish a real in-flight turn from a zombie placeholder.
    activeStreamingTaskIdRef.current = id;
    const streamFlush = frameScheduler(() => flushSync(flushStreaming));
    const ctrl = streamMessage(id, sendText, {
      projectName: taskProjectName,
      projectId: taskProjectId,
      projectPath: taskProjectPath,
      model: taskModel,
      reasoningEffort: taskEffort,
      resetPicks: turnResetPicks(targetTask, opts),
      attachmentIds,
      disabledConnections: disabledForSend,
      browserOff: browserOffForSend,
      computer: opts.computer === true,
      output: opts.output,
      docContext,
      origin: opts.origin,
      onEvent(ev) {
        if (!isCurrentStream(resolvedId || id, ctrl)) return;
        // Adopt the server's canonical id as soon as it lands. The
        // server's `chat_stream` strips `tmp-` prefixes and mints a
        // fresh id; the new value rides on `response.created`.
        const sid = ev?.conversation_id || ev?.response?.conversation_id;
        if (sid) adoptServerId(sid);
        // A preview check is answered here and left out of the steps.
        handleArtifactCheckEvent(ev);
        streamState = reduceStream(streamState, ev);
        stampUserMessageIdOnTasks([resolvedId, id], streamState.userMessageId);
        updateLiveStepsAndDrainQueue([resolvedId, id], streamState.steps);
        const open = streamState.steps.find((s) => s.status === 'in_progress' && s._isScratchpad);
        if (open?._scratchpadTabId) {
          setStreamPad(resolvedId || id, open._scratchpadTabId);
        }
        streamFlush.request();
      },
      onDone() {
        streamFlush.flushPending();
        const superseded = !isCurrentStream(resolvedId || id, ctrl);
        releaseStream(resolvedId || id, ctrl);
        if (superseded) return;
        if (activeStreamCtrlRef.current === ctrl) activeStreamCtrlRef.current = null;
        releaseSlotClaim(resolvedId, id);
        // Turn done → conversation persisted; drop the optimistic flag (set if
        // `id` was a tmp-connect id that adopted a server id).
        clearOptimisticConversation(resolvedId);
        markTurnEnded(resolvedId);
        if (resolvedId !== id) clearInFlight(id);
        releaseLiveSteps([resolvedId, id]);
        // Text still being written when the stream ended is the answer.
        streamState = settleRound(streamState);
        const finalContent = answerBody(streamState);
        const finalSteps = streamState.steps;
        const finalStartedAt = streamState.startedAt;
        const finalEndedAt = liveTurnEndedAt(streamState.endedAt);
        const finalHarness = streamState.harness;
        /* The figures' offsets index the answer the server saved, which keeps
           narration this message dropped before a tool call. */
        const finalFigureSources = rebaseFigureSources(streamState.figureSources, streamState.answerText, finalContent, streamState.bodyTextMap);
        // The persisted row's real id, off response.completed/
        // failed — absent for an empty turn (nothing persisted).
        const finalAssistantMessageId = streamState.assistantMessageId;
        const finalIncompleteReason = streamState.incompleteReason;
        // A completed turn (status 'done') is a real answer. Its text is never
        // read as a provider error: answers can quote those strings, and real
        // provider failures arrive as response.failed. A reconnect that saw no
        // completion records nothing.
        fireFirstResponse(classifyFirstResponse({
          completed: streamState.status === 'done' && finalIncompleteReason !== 'user_stopped',
        }));
        setTasks((prev) => prev.map((t) => {
          if (t.id !== id && t.id !== resolvedId) return t;
          // A first take still on screen as the turn ends folds away on the
          // finished message instead of vanishing with the live row (ENG-3554).
          const leavingTake = t.messages.find((m) => m.role === '_streaming')?.firstTake?.text || '';
          const msgs = markActivityDone(removeThinkingPlaceholder(stripStreaming(t.messages)));
          return finalContent || keepsTurnWithoutText(finalIncompleteReason, finalSteps)
            ? { ...t, status: 'idle', messages: [...msgs, {
                role: 'assistant',
                content: finalContent,
                // Client-only: lets its steps fold shut instead of vanishing
                // when the live turn is swapped for this message (ENG-3554).
                _justFinishedAt: Date.now(),
                ...(leavingTake ? { _leavingTake: leavingTake } : {}),
                steps: finalSteps,
                startedAt: finalStartedAt,
                endedAt: finalEndedAt,
                harness: finalHarness,
                ...(finalFigureSources ? { figureSources: finalFigureSources } : {}),
                ...(streamState.servedModels ? { servedModels: streamState.servedModels } : {}),
                ...(streamState.webSources ? { webSources: streamState.webSources } : {}),
                ...(streamState.stepSources ? { stepSources: streamState.stepSources } : {}),
                ...(finalAssistantMessageId ? { id: finalAssistantMessageId } : {}),
                ...(finalIncompleteReason ? { incompleteReason: finalIncompleteReason } : {}),
              }] }
            : { ...t, status: 'idle', messages: msgs };
        }));
        if (finalContent) {
          // Sidecar — see persistTurnState comment for the full schema.
          persistTurnState(resolvedId, finalAssistantMessageId, finalSteps, finalStartedAt);
          openStreamedForm(resolvedId, finalContent);
        }
        reportTurnDone([resolvedId, id], finalContent, resolvedId);
        reloadArtifactsAfterTurn();
        // Drain the next queued message now that the single stream slot is
        // free. Sweeps every task's queue (preferring this task for FIFO
        // order on its own follow-ups), not just the finishing task's — a
        // message queued for a different task while this one streamed must
        // not strand forever at "N queued · waiting for Anton" (ENG-1378).
        drainNextQueuedMessage(resolvedId);
      },
      onError(message, event) {
        streamFlush.flushPending();
        const superseded = !isCurrentStream(resolvedId || id, ctrl);
        releaseStream(resolvedId || id, ctrl);
        if (superseded) return;
        // Same as onDone: a later visit must hydrate from the server.
        clearOptimisticConversation(resolvedId);
        releaseLiveSteps([resolvedId, id]);
        reportTurnEnd([resolvedId, id], { error: event?.code === 'cancelled' ? TURN_STOPPED : message });
        if (event?.code === 'cancelled') return;
        if (activeStreamCtrlRef.current === ctrl) activeStreamCtrlRef.current = null;
        void (async () => {
          await handleStreamError([resolvedId, id], resolvedId, message, event);
          // See onDone — drain across all tasks once the slot frees.
          drainNextQueuedMessage(resolvedId);
        })();
      },
    });
    activeStreamCtrlRef.current = ctrl;
    registerStream(resolvedId || id, ctrl);
    // The stream is running; whatever happens to it now is reported through the
    // callbacks above, not through this return value.
    return true;
  };

  // Drain the next queued message once the single stream slot is free.
  // Sending is serialized app-wide (anton-core runs one turn at a time),
  // but queues are per-task — so after a turn ends we must sweep every
  // task's queue, not just the finishing one. `preferredTaskId` (the
  // finishing task) is tried first so its own follow-ups keep FIFO order.
  // `skipTaskIds` lists tasks a failed send already tried in this chain.
  // The voice call's requests go to Anton as a typed message would, in the
  // call's task (a new one for the first request from Home). The operator
  // names the task (`taskId`), or asks for a new one (`newTask`, in `project`
  // when given).
  // Sends the request and resolves once Anton has it: {taskId, finished}, where
  // `finished` resolves with his answer when the request's own turn ends. In
  // a task whose turn is running (one the person typed), the request queues
  // behind it, and `finished` follows its queue item to the turn that runs it
  // (askInTask), not the running turn. A wait that gives up rejects with
  // `timedOut`.
  const sendFromCall = async (request, { taskId = null, newTask = false, project = null } = {}) => {
    const callTaskId = newTask ? null : (taskId || callTaskIdRef.current);
    const existing = callTaskId && tasksRef.current.find((t) => t.id === callTaskId);
    const id = existing ? existing.id : allocateConversationId();
    callTaskIdRef.current = id;
    if (existing) {
      const { sent, finished } = await askInTask({
        taskId: id,
        queueWatch: callQueueWatchRef.current,
        // Anton gets it as a message; the chat doesn't show it as typed (ENG-5766).
        send: (onQueued, onStarting) => handleSendInTask(request, [], { targetTask: existing, onQueued, onStarting, computer: callComputerRef.current, origin: 'voice' }),
      });
      if (!sent) throw new Error(`${agentLabel} couldn't take the request.`);
      return { taskId: id, finished };
    }
    // A new task goes where the person named, else to their default project
    // (ENG-5823): never the project on screen or the org's General by default.
    const target = newCallTaskProject((callScreenRef.current.projects || []).filter(canRunProject), project);
    const turn = waitForTurnEnd(id);
    const sent = await handleSendFromHome(request, {
      conversationId: id, attachments: [], disabledConnections: [], origin: 'voice', ...(target ? { project: target } : {}),
      ...(callComputerRef.current ? { computer: true } : {}),
    });
    if (sent === false) {
      turn.cancel();
      throw new Error(`${agentLabel} couldn't take the request.`);
    }
    const finished = turn.promise.then(({ content, error, finalId }) => {
      callTaskIdRef.current = finalId || id;
      if (error) throw new Error(String(error));
      return content;
    });
    return { taskId: id, finished };
  };
  /* Work the voice call gave Anton finished: said on the call while it is up,
     or in a call back when the call hung up to wait for it. A call the person
     ended themselves stays ended. */
  // On the desktop only (main's runtime shows them), and each widget once.
  // Settings > Voice, "Show widgets as floating windows" off: the widget stays in the app only, as before.
  // Each version once: its path and version (the message it came in, its mtime). `fresh`: read the session, not the
  // list. `onNew(card)` hears only of a version not floated before.
  const floatWidget = (work, { fresh = false, onNew = null } = {}) => (!host.voiceRuntimeHere() || !getVoicePrefs().floatingWidgets ? Promise.resolve(null) : floatWorkWidget(work, {
    listed: fresh ? null : tasksRef.current.find((t) => t.id === work.taskId),
    read: fetchSession,
    show: (card) => {
      const key = card?.artifact?.path ? `${card.artifact.path}@${card.version ?? card.artifact.mtime ?? ''}` : card?.card_id;
      if (!key || floatedWidgetsRef.current.has(key)) return null;
      floatedWidgetsRef.current.add(key);
      onNew?.(card);
      return host.computerNav?.('widget_show', { card });
    },
  }));
  const reportCallWork = (work, { content = '', error = '' }) => {
    // Its feed card (a compound request's agent part): how it ended.
    if (work.feedId) void host.computerNav?.('store_write', { kind: 'goal', by: 'planner', goal_id: work.feedId, status: error ? 'failed' : 'done' })?.catch?.(() => {});
    const title = tasksRef.current.find((t) => t.id === work.taskId)?.title;
    // ENG-5836 Phase 7: a widget the work made floats on the desktop (main's runtime shows it). A task
    // the call made may not have its messages in the list yet when its turn ends: then its session is read.
    // W4: its generating window swaps in place to the widget, or shows why there is none.
    const generating = work.taskId && generatingRef.current.has(String(work.taskId));
    if (generating) generatingRef.current.delete(String(work.taskId));
    if (!error) {
      void floatWidget(work).then((card) => {
        if (generating && !card) void host.computerNav?.('widget_progress', { goal_id: String(work.taskId), status: 'failed', reason: 'It finished without a widget.' })?.catch?.(() => {});
      });
    } else if (generating) {
      void host.computerNav?.('widget_progress', { goal_id: String(work.taskId), status: 'failed', reason: error === TURN_STOPPED ? 'Stopped before it finished.' : String(error).slice(0, 300) })?.catch?.(() => {});
    }
    const where = title ? ` in "${title}"` : '';
    const news = error === TURN_STOPPED
      ? `${agentLabel}'s work on "${work.request}"${where} was stopped before it finished.`
      : error
      ? `${agentLabel} couldn't finish "${work.request}"${where}: ${error}`
      : `${agentLabel} finished "${work.request}"${where}: ${String(content || '').slice(0, 1200)}`;
    // A call that is up (or connecting, or fading out) says it; one hanging up
    // or gone refuses it, and the call back below takes over.
    if (voiceCall.announce(news)) return;
    // A call back already waits for the tab to show: this news goes with it.
    if (seenCallBackRef.current.join(news)) return;
    if (!callBackRef.current) return;
    callBackRef.current = false;
    setCallBackPending(false);
    if (!callBackSeenRef.current.canCallBack) return;
    // In a tab out of sight the call would start unheard: it waits for the person to come back.
    seenCallBackRef.current.callBack(news);
  };
  /* Work the call gave Anton stopped on the person: a browser hand-over, a
     browser step to approve, or a question. The call says what he needs while
     it is up, or calls back as finished work does, in the same call back (a
     tab out of sight waits, and a result or another request that comes
     meanwhile is said with it; the microphone stays off until Anton speaks).
     A request answered on screen first, within the grace or while the tab
     waits, is never called about. The call back leaves the work's own call
     back armed: it hangs up when quiet with the work still running, and the
     result calls back again. */
  if (!callNeedsRef.current) {
    callNeedsRef.current = createCallNeeds({
      hasCallWork: (tid) => callWorkRef.current.inTask(tid).length > 0,
      stepsOf: (tid) => liveStepsRef.current[tid],
      titleOf: (ids) => tasksRef.current.find((t) => ids.includes(t.id))?.title,
      announce: (news) => callNeedsSeenRef.current.voiceCall.announce(news, { asks: true }),
      callBackDue: () => callBackRef.current,
      canCallBack: () => callBackSeenRef.current.canCallBack,
      seen: seenCallBackRef.current,
      agentLabel: () => callNeedsSeenRef.current.agentLabel,
    });
  }
  callNeedsSeenRef.current = { voiceCall, agentLabel };
  noteCallNeedsRef.current = callNeedsRef.current.note;
  // What the voice call is told about the task at the start, as background.
  callContextRef.current = () => {
    const task = callTaskIdRef.current && tasksRef.current.find((t) => t.id === callTaskIdRef.current);
    if (!task) return '';
    const recent = (task.messages || [])
      .filter((m) => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
      .slice(-4)
      .map((m) => `${m.role === 'user' ? 'The user' : agentLabel}: ${m.content.trim().slice(0, 350)}`);
    return [`The user is in a task called "${task.title}".`, recent.length ? 'Its latest messages:' : '', ...recent]
      .filter(Boolean).join('\n');
  };
  // The voice call's operator: each request becomes the app's actions, run
  // here as the person, through the same handlers their clicks use. The
  // operator reads the screen each round, so it reads it from this ref, which
  // every render refreshes.
  callScreenRef.current = { route, currentTask, selectedProject, projects, settingsOpen, orgName: callOrgName };
  const callTask = (id) => {
    const task = tasksRef.current.find((t) => t.id === id);
    if (!task) throw new Error(`There is no task with the id ${id}.`);
    return task;
  };
  // A project the call names, by the label people see or its slug (ENG-5823).
  const callProject = (name) => findCallProject(callScreenRef.current.projects, name);
  // Work the call gave Anton that is still running, each in its own task.
  // Work for a new task, or a task the call isn't working in, starts at once
  // beside it (ENG-4631: it used to queue behind whatever ran). More work in a
  // task the call is busy in is queued behind it there or, when it should
  // replace it, the person is asked first (the operator decides, from
  // ask_anton's refusal).
  const callBusyIn = (taskId) => (taskId ? callWorkRef.current.inTask(taskId)[0] || null : null);
  // The call's last work went without an answer to say (given up on): with
  // nothing left running, there is nothing to call back about.
  const callWorkGone = () => {
    if (callWorkRef.current.busy() || !callBackRef.current) return;
    callBackRef.current = false;
    setCallBackPending(false);
  };
  /* A widget tool's answer: main's line, or why not; "show" with none shown this run looks in the call's work. */
  reopenWorkWidgetRef.current = async (name = '') => {
    if (!host.voiceRuntimeHere() || !getVoicePrefs().floatingWidgets) return null;
    const ids = widgetTaskCandidates({ name, callTaskId: callTaskIdRef.current, workTaskIds: callWorkRef.current.all().map((w) => w.taskId), tasks: tasksRef.current });
    for (const taskId of ids) {
      const card = await floatWorkWidget({ taskId, request: '' }, { listed: tasksRef.current.find((t) => t.id === taskId), read: fetchSession, show: (c) => host.computerNav?.('widget_show', { card: c }) }).catch(() => null);
      if (card) return card;
    }
    return null;
  };
  const widgetTool = async (tool, args) => {
    const r = await Promise.resolve(host.computerNav?.('widget_op', { tool, ...args })).catch(() => null);
    if (r?.handled) return r.error ? String(r.error) : String(r.line || 'Done.');
    if (r?.reopen) {
      const card = await reopenWorkWidgetRef.current(r.reopen.name || '').catch(() => null);
      return card ? "The widget's back on screen." : 'No widget from this call to show again.';
    }
    return "The floating widgets aren't available here.";
  };
  showCoworkRef.current = async () => {
    const goals = [...new Set([...callWorkRef.current.all().map((w) => w.taskId), callTaskIdRef.current, ...generatingRef.current.keys()].filter(Boolean))];
    for (const goalId of goals) {
      const r = await Promise.resolve(host.computerNav?.('widget_shows_for', { goal_id: String(goalId) })).catch(() => null);
      if (r?.shows) return 'The widget is on screen for that work, so Cowork stays behind it.';
    }
    return host.runComputerAction('show_cowork', {});
  };
  // The person's connections (names and kinds; connected or not) and whether widgets float, for the operator.
  // The open widgets by title (main's widget_list), never waited on long: unread, they're unknown.
  coworkContextRef.current = async () => {
    const floating = Boolean(host.voiceRuntimeHere() && getVoicePrefs().floatingWidgets);
    const listed = floating ? await Promise.race([
      Promise.resolve(host.computerNav?.('widget_list', {})).catch(() => null),
      new Promise((done) => { setTimeout(() => done(null), 150); }),
    ]) : null;
    return {
      connectors: composerConnectors.slice(0, 80).map((c) => ({ name: String(c.name || ''), kind: String(c.engine || ''), connected: !c.status || c.status === 'connected' })),
      ...widgetsForOperator({ floating, listed: listed?.widgets }),
    };
  };
  startWidgetUpdateRef.current = (taskId, change) => {
    if (!taskId || !host.voiceRuntimeHere() || !getVoicePrefs().floatingWidgets) return;
    updatingWidgetRef.current.add(String(taskId));
    generatingRef.current.set(String(taskId), new Map());
    void Promise.resolve(host.computerNav?.('widget_generating', { goal_id: String(taskId), title: updatingTitle(change) })).catch(() => {});
  };
  refreshFloatingWidgetsRef.current = async (ids, error) => {
    if (!host.voiceRuntimeHere() || !getVoicePrefs().floatingWidgets) return;
    for (const id of new Set((ids || []).map(String))) {
      const updating = updatingWidgetRef.current.has(id);
      // Call work has its own end (reportCallWork); a task with no floating widget has nothing to follow.
      if (!updating && (callWorkRef.current.inTask(id).length || generatingRef.current.has(id))) continue;
      if (!updating) {
        const shows = await Promise.resolve(host.computerNav?.('widget_shows_for', { goal_id: id })).catch(() => null);
        if (!shows?.shows) continue;
      }
      updatingWidgetRef.current.delete(id);
      generatingRef.current.delete(id);
      const failed = (reason) => void host.computerNav?.('widget_progress', { goal_id: id, status: 'failed', reason })?.catch?.(() => {});
      if (error) { if (updating) failed(error === TURN_STOPPED ? 'Stopped before it finished.' : String(error).slice(0, 300)); continue; }
      // Read fresh: the list may not have the turn's messages yet.
      let fresh = null;
      await floatWidget({ taskId: id, request: '' }, { fresh: true, onNew: (card) => { fresh = card; } }).catch(() => null);
      if (updating && !fresh) failed('It finished without a new version; the widget stays as it was.');
    }
  };
  /* W4: a request that will make a widget opens its window now, a generating HUD streaming the task's progress. */
  const startGenerating = (taskId, request, produces) => {
    if (!taskId || !host.voiceRuntimeHere() || !getVoicePrefs().floatingWidgets || !makesWidget(request, produces)) return;
    generatingRef.current.set(String(taskId), new Map());
    void Promise.resolve(host.computerNav?.('widget_generating', { goal_id: String(taskId), title: generatingTitle(request, produces) })).catch(() => {});
  };
  const callActions = {
    ask_anton: async ({ request, task_id: askedTask, project, separate, feedId = '' }, { produces = null } = {}) => {
      // One call, one task (ENG-5836): "new" stays in the call's task unless a project is named;
      // busy there, it waits its turn behind the call's work.
      // On the web (and the desktop with Computer control off), the same rule over the task open on screen
      // (ENG-6038): "new" goes on in it unless they asked for a new or separate task; on Home it is a new task.
      const { route: screenRoute, currentTask: onScreen } = callScreenRef.current;
      const target = callTaskFor({
        taskId: askedTask, project, separate, tasks: tasksRef.current, busyIn: callBusyIn,
        callTaskId: host.voiceRuntimeHere() ? callTaskIdRef.current : (screenRoute === 'task' && onScreen?.id) || null,
      });
      if (target.queue) return callActions.queue_for_anton({ request, task_id: target.taskId });
      const taskId = target.taskId;
      const existing = taskId ? callTask(taskId) : null;
      const busy = callBusyIn(existing?.id);
      if (busy) {
        return `Not started: ${agentLabel} is still working on "${busy.request}" in "${existing.title}". `
          + "Tell the user that, then queue this there with queue_for_anton, start it in a new task (task_id 'new', "
          + "separate: true) when it is separate work, or ask whether to stop that work and do this now "
          + '(stop_task, then ask_anton).';
      }
      const inProject = project ? callProject(project) : null;
      if (project && !inProject) throw new Error(`There is no project called "${project}".`);
      if (existing && !(callScreenRef.current.route === 'task' && callScreenRef.current.currentTask?.id === existing.id)) {
        selectTask(existing.id);
      }
      const work = callWorkRef.current.add({ request: String(request || ''), taskId: existing?.id || null });
      // The feed card this work is (a compound request's agent part joins the computer part's card as one group):
      // computerTasks names it; the server's srv-1 hand-over (its data from the screen) follows the last goal.
      const fromScreen = !feedId && /\n\nData read from the screen \(/.test(String(request || ''));
      work.feedId = feedId || (fromScreen ? `anton-${Date.now().toString(36)}` : '');
      if (fromScreen) {
        void host.computerNav?.('store_write', { kind: 'goal', by: 'conversation', text: String(request).split('\n\n')[0].slice(0, 300), goal_id: work.feedId })?.catch?.(() => {});
        void host.computerNav?.('store_write', { kind: 'goal', by: 'planner', goal_id: work.feedId, tier: 'agent' })?.catch?.(() => {});
      }
      let sent;
      try {
        sent = await sendFromCall(work.request, { taskId: existing?.id, newTask: !existing, project: inProject });
      } catch (err) {
        work.settle();
        throw err;
      }
      // The call doesn't wait for the answer: it hears it when it comes, or is called back with it.
      work.taskId = sent.taskId;
      startGenerating(sent.taskId, work.request, produces);
      sent.finished.then(
        (content) => { if (work.settle()) reportCallWork(work, { content }); },
        (err) => {
          if (!work.settle()) return;
          if (err?.timedOut) callWorkGone();
          else reportCallWork(work, { error: err?.message || 'something went wrong' });
        },
      );
      voiceCall.armAway();
      const title = tasksRef.current.find((t) => t.id === sent.taskId)?.title;
      return `Sent to ${agentLabel}${title ? ` in "${title}"` : ' in a new task'}. Tell the user in a few words that `
        + `${agentLabel} is on it and you'll get back to them when it's done. Don't wait for the answer.`;
    },
    // A change to the artifact open on screen, asked the way its "Ask for a
    // change" box asks: the viewer's own bar runs it, and the preview shows it.
    change_artifact: async ({ request }) => changeArtifactOnScreen(request),
    queue_for_anton: async ({ request, task_id: taskId }, { produces = null } = {}) => {
      // The call's latest work: this one runs, and is said, after it.
      const ahead = callWorkRef.current.last();
      const task = taskId && taskId !== 'new' ? callTask(taskId) : (ahead?.taskId && callTask(ahead.taskId));
      if (!task) throw new Error('There is no task to queue it in.');
      const text = String(request || '');
      // A send into a busy task waits its turn there (handleSendInTask's
      // queue); `turn` follows its own queue item to the turn that runs it,
      // and settles if that item is removed first (a Stop, or the person).
      const { sent, turn } = await sendForOwnTurn({
        taskId: task.id,
        queueWatch: callQueueWatchRef.current,
        send: (onQueued, onStarting) => handleSendInTask(text, [], { targetTask: task, onQueued, onStarting, origin: 'voice' }),
      });
      if (!sent) throw new Error(`${agentLabel} couldn't take the request.`);
      const work = callWorkRef.current.add({ request: text, taskId: task.id });
      startGenerating(task.id, text, produces);
      voiceCall.armAway();
      void (async () => {
        const { content, error, timedOut } = await turn;
        // Answers are said in the order they were asked.
        await ahead?.done;
        if (!work.settle()) return;
        if (timedOut) callWorkGone();
        else reportCallWork(work, { content, error });
      })();
      return ahead
        ? `Queued in "${task.title}": ${agentLabel} does it right after "${ahead.request}". You'll hear when it's done.`
        : `Sent to "${task.title}".`;
    },
    create_project: async ({ name }) => {
      const known = callProject(name);
      if (known) return `The project "${projectLabel(known)}" already exists.`;
      const created = await handleCreateProject({ name: String(name).trim(), _inline: true, from: 'voice_call' });
      return `Created the project "${projectLabel(created) || name}".`;
    },
    move_task: async ({ task_id: taskId, project }) => {
      const task = callTask(taskId);
      const known = callProject(project);
      // Out of a private project into a shared one: the person hears who can
      // now see it (ENG-5823).
      const from = (callScreenRef.current.projects || []).find((p) => p.name === task.projectName);
      const reveal = known ? describeMoveReveal(from, known, { orgName: callScreenRef.current.orgName }) : null;
      try {
        await moveTask(task, known?.name || String(project).trim(), { isNew: !known });
      } finally {
        await refreshAfterMove();
      }
      const moved = `Moved "${task.title}" to ${known ? `"${projectLabel(known)}"` : `a new project, "${project}"`}.`;
      return reveal ? `${moved} ${reveal}` : moved;
    },
    open_task: ({ task_id: taskId }) => {
      // A task search_tasks found can be older than the tasks loaded here.
      const found = callFoundRef.current.get(String(taskId));
      const task = found && !tasksRef.current.some((t) => t.id === found.id) ? found : callTask(taskId);
      selectTask(task.id, 'voice_call');
      return `Opened "${task.title}".`;
    },
    // Tasks by what the person calls them ("the pricing one"), including those
    // too old for the snapshot's recent list (ENG-4631).
    search_tasks: async ({ query }) => {
      const text = String(query || '').trim();
      let hits = [];
      try {
        hits = (await searchCowork(text))?.results || [];
      } catch {
        // The loaded tasks still answer.
      }
      const found = findTasks({ query: text, tasks: tasksRef.current, hits, projects: callScreenRef.current.projects });
      found.forEach((t) => callFoundRef.current.set(t.id, t));
      return describeFound(text, found);
    },
    open_project: ({ project }) => {
      const known = callProject(project);
      if (!known) throw new Error(`There is no project called "${project}".`);
      setSelectedProject(known);
      setRoute('projects');
      return `Opened the project "${projectLabel(known)}".`;
    },
    task_steps: async ({ task_id: taskId }) => {
      let task = callTask(taskId);
      if (!(task.messages || []).length) {
        const fresh = await fetchSession(task.id);
        if (fresh?.messages) task = { ...task, messages: fresh.messages };
      }
      return describeSteps(task);
    },
    stop_task: async ({ task_id: taskId }) => {
      const task = callTask(taskId);
      if (!isRunning(task)) return `"${task.title}" isn't running.`;
      await handleStopStream({ taskId: task.id });
      // The call's own work there ends with it: wait for that, so a request
      // that follows the stop isn't refused as running alongside it.
      const stopping = callWorkRef.current.inTask(task.id).map((w) => w.done);
      await Promise.race([Promise.all(stopping), new Promise((r) => { setTimeout(r, 4000); })]);
      return `Stopped "${task.title}".`;
    },
    show_browser: ({ task_id: taskId }) => {
      const task = callTask(taskId);
      const sessionId = latestBrowserSessionIdIn(task.messages);
      if (!sessionId) return `"${task.title}" hasn't used the browser.`;
      selectTask(task.id);
      setBrowserRequest({ taskId: task.id, sessionId, at: Date.now() });
      return `Showing the browser from "${task.title}".`;
    },
    // What Anton waits on, answered by voice as the person's own click on its
    // card would (lib/voice/callNeeds.js). A held browser step can only be
    // cancelled this way: it is approved on the screen alone.
    ...callNeedActions({
      taskOf: callTask,
      stepsOf: (tid) => liveStepsRef.current[tid],
      sessionOf: (task, steps) => latestBrowserSessionIdIn(task.messages, { steps }),
      handBack: handBackBrowser,
      showBrowser: (task, sessionId) => {
        selectTask(task.id);
        setBrowserRequest({ taskId: task.id, sessionId, at: Date.now() });
      },
      decline: async (questionId) => {
        const held = host.isWeb ? browserApprovalIds(questionId) : null;
        if (held) await declineBrowserApproval(held);
      },
      submit: submitAnswer,
      agentLabel,
    }),
    // An inline artifact or widget live on screen (ENG-4684): its state set,
    // or its Submit sent, as the person's own change in its frame would
    // (lib/voice/screenWidgets.js).
    ...widgetActions(),
    // Saved like a pick in Settings; the prefs listener above moves the call
    // to it, a moment later so this answer gets back first.
    change_voice: ({ voice }) => {
      if (!VOICES.some((v) => v.value === voice)) return `There is no voice called ${voice}.`;
      if (getVoicePrefs().voice === voice && !activeElevenLabsVoice()) return `Already speaking as ${voiceLabel(voice)}.`;
      // One of GPT-Live's voices: an ElevenLabs voice picked before gives way to it.
      setTimeout(() => setVoicePrefs({ voice, elevenlabs: null }), 300);
      return `Switching to ${voiceLabel(voice)}; the call reconnects in that voice.`;
    },
    // The person's own computer (ENG-5766): offered only to the desktop app on
    // a Mac (host.computerCapabilities), and run in Electron main.
    // Not when the person has since named another app plainly (computerTasks.movedSince): their last word wins.
    open_app: ({ name }) => {
      const since = computerTasksRef.current?.movedSince?.(askedAtRef.current, String(name || '')) || '';
      if (since) return `Not opened: the person has since asked for ${since}, which is in front now.`;
      // Its window the person used last, raised on whatever desktop it is, and it stays (computerTasks.openApp).
      return computerTasksRef.current.openApp(String(name || ''));
    },
    // "Open Cowork", "show me what you did": this app's own window to the front (main), never over the widget a
    // window shows for the call's work (W4).
    show_cowork: () => showCoworkRef.current(),
    // W1: the floating widgets (draft.14's widget tools): main's widget commands, never the planner or a task.
    widget_show: ({ title = '' } = {}) => widgetTool('widget_show', { title }),
    widget_close: ({ title = '', all = false } = {}) => widgetTool('widget_close', { title, all: all === true }),
    // The owner's 05:29 call: minimize folds a widget into the orb (never closes it); restore flies it back out.
    widget_minimize: ({ title = '' } = {}) => widgetTool('widget_minimize', { title }),
    widget_restore: ({ title = '' } = {}) => widgetTool('widget_restore', { title }),
    widget_move: ({ title = '', to = 'all', desktop } = {}) => widgetTool('widget_move', { title, to, ...(typeof desktop === 'number' ? { desktop } : {}) }),
    // W3: a change goes through the widget's own ask box, into its task (the widget updates when its new version lands).
    widget_change: ({ title = '', change = '', send } = {}) => widgetTool('widget_change', { title, change, ...(send === false ? { send: false } : {}) }),
    // Inside the widget's own page (W5): a control set to a value ("move the slider to 3"), a press, a scroll; each said
    // from what the page reads back, never a "Done" with nothing run.
    widget_set: ({ title = '', label = '', value = '' } = {}) => widgetTool('widget_set', { title, label, value }),
    widget_click: ({ title = '', label = '' } = {}) => widgetTool('widget_click', { title, label }),
    widget_scroll: ({ title = '', dir = 'down', amount = 'page' } = {}) => widgetTool('widget_scroll', { title, dir, amount }),
    // A window as a picture for the operator (Computer control on): by
    // default the frontmost one on the active display that isn't this app's;
    // `display` or `app` picks another (this app's name: its own window).
    look_at_screen: async ({ display, app } = {}) => {
      lookingRef.current = app ? String(app) : true;
      try {
        const shot = await host.computerNav('look_at_screen', {
          ...(Number.isFinite(display) ? { display } : {}),
          ...(typeof app === 'string' && app.trim() ? { app: app.trim() } : {}),
          // Cowork may capture itself only when nothing secret can be on it.
          own_sensitive: ownWindowSensitive(callScreenRef.current.settingsOpen, document),
        });
        if (shot?.error || !shot?.image) return String(shot?.error || "I couldn't capture the window.");
        return { text: lookedAt(shot), image: `data:image/jpeg;base64,${shot.image}` };
      } finally {
        lookingRef.current = false;
      }
    },
    // ENG-5770: a task the executor runs step by step (lib/voice/computerTasks.js).
    // call_contact is its fixed case; the call button waits for the person's yes.
    // `said`: the operator's decided line, already spoken ("Let me open Clock."): the task doesn't say it again.
    operate_computer: (args, { said = '' } = {}) => computerTasksRef.current.operate({ ...args, announced: said }),
    call_contact: (args, { said = '' } = {}) => computerTasksRef.current.callContact({ ...args, announced: said }),
    // The person asked to hang up: the card's X, once the goodbye is said.
    // Decided by the decisions model (`now`): no goodbye comes, so at once.
    hang_up: (_args, { now = false } = {}) => {
      if (now) {
        if (!voiceCall.isOn?.()) return 'There is no call to hang up.';
        void voiceCall.hangUp();
        return 'Hung up.';
      }
      if (!voiceCall.hangUpAfterAnswer()) return 'There is no call to hang up.';
      return 'Hanging up once your answer is said: say only a brief goodbye, or nothing.';
    },
  };
  // ENG-5836 draft.13: a compound request's agent part (computerTasks hands it over) and the server's srv-1 both go
  // through ask_anton; callActionsRef lets computerTasks, made once, reach this render's actions.
  callActionsRef.current = callActions;
  operateFromCallRef.current = (request, { filler = '', say = null, noFast = false } = {}) => {
    // A short command main already ran from the transcript ("scroll down"): its outcome is the answer, never
    // the operator's own guess at a tool (ENG-5836: look_at_screen, then "I can't scroll the page from here").
    const quick = noFast ? null : computerTasksRef.current?.fastAnswer?.(request);
    if (quick) return quick.then((line) => line ?? operateFromCallRef.current(request, { filler, say, noFast: true }));
    askedAtRef.current = Date.now();
    // The person's request, kept a few minutes as the objective words that only steer toward it keep (simple mode).
    computerTasksRef.current?.noteRequest?.(request);
    let serverDetail = '';
    return runOperator({
    request,
    filler,
    say,
    // Words for the computer run open now go to it, never to a tool the model picks (smoke test 4).
    owns: (words) => computerTasksRef.current?.owns?.(words) === true,
    // The computer run's own line comes back said as it is: no operator round to compose it again.
    asIs: (name, result) => name === 'operate_computer' && computerTasksRef.current?.spokenAsIs?.(result) === true,
    // The computer can be used now (desktop, Computer control on and allowed), so the step loop runs: only then is an
    // unbacked screen claim handed to it; otherwise the operator's words are said as they are.
    canOperate: () => host.computerScreenReady() === true,
    // Anton has an open question: only then may a bare yes go to it.
    antonAsking: () => tasksRef.current.some((t) => openNeeds(liveStepsRef.current[t.id]).length > 0),
    history: voiceHistoryRef.current,
    snapshot: () => describeScreen({
      ...callScreenRef.current, tasks: tasksRef.current, callTaskId: callTaskIdRef.current, working: callWorkRef.current.all(),
      browserPage: pageOriginForContext(carriedPageRef.current?.() || ''),
      artifacts: artifactsOnScreen(),
      waiting: tasksRef.current
        .map((t) => ({ id: t.id, title: t.title, needs: openNeeds(liveStepsRef.current[t.id]) }))
        .filter((w) => w.needs.length),
    }),
    widgets: widgetsOnScreen,
    // With Computer control on: the screen (cached, never waited on past 200 ms) and Anton's work here.
    // On a Mac: the installed apps; with Computer control on, the screen too (cached, never waited on past 200 ms) and Anton's work here.
    context: host.computerCapabilities().includes('open_app') ? async () => {
      const ready = host.computerScreenReady();
      // Cowork in front describes itself from its own state.
      const screen = ready ? withCowork(await screenContextRef.current.get(), {
        ...callScreenRef.current, browserPage: pageOriginForContext(carriedPageRef.current?.() || ''), artifacts: artifactsOnScreen(),
      }) : null;
      if (import.meta.env?.DEV) {
        // Dev: each turn's screen, sent or why not (the console, and the recording folder when set).
        // Beside the turn, never in its way: the status read (a helper poll) doesn't hold the 200 ms context.
        const why = screenContextRef.current.why?.();
        void host.computerControl.getStatus().catch(() => null).then((status) => {
          const turn = turnScreenDebug({ capabilities: host.computerCapabilities(), ready, screen, why, status });
          console.debug('[voice] turn screen', turn);
          void host.computerNav?.('turn_debug', { turn }).catch?.(() => {});
        });
      }
      return {
        ...(ready ? { screen, work: describeWork({ tasks: tasksRef.current, currentTask: callScreenRef.current.currentTask }) } : {}),
        installed_apps: await appListRef.current.get(),
        cowork: await coworkContextRef.current(),
      };
    } : null,
    actions: callActions,
    // The server split it already (#1419: a look's answer and its detail).
    onDetail: (detail) => { serverDetail = detail; },
    // Dev (the voice test harness): each round's route and calls.
    onRound: import.meta.env?.DEV ? (round) => sendDevText(host.computerNav, 'operator_round', round) : null,
    // Dev (the call log): each operator call, its arguments redacted, and its answer.
    onCall: import.meta.env?.DEV ? (call) => sendDevText(host.computerNav, 'operator_call', operatorCallRow(call)) : null,
  }).then((said) => {
    setCallDetailRead(false);
    if (serverDetail) { setCallDetail(serverDetail); return said; }
    // Spoken short; the whole of a long answer shows on screen.
    const { spoken, detail } = splitAnswer(said);
    setCallDetail(detail);
    return spoken;
  });
  };
  // The current task's project's tasks, for the browser pane's list of the
  // project's browsers (ENG-4138, prototype).
  const projectTasksForBrowsers = useMemo(() => {
    if (!currentTask) return null;
    const project = currentTask.projectName || 'general';
    return tasks
      .filter((t) => (t.projectName || 'general') === project && /^[A-Za-z0-9_-]{1,64}$/.test(String(t.id)))
      .slice(0, 100)
      .map((t) => ({ id: t.id, title: t.title }));
  }, [tasks, currentTask]);
  /* Show browser from Home or Projects: the task view's pane, beside the page
     (on the web, over it when the window is narrow), so the page stays usable. On the
     web it shows at once, with the start page, while the browser opens. */
  // The Use Case Gallery takes the docked spot beside Home, so a browser
  // opened there floats over the page instead of hiding the gallery.
  const offTaskPaneFloats = (host.isWeb && isNarrow) || isMobile || !(route === 'home' || route === 'projects') || (route === 'home' && gallery.open);
  const offTaskPaneProps = {
    floating: offTaskPaneFloats,
    // The frame floats below paneFloats' width too, where a divider has no edge to move.
    resizer: offTaskPaneFloats || paneFloats ? null : (
      <Resizer
        areaRef={offTaskAreaRef}
        label={i18n.t('browser.resize', { ns: 'chat' })}
        share={offTaskBrowserPane.share}
        resizing={offTaskBrowserPane.resizing}
        onResizing={offTaskBrowserPane.setResizing}
        onShare={offTaskBrowserPane.setShare}
      />
    ),
    taskKey: route,
    agentLabel,
    onClose: closeOffTaskBrowser,
    onOpenUrl: openOffTaskBrowser,
    onSend: sendFromOffTaskBrowser,
    // The viewer's address bar fills Home's composer, for the person to send.
    onDraft: (text) => {
      if (route !== 'home') setRoute('home');
      setComposerPrefill({ text, bump: Date.now(), append: true });
    },
  };
  const offTaskPane = offTaskBrowserOpen && browserSwitchShown && route !== 'task' && (offTaskBrowser || (host.isWeb && !offTaskBlank) ? (
    <BrowserPanel
      {...offTaskPaneProps}
      sessionId={offTaskBrowser?.sessionId ?? null}
      startBlank={!offTaskBrowser || offTaskBrowser.blank}
      onPageUrl={(url) => { offTaskPageUrlRef.current = url; }}
    />
  ) : offTaskBlank ? <BlankBrowserPanel {...offTaskPaneProps} /> : null);
  const dockOffTask = Boolean(offTaskPane) && !offTaskPaneFloats;
  // The same elements with the pane or without, so the page (and what is
  // typed in its composer) stays as it is when the pane opens beside it.
  const besideOffTask = (view) => (
    <div
      ref={offTaskAreaRef}
      className={`flex-1 min-h-0 ${dockOffTask ? 'grid' : 'flex flex-col'}`}
      style={dockOffTask ? { gridTemplateColumns: browserGridColumns(offTaskBrowserPane.share) } : undefined}
    >
      <div className="min-w-0 min-h-0 flex-1 flex flex-col">{view}</div>
      {dockOffTask && offTaskPane}
    </div>
  );
  // The Use Case Gallery column: docked beside Home while the browser pane is
  // not, a sheet over Home on a phone. The wrapper is the same element open or
  // shut, so Home, and what is typed in it, is not remounted when it opens.
  // Counts the times the person went back from the gallery's use case to the
  // use cases, so Home drops the use case from its box too (HomeView's
  // useCaseClearRequest).
  const [useCaseClearRequest, setUseCaseClearRequest] = useState(0);
  // Counts the times the person closed the gallery while it showed a use
  // case, so Home drops an untouched use case (HomeView's useCaseLeaveRequest).
  const [useCaseLeaveRequest, setUseCaseLeaveRequest] = useState(0);
  const galleryColumn = gallery.open && route === 'home' && (
    <GalleryColumn
      manifest={gallery.manifest}
      failure={gallery.failure}
      onRetry={gallery.retry}
      onHide={(how) => {
        // Closed by the person on a use case: Home gives the use case back
        // to its buttons if nothing was written for it yet (HomeView's
        // useCaseLeaveRequest), and the gallery forgets it with Home, so it
        // opens next on every use case. A start closes it too, and keeps the
        // use case.
        const untouched = releasesUseCase({ draft: getDraft('new'), attachmentCount: composerAttachments.length });
        if (gallery.close(how, { untouched })) setUseCaseLeaveRequest((n) => n + 1);
      }}
      onStart={gallery.start}
      filesAttached={composerAttachments.length > 0}
      setupNeeded={(health.config_ready ?? settings.configReady) !== true}
      onOwnWork={() => {
        gallery.hide('own_work');
        setOwnWorkRequest(Date.now());
      }}
      openExternal={(url) => host.openExternal(url)}
      focusSearch={gallery.focusSearch}
      place={gallery.place}
      onPlaceChange={gallery.setPlace}
      onClearMode={() => {
        gallery.clearMode();
        setUseCaseClearRequest((n) => n + 1);
      }}
      pickedStart={gallery.pickedStart}
      onPickStart={gallery.pickStart}
      onPickUseCase={gallery.openUseCase}
      variant={isMobile ? 'sheet' : 'panel'}
      reserveCorner={!isMobile}
    />
  );
  const galleryDocked = Boolean(galleryColumn) && !isMobile && !dockOffTask;
  const galleryShown = galleryDocked || (isMobile && Boolean(galleryColumn));
  const besideGallery = (view) => (
    <div className={`flex-1 min-h-0 ${galleryDocked ? 'grid grid-cols-[minmax(0,1fr)_minmax(340px,440px)]' : 'flex flex-col'}`}>
      <div className="min-w-0 min-h-0 flex-1 flex flex-col">{view}</div>
      {galleryDocked && galleryColumn}
    </div>
  );
  // An ended voice call only shows its card: the call button dismisses it and starts anew.
  const noCallRunning = !voiceCallRunning(voiceCall.phase);
  // The composers' dictate mic (ENG-4630): the call's lane, so only where live
  // voice is served through MindsHub, and not during a call, which holds the
  // microphone. Not tied to the voice agent setting: it only types.
  const dictationAvailable = voiceOn && llmViaMindsHub(settings) && noCallRunning;
  // Voice calls only where the LLM provider is MindsHub: the call runs on
  // MindsHub. With another provider every call button is hidden.
  const voiceOffered = llmViaMindsHub(settings) && voicePrefs.enabled;
  // A call back needs voice calls on.
  callBackSeenRef.current = { canCallBack: voiceOn && voiceOffered };
  const startVoiceCall = voiceOn && voiceOffered && noCallRunning
    ? ({ invokedAt = null } = {}) => {
      callTaskIdRef.current = route === 'task' && currentTask ? currentTask.id : null;
      // Calling while a call back is due: the work goes on, and its result is
      // said on this call. Work left over with nothing running anywhere is
      // stale: it would hold the call busy for good.
      if (!callBackRef.current) {
        const history = [];
        voiceHistoryRef.current = history;
        callFoundRef.current = new Map();
        computerRecapRef.current = '';
        // What the computer did on earlier calls: in this call's history, and one line for it to start with.
        void Promise.resolve(host.computerNav?.('recent_results', {})).then((answer) => {
          if (voiceHistoryRef.current !== history || !Array.isArray(answer?.results)) return;
          seedComputerResults(history, answer.results);
          computerRecapRef.current = computerRecap(answer.results);
          // Dev (the voice test harness): whether the new call started knowing the earlier calls' results.
          if (import.meta.env.DEV) sendDevText(host.computerNav, 'recap', { results: answer.results.length, chars: computerRecapRef.current.length });
        }).catch(() => {});
      }
      const anythingRunning = Boolean(activeStreamingTaskIdRef.current) || tasksRef.current.some(isRunning)
        || Object.values(messageQueueRef.current).some((queue) => queue?.length);
      if (!anythingRunning) callWorkRef.current.clear();
      callBackRef.current = false;
      setCallBackPending(false);
      // A new call shows nothing of the last one's.
      setCallDetail('');
      setCallDetailRead(false);
      void voiceCall.start({ voice: getVoicePrefs().voice, invokedAt });
    }
    : null;
  /* The desktop widget's voice is this call: main hands its hold-to-talk
     actions here, and gets the call's state back for the widget. */
  const startVoiceCallRef = useRef(null);
  startVoiceCallRef.current = startVoiceCall;
  const voiceCallRef = useRef(voiceCall);
  voiceCallRef.current = voiceCall;
  // Whether the floating widget is up (main's Computer control status).
  const [computerWidgetShown, setComputerWidgetShown] = useState(false);
  useEffect(() => {
    if (!host.supportsComputerControl) return undefined;
    let live = true;
    const take = (status) => { if (live) setComputerWidgetShown(status?.widgetShown === true); };
    void host.computerControl.getStatus().then(take).catch(() => {});
    const off = host.computerControl.onStatus(take);
    return () => { live = false; off?.(); };
  }, []);
  // ENG-5836: Anton's desktop tool asks the call (tell, do, cancel); main answers the rest.
  useEffect(() => {
    if (!host.supportsComputerControl || !host.computerControl.onAntonRequest) return undefined;
    return host.computerControl.onAntonRequest((request, answer) => {
      const tell = (content, item) => callNeedsSeenRef.current.voiceCall?.tell(content, item);
      void answerAntonRequest(request, { tell, tasks: computerTasksRef.current })
        .then(answer, () => answer({ ok: false, error: { code: 'no_desktop', message: 'The desktop failed to answer.' } }));
    });
  }, []);
  useEffect(() => {
    if (!host.supportsComputerControl) return undefined;
    const unavailable = () => host.computerControl.reportCallState({ ...callSnapshot(voiceCallRef.current, callHandsFreeRef.current), phase: 'unavailable' });
    return host.computerControl.onCallControl((action, at) => {
      const call = voiceCallRef.current;
      const running = voiceCallRunning(call.phase);
      if (action === 'stop_task') {
        computerTasksRef.current?.stop();
        return;
      }
      // Esc, maybe the first of a pair (main sends it only while Esc twice is armed): the call's log has it.
      if (action === 'stop_key') { sendDevText(host.computerNav, 'stop_key', { press: 1, call: running }); return; }
      // Esc twice: everything voice runs stops, and the call ends.
      if (action === 'stop_all') {
        callHandsFreeRef.current = false;
        const widgetGoals = [...generatingRef.current.keys(), ...updatingWidgetRef.current];
        generatingRef.current.clear();
        updatingWidgetRef.current.clear();
        stopEverything({
          tasks: computerTasksRef.current,
          widgetGoals,
          failWidget: (goal, reason) => { void Promise.resolve(host.computerNav?.('widget_progress', { goal_id: goal, status: 'failed', reason })).catch(() => {}); },
          callRunning: running,
          endCall: () => { void call.hangUp(); },
          log: (event, fields) => sendDevText(host.computerNav, event, fields),
        });
        return;
      }
      // The widget's Mute: the call stays, its microphone off or back on.
      if (action === 'mic_off' || action === 'mic_on') {
        if (running) call.setMic(action === 'mic_on');
        return;
      }
      if (action === 'end') {
        callHandsFreeRef.current = false;
        if (running) void call.hangUp();
        return;
      }
      if (action === 'talk_up') {
        if (running && !callHandsFreeRef.current) call.setMic(false);
        return;
      }
      // talk_down, hands_free: start the call, or join the one that runs, and open the microphone.
      callHandsFreeRef.current = action === 'hands_free';
      if (!running) {
        if (call.phase === 'ended') call.dismiss();
        const start = startVoiceCallRef.current;
        if (!start) { unavailable(); return; }
        callComputerRef.current = true;
        start({ invokedAt: at });
        return;
      }
      callComputerRef.current = true;
      if (call.lingering) call.resume();
      call.setMic(true);
    });
  }, []);
  // The call's state for the widget: at each change, and its levels while it runs.
  const callLive = voiceCallRunning(voiceCall.phase);
  useEffect(() => {
    if (!callLive) callComputerRef.current = false;
    if (!host.supportsComputerControl) return undefined;
    // The computer task's status and what it is doing: the widget's legend.
    const pending = () => voiceWorkPending({ tasks: computerTasksRef.current, generating: generatingRef.current, updating: updatingWidgetRef.current, callWork: callWorkRef.current });
    const report = () => host.computerControl.reportCallState(callSnapshot(
      voiceCallRef.current, callHandsFreeRef.current,
      lookingRef.current ? lookingTask(lookingRef.current) : null,
      agentLabelRef.current, callDetailRef.current, pending(),
    ));
    report();
    if (!callLive) {
      // With no call, only whether voice work is pending (it arms Esc twice): sent when it changes.
      let was = pending();
      const watch = setInterval(() => { const now = pending(); if (now !== was) { was = now; report(); } }, 500);
      return () => clearInterval(watch);
    }
    const timer = setInterval(report, 100);
    return () => clearInterval(timer);
  }, [callLive, voiceCall.phase, voiceCall.micOn, voiceCall.agentSpeaking, voiceCall.working, voiceCall.notice, voiceCall.captions]);

  // The voice call's button: a click starts a voice call; while one runs it
  // shows that, and the call's card ends it. On a desktop it takes Send's
  // place in an empty composer (ENG-5106); on a phone it sits in the top bar.
  let voiceCallShortcut = null;
  if (!voiceOffered && voiceCall.phase === 'idle') {
    voiceCallShortcut = null;
  } else if (voiceCall.lingering) {
    // Fading out, still listening: the button brings the call back as an ordinary one.
    voiceCallShortcut = { label: tApp('voiceCall.backToCall', { agent: agentLabel }), live: true, onClick: () => voiceCall.resume() };
  } else if (voiceCallRunning(voiceCall.phase)) {
    voiceCallShortcut = { label: tApp('voiceCall.onCall', { agent: agentLabel }), live: true };
  } else if (startVoiceCall) {
    voiceCallShortcut = {
      label: callBackPending ? tApp('voiceCall.callBackPending', { agent: agentLabel }) : tApp('voiceCall.call', { agent: agentLabel }),
      onClick: () => { if (voiceCall.phase === 'ended') voiceCall.dismiss(); startVoiceCall(); },
    };
  } else if (voiceOn) {
    voiceCallShortcut = {
      label: tApp('voiceCall.anotherCall'),
      disabled: true,
    };
  }
  // Where live voice isn't served (or not yet known), no call button shows.
  const composerVoiceCall = isMobile ? null : voiceCallShortcut;
  // For the artifact viewer, which covers the floating card: the same button,
  // and the card to show inside it while a call is up.
  // What Anton is doing for the call, on its card (ENG-5766).
  const voiceActivity = voiceCallRunning(voiceCall.phase) ? callActivity({ works: callWorkRef.current.all(), tasks }) : null;
  const voiceCallCard = voiceCall.phase !== 'idle' && !computerWidgetShown ? <VoiceCallWindow docked call={voiceCall} agentLabel={agentLabel} activity={voiceActivity} detail={callDetail} detailRead={callDetailRead} feed={callFeed} /> : null;
  const voiceCallCtx = { shortcut: voiceCallShortcut, card: voiceCallCard };
  const offTaskShortcuts = (
    // The browser's button only while the shared browser is on (Settings, beta) and offered.
    <TopShortcuts onShowBrowser={browserSwitchShown ? () => setOffTaskBrowserOpen(true) : null} />
  );
  // Where the call's card goes: in the sidebar above its footer while the
  // sidebar is docked open, floating in that corner otherwise.
  const dockVoiceCall = !isMobile && !sidebarPopout && !sidebarCollapsedEffective;
  // One voice surface at a time: while the floating widget is up it is the
  // call's card, and the window shows none of its own (ENG-5748).
  const voiceCardHere = !computerWidgetShown;
  // Folded to its icon rail, the sidebar holds the call's button above the
  // account avatar (ENG-4923), and the card floats just past the rail.
  const railVoiceCall = !isMobile && !sidebarPopout && sidebarCollapsedEffective;
  // On a phone, in a task, the card is Home's, pinned under the top bar
  // (ENG-6038); ChatView's phone dock holds it so it hides while the browser
  // is expanded.
  const callInTaskOnPhone = isMobile && route === 'task' && Boolean(currentTask) && !showConversationError && !showConversationLoading;

  const drainNextQueuedMessage = (preferredTaskId) => {
    /*
     * Turns in different conversations run side by side (ENG-4635): another
     * conversation streaming doesn't hold this one's queue. This used to
     * return whenever any conversation held the shared slot, so a task whose
     * turn had ended kept its queued message until every other task finished.
     *
     * A conversation with a live stream is still running its own turn, which a
     * follow-up would replace (registerStream aborts it). Its own terminal drops
     * the record before it drains, so its follow-up goes out then. One a send is
     * still setting up a turn in is skipped the same way: that turn drains it.
     * One being stopped or having a turn deleted is skipped too: Stop drops what
     * was queued before the click, and Stop or the delete drains the rest itself.
     */
    const skipped = new Set(Object.keys(messageQueueRef.current)
      .filter((cid) => hasLiveTurnHere(cid) || settingUpRef.current.has(cid)));
    const taskId = selectNextQueuedTask(
      messageQueueRef.current,
      new Set(tasksRef.current.map((t) => t.id)),
      preferredTaskId,
      skipped,
    );
    if (!taskId) return;
    const targetTask = tasksRef.current.find((t) => t.id === taskId);
    if (!targetTask) return;
    // Its add-on request is still out ("Add to current task", or a mid-task
    // send holding its place): sending it now as well could run it twice, and
    // skipping it would run later messages first. That request drains again
    // once it is answered.
    if (queueHead(taskId)?.addonPending) return;
    const next = popQueueHead(taskId);
    if (!next) return;
    // handleSendInTask can reject (answer submit, or attachment resolution).
    // The item is already popped, so a bare then() would both surface an
    // unhandled rejection AND silently lose the message + its file. Put it back
    // on the queue instead — it stays visible as "queued" rather than
    // vanishing, and handleSendInTask surfaces why it failed.
    // null, not left out, for a message sent with no doc: it must not take
    // the view as it is now.
    const docChoices = { output: next.output, docContext: next.docContext ?? null };
    Promise.resolve().then(() => handleSendInTask(next.text, next.attachments || [], {
      targetTask,
      disabledConnections: next.disabledConnections,
      ...docChoices,
      ...(next.origin === 'voice' ? { origin: 'voice' } : {}),
    })).then((sent) => {
      // Nothing ran: whatever follows this item to its turn's end (queueWatch) stops waiting.
      if (sent === false) reportTurnEnd([taskId], { error: 'not sent' });
    }).catch(() => {
      enqueueMessage(taskId, next.text, next.attachments || [], next.disabledConnections || [], docChoices);
    });
  };
  // Keep the mount-frozen reconnect closure pointed at the current drain (and
  // thus the current handleSendInTask). See the ref declaration above.
  drainNextQueuedMessageRef.current = drainNextQueuedMessage;

  // ── Addressing an artifact comment with the agent ──────────────────────
  // Two callbacks, one decision. The viewer asks which chat a repair belongs to
  // BEFORE minting the repair record (cowork-server only finishes a handoff in
  // the turn whose conversation matches the id on it), then hands the prompt
  // back to be sent. The resolution is carried between the two here so the send
  // can't pick a different chat than the repair is bound to.
  const artifactRepairTargetRef = useRef(null);
  // Every chat's transcript by id, for the viewer on the Artifacts page.
  const artifactTranscripts = useMemo(() => transcriptLookup(tasks), [tasks]);

  const resolveArtifactRepairConversation = useCallback(async (artifact) => {
    let fetched = null;
    const target = await resolveRepairConversation({
      artifact,
      tasks: tasksRef.current,
      // Kept so the send hydrates the chat from this fetch instead of repeating it.
      fetchConversation: async (id) => {
        fetched = await loadConversation(id);
        return fetched;
      },
    });
    artifactRepairTargetRef.current = target.id ? { ...target, loaded: fetched } : null;
    // Adopt the record now: an origin chat older than the capped recents fetch
    // is unknown to `tasks`, and the send below appends the turn through it.
    if (target.id) {
      setTasks((prev) => (
        prev.some((t) => String(t.id || '') === target.id) ? prev : [target.task, ...prev]
      ));
    }
    return target.id;
  }, []);

  const projectOfArtifact = (artifact) => projects.find((item) =>
    String(item.id || '') === String(artifact?.projectId || ''))
    || projects.find((item) => item.name === artifact?.projectName)
    || null;
  // Whether `id` already names a chat here. One is never handed to
  // handleSendFromHome, which would build a second, empty task under that
  // chat's key: its history gone from view, a new session streamed into it.
  const namesChat = (id, artifact) => !!id
    && (tasksRef.current.some((t) => String(t.id || '') === id) || id === originConversationId(artifact));

  // `attachments`: pending image attachments (lib/imageAttachments) that ride
  // with the prompt, uploaded on send as the composer's are (ENG-4410).
  // `inBackground`: the viewer stays open and follows the turn itself (its
  // chat bar mirrors the reply, ENG-4560), so the chat is loaded and the turn
  // sent without showing it. Otherwise (a live app's launch) the chat opens.
  const addressArtifactWithAgent = async ({ artifact, prompt, conversationId, attachments = [], inBackground = false }) => {
    const project = projectOfArtifact(artifact);
    const id = String(conversationId || '');
    let target = artifactRepairTargetRef.current;
    artifactRepairTargetRef.current = null;
    // An existing chat the resolution held here is not for (another one
    // landed in between): resolve it again rather than start a new chat
    // under its id.
    if (target?.id !== id && namesChat(id, artifact)) {
      await resolveArtifactRepairConversation(artifact);
      target = artifactRepairTargetRef.current;
      artifactRepairTargetRef.current = null;
    }
    // Only resume a chat the repair was actually minted against; anything else
    // (no origin, unreachable chat, a stale resolution) starts a new one, under
    // the id the viewer minted for it when that one is new.
    if (!target || !id || target.id !== id) {
      // A new chat owes nothing to the composer of the chat that was open last.
      // Export's copy request is titled by its short line, as its turn shows it.
      const deckCopy = parseDeckCopyPrompt(prompt);
      return sendFromApp(prompt, {
        project,
        conversationId: namesChat(id, artifact) ? null : id || null,
        disabledConnections: [],
        attachments,
        background: inBackground,
        title: deckCopy ? i18n.t(deckCopyLineKey(deckCopy.format), { ns: 'chat' }) : undefined,
      });
    }
    const targetTask = tasksRef.current.find((t) => String(t.id || '') === target.id) || target.task;
    // Every refusal is settled while the viewer is still open to report it:
    // switching to the chat first would unmount the viewer and drop its message.
    // Returning false makes the viewer cancel the repair.
    const targetProject = projects.find((item) => item.id === targetTask.projectId);
    if (targetProject && !canRunProject(targetProject)) return false;
    // The optimistic flag set below keeps the `/c/:id` loader from hydrating
    // the chat, so load it here, alongside the provider check, unless the
    // resolver just fetched it (an origin chat missing from recents).
    const [ready, loaded] = await Promise.all([
      ensureProviderReady(),
      target.loaded || loadConversation(target.id, { timeoutMs: SHORT_REQUEST_TIMEOUT_MS }).catch(() => null),
    ]);
    if (!ready) return false;
    // Deleted since the resolver saw it: there is no chat left to resume. Drop
    // the local record (list refreshes keep local-only rows), so the next try
    // resolves to a new chat.
    if (loaded?.status === 'not_found') {
      deletedTaskIdsRef.current.add(target.id);
      setTasks((prev) => prev.filter((t) => String(t.id || '') !== target.id));
      return false;
    }
    // The loader must not re-hydrate over the turn while it runs. The flag drops
    // when the turn ends, or below when no turn starts.
    markOptimisticConversation(target.id);
    // A failed load still sends: the repair is already bound to this chat.
    if (inBackground) {
      // Loaded all the same, so the chat holds its history when it is opened
      // mid-turn (the flag above keeps the loader from doing it then).
      if (loaded?.status === 'ok') {
        hydrateConversation(target.id, { task: loaded.task, id: target.id, knownIds: loaded.knownIds }, { visit: false });
      }
    } else {
      if (loaded?.status === 'ok') {
        openConversation(target.id, { task: loaded.task, id: target.id, knownIds: loaded.knownIds });
      }
      selectTask(target.id);
    }
    let started = false;
    try {
      // Queued when the chat is busy, including a turn waiting on the agent's
      // question: the repair prompt is not the user's answer to it.
      started = await handleSendInTask(prompt, attachments, { targetTask, skipPendingAnswer: true, holdsOptimistic: true });
    } finally {
      if (!started) clearOptimisticConversation(target.id);
    }
    return started;
  };

  // ── "Edit with agent" on a doc opened from the library ─────────────────
  // Sent as the doc beside its chat would send it: a message in the chat the
  // doc came from (queued there if a turn runs), with the same docRequest,
  // the doc docked beside it, and none of the composer's staged files. A doc
  // with no chat to go back to (made before provenance, its chat deleted,
  // moved to another project or unreadable now) starts a new chat, the doc
  // docked beside that.
  // `inBackground`: the doc's preview stays open and follows the turn itself
  // (its ask bar mirrors the reply), so the chat is neither shown nor given
  // the doc. `onChat(id, messages, message)` hears the chat, its messages so
  // far and the text about to go out, before it does. `conversationId`: the
  // chat an earlier ask from the same preview went to, which a doc with no
  // chat of its own joins again rather than starting one per ask.
  // { taskId, placeholderId?, artifact, tabId?, view? }: a doc or an artifact to
  // open beside that chat once it shows.
  const [toDock, setToDock] = useState(null);
  const editDocWithAgent = async ({
    artifact, message, docRequest, attachments = [], onTurnEnd, inBackground = false, onChat, conversationId = null,
  }) => {
    const target = await resolveRepairConversation({
      artifact,
      tasks: tasksRef.current,
      fetchConversation: fetchSessionResult,
    });
    const earlier = String(conversationId || '');
    const chatId = target.id
      || (earlier && tasksRef.current.some((t) => String(t.id || '') === earlier) ? earlier : '');
    // A listed chat this window has not read is read now: the turn about to
    // start keeps the route loader off it, so it would show without its history.
    let chat = chatId ? (tasksRef.current.find((t) => String(t.id || '') === chatId) || target.task) : null;
    if (chat && (chat.messagesStatus === 'loading' || chat.messagesStatus === 'unavailable')) {
      const read = await fetchSessionResult(chatId);
      chat = read.status === 'ok' ? { ...chat, ...read.task } : null;
    }
    if (!chat) {
      // A real id from the start, so the doc docked beside the new chat stays
      // there (a tmp- id changes, and the column follows the chat's id). With
      // no provider set up the send stops at a placeholder chat that says so;
      // the doc goes beside that one.
      const id = allocateConversationId();
      const placeholderId = `tmp-${Date.now()}`;
      if (!inBackground) setToDock({ taskId: id, placeholderId, artifact });
      onChat?.(id, [], message);
      return sendUntilTurnEnd({
        taskId: id, onTurnEnd, queueWatch: callQueueWatchRef.current,
        send: () => sendFromApp(message, {
          project: projectOfArtifact(artifact), conversationId: id, placeholderId, docRequest, attachments,
          background: inBackground,
        }),
      });
    }
    const loaded = chat;
    // The record as listed needs no write: one in a running turn would lose
    // the stream's updates made since it was read.
    if (!tasksRef.current.includes(loaded)) {
      setTasks((prev) => (prev.some((t) => String(t.id || '') === chatId)
        ? prev.map((t) => (String(t.id || '') === chatId ? loaded : t))
        : [loaded, ...prev]));
    }
    // The `/c/:id` loader must not re-hydrate over the transcript we hold
    // while the turn is in flight; the flag drops when the turn completes, or
    // below when no turn starts.
    markOptimisticConversation(chatId);
    if (!inBackground) {
      setToDock({ taskId: chatId, artifact });
      selectTask(chatId);
    }
    onChat?.(chatId, loaded.messages || [], message);
    let started = false;
    try {
      // The chat's own connections: the composer's are still those of the
      // chat it last showed, until this one renders. Queued behind a turn
      // waiting on the agent's question, never taken as the answer to it.
      started = await handleSendInTask(message, attachments, {
        targetTask: loaded, docRequest, disabledConnections: loaded.disabledConnections ?? [], skipPendingAnswer: true,
        holdsOptimistic: true, onTurnEnd,
      });
    } finally {
      if (!started) clearOptimisticConversation(chatId);
    }
    return started;
  };

  // Submit a data-vault form. Drives a fresh assistant turn from the
  // cowork agent endpoint instead of the LLM — same SSE stream shape,
  // same React state machine. The user sees a normal Anton bubble
  // appear after they submit; under the hood the LLM never read the
  // values. Mirrors handleSendInTask but wired to streamDataVaultSubmission.
  const handleSubmitDataVaultForm = (submission) => {
    if (!currentTask) return;
    const id = currentTask.id;
    // A pending recovery would rewrite its live row as the failed turn's answer,
    // so it starts after; returned so the form stays busy and shows errors meanwhile.
    const recovering = recoveringRef.current.get(id);
    if (recovering) return Promise.all([...recovering]).then(() => handleSubmitDataVaultForm(submission));
    const { formId, formSpec, values, skipped, name, method } = submission;

    setTasks((prev) => prev.map((t) =>
      t.id === id
        ? { ...t, status: 'active' }
        : t,
    ));

    let streamState = initialStreamState();
    // See handleSendInTask for the rationale — the datavault stream's
    // `response.created` carries the server-minted id when the client
    // sent a `tmp-connect-…` tmp id. Adopting it here keeps the local
    // task keyed against the same id the server is persisting under,
    // so a subsequent fetchSessions doesn't end up with two rows for
    // the same conversation.
    let resolvedId = id;
    const adoptServerId = (sid) => {
      if (!sid || sid === resolvedId) return;
      const previousId = resolvedId;
      resolvedId = sid;
      // Carry over a reply the user started typing under the tmp- id.
      moveDraft(previousId, sid);
      markOptimisticConversation(sid);
      setTasks((prev) => prev.map((t) => (
        t.id === previousId || t.id === id ? { ...t, id: sid, renamedFrom: t.id } : t
      )));
      if (activeStreamingTaskIdRef.current === previousId) {
        activeStreamingTaskIdRef.current = sid;
      }
      if (settingUpRef.current.delete(previousId)) settingUpRef.current.add(sid);
      rekeyStream(previousId, sid);
      setActiveTaskId((curr) => (curr === previousId ? sid : curr));
      migrateQueuedMessages([previousId, id], sid);
      // Migrate the formStore entry so the DataVaultFormPanel
      // (which re-subscribes under the new id) and incoming
      // data-vault-form-patch blocks (keyed to the new id) both
      // find the form. Without this the panel loses its spec and
      // the success patch falls through to a bare setForm.
      moveDataVaultForm(previousId, sid);
    };

    const flushStreaming = () => {
      if (!isCurrentStream(resolvedId || id, vaultCtrl)) return;
      setTasks((prev) => prev.map((t) => {
        if (t.id !== id && t.id !== resolvedId) return t;
        const msgs = removeThinkingPlaceholder(stripStreaming(t.messages));
        return { ...t, messages: [...msgs, {
          role: '_streaming',
          content: answerBody(streamState),
          _roundText: roundText(streamState),
          steps: streamState.steps,
          currentThought: streamState.currentThought,
          firstTake: visibleFirstTake(streamState.firstTake),
          webSources: streamState.webSources,
          webSearching: streamState.webSearching,
          stepSources: streamState.stepSources,
          startedAt: streamState.startedAt,
          streamStatus: streamState.status,
          harness: streamState.harness,
        }] };
      }));
    };

    reserveStreamSlot(id);
    const streamFlush = frameScheduler(() => flushSync(flushStreaming));
    // Same superseded guard the other three stream sites carry, in the same
    // order: read → release → (`cancelled` bail, where the transport
    // reports one). It is not enough that "this stream cannot carry ask_user"
    // — that is a claim about today's server, while onEvent below pushes
    // through the same `updateLiveStepsAndDrainQueue` and `reduceStream` as
    // every other site. Two ways a superseded data-vault stream would
    // otherwise stall the composer:
    //   (a) its late onEvent overwrites liveStepsRef[cid] with its own steps,
    //       masking a newer run's pending question — no ask_user needed on
    //       this stream at all;
    //   (b) its late onDone/onError deletes the newer run's entry.
    // Either way the composer stops redirecting, the next send is queued
    // behind a turn that cannot complete, and it sits there until the
    // server's 300 s question timeout.
    const vaultCtrl = streamDataVaultSubmission({
      formId,
      // Pass the local id only when it's a real server id — otherwise
      // send null so the server mints a fresh canonical id. (The
      // server has a defensive guard for this too, but skipping the
      // tmp- id at the wire saves a round-trip's worth of confusion.)
      conversationId: id && !String(id).startsWith('tmp-') ? id : null,
      formSpec,
      values,
      skipped,
      name,
      method,
      onEvent(ev) {
        if (!isCurrentStream(resolvedId || id, vaultCtrl)) return;
        const sid = ev?.conversation_id || ev?.response?.conversation_id;
        if (sid) adoptServerId(sid);
        // A custom connector's test waiting on the user: its id goes to the
        // panel's own store, never into the stream state or the message.
        if (applyConnectorTestEvent(resolvedId || id, ev)) return;
        // A preview check is answered here and left out of the steps.
        handleArtifactCheckEvent(ev);
        streamState = reduceStream(streamState, ev);
        stampUserMessageIdOnTasks([resolvedId, id], streamState.userMessageId);
        updateLiveStepsAndDrainQueue([resolvedId, id], streamState.steps);
        // The probe's `data-vault-form-patch` success signal travels
        // inside the SSE body text, but MarkdownCode can't process it
        // (the streaming message has complete=false, and the final
        // assistant message mounts as historical). Detect the terminal
        // `response.completed` event with status "success" and flip
        // the form store directly so the DataVaultFormPanel shows the
        // success state and the user can dismiss the modal.
        if (ev?.type === 'response.completed') {
          const cid = resolvedId || id;
          const currentForm = getDataVaultForm(cid);
          if (currentForm) {
            const respStatus = ev?.response?.status;
            if (respStatus === 'success') {
              patchDataVaultForm(cid, {
                form_id: currentForm.form_id,
                _is_probing: false,
                _is_success: true,
                status_text: null,
                form_error: null,
              });
              trackDataSourceConnected(formSpec?._connector_id || formSpec?.engine || currentForm._connector_id || currentForm.engine || name || 'unknown');
            } else if (respStatus === 'retry' || respStatus === 'failed') {
              patchDataVaultForm(cid, {
                form_id: currentForm.form_id,
                _is_probing: false,
                _is_success: false,
                status_text: null,
              });
            }
          }
        }
        streamFlush.request();
      },
      onChunk(chunk, sid) {
        if (!isCurrentStream(resolvedId || id, vaultCtrl)) return;
        if (sid) adoptServerId(sid);
        // data-vault-form-patch blocks are delivered as complete deltas —
        // parse and apply them immediately so the panel can show the
        // spinner (_is_probing), status updates, and the error card
        // (form_error) in real-time without waiting for MarkdownCode.
        const patchMatch = /```data-vault-form-patch\n([\s\S]*?)\n```/.exec(chunk);
        if (patchMatch) {
          try {
            const patch = JSON.parse(patchMatch[1]);
            patchDataVaultForm(resolvedId || id, patch);
          } catch {}
        }
      },
      onDone(sid) {
        streamFlush.flushPending();
        const superseded = !isCurrentStream(resolvedId || id, vaultCtrl);
        releaseStream(resolvedId || id, vaultCtrl);
        if (superseded) return;
        if (sid) adoptServerId(sid);
        if (activeStreamCtrlRef.current === vaultCtrl) activeStreamCtrlRef.current = null;
        markTurnEnded(resolvedId || id);
        releaseSlotClaim(resolvedId, id);
        releaseLiveSteps([resolvedId, id]);
        // Turn done → conversation persisted; drop the optimistic flag.
        clearOptimisticConversation(resolvedId);
        // Text still being written when the stream ended is the answer.
        streamState = settleRound(streamState);
        const finalContent = answerBody(streamState);
        const finalSteps = streamState.steps;
        const finalStartedAt = streamState.startedAt;
        const finalEndedAt = liveTurnEndedAt(streamState.endedAt);
        const finalHarness = streamState.harness;
        /* The figures' offsets index the answer the server saved, which keeps
           narration this message dropped before a tool call. */
        const finalFigureSources = rebaseFigureSources(streamState.figureSources, streamState.answerText, finalContent, streamState.bodyTextMap);
        // Probe turns frequently persist nothing (no conversation
        // context, or no body text) — an absent id here is the expected
        // case, not an error.
        const finalAssistantMessageId = streamState.assistantMessageId;
        const finalIncompleteReason = streamState.incompleteReason;
        setTasks((prev) => prev.map((t) => {
          if (t.id !== id && t.id !== resolvedId) return t;
          // A first take still on screen as the turn ends folds away on the
          // finished message instead of vanishing with the live row (ENG-3554).
          const leavingTake = t.messages.find((m) => m.role === '_streaming')?.firstTake?.text || '';
          const msgs = markActivityDone(removeThinkingPlaceholder(stripStreaming(t.messages)));
          return finalContent || keepsTurnWithoutText(finalIncompleteReason, finalSteps)
            ? { ...t, status: 'idle', messages: [...msgs, {
                role: 'assistant',
                content: finalContent,
                // Client-only: lets its steps fold shut instead of vanishing
                // when the live turn is swapped for this message (ENG-3554).
                _justFinishedAt: Date.now(),
                ...(leavingTake ? { _leavingTake: leavingTake } : {}),
                steps: finalSteps,
                startedAt: finalStartedAt,
                endedAt: finalEndedAt,
                harness: finalHarness,
                ...(finalFigureSources ? { figureSources: finalFigureSources } : {}),
                ...(streamState.servedModels ? { servedModels: streamState.servedModels } : {}),
                ...(streamState.webSources ? { webSources: streamState.webSources } : {}),
                ...(streamState.stepSources ? { stepSources: streamState.stepSources } : {}),
                ...(finalAssistantMessageId ? { id: finalAssistantMessageId } : {}),
                ...(finalIncompleteReason ? { incompleteReason: finalIncompleteReason } : {}),
              }] }
            : { ...t, status: 'idle', messages: msgs };
        }));
        if (finalContent) {
          persistTurnState(resolvedId, finalAssistantMessageId, finalSteps, finalStartedAt);
          openStreamedForm(resolvedId, finalContent);
        }
        // A successful save changes the connectors list — refetch
        // so the Connect Apps and Data page reflects it immediately.
        fetchDatasources()
          .then((data) => setConnectors(Array.isArray(data?.connections) ? data.connections : []))
          .catch(() => {});
        reloadArtifactsAfterTurn();
        // This turn held the shared stream slot; drain anything queued
        // against any task while it ran (ENG-1378).
        drainNextQueuedMessage(resolvedId);
      },
      /*
       * No `cancelled` bail here, unlike the other three sites: this
       * transport's onError takes a message only, with no event/code to
       * inspect. A caller's abort never reaches it, because the transport drops
       * AbortError. Its own idle abort arrives as a stall message against a
       * current record, and is handled as an error that frees the slot and
       * drains.
       */
      onError(message) {
        streamFlush.flushPending();
        const superseded = !isCurrentStream(resolvedId || id, vaultCtrl);
        releaseStream(resolvedId || id, vaultCtrl);
        if (superseded) return;
        if (activeStreamCtrlRef.current === vaultCtrl) activeStreamCtrlRef.current = null;
        markTurnEnded(resolvedId || id);
        releaseSlotClaim(resolvedId, id);
        releaseLiveSteps([resolvedId, id]);
        // Only a completed response clears the form's spinner, so a failed
        // or stalled test would otherwise spin with no way to retry.
        const failedForm = getDataVaultForm(resolvedId || id);
        if (failedForm?._is_probing) {
          patchDataVaultForm(resolvedId || id, {
            form_id: failedForm.form_id,
            _is_probing: false,
            _is_success: false,
            status_text: null,
            form_error: message || tApp('tasks.formSubmitFailed'),
          });
        }
        setTasks((prev) => prev.map((t) => {
          if (t.id !== id && t.id !== resolvedId) return t;
          const msgs = markActivityDone(removeThinkingPlaceholder(stripStreaming(t.messages)));
          return { ...t, status: 'error', messages: [...msgs, {
            role: 'error',
            content: message || tApp('tasks.formSubmitFailed'),
          }] };
        }));
        drainNextQueuedMessage(resolvedId);
      },
    });
    activeStreamCtrlRef.current = vaultCtrl;
    // No setStreamPad: the probe does emit scratchpad events on this stream,
    // but this path never tracked the open pad, so Stop cannot cancel a probe
    // cell. It used to reach the shared ref and cancel someone else's instead.
    registerStream(resolvedId || id, vaultCtrl);
  };

  const setSetting = (key, value) => {
    setSettings((prev) => ({ ...prev, [key]: value }));
  };

  const handleCreateProject = async ({ name, _alreadyCreated, _inline, from }) => {
    // The new-project modal does the create + anton.md write +
    // file uploads in one atomic flow; when it calls back here it
    // sets `_alreadyCreated` so we skip the duplicate POST and just
    // refresh the projects list + pin the new one as selected.
    const project = _alreadyCreated
      ? { name }
      : await createProject(name);
    // A create the new-project dialog made was counted there, with its files.
    if (!_alreadyCreated) trackProjectCreated({ from: from || (_inline ? 'composer' : 'projects_page') });
    const latest = await fetchProjects();
    let selected = project;
    if (Array.isArray(latest)) {
      setProjects(latest);
      selected = latest.find((p) => p.name === project.name) || project;
      setSelectedProject(selected);
    }
    // `_inline` is set by the home composer's "+ New project" row —
    // the user is mid-task and shouldn't be teleported to the
    // projects grid just because they named a project for the
    // pending prompt. All other call sites (the modal, the projects
    // grid card) already live on or want to land on /projects.
    if (!_inline) setRoute('projects');
    return selected;
  };

  const handlePinTask = async (task) => {
    await pinTask(task);
    setTasks((prev) => prev.map((item) => item.id === task.id ? { ...item, pinned: true } : item));
    const data = await fetchPins();
    setPins(data.pins || []);
  };

  const handleUnpinTask = async (id) => {
    await unpinTask(id);
    setTasks((prev) => prev.map((item) => item.id === id ? { ...item, pinned: false } : item));
    const data = await fetchPins();
    setPins(data.pins || []);
  };

  const handleRenameTask = async (taskId, newTitle) => {
    if (!newTitle?.trim()) return;
    const next = newTitle.trim();
    // Optimistic update — flip back if the server rejects.
    setTasks((prev) => prev.map((t) => t.id === taskId ? { ...t, title: next } : t));
    try {
      await renameConversation(taskId, next);
    } catch {
      // Reload from server on failure to recover the canonical title.
      const fresh = await fetchSessions();
      // Merge, never replace: since ENG-2246 these rows carry `messages: []`,
      // so a wholesale replace blanks the open transcript (ChatView renders
      // currentTask, and nothing refetches on a `tasks` change), drops
      // `_streaming` placeholders, and wipes the client-only model pin.
      if (Array.isArray(fresh)) setTasks((prev) => mergeTasksFromServer(fresh, prev).filter((t) => !deletedTaskIdsRef.current.has(t.id)));
    }
  };

  /* The other tasks of the same delete. Their branches go too, so main
     doesn't count a commit only they hold as kept, in the prompt's check or
     in the removal's second check. */
  const alsoDeletingWith = (ids, taskId) => ids.filter((id) => id !== taskId);

  // Two-step delete: open the confirm modal, run the actual delete
  // when the user confirms. Replaces the native window.confirm so the
  // dialog matches the rest of the UX.
  // Takes one id or a list of them (a list's selection); either way the
  // person confirms once.
  const handleDeleteTask = async (taskIdOrIds) => {
    const ids = (Array.isArray(taskIdOrIds) ? taskIdOrIds : [taskIdOrIds]).filter((id) => id != null);
    if (!ids.length) return;
    diagnostic("renderer.cowork.App", "INFO", "handledeletetask_open_confirm_for", '[handleDeleteTask] open confirm for', ids.join(','));
    setPendingDeleteTaskIds(ids);
    setPendingDeleteWork(null);
    /* A saved Claude Code task may hold uncommitted changes or unmerged
       commits in its worktree, which removing the worktree and its branch
       would lose, so the prompt waits for main's check of each such task and
       names the work. */
    const codingTasks = ids
      .map((id) => tasks.find((t) => t.id === id))
      .filter((task) => task?.harness === 'claude-code' && task?.projectPath);
    if (!codingTasks.length) return;
    const key = ids.join('\n');
    setPendingDeleteWork({ key, checks: Object.fromEntries(codingTasks.map((task) => [task.id, null])) });
    await Promise.all(codingTasks.map(async (task) => {
      let check;
      try {
        check = await host.inspectCodingTask(task.id, task.projectPath, alsoDeletingWith(ids, task.id));
      } catch (e) {
        check = { ok: false, reason: e?.message || String(e) };
      }
      setPendingDeleteWork((prev) => (prev?.key === key ? { key, checks: { ...prev.checks, [task.id]: check } } : prev));
    }));
  };
  /* Removes a deleted Claude Code task's worktree and branch. It runs only
     after the conversation's delete succeeded, so a refused delete brings the
     task back with its work where it was, and its session keeps running. Main
     stops the session first and compares the worktree with the work the
     prompt named in `check`. When anything new appeared, main keeps the
     worktree and branch. Each step that stopped the removal gets its own
     warning, naming where the worktree and branch stay. */
  const removeCodingTaskFolder = async (taskId, projectPath, check, alsoDeleting) => {
    let result;
    try {
      result = await host.removeCodingTask(taskId, projectPath, confirmedTaskWork(check), alsoDeleting);
    } catch (e) {
      result = { ok: false, step: 'worktree', reason: e?.message || String(e) };
    }
    if (result?.ok !== false) return;
    // The name main's taskBranchName gives the branch, for a warning nothing else names it in.
    toastManager.add({ type: 'warning', timeout: 0, ...removalWarning(tApp, result, check, `claude/${taskId}`) });
  };
  /* `confirmedCheck` is the check the delete prompt showed for this task,
     undefined for a task that isn't a saved Claude Code task, and
     `alsoDeleting` the other tasks of the same delete, as its check had them. */
  const performDeleteTask = async (taskId, confirmedCheck, alsoDeleting = []) => {
    if (!taskId) return;
    diagnostic("renderer.cowork.App", "INFO", "performdeletetask_confirmed", '[performDeleteTask] confirmed', taskId);
    const task = tasks.find((t) => t.id === taskId);
    const codingProjectPath = task?.harness === 'claude-code' && task?.projectPath ? task.projectPath : null;
    deletedTaskIdsRef.current.add(taskId);
    setTasks((prev) => prev.filter((t) => t.id !== taskId));
    // Its unsent reply draft has nowhere to go back to.
    clearDraft(taskId);
    clearDraftAttachments(taskId);
    // Optimistically remove from pins so the sidebar clears immediately.
    setPins((prev) => prev.filter((p) => p.item_id !== taskId));
    if (activeTaskId === taskId) {
      setActiveTaskId(null);
      // Only fall back to home when we're *viewing* the task that
      // just got deleted — leaving the chat view on a phantom id
      // would be incoherent. From any other surface (project view,
      // scheduled, settings, etc.) the user expects to stay where
      // they were and just see the row disappear from the list.
      if (route === 'task') setRoute('home');
      if (factoryConnectChatRef.current?.taskId === taskId) showFactoryConnectors();
    }
    // Skip the server call for tasks that never got persisted (still
    // wearing a tmp- id from before the first stream chunk arrived).
    if (typeof taskId === 'string' && taskId.startsWith('tmp-')) {
      diagnostic("renderer.cowork.App", "INFO", "performdeletetask_tempid_local_only_delete", '[performDeleteTask] tempId — local-only delete');
      addons.forgetConversation(taskId);
      dropQueueOf(taskId);
      if (codingProjectPath) await removeCodingTaskFolder(taskId, codingProjectPath, confirmedCheck, alsoDeleting);
      return;
    }
    let deleted = false;
    try {
      await deleteConversation(taskId);
      deleted = true;
      diagnostic("renderer.cowork.App", "INFO", "performdeletetask_server_delete_ok", '[performDeleteTask] server delete ok');
      // No message it was sent mid-task can come back now (ENG-4208). Only once
      // the delete has happened: a refused one puts the chat back as it was.
      addons.forgetConversation(taskId);
      dropQueueOf(taskId);
      // Unpin only once the delete has really happened. Run in parallel, a
      // refused delete still committed the unpin server-side, and the
      // restored row came back silently unpinned across reloads.
      await unpinTask(taskId).catch(() => {}); // unpin is a no-op if not pinned
    } catch (e) {
      diagnostic("renderer.cowork.App", "ERROR", "performdeletetask_server_delete_failed", '[performDeleteTask] server delete failed', e);
      /*
        The chat is still on the server, so put the row back rather than leave
        the sidebar claiming it is gone. Console-only used to mean the user saw
        a successful delete, deleted it again on the next visit, and only found
        out on a reload. The access log carried the same ids two and three
        times over.

        Dropping the tombstone first is what makes the refetch work at all:
        every consumer of fetchSessions filters through deletedTaskIdsRef, and
        nothing else ever clears it, so the row would stay hidden for the life
        of the mount. Same recovery as handleRenameTask above.

        The route is deliberately not restored. The user asked to leave this
        chat, and yanking them back into it is a bigger surprise than the row
        reappearing in the list where the toast says to look.
      */
      deletedTaskIdsRef.current.delete(taskId);
      const fresh = await fetchSessions().catch(() => null);
      setTasks((prev) => {
        /*
          fetchSessions resolves `{ error: true }` on a failed list and `[]`
          for an empty account — treat either as no answer, because
          replacing the list with one would blank every chat in the
          sidebar. mergeTasksFromServer, same as
          every other consumer, keeps streaming messages, model pins and
          tmp- rows that a wholesale replace would clobber. prev already
          lost this row to the optimistic filter above, so when the refetch
          brought nothing back, re-seat the captured task — the toast says
          the chat is back in the list, and it has to be true.
        */
        // Shape-checked rather than truthiness-checked, to say what is meant:
        // fetchSessions can resolve a non-array error object, and this line
        // previously excluded it only because `{ error: true }?.length` is
        // undefined. mergeTasksFromServer shape-guards too (`if
        // (!Array.isArray(serverTasks)) return local`), so neither form can
        // blank the sidebar — verified by mutation. This is about intent, not
        // a latent bug.
        const merged = mergeTasksFromServer(Array.isArray(fresh) && fresh.length ? fresh : null, prev);
        if (task && !merged.some((t) => t.id === taskId)) merged.unshift(task);
        return merged.filter((t) => !deletedTaskIdsRef.current.has(t.id));
      });
      toastManager.add({
        type: 'danger',
        // Needs action before it makes sense to move on, so it persists
        // until dismissed, like the OAuth refresh-failure toast.
        timeout: 0,
        title: tApp('deleteTask.failed'),
        description: e?.message,
      });
    }
    if (deleted && codingProjectPath) await removeCodingTaskFolder(taskId, codingProjectPath, confirmedCheck, alsoDeleting);
    fetchPins().then((data) => setPins(data.pins || [])).catch(() => {});
  };
  /* The delete prompt's note for each saved Claude Code task in the pending
     delete that has something to show. Empty while the checks belong to an
     earlier pending delete, so the prompt passes no note at all. */
  const pendingDeleteNotes = pendingDeleteWork?.key === pendingDeleteTaskIds.join('\n')
    ? Object.entries(pendingDeleteWork.checks).filter(([, check]) => hasTaskWorkNote(check))
    : [];

  // Pending delete-turn confirm payload — null when no modal is open.
  // The user clicked the trash on the turn's anchor row (the assistant
  // reply, or the user message itself for an orphan turn) — see
  // ChatView's onDelete wiring; we open ConfirmModal, then on confirm hit
  // the API and truncate the chat locally (see truncateTaskAt).
  const [pendingDeleteTurn, setPendingDeleteTurn] = useState(null);

  // Message id currently being deleted, per conversation id. Keyed rather than
  // a single slot because a delete may be in flight in more than one
  // conversation at once, and each has to clear only its own.
  const [deletingTurns, setDeletingTurns] = useState({});

  // Conversations holding a list the server has not vouched for since the last
  // delete. Nothing the client does can bound when a delete it gave up on
  // commits, so the guarantee is narrower than it looks: the next delete only
  // goes out against a list fetched after the user was told about this one.
  // Per conversation, the unconfirmed delete's cut (see turnCut), so whichever
  // later refresh first shows it gone can clean up after it.
  const [unconfirmedDeletes, setUnconfirmedDeletes] = useState({});
  const unconfirmedDeletesRef = useRef(unconfirmedDeletes);
  useEffect(() => { unconfirmedDeletesRef.current = unconfirmedDeletes; }, [unconfirmedDeletes]);
  const refreshingAfterDeleteRef = useRef(new Set());

  /**
   * Re-reads the conversation from the server after a delete, so the list on
   * screen is one the server has vouched for. Returns null when the server
   * could not be asked; the list then stays unvouched for. Otherwise returns
   * `{ committed, pageIds }`: committed when the page shows `cut` gone
   * (cutConfirmedGone), in which case its notices and sidecar entries are
   * dropped in the same update; pageIds are the ids the page holds.
   */
  const resyncConversationAfterDelete = async (taskId, cut = null) => {
    try {
      // fetchSessionResult, not fetchSession: that one turns a failed `/items`
      // into `messages: []`, blanking the transcript and reading as a re-sync.
      const res = await fetchSessionResult(taskId);
      if (res?.status !== 'ok' || !Array.isArray(res.task?.messages)) {
        diagnostic("renderer.cowork.App", "ERROR", "resyncconversationafterdelete_no_transcript_returned", '[resyncConversationAfterDelete] no transcript returned', res?.status);
        return null;
      }
      const fresh = res.task;
      // Replaced, not merged. After a delete the server's list is the whole
      // truth about this conversation, and a merge cannot express it: an empty
      // page (every turn deleted) is indistinguishable from "nothing to merge",
      // so the removed rows would stay on screen. Pagination is re-anchored on
      // what came back, which means an older prefix pulled in through "load
      // earlier" has to be loaded again — the honest cost of trusting the
      // server here.
      const committed = cutConfirmedGone(cut, fresh.messages, fresh.hasMoreMessages);
      setTasks((prev) => prev.map((t) => {
        if (t.id !== taskId) return t;
        const next = {
          ...t,
          messages: applySessionMessages(taskId, fresh.messages),
          hasMoreMessages: fresh.hasMoreMessages ?? false,
          messagesCursor: fresh.messagesCursor ?? null,
        };
        return committed ? forgetTurnIds(next, cut.ids) : next;
      }));
      return { committed, pageIds: fresh.messages.map((m) => m?.id).filter(Boolean) };
    } catch (e) {
      diagnostic("renderer.cowork.App", "ERROR", "resyncconversationafterdelete_refetch_failed", '[resyncConversationAfterDelete] refetch failed', e);
      return null;
    }
  };

  const handleDeleteTurnRequest = async (taskId, messageId) => {
    if (!taskId || !messageId) return;
    // One delete at a time per conversation: a second would race the first's
    // resync, and the list it was clicked against is the one being replaced.
    // Another conversation is unaffected and stays deletable.
    if (deletingTurns[taskId] != null) return;
    // A row the server never saw (see ChatView) has nothing there to refresh.
    if (messageId.localRow) {
      setPendingDeleteTurn({ taskId, localRow: messageId.localRow });
      return;
    }
    if (unconfirmedDeletes[taskId]) {
      if (refreshingAfterDeleteRef.current.has(taskId)) return;
      refreshingAfterDeleteRef.current.add(taskId);
      // Said before the fetch, not after it: the click has to register at once,
      // and this spends it on a refresh rather than on the delete.
      alert(tApp('deleteTurn.unconfirmedRefresh'));
      try {
        if (await resyncConversationAfterDelete(taskId, unconfirmedDeletes[taskId])) {
          setUnconfirmedDeletes((prev) => {
            if (!prev[taskId]) return prev;
            const next = { ...prev };
            delete next[taskId];
            return next;
          });
        } else {
          alert(tApp('deleteTurn.refreshFailed'));
        }
      } finally {
        refreshingAfterDeleteRef.current.delete(taskId);
      }
      return;
    }
    setPendingDeleteTurn({ taskId, messageId });
  };

  // "Load earlier messages": tracks which tasks currently have a
  // page fetch in flight, so ChatView can disable/relabel the affordance
  // per task rather than globally.
  const [loadingOlderMessagesFor, setLoadingOlderMessagesFor] = useState(() => new Set());
  // Guards the actual dispatch synchronously — the state Set above only
  // drives the button's disabled/label UI and can't stop a second click
  // dispatched before React re-renders from also passing the guard and
  // prepending the same page twice.
  const loadingOlderMessagesForRef = useRef(new Set());
  // Cursor whose fetch just failed, per task. The scroll trigger will not
  // retry it: nothing scrolled, so the sentinel is still on screen and the
  // observer re-fires the moment the in-flight flag clears, which is a tight
  // request loop against a server that is already failing. The button stays
  // as the manual retry and clears this.
  const failedOlderCursorRef = useRef(new Map());

  const handleLoadEarlierMessages = async (taskId, { auto = false } = {}) => {
    const current = tasksRef.current.find((t) => t.id === taskId);
    if (!current?.hasMoreMessages || !current?.messagesCursor) return;
    if (loadingOlderMessagesForRef.current.has(taskId)) return;
    if (auto && failedOlderCursorRef.current.get(taskId) === current.messagesCursor) return;
    const requestedCursor = current.messagesCursor;
    const requestedOldestId = (current.messages || []).find((m) => m?.id != null)?.id ?? null;
    loadingOlderMessagesForRef.current.add(taskId);
    setLoadingOlderMessagesFor((prev) => new Set(prev).add(taskId));
    try {
      const page = await fetchOlderMessages(taskId, current.messagesCursor);
      if (!page) {
        failedOlderCursorRef.current.set(taskId, current.messagesCursor);
        toastManager.add({
          type: 'danger',
          title: tApp('tasks.loadEarlierFailed'),
        });
        return;
      }
      failedOlderCursorRef.current.delete(taskId);
      // Hydrate exactly like the first page does (fetchSession ->
      // _conversationToTask -> _hydrateAssistantEvents): a raw item dict's
      // `events` needs replaying into `steps`/`startedAt` for its Thinking
      // block/scratchpad tabs to render, and a failed turn needs its
      // synthetic error/provider_required row appended — skipped here
      // before, so a turn loaded via "load earlier" rendered with no
      // Thinking block and no error card even though the same turn would
      // render correctly on the first page.
      const hydrated = applySessionMessages(taskId, page.messages, {
        isLive: false, isServerInFlight: false,
      });
      // Older page: prepend directly, no id-based merge needed — the
      // cursor guarantees no overlap with what's already loaded, unlike
      // mergeMessagePage's job of reconciling a re-fetched TAIL.
      // Only for the history it was requested against: a delete resync that
      // replaced it meanwhile would get duplicated rows and a rewound cursor.
      setTasks((prev) => prev.map((t) => {
        if (t.id !== taskId) return t;
        const oldestId = (t.messages || []).find((m) => m?.id != null)?.id ?? null;
        if (t.messagesCursor !== requestedCursor || oldestId !== requestedOldestId) return t;
        return {
          ...t,
          messages: [...hydrated, ...t.messages],
          hasMoreMessages: page.hasMoreMessages,
          messagesCursor: page.messagesCursor,
        };
      }));
    } finally {
      loadingOlderMessagesForRef.current.delete(taskId);
      setLoadingOlderMessagesFor((prev) => {
        if (!prev.has(taskId)) return prev;
        const next = new Set(prev);
        next.delete(taskId);
        return next;
      });
    }
  };

  // Stable identity on purpose: ChatView rebuilds its scroll observer
  // whenever this prop changes, and an inline arrow changes on every
  // render — which for a streaming task is every SSE delta.
  const currentTaskId = currentTask?.id;
  const handleLoadEarlierMessagesForCurrent = useCallback(
    (opts) => handleLoadEarlierMessages(currentTaskId, opts),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [currentTaskId],
  );

  // `messageId` anchors the turn being deleted: the assistant
  // reply, or (an orphan turn with no reply yet) the user message that
  // opened it — see ChatView's onDelete wiring. Both the local (`tmp-`)
  // and server-backed paths now truncate `t.messages` locally at that
  // id's own position instead of refetching: delete_turn always removes
  // "this turn and everything after", the client already knows exactly
  // which local rows that covers, and a page-merge refetch could
  // resurrect rows the server actually deleted (or fail to remove ghosted
  // ones) if the server's real cut point ever differs from what the
  // client assumed — e.g. an error row widening the cut server-side.
  const turnCutFrom = (msgs, messageId) => {
    const anchorIdx = msgs.findIndex((m) => m.id === messageId);
    if (anchorIdx === -1) return -1;
    // delete_turn's server-side rule is to step back over hidden tool rows and
    // take the user message only when it is the row immediately before the
    // anchor, cutting at the anchor itself otherwise
    // (services/conversations.py). Tool rows never reach the client, so the
    // same rule here is a single step back. It must NOT scan further for a
    // user row: two visible assistant rows can sit next to each other (the
    // probe persists an assistant turn with no user message of its own), and
    // scanning past one would drop rows the server kept, which then reappear
    // on the next refetch.
    return (msgs[anchorIdx].role === 'assistant' && msgs[anchorIdx - 1]?.role === 'user')
      ? anchorIdx - 1
      : anchorIdx;
  };

  // A cut at `messageId`: the ids it removes and the nearest id-bearing row
  // before it. Kept apart from the rows: the server-backed path leaves the list
  // to the resync, which replaces it and cannot tell which ids went.
  const turnCut = (msgs, messageId) => {
    const cutFrom = turnCutFrom(msgs, messageId);
    if (cutFrom === -1) return { ids: [], beforeId: null };
    const before = msgs.slice(0, cutFrom).findLast((m) => m?.id != null);
    return { ids: msgs.slice(cutFrom).map((m) => m.id).filter(Boolean), beforeId: before?.id ?? null };
  };
  const forgetTurnIds = (t, removedIds) => {
    removeConvTurnsFor(t.id, removedIds);
    return { ...t, usageNotices: dropNoticesFromTurn(t.usageNotices, removedIds) };
  };
  const forgetTurnArtifacts = (t, messageId) => {
    const removedIds = turnCut(t.messages || [], messageId).ids;
    return removedIds.length ? forgetTurnIds(t, removedIds) : t;
  };
  // A fetched page is the newest contiguous run of rows. Only a page reaching
  // back to the row before the cut can show the cut is gone; turns sent since
  // can push an uncommitted cut off a page that stops short of it.
  const cutConfirmedGone = (cut, freshMessages, freshHasMore) => {
    if (!cut?.ids?.length || freshMessages.some((m) => cut.ids.includes(m?.id))) return false;
    return cut.beforeId != null ? freshMessages.some((m) => m?.id === cut.beforeId) : !freshHasMore;
  };

  // Full local cut, for a conversation the server has never seen: there is no
  // resync to follow it, so this is the only thing that removes the rows.
  const truncateTaskAt = (t, messageId) => {
    const msgs = t.messages || [];
    const cutFrom = turnCutFrom(msgs, messageId);
    if (cutFrom === -1) return t;
    return { ...forgetTurnArtifacts(t, messageId), messages: msgs.slice(0, cutFrom) };
  };

  /**
   * Removes a question the server never saw, found by the row object itself,
   * with the rows after it up to the next question (its own card) and no
   * further: later turns may be persisted. Never calls the server. Alerts
   * instead of doing nothing when the row has changed since it was clicked.
   */
  const deleteLocalRow = async (taskId, row) => {
    const removed = await new Promise((resolve) => {
      setTasks((prev) => {
        const t = prev.find((x) => x.id === taskId);
        const msgs = t?.messages || [];
        const from = msgs.indexOf(row);
        resolve(from !== -1);
        if (from === -1) return prev;
        let to = from + 1;
        while (to < msgs.length && msgs[to]?.role !== 'user') to += 1;
        const next = { ...t, messages: [...msgs.slice(0, from), ...msgs.slice(to)] };
        return prev.map((x) => (x === t ? next : x));
      });
    });
    if (!removed) alert(tApp('deleteTurn.messageChanged'));
  };

  // A task as of every update queued so far: an updater runs after them all,
  // which tasksRef, synced only after a commit, cannot promise.
  const latestTask = (taskId) => new Promise((resolve) => {
    setTasks((prev) => {
      resolve(prev.find((t) => t.id === taskId));
      return prev;
    });
  });

  // The turn a user-row anchor names, once that turn may have been answered:
  // the server refuses an answered user message as an anchor, so its first
  // reply's id is sent instead. A reply with no id was never persisted, so the
  // user row stays. ChatView's turnAnchorIdAt and the server's delete_turn
  // apply the same first-reply rule; the three must agree or the turn either
  // does not dim or is cut in the wrong place.
  const resolveTurnAnchor = (msgs, messageId) => {
    const idx = msgs.findIndex((m) => m.id === messageId);
    if (idx === -1 || msgs[idx].role !== 'user' || isOrphanUser(msgs, idx)) return messageId;
    for (let k = idx + 1; k < msgs.length && msgs[k]?.role !== 'user'; k++) {
      if (msgs[k]?.role === 'assistant') return msgs[k].id ?? messageId;
    }
    return messageId;
  };

  const performDeleteTurn = async (taskId, clickedId) => {
    if (!taskId || !clickedId) return;
    const isLocalOnly = typeof taskId === 'string' && taskId.startsWith('tmp-');
    // Raised before anything this awaits (a pending recovery, a cancel), so
    // the turn reads as in flight and no second delete starts meanwhile.
    // The local-only path never sets it.
    if (!isLocalOnly) {
      setDeletingTurns((prev) => ({ ...prev, [taskId]: clickedId }));
    }
    deletingRef.current.add(taskId);
    try {
      // A failed turn being recovered here would land its reloaded page on top
      // of this delete, so wait for it and read the rows it left.
      const recovered = await waitForRecoveries(taskId);
      const snapshot = recovered ? await latestTask(taskId) : tasksRef.current.find((t) => t.id === taskId);
      // The clicked user row may have been answered while the dialog was open.
      // `messageId` is the turn as this client shows it: dimming and cleanup use it.
      const localMessages = snapshot?.messages || [];
      const messageId = resolveTurnAnchor(localMessages, clickedId);
      if (!isLocalOnly && messageId !== clickedId) {
        setDeletingTurns((prev) => ({ ...prev, [taskId]: messageId }));
      }
      // Taken now: during the DELETE (up to its timeout) a reopen can replace the
      // list, and after that nothing can work out which ids this cut covers.
      const cut = turnCut(localMessages, messageId);
      /*
       * If this conversation's turn is still running, stop it first so the
       * SSE connection doesn't keep producing events for a turn that no
       * longer exists, and so a turn running on the server ends with it. That
       * holds for deleting any exchange, not only the running one: the server
       * deletes the chosen turn and every turn after it. The silent flag skips
       * the post-cancel session refetch, waits out a Stop already in progress,
       * and tears down even when the cancel fails. Running means any of: a
       * live stream here (the registry, since another conversation may hold
       * the shared slot); this conversation holding the slot with no stream
       * registered yet, which Stop frees; a turn the server lists as running
       * with no stream here, such as a scheduled run (the in-flight set); or a
       * live row on screen, the same signal that shows Stop.
       */
      const deletingTask = snapshot;
      const running = liveStreamsRef.current.has(taskId)
        || settingUpHere(taskId)
        || inFlightSetRef.current.has(taskId)
        || (deletingTask?.messages || []).some((m) => m.role === '_streaming');
      let stoppedStream = false;
      if (running) {
        try { await handleStopStream({ taskId, silent: true }); } catch {}
        stoppedStream = true;
      }
      if (isLocalOnly) {
        // No server-side history yet — drop the local pair only.
        setTasks((prev) => prev.map((t) => (t.id === taskId ? truncateTaskAt(t, messageId) : t)));
        return;
      }
      // Cancelling persists the partial reply under an id this client never
      // received, which makes the user row an answered one the server refuses.
      // Assumes the cancel has landed by now; true when one replica served both.
      let serverAnchorId = messageId;
      if (stoppedStream && messageId === clickedId) {
        try {
          const res = await fetchSessionResult(taskId);
          if (res?.status === 'ok' && Array.isArray(res.task?.messages)) {
            serverAnchorId = resolveTurnAnchor(res.task.messages, messageId);
          }
        } catch (e) {
          diagnostic("renderer.cowork.App", "ERROR", "performdeleteturn_anchor_re_read_failed", '[performDeleteTurn] anchor re-read failed', e);
        }
      }
      let failure = null;
      let result = null;
      try {
        result = await deleteConversationTurn(taskId, serverAnchorId);
      } catch (e) {
        diagnostic("renderer.cowork.App", "ERROR", "performdeleteturn_server_delete_failed", '[performDeleteTurn] server delete failed', e);
        failure = e;
      }
      // A 404 arrives as {status:'gone'} rather than throwing, and means the
      // server did not cut here: it either never had this id or rejected it as
      // an anchor. That is a refusal, not a failure to reach the server, so
      // the resync below is what puts the list right.
      const gone = result?.status === 'gone';
      // The list itself is left to the resync below, so the turn never
      // un-dims into one the server has not vouched for. Only the by-id
      // cleanup happens here.
      if (!failure && !gone) {
        setTasks((prev) => prev.map((t) => (t.id === taskId ? forgetTurnIds(t, cut.ids) : t)));
      }
      // Only a 4xx is the server saying it did not do this. Our own timeout, a
      // gateway 5xx and no response at all all leave a delete that may still
      // commit, which a re-sync read before it does cannot show.
      const refused = gone || (failure?.status >= 400 && failure.status < 500);
      // A cut of the oldest loaded turn has no row before it on screen; the
      // newest row of the older page is that row. If a page boundary split the
      // turn, that row is its question, which the cut also takes: stays unconfirmed.
      let checkedCut = cut;
      if (failure && !refused && cut.beforeId == null && snapshot?.hasMoreMessages && snapshot.messagesCursor) {
        const older = await fetchOlderMessages(taskId, snapshot.messagesCursor, { timeoutMs: SHORT_REQUEST_TIMEOUT_MS });
        const newestOlder = older?.messages?.findLast((m) => m?.id != null);
        if (newestOlder) checkedCut = { ...cut, beforeId: newestOlder.id };
      }
      // Re-fetch whatever happened above, not just on success: a delete we did
      // not see confirmed may still have landed, so the list on screen is not
      // one the server has vouched for until this returns.
      const resync = await resyncConversationAfterDelete(taskId, checkedCut);
      const resynced = resync != null;
      // An unanswered delete the resync already shows done needs no follow-up.
      const unconfirmed = failure && !refused && !resync?.committed;
      if (!resynced || unconfirmed) {
        // With nothing before it, the cut covers every row the server still
        // holds, including ones that had no id when the cut was taken.
        const pendingCut = checkedCut.beforeId == null && resync?.pageIds
          ? { ...checkedCut, ids: [...new Set([...checkedCut.ids, ...resync.pageIds])] }
          : checkedCut;
        setUnconfirmedDeletes((prev) => (prev[taskId] ? prev : { ...prev, [taskId]: pendingCut }));
      }
      if (!resynced) {
        // The quiet version of this is the one that loses data: the exchange
        // may be gone on the server while the list still shows it.
        alert(failure
          ? tApp('deleteTurn.unconfirmedNoRefresh')
          : tApp('deleteTurn.deletedNoRefresh'));
      } else if (unconfirmed) {
        alert(tApp('deleteTurn.unconfirmed'));
      } else if (failure && refused) {
        alert(tApp('deleteTurn.failedWithReason', { reason: failure?.message || failure }));
      } else if (gone) {
        alert(tApp('deleteTurn.notDeletedAsShown'));
      }
    } finally {
      // Cleared in the same continuation that truncates the list, so the turn
      // never un-dims back into a list that still shows it.
      if (!isLocalOnly) {
        setDeletingTurns((prev) => {
          if (prev[taskId] == null) return prev;
          const next = { ...prev };
          delete next[taskId];
          return next;
        });
      }
      // A message sent during the delete waited for it; send it now.
      deletingRef.current.delete(taskId);
      drainNextQueuedMessageRef.current?.(taskId);
    }
  };

  // "Use as default for new tasks" (ENG-5823): the server swaps the default
  // and answers the project; the list refetches so every surface (the
  // Default tag, voice, Home) reads the new one. A refusal says the server's
  // reason.
  const handleMakeDefaultProject = async (project) => {
    if (!project?.id) return;
    try {
      await setDefaultProject(project.id);
      toastManager.add({ type: 'success', title: tApp('projects.defaultSet', { name: projectLabel(project) }) });
      window.dispatchEvent(new CustomEvent('anton:projects-changed'));
    } catch (err) {
      toastManager.add({ type: 'danger', title: tApp('projects.defaultFailed'), description: err?.message || undefined });
    }
  };

  const handleDeleteProject = (project) => {
    if (!project?.name) return;
    if (!canUseSharedResource(project, 'canDelete')) return;
    // Re-confirming a delete that is already on the wire would fire a duplicate
    // DELETE; the project shows its waiting state until the server answers.
    if (deletingProjectKeys.includes(project.id || project.name)) return;
    setDeleteOthersWork(OTHERS_WORK.RETURN);
    setPendingDeleteProject(project);
  };
  const performDeleteProject = async (project, options = {}) => {
    if (!project?.name) return;
    const deletingKey = project.id || project.name;
    setDeletingProjectKeys((prev) => (
      prev.includes(deletingKey) ? prev : [...prev, deletingKey]
    ));
    try {
      await runDeleteProject(project, options);
    } finally {
      setDeletingProjectKeys((prev) => prev.filter((key) => key !== deletingKey));
    }
  };
  const runDeleteProject = async (project, options = {}) => {
    // Authorization is server-owned. Do not remove the project, its tasks, or
    // their drafts until DELETE succeeds: a member's 403 must leave the UI in
    // the exact pre-confirmation state instead of briefly looking successful.
    try {
      await deleteProject(project, options);
    } catch (e) {
      diagnostic("renderer.cowork.App", "ERROR", "performdeleteproject_failed", '[performDeleteProject] failed', e);
      toastManager.add({
        type: 'danger',
        timeout: 0,
        title: tApp('deleteProject.failed'),
        description: e?.message || String(e),
      });
      return;
    }
    // The server cascades a project delete to its conversations (ENG-701),
    // so tombstone their ids the same way performDeleteTask does for a single
    // delete. Without this, an in-flight fetchSessions that started before the
    // delete resolves with stale data, and mergeTasksFromServer's carry-over
    // re-adds the (now server-deleted) conversations — leaving a "ghost" that
    // opens but errors on send, until an app restart (ENG-666). Match by name
    // OR path: the server stamps conv.project = project.name (and project_path
    // = project.path), so this catches every conversation in the project.
    const doomedTaskIds = tasksRef.current
      .filter((t) => t.projectName === project.name || t.projectPath === project.path)
      .map((t) => t.id);
    doomedTaskIds.forEach((id) => deletedTaskIdsRef.current.add(id));
    // The project's own composer draft, plus every draft belonging to a
    // conversation the server is about to cascade-delete.
    clearDraft(`project:${project.id || project.name}`);
    clearDraftAttachments(`project:${project.id || project.name}`);
    doomedTaskIds.forEach((id) => { clearDraft(id); clearDraftAttachments(id); });
    doomedTaskIds.forEach((id) => addons.forgetConversation(id));
    // The server confirmed deletion, so it is now safe to update local state.
    if (project.id) setDeletedProjectIds((prev) => new Set(prev).add(project.id));
    setProjects((prev) => prev.filter((p) => p.name !== project.name));
    setTasks((prev) => prev.filter((t) =>
      t.projectName !== project.name && t.projectPath !== project.path
    ));
    setSelectedProject((current) => {
      const isDeletedProject = current && (
        (project.id && current.id && current.id === project.id)
        || current.name === project.name
      );
      return isDeletedProject ? null : current;
    });
    // If the conversation currently open belonged to this project, clear it —
    // otherwise currentTask silently falls back to tasks[0] (an unrelated
    // conversation from another project). Only leave the chat view when we're
    // actually on it; from the projects view (where deletes usually happen)
    // the user should stay put — same policy as performDeleteTask.
    const liveActiveTaskId = activeTaskIdRef.current;
    if (liveActiveTaskId && doomedTaskIds.includes(liveActiveTaskId)) {
      activeTaskIdRef.current = null;
      setActiveTaskId(null);
      if (coworkRouteRef.current === 'task') setRoute('home');
    }
    // The project's artifacts went with its directory.
    setArtifacts((prev) => withoutProjectArtifacts(prev, project));
    // Refresh from server to recover the canonical state.
    void reloadProjects();
    reloadArtifacts();
    fetchSessions().then((data) => {
      if (Array.isArray(data)) setTasks((prev) => mergeTasksFromServer(data, prev).filter((t) => !deletedTaskIdsRef.current.has(t.id)));
    }).catch(() => {});
  };

  // Opening the picker just stashes the task; the modal collects the
  // destination + "move everything" choice and calls handleConfirmMove.
  // Takes one task or a list of them (a list's selection).
  const handleOpenMoveModal = (taskOrTasks) => {
    const list = (Array.isArray(taskOrTasks) ? taskOrTasks : [taskOrTasks]).filter((task) => task?.id);
    if (list.length) setMoveModalTasks(list);
  };

  const handleConfirmMove = async (destName, options = {}) => {
    try {
      await moveTasks(moveModalTasks, destName, options);
    } finally {
      setMoveModalTasks([]);
    }
    await refreshAfterMove();
  };

  // A new project is created once, by the first move; the rest move into it.
  // One task failing doesn't stop the others.
  const moveTasks = async (list, destName, { isNew = false, moveEverything = true } = {}) => {
    let target = destName;
    let create = isNew;
    for (const task of list) {
      try {
        target = (await moveTask(task, target, { isNew: create, moveEverything })) || target;
        create = false;
      } catch (e) {
        diagnostic("renderer.cowork.App", "ERROR", "move_task_failed", '[move task] failed', e);
      }
    }
  };

  // Throws when the move fails; the caller refreshes either way. Resolves the
  // project it moved into, which a new project may have renamed.
  const moveTask = async (task, destName, { isNew = false, moveEverything = true } = {}) => {
    if (!task || !destName) return null;
    let targetName = destName;
    let targetPath = task.projectPath;
    if (isNew) {
      const created = await createProject(destName);
      trackProjectCreated({ from: 'move' });
      targetName = created?.name || destName;
      targetPath = created?.path || targetPath;
      const freshProjects = await fetchProjects();
      if (Array.isArray(freshProjects)) setProjects(freshProjects);
    } else {
      targetPath = projects.find((p) => p.name === targetName)?.path || targetPath;
    }
    // Optimistic: show the task under the new project immediately.
    setTasks((prev) => prev.map((t) =>
      t.id === task.id
        ? { ...t, projectName: targetName, projectPath: targetPath }
        : t
    ));
    await moveTaskToProject(task.id, targetName, moveEverything);
    return targetName;
  };

  // Server is canonical — refresh tasks + projects after a move.
  const refreshAfterMove = async () => {
    const fresh = await fetchSessions();
    // Merge, never replace — same reason as handleRenameTask above. Repro for
    // the replace: open chat A, then Move to project on any task; the open
    // transcript went blank with nothing to bring it back.
    if (Array.isArray(fresh)) setTasks((prev) => mergeTasksFromServer(fresh, prev).filter((t) => !deletedTaskIdsRef.current.has(t.id)));
    const freshProjects = await fetchProjects();
    if (Array.isArray(freshProjects)) setProjects(freshProjects);
  };

  // Diffs the full conversation list against known tasks and adds any
  // unseen ones — catches every new conversation since the last check,
  // not just the most recent one.
  const syncNewConversations = useCallback(async () => {
    const conversations = await fetchConversationList();
    const known = new Set(tasksRef.current.map((t) => t.id));
    const unseenIds = conversations.map((c) => c.id).filter((id) => id && !known.has(id));
    if (unseenIds.length === 0) return;
    const SYNC_CAP = 50;
    const toFetch = unseenIds.slice(0, SYNC_CAP);
    const freshTasks = await Promise.all(toFetch.map((id) => fetchSession(id)));
    setTasks((prev) => {
      let next = prev;
      for (const task of freshTasks) {
        if (!task || deletedTaskIdsRef.current.has(task.id)) continue;
        if (next.some((t) => t.id === task.id)) continue;
        next = [task, ...next];
      }
      return next;
    });
  }, []);

  // Recomputed whenever an enabled schedule's due time or running state
  // changes — used as the poll effect's dependency below instead of
  // `scheduled.length`, which stays the same across an edit/pause/resume.
  // The running flag matters: when "Run now" flips it on, the pending long
  // timer must be replaced with the tight in-flight cadence.
  const scheduleKey = scheduled
    .filter((s) => s.enabled || s.running)
    .map((s) => `${s.nextRunAt}:${s.running ? 1 : 0}`)
    .join(',');

  // Self-adjusting poll (not a fixed interval): reschedules itself after
  // every tick based on the freshest `nextRunAt`, so an idle app with
  // schedules due far in the future stays quiet, while one with something
  // due soon checks close to that moment. Skipped entirely when there are
  // no schedules at all — nothing to poll for.
  useEffect(() => {
    let cancelled = false;
    let timer = setTimeout(tick, nextPollDelay(scheduled));
    async function tick() {
      // A failed fetch retries at the floor; letting it throw would end the
      // poll for good, since only a later tick schedules the next one.
      let list = null;
      try {
        list = await refreshSchedules();
        const known = new Set(tasksRef.current.map((t) => t.id));
        const hasNewRun = list?.some((s) => s.lastResultConversationId && !known.has(s.lastResultConversationId));
        if (hasNewRun) await syncNewConversations();
      } catch { /* retried below */ }
      if (cancelled) return;
      timer = setTimeout(tick, list ? nextPollDelay(list) : SCHEDULE_POLL_MIN_DELAY_MS);
    }
    return () => { cancelled = true; clearTimeout(timer); };
  }, [scheduleKey, refreshSchedules, syncNewConversations]);

  // A desktop notification when the server pauses a schedule after repeated
  // failures, where the OS allows one; clicking it opens that schedule. Until
  // the user opens it, the Scheduled Tasks page also says so.
  const { markReviewed: markAutoPauseReviewed } = useAutoPauseNotifications(
    scheduled,
    (id) => {
      setWorkspaceMode('cowork');
      setSelectedScheduleId(id);
      setRoute('schedule-detail');
    },
  );

  const openScheduleRun = (sessionId, from = 'schedule_run') => {
    if (!sessionId) return;
    if (!(route === 'task' && activeTaskId === sessionId)) trackTaskOpened(from);
    // Scheduled runs create real conversations on the
    // server, but they may not be in our local recents list
    // yet (e.g. the run fired while we were on another
    // device or before this session's last fetch). Refresh
    // tasks in parallel so currentTask resolves once the
    // server response lands, and route immediately so the
    // user sees the navigation happen.
    fetchSessions().then((data) => {
      if (Array.isArray(data)) {
        setTasks((prev) =>
          mergeTasksFromServer(data, prev)
            .filter((t) => !deletedTaskIdsRef.current.has(t.id))
        );
      }
    }).catch(() => {});
    setActiveTaskId(sessionId);
    setRoute('task');
  };

  // Which run endings post a notice: account settings, edited from the
  // Scheduled Tasks page.
  const {
    prefs: scheduleNotifyPrefs,
    setPrefs: setScheduleNotifyPrefs,
    canEdit: canEditScheduleNotifyPrefs,
  } = useScheduleRunNotifications({ settings, settingsLoaded, saveSettings });

  // The sidebar bell: the account's notices, polled about once a minute and
  // on every navigation. A notice that has just arrived also raises a
  // notification where the OS allows one, a toast otherwise. A scheduled-run
  // notice opens its run, or the schedule if no conversation was created.
  const notices = useNotices({
    routeKey: `${effectiveWorkspaceMode}:${route}:${activeTaskId || ''}:${selectedScheduleId || ''}`,
    onOpen: (notice, options) => {
      // "View runs" on a folded problem row: the schedule's page, with its run history.
      const runsOf = options?.view === 'schedule' ? notice?.target?.scheduleId : null;
      if (runsOf) {
        setWorkspaceMode('cowork');
        setSelectedScheduleId(runsOf);
        setRoute('schedule-detail');
        return;
      }
      const destination = notice?.fallback?.destination;
      const supported = typeof destination?.id === 'string'
        && (destination.kind === 'schedule' || destination.kind === 'conversation');
      const { conversationId, scheduleId } = supported
        ? {
          conversationId: destination.kind === 'conversation' ? destination.id : null,
          scheduleId: destination.kind === 'schedule' ? destination.id : null,
        }
        : notice?.target || {};
      if (!conversationId && !scheduleId) return;
      setWorkspaceMode('cowork');
      if (conversationId) {
        openScheduleRun(conversationId, 'notification');
        return;
      }
      setSelectedScheduleId(scheduleId);
      setRoute('schedule-detail');
    },
    resolveSchedules: refreshSchedules,
    toast: (notice) => toastManager.add(notice),
    closeToast: (id) => toastManager.close(id),
  });

  // Stop a schedule's run in flight the way the chat's Stop does: cancel its
  // conversation's turn. The schedule list doesn't carry that conversation,
  // so it is read from the newest runs.
  const handleStopScheduleRun = (id) => stopScheduleRun(id, {
    fetchRuns: fetchScheduleRuns, cancel: cancelResponse, refresh: refreshSchedules,
  });

  // Hold off idle sleep while a scheduled run is in flight or about to fire,
  // unless the user turned it off in Settings. Desktop only; a no-op on web.
  // Said again on every poll (`scheduled` is a new list each time): the shell
  // lets a hold lapse when it stops hearing it.
  const keepAwake = shouldKeepAwake(scheduled, {
    windowMs: SCHEDULE_POLL_MAX_DELAY_MS + SCHEDULE_POLL_RUN_BUFFER_MS,
    enabled: settings.scheduleKeepAwake !== false,
  });
  useEffect(() => {
    host.setScheduleKeepAwake(keepAwake);
  }, [keepAwake, scheduled]);
  useEffect(() => () => { host.setScheduleKeepAwake(false); }, []);
  // The new-schedule form opened from a finished answer's next steps, over
  // the chat: what the form starts with and its projectPath, or null when closed.
  const [scheduleDraft, setScheduleDraft] = useState(null);
  const openScheduleFromChat = ({ projectId, answerKey, ...form }) => {
    const project = projectId ? runnableProjects.find((p) => p.id === projectId) : null;
    setScheduleDraft({ ...form, projectPath: project?.path || '', answerKey });
  };
  const scheduleFromAnswer = useScheduleFromAnswer({
    create: (payload) => handleCreateSchedule(payload, 'answer'),
    runNow: (id) => handleRunScheduleNow(id, { trial: true }),
    onSaved: (payload) => {
      toastManager.add({ type: 'success', title: i18n.t('chatView.nextSteps.scheduled', { ns: 'chat', title: payload.title }) });
    },
    onRunFailed: (payload, err) => {
      toastManager.add({
        type: 'danger',
        title: i18n.t('scheduledView.trialRunFailed', {
          ns: 'projects',
          title: payload.title,
          reason: err?.message || i18n.t('scheduledView.trialRunFallback', { ns: 'projects' }),
        }),
      });
    },
  });
  const handleScheduleFromChat = (payload, _id, options) => (
    scheduleFromAnswer.submit(payload, scheduleDraft?.answerKey, options)
  );

  const handleRunScheduleNow = async (id, options) => {
    const result = await runScheduleNow(id, options);
    // The server creates the conversation eagerly and returns its id.
    // Mark it in-flight locally so reconcileTaskMessages doesn't inject
    // a spurious "got interrupted" prompt before the 5s poll catches up,
    // then navigate straight to the new run so the user sees it stream.
    if (result?.conversation_id) {
      const cid = result.conversation_id;
      runsAwaitingStartRef.current.set(cid, Date.now());
      markInFlight(cid);
      setActiveTaskId(cid);
      setRoute('task');
      attachWhenRunStarts(cid);
    }
    await refreshSchedules();
    refreshData();
  };

  // The server starts the run only after run-now answers, so the probe the
  // open makes usually finds nothing to attach to. Ask again while the run is
  // counted in flight: attach once it runs, if it's on screen, and if it ended
  // between asks, end its start grace so the poll loads the answer now.
  const attachWhenRunStarts = async (cid) => {
    for (const delay of RUN_START_PROBE_DELAYS_MS) {
      await new Promise((resolve) => { setTimeout(resolve, delay); });
      if (unmountedRef.current || !inFlightSetRef.current.has(cid)) return;
      const status = await fetchInFlightStatus(cid);
      if (unmountedRef.current) return;
      const outcome = runStartProbeOutcome(status);
      if (outcome === 'ended') {
        runsAwaitingStartRef.current.delete(cid);
        refreshInFlightSet();
        return;
      }
      if (outcome === 'running') {
        // It has started, so a poll that leaves it out from here means it
        // finished; keeping the grace would hide a short run's answer.
        runsAwaitingStartRef.current.delete(cid);
        // Off screen, the poll follows the run from here.
        if (activeTaskIdRef.current !== cid) return;
        if (await reconnectInFlight(cid).catch(() => false)) return;
      }
    }
  };

  // Cmd+K: the server's Cowork results, then the Code tasks it doesn't know.
  const searchEverything = useCallback(async (query) => {
    const data = await searchCowork(query);
    if (!codeModeEnabled || host.isWeb) return data;
    const hits = codeTaskHits(codingSessions, query, {
      untitled: tApp('sidebarSessions.untitled', { ns: 'code' }),
      archivedLabel: tApp('sidebarSessions.archived', { ns: 'code' }),
    });
    return { ...data, results: [...(data?.results || []), ...hits] };
  }, [codeModeEnabled, codingSessions]);
  const handleSearchSelect = (result) => {
    if (result.type === 'code-task') {
      changeWorkspace('code');
      selectCodingSession(result.id);
      return;
    }
    setWorkspaceMode('cowork');
    if (result.type === 'task' || (result.type === 'pin' && result.route === 'task')) {
      selectTask(result.id, 'search');
    } else if (result.type === 'project') {
      const project = projects.find((p) => p.id === result.id || p.name === result.id || p.path === result.id);
      if (project) setSelectedProject(project);
      setRoute('projects');
    } else if (result.type === 'attachment' && result.sessionId) {
      selectTask(result.sessionId, 'search');
    } else if (result.type === 'schedule') {
      setRoute('scheduled');
    } else {
      setRoute('artifacts');
    }
  };

  const { showDots } = settings;
  // appStyle + mainBg deliberately transparent so the gravity-field
  // canvas painted behind the React root is the visible background.
  // Individual views can supply their own surface (HomeView is fully
  // transparent — the greeting + composer float over the field;
  // dense views like Settings get a subtle frosted overlay below).
  const appStyle = { width: '100vw', height: '100vh', background: 'transparent' };

  const mainBg = 'transparent';

  // Where the sidebar's head row starts. macOS Electron draws the traffic
  // lights inside the window (hiddenInset), so it starts past them;
  // Windows keeps the native frame above the window, Linux's own buttons get
  // their room from CSS (--window-controls-start), and web has no controls.
  const titlebarLightsInset = !host.isWeb && host.isMac() ? 86 : 18;
  // The brand row heading the sidebar.
  const sidebarBrand = {
    ...navBrand(look.navTitle, look.logo),
    // The org's logo is a wordmark: a wider box than a logo from Settings.
    logoWide: look.logoSource === 'org',
    // The org chose logo only: no name, not even the product's.
    titleHidden: look.navTitleHidden,
  };

  // Model Router isn't a real catalog model — Composer.jsx injects its own
  // pinned row directly, so it must not also get merged in here or it'd
  // show up twice (once pinned, once sorted into the "Other" maker group).
  const { models: factoryModels, modelMeta: factoryModelMeta } = useFactoryCatalog({
    models, mindsModels, modelMeta, codingAgentModel: settings.codingAgentModel, mindsCatalog: settings.mindsCatalog,
  });
  // The coordinator suggests only a model the Start box's menu lists, so the
  // sidecar hears the menu as it loads or changes, and at each stream open.
  useModelMenuSync({ enabled: factoryModeEnabled, models: factoryModels, modelMeta: factoryModelMeta,
    streamOpens: factoryInbox.load.streamOpens });
  // Entering Factory, a launch straight into it included, or picking a
  // project there starts or resumes the project's coordinator
  // (useCoordinatorOnEntry).
  useCoordinatorOnEntry({
    storeKey: codeSkillScopeKey,
    ready: effectiveWorkspaceMode === 'factory' && factoryRestore.ready && factoryInbox.load.snapshot !== null,
    projectId: coordinatorProjectId ?? null,
    catalog: { models: factoryModels, modelMeta: factoryModelMeta },
    agents: factoryInbox.load.snapshot?.sessions,
  });
  const modelOptions = selectedModel && selectedModel.id !== MODEL_ROUTER_ID && !models.some((m) => m.id === selectedModel.id)
    ? [selectedModel, ...models]
    : models;

  // Props for the mobile drawer (MobileShell), which AppShell renders below
  // the phone breakpoint. Kept here (not in AppShell) because every handler
  // closes over App's navigation state.
  const mobileShellProps = {
    // Opening the menu refreshes its chats in the background (ENG-5491).
    onPeekTasks: refreshTaskList,
    renderHomeProjectPicker: route === 'home' && !firstRun ? (closeDrawer) => (
      <ProjectPicker projects={runnableProjects} project={runnableSelectedProject}
        onChange={(project) => { setSelectedProject(project); closeDrawer(); }}
        onCreateProject={(args) => handleCreateProject({ ...args, _inline: true })} />
    ) : null,
    route,
    currentTask,
    selectedProject: route === 'home' ? runnableSelectedProject : selectedProject,
    tasks,
    projects,
    scheduled,
    artifacts,
    onNavigate: navigate,
    onSelectTask: (id) => selectTask(id, 'sidebar'),
    onSelectProject: (p) => {
      // Drawer → project tap with tasks: show the project's task list
      // (ProjectsView in detail mode). MobileShell only dispatches here when
      // there ARE tasks; the empty-project case routes through
      // onNewTaskInProject instead.
      if (p) setSelectedProject(p);
      setRoute('projects');
    },
    onNewTaskInProject: (p) => {
      // Empty project → drop into the composer with the project preselected.
      if (p) setSelectedProject(p);
      setActiveTaskId(null);
      setRoute('home');
    },
    onOpenSchedule: (scheduleId) => {
      setSelectedScheduleId(scheduleId);
      setRoute('schedule-detail');
    },
    onNewTask: newTask,
    onNewProject: () => {
      // Mobile FAB → "New project". The modal lives inside ProjectsView, so
      // navigate there (on the grid, not detail), then dispatch the event
      // ProjectsView listens for once mounted.
      setSelectedProject(null);
      setRoute('projects');
      setTimeout(() => {
        window.dispatchEvent(new CustomEvent('anton:open-new-project'));
      }, 60);
    },
    navTitle: look.navTitle,
    navLogo: look.logo,
    navLogoWide: look.logoSource === 'org',
    navTitleHidden: look.navTitleHidden,
    // On a phone the voice button sits in the top bar, beside the browser's.
    callShortcut: voiceCallShortcut,
    callPays: walletCanPay(hubUsage),
    accountUser: codeAccountUser,
    onShowBrowser: browserSwitchShown ? () => {
      if (route === 'task') setTaskBrowserSignal((n) => n + 1);
      else setOffTaskBrowserOpen(true);
    } : null,
  };

  // The Cowork | Compare | Code switch, in the sidebar's top row. On the web,
  // Code only offers the desktop app.
  const codeSwitchable = !host.isWeb && codeModeEnabled;
  const codeOffered = !codeSwitchable && desktopOfferAvailable();
  const switchToMode = (next) => {
    if (next === 'factory') { enterFactory(); return; }
    // Factory's bar changes workspace only, so the user lands back on the
    // Cowork task or Code session they left.
    if (effectiveWorkspaceMode === 'factory' && (next === 'cowork' || next === 'code')) {
      changeWorkspace(next);
      return;
    }
    if (next === 'code') {
      if (codeOffered) { setCodeOfferOpen(true); return; }
      changeWorkspace('code');
      openNewCodingTask();
      return;
    }
    changeWorkspace('cowork');
    // Compare is New task with two models, not a page of its own: the words
    // in the box stay, and only the model pickers change.
    setHomeCompare(next === 'compare');
    navigate('home');
  };
  const factoryRouteKind = workspaceTabs.route?.kind;
  const factoryConnectorsShown = effectiveWorkspaceMode === 'factory' && factoryRouteKind === 'connectors';
  factoryConnectorsShownRef.current = factoryConnectorsShown;
  // The click that opened Connectors counts until that page goes.
  if (connectorsClicked && !factoryConnectorsShown) setConnectorsClicked(false);
  const factorySidebarView = factoryRouteKind === 'workItem' ? 'inbox' : factoryRouteKind;
  // An opened page with no work item, such as an image of the Library folder,
  // belongs to the Library: only such a page names its project.
  const factoryLibraryShown = factoryRouteKind === 'library'
    || (factoryRouteKind === 'page' && Boolean(workspaceItems.describe(workspaceTabs.route).project));
  // The lists show the window's project alone (projectScope); the pages that
  // show one item keep the whole Inbox.
  const factoryNow = Date.now();
  const factoryScope = windowScope(factoryWindowProjectId, canRunProjectId);
  const factoryListInbox = scopeInbox(factoryInbox, factoryScope, factoryNow);
  const factoryCounts = factoryCountsOf({ ...factoryListInbox, load: scopeLoad(factoryInbox.load, factoryScope) }, waitingCoordinatorProjectId);
  // The switcher picks the window's project, and the page in the active tab
  // follows: a coordinator, the Library or New work item opens the new project's,
  // and a work item, an agent or a page of the old project gives way to the Inbox.
  const switchFactoryProject = (projectId) => {
    if (sidebarPopout) setNavPopoutOpen(false);
    pickFactoryProject(codeSkillScopeKey, projectId);
    const kind = workspaceTabs.route?.kind;
    if (kind === 'coordinator' || kind === 'library' || kind === 'start') workspaceTabs.open({ kind, projectId });
    else if (kind === 'workItem' || kind === 'agent' || kind === 'page') factoryInbox.showList();
  };
  // Factory's Projects page shows Cowork's grid, where a card picks the
  // window's project. Factory can't run a project shared without its tasks.
  const pickFactoryProjectCard = (project) => {
    if (canRunProject(project)) switchFactoryProject(project.id);
    else toastManager.add({ type: 'danger', title: tApp('tasks.ownerOnly') });
  };
  const createFactoryProject = async ({ id }) => {
    const latest = await reloadProjects();
    if (!latest) {
      toastManager.add({ type: 'danger', title: i18n.t('fileCard.projectsLoadFailed', { ns: 'factoryLibrary' }) });
      return;
    }
    if (latest.some((project) => project.id === id)) switchFactoryProject(id);
  };
  const factoryProjectsShown = effectiveWorkspaceMode === 'factory' && factoryRouteKind === 'projects';
  useEffect(() => {
    if (!factoryProjectsShown) return;
    void reloadProjects();
  }, [factoryProjectsShown, reloadProjects]);
  const factoryProjectSwitcher = <FactoryProjectSwitcher projects={runnableProjects} projectId={factoryWindowProjectId}
      needs={openAsksByProject(factoryInbox.load.snapshot, factoryNow)} onPick={switchFactoryProject} onSettings={() => focusFactoryTab('home')} />;
  const openWorkItemIds = useMemo(() => new Set(workspaceTabs.layout.tabs.slice(1)
    .map(tab => tab.key.slice('workItem:'.length))), [workspaceTabs.layout.tabs]);
  const factorySideBar = {
    view: factorySidebarView,
    views: { inbox: true, agents: true, library: true, projects: true, connectors: true },
    counts: factoryCounts,
    onOpen: openFactoryView,
    rowActive: {
      inbox: factoryRouteKind === 'inbox' && activeFactoryView.kind === 'list',
      library: factoryLibraryShown,
      coordinator: factoryRouteKind === 'coordinator',
    },
    onStartWork: startFactoryWork,
    // The row's dot names a project to open even when Cowork has none of its own there.
    onOpenCoordinator: coordinatorProjectId || waitingCoordinatorProjectId ? openFactoryCoordinator : undefined,
    groups: <InboxSidebarSection key={codeSkillScopeKey} inbox={{ ...factoryListInbox, view: activeFactoryView }}
      active={factorySidebarView === 'inbox'} keysActive={factoryKeysActive}
      visible={factoryKeysActive && (!sidebarPopout || navPopoutOpen)} envLines={ignoredEnvLines}
      notificationsUnavailable={factoryNotificationsUnavailable} startShortcut={START_WORK_SHORTCUT}
      selection={{ workItemId: factoryItemId, agentId: factoryRouteKind === 'agent' ? workspaceTabs.route.id : undefined,
        pageId: factoryRouteKind === 'page' ? workspaceTabs.route.id : undefined }}
      openWorkItemIds={openWorkItemIds} projectName={id => projects.find(project => project.id === id)?.name} />,
    status: <InboxReconnectingLine stale={factoryListInbox.load.stale} />,
  };
  const startProps = (projectId, pageUpdate = null, focusRequest = null) => ({
    embedded: true, projects: runnableProjects, projectsLoaded, storeKey: codeSkillScopeKey, onOpenSkills: openFactorySkills, focusRequest,
    onOpenConnectors: openFactoryConnectors, onOpenProjectConnections: openFactoryProject,
    connectors: connectorsLoaded ? connectors : null,
    onOpenItem: (id) => factoryInbox.showItem(id),
    initialProjectId: projectId ?? findDefaultProject(runnableProjects)?.id ?? null,
    models: factoryModels, modelMeta: factoryModelMeta, pageUpdate,
  });
  const connectorsPage = (onConnectNew, autoConnect = true) => (
    <CustomizeView
      autoConnect={autoConnect}
      connectors={connectors}
      onEditDatasource={(connection) =>
        handleConnectorPicked({ id: connection.engine, label: connection.engine }, { editingConnection: connection })}
      onConnectionsSynced={(next) =>
        setConnectors(Array.isArray(next) ? next : [])}
      onOpenSettings={(section) => openSettings(section)}
      onConnectNew={onConnectNew}
      onReconnect={(spec, opts) => { connectKnownRef.current = null; handleConnectorPicked(spec, opts); }}
      highlight={connectorsHighlight}
      onHighlightDone={clearConnectorsHighlight}
      agentLabel={agentLabel}
      openConnection={connectionToOpen}
      onConnectionOpened={() => setConnectionToOpen(null)}
    />
  );
  // Factory's Projects and Connectors are Cowork's own pages, and null is any
  // other view. They mount only while they show, so neither reads or opens a
  // dialog behind another view.
  const factoryCoworkPage = (kind, visible) => {
    if (kind !== 'projects' && kind !== 'connectors') return null;
    if (!visible || effectiveWorkspaceMode !== 'factory') return <></>;
    if (kind === 'connectors') return connectorsPage(handleStartConnectChat, connectorsClicked);
    return (
      <ProjectsView
        projects={projects}
        loading={!projectsLoaded}
        tasks={tasks}
        scheduled={scheduled}
        currentProjectId={factoryWindowProjectId}
        onPickProject={pickFactoryProjectCard}
        onCreateProject={createFactoryProject}
        forOrganization
        onDeleteProject={handleDeleteProject}
        onMakeDefaultProject={handleMakeDefaultProject}
        deletingProjectKeys={deletingProjectKeys}
        agentLabel={agentLabel}
      />
    );
  };
  const startViewUpdate = startUpdate?.store === codeSkillScopeKey ? startUpdate.opening : null;
  // New task in Compare starts a comparison and opens it, its local files
  // going to both sides (Drive and Notion picks stay with New task).
  const startComparisonFromHome = async ({ text, sides }) => {
    try {
      const files = composerAttachments.filter((a) => a.pendingFile).map((a) => a.pendingFile);
      const opened = await startComparison({
        text, files, sides,
        projectId: canRunProject(selectedProject) ? selectedProject?.id ?? null : null,
      });
      // The files went to both sides; Drive and Notion picks stay for New task.
      setComposerAttachments((prev) => prev.filter((a) => !a.pendingFile));
      // The next New task is a plain one again.
      setHomeCompare(false);
      setCompareOpen(opened);
      navigate('compare');
      return true;
    } catch (err) {
      toastManagerRef.current?.add({ type: 'danger', title: err?.message || tApp('compare.startFailed', { ns: 'artifacts' }) });
      return false;
    }
  };
  // The switch's value: Compare is New task with two models, or a comparison.
  const workspaceSwitchValue = effectiveWorkspaceMode !== 'cowork'
    ? effectiveWorkspaceMode
    : route === 'compare' || (route === 'home' && homeCompare) ? 'compare' : 'cowork';
  const showWorkspaceSwitch = !isMobile && (codeSwitchable || codeOffered || showCompare);
  // From the sidebar's switch, Cowork and Code keep you where you were in
  // each; Compare, and leaving it, go through New task.
  const changeWorkspaceFromSwitch = (next) => {
    if (next === 'factory') {
      enterFactory();
      return;
    }
    if (next === 'compare' || workspaceSwitchValue === 'compare' || (next === 'code' && codeOffered)) {
      switchToMode(next);
      return;
    }
    changeWorkspace(next);
  };
  // The same switch over a Factory view while the sidebar is collapsed.
  const modeSwitch = showWorkspaceSwitch ? (
    <WorkspaceModeSwitch
      withCompare={showCompare}
      withFactory={codeSwitchable && factoryModeEnabled}
      factoryDot={hasCount(factoryInbox.openAskCount)}
      codeOffersDesktop={codeOffered}
      value={workspaceSwitchValue}
      onChange={changeWorkspaceFromSwitch}
    />
  ) : null;

  // Desktop sidebar-footer button. Each Appearance switch gates only its own
  // control: both on opens Display settings, one on flips just that one.
  const displayToggle = (() => {
    switch (displayToggleMode(appearanceSettings, look.lockedByOrg)) {
      case 'menu':
        return {
          label: tApp('display.settings'),
          // Not sun/moon: this opens both controls, so it must not read as
          // the direct theme flip.
          icon: Ico.palette(14),
          onClick: () => setThemeModalOpen(true),
        };
      case 'theme':
        return {
          label: tApp('display.toggleTheme'),
          icon: theme === 'dark' ? Ico.sun(14) : Ico.moon(14),
          onClick: () => setTheme((t) => (t === 'dark' ? 'light' : 'dark')),
        };
      case 'style':
        return {
          label: styleToggleLabel(skin),
          icon: Ico.gamepad(14),
          onClick: () => setSkin(nextToggledSkin(skin)),
        };
      default:
        return null;
    }
  })();

  // The app chrome — sidebar, content column, modals. Still holds the
  // `route`-keyed view switch plus the router's <Outlet/>; handed to the router
  // via context.
  const shell = (
    <DockedPanelsProvider register={dockedPanels.register}>
    <AppHeaderProvider>
    <div data-sidebar-rail={railVoiceCall ? (!host.isWeb && host.isMac() ? 'lights' : '') : undefined} style={{
      ...appStyle,
      display: 'flex',
      position: 'relative',
    }}>
      {/*
        Sidebar — a docked flex item across the whole desktop + tablet range
        (≥640). `display: contents` makes the wrapper transparent to the flex
        layout so Sidebar participates as a direct flex child. Suppressed on
        isMobile — MobileShell replaces it with a mobile drawer below 640.
      */}
      {/* Narrow-band popout backdrop — dims content behind the slid-in
          sidebar. Same --dur-layout timing as the drawer so the two read as
          one motion. */}
      {sidebarPopout && !isMobile && (
        <div
          onClick={() => setNavPopoutOpen(false)}
          aria-hidden="true"
          style={{
            position: 'fixed', inset: 0, zIndex: 100,
            background: 'rgba(0,0,0,0.35)',
            backdropFilter: 'blur(2px)',
            WebkitAppRegion: overlayAppRegion(navPopoutOpen),
            opacity: navPopoutOpen ? 1 : 0,
            pointerEvents: navPopoutOpen ? 'auto' : 'none',
            transition: 'opacity var(--dur-layout) var(--ease-out)',
          }}
        />
      )}

      {!isMobile && (
      <div
        style={sidebarPopout ? {
          // Popout: off-canvas fixed drawer, slid in on navPopoutOpen. Same
          // timing as the scrim above. Docked (display:contents)
          // otherwise — a wide desktop viewport with Coding Mode off.
          position: 'fixed', top: 0, bottom: 0, left: 0, zIndex: 101,
          transform: navPopoutOpen ? 'translateX(0)' : 'translateX(-100%)',
          transition: 'transform var(--dur-layout) var(--ease-out)',
          willChange: 'transform',
          WebkitAppRegion: 'no-drag',
        } : { display: 'contents' }}
      >
        <Sidebar
          firstRun={firstRun}
          tasks={tasks}
          notices={notices}
          showCompare={showCompare}
          tasksStatus={tasksStatus}
          onRetryTasks={refreshData}
          pins={pins}
          inFlightIds={inFlightSet}
          finishedMarks={sidebarFinished}
          onPeekTasks={refreshTaskList}
          scheduledCount={scheduled.length}
          projectsCount={projects.length}
          artifactsCount={artifacts.length}
          connectorsCount={connectors.length}
          activeRoute={effectiveWorkspaceMode !== 'cowork'
            ? null
            : (route === 'task' ? null : (route === 'schedule-detail' ? 'scheduled' : route))}
          activeWorkspace={effectiveWorkspaceMode}
          workspaceSwitchValue={workspaceSwitchValue}
          showWorkspaceSwitch={showWorkspaceSwitch}
          codeOffersDesktop={codeOffered}
          showCodeInSwitch={codeSwitchable || codeOffered}
          onWorkspaceChange={changeWorkspaceFromSwitch}
          activeCodeRoute={effectiveWorkspaceMode === 'code'
            ? codeManagementRoute
            : null}
          settingsActive={settingsOpen}
          // Only mark a recent as "selected" while actually viewing a task —
          // activeTaskId persists across navigation, so passing it unconditionally
          // left the last-opened task highlighted on Projects/Settings/etc.
          activeTaskId={effectiveWorkspaceMode === 'cowork' && route === 'task' ? activeTaskId : null}
          codingSessions={codingSessions}
          activeCodingSessionId={effectiveWorkspaceMode === 'code' && !codeNewTask && !codeManagementRoute
            ? activeCodingSessionId
            : null}
          serverOnline={serverOnline}
          agentLabel={agentLabel}
          isSsoConnected={ssoConnected}
          onNavigate={navigate}
          factoryBody={<FactorySideBar {...factorySideBar} />}
          factoryFoot={factoryProjectSwitcher}
          factoryFooterNotice={factoryFooterReconnecting(factoryInbox.load, serverOnline, factoryAccount) ? i18n.t('workspace.reconnecting', { ns: 'factory' }) : null}
          factoryRail={<FactoryRail {...factorySideBar} onOpenSearch={() => setSearchOpen(true)} />}
          showFactory={factoryModeEnabled}
          factoryDot={hasCount(factoryInbox.openAskCount)}
          onSelectTask={(id) => selectTask(id, 'sidebar')}
          onNewTask={newTask}
          onSelectCodingSession={selectCodingSession}
          onSetCodingSessionPinned={setCodingSessionPinned}
          onRenameCodingSession={renameCodingSession}
          onSetCodingSessionArchived={setCodingSessionArchived}
          onDeleteCodingSession={deleteCodingSession}
          onNewCodingTask={openNewCodingTask}
          onOpenCodingProjects={openCodingProjects}
          onOpenCodingTasks={() => openCodingTasks()}
          onOpenCodingConnectors={openCodingConnectors}
          onOpenCodingSkills={openCodingSkills}
          onOpenSearch={() => setSearchOpen(true)}
          onOpenDisplaySettings={() => setThemeModalOpen(true)}
          collapsed={sidebarCollapsedEffective}
          terminalToggle={terminalAvailable(factoryAvailable, host.userTerminal)}
          popout={sidebarPopout}
          lightsInset={titlebarLightsInset}
          brand={sidebarBrand}
          displayToggle={displayToggle}
          onToggleCollapsed={sidebarPopout
            ? () => setNavPopoutOpen(false)
            : (sidebarCanCollapse ? toggleSidebarCollapsed : undefined)}
          onPinTask={handlePinTask}
          onUnpinTask={handleUnpinTask}
          onRenameTask={handleRenameTask}
          onDeleteTask={handleDeleteTask}
          onMoveTaskToProject={handleOpenMoveModal}
          projects={runnableProjects}
          schedules={scheduled}
          onOpenSchedule={(scheduleId) => {
            if (sidebarPopout) setNavPopoutOpen(false);
            setSelectedScheduleId(scheduleId);
            setRoute('schedule-detail');
          }}
          serverBusy={serverBusy}
          serverBusyKind={serverBusyKind}
          showCounters={appearanceSettings.showCounters === true}
          navRailIcon={look.railIcon}
          updateBanner={updateBanner}
          onUpdateAction={handleUpdateAction}
          onDismissUpdate={dismissShellUpdate}
          callCard={dockVoiceCall && voiceCardHere ? <VoiceCallWindow docked call={voiceCall} agentLabel={agentLabel} activity={voiceActivity} detail={callDetail} detailRead={callDetailRead} feed={callFeed} /> : null}
          onStartChat={(text) => {
            // Popout sidebar (narrow desktop, or Coding Mode) is an overlay
            // drawer. Close it like navigate/onOpenSchedule do, so the new
            // task isn't buried under it.
            if (sidebarPopout) setNavPopoutOpen(false);
            return handleSendFromHome(text);
          }}
          // The example row sends nothing: it opens Home with the examples
          // showing. newTask also closes the popout drawer.
          onOpenExamples={() => {
            newTask();
            if (gallery.available) gallery.show('checklist');
            else setExamplesRequest(Date.now());
          }}
          // Home's drafted files stay: they are the material that mode asks for.
          onOpenOwnWork={() => {
            newTask();
            setOwnWorkRequest(Date.now());
          }}
          // Hold the tip while the popout drawer is shut: Sidebar sees
          // collapsed={false} there, but the whole wrapper is translated
          // off-screen, so its anchor is invisible. The armed state
          // survives — it opens when the drawer does.
          artifactTipOpen={artifactTipOpen && !(sidebarPopout && !navPopoutOpen)}
          onArtifactTipDismiss={handleArtifactTipDismiss}
          onShowServerHelp={() => openSettings('backend', 'server_help')}
          onToggleServer={async () => {
            // A restart stays clickable, so a click ends a crash loop.
            if (serverBusy && !serverRestarting) return;
            // Decide intent from main's actual state, not renderer state.
            // Treat "running OR mid-start OR restarting" as up so a click
            // during boot stops the in-flight start instead of double-spawning
            // python, and a click during a restart stops it.
            let actuallyUp = serverOnline || serverRestarting;
            try {
              const info = await host.serverInfo();
              if (info) actuallyUp = info.running || info.starting || info.restarting;
            } catch {}
            if (actuallyUp) await handleServerStop();
            else await handleServerStart();
          }}
        />
      </div>
      )}

      {/* The content column: its titlebar row (the view's header) over the
          routed view. */}
      <div style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      {!isMobile && (
        <AppTitlebar
          onOpenDrawer={sidebarPopout ? () => setNavPopoutOpen(true) : null}
          openDrawerLabel={tShell('appShell.openSidebar')}
          shortcut={shortcutLabel('B')}
        />
      )}
      <AppShell
        isMobile={isMobile}
        mainBg={mainBg}
        mobileShellProps={mobileShellProps}
      >
        {/* Sync the active Cowork route to the address bar even while its
            workspace panel is temporarily hidden behind Code Mode. */}
        <Outlet />
        <AppHeaderScope active={effectiveWorkspaceMode === 'cowork'}>
        <div
          className="workspace-mode-panel"
          hidden={effectiveWorkspaceMode !== 'cowork'}
          aria-hidden={effectiveWorkspaceMode !== 'cowork'}
        >
        {route === 'home' && isMobile && galleryColumn && (
          <div className="fixed inset-0 z-40 flex flex-col justify-end bg-[rgba(4,8,16,0.6)]">
            <div className="h-[92%] max-h-[calc(100%-var(--window-controls-height))] rounded-t-2xl overflow-hidden border-t border-line">{galleryColumn}</div>
          </div>
        )}
        {route === 'home' && besideOffTask(besideGallery(
          <HomeView
            firstRun={firstRun}
            onComposeTask={offerMobileTaskNotifications}
            greeting={look.greeting}
            showDots={showDots}
            activeTasks={activeTasks}
            finishedTasks={homeFinished}
            onSelectTask={(id) => selectTask(id, 'home')}
            onClearActive={clearHomeTasks}
            onSend={sendFromHomeComposer}
            project={runnableSelectedProject}
            onProjectChange={setSelectedProject}
            model={selectedModel}
            onModelChange={setSelectedModel}
            effort={selectedEffort}
            onEffortChange={setSelectedEffort}
            projects={runnableProjects}
            models={modelOptions}
            modelMeta={modelMeta}
            attachments={composerAttachments}
            connectors={composerConnectors}
            onNavigateToConnectors={() => navigate('customize')}
            onAttachFiles={handleAttachFiles}
            onAddGoogleDriveFiles={handleAddGoogleDriveFiles}
            onAddNotionPages={handleAddNotionPages}
            onAddSharePointFiles={startSharePointImport}
            onRemoveAttachment={handleRemoveAttachment}
            disabledConnections={composerDisabledConnections}
            onUpdateConnectorMute={handleComposerConnectorMute}
            onStartVoiceCall={startVoiceCall}
            composerVoiceCall={composerVoiceCall}
            dictationAvailable={dictationAvailable}
            topShortcuts={offTaskShortcuts}
            browserSwitch={composerBrowserSwitch}
            onCreateProject={(args) => handleCreateProject({ ...args, _inline: true })}
            configReady={health.config_ready ?? settings.configReady}
            configError={health.config_error ?? settings.configError}
            onOpenSettings={(section) => openSettings(section)}
            modelLabels={settings.modelLabels}
            codingModelDefault={settings.codingModel}
            harnessClaudeCodeEnabled={settings.harnessClaudeCodeEnabled ?? true}
            serverOnline={serverOnline}
            agentLabel={agentLabel}
            onShowServerHelp={() => openSettings('backend', 'server_help')}
            skipIntro={bootIntroDone}
            prefill={composerPrefill}
            onPrefill={composerPrefillHandler(setComposerPrefill)}
            onPrefillConsumed={() => setComposerPrefill(null)}
            examplesRequest={examplesRequest}
            onExamplesRequestConsumed={() => setExamplesRequest(0)}
            ownWorkRequest={ownWorkRequest}
            onOwnWorkRequestConsumed={() => setOwnWorkRequest(0)}
            galleryPick={gallery.pick}
            onGalleryPickConsumed={gallery.clearPick}
            onGalleryPickHeld={gallery.holdPick}
            active={effectiveWorkspaceMode === 'cowork'}
            onOpenGallery={gallery.available && !galleryShown ? () => gallery.show('button') : null}
            {...homeGalleryProps(gallery)}
            galleryOffered={gallery.offered}
            compare={homeCompare && showCompare ? { onStart: startComparisonFromHome } : null}
            useCaseClearRequest={useCaseClearRequest}
            useCaseLeaveRequest={useCaseLeaveRequest}
            onHoldUseCaseStart={gallery.showFor}
            codingModeEnabled={false}
          />
        ))}

        {route === 'task' && showConversationError && <ConversationUnavailable />}

        {route === 'task' && showConversationLoading && <ConversationLoading />}

        {route === 'task' && currentTask && !showConversationError && !showConversationLoading && (
          <ChatView
            task={currentTask}
            health={health}
            onSend={handleSendInTask}
            onSwitchToAirAndResend={airAvailableForSwitch ? handleSwitchToAirAndResend : undefined}
            onScheduleFromChat={openScheduleFromChat}
            schedules={scheduled}
            onConnectEmail={({ isCurrent } = {}) => connectEmail({
              isCurrent,
              fetchConnections: () => fetchDatasources().then((data) => (Array.isArray(data?.connections) ? data.connections : null)),
              setConnections: setConnectors,
              openConnect: ({ isCurrent: stillHere } = {}) => handleConnectorPicked({ id: 'gmail', label: 'Gmail' }, { returnToChat: true, isCurrent: stillHere }),
            })}
            onOpenSettings={(section) => openSettings(section)}
            modelLabels={settings.modelLabels}
            codingModelDefault={settings.codingModel}
            harnessClaudeCodeEnabled={settings.harnessClaudeCodeEnabled ?? true}
            browserOn={taskBrowserOn({ switchShown: browserSwitchShown, taskBrowserOff: currentTask?.browserOff })}
            showFigureSources={appearanceSettings.showFigureSources !== false}
            queuedMessages={messageQueue[currentTask?.id] || []}
            onRemoveFromQueue={(itemId) => removeQueuedItem(currentTask?.id, itemId)}
            onAddQueuedToTask={(itemId) => addons.handleAddQueuedToTask(currentTask?.id, itemId)}
            onMoveAddonToQueue={(addonId, text, decidedBy) => addons.handleMoveAddonToQueue(currentTask?.id, addonId, text, decidedBy)}
            onResendQueued={(itemId) => addons.handleResendQueued(currentTask?.id, itemId)}
            dockItem={toDock && [toDock.taskId, toDock.placeholderId].includes(currentTask.id) ? toDock : null}
            onItemDocked={() => setToDock(null)}
            onBack={() => {
              // Returning home = "new task in this project". Pre-select
              // the task's project so the home composer is ready to go.
              if (currentTaskProject) setSelectedProject(currentTaskProject);
              setRoute('home');
            }}
            project={currentTaskProject}
            model={currentTaskModel}
            onModelChange={(m) => {
              // Same pattern as handleSwitchToAirAndResend: write the pick
              // onto the task itself so it's visible immediately (drives
              // currentTaskModel) and so handleSendInTask's existing
              // `currentTask.model` fallback picks it up on the very next
              // send, with no changes needed there.
              if (!currentTask) return;
              setTasks((prev) => prev.map((t) => (t.id === currentTask.id ? { ...t, model: m.id } : t)));
            }}
            effort={currentTaskEffort}
            onEffortChange={(e) => {
              if (!currentTask) return;
              setTasks((prev) => prev.map((t) => (t.id === currentTask.id ? { ...t, reasoningEffort: e } : t)));
            }}
            models={modelOptions}
            modelMeta={modelMeta}
            attachments={composerAttachments}
            connectors={composerConnectors}
            onAttachFiles={handleAttachFiles}
            onAddGoogleDriveFiles={handleAddGoogleDriveFiles}
            onAddNotionPages={handleAddNotionPages}
            onAddSharePointFiles={startSharePointImport}
            onAddGoogleDriveProjectFiles={handleAddGoogleDriveProjectFiles}
            onFetchGoogleDriveProjectFiles={fetchGoogleDriveReferenceFiles}
            onRemoveGoogleDriveProjectFile={removeGoogleDriveFileReference}
            onAddNotionProjectPages={handleAddNotionProjectPages}
            onFetchNotionProjectPages={fetchNotionProjectPages}
            onRemoveNotionProjectPage={removeNotionProjectPage}
            disabledConnections={currentTask?.disabledConnections}
            onRemoveAttachment={handleRemoveAttachment}
            onUpdateConnectorMute={(connector, useInChat) => handleTaskConnectorMute(currentTask?.id, connector, useInChat)}
            onStartVoiceCall={startVoiceCall}
            composerVoiceCall={composerVoiceCall}
            dictationAvailable={dictationAvailable}
            browserRequest={browserRequest}
            projectTasks={projectTasksForBrowsers}
            onOpenTaskBrowser={(id, sessionId) => { selectTask(id); setBrowserRequest({ taskId: id, sessionId, at: Date.now() }); }}
            openBrowserSignal={taskBrowserSignal}
            phoneCallCard={callInTaskOnPhone && voiceCardHere ? <VoiceCallWindow call={voiceCall} agentLabel={agentLabel} activity={voiceActivity} detail={callDetail} detailRead={callDetailRead} feed={callFeed} /> : null}
            phoneCall={callInTaskOnPhone ? voiceCall : null}
            browserSwitch={browserSwitchShown && currentTask
              ? { on: !currentTask.browserOff, onChange: (on) => handleTaskBrowserSwitch(currentTask.id, on), agentLabel }
              : null}
            onPinTask={handlePinTask}
            onUnpinTask={handleUnpinTask}
            onRenameTask={handleRenameTask}
            onDeleteTask={handleDeleteTask}
            onDeleteTurn={(messageId) => handleDeleteTurnRequest(currentTask?.id, messageId)}
            onLoadEarlierMessages={handleLoadEarlierMessagesForCurrent}
            loadingEarlierMessages={loadingOlderMessagesFor.has(currentTask?.id)}
            deletingTurnMessageId={currentTask?.id != null ? deletingTurns[currentTask.id] ?? null : null}
            onMoveTaskToProject={handleOpenMoveModal}
            onStop={() => handleStopStream({ taskId: currentTask?.id })}
            onSubmitDataVaultForm={handleSubmitDataVaultForm}
            onNavigateToConnectors={openFactoryConnectors}
            onManageConnectionTools={openConnectionSettings}
            onConnectCustomConnector={(connector) => { void handleConnectorPicked(connector); }}
            onDismissConnectForm={handleConnectFormDismiss}
            onCancelModify={handleCancelModify}
            onDisconnectModify={handleDisconnectFromModify}
            onOpenProject={(p) => {
              if (p) setSelectedProject(p);
              setRoute('projects');
            }}
            onOpenProjectsList={() => {
              // "Projects" crumb → projects grid view (no specific
              // project selected). Clearing selectedProject ensures
              // ProjectsView starts in grid mode rather than detail.
              setSelectedProject(null);
              setRoute('projects');
            }}
            projects={runnableProjects}
            agentLabel={agentLabel}
            inFlightSet={inFlightSet}
            composerRedirects={composerRedirects}
            onComposerRedirectConsumed={(taskId, attachments) => {
              // Drained files are staged with the text, under the redirect's own task.
              const back = Array.isArray(attachments) ? attachments : [];
              if (taskId && back.length > 0) {
                const prev = getDraftAttachments(taskId);
                const have = new Set(prev.map((a) => a.id));
                const fresh = back.filter((a) => a && !have.has(a.id));
                if (fresh.length > 0) setDraftAttachments(taskId, [...prev, ...fresh]);
              }
              setComposerRedirects((prev) => {
                if (!taskId || !prev[taskId]) return prev;
                const next = { ...prev };
                delete next[taskId];
                return next;
              });
            }}
            onQuestionAnswered={(result, conversationId, questionId) => {
              // Keyed off the conversation the card was rendered with, not the
              // currently-open task — the card knows which conversation it
              // belongs to and this must not depend on them being the same.
              // And keyed off the question too: a dead card must not take a
              // live sibling's interception down with it.
              if (!conversationId) return;
              if (result?.status === 'not_found' || result?.status === 'already_answered') {
                retireLiveQuestion(conversationId, questionId);
                return;
              }
              // A retryable failure only clears the card's `busy`: the button
              // flashes disabled and comes back, so the user believes the click
              // landed. It did not — the answer was never recorded and the agent
              // stays blocked until the server's 300 s timeout. The composer path
              // already surfaces exactly these two statuses with a toast; the
              // card path must too, and the asymmetry was the defect.
              if (result?.status === 'error') {
                toastManager.add({
                  type: 'danger',
                  title: tApp('askUser.sendFailed'),
                });
              } else if (result?.status === 'rejected') {
                // From a button press this means the app submitted a shape the
                // card itself rendered — a stale or raced card, not something the
                // user can fix by choosing differently.
                toastManager.add({
                  type: 'danger',
                  title: tApp('askUser.notAccepted'),
                });
              }
            }}
          />
        )}

        {route === 'projects' && besideOffTask(
          <ProjectsView
            projects={projects}
            selectedProject={selectedProjectForView}
            loading={projectDetailResolving || !projectsLoaded}
            tasks={tasks}
            scheduled={scheduled}
            models={modelOptions}
            modelMeta={modelMeta}
            model={selectedModel}
            onModelChange={setSelectedModel}
            effort={selectedEffort}
            onEffortChange={setSelectedEffort}
            onSelectProject={(p) => setSelectedProject(p)}
            onCreateProject={handleCreateProject}
            onSendInProject={(text, meta) => {
              // Sending from project detail = same path as home, but
              // selectedProject is already pinned to this project so
              // the new task lands in the right workspace.
              return sendFromHomeComposer(text, meta);
            }}
            codingModeEnabled={false}
            onSelectTask={(id) => selectTask(id, 'project')}
            onDeleteTask={handleDeleteTask}
            onMoveTaskToProject={handleOpenMoveModal}
            onDeleteProject={handleDeleteProject}
            onMakeDefaultProject={handleMakeDefaultProject}
            deletingProjectKeys={deletingProjectKeys}
            attachments={composerAttachments}
            connectors={composerConnectors}
            onNavigateToConnectors={() => navigate('customize')}
            onAttachFiles={handleAttachFiles}
            onAddGoogleDriveFiles={handleAddGoogleDriveFiles}
            onAddNotionPages={handleAddNotionPages}
            onAddSharePointFiles={startSharePointImport}
            onAddGoogleDriveProjectFiles={handleAddGoogleDriveProjectFiles}
            onFetchGoogleDriveProjectFiles={fetchGoogleDriveReferenceFiles}
            onRemoveGoogleDriveProjectFile={removeGoogleDriveFileReference}
            onAddNotionProjectPages={handleAddNotionProjectPages}
            onFetchNotionProjectPages={fetchNotionProjectPages}
            onRemoveNotionProjectPage={removeNotionProjectPage}
            onRemoveAttachment={handleRemoveAttachment}
            disabledConnections={composerDisabledConnections}
            onUpdateConnectorMute={handleComposerConnectorMute}
            onStartVoiceCall={startVoiceCall}
            composerVoiceCall={composerVoiceCall}
            dictationAvailable={dictationAvailable}
            topShortcuts={offTaskShortcuts}
            browserSwitch={composerBrowserSwitch}
            onOpenSchedule={(task) => {
              // Same handler ScheduledView uses — routes to the
              // schedule detail page for the clicked row.
              setSelectedScheduleId(task.id);
              setRoute('schedule-detail');
            }}
            agentLabel={agentLabel}
            onOpenSettings={(section) => openSettings(section)}
            modelLabels={settings.modelLabels}
            codingModelDefault={settings.codingModel}
            harnessClaudeCodeEnabled={settings.harnessClaudeCodeEnabled ?? true}
          />
        )}

        {route === 'scheduled' && (
          <ScheduledView
            scheduled={scheduled}
            projects={runnableProjects}
            models={modelOptions}
            modelMeta={modelMeta}
            connectors={composerConnectors}
            selectedProject={runnableSelectedProject}
            selectedModel={selectedModel}
            onCreate={(payload) => handleCreateSchedule(payload, 'scheduled_page')}
            onUpdate={handleUpdateSchedule}
            onDelete={handleDeleteSchedule}
            onPause={handlePauseSchedule}
            onResume={handleResumeSchedule}
            onRunNow={handleRunScheduleNow}
            onStopRun={handleStopScheduleRun}
            onOpenSchedule={(task) => {
              setSelectedScheduleId(task.id);
              setRoute('schedule-detail');
            }}
            onOpenProject={(p) => {
              if (p) setSelectedProject(p);
              setRoute('projects');
            }}
            onOpenRunSession={(sessionId) => openScheduleRun(sessionId)}
            notifyPrefs={canEditScheduleNotifyPrefs ? scheduleNotifyPrefs : undefined}
            onNotifyPrefsChange={setScheduleNotifyPrefs}
            agentLabel={agentLabel}
          />
        )}

        <ScheduleTaskModal
          open={!!scheduleDraft}
          onClose={() => setScheduleDraft(null)}
          onSubmit={handleScheduleFromChat}
          busy={scheduleFromAnswer.busy}
          initial={scheduleDraft}
          projects={runnableProjects}
          models={modelOptions}
          modelMeta={modelMeta}
          defaultProjectPath={scheduleDraft?.projectPath || ''}
          connectors={composerConnectors}
          agentLabel={agentLabel}
        />

        {route === 'schedule-detail' && (
          <ScheduleDetailView
            task={scheduled.find((s) => s.id === selectedScheduleId) || null}
            projects={runnableProjects}
            models={modelOptions}
            modelMeta={modelMeta}
            connectors={composerConnectors}
            agentLabel={agentLabel}
            onBack={() => { setSelectedScheduleId(null); setRoute('scheduled'); }}
            onUpdate={handleUpdateSchedule}
            onDelete={async (id) => {
              await handleDeleteSchedule(id);
              setSelectedScheduleId(null);
              setRoute('scheduled');
            }}
            onPause={handlePauseSchedule}
            onResume={handleResumeSchedule}
            onRunNow={handleRunScheduleNow}
            onReviewedAutoPause={markAutoPauseReviewed}
            onStopRun={handleStopScheduleRun}
            onOpenSettings={(section) => openSettings(section)}
            onOpenRunSession={(sessionId) => openScheduleRun(sessionId)}
          />
        )}

        {route === 'artifacts' && (
          // The viewer hands a message to an artifact's chat without leaving
          // this page, and follows the reply from that chat's task (ENG-4560).
          <ConversationTranscriptsContext.Provider value={artifactTranscripts}>
          <RoutedArtifactsView
            artifacts={artifacts}
            // No artifacts yet: the gallery's examples under the empty card,
            // each opening on Home in the gallery (ENG-4923).
            starters={gallery.available ? (
              <GalleryStarters
                manifest={gallery.manifest}
                onOpen={(entry) => {
                  gallery.setPlace({ query: '', category: ALL_CATEGORIES, openId: entry.id });
                  navigate('home');
                  gallery.show('artifacts_empty');
                }}
                onOpenAll={() => {
                  gallery.setPlace({ query: '', category: ALL_CATEGORIES, openId: null });
                  navigate('home');
                  gallery.show('artifacts_empty');
                }}
              />
            ) : null}
            onArtifactChanged={handleArtifactChanged}
            onRefreshArtifacts={reloadArtifacts}
            loading={!artifactsLoaded}
            projects={runnableProjects}
            agentLabel={agentLabel}
            onAddressWithAgent={addressArtifactWithAgent}
            resolveRepairConversation={resolveArtifactRepairConversation}
            onEditDocWithAgent={editDocWithAgent}
            onOpenConversation={(id) => selectTask(id, 'artifact')}
            onOpenProject={(p) => {
              // Pin the project so ProjectsView opens directly in detail
              // (its `selectedProject` effect mirrors that into local
              // `detailProject` state on mount), then flip the route.
              if (p) setSelectedProject(p);
              setRoute('projects');
            }}
          />
          </ConversationTranscriptsContext.Provider>
        )}

        {route === 'tasks' && (
          <TasksView
            tasks={tasks}
            projects={runnableProjects}
            schedules={scheduled}
            onOpenTask={(id) => selectTask(id, 'tasks_page')}
            onOpenProject={(p) => {
              if (p) setSelectedProject(p);
              setRoute('projects');
            }}
            onOpenSchedule={(scheduleId) => {
              setSelectedScheduleId(scheduleId);
              setRoute('schedule-detail');
            }}
            onDeleteTask={handleDeleteTask}
            onMoveTaskToProject={handleOpenMoveModal}
          />
        )}


        {/* While another workspace is on screen this page is hidden, so it
            gets no picker to open over that workspace on its own. */}
        {route === 'customize' && connectorsPage(effectiveWorkspaceMode === 'cowork' ? handleStartConnectChat : undefined)}

        {/* The Skills page shows the team skills of Factory's picked project,
            while Cowork can still run it, as Factory's own views take it. */}
        {route === 'skills' && <SkillsView factoryEnabled={factoryModeEnabled} onOpenKind={factoryAvailable ? openKindPage : null} onCreateWithCowork={handleNavigateHomeWithPrefill} onTryInChat={handleNavigateHomeWithPrefill}
          skillScopeKey={codeSkillScopeKey}
          pickedProjectId={factoryPickedProjectId && canRunProjectId(factoryPickedProjectId) ? factoryPickedProjectId : null} />}
        {/* A link to Compare where it isn't offered: the operator picks every
            question's model (known from the build), or, once settings are in,
            offers none to choose from. */}
        {route === 'compare' && !showCompare && (settingsLoaded || pickerMode === 'off') && (
          <EmptyState
            title={tApp('compare.unavailableTitle')}
            description={tApp('compare.unavailableDescription')}
            action={{ label: tApp('common.newTask'), onClick: newTask, primary: true }}
          />
        )}
        {route === 'compare' && showCompare && (
          <CompareView
            models={models}
            modelMeta={modelMeta}
            // Only projects the person can run tasks in: a comparison copies
            // its source's files, and Continue moves a side into one.
            projects={runnableProjects}
            agentLabel={agentLabel}
            onOpenTask={(id) => { if (id) selectTask(id); }}
            onOpenSettings={(section) => openSettings(section)}
            open={compareOpen}
            onOpenTaken={() => setCompareOpen(null)}
            onNewComparison={() => switchToMode('compare')}
          />
        )}
        {route === 'memory' && (
          <MemoriesView key={codeSkillScopeKey} projects={runnableProjects}
            factoryInbox={factoryModeEnabled ? factoryInbox : undefined} />
        )}
        {route === 'publish' && <UtilitiesView key={codeSkillScopeKey} onRefreshArtifacts={reloadArtifacts} />}
        </div>
        </AppHeaderScope>

        {factoryAvailable && factoryInbox.load.snapshot && <WorkItemLifecycleHost key={JSON.stringify([codeSkillScopeKey, factoryInbox.load.snapshot.epoch])}
          storeKey={JSON.stringify([codeSkillScopeKey, factoryInbox.load.snapshot.epoch])} inbox={factoryInbox} showPending={factoryKeysActive} />}
        {factoryAvailable && factoryInbox.load.snapshot && <WorkItemRemindHost key={JSON.stringify([codeSkillScopeKey, factoryInbox.load.snapshot.epoch])}
          inbox={factoryInbox} />}
        {factoryKeysActive && <FactoryKeysHost key={codeSkillScopeKey} inbox={{ ...factoryListInbox, view: activeFactoryView }}
          navigationKey={factoryNavigationKey} onOpenAsk={openAsk}
          pageVisible={factorySidebarView === 'inbox'} coordinatorVisible={factorySidebarView === 'coordinator'} />}
        {/* Capture lives only in Factory, beside the keys that open it. Its
            line reads the coordinator's watch level from the Inbox snapshot. */}
        {factoryKeysActive && <InboxSnapshotProvider value={factoryInbox.load.snapshot}>
          <CaptureDialog key={'capture:' + codeSkillScopeKey} storeKey={codeSkillScopeKey} projects={runnableProjects}
            defaultProjectId={factorySourceProjectId() ?? findDefaultProject(runnableProjects)?.id ?? null}
            onOpenItem={factoryInbox.showAdded} />
        </InboxSnapshotProvider>}

        {codeModeEnabled && codeWorkspaceMounted && (
          <AppHeaderScope active={effectiveWorkspaceMode === 'code'}>
          <div
            className="workspace-mode-panel"
            hidden={effectiveWorkspaceMode !== 'code'}
            aria-hidden={effectiveWorkspaceMode !== 'code'}
          >
            <Suspense fallback={<span role="status">{i18n.t('filesPanel.loading', { ns: 'code' })}</span>}>
            <CodeView
              onDraftModelChange={setCodeDraftModel}
              active={effectiveWorkspaceMode === 'code'}
              settingsOpen={projectSettingsCovered}
              account={codeAccountUser}
              sessions={codingSessions}
              selectedId={activeCodingSessionId}
              newTask={codeNewTask}
              projectsOpen={codeProjectsOpen}
              tasksOpen={codeTasksOpen}
              tasksProjectId={codeTasksProjectId}
              connectorsOpen={codeConnectorsOpen}
              skillsOpen={codeSkillsOpen}
              defaultEngineId={settings.codingAgentEngine || DEFAULT_CODING_AGENT_ENGINE}
              defaultModel={settings.codingAgentModel || DEFAULT_CODING_AGENT_MODEL}
              onOpenUsage={() => openSettings('usage', 'usage')}
              models={codeModels}
              modelLabels={settings.modelLabels}
              modelMeta={modelMeta}
              skillScopeKey={codeSkillScopeKey}
              connections={connectors}
              onConnectionsChange={setConnectors}
              onOpenConnectors={openCodingConnectors}
              onOpenProjects={openCodingProjects}
              onOpenTasks={openCodingTasks}
              onOpenSkills={openCodingSkills}
              onOpenProjectKinds={factoryAvailable ? openProjectKinds : undefined}
              onOpenNewTask={openNewCodingTask}
              onConnectMindsHub={!ssoConnected && host.isElectron ? handleSsoSignIn : undefined}
              onSessionsChange={setCodingSessions}
              onSelectionChange={changeCodingSelection}
              onAttentionSelect={selectCodingSession}
              taskActions={codeTaskActions}
            />
            </Suspense>
          </div>
          </AppHeaderScope>
        )}

        {factoryModeEnabled && factoryMounted && (
          <AppHeaderScope active={effectiveWorkspaceMode === 'factory'}>
          <div
            className="workspace-mode-panel"
            hidden={effectiveWorkspaceMode !== 'factory'}
            aria-hidden={effectiveWorkspaceMode !== 'factory'}
          >
            {factoryRestore.failed && <div role="alert">
              {i18n.t('workspace.layoutUnavailable', { ns: 'factory' })}
              <Button size="sm" onClick={factoryRestore.retry}>{i18n.t('load.retry', { ns: 'factoryInbox' })}</Button>
            </div>}
            <FactoryWorkspace tabs={workspaceTabs} getTabEntry={id => factoryInbox.latest.find(entry => entry.item.id === id)} keysActive={factoryKeysActive} describeRoute={workspaceItems.describe}
              shown={effectiveWorkspaceMode === 'factory'} modeSwitch={sidebarCollapsedEffective ? modeSwitch : null}
              onStartWork={startFactoryWork} onOpenList={openFactoryView} onOpenSearch={() => setSearchOpen(true)} onToggleSidebar={() => sidebarPopout ? setNavPopoutOpen(value => !value) : setSidebarCollapsed(value => !value)}
              renderRoute={(location, context) => factoryCoworkPage(location.kind, context.visible) ?? <FactoryViewContent route={location} context={context} keysActive={factoryKeysActive}
                inbox={factoryListInbox} projectScope={factoryScope} storeKey={codeSkillScopeKey} serverOnline={serverOnline}
                requests={libraryRequests} loadProjects={loadLibraryProjects} models={factoryModels} modelMeta={factoryModelMeta}
                projectName={id => projects.find(project => project.id === id)?.name} startProps={startProps(location.projectId ?? (location.kind === 'start' ? factorySourceProjectId() : undefined), location.kind === 'start' ? startViewUpdate : null,
                  location.kind === 'start' ? startFocus : null)}
                onStarted={(id, agent) => workspaceItems.started(context.viewKey, id, agent)}
                canOpenCoordinator={canRunProjectId} onOpenArtifact={openFactoryArtifact}
                receipt={workspaceItems.receipts.get(location.id)} onOutcome={workspaceItems.report}
                onOpenMemories={() => navigate('memory')} />}
              terminal={terminalInFactory ? <div ref={setTerminalSlot} className="user-terminal-slot" /> : null}
            />
          </div>
          </AppHeaderScope>
        )}

        {/* Settings modal — rendered over whatever route is active */}
        {/* Mobile (ENG-990): Settings is a full page with accordion nav, not
            a modal. Gated on isMobile; desktop keeps the two-column modal. */}
        {isMobile ? (
          // Full-page master-detail surface. A fullBleed Modal (Base UI dialog)
          // brings the focus trap + restore, scroll lock, and Esc dismissal a
          // hand-rolled <div> can't; SettingsView owns its top bar (contextual
          // back / title) and scroll body. onClose closes it from the list.
          <Modal
            open={settingsOpen}
            onClose={() => setSettingsOpen(false)}
            fullBleed
            labelledBy="settings-mobile-title"
            closesForSignInTab
          >
            <SettingsView
              mobile
              factoryInbox={factoryModeEnabled ? factoryInbox : undefined}
              onClose={() => setSettingsOpen(false)}
              settings={settings} setSetting={setSetting} onSave={saveSettings}
              openedFrom={settingsOpenedFrom}
              onAppearancePreview={previewAppearance}
              theme={theme} onThemeChange={setTheme}
              skin={skin} onSkinChange={setSkin}
              customTheme={customTheme} onCustomThemeChange={setCustomTheme}
              agentLabel={agentLabel}
              orgBranding={orgBranding.branding}
              onOrgBrandingSaved={orgBranding.apply}
              onOrgBrandingDraft={setBrandingDraft}
              look={look}
              hostedMindsHub={orgControlled}
              appearanceAnchor={appearanceAnchor}
              onAppearanceAnchorShown={clearAppearanceAnchor}
              section={settingsSection}
              onSectionChange={changeSettingsSection}
              serverOnline={serverOnline}
              serverBusy={serverBusy}
              serverBusyKind={serverBusyKind}
              serverRestarting={serverRestarting}
              onStartServer={handleServerStart}
              onStopServer={handleServerStop}
              isSsoConnected={ssoConnected}
              ssoError={ssoError}
              onSsoSignIn={!ssoConnected && host.isElectron ? async () => { setSettingsOpen(false); await handleSsoSignIn(); } : undefined}
              updateState={updateState}
              onUpdateAction={handleUpdateAction}
              factoryAccountKey={codeSkillScopeKey}
              factoryKindsEntry={kindsEntry?.store === codeSkillScopeKey ? kindsEntry : null}
              factoryModels={factoryModels}
              factoryModelMeta={factoryModelMeta}
              factoryProjects={projects}
              onOpenFactoryProject={openFactoryProject}
            />
          </Modal>
        ) : (
          <Modal open={settingsOpen} onClose={() => setSettingsOpen(false)} size="lg" height="min(820px, 88vh)" labelledBy="settings-modal-title" closesForSignInTab>
            <ModalHeader
              id="settings-modal-title"
              title={tSettings('nav.title')}
              onClose={() => setSettingsOpen(false)}
              right={(
                <div className="inline-flex items-center gap-2">
                  {/* Language from any section, not only Appearance (ENG-4149). */}
                  <LanguageHeaderSelect />
                  {!ssoConnected && host.isElectron && (
                <Tooltip content={tSettings('header.signInTooltip')}>
                  <button
                    type="button"
                    onClick={async () => { setSettingsOpen(false); await handleSsoSignIn(); }}
                    className="inline-flex items-center gap-1.5 py-1 px-3 shrink-0" style={{ borderRadius: 7, border: '1px solid var(--line)', background: 'transparent', color: 'var(--ink-3)', fontFamily: 'var(--font-body)', fontSize: 12.5, cursor: 'pointer', transition: 'background var(--dur-hover) ease, color var(--dur-hover) ease, border-color var(--dur-hover) ease' }}
                    onMouseOver={(e) => { e.currentTarget.style.background = 'var(--surface-2)'; e.currentTarget.style.color = 'var(--ink)'; }}
                    onMouseOut={(e) => { e.currentTarget.style.background = 'transparent'; e.currentTarget.style.color = 'var(--ink-3)'; }}
                  >{tSettings('header.signIn')}</button>
                </Tooltip>
                  )}
                </div>
              )}
            />
            <ModalBody padding="0" style={{ overflowY: 'hidden', display: 'flex', flexDirection: 'column' }}>
              <SettingsView
                factoryInbox={factoryModeEnabled ? factoryInbox : undefined}
                settings={settings} setSetting={setSetting} onSave={saveSettings}
                openedFrom={settingsOpenedFrom}
                onAppearancePreview={previewAppearance}
                theme={theme} onThemeChange={setTheme}
                skin={skin} onSkinChange={setSkin}
                customTheme={customTheme} onCustomThemeChange={setCustomTheme}
                agentLabel={agentLabel}
                orgBranding={orgBranding.branding}
                onOrgBrandingSaved={orgBranding.apply}
                onOrgBrandingDraft={setBrandingDraft}
                look={look}
                hostedMindsHub={orgControlled}
                appearanceAnchor={appearanceAnchor}
                onAppearanceAnchorShown={clearAppearanceAnchor}
                section={settingsSection || 'agent'}
                onSectionChange={changeSettingsSection}
                serverOnline={serverOnline}
                serverBusy={serverBusy}
                serverBusyKind={serverBusyKind}
                serverRestarting={serverRestarting}
                onStartServer={handleServerStart}
                onStopServer={handleServerStop}
                isSsoConnected={ssoConnected}
                ssoError={ssoError}
                onSsoSignIn={!ssoConnected && host.isElectron ? async () => { setSettingsOpen(false); await handleSsoSignIn(); } : undefined}
                updateState={updateState}
                onUpdateAction={handleUpdateAction}
                factoryAccountKey={codeSkillScopeKey}
                factoryKindsEntry={kindsEntry?.store === codeSkillScopeKey ? kindsEntry : null}
                factoryModels={factoryModels}
                factoryModelMeta={factoryModelMeta}
                factoryProjects={projects}
                onOpenFactoryProject={openFactoryProject}
              />
            </ModalBody>
          </Modal>
        )}

        {/* Legacy 'connect' kind removed — Connect Apps and Data is now
            the canonical surface for connector management (route
            'customize'). */}
        <UserTerminalDock available={terminalAvailable(factoryAvailable, host.userTerminal)} project={terminalProject} projects={runnableProjects}
          slot={effectiveWorkspaceMode === 'factory' ? terminalSlot : undefined} />
      </AppShell>
      </div>
      <WorkspaceSearchModal factory={effectiveWorkspaceMode === 'factory'} accountKey={codeSkillScopeKey} openView={workspaceTabs.open}
        factoryModels={factoryModels} factorySnapshot={factoryInbox.load.snapshot} searchStore={factorySearch}
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        onSearch={searchEverything}
        onSelect={handleSearchSelect}
        recents={searchOpen && effectiveWorkspaceMode !== 'factory' ? searchRecents(tasks, projects) : undefined}
      />

      {sharePointModals}

      <TeamsBotModal open={teamsBotOpen} onClose={() => setTeamsBotOpen(false)} />

      <SharePointSetupModal
        open={sharePointSetupOpen}
        onClose={() => setSharePointSetupOpen(false)}
        onSaved={() => {
          setSharePointSetupOpen(false);
          fetchDatasources()
            .then((data) => setConnectors(Array.isArray(data?.connections) ? data.connections : []))
            .catch(() => setConnectors([]));
        }}
      />

      <CustomMcpConnectModal
        open={customMcpOpen}
        onClose={() => setCustomMcpOpen(false)}
        onConnected={() => {
          fetchDatasources()
            .then((data) => setConnectors(Array.isArray(data?.connections) ? data.connections : []))
            .catch(() => setConnectors([]));
        }}
      />

      <ConnectorPicker
        open={connectorPickerOpen}
        onClose={() => { connectKnownRef.current = null; setConnectorPickerOpen(false); }}
        onPick={handleConnectorPicked}
        // Cloud: the directory also lists connectors only the desktop app can
        // run. Picking one closes the directory and offers the download rather
        // than opening a connect form that couldn't work here.
        onDesktopOnly={(c, { customMatch = null, canBuild = false } = {}) => {
          setConnectorPickerOpen(false);
          const label = c?.label || tApp('connect.thisConnector');
          setComingSoonOffer(desktopOnlyOffer({
            connector: c, customMatch, canBuild,
            connect: (connector) => { void handleConnectorPicked(connector); },
            build: buildCustomConnector,
          }));
          setComingSoonConnectorId(c?.id || null);
          setComingSoonFeature(label);
        }}
        onAddMcpUrl={() => {
          setConnectorPickerOpen(false);
          setCustomMcpOpen(true);
        }}
        onBuildCustom={(query) => {
          setConnectorPickerOpen(false);
          buildCustomConnector(query);
        }}
      />

      {/* Code from the mode switch on the web: Code runs in the desktop app. */}
      <DesktopOfferModal
        feature={codeOfferOpen ? 'code_mode' : null}
        entry="mode_switch"
        onClose={() => setCodeOfferOpen(false)}
      />

      <ThemeModal
        open={themeModalOpen}
        onClose={() => setThemeModalOpen(false)}
        theme={theme}
        onThemeChange={setTheme}
        skin={skin}
        onSkinChange={setSkin}
        orgLocks={look.lockedByOrg}
      />

      <ComingSoonModal
        feature={comingSoonFeature}
        offer={comingSoonOffer}
        connectorId={comingSoonConnectorId}
        onClose={() => { setComingSoonFeature(null); setComingSoonOffer(null); setComingSoonConnectorId(null); }}
      />

      {!host.isWeb && (
      <ServerOfflineHelpModal
        open={serverHelpOpen}
        onClose={() => setServerHelpOpen(false)}
        serverOnline={serverOnline}
        serverBusy={serverBusy}
        serverBusyKind={serverBusyKind}
        serverRestarting={serverRestarting}
        agentLabel={agentLabel}
        onStart={handleServerStart}
        onStop={handleServerStop}
      />
      )}

      {/* ENG-5836: with no call up, what the voice side did lately (and what Anton told the person) stays in sight. */}
      {voiceCall.phase === 'idle' && voiceFeed.recent.length > 0 && (
        <div className="voice-call-slot voice-call-slot--feed"><VoiceFeed standalone cards={voiceFeed.recent} agentLabel={agentLabel} /></div>
      )}
      {!dockVoiceCall && !callInTaskOnPhone && voiceCardHere && <VoiceCallWindow call={voiceCall} agentLabel={agentLabel} activity={voiceActivity} detail={callDetail} detailRead={callDetailRead} feed={callFeed} />}
      {/* Narrow, or off Home and Projects: the browser floats over the page. */}
      {offTaskPane && !dockOffTask && offTaskPane}

      <ConfirmModal
        open={pendingDisconnect != null}
        {...(pendingDisconnect && disconnectPrompt(
          connectors.find((c) => c.engine === pendingDisconnect.engine && c.name === pendingDisconnect.name) || pendingDisconnect,
        ))}
        busyLabel={tApp('disconnect.busy')}
        busy={disconnectBusy}
        error={disconnectError}
        onClose={() => { setPendingDisconnect(null); setDisconnectError(''); }}
        onConfirm={() => performDisconnect(pendingDisconnect)}
      />

      <ConfirmModal
        open={pendingDeleteTaskIds.length > 0}
        title={pendingDeleteTaskIds.length > 1 ? tApp('deleteTasks.title', { count: pendingDeleteTaskIds.length }) : tApp('deleteTask.title')}
        message={pendingDeleteTaskIds.length > 1 ? tApp('deleteTasks.message') : tApp('deleteTask.message')}
        note={pendingDeleteNotes.length > 0 ? (
          <div className="grid gap-3">
            {pendingDeleteNotes.map(([id, check]) => (
              <div key={id} className="grid gap-1">
                {pendingDeleteTaskIds.length > 1 && <div className="font-medium">{tasks.find((t) => t.id === id)?.title}</div>}
                <DeleteTaskWork check={check} />
              </div>
            ))}
          </div>
        ) : null}
        confirmLabel={tApp('common.delete')}
        destructive
        confirmDisabled={pendingDeleteWork?.key === pendingDeleteTaskIds.join('\n') && Object.values(pendingDeleteWork.checks).some((check) => check === null)}
        onClose={() => { setPendingDeleteTaskIds([]); setPendingDeleteWork(null); }}
        onConfirm={async () => {
          const ids = pendingDeleteTaskIds;
          // Each removal compares the worktree with the work this prompt named for that task.
          const checks = pendingDeleteWork?.key === ids.join('\n') ? pendingDeleteWork.checks : {};
          setPendingDeleteTaskIds([]);
          setPendingDeleteWork(null);
          // Each delete keeps its own recovery: a refused one puts its row
          // back and says so, without holding up the others.
          await Promise.allSettled(ids.map((id) => performDeleteTask(id, checks[id], alsoDeletingWith(ids, id))));
        }}
      />

      <ConfirmModal
        open={pendingDeleteTurn != null}
        title={tApp('deleteTurn.title')}
        message={tApp('deleteTurn.message', { agent: agentLabel })}
        confirmLabel={tApp('common.delete')}
        destructive
        onClose={() => setPendingDeleteTurn(null)}
        onConfirm={async () => {
          const payload = pendingDeleteTurn;
          setPendingDeleteTurn(null);
          if (payload?.localRow) await deleteLocalRow(payload.taskId, payload.localRow);
          else if (payload) await performDeleteTurn(payload.taskId, payload.messageId);
        }}
      />

      <ConfirmModal
        open={pendingDeleteProject != null}
        title={tApp('deleteProject.title', { name: projectLabel(pendingDeleteProject) })}
        message={
          pendingDeleteProject?.capabilities?.directoryIsExternal
            ? tApp('deleteProject.messageExternal', { path: pendingDeleteProject?.path || '' })
            : deleteImpactMembers.length > 0
              ? tApp('deleteProject.messageShared')
              : tApp('deleteProject.message')
        }
        // Other members' work in it is given back to them unless the owner
        // chooses to delete it too (ENG-4943).
        note={pendingDeleteProject ? (
          <>
            {deleteStopsCoordinator && <p>{tApp('deleteProject.coordinatorStops')}</p>}
            <ProjectDeleteImpactNote
              members={deleteImpactMembers}
              choice={deleteOthersWork}
              onChoiceChange={setDeleteOthersWork}
            />
          </>
        ) : null}
        confirmLabel={tApp('deleteProject.confirm')}
        destructive
        onClose={() => setPendingDeleteProject(null)}
        onConfirm={async () => {
          const p = pendingDeleteProject;
          setPendingDeleteProject(null);
          await performDeleteProject(p, { othersWork: deleteOthersWork });
        }}
      />

      <MoveToProjectModal
        open={moveModalTasks.length > 0}
        tasks={moveModalTasks}
        projects={runnableProjects}
        onClose={() => setMoveModalTasks([])}
        onConfirm={handleConfirmMove}
      />

      {/* Shown when picking/attaching Google Drive files with no
          google_drive connection yet — see useGoogleDrivePicker. */}
      <ConfirmModal
        open={!!driveConnectPrompt}
        title={tApp('drive.connectTitle')}
        message={tApp('drive.connectMessage')}
        confirmLabel={tApp('common.connect')}
        onConfirm={confirmDriveConnect}
        onClose={cancelDriveConnect}
      />

      {/* Shown when picking/attaching Google Drive files and more than
          one google_drive connection exists — see useGoogleDrivePicker. */}
      <Modal
        open={!!driveAccountChoice}
        onClose={cancelDriveAccountChoice}
        size="sm"
        labelledBy="gdrive-account-picker-title"
      >
        <ModalHeader
          id="gdrive-account-picker-title"
          title={tApp('drive.chooseAccountTitle')}
          subtitle={tApp('drive.chooseAccountSubtitle')}
          onClose={cancelDriveAccountChoice}
        />
        <ModalBody>
          <div className="flex flex-col gap-1.5">
            {(driveAccountChoice?.connections || []).map((c) => (
              <button
                key={c.name}
                type="button"
                onClick={() => resolveDriveAccountChoice(c)}
                className="flex items-center gap-2.5 py-2.5 px-3" style={{ borderRadius: 8, border: '1px solid var(--line)', background: 'var(--surface)', color: 'var(--ink)', fontFamily: 'var(--font-body)', fontSize: 13.5, cursor: 'pointer', textAlign: 'left', transition: 'background var(--dur-hover) ease' }}
                onMouseOver={(e) => { e.currentTarget.style.background = 'var(--surface-2)'; }}
                onMouseOut={(e) => { e.currentTarget.style.background = 'var(--surface)'; }}
              >
                <span className="text-ink-3 shrink-0" style={{ display: 'inline-flex' }}>{Ico.googleDrive(16)}</span>
                <span>{c.display_name || c.name}</span>
              </button>
            ))}
          </div>
        </ModalBody>
      </Modal>

      {/* Composer "+" → "Add pages from Notion" — see useNotionPagePicker. */}
      <ConfirmModal
        open={!!notionConnectPrompt}
        title={tApp('notion.connectTitle')}
        message={tApp('notion.connectMessage')}
        confirmLabel={tApp('common.connect')}
        onConfirm={confirmNotionConnect}
        onClose={cancelNotionConnect}
      />
      <NotionPagePickerModal
        open={!!notionPicker}
        connections={notionPicker?.connections}
        onClose={cancelNotionPicker}
        onConfirm={resolveNotionPicker}
      />

      {/* OTA update curtain, up while an update downloads and the UI reloads. */}
      {updateCurtainUp && (
        <Takeover
          mode="cover"
          titleSize="sm"
          title={updateState.applying === 'downloading'
            ? (updateState.version
                ? tApp('update.updatingTo', { version: updateState.version })
                : tApp('update.updating'))
            : tApp('update.almostThere')}
          progress={{ kind: 'indeterminate' }}
        />
      )}
    </div>
    </AppHeaderProvider>
    </DockedPanelsProvider>
  );

  // Hand the shell + nav state + URL→state handlers to the router; CoworkLayout
  // renders `shell` and the route elements consume the handlers.
  const coworkValue = {
    shell,
    route,
    activeTaskId,
    // Bridge mirrors the selected detail entity into the URL. Prefer the stable
    // id; fall back to name for projects that predate ids.
    selectedProjectId: selectedProject?.id || selectedProject?.name || null,
    selectedScheduleId,
    enterHome,
    enterRoute,
    openConversation,
    enterProjectDetail,
    enterScheduleDetail,
  };

  return (
    <HubUsageContext.Provider value={hubUsageCtx}>
      <ModelPickerContext.Provider value={modelPickerCtx}>
        <LiveAppAvailabilityWatcher accountScope={codeSkillScopeKey} />
        <OriginChatContext.Provider value={originChat}>
          <OrgBrandingNameContext.Provider value={savedOrgBranding?.orgName ?? null}>
            <VoiceCallContext.Provider value={voiceCallCtx}>
              <UnifiedProjectsContext.Provider value={projectMergeContext}>
                <CoworkProvider value={coworkValue}>
                  <FactoryProjectSettingsProvider
                    suspended={projectSettingsCovered}
                    workspace={effectiveWorkspaceMode}
                    connections={connectors}
                    defaultEngineId={settings.codingAgentEngine || DEFAULT_CODING_AGENT_ENGINE}
                    defaultModel={settings.codingAgentModel || DEFAULT_CODING_AGENT_MODEL}
                    models={mindsModels}
                    modelMeta={modelMeta}
                    skillScopeKey={codeSkillScopeKey}
                    onOpenBackendSettings={openBackendSettings}
                    onOpenConnectors={openFactoryConnectors}
                    onOpenSkills={openFactorySkills}
                    onOpenProjectKinds={factoryAvailable ? openProjectKinds : undefined}
                    onShowFactory={showFactoryForSkill}
                  >
                    <AgentResumeProvider scope={codeSkillScopeKey}>
                      {/* Factory's signed-out lines offer Cowork's own sign-in. */}
                      <FactorySignInProvider signIn={host.isElectron ? handleSsoSignIn : undefined}>
                        <HarnessAccountProvider session={accountSessionRead} factoryAccount={factoryAccount}
                          route={serverOnline ? antonRoute : 'unknown'}>
                          <CoworkRouterProvider router={routerRef.current} />
                        </HarnessAccountProvider>
                      </FactorySignInProvider>
                    </AgentResumeProvider>
                  </FactoryProjectSettingsProvider>
                </CoworkProvider>
              </UnifiedProjectsContext.Provider>
            </VoiceCallContext.Provider>
          </OrgBrandingNameContext.Provider>
        </OriginChatContext.Provider>
      </ModelPickerContext.Provider>
    </HubUsageContext.Provider>
  );
}
