# Runs the Factory from source on the factory-m0 branch. Clone this repository
# alongside cowork-server and anton on factory-m0, as FACTORY-START.md shows,
# then run make from this checkout or any of its worktrees.
#
#   make dev     build this checkout and start it as the Factory's dev run on
#                production MindsHub, with the sidecar from SERVER_CHECKOUT.
#                FACTORY-DEV.md has the recipe.
#   make test    test Comments, Factory Projects, health, the Factory window, the
#                Library, New work item and skills here and in SERVER_CHECKOUT.
#                Install the frontend with npm ci, then run
#                ./node_modules/.bin/playwright install chromium.
#
# SERVER_CHECKOUT is the cowork-server checkout both targets pair with: the
# cowork-server worktree on this checkout's branch, or else the cowork-server
# checkout beside this repository's main checkout. Set SERVER_CHECKOUT=<path>
# to name another.

SHELL := /bin/bash
MAKEFILE := $(lastword $(MAKEFILE_LIST))
.DEFAULT_GOAL := help
.NOTPARALLEL:
.PHONY: help test dev

# The checkout or worktree this Makefile sits in, which `make dev` builds.
CHECKOUT := $(patsubst %/,%,$(dir $(abspath $(MAKEFILE))))
# The folder that holds this repository's main checkout, found from a worktree too.
GIT_COMMON := $(shell git -C "$(CHECKOUT)" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)
CHECKOUTS_DIR ?= $(abspath $(dir $(GIT_COMMON))..)
# The branch of the checkout this Makefile sits in.
BRANCH := $(shell git -C "$(CHECKOUT)" branch --show-current 2>/dev/null)
# Use the matching branch in a sibling repository when present.
paired_checkout = $(or $(if $(BRANCH),$(shell git -C "$(CHECKOUTS_DIR)/$(1)" worktree list --porcelain 2>/dev/null \
  | awk -v want='branch refs/heads/$(BRANCH)' '/^worktree /{dir=substr($$0, 10)} $$0 == want {print dir; exit}')),$(CHECKOUTS_DIR)/$(1))
SERVER_CHECKOUT ?= $(call paired_checkout,cowork-server)
ANTON_CHECKOUT ?= $(call paired_checkout,anton)
# `make test`'s own sidecar environment. `make dev` runs the sidecar from the
# checkout's .venv, and syncing that to the lock would put the locked Anton back
# under a running factory. uv writes a .gitignore into the folder it makes. A
# direct vitest run uses the same folder (tests/paired-sidecar-environment.ts).
TEST_VENV := $(abspath $(SERVER_CHECKOUT))/.venv-make-test

help: ## list the targets
	@grep -E '^[a-z]+:.*## ' "$(MAKEFILE)" | sed -E 's/:.*## /|/' | awk -F'|' '{printf "  make %-8s %s\n", $$1, $$2}'
	@printf '\nSERVER_CHECKOUT: %s\nANTON_CHECKOUT: %s\n' "$(SERVER_CHECKOUT)" "$(ANTON_CHECKOUT)"

test: ## test Comments, Factory Projects, health, the Factory window, the Library, New work item, the Terminal, Factory skills and the skill reader
	@cd "$(CHECKOUT)" || exit $$?; \
	scan_status=0; \
	LC_ALL=C grep -FriInH -- inbox \
	  src/renderer/cowork/components/artifact/ \
	  src/renderer/cowork/components/doc/ \
	  src/renderer/cowork/lib/commentFixRequest.js \
	  src/renderer/cowork/lib/commentsReducer.test.js \
	  src/renderer/cowork/lib/letterTile.js \
	  "$(SERVER_CHECKOUT)/cowork/services/comments_layer.py" || scan_status=$$?; \
	case "$$scan_status" in \
	  0) echo "Use Comments for the comments panel in the files listed above." >&2; exit 1 ;; \
	  1) ;; \
	  *) exit "$$scan_status" ;; \
	esac
	@cd "$(SERVER_CHECKOUT)" && UV_PROJECT_ENVIRONMENT="$(TEST_VENV)" uv sync --locked --group dev
	@uv pip install --python "$(TEST_VENV)" --no-deps --editable "$(ANTON_CHECKOUT)"
	@uv pip check --python "$(TEST_VENV)"
	@cd "$(CHECKOUT)" && UV_NO_SYNC=1 UV_PROJECT_ENVIRONMENT="$(TEST_VENV)" FACTORY_SIDECAR_CHECKOUT="$(SERVER_CHECKOUT)" npm test -- \
	  src/renderer/cowork/components/markdown/markdownReader.test.jsx \
	  src/renderer/cowork/components/markdown/markdownEditorText.test.ts src/renderer/cowork/components/markdown/MarkdownEditor.test.tsx \
	  src/renderer/cowork/components/markdown/markdownCommands.test.ts src/renderer/cowork/components/markdown/htmlToMarkdown.test.ts \
	  src/renderer/cowork/components/markdown/needsYourWord.test.ts \
	  src/renderer/cowork/components/markdown/MarkdownEditorFormat.test.tsx \
	  src/renderer/cowork/components/markdown/LazyMarkdownEditor.test.jsx \
	  src/renderer/cowork/components/artifact/ \
	  src/renderer/cowork/components/doc/ \
	  src/renderer/cowork/lib/commentsReducer.test.js \
	  src/renderer/cowork/lib/pathBasename.test.ts src/renderer/cowork/lib/textSlot.test.tsx \
	  src/renderer/cowork/lib/repositoryMemory.test.ts src/renderer/cowork/lib/formatTime.test.js \
	  src/renderer/cowork/components/InlineCode.test.tsx \
	  src/renderer/cowork/lib/clickFocus.test.ts src/renderer/cowork/App.keepsClickFocus.test.js \
	  src/renderer/cowork/components/Composer.modelControl.test.jsx \
	  src/main/factory/ \
	  src/main/coding-pty-host.test.ts src/main/coding-mode.test.ts \
	  src/main/coding-anthropic.test.ts src/main/coding-resume.test.ts src/main/coding-terminal.test.ts \
	  src/main/minds-credential.test.ts src/renderer/cowork/components/CodingTerminal.test.jsx \
	  src/main/updater.quit.test.ts src/main/shell-auto-update-runtime.quit.test.ts \
	  src/main/sign-out.test.ts src/main/quit-signals.test.ts src/main/server-process.test.ts \
	  src/main/minds-auth.test.ts src/main/minds-auth.orgs.test.ts \
	  src/renderer/QuitConfirmHost.test.tsx \
	  src/main/server-token-listener.test.ts \
	  src/main/pending-records-delete.test.ts src/main/migration-backup.test.ts \
	  src/main/pending-records-delete.transient-lock.test.ts src/main/migration-backup.marker-rename.test.ts \
	  src/main/minds-auth.orgs.test.ts src/renderer/platform/host.test.ts \
	  src/main/server-process.test.ts src/renderer/cowork/hooks/useMindsOrgs.test.jsx \
	  src/main/uv-paths.test.ts \
	  src/renderer/cowork/factory/ \
	  src/renderer/cowork/api.answerSource.test.jsx src/renderer/cowork/components/ui/ActionBar.test.tsx \
	  src/renderer/cowork/terminal/ \
	  src/renderer/cowork/components/SearchModal.test.jsx src/renderer/cowork/App.shortcuts.test.jsx \
	  src/renderer/cowork/components/collection/useCollectionShortcut.test.jsx src/renderer/cowork/components/collection/PageHeader.test.tsx \
	  src/shared/restart-confirmation.test.ts src/renderer/RestartConfirmHost.test.tsx src/renderer/platform/restart-guard.test.ts \
	  src/main/updater.apply.test.ts src/main/shell-install-order.test.ts \
	  src/main/shell-auto-update-runtime.test.ts src/main/shell-auto-update-runtime.boot.test.ts \
	  src/renderer/cowork/components/Composer.test.jsx src/renderer/cowork/code/CodeComposer.test.tsx \
	  src/shared/factory-notifications.test.ts src/shared/factory-permission.test.ts src/shared/factory-resume.test.ts \
	  src/renderer/cowork/components/Sidebar.test.jsx \
	  src/renderer/cowork/App.projectRoute.test.jsx \
	  src/renderer/platform/factory-launch.test.ts src/renderer/platform/factory-send-queue.test.ts \
	  src/shared/factory-launch.test.ts src/renderer/cowork/views/ChatView.askUserOrder.test.jsx \
	  src/renderer/cowork/views/ChatView.generatedImage.test.jsx src/renderer/cowork/components/GeneratedImageCard.test.jsx \
	  src/renderer/cowork/lib/generatedImage.test.js \
	  src/shared/factory-contract.test.ts src/shared/claude-submit-text.test.ts \
	  src/shared/factory-send-queue.test.ts \
	  src/shared/factory-cli.test.ts \
	  src/shared/ipc-channels.test.ts \
	  src/renderer/cowork/components/project/repositoryRules.test.ts \
	  src/renderer/cowork/components/project/ProjectRepositories.test.jsx \
	  src/renderer/cowork/code/ProjectSettingsModal.test.tsx \
	  src/renderer/cowork/code/useCodeTaskList.test.tsx src/renderer/cowork/code/useCodeModeLifecycle.test.tsx \
	  src/renderer/cowork/code/DeliveryAutomationMonitor.test.tsx src/renderer/cowork/code/TaskAttentionBar.test.tsx \
	  src/renderer/cowork/code/CodeView.test.tsx \
	  src/renderer/cowork/code/EventTimeline.test.tsx src/renderer/cowork/code/EventTimeline.turns.test.tsx \
	  src/renderer/cowork/code/TerminalScreen.test.tsx src/renderer/cowork/components/CodingTerminal.test.jsx \
	  src/renderer/cowork/views/UtilitiesView.permissions.test.jsx src/renderer/cowork/views/settings/settingsNavigation.factory.test.js \
	  src/renderer/cowork/lib/lessonLines.test.ts \
	  src/renderer/cowork/views/settings/SettingsView.memoryMode.test.jsx src/renderer/cowork/views/settings/SettingsView.factory.test.jsx \
	  src/renderer/cowork/views/settings/SettingsView.standards.test.jsx \
	  src/renderer/cowork/views/SkillsView.orgSharing.test.jsx src/renderer/cowork/views/SkillsView.permissions.test.jsx \
	  src/renderer/cowork/views/SkillsView.adapt.test.jsx src/renderer/cowork/api.skillAdapt.test.js \
	  src/renderer/cowork/views/SkillsView.layers.test.jsx src/renderer/cowork/views/skillRowLayer.test.ts \
	  src/renderer/cowork/lib/skillAdaptContract.test.ts src/renderer/cowork/lib/skillsStore.adapt.test.jsx \
	  src/renderer/cowork/components/SkillCard.permissions.test.jsx src/renderer/cowork/code/DiffPatchView.test.tsx \
	  src/renderer/cowork/views/settings/UpdatesSection.factory.test.jsx \
	  src/renderer/cowork/views/settings/UpdatesSection.health.test.jsx
	@cd "$(CHECKOUT)" && npm run test:e2e -- --config e2e/config/playwright.harness-menu.config.ts
	@cd "$(CHECKOUT)" && npm run test:e2e -- --config e2e/config/playwright.rule-input.config.ts
	@cd "$(CHECKOUT)" && npm run test:e2e -- --config e2e/config/playwright.library-mermaid.config.ts --project chromium
	@cd "$(CHECKOUT)" && npm run test:e2e -- --config e2e/config/playwright.library-reader.config.ts
	@cd "$(CHECKOUT)" && npm run test:e2e -- --config e2e/config/playwright.skill-reader.config.ts
	@cd "$(SERVER_CHECKOUT)" && "$(TEST_VENV)/bin/python" -m pytest -q \
	  tests/factory/test_search.py tests/factory/test_notifier_cursor.py \
	  tests/factory/test_library_pages.py tests/factory/test_library_versions.py tests/factory/test_library_threads.py tests/factory/test_thread_dispatch.py \
	  tests/factory/test_library_read_state.py tests/factory/test_library_actions.py tests/factory/test_library_reminders.py \
	  tests/factory/test_library_trash.py tests/factory/test_library_file_state.py \
	  tests/factory/test_library_page_files.py tests/factory/test_library_pasted_images.py \
	  tests/factory/test_library_page_file_path.py tests/factory/test_release_gate_both_ways.py \
	  tests/factory/test_stop_commands.py tests/factory/test_session_transitions.py \
	  tests/factory/test_wrap_up.py tests/factory/test_wrap_up_hooks.py tests/factory/test_engine_wrap_up.py tests/factory/test_resume_card.py \
	  tests/factory/test_session_state_contract.py tests/factory/test_session_records.py \
	  tests/factory/test_factory_event_append.py tests/factory/test_measurement_timing.py \
	  tests/factory/test_factory_contract.py \
	  tests/factory/test_records_delete.py tests/factory/test_records_delete_routes.py \
	  tests/factory/test_factory_write_path.py tests/factory/test_mindshub_reads.py \
	  tests/test_migration_backup.py tests/test_coding_endpoint_errors.py tests/test_cowork_home.py \
	  tests/factory/test_factory_connection_rules.py tests/factory/test_factory_backup.py tests/test_binary_file_descriptors.py \
	  tests/test_coding_codex_threads.py \
	  tests/factory/test_starter_skills.py tests/test_factory_skill_isolation.py tests/test_skill_adaptation.py \
	  tests/factory/test_library_preferences.py tests/test_window_proof_pin.py tests/test_window_proof_matrix.py \
	  tests/factory/test_start_box.py tests/factory/test_start_own_picks.py tests/factory/test_launch_go.py \
	  tests/test_factory_skill_layers.py tests/factory/test_team_skill_layer.py tests/factory/test_skill_layer_routes.py tests/factory/test_skill_dependency_routes.py \
	  tests/test_coding_codex_models.py \
	  tests/test_claude_tab_access.py tests/factory/test_factory_credentials.py tests/test_capability_tokens.py \
	  tests/test_runtime_credential.py tests/test_coding_anthropic_proxy.py tests/test_coding_inference_auth_wiring.py \
	  tests/factory/test_note_continuation.py tests/factory/test_note_continuation_worktree.py tests/factory/test_session_resume.py \
	  tests/factory/test_shared_context.py tests/factory/test_shared_context_reads.py tests/factory/test_shared_context_matrix.py \
	  tests/factory/test_library_links.py \
	  tests/factory/test_hosted_tab_relaunch.py tests/factory/test_hosted_tab_restorable.py tests/factory/test_stop_effort.py \
	  tests/factory/test_codex_tab.py tests/factory/test_codex_hook_adapter.py tests/factory/test_codex_tab_handoffs.py \
	  tests/factory/test_codex_permission_asks.py tests/factory/test_codex_tab_telemetry_asks.py \
	  tests/factory/test_codex_tab_accounting.py tests/factory/test_codex_measurements.py tests/factory/test_codex_telemetry_health.py \
	  tests/factory/test_engine_plan_go.py \
	  tests/factory/test_session_end.py tests/factory/test_hosted_tab_end.py \
	  tests/factory/test_permission_setting.py tests/factory/test_go_records.py \
	  tests/factory/test_coordinator*.py tests/factory/test_work_item_suggest.py tests/test_factory_version.py \
	  tests/factory/test_worktrees.py tests/factory/test_branch_worktrees.py \
	  tests/factory/test_worktree_roots.py tests/factory/test_worktree_cleanup.py tests/factory/test_worktree_folder_settings.py tests/factory/test_factory_worktree_folder_lifecycle.py \
	  tests/factory/test_handoffs.py tests/factory/test_handoff_answers.py tests/factory/test_handoff_engine_roles.py \
	  tests/factory/test_plan_estimates.py tests/factory/test_plan_estimate_storage.py tests/factory/test_review_finding_counts.py tests/factory/test_work_item_took.py \
	  tests/factory/test_next_agent_http.py tests/factory/test_next_agent_both_ways.py \
	  tests/factory/test_worktree_ports.py tests/test_coding_repository_setup.py \
	  tests/factory/test_pr_attribution.py tests/factory/test_pr_records.py tests/factory/test_ask_http.py \
	  tests/factory/test_kind_of_work.py tests/factory/test_factory_lineage.py \
	  tests/factory/test_claude_hook_mapping.py tests/factory/test_claude_transcript.py tests/factory/test_factory_hooks_transport.py \
	  tests/factory/test_claude_hook_integration.py tests/factory/test_claude_hook_run_boundaries.py \
	  tests/factory/test_claude_agent_view.py tests/factory/test_claude_agent_view_both_ways.py \
	  tests/factory/test_claude_dialog_asks.py tests/factory/test_dialog_asks_both_ways.py \
	  tests/factory/test_claude_2_1_337_recordings.py tests/factory/test_claude_hook_decisions.py \
	  tests/factory/test_requires_user_interaction_fixture.py tests/factory/test_claude_dialog_takeover.py \
	  tests/factory/test_launch_frame.py tests/factory/test_claude_permission_grants.py tests/factory/test_claude_permission_verdict.py \
	  tests/factory/test_managed_hook_watch.py tests/factory/test_managed_settings_store.py tests/factory/test_otlp_receiver.py tests/factory/test_otlp_hosted_pricing.py tests/factory/test_claude_proxy_rollback.py \
	  tests/factory/test_project_connections.py tests/factory/test_connector_reads.py \
	  tests/factory/test_factory_mcp.py tests/factory/test_factory_engine_mcp.py tests/factory/test_harness_memory_reads.py \
	  tests/factory/test_mail*.py \
	  tests/factory/test_work_item_repositories.py \
	  tests/factory/test_linear_provider.py tests/factory/test_linear_writes.py tests/factory/test_linear_handoff.py \
	  tests/factory/test_linear_permission_hooks.py tests/factory/test_anton_ticket_line.py tests/factory/test_linear_both_ways.py \
	  tests/factory/test_mcp_questions.py tests/factory/test_mcp_bridge.py tests/factory/test_ask_hunks.py \
	  tests/test_coding_codex_config.py tests/test_coding_codex_adapter.py tests/factory/test_ask_records.py \
	  tests/test_harness_turn_memory.py tests/factory/test_rule_cards.py tests/factory/test_memory_versions.py tests/factory/test_memory_change_versions.py tests/factory/test_memory_change_asks.py \
	  tests/factory/test_repository_facts.py tests/factory/test_shell_commands.py tests/factory/test_late_tool_steps.py \
	  tests/factory/test_codex_mcp_inventory.py tests/factory/test_native_engine_launch.py tests/factory/test_engine_launch.py tests/factory/test_engine_events.py \
	  tests/factory/test_library_outside_replay.py \
	  tests/factory/test_library_watcher.py tests/factory/test_memory_watch.py \
	  tests/factory/test_standards.py tests/factory/test_standards_store.py tests/factory/test_standards_memory_folder.py \
	  tests/factory/test_standards_launch.py tests/factory/test_standards_both_ways.py \
	  tests/test_memory_layout.py tests/test_memory_migration.py \
	  tests/factory/test_library_source_pages.py tests/factory/test_source_text.py \
	  tests/factory/test_factory_checkout.py tests/factory/test_factory_coverage.py tests/factory/test_factory_coverage_contract.py \
	  tests/factory/test_usage_summary.py tests/factory/test_hook_timings.py \
	  tests/factory/test_tray_*.py tests/factory/test_send_records.py tests/factory/test_sign_off_line.py tests/factory/test_sign_off_both_ways.py \
	  tests/factory/test_session_continue.py \
	  tests/factory/test_branch_names.py tests/factory/test_branch_prefix.py \
	  tests/factory/test_work_item_branch.py tests/factory/test_work_item_patch.py tests/factory/test_todo_capture.py tests/factory/test_todo_comments.py \
	  tests/factory/test_lifecycle_replay.py tests/factory/test_work_item_close_worktree.py tests/factory/test_work_item_lifecycle.py tests/factory/test_close_handoff.py tests/factory/test_work_item_cleanup.py tests/factory/test_work_item_cost.py \
	  tests/factory/test_work_item_uuid_migration.py tests/factory/test_work_item_id_columns.py \
	  tests/factory/test_work_item_events_http.py tests/factory/test_work_item_history_indexes.py \
	  tests/factory/test_anton_events.py tests/factory/test_anton_asks_http.py tests/factory/test_ask_broker.py \
	  tests/factory/test_anton_launch.py tests/factory/test_anton_turn_workspace.py \
	  tests/factory/test_anton_chat_visibility.py tests/factory/test_anton_connector_writes.py \
	  tests/factory/test_anton_factory_connections.py tests/factory/test_anton_factory_prompt.py \
	  tests/factory/test_anton_folder_ignore.py tests/factory/test_launch_frame_contract.py \
	  tests/test_ask_user_flag.py tests/factory/test_worktree_file_route.py tests/test_agent_prompt_tools.py \
	  tests/factory/test_anton_bridge.py tests/factory/test_anton_tools_both_ways.py tests/test_anton_factory_turns.py \
	  tests/factory/test_anton_wrap_up.py tests/factory/test_anton_wrap_up_races.py tests/factory/test_latest_page_ranking.py \
	  tests/factory/test_agents_preferences.py tests/factory/test_factory_event_stream_http.py tests/factory/test_inbox_new.py \
	  tests/test_answer_broker.py tests/test_answer_broker_extend.py tests/test_cowork_elicitor.py \
	  tests/test_answer_source_hook.py tests/test_conversation_deleted_hook.py \
	  tests/test_turn_observers.py tests/test_turn_picks_context.py tests/factory/test_anton_picks_http.py \
	  tests/factory/test_factory_session_events_http.py tests/factory/test_session_picks.py \
	  tests/factory/test_work_items.py tests/test_coding_redaction.py \
	  tests/test_factory_version.py

dev: ## build this checkout and start it on production MindsHub with the sidecar from SERVER_CHECKOUT; RUN=<name> starts a named run beside the plain one
	@cd "$(CHECKOUT)" && scripts/factory-dev.sh $(if $(RUN),--run "$(RUN)") "$(SERVER_CHECKOUT)" "$(ANTON_CHECKOUT)"
