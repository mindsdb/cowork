import {
  COORDINATOR_PREPARE_LINE, COORDINATOR_SUGGEST_LINE, coordinatorLine, FACTORY_MAIL_DELIVERY_TEXT, KEEP_PLANNING_LINE, PLAN_APPROVED_LINE,
  SIGN_OFF_LINE, SKILL_STEP_LINE,
} from './factory-send-queue';
import { INACTIVE_SESSION_STATES } from '../renderer/cowork/factory/inbox/inboxModel';
import type { CloseCheck as WorkItemCloseCheck } from '../renderer/cowork/factory/inbox/workItemLifecycle';
import type { LifecycleOperation } from '../renderer/cowork/factory/inbox/workItemLifecycleJournal';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { MAX_INPUT_SPANS, type WindowSpan } from './factory-input';
import {
  AUTO_START_HOLDS, MEMORY_CHANGE_SCOPES, RULE_KINDS, RULE_SCOPES, WORK_ITEM_CHANGE_ACTIONS, type AskAnswer, type AskOption, type AskQuestion,
  type ChangeAnswer, type PlanAnswer, type QuestionReply, type RuleItem, type MemoryChange, type MemoryChangeScope, type WorkItemChange,
} from '../renderer/cowork/factory/asks/types';
import { CHANGE_REFUSAL_KEYS, changeRefusalText } from '../renderer/cowork/factory/asks/changeCard';
import { refusalText as libraryFolderRefusalText } from '../renderer/cowork/factory/projectSettings/libraryFolder';
import { planRestartingLine } from '../renderer/cowork/factory/agent/agentPage';
import inboxWords from './i18n/locales/en/factoryInbox.json';
import english from './i18n/locales/en/factory.json';
import packageJson from '../../package.json';
import { UI_LOCALE_HEADER } from './i18n/locales';
import { readSubmitVectors, SUBMIT_VECTORS_FILE } from '../../tests/helpers/claudeSubmitVectors';
import {
  MAKE_TEST_VENV, pairedSidecarEnvironment, setup as setUpPairedSidecarEnvironment,
} from '../../tests/paired-sidecar-environment';
import { promptDigest, submittedText } from './claude-submit-text';
import { describe, expect, expectTypeOf, inject, it, vi } from 'vitest';

vi.mock('../main/server-process', () => ({ getServerOrigin: () => null, activeStoreRoot: () => null }));
import { prepareBody, type PrepareRequest } from '../main/factory/worktrees';
import { sidecarTakesConfigDir } from '../main/factory/launch-client';
import { CLAUDE_TRUST_ROOT_REFUSALS, START_AGAIN_INTENTS, type ClaudeTrustReading, type LaunchAnswer } from './factory-launch';
import { CLAUDE_AUTO_MODE_MINIMUM, claudeLacksAutoMode } from './factory-permission';
import { startLineForHarness } from './factory-start-line';
import { SHORT_WORK_ITEM_ID_CHARS, shortWorkItemId, WORK_ITEM_ID_PATTERN } from './factory-worktree';
import {
  ANTON_UNCHECKED_MODES, antonApprovalGap, ASK_REOPEN_REASONS, AUTO_DECISIONS, isHookPlan, parseAntonWriteApproval, parseAskAgentFolder,
  parseAskPermission, parseAskProposal, parseAutoAnswer, parseDraftPr, parsePlanPicks, parseReportWritten, type DraftPrAnswer, type FactoryAnswerBody, type FactoryAsk,
  type HandoffDecision, type ProposalSuggestion, NEXT_STAGE_PICK_FIELDS, SIGN_OFF_GOES_ON, SIGN_OFF_THEN_FIELDS, type NextStagePick, type SignOffThen,
} from '../renderer/cowork/factory/asks/types';
import type { BranchCreateBody } from '../main/factory/branch';
import { MAIL_BADGES, parseAnswerHistory, type AnswerHistoryPage, type ReplyWait } from '../renderer/cowork/factory/inbox/inboxModel';
import { keptAnswersValid } from '../renderer/cowork/factory/asks/keptAnswers';
import { flowFor } from '../renderer/cowork/factory/flow';
import { BRANCH_BLOCKED_ERRORS, BRANCH_CHECK_STATES, BRANCH_CREATE_STATES, makesBranch } from './factory-branch';
import { MalformedBody } from '../renderer/cowork/factory/health/parseHelpers';
import { type LearnedRemoval, parseRepositoryMemory } from '../renderer/cowork/lib/repositoryMemory';
import {
  ASK_ID_MAX_CHARS,
  CODEX_HOME_MAX_CHARS,
  CODEX_PERMISSION_TOOL,
  CODEX_QUESTION_TOOL,
  CLAUDE_QUESTION_TOOL,
  COWORK_MCP_SERVER,
  COWORK_SESSION_FOLDER_ENV,
  COWORK_WRITE_TOOLS,
  LINEAR_ANSWER_REFUSALS,
  LINEAR_CHANGE_LABELS,
  LINEAR_DECISIONS,
  LINEAR_DESCRIPTION_MAX_CHARS,
  LINEAR_TITLE_MAX_CHARS,
  LINEAR_WRITE_KINDS,
  BRANCH_COMPARE_ERRORS,
  CLAUDE_EFFORT_LEVELS,
  CLAUDE_MODEL_ALIASES,
  isOneOf,
  CODEX_EFFORT_LEVELS,
  CODEX_START_EFFORTS,
  PROPOSAL_LAUNCH_MODES,
  START_HARNESSES,
  type StartHarness,
  ENGINE_EFFORT_PATTERN,
  FACTORY_WORK_ITEMS_PATH,
  FACTORY_REPOSITORY_FACT_REMOVE_PATH,
  FACTORY_REPOSITORY_MEMORY_PATH,
  FACTORY_SIGNED_IN_ACCOUNT_REQUIRED,
  FACTORY_ASSERTION_REQUIRED,
  FACTORY_SIGNED_IN_ROUTES,
  type FactorySignedInRoute,
  FACTORY_SEARCH_PATH,
  FACTORY_SEARCH_TYPES,
  type FactorySearchHit,
  FACTORY_KIND_OF_WORK_PATH,
  FACTORY_START_PREFILL_PATH,
  FACTORY_DEFAULT_PICKS_PATH,
  FACTORY_MEMORY_FOLDER_PATH,
  FACTORY_SKILL_DEPENDENCIES_PATH, FACTORY_SESSION_SKILLS_PATH, FACTORY_SESSION_SKILL_FILES_PATH, PROJECT_SKILLS_OFF_HEADER,
  AUTO_SIGN_OFF_AGENTS, FACTORY_KIND_STAGES_PATH, KIND_LOCKS, KIND_VERSION_APPLIES, KIND_VERSION_FORMS, STAGE_LOCKS, STAGE_SKILL_LOCKS,
  STAGE_SKILL_STATES, STAGE_STEP_LABEL_MAX, STEPS_BELOW, type FactoryKindStages, type KindStage, type KindStages,
  type KindStageStep, type KindStageWrite, type KindVersion, type StageSkill,
  FACTORY_STANDARD_PATH,
  FACTORY_STANDARDS_PATH,
  MEMORY_FOLDER_REFUSALS,
  STANDARD_KINDS,
  STANDARD_MAX_BYTES,
  STANDARD_SOURCE_MAX_CHARS,
  STANDARD_SOURCES,
  STANDARDS_FOLDER_UNUSABLE,
  factoryStandardPath,
  type MemoryFolderRefusal,
  type MemoryFolders,
  type MemoryFolderWrite,
  type Standard,
  type StandardSource,
  type StandardTooLargeDetail,
  type StandardWrite,
  type FactorySkillPreview,
  DEFAULT_FAMILY,
  DEFAULT_PICK_FAMILIES,
  harnessOffers,
  type DefaultPickRow,
  type KindPickRow,
  PREFILL_SOURCES,
  type StartPrefill,
  MEMORY_LEVELS,
  MAX_HOOK_BYTES,
  type MemoryLevel,
  WORK_KINDS,
  type FactoryFirstStart,
  type FactoryStartPick,
  type FactoryStartRequest,
  type WorkItemMode,
  type FactoryStartReceipt,
  type FactoryProposalAnswer,
  type CoordinatorProposalLink,
  type FactoryCoordinator,
  type FactoryCoordinatorSession,
  type FactoryModelMenu,
  type FactoryModelMenuEntry,
  type WorkItemSuggestion,
  type StartSignOff,
  type FactoryWorkSettings,
  FACTORY_WORK_SETTINGS_PATH,
  WORK_ITEM_MODES,
  type FactoryCoordinatorStartReceipt,
  type FactoryCoordinatorStartRequest,
  type AgentWorkItem,
  type FirstAgent,
  type SessionState,
  COORDINATOR_RUNNING,
  REPOSITORY_NOT_CLONED,
  SHOWN_TICKET_REFS_MAX,
  START_MODE_CHANGED,
  TICKET_REF_RESULTS,
  TICKETS_UNLINKED,
  type UnlinkedTicket,
  FIRST_AGENTS,
  firstAgentFor,
  PR_FIX_REFUSALS,
  type SourceLink,
  type TodoCapture,
  type WorkItemComment,
  FACTORY_TODOS_PATH,
  TODO_NOTE_REFUSALS,
  TODO_REFUSALS,
  TODO_TEXT_MAX,
  TODO_TICKET_REF,
  TODO_TICKET_REFS_MAX,
  TODO_TITLE_MAX,
  WORK_ITEM_COMMENT_MAX,
  FACTORY_WORK_ITEM_COMMENTS_PATH,
  SESSION_STATES,
  FACTORY_COORDINATOR_PATH, FACTORY_COORDINATOR_LIFECYCLE_PATH, KNOWN_EXIT_HEADER, REPLACED_SESSION_HEADER,
  FACTORY_MODEL_MENU_PATH,
  SUGGESTION_DEPTHS,
  FACTORY_BACKUP_SUFFIX,
  FACTORY_BACKUP_TEMP_SUFFIX,
  FACTORY_NOTIFIER_CURSOR_PATH,
  FACTORY_LIBRARY_ATTACHMENT_PATH,
  FACTORY_LIBRARY_PAGES_PATH,
  LIBRARY_MAX_TITLE_CHARS,
  FACTORY_NEWER_REFUSAL,
  LIBRARY_MAX_BODY_BYTES,
  LIBRARY_MAX_FILE_BYTES,
  REPORT_WRITTEN_KIND,
  FACTORY_REDIRECTS_PATH,
  CLAUDE_CODE_INBOX_ANSWERS_VERSION,
  PLAN_NOTE_MAX_CHARS,
  ANSWER_REFUSALS,
  ANSWER_SOURCE_HEADER,
  ANSWER_SOURCE_INBOX,
  ANTON_INSTALLED_HEADER,
  ANTON_PROBLEM_HEADER,
  ANTON_PROBLEMS,
  ANTON_REOPEN_REASONS,
  ANTON_REQUIRED_HEADER,
  ANTON_START_UNCONFIRMED,
  ASK_MORE_TIME_PATH,
  FACTORY_ANSWERS_PATH,
  ASK_USER_EXTENDED_EVENT,
  MORE_TIME_SECONDS,
  ENGINE_RECORDS_DELETED,
  ANSWERED_ON_PAGE_REASON,
  ENGINE_WITHDRAWALS,
  KEPT_ACTIONS,
  KEPT_CUTS,
  KEPT_SHOWS,
  type KeptAnswerItem,
  FINAL_HANDOFF_WITHDRAWAL,
  ERROR_CODE_HEADER,
  ERROR_FOLDER_HEADER,
  ERROR_SKILL_HEADER,
  ERROR_SKILL_LAYER_HEADER,
  ERROR_SKILL_SOURCE_HEADER,
  EXTRA_FOLDER_MAX_CHARS,
  EXTRA_FOLDER_REFUSAL_CODES,
  EXTRA_FOLDERS_MAX,
  READ_FOLDERS_MAX,
  FACTORY_PROJECT_EXTRA_FOLDERS_PATH,
  FACTORY_PROJECT_SHARED_CONTEXT_PATH,
  type ExtraFolderRefusalDetail,
  type ExtraFolders,
  type ExtraFoldersWrite,
  type ProjectSharedContext,
  type ProjectSharedContextWrite,
  type GoCheckPick,
  EVENT_SOURCES,
  CODE_FIRST_FLOW_AGENTS,
  DETACHED_FLOW_AGENTS,
  FACTORY_SUB_SESSIONS_PATH,
  PARENT_FOLDERS,
  SESSION_SUB_SESSION_PATH,
  SESSION_SUB_SESSION_REPORT_PATH,
  SIDECAR_LINE_BOXES,
  SUB_SESSION_MAX_DEPTH,
  SUB_SESSION_PASSAGE_MAX_CHARS,
  SUB_SESSION_PASSAGE_SOURCES,
  SUB_SESSION_REFUSALS,
  type SubSessionLaunch,
  type SubSessionLink,
  type SubSessionOpening,
  type SubSessionStartReceipt,
  type SubSessionStartRequest,
  ENGINE_PERMISSION_MODES,
  FLOW_AGENTS,
  NO_CODE_FLOW_AGENTS,
  GO_CHECK_BUDGET_SECONDS,
  GO_CHECK_PATH,
  GO_CHECK_TIMEOUT_SECONDS,
  GO_REFUSALS,
  START_REFUSALS,
  HOSTED_TAB_EXIT_PATH,
  HOSTED_TAB_PATH,
  HOSTED_TAB_RELAUNCH_PATH,
  HOSTED_TAB_REOPEN_PATH,
  HOSTED_TABS_RESTORABLE_PATH,
  NEWEST_LAUNCH_SEQ_HEADER,
  RELAUNCH_INTENTS,
  RELAUNCH_REFUSALS,
  REFUSED_SKILL_LAYERS,
  type RefusedSkill,
  type RefusedSkillLayer,
  type ClaudeEffortLevel,
  type CodexEffortLevel,
  type HostedHarness,
  type ClaudeRelaunchAnswer,
  type CodexRelaunchAnswer,
  type GoCheckRequest,
  type HostedTabSpawned,
  HOSTED_HARNESSES,
  CODEX_CONVERSATION_ID_PATTERN,
  CODEX_START_LINE_SHELL,
  type PermissionModeFlag,
  type RelaunchAnswer,
  type RelaunchRequest,
  type RestorableTab,
  type RestorableTabs,
  LAUNCH_FAILED_PATH,
  LAUNCH_SEQ_HEADER,
  LAUNCH_FAILED_REASONS,
  MCP_TOKEN_KEY,
  MODEL_ID_PATTERN,
  OTLP_PATH,
  PERMISSION_MODE_FLAGS, PLAN_RESTART_UNAVAILABLE, AUTO_DECLINED, HELD_PLAN_GO_MODES, START_DRAFT_SIGN_OFF_REFUSALS,
  FINDINGS_WRITE_REFUSAL,
  PLUGIN_SKILL_NAME_PATTERN,
  PLUGIN_SKILLS_MAX,
  PLUGIN_SKILL_FILES_MAX,
  PLUGIN_SKILL_FILE_PATH_MAX,
  pluginSkillFilePathKey,
  pluginSkillFilePathRefusal,
  pluginSkillFilesRefusal,
  pluginSkillRefusal,
  type PluginSkill,
  type PluginSkillFile,
  type PluginSkillFileRefusal,
  FACTORY_RECORDS_PATH,
  ORGS_FOLDER,
  PENDING_RECORDS_DELETE_MARKER,
  QUARANTINE_PREFIX,
  PROCESS_QUARANTINE_BUCKET_ENV,
  RECORDS_DELETE_CLEANUP_FAILED,
  RECORDS_DELETE_REFUSAL_STATUS,
  RECORDS_DELETE_REFUSALS,
  RESTORE_MARKER_SUFFIX,
  RESTORE_TEMP_SUFFIX,
  SET_ASIDE_SUFFIX,
  SQLITE_COMPANION_SUFFIXES,
  SESSION_CLOSE_CHECK_PATH,
  SESSION_RECORDS_PATH,
  SESSION_CLOSE_KEEP_PATH,
  SESSION_END_PATH,
  SESSION_EVENT_KINDS, SESSION_EVENTS_DEFAULT_LIMIT, SESSION_EVENTS_MAX_LIMIT, SESSION_EVENTS_PATH, TURN_OPENERS, PROMPT_SPAN_ORIGINS,
  type CompactedData, type ConversationStartedData, type PromptSpan, type SessionEvent, type SessionEventCutField,
  type SessionEventsPage, type ToolUsedData, type TurnEndedData, type TurnStartedData,
  SESSION_PICKS_EFFORT_REQUIRED, SESSION_PICKS_LOCKED, SESSION_PICKS_PATH, type SessionPicks, type SessionPicksWrite,
  SESSION_ID_PATTERN,
  SESSION_WORKTREE_FILE_PATH,
  WORKTREE_FILE_NOT_FOUND,
  sessionWorktreeFilePath,
  SESSION_TOKENS_FILE,
  STORE_CODING_FOLDER,
  TELEMETRY_CHOICES,
  STOP_NOW_PATH, STOP_ALL_NOW_PATH, STOP_READY_PATH, STOP_OBSERVATION_PATH, STOP_SESSION_ID_MAX_CHARS,
  STOP_HARNESSES, STOP_HOWS, STOP_OBSERVATION_OUTCOMES, STOP_OBSERVATION_REASONS, WRAP_UP_TEXT,
  type StopAllRequest, type StopObservation, type StopRequest,
  AGENT_VIEW_PATH, AGENT_VIEW_SCREEN_DIALOGS, AGENT_VIEW_SCREEN_TOOL_MAX_CHARS, AGENT_VIEW_SESSIONS_MAX, AGENT_VIEW_STATUSES,
  AGENT_VIEW_WAITING_FOR_MAX_CHARS,
  factoryRedirectsPath,
  keptUpdatePage,
  LIBRARY_PAGE_ID_PATTERN,
  pendingRecordsDeleteJson,
  restoreMarkerJson,
  type GoCheckAnswer,
  type HostedTabExit,
  type CodeFirstFlowAgent,
  type FlowAgent,
  type NoCodeFlowAgent,
  FACTORY_TRAY_PATH, FACTORY_TRAY_NOTES_PATH, FACTORY_TRAY_NOTE_PATH, FACTORY_TRAY_SEND_PATH, FACTORY_TRAY_SENDS_PATH,
  FACTORY_TRAY_DELIVERY_PATH, FACTORY_TRAY_RESOLVE_PATH, FACTORY_TRAY_TAKE_BACK_PATH, TRAY_TYPED_MAX_CHARS, TRAY_NOTE_MAX_CHARS,
  TRAY_SEND_MAX_NOTES, TRAY_LINE_MAX, TRAY_SEND_STATES, TRAY_REOPENABLE_REASONS, TRAY_REOPENABLE_KEPT, TRAY_OPEN_STATES, TRAY_REASONS, TRAY_DELIVERY_RESULTS, TRAY_DELIVERED, TRAY_PART_KINDS,
  TRAY_QUEUED_REASONS, TRAY_REFUSALS, TRAY_WRITER_HARNESSES, TRAY_RECENT_PROMPTS, DIALOG_PROMPT_GRACE_SECONDS,
  TRAY_DRAIN_MARGIN_SECONDS, TRAY_SENDING_TIMEOUT_SECONDS, TRAY_SCREEN_BOXES, TRAY_SCREEN_TURNS, TRAY_TAKE_BACK_EVIDENCE, type TrayNoteList,
  type TrayWriter, type TraySendRequest, type TrayScreenRead, type TrayScreenTurn, type TrayThreadReply,
  type TrayReturned, trayNotePath, trayDeliveryPath, trayResolvePath, trayTakeBackPath,
  type TrayPrompt, type TraySentPassage, type TraySendAnswer, type TraySendRow, type TraySendChangedData, type TrayDelivery,
  type TrayAnchor, type TrayNote, type TrayNoteCreate, type TrayPart, type TraySendList, type TraySendNote, type TrayStaleNotes,
  FACTORY_TRAY_RELEASE_PATH, FACTORY_TRAY_SEND_NOTES_PATH, TRAY_HOLD_REASONS, TRAY_REMOVED_REASONS, trayReleasePath,
  traySendNotesPath, type TraySendRowNote, type TrayRelease, type TrayNoteEdit, type TrayNotesEdit,
  FACTORY_QUEUED_SENDS_PATH, FACTORY_SEND_RECORDS_PATH, FACTORY_SEND_RECORD_PATH, SEND_BOXES, SEND_RECORD_ID_PATTERN,
  SEND_RECORD_REASONS, SEND_RECORD_REFUSALS, SEND_RECORD_STATES, SEND_RECORD_TEXT_MAX_CHARS, sendRecordPath,
  FACTORY_SEND_RECORD_TAKEN_PATH, TRAY_RELEASE_ATTEMPT_ID_PATTERN, SEND_QUEUE_ROUTES, sendRecordTakenPath,
  FACTORY_TRAY_ANTON_RESPONSE_PATH, FACTORY_TRAY_ATTEMPT_HEADER, FACTORY_TRAY_PREVIEW_PATH, FACTORY_TRAY_COORDINATOR_PATH, trayCoordinatorPath, TRAY_CODEX_ENGINE_MAX_CHARS, TRAY_CODEX_TAB_MAX_CHARS,
  TRAY_CODEX_TAB_PROMPT_MAX_BYTES, FACTORY_TRAY_RETRY_PATH, trayRetryPath, type TrayRetry, FACTORY_TRAY_REOPEN_PATH, trayReopenPath, TRAY_REOPEN_GOS, TRAY_REOPEN_OFFS,
  type TrayReopen, type TrayReopenGoAnswer, type TrayReopenRequest, type TrayReopenAnswer, type TrayRetryNote, TRAY_RETRY_STATES, TRAY_ATTENTION_REASONS, TRAY_SUBMIT_CHECK_SECONDS,
  TRAY_QUEUED_CHECK_SECONDS, FACTORY_SEND_RECORD_RESOLVE_PATH, sendRecordResolvePath, SEND_RECORD_WRITE_STATES,
  SEND_RECORD_RETRY_STATES, SEND_RECORD_TEXT_STATES, SEND_RECORD_ATTENTION_REASONS, type SendRecordChangedData,
  SEND_RECORD_AFTER_STATES,
  type QueuedSends, type SendRecordAnswer, type SendRecordList, type SendRecordRow, type SendRecordWrite,
  type SessionCloseEnd,
  type SessionEndRequest,
  type AgentViewRequest,
  COWORK_TOOLS, SIDELOAD_PATH, type AgentLatestPage, type SideloadAnswer,
  FACTORY_PROJECT_LIBRARY_FOLDER_PATH, FACTORY_PROJECT_LIBRARY_FOLDER_LISTING_PATH, FACTORY_PROJECT_LIBRARY_FOLDER_PLAN_PATH,
  LIBRARY_FOLDER_FILE_LIMIT, LIBRARY_FOLDER_IMAGE_LIMIT, LIBRARY_FOLDER_WALK_ENTRY_LIMIT, LIBRARY_FOLDER_LIMITS, LIBRARY_FOLDER_REFUSALS, PROJECT_PAGE_KINDS,
  LIBRARY_FOLDER_CLASH_KINDS, LIBRARY_FOLDER_RUN_KINDS, LIBRARY_FOLDER_RUN_PHASES, LIBRARY_SKIP_REASONS, LIBRARY_SKIPPED_FILES_LIMIT,
  type LibraryFolderClashKind, type LibraryFolderRefusal, type LibraryFolderRefused, type LibraryFolderRun, type SkippedFile,
  type ProjectLibraryFolder, type ProjectLibraryFolderListing, type ProjectLibraryFolderSave,
  type ProjectLibraryFolderPlan, type ProjectLibraryFolderPlanRequest, type ProjectPageFile, type ProjectPageFileOffer,
  type ProjectPageHandOver,
  WORKTREES_FOLDER_REFUSALS,
  FACTORY_INBOX_IN_VIEW_PATH, FACTORY_WORK_ITEM_READ_PATH, FACTORY_WORK_ITEM_SNOOZE_PATH, INBOX_NEW_LINE_CODES,
  type InboxInViewReport, type InboxNewLineParams, type UnreadEntry, type WorkItemReadRequest, type WorkItemSnoozeRequest,
  type AnsweredPick, type AnswerHistoryQuery, type AnswerReceipt,
  WORK_ITEM_EVENTS_PATH, WORK_ITEM_NEXT_AGENT_PATH, NEXT_AGENT_REFUSALS, WORK_ITEM_EVENTS_MAX_LIMIT, WORK_ITEM_EVENTS_LEFT_OUT,
  FINDINGS_SYNC_STATES, WORK_ITEM_FINDINGS_SYNC_PATH, WORK_ITEM_FINDINGS_RESOLVE_PATH, WORK_ITEM_FINDINGS_RETRY_PATH,
  type FindingsSyncConsent, type FindingsSyncResolution, type FindingsSyncState, type FindingsSyncTarget,
  type NextAgentReceipt, type NextAgentRefusal, type NextAgentRequest, type WorkItemEvent, type WorkItemEventsPage,
  WORK_ITEM_GATE_PATH, GATE_KINDS, SIGN_OFF_REFUSALS, type GateReceipt, type GateRequest,
  FACTORY_SKILL_LAYERS_PATH, FACTORY_SKILL_SOURCE_UPDATE_PATH, SKILL_LAYER_STATES, SKILL_LAYERS, SKILL_LAYERS_MARKER, SKILL_SOURCE_UPDATE_REFUSALS,
  TEAM_SOURCES_UNREADABLE, skillSourceUpdatePath,
  type FactorySkillLayers, type SkillLayer, type SkillLayerAnswer, type SkillLayerState, type SkillLayerUnavailable,
  type SkillLayerWinner, type SkillSourceUpdate, type SkillSourceUpdateRefusal, type WorkKind,
  GITHUB_PR_PERMISSION_REFUSED, CARD_CHANGED, DRAFT_PR_AGENTS, DRAFT_PR_MISSING, publishedBody, readDraftPr, WORK_ITEM_CHANGE_OUTCOMES, WORK_ITEM_CHANGE_REFUSALS, WORK_KIND_FIXED,
  type DraftPr, type WorkItemChangeRefusal, parsePlanRestart, FACTORY_STATE_INCLUDES, type FactoryStartAnswer,
  CLAUDE_TRUST_SESSION_UNKNOWN, CLAUDE_TRUST_TARGET_KINDS, CLAUDE_TRUST_TARGET_UNKNOWN, FACTORY_PROJECT_CLAUDE_TRUST_PATH, NO_CLAUDE_TRUST,
  CLAUDE_TRUST_ANSWERS_MAX, CLAUDE_TRUST_WAIT_FOLDER_MAX_CHARS, CLAUDE_TRUST_WAIT_FOLDERS_MAX, CLAUDE_TRUST_WAIT_MARKER,
  SIGN_OFF_NEXT_START_MARKER, type LaunchFailedRequest,
  CLAUDE_TRUST_MARKER, CLAUDE_TRUST_TARGET_MAX_CHARS, LAUNCH_EXTRA_FOLDERS_MAX, WORK_ITEM_ORIGIN_ADDED_BY,
  type ClaudeTrustWaitFolder, type ClaudeTrust, type ClaudeTrustAnswers, type ClaudeTrustRefusalDetail, type ClaudeTrustTarget, type ClaudeTrustWrite,
  FACTORY_PROJECT_MESSAGE_SESSIONS_PATH, MESSAGE_SESSION_NAME_MAX_CHARS, MESSAGE_SESSION_REFUSAL_CODES, MESSAGE_SESSION_WILDCARD,
  MESSAGE_SESSION_WILDCARD_MIN_CHARS, MESSAGE_SESSIONS_MARKER, MESSAGE_SESSIONS_MAX, SEND_GATE_PATH,
  type MessageSessionRefusalDetail, type MessageSessions, type MessageSessionsWrite, type SendGateAnswer, type SendGateQuestion,
  type WorktreeResource,type SnapshotWorkItemOrigin, type WorkItemOrigin,
} from './factory-contract';
import {
  parseLibraryFolder, parseLibraryFolderListing, parseLibraryFolderPlan, parseRefusal, parseRun,
} from '../renderer/cowork/factory/projectSettings/libraryFolder';
import {
  AGENT_SKILLS as SKILL_AGENT_SKILLS_FIXTURE, BUILT_IN as SKILL_BUILT_IN_FIXTURE, FACTORY_SKILL_SLUGS as SKILL_SLUGS_FIXTURE,
  KIND_SKILLS as SKILL_KIND_SKILLS_FIXTURE, LAYERS as SKILL_LAYERS_FIXTURE, MANAGED as SKILL_MANAGED_FIXTURE,
  TEAM as SKILL_TEAM_FIXTURE, TEAM_UNAVAILABLE as SKILL_TEAM_UNAVAILABLE_FIXTURE, YOURS as SKILL_YOURS_FIXTURE,
  YOURS_UNAVAILABLE as SKILL_YOURS_UNAVAILABLE_FIXTURE,
} from '../renderer/cowork/factory/skills/skillLayerFixtures';
import { agentViewSession, type ClaudeProcess } from '../main/factory/agent-list';
import type { AntonCancelRequest } from '../main/factory/agent-stop';
import {
  ACCOUNTS_DIR as ACCOUNT_DATA_ACCOUNTS_DIR, ORGS_DIR as ACCOUNT_DATA_ORGS_DIR, QUARANTINE_PREFIX as ACCOUNT_DATA_QUARANTINE_PREFIX,
  claimOrgRoot, orgStoreEnv,
} from '../main/account-data';
import { parseGoCheckAnswer, parseRelaunchAnswer, parseRestorableTabs } from '../main/factory/launch-client';
import { CHANNELS } from '../main/channels';
import type { AgentsPreferences } from '../renderer/cowork/factory/agents/agentsModel';
import { ASK_TERMINAL_REASONS, REPLACE_REASONS } from '../renderer/cowork/factory/asks/types';
import { parseSessionCloseCheck, type CloseCheck, type CloseCheckAsk } from '../renderer/cowork/factory/agents/agentsRequests';
import { closeCheckAskLine } from '../renderer/cowork/factory/asks/askHeading';
import { parseWorkItemCloseCheck, transitionConfirmation } from '../renderer/cowork/factory/inbox/workItemLifecycle';
import { sourceTranslator } from './i18n/translate';
import {
  AGENT_GROUPS, AGENT_HARNESSES, BLOCKING_ASK_KINDS, LINE_CODES, TERMINAL_PROMPTS, TOOLS_CAUSES, WATCH_CAUSES, WATCH_CODES, parseInboxSnapshot, parseLinearWrite,
  parseStartedRows, stoppedStartAgain, WRAP_UP_CAUSES, type InboxAgent, type InboxWorkItem, type LineArgs, type SessionCost, type TodayTotals,
  SUB_SESSION_ROOTS, type SubSessionReport,
} from '../renderer/cowork/factory/inbox/inboxModel';
import { agent, ask, DRAFT_PR, DRAFT_PR_GRANT, snapshot, workItem } from '../renderer/cowork/factory/inbox/inboxFixtures';
import { newLineText } from '../renderer/cowork/factory/inbox/inboxLabels';
import { sessionStartText } from '../renderer/cowork/factory/subSessions/sessionStart';
import type { WorkItemRepository } from '../renderer/cowork/factory/workItems';
import { parseSkillPreview, stepsReasonKey } from '../renderer/cowork/factory/skills/skillDependencies';
import { parseFactorySearchResponse } from '../renderer/cowork/factory/search/searchResponse';
import { parseSessionEventsPage } from '../renderer/cowork/factory/agent/sessionEvents';
import { openFactorySearchResult } from '../renderer/cowork/factory/search/openFactorySearchResult';
import type { WorkItem, WorkItemPatch } from '../renderer/cowork/factory/workItems';
import type { PageSummary } from '../renderer/cowork/factory/library/pages';
import {
  ADAPT_FORM_UNAVAILABLE, ADAPT_FORMS, ADAPT_REFUSAL_STATUSES, ADAPT_TEAM_THIN_HEADER, ADAPT_THIN_HEADER, ADAPTATION_STATES,
} from '../renderer/cowork/lib/skillAdaptContract';
import type { SkillAdaptation, SkillAdaptRequest, SkillUpdate } from '../renderer/cowork/lib/skillsStore';
import { compareFactoryApiMarkers, FACTORY_API_MARKERS } from '../renderer/cowork/factory/factoryVersion';
import { AGENT_STEPS, stepsFor } from '../renderer/cowork/factory/agentSteps';
import { MIN_RECORDED_CODEX_VERSION } from './factory-cli';
import {
  QUEUED_GO_REFUSALS, QUEUED_START_HOLD_PATH, QUEUED_START_MARKER, QUEUED_START_PATH, QUEUED_START_WAITS, QUEUED_STARTS_PATH,
  QUEUE_START_REFUSALS, parseQueuedStart, type QueuedStart, type QueuedStartAccepted, type QueuedStartHold, type QueuedStarts,
  type QueueStartRequest, type ReadyQueuedStart,
} from './factory-queued-start';

/* A direct run that synced the checkout's .venv to the lock would put the
   locked Anton back under a running make dev sidecar. */
describe("the paired sidecar's environment", () => {
  it("is make test's own unless the run names one", () => {
    expect(pairedSidecarEnvironment({ FACTORY_SIDECAR_CHECKOUT: '/w/server' })).toBe('/w/server/.venv-make-test');
    expect(pairedSidecarEnvironment({ FACTORY_SIDECAR_CHECKOUT: 'server' })).toBe(path.resolve('server', '.venv-make-test'));
    expect(pairedSidecarEnvironment({ FACTORY_SIDECAR_CHECKOUT: '/w/server', UV_PROJECT_ENVIRONMENT: '/w/server/.venv' })).toBeNull();
    expect(pairedSidecarEnvironment({})).toBeNull();
    expect(fs.readFileSync(path.join(__dirname, '..', '..', 'Makefile'), 'utf8'))
      .toContain(`\nTEST_VENV := $(abspath $(SERVER_CHECKOUT))/${MAKE_TEST_VENV}\n`);
  });

  it('is set by the global setup when the run names none, and handed to the tests', () => {
    const provide = vi.fn();
    const unnamed: NodeJS.ProcessEnv = { FACTORY_SIDECAR_CHECKOUT: '/w/server' };
    setUpPairedSidecarEnvironment({ provide }, unnamed);
    expect(unnamed.UV_PROJECT_ENVIRONMENT).toBe('/w/server/.venv-make-test');
    expect(provide).toHaveBeenLastCalledWith('pairedSidecarUvEnvironment', '/w/server/.venv-make-test');

    const named: NodeJS.ProcessEnv = { FACTORY_SIDECAR_CHECKOUT: '/w/server', UV_PROJECT_ENVIRONMENT: '/w/server/.venv' };
    setUpPairedSidecarEnvironment({ provide }, named);
    expect(named.UV_PROJECT_ENVIRONMENT).toBe('/w/server/.venv');
    expect(provide).toHaveBeenLastCalledWith('pairedSidecarUvEnvironment', '/w/server/.venv');

    const unpaired: NodeJS.ProcessEnv = {};
    setUpPairedSidecarEnvironment({ provide }, unpaired);
    expect(unpaired).toEqual({});
    expect(provide).toHaveBeenLastCalledWith('pairedSidecarUvEnvironment', null);
  });

  /* Vitest's globalSetup runs that setup before the workers start, which
     inherit what it set. It hands the value over in every run, null for
     none, so a run whose config leaves the setup out fails here, make test's
     included, though make test names its own environment. */
  it('reaches the uv calls in this worker', () => {
    expect(inject('pairedSidecarUvEnvironment')).toBe(process.env.UV_PROJECT_ENVIRONMENT ?? null);
  });
});

/* cowork-server's cowork/factory/contract.py holds the same values under
   the same names, the marker's body as its RestoreMarker model, and the
   redirect route's body and answer as RedirectSent and RedirectCounted, which
   redirects.test.ts pins on the wire. A change here without the same change
   there breaks silently: desktop main looks for a backup the sidecar never
   writes, misses the refusal it must never restore over, posts redirects
   the sidecar never counts, or leaves a restore copy that another store's
   start doesn't see, so that start applies the store's records marker before
   the restore brings the records back. */
describe('the factory contract with the sidecar', () => {
  it('names the backup cowork.db.factory-backup, written through cowork.db.factory-backup.tmp', () => {
    expect(FACTORY_BACKUP_SUFFIX).toBe('.factory-backup');
    expect(FACTORY_BACKUP_TEMP_SUFFIX).toBe('.factory-backup.tmp');
  });

  it('pins the desktop notifier cursor route', () => {
    expect(FACTORY_NOTIFIER_CURSOR_PATH).toBe('/api/v1/factory/notifier/cursor');
  });

  it('names the restore marker cowork.db.restored', () => {
    expect(RESTORE_MARKER_SUFFIX).toBe('.restored');
  });

  it("names the restore's copy cowork.db.factory-restore.tmp and sets SQLite's companions aside as cowork.db-wal.factory-restore-old", () => {
    expect(RESTORE_TEMP_SUFFIX).toBe('.factory-restore.tmp');
    expect(SET_ASIDE_SUFFIX).toBe('.factory-restore-old');
    expect(SQLITE_COMPANION_SUFFIXES).toEqual(['-journal', '-wal', '-shm']);
  });

  it.skipIf(!process.env.FACTORY_SIDECAR_CHECKOUT)("reads the PR refusal flag from the paired sidecar's connection summary", () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', process.env.FACTORY_SIDECAR_CHECKOUT!, 'python', '-c', [
      'import json, sys',
      'from cowork.schemas.connectors import ConnectionSummaryResponse',
      'key = sys.argv[1]',
      'def dumped(fields):',
      '    row = ConnectionSummaryResponse(engine="github", name="personal", **fields)',
      '    return row.model_dump(mode="json").get(key)',
      'print(json.dumps([dumped({}), dumped({key: True}), dumped({key: False})]))',
    ].join('\n'), GITHUB_PR_PERMISSION_REFUSED], { encoding: 'utf8', timeout: 25_000 });
    const [unknown, refused, cleared] = JSON.parse(output);
    expect(unknown).not.toBe(true);
    expect(refused).toBe(true);
    expect(cleared).toBe(false);
  }, 30_000);

  it.skipIf(!process.env.FACTORY_SIDECAR_CHECKOUT)('matches the paired sidecar’s backup, restore marker and restore file names', () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', process.env.FACTORY_SIDECAR_CHECKOUT!, 'python', '-c', [
      'import json',
      'from cowork.factory import contract',
      'print(json.dumps([contract.FACTORY_BACKUP_SUFFIX, contract.FACTORY_BACKUP_TEMP_SUFFIX, contract.RESTORE_MARKER_SUFFIX,',
      '                  contract.RESTORE_TEMP_SUFFIX, contract.SET_ASIDE_SUFFIX, list(contract.SQLITE_COMPANION_SUFFIXES)]))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual([
      FACTORY_BACKUP_SUFFIX, FACTORY_BACKUP_TEMP_SUFFIX, RESTORE_MARKER_SUFFIX, RESTORE_TEMP_SUFFIX, SET_ASIDE_SUFFIX,
      [...SQLITE_COMPANION_SUFFIXES],
    ]);
  }, 30_000);

  /* Adapting a Factory built-in (lib/skillAdaptContract): the thin form's
     header, the forms and states, and the field names of a skill's
     `adaptation`, GET /skills/{label}/update's answer and POST
     /skills/{label}/adapt's body. Each desktop list names every field of its
     type, and the sidecar validates the desktop's bodies and dumps its own. */
  it.skipIf(!process.env.FACTORY_SIDECAR_CHECKOUT)("matches the paired sidecar's skill adaptation header, refusal codes, forms, states and fields", () => {
    const adaptationFields = ['adaptedFrom', 'current', 'form', 'state'] as const satisfies readonly (keyof SkillAdaptation)[];
    const updateFields = ['current', 'diff'] as const satisfies readonly (keyof SkillUpdate)[];
    const requestFields = ['declarative', 'factoryAgents', 'factoryRequires', 'factorySteps', 'factoryStepsBuild',
      'factoryStepsReview', 'factoryStepsStartWork', 'form', 'teamItemId'] as const satisfies readonly (keyof SkillAdaptRequest)[];
    expectTypeOf<keyof SkillAdaptation>().toEqualTypeOf<(typeof adaptationFields)[number]>();
    expectTypeOf<keyof SkillUpdate>().toEqualTypeOf<(typeof updateFields)[number]>();
    expectTypeOf<keyof SkillAdaptRequest>().toEqualTypeOf<(typeof requestFields)[number]>();
    const adaptation = {
      form: 'copy', state: 'update_available', adaptedFrom: null, current: `built-in@${'2'.repeat(64)}`,
    } satisfies SkillAdaptation;
    const update = { diff: '--- a/SKILL.md\n+++ b/SKILL.md\n', current: '---\nname: kickoff-ticket\n---\n' } satisfies SkillUpdate;
    const request = { form: 'thin', declarative: `${ADAPT_THIN_HEADER}\n\n- Skip the plan review.` } satisfies SkillAdaptRequest;
    const teamRequest = {
      form: 'copy', declarative: 'Run the checks.', teamItemId: 'src_3f9a1c2e:deploy-check/SKILL.md',
    } satisfies SkillAdaptRequest;
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', process.env.FACTORY_SIDECAR_CHECKOUT!, 'python', '-c', [
      'import json, sys',
      'from cowork.schemas.skills import AdaptationState, AdaptedForm, BuiltinUpdate, SkillAdaptationView, SkillAdaptRequest',
      'from cowork.services.skill_adaptation import ADAPT_FORM_UNAVAILABLE, TEAM_THIN_HEADER, THIN_HEADER, AdaptRefusal',
      'adaptation, update, request, team_request = json.load(sys.stdin)',
      'def fields(model, mode):',
      '    return sorted(model.model_json_schema(mode=mode, by_alias=True)["properties"])',
      'SkillAdaptRequest.model_validate(request)',
      'assert SkillAdaptRequest.model_validate(team_request).team_item_id == team_request["teamItemId"]',
      'dumped = [SkillAdaptationView.model_validate(adaptation).model_dump(mode="json", by_alias=True),',
      '          BuiltinUpdate.model_validate(update).model_dump(mode="json", by_alias=True)]',
      'print(json.dumps([THIN_HEADER, TEAM_THIN_HEADER, ADAPT_FORM_UNAVAILABLE, sorted(refusal.value for refusal in AdaptRefusal),',
      '    [form.value for form in AdaptedForm], [state.value for state in AdaptationState],',
      '    fields(SkillAdaptationView, "serialization"), fields(BuiltinUpdate, "serialization"), fields(SkillAdaptRequest, "validation"), dumped]))',
    ].join('\n')], { input: JSON.stringify([adaptation, update, request, teamRequest]), encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual([
      ADAPT_THIN_HEADER, ADAPT_TEAM_THIN_HEADER, ADAPT_FORM_UNAVAILABLE, Object.keys(ADAPT_REFUSAL_STATUSES).sort(),
      [...ADAPT_FORMS], [...ADAPTATION_STATES],
      [...adaptationFields], [...updateFields], [...requestFields], [adaptation, update],
    ]);
  }, 30_000);

  it('pins the newer-data refusal text', () => {
    expect(FACTORY_NEWER_REFUSAL).toBe('factory data is from a newer factory-m0 commit');
  });

  it('writes the marker as {"restored_at": ISO 8601 UTC}', () => {
    const json = restoreMarkerJson(new Date(Date.UTC(2026, 10, 30, 14, 5, 9, 120)));
    expect(JSON.parse(json)).toEqual({ restored_at: '2026-11-30T14:05:09.120Z' });
  });

  it('pins the redirect route', () => {
    expect(FACTORY_REDIRECTS_PATH).toBe('/api/v1/factory/sessions/{session_id}/redirects');
  });

  it("puts a session's id into the redirect route as one encoded segment", () => {
    expect(factoryRedirectsPath('team/s 1')).toBe('/api/v1/factory/sessions/team%2Fs%201/redirects');
    expect(factoryRedirectsPath("a$'b$&")).toBe("/api/v1/factory/sessions/a%24'b%24%26/redirects");
  });

  it('caps one Library page version at 2 MiB of UTF-8', () => {
    expect(LIBRARY_MAX_BODY_BYTES).toBe(2_097_152);
  });

  it('caps one file in a Library folder, such as a pasted image, at 10 MiB', () => {
    expect(LIBRARY_MAX_FILE_BYTES).toBe(10_485_760);
  });

  it('pins the Library page route', () => {
    expect(FACTORY_LIBRARY_ATTACHMENT_PATH).toBe('/api/v1/factory/library/pages/attachment');
    expect(LIBRARY_MAX_TITLE_CHARS).toBe(512);
    expect(FACTORY_LIBRARY_PAGES_PATH).toBe('/api/v1/factory/library/pages');
  });

  /* The Inbox counts a frame of this kind as a Library file change
     (useFactoryAsks), so a kind renamed on one side leaves an open
     description as it was after an agent appends to it. */
  it('names the event of a version a session saves to a Library page', () => {
    expect(REPORT_WRITTEN_KIND).toBe('report.written');
  });

  /* /factory/state's parts beyond the lean answer: the sidecar's names, its
     `included` field, and its work items' repositories, null when left out. */
  it.skipIf(!process.env.FACTORY_SIDECAR_CHECKOUT)("matches the paired sidecar's state includes, and reads the parts it left out", () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', process.env.FACTORY_SIDECAR_CHECKOUT!, 'python', '-c', [
      'import json',
      'from cowork.factory.schemas import FACTORY_STATE_INCLUDES, FactoryState, SnapshotWorkItem',
      'print(json.dumps({"includes": list(FACTORY_STATE_INCLUDES), "included": "included" in FactoryState.model_fields,',
      '  "nullable": not SnapshotWorkItem.model_fields["repositories"].is_required() or "None" in str(SnapshotWorkItem.model_fields["repositories"].annotation)}))',
    ].join('\n')], { encoding: 'utf8' });
    expect(JSON.parse(output)).toEqual({ includes: [...FACTORY_STATE_INCLUDES], included: true, nullable: true });
  }, 30_000);

  /* The Start box's answer carries the new work item's row (`started`), which
     the window reads with parseStartedRows, or null when the sidecar couldn't
     read it. */
  it.skipIf(!process.env.FACTORY_SIDECAR_CHECKOUT)("reads the paired sidecar's Start answer and its started rows", () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', process.env.FACTORY_SIDECAR_CHECKOUT!, 'python', '-c', [
      'import json',
      'from cowork.factory.ask_records import OpenAsk',
      'from cowork.factory.schemas import FactoryStartedRows, SnapshotWorkItem',
      'from cowork.factory.start_box import FactoryStartAnswer',
      'at = "2026-12-14T12:00:00Z"',
      'card = OpenAsk(ask_id="plan", kind="plan_review", session_id="build", project_id="p1", source="hook",',
      '    agent_name="Build", summary="ExitPlanMode", work_item_id="w1", harness="claude_code",',
      '    estimate_text=None, repeatedly_asking=False, repeatedly_asking_until=None,',
      '    queue_blocked=False, answerable_in=["inbox", "tab"], opened_at=at)',
      'item = SnapshotWorkItem(id="w1", title="Retry the sync job", project_id="p1", owner_user_id="owner",',
      '    state="draft", created_at=at, updated_at=at, changed_seq=3, takes_linear_ticket=False, start_sign_off=None,',
      '    repositories=None)',
      'rows = FactoryStartedRows(epoch=1, as_of_seq=3, work_items=[item], open_asks=[card])',
      'print(json.dumps([json.loads(FactoryStartAnswer(id="w1", proposal_ask_id="plan", last_seq=3, started=started).model_dump_json())',
      '    for started in (rows, None)]))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    const [answer, unread] = JSON.parse(output) as FactoryStartAnswer[];
    expect([answer.id, answer.proposal_ask_id, answer.last_seq]).toEqual(['w1', 'plan', 3]);
    const started = parseStartedRows(answer.started);
    expect([started.epoch, started.as_of_seq]).toEqual([1, 3]);
    expect(started.work_items.map(item => [item.id, item.repositories])).toEqual([['w1', null]]);
    expect(started.open_asks.map(row => row.ask_id)).toEqual(['plan']);
    expect(unread.started).toBeNull();
  }, 30_000);

  it('reads a lean snapshot: null repositories, and the parts its read left out', () => {
    const lean = parseInboxSnapshot({ ...snapshot(), included: ['dropped'], work_items: [{ ...workItem(1), repositories: null }] });
    expect(lean.left_out).toEqual(['repositories']);
    expect(lean.work_items[0].repositories).toBeNull();
    expect(parseInboxSnapshot({ ...snapshot(), left_out: undefined }).left_out).toEqual([]);
    expect(() => parseInboxSnapshot({ ...snapshot(), included: ['everything'] })).toThrow();
  });

  it.skipIf(!process.env.FACTORY_SIDECAR_CHECKOUT)("matches the kind of the paired sidecar's ReportWritten event", () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', process.env.FACTORY_SIDECAR_CHECKOUT!, 'python', '-c', [
      'import json',
      'from cowork.factory.events import ReportWritten',
      'print(json.dumps(ReportWritten.model_fields["kind"].default))',
    ].join('\n')], { encoding: 'utf8' });
    expect(JSON.parse(output)).toBe(REPORT_WRITTEN_KIND);
  }, 30_000);

  /* parseReportWritten reads the events the sidecar's own model dumps: a
     coordinator's append to a work item's User story, and an update agent's save
     that raced an outside edit. */
  it.skipIf(!process.env.FACTORY_SIDECAR_CHECKOUT)("reads the paired sidecar's ReportWritten events", () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', process.env.FACTORY_SIDECAR_CHECKOUT!, 'python', '-c', [
      'import json',
      'from cowork.factory.events import ReportWritten, ReportWrittenData',
      'def event(**fields):',
      '    data = ReportWrittenData(**fields.pop("data"))',
      '    return ReportWritten(user_id="u1", project_id="p1", session_id="s1", harness="claude_code", data=data, **fields).model_dump(mode="json")',
      'note = event(work_item_id="wi-1", source="mcp", data={"page_id": "pg_note", "report_kind": "user_story", "version": 2})',
      'update = event(work_item_id="wi-2", source="mcp", data={"page_id": "pg_f", "report_kind": "findings", "version": 4,',
      '               "concurrent_with": 3, "concurrent_actor": "external", "actor_name": "review-8b2d"})',
      'print(json.dumps([note, update]))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    const [note, update] = JSON.parse(output);
    expect(parseReportWritten(note)).toEqual({ work_item_id: 'wi-1', source: 'mcp', page_id: 'pg_note', report_kind: 'user_story', version: 2,
      concurrent_with: null, concurrent_actor: null, actor_name: null });
    expect(parseReportWritten(update)).toEqual({ work_item_id: 'wi-2', source: 'mcp', page_id: 'pg_f', report_kind: 'findings', version: 4,
      concurrent_with: 3, concurrent_actor: 'external', actor_name: 'review-8b2d' });
  }, 30_000);

  /* The ask card words each code with which the sidecar refuses Start work's
     Sign off, and the window tries no sign-off line after one (useFactoryAsks),
     so a code added on one side shows the general line and tries the line. */
  it("pins the codes that refuse Start work's Sign off", () => {
    expect(START_DRAFT_SIGN_OFF_REFUSALS).toEqual([
      'page_file_not_text', 'page_file_link', 'page_file_too_large', 'invalid_argument', 'page_file_unreadable', 'not_found',
    ]);
  });

  it.skipIf(!process.env.FACTORY_SIDECAR_CHECKOUT)("matches the paired sidecar's codes that refuse Start work's Sign off", () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', process.env.FACTORY_SIDECAR_CHECKOUT!, 'python', '-c', [
      'import json',
      'from cowork.factory.contract import START_DRAFT_SIGN_OFF_REFUSALS, FINDINGS_WRITE_REFUSAL_STATUS, FINDINGS_WRITE_REFUSAL_DETAIL',
      'print(json.dumps([sorted(START_DRAFT_SIGN_OFF_REFUSALS), dict(status=FINDINGS_WRITE_REFUSAL_STATUS, detail=FINDINGS_WRITE_REFUSAL_DETAIL)]))',
    ].join('\n')], { encoding: 'utf8' });
    expect(JSON.parse(output)).toEqual([[...START_DRAFT_SIGN_OFF_REFUSALS].sort(), FINDINGS_WRITE_REFUSAL]);
  }, 30_000);

  it("keeps a Start's page only while its text holds the page's library: address", () => {
    const id = 'pg_0123456789abcdef0123456789abcdef';
    expect(keptUpdatePage('[Clock drift](library:' + id + ')', id)).toBe(id);
    expect(keptUpdatePage('Update library:' + id, id)).toBe(id);
    expect(keptUpdatePage('See [the heading](library:' + id + '#cause).', id)).toBe(id);
    /* A bare id, the address of a longer id, and an id that isn't a page's keep nothing. */
    expect(keptUpdatePage('Update ' + id, id)).toBeUndefined();
    expect(keptUpdatePage('[Clock drift](' + id + ')', id)).toBeUndefined();
    expect(keptUpdatePage('library:' + id + '0', id)).toBeUndefined();
    expect(keptUpdatePage('library:pg_NOT-A-PAGE', 'pg_NOT-A-PAGE')).toBeUndefined();
    expect(keptUpdatePage('library:' + id, undefined)).toBeUndefined();
  });

  /* Checked by `npm run typecheck:test`; the assertions do nothing at run time. */
  it("pins the flow agents as cowork/factory/work_item_contracts.py's FlowAgent names them", () => {
    expectTypeOf<FlowAgent>().toEqualTypeOf<'start_work' | 'build' | 'review' | 'debug' | 'answer' | 'pr_review' | 'coordinator' | 'sub_session'>();
  });

  it("pins the agents that write no code as cowork/factory/work_item_contracts.py's NO_CODE_AGENTS names them", () => {
    expectTypeOf<NoCodeFlowAgent>().toEqualTypeOf<'start_work' | 'answer' | 'pr_review' | 'coordinator'>();
  });

  it("pins the agents that never hold the branch's folder as cowork/factory/work_item_contracts.py's DETACHED_AGENTS names them", () => {
    expect([...DETACHED_FLOW_AGENTS].sort()).toEqual(['answer', 'coordinator', 'pr_review', 'start_work', 'sub_session']);
  });

  /* The coordinator works for its whole Cowork project, so the go check's yes
     carries no work item for it, and every other agent's carries one
     (launch-client.test.ts pins the parse). */
  it("lets the go check's yes name no work item for the coordinator alone", () => {
    expectTypeOf<GoCheckAnswer['work_item_id']>().toEqualTypeOf<string | null>();
    expectTypeOf<Extract<AgentWorkItem, { flow_agent: 'coordinator' }>['work_item_id']>().toEqualTypeOf<null>();
    expectTypeOf<Exclude<AgentWorkItem, { flow_agent: 'coordinator' }>['work_item_id']>().toEqualTypeOf<string>();
    expectTypeOf<Exclude<AgentWorkItem, { flow_agent: 'coordinator' }>['flow_agent']>()
      .toEqualTypeOf<Exclude<FlowAgent, 'coordinator'>>();
  });

  it("pins a first Start's agents as cowork/factory/contract.py's FIRST_AGENTS names them", () => {
    expect(FIRST_AGENTS).toEqual(['start_work', 'pr_review', 'review']);
    expectTypeOf<FirstAgent>().toEqualTypeOf<'start_work' | 'pr_review' | 'review'>();
  });

  it("pins an agent's states as cowork/factory/contract.py's SessionState names them", () => {
    expect(SESSION_STATES).toEqual([
      'starting', 'waiting_on_trust', 'waiting_on_setup', 'waiting_on_approval', 'working', 'needs_you', 'waiting_outside',
      'limit_reached', 'idle', 'stopping', 'stopped', 'interrupted', 'failed', 'done',
    ]);
  });
});

/* cowork-server's cowork/factory/start_box.py and contract.py hold the
   answer to a next-agent ask and the coordinator's routes under the same
   names. A drift turns Not now or the coordinator's start into a 422. */
describe('the proposal answer and the coordinator contract with the sidecar', () => {
  it('pins the two answers to a next-agent ask', () => {
    expectTypeOf<FactoryProposalAnswer['decision']>().toEqualTypeOf<'start' | 'not_now'>();
    expectTypeOf<Extract<FactoryProposalAnswer, { decision: 'not_now' }>>()
      .toEqualTypeOf<{ readonly decision: 'not_now'; readonly opened_seq: number; readonly memory_level: MemoryLevel | null }>();
    expectTypeOf<Extract<FactoryProposalAnswer, { decision: 'start' }>>().toEqualTypeOf<{
      readonly decision: 'start'; readonly opened_seq: number; readonly pick: FactoryStartPick; readonly memory_level: MemoryLevel | null;
    }>();
  });

  /* cowork/factory/handoff_answers.py's HandoffStart takes a hand-off's
     Start, and its coordinator_proposal names the coordinator's proposal
     whose card sent it. */
  it("pins a hand-off's Start and the coordinator proposal it names", () => {
    expectTypeOf<CoordinatorProposalLink>().toEqualTypeOf<{ readonly ask_id: string; readonly opened_seq: number }>();
    expectTypeOf<Omit<LaunchAnswer, keyof Extract<FactoryProposalAnswer, { decision: 'start' }>>>().toEqualTypeOf<{
      readonly start_line?: string; readonly coordinator_proposal?: CoordinatorProposalLink; readonly by_auto?: true; readonly by_send_back?: true;
      readonly queued_at?: string;
    }>();
  });

  it("pins the coordinator's route, its refusal and its bodies", () => {
    expect(REPLACED_SESSION_HEADER).toBe('X-Factory-Replaced-Session');
    expect(FACTORY_COORDINATOR_LIFECYCLE_PATH).toBe('/api/v1/factory/coordinator/lifecycle');
    expect(FACTORY_COORDINATOR_PATH).toBe('/api/v1/factory/coordinator');
    expect(COORDINATOR_RUNNING).toBe('coordinator_running');
    expect(REPOSITORY_NOT_CLONED).toBe('repository_not_cloned');
    expect(FACTORY_MODEL_MENU_PATH).toBe('/api/v1/factory/model-menu');
    expectTypeOf<FactoryModelMenu>().toEqualTypeOf<{ readonly harness: StartHarness; readonly models: readonly FactoryModelMenuEntry[] }>();
    expectTypeOf<FactoryModelMenuEntry>().toEqualTypeOf<{ readonly id: string; readonly efforts: readonly string[] }>();
    expect(SUGGESTION_DEPTHS).toEqual(['lean', 'thorough']);
    expectTypeOf<keyof WorkItemSuggestion>().toEqualTypeOf<'work_kind' | 'model' | 'depth' | 'reason' | 'coordinator_name' | 'stored_at' | 'repositories' | 'repositories_from'>();
    expect(FACTORY_WORK_SETTINGS_PATH).toBe('/api/v1/factory/work-settings');
    expect(WORK_ITEM_MODES).toEqual(['manual', 'auto']);
    expectTypeOf<FactoryWorkSettings>().toEqualTypeOf<{ readonly suggest_picks: boolean; readonly new_work_item_mode: 'manual' | 'auto' }>();
    expectTypeOf<FactoryCoordinatorStartRequest>().toEqualTypeOf<{
      readonly request_id: string; readonly project_id: string; readonly pick: FactoryStartPick; readonly memory_level: MemoryLevel | null;
    }>();
    expectTypeOf<FactoryCoordinatorStartReceipt>().toEqualTypeOf<{ readonly proposal_ask_id: string; readonly name: string }>();
    expectTypeOf<FactoryCoordinator>().toEqualTypeOf<{
      readonly lifecycle?: {
        readonly ask_id: string; readonly session_id: string; readonly kind: 'coordinator_restart' | 'coordinator_replace';
        readonly stage: 'offer' | 'writing' | 'review'; readonly note: import('./factory-resume').ResumeNote | null;
        readonly stopped_at: string | null;
      } | null;
      readonly project_id: string;
      readonly name: string;
      readonly coordinator: {
        readonly session_id: string; readonly name: string; readonly state: SessionState; readonly launched_at: string;
        readonly launch_seq: number; readonly harness: 'claude_code' | 'codex_tab';
        readonly launch_mode?: 'own_login' | 'mindshub' | null; readonly left_stopped: boolean;
      } | null;
      readonly replies: readonly {
        readonly id: string; readonly sender: string; readonly subject: string; readonly body: string; readonly sent_at: string;
      }[];
      readonly started: readonly {
        readonly ask_id: string; readonly flow_agent: FlowAgent; readonly work_item_id: string; readonly work_item_title: string;
        readonly started_at: string;
      }[];
    }>();
  });

  it("pins the event sources as cowork/factory/measurement_contracts.py's EventSource names them", () => {
    expect(EVENT_SOURCES).toEqual([
      'hook', 'agent_view', 'otel', 'engine', 'anton_stream', 'window', 'mcp', 'launcher', 'pr_worker', 'mod', 'sidecar',
    ]);
  });

  it("pins the reasons an Inbox answer's 409 gives as cowork/factory/contract.py's AnswerRefusal names them", () => {
    expect(ANSWER_REFUSALS).toEqual(['moved_on', 'hold_lost']);
  });

  it("pins the reasons the sidecar withdraws an engine ask with as cowork/factory/contract.py's EngineWithdrawal names them", () => {
    expect(ENGINE_WITHDRAWALS).toEqual([
      'Agent withdrew the request', 'Approval could not start', 'Agent withdrew the question', 'Agent interrupted',
      'Cowork restarted', 'Hold lost', 'Agent ended', 'Agent relaunched', 'Agent failed', 'Superseded by a newer request',
      'Request canceled', 'Denied by another hook', 'Agent stopped',
    ]);
  });

  it("pins the reason the sidecar closes a last agent's hand-off with as cowork/factory/contract.py's FINAL_HANDOFF_WITHDRAWAL names it", () => {
    expect(FINAL_HANDOFF_WITHDRAWAL).toBe('Work done');
  });

  it("pins the agents whose first start makes the branch as cowork/factory/work_item_contracts.py's CODE_FIRST_AGENTS names them", () => {
    expectTypeOf<CodeFirstFlowAgent>().toEqualTypeOf<'build' | 'debug'>();
  });

  const sidecar = process.env.FACTORY_SIDECAR_CHECKOUT;
  it.skipIf(!sidecar)('keeps the Inbox retained-agent states aligned with the sidecar', () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c',
      'import json; from cowork.factory.session_state import INACTIVE_SESSION_STATES; print(json.dumps(sorted(INACTIVE_SESSION_STATES)))'],
    { encoding: 'utf8', timeout: 25_000 });
    expect([...INACTIVE_SESSION_STATES].sort()).toEqual(JSON.parse(output));
  }, 30_000);

  it.skipIf(!sidecar)('matches the paired sidecar’s agent sets', () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json',
      'from cowork.factory.work_item_contracts import CODE_FIRST_AGENTS, DETACHED_AGENTS, NO_CODE_AGENTS',
      'print(json.dumps([sorted(CODE_FIRST_AGENTS), sorted(NO_CODE_AGENTS), sorted(DETACHED_AGENTS)]))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual([CODE_FIRST_FLOW_AGENTS, NO_CODE_FLOW_AGENTS, DETACHED_FLOW_AGENTS].map(agents => [...agents].sort()));
  }, 30_000);

  /* The Inbox's New line codes, params and snapshot entry, and its three
     window writes: the routes and the bodies the sidecar validates. Each key
     list fails typecheck when its interface gains or loses a field, and the
     sidecar's model fields must match it, so a field only one side has fails. */
  it.skipIf(!sidecar)("matches the paired sidecar's Inbox New lines, reads, in-view report and reminders", () => {
    const params = {
      agent: 'build', other_agent: 'review', target: 'npm test', repo: 'mindsdb/cowork', summary: 's', number: 812, checks: ['unit'], part: 'B', count: 2,
      folder: '/Users/me/code/cowork/docs', inside: 'cowork', step: 'Design', stopped_by: 'u2', agent_number: 2, other_agent_number: 3,
    } satisfies InboxNewLineParams;
    const paramKeys = Object.keys({
      agent: true, other_agent: true, target: true, repo: true, summary: true, number: true, checks: true, part: true, count: true,
      folder: true, inside: true, step: true, stopped_by: true, agent_number: true, other_agent_number: true,
    } satisfies Record<keyof InboxNewLineParams, true>);
    const unreadKeys = Object.keys({
      entry_key: true, last_read_seq: true, unread_reason: true, unread_params: true, marked_seq: true,
    } satisfies Record<keyof UnreadEntry, true>);
    const read = { through_seq: 41 } satisfies WorkItemReadRequest;
    const inView = { session_ids: ['build-1'] } satisfies InboxInViewReport;
    const snooze = { until: '2026-12-05T09:00:00-05:00' } satisfies WorkItemSnoozeRequest;
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from typing import get_args',
      'from cowork.factory.inbox_new import NewLineCode, NewLineParams, UnreadEntry',
      'from cowork.factory.inbox_routes import InViewReport, ReadRequest, SnoozeRequest, router',
      'bodies = json.loads(sys.argv[1])',
      'NewLineParams.model_validate(bodies["params"]); ReadRequest.model_validate(bodies["read"])',
      'InViewReport.model_validate(bodies["inView"]); SnoozeRequest.model_validate(bodies["snooze"]); SnoozeRequest.model_validate({"until": None})',
      'routes = sorted(f"{next(iter(r.methods))} /api/v1/factory{r.path}" for r in router.routes)',
      'print(json.dumps({"codes": sorted(get_args(NewLineCode)), "routes": routes,',
      '                  "params": sorted(NewLineParams.model_fields), "unread": sorted(UnreadEntry.model_fields)}))',
    ].join('\n'), JSON.stringify({ params, read, inView, snooze })], { encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual({
      codes: [...INBOX_NEW_LINE_CODES].sort(),
      routes: [`POST ${FACTORY_WORK_ITEM_READ_PATH}`, `PUT ${FACTORY_INBOX_IN_VIEW_PATH}`, `PUT ${FACTORY_WORK_ITEM_SNOOZE_PATH}`].sort(),
      params: paramKeys.sort(),
      unread: unreadKeys.sort(),
    });
  }, 30_000);

  /* A Claude Code agent's trust_pending New line, as the paired sidecar's
     new_line builds it from the session.trust_pending event, reads in the
     window as the agent's row names the wait: a folder the Project's
     question answers by its name, one it can't answer by its path, with the
     repository a folder sits inside, the folders after the first counted,
     and the plain line for a spawn that named no folder. */
  it.skipIf(!sidecar)("words the paired sidecar's trust_pending New lines as the agent's row names the wait", () => {
    const anton = {
      kind: 'repository', target: 'res_anton', name: 'mindsdb/anton', folder: '/Users/me/wt/anton', library: false, working: true, answerable: true,
    } satisfies ClaudeTrustWaitFolder;
    const notes = {
      kind: 'extra_folder', target: '/Users/me/notes', name: 'notes', folder: '/Users/me/notes', library: false, working: false, answerable: false,
    } satisfies ClaudeTrustWaitFolder;
    const docs = {
      kind: 'extra_folder', target: '/Users/me/code/cowork/docs', name: 'docs', folder: '/Users/me/code/cowork/docs', library: false, working: false,
      answerable: false, inside: '/Users/me/code/cowork', inside_name: 'mindsdb/cowork',
    } satisfies ClaudeTrustWaitFolder;
    const waits = [
      { trust_folder: anton, more_folders: 2, answerable_any: true }, { trust_folder: notes }, { trust_folder: docs, more_folders: 1 }, {},
    ];
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from datetime import UTC, datetime',
      'from sqlalchemy import create_engine',
      'from sqlmodel import Session',
      'from cowork.factory.events import SessionTrustPendingData',
      'from cowork.factory.inbox_new import new_line',
      'from cowork.factory.models import FACTORY_METADATA, FactoryEventRow, FactorySessionRow',
      'engine = create_engine("sqlite://")',
      'FACTORY_METADATA.create_all(engine)',
      'at = datetime(2026, 12, 12, 15, tzinfo=UTC)',
      'lines = []',
      'with Session(engine) as db:',
      '    db.add(FactorySessionRow(session_id="s1", user_id="u", project_id="p", projection={"flow_agent": "build"}))',
      '    db.flush()',
      '    for seq, wait in enumerate(json.load(sys.stdin), start=1):',
      '        data = SessionTrustPendingData.model_validate(wait).model_dump(mode="json")',
      '        row = FactoryEventRow(seq=seq, event_id=f"e{seq}", schema_version=1, kind="session.trust_pending", at=at, received_at=at,',
      '                              user_id="u", project_id="p", session_id="s1", harness="claude_code", source="agent_view", prompt_id=None,',
      '                              data=data, partial_fields=None)',
      '        lines.append(new_line(session=db, row=row, work_item_id="w1").model_dump(mode="json"))',
      'print(json.dumps(lines))',
    ].join('\n')], { input: JSON.stringify(waits), encoding: 'utf8', timeout: 25_000 });
    const lines = JSON.parse(output) as { code: string; params: unknown }[];
    const { unread } = parseInboxSnapshot({ epoch: 1, as_of_seq: 9, unread: lines.map((line, index) => ({
      entry_key: `w${index}`, last_read_seq: 0, marked_seq: index + 1, unread_reason: line.code, unread_params: line.params,
    })) });
    expect(unread.map(entry => newLineText(sourceTranslator(inboxWords), { code: entry.unread_reason, params: entry.unread_params }))).toEqual([
      'Build needs you to trust mindsdb/anton and 2 more folders',
      'Build needs you to trust /Users/me/notes',
      'Build needs you to trust /Users/me/code/cowork/docs, inside mindsdb/cowork, and 1 more folder',
      'Answer the trust prompt in Build’s terminal',
    ]);
  }, 30_000);

  /* Fix my PR: which agent's start takes a branch, a kind's first agent and
     its flow, the flow of a work item with no kind yet, the branch states and
     blocked errors of its PR branch, the Start's refusals, and a PR source's
     kind, as the sidecar decides them. */
  it.skipIf(!sidecar)('matches the paired sidecar on Fix my PR', () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json',
      'from typing import get_args',
      'from cowork.factory.first_start import first_agent',
      'from cowork.factory.handoffs import flow_agents',
      'from cowork.factory.pr_fix_start import PrFixRefusal',
      'from cowork.factory.work_item_branch import BlockedError, CheckState, CreateState',
      'from cowork.factory.work_item_contracts import FlowAgent, SourceLink, WorkKind, makes_branch',
      'kinds = get_args(WorkKind)',
      'branches = sorted([agent, kind] for kind in kinds for agent in get_args(FlowAgent) if makes_branch(flow_agent=agent, work_kind=kind))',
      'sources = [SourceLink(provider="github", ref="o/r#7", url="https://github.com/o/r/pull/7", kind=kind).model_dump(mode="json")',
      '           for kind in ("issue", "pull_request")]',
      'print(json.dumps([branches, {kind: first_agent(kind) for kind in kinds}, {kind: list(flow_agents(kind)) for kind in kinds},',
      '                  list(get_args(CheckState)), list(get_args(CreateState)), list(get_args(BlockedError)), list(get_args(PrFixRefusal)),',
      '                  sources, list(flow_agents(None))]))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    const [branches, firstAgents, flows, checkStates, createStates, blocked, refusals, sources, kindless] = JSON.parse(output);
    expect(branches).toEqual(WORK_KINDS.flatMap(kind => FLOW_AGENTS.filter(agent => makesBranch(agent, kind)).map(agent => [agent, kind])).sort());
    expect(firstAgents).toEqual(Object.fromEntries(WORK_KINDS.map(kind => [kind, firstAgentFor(kind)])));
    expect(flows).toEqual(Object.fromEntries(WORK_KINDS.map(kind => [kind, [...flowFor(kind)]])));
    expect(kindless).toEqual([...flowFor(null)]);
    expect(checkStates).toEqual([...BRANCH_CHECK_STATES]);
    expect(createStates).toEqual([...BRANCH_CREATE_STATES]);
    expect(blocked).toEqual([...BRANCH_BLOCKED_ERRORS]);
    expect(refusals).toEqual([...PR_FIX_REFUSALS]);
    /* An issue's kind stays out of the JSON, which the window reads as an issue. */
    expect(sources).toEqual([
      { provider: 'github', ref: 'o/r#7', url: 'https://github.com/o/r/pull/7' },
      { provider: 'github', ref: 'o/r#7', url: 'https://github.com/o/r/pull/7', kind: 'pull_request' },
    ] satisfies SourceLink[]);
  }, 30_000);

  /* Code mode's PermissionMode sits outside the Factory contract, so a change
     there bumps no Factory API version; one unknown mode on an ask makes the
     whole Inbox snapshot fail to parse, which is how such a drift shows. */
  it.skipIf(!sidecar)('matches the paired sidecar’s engine modes, and parses the permission and folder its asks carry', () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json',
      'from cowork.coding.contracts import PermissionMode',
      'from cowork.factory.ask_records import AgentFolder, EnginePermission',
      'modes = [mode.value for mode in PermissionMode]',
      'permissions = [EnginePermission(engine_mode=mode, skips_asks=mode in ("workspace", "full_access")).model_dump(mode="json") for mode in modes]',
      'folders = [AgentFolder(path=path, base_ref=ref).model_dump(mode="json") for path, ref in [("/w/repo", "main"), ("/w/notes", None), (None, None)]]',
      'print(json.dumps([modes, permissions, folders]))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    const [modes, permissions, folders] = JSON.parse(output) as [string[], unknown[], unknown[]];
    expect([...modes].sort()).toEqual([...ENGINE_PERMISSION_MODES].sort());
    for (const permission of permissions) expect(parseAskPermission(permission)).toEqual(permission);
    for (const folder of folders) expect(parseAskAgentFolder(folder)).toEqual(folder);
    expect(() => parseAskPermission({ engine_mode: 'unknown_mode', skips_asks: false })).toThrow(MalformedBody);
  }, 30_000);

  /* Anton's write approval on a next-agent ask, with whether it holds every
     write as the sidecar decides it (AntonWriteApproval.holds_every_write),
     and the reasons the card names for an ask that Auto's unused go
     reopened, which are the sidecar's NotStartedReason values. */
  it.skipIf(!sidecar)('matches the paired sidecar’s Anton write approval and the reasons a reopened card names', () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, typing',
      'from cowork.factory.auto_mode import NOT_STARTED_REASONS',
      'from cowork.factory.permission_contracts import AntonWriteApproval, UncheckedMode',
      'modes = list(typing.get_args(UncheckedMode))',
      'approvals = [AntonWriteApproval(on=on, unchecked=mode) for on in (True, False) for mode in [*modes, None]]',
      'print(json.dumps([modes, [[a.model_dump(mode="json"), a.holds_every_write] for a in approvals], list(NOT_STARTED_REASONS)]))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    const [modes, approvals, notStarted] = JSON.parse(output) as [string[], [unknown, boolean][], string[]];
    expect([...modes].sort()).toEqual([...ANTON_UNCHECKED_MODES].sort());
    for (const [approval, holds] of approvals) {
      expect(parseAntonWriteApproval(approval)).toEqual(approval);
      expect(antonApprovalGap(parseAntonWriteApproval(approval)) === null).toBe(holds);
    }
    const named = ASK_REOPEN_REASONS.filter(reason => !(LAUNCH_FAILED_REASONS as readonly string[]).includes(reason)
      && reason !== 'mindshub_cost_records_pending');
    expect(named).toEqual(['permission_changed', 'own_login_changed', 'work_item_mode_changed']);
    expect(notStarted).toEqual(expect.arrayContaining(named));
  }, 30_000);

  /* Auto's answer on an open ask and a Claude Code writer's plan rows, as the
     sidecar's AutoAnswer and PlanPicks dump them into the snapshot's asks, and
     a hand-off's proposal that opens on the picks its agent suggested, as the
     sidecar's own _proposal stores it. The Inbox reads an `auto` or a
     `plan_picks` it can't parse as absent, so a renamed field leaves the ask
     waiting on the user and shows no rows, with no load error. The examples
     name each decision and every field of both models. */
  it.skipIf(!sidecar)("reads Auto's answers, a plan's rows and a hand-off's suggestion as the paired sidecar serves them", () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json',
      'from datetime import UTC, datetime',
      'from typing import get_args',
      'from cowork.factory.ask_records import AutoAnswer, OpenAsk, PlanPicks',
      'from cowork.factory.events import HarnessPick',
      'from cowork.factory.handoffs import Suggestion, _proposal',
      'from cowork.factory.kind_pick_contract import StartPrefill',
      'from cowork.factory.schemas import FactoryState, TodayTotals',
      'from cowork.factory.work_item_contracts import WorkItem',
      'answers = [AutoAnswer(decision="start"), AutoAnswer(decision="sign_off"), AutoAnswer(decision="approve_review_edits"),',
      '           AutoAnswer(decision="plan_accepted"), AutoAnswer(decision="answer", option="peg")]',
      'picks = [PlanPicks(running_effort="high", running_ultracode=False, suggested_effort="max", suggested_ultracode=True),',
      '         PlanPicks(running_effort=None, running_ultracode=True)]',
      'decisions = get_args(AutoAnswer.model_fields["decision"].annotation)',
      'assert {answer.decision for answer in answers} == set(decisions), decisions',
      'for model, rows in ((AutoAnswer, answers), (PlanPicks, picks)):',
      '    assert set().union(*(row.model_dump(mode="json") for row in rows)) == set(model.model_fields), model.__name__',
      'at = "2026-12-15T12:00:00Z"',
      'now = datetime.now(UTC)',
      'item = WorkItem(id="00000013-0000-4000-8000-000000000013", title="Answer it", project_id="p1", owner_user_id="u1",',
      '                work_kind="general", created_at=now, updated_at=now)',
      'opening = StartPrefill.model_validate({"prefill_source": "harness_default", "prefill": {"harness": "claude_code",',
      '    "launch_mode": "own_login", "model": None, "effort": None, "mode": "auto"}})',
      'suggested = HarnessPick(harness="claude_code", model="claude-opus-5-7", launch_mode="mindshub", ultracode=True, mode="auto", effort="max")',
      'proposal = _proposal(item=item, next_agent="answer", note=None, opening=opening, update_page_id=None,',
      '                     suggestion=Suggestion(pick=suggested, by="start_work", model_alias="opus"))',
      'updated = StartPrefill(prefill=suggested, prefill_source="kind_of_work_table", model_alias="opus")',
      'dropped = _proposal(item=item, next_agent="answer", note=None, opening=updated, update_page_id=None,',
      '                    suggestion=Suggestion(pick=suggested, by="start_work", model_alias="opus", unavailable_suggested_model=True))',
      'common = dict(project_id="p1", work_item_id=item.id, repeatedly_asking=False, repeatedly_asking_until=None,',
      '              queue_blocked=False, opened_at=at)',
      'plan = OpenAsk(ask_id="plan", kind="plan_review", session_id="build", source="hook", agent_name="Build",',
      '               summary="ExitPlanMode", harness="claude_code", answerable_in=["inbox", "tab"], plan_picks=picks[0],',
      '               auto=answers[3], **common)',
      'handoff = OpenAsk(ask_id="next", kind="next_agent", source="sidecar", agent_name=None, summary="Start Answer",',
      '                  answerable_in=["inbox"], proposal=proposal, auto=answers[0], **common)',
      'state = FactoryState(as_of_seq=2, epoch=1, open_asks=[plan, handoff], today=TodayTotals(since=at))',
      'print(json.dumps([[row.model_dump(mode="json") for row in answers], [row.model_dump(mode="json") for row in picks],',
      '                  list(decisions), json.loads(state.model_dump_json()), updated.model_dump(), dropped.model_dump()]))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    const [answers, picks, decisions, state, updated, dropped] = JSON.parse(output) as [unknown[], unknown[], string[], unknown, StartPrefill, unknown];
    expect(updated.model_alias).toBe('opus');
    const refreshed = parseAskProposal(dropped);
    expect(refreshed).toMatchObject({ model_alias: 'opus', unavailable_suggested_model: true });
    expect(refreshed?.suggestion).toBeUndefined();
    expect([...decisions].sort()).toEqual([...AUTO_DECISIONS].sort());
    for (const answer of answers) expect(parseAutoAnswer(answer)).toEqual(answer);
    for (const shown of picks) expect(parsePlanPicks(shown)).toEqual(shown);
    const [plan, handoff] = parseInboxSnapshot(state).open_asks;
    expect([plan.plan_picks, plan.auto, handoff.auto]).toEqual([picks[0], answers[3], answers[0]]);
    expect(handoff.proposal?.model_alias).toBe('opus');
    expect(handoff.proposal?.suggestion).toEqual({
      by: 'start_work', pick: { harness: 'claude_code', model: 'claude-opus-5-7', effort: 'max', ultracode: true },
    } satisfies ProposalSuggestion);
  }, 30_000);

  it.skipIf(!sidecar)('reads the resolved steps and stop ask as the paired sidecar serves them', () => {
    const answer = { decision: 'continue_step', opened_seq: 9 } satisfies FactoryAnswerBody;
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from cowork.factory.ask_records import OpenAsk',
      'from cowork.factory.handoff_answers import SkillStopAnswer',
      'from cowork.factory.schemas import FactoryState, SnapshotSessionRow, TodayTotals',
      'from cowork.factory.stage_steps import resolve_steps',
      'at = "2026-12-01T12:00:00Z"',
      'common = dict(project_id="p1", work_item_id="w1", harness="claude_code")',
      'def attempt(session_id, declaration):',
      '    steps, _ = resolve_steps(flow_agent="start_work", work_kind="feature", declaration=declaration, edits=False)',
      '    return SnapshotSessionRow(**common, session_id=session_id, name="Plan", flow_agent="start_work",',
      '        pick={"harness": "claude_code", "mode": "manual"}, stage_steps=steps, state="needs_you",',
      '        state_since=at, last_signal_at=at, watch_level="full", line_code="needs_you", owes_start_line=False, latest_page=None)',
      'card = OpenAsk(**common, ask_id="stop-1", session_id="plan-1", kind="skill_stop", skill_step_id="ux",',
      '    agent_name="Plan", summary="Approve the proposed parser change?", source="sidecar", answerable_in=["inbox"],',
      '    opened_at=at, opened_seq=9, repeatedly_asking=False, repeatedly_asking_until=None, queue_blocked=False)',
      'sessions = [attempt("plan-1", "ux: Design (stop)"), attempt("plan-2", "ux: Experience"), attempt("previous", "")]',
      'state = FactoryState(as_of_seq=9, epoch=1, sessions=sessions, open_asks=[card], today=TodayTotals(since=at))',
      'print(json.dumps([state.model_dump(mode="json"), SkillStopAnswer.model_validate_json(sys.stdin.read()).model_dump()]))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000, input: JSON.stringify(answer) });
    const [state, accepted] = JSON.parse(output);
    const parsed = parseInboxSnapshot(state);
    expect(parsed.sessions[0].stage_steps).toEqual([
      { id: 'draft', label: null, kind: 'work' }, { id: 'ticket_draft', label: null, kind: 'work' },
      { id: 'ux', label: 'Design', kind: 'stop' }, { id: 'sign_off', label: null, kind: 'stop' },
      { id: 'create_ticket', label: null, kind: 'stop' },
    ]);
    expect(parsed.sessions[1].stage_steps?.[2]).toEqual({ id: 'ux', label: 'Experience', kind: 'work' });
    expect(parsed.sessions[2].stage_steps).toBeUndefined();
    expect(parsed.open_asks[0]).toMatchObject({ kind: 'skill_stop', skill_step_id: 'ux', opened_seq: 9 });
    expect(accepted).toEqual(answer);
  }, 30_000);

  /* The window draws a stage with no declaration from its own list, and the
     sidecar reads a step report against its list, so both must name the same
     steps in the same order for each agent on each kind of work. */
  it.skipIf(!sidecar)("matches the paired sidecar's built-in steps, on each kind of work", () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from cowork.factory.stage_steps import DEFAULT_STEP_IDS, default_steps',
      'kinds = json.loads(sys.argv[1])',
      'print(json.dumps([DEFAULT_STEP_IDS,',
      '                  {agent: [[step.id for step in default_steps(agent, kind)] for kind in kinds] for agent in DEFAULT_STEP_IDS}]))',
    ].join('\n'), JSON.stringify([null, ...WORK_KINDS])], { encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual([
      AGENT_STEPS,
      Object.fromEntries(Object.keys(AGENT_STEPS).map(agent => [agent, [null, ...WORK_KINDS].map(kind => stepsFor(agent, kind))])),
    ]);
  }, 30_000);

  /* A queued ask names the open ask that holds it, which its card links to
     and its row follows (earlierAsk in FactoryAskCards.tsx). A field this
     build drops, or one the sidecar renames, leaves the link off and the
     row in the wrong place with no load error. */
  it.skipIf(!sidecar)("reads the ask that holds a queued ask as the paired sidecar serves it", () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json',
      'from cowork.factory.ask_records import OpenAsk',
      'from cowork.factory.schemas import FactoryState, TodayTotals',
      'at = "2026-12-16T12:00:00Z"',
      'common = dict(kind="sign_off", session_id="build", project_id="p1", source="mcp", agent_name="Build", work_item_id="w1",',
      '              harness="claude_code", repeatedly_asking=False, repeatedly_asking_until=None, answerable_in=["inbox"], opened_at=at)',
      'holder = OpenAsk(ask_id="holder", summary="Check the parser.", queue_blocked=False, queue_blocked_by=None, opened_seq=4, **common)',
      'held = OpenAsk(ask_id="held", summary="Check the tests.", queue_blocked=True, queue_blocked_by="holder", opened_seq=5, **common)',
      'state = FactoryState(as_of_seq=5, epoch=1, open_asks=[holder, held], today=TodayTotals(since=at))',
      'print(state.model_dump_json())',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    const [holder, held] = parseInboxSnapshot(JSON.parse(output)).open_asks;
    expect([holder.queue_blocked, holder.queue_blocked_by ?? null]).toEqual([false, null]);
    expect([held.queue_blocked, held.queue_blocked_by]).toEqual([true, 'holder']);
  }, 30_000);

  /* A draft PR ask's push and PR, and the answers its card sends. The
     sidecar's own ask (draft_prs.py's _ask, run through the broker's
     prepare_opening) carries the mcp_tool grant the Claude Code hook's ask
     carries, and its DraftPr dumps into the snapshot's ask, which leaves the
     key off every other ask. The Depends-On lines come from the sidecar's
     _published_body_tail, and the PR the allow opens gets the body followed
     by them (_push_and_open). Desktop main's OS banner reads the same
     DraftPr from the opening event's bounded preview, even when the body is
     cut there. validate_answer takes Allow once or Deny alone on a draft PR
     ask: no rule, no note and no send_back. */
  it('rejects contradictory or malformed test results and preserves a missing report', () => {
    const draft = { repo: 'acme/api', head: 'fix', base: 'main', title: 'Fix it', body: '', agent: 'build', merge_after: [] };
    expect(parseDraftPr(draft)).toEqual(draft);
    expect(parseDraftPr({ ...draft, test_result: null })).toEqual(draft);
    for (const test_result of [
      {}, { status: 'passed', failed_count: 2 }, { status: 'not_run', failed_count: 0 }, { status: 'unknown' },
      ...[undefined, 0, -1, true, '2', 0.5, Number.MAX_SAFE_INTEGER + 1].map(failed_count => ({ status: 'failed', failed_count })),
    ]) {
      expect(readDraftPr({ ...draft, test_result })).toBeNull();
      expect(() => parseDraftPr({ ...draft, test_result })).toThrow();
    }
  });

  it.skipIf(!sidecar)("matches the paired sidecar's draft PR, its question, its preview and the answers it takes", () => {
    const sent: DraftPrAnswer[] = [{ decision: 'allow_once' }, { decision: 'deny' }];
    const refused = [{ decision: 'allow_once', rule: null }, { decision: 'send_back' }, { decision: 'deny', note: 'Not yet' }, { decision: 'allow_rule' }];
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from datetime import UTC, datetime',
      'from typing import get_args',
      'from cowork.capability_tokens import SessionScope',
      'from cowork.factory.ask_answers import AskError, prepare_opening, validate_answer',
      'from cowork.factory.ask_records import Ask, AskOpenedData, DraftPr, DraftPrAgent, DraftPrFailure, DraftPrMissing, ask_row',
      'from cowork.factory.draft_prs import DRAFT_PR_AGENTS, DRAFT_PR_HOOK_TOOL, _ask, _published_body_tail, ask_summary',
      'from cowork.factory.event_stream import bounded_data',
      'from cowork.factory.events import AskOpened',
      'depends_on = ["https://github.com/mindsdb/cowork-server/pull/12"]',
      'body = "Waits for the cookie.\\n\\nPassed 50 runs.\\n"',
      'drafts = [',
      '    DraftPr(repo="mindsdb/cowork", head="jdoe/ENG-123-login-flake", base="staging", title="Fix the flaky login test", body=body,',
      '            test_result={"status":"failed","failed_count":2}, merge_after=["mindsdb/cowork-server#12"], agent="build", published_body_tail=_published_body_tail(body=body, depends_on=depends_on)),',
      '    DraftPr(repo="mindsdb/cowork-server", head="debug/sync", base="main", title="Retry the sync job", body="", agent="debug", test_result={"status":"not_run"}),',
      '    DraftPr(repo="mindsdb/cowork", head="review/fixes", base="staging", title="Address the review", body="", test_result={"status":"passed"},',
      '            merge_after=["mindsdb/cowork-server#12"], agent="review", published_body_tail=_published_body_tail(body="", depends_on=depends_on)),',
      '    DraftPr(repo="mindsdb/cowork", head="build/a", base="staging", title="A", body="", agent="build",',
      '            failure=DraftPrFailure(missing="contents", reason="No write access")),',
      '    DraftPr(repo="mindsdb/cowork", head="build/b", base="staging", title="B", body="", agent="build",',
      '            failure=DraftPrFailure(reason="The branch moved")),',
      ']',
      'scope = SessionScope(db_uri="sqlite://", user_id="u1", project_id="p1", work_item_id="w1", harness="codex_engine", flow_agent="build",',
      '                     launch_mode=None)',
      'def opening(draft):',
      '    ask = prepare_opening(ask=_ask(ask_id="draft", session_id="s1", scope=scope, draft=draft, expires_at=None), tool_name=DRAFT_PR_HOOK_TOOL)',
      '    event = AskOpened(user_id="u1", project_id="p1", session_id="s1", harness="codex_engine", work_item_id="w1", source="mcp",',
      '                      source_event_id=None, at=datetime.now(UTC),',
      '                      data=AskOpenedData(**ask.model_dump(), tool_name=DRAFT_PR_HOOK_TOOL, tool_use_id=None))',
      '    return ask, bounded_data(event=event)["draft_pr"]',
      'ask, preview = opening(drafts[0])',
      '_, long_preview = opening(drafts[0].model_copy(update={"body": "x" * 60_000}))',
      'other = Ask(ask_id="people", kind="reaches_people", session_id="s1", summary="Post to the team channel?", answerable_in=["inbox", "tab"])',
      /* The broker validates an answer against the stored row. Only a
         refusal reads as one, so a drift in the call itself fails the test. */
      'row = ask_row(ask=ask, user_id="u1", project_id="p1", source="mcp")',
      'def takes(body):',
      '    try:',
      '        validate_answer(row=row, body=body)',
      '        return True',
      '    except AskError:',
      '        return False',
      'bodies = json.loads(sys.argv[1])',
      'print(json.dumps({"drafts": [draft.model_dump(mode="json") for draft in drafts], "summaries": [ask_summary(draft=draft) for draft in drafts],',
      '                  "published": [draft.body + draft.published_body_tail for draft in drafts],',
      '                  "agents": sorted(DRAFT_PR_AGENTS), "literal": sorted(get_args(DraftPrAgent)), "missing": list(get_args(DraftPrMissing)), "ask": ask.model_dump(mode="json"),',
      '                  "preview": preview, "long_preview": long_preview, "other": other.model_dump(mode="json"),',
      '                  "takes": [takes(body) for body in bodies]}))',
    ].join('\n'), JSON.stringify([...sent, ...refused])], { encoding: 'utf8', timeout: 25_000 });
    const result = JSON.parse(output) as {
      drafts: unknown[]; summaries: string[]; published: string[]; agents: string[]; literal: string[]; missing: string[]; ask: Record<string, unknown>;
      preview: unknown; long_preview: unknown; other: Record<string, unknown>; takes: boolean[];
    };
    const question = english.asks.draftPr.question;
    result.drafts.forEach((dump, index) => {
      const draft = parseDraftPr(dump);
      expect(draft).toEqual(dump);
      expect(publishedBody(draft!)).toBe(result.published[index]);
      expect(question.replace('{head}', draft!.head).replace('{repo}', draft!.repo).replace('{base}', draft!.base)).toBe(result.summaries[index]);
    });
    /* The sidecar leaves the tail off a draft PR it adds no Depends-On lines to. */
    expect(result.drafts[1]).not.toHaveProperty('published_body_tail');
    expect(result.ask.grant).toEqual(DRAFT_PR_GRANT);
    expect(result.ask.answerable_in).toEqual(['inbox', 'tab']);
    expect(parseDraftPr(result.ask.draft_pr)).toEqual(result.drafts[0]);
    expect(readDraftPr(result.preview)).toEqual(result.drafts[0]);
    expect(readDraftPr(result.long_preview)).toMatchObject({ repo: 'mindsdb/cowork', head: 'jdoe/ENG-123-login-flake', agent: 'build' });
    expect(result.other).not.toHaveProperty('draft_pr');
    expect(parseDraftPr(result.other.draft_pr)).toBeNull();
    expect(result.agents).toEqual([...DRAFT_PR_AGENTS].sort());
    expect(result.literal).toEqual([...DRAFT_PR_AGENTS].sort());
    expect(result.missing).toEqual([...DRAFT_PR_MISSING]);
    expect(result.drafts[0]).not.toHaveProperty('failure');
    expect(result.takes).toEqual([...sent.map(() => true), ...refused.map(() => false)]);
  }, 30_000);
});

/* The Claude Code launch's routes and values, which cowork-server's
   cowork/factory/contract.py holds under the same names. A change on one
   side only turns a launch into a 404 or 422 from the sidecar, or records a
   failure reason the sidecar refuses. */
describe('harnessOffers', () => {
  it("takes each harness's own efforts, any engine level of its shape, and no effort on every harness", () => {
    expect(harnessOffers({ harness: 'claude_code', effort: 'xhigh' })).toBe(true);
    expect(harnessOffers({ harness: 'claude_code', effort: 'ultra' })).toBe(false);
    expect(harnessOffers({ harness: 'codex_tab', effort: 'ultra' })).toBe(true);
    expect(harnessOffers({ harness: 'codex_tab', effort: 'none' })).toBe(false);
    expect(harnessOffers({ harness: 'codex_engine', effort: 'none' })).toBe(true);
    expect(harnessOffers({ harness: 'codex_engine', effort: 'High' })).toBe(false);
    expect(harnessOffers({ harness: 'anton', effort: 'high' })).toBe(true);
    expect(harnessOffers({ harness: 'anton', effort: 'High' })).toBe(false);
    for (const harness of START_HARNESSES) {
      expect(harnessOffers({ harness, effort: null })).toBe(true);
      expect(harnessOffers({ harness, effort: 3 })).toBe(false);
    }
  });
});

describe('isOneOf', () => {
  it("answers whether a value is one of a list's strings, and refuses anything that is not a string", () => {
    expect(isOneOf(CLAUDE_EFFORT_LEVELS, 'high')).toBe(true);
    expect(isOneOf(CLAUDE_EFFORT_LEVELS, 'turbo')).toBe(false);
    expect(isOneOf(FLOW_AGENTS, 'coordinator')).toBe(true);
    for (const value of [null, undefined, 3, ['high'], { level: 'high' }]) expect(isOneOf(CLAUDE_EFFORT_LEVELS, value)).toBe(false);
  });
});

/* A draft PR ask's push and PR on both close checks, with the Depends-On
   line the sidecar adds after its body. */
const CHECKED_DRAFT_PR = { ...DRAFT_PR, published_body_tail: '\n\nDepends-On: https://github.com/mindsdb/cowork-server/pull/12' } satisfies DraftPr;

describe('the factory launch contract with the sidecar', () => {
  it('pins the launch routes', () => {
    expect(GO_CHECK_PATH).toBe('/api/v1/factory/launches/go');
    expect(LAUNCH_FAILED_PATH).toBe('/api/v1/factory/launches/{session_id}/failed');
    expect(HOSTED_TAB_PATH).toBe('/api/v1/factory/hosted-tabs/{session_id}');
    expect(LAUNCH_SEQ_HEADER).toBe('X-Cowork-Launch-Seq');
    expect(HOSTED_TAB_EXIT_PATH).toBe('/api/v1/factory/hosted-tabs/{session_id}/exit');
    expect(SESSION_END_PATH).toBe('/api/v1/factory/sessions/{session_id}/end');
  });

  it("pins End agent's close routes", () => {
    expect(SESSION_CLOSE_CHECK_PATH).toBe('/api/v1/factory/sessions/{session_id}/close-check');
    expect(SESSION_CLOSE_KEEP_PATH).toBe('/api/v1/factory/sessions/{session_id}/close-request/keep');
  });

  it("pins the agent tab's read of a file in an agent's working folders", () => {
    expect(SESSION_WORKTREE_FILE_PATH).toBe('/api/v1/factory/sessions/{session_id}/worktree-file');
    expect(WORKTREE_FILE_NOT_FOUND).toBe('worktree_file_not_found');
    expect(sessionWorktreeFilePath('team/s 1', '/Users/me/wt/docs/a&b #1.png'))
      .toBe('/api/v1/factory/sessions/team%2Fs%201/worktree-file?path=%2FUsers%2Fme%2Fwt%2Fdocs%2Fa%26b+%231.png');
    expect(sessionWorktreeFilePath("a$'b$&", '/x.png')).toBe("/api/v1/factory/sessions/a%24'b%24%26/worktree-file?path=%2Fx.png");
  });

  it("pins the Chat's events route, its page sizes, its kinds, and the turn openers and prompt origins it reads", () => {
    expect(SESSION_EVENTS_PATH).toBe('/api/v1/factory/sessions/{session_id}/events');
    expect(SESSION_EVENTS_DEFAULT_LIMIT).toBe(200);
    expect(SESSION_EVENTS_MAX_LIMIT).toBe(500);
    expect(SESSION_EVENT_KINDS).toEqual(['turn.started', 'turn.ended', 'tool.used', 'compacted', 'conversation.started']);
    expect(TURN_OPENERS).toEqual(['user', 'mail', 'peer_message', 'task_notification', 'resume', 'wrap_up', 'start_line']);
    expect(PROMPT_SPAN_ORIGINS).toEqual(['typed', 'pasted', 'tray_fence', 'start_line', 'mail', 'subagent']);
  });

  it('pins every harness Stop and Pause all reach, Anton included', () => {
    expect(STOP_HARNESSES).toEqual(['claude_code', 'codex_tab', 'codex_engine', 'anton']);
  });

  it("pins Stop and Pause as the stop kinds, and the English text Pause types", () => {
    expect(STOP_HOWS).toEqual(['now', 'wrap_up']);
    expect(WRAP_UP_TEXT).toBe('Write your resume card, then stop.');
  });

  it('pins the header that marks an answer to Anton as given in the Inbox', () => {
    expect(ANSWER_SOURCE_HEADER).toBe('X-Cowork-Answer-Source');
    expect(ANSWER_SOURCE_INBOX).toBe('inbox');
  });

  it("pins the anton_too_old refusal's headers and problems, and the 503 for an unconfirmed Anton start", () => {
    expect([ANTON_INSTALLED_HEADER, ANTON_REQUIRED_HEADER, ANTON_PROBLEM_HEADER])
      .toEqual(['X-Cowork-Anton-Installed', 'X-Cowork-Anton-Required', 'X-Cowork-Anton-Problem']);
    expect(ANTON_PROBLEMS).toEqual(['not_installed', 'too_old', 'missing_support']);
    expect(ANTON_START_UNCONFIRMED).toBe('anton_start_unconfirmed');
  });

  /* The waits lines state More time's minutes in words, so a new
     MORE_TIME_SECONDS needs new copy in every locale. */
  it("pins More time's route, its seconds, the copy that states them, and the frame it puts on the chat's stream", () => {
    expect(ASK_MORE_TIME_PATH).toBe('/api/v1/factory/asks/{ask_id}/more-time');
    expect(MORE_TIME_SECONDS).toBe(300);
    expect(english.asks.anton.waitsQuestion).toContain(`More time adds ${MORE_TIME_SECONDS / 60} minutes`);
    expect(english.asks.anton.waitsApproval).toContain(`More time adds ${MORE_TIME_SECONDS / 60} minutes`);
    expect(ASK_USER_EXTENDED_EVENT).toBe('response.ask_user_extended');
  });

  it("pins the records routes, their refusals, the cleanup failure, the pending delete marker, Code's refusal of a deleted engine agent and the header that names a refusal's code", () => {
    expect(SESSION_RECORDS_PATH).toBe('/api/v1/factory/sessions/{session_id}/records');
    expect(FACTORY_RECORDS_PATH).toBe('/api/v1/factory/records');
    expect(RECORDS_DELETE_REFUSALS).toEqual(['agent_running', 'unknown_agent']);
    expect(RECORDS_DELETE_REFUSAL_STATUS).toEqual({ agent_running: 409, unknown_agent: 404 });
    expect(RECORDS_DELETE_CLEANUP_FAILED).toBe('records_delete_cleanup_failed');
    expect(PENDING_RECORDS_DELETE_MARKER).toBe('.pending-records-delete');
    expect(ENGINE_RECORDS_DELETED).toBe('records_deleted');
    expect(ERROR_CODE_HEADER).toBe('X-MindsHub-Error-Code');
  });

  it('writes the pending delete marker as {"user_id", "requested_at": ISO 8601 UTC, "served_again"}', () => {
    const at = new Date(Date.UTC(2026, 11, 7, 4, 0, 0, 0));
    expect(JSON.parse(pendingRecordsDeleteJson('user-1', at, true)))
      .toEqual({ user_id: 'user-1', requested_at: '2026-12-07T04:00:00.000Z', served_again: true });
    expect(JSON.parse(pendingRecordsDeleteJson('user-1', at, false)))
      .toEqual({ user_id: 'user-1', requested_at: '2026-12-07T04:00:00.000Z', served_again: false });
  });

  it.skipIf(!process.env.FACTORY_SIDECAR_CHECKOUT)('matches the paired sidecar’s records routes, refusal statuses, cleanup failure, marker, deleted engine agent’s refusal and error code header', () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', process.env.FACTORY_SIDECAR_CHECKOUT!, 'python', '-c', [
      'import json',
      'from typing import get_args',
      'from cowork.coding.control_errors import EngineRecordsDeleted',
      'from cowork.factory import contract',
      'print(json.dumps([contract.SESSION_RECORDS_PATH, contract.FACTORY_RECORDS_PATH, list(get_args(contract.RecordsDeleteRefusal)),',
      '                  contract.PENDING_RECORDS_DELETE_MARKER, list(contract.PendingRecordsDelete.model_fields),',
      '                  dict(contract.RECORDS_DELETE_REFUSAL_STATUS), contract.RECORDS_DELETE_CLEANUP_FAILED,',
      '                  EngineRecordsDeleted.code, contract.ERROR_CODE_HEADER]))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    const marker = JSON.parse(pendingRecordsDeleteJson('u', new Date(0), false)) as Record<string, unknown>;
    expect(JSON.parse(output)).toEqual([
      SESSION_RECORDS_PATH, FACTORY_RECORDS_PATH, [...RECORDS_DELETE_REFUSALS], PENDING_RECORDS_DELETE_MARKER, Object.keys(marker),
      RECORDS_DELETE_REFUSAL_STATUS, RECORDS_DELETE_CLEANUP_FAILED, ENGINE_RECORDS_DELETED, ERROR_CODE_HEADER,
    ]);
    expect(Object.keys(marker)).toEqual(['user_id', 'requested_at', 'served_again']);
  }, 30_000);

  /* History reads the answers route: its query and page, a Send back's note
     on the hand-off, where each answer came from and a typed answer's length,
     and names a Start's answer by these fields of the go's pick. */
  const ANSWERED_PICK_FIELDS = ['harness', 'launch_mode', 'model', 'effort'] as const satisfies readonly (keyof AnsweredPick)[];
  const ANSWER_HISTORY_FIELDS = ['asks', 'next_before'] as const satisfies readonly (keyof AnswerHistoryPage)[];
  const ANSWER_HISTORY_QUERY_FIELDS = ['work_item_id', 'session_id', 'before', 'limit'] as const satisfies readonly (keyof AnswerHistoryQuery)[];
  const HANDOFF_FIELDS = ['kind', 'flow_agent', 'report_written', 'redo_of', 'note', 'continue_line', 'sent_back', 'sent_back_at', 'then', 'suggested'] as const satisfies readonly (keyof NonNullable<FactoryAsk['handoff']>)[];
  /* The window types the Sign off line when an answer's receipt says
     `continue_line`, so a receipt field renamed on one side sends no line. */
  const ANSWER_RECEIPT_FIELDS = ['ask_id', 'state', 'sent_at', 'continue_line', 'restart'] as const satisfies readonly (keyof AnswerReceipt)[];
  /* A Dismiss on a Sent kept card answers `withdrawn`, which closes the card. */
  const ANSWER_RECEIPT_STATES = ['open', 'answered', 'withdrawn'] as const satisfies readonly AnswerReceipt['state'][];
  const ANSWERED_IN = ['inbox', 'tab', 'auto'] as const satisfies readonly NonNullable<FactoryAsk['answered_in']>[];
  const ANSWER_CHARS = 'answer_chars' satisfies keyof FactoryAsk;

  it('lists every answers route field and answer source the desktop types hold', () => {
    expectTypeOf<(typeof ANSWERED_IN)[number]>().toEqualTypeOf<NonNullable<FactoryAsk['answered_in']>>();
    expectTypeOf<(typeof ANSWER_HISTORY_FIELDS)[number]>().toEqualTypeOf<keyof AnswerHistoryPage>();
    expectTypeOf<(typeof ANSWER_HISTORY_QUERY_FIELDS)[number]>().toEqualTypeOf<keyof AnswerHistoryQuery>();
    expectTypeOf<(typeof HANDOFF_FIELDS)[number]>().toEqualTypeOf<keyof NonNullable<FactoryAsk['handoff']>>();
    expectTypeOf<(typeof ANSWER_RECEIPT_FIELDS)[number]>().toEqualTypeOf<keyof AnswerReceipt>();
    expectTypeOf<(typeof ANSWER_RECEIPT_STATES)[number]>().toEqualTypeOf<AnswerReceipt['state']>();
  });

  it.skipIf(!process.env.FACTORY_SIDECAR_CHECKOUT)('matches the paired sidecar’s answers route, its query and page, and the ask fields History reads', () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', process.env.FACTORY_SIDECAR_CHECKOUT!, 'python', '-c', [
      'import json',
      'from typing import get_args',
      'from cowork.factory import contract',
      'from cowork.factory.ask_records import Ask, Handoff',
      'from cowork.factory.go_records import GoPick',
      'from cowork.factory.schemas import AnswerHistory, AnswerHistoryQuery',
      "answered_in = [value for arg in get_args(Ask.model_fields['answered_in'].annotation) for value in get_args(arg)]",
      'print(json.dumps([contract.FACTORY_ANSWERS_PATH, list(GoPick.model_fields), list(AnswerHistory.model_fields),',
      '                  list(AnswerHistoryQuery.model_fields), list(Handoff.model_fields), answered_in,',
      `                  ${JSON.stringify(ANSWER_CHARS)} in Ask.model_fields]))`,
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    const [path, pickFields, pageFields, queryFields, handoffFields, answeredIn, answerChars] =
      JSON.parse(output) as [string, string[], string[], string[], string[], string[], boolean];
    expect(path).toBe(FACTORY_ANSWERS_PATH);
    expect(pickFields).toEqual(expect.arrayContaining([...ANSWERED_PICK_FIELDS]));
    expect(pageFields).toEqual([...ANSWER_HISTORY_FIELDS]);
    expect(queryFields).toEqual([...ANSWER_HISTORY_QUERY_FIELDS]);
    expect(handoffFields).toEqual(expect.arrayContaining([...HANDOFF_FIELDS]));
    expect(answeredIn).toEqual([...ANSWERED_IN]);
    expect(answerChars).toBe(true);
  }, 30_000);

  /* A sign-off's `then` names its buttons, and its `next_pick` is the pick
     the picks pill opens on and the one-click Start sends, so a field or a
     value renamed on one side draws plain Sign off or starts on another pick. */
  it("lists every field of a sign-off's then and its next stage's pick", () => {
    expectTypeOf<(typeof SIGN_OFF_THEN_FIELDS)[number]>().toEqualTypeOf<keyof SignOffThen>();
    expectTypeOf<(typeof NEXT_STAGE_PICK_FIELDS)[number]>().toEqualTypeOf<keyof NextStagePick>();
  });

  it.skipIf(!process.env.FACTORY_SIDECAR_CHECKOUT)("matches the paired sidecar's SignOffThen, NextStagePick and SignOffGoesOn", () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', process.env.FACTORY_SIDECAR_CHECKOUT!, 'python', '-c', [
      'import json',
      'from typing import get_args',
      'from cowork.factory.ask_records import NextStagePick, SignOffGoesOn, SignOffThen',
      'print(json.dumps([list(SignOffThen.model_fields), list(NextStagePick.model_fields), list(get_args(SignOffGoesOn))]))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual([[...SIGN_OFF_THEN_FIELDS], [...NEXT_STAGE_PICK_FIELDS], [...SIGN_OFF_GOES_ON]]);
  }, 30_000);

  /* Desktop main names the refused extra folder in its launch failure, and
     the reopened ask hands it back as `launch_failure_folder`, so a field
     renamed on one side leaves the card's folder blank. */
  const LAUNCH_FAILED_REQUEST_FIELDS = ['reason', 'ask_id', 'expected_opened_seq', 'folder'] as const satisfies readonly (keyof LaunchFailedRequest)[];
  const ASK_FAILURE_FIELDS = ['launch_failure_reason', 'launch_failure_folder'] as const satisfies readonly (keyof FactoryAsk)[];

  it('lists every launch failure field the desktop sends', () => {
    expectTypeOf<(typeof LAUNCH_FAILED_REQUEST_FIELDS)[number]>().toEqualTypeOf<keyof LaunchFailedRequest>();
  });

  it.skipIf(!process.env.FACTORY_SIDECAR_CHECKOUT)('matches the paired sidecar’s launch failure body, its folder refusal and the ask’s folder', () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', process.env.FACTORY_SIDECAR_CHECKOUT!, 'python', '-c', [
      'import json, sys',
      'from pydantic import ValidationError',
      'from cowork.factory.ask_records import Ask, AskOpenedData',
      'from cowork.factory.contract import LaunchFailedRequest',
      'def takes(body):',
      '    try:',
      '        LaunchFailedRequest.model_validate(body)',
      '        return True',
      '    except ValidationError:',
      '        return False',
      'bodies = json.loads(sys.stdin.read())',
      'print(json.dumps([list(LaunchFailedRequest.model_fields), [takes(body) for body in bodies],',
      '                  [field for field in Ask.model_fields if field.startswith("launch_failure")],',
      '                  [field for field in AskOpenedData.model_fields if field.startswith("launch_failure")]]))',
    ].join('\n')], {
      input: JSON.stringify([
        { reason: 'extra_folder_unavailable', folder: '/Users/someone/work/fixtures' } satisfies LaunchFailedRequest,
        { reason: 'spawn_failed', folder: '/Users/someone/work/fixtures' } satisfies LaunchFailedRequest,
        { reason: 'extra_folder_unavailable', folder: 'a'.repeat(EXTRA_FOLDER_MAX_CHARS + 1) } satisfies LaunchFailedRequest,
      ]),
      encoding: 'utf8', timeout: 25_000,
    });
    expect(JSON.parse(output)).toEqual([[...LAUNCH_FAILED_REQUEST_FIELDS], [true, false, false], [...ASK_FAILURE_FIELDS], [...ASK_FAILURE_FIELDS]]);
    expect(fs.existsSync(path.join(process.env.FACTORY_SIDECAR_CHECKOUT!, 'cowork', 'factory', 'api_markers', `${SIGN_OFF_NEXT_START_MARKER}.md`))).toBe(true);
  }, 30_000);

  it.skipIf(!process.env.FACTORY_SIDECAR_CHECKOUT)('matches the paired sidecar’s answer receipt', () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', process.env.FACTORY_SIDECAR_CHECKOUT!, 'python', '-c', [
      'import json',
      'from typing import get_args',
      'from cowork.factory.ask_routes import AnswerReceipt',
      'from cowork.factory.auto_mode import AUTO_DECLINED',
      'from cowork.factory.plan_picks import PLAN_RESTART_UNAVAILABLE',
      "states = list(get_args(AnswerReceipt.model_fields['state'].annotation))",
      'print(json.dumps([list(AnswerReceipt.model_fields), states, PLAN_RESTART_UNAVAILABLE, AUTO_DECLINED]))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    /* The receipt's states, and the refusals of an approval whose picks can't
       hold the agent and of an answer Auto no longer gives. */
    expect(JSON.parse(output)).toEqual([[...ANSWER_RECEIPT_FIELDS], [...ANSWER_RECEIPT_STATES], PLAN_RESTART_UNAVAILABLE, AUTO_DECLINED]);
  }, 30_000);

  /* The sidecar parses each marker this side writes, a store that is never
     served again included. A marker it refuses keeps that store's records. */
  it.skipIf(!process.env.FACTORY_SIDECAR_CHECKOUT)('writes markers the paired sidecar reads, served again or not', () => {
    const bodies = [true, false].map((servedAgain) => pendingRecordsDeleteJson('user-1', new Date(0), servedAgain));
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', process.env.FACTORY_SIDECAR_CHECKOUT!, 'python', '-c', [
      'import json, sys',
      'from cowork.factory.contract import PendingRecordsDelete',
      'print(json.dumps([PendingRecordsDelete.model_validate_json(body).served_again for body in json.loads(sys.argv[1])]))',
    ].join('\n'), JSON.stringify(bodies)], { encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual([true, false]);
  }, 30_000);

  it("pins the quarantine bucket's prefix, which the app's account-data.ts names its buckets with", () => {
    expect(QUARANTINE_PREFIX).toBe('_unresolved-');
    expect(ACCOUNT_DATA_QUARANTINE_PREFIX).toBe(QUARANTINE_PREFIX);
  });

  /* The sidecar's ACCOUNTS_FOLDER mirrors desktop main's ACCOUNTS_DIR, the
     folder in the shared home that holds each other account's root, where a
     Library folder's Save and Claude Code's memory folder read every store
     on this desktop (cowork-server's cowork/factory/other_stores.py). */
  it("pins the store layout a start walks: other accounts' roots under accounts, organizations' stores under orgs, each Code root in coding", () => {
    expect(ACCOUNT_DATA_ACCOUNTS_DIR).toBe('accounts');
    expect(ORGS_FOLDER).toBe('orgs');
    expect(ACCOUNT_DATA_ORGS_DIR).toBe(ORGS_FOLDER);
    expect(STORE_CODING_FOLDER).toBe('coding');
    const accountRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-store-layout-'));
    try {
      expect(claimOrgRoot(accountRoot, 'org-a').kind).toBe('claimed');
      expect(orgStoreEnv(accountRoot, 'org-b').COWORK_CODING_DIR)
        .toBe(path.join(accountRoot, ORGS_FOLDER, 'org-b', STORE_CODING_FOLDER));
    } finally {
      fs.rmSync(accountRoot, { recursive: true, force: true });
    }
  });

  it.skipIf(!process.env.FACTORY_SIDECAR_CHECKOUT)('matches the paired sidecar’s store layout names', () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', process.env.FACTORY_SIDECAR_CHECKOUT!, 'python', '-c', [
      'import json',
      'from cowork.factory import contract',
      'print(json.dumps([contract.ACCOUNTS_FOLDER, contract.ORGS_FOLDER, contract.STORE_CODING_FOLDER]))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual([ACCOUNT_DATA_ACCOUNTS_DIR, ORGS_FOLDER, STORE_CODING_FOLDER]);
  }, 30_000);

  it("pins the variable that names this process's quarantine bucket to the sidecar", () => {
    expect(PROCESS_QUARANTINE_BUCKET_ENV).toBe('COWORK_PROCESS_QUARANTINE_BUCKET');
  });

  it.skipIf(!process.env.FACTORY_SIDECAR_CHECKOUT)('matches the paired sidecar’s quarantine bucket prefix and the variable that names the live bucket', () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', process.env.FACTORY_SIDECAR_CHECKOUT!, 'python', '-c', [
      'import json',
      'from cowork.factory import contract',
      'print(json.dumps([contract.QUARANTINE_PREFIX, contract.PROCESS_QUARANTINE_BUCKET_ENV]))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual([QUARANTINE_PREFIX, PROCESS_QUARANTINE_BUCKET_ENV]);
  }, 30_000);

  it('pins the restore routes, the relaunch intents and its refusals', () => {
    expect(HOSTED_TABS_RESTORABLE_PATH).toBe('/api/v1/factory/hosted-tabs/restorable');
    expect(HOSTED_TAB_RELAUNCH_PATH).toBe('/api/v1/factory/hosted-tabs/{session_id}/relaunch');
    expect(HOSTED_TAB_REOPEN_PATH).toBe('/api/v1/factory/hosted-tabs/{session_id}/reopen');
    expect(NEWEST_LAUNCH_SEQ_HEADER).toBe('X-Cowork-Newest-Launch-Seq');
    expect(RELAUNCH_INTENTS).toEqual(['restore', 'resume', 'reopen', 'start_again']);
    expect(RELAUNCH_REFUSALS).toEqual([
      'session_not_found', 'relaunch_unsupported', 'launch_cancelled', 'not_restorable', 'not_resumable', 'not_reopenable',
      'not_startable_again', 'branch_not_held', 'conversation_unknown', 'mcp_shim_unavailable', 'extra_folder_unavailable',
      'mindshub_cost_records_pending', 'skill_unavailable', 'skill_missing', 'skill_cycle', 'skill_files_unsupported', 'skill_paging_required', 'team_sources_unreadable',
      'reopen_unavailable', 'go_used', 'stale_passage', 'page_check_failed', 'checkout_unavailable',
    ]);
    expectTypeOf<keyof TrayReopenRequest>().toEqualTypeOf<'send_id' | 'harness_version' | 'telemetry' | 'shell_effort_override' | 'first_run_setup' | 'notes'>();
    expectTypeOf<TrayReopenRequest['notes']>().toEqualTypeOf<readonly TrayRetryNote[]>();
    expectTypeOf<keyof TrayReopenAnswer>().toEqualTypeOf<'launch' | 'send'>();
    expectTypeOf<TrayReopenAnswer['launch']>().toEqualTypeOf<RelaunchAnswer>();
    expectTypeOf<RelaunchAnswer>().toEqualTypeOf<ClaudeRelaunchAnswer | CodexRelaunchAnswer>();
    expectTypeOf<RelaunchAnswer['harness']>().toEqualTypeOf<HostedHarness>();
    expectTypeOf<RestorableTab['harness']>().toEqualTypeOf<HostedHarness>();
    expectTypeOf<RelaunchAnswer['conversation_empty']>().toEqualTypeOf<boolean>();
    expectTypeOf<ClaudeRelaunchAnswer['harness_session_id']>().toEqualTypeOf<string>();
    expectTypeOf<ClaudeRelaunchAnswer['effort']>().toEqualTypeOf<ClaudeEffortLevel | null>();
    expectTypeOf<ClaudeRelaunchAnswer['resume_effort']>().toEqualTypeOf<ClaudeEffortLevel | null>();
    expectTypeOf<ClaudeRelaunchAnswer['resume_model']>().toEqualTypeOf<string | null>();
    expectTypeOf<ClaudeRelaunchAnswer['permission_pick']>().toEqualTypeOf<PermissionModeFlag | null>();
    expectTypeOf<ClaudeRelaunchAnswer['permission_mode']>().toEqualTypeOf<PermissionModeFlag | null>();
    expectTypeOf<ClaudeRelaunchAnswer['pick_hint']>().toEqualTypeOf<null>();
    expectTypeOf<ClaudeRelaunchAnswer['start_line']>().toEqualTypeOf<string | null>();
    expectTypeOf<ClaudeRelaunchAnswer['start_line_without_plugin']>().toEqualTypeOf<string | undefined>();
    expectTypeOf<ClaudeRelaunchAnswer['worktree_resources']>().toEqualTypeOf<readonly WorktreeResource[] | undefined>();
    expectTypeOf<WorktreeResource>().toEqualTypeOf<{ readonly path: string; readonly resource_id: string }>();
    expectTypeOf<CodexRelaunchAnswer['harness_session_id']>().toEqualTypeOf<string | null>();
    expectTypeOf<CodexRelaunchAnswer['effort']>().toEqualTypeOf<CodexEffortLevel | null>();
    expectTypeOf<CodexRelaunchAnswer['resume_effort']>().toEqualTypeOf<CodexEffortLevel | null>();
    expectTypeOf<CodexRelaunchAnswer['start_line']>().toEqualTypeOf<string | null>();
    expectTypeOf<CodexRelaunchAnswer['pick_hint']>().toEqualTypeOf<string | null>();
    expectTypeOf<CodexRelaunchAnswer['permission_pick']>().toEqualTypeOf<null>();
    expectTypeOf<RestorableTab['state']>().toEqualTypeOf<SessionState>();
  });

  const sidecar = process.env.FACTORY_SIDECAR_CHECKOUT;

  it.skipIf(!sidecar)('reads the paired Factory dependency graph and pins its routes and receipt header', () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json',
      'from cowork.coding.skill_layers import SkillLayers',
      'from cowork.coding.skill_runtime import resolve_factory_graph',
      'from cowork.factory import skill_layer_contract as c',
      'from cowork.factory.contract import PROJECT_SKILLS_OFF_HEADER',
      'graph = resolve_factory_graph(work_kind="feature", flow_agent="build", harness="claude_code", layers=SkillLayers())',
      'print(json.dumps([c.FACTORY_SKILL_DEPENDENCIES_PATH, c.FACTORY_SESSION_SKILLS_PATH,',
      '                  c.FACTORY_SESSION_SKILL_FILES_PATH, PROJECT_SKILLS_OFF_HEADER, graph.preview.model_dump()]))',
    ].join('\n')], { encoding: 'utf8', timeout: 30_000 });
    const [previewPath, pinsPath, filesPath, receiptHeader, body] = JSON.parse(output);
    expect([previewPath, pinsPath, filesPath, receiptHeader]).toEqual([
      FACTORY_SKILL_DEPENDENCIES_PATH, FACTORY_SESSION_SKILLS_PATH, FACTORY_SESSION_SKILL_FILES_PATH, PROJECT_SKILLS_OFF_HEADER,
    ]);
    const preview = parseSkillPreview(body);
    expect(preview.roots).toEqual(['feature', 'kickoff-ticket']);
    expect(preview.refusal).toBeNull();
    expect(preview.skills.map(skill => skill.name).sort()).toEqual(['cowork-review', 'feature', 'findings-format', 'kickoff-ticket', 'work-item-format']);
  }, 35_000);

  /* The window shows one general line for a code it doesn't know, so this
     checks that it knows each code the sidecar can give, and has a sentence
     for each reason a step declaration can't be followed. */
  it.skipIf(!sidecar)('reads each warning and each declaration reason the paired sidecar can give on a skill check', () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json',
      'from typing import get_args',
      'from cowork.coding.skill_runtime import FactorySkillWarning',
      'from cowork.factory.stage_steps import StepsErrorCode',
      'codes = get_args(FactorySkillWarning.model_fields["code"].annotation)',
      'warnings = [FactorySkillWarning(code=code, name="build", parent="plan") for code in codes]',
      'warnings += [FactorySkillWarning(code="skill_step_invalid", name="build", reason=reason) for reason in get_args(StepsErrorCode)]',
      'print(json.dumps([warning.model_dump() for warning in warnings]))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    const served: FactorySkillPreview['warnings'] = JSON.parse(output);
    const read = parseSkillPreview({ roots: [], skills: [], warnings: served, refusal: null }).warnings;
    const withReason = (warnings: FactorySkillPreview['warnings']) => warnings.map(warning => ({ ...warning, reason: warning.reason ?? null }));
    expect(withReason(read)).toEqual(withReason(served));
    expect(served.map(warning => warning.code)).toEqual(expect.arrayContaining(['skill_stop_reserved', 'skill_stop_replaced', 'skill_steps_unused']));
    const reasons = served.flatMap(warning => warning.reason ?? []);
    expect(reasons.length).toBeGreaterThan(0);
    expect(reasons.filter(reason => stepsReasonKey(reason) === null)).toEqual([]);
  }, 30_000);

  it.skipIf(!sidecar)("matches the paired sidecar's kinds of work, their stages and a stage's save", () => {
    const fields = {
      StageSkill: ['name', 'state', 'layer', 'source_name', 'replaced'] as const satisfies readonly (keyof StageSkill)[],
      KindStage: [
        'flow_agent', 'skill', 'factory_skill', 'steps', 'slots', 'rename_steps', 'remove_steps', 'steps_from_kind', 'steps_are_mine',
        'steps_below', 'shared_kinds', 'steps_invalid', 'steps_lock', 'skill_lock', 'send_back_to',
      ] as const satisfies readonly (keyof KindStage)[],
      KindVersion: ['form', 'has_text', 'applies'] as const satisfies readonly (keyof KindVersion)[],
      KindStages: ['work_kind', 'skill', 'version', 'reset_deletes', 'lock', 'stages'] as const satisfies readonly (keyof KindStages)[],
      FactoryKindStages: ['project_id', 'kinds'] as const satisfies readonly (keyof FactoryKindStages)[],
    };
    const step: KindStageStep = { id: 'design_spec', label: 'Design spec', kind: 'stop' };
    const writes: readonly KindStageWrite[] = [
      { skill: 'my-review' }, { skill: null }, { steps: null, shown: [step] },
      { steps: [{ label: 'Design spec', waits: true }, { id: 'risks', label: 'Risks', waits: false }, { id: 'draft' }],
        shown: [{ id: 'draft', label: null, kind: 'work' }] },
      { steps: [{ id: 'draft', label: 'Read the logs', waits: false }, { id: 'ticket_draft' }], shown: [] },
    ];
    /* A save the sidecar must refuse: steps without the ones shown, and a skill with them. */
    const refused = [{ steps: null }, { steps: [{ id: 'draft' }], shown: null }, { skill: 'my-review', shown: [] }];
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from typing import get_args',
      'from pydantic import ValidationError',
      'from cowork.factory import kind_stage_contract as c',
      'from cowork.factory.auto_mode import AUTO_SIGN_OFF_AGENTS',
      'from cowork.factory.schemas import factory_api_markers',
      'from cowork.factory.stage_steps import StageStep',
      'from cowork.schemas.skills import AdaptedForm',
      'names, step, writes, refused = json.loads(sys.argv[1])',
      'def takes(write):',
      '    try: c.KindStageWrite.model_validate(write)',
      '    except ValidationError: return False',
      '    return True',
      'def takes_label(length): return takes({"steps": [{"label": "x" * length, "waits": False}], "shown": []})',
      'def literal(model, field): return get_args(model.model_fields[field].annotation)',
      'below, applies = literal(c.KindStage, "steps_below"), literal(c.KindVersion, "applies")',
      'skill_locks = get_args(literal(c.KindStage, "skill_lock")[0])',
      'print(json.dumps([c.FACTORY_KIND_STAGES_PATH, {n: list(getattr(c, n).model_fields) for n in names["models"]},',
      '                  [get_args(v) for v in (c.StageSkillState, c.KindLock, c.StageLock)],',
      '                  [below, [form.value for form in AdaptedForm], applies, skill_locks, sorted(AUTO_SIGN_OFF_AGENTS)],',
      '                  [takes(write) for write in writes + refused], [takes_label(n) for n in names["label"]],',
      '                  StageStep.model_validate(step).model_dump(), "kind-stages" in factory_api_markers()]))',
    ].join('\n'), JSON.stringify([
      { models: Object.keys(fields), label: [STAGE_STEP_LABEL_MAX, STAGE_STEP_LABEL_MAX + 1] }, step, writes, refused,
    ])], { encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual([
      FACTORY_KIND_STAGES_PATH, fields, [[...STAGE_SKILL_STATES], [...KIND_LOCKS], [...STAGE_LOCKS]],
      [[...STEPS_BELOW], [...KIND_VERSION_FORMS], [...KIND_VERSION_APPLIES], [...STAGE_SKILL_LOCKS], [...AUTO_SIGN_OFF_AGENTS].sort()],
      [...writes.map(() => true), ...refused.map(() => false)], [true, false], step, true,
    ]);
  }, 30_000);

  /* The sidecar's restore models, each validated with a body the desktop
     types accept, and their dumps read back through the desktop parsers.
     A field renamed on one side fails every restore and every Resume. The
     relaunch answer is a union on harness, so each variant takes its own
     bodies, and both name every field. A Claude Code Start again's start
     line for an agent without Cowork's skills and its worktrees' resources
     come back as sent, and a relaunch with neither leaves both out. */
  it.skipIf(!sidecar)("matches the paired sidecar's restore routes, literals and models", () => {
    const codexId = '019a8c3e-7b2f-7d10-9c4e-2f1a6b8d0e31';
    const tab = {
      session_id: '9e4a6b1c-2d3e-4f50-8a61-7b8c9d0e1f23', launch_seq: 41, name: 'build-12b', flow_agent: 'build',
      work_item_id: '00000012-0000-4000-8000-000000000012', work_item_title: 'Fix the export', project_label: null, state: 'working', interrupted_step: true, inspect_only: false, tab_open: true,
      project_id: '75ede942-5d41-457a-83bb-ac8ca2a5ec20', launch_mode: 'own_login', conversation_empty: false, claude_config_dir: null,
      cwd: '/Users/me/wt/agent', worktree: 'wt_1',
      pid: 4242, harness: 'claude_code', harness_session_id: '3b2f6a9e-1c44-4d5e-9e8a-6f0b2a1c7d55',
      kept_on_quit: { plans: 1, questions: 2, requests: 0 },
    } satisfies RestorableTab;
    const coordinator = {
      ...tab, session_id: '0b6c9d1e-2f3a-4b5c-8d6e-7f8091a2b3c4', name: 'coord-alpha', flow_agent: 'coordinator',
      work_item_id: null, work_item_title: null, project_label: 'alpha', state: 'idle', interrupted_step: false, tab_open: false, pid: null,
      harness_session_id: null,
    } satisfies RestorableTab;
    const codexTab = {
      ...tab, session_id: '5d1e7a2b-3c4d-4e5f-8a6b-7c8d9e0f1a2b', name: 'build-13', harness: 'codex_tab', harness_session_id: codexId,
    } satisfies RestorableTab;
    const list = { tabs: [tab, coordinator, codexTab] } satisfies RestorableTabs;
    const request = { intent: 'resume', skill_paging: true, launch_mode: 'own_login', harness_version: '2.1.336', telemetry: 'cowork', shell_effort_override: 'high', first_run_setup: true, prompt_follows: true, for_picks: true } satisfies RelaunchRequest;
    const bare = { intent: 'restore', harness_version: null, telemetry: 'user_exporter' } satisfies RelaunchRequest;
    const hostedRestore = { ...bare, launch_mode: 'mindshub' } satisfies RelaunchRequest;
    const shared = {
      session_id: tab.session_id, launch_seq: 42, name: tab.name, flow_agent: 'build', work_item_id: '00000012-0000-4000-8000-000000000012',
      cwd: '/Users/me/wt/00000012-0000-4000-8000-000000000012', worktree: 'wt_1', extra_dirs: ['/Users/me/wt/other'], conversation_empty: false, memory_md: '# Memory\n', auto_memory_directory: null,
      plugin_skills: [{ name: 'findings-format', markdown: '# Save your findings\n', files: [{ path: 'references/lint.md', text: '# Lint\n' }] }], sideload_locked: false, hooks_locked: false, tab_open: true,
      ports: { PORT: 41000 }, extra_folders: ['/Users/me/notes'], library_folders: ['/Users/me/team-notes'], read_folders: ['/Users/me/alpha/library/images'],
      plugin_skills_next: 1, factory_plugin_enabled: true,
      claude_trust: NO_CLAUDE_TRUST,
    } as const;
    const answer = {
      ...shared, harness: 'claude_code', claude_config_dir: process.cwd(), harness_session_id: tab.harness_session_id, model: 'claude-sonnet-5-5', effort: 'xhigh',
      launch_mode: 'own_login', memory_without_plugin: 'Follow the approved work item.\n\n# Memory\n',
      ultracode: true, resume_effort: 'xhigh', resume_model: 'claude-sonnet-5-5', permission_pick: 'acceptEdits', permission_mode: 'default',
      start_line: null, trust_step: false, ask_first: false, plan_approved: false, pick_hint: null,
      claude_trust: {
        trusted_resources: ['repo-a'], declined_resources: ['repo-b'], trusted_folders: ['/Users/me/notes'], declined_folders: ['/Users/me/scratch'],
        declined_checkouts: ['/Users/me/code/repo-b'],
      },
    } satisfies ClaudeRelaunchAnswer;
    const codexResume = {
      ...shared, harness: 'codex_tab', harness_session_id: codexId, model: 'gpt-6-astra', effort: 'ultra', resume_effort: 'high',
      ultracode: false, resume_model: null, permission_pick: null, permission_mode: null, start_line: null, trust_step: false,
      ask_first: true, plan_approved: false, pick_hint: null,
    } satisfies CodexRelaunchAnswer;
    const codexAnswers = [
      codexResume,
      { ...codexResume, plan_approved: true },
      { ...codexResume, harness_session_id: null },
      { ...codexResume, harness_session_id: null, pick_hint: 'Start work on work item 00000012 (small fix).' },
      { ...codexResume, harness_session_id: null, start_line: 'Start work on work item 00000012 (small fix).' },
      { ...codexResume, harness_session_id: null, trust_step: true, ask_first: false },
    ] satisfies CodexRelaunchAnswer[];
    const held = { ...answer, permission_mode: 'plan', permission_pick_holds: true, held_plan_go: { permission_mode: 'acceptEdits', line: 'Your plan is approved. Go on to Code.', note: 'Keep the old flag.' } } satisfies ClaudeRelaunchAnswer;
    const startAgain = {
      ...answer, conversation_empty: true, start_line: 'Start work on work item 00000012 (small fix). Load your Factory skills first.',
      start_line_without_plugin: 'Start work on work item 00000012 (small fix).',
      worktree_resources: [{ path: shared.cwd, resource_id: 'repo-a' }, { path: shared.extra_dirs[0], resource_id: 'repo-c' }],
    } satisfies ClaudeRelaunchAnswer;
    const answers: RelaunchAnswer[] = [answer, held, ...codexAnswers, startAgain];
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from typing import Literal, get_args, get_origin',
      'from pydantic import TypeAdapter',
      'from cowork.factory.contract import (HOSTED_TAB_RELAUNCH_PATH, HOSTED_TAB_REOPEN_PATH, HOSTED_TABS_RESTORABLE_PATH, NEWEST_LAUNCH_SEQ_HEADER,',
      '    ClaudeRelaunchAnswer, CodexRelaunchAnswer, HeldPlanGo, RelaunchAnswer, RelaunchIntent, RelaunchRefusal,',
      '    RelaunchRequest, RestorableTab, RestorableTabs, WorktreeResource)',
      'listed, request, bare, hosted_restore, answers, start_again = json.load(sys.stdin)',
      'for model, body in [(RestorableTabs, listed), *((RestorableTab, row) for row in listed["tabs"]), (RelaunchRequest, request)]:',
      '    model.model_validate(body)',
      '    assert set(body) == set(model.model_fields), (model.__name__, tuple(body), tuple(model.model_fields))',
      'assert not RelaunchRequest.model_validate(bare).skill_paging',
      'assert RelaunchRequest.model_validate(request).skill_paging',
      'assert not RelaunchRequest.model_validate(bare).prompt_follows',
      'assert not RelaunchRequest.model_validate(bare).for_picks',
      'assert RelaunchRequest.model_validate(hosted_restore).launch_mode == "mindshub"',
      'relaunch = TypeAdapter(RelaunchAnswer)',
      'dumps = []',
      'for body in answers:',
      '    model = ClaudeRelaunchAnswer if body["harness"] == "claude_code" else CodexRelaunchAnswer',
      '    parsed = relaunch.validate_python(body)',
      '    assert type(parsed) is model, (body["harness"], type(parsed).__name__)',
      '    left_out = {"held_plan_go", "permission_pick_holds", "start_line_without_plugin", "sub_session", "worktree_resources"}',
      '    assert set(body) - left_out == set(model.model_fields) - left_out, (model.__name__, tuple(body), tuple(model.model_fields))',
      '    dumps.append(relaunch.dump_python(parsed, mode="json"))',
      'def values(annotation):',
      '    if get_origin(annotation) is Literal:',
      '        return list(get_args(annotation))',
      '    return [value for arg in get_args(annotation) for value in values(arg)]',
      'claude, codex = ClaudeRelaunchAnswer.model_fields, CodexRelaunchAnswer.model_fields',
      'again = relaunch.dump_python(relaunch.validate_python(start_again), mode="json")',
      'assert type(relaunch.validate_python(start_again)) is ClaudeRelaunchAnswer',
      'relaunch_fields = [again["start_line_without_plugin"], again["worktree_resources"], sorted(WorktreeResource.model_fields),',
      '    [name in dumps[0] for name in ("start_line_without_plugin", "worktree_resources")]]',
      'print(json.dumps([HOSTED_TABS_RESTORABLE_PATH, HOSTED_TAB_RELAUNCH_PATH, HOSTED_TAB_REOPEN_PATH, NEWEST_LAUNCH_SEQ_HEADER, values(RelaunchIntent), values(RelaunchRefusal),',
      '    values(RestorableTab.model_fields["state"].annotation), [values(fields[name].annotation) for fields in (claude, codex) for name in ("effort", "resume_effort")],',
      '    values(claude["permission_pick"].annotation), values(claude["permission_mode"].annotation),',
      '    set(claude) - set(codex) == {"project_id", "launch_mode", "claude_config_dir", "held_plan_go", "permission_pick_holds", "start_line_without_plugin", "worktree_resources"}',
      '    and not set(codex) - set(claude),',
      '    RestorableTabs.model_validate(listed).model_dump(mode="json"), dumps,',
      '    [values(HeldPlanGo.model_fields["permission_mode"].annotation), sorted(HeldPlanGo.model_fields), "held_plan_go" in claude], relaunch_fields]))',
    ].join('\n')], { input: JSON.stringify([list, request, bare, hostedRestore, [{ ...answer, project_id: null }, { ...held, project_id: null },
      ...codexAnswers.map(body => ({ ...body, memory_without_plugin: null })), { ...startAgain, project_id: null }], { ...startAgain, project_id: null }]), encoding: 'utf8', timeout: 25_000 });
    const [
      listPath, relaunchPath, reopenPath, newestHeader, intents, refusals, states, efforts, picks, modes, sameFields, listDump, answerDumps, heldGo,
      relaunchFields,
    ] = JSON.parse(output);
    expect(relaunchFields).toEqual([
      startAgain.start_line_without_plugin, startAgain.worktree_resources, ['path', 'resource_id'], [false, false],
    ]);
    /* A held approval's go: the modes it starts in, and its fields. Its line
       is the sidecar's own, which the desktop types as it comes. */
    expect(heldGo).toEqual([[...HELD_PLAN_GO_MODES], ['line', 'note', 'permission_mode'], true]);
    expect([listPath, relaunchPath, reopenPath, newestHeader]).toEqual([HOSTED_TABS_RESTORABLE_PATH, HOSTED_TAB_RELAUNCH_PATH, HOSTED_TAB_REOPEN_PATH, NEWEST_LAUNCH_SEQ_HEADER]);
    expect(intents).toEqual([...RELAUNCH_INTENTS]);
    expect([...refusals].sort()).toEqual([...RELAUNCH_REFUSALS].sort());
    expect(states).toEqual([...SESSION_STATES]);
    /* Each harness's answer takes its own efforts. */
    expect(efforts).toEqual([[...CLAUDE_EFFORT_LEVELS], [...CLAUDE_EFFORT_LEVELS], [...CODEX_EFFORT_LEVELS], [...CODEX_EFFORT_LEVELS]]);
    expect([...picks].sort()).toEqual([...PERMISSION_MODE_FLAGS].sort());
    expect([...modes].sort()).toEqual([...PERMISSION_MODE_FLAGS].sort());
    expect(sameFields).toBe(true);
    expect(parseRestorableTabs(listDump)).toEqual(list.tabs);
    expect(answerDumps.map((dump: unknown) => parseRelaunchAnswer(dump, tab.session_id))).toEqual(answers);
  }, 30_000);

  /* The go check's body on a Codex tab's trust step, and the spawn row a
     Codex tab sends with no conversation id yet or the Codex one a restore
     resumed, each with the Codex home its process runs with, and one that
     runs the trust step. A Claude Code row leaves the home and trust_step
     out, and so does a Codex row past its trust step or whose home the
     sidecar would refuse. The sidecar's verdict on each home, under its
     macOS and Linux rule and its Windows one, is desktop main's
     (sidecarTakesConfigDir), except that desktop main also leaves off some
     Windows homes the sidecar takes, never the other way round. The sidecar
     refuses a Claude Code spawn with no v4 id in record_spawned, past the
     model. */
  it.skipIf(!sidecar)("matches the paired sidecar's Codex go check and spawn bodies, harnesses and conversation id", () => {
    const go = {
      ask_id: 'ask_1', session_id: '9e4a6b1c-2d3e-4f50-8a61-7b8c9d0e1f23', telemetry: 'cowork', harness_version: '0.174.0',
      harness: 'codex_tab', trust_step: true, skill_paging: true, skill_warning_revision: 'a'.repeat(64),
      expected_opened_seq: 17, allow_failed_setup: false,
    } satisfies GoCheckRequest;
    const claudeGo = { ...go, harness: 'claude_code', trust_step: false, shell_effort_override: 'high', first_run_setup: true } satisfies GoCheckRequest;
    const homeless = {
      harness_session_id: null, pid: 4242, cwd: '/Users/me/wt/00000012-0000-4000-8000-000000000012', worktree: 'wt_1', extra_dirs: ['/Users/me/wt/other'],
      resume_effort: 'high', permission_pick: null, cowork_tools: 'flags',
    } satisfies HostedTabSpawned;
    const spawned = {
      ...homeless, codex_home: '/Users/me/.codex', trust_step: false, bypass_available: null, claude_config_dir: null, trust_folders: [],
    } satisfies HostedTabSpawned;
    const claude = { ...homeless, harness_session_id: go.session_id, claude_config_dir: '/Users/me/hosted-profile' } satisfies HostedTabSpawned;
    const resumed = { ...spawned, harness_session_id: '019a8c3e-7b2f-7d10-9c4e-2f1a6b8d0e31' } satisfies HostedTabSpawned;
    const trustStep = { ...spawned, trust_step: true } satisfies HostedTabSpawned;
    const longest = { ...spawned, codex_home: '/' + 'a'.repeat(CODEX_HOME_MAX_CHARS - 1) } satisfies HostedTabSpawned;
    const posixHomes = [
      '/Users/me/.codex', '//codex', longest.codex_home, longest.codex_home + 'a', '', 'codex', '~/.codex', '/Users/me/\0/.codex',
      'C:\\Users\\me\\.codex',
    ];
    /* The sidecar's own Windows cases come first, and both sides must agree on each. */
    const windowsCases = ['C:\\Users\\me\\.codex', 'D:/codex', '\\\\server\\share\\codex', '\\codex-home', '/codex-home', 'C:codex', 'codex'];
    const windowsEdges = [
      'C:\\', 'c:/codex', '\\\\server\\share', '//server/share/codex', '\\\\server\\\\share', '\\\\server', '\\\\server\\', '\\\\\\codex',
      '\\\\?\\C:\\codex', '\\\\?\\C:', '\\\\?\\UNC\\server', '\\\\?\\UNC\\server\\share\\codex', '\\\\.\\pipe', '\\\\.\\pipe\\codex',
      '\\\\?.\\codex', '?:\\codex', 'C:\\Users\\me\\\0codex', 'C:\\' + 'a'.repeat(CODEX_HOME_MAX_CHARS - 3), 'C:\\' + 'a'.repeat(CODEX_HOME_MAX_CHARS - 2),
    ];
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from pathlib import PurePosixPath, PureWindowsPath',
      'from typing import get_args',
      'from pydantic import TypeAdapter, ValidationError',
      'from cowork.factory import contract',
      'from cowork.factory.contract import CODEX_CONVERSATION_ID_PATTERN, CODEX_HOME_MAX_CHARS, GoCheckRequest, HostedHarness, HostedTabSpawned',
      'from cowork.factory.go_records import CODEX_START_LINE_SHELL',
      'go, claude_go, spawns, homeless, claude, posix_homes, windows_homes = json.load(sys.stdin)',
      'assert set(claude_go) == set(GoCheckRequest.model_fields)',
      'for payload in (go, claude_go):',
      '    assert GoCheckRequest.model_validate(payload).model_dump(include=set(payload)) == payload',
      'for body in spawns:',
      '    assert HostedTabSpawned.model_validate(body).model_dump() == body',
      '    assert set(body) == set(HostedTabSpawned.model_fields)',
      'assert HostedTabSpawned.model_validate(claude).model_dump(include=set(claude)) == claude',
      'bare = HostedTabSpawned.model_validate(homeless)',
      'assert bare.claude_config_dir is None',
      'assert (bare.codex_home, bare.trust_step, bare.bypass_available) == (None, False, None)',
      'assert HostedTabSpawned.model_validate({**homeless, "bypass_available": True}).bypass_available is True',
      'try:',
      '    HostedTabSpawned.model_validate({**homeless, "trust_step": "true"})',
      'except ValidationError:',
      '    pass',
      'else:',
      '    raise AssertionError("took a trust_step that is no boolean")',
      'def takes(flavor, homes):',
      '    contract.PurePath = flavor',
      '    verdicts = []',
      '    for home in homes:',
      '        try:',
      '            HostedTabSpawned.model_validate({**homeless, "codex_home": home})',
      '        except ValidationError:',
      '            verdicts.append(False)',
      '        else:',
      '            verdicts.append(True)',
      '    return verdicts',
      'verdicts = [takes(PurePosixPath, posix_homes), takes(PureWindowsPath, windows_homes)]',
      'print(json.dumps([get_args(HostedHarness), CODEX_CONVERSATION_ID_PATTERN, CODEX_START_LINE_SHELL, CODEX_HOME_MAX_CHARS, verdicts]))',
    ].join('\n')], {
      input: JSON.stringify([go, claudeGo, [spawned, resumed, trustStep, longest], homeless, claude, posixHomes, [...windowsCases, ...windowsEdges]]),
      encoding: 'utf8', timeout: 25_000,
    });
    const [harnesses, pattern, shell, homeMax, [posixTakes, windowsTakes]] = JSON.parse(output);
    expect(harnesses).toEqual([...HOSTED_HARNESSES]);
    expect(pattern).toBe(CODEX_CONVERSATION_ID_PATTERN.source);
    expect(shell).toBe(CODEX_START_LINE_SHELL);
    expect(homeMax).toBe(CODEX_HOME_MAX_CHARS);
    for (const platform of ['darwin', 'linux'] as const) {
      expect(posixHomes.map((home) => sidecarTakesConfigDir(home, platform))).toEqual(posixTakes);
    }
    const windowsSends = [...windowsCases, ...windowsEdges].map((home) => sidecarTakesConfigDir(home, 'win32'));
    expect(windowsSends.slice(0, windowsCases.length)).toEqual(windowsTakes.slice(0, windowsCases.length));
    expect(windowsCases.filter((_home, i) => windowsTakes[i])).toEqual(['C:\\Users\\me\\.codex', 'D:/codex', '\\\\server\\share\\codex']);
    expect([...windowsCases, ...windowsEdges].filter((_home, i) => windowsSends[i] && !windowsTakes[i])).toEqual([]);
    /* Of the edges, desktop main sends a drive's root and a UNC share in each spelling. It leaves off a server with no
       share, which Python 3.13 takes and 3.12 refuses, the device namespace, a drive that is no letter, a NUL, and a
       home past the bound. */
    expect(windowsEdges.filter((_home, i) => windowsSends[windowsCases.length + i])).toEqual([
      'C:\\', 'c:/codex', '\\\\server\\share', '//server/share/codex', '\\\\server\\\\share', 'C:\\' + 'a'.repeat(CODEX_HOME_MAX_CHARS - 3),
    ]);
  }, 30_000);

  it("pins the Claude Code folder trust route, its marker, bound and refusals, the fields its folders carry, and the launch answers' field", () => {
    expect(FACTORY_PROJECT_CLAUDE_TRUST_PATH).toBe('/api/v1/factory/projects/{project_id}/claude-trust');
    expect(CLAUDE_TRUST_MARKER).toBe('claude-folder-trust');
    expect([CLAUDE_TRUST_TARGET_UNKNOWN, [...CLAUDE_TRUST_TARGET_KINDS]]).toEqual(['claude_trust_target_unknown', ['repository', 'extra_folder']]);
    expect(CLAUDE_TRUST_TARGET_MAX_CHARS).toBe(4096);
    expect(CLAUDE_TRUST_ROOT_REFUSALS).toEqual(['git_unknown', 'inside_repository', 'no_checkout_root', 'foreign_git_dir', 'not_allowed', 'missing']);
    expectTypeOf<ClaudeTrustTarget['working']>().toEqualTypeOf<boolean | undefined>();
    expectTypeOf<ClaudeTrustWaitFolder['inside']>().toEqualTypeOf<string | undefined>();
    expectTypeOf<ClaudeTrustWaitFolder['inside_name']>().toEqualTypeOf<string | undefined>();
    expectTypeOf<Extract<ClaudeTrustReading, { kind: 'trusted' }>['root']>().toEqualTypeOf<string | undefined>();
    expectTypeOf<Extract<ClaudeTrustReading, { kind: 'not_trusted' }>['root']>().toEqualTypeOf<string | undefined>();
    expectTypeOf<GoCheckAnswer['claude_trust']>().toEqualTypeOf<ClaudeTrust>();
    expectTypeOf<RelaunchAnswer['claude_trust']>().toEqualTypeOf<ClaudeTrust>();
  });

  it("pins the Project's Shared context route", () => {
    expect(FACTORY_PROJECT_SHARED_CONTEXT_PATH).toBe('/api/v1/factory/projects/{project_id}/shared-context');
  });

  it("pins the Project's extra folders: their route, bounds and Save's refusals, the header that names a refused folder, and the launch answers' field", () => {
    expect(FACTORY_PROJECT_EXTRA_FOLDERS_PATH).toBe('/api/v1/factory/projects/{project_id}/extra-folders');
    expect([EXTRA_FOLDERS_MAX, EXTRA_FOLDER_MAX_CHARS]).toEqual([16, 1024]);
    expect(LAUNCH_EXTRA_FOLDERS_MAX).toBe(EXTRA_FOLDERS_MAX + 1);
    expect(EXTRA_FOLDER_REFUSAL_CODES).toEqual([
      'folder_not_absolute', 'folder_missing', 'not_a_folder', 'inside_private_storage', 'contains_private_storage',
      'user_config_folder', 'overlaps_project_folder', 'overlaps_library_folder', 'unsupported_characters',
    ]);
    expect(ERROR_FOLDER_HEADER).toBe('X-MindsHub-Error-Folder');
    for (const refusals of [GO_REFUSALS, RELAUNCH_REFUSALS, LAUNCH_FAILED_REASONS]) expect(refusals).toContain('extra_folder_unavailable');
    expectTypeOf<GoCheckPick['extra_folders']>().toEqualTypeOf<readonly string[]>();
    expectTypeOf<RelaunchAnswer['extra_folders']>().toEqualTypeOf<readonly string[]>();
  });

  /* Checked by `npm run typecheck:test`; the assertions do nothing at run time. */
  it("pins the launch answers' Library folders field", () => {
    expectTypeOf<GoCheckPick['library_folders']>().toEqualTypeOf<readonly string[]>();
    expectTypeOf<RelaunchAnswer['library_folders']>().toEqualTypeOf<readonly string[]>();
  });

  /* Checked by `npm run typecheck:test`; the assertions do nothing at run time. */
  it("pins the launch answers' read folders field and its bound", () => {
    expect(READ_FOLDERS_MAX).toBe(4);
    expectTypeOf<GoCheckPick['read_folders']>().toEqualTypeOf<readonly string[]>();
    expectTypeOf<RelaunchAnswer['read_folders']>().toEqualTypeOf<readonly string[]>();
  });

  /* The sidecar leaves read_folders out of the go and relaunch answers when
     the list is empty, so parseGoCheckAnswer and parseRelaunchAnswer read a
     missing field as no folders, never as a sidecar older than this
     desktop. */
  it.skipIf(!sidecar)("leaves the launch answers' read folders optional in the paired sidecar", () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json',
      'from cowork.factory import contract',
      'models = (contract.GoCheckAnswer, contract.ClaudeRelaunchAnswer, contract.CodexRelaunchAnswer)',
      'print(json.dumps([model.model_fields["read_folders"].is_required() for model in models]))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual([false, false, false]);
  }, 30_000);

  /* The go and relaunch answers both require library_folders, as
     parseGoCheckAnswer and parseRelaunchAnswer do, so an answer without the
     field reads as a sidecar older than this desktop and never as no
     Library folders. */
  it.skipIf(!sidecar)("requires the launch answers' Library folders in the paired sidecar", () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json',
      'from cowork.factory import contract',
      'models = (contract.GoCheckAnswer, contract.ClaudeRelaunchAnswer, contract.CodexRelaunchAnswer)',
      'print(json.dumps([model.model_fields["library_folders"].is_required() for model in models]))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual([true, true, true]);
  }, 30_000);

  it('pins the go refusals, the headers that name a refused skill, and the layers they name', () => {
    expect(GO_REFUSALS).toEqual([
      'go_not_found', 'go_used', 'go_auto_own_login', 'go_auto_skips_asks', 'go_unsupported', 'go_invalid_origin',
      'go_work_item_closed', 'go_cancelled', 'mcp_shim_unavailable', 'go_changed', 'engine_start_failed',
      'engine_worktree_not_ready', 'folder_busy', 'project_not_found', 'coordinator_running', 'extra_folder_unavailable',
      'mindshub_cost_records_pending', 'anton_too_old', 'anton_git_source_unwritable', 'anton_port_name_not_supported',
      'anton_worktree_not_ready', 'anton_start_failed', 'skill_unavailable', 'skill_warnings_changed', 'skill_missing', 'skill_cycle',
      'skill_files_unsupported', 'skill_paging_required', 'team_sources_unreadable',
    ]);
    expect([ERROR_SKILL_HEADER, ERROR_SKILL_LAYER_HEADER, ERROR_SKILL_SOURCE_HEADER])
      .toEqual(['X-MindsHub-Error-Skill', 'X-MindsHub-Error-Skill-Layer', 'X-MindsHub-Error-Skill-Source']);
    expect(REFUSED_SKILL_LAYERS).toEqual(['managed', 'yours', 'team']);
    expectTypeOf<RefusedSkill['layer']>().toEqualTypeOf<RefusedSkillLayer>();
    expectTypeOf<Extract<RefusedSkill, { layer: 'team' }>['source']>().toEqualTypeOf<string>();
  });

  /* The header names, and the layers above the built-in that the layer
     header names, read from the paired sidecar. */
  it.skipIf(!sidecar)("matches the paired sidecar's skill refusal headers and the layers they name", () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json',
      'from typing import get_args',
      'from cowork.coding.skill_layers import SkillLayer',
      'from cowork.factory import contract',
      'print(json.dumps([[contract.ERROR_SKILL_HEADER, contract.ERROR_SKILL_LAYER_HEADER, contract.ERROR_SKILL_SOURCE_HEADER],',
      '    [layer for layer in get_args(SkillLayer) if layer != "built_in"]]))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual([[ERROR_SKILL_HEADER, ERROR_SKILL_LAYER_HEADER, ERROR_SKILL_SOURCE_HEADER], [...REFUSED_SKILL_LAYERS]]);
  }, 30_000);

  it("pins the skill layer reads' routes, layers, states, refusals and answers", () => {
    expect(FACTORY_SKILL_LAYERS_PATH).toBe('/api/v1/factory/skill-layers');
    expect(SKILL_LAYERS_MARKER).toBe('skill-layers');
    expect(FACTORY_API_MARKERS).toContain(SKILL_LAYERS_MARKER);
    expect(FACTORY_SKILL_SOURCE_UPDATE_PATH).toBe('/api/v1/factory/skill-sources/{source_id}/update');
    expect(skillSourceUpdatePath('src/1 a')).toBe(FACTORY_SKILL_SOURCE_UPDATE_PATH.replace('{source_id}', 'src%2F1%20a'));
    expect(SKILL_LAYERS).toEqual(['managed', 'yours', 'team', 'built_in']);
    expect(SKILL_LAYERS.filter(layer => layer !== 'built_in')).toEqual([...REFUSED_SKILL_LAYERS]);
    expect(SKILL_LAYER_STATES).toEqual(['resolved', 'unavailable']);
    expect(SKILL_SOURCE_UPDATE_REFUSALS).toEqual(['skill_source_not_found', 'skill_source_unavailable', 'team_sources_unreadable']);
    expect(TEAM_SOURCES_UNREADABLE).toBe('team_sources_unreadable');
    expectTypeOf<SkillLayerState['state']>().toEqualTypeOf<(typeof SKILL_LAYER_STATES)[number]>();
    expectTypeOf<SkillLayerState['layer']>().toEqualTypeOf<SkillLayer>();
    expectTypeOf<Extract<SkillLayerWinner, { layer: 'team' }>>().toEqualTypeOf<{
      readonly state: 'resolved'; readonly version: string | null; readonly replaced: readonly SkillLayer[];
    } & { readonly layer: 'team'; readonly source_id: string; readonly source_name: string }>();
    expectTypeOf<Exclude<SkillLayerWinner, { layer: 'team' }>['layer']>().toEqualTypeOf<'managed' | 'yours' | 'built_in'>();
    expectTypeOf<Exclude<SkillLayerWinner, { layer: 'team' }>['source_id' | 'source_name']>().toEqualTypeOf<null>();
    expectTypeOf<Extract<SkillLayerUnavailable, { layer: 'team' }>['source_name']>().toEqualTypeOf<string>();
    expectTypeOf<Exclude<SkillLayerUnavailable, { layer: 'team' }>['source_name']>().toEqualTypeOf<null>();
    expectTypeOf<SkillLayerAnswer>().toEqualTypeOf<{
      readonly project_id: string | null; readonly project_name: string | null; readonly error: 'team_sources_unreadable' | null;
      readonly skills: Readonly<Record<string, SkillLayerState>>;
    }>();
    expectTypeOf<FactorySkillLayers>().toEqualTypeOf<{
      readonly kinds: Readonly<Record<WorkKind, string>>; readonly agents: Readonly<Record<FlowAgent, string>>;
      readonly default: SkillLayerAnswer; readonly projects: readonly SkillLayerAnswer[];
    }>();
    expectTypeOf<SkillSourceUpdate>().toEqualTypeOf<{
      readonly source_id: string; readonly name: string; readonly applied_revision: string; readonly available_revision: string;
      readonly patch: string; readonly truncated: boolean;
    }>();
    expectTypeOf<SkillSourceUpdateRefusal>().toEqualTypeOf<(typeof SKILL_SOURCE_UPDATE_REFUSALS)[number]>();
  });

  /* The skill layer reads' bodies as the sidecar's own models take them: an
     answer for every Project that holds each state (a team winner, your own
     and a managed one, the built-in, a team and an own skill that can't be
     read, and a Project whose team sources can't be read), with the slug maps
     and slugs as the sidecar names them, and an update. Each model names the
     same fields, and the routes and layers read the same. */
  it.skipIf(!sidecar)("matches the paired sidecar's skill layer reads, layers, slugs and models", () => {
    const layers = {
      ...SKILL_LAYERS_FIXTURE,
      default: {
        ...SKILL_LAYERS_FIXTURE.default,
        skills: { ...SKILL_LAYERS_FIXTURE.default.skills, 'find-and-fix': SKILL_YOURS_UNAVAILABLE_FIXTURE },
      },
    } satisfies FactorySkillLayers;
    const states = [SKILL_BUILT_IN_FIXTURE, SKILL_YOURS_FIXTURE, SKILL_TEAM_FIXTURE, SKILL_MANAGED_FIXTURE,
      SKILL_TEAM_UNAVAILABLE_FIXTURE, SKILL_YOURS_UNAVAILABLE_FIXTURE] satisfies SkillLayerState[];
    const update = {
      source_id: 'src_3f9a1c2e', name: 'factory-skills', applied_revision: '9f1c2ab4d7e0', available_revision: '0b7d6e5f4a3c',
      patch: '--- a/SKILL.md\n+++ b/SKILL.md\n', truncated: true,
    } satisfies SkillSourceUpdate;
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from typing import get_args',
      'from cowork.factory import skill_layer_contract as c',
      'from cowork.factory.starter_skills import AGENT_SKILLS, FACTORY_SKILL_SLUGS, KIND_SKILLS',
      'layers, states, update = json.load(sys.stdin)',
      'assert c.FactorySkillLayers.model_validate(layers).model_dump(mode="json") == layers',
      'assert c.SkillSourceUpdate.model_validate(update).model_dump(mode="json") == update',
      'assert set(layers) == set(c.FactorySkillLayers.model_fields)',
      'for answer in [layers["default"], *layers["projects"]]:',
      '    assert set(answer) == set(c.SkillLayerAnswer.model_fields), answer',
      'models = {"resolved": c.SkillLayerWinner, "unavailable": c.SkillLayerUnavailable}',
      'for state in states:',
      '    assert set(state) == set(models[state["state"]].model_fields), state',
      'assert set(update) == set(c.SkillSourceUpdate.model_fields)',
      'print(json.dumps([c.FACTORY_SKILL_LAYERS_PATH, c.FACTORY_SKILL_SOURCE_UPDATE_PATH, list(get_args(c.SkillLayer)),',
      '    KIND_SKILLS, AGENT_SKILLS, sorted(FACTORY_SKILL_SLUGS)]))',
    ].join('\n')], { input: JSON.stringify([layers, states, update]), encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual([
      FACTORY_SKILL_LAYERS_PATH, FACTORY_SKILL_SOURCE_UPDATE_PATH, [...SKILL_LAYERS], SKILL_KIND_SKILLS_FIXTURE, SKILL_AGENT_SKILLS_FIXTURE,
      [...SKILL_SLUGS_FIXTURE],
    ]);
  }, 30_000);

  /* Save's bodies, each validated by the sidecar model that takes it, with
     the route, the bounds, the refusal codes in Save's order and the folder
     header read from the paired sidecar, and the bound the go check's and
     relaunch's `extra_folders` take, which counts the Library folder too. */
  it.skipIf(!sidecar)("matches the paired sidecar's extra folders route, bounds, refusals and models", () => {
    const listed = { project_id: '75ede942-5d41-457a-83bb-ac8ca2a5ec20', folders: ['/Users/me/notes', '/Users/me/prompts'] } satisfies ExtraFolders;
    const write = { folders: ['/Users/me/notes'] } satisfies ExtraFoldersWrite;
    const refused = { code: 'folder_missing', folder: 'notes' } satisfies ExtraFolderRefusalDetail;
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from cowork.factory import contract',
      'listed, write, refused = json.load(sys.stdin)',
      'for model, body in [(contract.ExtraFolders, listed), (contract.ExtraFoldersWrite, write), (contract.ExtraFolderRefusalDetail, refused)]:',
      '    model.model_validate(body)',
      '    assert set(body) == set(model.model_fields), (model.__name__, tuple(body), tuple(model.model_fields))',
      'answers = (contract.GoCheckAnswer, contract.ClaudeRelaunchAnswer, contract.CodexRelaunchAnswer)',
      'bounds = [[rule.max_length for rule in model.model_fields["extra_folders"].metadata if getattr(rule, "max_length", None) is not None]',
      '          for model in answers]',
      'print(json.dumps([contract.FACTORY_PROJECT_EXTRA_FOLDERS_PATH, contract.EXTRA_FOLDERS_MAX, contract.EXTRA_FOLDER_MAX_CHARS,',
      '    [code.value for code in contract.ExtraFolderRefusalCode], contract.ERROR_FOLDER_HEADER, contract.LAUNCH_EXTRA_FOLDERS_MAX, bounds]))',
    ].join('\n')], { input: JSON.stringify([listed, write, refused]), encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual([
      FACTORY_PROJECT_EXTRA_FOLDERS_PATH, EXTRA_FOLDERS_MAX, EXTRA_FOLDER_MAX_CHARS, [...EXTRA_FOLDER_REFUSAL_CODES], ERROR_FOLDER_HEADER,
      LAUNCH_EXTRA_FOLDERS_MAX, [[LAUNCH_EXTRA_FOLDERS_MAX], [LAUNCH_EXTRA_FOLDERS_MAX], [LAUNCH_EXTRA_FOLDERS_MAX]],
    ]);
  }, 30_000);

  /* The Claude Code folder trust read, its PUT's body, its refusal and the
     launch answers' field, each validated by the sidecar model that takes it,
     with the route, the refusal code, the target kinds and the target bound
     read from the paired sidecar. The read lists a session's working folder
     as `working` and leaves the field out on every other target. */
  it.skipIf(!sidecar)("matches the paired sidecar's Claude Code folder trust route, refusal, bound and models", () => {
    const listed = {
      project_id: '75ede942-5d41-457a-83bb-ac8ca2a5ec20',
      targets: [
        { kind: 'repository', target: 'repo-a', name: 'app', folder: '/Users/me/code/app', library: false, working: true },
        { kind: 'extra_folder', target: '/Users/me/notes', name: 'notes', folder: '/Users/me/notes', library: true },
      ],
      answers: [{ kind: 'repository', target: 'repo-a', trusted: true }, { kind: 'extra_folder', target: '/Users/me/notes', trusted: false }],
    } satisfies ClaudeTrustAnswers;
    const write = { answers: [{ kind: 'repository', target: 'repo-b', trusted: false }] } satisfies ClaudeTrustWrite;
    const refused = { code: CLAUDE_TRUST_TARGET_UNKNOWN, kind: 'extra_folder', target: '/Users/me' } satisfies ClaudeTrustRefusalDetail;
    const launch = {
      trusted_resources: ['repo-a'], declined_resources: ['repo-b'], trusted_folders: ['/Users/me/notes'], declined_folders: [],
      declined_checkouts: ['/Users/me/code/repo-b'],
    } satisfies ClaudeTrust;
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from cowork.factory import contract',
      'listed, write, refused, launch = json.load(sys.stdin)',
      'for model, body in [(contract.ClaudeTrustAnswers, listed), (contract.ClaudeTrustWrite, write),',
      '                    (contract.ClaudeTrustRefusalDetail, refused), (contract.ClaudeTrust, launch)]:',
      '    model.model_validate(body)',
      '    assert set(body) == set(model.model_fields), (model.__name__, tuple(body), tuple(model.model_fields))',
      'assert set(listed["answers"][0]) == set(contract.ClaudeTrustAnswer.model_fields)',
      'assert set(listed["targets"][0]) == set(contract.ClaudeTrustTarget.model_fields)',
      'assert contract.ClaudeTrustAnswers.model_validate(listed).model_dump(mode="json") == listed',
      'print(json.dumps([contract.FACTORY_PROJECT_CLAUDE_TRUST_PATH, contract.CLAUDE_TRUST_TARGET_UNKNOWN,',
      '    contract.CLAUDE_TRUST_SESSION_UNKNOWN,',
      '    [kind.value for kind in contract.ClaudeTrustTargetKind], contract.ClaudeTrust().model_dump(mode="json"),',
      '    contract.CLAUDE_TRUST_TARGET_MAX_CHARS]))',
    ].join('\n')], { input: JSON.stringify([listed, write, refused, launch]), encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual([
      FACTORY_PROJECT_CLAUDE_TRUST_PATH, CLAUDE_TRUST_TARGET_UNKNOWN, CLAUDE_TRUST_SESSION_UNKNOWN, [...CLAUDE_TRUST_TARGET_KINDS], NO_CLAUDE_TRUST,
      CLAUDE_TRUST_TARGET_MAX_CHARS,
    ]);
  }, 30_000);

  /* The folders a Claude Code spawn waits to trust, each validated by the
     sidecar model that takes it, with its bounds and its marker read from the
     paired sidecar. A folder inside a repository's checkout names that
     checkout's path as `inside`, and the row's and the event's copy add its
     display name as `inside_name`. */
  it.skipIf(!sidecar)("matches the paired sidecar's Claude Code trust wait list", () => {
    const working = {
      kind: 'repository', target: 'res_1', name: 'app', folder: '/Users/me/wt/app', library: false, working: true, answerable: true,
    } satisfies ClaudeTrustWaitFolder;
    const library = {
      kind: 'extra_folder', target: '/Users/me/pages', name: 'pages', folder: '/Users/me/pages', library: true, working: false, answerable: false,
    } satisfies ClaudeTrustWaitFolder;
    const inside = {
      kind: 'extra_folder', target: '/Users/me/code/cowork/docs', name: 'docs', folder: '/Users/me/code/cowork/docs', library: false, working: false,
      answerable: false, inside: '/Users/me/code/cowork',
    } satisfies ClaudeTrustWaitFolder;
    const named = { ...inside, inside_name: 'cowork' } satisfies ClaudeTrustWaitFolder;
    const longest = { ...working, folder: '/' + 'a'.repeat(CLAUDE_TRUST_WAIT_FOLDER_MAX_CHARS - 1) } satisfies ClaudeTrustWaitFolder;
    const spawn = {
      harness_session_id: '9e4a6b1c-2d3e-4f50-8a61-7b8c9d0e1f23', pid: 4242, cwd: working.folder, worktree: 'wt_1', extra_dirs: [library.folder],
      resume_effort: 'high', permission_pick: null, cowork_tools: 'flags', trust_folders: [working, library],
    } satisfies HostedTabSpawned;
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from pydantic import ValidationError',
      'from cowork.factory import contract',
      'folders, spawn, past = json.load(sys.stdin)',
      'for body in folders:',
      '    assert contract.ClaudeTrustWaitFolder.model_validate(body).model_dump(mode="json") == body',
      '    assert set(body) | {"inside", "inside_name"} == set(contract.ClaudeTrustWaitFolder.model_fields)',
      'assert contract.HostedTabSpawned.model_validate(spawn).model_dump(mode="json", include=set(spawn)) == spawn',
      'for body in past:',
      '    try:',
      '        contract.ClaudeTrustWaitFolder.model_validate(body)',
      '    except ValidationError:',
      '        pass',
      '    else:',
      '        raise AssertionError(body)',
      'print(json.dumps([contract.CLAUDE_TRUST_WAIT_FOLDERS_MAX, contract.CLAUDE_TRUST_WAIT_FOLDER_MAX_CHARS]))',
    ].join('\n')], {
      input: JSON.stringify([
        [working, library, inside, named, longest], spawn, [{ ...longest, folder: longest.folder + 'a' }, { ...working, extra: 1 }, { ...inside, inside: '' }, { ...named, inside_name: '' }],
      ]),
      encoding: 'utf8', timeout: 25_000,
    });
    expect(JSON.parse(output)).toEqual([CLAUDE_TRUST_WAIT_FOLDERS_MAX, CLAUDE_TRUST_WAIT_FOLDER_MAX_CHARS]);
    expect(fs.existsSync(path.join(sidecar!, 'cowork', 'factory', 'api_markers', `${CLAUDE_TRUST_WAIT_MARKER}.md`))).toBe(true);
  }, 30_000);

  /* The setting's answer and the PATCH's body, each validated by the
     sidecar model that takes it, with the route read from the paired sidecar. */
  it.skipIf(!sidecar)("matches the paired sidecar's Shared context route and models", () => {
    const read = { project_id: '75ede942-5d41-457a-83bb-ac8ca2a5ec20', enabled: true } satisfies ProjectSharedContext;
    const write = { enabled: false } satisfies ProjectSharedContextWrite;
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from cowork.factory import contract, shared_context',
      'read, write = json.load(sys.stdin)',
      'for model, body in [(shared_context.SharedContext, read), (shared_context.SharedContextWrite, write)]:',
      '    model.model_validate(body)',
      '    assert set(body) == set(model.model_fields), (model.__name__, tuple(body), tuple(model.model_fields))',
      'print(json.dumps(contract.FACTORY_PROJECT_SHARED_CONTEXT_PATH))',
    ].join('\n')], { input: JSON.stringify([read, write]), encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toBe(FACTORY_PROJECT_SHARED_CONTEXT_PATH);
  }, 30_000);

  it('pins the message sessions setting and the send gate', () => {
    expect(FACTORY_PROJECT_MESSAGE_SESSIONS_PATH).toBe('/api/v1/factory/projects/{project_id}/message-sessions');
    expect(SEND_GATE_PATH).toBe('/api/v1/factory/hooks/send-gate');
    expect([MESSAGE_SESSIONS_MAX, MESSAGE_SESSION_NAME_MAX_CHARS, MESSAGE_SESSION_WILDCARD, MESSAGE_SESSION_WILDCARD_MIN_CHARS]).toEqual([16, 100, '*', 3]);
    expect(MESSAGE_SESSION_REFUSAL_CODES).toEqual(['too_many', 'empty', 'too_long', 'invalid_characters', 'wildcard_too_wide']);
  });

  /* The setting's bodies and the send gate's question and answer, each
     validated by the sidecar model that takes or gives it. */
  it.skipIf(!sidecar)("matches the paired sidecar's message sessions setting and send gate", () => {
    const read = { project_id: '75ede942-5d41-457a-83bb-ac8ca2a5ec20', names: ['Release notes', 'Docs *'] } satisfies MessageSessions;
    const write = { names: ['Release notes'] } satisfies MessageSessionsWrite;
    const refusal = { code: 'wildcard_too_wide', name: '*' } satisfies MessageSessionRefusalDetail;
    const question = { tool_use_id: 'toolu_1', to: 'Release notes', target: { name: 'Release notes', session_id: 'session-1', socket: '/tmp/cc-socks/1.sock' } } satisfies SendGateQuestion;
    const answer = { decision: 'deny', reason: 'Not listed.', own_agent: false } satisfies SendGateAnswer;
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from cowork.factory import contract, credentials, send_gate',
      'models = [contract.MessageSessions, contract.MessageSessionsWrite, contract.MessageSessionRefusalDetail,',
      '          send_gate.SendGateRequest, send_gate.SendGateAnswer]',
      'bodies = json.load(sys.stdin)',
      'for model, body in zip(models, bodies, strict=True):',
      '    model.model_validate_json(json.dumps(body))',
      '    assert set(body) == set(model.model_fields), (model.__name__, tuple(body), tuple(model.model_fields))',
      'send_gate.SendGateRequest.model_validate_json(json.dumps({**bodies[3], "target": None}))',
      'print(json.dumps([contract.FACTORY_PROJECT_MESSAGE_SESSIONS_PATH, credentials.SEND_GATE_PATH, contract.MESSAGE_SESSIONS_MAX,',
      '    contract.MESSAGE_SESSION_NAME_MAX_CHARS, contract.MESSAGE_SESSION_WILDCARD, contract.MESSAGE_SESSION_WILDCARD_MIN_CHARS,',
      '    [code.value for code in contract.MessageSessionRefusalCode]]))',
    ].join('\n')], { input: JSON.stringify([read, write, refusal, question, answer]), encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual([
      FACTORY_PROJECT_MESSAGE_SESSIONS_PATH, SEND_GATE_PATH, MESSAGE_SESSIONS_MAX, MESSAGE_SESSION_NAME_MAX_CHARS,
      MESSAGE_SESSION_WILDCARD, MESSAGE_SESSION_WILDCARD_MIN_CHARS, [...MESSAGE_SESSION_REFUSAL_CODES],
    ]);
  }, 30_000);

  it.skipIf(!sidecar)('matches submitted input and rule decisions in the paired sidecar', () => {
    const origins = ['typed', 'pasted'] as const;
    const decisions = ['save', 'drop'] as const;
    const recorded = ['save', 'edit', 'drop'] as const;
    type RuleAnswer = Exclude<Extract<AskAnswer, { items: unknown }>, ChangeAnswer>;
    expectTypeOf<typeof origins[number]>().toEqualTypeOf<WindowSpan['origin']>();
    expectTypeOf<typeof decisions[number]>().toEqualTypeOf<RuleAnswer['items'][number]['decision']>();
    expectTypeOf<typeof recorded[number]>().toEqualTypeOf<NonNullable<RuleItem['decision']>>();
    const source = [
      'import json',
      'from cowork.factory.input_contracts import SubmittedInput, WindowSpan',
      'from cowork.factory.rule_decisions import RuleChoice',
      'from cowork.factory.ask_records import RuleItem',
      'choice = RuleChoice.model_json_schema()["properties"]',
      'item = RuleItem.model_json_schema()["properties"]',
      'def choices(prop): return next(option["enum"] for option in prop["anyOf"] if "enum" in option)',
      'print(json.dumps([SubmittedInput.model_json_schema()["properties"]["spans"]["maxItems"],',
      '    WindowSpan.model_json_schema()["properties"]["origin"]["enum"], choices(choice["rule_kind"]),',
      '    choice["decision"]["enum"], choices(item["decision"])]))',
    ].join('\n');
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', source],
      { encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual([MAX_INPUT_SPANS, origins, RULE_KINDS, decisions, recorded]);
  }, 30_000);

  it.skipIf(!sidecar)('matches the paired sidecar’s private hook body limit', () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c',
      'from cowork.factory.hooks import MAX_HOOK_BYTES; print(MAX_HOOK_BYTES)',
    ], { encoding: 'utf8', timeout: 25_000 });
    expect(Number(output)).toBe(MAX_HOOK_BYTES);
  }, 30_000);

  /* A repository fact rides the rule card as a RuleItem whose scope is
     `repository`. The sidecar's model must take a rule and a fact as the card
     reads them and give each back unchanged, leaving the repository fields
     out of an ordinary rule. */
  it.skipIf(!sidecar)("reads the paired sidecar's rule items, a repository fact among them", () => {
    const rule = {
      slot: 'rules', text: 'Use a retry limit.', rule_kind: 'always', decision: null, quote: 'cap retries at three',
      quote_turn_id: 'turn-5', scope: 'project', replaces: null, learned_by_anton: false,
    } satisfies RuleItem;
    const fact = {
      slot: 'lessons', text: 'Run the tests with uv run pytest -x.', rule_kind: null, decision: null, quote: null,
      quote_turn_id: null, scope: 'repository', repo: 'github.com/mindsdb/cowork-server', repo_name: 'cowork-server',
      command: 'uv run pytest -x', evidence_seq: 41, replaces: null, learned_by_anton: false,
    } satisfies RuleItem;
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from typing import get_args',
      'from cowork.factory.ask_records import RuleItem',
      'items = json.load(sys.stdin)',
      'print(json.dumps([get_args(RuleItem.model_fields["scope"].annotation),',
      '    [RuleItem.model_validate(item).model_dump(mode="json") for item in items]]))',
    ].join('\n')], { input: JSON.stringify([rule, fact]), encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual([[...RULE_SCOPES], [rule, fact]]);
  }, 30_000);

  /* The window reads a rule card's item as one of RuleItem's two branches
     (asks/types.ts): a quoted item that names no repository, or a repository
     fact that names its repository and the repository's name and sits in
     lessons. The sidecar's own validator must refuse each item that fits
     neither branch, as the window's parser does. */
  it.skipIf(!sidecar)("refuses the rule items the paired sidecar's RuleItem refuses", () => {
    const base = { text: 'Run make test.', rule_kind: null, quote: null, quote_turn_id: null, replaces: null, learned_by_anton: false };
    const items = [
      { ...base, scope: 'repository', slot: 'lessons', repo_name: 'svc' },
      { ...base, scope: 'repository', slot: 'lessons', repo: 'github.com/example-org/svc' },
      { ...base, scope: 'repository', slot: 'rules', repo: 'github.com/example-org/svc', repo_name: 'svc' },
      { ...base, scope: 'project', slot: 'rules', repo: 'github.com/example-org/svc' },
      { ...base, scope: 'global', slot: 'lessons', repo_name: 'svc' },
    ];
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from pydantic import ValidationError',
      'from cowork.factory.ask_records import RuleItem',
      'def refused(item):',
      '    try:',
      '        RuleItem.model_validate(item)',
      '    except ValidationError:',
      '        return True',
      '    return False',
      'print(json.dumps([refused(item) for item in json.load(sys.stdin)]))',
    ].join('\n')], { input: JSON.stringify(items), encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual(items.map(() => true));
    for (const item of items) {
      const card = ask('rule-1', { kind: 'rule_proposal', rules: [item as unknown as RuleItem] });
      expect(() => parseInboxSnapshot({ epoch: 1, as_of_seq: 3, open_asks: [card] })).toThrow(MalformedBody);
    }
  }, 30_000);

  it.skipIf(!sidecar)("reads a plan estimate and closed work item hours from the paired sidecar's snapshot", () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'from cowork.factory.ask_records import OpenAsk',
      'from cowork.factory.schemas import FactoryState, SnapshotWorkItem, TodayTotals',
      'at = "2026-12-14T12:00:00Z"',
      'card = OpenAsk(ask_id="plan", kind="plan_review", session_id="build", project_id="p1", source="hook",',
      '    agent_name="Build", summary="ExitPlanMode", work_item_id="open", harness="claude_code",',
      '    estimate_text="3 to 6 h after the go", repeatedly_asking=False, repeatedly_asking_until=None,',
      '    queue_blocked=False, answerable_in=["inbox", "tab"], opened_at=at)',
      'done = SnapshotWorkItem(id="closed", title="Retry the sync job", project_id="p1", owner_user_id="owner",',
      '    state="done", closed_reason="done", took_hours=4.5, first_estimate_high_hours=4,',
      '    created_at=at, updated_at=at, changed_seq=2, takes_linear_ticket=False, start_sign_off=None, repositories=[])',
      'print(FactoryState(as_of_seq=2, epoch=1, open_asks=[card], work_items=[done], today=TodayTotals(since=at)).model_dump_json())',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    const state = parseInboxSnapshot(JSON.parse(output));
    expect(state.open_asks[0].estimate_text).toBe('3 to 6 h after the go');
    expect(state.work_items[0].took_hours).toBe(4.5);
    expect(state.work_items[0].first_estimate_high_hours).toBe(4);
  }, 30_000);

  /* The Inbox parses the whole snapshot at once, so one card it refuses hides
     every card. The sidecar's own snapshot model must give a repository fact
     on a rule card, open and recently saved, and an outside edit of a
     repository's facts in a form the Inbox reads. */
  it.skipIf(!sidecar)("parses the paired sidecar's snapshot with a repository fact and a repository outside edit", () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'from cowork.factory.ask_records import MemoryChange, OpenAsk, RuleItem',
      'from cowork.factory.schemas import FactoryState, TodayTotals',
      'common = dict(project_id="p1", source="mcp", agent_name="Build", repeatedly_asking=False,',
      '    repeatedly_asking_until=None, queue_blocked=False, answerable_in=["inbox"], opened_at="2026-12-11T00:00:00Z")',
      'fact = RuleItem(slot="lessons", text="Run the tests with make test.", scope="repository",',
      '    repo="github.com/example-org/svc", repo_name="svc", command="make test", evidence_seq=56)',
      'card = OpenAsk(ask_id="rule-1", kind="rule_proposal", summary="Build wants to remember 1 fact", rules=[fact], **common)',
      'change = OpenAsk(ask_id="memory-change-1", kind="memory_change", summary="Facts about svc changed outside Cowork",',
      '    memory_change=MemoryChange(slot="lessons", scope="repository", repo="github.com/example-org/svc",',
      '        external_version_id="3", diff="+a line"), **{**common, "source": "sidecar"})',
      'print(FactoryState(as_of_seq=90, epoch=1, open_asks=[card, change], recent_rule_saves=[card],',
      '    today=TodayTotals(since="2026-12-11T00:00:00Z")).model_dump_json())',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    const snapshot = parseInboxSnapshot(JSON.parse(output));
    expect(snapshot.open_asks.map(row => row.ask_id)).toEqual(['rule-1', 'memory-change-1']);
    expect(snapshot.open_asks[0].rules?.[0]).toMatchObject({ scope: 'repository', repo_name: 'svc', command: 'make test', evidence_seq: 56 });
    expect(snapshot.open_asks[1].memory_change).toMatchObject({ scope: 'repository', repo: 'github.com/example-org/svc' });
    expect(snapshot.recent_rule_saves).toHaveLength(1);
  }, 30_000);

  /* The coordinator's change card (asks/CoordinatorChangeCard.tsx): its
     row's actions, results and refusals, and the 409 reason of an answer to
     a card that gained a row, as the sidecar names them. Each refusal the
     sidecar can record words a reason of its own on the card, never the
     plain one for a code this build doesn't know. */
  /* The English Inbox catalog's plain text at a dotted key, which each
     refusal reason is. */
  const englishInbox = (key: string): string => {
    const text = key.split('.').reduce<unknown>((at, part) => (at as Record<string, unknown>)[part], inboxWords);
    if (typeof text !== 'string') throw new Error(`No English Inbox text at ${key}`);
    return text;
  };

  it.skipIf(!sidecar)("matches the paired sidecar's change card names, and words each refusal it records", () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json',
      'from typing import get_args',
      'from cowork.factory.ask_records import WorkItemChangeAction',
      'from cowork.factory.contract import CARD_CHANGED, WORK_ITEM_CHANGE_REFUSALS, WorkItemChangeOutcome',
      'print(json.dumps([list(get_args(WorkItemChangeAction)), list(get_args(WorkItemChangeOutcome)),',
      '    list(WORK_ITEM_CHANGE_REFUSALS), CARD_CHANGED]))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    const [actions, outcomes, refusals, cardChanged] = JSON.parse(output) as [string[], string[], string[], string];
    expect([actions, outcomes, refusals, cardChanged]).toEqual([
      [...WORK_ITEM_CHANGE_ACTIONS], [...WORK_ITEM_CHANGE_OUTCOMES], [...WORK_ITEM_CHANGE_REFUSALS], CARD_CHANGED,
    ]);
    const unknown = changeRefusalText(englishInbox, null);
    for (const code of refusals) {
      expect(isOneOf(WORK_ITEM_CHANGE_REFUSALS, code)).toBe(true);
      const text = changeRefusalText(englishInbox, code as WorkItemChangeRefusal);
      expect(text).not.toBe(unknown);
      expect(text).toBe(englishInbox(CHANGE_REFUSAL_KEYS[code as WorkItemChangeRefusal]));
    }
    expect(changeRefusalText(englishInbox, WORK_KIND_FIXED)).toBe('The kind of work can no longer change.');
  }, 30_000);

  /* Apply selected sends the ticked rows with `apply` true and Dismiss sends
     every row with `apply` false, each index once. The sidecar's own model
     must take both as sent. */
  it.skipIf(!sidecar)("sends change card answers the paired sidecar's ChangeAnswer takes", () => {
    const answers: ChangeAnswer[] = [
      { items: [{ index: 0, apply: true }, { index: 1, apply: false }] },
      { items: [{ index: 0, apply: false }, { index: 1, apply: false }] },
    ];
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from cowork.factory.change_decisions import ChangeAnswer',
      'print(json.dumps([ChangeAnswer.model_validate(body).model_dump(mode="json") for body in json.load(sys.stdin)]))',
    ].join('\n')], { input: JSON.stringify(answers), encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual(answers);
  }, 30_000);

  /* The Inbox parses the whole snapshot at once, so a change card it refuses
     hides every card. The sidecar's snapshot must give an open change card,
     and an answered one in `recent_change_cards` with each row's result and
     its `undo_available`, in a form the window reads. */
  it.skipIf(!sidecar)("parses the paired sidecar's snapshot with an open change card and a recent one", () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'from cowork.factory.ask_records import OpenAsk, WorkItemChange',
      'from cowork.factory.schemas import ChangeCard, FactoryState, TodayTotals',
      'common = dict(project_id="p1", source="sidecar", agent_name="coord-general", session_id="coord-1",',
      '    repeatedly_asking=False, repeatedly_asking_until=None, queue_blocked=False, answerable_in=["inbox"],',
      '    opened_at="2026-12-14T00:00:00Z")',
      'raise_ = WorkItemChange(action="set_priority", work_item_id="w12", value=2, reason="It blocks the release.",',
      '    selected=True, title="Fix the flaky login test")',
      'kind = WorkItemChange(action="set_kind", work_item_id="w14", value="debug", reason="A bug hunt.", selected=True)',
      'combine = WorkItemChange(action="combine", work_item_id="w13", target_id="w12", reason="Same failure.",',
      '    selected=False, title="Retry flaky CI jobs", target_title="Fix the flaky login test")',
      'split = WorkItemChange(action="split", work_item_id="w15", value=3, reason="Three parts.", selected=False)',
      'card = OpenAsk(ask_id="change-1", kind="work_item_change", summary="Plan", changes=[raise_, kind, combine, split], **common)',
      'answered = ChangeCard(ask_id="change-0", kind="work_item_change", summary="Plan", state="answered",',
      '    answered_at="2026-12-14T00:05:00Z", undo_available=[0], changes=[',
      '        raise_.model_copy(update={"outcome": "applied", "before": 3, "undo": True}),',
      '        kind.model_copy(update={"outcome": "refused", "refusal": "work_kind_fixed"}),',
      '        combine.model_copy(update={"outcome": "skipped"}),',
      '        split.model_copy(update={"outcome": "skipped"})], **common)',
      'print(FactoryState(as_of_seq=90, epoch=1, open_asks=[card], recent_change_cards=[answered],',
      '    today=TodayTotals(since="2026-12-14T00:00:00Z")).model_dump_json())',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    const snapshot = parseInboxSnapshot(JSON.parse(output));
    const none = { outcome: null, refusal: null, undo: false, before: null };
    expect(snapshot.open_asks[0].changes).toEqual<WorkItemChange[]>([
      { action: 'set_priority', work_item_id: 'w12', target_id: null, target_title: null, value: 2, reason: 'It blocks the release.',
        selected: true, title: 'Fix the flaky login test', ...none },
      { action: 'set_kind', work_item_id: 'w14', target_id: null, target_title: null, value: 'debug', reason: 'A bug hunt.',
        selected: true, title: null, ...none },
      { action: 'combine', work_item_id: 'w13', target_id: 'w12', target_title: 'Fix the flaky login test', value: null,
        reason: 'Same failure.', selected: false, title: 'Retry flaky CI jobs', ...none },
      { action: 'split', work_item_id: 'w15', target_id: null, target_title: null, value: 3, reason: 'Three parts.', selected: false,
        title: null, ...none },
    ]);
    const [recent] = snapshot.recent_change_cards ?? [];
    expect(recent.undo_available).toEqual([0]);
    expect(recent.changes?.map(row => [row.outcome, row.refusal, row.before, row.undo])).toEqual([
      ['applied', null, 3, true], ['refused', 'work_kind_fixed', null, false], ['skipped', null, null, false],
      ['skipped', null, null, false],
    ]);
  }, 30_000);

  /* The Inbox shows a repository's outside-edit card on each work item whose
     checkout carries the card's tier key (outsideEditBelongsTo in
     inboxModel.ts), so the snapshot's checkout row must carry that key, as
     text or null. */
  it.skipIf(!sidecar)("reads the tier key the paired sidecar puts on a work item's checkout", () => {
    expectTypeOf<WorkItemRepository['tier_key']>().toEqualTypeOf<string | null>();
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json',
      'from cowork.factory.schemas import FactoryState',
      'schema = FactoryState.model_json_schema(mode="serialization")',
      '# A nullable list (the lean state\'s repositories) puts its array in an anyOf beside null.',
      'def rows(field):',
      '    field = next((branch for branch in field.get("anyOf", [field]) if branch.get("type") == "array"), field)',
      '    return schema["$defs"][field["items"]["$ref"].removeprefix("#/$defs/")]',
      'checkout = rows(rows(schema["properties"]["work_items"])["properties"]["repositories"])',
      'print(json.dumps(checkout["properties"].get("tier_key")))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toMatchObject({ anyOf: [{ type: 'string' }, { type: 'null' }] });
  }, 30_000);

  /* Memories reads the whole repository list at once, so one fact it refuses
     hides every repository. A line written into a facts file outside Cowork
     has no record behind it. The sidecar sends the time of the first version
     in the newest unbroken run of versions that reached the file and hold the
     line, and no time while the newest such version lacks it, as for the line
     here. A project's lessons that Cowork saved ride the same answer, each
     with its source, whether saved on a card or by Autopilot. */
  it.skipIf(!sidecar)("parses the paired sidecar's repository facts and saved project lessons, a line added outside Cowork among them", () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'from cowork.factory.repository_facts import ProjectLessons, RepositoryFact, RepositoryFactList, RepositoryFacts, RepositoryFactSource',
      'saved = RepositoryFactSource(agent="build-1", work_item_id="00000001-0000-4000-8000-000000000001", work_item_title="Fix the parser", session_id="s-1",',
      '    at="2026-12-11T00:00:00Z", command="make test", saved_by="card")',
      'facts = [RepositoryFact(id="a" * 64, text="Run the tests with make test.", source=saved),',
      '    RepositoryFact(id="b" * 64, text="A line added in a shell.", source=RepositoryFactSource(saved_by="outside"))]',
      'print(RepositoryFactList(repositories=[RepositoryFacts(key="github.com/example-org/svc", name="svc", version=2,',
      '    facts=facts), RepositoryFacts(key="github.com/example-org/billing", name="billing", version=None, facts=[]),',
      '    RepositoryFacts(key="github.com/example-org/docs", name="docs", version=None, facts=[], unreadable=True)],',
      '    projects=[ProjectLessons(project_id="6f1c2e3a-0000-4000-8000-000000000001", version=4, lessons=[RepositoryFact(',
      '        id="c" * 64, text="The retry tests need the fake clock.",',
      '        source=saved.model_copy(update={"command": None, "saved_by": "automatically"}))])]).model_dump_json())',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    const { repositories: [svc, billing, docs], projects } = parseRepositoryMemory(JSON.parse(output));
    expect(projects).toEqual([{ project_id: '6f1c2e3a-0000-4000-8000-000000000001', version: 4, lessons: [{
      id: 'c'.repeat(64), text: 'The retry tests need the fake clock.', source: { agent: 'build-1',
        work_item_id: '00000001-0000-4000-8000-000000000001', work_item_title: 'Fix the parser', session_id: 's-1',
        at: '2026-12-11T00:00:00Z', command: null, saved_by: 'automatically' },
    }] }]);
    expect(svc.facts.map(fact => fact.source.saved_by)).toEqual(['card', 'outside']);
    expect(svc.facts[1].source).toEqual({ agent: null, work_item_id: null, work_item_title: null, session_id: null,
      at: null, command: null, saved_by: 'outside' });
    expect(billing).toEqual({ key: 'github.com/example-org/billing', name: 'billing', version: null, facts: [], unreadable: false });
    expect(docs).toEqual({ key: 'github.com/example-org/docs', name: 'docs', version: null, facts: [], unreadable: true });
  }, 30_000);

  /* Memories reads the facts and the project lessons with GET and removes one
     with POST, which names a fact by its repository's key, or a lesson by its
     project's id, and its id. A route moved or a method changed on one side
     reads as no facts or fails every Remove, and a body field renamed fails
     every Remove with 422, since the sidecar's RepositoryFactRemoval forbids
     fields it doesn't declare. */
  it.skipIf(!sidecar)("matches the paired sidecar's repository facts routes and Remove body fields", () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json',
      'from cowork.factory.launch_routes import FACTORY_PREFIX',
      'from cowork.factory.repository_facts import RepositoryFactRemoval',
      'from cowork.factory.repository_memory_routes import read_repository_facts, remove_fact',
      'from cowork.factory.router import router',
      'def served(endpoint):',
      '    route = next(r for r in router.routes if r.endpoint is endpoint)',
      '    return [FACTORY_PREFIX + route.path, sorted(route.methods)]',
      'print(json.dumps([served(read_repository_facts), served(remove_fact), sorted(RepositoryFactRemoval.model_fields)]))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual([
      [FACTORY_REPOSITORY_MEMORY_PATH, ['GET']], [FACTORY_REPOSITORY_FACT_REMOVE_PATH, ['POST']], ['fact_id', 'key', 'project_id'],
    ]);
  }, 30_000);

  /* Remove sends one of LearnedRemoval's two bodies (repositoryMemory.ts),
     whose exact JSON repositoryMemory.test.ts pins: a repository fact by its
     repository's key, or a project lesson by its project's id. The sidecar's
     strict RepositoryFactRemoval must take each one, or that Remove fails
     with 422. */
  it.skipIf(!sidecar)("sends Remove bodies the paired sidecar's RepositoryFactRemoval takes", () => {
    const bodies: LearnedRemoval[] = [
      { key: 'github.com/example-org/svc', fact_id: 'a'.repeat(64) },
      { project_id: '6f1c2e3a-0000-4000-8000-000000000001', fact_id: 'c'.repeat(64) },
    ];
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from cowork.factory.repository_facts import RepositoryFactRemoval',
      'print(json.dumps([RepositoryFactRemoval.model_validate_json(body).model_dump(exclude_none=True)',
      '    for body in json.load(sys.stdin)]))',
    ].join('\n')], { input: JSON.stringify(bodies.map(body => JSON.stringify(body))), encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual(bodies);
  }, 30_000);

  /* Memories takes this refusal of the facts read as nobody signed in, which
     draws no alert (fetchRepositoryMemory). Any other refusal reads as a
     failed read. The sidecar, not the desktop's token, says who is signed in. */
  it.skipIf(!sidecar)("matches the paired sidecar's refusal of the repository facts read with nobody signed in", () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json',
      'from unittest import mock',
      'from fastapi import HTTPException, Response',
      'from starlette.requests import Request',
      'from cowork.factory import environment, repository_memory_routes, start_routes',
      '# A verified window with no signed-in owner. An owner present without the header answers',
      '# FACTORY_ASSERTION_REQUIRED instead (the signed-in routes test below).',
      'request = Request({"type": "http", "method": "GET", "path": "/", "headers": []})',
      'with (mock.patch.object(start_routes.app_secret, "held_handoff", return_value=object()),',
      '        mock.patch.object(start_routes, "require_single_user"),',
      '        mock.patch.object(environment, "factory_owner_user_id", return_value=None)):',
      '    try:',
      '        repository_memory_routes.read_repository_facts(request=request, response=Response())',
      '    except HTTPException as refusal:',
      '        print(json.dumps([refusal.status_code, refusal.detail]))',
      '    else:',
      '        print(json.dumps(None))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual([401, FACTORY_SIGNED_IN_ACCOUNT_REQUIRED]);
  }, 30_000);

  it.skipIf(!sidecar)('matches the paired sidecar stop routes, session-id bound, stop kinds and wrap-up text', () => {
    const mirrors = { STOP_NOW_PATH, STOP_ALL_NOW_PATH, STOP_READY_PATH, STOP_OBSERVATION_PATH, STOP_SESSION_ID_MAX_CHARS, WRAP_UP_TEXT };
    const result = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c',
      'import json, sys; from typing import get_args; from cowork.factory import contract; '
        + 'print(json.dumps([{k: getattr(contract, k) for k in sys.argv[1:]}, list(get_args(contract.StopHow))]))',
      ...Object.keys(mirrors),
    ], { encoding: 'utf8', timeout: 25000 });
    const [values, hows] = JSON.parse(result) as [typeof mirrors, string[]];
    expect(values).toEqual(mirrors);
    expect([...STOP_HOWS].sort()).toEqual(hows.sort());
  }, 30000);

  it('pins the agent-view route and its bounds', () => {
    expect(AGENT_VIEW_PATH).toBe('/api/v1/factory/agent-view');
    expect(AGENT_VIEW_SESSIONS_MAX).toBe(256);
    expect(AGENT_VIEW_WAITING_FOR_MAX_CHARS).toBe(200);
    expect(AGENT_VIEW_STATUSES).toEqual(['busy', 'waiting', 'idle']);
    expect(AGENT_VIEW_SCREEN_TOOL_MAX_CHARS).toBe(200);
    expect(AGENT_VIEW_SCREEN_DIALOGS).toEqual(['permission', 'unreadable']);
    expect(FACTORY_API_MARKERS).toContain('agent-view-screen-dialog');
  });

  /* The marker states the whole rule (agent-list.ts's postedScreen): every
     other `unreadable` reading posts null, and only a screen the sidecar
     accepted counts as the last one sent; it tells a screen read that found
     no dialog from a tab with no screen to read (screen_lost); it says a
     null agent with header_shown false is a header off the screen or one
     whose name couldn't be read;
     and it names the one view desktop main recognizes over a dialog, the
     transcript view (claude-screen.ts's coveringViewShows). */
  it('states in the agent-view screen marker when desktop main sends unreadable, the agent, header_shown, the transcript view and screen_lost', () => {
    const marker = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'cowork', 'factory', 'api-markers', 'agent-view-screen-dialog.md'), 'utf8');
    expect(marker).toContain("Desktop main sends `unreadable` only while the agent's row reads `waiting` for something other than `dialog open`, or while the "
      + "row doesn't read `waiting` for `dialog open` and the last screen the sidecar accepted for that session in its launch was a dialog of the same shape.");
    expect(marker).toContain('`screen` is null when desktop main read the screen and found no such dialog. When the tab has no screen to read (no mirror, a '
      + 'dropped mirror or a host that is gone), `screen` is null and `screen_lost` is true.');
    expect(marker).toContain("`header_shown` says whether that header was on the screen with a name desktop main could read; when it is false, `agent` is "
      + "null because the header was off the screen or its name couldn't be read, not because the dialog is the agent's own.");
    expect(marker).toContain('`screen` is left out when one read timed out or threw, or when the transcript view that Claude Code draws over the dialog '
      + 'hides it, so that poll keeps the last reading.');
    expect(marker).toContain("and in `agent` the name Claude Code draws in the dialog's header for the teammate or subagent that asks, null for the agent's own dialog.");
    expect(marker.endsWith('Terminal-only ask.\n')).toBe(true);
  });

  it.skipIf(!sidecar)('matches the paired sidecar agent-view route, bounds and screen dialogs', () => {
    const mirrors = { AGENT_VIEW_PATH, AGENT_VIEW_SESSIONS_MAX, AGENT_VIEW_WAITING_FOR_MAX_CHARS, AGENT_VIEW_SCREEN_TOOL_MAX_CHARS };
    const result = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c',
      'import json, sys; from typing import get_args; from cowork.factory import contract; '
        + 'print(json.dumps([{k: getattr(contract, k) for k in sys.argv[1:]}, list(get_args(contract.AgentViewScreenDialog))]))',
      ...Object.keys(mirrors),
    ], { encoding: 'utf8', timeout: 25000 });
    const [values, dialogs] = JSON.parse(result) as [typeof mirrors, string[]];
    expect(values).toEqual(mirrors);
    expect([...AGENT_VIEW_SCREEN_DIALOGS].sort()).toEqual(dialogs.sort());
  }, 30000);

  /* The sidecar's agent-view models forbid unknown fields, so a field renamed
     on one side turns every post into a 422 and every read into none. */
  it.skipIf(!sidecar)('accepts the desktop agent-view body in the paired sidecar, and matches its statuses, terminal reasons and Replace reasons', () => {
    const listed: ClaudeProcess = {
      sessionId: '3b2f6a9e-1c44-4d5e-9e8a-000000000001', launchSeq: 41, pid: 4242,
      spawnedAt: Date.UTC(2026, 11, 6, 9, 29, 30, 120), claudePath: '/Users/me/.local/bin/claude', env: {},
      readScreen: async () => ({ kind: 'unread', reason: 'no_mirror' }),
    };
    const unlisted: ClaudeProcess = {
      ...listed, sessionId: '3b2f6a9e-1c44-4d5e-9e8a-000000000002', launchSeq: 7, pid: 4243, spawnedAt: Date.UTC(2026, 11, 6, 9, 30, 1),
    };
    const unreadable: ClaudeProcess = {
      ...listed, sessionId: '3b2f6a9e-1c44-4d5e-9e8a-000000000003', launchSeq: 8, pid: 4244, spawnedAt: Date.UTC(2026, 11, 6, 9, 30, 2),
    };
    /* A tab whose screen read failed, whose session leaves the screen out. */
    const unread: ClaudeProcess = {
      ...listed, sessionId: '3b2f6a9e-1c44-4d5e-9e8a-000000000004', launchSeq: 9, pid: 4245, spawnedAt: Date.UTC(2026, 11, 6, 9, 30, 3),
    };
    /* A tab with no screen to read, whose session sends screen_lost. */
    const lost: ClaudeProcess = {
      ...listed, sessionId: '3b2f6a9e-1c44-4d5e-9e8a-000000000005', launchSeq: 10, pid: 4246, spawnedAt: Date.UTC(2026, 11, 6, 9, 30, 4),
    };
    const headerOff: ClaudeProcess = {
      ...listed, sessionId: '3b2f6a9e-1c44-4d5e-9e8a-000000000006', launchSeq: 11, pid: 4247, spawnedAt: Date.UTC(2026, 11, 6, 9, 30, 5),
    };
    /* A tool label and an agent's name at their bound, which the sidecar's
       max_length takes. */
    const label = `Claude Docs — ${'Create doc, tab, or comment '.repeat(8)}`;
    const agent = `worker-${'3'.repeat(AGENT_VIEW_SCREEN_TOOL_MAX_CHARS)}`;
    const body = {
      polled_at: '2026-12-06T09:30:05.000Z',
      sessions: [
        agentViewSession(listed, { pid: listed.pid, status: 'waiting', waitingFor: 'permission prompt' },
          { dialog: { dialog: 'permission', tool: label, agent, header_shown: true }, shape: null, lost: false }, null),
        agentViewSession(unlisted, null, { dialog: null, shape: null, lost: false }, null),
        /* A dialog the session posted on its last poll, redrawn while its row lags. */
        agentViewSession(unreadable, { pid: unreadable.pid, status: 'busy', waitingFor: null },
          { dialog: { dialog: 'unreadable', tool: null, agent: null, header_shown: false }, shape: { title: ' Bash command', question: null }, lost: false },
          { title: ' Bash command', question: ' Do you want to proceed?' }),
        agentViewSession(unread, { pid: unread.pid, status: 'waiting', waitingFor: 'permission prompt' }, undefined, null),
        agentViewSession(lost, { pid: lost.pid, status: 'waiting', waitingFor: 'permission prompt' }, { dialog: null, shape: null, lost: true }, null),
        /* A tall dialog whose header is off the top, so its null agent says
           nothing of whose dialog it is. */
        agentViewSession(headerOff, { pid: headerOff.pid, status: 'waiting', waitingFor: 'permission prompt' },
          { dialog: { dialog: 'permission', tool: 'Bash', agent: null, header_shown: false }, shape: null, lost: false }, null),
      ],
    } satisfies AgentViewRequest;
    expect(body.sessions[0].screen?.tool).toHaveLength(AGENT_VIEW_SCREEN_TOOL_MAX_CHARS);
    expect(body.sessions[0].screen?.agent).toHaveLength(AGENT_VIEW_SCREEN_TOOL_MAX_CHARS);
    expect(body.sessions[0].screen?.header_shown).toBe(true);
    expect(body.sessions[2].screen).toEqual({ dialog: 'unreadable', tool: null, agent: null, header_shown: false });
    expect('screen' in body.sessions[3]).toBe(false);
    expect(body.sessions[5].screen).toEqual({ dialog: 'permission', tool: 'Bash', agent: null, header_shown: false });
    expect(body.sessions.map(session => session.screen_lost)).toEqual([undefined, undefined, undefined, undefined, true, undefined]);
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from typing import get_args',
      'from cowork.factory.ask_records import ReplaceReason, TerminalReason',
      'from cowork.factory.contract import AgentViewPoll, AgentViewRow, AgentViewScreen, AgentViewSession, AgentViewStatus',
      'raw = sys.stdin.read()',
      'poll = AgentViewPoll.model_validate_json(raw)',
      'body = json.loads(raw)',
      'pairs = [(AgentViewPoll, body)] + [(AgentViewSession, s) for s in body["sessions"]]',
      'pairs += [(AgentViewRow, s["row"]) for s in body["sessions"] if s["row"] is not None]',
      'pairs += [(AgentViewScreen, s["screen"]) for s in body["sessions"] if s.get("screen") is not None]',
      'assert [s.screen.model_dump() if s.screen else None for s in poll.sessions] == [s.get("screen") for s in body["sessions"]]',
      '# A reading without header_shown, as an older desktop sends, reads as a header on the screen.',
      'assert AgentViewScreen.model_validate({"dialog": "permission", "tool": "Bash", "agent": None}).header_shown is True',
      '# The sidecar tells a left-out screen from a null one, and a lost screen from a read with no dialog.',
      'assert ["screen" in s.model_fields_set for s in poll.sessions] == ["screen" in s for s in body["sessions"]]',
      'assert [s.screen_lost for s in poll.sessions] == [s.get("screen_lost", False) for s in body["sessions"]]',
      'optional = {"screen", "screen_lost"}',
      'for model, fields in pairs:',
      '    assert set(fields) | (optional if model is AgentViewSession else set()) == set(model.model_fields), (model.__name__, tuple(fields), tuple(model.model_fields))',
      'spawns = [round(s.spawned_at.timestamp() * 1000) for s in poll.sessions]',
      'print(json.dumps([list(get_args(AgentViewStatus)), list(get_args(TerminalReason)), spawns, list(get_args(ReplaceReason))]))',
    ].join('\n')], { input: JSON.stringify(body), encoding: 'utf8', timeout: 25_000 });
    const [statuses, reasons, spawns, replaceReasons] = JSON.parse(output) as [string[], string[], number[], string[]];
    expect([...AGENT_VIEW_STATUSES].sort()).toEqual(statuses.sort());
    expect([...ASK_TERMINAL_REASONS].sort()).toEqual(reasons.sort());
    /* The reasons a Replace ask's proposal names, which the card and the Inbox's row say. */
    expect([...REPLACE_REASONS].sort()).toEqual(replaceReasons.sort());
    expect(spawns).toEqual([listed.spawnedAt, unlisted.spawnedAt, unreadable.spawnedAt, unread.spawnedAt, lost.spawnedAt, headerOff.spawnedAt]);
  }, 30_000);

  it.skipIf(!sidecar)('matches the sidecar stop protocol and every stop row label', () => {
    const source = [
      'import json',
      'from typing import get_args',
      'from cowork.factory.stop_commands import StopCommand, StopObservation',
      'from cowork.factory.session_state import ActionCode, LineCode',
      'print(json.dumps([StopCommand.model_json_schema()["properties"]["harness"]["enum"],',
      '  StopObservation.model_json_schema()["properties"]["outcome"]["enum"],',
      '  [key for key in get_args(LineCode) if key.startswith("stop")],',
      '  [key for key in get_args(ActionCode) if "stop" in key], sorted(StopCommand.model_fields)]))',
    ].join('\n');
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', source],
      { encoding: 'utf8', timeout: 25_000 });
    const [harnesses, observations, lines, actions, commandFields] = JSON.parse(output) as string[][];
    /* agent-stop.ts's StopCommand reads each field; a wrap-up types with the prompt context a tray send carries. */
    expect(commandFields).toEqual(['asked_since_prompt', 'attempt_id', 'engine_turn_id', 'force', 'harness', 'harness_session_id',
      'how', 'recent_prompts', 'session_id', 'turn_index']);
    expect([...STOP_HARNESSES].sort()).toEqual(harnesses.sort());
    expect([...STOP_OBSERVATION_OUTCOMES].sort()).toEqual(observations.sort());
    expect(Object.keys(english.stop.lines).sort()).toEqual(lines.sort());
    expect(Object.keys(english.stop.actions).sort()).toEqual(actions.sort());
  }, 30_000);

  /* The sidecar's stop bodies forbid unknown fields, so a field renamed on
     one side turns every Stop into a 422. Each body carries every field
     desktop main can send. */
  it.skipIf(!sidecar)('accepts the desktop stop bodies and receipt in the paired sidecar, and matches its receipt reasons', () => {
    const stop = { session_id: 'build-1', how: 'now', force: true, interrupt_pending: true, close_work_item_id: 'item-1', close_operation_id: 'e8a7195a-2103-43f3-85b2-e4ac954421d8' } satisfies Required<StopRequest>;
    const stopAll = { how: 'wrap_up' } satisfies Required<StopAllRequest>;
    const receipt = {
      session_id: 'build-1', attempt_id: 'attempt-1', outcome: 'unconfirmed', at: '2026-12-11T09:30:05.000Z', watching: false,
      reason: 'draft',
    } satisfies Required<StopObservation>;
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from typing import get_args',
      'from cowork.factory.events import StopReceiptReason',
      'from cowork.factory.stop_commands import StopAllRequest, StopObservation, StopRequest',
      'stop, stop_all, receipt = json.loads(sys.stdin.read())',
      'for model, fields in [(StopRequest, stop), (StopAllRequest, stop_all), (StopObservation, receipt)]:',
      '    model.model_validate_json(json.dumps(fields))',
      '    assert set(fields) == set(model.model_fields), (model.__name__, tuple(fields), tuple(model.model_fields))',
      'print(json.dumps(list(get_args(StopReceiptReason))))',
    ].join('\n')], { input: JSON.stringify([stop, stopAll, receipt]), encoding: 'utf8', timeout: 25_000 });
    expect([...STOP_OBSERVATION_REASONS].sort()).toEqual((JSON.parse(output) as string[]).sort());
  }, 30_000);

  it.skipIf(!sidecar)('accepts the desktop Start and proposal payloads in the paired sidecar', () => {
    const pick = { harness: 'codex_engine', launch_mode: null, model: 'gpt-example', effort: 'ultra', ultracode: false, ask_first: false,
      engine_permission_mode: 'full_access' } satisfies FactoryStartPick;
    const opening = {
      prefill: { harness: 'codex_engine', launch_mode: null, model: 'gpt-example',
        effort: 'ultra', ultracode: false, mode: 'manual' },
      prefill_source: 'kind_of_work_table', model_alias: null,
    } satisfies Required<StartPrefill>;
    const request = {
      request_id: '8e705e74-90bd-4736-aaf6-785421a2f263', project_id: '75ede942-5d41-457a-83bb-ac8ca2a5ec20',
      text: 'Fix the export', work_kind: 'small_fix', opening, pick, memory_level: 'normal',
      update_page_id: 'pg_0123456789abcdef0123456789abcdef', work_item_id: '00000031-0000-4000-8000-000000000031',
      note_base_version: 3, mode: 'auto', coordinator_prepares: true, own_picks: { harness: true, model: true, effort: false },
      shown_ticket_refs: ['ENG-99999'],
    } satisfies FactoryStartRequest;
    const receipt = { id: '00000012-0000-4000-8000-000000000012', proposal_ask_id: 'ask_12', last_seq: 12 } satisfies FactoryStartReceipt;
    const answer = { decision: 'start', opened_seq: 18, pick, memory_level: null } satisfies FactoryProposalAnswer;
    const firstStart = {
      work_item_id: receipt.id, ask_id: receipt.proposal_ask_id, opened_seq: answer.opened_seq, original_opening: true, state: 'approved',
      work_kind: request.work_kind, flow_agent: 'start_work', opening, pick, session_id: null, launch_failure_reason: null,
    } satisfies FactoryFirstStart;
    /* A Start with no kind picked: Plan picks the kind as it hands off,
       on the user's default picks. With no Mode pick either, it names the
       mode the pill showed in place of `mode`. */
    const unpickedRequest = {
      ...request, request_id: '1c0bd7a5-3f53-4a3e-9d0c-2b8e6a1f4d70', work_kind: null, opening: { ...opening, prefill_source: 'user_default' },
      coordinator_prepares: false, own_picks: undefined, mode: undefined, shown_mode: 'manual',
    } satisfies FactoryStartRequest;
    const unpickedFirstStart = {
      ...firstStart, work_kind: null, flow_agent: 'start_work', opening: unpickedRequest.opening,
    } satisfies FactoryFirstStart;
    const notNow = { decision: 'not_now', opened_seq: 18, memory_level: 'warning' } satisfies FactoryProposalAnswer;
    const panel = {
      project_id: request.project_id, name: 'coord-alpha',
      coordinator: { session_id: 's1', name: 'coord-alpha', state: 'stopped', launched_at: '2026-12-04T11:00:00Z', launch_seq: 4, harness: 'claude_code', launch_mode: 'mindshub',
        left_stopped: true },
      lifecycle: { session_id: 's1', ask_id: 'ask-1', kind: 'coordinator_replace', stage: 'review', stopped_at: '2026-12-04T12:00:00Z',
        note: { page_id: 'note-1', version: 1, markdown: 'Build the tests', written_at: '2026-12-04T11:59:00Z',
          writer_kind: 'session', writer_name: 'coord-alpha', changed_since_stop: false } },
      replies: [{ id: 'mail_1', sender: 'coord-alpha', subject: 'Work item 12', body: 'Build waits on your go.', sent_at: '2026-12-04T11:05:00Z' }],
      started: [{ ask_id: 'ask_1', flow_agent: 'start_work', work_item_id: '00000013-0000-4000-8000-000000000013', work_item_title: 'Fix the login test', started_at: '2026-12-04T11:06:00Z' }],
    } satisfies FactoryCoordinator;
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from pydantic import TypeAdapter',
      'from cowork.factory.contract import FACTORY_WORK_ITEMS_PATH, SHOWN_TICKET_REFS_MAX, START_MODE_CHANGED, TICKETS_UNLINKED, TicketRefResult',
      'from typing import get_args',
      'from cowork.factory.source_titles import UnlinkedTicket',
      'from cowork.factory.events import MemoryLevel, PrefillSource',
      'from cowork.factory.kind_pick_contract import CODEX_START_EFFORTS, FACTORY_KIND_OF_WORK_PATH, FACTORY_START_PREFILL_PATH, StartPrefill',
      'from cowork.factory.work_item_contracts import WorkKind',
      'from cowork.factory.start_box import FactoryStartRequest, FactoryStartReceipt, FactoryProposalAnswer, FactoryStartPick',
      'from cowork.factory.first_start import FactoryFirstStart',
      'from cowork.factory.library_contracts import PAGE_ID_PATTERN',
      'from cowork.factory.coordinator import FactoryCoordinator, FactoryCoordinatorReply, FactoryCoordinatorSession, FactoryCoordinatorStart',
      'from cowork.factory.contract import FACTORY_COORDINATOR_LIFECYCLE_PATH, KNOWN_EXIT_HEADER, REPLACED_SESSION_HEADER',
      'from cowork.factory.coordinator_lifecycle import LifecycleCard, LifecycleAction',
      'from cowork.factory.session_resume import ResumeNote',
      '(request, receipt, answers, first_start, panel, unpicked_request, unpicked_first_start,',
      ' action, route, header, exit_header) = json.load(sys.stdin)',
      'assert (route, header, exit_header) == (FACTORY_COORDINATOR_LIFECYCLE_PATH, REPLACED_SESSION_HEADER, KNOWN_EXIT_HEADER)',
      'for model, body in [(FactoryStartRequest, request), (FactoryStartReceipt, receipt), (FactoryStartPick, request["pick"]),',
      '                    (StartPrefill, request["opening"]), (FactoryFirstStart, first_start),',
      '                    (FactoryStartRequest, unpicked_request), (FactoryFirstStart, unpicked_first_start),',
      '                    (FactoryCoordinator, panel), (FactoryCoordinatorSession, panel["coordinator"]),',
      '                    (LifecycleAction, action), (LifecycleCard, panel["lifecycle"]), (ResumeNote, panel["lifecycle"]["note"]),',
      '                    (FactoryCoordinatorReply, panel["replies"][0]), (FactoryCoordinatorStart, panel["started"][0])]:',
      '    model.model_validate(body)',
      '    if model is not FactoryStartRequest:',
      '        assert set(body) == set(model.model_fields), (model.__name__, body, tuple(model.model_fields))',
      'assert set(request) | set(unpicked_request) == set(FactoryStartRequest.model_fields), tuple(FactoryStartRequest.model_fields)',
      'unpicked = FactoryStartRequest.model_validate(unpicked_request)',
      'assert (unpicked.work_kind, unpicked.mode, unpicked.shown_mode) == (None, None, "manual"), unpicked',
      'assert FactoryFirstStart.model_validate(unpicked_first_start).work_kind is None',
      'for body in answers:',
      '    parsed = TypeAdapter(FactoryProposalAnswer).validate_python(body)',
      '    assert set(body) == set(type(parsed).model_fields), (body, tuple(type(parsed).model_fields))',
      'from cowork.factory.contract import CLAUDE_MODEL_ALIASES, ClaudeStartEffort, StartHarness',
      'from cowork.coding.contracts import ReasoningEffort',
      'legacy = dict(request["pick"], effort="high")',
      'del legacy["harness"], legacy["engine_permission_mode"], legacy["launch_mode"]',
      'assert FactoryStartPick.model_validate(legacy).harness == "claude_code"',
      'enums = [TypeAdapter(t).json_schema()["enum"] for t in (WorkKind, MemoryLevel, ClaudeStartEffort, StartHarness)]',
      'print(json.dumps([FACTORY_WORK_ITEMS_PATH, *enums, TypeAdapter(ReasoningEffort).json_schema()["pattern"], FACTORY_KIND_OF_WORK_PATH, FACTORY_START_PREFILL_PATH, TypeAdapter(PrefillSource).json_schema()["enum"], CLAUDE_MODEL_ALIASES, CODEX_START_EFFORTS, PAGE_ID_PATTERN, START_MODE_CHANGED,',
      '                  [TICKETS_UNLINKED, list(get_args(TicketRefResult)), SHOWN_TICKET_REFS_MAX, UnlinkedTicket(ref="ENG-99999", result="not_found").model_dump(mode="json")]]))',
    ].join('\n')], {
      input: JSON.stringify([
        /* A window leaves `own_picks` out where the user made no pick, which the sidecar reads as null. */
        request, receipt, [answer, notNow], firstStart, panel, { ...unpickedRequest, own_picks: null }, unpickedFirstStart,
        { project_id: panel.project_id, session_id: panel.lifecycle.session_id, ask_id: panel.lifecycle.ask_id, action: 'replace' } satisfies import('./factory-contract').CoordinatorLifecycleAction,
        FACTORY_COORDINATOR_LIFECYCLE_PATH, REPLACED_SESSION_HEADER, KNOWN_EXIT_HEADER,
      ]), encoding: 'utf8', timeout: 90_000,
    });
    const [path, kinds, levels, efforts, harnesses, effortPattern, rowPath, prefillPath, sources, aliases, codexEfforts, pageIdPattern, modeChanged, unlinked] = JSON.parse(output);
    expect(path).toBe(FACTORY_WORK_ITEMS_PATH);
    expect(modeChanged).toBe(START_MODE_CHANGED);
    expect(unlinked).toEqual([TICKETS_UNLINKED, [...TICKET_REF_RESULTS], SHOWN_TICKET_REFS_MAX,
      { ref: 'ENG-99999', result: 'not_found' } satisfies UnlinkedTicket]);
    expect([rowPath, prefillPath]).toEqual([FACTORY_KIND_OF_WORK_PATH, FACTORY_START_PREFILL_PATH]);
    expect(sources.sort()).toEqual([...PREFILL_SOURCES].sort());
    expect(aliases.sort()).toEqual([...CLAUDE_MODEL_ALIASES].sort());
    expect(codexEfforts).toEqual(CODEX_START_EFFORTS);
    expect(kinds.sort()).toEqual([...WORK_KINDS].sort());
    expect(levels.sort()).toEqual([...MEMORY_LEVELS].sort());
    expect(efforts.sort()).toEqual([...CLAUDE_EFFORT_LEVELS].sort());
    expect(harnesses.sort()).toEqual([...START_HARNESSES].sort());
    expect(effortPattern).toBe(ENGINE_EFFORT_PATTERN.source);
    expect(pageIdPattern).toBe(LIBRARY_PAGE_ID_PATTERN.source);
  }, 95_000);

  /* A coordinator proposal's card starts its later agent with the
     hand-off's Start, which names the proposal. The sidecar takes the body
     as HandoffStart, refuses a malformed link, and bounds its ask id as
     desktop main does. */
  it.skipIf(!sidecar)("accepts a coordinator proposal's hand-off Start in the paired sidecar", () => {
    const answer = {
      decision: 'start', opened_seq: 41, pick: { harness: 'claude_code', model: 'sonnet', effort: 'high', ultracode: false },
      memory_level: 'normal', start_line: 'Answer the question in the work item.',
      coordinator_proposal: { ask_id: 'ask-proposal', opened_seq: 5 },
    } satisfies LaunchAnswer;
    /* Auto's Start: the proposal's pick, with no start line and no coordinator proposal. */
    const auto = { decision: 'start', opened_seq: 41, pick: answer.pick, memory_level: null, by_auto: true } satisfies LaunchAnswer;
    /* A Send back's redo: the same, marked `by_send_back`, asking in the Inbox as the card would. */
    const sendBack = { decision: 'start', opened_seq: 41, pick: { ...answer.pick, ask_first: true }, memory_level: null, by_send_back: true } satisfies LaunchAnswer;
    /* A queued Start, which desktop main sends back with the queue's own time once its folder is free. */
    const queued = { ...answer, queued_at: '2027-01-01T12:00:00Z' } satisfies LaunchAnswer;
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from pydantic import ValidationError',
      'from cowork.factory.contract import ASK_ID_MAX_CHARS',
      'from cowork.factory.handoff_answers import CoordinatorProposalLink, HandoffStart',
      'answer, auto, send_back, queued = json.load(sys.stdin)',
      'HandoffStart.model_validate(answer)',
      'assert set(queued) | set(auto) | set(send_back) == set(HandoffStart.model_fields), (queued, auto, tuple(HandoffStart.model_fields))',
      'assert HandoffStart.model_validate(auto).by_auto is True',
      'assert HandoffStart.model_validate(send_back).by_send_back is True',
      'HandoffStart.model_validate(queued)',
      'for marked in [{**send_back, "by_auto": True}, {**auto, "queued_at": queued["queued_at"]}]:',
      '    try:',
      '        HandoffStart.model_validate(marked)',
      '    except ValidationError:',
      '        continue',
      '    raise AssertionError(("took both marks", marked))',
      'assert set(answer["coordinator_proposal"]) == set(CoordinatorProposalLink.model_fields)',
      'link = answer["coordinator_proposal"]',
      'HandoffStart.model_validate({**answer, "coordinator_proposal": {**link, "ask_id": "a" * ASK_ID_MAX_CHARS}})',
      'too_long = {**link, "ask_id": "a" * (ASK_ID_MAX_CHARS + 1)}',
      'for bad in [{**link, "opened_seq": "5"}, {**link, "opened_seq": 0}, {**link, "ask_id": ""}, too_long, {**link, "extra": 1}, {"ask_id": "a"}]:',
      '    try:',
      '        HandoffStart.model_validate({**answer, "coordinator_proposal": bad})',
      '    except ValidationError:',
      '        continue',
      '    raise AssertionError(("took a malformed link", bad))',
      'print(json.dumps(ASK_ID_MAX_CHARS))',
    ].join('\n')], { input: JSON.stringify([answer, auto, sendBack, queued]), encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toBe(ASK_ID_MAX_CHARS);
  }, 30_000);

  /* A next-agent card's Not now, and an ended card's Rerun and Start, send
     the window's memory level with the hand-off answer. The sidecar takes
     each body as HandoffAnswer and keeps the level. */
  it.skipIf(!sidecar)("accepts a hand-off's Not now, Rerun and ended Start with their memory level in the paired sidecar", () => {
    const answers = (['not_now', 'rerun', 'start'] as const).flatMap(decision => (['warning', null] as const).map(
      memory_level => ({ decision, opened_seq: 21, memory_level }) satisfies HandoffDecision));
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from cowork.factory.handoff_answers import HandoffAnswer',
      'answers = json.load(sys.stdin)',
      'for answer in answers:',
      '    assert set(answer) <= set(HandoffAnswer.model_fields), (answer, tuple(HandoffAnswer.model_fields))',
      '    assert HandoffAnswer.model_validate(answer).model_dump(include=set(answer)) == answer, answer',
      'print(json.dumps(len(answers)))',
    ].join('\n')], { input: JSON.stringify(answers), encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toBe(answers.length);
  }, 30_000);

  /* A sign-off's Stop here sends `stop_here` with the sign-off's opening and
     nothing else (FactoryAskCard), which the sidecar takes as HandoffAnswer. */
  it.skipIf(!sidecar)("takes a sign-off's Stop here in the paired sidecar", () => {
    const stopHere = { decision: 'stop_here', opened_seq: 21 } satisfies HandoffDecision;
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from cowork.factory.handoff_answers import HandoffAnswer',
      'answer = json.load(sys.stdin)',
      'print(json.dumps(HandoffAnswer.model_validate(answer).model_dump(mode="json", include=set(answer))))',
    ].join('\n')], { input: JSON.stringify(stopHere), encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual(stopHere);
  }, 30_000);

  /* The window's Auto sender (useAutoAnswers) marks its answers `by_auto`:
     a hand-off's Sign off, the approval of a Codex or split plan, and the
     Start of an agent that makes the branch, which desktop main posts to the
     branch route with the pick the ask opened on and no start line. The
     sidecar takes each as HandoffAnswer, FactoryPlanAnswer and
     BranchCreateRequest's HandoffStart, which refuse a field they don't name,
     so a renamed mark fails here. */
  it.skipIf(!sidecar)("takes Auto's Sign off, plan approval and branch Start in the paired sidecar", () => {
    const signOff = { decision: 'sign_off', opened_seq: 21, by_auto: true } satisfies HandoffDecision;
    const approve = { decision: 'approve_review_edits', opened_seq: 22, by_auto: true } satisfies HandoffDecision;
    const approval = {
      decision: 'start', opened_seq: 23, memory_level: null, by_auto: true,
      pick: { harness: 'claude_code', launch_mode: 'mindshub', model: 'sonnet', effort: 'high', ultracode: false },
    } satisfies LaunchAnswer;
    const branchStart = {
      flow_agent: 'build', name: null, environment: { PATH: '/usr/bin', HOME: '/Users/me' }, ask_id: 'ask-next', approval,
    } satisfies BranchCreateBody;
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from cowork.factory.branch_routes import BranchCreateRequest',
      'from cowork.factory.handoff_answers import FactoryPlanAnswer, HandoffAnswer',
      'sign_off, approve, branch_start = json.load(sys.stdin)',
      'start = BranchCreateRequest.model_validate(branch_start).approval',
      'assert start is not None, branch_start',
      'print(json.dumps([HandoffAnswer.model_validate(sign_off).model_dump(mode="json", include=set(sign_off)),',
      '                  FactoryPlanAnswer.model_validate(approve).model_dump(mode="json", include=set(approve)),',
      '                  start.model_dump(mode="json", include={"decision", "opened_seq", "start_line", "by_auto"})]))',
    ].join('\n')], { input: JSON.stringify([signOff, approve, branchStart]), encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual([signOff, approve, { decision: 'start', opened_seq: 23, start_line: null, by_auto: true }]);
  }, 30_000);

  it("pins the standards and memory folder routes, a standard's sources, bound and refusals, and the memory folder's refusals", () => {
    expect(FACTORY_STANDARDS_PATH).toBe('/api/v1/factory/standards');
    expect(FACTORY_STANDARD_PATH).toBe('/api/v1/factory/standards/{kind}');
    expect(FACTORY_MEMORY_FOLDER_PATH).toBe('/api/v1/factory/memory-folder');
    expect(STANDARD_KINDS).toEqual(['coding', 'writing', 'review']);
    for (const kind of STANDARD_KINDS) expect(factoryStandardPath(kind)).toBe(FACTORY_STANDARD_PATH.replace('{kind}', kind));
    expect(STANDARD_SOURCES).toEqual(['imported', 'edited', 'outside']);
    expect(STANDARD_MAX_BYTES).toBe(96_000);
    expect(STANDARDS_FOLDER_UNUSABLE).toBe('standards_folder_unusable');
    expect(MEMORY_FOLDER_REFUSALS).toEqual([
      'invalid_argument', 'memory_folder_private', 'memory_folder_overlaps_code', 'memory_folder_overlaps_library',
    ]);
    expectTypeOf<Standard['source']>().toEqualTypeOf<StandardSource | null>();
    expectTypeOf<Standard['unreadable_on_disk']>().toEqualTypeOf<boolean>();
    expectTypeOf<StandardTooLargeDetail>().toEqualTypeOf<{ readonly error: 'too_large'; readonly bytes: number; readonly limit: number }>();
    expectTypeOf<MemoryFolderRefusal>().toEqualTypeOf<
      'invalid_argument' | 'memory_folder_private' | 'memory_folder_overlaps_code' | 'memory_folder_overlaps_library'>();
  });

  /* Settings' standards and memory folder: each body as the sidecar's own
     model takes it, naming every field, a standard from each source among
     them, and the routes, kinds, sources, bounds and the memory folder's
     refusals under the same names, the size bound as STANDARD_MAX_BYTES. */
  it.skipIf(!sidecar)("matches the paired sidecar's standards and memory folder contract", () => {
    const imported = {
      kind: 'coding', text: '# Coding\n', bytes: 9, source: 'imported', source_name: 'coding.md', version: 3,
      updated_at: '2026-12-09T12:00:00Z', over_cap_on_disk: false, unreadable_on_disk: false,
    } satisfies Standard;
    const edited = {
      kind: 'writing', text: 'Typed\n', bytes: 6, source: 'edited', source_name: null, version: 4,
      updated_at: '2026-12-09T12:05:00Z', over_cap_on_disk: false, unreadable_on_disk: true,
    } satisfies Standard;
    const outside = {
      kind: 'review', text: '# Review\n', bytes: 9, source: 'outside', source_name: null, version: 2,
      updated_at: '2026-12-09T12:10:00Z', over_cap_on_disk: true, unreadable_on_disk: false,
    } satisfies Standard;
    const blank = {
      kind: 'review', text: '', bytes: 0, source: null, source_name: null, version: null, updated_at: null,
      over_cap_on_disk: false, unreadable_on_disk: false,
    } satisfies Standard;
    const save = { text: '# Coding\n', source_name: 'coding.md' } satisfies StandardWrite;
    const typed = { text: 'Typed', source_name: null } satisfies StandardWrite;
    const tooLarge = { error: 'too_large', bytes: STANDARD_MAX_BYTES + 1, limit: STANDARD_MAX_BYTES } satisfies StandardTooLargeDetail;
    const folders = { default: '/Users/me/memory', project: null, effective: '/Users/me/memory' } satisfies MemoryFolders;
    const folder = { path: '/Users/me/project-memory', project_id: '75ede942-5d41-457a-83bb-ac8ca2a5ec20' } satisfies MemoryFolderWrite;
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from typing import get_args',
      'from cowork.factory import standards_contract as c',
      'from cowork.factory.contract import STANDARD_MAX_BYTES',
      'from cowork.harnesses.memory.registry import StandardSlot',
      'bodies = json.load(sys.stdin)',
      'models = [c.Standard] * 4 + [c.StandardWrite, c.StandardWrite, c.StandardTooLargeDetail, c.MemoryFolders, c.MemoryFolderWrite]',
      'assert len(models) == len(bodies)',
      'for model, body in zip(models, bodies):',
      '    assert model.model_validate(body).model_dump(mode="json") == body, (model.__name__, body)',
      '    assert set(body) == set(model.model_fields), (model.__name__, body, tuple(model.model_fields))',
      'print(json.dumps([c.FACTORY_STANDARDS_PATH, c.FACTORY_STANDARD_PATH, c.FACTORY_MEMORY_FOLDER_PATH, [s.value for s in StandardSlot],',
      '    list(get_args(c.StandardSource)), c.STANDARD_SOURCE_MAX_CHARS, STANDARD_MAX_BYTES, list(get_args(c.MemoryFolderRefusal))]))',
    ].join('\n')], {
      input: JSON.stringify([imported, edited, outside, blank, save, typed, tooLarge, folders, folder]), encoding: 'utf8', timeout: 25_000,
    });
    expect(JSON.parse(output)).toEqual([
      FACTORY_STANDARDS_PATH, FACTORY_STANDARD_PATH, FACTORY_MEMORY_FOLDER_PATH, [...STANDARD_KINDS],
      [...STANDARD_SOURCES], STANDARD_SOURCE_MAX_CHARS, STANDARD_MAX_BYTES, [...MEMORY_FOLDER_REFUSALS],
    ]);
  }, 30_000);

  it.skipIf(!sidecar)('matches the routes, families, and rows used by the Factory settings editors', () => {
    const kind: KindPickRow = {
      id: 'row', owner_user_id: 'owner', project_id: null, work_kind: 'refactor',
      harness: 'claude_code', launch_mode: 'mindshub', model: 'claude-sonnet-5-5', model_alias: 'sonnet',
      effort: 'high', ultracode: false, mode: 'auto',
    };
    const personal: DefaultPickRow = { harness: 'codex', model: null, effort: null, ultracode: false };
    const script = [
      'import json, sys',
      'from typing import get_args',
      'from cowork.factory.kind_pick_contract import (FACTORY_DEFAULT_PICKS_PATH, DefaultFamily, KindOfWorkPick, KindPickWrite, UserDefaultPick, DefaultPickWrite)',
      'kind, personal = json.load(sys.stdin)',
      'assert "model_alias" not in KindPickWrite.model_fields',
      'for record, write, data in [(KindOfWorkPick, KindPickWrite, kind), (UserDefaultPick, DefaultPickWrite, personal)]:',
      '    assert record.model_validate(data).model_dump(mode="json") == data',
      '    values = {key: data[key] for key in write.model_fields}',
      '    assert write.model_validate(values).model_dump(mode="json") == values',
      'from cowork.factory.kind_of_work import _DEFAULT_FAMILY',
      'print(json.dumps([FACTORY_DEFAULT_PICKS_PATH, get_args(DefaultFamily), _DEFAULT_FAMILY]))',
    ].join('\n');
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', script],
      { input: JSON.stringify([kind, personal]), encoding: 'utf8', timeout: 30_000 });
    const [path, families, harnessFamilies] = JSON.parse(output);
    expect(path).toBe(FACTORY_DEFAULT_PICKS_PATH);
    expect(families.sort()).toEqual([...DEFAULT_PICK_FAMILIES].sort());
    /* The line Settings edits for each harness is the one its Start reads. */
    expect(harnessFamilies).toEqual(DEFAULT_FAMILY);
  }, 35_000);

  /* The Start box's picks, the next-agent card and Resume's answer each read
     an effort through harnessOffers, so it must take the pairs the sidecar
     stores and refuse the ones it refuses. */
  it.skipIf(!sidecar)("takes the same efforts on each harness as the paired sidecar's harness_offers", () => {
    const efforts = [...new Set([null, ...CLAUDE_EFFORT_LEVELS, ...CODEX_EFFORT_LEVELS, 'none', 'x-high', 'High', '', '1x'])];
    const pairs = START_HARNESSES.flatMap(harness => efforts.map(effort => ({ harness, effort })));
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from cowork.factory.ask_records import harness_offers',
      'print(json.dumps([harness_offers(**pair) for pair in json.load(sys.stdin)]))',
    ].join('\n')], { input: JSON.stringify(pairs), encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual(pairs.map(pair => harnessOffers(pair)));
  }, 30_000);

  /* The coordinator's start, its receipt, its go and its worktrees, each
     validated by the sidecar model that takes it. The sidecar must also
     refuse a coordinator with a work item and another agent without one, as
     parseGoCheckAnswer does. */
  it.skipIf(!sidecar)("accepts the coordinator's start, go and worktree bodies in the paired sidecar", () => {
    const request = {
      request_id: '8e705e74-90bd-4736-aaf6-785421a2f263', project_id: '75ede942-5d41-457a-83bb-ac8ca2a5ec20',
      pick: { model: 'sonnet', effort: 'high', ultracode: false }, memory_level: 'normal',
    } satisfies FactoryCoordinatorStartRequest;
    const receipt = { proposal_ask_id: 'coordinator-5b1f', name: 'coord-alpha' } satisfies FactoryCoordinatorStartReceipt;
    const go = {
      session_id: '9e4a6b1c-2d3e-4f50-8a61-7b8c9d0e1f23', launch_seq: 41, name: receipt.name, flow_agent: 'coordinator',
      work_item_id: null, harness: 'claude_code', launch_mode: 'mindshub', project_id: request.project_id, model: null, effort: null, ultracode: false,
      mode: 'manual', permission_mode: null, ask_first: false, plan_approved: false, start_line: 'You are the coordinator for the Cowork project "alpha".',
      start_line_without_plugin: 'Coordinate the work for alpha.', memory_without_plugin: 'Use the project notes.',
      memory_md: '', auto_memory_directory: null, plugin_skills: [{ name: 'findings-format', markdown: '# Save your findings', files: [] }], sideload_locked: false, hooks_locked: false,
      extra_folders: ['/Users/me/notes'], library_folders: ['/Users/me/team-notes'], read_folders: ['/Users/me/alpha/library/images'],
      plugin_skills_next: 1, factory_plugin_enabled: true,
      claude_trust: { trusted_resources: ['repo-a'], declined_resources: [], trusted_folders: [], declined_folders: ['/Users/me/notes'] },
    } satisfies GoCheckAnswer;
    expect(parseGoCheckAnswer(go, go.session_id)).toMatchObject({
      start_line_without_plugin: go.start_line_without_plugin, memory_without_plugin: go.memory_without_plugin,
    });
    const env = { PATH: '/usr/bin' };
    const coordinator: PrepareRequest = { sessionId: go.session_id, workItemId: null, flowAgent: 'coordinator' };
    const prepare = prepareBody(coordinator, env);
    const retry = prepareBody({ ...coordinator, retrySetup: true }, env);
    /* A writer's first prepare names its opening and the holder it takes the
       folder from, here one that left a task running; with the coordinator's
       retry it sends every field the model has. */
    const writer = prepareBody({ sessionId: '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f', workItemId: '00000012-0000-4000-8000-000000000012', flowAgent: 'review', opening: {
      ask_id: 'ask_1', opened_seq: 7, expected_holder_session_id: go.session_id, part_label: 'api', take_background: true } }, env);
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from typing import get_args',
      'from pydantic import ValidationError',
      'from cowork.factory import contract',
      'from cowork.factory.contract import SessionState',
      'from cowork.factory.start_box import FactoryCoordinatorStartRequest, FactoryCoordinatorStartReceipt',
      'from cowork.factory.worktree_routes import PrepareRequest',
      'request, receipt, go, prepare, retry, writer = json.load(sys.stdin)',
      'PrepareRequest.model_validate(prepare)',
      'PrepareRequest.model_validate(writer)',
      'assert set(retry) | set(writer) == set(PrepareRequest.model_fields), (sorted(set(retry) | set(writer)), tuple(PrepareRequest.model_fields))',
      'for model, body in [(FactoryCoordinatorStartRequest, request), (FactoryCoordinatorStartReceipt, receipt),',
      '                    (contract.GoCheckAnswer, go), (PrepareRequest, retry)]:',
      '    model.model_validate(body)',
      '    if model is not PrepareRequest:',
      '        left_out = {"sub_session"} if model is contract.GoCheckAnswer else set()',
      '        assert set(body) | left_out == set(model.model_fields), (model.__name__, body, tuple(model.model_fields))',
      'for model, body in [(contract.GoCheckAnswer, {**go, "work_item_id": "00000013-0000-4000-8000-000000000013"}), (contract.GoCheckAnswer, {**go, "flow_agent": "start_work"}),',
      '                    (PrepareRequest, {**prepare, "work_item_id": "00000013-0000-4000-8000-000000000013"}), (PrepareRequest, {**prepare, "flow_agent": "start_work"})]:',
      '    try:',
      '        model.model_validate(body)',
      '    except ValidationError:',
      '        continue',
      '    raise AssertionError(("took a wrong pairing", model.__name__, body))',
      'print(json.dumps([sorted(contract.FIRST_AGENTS), list(get_args(SessionState)), contract.COORDINATOR_RUNNING, contract.REPOSITORY_NOT_CLONED]))',
    ].join('\n')], { input: JSON.stringify([request, receipt, go, prepare, retry, writer]), encoding: 'utf8', timeout: 25_000 });
    const [firstAgents, states, running, notCloned] = JSON.parse(output);
    expect(firstAgents).toEqual([...FIRST_AGENTS].sort());
    expect(states).toEqual([...SESSION_STATES]);
    expect(running).toBe(COORDINATOR_RUNNING);
    expect(notCloned).toBe(REPOSITORY_NOT_CLONED);
  }, 30_000);

  /* The coordinator read's session, validated by the sidecar model that
     carries it, with the same fields. The "Use a coordinator for new work"
     setting and its route are gone from both sides. */
  it.skipIf(!sidecar)("accepts the coordinator's session in the paired sidecar, which serves no new-work coordinator setting", () => {
    const session = {
      session_id: '9e4a6b1c-2d3e-4f50-8a61-7b8c9d0e1f23', name: 'coord-alpha', state: 'stopped',
      launched_at: '2026-12-13T02:00:00Z', launch_seq: 3, harness: 'codex_tab', launch_mode: null, left_stopped: false,
    } satisfies FactoryCoordinatorSession;
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from cowork.factory import contract',
      'from cowork.factory.coordinator import FactoryCoordinatorSession',
      'from cowork.factory.launch_routes import FACTORY_PREFIX',
      'from cowork.factory.router import router',
      'session = json.load(sys.stdin)',
      'FactoryCoordinatorSession.model_validate(session)',
      'assert set(session) == set(FactoryCoordinatorSession.model_fields), tuple(FactoryCoordinatorSession.model_fields)',
      'print(json.dumps([hasattr(contract, "FACTORY_NEW_WORK_COORDINATOR_PATH"),',
      '  any((FACTORY_PREFIX + route.path).endswith("/new-work-coordinator") for route in router.routes)]))',
    ].join('\n')], { input: JSON.stringify(session), encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual([false, false]);
  }, 30_000);

  /* The model menu's PUT body, validated by the model of the route's own
     body, with the same fields in the body and in each model: the sidecar
     answers 422 for a body that breaks it, such as one that names bare ids,
     and serves the route on PUT. Each model carries its effort levels, empty
     where the window doesn't know them. */
  it.skipIf(!sidecar)("accepts the model menu body the window sends on the paired sidecar's PUT route, and refuses a malformed one", () => {
    const menu = { harness: 'claude_code', models: [
      { id: 'claude-opus-5-5', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
      { id: 'claude-sonnet-5-5', efforts: ['low', 'medium', 'high'] },
      { id: 'claude-haiku-5-5', efforts: [] },
    ] } satisfies FactoryModelMenu;
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys, typing',
      'from pydantic import TypeAdapter, ValidationError',
      'from cowork.factory.launch_routes import FACTORY_PREFIX',
      'from cowork.factory.router import router',
      'path, menu = json.load(sys.stdin)',
      'routes = [route for route in router.routes if FACTORY_PREFIX + route.path == path]',
      'methods = sorted({method for route in routes for method in route.methods})',
      'route = next(route for route in routes if "PUT" in route.methods)',
      'model = route.body_field.field_info.annotation if route.body_field is not None else None',
      'adapter = TypeAdapter(model)',
      'adapter.validate_python(menu)',
      'assert set(menu) == set(model.model_fields), tuple(model.model_fields)',
      'entry = typing.get_args(model.model_fields["models"].annotation)[0]',
      'assert all(set(item) == set(entry.model_fields) for item in menu["models"]), tuple(entry.model_fields)',
      'def refused(body):',
      '    try:',
      '        adapter.validate_python(body)',
      '    except ValidationError:',
      '        return True',
      '    return False',
      'print(json.dumps([methods, refused({"harness": "claude_code"}), refused({"harness": "claude_code", "models": "opus"}),',
      '  refused({"harness": "claude_code", "models": ["claude-opus-5-5"]})]))',
    ].join('\n')], { input: JSON.stringify([FACTORY_MODEL_MENU_PATH, menu]), encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual([expect.arrayContaining(['PUT']), true, true, true]);
  }, 30_000);

  /* The Work settings' body, validated by the sidecar model that carries it
     with the same fields, its modes, and the work item PATCH's mode, which
     takes either mode and refuses null. */
  it.skipIf(!sidecar)("accepts the Work settings and a work item's mode in the paired sidecar", () => {
    const settings = { suggest_picks: false, new_work_item_mode: 'auto' } satisfies FactoryWorkSettings;
    const patch = { mode: 'auto' } satisfies WorkItemPatch;
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from typing import get_args',
      'from pydantic import ValidationError',
      'from cowork.factory.contract import FACTORY_WORK_SETTINGS_PATH',
      'from cowork.factory.work_item_contracts import WorkItemPatch',
      'from cowork.factory.work_settings import FactoryWorkSettings, WorkItemMode',
      'settings, patch = json.load(sys.stdin)',
      'FactoryWorkSettings.model_validate(settings)',
      'assert set(settings) == set(FactoryWorkSettings.model_fields), (settings, tuple(FactoryWorkSettings.model_fields))',
      'assert WorkItemPatch.model_validate(patch).mode == patch["mode"]',
      'try:',
      '    WorkItemPatch.model_validate({"mode": None})',
      'except ValidationError:',
      '    pass',
      'else:',
      '    raise AssertionError("took a null mode")',
      'print(json.dumps([FACTORY_WORK_SETTINGS_PATH, list(get_args(WorkItemMode))]))',
    ].join('\n')], { input: JSON.stringify([settings, patch]), encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual([FACTORY_WORK_SETTINGS_PATH, [...WORK_ITEM_MODES]]);
  }, 30_000);

  /* The paired sidecar's lacks_auto_mode answers each model as this
     window's claudeLacksAutoMode does, so a Claude Code agent's permission
     line names the mode the go starts it in. The ids are the sidecar's
     AUTO_MODE_MODELS in tests/factory/test_work_item_mode_permission.py, in
     order. Each family runs auto mode from its own version on, the same on
     both sides (CLAUDE_AUTO_MODE_MINIMUM): Opus 4.6, Sonnet 4.6, Haiku 5.5,
     and any Fable. An 8-digit date is no minor, the older ids name the
     version first, and an alias, a provider's id or no model counts as
     running it. */
  it.skipIf(!sidecar)("reads which models run auto mode as the paired sidecar does", () => {
    const models = [null, '', 'sonnet', 'opus', 'haiku', 'fable', 'best', 'default', 'claude-opus-4-1', 'claude-opus-4-1-20250805',
      'claude-opus-4-5', 'claude-opus-4-6', 'claude-opus-4-7[1m]', 'claude-opus-4-8', 'claude-opus-5-5', 'claude-opus-5-5[1m]', 'claude-opus-6',
      'claude-sonnet-4-20250514', 'claude-sonnet-4.5', 'claude-sonnet-4-5-20250929', 'claude-sonnet-4-6', 'claude-sonnet-5-5', 'claude-haiku-4-5',
      'claude-haiku-5', 'claude-haiku-5-5', 'claude-fable-5-2', 'claude-3-opus-20240229', 'claude-3-5-haiku-20241022', 'claude-3-7-sonnet-20250219',
      'us.anthropic.claude-sonnet-4-6-v1:0', 'gpt-sol-6-1'];
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from cowork.factory.contract import CLAUDE_AUTO_MODE_MINIMUM, lacks_auto_mode',
      'print(json.dumps([[lacks_auto_mode(model=model) for model in json.load(sys.stdin)], dict(CLAUDE_AUTO_MODE_MINIMUM)]))',
    ].join('\n')], { input: JSON.stringify(models), encoding: 'utf8', timeout: 25_000 });
    const [lacks, minimum] = JSON.parse(output);
    expect(lacks).toEqual(models.map(model => claudeLacksAutoMode(model)));
    expect(minimum).toEqual(CLAUDE_AUTO_MODE_MINIMUM);
    expect(models.filter(model => claudeLacksAutoMode(model))).toEqual([
      'claude-opus-4-1', 'claude-opus-4-1-20250805', 'claude-opus-4-5', 'claude-sonnet-4-20250514', 'claude-sonnet-4.5', 'claude-sonnet-4-5-20250929',
      'claude-haiku-4-5', 'claude-haiku-5', 'claude-3-opus-20240229', 'claude-3-5-haiku-20241022', 'claude-3-7-sonnet-20250219',
    ]);
  }, 30_000);

  /* The next-agent card reads each open ask's proposal as the sidecar's
     Proposal model dumps it into the snapshot, so a dump it can't read fails
     the whole Inbox read. Claude Code's proposal carries Claude's effort and
     the coordinator's name; a Codex tab proposal carries Codex's own effort,
     a Codex engine proposal any level its model advertises, such as none,
     and Anton its model's level. Each dump carries the repositories the opening
     selected, which the card reads by resource id. The sidecar refuses to
     store an effort its harness never takes, as the card refuses to read one,
     so no stored proposal fails it. */
  it.skipIf(!sidecar)("reads the paired sidecar's stored proposals, and its launch modes and Codex efforts", () => {
    const mismatched = [['claude_code', 'ultra'], ['anton', 'High'], ['codex_tab', 'none']];
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from typing import get_args',
      'from pydantic import ValidationError',
      'from cowork.factory import contract',
      'from cowork.factory.ask_records import Proposal',
      'def later(harness, effort):',
      '    return Proposal(flow_agent="build", work_item_id="00000013-0000-4000-8000-000000000013", start_line="Build on work item 00000013.", harness=harness,',
      '                    effort=effort, working_folder="")',
      'claude = Proposal(flow_agent="start_work", work_item_id="00000013-0000-4000-8000-000000000013", work_kind="small_fix", start_line="Fix the flaky login test.",',
      '                  harness="claude_code", launch_mode="own_login", model="opus", effort="high", working_folder="",',
      '                  proposed_by_session_id="coord-1", proposed_by_name="coord-alpha")',
      'codex, anton = later("codex_tab", "ultra"), later("anton", "medium")',
      'engine = Proposal(flow_agent="start_work", work_item_id="00000013-0000-4000-8000-000000000013", work_kind="small_fix", start_line="Fix the flaky login test.",',
      '                  harness="codex_engine", effort="none", working_folder="",',
      '                  repositories=[{"resource_id": "res-1", "repo": "mindsdb/cowork", "base_branch": "main"}])',
      'refused = []',
      'for harness, effort in json.load(sys.stdin):',
      '    try:',
      '        later(harness, effort)',
      '    except ValidationError:',
      '        refused.append([harness, effort])',
      'modes = [field["enum"] for field in Proposal.model_json_schema()["properties"]["launch_mode"]["anyOf"] if "enum" in field]',
      'print(json.dumps([[proposal.model_dump(mode="json") for proposal in (claude, codex, anton, engine)], refused, modes[0],',
      '                  list(get_args(contract.CodexEffort))]))',
    ].join('\n')], { input: JSON.stringify(mismatched), encoding: 'utf8', timeout: 25_000 });
    const [[claude, codex, anton, engine], refused, modes, codexEfforts] = JSON.parse(output);
    expect(parseAskProposal(claude)).toEqual({
      flow_agent: 'start_work', work_kind: 'small_fix', harness: 'claude_code', launch_mode: 'own_login', model: 'opus', effort: 'high', ultracode: false,
      start_line: 'Fix the flaky login test.', repositories: [], proposed_by_session_id: 'coord-1', proposed_by_name: 'coord-alpha',
    });
    expect(parseAskProposal(codex)).toMatchObject({ harness: 'codex_tab', effort: 'ultra', proposed_by_name: null });
    expect(parseAskProposal(anton)).toMatchObject({ harness: 'anton', effort: 'medium' });
    expect(parseAskProposal(engine)).toMatchObject({
      flow_agent: 'start_work', harness: 'codex_engine', launch_mode: null, effort: 'none', repositories: [{ resource_id: 'res-1' }],
    });
    expect(refused).toEqual(mismatched);
    for (const [harness, effort] of mismatched) {
      expect(() => parseAskProposal({ ...codex, harness, effort })).toThrow(MalformedBody);
    }
    expect([...PROPOSAL_LAUNCH_MODES].sort()).toEqual(modes.sort());
    expect(codexEfforts).toEqual([...CODEX_EFFORT_LEVELS]);
  }, 30_000);

  /* A hand-off's card shows and sends its line for the harness it picks:
     the proposal carries the sidecar's own opening words on each harness the
     card can pick, and the card puts the picked harness's in place
     (startLineForHarness). The line the card then sends is the line the
     sidecar's start_line_for_harness records, which leaves it unchanged, so
     a retry or a lost answer's recovery reads back the line that was sent.
     A first agent's line is all the sidecar's words, so the card's read-only
     line on each harness is the line the Start box's go records there. */
  it.skipIf(!sidecar)("swaps a hand-off's opening words for the picked harness as the paired sidecar records them", () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json',
      'from datetime import UTC, datetime',
      'from cowork.factory.ask_records import StartOwnPicks',
      'from cowork.factory.first_start import FactoryStartPick, first_proposal',
      'from cowork.factory.handoffs import _proposal, start_line_for_harness',
      'from cowork.factory.kind_pick_contract import StartPrefill',
      'from cowork.factory.work_item_contracts import WorkItem',
      'now = datetime.now(UTC)',
      'def item(kind):',
      '    return WorkItem(id="00000013-0000-4000-8000-000000000013", title="Answer it", project_id="p1", owner_user_id="u1", work_kind=kind,',
      '                    created_at=now, updated_at=now)',
      'harnesses = ("claude_code", "codex_engine", "codex_tab", "anton")',
      'handoffs = []',
      'for proposed in harnesses:',
      '    opening = StartPrefill.model_validate({"prefill_source": "harness_default", "prefill": {"harness": proposed,',
      '        "launch_mode": "own_login" if proposed == "claude_code" else None, "model": None, "effort": None, "mode": "manual"}})',
      '    for agent, page in (("answer", None), ("start_work", "pg_" + "a" * 32)):',
      '        general = item("general")',
      '        proposal = _proposal(item=general, next_agent=agent, note="Check the release notes first.", opening=opening,',
      '                             update_page_id=page)',
      '        recorded = {}',
      '        for picked in harnesses:',
      '            def record(line):',
      '                return start_line_for_harness(start_line=line, item=general, next_agent=agent, update_page_id=page,',
      '                                              proposed=proposed, picked=picked)',
      '            line = record(proposal.start_line)',
      '            assert record(line) == line, (proposed, picked, line)',
      '            recorded[picked] = line',
      '        handoffs.append([proposal.model_dump(mode="json"), recorded])',
      'docs = item("docs")',
      'first = first_proposal(item=docs, pick=FactoryStartPick(model=None, effort=None, ultracode=False, harness="claude_code"),',
      '                       images=(), own_picks=StartOwnPicks(harness=True, model=False, effort=True))',
      'first_lines = {picked: first_proposal(item=docs, pick=FactoryStartPick(model=None, effort=None, ultracode=False, harness=picked), images=()).start_line',
      '               for picked in harnesses}',
      'print(json.dumps([handoffs, first.model_dump(mode="json"), first_lines]))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    const [handoffs, first, firstLines] = JSON.parse(output) as [[unknown, Record<StartHarness, string>][], unknown, Record<StartHarness, string>];
    expect(handoffs).toHaveLength(2 * START_HARNESSES.length);
    for (const [dump, recorded] of handoffs) {
      const proposal = parseAskProposal(dump)!;
      expect(Object.keys(proposal.start_line_heads ?? {}).sort()).toEqual([...START_HARNESSES].sort());
      const proposed = proposal.harness as StartHarness;
      for (const picked of START_HARNESSES) {
        expect(startLineForHarness(proposal.start_line, proposal.start_line_heads, proposed, picked)).toBe(recorded[picked]);
      }
      /* A Codex tab's line names no skill, and every other harness's does. */
      expect(recorded.codex_tab).not.toContain('Factory skills');
      expect(recorded.claude_code).toContain('load your Factory skills');
    }
    const firstProposal = parseAskProposal(first)!;
    expect(firstProposal.own_picks).toEqual({ harness: true, model: false, effort: true });
    for (const picked of START_HARNESSES) {
      expect(startLineForHarness(firstProposal.start_line, firstProposal.start_line_heads, 'claude_code', picked)).toBe(firstLines[picked]);
    }
  }, 30_000);

  it.skipIf(!sidecar)('matches the paired sidecar’s refusal values and accepted exit payloads', () => {
    const schema = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json',
      'from typing import get_args',
      'from cowork.factory.contract import GoRefusal, LaunchFailedReason, HostedTabExit, LAUNCH_SEQ_HEADER, StartRefusal',
      'print(json.dumps([get_args(GoRefusal), get_args(LaunchFailedReason), HostedTabExit.model_json_schema(), LAUNCH_SEQ_HEADER, get_args(StartRefusal)]))',
    ].join('\n')], { encoding: 'utf8', timeout: 25000 });
    const [refusals, reasons, exit, seqHeader, startRefusals] = JSON.parse(schema);
    expect(seqHeader).toBe(LAUNCH_SEQ_HEADER);
    expect([...GO_REFUSALS].sort()).toEqual(refusals.sort());
    expect([...START_REFUSALS].sort()).toEqual(startRefusals.sort());
    expect([...LAUNCH_FAILED_REASONS].sort()).toEqual(reasons.sort());
    const exits = [
      { quitting: false, exit_code: 7, pid: 123 },
      { quitting: true, exit_code: null },
      { quitting: true, exit_code: null, pid: 123, hung_up_at: '2026-12-16T19:30:00.000Z', relaunching: true },
    ] satisfies HostedTabExit[];
    expect(Object.keys(exit.properties).sort()).toEqual(Object.keys(exits[2]).sort());
    expect(exit.required).toEqual(['quitting']);
    expect(exit.properties.quitting.type).toBe('boolean');
    for (const key of ['pid', 'exit_code']) {
      expect(exit.properties[key].anyOf.map((field: { type: string }) => field.type).sort()).toEqual(['integer', 'null']);
    }
    /* When Cowork hung the process up, as main stamps it (launcher.ts's `ended`). */
    expect(exit.properties.hung_up_at.anyOf).toEqual([{ type: 'string', format: 'date-time' }, { type: 'null' }]);
    expect(exit.properties.relaunching).toMatchObject({ type: 'boolean', default: false });
  }, 30000);

  it.skipIf(!sidecar)('matches the paired sidecar’s sideload route, answer, tools values, row cause, session folder variable, hooks bridge tool and Codex question tool', () => {
    const answer = { sideload_locked: true, project_folder: false, factory_plugin_enabled: false } satisfies SideloadAnswer;
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from typing import get_args',
      'from cowork.factory import codex_hook_inputs, contract, mcp_bridge, session_state',
      'answer = contract.SideloadAnswer.model_validate(json.load(sys.stdin))',
      'print(json.dumps([contract.SIDELOAD_PATH, list(contract.SideloadAnswer.model_fields), answer.model_dump(mode="json"),',
      '                  get_args(contract.CoworkTools), get_args(contract.HostedTabSpawned.model_fields["cowork_tools"].annotation),',
      '                  get_args(session_state.ToolsCause), contract.SESSION_FOLDER_ENV, mcp_bridge.SESSION_FOLDER_ENV,',
      '                  mcp_bridge.HOOKS_PERMISSION_TOOL["name"], get_args(codex_hook_inputs.BeforeTool.model_fields["tool_name"].annotation)]))',
    ].join('\n')], { encoding: 'utf8', input: JSON.stringify(answer), timeout: 25_000 });
    const [path, fields, parsed, tools, spawnedTools, causes, folderEnv, bridgeEnv, hooksTool, questionTools] = JSON.parse(output);
    expect(path).toBe(SIDELOAD_PATH);
    expect(fields.sort()).toEqual(Object.keys(answer).sort());
    expect(parsed).toEqual(answer);
    expect(tools).toEqual([...COWORK_TOOLS]);
    expect(spawnedTools).toEqual([...COWORK_TOOLS]);
    expect(causes).toEqual([...TOOLS_CAUSES]);
    expect([folderEnv, bridgeEnv]).toEqual([COWORK_SESSION_FOLDER_ENV, COWORK_SESSION_FOLDER_ENV]);
    expect(hooksTool).toBe(CODEX_PERMISSION_TOOL);
    /* The tool a Codex tab's PreToolUse hook matches, whose name the sidecar
       gives a Plan mode question as its summary. */
    expect(questionTools).toEqual([CODEX_QUESTION_TOOL]);
  }, 30_000);

  it.skipIf(!sidecar)('matches the paired sidecar’s event sources', () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json',
      'from typing import get_args',
      'from cowork.factory.measurement_contracts import EventSource',
      'print(json.dumps(get_args(EventSource)))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual([...EVENT_SOURCES]);
  }, 30_000);

  /* A renamed field would refuse the whole snapshot, and a missing one would
     show no question to reply to. A turn the sidecar can't number is null. */
  it.skipIf(!sidecar)("reads an agent's wait for a reply as the paired sidecar sends it", () => {
    const waits = [
      { question: 'Fix it here too?', cut: false, turn_index: 3, since: '2027-01-01T12:00:00Z' },
      { question: 'the other half of it?', cut: true, turn_index: null, since: '2027-01-01T12:01:00Z' },
    ] satisfies Required<ReplyWait>[];
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from cowork.factory.reply_waits import ReplyWait',
      'print(json.dumps({"fields": sorted(ReplyWait.model_fields),',
      '  "waits": [ReplyWait.model_validate(wait).model_dump(mode="json") for wait in json.load(sys.stdin)]}))',
    ].join('\n')], { encoding: 'utf8', input: JSON.stringify(waits) });
    const served = JSON.parse(output) as { fields: string[]; waits: unknown[] };
    expect(served.fields).toEqual(Object.keys(waits[0]).sort());
    const read = parseInboxSnapshot({ ...snapshot(), sessions: served.waits.map((reply_wait, index) => ({ ...agent('agent-' + index, null), reply_wait })) });
    expect(read.sessions.map(row => row.reply_wait)).toEqual(waits);
    expect(FACTORY_API_MARKERS).toContain('reply-wait');
  }, 30_000);

  /* A renamed wait, field or refusal would leave a queued Start waiting for
     good, or show its ask as waiting on the user. */
  it.skipIf(!sidecar)("matches the paired sidecar's queued Start, and reads its queue back", () => {
    const accepted = {
      acknowledged_warnings: [{ code: 'skill_missing', level: 'warning', detail: { skill: 'review' } }],
      skill_warning_revision: 'r1', codex_checkouts: [], check_context: null,
    } satisfies Omit<Required<QueuedStartAccepted>, 'acknowledged_warnings'> & { acknowledged_warnings: unknown[] };
    const request = {
      answer: { decision: 'start', opened_seq: 7, pick: { harness: 'claude_code', model: 'opus', effort: 'high', ultracode: false }, memory_level: 'normal' } satisfies LaunchAnswer,
      holder_session_id: 'build-1', accepted, branch_name: null, ui_locale: 'en',
    } satisfies Record<keyof QueueStartRequest, unknown>;
    const hold = { code: 'go_refused', go: 'sign_off_required', reason: null, checks: [] } satisfies QueuedStartHold;
    const view = {
      queued_at: '2027-01-01T12:00:00Z',
      click: { pick: { harness: 'claude_code', launch_mode: null, model: 'opus', effort: 'high', ultracode: false }, start_line: 'Review it.', warnings: [] },
      waits_on: 'background', holder: { session_id: 'build-1', flow_agent: 'build', name: 'Build' },
      task: 'pnpm dev', hold, needs_you: true,
    } satisfies QueuedStart;
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from typing import get_args',
      'from cowork.factory import contract',
      'from cowork.factory.ask_records import QueuedStartHold, QueuedStartView, QueuedStartWait',
      'from cowork.factory.queued_starts import HoldRequest, QueuedStartAccepted, QueuedStarts, QueueStartRequest, ReadyQueuedStart',
      'sent = json.load(sys.stdin)',
      'request = QueueStartRequest.model_validate(sent["request"])',
      'held = HoldRequest.model_validate({"queued_at": sent["view"]["queued_at"], "hold": sent["view"]["hold"]})',
      'print(json.dumps({',
      '  "paths": [contract.QUEUED_START_PATH, contract.QUEUED_START_HOLD_PATH, contract.FACTORY_QUEUED_STARTS_PATH],',
      '  "waits": get_args(QueuedStartWait), "refusals": get_args(contract.QueueStartRefusal), "go": get_args(contract.QueuedGoRefusal),',
      '  "ready": sorted(ReadyQueuedStart.model_fields), "starts": sorted(QueuedStarts.model_fields),',
      '  "accepted": sorted(QueuedStartAccepted.model_fields), "holdFields": sorted(QueuedStartHold.model_fields),',
      '  "request": request.model_dump(mode="json"), "hold": held.hold.model_dump(mode="json"),',
      '  "view": QueuedStartView.model_validate(sent["view"]).model_dump(mode="json")}))',
    ].join('\n')], { encoding: 'utf8', input: JSON.stringify({ request, view }) });
    const ready = {
      ask_id: 0, queued_at: 0, project_id: 0, work_item_id: 0, work_kind: 0, flow_agent: 0, part_label: 0, answer: 0, accepted: 0,
      branch_name: 0, ui_locale: 0, expected_holder: 0,
    } satisfies Record<keyof ReadyQueuedStart, 0>;
    const served = JSON.parse(output);
    expect(served).toMatchObject({
      paths: [QUEUED_START_PATH, QUEUED_START_HOLD_PATH, QUEUED_STARTS_PATH],
      waits: [...QUEUED_START_WAITS], refusals: [...QUEUE_START_REFUSALS], go: [...QUEUED_GO_REFUSALS],
      // The sidecar also lists the agent the click's card showed.
      ready: [...Object.keys(ready), 'holder_session_id'].sort(),
      starts: Object.keys({ ready: 0, waiting: 0 } satisfies Record<keyof QueuedStarts, 0>).sort(),
      accepted: Object.keys(accepted).sort(), holdFields: Object.keys(hold).sort(), hold,
    });
    expect(served.request).toEqual(request);
    expect(parseQueuedStart(served.view)).toEqual(view);
    expect(FACTORY_API_MARKERS).toContain(QUEUED_START_MARKER);
  }, 30_000);

  /* A header or source renamed on one side records every Inbox answer to
     Anton as given in the agent's tab, without an error. A renamed extend
     frame lets the chat's idle window cut a question More time extended, and
     a renamed path takes More time's window proof away. CancelRequest ignores
     a field it doesn't declare, so a renamed run guard would let Stop cancel
     whatever turn the chat runs now. */
  it.skipIf(!sidecar)('matches the paired sidecar’s Anton answer, More time and cancel names', () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json',
      'from cowork.streaming.turn_observers import ANSWER_SOURCE_HEADER, ANSWER_SOURCE_INBOX, ASK_USER_EXTENDED_EVENT',
      'from cowork.factory.anton_asks import MORE_TIME_SECONDS',
      'from cowork.factory.contract import ASK_MORE_TIME_PATH',
      'from cowork.api.v1.endpoints.responses import CancelRequest',
      'print(json.dumps([ANSWER_SOURCE_HEADER, ANSWER_SOURCE_INBOX, ASK_USER_EXTENDED_EVENT, MORE_TIME_SECONDS,',
      '  ASK_MORE_TIME_PATH, list(CancelRequest.model_fields)]))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    const [header, source, extended, seconds, moreTime, cancelFields] =
      JSON.parse(output) as [string, string, string, number, string, string[]];
    expect([header, source, extended, seconds, moreTime]).toEqual([
      ANSWER_SOURCE_HEADER, ANSWER_SOURCE_INBOX, ASK_USER_EXTENDED_EVENT, MORE_TIME_SECONDS, ASK_MORE_TIME_PATH,
    ]);
    /* Every field desktop main posts, which the type checker holds to AntonCancelRequest's keys. */
    const posted = Object.keys({ conversation_id: true, expected_run_id: true } satisfies Record<keyof AntonCancelRequest, true>);
    expect(cancelFields).toEqual(expect.arrayContaining(posted));
  }, 30_000);

  /* A renamed header leaves an Anton agent's first turn in English whatever
     language the app shows. */
  it.skipIf(!sidecar)('matches the paired sidecar’s UI language header', () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c',
      'from cowork.common.ui_locale import UI_LOCALE_HEADER; print(UI_LOCALE_HEADER)'], { encoding: 'utf8', timeout: 25_000 });
    expect(output.trim()).toBe(UI_LOCALE_HEADER);
  }, 30_000);

  /* A renamed header or problem reads every anton_too_old refusal as a
     service that didn't answer, so the window never says what to install. A
     renamed 503 detail reads an unconfirmed Anton start as a lost answer,
     which desktop main polls for a minute. A renamed reopen reason leaves the
     reopened ask's card without the refusal it reopened for. */
  it.skipIf(!sidecar)('matches the paired sidecar’s Anton refusal headers, problems, reopen reasons and unconfirmed start', () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, typing',
      'from cowork.factory.anton_launch import (',
      '    ANTON_INSTALLED_HEADER, ANTON_PROBLEM_HEADER, ANTON_REQUIRED_HEADER, ANTON_START_UNCONFIRMED, AntonProblem,',
      '    AntonReopenReason,',
      ')',
      'print(json.dumps({',
      '    "headers": [ANTON_INSTALLED_HEADER, ANTON_REQUIRED_HEADER, ANTON_PROBLEM_HEADER],',
      '    "problems": list(typing.get_args(AntonProblem)),',
      '    "reopen": list(typing.get_args(AntonReopenReason)),',
      '    "unconfirmed": ANTON_START_UNCONFIRMED,',
      '}))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual({
      headers: [ANTON_INSTALLED_HEADER, ANTON_REQUIRED_HEADER, ANTON_PROBLEM_HEADER],
      problems: [...ANTON_PROBLEMS],
      reopen: [...ANTON_REOPEN_REASONS],
      unconfirmed: ANTON_START_UNCONFIRMED,
    });
  }, 30_000);

  it.skipIf(!sidecar)('matches the paired sidecar’s answer refusals', () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json',
      'from typing import get_args',
      'from cowork.factory.contract import AnswerRefusal',
      'print(json.dumps(get_args(AnswerRefusal)))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual([...ANSWER_REFUSALS]);
  }, 30_000);

  /* The reason a pr_create_draft call writes on the older hook ask its retry
     supersedes is one the card labels, so the answer history reports it. */
  it.skipIf(!sidecar)('matches the paired sidecar’s engine withdrawals', () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json',
      'from typing import get_args',
      'from cowork.factory.contract import EngineWithdrawal',
      'from cowork.factory.draft_prs import _SUPERSEDED',
      'print(json.dumps({"withdrawals": get_args(EngineWithdrawal), "superseded": _SUPERSEDED}))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    const sidecarWithdrawals = JSON.parse(output) as { withdrawals: string[]; superseded: string };
    expect(sidecarWithdrawals.withdrawals).toEqual([...ENGINE_WITHDRAWALS]);
    expect(ENGINE_WITHDRAWALS).toContain(sidecarWithdrawals.superseded);
  }, 30_000);

  it.skipIf(!sidecar)("reads a finding question's withdrawal reason from the paired sidecar's answer history", () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'from cowork.factory.findings_asks import ANSWERED_ON_PAGE_REASON',
      'from cowork.factory.schemas import AnsweredAsk, AnswerHistory',
      'at = "2026-12-21T10:39:00Z"',
      'question = AnsweredAsk(ask_id="q1", kind="question", project_id="p1", work_item_id="w1", session_id="b1",',
      '    agent_name="Build", source="sidecar", page_id="f1", item_key="q1", line=4, summary="Log each try?",',
      '    answerable_in=["inbox"], state="withdrawn", withdrawal_reason=ANSWERED_ON_PAGE_REASON,',
      '    opened_at=at, closed_at=at, repeatedly_asking=False, repeatedly_asking_until=None, queue_blocked=False)',
      'print(AnswerHistory(asks=[question], next_before=None).model_dump_json())',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    expect(parseAnswerHistory(JSON.parse(output)).asks[0].withdrawal_reason).toBe(ANSWERED_ON_PAGE_REASON);
  }, 30_000);

  it.skipIf(!sidecar)('matches the paired sidecar’s final hand-off withdrawal', () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json',
      'from cowork.factory.contract import FINAL_HANDOFF_WITHDRAWAL',
      'print(json.dumps(FINAL_HANDOFF_WITHDRAWAL))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toBe(FINAL_HANDOFF_WITHDRAWAL);
  }, 30_000);

  it.skipIf(!sidecar)('reads the paired outside-edit body, diff and answer for the displayed version', () => {
    const change = { scope: 'repository', repo: 'github.com/example-org/svc', slot: 'lessons', external_version_id: '2',
      diff: '+outside', initial_snapshot: true, removed: true, revert_pending: true, suspected_writer: null, changed_at: null,
    } satisfies Required<MemoryChange>;
    const answers = (['keep', 'revert'] as const).map(decision =>
      ({ decision, external_version_id: change.external_version_id } satisfies AskAnswer));
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from cowork.factory.ask_records import MemoryChange',
      'from cowork.factory.memory_change_asks import MemoryChangeAnswer, MemoryChangeDiff',
      'from cowork.factory.ask_routes import get_memory_change_diff, router',
      'change, answers = json.load(sys.stdin)',
      'route = next(r for r in router.routes if r.endpoint is get_memory_change_diff)',
      'diff = MemoryChangeDiff(external_version_id=change["external_version_id"], diff=change["diff"])',
      'print(json.dumps([MemoryChange.model_validate(change).model_dump(mode="json"), diff.model_dump(),',
      '    [MemoryChangeAnswer.model_validate(a).model_dump() for a in answers], route.path, sorted(route.methods)]))',
    ].join('\n')], { input: JSON.stringify([change, answers]), encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual([change, { external_version_id: '2', diff: '+outside' }, answers,
      '/asks/{ask_id}/memory-change/diff', ['GET']]);
  }, 30_000);

  /* A standard's outside edit names its kind in the standards scope, and the
     sidecar refuses a standard in a memory tier and a memory slot in the
     standards scope, as the Inbox's parser does. */
  it.skipIf(!sidecar)('matches the paired sidecar’s outside-edit scopes', () => {
    const change = { scope: 'standards', slot: 'coding', external_version_id: '4', diff: '+line', initial_snapshot: false,
      suspected_writer: null, changed_at: null,
    } satisfies MemoryChange;
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from typing import get_args',
      'from pydantic import ValidationError',
      'from cowork.factory.ask_records import MemoryChange, MemoryChangeScope',
      'change = json.load(sys.stdin)',
      'MemoryChange.model_validate(change)',
      'for bad in [{**change, "slot": "rules"}, {**change, "scope": "global"}, {**change, "scope": "repository"}]:',
      '    try:',
      '        MemoryChange.model_validate(bad)',
      '    except ValidationError:',
      '        continue',
      '    raise AssertionError(("took a mixed scope", bad))',
      'print(json.dumps(get_args(MemoryChangeScope)))',
    ].join('\n')], { input: JSON.stringify(change), encoding: 'utf8', timeout: 25_000 });
    const scopes: MemoryChangeScope[] = [...MEMORY_CHANGE_SCOPES];
    expect(JSON.parse(output).sort()).toEqual(scopes.sort());
  }, 30_000);

  it.skipIf(!sidecar)('matches the paired sidecar’s open-ask Auto hold values', () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json',
      'from typing import get_args',
      'from cowork.factory.ask_records import AutoStartHold, OpenAsk',
      'field = OpenAsk.model_fields["auto_start_hold"]',
      'assert field.default is None and set(get_args(field.annotation)) == {AutoStartHold, type(None)}',
      'scope = OpenAsk.model_fields["auto_start_hold_personal_row"]',
      'assert scope.annotation is bool and scope.default is False',
      'print(json.dumps(get_args(AutoStartHold)))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    const reasons: string[] = JSON.parse(output);
    expect(new Set(reasons)).toEqual(new Set(AUTO_START_HOLDS));
  }, 30_000);

  it('reads known hold reasons and routes to the personal row only for an explicit true', () => {
    const next = ask('start', { kind: 'next_agent' });
    const open_asks = [
      ...AUTO_START_HOLDS.map(reason => ({ ...next, ask_id: reason, auto_start_hold: reason, auto_start_hold_personal_row: true })),
      { ...next, ask_id: 'older' },
      { ...next, ask_id: 'newer', auto_start_hold: 'future_reason', auto_start_hold_personal_row: true },
      { ...next, ask_id: 'project', auto_start_hold: 'kind_own_login' },
      { ...next, ask_id: 'unrecognized-scope', auto_start_hold: 'kind_own_login', auto_start_hold_personal_row: 'true' },
    ];
    const parsed = parseInboxSnapshot({ ...snapshot(), open_asks }).open_asks;
    expect(parsed.map(row => [row.auto_start_hold, row.auto_start_hold_personal_row])).toEqual([
      ...AUTO_START_HOLDS.map(reason => [reason, true]), [undefined, undefined], [undefined, undefined],
      ['kind_own_login', undefined], ['kind_own_login', undefined],
    ]);
  });

  it.skipIf(!sidecar)('matches the paired sidecar’s question and option fields', () => {
    const option = { label: 'peg', description: null, value: null } satisfies AskOption;
    const question = { text: 'Which parser?', options: [option], multi_select: false, is_other: true, suggested: 'peg' } satisfies AskQuestion;
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json',
      'from cowork.factory.ask_records import AskOption, AskQuestion',
      'print(json.dumps([sorted(AskQuestion.model_fields), sorted(AskOption.model_fields)]))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual([Object.keys(question).sort(), Object.keys(option).sort()]);
  }, 30_000);

  /* Every body a Claude Code agent's own plan and question card sends, as
     the sidecar's PlanAnswer and QuestionAnswer read them, and the notes the
     plan's models refuse. The bound counts code points on both sides. */
  it.skipIf(!sidecar)("takes the plan and question cards' bodies in the paired sidecar, and refuses the notes it refuses", () => {
    const emoji = '\u{1F33F}';
    const plans = [
      { decision: 'plan_accepted' }, { decision: 'plan_accepted', note: 'Run the migration first.' },
      { decision: 'plan_accepted', restart: { effort: 'max', ultracode: true } }, { decision: 'plan_accepted', by_auto: true },
      { decision: 'send_back' }, { decision: 'send_back', note: 'Split the parser change out.' },
      { decision: 'send_back', note: emoji.repeat(PLAN_NOTE_MAX_CHARS) },
    ] satisfies PlanAnswer[];
    const refused = [
      { decision: 'send_back', note: emoji.repeat(PLAN_NOTE_MAX_CHARS + 1) }, { decision: 'plan_accepted', note: '   ' },
      { decision: 'plan_accepted', note: 'a\u0000b' },
      /* Only an approval restarts the agent, and Auto only approves. Auto
         approves a plan as shown, so its approval restarts nothing. */
      { decision: 'send_back', restart: { effort: 'high', ultracode: false } }, { decision: 'send_back', by_auto: true },
      { decision: 'plan_accepted', by_auto: true, restart: { effort: 'low', ultracode: false } },
    ] satisfies PlanAnswer[];
    const replies: QuestionReply[] = [{ index: 0, values: ['streaming'], text: null }, { index: 1, values: [], text: 'typed answer' },
      { index: 2, values: ['a', 'b'], text: null }];
    const question = { answers: replies } satisfies AskAnswer;
    const autoQuestion = { answers: [{ index: 0, values: ['streaming'], text: null }], by_auto: true } satisfies AskAnswer;
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from pydantic import ValidationError',
      'from cowork.factory.ask_answers import PlanAnswer, QuestionAnswer',
      'from cowork.factory.contract import PLAN_NOTE_MAX_CHARS',
      'plans, refused, question, auto_question = json.load(sys.stdin)',
      'def refuses(body):',
      '    try: PlanAnswer.model_validate(body)',
      '    except ValidationError: return True',
      '    return False',
      'print(json.dumps([PLAN_NOTE_MAX_CHARS, [PlanAnswer.model_validate(body).model_dump(exclude_unset=True) for body in plans],',
      '    [refuses(body) for body in refused], QuestionAnswer.model_validate(question).model_dump(mode="json"),',
      '    QuestionAnswer.model_validate(auto_question).model_dump(mode="json")]))',
    ].join('\n')], { input: JSON.stringify([plans, refused, question, autoQuestion]), encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual([PLAN_NOTE_MAX_CHARS, plans, refused.map(() => true), question, autoQuestion]);
  }, 30_000);

  /* isHookPlan picks the asks whose plan shows whole and whose answer is a
     PlanAnswer, so it tells a Claude Code agent's own plan from Cowork's
     hand-off plan as the sidecar's opening (_plan_opening, which keeps the
     plan whole) and its answer route (hook_plan, on the stored row) do.
     Every stored row here names the hook as its source, so hook_plan's own
     harness, hand-off and kind checks decide each case. */
  it.skipIf(!sidecar)("tells a Claude Code agent's own plan as the paired sidecar's _plan_opening and hook_plan do", () => {
    const handoff = { kind: 'plan', flow_agent: 'build', report_written: false } as const;
    const cases = (['plan_review', 'question', 'permission'] as const).flatMap(kind =>
      (['claude_code', 'codex_tab', 'codex_engine', 'anton', null] as const).flatMap(harness =>
        [null, handoff].map(planHandoff => ({ kind, harness, handoff: planHandoff }))));
    const desktop = cases.map(fields => isHookPlan(ask('plan', fields)));
    expect(desktop.filter(Boolean)).toHaveLength(1);
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from cowork.factory.ask_answers import hook_plan, _plan_opening',
      'from cowork.factory.ask_records import Ask',
      'from cowork.factory.models import AskRow',
      'print(json.dumps([[_plan_opening(ask=Ask(ask_id="plan", summary="Plan", answerable_in=["inbox"], **fields)),',
      '    hook_plan(row=AskRow(ask_id="plan", source="hook", **fields))]',
      '    for fields in json.load(sys.stdin)]))',
    ].join('\n')], { input: JSON.stringify(cases), encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual(desktop.map(own => [own, own]));
  }, 30_000);

  /* The paired sidecar's go_mode moves a Claude Code agent with no work
     item, after the go on its plan, back to auto when it started in auto
     mode, to acceptEdits when it writes code and started there, and to
     default from any other start, for each flow agent and each mode it can
     start in. */
  it.skipIf(!sidecar)("moves each flow agent after the go on its plan to the mode the paired sidecar's go_mode sets", () => {
    const starts = [...PERMISSION_MODE_FLAGS, 'later_mode', null];
    const cells = FLOW_AGENTS.flatMap(flowAgent => starts.map(start => ({ flowAgent, start })));
    const desktop = cells.map(({ flowAgent, start }) => {
      if (start === 'auto') return 'auto';
      return start === 'acceptEdits' && !isOneOf(NO_CODE_FLOW_AGENTS, flowAgent) ? 'acceptEdits' : 'default';
    });
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from datetime import UTC, datetime',
      'from sqlalchemy import create_engine',
      'from sqlmodel import Session',
      'from cowork.factory.claude_permission_asks import go_mode',
      'from cowork.factory.models import FACTORY_METADATA, FactoryHostedTab',
      'engine = create_engine("sqlite://")',
      'FACTORY_METADATA.create_all(engine)',
      'modes = []',
      'with Session(engine) as db:',
      '    for index, cell in enumerate(json.load(sys.stdin)):',
      '        tab = f"tab-{index}"',
      '        db.add(FactoryHostedTab(tab_id=tab, user_id="owner", project_id="project", harness="claude_code",',
      '            name=cell["flowAgent"], flow_agent=cell["flowAgent"], cwd="/project", extra_dirs=[], launch_mode="own_login",',
      '            ultracode=False, state="running", tab_open=True, opened_at=datetime.now(UTC), start_permission_mode=cell["start"]))',
      '        db.flush()',
      '        modes.append(go_mode(db=db, session_id=tab, flow_agent=cell["flowAgent"]))',
      'print(json.dumps(modes))',
    ].join('\n')], { input: JSON.stringify(cells), encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual(desktop);
  }, 30_000);

  it('pins the --permission-mode values a go can pick', () => {
    expect(PERMISSION_MODE_FLAGS).toEqual(['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions']);
    expect(FLOW_AGENTS).toEqual(['start_work', 'build', 'review', 'debug', 'answer', 'pr_review', 'coordinator', 'sub_session']);
    expect(NO_CODE_FLOW_AGENTS).toEqual(['start_work', 'answer', 'pr_review', 'coordinator']);
    expect(TELEMETRY_CHOICES).toEqual(['cowork', 'user_exporter']);
    expect(PLUGIN_SKILL_NAME_PATTERN.source).toBe('^[a-z0-9][a-z0-9-]{0,63}$');
  });

  it('pins the launch bounds', () => {
    expect(MODEL_ID_PATTERN.source).toBe('^[A-Za-z][A-Za-z0-9._:[\\]-]{0,255}$');
    expect(ASK_ID_MAX_CHARS).toBe(256);
    expect(CODEX_HOME_MAX_CHARS).toBe(4096);
    expect(PLUGIN_SKILLS_MAX).toBe(32);
    expect([PLUGIN_SKILL_FILES_MAX, PLUGIN_SKILL_FILE_PATH_MAX]).toEqual([256, 512]);
    expect([GO_CHECK_BUDGET_SECONDS, GO_CHECK_TIMEOUT_SECONDS]).toEqual([10, 15]);
    expect(CLAUDE_CODE_INBOX_ANSWERS_VERSION).toBe('2.1.337');
    expect(PLAN_NOTE_MAX_CHARS).toBe(4_000);
    expect([CLAUDE_TRUST_WAIT_MARKER, CLAUDE_TRUST_WAIT_FOLDERS_MAX, CLAUDE_TRUST_WAIT_FOLDER_MAX_CHARS])
      .toEqual(['claude-trust-wait', CLAUDE_TRUST_ANSWERS_MAX, 32_768]);
  });

  it('pins the session files the sidecar reads, and the tools that ask', () => {
    expect([SESSION_TOKENS_FILE, MCP_TOKEN_KEY]).toEqual(['tokens.json', 'mcp']);
    expect(COWORK_MCP_SERVER).toBe('cowork');
    expect(COWORK_WRITE_TOOLS).toEqual(['pr_create_draft', 'linear_issue_create', 'linear_issue_update']);
    expect(OTLP_PATH).toBe('/api/v1/factory/otlp');
  });

  /* A yes that commits after desktop main stops waiting would leave a go used
     by no running agent. */
  it('ends the go check before desktop main stops waiting', () => {
    expect(GO_CHECK_BUDGET_SECONDS).toBeLessThan(GO_CHECK_TIMEOUT_SECONDS);
  });

  it.skipIf(!process.env.FACTORY_SIDECAR_CHECKOUT)('warns below the release from which the paired sidecar answers asks in the Inbox', () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', process.env.FACTORY_SIDECAR_CHECKOUT!, 'python', '-c',
      'from cowork.factory.contract import CLAUDE_CODE_INBOX_ANSWERS_VERSION; print(CLAUDE_CODE_INBOX_ANSWERS_VERSION)'],
    { encoding: 'utf8', timeout: 25_000 });
    expect(output.trim()).toBe(CLAUDE_CODE_INBOX_ANSWERS_VERSION);
  }, 30_000);

  it.skipIf(!process.env.FACTORY_SIDECAR_CHECKOUT)('warns below the Codex release from which the paired sidecar answers a Codex tab’s asks in the Inbox', () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', process.env.FACTORY_SIDECAR_CHECKOUT!, 'python', '-c',
      'from cowork.factory.contract import CODEX_TAB_INBOX_ANSWERS_VERSION; print(CODEX_TAB_INBOX_ANSWERS_VERSION)'],
    { encoding: 'utf8', timeout: 25_000 });
    expect(output.trim()).toBe(MIN_RECORDED_CODEX_VERSION);
  }, 30_000);

  it('pins the session id as a lowercase UUID4', () => {
    expect(SESSION_ID_PATTERN.source).toBe('^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$');
    expect(SESSION_ID_PATTERN.flags).toBe('');
    for (const id of ['9e4a6b1c-2d3e-4f50-8a61-7b8c9d0e1f23', '00000000-0000-4000-b000-000000000000']) {
      expect(SESSION_ID_PATTERN.test(id)).toBe(true);
    }
    for (const id of [
      '9E4A6B1C-2D3E-4F50-8A61-7B8C9D0E1F23',
      '9e4a6b1c-2d3e-1f50-8a61-7b8c9d0e1f23',
      '9e4a6b1c-2d3e-4f50-c a61-7b8c9d0e1f23',
      '9e4a6b1c-2d3e-4f50-7a61-7b8c9d0e1f23',
      '9e4a6b1c2d3e4f508a617b8c9d0e1f23',
      '9e4a6b1c-2d3e-4f50-8a61-7b8c9d0e1f23\n',
      '../9e4a6b1c-2d3e-4f50-8a61-7b8c9d0e1f23',
    ]) {
      expect(SESSION_ID_PATTERN.test(id)).toBe(false);
    }
  });

  /* The window checks a work item ID with WORK_ITEM_ID_PATTERN before it
     launches an agent, checks a branch or prepares a folder, and the sidecar
     reads an ID only through canonical_work_item_id. Each spelling below must
     get the same answer on both sides, and only the canonical one passes. */
  const WORK_ITEM_ID = '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f';
  const WORK_ITEM_ID_SPELLINGS: readonly (readonly [string, boolean])[] = [
    [WORK_ITEM_ID, true],
    [WORK_ITEM_ID.toUpperCase(), false],
    ['019a8c3e-7b2f-7d10-9c4e-2f1a6b8d0e31', false],
    ['3f9a1c2e-7b4d-4c1a-ce2f-5a6b7c8d9e0f', false],
    ['{' + WORK_ITEM_ID + '}', false],
    ['urn:uuid:' + WORK_ITEM_ID, false],
    [WORK_ITEM_ID.replaceAll('-', ''), false],
    [WORK_ITEM_ID + '\n', false],
    ['wi_3', false],
    ['3', false],
  ];

  it('takes a work item ID only as a canonical lowercase UUID4, and shortens it to its first 8 characters', () => {
    expect(WORK_ITEM_ID_PATTERN).toBe(SESSION_ID_PATTERN);
    expect(WORK_ITEM_ID_SPELLINGS.map(([id]) => WORK_ITEM_ID_PATTERN.test(id))).toEqual(WORK_ITEM_ID_SPELLINGS.map(([, canonical]) => canonical));
    expect(shortWorkItemId(WORK_ITEM_ID)).toBe('3f9a1c2e');
  });

  it.skipIf(!process.env.FACTORY_SIDECAR_CHECKOUT)('takes and refuses the same work item ID spellings as the paired sidecar, and shortens an ID as it does', () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', process.env.FACTORY_SIDECAR_CHECKOUT!, 'python', '-c', [
      'import json, sys',
      'from cowork.factory.work_item_contracts import SHORT_WORK_ITEM_ID_CHARS, canonical_work_item_id, short_work_item_id',
      'spellings = json.load(sys.stdin)',
      'answers = [canonical_work_item_id(work_item_id=value) for value in spellings]',
      'print(json.dumps([answers, short_work_item_id(work_item_id=spellings[0]), SHORT_WORK_ITEM_ID_CHARS]))',
    ].join('\n')], { input: JSON.stringify(WORK_ITEM_ID_SPELLINGS.map(([id]) => id)), encoding: 'utf8', timeout: 25_000 });
    const [answers, short, shortChars] = JSON.parse(output) as [(string | null)[], string, number];
    expect(answers).toEqual(WORK_ITEM_ID_SPELLINGS.map(([id]) => WORK_ITEM_ID_PATTERN.test(id) ? id : null));
    expect(short).toBe(shortWorkItemId(WORK_ITEM_ID));
    expect(shortChars).toBe(SHORT_WORK_ITEM_ID_CHARS);
  }, 30_000);

  /* The window casts a work item to WorkItem after checking some of its
     fields, and a Library page summary to PageSummary after checking none, so
     a field that one side renames, adds or drops reads as undefined with no
     error. Each fixture below holds every field its type names, and the
     sidecar must take it and send it back under the same names. The window
     reads only some of a page summary's fields, and the test names the
     sidecar's others. */
  const windowWorkItem = {
    id: WORK_ITEM_ID, item_type: 'work_item', title: 'Fix the flaky login test', state: 'in_progress', flow_step: 'build',
    agent_step: 'code', project_id: '75ede942-5d41-457a-83bb-ac8ca2a5ec20',
    sources: [{ provider: 'linear', ref: 'EX-1', url: 'https://linear.app/example/issue/EX-1' },
      { provider: 'github', ref: 'example/auth#7', url: 'https://github.com/example/auth/pull/7', kind: 'pull_request' }],
    origin: { page_id: 'pg_0123456789abcdef0123456789abcdef', session_id: null, url: null, line: 3, added_by: 'coordinator' },
    repositories: [{ resource_id: 'r1', repo: 'example/auth', base_branch: 'main', branch_created_at: '2026-12-04T11:00:00Z',
      tier_key: 'github.com/example/auth' }],
    work_kind: 'small_fix', work_kind_fixed: true, owner_user_id: 'owner', session_ids: ['s1'], parts_requested: 1,
    parts: [{ label: 'Login', behavior: 'The test passes', repository_ids: ['r1'], low_hours: 1, high_hours: 2, session_id: 's1',
      branch: 'alex/wi-3f9a1c2e-fix-the-flaky-login-test', ticket_ref: null, state: 'running', agent_step: 'code', failure: null }],
    branch: 'alex/wi-3f9a1c2e-fix-the-flaky-login-test',
    prs: [{ repo: 'example/auth', number: 7, branch: 'alex/wi-3f9a1c2e-fix-the-flaky-login-test', session_id: 's1', linked_by: 'branch',
      merge_after: [], state: 'open', ci: 'passing' }],
    priority: 2, due: '2026-12-20', notes_page_id: null, findings_page_id: 'pg_0123456789abcdef0123456789abcdef', mode: 'manual',
    prompts: [{ text: 'Fix it', session_id: 's1', saved_at: '2026-12-04T11:00:00Z' }],
    combined_into: null, combined_from: [], snoozed_until: null, created_at: '2026-12-04T10:00:00Z', updated_at: '2026-12-04T11:00:00Z',
    closed_reason: null, dropped_from: null, pending_close: 'merge', outcome: 'merged', finished_at: '2026-12-04T11:00:00Z',
    took_hours: null, first_estimate_high_hours: 4,
  } satisfies Required<WorkItem>;
  /* The work item as GET /api/v1/factory/state carries it: the record plus
     the fields only SnapshotWorkItem adds, the coordinator's suggestion
     among them. The sidecar's general WorkItem refuses those fields. */
  const windowSnapshotWorkItem = {
    ...windowWorkItem, changed_seq: 12, takes_linear_ticket: true, start_sign_off: { session_id: 'plan-2', linear_ticket_due: true },
    handoff_under_way: true, done_stage_session: 'plan-2', denied_draft_pr: null,
    close_handoff: { session_id: 'plan-2', sign_off_seq: 8, next_agent: 'build', handoff_seq: 9 },
    suggestion: { work_kind: 'small_fix', model: 'claude-sonnet-5-5', depth: 'lean', reason: 'One flaky test in one fixture.',
      coordinator_name: 'coord-auth', stored_at: '2026-12-04T11:00:00Z', repositories: ['cowork'], repositories_from: 'ticket' },
    coordinator_notes: '- The test waits on a fixed port.',
    signed_story_version: 3,
  } satisfies Required<InboxWorkItem>;
  it.skipIf(!process.env.FACTORY_SIDECAR_CHECKOUT)('reads every kind of finding from the paired sidecar lifecycle result', () => {
    const work_item_id = windowWorkItem.id;
    const check = {
      kind: 'transition', closed: false, dropped: false, needs_confirm: true, confirmation_token: null, undo_token: null, undo_until: null,
      results: [windowWorkItem],
      open_asks: [{ work_item_id, ask_id: 'plan', session_id: 'build', summary: 'Review the plan' },
        { work_item_id, ask_id: 'draft', session_id: 'build', summary: 'Push jdoe/ENG-123-login-flake and open a draft PR on mindsdb/cowork into staging?',
          draft_pr: CHECKED_DRAFT_PR },
        { work_item_id, ask_id: 'linear', session_id: null, summary: 'Write to Linear', linear_kind: 'ticket' }],
      running_agents: [{ work_item_id, session_id: 'build', name: 'Build', harness: 'claude_code', launch_seq: 42, stop_capability: 'graceful', doing: 'needs_you' }],
      uncommitted_files: [{ work_item_id, repo: 'sync', branch: 'retry-sync', path: 'draft.txt' }],
      session_files: [{ work_item_id, session_id: 's2', number: 2, files: ['sync · draft.txt'], count: 21, unread_folders: ['queue'] }],
      unpushed_branches: [{ work_item_id, repo: 'sync', branch: 'alex/fix', commits: 2, compare_error: null },
        ...BRANCH_COMPARE_ERRORS.map(compare_error => ({ work_item_id, repo: 'sync', branch: 'alex/' + compare_error, commits: 0, compare_error }))],
      missing_checkouts: [{ work_item_id, repo: 'sync', branch: 'alex/fix', path: '/work/sync', folder: '/worktrees/bw_1/sync' },
        { work_item_id, repo: 'queue', branch: 'alex/fix', path: null, folder: null }],
      unavailable: [{ work_item_id, reason: 'git_unavailable' }],
    } satisfies WorkItemCloseCheck;
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', process.env.FACTORY_SIDECAR_CHECKOUT!, 'python', '-c', [
      'import json, sys',
      'from cowork.factory.lifecycle_contracts import LifecycleResult',
      'result = LifecycleResult.model_validate(json.load(sys.stdin)).model_dump(mode="json")',
      'result["results"] = [row["id"] for row in result["results"]]',
      'print(json.dumps(result))',
    ].join('\n')], { input: JSON.stringify(check), encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual({ ...check, results: [work_item_id] });
    /* The script swaps each result for its id; parse the sidecar's answer with the work items put back. */
    const parsed = parseWorkItemCloseCheck({ ...JSON.parse(output), results: check.results });
    expect(parsed.unpushed_branches).toEqual(check.unpushed_branches);
    expect(parsed.missing_checkouts).toEqual(check.missing_checkouts);
    expect(parsed.session_files).toEqual(check.session_files);
  }, 30_000);

  /* A Done or Drop request's confirmation, single and bulk, as the window
     sends it: Keep and Delete each name keep_branches, and a preview and a
     replay of a preview leave it off. The sidecar's Confirmation and
     BulkChange take each body as sent and read keep_branches as the window
     meant it. */
  it.skipIf(!process.env.FACTORY_SIDECAR_CHECKOUT)("sends a close's keep_branches under the paired sidecar's Confirmation field names", () => {
    const operation: LifecycleOperation = { operation_id: 'e8a7195a-2103-43f3-85b2-e4ac954421d8', action: 'done', ids: ['item-1', 'item-2'],
      pending: { reason: 'cleanup', changed_seq: 4 }, confirmation_token: 'checked-1', keep_branches: true, stops: [] };
    const bodies = [
      transitionConfirmation(operation, false),
      transitionConfirmation({ ...operation, keep_branches: false }, false),
      transitionConfirmation({ ...operation, keep_branches: false }, true),
      transitionConfirmation({ ...operation, confirmation_token: null }, false),
    ];
    expect(bodies.map(body => body.keep_branches)).toEqual([true, false, false, undefined]);
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', process.env.FACTORY_SIDECAR_CHECKOUT!, 'python', '-c', [
      'import json, sys',
      'from cowork.factory.lifecycle_contracts import BulkChange, Confirmation',
      'bodies = json.load(sys.stdin)',
      'single = [Confirmation.model_validate(body).model_dump(mode="json", exclude_unset=True) for body in bodies]',
      'bulk = [BulkChange.model_validate({**body, "ids": ["item-1", "item-2"], "action": "done"}).keep_branches for body in bodies]',
      'print(json.dumps([single, bulk]))',
    ].join('\n')], { input: JSON.stringify(bodies), encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual([JSON.parse(JSON.stringify(bodies)), [true, false, false, true]]);
  }, 30_000);
  it.skipIf(!process.env.FACTORY_SIDECAR_CHECKOUT)('sends the snapshot hand-off in the paired Done request on an open and a deferred Start', () => {
    const operation: LifecycleOperation = { operation_id: 'e8a7195a-2103-43f3-85b2-e4ac954421d8', action: 'done', ids: [windowWorkItem.id],
      confirmation_token: null, keep_branches: true, stops: [] };
    const bodies = [9, null].map(handoff_seq => transitionConfirmation({ ...operation,
      close_handoff: { ...windowSnapshotWorkItem.close_handoff, handoff_seq } }, false));
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', process.env.FACTORY_SIDECAR_CHECKOUT!, 'python', '-c', [
      'import json, sys',
      'from cowork.factory.lifecycle_contracts import Confirmation',
      'print(json.dumps([Confirmation.model_validate(body).model_dump(mode="json", exclude_unset=True) for body in json.load(sys.stdin)]))',
    ].join('\n')], { input: JSON.stringify(bodies), encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual(JSON.parse(JSON.stringify(bodies)));
  }, 30_000);

  const windowPageSummary = {
    page_id: 'pg_0123456789abcdef0123456789abcdef', project_id: windowWorkItem.project_id, project_name: 'Auth', kind: 'findings',
    title: 'The retry race', path: 'findings/2026-12-04-the-retry-race-pg_0123456789abcdef0123456789abcdef.md', writer_name: 'Build',
    writer_session_id: 's1', writer_flow_agent: 'build', work_item_id: WORK_ITEM_ID, work_item_title: windowWorkItem.title,
    head_version: 1, updated_at: '2026-12-04T11:00:00Z', read_at: null, remind_later: { until: '2026-12-05T09:00:00Z' },
    asked: null, answered_at: null, trashed_at: null, file_missing: false, file_link: false, file_origin: 'cowork',
    delete_keeps_file: false, is_findings_document: false,
    linear_sync: { state: 'unavailable', last_synced_at: '2026-12-04T10:30:00Z', error: 'image_upload_failed', error_image: 'images/flow.png' },
  } satisfies Required<PageSummary>;

  it.skipIf(!process.env.FACTORY_SIDECAR_CHECKOUT)("reads a work item and a Library page summary under the paired sidecar's field names", () => {
    const pageOnlySidecarFields = { open_asks: 0, docs_artifact_id: null, created_at: '2026-12-04T10:00:00Z', body_markdown: null };
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', process.env.FACTORY_SIDECAR_CHECKOUT!, 'python', '-c', [
      'import json, sys',
      'from cowork.factory.library_contracts import PageLinearSync, PageListItem, PageReminder',
      'from cowork.factory.work_item_contracts import Origin, Part, PullRequestRef, SavedPrompt, SourceLink, WorkItem, WorkItemRepository',
      'item, page = json.load(sys.stdin)',
      'WorkItem.model_validate(item)',
      'for model, body in [(WorkItem, item), (SourceLink, item["sources"][1]), (Origin, item["origin"]),',
      '                    (WorkItemRepository, item["repositories"][0]), (Part, item["parts"][0]), (PullRequestRef, item["prs"][0]),',
      '                    (SavedPrompt, item["prompts"][0]), (PageReminder, page["remind_later"]),',
      '                    (PageLinearSync, page["linear_sync"])]:',
      '    assert set(body) == set(model.model_fields), (model.__name__, sorted(body), sorted(model.model_fields))',
      'print(json.dumps(sorted(PageListItem.model_validate(page).model_dump(mode="json"))))',
    ].join('\n')], { input: JSON.stringify([windowWorkItem, { ...windowPageSummary, ...pageOnlySidecarFields }]), encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual(Object.keys({ ...windowPageSummary, ...pageOnlySidecarFields }).sort());
  }, 30_000);

  it('refuses a malformed denial reference before offering a next-agent action', () => {
    for (const denied_draft_pr of [
      { session_id: 'writer', ask_id: 'a', opened_seq: 0 },
      { session_id: 'writer', ask_id: 'a', opened_seq: Number.MAX_SAFE_INTEGER + 1 },
      { session_id: '', ask_id: 'a', opened_seq: 1 },
      { session_id: 'writer', opened_seq: 1 },
    ]) {
      expect(() => parseInboxSnapshot({ epoch: 1, as_of_seq: 12, work_items: [{ ...windowSnapshotWorkItem, denied_draft_pr }] })).toThrow();
    }
  });

  /* The sidecar's SnapshotWorkItem, CoordinatorSuggestion and StartSignOff
     take the window's snapshot work item, its suggestion and its Plan's Sign
     off with the same fields, and the window's snapshot parser reads back
     what the sidecar serves: whether the Linear ticket can still be created,
     the Sign off that counts for the current Plan, whether a hand-off is on
     its way, the suggestion and the coordinator's notes, each null for a
     work item with none, and the User story's version that holds the plan
     signed off last. */
  it.skipIf(!process.env.FACTORY_SIDECAR_CHECKOUT)("reads a snapshot work item and its coordinator's suggestion under the paired sidecar's field names", () => {
    const unsuggested = { ...windowSnapshotWorkItem, id: '7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f', takes_linear_ticket: false,
      denied_draft_pr: { session_id: 'build-1', ask_id: 'draft-2', opened_seq: 11 },
      start_sign_off: null, handoff_under_way: false, done_stage_session: null, close_handoff: null, suggestion: null,
      coordinator_notes: null, signed_story_version: null } satisfies Required<InboxWorkItem>;
    const signOff = windowSnapshotWorkItem.start_sign_off satisfies Required<StartSignOff>;
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', process.env.FACTORY_SIDECAR_CHECKOUT!, 'python', '-c', [
      'import json, sys',
      'from cowork.factory.schemas import SnapshotWorkItem, StartSignOff',
      'from cowork.factory.work_item_contracts import CoordinatorSuggestion',
      'items = json.load(sys.stdin)',
      'suggestion = items[0]["suggestion"]',
      'CoordinatorSuggestion.model_validate(suggestion)',
      'assert set(suggestion) == set(CoordinatorSuggestion.model_fields), (sorted(suggestion), sorted(CoordinatorSuggestion.model_fields))',
      'sign_off = items[0]["start_sign_off"]',
      'StartSignOff.model_validate(sign_off)',
      'assert set(sign_off) == set(StartSignOff.model_fields), (sorted(sign_off), sorted(StartSignOff.model_fields))',
      'for item in items:',
      '    SnapshotWorkItem.model_validate(item)',
      '    # The window asks for its own records alone, and prompt_hidden marks another person\'s.',
      '    assert set(item) | {"prompt_hidden"} == set(SnapshotWorkItem.model_fields), (sorted(item), sorted(SnapshotWorkItem.model_fields))',
      'print(json.dumps([SnapshotWorkItem.model_validate(item).model_dump(mode="json") for item in items]))',
    ].join('\n')], { input: JSON.stringify([windowSnapshotWorkItem, unsuggested]), encoding: 'utf8', timeout: 25_000 });
    const served = parseInboxSnapshot({ epoch: 1, as_of_seq: windowSnapshotWorkItem.changed_seq, work_items: JSON.parse(output) });
    expect(served.work_items.map(item => [item.id, item.changed_seq, item.takes_linear_ticket, item.start_sign_off, item.handoff_under_way, item.close_handoff,
      item.suggestion, item.denied_draft_pr, item.coordinator_notes, item.signed_story_version])).toEqual([
      [windowSnapshotWorkItem.id, windowSnapshotWorkItem.changed_seq, true, signOff, true, windowSnapshotWorkItem.close_handoff, windowSnapshotWorkItem.suggestion, undefined,
        windowSnapshotWorkItem.coordinator_notes, 3],
      [unsuggested.id, unsuggested.changed_seq, false, null, false, null, null, unsuggested.denied_draft_pr, null, null],
    ]);
  }, 30_000);
});

/* A plugin skill's files, which cowork-server's cowork/factory/contract.py
   bounds with the same rule (PluginSkill, PluginSkillFile). The sidecar's
   writer of a skill's folder and desktop main's two writers must take and
   refuse the same lists, or a launch fails on a skill the sidecar packaged. */
describe("a plugin skill's files", () => {
  const ACCEPTED_PATHS = [
    'references/lint.md',
    'replaced/built-in.md',
    'a',
    '.gitignore',
    'references/SKILL.md',
    'SKILL.md.bak',
    '...',
    'a b/c d.md',
    'x'.repeat(PLUGIN_SKILL_FILE_PATH_MAX),
    /* 300 code points in 600 UTF-16 units: the bound counts code points, as Python's len() does. */
    '\u{1F33F}'.repeat(300),
  ];
  const REFUSED_PATHS: readonly (readonly [string, PluginSkillFileRefusal])[] = [
    ['', 'path_length'],
    ['x'.repeat(PLUGIN_SKILL_FILE_PATH_MAX + 1), 'path_length'],
    ['x'.repeat(PLUGIN_SKILL_FILE_PATH_MAX - 1) + '\u{1F33F}\u{1F33F}', 'path_length'],
    ['/etc/passwd', 'absolute'],
    ['/', 'absolute'],
    ['references\\lint.md', 'backslash'],
    ['references/lint\0.md', 'nul'],
    ['references//lint.md', 'empty_segment'],
    ['references/', 'empty_segment'],
    ['../escape.md', 'dot_segment'],
    ['references/../../escape.md', 'dot_segment'],
    ['..', 'dot_segment'],
    ['./lint.md', 'dot_segment'],
    ['references/./lint.md', 'dot_segment'],
    ['SKILL.md', 'skill_md'],
    ['skill.md', 'skill_md'],
    ['Skill.MD', 'skill_md'],
  ];
  /* Pairs that share one pluginSkillFilePathKey(), the fold at least as wide
     as APFS's case folding plus the dotless ı to i: ß folds to ss, the
     Kelvin sign to k and ı to i, on both sides of the contract. */
  const SAME_FILE_PAIRS = [
    ['references/Lint.md', 'references/lint.md'],
    ['REFERENCES/lint.md', 'references/lint.md'],
    ['straße.md', 'STRASSE.md'],
    ['\u212A.md', 'k.md'],
    ['\u0131.md', 'i.md'],
  ] as const;
  const DIFFERENT_FILE_PAIRS = [
    ['references/lint.md', 'references/style.md'],
    ['lint.md', 'lint.md.bak'],
    ['references/lint.md', 'lint.md'],
  ] as const;
  const file = (path: string): PluginSkillFile => ({ path, text: '' });
  const many = (count: number): PluginSkillFile[] => Array.from({ length: count }, (_, i) => file(`references/f${i}.md`));

  it.each(ACCEPTED_PATHS)('takes %j', (path) => {
    expect(pluginSkillFilePathRefusal(path)).toBeNull();
    expect(pluginSkillFilesRefusal([file(path)])).toBeNull();
  });

  it.each(REFUSED_PATHS)('refuses %j as %s', (path, refusal) => {
    expect(pluginSkillFilePathRefusal(path)).toBe(refusal);
    expect(pluginSkillFilesRefusal([file('references/lint.md'), file(path)])).toBe(refusal);
  });

  it.each(SAME_FILE_PAIRS)('refuses %j beside %j, which fold alike', (first, second) => {
    expect(pluginSkillFilePathKey(first)).toBe(pluginSkillFilePathKey(second));
    expect(pluginSkillFilesRefusal([file(first), file(second)])).toBe('duplicate');
  });

  it.each(DIFFERENT_FILE_PAIRS)('takes %j beside %j', (first, second) => {
    expect(pluginSkillFilesRefusal([file(first), file(second)])).toBeNull();
  });

  it('takes PLUGIN_SKILL_FILES_MAX files and refuses one more', () => {
    expect(pluginSkillFilesRefusal(many(PLUGIN_SKILL_FILES_MAX))).toBeNull();
    expect(pluginSkillFilesRefusal(many(PLUGIN_SKILL_FILES_MAX + 1))).toBe('too_many_files');
  });

  it("refuses a skill for a name the folder pattern doesn't take, then for its files, as both writers ask", () => {
    const skill = { name: 'kickoff-ticket', markdown: '# Kickoff\n', files: [file('references/lint.md')] } satisfies PluginSkill;
    expect(pluginSkillRefusal(skill)).toBeNull();
    for (const name of ['../escape', 'Kickoff', 'a/b', '', '-kickoff']) expect(pluginSkillRefusal({ ...skill, name })).toBe('name_pattern');
    expect(pluginSkillRefusal({ ...skill, files: [file('/tmp/escape.md')] })).toBe('absolute');
    expect(pluginSkillRefusal({ ...skill, name: 'Kickoff', files: [file('/tmp/escape.md')] })).toBe('name_pattern');
  });

  it('types a skill with its files', () => {
    expectTypeOf<PluginSkill['files']>().toEqualTypeOf<readonly PluginSkillFile[]>();
    expectTypeOf<PluginSkillFile>().toEqualTypeOf<{ readonly path: string; readonly text: string; readonly executable?: boolean }>();
  });

  const sidecar = process.env.FACTORY_SIDECAR_CHECKOUT;

  /* Each list goes through the sidecar's own PluginSkill, each path through
     its plugin_skill_file_path_key, and the desktop's parse of the go check
     reads the sidecar's dump of a skill back. */
  it.skipIf(!sidecar)("takes and refuses the same files as the paired sidecar's PluginSkill", () => {
    const lists: PluginSkillFile[][] = [
      ...ACCEPTED_PATHS.map((path) => [file(path)]),
      ...REFUSED_PATHS.map(([path]) => [file(path)]),
      ...[...SAME_FILE_PAIRS, ...DIFFERENT_FILE_PAIRS].map(([first, second]) => [file(first), file(second)]),
      many(PLUGIN_SKILL_FILES_MAX),
      many(PLUGIN_SKILL_FILES_MAX + 1),
      /* U+A7CB, which Unicode 16 pairs with ɤ. The sidecar's older tables
         leave it unassigned, so it refuses the path, and this side's newer
         ones fold the two alike, so it refuses the pair. */
      [file('\uA7CB.md'), file('\u0264.md')],
    ];
    /* Greek capital sigma lowers to a final sigma at a word's end and to a
       medial one elsewhere, on both sides. */
    const paths = [...SAME_FILE_PAIRS.flat(), 'SKILL.md', '\u017Fkill.md', '\u1E9E.md', '\u03A3.md', 'A\u03A3/b.md', 'A\u03A3B.md'];
    const skill = {
      name: 'kickoff-ticket', markdown: 'Follow `replaced/built-in.md`.\n',
      files: [
        { path: 'references/lint.md', text: '# Lint\n' }, { path: 'replaced/built-in.md', text: '# Kickoff\n' },
        { path: 'scripts/check.sh', text: '#!/bin/sh\n', executable: true },
      ],
    } satisfies PluginSkill;
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from pydantic import ValidationError',
      'from cowork.factory.contract import (PLUGIN_SKILL_FILE_PATH_MAX, PLUGIN_SKILL_FILES_MAX, PluginSkill, PluginSkillFile,',
      '    plugin_skill_file_path_key)',
      'lists, skill, paths = json.load(sys.stdin)',
      'def takes(files):',
      '    try:',
      '        PluginSkill.model_validate({"name": "kickoff-ticket", "markdown": "", "files": files})',
      '    except ValidationError:',
      '        return False',
      '    return True',
      'print(json.dumps([PLUGIN_SKILL_FILES_MAX, PLUGIN_SKILL_FILE_PATH_MAX, sorted(PluginSkill.model_fields), sorted(PluginSkillFile.model_fields),',
      '    [takes(files) for files in lists], PluginSkill.model_validate(skill).model_dump(mode="json"),',
      '    [plugin_skill_file_path_key(path=path) for path in paths]]))',
    ].join('\n')], { input: JSON.stringify([lists, skill, paths]), encoding: 'utf8', timeout: 25_000 });
    const [filesMax, pathMax, skillFields, fileFields, verdicts, dump, keys] = JSON.parse(output);
    expect([filesMax, pathMax]).toEqual([PLUGIN_SKILL_FILES_MAX, PLUGIN_SKILL_FILE_PATH_MAX]);
    expect([skillFields, fileFields]).toEqual([['files', 'markdown', 'name'], ['executable', 'path', 'text']]);
    expect(verdicts).toEqual(lists.map((files) => pluginSkillFilesRefusal(files) === null));
    expect(keys).toEqual(paths.map(pluginSkillFilePathKey));
    const go = {
      session_id: '9e4a6b1c-2d3e-4f50-8a61-7b8c9d0e1f23', launch_seq: 41, name: 'build-12', flow_agent: 'build',
      work_item_id: '00000012-0000-4000-8000-000000000012',
      harness: 'claude_code', launch_mode: 'own_login', model: null, effort: null, ultracode: false, mode: 'manual', permission_mode: null,
      start_line: 'Start work item 12 (feature).', memory_md: '', auto_memory_directory: null, plugin_skills: [dump], sideload_locked: false, hooks_locked: false,
      library_folders: [],
    };
    expect(parseGoCheckAnswer(go, go.session_id)?.plugin_skills).toEqual([skill]);
  }, 30_000);
});

/* The Library tray's routes, limits, literals and bodies, which cowork-server's
   cowork/factory/contract.py and cowork/factory/tray_contracts.py hold under the
   same names. A change on one side only turns a send into a 404 or 422, or a
   state the window can't draw. */
describe('the tray contract with the sidecar', () => {
  const trayValues = {
    FACTORY_TRAY_PATH, FACTORY_TRAY_NOTES_PATH, FACTORY_TRAY_NOTE_PATH, FACTORY_TRAY_SEND_PATH, FACTORY_TRAY_SENDS_PATH,
    FACTORY_TRAY_DELIVERY_PATH, FACTORY_TRAY_RESOLVE_PATH, FACTORY_TRAY_TAKE_BACK_PATH, FACTORY_TRAY_RELEASE_PATH,
    FACTORY_TRAY_SEND_NOTES_PATH, FACTORY_TRAY_RETRY_PATH, FACTORY_TRAY_REOPEN_PATH, TRAY_TYPED_MAX_CHARS,
    FACTORY_TRAY_ANTON_RESPONSE_PATH, FACTORY_TRAY_ATTEMPT_HEADER, FACTORY_TRAY_PREVIEW_PATH, FACTORY_TRAY_COORDINATOR_PATH, TRAY_CODEX_ENGINE_MAX_CHARS, TRAY_CODEX_TAB_MAX_CHARS,
    TRAY_CODEX_TAB_PROMPT_MAX_BYTES, TRAY_NOTE_MAX_CHARS, TRAY_SEND_MAX_NOTES, TRAY_LINE_MAX, TRAY_RECENT_PROMPTS, DIALOG_PROMPT_GRACE_SECONDS,
    TRAY_DRAIN_MARGIN_SECONDS, TRAY_SENDING_TIMEOUT_SECONDS, TRAY_SUBMIT_CHECK_SECONDS, TRAY_QUEUED_CHECK_SECONDS,
  };

  it('pins the tray routes and limits', () => {
    expect(trayValues).toEqual({
      FACTORY_TRAY_PATH: '/api/v1/factory/library/tray',
      FACTORY_TRAY_NOTES_PATH: '/api/v1/factory/library/tray/notes',
      FACTORY_TRAY_NOTE_PATH: '/api/v1/factory/library/tray/notes/{note_id}',
      FACTORY_TRAY_SEND_PATH: '/api/v1/factory/library/tray/send',
      FACTORY_TRAY_SENDS_PATH: '/api/v1/factory/library/tray/sends',
      FACTORY_TRAY_DELIVERY_PATH: '/api/v1/factory/library/tray/sends/{send_id}/delivery',
      FACTORY_TRAY_RESOLVE_PATH: '/api/v1/factory/library/tray/sends/{send_id}/resolve',
      FACTORY_TRAY_TAKE_BACK_PATH: '/api/v1/factory/library/tray/sends/{send_id}/take_back',
      FACTORY_TRAY_RELEASE_PATH: '/api/v1/factory/library/tray/sends/{send_id}/release',
      FACTORY_TRAY_SEND_NOTES_PATH: '/api/v1/factory/library/tray/sends/{send_id}/notes',
      FACTORY_TRAY_RETRY_PATH: '/api/v1/factory/library/tray/sends/{send_id}/retry',
      FACTORY_TRAY_REOPEN_PATH: '/api/v1/factory/library/tray/sends/{send_id}/reopen',
      FACTORY_TRAY_ANTON_RESPONSE_PATH: '/api/v1/responses/factory-tray',
      FACTORY_TRAY_ATTEMPT_HEADER: 'X-Cowork-Tray-Attempt',
      FACTORY_TRAY_PREVIEW_PATH: '/api/v1/factory/library/tray/preview',
      FACTORY_TRAY_COORDINATOR_PATH: '/api/v1/factory/library/tray/sends/{send_id}/coordinator',
      TRAY_CODEX_ENGINE_MAX_CHARS: 200_000,
      TRAY_CODEX_TAB_MAX_CHARS: 1_048_576,
      TRAY_CODEX_TAB_PROMPT_MAX_BYTES: 262_144,
      TRAY_TYPED_MAX_CHARS: 16_000,
      TRAY_NOTE_MAX_CHARS: 4_000,
      TRAY_SEND_MAX_NOTES: 200,
      TRAY_LINE_MAX: 10_000_000,
      TRAY_RECENT_PROMPTS: 20,
      DIALOG_PROMPT_GRACE_SECONDS: 2,
      TRAY_DRAIN_MARGIN_SECONDS: 2,
      TRAY_SENDING_TIMEOUT_SECONDS: 120,
      TRAY_SUBMIT_CHECK_SECONDS: 30,
      TRAY_QUEUED_CHECK_SECONDS: 600,
    });
  });

  it("puts a note's or a send's id into its route as one encoded segment", () => {
    expect(trayNotePath('a/b c')).toBe('/api/v1/factory/library/tray/notes/a%2Fb%20c');
    expect(trayDeliveryPath("s$'1")).toBe("/api/v1/factory/library/tray/sends/s%24'1/delivery");
    expect(trayResolvePath('s/1')).toBe('/api/v1/factory/library/tray/sends/s%2F1/resolve');
    expect(trayTakeBackPath('s/1')).toBe('/api/v1/factory/library/tray/sends/s%2F1/take_back');
    expect(trayReleasePath("s$'1")).toBe("/api/v1/factory/library/tray/sends/s%24'1/release");
    expect(traySendNotesPath('s/1 2')).toBe('/api/v1/factory/library/tray/sends/s%2F1%202/notes');
    expect(trayCoordinatorPath('s/1 2')).toBe('/api/v1/factory/library/tray/sends/s%2F1%202/coordinator');
    expect(trayRetryPath('s/1 2')).toBe('/api/v1/factory/library/tray/sends/s%2F1%202/retry');
    expect(trayReopenPath('s/1 2')).toBe('/api/v1/factory/library/tray/sends/s%2F1%202/reopen');
  });

  /* A queued send's state, the reasons it waits or leaves the queue unsent,
     and the refusals and results that come with it, as both sides name them. */
  it("pins the send queue's states, reasons, refusals and results", () => {
    expect(TRAY_SEND_STATES).toEqual([
      'proposed', 'sending', 'queued', 'typed', 'next_step', 'read', 'answered', 'returned', 'resolved', 'needs_attention',
      'finished_unanswered',
    ]);
    expect(TRAY_OPEN_STATES).toEqual([
      'proposed', 'sending', 'queued', 'typed', 'next_step', 'read', 'answered', 'needs_attention', 'finished_unanswered',
    ]);
    expect(TRAY_RETRY_STATES).toEqual(['needs_attention', 'finished_unanswered']);
    expect(TRAY_ATTENTION_REASONS).toEqual([
      'typed_not_sent', 'queued_too_long', 'tab_gone', 'writer_stopped', 'writer_interrupted', 'writer_failed',
      'writer_limited', 'turn_error', 'writer_ended', 'reopen_unconfirmed',
    ]);
    expect(TRAY_HOLD_REASONS).toEqual(['needs_you', 'no_input_state', 'stopped', 'unsent_text', 'input_not_clear', 'writer_paused']);
    expect(TRAY_REMOVED_REASONS).toEqual(['removed_by_user', 'restarted', 'switched_accounts']);
    expect(TRAY_REASONS.slice(-13, -10)).toEqual(['removed_by_user', 'restarted', 'switched_accounts']);
    expect(TRAY_REASONS.at(-1)).toBe('checkout_unavailable');
    expect(TRAY_REASONS.slice(-10, -1)).toEqual(TRAY_ATTENTION_REASONS.filter((reason) => reason !== 'tab_gone'));
    expect(TRAY_REFUSALS.slice(-10)).toEqual([
      'send_queued', 'send_not_queued', 'send_not_retryable', 'work_item_not_found', 'reopen_unavailable', 'go_used', 'branch_not_held',
      'skill_unavailable', 'team_sources_unreadable', 'checkout_unavailable',
    ]);
    expect(TRAY_DELIVERY_RESULTS).toEqual(['written', 'queued', 'tab_gone', 'taken_back', 'hooks_running', 'hooks_done', 'removed']);
    expect(TRAY_DELIVERED).toEqual(['to_type', 'queued', 'held', 'started', 'already_dispatched', 'proposed']);
    expect(TRAY_REOPEN_GOS).toEqual(['open', 'recorded', 'used']);
    /* The order is the sidecar's precedence: the first off that holds wins. */
    expect(TRAY_REOPEN_OFFS).toEqual([
      'work_item_closed', 'task_deleted', 'chat_deleted', 'coordinator_replaced', 'conversation_unknown', 'transcript_missing',
      'branch_folder_removed', 'branch_held', 'checkout_unavailable',
    ]);
    /* The queued report keeps its members: `not_delivered` and
       `open_sends_limit` still return the send. `stopped` comes last, for a
       send behind a queue that waits for Resume, so every hold reason is
       one. */
    expect(TRAY_QUEUED_REASONS).toEqual([
      'unsent_text', 'input_not_clear', 'not_delivered', 'needs_you', 'no_input_state', 'writer_paused', 'open_sends_limit', 'stopped',
    ]);
    expect(TRAY_HOLD_REASONS.filter((reason) => !(TRAY_QUEUED_REASONS as readonly string[]).includes(reason))).toEqual([]);
  });

  /* Checked by `npm run typecheck:test`; the assertions do nothing at run time. */
  it('keeps every field of each body the sidecar reads or writes', () => {
    expectTypeOf<keyof TraySendAnswer>().toEqualTypeOf<
      'send_id' | 'session_id' | 'agent_name' | 'harness' | 'delivered' | 'reason' | 'writer_state' | 'parts' | 'inline'
      | 'asked_since_prompt' | 'recent_prompts' | 'conversation_id' | 'project_id' | 'anton_attempt_id' | 'reopen'>();
    expectTypeOf<keyof TrayReopen>().toEqualTypeOf<'ask_id' | 'opened_seq' | 'go' | 'off' | 'held_by'>();
    expectTypeOf<keyof TrayReopenGoAnswer>().toEqualTypeOf<'decision' | 'opened_seq'>();
    expectTypeOf<keyof TrayPrompt>().toEqualTypeOf<'at' | 'digest' | 'queued' | 'drained_at'>();
    expectTypeOf<keyof TrayDelivery>().toEqualTypeOf<'result' | 'reason' | 'at' | 'entered_at' | 'evidence' | 'send_now' | 'after_keys' | 'recipient_session_id' | 'anton_attempt_id' | 'writer_state'>();
    expectTypeOf<TrayDelivery['writer_state']>().toEqualTypeOf<'working' | undefined>();
    expectTypeOf<TrayDelivery['reason']>().toEqualTypeOf<
      (typeof TRAY_QUEUED_REASONS)[number] | (typeof TRAY_REMOVED_REASONS)[number] | null>();
    expectTypeOf<keyof TraySendRowNote>().toEqualTypeOf<'note_id' | 'anchor' | 'note' | 'line'>();
    expectTypeOf<keyof TrayRelease>().toEqualTypeOf<'screen' | 'send_now' | 'attempt_id' | 'recipient_session_id'>();
    expectTypeOf<keyof TrayNoteEdit>().toEqualTypeOf<'note_id' | 'note'>();
    expectTypeOf<keyof TrayNotesEdit>().toEqualTypeOf<'notes'>();
    expectTypeOf<keyof TraySendRequest>().toEqualTypeOf<'page_id' | 'to' | 'notes' | 'screen' | 'summary' | 'intent' | 'thread_reply'>();
    expectTypeOf<keyof TrayThreadReply>().toEqualTypeOf<'thread_id' | 'revision' | 'version' | 'line' | 'text' | 'to' | 'to_explicit' | 'request_id'>();
    expectTypeOf<TrayThreadReply['to']>().toEqualTypeOf<TraySendRequest['to']>();
    expectTypeOf<NonNullable<TraySendRequest['thread_reply']>['handoff_attempt']>().toEqualTypeOf<string | undefined>();
    expectTypeOf<keyof TrayScreenRead>().toEqualTypeOf<'session_id' | 'turn' | 'box'>();
    expectTypeOf<TrayScreenRead['turn']>().toEqualTypeOf<TrayScreenTurn | null>();
    expectTypeOf<TrayScreenRead['box']>().toEqualTypeOf<'clear' | 'text' | null | undefined>();
    expectTypeOf<keyof TrayNoteList>().toEqualTypeOf<'notes' | 'writer' | 'coordinator' | 'returned'>();
    expectTypeOf<keyof TrayWriter>().toEqualTypeOf<'session_id' | 'agent_name' | 'harness' | 'state' | 'closed_item_reopen'>();
    expectTypeOf<keyof TrayReturned>().toEqualTypeOf<'send_id' | 'agent_name' | 'reason' | 'returned_at' | 'note_count'>();
    expectTypeOf<keyof TrayRetry>().toEqualTypeOf<'screen' | 'attempt_id' | 'notes'>();
    expectTypeOf<keyof SendRecordChangedData>().toEqualTypeOf<'record_id' | 'box' | 'state' | 'reason'>();
    expectTypeOf<keyof TraySendRow>().toEqualTypeOf<
      'send_id' | 'page_id' | 'project_id' | 'session_id' | 'agent_name' | 'state' | 'reason' | 'note_count' | 'created_at'
      | 'updated_at' | 'read_at' | 'answered_at' | 'resolved_at' | 'reply' | 'answered_version' | 'closed' | 'notes'
      | 'passages' | 'work_item_id' | 'sent_notes' | 'sent_message' | 'intent' | 'to' | 'harness' | 'reopen' | 'reopen_message' | 'thread_id'>();
    expectTypeOf<keyof TraySentPassage>().toEqualTypeOf<'note_id' | 'line' | 'resolved_version' | 'anchor' | 'number'>();
    expectTypeOf<keyof TraySendChangedData>().toEqualTypeOf<'send_id' | 'page_id' | 'state' | 'reason' | 'note_count'>();
    expectTypeOf<keyof TrayPart>().toEqualTypeOf<'kind' | 'text'>();
    expectTypeOf<keyof TrayStaleNotes>().toEqualTypeOf<'notes'>();
    expectTypeOf<keyof TraySendList>().toEqualTypeOf<'sends'>();
    expectTypeOf<keyof TrayAnchor>().toEqualTypeOf<
      'page_id' | 'version' | 'block_line' | 'quote' | 'end_quote' | 'prefix' | 'suffix' | 'block_id'>();
    expectTypeOf<keyof TrayNote>().toEqualTypeOf<'note_id' | 'page_id' | 'project_id' | 'anchor' | 'note' | 'created_at'>();
    expectTypeOf<keyof TrayNoteCreate>().toEqualTypeOf<'page_id' | 'anchor' | 'note' | 'request_id'>();
    expectTypeOf<keyof TraySendNote>().toEqualTypeOf<'note_id' | 'resolved_version' | 'line' | 'number'>();
    expectTypeOf<TraySendAnswer['harness']>().toEqualTypeOf<'claude_code' | 'codex_tab' | 'codex_engine' | 'anton'>();
    expectTypeOf<TraySendAnswer['writer_state']>().toEqualTypeOf<'idle' | 'working' | null>();
    expectTypeOf<TraySendRequest['to']>().toEqualTypeOf<'writer' | 'coordinator'>();
  });

  const sidecar = process.env.FACTORY_SIDECAR_CHECKOUT;
  it.skipIf(!sidecar)('matches the paired sidecar tray routes, limits, literals and body fields', () => {
    const source = [
      'import json, sys',
      'from typing import Literal, get_args, get_origin',
      'from cowork.factory import contract, hook_inputs, tray_contracts as tray',
      'from cowork.factory.events import SendRecordChangedData, TraySendChangedData',
      'from cowork.factory.library_contracts import Anchor',
      'def literals(annotation):',
      '  if get_origin(annotation) is Literal:',
      '    return list(get_args(annotation))',
      '  return [value for arg in get_args(annotation) for value in literals(arg)]',
      'print(json.dumps({',
      '  "values": {k: next(getattr(m, k) for m in (contract, tray) if hasattr(m, k)) for k in sys.argv[1:]},',
      '  "states": list(get_args(tray.TraySendState)),',
      '  "open": sorted(tray.TRAY_OPEN_STATES),',
      '  "reopenable": sorted(tray.TRAY_REOPENABLE_REASONS),',
      '  "reopenable_kept": tray.TRAY_REOPENABLE_KEPT,',
      '  "reasons": list(get_args(tray.TrayReason)),',
      '  "queued": list(get_args(tray.TrayQueuedReason)),',
      '  "screen_turns": list(get_args(tray.TrayScreenTurn)),',
      '  "screen_boxes": literals(tray.TrayScreenRead.model_fields["box"].annotation),',
      '  "delivery_writer_state": literals(tray.TrayDelivery.model_fields["writer_state"].annotation),',
      '  "evidence": list(get_args(tray.TrayTakeBackEvidence)),',
      '  "screen_read": sorted(tray.TrayScreenRead.model_fields),',
      '  "hook_input": sorted(hook_inputs.HookInput.model_fields),',
      '  "refusals": list(get_args(tray.TrayRefusal)),',
      '  "harnesses": list(get_args(tray.TrayWriterHarness)),',
      '  "note_list": sorted(tray.TrayNoteList.model_fields),',
      '  "writer": sorted(tray.TrayWriter.model_fields),',
      '  "closed_item_reopen_default": tray.TrayWriter.model_fields["closed_item_reopen"].default,',
      '  "returned": sorted(tray.TrayReturned.model_fields),',
      '  "results": list(get_args(tray.TrayDeliveryResult)),',
      '  "delivered": list(get_args(tray.TrayDelivered)),',
      '  "parts": list(get_args(tray.TrayPartKind)),',
      '  "answer": sorted(tray.TraySendAnswer.model_fields),',
      '  "prompt": sorted(tray.TrayPrompt.model_fields),',
      '  "row": sorted(tray.TraySendRow.model_fields),',
      '  "passage": sorted(tray.TraySentPassage.model_fields),',
      '  "note": sorted(tray.TrayNote.model_fields),',
      '  "create": sorted(tray.TrayNoteCreate.model_fields),',
      '  "send_note": sorted(tray.TraySendNote.model_fields),',
      '  "request": sorted(tray.TraySendRequest.model_fields),',
      '  "thread_reply": sorted(tray.TrayThreadReply.model_fields),',
      '  "thread_to": literals(tray.TrayThreadReply.model_fields["to"].annotation),',
      '  "delivery": sorted(tray.TrayDelivery.model_fields),',
      '  "changed": sorted(TraySendChangedData.model_fields),',
      '  "record_changed": sorted(SendRecordChangedData.model_fields),',
      '  "part": sorted(tray.TrayPart.model_fields),',
      '  "stale": sorted(tray.TrayStaleNotes.model_fields),',
      '  "send_list": sorted(tray.TraySendList.model_fields),',
      '  "anchor": sorted(Anchor.model_fields),',
      '  "answer_harness": sorted(literals(tray.TraySendAnswer.model_fields["harness"].annotation)),',
      '  "writer_state": sorted(literals(tray.TraySendAnswer.model_fields["writer_state"].annotation)),',
      '  "request_to": literals(tray.TraySendRequest.model_fields["to"].annotation),',
      '  "hold": list(get_args(tray.TrayHoldReason)),',
      '  "removed": list(get_args(tray.TrayRemovedReason)),',
      '  "delivery_reason": sorted(literals(tray.TrayDelivery.model_fields["reason"].annotation)),',
      '  "row_note": sorted(tray.TraySendRowNote.model_fields),',
      '  "release": sorted(tray.TrayRelease.model_fields),',
      '  "retry": sorted(tray.TrayRetry.model_fields),',
      '  "retry_states": sorted(tray.TRAY_RETRY_STATES),',
      '  "attention": list(get_args(tray.TrayAttentionReason)),',
      '  "note_edit": sorted(tray.TrayNoteEdit.model_fields),',
      '  "notes_edit": sorted(tray.TrayNotesEdit.model_fields),',
      '  "reopen_go": list(get_args(tray.TrayReopenGo)),',
      '  "reopen_off": list(get_args(tray.TrayReopenOff)),',
      '  "reopen": list(tray.TrayReopen.model_fields),',
      '  "reopen_go_answer": list(tray.TrayReopenGoAnswer.model_fields),',
      '  "reopen_request": list(tray.TrayReopenRequest.model_fields),',
      '  "reopen_answer": list(tray.TrayReopenAnswer.model_fields),',
      '}))',
    ].join('\n');
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', source,
      ...Object.keys(trayValues)], { encoding: 'utf8', timeout: 25_000 });
    const contract = JSON.parse(output);
    expect(contract.values).toEqual(trayValues);
    expect(contract.states).toEqual([...TRAY_SEND_STATES]);
    expect(contract.open).toEqual([...TRAY_OPEN_STATES].sort());
    expect(contract.reopenable).toEqual([...TRAY_REOPENABLE_REASONS].sort());
    expect(contract.reopenable_kept).toBe(TRAY_REOPENABLE_KEPT);
    expect(contract.reasons).toEqual([...TRAY_REASONS]);
    expect(contract.queued).toEqual([...TRAY_QUEUED_REASONS]);
    expect(contract.screen_turns).toEqual([...TRAY_SCREEN_TURNS]);
    expect(contract.screen_boxes).toEqual([...TRAY_SCREEN_BOXES]);
    expect(contract.delivery_writer_state).toEqual(['working']);
    expect(contract.evidence).toEqual([...TRAY_TAKE_BACK_EVIDENCE]);
    expect(contract.screen_read).toEqual(['box', 'session_id', 'turn']);
    /* The hook relay adds started_at to every hook it posts (cowork-hook.ts),
       and the sidecar reads it on every hook. */
    expect(contract.hook_input).toContain('started_at');
    expect(contract.refusals).toEqual([...TRAY_REFUSALS]);
    expect(contract.harnesses).toEqual([...TRAY_WRITER_HARNESSES]);
    expect(contract.note_list).toEqual(['coordinator', 'notes', 'returned', 'writer']);
    expect(contract.writer).toEqual(['agent_name', 'closed_item_reopen', 'harness', 'session_id', 'state']);
    expect(contract.closed_item_reopen_default).toBe(false);
    expect(contract.returned).toEqual(['agent_name', 'note_count', 'reason', 'returned_at', 'send_id']);
    expect(contract.results).toEqual([...TRAY_DELIVERY_RESULTS]);
    expect(contract.delivered).toEqual([...TRAY_DELIVERED]);
    expect(contract.parts).toEqual([...TRAY_PART_KINDS]);
    expect(contract.answer).toEqual([
      'agent_name', 'anton_attempt_id', 'asked_since_prompt', 'conversation_id', 'delivered', 'harness', 'inline', 'parts', 'project_id', 'reason', 'recent_prompts', 'reopen',
      'send_id', 'session_id', 'writer_state',
    ]);
    expect(contract.prompt).toEqual(['at', 'digest', 'drained_at', 'queued']);
    expect(contract.row).toEqual([
      'agent_name', 'answered_at', 'answered_version', 'closed', 'created_at', 'harness', 'intent', 'note_count', 'notes', 'page_id',
      'passages', 'project_id', 'read_at', 'reason', 'reopen', 'reopen_message', 'reply', 'resolved_at', 'send_id', 'sent_message', 'sent_notes',
      'session_id', 'state', 'thread_id', 'to', 'updated_at', 'work_item_id',
    ]);
    expect(contract.note).toEqual(['anchor', 'created_at', 'note', 'note_id', 'page_id', 'project_id']);
    expect(contract.create).toEqual(['anchor', 'note', 'page_id', 'request_id']);
    expect(contract.passage).toEqual(['anchor', 'line', 'note_id', 'number', 'resolved_version']);
    expect(contract.send_note).toEqual(['line', 'note_id', 'number', 'resolved_version']);
    expect(contract.request).toEqual(['intent', 'notes', 'page_id', 'screen', 'summary', 'thread_reply', 'to']);
    expect(contract.thread_reply).toEqual(['handoff_attempt', 'line', 'request_id', 'revision', 'text', 'thread_id', 'to', 'to_explicit', 'version']);
    expect(contract.thread_to).toEqual(contract.request_to);
    expect(contract.delivery).toEqual(['after_keys', 'anton_attempt_id', 'at', 'entered_at', 'evidence', 'reason', 'recipient_session_id', 'result', 'send_now', 'writer_state']);
    expect(contract.changed).toEqual(['note_count', 'page_id', 'reason', 'send_id', 'state']);
    expect(contract.record_changed).toEqual(['box', 'reason', 'record_id', 'state']);
    expect(contract.part).toEqual(['kind', 'text']);
    expect(contract.stale).toEqual(['notes']);
    expect(contract.send_list).toEqual(['sends']);
    expect(contract.anchor).toEqual(['block_id', 'block_line', 'end_quote', 'page_id', 'prefix', 'quote', 'suffix', 'version']);
    expect(contract.answer_harness).toEqual([...TRAY_WRITER_HARNESSES].sort());
    expect(contract.writer_state).toEqual(['idle', 'working']);
    expect(contract.request_to).toEqual(['writer', 'coordinator']);
    expect(contract.hold).toEqual([...TRAY_HOLD_REASONS]);
    expect(contract.removed).toEqual([...TRAY_REMOVED_REASONS]);
    expect(contract.delivery_reason).toEqual([...new Set([...TRAY_QUEUED_REASONS, ...TRAY_REMOVED_REASONS])].sort());
    expect(contract.row_note).toEqual(['anchor', 'line', 'note', 'note_id']);
    expect(contract.release).toEqual(['attempt_id', 'recipient_session_id', 'screen', 'send_now']);
    expect(contract.retry).toEqual(['attempt_id', 'notes', 'screen']);
    expect(contract.retry_states).toEqual([...TRAY_RETRY_STATES].sort());
    expect(contract.attention).toEqual([...TRAY_ATTENTION_REASONS]);
    expect(contract.note_edit).toEqual(['note', 'note_id']);
    expect(contract.notes_edit).toEqual(['notes']);
    expect(contract.reopen_go).toEqual([...TRAY_REOPEN_GOS]);
    expect(contract.reopen_off).toEqual([...TRAY_REOPEN_OFFS]);
    expect(contract.reopen).toEqual(['ask_id', 'opened_seq', 'go', 'off', 'held_by']);
    expect(contract.reopen_go_answer).toEqual(['decision', 'opened_seq']);
    expect(contract.reopen_request).toEqual(['send_id', 'harness_version', 'telemetry', 'shell_effort_override', 'first_run_setup', 'notes']);
    expect(contract.reopen_answer).toEqual(['launch', 'send']);
  }, 30_000);

  /* The bodies desktop main posts for a queued send and the window's go for
     a Proposed one, each validated by the sidecar model that takes it, and
     the rows the window reads: a queued send's, and a Proposed send's with
     its go open, used, and recorded under each off reason. The sidecar
     forbids unknown fields in each body and holds the go's `decision` to its
     one literal, so a field or a literal renamed on one side turns a
     release, an Edit, a Send now's report or a Reopen into a 422. */
  it.skipIf(!sidecar)('accepts the desktop release, notes edit, queued delivery and go bodies and the tray rows in the paired sidecar', () => {
    const screen = { session_id: '9e4a6b1c-2d3e-4f50-8a61-7b8c9d0e1f23', turn: 'idle', box: 'clear' } satisfies TrayScreenRead;
    const release = { screen, recipient_session_id: screen.session_id, send_now: true, attempt_id: `ra_${'0123456789abcdef'.repeat(2)}` } satisfies TrayRelease;
    const edit = { notes: [{ note_id: 'tn_1', note: 'Is this cached?' }, { note_id: 'tn_2', note: null }] } satisfies TrayNotesEdit;
    const sendNow = {
      result: 'written', reason: null, at: null, entered_at: '2026-12-09T15:00:00Z', evidence: null, send_now: true,
    } satisfies TrayDelivery;
    /* Cowork typed into a running turn the sidecar answered idle for. */
    const typedWhileWorking = {
      result: 'written', reason: null, at: null, entered_at: '2026-12-09T15:00:00Z', evidence: null, writer_state: 'working',
    } satisfies TrayDelivery;
    const removed = { result: 'removed', reason: 'removed_by_user', at: null, entered_at: null, evidence: null } satisfies TrayDelivery;
    const held = { result: 'queued', reason: 'unsent_text', at: null, entered_at: null, evidence: null } satisfies TrayDelivery;
    /* A hold after Cowork's first key, which returns the send: every field
       of the model but `writer_state`, which comes with `written` only, so a
       field renamed on either side fails here. */
    const afterKeys = {
      result: 'queued', reason: 'input_not_clear', at: null, entered_at: null, evidence: null, send_now: false, after_keys: true, recipient_session_id: screen.session_id, anton_attempt_id: null,
    } satisfies TrayDelivery;
    const anchor = {
      page_id: 'pg_0123456789abcdef0123456789abcdef', version: 3, block_line: 11, quote: 'adds about 24 ms', end_quote: null,
      prefix: '', suffix: '',
    } satisfies TrayAnchor;
    const sent = {
      send_id: 'snd_0123456789abcdef0123456789abcdef', thread_id: null, page_id: anchor.page_id, project_id: 'p1', session_id: screen.session_id, agent_name: 'Build',
      to: 'writer', intent: 'discuss', harness: 'claude_code',
      note_count: 1, created_at: '2026-12-09T15:00:00Z', updated_at: '2026-12-09T15:00:00Z',
      read_at: null, answered_at: null, resolved_at: null, reply: null, answered_version: null, closed: false,
      notes: [],
      passages: [{ note_id: 'tn_1', anchor, line: 11, resolved_version: 3, number: 1 }],
      work_item_id: '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f',
      sent_notes: [{ note_id: 'tn_1', anchor, note: 'Is this cached?', line: 11 }],
      sent_message: null,
    } satisfies Omit<TraySendRow, 'state' | 'reason' | 'reopen'>;
    /* The composer message belongs only to a Proposed send to a native writer. */
    const reopen = { ask_id: 'ask_1', opened_seq: 3, go: 'open' } satisfies TrayReopen;
    const proposed = { ...sent, state: 'proposed', reason: null, reopen } satisfies TraySendRow;
    const row = { ...proposed, harness: 'codex_engine', reopen_message: 'Notes on the cache:\n> adds about 24 ms' } satisfies TraySendRow;
    const queuedRow = { ...sent, state: 'queued', reason: 'needs_you', notes: sent.sent_notes } satisfies TraySendRow;
    const goAnswer = { decision: 'reopen', opened_seq: reopen.opened_seq } satisfies TrayReopenGoAnswer;
    const usedRow = { ...proposed, reopen: { ...reopen, go: 'used' } } satisfies TraySendRow;
    const offRows = TRAY_REOPEN_OFFS.map((off): TraySendRow => ({
      ...proposed, harness: 'codex_tab', reopen: { ...reopen, go: 'recorded', off, ...(off === 'branch_held' && { held_by: 'Review' }) },
    }));
    const source = [
      'import json, sys',
      'from pydantic import ValidationError',
      'from cowork.factory import tray_contracts as tray',
      'release, edit, send_now, typed_while_working, removed, held, after_keys, row, queued_row, go_answer, used_row, off_rows = json.load(sys.stdin)',
      'for model, body in [(tray.TrayRelease, release), (tray.TrayNotesEdit, edit), (tray.TrayDelivery, after_keys),',
      '                    (tray.TraySendRow, row), (tray.TrayReopenGoAnswer, go_answer)]:',
      '    model.model_validate(body)',
      '    left_out = {"writer_state"} if model is tray.TrayDelivery else set()',
      '    assert set(body) | left_out == set(model.model_fields), (model.__name__, tuple(body), tuple(model.model_fields))',
      '# A queued row leaves `reopen` out, so it takes no field-set check.',
      'tray.TraySendRow.model_validate(queued_row)',
      'reopens = [tray.TraySendRow.model_validate(body).model_dump(mode="json")["reopen"] for body in (used_row, *off_rows)]',
      'for body in (send_now, typed_while_working, removed, held):',
      '    tray.TrayDelivery.model_validate(body)',
      '# A release with no attempt reads as one with none.',
      'tray.TrayRelease.model_validate({key: release[key] for key in ("screen", "send_now")})',
      '# A screen that reads the box clear or with text in it and no turn, and a read with no box, all validate.',
      'tray.TrayRelease.model_validate({**release, "screen": {**release["screen"], "turn": None, "box": "text"}})',
      'tray.TrayRelease.model_validate({**release, "screen": {**release["screen"], "turn": None}})',
      'tray.TrayRelease.model_validate({**release, "screen": {k: v for k, v in release["screen"].items() if k != "box"}})',
      'refused = []',
      'def is_refused(model, body):',
      '    try:',
      '        model.model_validate(body)',
      '    except ValidationError:',
      '        return True',
      '    return False',
      'for body in ({**held, "send_now": True}, {**removed, "reason": "needs_you"}, {**held, "reason": "restarted"},',
      '             {**send_now, "after_keys": True}, {**removed, "after_keys": True},',
      '             {**held, "writer_state": "working"}, {**removed, "writer_state": "working"}, {**send_now, "writer_state": "idle"}):',
      '    refused.append(is_refused(tray.TrayDelivery, body))',
      'for attempt in ("ra_" + "0" * 31, "ra_" + "A" * 32, "rec_" + "0" * 32):',
      '    refused.append(is_refused(tray.TrayRelease, {**release, "attempt_id": attempt}))',
      'print(json.dumps([refused, tray.TraySendRow.model_validate(queued_row).model_dump(mode="json")["notes"], reopens]))',
    ].join('\n');
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', source], {
      encoding: 'utf8', timeout: 25_000,
      input: JSON.stringify([release, edit, sendNow, typedWhileWorking, removed, held, afterKeys, row, queuedRow, goAnswer, usedRow, offRows]),
    });
    const [refused, notes, reopens] = JSON.parse(output) as [boolean[], unknown[], unknown[]];
    /* Send now comes with `written` only, and each of `queued` and `removed`
       takes only its own reasons, `after_keys` comes with `queued` only, and
       `writer_state` comes with `written` only, as `working`. A release
       attempt id is `ra_` and 32 lowercase hex digits. */
    expect(refused).toEqual([true, true, true, true, true, true, true, true, true, true, true]);
    expect(notes).toEqual([{ note_id: 'tn_1', anchor: { ...anchor, block_id: null }, note: 'Is this cached?', line: 11 }]);
    /* The sidecar always writes `off` and `held_by`, as null while they
       don't apply. */
    expect(reopens).toEqual([
      { ...reopen, go: 'used', off: null, held_by: null },
      ...TRAY_REOPEN_OFFS.map((off) => ({ ...reopen, go: 'recorded', off, held_by: off === 'branch_held' ? 'Review' : null })),
    ]);
  }, 30_000);

  /* recent_prompts carries the sidecar's prompt_digest, which a line main
     saw typed matches only when both sides read the text the same way. */
  it.skipIf(!sidecar)("reads the shared vectors as the paired sidecar's submitted_text and prompt_digest do", () => {
    const source = [
      'import json, sys',
      'from cowork.factory.tray_message import prompt_digest, submitted_text',
      'texts = json.loads(sys.stdin.read())',
      'print(json.dumps([{"submitted": submitted_text(text=t), "digest": prompt_digest(text=t)} for t in texts]))',
    ].join('\n');
    const submitVectors = readSubmitVectors();
    const inputs = submitVectors.map((vector) => vector.input);
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', source], {
      encoding: 'utf8', timeout: 25_000, input: JSON.stringify(inputs),
    });
    const expected = inputs.map((text) => ({ submitted: submittedText(text), digest: promptDigest(text) }));
    expect(JSON.parse(output)).toEqual(expected);
    expect(expected).toEqual(submitVectors.map(({ submitted, digest }) => ({ submitted, digest })));
  }, 30_000);

  it.skipIf(!sidecar)("keeps the shared vectors byte for byte as the paired sidecar's copy holds them", () => {
    const theirs = fs.readFileSync(path.join(sidecar!, 'tests', 'factory', 'claude_submit_vectors.json'));
    expect(fs.readFileSync(SUBMIT_VECTORS_FILE)).toEqual(theirs);
  });
});

/* The send records' routes, text bound, literals and bodies, which
   cowork-server holds under the same names, the literals and bodies in
   cowork/factory/send_record_contracts.py. A change on one side only turns a
   text send's record write into a 404 or 422, and Cowork types nothing. */
describe('the send record contract with the sidecar', () => {
  const recordValues = {
    FACTORY_SEND_RECORDS_PATH, FACTORY_SEND_RECORD_PATH, FACTORY_SEND_RECORD_TAKEN_PATH, FACTORY_SEND_RECORD_RESOLVE_PATH,
    FACTORY_QUEUED_SENDS_PATH, SEND_RECORD_TEXT_MAX_CHARS,
  };

  it('pins the send record routes, the text bound and the literals', () => {
    expect(recordValues).toEqual({
      FACTORY_SEND_RECORDS_PATH: '/api/v1/factory/send-records',
      FACTORY_SEND_RECORD_PATH: '/api/v1/factory/send-records/{record_id}',
      FACTORY_SEND_RECORD_TAKEN_PATH: '/api/v1/factory/send-records/{record_id}/taken',
      FACTORY_SEND_RECORD_RESOLVE_PATH: '/api/v1/factory/send-records/{record_id}/resolve',
      FACTORY_QUEUED_SENDS_PATH: '/api/v1/factory/queued-sends',
      SEND_RECORD_TEXT_MAX_CHARS: TRAY_TYPED_MAX_CHARS,
    });
    expect(SEND_RECORD_ID_PATTERN.source).toBe('^rec_[0-9a-f]{32}$');
    expect(TRAY_RELEASE_ATTEMPT_ID_PATTERN.source).toBe('^ra_[0-9a-f]{32}$');
    expect(SEND_BOXES).toEqual([
      'chat_view', 'dock', 'mail_delivery', 'sign_off_delivery', 'plan_delivery', 'coordinator_prepare', 'coordinator_suggest',
      'kept_ask', 'sub_session_report',
    ]);
    expect(SEND_RECORD_WRITE_STATES).toEqual(['queued', 'written', 'tab_gone', 'removed']);
    expect(SEND_RECORD_STATES).toEqual([
      'queued', 'written', 'tab_gone', 'removed', 'read', 'answered', 'needs_attention', 'finished_unanswered', 'resolved',
    ]);
    expect(SEND_RECORD_RETRY_STATES).toEqual(['needs_attention', 'finished_unanswered']);
    expect(SEND_RECORD_TEXT_STATES).toEqual(['queued', 'written', 'read', 'needs_attention', 'finished_unanswered']);
    expect(SEND_RECORD_AFTER_STATES).toEqual(['written', 'read', 'needs_attention', 'finished_unanswered']);
    /* A record never reopens a writer, so it never reads reopen_unconfirmed. */
    expect(SEND_RECORD_ATTENTION_REASONS).toEqual(
      TRAY_ATTENTION_REASONS.filter((reason) => reason !== 'tab_gone' && reason !== 'reopen_unconfirmed'));
    expect(SEND_RECORD_REASONS).toEqual([
      ...TRAY_HOLD_REASONS, 'writer_working', ...TRAY_REMOVED_REASONS, 'not_delivered', 'not_due', ...SEND_RECORD_ATTENTION_REASONS,
    ]);
    expect(SEND_RECORD_REFUSALS).toEqual([
      'not_found', 'send_record_closed', 'invalid_argument', 'harness_not_supported', 'send_record_queued', 'send_record_not_open',
    ]);
  });

  it("puts a record's id into its routes as one encoded segment", () => {
    const id = `rec_${'0123456789abcdef'.repeat(2)}`;
    expect(sendRecordPath(id)).toBe(`/api/v1/factory/send-records/${id}`);
    expect(sendRecordPath('r/1 2')).toBe('/api/v1/factory/send-records/r%2F1%202');
    expect(sendRecordTakenPath(id)).toBe(`/api/v1/factory/send-records/${id}/taken`);
    expect(sendRecordTakenPath('r/1 2')).toBe('/api/v1/factory/send-records/r%2F1%202/taken');
    expect(sendRecordResolvePath('r/1 2')).toBe('/api/v1/factory/send-records/r%2F1%202/resolve');
  });

  it("pins the method of each route desktop main's send queue calls", () => {
    expect(Object.fromEntries(Object.entries(SEND_QUEUE_ROUTES).map(([name, route]) => [name, [route.method, route.path]]))).toEqual({
      release: ['POST', FACTORY_TRAY_RELEASE_PATH],
      retry: ['POST', FACTORY_TRAY_RETRY_PATH],
      deliver: ['POST', FACTORY_TRAY_DELIVERY_PATH],
      editNotes: ['POST', FACTORY_TRAY_SEND_NOTES_PATH],
      writeRecord: ['PUT', FACTORY_SEND_RECORD_PATH],
      takeRecord: ['POST', FACTORY_SEND_RECORD_TAKEN_PATH],
      resolveRecord: ['POST', FACTORY_SEND_RECORD_RESOLVE_PATH],
      records: ['GET', FACTORY_SEND_RECORDS_PATH],
      queuedSends: ['GET', FACTORY_QUEUED_SENDS_PATH],
    });
  });

  /* Checked by `npm run typecheck:test`; the assertions do nothing at run time. */
  it('keeps every field of each body the sidecar reads or writes', () => {
    expectTypeOf<keyof SendRecordWrite>().toEqualTypeOf<
      'state' | 'session_id' | 'box' | 'mail_batch_id' | 'ask_id' | 'kept' | 'work_item_id' | 'text' | 'reason' | 'screen' | 'send_now'
      | 'entered_at' | 'retry' | 'writer_state'>();
    expectTypeOf<SendRecordWrite['writer_state']>().toEqualTypeOf<'working' | undefined>();
    expectTypeOf<keyof SendRecordRow>().toEqualTypeOf<
      'record_id' | 'session_id' | 'agent_name' | 'box' | 'state' | 'reason' | 'text' | 'created_at' | 'updated_at' | 'written_at'
      | 'taken_at' | 'read_at' | 'answered_at' | 'resolved_at'>();
    expectTypeOf<keyof SendRecordAnswer>().toEqualTypeOf<
      'record' | 'delivered' | 'harness' | 'writer_state' | 'asked_since_prompt' | 'recent_prompts'>();
    expectTypeOf<keyof SendRecordList>().toEqualTypeOf<'records'>();
    expectTypeOf<keyof QueuedSends>().toEqualTypeOf<'tray' | 'records' | 'returned'>();
    expectTypeOf<SendRecordAnswer['delivered']>().toEqualTypeOf<'to_type' | 'queued' | null>();
    expectTypeOf<SendRecordAnswer['harness']>().toEqualTypeOf<'claude_code' | 'codex_tab'>();
    expectTypeOf<SendRecordAnswer['writer_state']>().toEqualTypeOf<'idle' | 'working' | null>();
  });

  /* Each body the desktop types accept, validated by the sidecar model that
     takes or gives it, and the writes the sidecar must refuse. */
  const sidecar = process.env.FACTORY_SIDECAR_CHECKOUT;
  it.skipIf(!sidecar)('matches the paired sidecar send record routes, literals and models', () => {
    const session = '9e4a6b1c-2d3e-4f50-8a61-7b8c9d0e1f23';
    const WORK_ITEM = '3f9a1c2e-7b4d-4e21-9a0c-5d6e7f8a9b0c';
    const at = '2026-12-09T15:00:00Z';
    const queuedWrite = {
      state: 'queued', session_id: session, box: 'dock', mail_batch_id: null, ask_id: null, kept: null, work_item_id: null, text: 'Check the export too.',
      reason: null,
      screen: { session_id: session, turn: 'working', box: 'text' }, send_now: false, entered_at: null, retry: true,
    } satisfies SendRecordWrite;
    const writtenWrite = {
      state: 'written', session_id: session, box: 'dock', text: null, reason: null, screen: null, send_now: true, entered_at: at, retry: false,
    } satisfies SendRecordWrite;
    const removedWrite = {
      state: 'removed', session_id: session, box: 'chat_view', text: null, reason: 'switched_accounts', screen: null,
      send_now: false, entered_at: null, retry: false,
    } satisfies SendRecordWrite;
    const row = {
      record_id: `rec_${'0123456789abcdef'.repeat(2)}`, session_id: session, agent_name: 'Coordinator', box: 'dock',
      state: 'queued', reason: 'needs_you', text: 'Check the export too.', created_at: at, updated_at: at, written_at: null, taken_at: null,
      read_at: null, answered_at: null, resolved_at: null,
    } satisfies SendRecordRow;
    const closed = {
      ...row, record_id: `rec_${'fedcba9876543210'.repeat(2)}`, state: 'tab_gone', reason: null,
    } satisfies SendRecordRow;
    const answer = {
      record: row, delivered: 'to_type', harness: 'claude_code', writer_state: 'idle', asked_since_prompt: false,
      recent_prompts: [{ at, digest: 'a'.repeat(64), queued: false, drained_at: null }],
    } satisfies SendRecordAnswer;
    const list = { records: [row] } satisfies SendRecordList;
    const queued = { tray: [], records: [row], returned: [closed] } satisfies QueuedSends;
    const refused = [
      { ...queuedWrite, text: null },
      { ...queuedWrite, text: '' },
      { ...queuedWrite, text: 'x'.repeat(SEND_RECORD_TEXT_MAX_CHARS + 1) },
      { ...queuedWrite, reason: 'needs_you' },
      { ...queuedWrite, mail_batch_id: 'b'.repeat(64) },
      { ...queuedWrite, ask_id: 'ask-1' },
      { ...queuedWrite, box: 'sign_off_delivery', text: SIGN_OFF_LINE },
      { ...queuedWrite, box: 'sign_off_delivery', ask_id: 'ask-1' },
      { ...queuedWrite, box: 'plan_delivery', text: PLAN_APPROVED_LINE },
      { ...queuedWrite, box: 'plan_delivery', ask_id: 'ask-1', text: SIGN_OFF_LINE },
      { ...queuedWrite, box: 'plan_delivery', ask_id: 'ask-1', text: 'Your plan is approved.' },
      { ...queuedWrite, work_item_id: WORK_ITEM },
      { ...queuedWrite, box: 'coordinator_prepare', text: coordinatorLine('coordinator_prepare', WORK_ITEM) },
      { ...queuedWrite, box: 'coordinator_prepare', work_item_id: WORK_ITEM, text: 'Prepare work item 3f9a1c2e: Fix the flaky login test' },
      { ...queuedWrite, box: 'coordinator_suggest', work_item_id: WORK_ITEM, text: coordinatorLine('coordinator_prepare', WORK_ITEM) },
      { ...writtenWrite, text: 'Check the export too.' },
      { ...writtenWrite, entered_at: null },
      /* Cowork typed into a running turn: with `written` only, as `working`. */
      { ...queuedWrite, writer_state: 'working' },
      { ...removedWrite, writer_state: 'working' },
      { ...writtenWrite, writer_state: 'idle' },
      { ...removedWrite, reason: null },
      { ...removedWrite, reason: 'needs_you' },
      /* A kept card's click comes with a queued kept line and only there, and
         the sidecar, not the desktop, words that line. */
      { ...queuedWrite, kept: { decision: 'ask_again' } },
      { ...queuedWrite, box: 'kept_ask', ask_id: 'kept-1', kept: { decision: 'ask_again' } },
      { ...queuedWrite, box: 'kept_ask', text: null, kept: { decision: 'ask_again' } },
      { ...writtenWrite, box: 'kept_ask', kept: { decision: 'ask_again' } },
      { ...queuedWrite, box: 'kept_ask', ask_id: 'kept-1', text: null },
      { ...queuedWrite, box: 'sub_session_report' },
    ];
    /* A write typed into a running turn, and the fixed lines' own writes,
       which the sidecar must take. */
    const accepted = [
      { ...writtenWrite, writer_state: 'working' },
      { ...queuedWrite, box: 'sign_off_delivery', ask_id: 'ask-1', text: SIGN_OFF_LINE },
      { ...queuedWrite, box: 'sign_off_delivery', ask_id: 'step-1', text: SKILL_STEP_LINE },
      { ...writtenWrite, box: 'sign_off_delivery' },
      { ...removedWrite, box: 'sign_off_delivery', reason: 'removed_by_user' },
      { ...queuedWrite, box: 'plan_delivery', ask_id: 'ask-1', text: PLAN_APPROVED_LINE },
      { ...queuedWrite, box: 'plan_delivery', ask_id: 'ask-1', text: KEEP_PLANNING_LINE },
      { ...writtenWrite, box: 'plan_delivery' },
      { ...queuedWrite, box: 'coordinator_prepare', work_item_id: WORK_ITEM, text: coordinatorLine('coordinator_prepare', WORK_ITEM) },
      { ...queuedWrite, box: 'coordinator_suggest', work_item_id: WORK_ITEM, text: coordinatorLine('coordinator_suggest', WORK_ITEM) },
      { ...writtenWrite, box: 'coordinator_suggest' },
      { ...removedWrite, box: 'coordinator_prepare', reason: 'removed_by_user' },
      { ...queuedWrite, box: 'kept_ask', ask_id: 'kept-1', text: null, kept: { decision: 'ask_again' } },
      { ...queuedWrite, box: 'kept_ask', ask_id: 'kept-1', text: null, kept: { decision: 'answer', answers: [{ index: 0, values: ['Postgres'] }] } },
      { ...writtenWrite, box: 'kept_ask' },
      { ...removedWrite, box: 'kept_ask', reason: 'not_delivered' },
      { ...queuedWrite, box: 'sub_session_report', text: null },
      { ...writtenWrite, box: 'sub_session_report' },
    ] satisfies SendRecordWrite[];
    const source = [
      'import json, sys',
      'from typing import Literal, get_args, get_origin',
      'from pydantic import ValidationError',
      'from cowork.factory import contract, events, send_record_contracts as records',
      'names, bodies, refused, accepted = json.load(sys.stdin)',
      'queued_write, written_write, removed_write, row, answer, record_list, queued = bodies',
      'for model, body in [(records.SendRecordWrite, queued_write), (records.SendRecordRow, row),',
      '                    (records.SendRecordAnswer, answer), (records.SendRecordList, record_list), (records.QueuedSends, queued)]:',
      '    model.model_validate(body)',
      '    left_out = {"writer_state"} if model is records.SendRecordWrite else set()',
      '    assert set(body) | left_out == set(model.model_fields), (model.__name__, tuple(body), tuple(model.model_fields))',
      'for body in (written_write, removed_write):',
      '    records.SendRecordWrite.model_validate(body)',
      'def is_refused(body):',
      '    try:',
      '        records.SendRecordWrite.model_validate(body)',
      '    except ValidationError:',
      '        return True',
      '    return False',
      'def literals(annotation):',
      '    if get_origin(annotation) is Literal:',
      '        return list(get_args(annotation))',
      '    return [value for arg in get_args(annotation) for value in literals(arg)]',
      'fields = records.SendRecordAnswer.model_fields',
      'print(json.dumps({',
      '  "values": {k: next(getattr(m, k) for m in (contract, records) if hasattr(m, k)) for k in names},',
      '  "id_pattern": records.SEND_RECORD_ID_PATTERN,',
      '  "boxes": list(get_args(records.SendBox)),',
      '  "mail_delivery_text": records.FACTORY_MAIL_DELIVERY_TEXT,',
      '  "sign_off_line": records.SIGN_OFF_LINE,',
      '  "skill_step_line": records.SKILL_STEP_LINE,',
      '  "plan_lines": records.PLAN_LINES,',
      '  "coordinator_lines": [records.COORDINATOR_PREPARE_LINE, records.COORDINATOR_SUGGEST_LINE],',
      '  "mail_badges": list(get_args(events.MailWakeReason)),',
      '  "states": list(get_args(records.SendRecordState)),',
      '  "write_states": list(get_args(records.SendRecordWriteState)),',
      '  "retry_states": sorted(records.SEND_RECORD_RETRY_STATES),',
      '  "text_states": sorted(records.SEND_RECORD_TEXT_STATES),',
      '  "after_states": sorted(records.SEND_RECORD_AFTER_STATES),',
      '  "attention": list(get_args(records.SendRecordAttentionReason)),',
      '  "reasons": list(get_args(records.SendRecordReason)),',
      '  "refusals": list(get_args(records.SendRecordRefusal)),',
      '  "delivered": literals(fields["delivered"].annotation),',
      '  "harness": literals(fields["harness"].annotation),',
      '  "writer_state": literals(fields["writer_state"].annotation),',
      '  "refused": [is_refused(body) for body in refused],',
      '  "accepted_refused": [is_refused(body) for body in accepted],',
      '}))',
    ].join('\n');
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', source], {
      encoding: 'utf8', timeout: 25_000,
      input: JSON.stringify([Object.keys(recordValues), [queuedWrite, writtenWrite, removedWrite, row, answer, list, queued], refused, accepted]),
    });
    const contract = JSON.parse(output);
    expect(contract.values).toEqual(recordValues);
    expect(contract.id_pattern).toBe(SEND_RECORD_ID_PATTERN.source);
    expect(contract.boxes).toEqual([...SEND_BOXES]);
    expect(contract.mail_delivery_text).toBe(FACTORY_MAIL_DELIVERY_TEXT);
    expect(contract.sign_off_line).toBe(SIGN_OFF_LINE);
    expect(contract.skill_step_line).toBe(SKILL_STEP_LINE);
    expect(contract.plan_lines).toEqual({ approve_review_edits: PLAN_APPROVED_LINE, send_back: KEEP_PLANNING_LINE });
    expect(contract.coordinator_lines).toEqual([COORDINATOR_PREPARE_LINE, COORDINATOR_SUGGEST_LINE]);
    expect(contract.mail_badges.sort()).toEqual([...MAIL_BADGES].sort());
    expect(contract.states).toEqual([...SEND_RECORD_STATES]);
    expect(contract.write_states).toEqual([...SEND_RECORD_WRITE_STATES]);
    expect(contract.retry_states).toEqual([...SEND_RECORD_RETRY_STATES].sort());
    expect(contract.text_states).toEqual([...SEND_RECORD_TEXT_STATES].sort());
    expect(contract.after_states).toEqual([...SEND_RECORD_AFTER_STATES].sort());
    expect(contract.attention).toEqual([...SEND_RECORD_ATTENTION_REASONS]);
    expect(contract.reasons).toEqual([...SEND_RECORD_REASONS]);
    expect(contract.refusals).toEqual([...SEND_RECORD_REFUSALS]);
    expect(contract.delivered).toEqual(['to_type', 'queued']);
    expect(contract.harness).toEqual(['claude_code', 'codex_tab']);
    expect(contract.writer_state).toEqual(['idle', 'working']);
    expect(contract.refused).toEqual(refused.map(() => true));
    expect(contract.accepted_refused).toEqual(accepted.map(() => false));
  }, 30_000);

  /* A route whose method changed on one side answers 405, which desktop
     main reads as no sidecar, so a queued item never types and a closed
     record's words never leave it. */
  it.skipIf(!sidecar)("serves each route desktop main's send queue calls with the method it calls", () => {
    const routes = Object.values(SEND_QUEUE_ROUTES);
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from cowork.factory.launch_routes import FACTORY_PREFIX',
      'from cowork.factory.router import router',
      'paths = set(json.load(sys.stdin))',
      'methods = {}',
      'for route in router.routes:',
      '    path = FACTORY_PREFIX + route.path',
      '    if path in paths:',
      '        methods[path] = sorted({*methods.get(path, []), *route.methods})',
      'print(json.dumps(methods))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000, input: JSON.stringify(routes.map((route) => route.path)) });
    const served = JSON.parse(output) as Record<string, string[]>;
    for (const route of routes) expect([route.path, served[route.path] ?? []]).toEqual([route.path, expect.arrayContaining([route.method])]);
  }, 30_000);
});

/* A project's own Library folder: its routes, limits and refusals, which
   cowork-server holds under the same names in cowork/factory/contract.py, and
   its bodies, which it holds in cowork/factory/library_folder.py. A change on
   one side only turns Save into a 404 or 422, a refusal into the generic
   failure line, or a Look for new files the sidecar takes without the
   window's assertion. */
describe('the Library folder contract with the sidecar', () => {
  const folderValues = {
    FACTORY_PROJECT_LIBRARY_FOLDER_PATH, FACTORY_PROJECT_LIBRARY_FOLDER_LISTING_PATH, FACTORY_PROJECT_LIBRARY_FOLDER_PLAN_PATH,
    LIBRARY_FOLDER_FILE_LIMIT, LIBRARY_FOLDER_IMAGE_LIMIT, LIBRARY_FOLDER_WALK_ENTRY_LIMIT, LIBRARY_SKIPPED_FILES_LIMIT,
  };

  it('pins the routes, the limits, the over-limit kinds, the skip reasons, the refusal codes and the run kinds and phases', () => {
    expect(folderValues).toEqual({
      FACTORY_PROJECT_LIBRARY_FOLDER_PATH: '/api/v1/factory/projects/{project_id}/library-folder',
      FACTORY_PROJECT_LIBRARY_FOLDER_LISTING_PATH: '/api/v1/factory/projects/{project_id}/library-folder/listing',
      FACTORY_PROJECT_LIBRARY_FOLDER_PLAN_PATH: '/api/v1/factory/projects/{project_id}/library-folder/plan',
      LIBRARY_FOLDER_FILE_LIMIT: 50_000,
      LIBRARY_FOLDER_IMAGE_LIMIT: 50_000,
      LIBRARY_FOLDER_WALK_ENTRY_LIMIT: 1_000_000,
      LIBRARY_SKIPPED_FILES_LIMIT: 1000,
    });
    expect(LIBRARY_FOLDER_LIMITS).toEqual(['markdown_files', 'entries']);
    expect(LIBRARY_SKIP_REASONS).toEqual(['too_large', 'unreadable', 'name', 'too_many_images']);
    expect(LIBRARY_FOLDER_REFUSALS).toEqual([
      'library_folder_not_found', 'library_folder_link', 'library_folder_data_folder', 'library_folder_project_folder',
      'library_folder_in_use', 'library_folder_too_large', 'library_folder_file_exists', 'library_folder_already_set',
      'library_folder_unreadable', 'library_folder_unwritable', 'library_folder_too_many_entries',
      'library_folder_page_file_unkept', 'library_folder_worktrees_folder', 'library_folder_memory_folder',
      'library_folder_agent_config', 'library_folder_images_read_only', 'library_folder_images_link',
      'library_folder_images_not_a_folder', 'library_folder_image_exists', 'library_folder_images_unreadable',
      'library_folder_project_pages_changed',
    ]);
    expect(PROJECT_PAGE_KINDS).toEqual(['readme', 'context', 'state', 'log']);
    expect(LIBRARY_FOLDER_CLASH_KINDS).toEqual(['location', 'listed', 'repository', 'extra', 'library']);
    expect(LIBRARY_FOLDER_RUN_KINDS).toEqual(['save', 'look', 'start']);
    expect(LIBRARY_FOLDER_RUN_PHASES).toEqual(['finding', 'listing', 'watches', 'listed', 'failed']);
  });

  /* Each overlap refusal the sidecar sends, read as the window reads a 409
     and worded as the row words it, so a renamed field or kind fails here
     rather than reading as "Couldn’t save that change". */
  it.each([
    ['library_folder_project_folder', 'listed', true,
      'This folder overlaps /Users/me/code/auth, a folder this project lists, where its agents edit files without asking. Remove it from this project’s folders in this dialog, or pick a folder outside it.'],
    ['library_folder_project_folder', 'repository', true,
      'This folder overlaps /Users/me/code/auth, one of this project’s repositories with no remote, where its agents edit files without asking. Remove it from this project’s repositories in this dialog, or pick a folder outside it.'],
    ['library_folder_project_folder', 'location', false,
      'This folder overlaps /Users/me/code/auth, the working folder of billing, whose agents edit files there without asking. Pick a folder outside it.'],
    ['library_folder_project_folder', 'listed', false,
      'This folder overlaps /Users/me/code/auth, a folder that billing lists, whose agents edit files there without asking. Remove it from the folders of billing in its Project settings, or pick a folder outside it.'],
    ['library_folder_project_folder', 'repository', false,
      'This folder overlaps /Users/me/code/auth, a repository of billing with no remote, whose agents edit files there without asking. Remove it from the repositories of billing in its Project settings, or pick a folder outside it.'],
    ['library_folder_project_folder', 'extra', false,
      'This folder overlaps /Users/me/code/auth, an extra folder of billing, whose agents read and write there without asking. Remove it from the Extra folders of billing in its Project settings, or pick a folder outside it.'],
    ['library_folder_in_use', 'library', false,
      'This folder overlaps /Users/me/code/auth, the Library folder of billing. A Library folder can’t change, so pick a different folder.'],
  ] as const satisfies readonly [LibraryFolderRefusal, LibraryFolderClashKind, boolean, string][])(
    'reads and words %s with folder_kind %s and this_project %s', (error, folderKind, thisProject, line) => {
      const detail = {
        error, project_name: thisProject ? 'auth' : 'billing', folder: '/Users/me/code/auth', folder_kind: folderKind,
        this_project: thisProject,
      };
      const refusal = parseRefusal(detail);
      expect(refusal).toEqual(detail);
      expect(libraryFolderRefusalText({ t: sourceTranslator(english), refusal })).toBe(line);
    });

  /* Checked by `npm run typecheck:test`; the assertions do nothing at run time. */
  it('gives each refusal code the extras the sidecar sends with it', () => {
    type Carrying<Extra extends string> = Extract<LibraryFolderRefused, Record<Extra, unknown>>['error'];
    expectTypeOf<Carrying<'project_name'>>().toEqualTypeOf<'library_folder_project_folder' | 'library_folder_in_use'>();
    expectTypeOf<Carrying<'folder'>>().toEqualTypeOf<'library_folder_project_folder' | 'library_folder_in_use'>();
    expectTypeOf<Carrying<'folder_kind'>>().toEqualTypeOf<'library_folder_project_folder' | 'library_folder_in_use'>();
    expectTypeOf<Carrying<'this_project'>>().toEqualTypeOf<'library_folder_project_folder' | 'library_folder_in_use'>();
    expectTypeOf<Carrying<'limit'>>().toEqualTypeOf<'library_folder_too_large' | 'library_folder_too_many_entries'>();
    expectTypeOf<Carrying<'path'>>().toEqualTypeOf<
      'library_folder_file_exists' | 'library_folder_page_file_unkept' | 'library_folder_image_exists'
      | 'library_folder_project_pages_changed'>();
    expectTypeOf<Exclude<LibraryFolderRefusal, Carrying<'project_name'> | Carrying<'limit'> | Carrying<'path'>>>().toEqualTypeOf<
      'library_folder_not_found' | 'library_folder_link' | 'library_folder_data_folder' | 'library_folder_worktrees_folder'
      | 'library_folder_memory_folder' | 'library_folder_agent_config' | 'library_folder_already_set' | 'library_folder_unreadable'
      | 'library_folder_unwritable' | 'library_folder_images_read_only' | 'library_folder_images_link'
      | 'library_folder_images_not_a_folder' | 'library_folder_images_unreadable'>();
  });

  /* Checked by `npm run typecheck:test`; the assertions do nothing at run time. */
  it('keeps every field of each body the sidecar reads or writes', () => {
    expectTypeOf<keyof ProjectLibraryFolder>().toEqualTypeOf<
      'project_id' | 'folder' | 'saved_at' | 'listed_at' | 'over_limit_at' | 'over_limit' | 'file_limit' | 'entry_limit'
      | 'project_page_files' | 'run'>();
    expectTypeOf<keyof LibraryFolderRun>().toEqualTypeOf<
      'id' | 'kind' | 'phase' | 'found' | 'total' | 'done' | 'listed' | 'unlisted_files' | 'unread_folders' | 'skipped_files'
      | 'failed_in' | 'reason'>();
    expectTypeOf<keyof ProjectPageFile>().toEqualTypeOf<'path' | 'kind'>();
    expectTypeOf<Exclude<keyof ProjectLibraryFolderListing, keyof ProjectLibraryFolder>>().toEqualTypeOf<
      'listed' | 'unlisted_files' | 'unread_folders' | 'skipped_files'>();
    expectTypeOf<keyof SkippedFile>().toEqualTypeOf<'path' | 'reason'>();
    expectTypeOf<keyof ProjectLibraryFolderSave>().toEqualTypeOf<'folder' | 'hand_over'>();
    expectTypeOf<keyof ProjectPageHandOver>().toEqualTypeOf<'path' | 'sha256'>();
    expectTypeOf<keyof ProjectLibraryFolderPlanRequest>().toEqualTypeOf<'folder'>();
    expectTypeOf<keyof ProjectLibraryFolderPlan>().toEqualTypeOf<'project_page_files'>();
    expectTypeOf<keyof ProjectPageFileOffer>().toEqualTypeOf<
      'path' | 'kind' | 'holds_text' | 'sha256' | 'may_take' | 'project_page_path'>();
  });

  const sidecar = process.env.FACTORY_SIDECAR_CHECKOUT;
  it.skipIf(!sidecar)("matches the paired sidecar's Library folder routes, limits, refusals and bodies", () => {
    /* A Save's run that stopped on a refusal while it listed, so the sidecar
       validates a phase it stopped in and a reason. */
    const failedRun = {
      id: 7, kind: 'save', phase: 'failed', found: 3_200, total: 3_200, done: 1_250, listed: 1_200, unlisted_files: 0,
      unread_folders: 0, skipped_files: [] as SkippedFile[], failed_in: 'listing', reason: 'library_folder_unreadable',
    } satisfies LibraryFolderRun;
    const saved = {
      project_id: '9e4a6b1c-2d3e-4f50-8a61-7b8c9d0e1f23', folder: '/Users/me/notes', saved_at: '2026-12-09T20:00:00Z',
      listed_at: '2026-12-09T20:00:01Z', over_limit_at: null, over_limit: null, file_limit: LIBRARY_FOLDER_FILE_LIMIT,
      entry_limit: LIBRARY_FOLDER_WALK_ENTRY_LIMIT, project_page_files: [{ path: 'log.md', kind: 'log' }], run: failedRun,
    } satisfies ProjectLibraryFolder;
    /* A run of each other kind and phase, as the GET answers them. */
    const runs = [
      { ...failedRun, kind: 'start', phase: 'finding', total: null, done: 0, listed: 0, failed_in: null, reason: null },
      { ...failedRun, kind: 'look', phase: 'listing', failed_in: null, reason: null },
      { ...failedRun, phase: 'watches', done: 3_200, listed: 3_195, failed_in: null, reason: null },
      {
        ...failedRun, phase: 'listed', done: 3_200, listed: 3_195, unlisted_files: 5, unread_folders: 1, failed_in: null, reason: null,
        skipped_files: LIBRARY_SKIP_REASONS.map((reason) => ({ path: `skipped/${reason}.md`, reason })),
      },
    ] satisfies LibraryFolderRun[];
    /* A Look that found the folder over the entry limit, so the sidecar
       validates a named over-limit kind as well as none, with counts of the
       files and folders it skipped and a skipped file for each reason, and
       the setting before any run. */
    const listing = {
      ...saved, over_limit_at: '2026-12-09T20:00:01Z', over_limit: 'entries', run: null, listed: 0, unlisted_files: 5, unread_folders: 1,
      skipped_files: LIBRARY_SKIP_REASONS.map((reason) => ({ path: `skipped/${reason}.md`, reason })),
    } satisfies ProjectLibraryFolderListing;
    const sha256 = 'a'.repeat(64);
    const save = { folder: '/Users/me/notes', hand_over: [{ path: 'log.md', sha256 }] } satisfies ProjectLibraryFolderSave;
    const planRequest = { folder: '/Users/me/notes' } satisfies ProjectLibraryFolderPlanRequest;
    const plan = {
      project_page_files: [
        { path: 'README.md', kind: 'readme', holds_text: false, sha256, may_take: true, project_page_path: null },
        { path: 'log.md', kind: 'log', holds_text: true, sha256, may_take: false, project_page_path: 'log/log.md' },
      ],
    } satisfies ProjectLibraryFolderPlan;
    const refusals = [
      { error: 'library_folder_link' },
      { error: 'library_folder_worktrees_folder' },
      { error: 'library_folder_memory_folder' },
      { error: 'library_folder_agent_config' },
      { error: 'library_folder_project_folder', project_name: 'notes', folder: '/Users/me/notes/a', folder_kind: 'listed', this_project: true },
      { error: 'library_folder_project_folder', project_name: 'notes', folder: '/Users/me/repo', folder_kind: 'repository', this_project: true },
      { error: 'library_folder_project_folder', project_name: 'docs', folder: '/Users/me/docs', folder_kind: 'location', this_project: false },
      { error: 'library_folder_project_folder', project_name: 'docs', folder: '/Users/me/docs/a', folder_kind: 'listed', this_project: false },
      { error: 'library_folder_project_folder', project_name: 'docs', folder: '/Users/me/docs/r', folder_kind: 'repository', this_project: false },
      { error: 'library_folder_project_folder', project_name: 'docs', folder: '/Users/me/docs/x', folder_kind: 'extra', this_project: false },
      { error: 'library_folder_in_use', project_name: 'auth', folder: '/Users/me/auth', folder_kind: 'library', this_project: false },
      { error: 'library_folder_too_large', limit: LIBRARY_FOLDER_FILE_LIMIT },
      { error: 'library_folder_file_exists', path: 'findings/a.md' },
      { error: 'library_folder_unreadable' },
      { error: 'library_folder_unwritable' },
      { error: 'library_folder_too_many_entries', limit: LIBRARY_FOLDER_WALK_ENTRY_LIMIT },
      { error: 'library_folder_page_file_unkept', path: 'findings/b.md' },
      { error: 'library_folder_images_read_only' },
      { error: 'library_folder_images_link' },
      { error: 'library_folder_images_not_a_folder' },
      { error: 'library_folder_image_exists', path: 'images/0f8e2a4c9b1d4e6f8a2c4e6b8d0f1a3c.png' },
      { error: 'library_folder_images_unreadable' },
      { error: 'library_folder_project_pages_changed', path: 'log.md' },
    ] satisfies LibraryFolderRefused[];
    const source = [
      'import json, sys',
      'from typing import get_args',
      'from cowork.factory import contract',
      'from cowork.factory.launch_routes import FACTORY_PREFIX',
      'from cowork.factory.library_folder import (LIBRARY_FOLDER_REFUSED, ProjectLibraryFolder,',
      '    ProjectLibraryFolderListing, ProjectLibraryFolderPlan, ProjectLibraryFolderPlanRequest,',
      '    ProjectLibraryFolderSave)',
      'from cowork.factory.library_folder_routes import router',
      'from cowork.factory.library_folder_runs import LibraryFolderRun',
      'saved, runs, listing, save, plan_request, plan, refusals = json.load(sys.stdin)',
      'def dump(model, body):',
      '    return model.model_validate(body).model_dump(mode="json")',
      'print(json.dumps({',
      '  "values": {k: getattr(contract, k) for k in sys.argv[1:]},',
      '  "limits": list(get_args(contract.LibraryFolderLimit)),',
      '  "skip_reasons": list(get_args(contract.LibrarySkipReason)),',
      '  "refusals": list(get_args(contract.LibraryFolderRefusal)),',
      '  "clash_kinds": list(get_args(contract.LibraryFolderClashKind)),',
      '  "run_kinds": list(get_args(contract.LibraryFolderRunKind)),',
      '  "run_phases": list(get_args(contract.LibraryFolderRunPhase)),',
      '  "routes": sorted([m, FACTORY_PREFIX + r.path, r.response_model.__name__] for r in router.routes for m in r.methods),',
      '  "saved": dump(ProjectLibraryFolder, saved),',
      '  "runs": [dump(LibraryFolderRun, run) for run in runs],',
      '  "listing": dump(ProjectLibraryFolderListing, listing),',
      '  "save": dump(ProjectLibraryFolderSave, save),',
      '  "plan_request": dump(ProjectLibraryFolderPlanRequest, plan_request),',
      '  "plan": dump(ProjectLibraryFolderPlan, plan),',
      '  "refused": [LIBRARY_FOLDER_REFUSED.validate_python(body).model_dump(mode="json") for body in refusals],',
      '  "fields": {model.__name__: sorted(model.model_fields) for model in',
      '             (ProjectLibraryFolder, LibraryFolderRun, ProjectLibraryFolderListing, ProjectLibraryFolderSave,',
      '              ProjectLibraryFolderPlanRequest, ProjectLibraryFolderPlan)},',
      '}))',
    ].join('\n');
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', source,
      ...Object.keys(folderValues)], { input: JSON.stringify([saved, runs, listing, save, planRequest, plan, refusals]), encoding: 'utf8', timeout: 25_000 });
    const contract = JSON.parse(output);
    expect(contract.values).toEqual(folderValues);
    expect(contract.limits).toEqual([...LIBRARY_FOLDER_LIMITS]);
    expect(contract.skip_reasons).toEqual([...LIBRARY_SKIP_REASONS]);
    expect(contract.refusals).toEqual([...LIBRARY_FOLDER_REFUSALS]);
    expect(contract.clash_kinds).toEqual([...LIBRARY_FOLDER_CLASH_KINDS]);
    expect(contract.run_kinds).toEqual([...LIBRARY_FOLDER_RUN_KINDS]);
    expect(contract.run_phases).toEqual([...LIBRARY_FOLDER_RUN_PHASES]);
    expect(contract.routes).toEqual([
      ['GET', FACTORY_PROJECT_LIBRARY_FOLDER_PATH, 'ProjectLibraryFolder'],
      ['PATCH', FACTORY_PROJECT_LIBRARY_FOLDER_PATH, 'ProjectLibraryFolder'],
      ['POST', FACTORY_PROJECT_LIBRARY_FOLDER_LISTING_PATH, 'ProjectLibraryFolderListing'],
      ['POST', FACTORY_PROJECT_LIBRARY_FOLDER_PLAN_PATH, 'ProjectLibraryFolderPlan'],
    ]);
    expect(contract.fields).toEqual({
      ProjectLibraryFolder: Object.keys(saved).sort(),
      LibraryFolderRun: Object.keys(failedRun).sort(),
      ProjectLibraryFolderListing: Object.keys(listing).sort(),
      ProjectLibraryFolderSave: Object.keys(save).sort(),
      ProjectLibraryFolderPlanRequest: Object.keys(planRequest).sort(),
      ProjectLibraryFolderPlan: Object.keys(plan).sort(),
    });
    expect(parseLibraryFolder(contract.saved)).toEqual(saved);
    expect(contract.runs.map(parseRun)).toEqual(runs);
    expect(parseLibraryFolderListing(contract.listing)).toEqual(listing);
    expect(contract.save).toEqual(save);
    expect(contract.plan_request).toEqual(planRequest);
    expect(parseLibraryFolderPlan(contract.plan)).toEqual(plan);
    expect(contract.refused.map(parseRefusal)).toEqual(refusals);
  }, 30_000);
});

/* Why the sidecar refuses a picked worktrees folder, which cowork-server
   holds as WorktreesFolderRefusal in cowork/factory/contract.py and raises in
   cowork/factory/worktree_roots.py and worktree_folder_settings.py. A code on
   one side only turns that refusal into the generic failure line in Settings
   and Project settings. */
describe('the worktrees folder contract with the sidecar', () => {
  it('pins the pick refusal codes', () => {
    expect(WORKTREES_FOLDER_REFUSALS).toEqual([
      'worktrees_folder_private', 'worktrees_folder_git', 'worktrees_folder_unwritable', 'worktrees_folder_overlap',
      'worktrees_folder_library',
    ]);
  });

  const sidecar = process.env.FACTORY_SIDECAR_CHECKOUT;
  it.skipIf(!sidecar)("matches the paired sidecar's worktrees folder pick refusals", () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json',
      'from typing import get_args',
      'from cowork.factory import contract',
      'print(json.dumps(list(get_args(contract.WorktreesFolderRefusal))))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual([...WORKTREES_FOLDER_REFUSALS]);
  }, 30_000);
});

/* Each build's data home and Electron profile folder, as channels.ts names
   them. cowork-server holds the same folder names in cowork/common/paths.py,
   as BUILD_HOME_NAMES and ELECTRON_PROFILE_NAMES, and keeps each folder they
   name private: a Code mode task's sandbox may not read one, and a worktrees
   folder pick, a chat's working folder or a project's Library folder may not
   overlap one. A build whose home or profile is missing there leaves its
   master key, database and tokens open to a task. prod never calls
   app.setName, so Electron names prod's profile folder after package.json's
   productName, or after its name when productName is absent. */
describe('the data homes contract with the sidecar', () => {
  const sidecar = process.env.FACTORY_SIDECAR_CHECKOUT;
  it.skipIf(!sidecar)("names every build's home and profile folder, and package.json's app names, in the paired sidecar's private homes", () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json',
      'from cowork.common import paths',
      'print(json.dumps([list(paths.BUILD_HOME_NAMES), list(paths.ELECTRON_PROFILE_NAMES)]))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    const [homes, profiles] = JSON.parse(output) as [string[], string[]];
    const channels = Object.values(CHANNELS);
    expect(homes).toEqual(expect.arrayContaining(channels.map((channel) => channel.homeDirName)));
    expect(profiles).toEqual(expect.arrayContaining([
      ...channels.map((channel) => channel.appName), packageJson.productName, packageJson.name,
    ]));
  }, 30_000);
});

/* The fields of the Agents list's sidecar models, as the window's types
   declare them. The `satisfies` clause refuses a name the type lacks, and the
   type test below refuses a list that misses one of the type's names. */
const SESSION_COST_FIELDS = [
  'session_id', 'usd_priced', 'unpriced_requests', 'usd_list', 'working_seconds', 'served_by', 'cost_unavailable',
] as const satisfies readonly (keyof SessionCost)[];
const TODAY_TOTALS_FIELDS = ['since', 'usd_priced', 'unpriced_requests', 'working_seconds', 'agents_without_cost'] as const satisfies readonly (keyof TodayTotals)[];
const CLOSE_CHECK_FIELDS = [
  'session_id', 'name', 'open_asks', 'running_turn', 'background_tasks', 'recurring_crons', 'pending_wakeups',
  'closes_question', 'uncommitted_files', 'uncommitted_count', 'unread_folders',
] as const satisfies readonly (keyof CloseCheck)[];
const CLOSE_CHECK_ASK_FIELDS = ['ask_id', 'kind', 'summary', 'draft_pr', 'linear_kind', 'question_texts'] as const satisfies readonly (keyof CloseCheckAsk)[];
const AGENTS_PREFERENCES_FIELDS = ['work_item_id', 'harness', 'show_cost'] as const satisfies readonly (keyof AgentsPreferences)[];
const SESSION_END_REQUEST_FIELDS = ['ask_ids', 'close'] as const satisfies readonly (keyof SessionEndRequest)[];
const SESSION_CLOSE_END_FIELDS = ['work_item_id', 'launch_seq'] as const satisfies readonly (keyof SessionCloseEnd)[];
const LATEST_PAGE_FIELDS = ['page_id', 'title'] as const satisfies readonly (keyof AgentLatestPage)[];

/* cowork-server's cowork/factory/sub_sessions.py, sub_session_reports.py,
   session_state.py, contract.py and worktrees.py hold a sub-session's start,
   its launch facts and its report under the same names. */
describe('the sub-session contract with the sidecar', () => {
  const sidecar = process.env.FACTORY_SIDECAR_CHECKOUT;
  it.skipIf(!sidecar)('matches the paired sidecar’s routes, choices and bodies', () => {
    const opening = {
      root_agent: 'build', numbers: [1, 2], forks: true, parent_conversation_empty: false, may_write: true, folder: 'worktrees',
      harness: 'claude_code', launch_mode: 'own_login', model: 'claude-opus-5-5', effort: 'high', ultracode: false,
    } satisfies SubSessionOpening;
    const start = {
      request_id: '8e705e74-90bd-4736-aaf6-785421a2f263', parent_session_id: 'b1', passage: { text: 'It fails on empty input.', source: 'chat' },
      note: 'Why?', model: 'claude-opus-5-5', effort: 'high', ultracode: false, forks: true, may_write: true, memory_level: 'normal',
    } satisfies SubSessionStartRequest;
    const bare = { ...start, passage: null, note: null, model: null, effort: null, memory_level: null } satisfies SubSessionStartRequest;
    const receipt = { proposal_ask_id: 'ask-1', opened_seq: 7, work_item_id: 'w1' } satisfies SubSessionStartReceipt;
    const link = { parent_session_id: 'b1', root_agent: 'build', numbers: [1, 2], fork_of: null, may_write: true } satisfies SubSessionLink;
    const launch = {
      parent_session_id: 'b1', fork_of: '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f', fork_config_dir: '/Users/me/.claude', parent_folders: ['/w/b1'], may_write: true,
    } satisfies SubSessionLaunch;
    const report = { asked_at: '2026-12-29T19:00:00Z', to: 'findings', arrived_at: null } satisfies SubSessionReport;
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from typing import get_args',
      'from cowork.factory import contract, sub_sessions as subs',
      'from cowork.factory.send_record_contracts import SIDECAR_LINE_BOXES',
      'from cowork.factory.session_state import SubSessionReport',
      'from cowork.factory.work_item_contracts import STAGE_AGENTS, SUB_SESSION_MAX_DEPTH, SubSessionLink',
      'from cowork.factory.worktrees import ParentFolders',
      'opening, start, bare, receipt, link, launch, report = json.load(sys.stdin)',
      'for model, body, own in [(subs.SubSessionOpening, opening, set()), (subs.SubSessionStartRequest, start, set()), (subs.SubSessionStartRequest, bare, set()),',
      '                         (subs.SubSessionStartReceipt, receipt, set()), (SubSessionLink, link, set()), (contract.SubSessionLaunch, launch, set()),',
      '                         (SubSessionReport, report, set())]:',
      '    model.model_validate(body)',
      '    assert set(body) | own == set(model.model_fields), (model.__name__, tuple(body), tuple(model.model_fields))',
      'print(json.dumps([[contract.FACTORY_SUB_SESSIONS_PATH, contract.SESSION_SUB_SESSION_PATH, contract.SESSION_SUB_SESSION_REPORT_PATH],',
      '                  subs.PASSAGE_MAX_CHARS, list(get_args(subs.PassageSource)), list(get_args(subs.SubSessionRefusal)), list(get_args(ParentFolders)),',
      '                  list(SIDECAR_LINE_BOXES), sorted(STAGE_AGENTS), SUB_SESSION_MAX_DEPTH]))',
    ].join('\n')], { input: JSON.stringify([opening, start, bare, receipt, link, launch, report]), encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual([
      [FACTORY_SUB_SESSIONS_PATH, SESSION_SUB_SESSION_PATH, SESSION_SUB_SESSION_REPORT_PATH], SUB_SESSION_PASSAGE_MAX_CHARS,
      [...SUB_SESSION_PASSAGE_SOURCES], [...SUB_SESSION_REFUSALS], [...PARENT_FOLDERS], [...SIDECAR_LINE_BOXES], [...SUB_SESSION_ROOTS].sort(), SUB_SESSION_MAX_DEPTH,
    ]);
  }, 30_000);

  it.skipIf(!sidecar)('reads the passage and the note back out of the first message the sidecar writes', () => {
    const cases = [['It fails.\n```\nMy note: no\n```', 'Why?\n\nSince when?'], ['It fails.', null], [null, 'Why?'], [null, null]] as const;
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from types import SimpleNamespace as Row',
      'from cowork.factory import sub_sessions as subs',
      'link = Row(title="Session 1", fork_of=None, may_write=True)',
      'parent = Row(row=Row(name="build-3f9a1c2e", harness="codex_engine"), item=Row(id="3f9a1c2e-0000-4000-8000-000000000001", findings_page_id=None), title="Build", link=link)',
      'def message(passage, note):',
      '    request = Row(note=note, passage=passage and Row(text=passage, source="chat"))',
      '    return subs.first_prompt(parent=parent, request=request, commits={"r": "abc"}, folders="worktrees", names={}, setup=["npm ci"], parent_paths=[]).text',
      'print(json.dumps([message(*case) for case in json.load(sys.stdin)]))',
    ].join('\n')], { input: JSON.stringify(cases), encoding: 'utf8', timeout: 25_000 });
    expect((JSON.parse(output) as string[]).map(sessionStartText)).toEqual(cases.map(([passage, note]) => ({ passage, note })));
  }, 30_000);
});

/* The Agents list reads these sidecar models and paths, which
   cowork-server holds in cowork/factory/schemas.py (SessionCost,
   TodayTotals), session_end.py (CloseCheck and each of its open asks,
   CloseCheckAsk), agents_preferences.py (AgentsPreferences) and contract.py
   (SessionEndRequest and the paths). A field or a path renamed on one side
   shows as a missing cost, a confirm whose check failed, an end the sidecar
   refuses, or a saved view that never loads. */
describe('the Agents list contract with the sidecar', () => {
  /* Checked by `npm run typecheck:test`; the assertions do nothing at run time. */
  it("lists every field of the window's Agents types", () => {
    expectTypeOf<(typeof SESSION_COST_FIELDS)[number]>().toEqualTypeOf<keyof SessionCost>();
    expectTypeOf<(typeof TODAY_TOTALS_FIELDS)[number]>().toEqualTypeOf<keyof TodayTotals>();
    expectTypeOf<(typeof CLOSE_CHECK_FIELDS)[number]>().toEqualTypeOf<keyof CloseCheck>();
    expectTypeOf<(typeof CLOSE_CHECK_ASK_FIELDS)[number]>().toEqualTypeOf<keyof CloseCheckAsk>();
    expectTypeOf<(typeof AGENTS_PREFERENCES_FIELDS)[number]>().toEqualTypeOf<keyof AgentsPreferences>();
    expectTypeOf<(typeof SESSION_END_REQUEST_FIELDS)[number]>().toEqualTypeOf<keyof SessionEndRequest>();
    expectTypeOf<(typeof SESSION_CLOSE_END_FIELDS)[number]>().toEqualTypeOf<keyof SessionCloseEnd>();
    expectTypeOf<(typeof LATEST_PAGE_FIELDS)[number]>().toEqualTypeOf<keyof AgentLatestPage>();
  });

  const sidecar = process.env.FACTORY_SIDECAR_CHECKOUT;
  it.skipIf(!sidecar)('matches the paired sidecar’s session paths and the fields of its Agents models', () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json',
      'from cowork.factory.agents_preferences import AgentsPreferences',
      'from cowork.factory.contract import SESSION_CLOSE_CHECK_PATH, SESSION_CLOSE_KEEP_PATH, SESSION_END_PATH, SessionCloseEnd, SessionEndRequest',
      'from cowork.factory.schemas import SessionCost, TodayTotals',
      'from cowork.factory.session_end import CloseCheck, CloseCheckAsk',
      'models = (SessionCost, TodayTotals, CloseCheck, CloseCheckAsk, AgentsPreferences, SessionEndRequest, SessionCloseEnd)',
      'print(json.dumps([[SESSION_END_PATH, SESSION_CLOSE_CHECK_PATH, SESSION_CLOSE_KEEP_PATH], {model.__name__: list(model.model_fields) for model in models}]))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    const [paths, fields] = JSON.parse(output) as [string[], Record<string, string[]>];
    expect(paths).toEqual([SESSION_END_PATH, SESSION_CLOSE_CHECK_PATH, SESSION_CLOSE_KEEP_PATH]);
    const windowFields: Record<string, readonly string[]> = {
      SessionCost: SESSION_COST_FIELDS,
      TodayTotals: TODAY_TOTALS_FIELDS,
      CloseCheck: CLOSE_CHECK_FIELDS,
      CloseCheckAsk: CLOSE_CHECK_ASK_FIELDS,
      AgentsPreferences: AGENTS_PREFERENCES_FIELDS,
      SessionEndRequest: SESSION_END_REQUEST_FIELDS,
      SessionCloseEnd: SESSION_CLOSE_END_FIELDS,
    };
    expect(Object.keys(fields).sort()).toEqual(Object.keys(windowFields).sort());
    for (const [model, names] of Object.entries(windowFields)) {
      expect([...fields[model]].sort(), model).toEqual([...names].sort());
    }
  }, 30_000);

  /* A renamed route shows every image an Anton agent saved in its checkout
     as one the tab can't show. */
  it.skipIf(!sidecar)('matches the paired sidecar’s worktree file route and its refusal', () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json',
      'from cowork.factory.contract import SESSION_WORKTREE_FILE_PATH, WORKTREE_FILE_NOT_FOUND',
      'print(json.dumps([SESSION_WORKTREE_FILE_PATH, WORKTREE_FILE_NOT_FOUND]))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual([SESSION_WORKTREE_FILE_PATH, WORKTREE_FILE_NOT_FOUND]);
  }, 30_000);

  /* End agent's confirm asks a draft PR ask's question from its draft_pr, and
     words a Linear ask from its linear_kind. The sidecar leaves each off
     every other ask. */
  it.skipIf(!sidecar)("keeps a draft PR ask's push and PR, and what a Linear ask writes, on the paired sidecar's close check", () => {
    const check = {
      session_id: 's1', name: 'build-12', running_turn: false, background_tasks: 0, recurring_crons: 0, pending_wakeups: 0,
      closes_question: false,
      open_asks: [
        { ask_id: 'draft', kind: 'reaches_people', summary: 'Push jdoe/ENG-123-login-flake and open a draft PR on mindsdb/cowork into staging?',
          draft_pr: CHECKED_DRAFT_PR },
        ...LINEAR_WRITE_KINDS.map(kind => ({ ask_id: kind, kind: 'reaches_people', summary: 'Write to Linear', linear_kind: kind }) as const),
        { ask_id: 'a1', kind: 'permission', summary: 'Run npm test?' },
      ],
    } satisfies CloseCheck;
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import sys',
      'from cowork.factory.session_end import CloseCheck',
      'print(CloseCheck.model_validate_json(sys.stdin.read()).model_dump_json())',
    ].join('\n')], { input: JSON.stringify(check), encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual(check);
  }, 30_000);

  /* A Claude Code agent's own AskUserQuestion that the Inbox can't answer,
     its multi-select option label holding ", ", on both close checks. The
     sidecar keeps its questions as its hook does (ask_questions refuses it
     and question_display keeps them, in claude_hook_decisions.py), stores
     it (ask_row), and lists it as End agent's close check does (each
     CloseCheckAsk of read_close_check in session_end.py takes
     hook_question_texts) and as the Done check does (_findings in
     work_item_lifecycle.py). The window reads both through its own parsers,
     and End agent's confirm and the Done dialog word each by its texts, never
     by its summary, the tool's name. */
  it.skipIf(!sidecar)("words a Claude Code question by its texts on both of the paired sidecar's close checks", () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json',
      'from datetime import UTC, datetime',
      'from cowork.factory.ask_answers import hook_question_texts',
      'from cowork.factory.ask_records import Ask, ask_row, draft_pr_of',
      'from cowork.factory.claude_hook_decisions import QUESTION_TOOL, ask_questions, question_display',
      'from cowork.factory.session_end import CloseCheck, CloseCheckAsk',
      'from cowork.factory.work_item_contracts import WorkItem',
      'from cowork.factory.work_item_lifecycle import Check, _findings',
      'checks = {"question": "Which checks run?", "multiSelect": True, "options": [{"label": "Lint, format"}, {"label": "Tests"}]}',
      'parser = {"question": "Which parser?", "options": [{"label": "streaming"}, {"label": "batch"}]}',
      'def stored(ask_id, questions):',
      '    tool_input = {"questions": questions}',
      '    assert ask_questions(tool_input) is None',
      '    ask = Ask(ask_id=ask_id, kind="question", session_id="s1", work_item_id="w1", harness="claude_code", summary=QUESTION_TOOL,',
      '              questions=question_display(tool_input=tool_input), answerable_in=["tab"])',
      '    return ask_row(ask=ask, user_id="u1", project_id="p1", source="hook")',
      'rows = [stored("one", [checks]), stored("two", [parser, checks])]',
      'end = CloseCheck(session_id="s1", name="build-12", running_turn=False, background_tasks=0, recurring_crons=0, pending_wakeups=0,',
      '                 open_asks=[CloseCheckAsk(ask_id=row.ask_id, kind=row.kind, summary=row.summary, draft_pr=draft_pr_of(row=row),',
      '                                          question_texts=hook_question_texts(row=row)) for row in rows])',
      'now = datetime.now(UTC)',
      'item = WorkItem(id="w1", title="Run the checks", project_id="p1", owner_user_id="u1", created_at=now, updated_at=now,',
      '                state="in_progress")',
      'done, _ = _findings([Check(item, rows, [], None, False)], "done", "w1")',
      'print(json.dumps([QUESTION_TOOL, end.model_dump(mode="json"), done.model_dump(mode="json")]))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    const [tool, end, done] = JSON.parse(output) as [string, unknown, unknown];
    expect(tool).toBe(CLAUDE_QUESTION_TOOL);
    const t = sourceTranslator(english);
    for (const asks of [parseSessionCloseCheck(end).open_asks, parseWorkItemCloseCheck(done).open_asks]) {
      expect(asks.map(row => row.question_texts)).toEqual([['Which checks run?'], ['Which parser?', 'Which checks run?']]);
      expect(asks.map(row => closeCheckAskLine(row, t))).toEqual(['Which checks run?', '2 questions']);
    }
  }, 30_000);

  /* A value the window doesn't know reads as no line, no group or no
     harness, so a row loses its words without an error. */
  it.skipIf(!sidecar)('knows every literal the paired sidecar puts on an agent row', () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json',
      'from typing import get_args',
      'from cowork.factory.contract import SessionState',
      'from cowork.factory.session_state import AgentHarness, LineCode, StateGroup, WatchCause, WatchCode, state_group',
      'prompts = [s for s in get_args(SessionState) if s != "needs_you" and state_group(state=s) == "needs_you"]',
      'print(json.dumps([list(get_args(t)) for t in (StateGroup, AgentHarness, WatchCause, WatchCode, LineCode)] + [prompts]))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    const [groups, harnesses, causes, codes, lines, prompts] = JSON.parse(output) as string[][];
    expect([...AGENT_GROUPS].sort()).toEqual(groups.sort());
    expect([...AGENT_HARNESSES].sort()).toEqual(harnesses.sort());
    expect([...WATCH_CAUSES].sort()).toEqual(causes.sort());
    expect([...WATCH_CODES].sort()).toEqual(codes.sort());
    expect([...LINE_CODES].sort()).toEqual(lines.sort());
    /* A prompt the sidecar adds to its needs-you group would put a row under
       Needs you with no line until the side bar learns to name it. */
    expect([...TERMINAL_PROMPTS].sort()).toEqual(prompts.sort());
  }, 30_000);

  /* The window reads records_deleted off each row (inboxModel.ts). A field
     the sidecar renamed or dropped would read as false on every row, so a
     deleted agent would show its time and cost again. */
  it.skipIf(!sidecar)('reads the records-deleted flag the paired sidecar puts on an agent row', () => {
    const field = 'records_deleted' satisfies keyof InboxAgent;
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from cowork.factory.session_state import SessionRow',
      'info = SessionRow.model_fields.get(sys.argv[1])',
      'print(json.dumps(None if info is None else [info.annotation.__name__, info.default]))',
    ].join('\n'), field], { encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual(['bool', false]);
  }, 30_000);

  /* The work item page nests a part's agent under Build off its row's
     part_label (agentGroups in workItemView.ts), and the stage row never
     reads such an agent as Build's (newestAgentOfStep). A field the sidecar
     renamed or dropped would read as null on every row, so each part's agent
     would stand as a Build row of its own and could stand in for Build. */
  it.skipIf(!sidecar)("reads the part label the paired sidecar puts on an agent row", () => {
    const field = 'part_label' satisfies keyof InboxAgent;
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from cowork.factory.schemas import SnapshotSessionRow',
      'print(json.dumps(SnapshotSessionRow.model_json_schema()["properties"].get(sys.argv[1])))',
    ].join('\n'), field], { encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toMatchObject({ anyOf: [{ type: 'string' }, { type: 'null' }], default: null });
  }, 30_000);

  /* An Anton row names the latest page its session wrote off its row's
     latest_page (writtenPage() in agentsLabels.ts). A latest_page the
     sidecar renamed or dropped reads as no page on every row. A page model
     that renamed or dropped page_id or title fails the whole snapshot's read.
     An added field is ignored at runtime, and this test fails on it so that
     AgentLatestPage stays in step. */
  it.skipIf(!sidecar)("reads the latest page the paired sidecar puts on an agent row", () => {
    const field = 'latest_page' satisfies keyof InboxAgent;
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from cowork.factory.schemas import SnapshotSessionRow',
      'schema = SnapshotSessionRow.model_json_schema()',
      'field = schema["properties"].get(sys.argv[1]) or {}',
      'refs = [option["$ref"].rsplit("/", 1)[1] for option in field.get("anyOf", []) if "$ref" in option]',
      'page = schema.get("$defs", {}).get(refs[0], {}) if refs else {}',
      'print(json.dumps([field.get("anyOf"), page.get("properties"), sorted(page.get("required", []))]))',
    ].join('\n'), field], { encoding: 'utf8', timeout: 25_000 });
    const [options, properties, required] = JSON.parse(output) as [unknown[], Record<string, unknown>, string[]];
    expect(options).toContainEqual({ type: 'null' });
    expect(Object.keys(properties).sort()).toEqual([...LATEST_PAGE_FIELDS].sort());
    for (const name of LATEST_PAGE_FIELDS) expect(properties[name], name).toMatchObject({ type: 'string' });
    expect(required).toEqual([...LATEST_PAGE_FIELDS].sort());
  }, 30_000);

  /* Start again on an agent desktop main holds no tab of, as after a
     restart, reads owes_start_line and launch_seq off its row
     (inboxModel.ts). A field the sidecar renamed or dropped would read as no
     owed start line and no launch, so a Codex tab's stopped trust step, or a
     Start again that failed to start, would offer no Start again. */
  it.skipIf(!sidecar)('reads the trust step, owed start line, launch seq and Codex telemetry flag on the paired sidecar’s agent row', () => {
    const fields = ['trust_step', 'owes_start_line', 'launch_seq', 'codex_telemetry_missing'] as const satisfies readonly (keyof InboxAgent)[];
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from cowork.factory.schemas import FactoryState, SnapshotSessionRow',
      'schema = SnapshotSessionRow.model_json_schema()',
      'rows = FactoryState.model_json_schema()["properties"]["sessions"]["items"]["$ref"]',
      'print(json.dumps([[schema["properties"].get(name), name in schema.get("required", [])] for name in sys.argv[1:]] + [rows]))',
    ].join('\n'), ...fields], { encoding: 'utf8', timeout: 25_000 });
    const [[trustStep], [owesStartLine, owedRequired], [launchSeq], [codexTelemetryMissing], rows] = JSON.parse(output);
    expect(codexTelemetryMissing).toMatchObject({ type: 'boolean', default: false });
    expect(trustStep).toMatchObject({ type: 'boolean', default: false });
    expect(owesStartLine).toMatchObject({ type: 'boolean' });
    expect(owedRequired).toBe(true);
    expect(launchSeq).toMatchObject({ anyOf: [{ type: 'integer' }, { type: 'null' }], default: null });
    expect(rows).toBe('#/$defs/SnapshotSessionRow');
  }, 30_000);

  /* The window starts an agent again while its row says plan_restart
     (usePlanRestarts), on the picks it names, which the agent's page shows
     while it restarts. A field the sidecar renamed or dropped, or picks
     dumped in another shape, would read as null on every row, and an agent
     whose plan's approval the sidecar holds would wait with nothing to start
     it again. The dumps are the sidecar's own SnapshotSessionRow's. */
  it.skipIf(!sidecar)("reads the plan restart the paired sidecar puts on an agent row", () => {
    const field = 'plan_restart' satisfies keyof InboxAgent;
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from cowork.factory.ask_records import PlanRestart',
      'from cowork.factory.schemas import SnapshotSessionRow',
      'schema = SnapshotSessionRow.model_json_schema()',
      'field = schema["properties"].get(sys.argv[1])',
      'restart = PlanRestart(effort="xhigh", ultracode=True).model_dump(mode="json")',
      'print(json.dumps([field is not None and field.get("default", "missing") is None, sys.argv[1] in schema.get("required", []),',
      '                  sorted(PlanRestart.model_fields), restart]))',
    ].join('\n'), field], { encoding: 'utf8', timeout: 25_000 });
    const [defaultsToNull, required, fields, restart] = JSON.parse(output);
    expect([defaultsToNull, required, fields]).toEqual([true, false, ['effort', 'ultracode']]);
    const [held, free, older] = parseInboxSnapshot(snapshot({
      sessions: [agent('s1', null, { plan_restart: restart }), agent('s2', null, { plan_restart: null }), agent('s3', null)],
    })).sessions;
    expect([held.plan_restart, free.plan_restart, older.plan_restart]).toEqual([{ effort: 'xhigh', ultracode: true }, null, null]);
    expect(parsePlanRestart(restart)).toEqual({ effort: 'xhigh', ultracode: true });
  }, 30_000);

  /* The sidecar stops the agent at the plan's PostToolUse with its own
     restart line (restart_stop in cowork-server's
     cowork/factory/claude_hook_decisions.py), which Claude Code shows in the
     Terminal, and the agent's page shows the window's line for the same
     picks (planRestartingLine in agentPage.ts) under the agent's title from
     the Inbox's `agents` map. In English the two must read the same. */
  it.skipIf(!sidecar)("words the restart line as the paired sidecar's stop does, in English", () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json',
      'from cowork.factory.ask_records import PlanRestart',
      'from cowork.factory.claude_hook_decisions import restart_stop',
      'print(json.dumps([restart_stop(flow_agent="build", restart=PlanRestart(effort="high", ultracode=u)).body()',
      '                  for u in (False, True)]))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    const [off, on] = JSON.parse(output) as [{ stopReason: string }, { stopReason: string }];
    const t = sourceTranslator(english);
    expect(off.stopReason).toBe(planRestartingLine(t, inboxWords.agents.build, { effort: 'high', ultracode: false }));
    expect(on.stopReason).toBe(planRestartingLine(t, inboxWords.agents.build, { effort: 'high', ultracode: true }));
    expect(off.stopReason).toBe('Restarting Build on effort high with Ultracode off.');
  }, 30_000);

  /* Start again with no tab of the agent reads the row's action, state and
     group (stoppedStartAgain() in inboxModel.ts) and sends one of the
     relaunch intents. A trust step desktop main opened in place of a resume
     leaves the row Stopped with action `resume` and trust_step, and owes no
     start line (SnapshotSessionRow.owes_start_line in cowork-server's
     cowork/factory/schemas.py). A renamed action, a Stopped or Failed state
     in another group, or an intent the sidecar dropped would offer no Start
     again, or one the relaunch refuses with 422. */
  it.skipIf(!sidecar)("reads the action, the groups and the intents of the paired sidecar's Start again with no tab", () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json',
      'from typing import get_args',
      'from cowork.factory.contract import RelaunchIntent',
      'from cowork.factory.session_state import ActionCode, state_group',
      'print(json.dumps([list(get_args(ActionCode)), [state_group(state=s) for s in ("stopped", "failed")], list(get_args(RelaunchIntent))]))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    const [actions, groups, intents] = JSON.parse(output) as [string[], string[], string[]];
    expect(actions).toContain('resume');
    expect(groups).toEqual(['stopped', 'stopped']);
    expect(intents).toEqual(expect.arrayContaining([...START_AGAIN_INTENTS]));
    const row = { harness: 'codex_tab', state: 'stopped', group: 'stopped', action_code: 'resume', trust_step: true, launch_seq: 41 } as const;
    const [inPlace, owed] = parseInboxSnapshot(snapshot({
      sessions: [agent('s1', null, { ...row, owes_start_line: false }), agent('s2', null, { ...row, owes_start_line: true })],
    })).sessions;
    expect([stoppedStartAgain(inPlace), stoppedStartAgain(owed)]).toEqual([
      { launchSeq: 41, intent: 'resume' }, { launchSeq: 41, intent: 'start_again' },
    ]);
  }, 30_000);

  /* A usage limit's reset time rides on line_args.until, and the folder a
     Claude Code agent waits to trust on trust_folder, more_folders and
     answerable_any, which the sidecar leaves out when it names none. A
     folder inside a repository carries the checkout's path and its name. A
     field the window doesn't read, or an until it can't parse, drops the
     time from the row's line without an error. */
  it.skipIf(!sidecar)("reads the paired sidecar's line arguments, a usage limit's reset time and a trust wait's folder included", () => {
    const folder = {
      kind: 'extra_folder', target: '/Users/me/code/cowork/docs', name: 'docs', folder: '/Users/me/code/cowork/docs', library: false, working: false,
      answerable: false, inside: '/Users/me/code/cowork', inside_name: 'mindsdb/cowork',
    } satisfies ClaudeTrustWaitFolder;
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from datetime import UTC, datetime',
      'from cowork.factory.contract import ClaudeTrustWaitFolder',
      'from cowork.factory.session_state import LineArguments',
      'folder = ClaudeTrustWaitFolder.model_validate(json.load(sys.stdin))',
      'print(json.dumps([LineArguments(until=datetime(2026, 12, 1, 15, tzinfo=UTC)).model_dump(mode="json"),',
      '                  LineArguments(trust_folder=folder, more_folders=2, answerable_any=True).model_dump(mode="json")]))',
    ].join('\n')], { input: JSON.stringify(folder), encoding: 'utf8', timeout: 25_000 });
    const [limit, waiting] = JSON.parse(output) as [Partial<LineArgs>, Partial<LineArgs>];
    const windowFields: Record<keyof LineArgs, true> = {
      exit_code: true, background_tasks: true, recurring_crons: true, reason: true, until: true, cause: true, trust_folder: true, more_folders: true,
      answerable_any: true,
    };
    expect([...new Set([...Object.keys(limit), ...Object.keys(waiting)])].sort()).toEqual(Object.keys(windowFields).sort());
    const [limited, trusting] = parseInboxSnapshot(snapshot({ sessions: [
      agent('s1', null, { state: 'limit_reached', line_code: 'limit_reached', line_args: limit as LineArgs }),
      agent('s2', null, { state: 'waiting_on_trust', line_code: 'waiting_on_trust', line_args: waiting as LineArgs }),
    ] })).sessions;
    expect(limited.line_args.until === null ? null : Date.parse(limited.line_args.until)).toBe(Date.UTC(2026, 11, 1, 15));
    expect([limited.line_args.trust_folder, limited.line_args.more_folders, limited.line_args.answerable_any]).toEqual([null, 0, false]);
    expect([trusting.line_args.trust_folder, trusting.line_args.more_folders, trusting.line_args.answerable_any]).toEqual([folder, 2, true]);
  }, 30_000);

  it.skipIf(!sidecar)("knows every cause the paired sidecar gives a wrap-up that didn't finish", () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, typing',
      'from cowork.factory.session_state import WrapUpCause',
      'print(json.dumps(sorted(typing.get_args(WrapUpCause))))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual([...WRAP_UP_CAUSES].sort());
  }, 30_000);
});

/* The fields of the Chat's sidecar models the window reads, as its types
   declare them. The `satisfies` clause refuses a name the type lacks, and the
   type test below refuses a list that misses one of the type's names. The
   sidecar's models hold more fields than the Chat reads. */
const SESSION_EVENTS_PAGE_FIELDS = ['items', 'as_of_seq', 'epoch', 'more'] as const satisfies readonly (keyof SessionEventsPage)[];
const SESSION_EVENT_FIELDS = [
  'seq', 'at', 'session_id', 'harness', 'source', 'prompt_id', 'partial_fields', 'kind', 'data',
] as const satisfies readonly (keyof SessionEvent)[];
const PROMPT_SPAN_FIELDS = ['start', 'end', 'origin'] as const satisfies readonly (keyof PromptSpan)[];
const TURN_STARTED_FIELDS = ['turn_index', 'opened_by', 'prompt', 'spans', 'command'] as const satisfies readonly (keyof TurnStartedData)[];
const TOOL_USED_FIELDS = [
  'tool_name', 'tool_use_id', 'turn_index', 'success', 'input', 'output', 'from_agent', 'measurement_source',
] as const satisfies readonly (keyof ToolUsedData)[];
const TURN_ENDED_FIELDS = ['turn_index', 'reason', 'reply', 'historical', 'phantom', 'restored'] as const satisfies readonly (keyof TurnEndedData)[];
const COMPACTED_FIELDS = ['trigger'] as const satisfies readonly (keyof CompactedData)[];
const CONVERSATION_STARTED_FIELDS = ['opened_by'] as const satisfies readonly (keyof ConversationStartedData)[];
const SESSION_EVENT_CUT_FIELDS = ['prompt', 'reply', 'input', 'output'] as const satisfies readonly SessionEventCutField[];

/* An agent's Chat reads cowork-server's SESSION_EVENTS_PATH, whose route
   answers a SessionEventsPage (cowork/factory/event_stream.py), and the stream's
   frames, whose bodies event_stream.frame_body builds from a FactoryEventRow
   (models.py) holding one of events.py's data models. A field renamed on one
   side reads as a malformed page, so the Chat shows its load failure. A value
   the window doesn't know, an opener or a span origin, does the same. */
describe("the Chat's session events contract with the sidecar", () => {
  /* Checked by `npm run typecheck:test`; the assertions do nothing at run time. */
  it("lists every field of the window's Chat types", () => {
    expectTypeOf<(typeof SESSION_EVENTS_PAGE_FIELDS)[number]>().toEqualTypeOf<keyof SessionEventsPage>();
    expectTypeOf<(typeof SESSION_EVENT_FIELDS)[number]>().toEqualTypeOf<keyof SessionEvent>();
    expectTypeOf<(typeof PROMPT_SPAN_FIELDS)[number]>().toEqualTypeOf<keyof PromptSpan>();
    expectTypeOf<(typeof TURN_STARTED_FIELDS)[number]>().toEqualTypeOf<keyof TurnStartedData>();
    expectTypeOf<(typeof TOOL_USED_FIELDS)[number]>().toEqualTypeOf<keyof ToolUsedData>();
    expectTypeOf<(typeof TURN_ENDED_FIELDS)[number]>().toEqualTypeOf<keyof TurnEndedData>();
    expectTypeOf<(typeof COMPACTED_FIELDS)[number]>().toEqualTypeOf<keyof CompactedData>();
    expectTypeOf<(typeof CONVERSATION_STARTED_FIELDS)[number]>().toEqualTypeOf<keyof ConversationStartedData>();
    expectTypeOf<(typeof SESSION_EVENT_CUT_FIELDS)[number]>().toEqualTypeOf<SessionEventCutField>();
  });

  const sidecar = process.env.FACTORY_SIDECAR_CHECKOUT;
  it.skipIf(!sidecar)("matches the paired sidecar's events route, its page and event fields, its openers, its span origins and its cut fields", () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json',
      'from typing import get_args',
      'from cowork.factory import contract, events',
      'from cowork.factory.event_stream import _CUT_FIELDS',
      'from cowork.factory.launch_routes import FACTORY_PREFIX',
      'from cowork.factory.measurement_contracts import EventSource, TurnOpener',
      'from cowork.factory.models import FactoryEventRow',
      'from cowork.factory.router import router',
      '# The page model, as the route declares it: its response model, or the model its 200 answer documents.',
      'page = next(route.response_model or route.responses[200]["model"] for route in router.routes',
      '            if FACTORY_PREFIX + route.path == contract.SESSION_EVENTS_PATH and "GET" in route.methods)',
      'models = (events.PromptSpan, events.TurnStartedData, events.ToolUsedData, events.TurnEndedData, events.CompactedData,',
      '          events.ConversationStartedData, FactoryEventRow)',
      'print(json.dumps([',
      '    [contract.SESSION_EVENTS_PATH, contract.SESSION_EVENTS_DEFAULT_LIMIT, contract.SESSION_EVENTS_MAX_LIMIT,',
      '     list(contract.SESSION_EVENT_KINDS)],',
      '    list(page.model_fields), {model.__name__: list(model.model_fields) for model in models},',
      '    list(get_args(TurnOpener)), list(get_args(events.PromptSpan.model_fields["origin"].annotation)),',
      '    sorted({field for fields in _CUT_FIELDS.values() for field in fields}), sorted(_CUT_FIELDS), list(get_args(EventSource)),',
      ']))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    const [constants, pageFields, fields, openers, origins, cutFields, cutKinds, sources] =
      JSON.parse(output) as [unknown[], string[], Record<string, string[]>, string[], string[], string[], string[], string[]];
    expect(constants).toEqual([SESSION_EVENTS_PATH, SESSION_EVENTS_DEFAULT_LIMIT, SESSION_EVENTS_MAX_LIMIT, [...SESSION_EVENT_KINDS]]);
    expect([...pageFields].sort()).toEqual([...SESSION_EVENTS_PAGE_FIELDS].sort());
    const windowFields: Record<string, readonly string[]> = {
      PromptSpan: PROMPT_SPAN_FIELDS,
      TurnStartedData: TURN_STARTED_FIELDS,
      ToolUsedData: TOOL_USED_FIELDS,
      TurnEndedData: TURN_ENDED_FIELDS,
      CompactedData: COMPACTED_FIELDS,
      ConversationStartedData: CONVERSATION_STARTED_FIELDS,
      FactoryEventRow: SESSION_EVENT_FIELDS,
    };
    for (const [model, names] of Object.entries(windowFields)) {
      expect(fields[model], model).toEqual(expect.arrayContaining([...names]));
    }
    expect(openers).toEqual([...TURN_OPENERS]);
    expect(origins).toEqual([...PROMPT_SPAN_ORIGINS]);
    expect(cutFields).toEqual([...SESSION_EVENT_CUT_FIELDS].sort());
    expect(cutKinds).toEqual(['tool.used', 'turn.ended', 'turn.started']);
    /* The Chat drops an otel step that a hook step of the same tool_use_id already shows. */
    expect(sources).toEqual(expect.arrayContaining(['hook', 'otel']));
  }, 30_000);

  /* The window parses the bodies the sidecar itself builds, each kind's
     left-out flags and command included. */
  it.skipIf(!sidecar)("reads a page of the paired sidecar's own event bodies", () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'from datetime import UTC, datetime',
      'from cowork.factory import events',
      'from cowork.factory.event_stream import SessionEventsPage, frame_body',
      'from cowork.factory.models import FactoryEventRow',
      'at = datetime(2026, 12, 12, 15, tzinfo=UTC)',
      'def row(seq, kind, data, source="hook", partial=None):',
      '    return FactoryEventRow(seq=seq, event_id=f"e{seq}", schema_version=1, kind=kind, at=at, received_at=at, user_id="u",',
      '                           project_id="p", session_id="s1", harness="claude_code", source=source, prompt_id=None,',
      '                           data=data.model_dump(mode="json"), partial_fields=partial)',
      'rows = [',
      '    row(1, "conversation.started", events.ConversationStartedData(opened_by="startup")),',
      '    row(2, "turn.started", events.TurnStartedData(turn_index=1, opened_by="user", prompt="Fix the flake",',
      '        spans=[events.PromptSpan(start=0, end=13, origin="tray_fence")]), partial=["prompt"]),',
      '    row(3, "tool.used", events.ToolUsedData(tool_name="Bash", tool_use_id="t1", success=True, input={"command": "ls"},',
      '        output="a.txt", from_agent=True), partial=["output"]),',
      '    row(4, "tool.used", events.ToolUsedData(tool_name="Bash", tool_use_id=None, turn_index=1, success=True,',
      '        measurement_source="otel"), source="otel"),',
      '    row(5, "compacted", events.CompactedData(trigger="auto")),',
      '    row(6, "turn.ended", events.TurnEndedData(turn_index=1, reason="stop", reply="Fixed.", phantom=True), partial=[]),',
      '    row(7, "turn.started", events.TurnStartedData(turn_index=2, opened_by="wrap_up", command="compact")),',
      ']',
      'print(SessionEventsPage(items=[frame_body(row=r) for r in rows], as_of_seq=9, epoch=2, more=False).model_dump_json())',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    const envelope = { at: '2026-12-12T15:00:00Z', session_id: 's1', harness: 'claude_code', source: 'hook', prompt_id: null, partial_fields: [] };
    expect(parseSessionEventsPage(JSON.parse(output))).toEqual({
      as_of_seq: 9, epoch: 2, more: false, items: [
        { ...envelope, seq: 1, kind: 'conversation.started', data: { opened_by: 'startup' } },
        { ...envelope, seq: 2, kind: 'turn.started', partial_fields: ['prompt'], data: {
          turn_index: 1, opened_by: 'user', prompt: 'Fix the flake', spans: [{ start: 0, end: 13, origin: 'tray_fence' }], command: null,
        } },
        { ...envelope, seq: 3, kind: 'tool.used', partial_fields: ['output'], data: {
          tool_name: 'Bash', tool_use_id: 't1', turn_index: null, success: true, input: { command: 'ls' }, output: 'a.txt', from_agent: true,
          measurement_source: null,
        } },
        { ...envelope, seq: 4, kind: 'tool.used', source: 'otel', data: {
          tool_name: 'Bash', tool_use_id: null, turn_index: 1, success: true, input: null, output: null, from_agent: false, measurement_source: 'otel',
        } },
        { ...envelope, seq: 5, kind: 'compacted', data: { trigger: 'auto' } },
        { ...envelope, seq: 6, kind: 'turn.ended', data: {
          turn_index: 1, reason: 'stop', reply: 'Fixed.', historical: false, phantom: true, restored: false,
        } },
        { ...envelope, seq: 7, kind: 'turn.started', data: { turn_index: 2, opened_by: 'wrap_up', prompt: null, spans: [], command: 'compact' } },
      ],
    });
  }, 30_000);
});

/* The fields of the Chat composer's picks, as the window's types declare
   them. The `satisfies` clause refuses a name the type lacks, and the type
   test below refuses a list that misses one of the type's names. */
const SESSION_PICKS_WRITE_FIELDS = ['model', 'effort', 'ultracode'] as const satisfies readonly (keyof SessionPicksWrite)[];
const SESSION_PICKS_FIELDS = ['model', 'effort', 'ultracode'] as const satisfies readonly (keyof SessionPicks)[];

/* An agent's Chat composer PUTs its picks to cowork-server's
   SESSION_PICKS_PATH as a SessionPicksWrite, which forbids a field it
   doesn't name, and reads the SessionPicks it answers
   (cowork/factory/schemas.py). A field renamed on either side reads as
   a failed save, a renamed lock detail reads as a failed save in place of
   the locked line, and a renamed effort detail reads as a refused pick in
   place of the line that asks for an effort. The write's efforts are the
   levels the composer offers a running Claude Code agent. */
describe("the Chat composer's picks contract with the sidecar", () => {
  /* Checked by `npm run typecheck:test`; the assertions do nothing at run time. */
  it("lists every field of the window's picks types", () => {
    expectTypeOf<(typeof SESSION_PICKS_WRITE_FIELDS)[number]>().toEqualTypeOf<keyof SessionPicksWrite>();
    expectTypeOf<(typeof SESSION_PICKS_FIELDS)[number]>().toEqualTypeOf<keyof SessionPicks>();
  });

  const sidecar = process.env.FACTORY_SIDECAR_CHECKOUT;
  it.skipIf(!sidecar)("matches the paired sidecar's picks route, its body and answer fields, its refusals, its lock and effort details, and its efforts", () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json',
      'import typing',
      'from cowork.factory import contract',
      'from cowork.factory.launch_routes import FACTORY_PREFIX',
      'from cowork.factory.router import router',
      'route = next(route for route in router.routes',
      '             if FACTORY_PREFIX + route.path == contract.SESSION_PICKS_PATH and "PUT" in route.methods)',
      'bodies = [param.field_info.annotation for param in route.dependant.body_params]',
      'efforts = [level for arg in typing.get_args(bodies[0].model_fields["effort"].annotation) for level in typing.get_args(arg)]',
      'print(json.dumps([',
      '    [contract.SESSION_PICKS_PATH, contract.SESSION_PICKS_LOCKED, contract.SESSION_PICKS_EFFORT_REQUIRED],',
      '    [list(body.model_fields) for body in bodies], [body.model_config.get("extra") for body in bodies],',
      '    list(route.response_model.model_fields), sorted(str(code) for code in route.responses), efforts,',
      ']))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    const [constants, bodyFields, extras, answerFields, refusals, efforts] =
      JSON.parse(output) as [string[], string[][], unknown[], string[], string[], string[]];
    expect(constants).toEqual([SESSION_PICKS_PATH, SESSION_PICKS_LOCKED, SESSION_PICKS_EFFORT_REQUIRED]);
    expect(bodyFields.map(fields => [...fields].sort())).toEqual([[...SESSION_PICKS_WRITE_FIELDS].sort()]);
    expect(extras).toEqual(['forbid']);
    expect([...answerFields].sort()).toEqual([...SESSION_PICKS_FIELDS].sort());
    expect(refusals).toEqual(['401', '403', '404', '409', '422']);
    expect(efforts).toEqual([...CLAUDE_EFFORT_LEVELS]);
  }, 30_000);
});

const searchSidecar = process.env.FACTORY_SIDECAR_CHECKOUT;
const searchTimestamp = '2026-11-26T12:00:00Z';

const searchProject = { project_id: 'p1', project_name: 'Auth' };
const searchHits = [
  { ...searchProject, type: 'work_item', id: '00000031-0000-4000-8000-000000000031', title: 'Fix the login flake', item_type: 'work_item',
    state: 'in_progress', work_kind: 'small_fix', flow_step: 'review', agent_step: 'ux', agent_step_label: 'Design',
    needs_you: true, running: false, created_at: searchTimestamp, updated_at: searchTimestamp, snoozed_until: null },
  { ...searchProject, type: 'agent', id: 'session-12', title: 'start-12', work_item_title: 'Fix the login flake',
    harness: 'claude_code', launch_mode: 'own_login', model: 'opus', effort: 'high', state: 'working', group: 'working' },
  { ...searchProject, type: 'page', id: 'pg_12', title: 'Login flake findings', kind: 'findings', writer: 'build', writer_name: 'Build 2', writer_is_user: false,
    work_item_title: 'Fix the login flake' },
  { ...searchProject, type: 'page', id: 'pg_13', title: 'login.png', kind: 'image', path: 'screens/login.png',
    writer: null, writer_name: null, writer_is_user: false, work_item_title: null },
  { ...searchProject, type: 'message', id: 'mail_12', title: 'Login flake fixture', sender_id: 'session-12',
    sender_name: 'start-12', recipient_name: 'user', recipient_fallback: null, work_item_title: 'Fix the login flake',
    created_at: searchTimestamp },
] satisfies FactorySearchHit[];

it.skipIf(!searchSidecar)('can open all four search result shapes from the paired sidecar', () => {
  const script = `
import json, sys
from cowork.factory.search import FACTORY_SEARCH_PATH, SEARCH_BLOCKING_ASK_KINDS, FactorySearchResponse
response = FactorySearchResponse.model_validate_json(sys.stdin.read())
variants = []
for hit in response.results:
    for name, schema in type(hit).model_json_schema()["properties"].items():
        for choice in schema.get("anyOf", [schema]):
            for value in choice.get("enum", []):
                variants.append(hit.model_copy(update={name: value}).model_dump(mode="json"))
print(json.dumps({"path": FACTORY_SEARCH_PATH, "response": response.model_dump(mode="json"),
                  "variants": variants, "blockingAskKinds": sorted(SEARCH_BLOCKING_ASK_KINDS)}))
`;
  const contract = JSON.parse(execFileSync('uv', [
    'run', '--locked', '--inexact', '--directory', searchSidecar!, 'python', '-c', script,
  ], { encoding: 'utf8', input: JSON.stringify({ results: searchHits }) }));
  expect(contract.path).toBe(FACTORY_SEARCH_PATH);
  expect([...new Set(searchHits.map(hit => hit.type))]).toEqual(FACTORY_SEARCH_TYPES);
  expect(contract.blockingAskKinds).toEqual([...BLOCKING_ASK_KINDS].sort());
  const { results } = parseFactorySearchResponse(contract.response);
  expect(results).toEqual(searchHits);
  expect(parseFactorySearchResponse({ results: contract.variants }).results).toEqual(contract.variants);
  const open = vi.fn();
  for (const hit of results) openFactorySearchResult(hit, open);
  expect(open.mock.calls.map(([route]) => route)).toEqual([
    { kind: 'workItem', id: '00000031-0000-4000-8000-000000000031', title: 'Fix the login flake', workKind: 'small_fix' },
    { kind: 'agent', id: 'session-12' },
    { kind: 'page', id: 'pg_12', title: 'Login flake findings' }, { kind: 'page', id: 'pg_13', title: 'login.png' },
    { kind: 'agent', id: 'session-12' },
  ]);
}, 30_000);

describe('work item findings sync', () => {
  const destination = {
    owner_user_id: 'owner', project_id: 'project', work_item_id: '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f',
    page_id: 'pg_0123456789abcdef0123456789abcdef',
    issue_id: 'issue', workspace_id: 'workspace', viewer_id: 'viewer', connection: 'linear', team: 'ENG', ticket: 'ENG-42',
    ticket_url: 'https://linear.app/example/issue/ENG-42',
  } satisfies Required<FindingsSyncTarget>;
  const state = {
    page_id: destination.page_id, state: 'conflict', destination, document_url: 'https://linear.app/example/document/findings',
    error: null, last_synced_at: '2026-12-22T14:00:00Z', common_version: 2, conflict_version: 4,
  } satisfies Required<FindingsSyncState>;
  const consent = { enabled: true, destination } satisfies Required<FindingsSyncConsent>;
  const resolution = { action: 'discard', destination, common_version: 2, conflict_version: 4 } satisfies Required<FindingsSyncResolution>;
  const routes = [
    `GET ${WORK_ITEM_FINDINGS_SYNC_PATH}`, `PUT ${WORK_ITEM_FINDINGS_SYNC_PATH}`,
    `POST ${WORK_ITEM_FINDINGS_RETRY_PATH}`, `POST ${WORK_ITEM_FINDINGS_RESOLVE_PATH}`,
  ].sort();

  it('authorizes the four findings routes for the signed-in window', () => {
    expect(FACTORY_API_MARKERS).toContain('work-item-findings-document');
    expect(FACTORY_SIGNED_IN_ROUTES.filter(r => r.path.includes('/findings-sync') && !r.mainOnly)
      .map(r => `${r.method} ${r.path}`).sort()).toEqual(routes);
  });

  it.skipIf(!process.env.FACTORY_SIDECAR_CHECKOUT)('exchanges status, consent and conflict resolutions with the paired sidecar', () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', process.env.FACTORY_SIDECAR_CHECKOUT!, 'python', '-c', [
      'import json, sys, typing',
      'from cowork.factory.findings_sync import SyncState',
      'from cowork.factory.findings_sync_routes import Consent, Resolution',
      'from cowork.factory.router import router',
      'samples = json.load(sys.stdin)',
      'parsed = [model.model_validate(sample).model_dump(mode="json") for model, sample in zip((SyncState, Consent, Resolution), samples)]',
      'routes = sorted(f"{method} /api/v1/factory{r.path}" for r in router.routes if "/findings-sync" in r.path',
      '                and r.response_model is SyncState for method in r.methods)',
      'print(json.dumps([routes, typing.get_args(SyncState.model_fields["state"].annotation),',
      '                  typing.get_args(Resolution.model_fields["action"].annotation), parsed]))',
    ].join('\n')], { input: JSON.stringify([state, consent, resolution]), encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual([routes, FINDINGS_SYNC_STATES, ['apply', 'discard'], [state, consent, resolution]]);
  }, 30_000);
});

describe("the work item page's reads and its next-agent route", () => {
  it("names the work item page's routes, which the window fills with workItemPath", () => {
    expect(WORK_ITEM_EVENTS_PATH).toBe('/api/v1/factory/work-items/{work_item_id}/events');
    expect(WORK_ITEM_NEXT_AGENT_PATH).toBe('/api/v1/factory/work-items/{work_item_id}/next-agent');
    expect(WORK_ITEM_GATE_PATH).toBe('/api/v1/factory/work-items/{work_item_id}/gate');
  });

  it('names the fields of the events page and of the next-agent request and answers', () => {
    expectTypeOf<keyof WorkItemEventsPage>().toEqualTypeOf<'items' | 'as_of_seq' | 'epoch' | 'more'>();
    expectTypeOf<keyof WorkItemEvent>().toEqualTypeOf<
      'seq' | 'kind' | 'at' | 'session_id' | 'work_item_id' | 'harness' | 'source' | 'user_id' | 'data'>();
    expectTypeOf<keyof NextAgentRequest>().toEqualTypeOf<'flow_agent' | 'denied_draft_pr'>();
    expectTypeOf<keyof NextAgentReceipt>().toEqualTypeOf<'ask_id'>();
    expectTypeOf<keyof NextAgentRefusal>().toEqualTypeOf<'error' | 'ask_id'>();
    expect(NEXT_AGENT_REFUSALS).toEqual([
      'not_open', 'invalid_agent', 'wrong_agent', 'ask_open', 'redo_session_unavailable', 'go_pending', 'agent_running',
      'sign_off_required', 'draft_pr_due', 'linear_ticket_due', 'skill_stop_due',
    ]);
    expect(WORK_ITEM_EVENTS_MAX_LIMIT).toBe(500);
    expect(WORK_ITEM_EVENTS_LEFT_OUT).toEqual([
      'usage.request', 'turn.started', 'turn.ended', 'tool.used', 'compacted', 'conversation.started',
    ]);
  });

  it.skipIf(!process.env.FACTORY_SIDECAR_CHECKOUT)("matches the paired sidecar's events route, page size and page fields", () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', process.env.FACTORY_SIDECAR_CHECKOUT!, 'python', '-c', [
      'import json',
      'from cowork.factory import contract, schemas',
      'print(json.dumps({"path": contract.WORK_ITEM_EVENTS_PATH, "max": contract.WORK_ITEM_EVENTS_MAX_LIMIT,',
      '                  "page": sorted(schemas.WorkItemEventsPage.model_fields)}))',
    ].join('\n')], { encoding: 'utf8' });
    expect(JSON.parse(output)).toEqual({ path: WORK_ITEM_EVENTS_PATH, max: WORK_ITEM_EVENTS_MAX_LIMIT, page: ['as_of_seq', 'epoch', 'items', 'more'] });
  }, 30_000);

  /* The page parses each item as a WorkItemEvent, so a frame body that the
     stream's serializer adds a field to, or renames one in, shows here. The
     row carries every column the store writes, and the body is the frame as
     the route's response model serializes it. */
  it.skipIf(!process.env.FACTORY_SIDECAR_CHECKOUT)("reads an event as the paired sidecar's events route serves it, minus the kinds it leaves out", () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', process.env.FACTORY_SIDECAR_CHECKOUT!, 'python', '-c', [
      'import json',
      'from datetime import datetime, timezone',
      'from cowork.factory.event_stream import frame_body',
      'from cowork.factory.models import FactoryEventRow',
      'from cowork.factory.records import SCHEMA_VERSION',
      'from cowork.factory.work_item_events import WORK_ITEM_EVENTS_LEFT_OUT',
      'row = FactoryEventRow(seq=7, event_id="e7", schema_version=SCHEMA_VERSION, user_id="owner", project_id="p1", kind="stopped",',
      '                      source="launcher", at=datetime(2026, 12, 13, 10, 0, tzinfo=timezone.utc),',
      '                      received_at=datetime(2026, 12, 13, 10, 0, 1, tzinfo=timezone.utc), session_id="build-1",',
      '                      harness="claude_code", work_item_id="3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f", data={"how": "now"})',
      'print(json.dumps({"body": frame_body(row=row).model_dump(mode="json"), "left_out": list(WORK_ITEM_EVENTS_LEFT_OUT)}))',
    ].join('\n')], { encoding: 'utf8' });
    const { body, left_out: leftOut } = JSON.parse(output) as { body: Record<string, unknown>; left_out: string[] };
    const fields: readonly (keyof WorkItemEvent)[] = ['seq', 'kind', 'at', 'session_id', 'work_item_id', 'harness', 'source', 'user_id', 'data'];
    expect(fields.filter(field => !(field in body))).toEqual([]);
    expect(body).toMatchObject({
      seq: 7, kind: 'stopped', at: '2026-12-13T10:00:00Z', session_id: 'build-1', work_item_id: '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f',
      harness: 'claude_code', source: 'launcher', data: { how: 'now' },
    });
    expect(leftOut).toEqual([...WORK_ITEM_EVENTS_LEFT_OUT]);
  }, 30_000);

  /* The sidecar types NextAgentRefusal.error as its NextAgentRefusalCode
     Literal, and NextAgentRefused gives each code its status. */
  it.skipIf(!process.env.FACTORY_SIDECAR_CHECKOUT)("matches the paired sidecar's next-agent route, request, answer and refusals", () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', process.env.FACTORY_SIDECAR_CHECKOUT!, 'python', '-c', [
      'import json, typing',
      'from cowork.factory import contract',
      'from cowork.factory.schemas import DeniedDraftPr',
      'from cowork.factory.handoff_answers import DeniedDraftPrRequest, NextAgentAnswer, NextAgentRefusal, NextAgentRefused, NextAgentRequest',
      'from cowork.factory.next_agent_routes import router',
      'routes = [route for route in router.routes if getattr(route, "path", None) == "/work-items/{work_item_id}/next-agent"]',
      'codes = list(typing.get_args(contract.NextAgentRefusalCode))',
      'print(json.dumps({',
      '  "denial": sorted(DeniedDraftPr.model_fields), "choice": sorted(DeniedDraftPrRequest.model_fields),',
      '  "request": sorted(NextAgentRequest.model_fields), "extra": NextAgentRequest.model_config.get("extra"),',
      '  "flow_agents": list(typing.get_args(NextAgentRequest.model_fields["flow_agent"].annotation)),',
      '  "answer": sorted(NextAgentAnswer.model_fields), "refusal": sorted(NextAgentRefusal.model_fields),',
      '  "error": NextAgentRefusal.model_fields["error"].annotation == contract.NextAgentRefusalCode,',
      '  "routes": [[sorted(route.methods), route.status_code] for route in routes],',
      '  "statuses": {code: NextAgentRefused(code).status_code for code in codes},',
      '}))',
    ].join('\n')], { encoding: 'utf8' });
    const contract = JSON.parse(output) as {
      request: string[]; extra: string; flow_agents: string[]; answer: string[]; refusal: string[]; error: boolean; routes: unknown[];
      statuses: Record<string, number>;
    };
    expect(contract).toMatchObject({
      denial: ['ask_id', 'opened_seq', 'session_id'], choice: ['ask_id', 'note', 'opened_seq'],
      request: ['denied_draft_pr', 'flow_agent'], extra: 'forbid', flow_agents: [...FLOW_AGENTS], answer: ['ask_id'], refusal: ['ask_id', 'error'],
      error: true, routes: [[['POST'], 201]],
    });
    /* The router's own paths leave out the /api/v1/factory prefix that FACTORY_WORK_ITEMS_PATH carries. */
    expect(WORK_ITEM_NEXT_AGENT_PATH).toBe('/api/v1/factory/work-items/{work_item_id}/next-agent');
    expect(Object.keys(contract.statuses)).toEqual([...NEXT_AGENT_REFUSALS]);
    expect(Object.entries(contract.statuses).filter(([, status]) => status !== 409)).toEqual([['invalid_agent', 422]]);
  }, 30_000);

  /* A Linear card approves exactly what it shows, so the window reads back
     every value of each card the sidecar builds: with and without the team's
     name, the approved text and the mark that an edit replaces the User
     story, which the sidecar leaves out when it has none, and with each kind
     of change. */
  it.skipIf(!process.env.FACTORY_SIDECAR_CHECKOUT)("reads every Linear write preview from the paired sidecar", () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', process.env.FACTORY_SIDECAR_CHECKOUT!, 'python', '-c', [
      'import json',
      'from cowork.factory.linear_contracts import (LinearDraft, LinearPart, LinearPartsCard, LinearRelationChange, LinearTextChange,',
      '                                             LinearTicketCard, LinearUpdateCard)',
      'draft = dict(title="Fix the sync", description="Keep the cursor")',
      'parts = [LinearPart(label="a", title="Retry", description="At most three times")]',
      'changes = [LinearTextChange(label="status", before="Todo", after="In Review"),',
      '           LinearTextChange(label="description", before="Keep the cursor", after=""),',
      '           LinearRelationChange(action="add", type="blocks", left="SYS-12", right="SYS-13"),',
      '           LinearRelationChange(action="remove", type="related", left="SYS-12", right="SYS-14")]',
      'cards = [card for team in (dict(team="SYS"), dict(team="SYS", team_name="Systems")) for card in (',
      '    LinearTicketCard(**team, priority=1, **draft),',
      '    LinearTicketCard(**team, priority=1, **draft, story_version=3, replaces_story=True),',
      '    LinearTicketCard(**team, priority=1, **draft, published=LinearDraft(title="Fix the sync job", description="")),',
      '    LinearPartsCard(**team, priority=1, parent="SYS-12", parts=parts),',
      '    LinearUpdateCard(**team, issue="SYS-12", changes=changes))]',
      'print(json.dumps([card.model_dump(mode="json") for card in cards]))',
    ].join('\n')], { encoding: 'utf8' });
    const cards = JSON.parse(output) as Record<string, unknown>[];
    expect(cards.map(parseLinearWrite)).toEqual(cards);
    expect(cards.map(card => [card.kind, 'team_name' in card, 'published' in card, card.replaces_story])).toEqual([false, true].flatMap(named => [
      ['ticket', named, false, undefined], ['ticket', named, false, true], ['ticket', named, true, undefined],
      ['sub_issues', named, false, undefined], ['update', named, false, undefined],
    ]));
  }, 30_000);

  /* A kind or a label one side adds fails the whole Inbox read, a limit that
     differs lets the card send a text the answer route refuses, and a reason
     the window doesn't know reads as a plain failure. */
  it.skipIf(!process.env.FACTORY_SIDECAR_CHECKOUT)("matches the paired sidecar's Linear kinds, change labels, limits, answer refusals and recorded decisions", () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', process.env.FACTORY_SIDECAR_CHECKOUT!, 'python', '-c', [
      'import json',
      'from typing import get_args',
      'from cowork.factory import linear_contracts as linear',
      'from cowork.factory.contract import LINEAR_ANSWER_REFUSALS',
      'labels = [label for change in (linear.LinearTextChange, linear.LinearRelationChange)',
      '          for label in get_args(change.model_fields["label"].annotation)]',
      'print(json.dumps([get_args(linear.LinearWriteKind), labels, linear.LINEAR_TITLE_MAX_CHARS, linear.LINEAR_DESCRIPTION_MAX_CHARS,',
      '                  LINEAR_ANSWER_REFUSALS, linear.LINEAR_DECISIONS]))',
    ].join('\n')], { encoding: 'utf8' });
    expect(JSON.parse(output)).toEqual([
      [...LINEAR_WRITE_KINDS], [...LINEAR_CHANGE_LABELS], LINEAR_TITLE_MAX_CHARS, LINEAR_DESCRIPTION_MAX_CHARS, [...LINEAR_ANSWER_REFUSALS],
      LINEAR_DECISIONS,
    ]);
  }, 30_000);

  /* The page reads a draft PR due (externalWriteDue in
     src/renderer/cowork/factory/inbox/workItemControlView.ts) from the
     `continue_line` an answered sign-off's ask.answered event carries, the
     mark handoffs.hand_off_due_after_sign_off reads from the hand-off, and
     Plan's Linear ticket due from its `linear_ticket_due`, the mark
     handoffs.linear_ticket_pending reads. The event carries each only when
     set, so a field renamed on one side reads as nothing due. */
  it.skipIf(!process.env.FACTORY_SIDECAR_CHECKOUT)("reads the paired sidecar's continue_line and linear_ticket_due on an answered sign-off's event", () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', process.env.FACTORY_SIDECAR_CHECKOUT!, 'python', '-c', [
      'import json',
      'from cowork.factory.events import AskAnsweredData',
      'def data(**fields): return AskAnsweredData(ask_id="so-1", decision="sign_off", answered_in="inbox", **fields).model_dump(mode="json")',
      'print(json.dumps({"marked": data(continue_line=True), "linear": data(linear_ticket_due=True), "plain": data()}))',
    ].join('\n')], { encoding: 'utf8' });
    const { marked, linear, plain } = JSON.parse(output) as Record<'marked' | 'linear' | 'plain', Record<string, unknown>>;
    expect(marked.continue_line).toBe(true);
    expect(linear.linear_ticket_due).toBe(true);
    expect('linear_ticket_due' in plain).toBe(false);
    expect('continue_line' in plain).toBe(false);
  }, 30_000);

  it('names the manual gate, its request, its receipt and the refusals of a sign-off by hand', () => {
    expectTypeOf<keyof GateRequest>().toEqualTypeOf<'kind'>();
    expectTypeOf<keyof GateReceipt>().toEqualTypeOf<'gate_ask_id'>();
    expect(SIGN_OFF_REFUSALS).toEqual(['gate_open', 'signed_off', 'not_open', 'wrong_agent', 'invalid_argument', 'skill_stop_due']);
  });

  it.skipIf(!process.env.FACTORY_SIDECAR_CHECKOUT)("matches the paired sidecar's manual gate route and request", () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', process.env.FACTORY_SIDECAR_CHECKOUT!, 'python', '-c', [
      'import json, typing',
      'from cowork.factory.handoffs import GateRequest',
      'from cowork.factory.router import router',
      'print(json.dumps({"fields": sorted(GateRequest.model_fields),',
      '                  "kinds": list(typing.get_args(GateRequest.model_fields["kind"].annotation)),',
      '                  "routes": [sorted(route.methods) for route in router.routes',
      '                             if getattr(route, "path", None) == "/work-items/{work_item_id}/gate"]}))',
    ].join('\n')], { encoding: 'utf8' });
    /* The router's own paths leave out the /api/v1/factory prefix that FACTORY_WORK_ITEMS_PATH carries. */
    expect(JSON.parse(output)).toEqual({ fields: ['kind'], kinds: [...GATE_KINDS], routes: [['POST']] });
  }, 30_000);
});

/* Each change to the Factory API adds one marker file on each side, under the
   same name: cowork-server's cowork/factory/api_markers and the desktop's
   src/renderer/cowork/factory/api-markers. */
const markerSidecar = process.env.FACTORY_SIDECAR_CHECKOUT;
it.skipIf(!markerSidecar)('holds the same Factory API markers as the paired sidecar', () => {
  const sidecarMarkers = fs.readdirSync(path.join(markerSidecar!, 'cowork/factory/api_markers'))
    .filter(name => name.endsWith('.md'))
    .map(name => name.slice(0, -'.md'.length));
  const gap = compareFactoryApiMarkers(sidecarMarkers);
  expect(gap, `the sidecar lacks [${gap.sidecarLacks.join(', ')}] and the desktop lacks [${gap.desktopLacks.join(', ')}]; `
    + 'add each marker file to the side that lacks it').toEqual({ sidecarLacks: [], desktopLacks: [] });
});

/* The suggested picks and Auto marker, the plan approval as shown marker,
   the team skill folders marker, the Undo time marker, the Create waits for
   Start marker, the Claude Code folder trust and trust wait markers, the
   message sessions marker, the markers of a screen read's text box and of
   a send typed into a running turn, the agent-view screen marker, and the
   reply wait's marker say the same on each side, byte for byte, so a change to their text on one side
   shows here. */
it.skipIf(!markerSidecar).each([
  'suggested-picks-and-auto.md', 'plan-approval-as-shown.md', 'team-skill-folders.md', 'work-item-undo-until.md', 'create-waits-for-start.md',
  `${CLAUDE_TRUST_MARKER}.md`, `${CLAUDE_TRUST_WAIT_MARKER}.md`, `${MESSAGE_SESSIONS_MARKER}.md`, 'work-item-findings-document.md',
  'tray-screen-box-text.md', 'typed-while-working.md', 'agent-view-screen-dialog.md', 'reply-wait.md',
])(
  "holds the %s marker's text byte for byte as the paired sidecar", (name) => {
    const theirs = fs.readFileSync(path.join(markerSidecar!, 'cowork', 'factory', 'api_markers', name));
    expect(fs.readFileSync(path.join(__dirname, '..', 'renderer', 'cowork', 'factory', 'api-markers', name))).toEqual(theirs);
  });

/* This build approves a writer's plan as shown and restarts a changed row
   through the sidecar's PostToolUse stop: its marker says so, so a sidecar
   without the change reads as one this build is not written against
   (factoryVersion.js). */
/* A work item the coordinator added carries added_by in its snapshot origin,
   which cowork-server's test_factory_contract pins as ("coordinator",). A
   capture's origin can't name it, since the sidecar refuses it there. */
it('reads the coordinator mark on a snapshot origin and never sends it in a capture', () => {
  expect(WORK_ITEM_ORIGIN_ADDED_BY).toEqual(['coordinator']);
  expect(FACTORY_API_MARKERS).toContain('coordinator-creates-work-item');
  expectTypeOf<SnapshotWorkItemOrigin['added_by']>().toEqualTypeOf<'coordinator' | undefined>();
  expectTypeOf<WorkItemOrigin>().not.toHaveProperty('added_by');
});

/* A sidecar without this marker refuses the progress past an owed stop with
   no code of its own, so this build reads it as one it isn't written against. */
it('names the skill stop holds marker among the Factory API markers this build is written against', () => {
  expect(FACTORY_API_MARKERS).toContain('skill-stop-holds');
});

it('names the plan approval as shown marker among the Factory API markers this build is written against', () => {
  expect(FACTORY_API_MARKERS).toContain('plan-approval-as-shown');
});

/* This build posts a screen read whose box holds text, and says when it typed
   into a running turn, each of which an older sidecar refuses. */
it.each(['tray-screen-box-text', 'typed-while-working'])('names the %s marker among the Factory API markers this build is written against', (marker) => {
  expect(FACTORY_API_MARKERS).toContain(marker);
});

/* The kept asks marker says the same on each side, byte for byte. */
it.skipIf(!markerSidecar)("holds the kept asks marker's text byte for byte as the paired sidecar", () => {
  const name = 'kept-asks.md';
  const theirs = fs.readFileSync(path.join(markerSidecar!, 'cowork', 'factory', 'api_markers', name));
  expect(fs.readFileSync(path.join(__dirname, '..', 'renderer', 'cowork', 'factory', 'api-markers', name))).toEqual(theirs);
});

/* A kept card's copy, the literals it names, and the answers its Send answer
   offers, each checked against the paired sidecar's own model or check. */
describe('the kept card contract with the sidecar', () => {
  const sidecar = process.env.FACTORY_SIDECAR_CHECKOUT;
  const python = (lines: string[], input: unknown) => execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c',
    lines.join('\n')], { input: JSON.stringify(input), encoding: 'utf8', timeout: 25_000 });

  it.skipIf(!sidecar)("pins what cut a card, what it offers and what it shows as the paired sidecar's literals name them", () => {
    const output = python([
      'import json',
      'from typing import get_args',
      'from cowork.factory.contract import KeptAction, KeptCut, KeptShows',
      'print(json.dumps([get_args(KeptCut), get_args(KeptAction), get_args(KeptShows)]))',
    ], null);
    expect(JSON.parse(output)).toEqual([[...KEPT_CUTS], [...KEPT_ACTIONS], [...KEPT_SHOWS]]);
  }, 30_000);

  /* The Inbox parses the whole snapshot at once, so one kept card it
     refuses hides every card. */
  it.skipIf(!sidecar)("reads a kept card of each kind the paired sidecar's snapshot serves, as the sidecar dumps it", () => {
    const output = python([
      'import json',
      'from cowork.factory.ask_records import (AskOption, AskQuestion, KeptAsk, KeptDraftPr, KeptDraftPrHead, KeptLinear, KeptPlan,',
      '    KeptQuestions, OpenAsk)',
      'from cowork.factory.schemas import FactoryState, TodayTotals',
      'at = "2026-12-16T19:00:00Z"',
      'question = AskQuestion(text="Which database should the export read?", is_other=True,',
      '    options=[AskOption(label="Postgres"), AskOption(label="SQLite", description="The local cache")])',
      'again = ["ask_again", "dismiss"]',
      'kept = [',
      '    KeptAsk(kept_from="plan-1", original_kind="plan_review", original_opened_at=at, cut="restart", actions=again,',
      '            shown=KeptPlan(plan="1. Add the CSV export", plan_truncated=True)),',
      '    KeptAsk(kept_from="q-1", original_kind="question", original_opened_at=at, cut="quit", actions=["answer", *again],',
      '            answer_max_chars=40, shown=KeptQuestions(questions=[question])),',
      '    KeptAsk(kept_from="q-2", original_kind="question", original_opened_at=at, cut="timeout", actions=again,',
      '            answer_may_have_reached=True, send_hold="needs_you", shown=KeptQuestions(questions=[question])),',
      '    KeptAsk(kept_from="pr-1", original_kind="reaches_people", original_opened_at=at, cut="restart", actions=again,',
      '            shown=KeptDraftPr(draft_pr=KeptDraftPrHead(repo="mindsdb/cowork", head="jdoe/export", base="staging", title="Add the CSV export"))),',
      '    KeptAsk(kept_from="linear-1", original_kind="reaches_people", original_opened_at=at, cut="quit", actions=["dismiss"],',
      '            shown=KeptLinear(linear_kind="ticket", summary="Create the ticket \\"Export fails on empty rows\\"")),',
      ']',
      'cards = [OpenAsk(ask_id=f"kept-{n}", kind="kept_ask", session_id="build", project_id="p1", source="sidecar", agent_name="Build",',
      '    summary=card.kept_from, work_item_id="w1", harness="claude_code", repeatedly_asking=False, repeatedly_asking_until=None,',
      '    queue_blocked=False, answerable_in=["inbox"], opened_at=at, sent_at=at if card.send_hold else None, kept=card)',
      '    for n, card in enumerate(kept)]',
      'state = FactoryState(as_of_seq=2, epoch=1, open_asks=cards, today=TodayTotals(since=at))',
      'print(json.dumps({"state": json.loads(state.model_dump_json()), "kept": [card.model_dump(mode="json") for card in kept]}))',
    ], null);
    const { state, kept } = JSON.parse(output) as { state: unknown; kept: unknown[] };
    const parsed = parseInboxSnapshot(state).open_asks;
    expect(parsed.map(ask => ask.kept?.shown.shows)).toEqual(['plan', 'questions', 'questions', 'draft_pr', 'linear_write']);
    expect(parsed.map(ask => ask.kept)).toEqual(kept);
  }, 30_000);

  /* The window offers Send answer only for an answer the sidecar's claim
     takes, so a click never comes back refused for its shape. */
  it.skipIf(!sidecar)("offers Send answer for exactly the answers the paired sidecar's kept line takes", () => {
    const option = (label: string): AskOption => ({ label, description: null });
    const questions: AskQuestion[] = [
      { text: 'Which database?', options: [option('Postgres'), option('SQLite')], multi_select: false, is_other: true },
      { text: 'Which formats?', options: [option('CSV'), option('JSON'), option('XML')], multi_select: true, is_other: false },
      { text: 'What should the file be called?', options: [], multi_select: false, is_other: true },
    ];
    const maxChars = 10;
    const rows: [string, KeptAnswerItem[]][] = [
      ['an option', [{ index: 0, values: ['SQLite'] }]],
      ['two options of a multi-select question, leaving the others', [{ index: 1, values: ['CSV', 'XML'] }]],
      ['a typed answer beside the options', [{ index: 0, values: [], text: 'MySQL' }]],
      ['every question', [{ index: 0, values: ['Postgres'] }, { index: 1, values: ['JSON'] }, { index: 2, values: [], text: 'export' }]],
      ['typed text at the limit', [{ index: 2, values: [], text: 'x'.repeat(maxChars) }]],
      ['typed text at the limit in code points, past it in UTF-16 units', [{ index: 2, values: [], text: '😀'.repeat(maxChars) }]],
      ['typed text one code point past the limit', [{ index: 2, values: [], text: 'x'.repeat(maxChars + 1) }]],
      ['typed text past the limit across two answers', [{ index: 0, values: [], text: 'abcdef' }, { index: 2, values: [], text: 'ghijk' }]],
      ['an index past the questions', [{ index: 3, values: ['CSV'] }]],
      ['a negative index, which counts from the end in Python and in Array.at', [{ index: -1, values: [], text: 'export' }]],
      ['a label no option has', [{ index: 0, values: ['MySQL'] }]],
      ['both options and text', [{ index: 0, values: ['SQLite'], text: 'MySQL' }]],
      ['neither options nor text', [{ index: 0, values: [] }]],
      ['two options of a single-select question', [{ index: 0, values: ['Postgres', 'SQLite'] }]],
      ['text on a question that takes its options only', [{ index: 1, values: [], text: 'YAML' }]],
      ['one question twice', [{ index: 0, values: ['SQLite'] }, { index: 0, values: ['Postgres'] }]],
      ['blank text', [{ index: 2, values: [], text: '   ' }]],
      ['one option twice', [{ index: 1, values: ['CSV', 'CSV'] }]],
      ['no answer', []],
    ];
    const output = python([
      'import json, sys',
      'from datetime import UTC, datetime',
      'from pydantic import ValidationError',
      'from cowork.factory.ask_records import AskQuestion, KeptAsk, KeptQuestions',
      'from cowork.factory.kept_asks import KeptAnswerInvalid, kept_line',
      'from cowork.factory.send_record_contracts import KeptAnswerLine',
      'questions, max_chars, rows = json.load(sys.stdin)',
      'kept = KeptAsk(kept_from="q-1", original_kind="question", original_opened_at=datetime.now(UTC), cut="restart",',
      '    actions=["answer", "ask_again", "dismiss"], answer_max_chars=max_chars,',
      '    shown=KeptQuestions(questions=[AskQuestion.model_validate(question) for question in questions]))',
      'def takes(answers):',
      '    try:',
      '        kept_line(kept=kept, line=KeptAnswerLine.model_validate({"decision": "answer", "answers": answers}), now=datetime.now(UTC))',
      '    except (ValidationError, KeptAnswerInvalid):',
      '        return False',
      '    return True',
      'print(json.dumps([takes(answers) for answers in rows]))',
    ], [questions, maxChars, rows.map(([, answers]) => answers)]);
    const sidecarTakes = JSON.parse(output) as boolean[];
    expect(Object.fromEntries(rows.map(([name, answers]) => [name, keptAnswersValid(questions, answers, maxChars)])))
      .toEqual(Object.fromEntries(rows.map(([name], at) => [name, sidecarTakes[at]])));
    /* The table holds answers each side takes and answers each side refuses. */
    expect(new Set(sidecarTakes)).toEqual(new Set([true, false]));
  }, 30_000);

  it.skipIf(!sidecar)("reads the paired sidecar's restorable count of kept cards", () => {
    const output = python([
      'import json',
      'from cowork.factory.contract import KeptOnQuit',
      'print(json.dumps(sorted(KeptOnQuit.model_fields)))',
    ], null);
    expect(JSON.parse(output)).toEqual(['plans', 'questions', 'requests']);
  }, 30_000);
});

/* Capture's bodies, a to-do's comments, their limits, routes and refusal
   codes, each checked against the paired sidecar's own model or constant.
   The Start payload test above sends `work_item_id` and `note_base_version`. */
describe('the to-do contract with the sidecar', () => {
  const sidecar = process.env.FACTORY_SIDECAR_CHECKOUT;
  /* The Factory router's prefix, which the sidecar's route constants leave out. */
  const underRouter = (route: string) => route.slice('/api/v1/factory'.length);
  it.skipIf(!sidecar)("matches the paired sidecar's capture and comment models, limits, routes, refusals and ticket pattern", () => {
    const capture = {
      title: 'Run the login test 50 times UTF-8 NW-128', project_id: 'p1', note: 'Before review', quote: 'run the login test 50 times',
      origin: { page_id: 'pg_0123456789abcdef0123456789abcdef', session_id: null, url: null, line: 42 },
      priority: 2, due: '2026-12-15', ticket_refs: ['UTF-8', 'NW-128'],
    } satisfies TodoCapture;
    /* A plain C: every optional field null, so a sidecar that requires one fails here. */
    const plain = {
      title: 'Rotate the staging deploy key', project_id: 'p1', note: null, quote: null, origin: null, priority: 0, due: null, ticket_refs: null,
    } satisfies TodoCapture;
    /* A capture from an agent's chat: the origin names a session and no line. */
    const fromChat = {
      ...plain, quote: 'Every failure follows a cookie change', origin: { page_id: null, session_id: 'sess-12', url: null, line: null },
    } satisfies TodoCapture;
    const comment = { id: 'c1', work_item_id: 'w1', body: 'Check the CI secret too', created_at: '2026-12-14T10:00:00Z' } satisfies WorkItemComment;
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from cowork.factory import work_item_contracts as contract',
      'from cowork.factory.todo_routes import TODO_CAPTURE_PATH, TODO_COMMENTS_PATH',
      'capture, plain, from_chat, comment = json.load(sys.stdin)',
      'for model, body in [(contract.TodoCapture, capture), (contract.TodoCapture, plain), (contract.TodoCapture, from_chat),',
      '                    (contract.WorkItemComment, comment)]:',
      '    model.model_validate(body)',
      '    assert set(body) == set(model.model_fields), (model.__name__, tuple(body), tuple(model.model_fields))',
      '# The capture sends every origin field but added_by, which only the coordinator\'s work_item_create sets.',
      'assert set(contract.Origin.model_fields) == set(capture["origin"]) | {"added_by"}, tuple(contract.Origin.model_fields)',
      'assert set(contract.WorkItemCommentCreate.model_fields) == {"body"}',
      'assert set(contract.WorkItemComments.model_fields) == {"comments"}',
      'print(json.dumps([contract.TODO_TEXT_MAX_CHARS, contract.TODO_TITLE_MAX_CHARS, contract.COMMENT_BODY_MAX_CHARS,',
      '                  contract.TICKET_REF_PATTERN, list(contract.TODO_REFUSALS), list(contract.TODO_NOTE_REFUSALS),',
      '                  TODO_CAPTURE_PATH, TODO_COMMENTS_PATH]))',
    ].join('\n')], { input: JSON.stringify([capture, plain, fromChat, comment]), encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual([
      TODO_TEXT_MAX, TODO_TITLE_MAX, WORK_ITEM_COMMENT_MAX, TODO_TICKET_REF.source, [...TODO_REFUSALS], [...TODO_NOTE_REFUSALS],
      underRouter(FACTORY_TODOS_PATH), underRouter(FACTORY_WORK_ITEM_COMMENTS_PATH),
    ]);
  }, 30_000);

  it('sends the Start fields and routes the to-do requests use', () => {
    expectTypeOf<FactoryStartRequest['work_item_id']>().toEqualTypeOf<string | undefined>();
    expectTypeOf<FactoryStartRequest['note_base_version']>().toEqualTypeOf<number | undefined>();
    expectTypeOf<FactoryStartRequest['mode']>().toEqualTypeOf<WorkItemMode | undefined>();
    expectTypeOf<FactoryStartRequest['shown_mode']>().toEqualTypeOf<WorkItemMode | undefined>();
    expectTypeOf<TodoCapture['ticket_refs']>().toEqualTypeOf<readonly string[] | null>();
    expect(TODO_TICKET_REFS_MAX).toBe(3);
    expect(FACTORY_TODOS_PATH).toBe(FACTORY_WORK_ITEMS_PATH + '/todos');
    expect(FACTORY_WORK_ITEM_COMMENTS_PATH).toBe(FACTORY_WORK_ITEMS_PATH + '/{work_item_id}/comments');
  });
});

/* The routes the sidecar refuses without FACTORY_SIGNED_IN_HEADER, which
   desktop main's token listener adds (src/main/server-token-listener.ts). */
describe('the signed-in routes', () => {
  it('lists each route once, sorted by path and then method by code point, as the sidecar sorts them', () => {
    const keys = FACTORY_SIGNED_IN_ROUTES.map((route) => `${route.path} ${route.method}`);
    const byCodePoint = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    const sorted = [...FACTORY_SIGNED_IN_ROUTES]
      .sort((a, b) => byCodePoint(a.path, b.path) || byCodePoint(a.method, b.method))
      .map((route) => `${route.path} ${route.method}`);
    expect(keys).toEqual(sorted);
    expect(new Set(keys).size).toBe(keys.length);
  });

  /* The list and the refusal's code, and the refusal itself: a verified
     window with an owner but no signed-in header from desktop main. */
  const sidecar = process.env.FACTORY_SIDECAR_CHECKOUT;
  it.skipIf(!sidecar)("matches the paired sidecar's signed-in routes and its refusal of a request without the header", () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json',
      'from unittest import mock',
      'from fastapi import HTTPException',
      'from starlette.requests import Request',
      'from cowork.factory import environment, start_routes',
      'from cowork.factory.contract import FACTORY_ASSERTION_REQUIRED, FACTORY_SIGNED_IN_ROUTES',
      'request = Request({"type": "http", "method": "PUT", "path": "/", "headers": []})',
      'with (mock.patch.object(start_routes.app_secret, "held_handoff", return_value=object()),',
      '        mock.patch.object(start_routes, "require_single_user"),',
      '        mock.patch.object(environment, "factory_owner_user_id", return_value="user-1")):',
      '    try:',
      '        start_routes.start_owner(request=request)',
      '        refusal = None',
      '    except HTTPException as error:',
      '        refusal = [error.status_code, error.detail]',
      'print(json.dumps({"code": FACTORY_ASSERTION_REQUIRED, "refusal": refusal,',
      '                  "routes": [route.model_dump(mode="json") for route in FACTORY_SIGNED_IN_ROUTES]}))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    expect(JSON.parse(output)).toEqual({
      code: FACTORY_ASSERTION_REQUIRED,
      refusal: [401, FACTORY_ASSERTION_REQUIRED],
      routes: FACTORY_SIGNED_IN_ROUTES.map(({ method, path }) => ({ method, path })),
    });
  }, 30_000);

  /* Desktop main's own requests among the listed routes, which the sidecar
     takes with the window proof alone, so nothing on the sidecar marks them as
     main's: Stop's lifecycle, an agent's resume and its reads, a branch, a
     queued Start's cancel and hold, and Delete all. Main sends resume/signal with the launch's app secret when it
     asks about typing, which the route checks in its body. */
  const PROOF_ONLY_MAIN_ROUTES = [
    'DELETE /api/v1/factory/asks/{ask_id}/queued-start',
    'DELETE /api/v1/factory/records',
    'GET /api/v1/factory/sessions/{session_id}/resume',
    'GET /api/v1/factory/sessions/{session_id}/resume/signal',
    'POST /api/v1/factory/coordinator/lifecycle',
    'POST /api/v1/factory/sessions/{session_id}/resume/confirm',
    'POST /api/v1/factory/sessions/{session_id}/resume/continuation',
    'POST /api/v1/factory/sessions/{session_id}/resume/missing-transcript',
    'POST /api/v1/factory/sessions/{session_id}/resume/receipt',
    'POST /api/v1/factory/work-items/{work_item_id}/branch',
    'PUT /api/v1/factory/asks/{ask_id}/queued-start/hold',
  ];

  /* A listed route that takes the launch's app secret is one only desktop
     main can send, so it is marked mainOnly, and the window never gets the
     header on it. Every other mainOnly route is one of PROOF_ONLY_MAIN_ROUTES. */
  it.skipIf(!sidecar)("marks mainOnly each listed route the paired sidecar takes only with the launch's app secret", () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json',
      'from fastapi.routing import APIRoute',
      'from cowork.api.v1.router import api_router',
      'from cowork.factory.contract import FACTORY_SIGNED_IN_ROUTES',
      'from cowork.factory.launch_routes import require_launch_app_secret',
      'def takes_secret(dependant):',
      '    return dependant.call is require_launch_app_secret or any(takes_secret(d) for d in dependant.dependencies)',
      'listed = {(route.method, route.path) for route in FACTORY_SIGNED_IN_ROUTES}',
      'print(json.dumps([f"{method} {route.path}" for route in api_router.routes if isinstance(route, APIRoute)',
      '                  for method in route.methods if (method, route.path) in listed and takes_secret(route.dependant)]))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    const takesSecret = new Set<string>(JSON.parse(output));
    const key = (route: FactorySignedInRoute) => `${route.method} ${route.path}`;
    expect(FACTORY_SIGNED_IN_ROUTES.filter((route) => !route.mainOnly).map(key).filter((route) => takesSecret.has(route))).toEqual([]);
    expect(FACTORY_SIGNED_IN_ROUTES.filter((route) => route.mainOnly).map(key).filter((route) => !takesSecret.has(route)).sort())
      .toEqual(PROOF_ONLY_MAIN_ROUTES);
    expect(takesSecret.size).toBe(FACTORY_SIGNED_IN_ROUTES.filter((route) => route.mainOnly).length - PROOF_ONLY_MAIN_ROUTES.length);
  }, 30_000);
});
