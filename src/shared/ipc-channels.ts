export const IPC = {
  // Installer
  INSTALL_CHECK: 'install:check',
  INSTALL_START: 'install:start',
  INSTALL_LOG: 'install:log',
  INSTALL_PROGRESS: 'install:progress',
  INSTALL_DONE: 'install:done',
  INSTALL_ERROR: 'install:error',
  INSTALL_CANCEL: 'install:cancel',
  INSTALL_CANCELLED: 'install:cancelled',

  // Settings / Onboarding
  SETTINGS_READ: 'settings:read',
  SETTINGS_SAVE: 'settings:save',
  SETTINGS_CHECK_CONFIGURED: 'settings:check-configured',
  SETTINGS_VALIDATE: 'settings:validate',
  TERMS_ACCEPT: 'terms:accept',

  // UI Updates
  UI_UPDATE_CHECK: 'ui:update-check',
  UI_UPDATE_APPLY: 'ui:update-apply',
  UI_UPDATE_STATUS: 'ui:update-status',
  // Pull the last-known shell (installer) update status (ENG-849). The notice
  // is normally pushed via UI_UPDATE_STATUS, but an OTA reload re-mounts the
  // renderer and drops that push, so the renderer re-pulls this on mount.
  UI_SHELL_UPDATE_GET: 'ui:shell-update-get',

  // Shell auto-update lifecycle (ENG-850). Separate from the legacy
  // UI_UPDATE_STATUS channel so renderer reloads can pull one authoritative
  // snapshot rather than reconstructing state from transient phase strings.
  SHELL_UPDATE_GET: 'shell:update-get',
  SHELL_UPDATE_CHECK: 'shell:update-check',
  SHELL_UPDATE_DOWNLOAD: 'shell:update-download',
  SHELL_UPDATE_INSTALL: 'shell:update-install',
  SHELL_UPDATE_STATUS: 'shell:update-status',

  // Server
  SERVER_RESTART: 'server:restart',
  SERVER_STATE: 'server:state',
  SERVER_UPDATE_STATUS: 'server:update-status',
  /* What a person can do after the server would not open its local data
     store (shared/data-store-recovery.ts). Main allows each only when its own
     record of the last start says so; neither takes an argument. START_FRESH
     renames the store's files aside and starts a server; UPGRADE starts one
     that upgrades the store in place. */
  SERVER_DATA_STORE_START_FRESH: 'server:data-store-start-fresh',
  SERVER_DATA_STORE_UPGRADE: 'server:data-store-upgrade',

  /* The start guard's failure screens (src/main/factory/ipc.ts): the state is
     pushed main → renderer on every change and read on mount, and the screens'
     Show the log and Quit. */
  FACTORY_START_STATE: 'factory:start-state',
  FACTORY_START_STATE_GET: 'factory:start-state-get',
  FACTORY_SHOW_SERVER_LOG: 'factory:show-server-log',
  FACTORY_QUIT: 'factory:quit',
  /* Whether desktop main names a Factory account for the current store
     (src/main/factory/account-state.ts): read on mount, and pushed main →
     renderer after every MindsHub auth transition and sidecar state change. */
  FACTORY_ACCOUNT_STATE_GET: 'factory:account-state-get',
  FACTORY_ACCOUNT_CHANGED: 'factory:account-changed',
  /* The Factory health pane's read of what `claude --version` and
     `codex --version` print now (src/main/factory/ipc.ts). */
  FACTORY_LIBRARY_FILE_ACTION: 'factory:library-file-action',
  /* Writes the window's local storage, where the Library keeps its drafts,
     to disk now (src/main/factory/ipc.ts). */
  FACTORY_LIBRARY_DRAFTS_FLUSH: 'factory:library-drafts-flush',
  FACTORY_NOTIFICATION_PREFERENCES_GET: 'factory:notification-preferences-get',
  FACTORY_NOTIFICATION_PREFERENCE_SET: 'factory:notification-preference-set',
  FACTORY_NOTIFIER_STATUS: 'factory:notifier-status',
  FACTORY_NOTIFIER_CHANGE: 'factory:notifier-change',
  FACTORY_NOTIFIER_SYSTEM_SETTINGS: 'factory:notifier-system-settings',
  FACTORY_CLI_VERSIONS: 'factory:cli-versions',
  FACTORY_PERSONAL_SIGN_IN_STATUS: 'factory:personal-sign-in-status',
  FACTORY_PERSONAL_SIGN_IN_OPEN: 'factory:personal-sign-in-open',
  /* The models the installed Codex ships with, for the "Codex · your
     sign-in" model menu (src/main/factory/ipc.ts). */
  FACTORY_CODEX_MODELS: 'factory:codex-models',
  /* Settings › Factory › Records (src/main/factory/ipc.ts): Delete all, and
     the account's stores that still hold the records marker. */
  FACTORY_RECORDS_DELETE_ALL: 'factory:records-delete-all',
  FACTORY_RECORDS_PENDING: 'factory:records-pending',

  /* A Claude Code agent that a go launches in a Cowork tab, and its Terminal
     (src/main/factory/launch-wiring.ts). Data, exit and opened are pushed
     main → renderer; the rest are the window's calls. */
  FACTORY_LAUNCH_PREFLIGHT: 'factory:launch-preflight',
  FACTORY_LAUNCH_PROJECT_CHECKS: 'factory:launch-project-checks',
  FACTORY_MEMORY_READ: 'factory:memory-read',
  /* The next-agent ask's read of the user's own permission setting. */
  FACTORY_PERMISSION_READ: 'factory:permission-read',
  /* The Project's Library folder row's check of a picked folder against the
     agent config folders the login shell names, before its Save. */
  FACTORY_LIBRARY_FOLDER_CHECK: 'factory:library-folder-check',
  /* The Project's Extra folders row's check of a picked folder, and of the
     saved list, against the agent config folders the login shell names and
     the links inside them. */
  FACTORY_EXTRA_FOLDERS_CHECK: 'factory:extra-folders-check',
  FACTORY_CLAUDE_TRUST_READ: 'factory:claude-trust-read',
  FACTORY_LAUNCH: 'factory:launch',
  FACTORY_HELD_SETUP: 'factory:held-setup',
  FACTORY_RUNNING_STARTS: 'factory:running-starts',
  FACTORY_BRANCH_CHECK: 'factory:branch-check',
  FACTORY_WORKTREE_PREVIEW: 'factory:worktree-preview',
  FACTORY_WORKTREE_AUTHORITY: 'factory:worktree-authority',
  FACTORY_WORKTREE_REACQUIRE: 'factory:worktree-reacquire',
  FACTORY_AGENTS: 'factory:agents',
  FACTORY_AGENT_STATUS: 'factory:agent-status',
  FACTORY_AGENT_STATUS_CHANGED: 'factory:agent-status-changed',
  FACTORY_END_AGENT: 'factory:end-agent',
  FACTORY_STOP_NOW: 'factory:stop-now',
  FACTORY_STOP_ALL_NOW: 'factory:stop-all-now',
  /* Pause and Pause all, which let the running turn end and have the agent write its resume card. */
  FACTORY_STOP: 'factory:stop',
  FACTORY_STOP_ALL: 'factory:stop-all',
  FACTORY_WORKSPACE_CAPTURE_CLOSE: 'factory:workspace-capture-close',
  FACTORY_WORKSPACE_CLOSE_TAB: 'factory:workspace-close-tab',
  FACTORY_WORKSPACE_READ: 'factory:workspace-read',
  FACTORY_WORKSPACE_SAVE: 'factory:workspace-save',
  FACTORY_WORKSPACE_TERMINAL_FOCUSED: 'factory:workspace-terminal-focused',
  FACTORY_TERMINAL_PAGE: 'factory:terminal-page',
  FACTORY_TERMINAL_VISIBILITY: 'factory:terminal-visibility',
  FACTORY_TERMINAL_INPUT: 'factory:terminal-input',
  FACTORY_TERMINAL_RESIZE: 'factory:terminal-resize',
  FACTORY_TERMINAL_DATA: 'factory:terminal-data',
  FACTORY_TERMINAL_EXIT: 'factory:terminal-exit',
  FACTORY_AGENT_OPENED: 'factory:agent-opened',
  FACTORY_TRAY_SEND: 'factory:tray-send',
  /* A Sent row's Retry or Ask again (src/shared/factory-tray.ts's TrayRetryIpcRequest). */
  FACTORY_TRAY_TRANSFER: 'factory:tray-transfer',
  FACTORY_TRAY_ANTON_RECEIPT: 'factory:tray-anton-receipt',
  FACTORY_TRAY_RETRY: 'factory:tray-retry',
  /* A Proposed send's Reopen of its ended Claude Code or Codex tab writer
     (TrayReopenIpcRequest), and the send of its notes from an ended Codex ·
     MindsHub or Anton writer's Chat composer (TrayReopenSendIpcRequest). The
     check of the writer's conversation that a Reopen runs before it records
     the go (TrayReopenCheckIpcRequest). */
  FACTORY_TRAY_REOPEN: 'factory:tray-reopen',
  FACTORY_TRAY_REOPEN_SEND: 'factory:tray-reopen-send',
  FACTORY_TRAY_REOPEN_CHECK: 'factory:tray-reopen-check',
  /* The send queue (src/shared/factory-send-queue.ts): the window's text
     send, its action on a queued item and its snapshot read, and the
     snapshot main pushes to the window at each change (CHANGED). */
  FACTORY_SEND_TYPE: 'factory:send-type',
  FACTORY_SEND_QUEUE_ACT: 'factory:send-queue-act',
  FACTORY_SEND_QUEUE_SNAPSHOT: 'factory:send-queue-snapshot',
  FACTORY_SEND_QUEUE_CHANGED: 'factory:send-queue-changed',
  /* A hosted agent's unsent Chat text, which desktop main keeps per
     session (src/shared/factory-chat-drafts.ts). */
  FACTORY_CHAT_DRAFT_READ: 'factory:chat-draft-read',
  FACTORY_CHAT_DRAFT_WRITE: 'factory:chat-draft-write',
  /* A relaunch that opens no page, as a restore at the start, confirmed its
     row: main pushes the session id, and a page already open reads the
     agent again. */
  FACTORY_AGENT_RELAUNCHED: 'factory:agent-relaunched',
  /* Resume of an agent whose process exited alone, the restore card after
     an unexpected close (read, dismiss, and its change pushed
     main → renderer), and the quit dialog: main pushes the ask, the window
     says it drew the dialog and answers it, and main withdraws it by id once
     the ask is over. */
  FACTORY_COORDINATOR_LIFECYCLE: 'factory:coordinator-lifecycle',
  FACTORY_COORDINATOR_PROMPT: 'factory:coordinator-prompt',
  FACTORY_COORDINATOR_REPLACE: 'factory:coordinator-replace',
  FACTORY_RESUME_CONTINUE: 'factory:resume-continue',
  FACTORY_RESUME_PREVIEW: 'factory:resume-preview',
  FACTORY_RESUME_AGENT: 'factory:resume-agent',
  /* Starts a Claude Code agent again for the approval of its plan that the
     sidecar holds (FactoryLaunchBridge.restartForPlan). */
  FACTORY_PLAN_RESTART: 'factory:plan-restart',
  /* Starts a running Claude Code agent again on the picks the window saved
     for it (FactoryLaunchBridge.restartForPicks). */
  FACTORY_PICKS_RESTART: 'factory:picks-restart',
  FACTORY_MINDSHUB_NOTICES: 'factory:mindshub-notices',
  /* Start again after a Codex tab's trust step. */
  FACTORY_START_AGAIN: 'factory:start-again',
  /* Resume of an agent on its own conversation, which the Start box's Start
     sends for the project's Stopped coordinator (FactoryLaunchBridge.resumeStopped). */
  FACTORY_RESUME_STOPPED: 'factory:resume-stopped',
  FACTORY_COORDINATOR_BRING_LOG: 'factory:coordinator-bring-log',
  FACTORY_RESTORE_CARD: 'factory:restore-card',
  FACTORY_RESTORE_CARD_DISMISS: 'factory:restore-card-dismiss',
  FACTORY_RESTORE_CARD_CHANGED: 'factory:restore-card-changed',
  FACTORY_QUIT_ASK: 'factory:quit-ask',
  FACTORY_QUIT_ASK_SHOWN: 'factory:quit-ask-shown',
  FACTORY_QUIT_ANSWER: 'factory:quit-answer',
  FACTORY_QUIT_ASK_CLOSED: 'factory:quit-ask-closed',
  /* A relaunch that one of the Project's extra folders stopped: main pushes
     it main → renderer, and the window reads the store's kept ones,
     dismisses one, or asks for the restore again. */
  FACTORY_EXTRA_FOLDER_UNAVAILABLE: 'factory:extra-folder-unavailable',
  FACTORY_EXTRA_FOLDERS_UNAVAILABLE: 'factory:extra-folders-unavailable',
  FACTORY_EXTRA_FOLDER_UNAVAILABLE_DISMISS: 'factory:extra-folder-unavailable-dismiss',
  FACTORY_EXTRA_FOLDERS_RETRY: 'factory:extra-folders-retry',

  /* The user's own terminal tabs (src/main/factory/user-terminal-wiring.ts).
     Data, changed, toggle, new-tab and show-tab are pushed main → renderer;
     the rest are the window's calls. */
  USER_TERMINAL_LIST: 'user-terminal:list',
  USER_TERMINAL_RESTORED_COUNT: 'user-terminal:restored-count',
  USER_TERMINAL_OPEN: 'user-terminal:open',
  USER_TERMINAL_RESTART: 'user-terminal:restart',
  USER_TERMINAL_CLOSE: 'user-terminal:close',
  USER_TERMINAL_RENAME: 'user-terminal:rename',
  USER_TERMINAL_FOREGROUND: 'user-terminal:foreground',
  USER_TERMINAL_PAGE: 'user-terminal:page',
  USER_TERMINAL_INPUT: 'user-terminal:input',
  USER_TERMINAL_RESIZE: 'user-terminal:resize',
  USER_TERMINAL_CHOOSE_FOLDER: 'user-terminal:choose-folder',
  USER_TERMINAL_SETTINGS_GET: 'user-terminal:settings-get',
  USER_TERMINAL_SETTINGS_SET: 'user-terminal:settings-set',
  USER_TERMINAL_AVAILABLE: 'user-terminal:available',
  USER_TERMINAL_FOCUS_WINDOW: 'user-terminal:focus-window',
  USER_TERMINAL_DATA: 'user-terminal:data',
  USER_TERMINAL_CHANGED: 'user-terminal:changed',
  USER_TERMINAL_TOGGLE: 'user-terminal:toggle',
  USER_TERMINAL_NEW_TAB: 'user-terminal:new-tab',
  USER_TERMINAL_SHOW_TAB: 'user-terminal:show-tab',

  // UI and server update outcomes main journals on disk, because the window
  // reloads mid-apply and a renderer-side capture would be lost with it. The
  // renderer drains the journal on boot, reports one PostHog `update_phase`
  // event per entry, and acks the ids that landed; the rest stay for the next
  // launch.
  UPDATE_JOURNAL_DRAIN: 'update:journal-drain',
  UPDATE_JOURNAL_ACK: 'update:journal-ack',
  // The coordinator's state and apply. The channels above keep emitting for
  // older renderers.
  UPDATE_STATE: 'update:state',
  UPDATE_STATE_GET: 'update:state-get',
  UPDATE_APPLY: 'update:apply',

  // Renderer reports whether a scheduled run is in flight or about to fire;
  // main holds off system sleep while it is (the display may still sleep).
  SCHEDULE_KEEP_AWAKE: 'schedules:keep-awake',

  // Renderer awaits this before leaving the loading screen, so a boot-time
  // update (which restarts the sidecar) can't flash the chat UI first (ENG-749).
  BOOT_AWAIT_READY: 'boot:await-ready',
  // The launch screen's way into the app while an app update downloads.
  BOOT_SKIP_UPDATE: 'boot:skip-update',

  // Auth
  AUTH_GET_ACCESS_TOKEN: 'auth:get-access-token',
  AUTH_LOGOUT: 'auth:logout',

  // Who owns the data already on this machine, when the app cannot tell. Asked
  // once, of the only party who knows.
  ACCOUNT_OWNERSHIP_PENDING: 'account:ownership-pending',
  ACCOUNT_OWNERSHIP_DECIDE: 'account:ownership-decide',
  // Read synchronously in preload, before any page script runs, so the previous
  // account's browser caches are gone before React can seed state from them.
  ACCOUNT_SIGNED_IN_SYNC: 'account:signed-in-sync',

  USAGE_EVENTS_GET: 'usage-events:get',
  USAGE_EVENTS_SET: 'usage-events:set',

  // OAuth — PKCE bridge + builtin connector flow
  OAUTH_CONNECT: 'oauth:connect',
  OAUTH_CANCEL: 'oauth:cancel',
  // Disconnect a builtin OAuth connection: stops the refresh loop,
  // deletes the keychain entry, and removes the vault record.
  KEYCHAIN_REVOKE: 'keychain:revoke',
  // Changes an MCP connection's tool access on the desktop: main writes the
  // keychain and calls the server with the app secret.
  CONNECTIONS_SET_ACCESS_MODE: 'connections:set-access-mode',
  // Custom MCP servers added by URL (desktop, protected mode): main logs in,
  // holds the keychain entries and calls the server with the app secret.
  CONNECTIONS_CUSTOM_MCP_CONNECT: 'connections:custom-mcp-connect',
  CONNECTIONS_CUSTOM_MCP_TOOLS: 'connections:custom-mcp-tools',
  CONNECTIONS_CUSTOM_MCP_SET_TOOLS: 'connections:custom-mcp-set-tools',
  CONNECTIONS_CUSTOM_MCP_RECONNECT: 'connections:custom-mcp-reconnect',
  CONNECTIONS_CUSTOM_MCP_DISCONNECT: 'connections:custom-mcp-disconnect',
  CONNECTIONS_CUSTOM_MCP_AVAILABLE: 'connections:custom-mcp-available',
  CONNECTIONS_CUSTOM_MCP_SUMMARY: 'connections:custom-mcp-summary',
  // The chat's Notion page picker: main calls the server with the app secret.
  NOTION_SEARCH_PAGES: 'notion:search-pages',
  NOTION_FETCH_PAGE: 'notion:fetch-page',
  // The side panel's MCP tool sizes: main calls the server with the app secret.
  CONNECTIONS_TOOL_CONTEXT: 'connections:tool-context',
  PUBLISH_WITH_APPROVAL: 'publish:with-approval',
  // Fired by the background token-refresh loop when consecutive failures hit
  // threshold (transient) or a 401 makes the refresh token permanently invalid.
  OAUTH_REFRESH_ERROR: 'oauth:refresh-error',
  // Runs the whole Google Picker flow: mints a short-lived access_token,
  // opens the picker in the OS browser (same loopback pattern as
  // OAUTH_CONNECT), and resolves with the files the user selected there.
  OAUTH_PICK_DRIVE_FILES: 'oauth:pick-drive-files',
  OAUTH_CANCEL_PICKER: 'oauth:cancel-picker',

  // MindsHub — split from oauth:connect so env writes only happen
  // after the user has chosen an LLM path (free users may never
  // commit Minds as the LLM if they go BYOK).
  MINDSHUB_LOGIN: 'mindshub:login',
  // Same loopback PKCE flow as MINDSHUB_LOGIN but entered through
  // Keycloak's registration form, with a callback window long enough to
  // survive the email-verification pause (ENG-917).
  MINDSHUB_SIGNUP: 'mindshub:signup',
  MINDSHUB_REFRESH: 'mindshub:refresh',
  MINDSHUB_FINALIZE: 'mindshub:finalize',
  MINDSHUB_GET_CACHED_TOKEN: 'mindshub:get-cached-token',
  // A MindsHub API key the user pasted in, instead of running on their
  // session credential. It goes to main rather than into the settings write
  // the rest of the form makes, because main is what stores it in the OS
  // keychain and hands it to the sidecar at runtime — keeping it out of
  // `.env`, out of `minds_api_key` and out of `providers_json`. An empty
  // value clears it and falls the app back to the session credential.
  MINDSHUB_SET_USER_KEY: 'mindshub:set-user-key',
  // Which MindsHub organization the credential this install presents names.
  // The read and the switch both live in main because the credential does:
  // the token store and the Keycloak switch are main-process, and the
  // renderer has no way to reach Keycloak (auth's CORS allowlist names
  // console origins only). Switching re-rolls the active-organization claim,
  // which is what the gateway reads to decide whose credits a turn spends.
  MINDSHUB_LIST_ORGS: 'mindshub:list-orgs',
  MINDSHUB_SWITCH_ORG: 'mindshub:switch-org',
  MINDSHUB_ARTIFACT_SHARE_PERMISSION: 'mindshub:artifact-share-permission',
  // The org's logo and icon: the renderer sends the URLs it got
  // from org-branding, main returns them as data: URIs and sets the app icon.
  MINDSHUB_BRAND_IMAGES: 'mindshub:brand-images',
  // Each org's switcher icon: org id → URL in, org id → data: URI out.
  MINDSHUB_ORG_ICON_URIS: 'mindshub:org-icon-uris',
  // Pushed main → renderer whenever the MindsHub token store changes
  // (login, silent refresh, logout, definitive session death). The
  // renderer's signed-in indicator subscribes to this instead of
  // depending solely on the promise of the sign-in call that happened
  // to initiate the flow (ENG-761: that promise can be lost — reload,
  // hung exchange — leaving the UI stuck on "Sign in" forever).
  MINDSHUB_AUTH_CHANGED: 'mindshub:auth-changed',
  // The local server has accepted a new (or cleared) inference credential.
  MINDSHUB_CREDENTIAL_CHANGED: 'mindshub:credential-changed',

  // App
  APP_READY: 'app:ready',
  APP_GET_PLATFORM: 'app:get-platform',
  APP_UI_VERSION: 'app:ui-version',
  OPEN_EXTERNAL: 'app:open-external',
  SHOW_ITEM_IN_FOLDER: 'shell:show-item-in-folder',
  // The voice call's actions on the computer (ENG-5766, computer-actions.ts):
  // open an installed app, start a Zoom call with a contact. macOS only.
  COMPUTER_ACTION: 'voice:computer-action',
  // The voice call's computer navigation (ENG-5770, computer-nav.ts): read the
  // front app's accessibility tree, act on one control, capture its window.
  COMPUTER_NAV: 'voice:computer-nav',
  // A floating widget's own window (ENG-5836, the owner's feedback): its page asks main to fit its
  // height, close it, open its task in Cowork, or pass "Ask about this" on (voice-widgets.ts).
  VOICE_WIDGET_WINDOW: 'voice:widget-window',
  // Pushed main → the main window: a widget's "Ask about this" (to the call, else its task) or "Open in Cowork".
  VOICE_WIDGET_ASK: 'voice:widget-ask',
  // Pushed main → a widget's page: a change said by voice, typed into its ask row and sent (W3).
  VOICE_WIDGET_FILL: 'voice:widget-fill',
  // Pushed main → a widget's page: "minimize the widget" by voice; the page folds itself as its − does.
  VOICE_WIDGET_FOLD: 'voice:widget-fold',
  // Pushed main → a generating widget's page: the task's next progress line, or its end (W4).
  VOICE_WIDGET_PROGRESS: 'voice:widget-progress',
  // Quit the app as the menu's Quit does, through the before-quit server drain.
  APP_QUIT: 'app:quit',
  // Pushed main → renderer when the main window hides/minimizes (false) or
  // shows/restores/focuses (true). Electron 39 starts the renderer with
  // MacWebContentsOcclusion disabled, so on macOS `document.visibilityState`
  // never reports a hidden or minimized window; polling gates combine both.
  APP_WINDOW_VISIBILITY: 'app:window-visibility',
  // Renderer → main, Linux only: the title row on screen, which the window's buttons fit (title-bar.ts).
  APP_TITLE_ROW: 'app:title-row',

  // First-class Code workspace (independent from the parked Coding Mode MVP).
  CODE_PICK_FOLDER: 'code:pick-folder',

  // Coding mode: detect a local `claude` CLI install, then relaunch a saved
  // claude-code-harness task in a real PTY embedded in its task view.
  CODING_DETECT_CLI: 'coding:detect-cli',
  CODING_TERMINAL_MODE: 'coding:terminal-mode',
  CODING_TERMINAL_START: 'coding:terminal-start',
  CODING_TERMINAL_DATA: 'coding:terminal-data',
  CODING_TERMINAL_INPUT: 'coding:terminal-input',
  CODING_TERMINAL_RESIZE: 'coding:terminal-resize',
  CODING_TERMINAL_EXIT: 'coding:terminal-exit',
  CODING_TERMINAL_IS_RUNNING: 'coding:terminal-is-running',
  CODING_TERMINAL_KILL: 'coding:terminal-kill',
  // Task deletion: CODING_INSPECT_TASK lists the work in the task's worktree
  // under <project>/.claude-mindshub/tasks/<taskId>/ and its branch for the
  // delete prompt. Once the conversation is deleted, CODING_REMOVE_TASK takes
  // the work the prompt named, stops the task's claude and waits for claude
  // itself to exit, and checks the worktree again. It keeps the worktree and
  // branch when claude doesn't exit in time, or that check fails or finds new
  // work, removes them otherwise, and answers what happened instead of
  // throwing. Both take the ids of the other tasks in the same delete, whose
  // branches don't count as holding a commit, and removals in one project run
  // one at a time.
  CODING_INSPECT_TASK: 'coding:inspect-task',
  CODING_REMOVE_TASK: 'coding:remove-task',

  /* The in-app browser's pane (browser-host.ts). Main answers these only from
     the app's own main frame. BROWSER_READY says this UI shows the in-app
     browser, which is when main registers it with the local server;
     BROWSER_STATE is pushed main → renderer on every change of a task's browser,
     and BROWSER_REGISTERED each time the local server takes the registration. */
  BROWSER_READY: 'browser:ready',
  BROWSER_SHOW: 'browser:show',
  BROWSER_HIDE: 'browser:hide',
  BROWSER_SET_BOUNDS: 'browser:set-bounds',
  BROWSER_NAVIGATE: 'browser:navigate',
  BROWSER_OPEN: 'browser:open',
  BROWSER_ACTIVATE_TAB: 'browser:activate-tab',
  BROWSER_CLOSE_TAB: 'browser:close-tab',
  BROWSER_TAKE_OVER: 'browser:take-over',
  BROWSER_HAND_BACK: 'browser:hand-back',
  BROWSER_ANSWER_LOGIN: 'browser:answer-login',
  BROWSER_ANSWER_DOWNLOAD: 'browser:answer-download',
  BROWSER_CLEAR_DATA: 'browser:clear-data',
  BROWSER_STATE: 'browser:state',
  BROWSER_REGISTERED: 'browser:registered',

  /* The name an artifact frame is mounted with, which gives it the server
     routes of that artifact only (server-frame-access.ts). */
  ARTIFACT_FRAME_REGISTER: 'artifact-frame:register',

  /* "Talk to your Mac" (computer-host.ts, ENG-5748). Settings reads the
     feature's status (permissions, helper, shortcut) and hears it change on
     COMPUTER_STATUS; COMPUTER_REFRESH asks main to read the server's switch
     again after a settings save. The floating widget's renderer hears its
     state on COMPUTER_WIDGET_STATE and the talk key on COMPUTER_TALK, and
     sends its confirm answers, its pill's rect, the request it submitted and
     the end of its turn. COMPUTER_OPEN_SETTINGS is pushed to the main window
     when the tray asks for Settings. */
  COMPUTER_STATUS_GET: 'computer:status-get',
  COMPUTER_STATUS: 'computer:status',
  COMPUTER_REFRESH: 'computer:refresh',
  COMPUTER_SET_SHORTCUT: 'computer:set-shortcut',
  COMPUTER_OPEN_PRIVACY: 'computer:open-privacy',
  COMPUTER_REQUEST_PERMISSION: 'computer:request-permission',
  COMPUTER_WIDGET_STATE: 'computer:widget-state',
  COMPUTER_TALK: 'computer:talk',
  COMPUTER_CONFIRM_ANSWER: 'computer:confirm-answer',
  COMPUTER_PILL_RECT: 'computer:pill-rect',
  COMPUTER_SUBMIT_TEXT: 'computer:submit-text',
  COMPUTER_TURN_ENDED: 'computer:turn-ended',
  // The widget's turn streamed something (text, progress, a tool result): its idle clock starts over.
  COMPUTER_TURN_ACTIVITY: 'computer:turn-activity',
  // Right-click on the widget's orb: main pops up its native menu there.
  COMPUTER_ORB_MENU: 'computer:orb-menu',
  // The orb's dock of minimized widgets: restore (where to fly), show, close.
  COMPUTER_WIDGET_DOCK: 'computer:widget-dock',
  /* The widget's voice is the app's voice call, run by the app's window: the
     widget asks for call actions (CALL_REQUEST), main hands them to the app's
     window (CALL_CONTROL), which reports the call back (CALL_STATE). Typed
     requests run in main; TURN_CANCEL stops one. */
  COMPUTER_CALL_REQUEST: 'computer:call-request',
  COMPUTER_CALL_CONTROL: 'computer:call-control',
  // ENG-5836: Anton's desktop tool, main to the voice call in the main window and its answer back.
  COMPUTER_ANTON_REQUEST: 'computer:anton-request',
  COMPUTER_ANTON_REPLY: 'computer:anton-reply',
  COMPUTER_CALL_STATE: 'computer:call-state',
  COMPUTER_TURN_CANCEL: 'computer:turn-cancel',
  COMPUTER_TRAY_LABELS: 'computer:tray-labels',
  COMPUTER_OPEN_SETTINGS: 'computer:open-settings',
  /* Whether the widget's voice is available (the server's voice_available):
     the talk key starts a call on its down edge only then. */
  COMPUTER_VOICE_AVAILABLE: 'computer:voice-available',
} as const;
