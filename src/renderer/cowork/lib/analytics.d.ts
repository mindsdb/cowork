// Hand-written types for analytics.js, same pattern as settingsTransform.d.ts /
// App.d.ts. Every export of the module is declared; declare new ones here.

/**
 * Desktop boot-screen resolution event (ENG-921). Fires once per launch,
 * before sign-in, with the chosen first screen (`target`) and the local-server
 * install state read at that moment. No-op off Electron. Never throws.
 */
export function trackBootScreenResolved(target: string): Promise<void>;

/** Shell auto-update milestone, once per app run. No-op off Electron. */
export function trackShellUpdatePhase(snapshot: unknown): void;

/** One journaled UI/server update outcome; true when PostHog took it. */
export function trackUpdatePhase(entry: import('../../../shared/update-journal-types').UpdatePhaseEntry): Promise<boolean>;

/** Report the outcomes main journaled, once per renderer. No-op off Electron. */
export function drainUpdateJournal(): Promise<void>;

/**
 * MindsHub declined to provision an LLM key (ENG-1533). `outcome` records what
 * the UI did about it — `byok_offered`, `billing_opened` or `unhandled` — since
 * the refusal forks three ways and only the renderer knows which. Never throws.
 */
export function trackKeyProvisioningRefused(outcome: string): void;

/**
 * The desktop sent the user to the console billing page. `trigger` names the
 * condition that sent them; `workspaceMode` is 'code' for a Code Mode route;
 * `kind` names which in-chat usage notice was clicked.
 */
export function trackBillingOpened(trigger: string, workspaceMode?: 'code', kind?: string): void;

/** A data source was connected; `sourceType` is the connector's engine id. */
export function trackDataSourceConnected(sourceType: string): void;

/** A plan upgrade was clicked: the placement that offered it, which plan, and from which. */
export function trackUpgradeClicked(placement: string, tier?: string | null, fromTier?: string | null): void;

/** Cost properties for a comparison event, from lib/compareSides comparisonCostProps. */
export interface ComparisonCostProps {
  cost_a_usd?: number;
  cost_b_usd?: number;
  cost_total_usd?: number;
  cost_partial: boolean;
  cost_stale?: boolean;
  tokens_a?: number;
  tokens_b?: number;
  cheaper_side?: 'a' | 'b' | 'same';
}
/** First open of Compare Models per launch. Never throws. */
export function trackCompareViewOpened(): void;
/** First open of Projects, Scheduled (the list or one task) or Artifacts per launch; other routes are ignored. Never throws. */
export function trackViewOpened(route: string): void;
/** A project the person created, on the server's create response. Never throws. */
export function trackProjectCreated(options?: {
  from?: 'projects_page' | 'composer' | 'move' | 'voice_call' | 'code_view';
  fileCount?: number;
  hasInstructions?: boolean;
  ownFolder?: boolean;
}): void;
/** A scheduled task the person created, on the server's create response. Never throws. */
export function trackScheduleCreated(options?: { from?: 'scheduled_page' | 'answer'; cadence?: string }): void;
/** Settings opened, with the section shown. Never throws. */
export function trackSettingsOpened(options?: { section?: string | null; from?: 'nav' | 'link' | 'server_help' | 'usage' | 'other' | null }): void;
/** A move to another Settings section while Settings is open. Never throws. */
export function trackSettingsSectionViewed(section: string | null): void;
/** One setting_changed per key name; values are never sent. Never throws. */
export function trackSettingsChanged(section: string | null, keys: string[]): void;
/** An existing chat the person chose to open. Never throws. */
export function trackTaskOpened(from: 'sidebar' | 'home' | 'tasks_page' | 'project' | 'search' | 'artifact' | 'schedule_run' | 'notification' | 'voice_call'): void;
/** A comparison was created on the server. Never throws. */
export function trackComparisonStarted(
  comparison: { id: string; sourceProjectId?: string | null; sides?: { model?: string; reasoningEffort?: string | null }[] },
  options?: { fileCount?: number },
): void;
/** A follow-up went out to both sides or one. Never throws. */
export function trackComparisonFollowUpSent(comparisonId: string, target: 'both' | 'a' | 'b', turnIndex: number): void;
/** A winner was picked or changed for a turn. Never throws. */
export function trackComparisonVerdictRecorded(
  comparisonId: string,
  details: { turnIndex: number; winner: 'a' | 'b' | 'tie' | 'neither'; models?: { a?: string; b?: string }; changed?: boolean; cost?: ComparisonCostProps },
): void;
/** Continue with a side succeeded. Never throws. */
export function trackComparisonContinued(
  comparisonId: string,
  details: { side: 'a' | 'b'; models?: { a?: string; b?: string }; turns: number; carriedAll: boolean; verdict?: string | null; cost?: ComparisonCostProps },
): void;

/** The user menu's API keys link was clicked (ENG-4288). Never throws. */
export function trackMenuApiKeysClicked(): void;

/** The user menu's API docs link was clicked (ENG-4288). Never throws. */
export function trackMenuApiDocsClicked(): void;

/** First switch into the Code workspace per launch. Never throws. */
export function trackCodeViewOpened(): void;

/** A Code Mode task was created, read from the created session. Never throws. */
export function trackCodeTaskStarted(
  session: import('../code/api').CodingSession,
  options?: { origin?: 'new' | 'fork'; attachmentCount?: number },
): void;

/** A Code Mode create or fork was refused. Never throws. */
export function trackCodeTaskStartFailed(
  origin: 'new' | 'fork',
  input: { engineId?: string; model?: string; projectId?: string | null } | null,
  reason: unknown,
): void;

/** Internal iff a mindsdb.com email or the Keycloak `staff` role is present. */
export function resolveIsInternal(email: unknown, roles?: unknown): boolean;

/** Record anton's install id for the desktop's events. No-op off desktop; a value that is not a hex id is refused. */
export function setAntonInstallId(id: unknown): void;

export function trackArtifactBuilt(artifactType?: string | null, artifactId?: string | null): void;
export function trackArtifactPublished(artifactId?: string | null, visibility?: string | null): void;

/** Fires after the first successful load of each Stats panel open. */
export function trackArtifactStatsOpened(details?: {
  artifactId?: string | null;
  /** Null until the viewer knows the real mode. */
  accessMode?: string | null;
  hasViews?: boolean;
}): void;

/** The artifact a sharing event is about, and where it was acted on. */
export interface ArtifactEventRef {
  artifactId?: string | null;
  artifactType?: string | null;
  entry?: string | null;
  reportId?: string | null;
}

/** One side of an access change, as lib/artifactShareAnalytics reads it. */
export interface ArtifactAccessSnapshot {
  shared?: boolean | null;
  audience?: string | null;
  orgWide?: boolean | null;
  teamCount?: number | null;
  peopleCount?: number | null;
}

export function trackArtifactShareOpened(details?: ArtifactEventRef & { isShared?: boolean | null }): void;
export function trackArtifactAccessChanged(
  details?: ArtifactEventRef & {
    before?: ArtifactAccessSnapshot | null;
    after?: ArtifactAccessSnapshot | null;
    notified?: boolean;
  },
): void;
export function trackArtifactAccessChangeFailed(
  details?: ArtifactEventRef & { reason?: string; status?: number | null },
): void;
export function trackArtifactLinkCopied(details?: ArtifactEventRef & { access?: string | null; copiedFrom?: string }): void;
export function trackArtifactSharePanelShown(details?: ArtifactEventRef & { panel?: string }): void;
export function trackArtifactCopyWarningAnswered(
  details?: ArtifactEventRef & { choice?: string; copiedFrom?: string },
): void;
/** `format` is sent only for an `export`. */
export function trackArtifactDownloaded(details?: ArtifactEventRef & { kind?: string; format?: string; exportFrom?: string; copyAction?: string }): void;

/** A website handoff's values, from lib/consoleHandoff siteArrivalProps. */
export interface EntryArrival {
  useCase?: string | null;
  start?: string | null;
  landing?: string | null;
  campaign?: string | null;
  content?: string | null;
  /** 'link' or 'account': what brought the use case (entry_via). */
  via?: string | null;
}

/**
 * Where the next task came from, when Home was opened by a console or website
 * link. Attributes exactly one task; a falsy `entrySource` clears it.
 */
export function setEntryAttribution(
  entrySource: string | null | undefined,
  exampleId?: string | null,
  placement?: string | null,
  arrival?: EntryArrival | null,
): void;

/** Takes and clears the pending entry attribution. `exampleId` wins over the one set on arrival. */
export function trackAgentSessionStarted(details?: { exampleId?: string | null }): void;

/** How the next new task is being started; a falsy `via` clears it. */
export function setStartVia(via: string | null | undefined): void;

/**
 * Runs a send that starts a new task under a start label, and answers what
 * the send answered. The label is dropped when the send answers falsy or throws.
 */
export function sendWithStartVia<T>(via: string | null | undefined, send: () => T | Promise<T>): Promise<T>;

export function trackOnboardingRowClicked(stepId: string): void;
export function trackOnboardingStepCompleted(stepId: string, via?: string): void;

/** Once per task per app run. */
export function trackContinueShown(
  taskId: string | null | undefined,
  details?: { state?: string | null; ageDays?: number | null },
): void;
export function trackContinueClicked(taskId: string | null | undefined, details?: { state?: string | null }): void;

export function trackGalleryShown(how: string, details?: { firstVisit?: boolean; fromLink?: boolean }): void;
export function trackGalleryClosed(how: string): void;
export function trackGalleryExampleOpened(exampleId: string, from?: string): void;
export function trackGalleryExampleStarted(exampleId: string, sendsAtOnce?: boolean): void;
export function trackGalleryUseCaseOpened(useCase: string | null | undefined, from?: string): void;
export function trackGallerySearched(queryLength: number, results: number): void;
export function trackGalleryUnavailable(reason: string): void;
export function trackUseCaseStartPicked(
  useCase: string | null | undefined,
  start: string | null | undefined,
  details?: { fromLink?: boolean; where?: string },
): void;
export function trackExamplePicked(exampleId: string, list?: string): void;

/** The first message of a new task, described but never quoted. */
export function trackNewTaskMessageSent(details: {
  text?: string | null;
  attachments?: number;
  /** What kind of start it was. */
  start?: { start_kind?: string; example_id?: string; added_chars?: number | null } | null;
  /** Home's note on a selected task mode and its instruction line. */
  taskMode?: { task_mode?: string; mode_line?: unknown; example_placed?: unknown } | null;
  /** Wins over a label set with `setStartVia`. */
  startVia?: string | null;
}): void;

/** A console or website handoff's arrival: the Home composer is on screen, or blocked by the connect panel. */
export function trackComposerReady(
  entrySource: string,
  exampleId?: string | null,
  prefilled?: boolean,
  placement?: string | null,
  details?: { blocked?: boolean; arrival?: EntryArrival | null },
): void;

/** A turn was blocked on credits; `reason` is the wire code, `token_limit` when omitted. */
export function trackTokenCapHit(reason?: string | null): void;

/** A chat turn landed in an error state; `event` is the failure meta the error bubble renders from. */
export function trackTurnFailed(
  conversationId: string | null | undefined,
  event?: { code?: string; model?: string; provider_label?: string; request_id?: string } | null,
): void;

/** The usage gauge's panel was opened; `from` is which gauge opened it. */
export function trackUsagePanelOpened(details: {
  mode?: string;
  tier?: string | null;
  tone?: string;
  balancePays?: boolean;
  reason?: string | null;
  from?: string;
}): void;
export function trackUsagePanelAction(action: string, tier?: string | null, from?: string): void;

/** A new account reached Cowork web from a sign-up link. */
export function trackSignupLanded(from?: string | null): void;

/** A mid-task message was added to the running task. */
export function trackAddonAdded(decidedBy?: string, via?: string): void;
/** A mid-task message was queued; a reason outside the known list reads as 'unknown'. */
export function trackAddonQueued(reason?: string): void;
export function trackAddonOverridden(direction: string, outcome?: string, decidedBy?: string | null): void;

/** A page loaded into an organization nobody here picked. Kinds only. */
export function trackOrganizationChanged(details?: { fromKind?: string; toKind?: string; cause?: string }): void;

/** Once per user; resolves once the send settles. */
export function trackFirstQuery(): Promise<void>;

/** A first query's terminal state as a first_response outcome, or null when there is nothing to record. */
export function classifyFirstResponse(state?: {
  failed?: boolean;
  completed?: boolean;
  code?: string;
  isConfigError?: boolean;
}): { outcome: 'error' | 'success'; reason: string | undefined } | null;

/** Once per user; `reason` is sent only on failure. */
export function trackFirstResponse(outcome: string, reason?: string): Promise<void>;

/** Once per install, on the first healthy launch. No-op off Electron. */
export function trackAppInstalled(): Promise<void>;

/** Reset per-device analytics identity on sign-out. */
export function resetDeviceIdentity(): void;

/** Once per answer per app run. */
export function trackNextStepsShown(
  answerKey: string | null | undefined,
  details?: { resultKind?: string; steps?: readonly string[] },
): void;
export function trackNextStepClicked(details?: { step?: string; resultKind?: string; position?: number }): void;

export function trackDesktopOfferShown(details?: {
  feature?: string | null;
  entry?: string | null;
  connectorId?: string | null;
  offer?: string;
}): void;
export function trackDesktopOfferDownloadClicked(details?: {
  feature?: string | null;
  entry?: string | null;
  connectorId?: string | null;
}): void;
