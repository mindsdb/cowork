import { defineConfig } from 'vitest/config';
import react, { reactCompilerPreset } from '@vitejs/plugin-react';
import babel from '@rolldown/plugin-babel';
import DurationSequencer from './tests/shard-sequencer.mjs';

const compilerPreset = reactCompilerPreset();

// Main (node), renderer (happy-dom), and compiled credential-refresh regressions.
// setupFiles must be listed per project — root-level ones don't reach projects.
export default defineConfig({
  /* Renderer tests run as the hosted web build, a web build with the platform
     UI on, unless they mock lib/deployment or lib/buildTarget. */
  define: { __PLATFORM_UI__: 'true', __WEB_BUILD__: 'true' },
  plugins: [react()],
  test: {
    // `--shard` splits by recorded time; see tests/shard-sequencer.mjs.
    sequence: { setupFiles: 'list', sequencer: DurationSequencer },
    /* Vitest never loads the renderer's Vite config, so the document preview
       bundles and their registry are generated here before any test imports them.
       The paired sidecar's tests get make test's own environment. */
    globalSetup: ['scripts/preview-bundles.mjs', 'tests/paired-sidecar-environment.ts'],
    /* The generator runs on Node's own loader in its tests, as it does in the
       npm hooks, so its import() of a renderer's build.config.mjs works. */
    server: { deps: { external: [/\/scripts\/preview-bundles\.mjs$/] } },
    // Floors are measured values — raise them as coverage grows, never lower.
    // `include` = whole src tree, so new untested modules count against them.
    coverage: {
      provider: 'v8',
      // coverage-final.json holds each covered place, for scripts/coverage-parity.mjs.
      reporter: ['text', 'html', 'json-summary', 'json'],
      include: ['src/**/*.{ts,tsx,js,jsx}'],
      exclude: ['**/*.test.*', '**/*.d.ts', 'src/**/main.tsx', 'src/**/*.config.*'],
      thresholds: {
        statements: 1.6,
        branches: 1.5,
        lines: 1.7,
        'src/main/update-logic.ts': { statements: 100, branches: 100 },
        // The validators a packaged build runs. They were inline in the IPC
        // handler and covered by nothing; pinned here so the tests that made
        // them assertable cannot quietly go away again.
        'src/main/provider-validation.ts': { statements: 86, branches: 80 },
        'src/main/minds-urls.ts': { statements: 96, branches: 89 },
        'src/main/server-source.ts': { statements: 100, branches: 90 },
        'src/shared/server-status.ts': { statements: 100, branches: 100 },
        'src/shared/minds-endpoint.ts': { statements: 100, branches: 100 },
        // The deployment brand's reader and page tags. A field check that stops
        // running fails nowhere visible: the page just shows stock text, or
        // shows a brand value it should have dropped.
        'src/shared/deployment-brand.ts': { statements: 100, branches: 100 },
        'src/renderer/lib/deploymentBrand.ts': { statements: 100, branches: 100 },
        // The brand's style defaults and the pause on a failed load, which
        // keeps a broken deploy from overwriting a browser's saved style.
        'src/renderer/lib/skins.ts': { statements: 91, branches: 97 },
        // The style lock's hold on the corner and phone top-bar buttons.
        'src/renderer/cowork/lib/displayToggle.ts': { statements: 100, branches: 100 },
        'src/main/server-process.ts': { statements: 60, branches: 45 },
        // The sign-out sequence and the sidecar restart it no longer waits for.
        // Pinned for the same reason as the entries above: the ordering has no
        // visible failure mode. A reply that starts waiting on the restart
        // again looks exactly like a slow machine, which is how it shipped and
        // trapped a tester on "Signing out…" for minutes; and a flush that
        // silently stops running leaves a signed-out install with the previous
        // user's provider objects still in memory.
        'src/main/sign-out.ts': { statements: 97, branches: 100 },
        'src/main/sign-out-restart.ts': { statements: 100, branches: 87 },
        // Boot routing with the sidecar down. A branch that stops running sends
        // signed-in users to sign-in, which looks like an ordinary session loss.
        'src/main/boot-configured.ts': { statements: 100, branches: 100 },
        'src/renderer/cowork/hooks/useLogout.ts': { statements: 100, branches: 93 },
        'src/main/ui-updater.ts': { statements: 75, branches: 68 },
        'src/renderer/platform/host.ts': { statements: 38, branches: 32 },
        // What a comparison treats as the same question, a finished turn and a
        // continued side's cut-off. A wrong answer here reads as a plausible
        // screen, so the tests that pin it stay pinned.
        'src/renderer/cowork/lib/compareSides.ts': { statements: 98, branches: 93 },
        // The liveness decision and its store. Pinned for the same reason as the
        // entries above: these exist because a stale artifact card shipped, and
        // the value is entirely in the branch table that proves each fail-open
        // guard still fires.
        'src/renderer/cowork/lib/artifactLiveness.ts': { statements: 97, branches: 91 },
        'src/renderer/cowork/lib/artifactsStore.js': { statements: 85, branches: 74 },
        // The MindsHub credential hand-over. Nothing about it is visible at
        // runtime — a push that silently stops happening looks exactly like a
        // signed-out app — so the branch table is the only thing that proves
        // the sidecar-down, refusal and network-failure paths still return
        // false instead of throwing, and that sign-out clears both stores.
        'src/main/minds-credential.ts': { statements: 100, branches: 100 },
        // The workspace selector's two pure modules. Both are entirely
        // fail-closed logic: the hook decides whether a surface appears at all
        // and drops a read that resolved for the previous account, and the tile
        // decides a colour that must not move when a workspace is renamed.
        // Neither has a visible failure mode, so the branch table is the only
        // thing that proves the guards still fire.
        'src/renderer/cowork/hooks/useHubWorkspaces.ts': { statements: 100, branches: 100 },
        'src/renderer/cowork/lib/letterTile.ts': { statements: 100, branches: 100 },
        'src/renderer/cowork/components/WorkspaceSelector.jsx': { statements: 100, branches: 90 },
        // Which organization an API key is minted in. Same reasoning one level
        // up: a key in the wrong organization looks exactly like a key in the
        // right one until the bill arrives somewhere nobody expected.
        'src/shared/minds-orgs.ts': { statements: 100, branches: 100 },
        'src/renderer/cowork/hooks/useMindsOrgs.js': { statements: 100, branches: 100 },
        // Which account's data root the sidecar is pointed at, and the browser
        // caches that outlive a switch. Same reasoning as the entries above and
        // then some: every branch here is a fail-closed guard whose failure is
        // invisible at runtime — one account quietly reading another's tasks
        // looks exactly like reading its own. The branch table is the only thing
        // that proves the refusals still fire.
        'src/main/account-data.ts': { statements: 99, branches: 98 },
        'src/renderer/cowork/lib/accountLocalState.ts': { statements: 90, branches: 94 },
        /* Whether a skill offers "Who can use it". A missing server flag must
           read as no on the desktop too, and a control that wrongly appears
           looks like a working feature until its request is refused. */
        'src/renderer/cowork/lib/skillSharing.ts': { statements: 100, branches: 100 },
        /* The desktop in-app browser's guards: the bridge's request checks,
           the profile's lockdown and destination refusals, the host's
           downloads and account moves, and the tasks' control and caps. A
           refusal that stops firing looks like a browser that works, so the
           branch table is what proves each one still does. */
        'src/main/browser-bridge.ts': { statements: 86, branches: 78 },
        'src/main/browser-profile.ts': { statements: 91, branches: 88 },
        'src/main/browser-host.ts': { statements: 89, branches: 78 },
        'src/main/browser-sessions.ts': { statements: 94, branches: 84 },
        /* Whether a page settled after a step. A request left counted looks like
           a slow page, so the branch table proves each request still ends. */
        'src/main/browser-requests.ts': { statements: 98, branches: 88 },
        /* The web commit hold's card and the web pane's viewer link. A card
           answered without the browser's approval, or a frame for another
           session's viewer, looks like a working page. */
        'src/renderer/cowork/lib/browserApproval.js': { statements: 98, branches: 95 },
        'src/renderer/cowork/lib/browserSession.js': { statements: 98, branches: 95 },
        // The doc editor's decisions, kept out of its components to be tested
        // directly: what each key and menu does to the doc, where a popover
        // goes, a chart's scale and marks, and which artifacts open as docs
        // (and as which page outside the app).
        'src/renderer/cowork/components/doc/canvasOps.js': { statements: 100, branches: 100 },
        'src/renderer/cowork/components/doc/menuOps.ts': { statements: 100, branches: 100 },
        'src/renderer/cowork/components/doc/chartGeometry.js': { statements: 100, branches: 95 },
        'src/renderer/cowork/components/doc/docArtifact.ts': { statements: 100, branches: 100 },
        // The block menu's options, as data: a slip there copies, moves or
        // deletes the wrong block, which nothing on screen flags.
        'src/renderer/cowork/components/doc/blockMenu.ts': { statements: 100, branches: 100 },
        // The doc's op engine and its escaping, and the write queue. Their
        // failures are silent: a block shown twice, an edit dropped while
        // the doc's writer is away. Only the branch table shows the guards
        // still fire.
        'src/renderer/cowork/components/doc/docModel.js': { statements: 97, branches: 90 },
        'src/renderer/cowork/components/doc/blockIdentity.ts': { statements: 97, branches: 90 },
        'src/renderer/cowork/components/doc/useDoc.js': { statements: 98, branches: 96 },
        // The chat's side of docs: how the area splits, and what a message
        // carries about the doc beside it. A doc_context that quietly goes
        // missing (or rides on the wrong message) looks like an agent that
        // didn't read the page.
        'src/renderer/cowork/components/doc/docLayout.js': { statements: 100, branches: 100 },
        'src/renderer/cowork/lib/docViewContext.ts': { statements: 100, branches: 100 },
        // Which doc sits beside which chat, and what its requests send. A doc
        // left beside the next conversation, or one that never opens when the
        // agent makes it, looks like an agent that did nothing.
        'src/renderer/cowork/components/doc/useDocBesideChat.js': { statements: 78, branches: 43 },
        // How a doc read or write's answer becomes an error (its status, code
        // and words), and when an edit is given up on as timed out: useDoc
        // decides from these whether to send it again, reread, or drop it.
        'src/renderer/cowork/components/doc/docApi.js': { statements: 67, branches: 72 },
        // Version history: which version a row names and when, and which
        // blocks read differently now. A wrong time or mark sends someone
        // back to the version they didn't mean, and the list, the preview
        // and the restore all go through the hook.
        'src/renderer/cowork/components/doc/versionHistory.js': { statements: 100, branches: 100 },
        'src/renderer/cowork/components/doc/useVersionHistory.js': { statements: 98, branches: 90 },
      },
    },
    projects: [
      {
        extends: true, // inherit root plugins (react) + settings
        test: {
          name: 'main',
          environment: 'node',
          // tests/voice-computer: the voice computer control evals' offline suites (ENG-5836).
          include: ['src/main/**/*.test.ts', 'src/shared/**/*.test.ts', 'tests/voice-computer/**/*.test.ts'],
          setupFiles: ['tests/setup-env.ts'],
        },
      },
      {
        extends: true, // inline projects do NOT inherit root plugins by default
        test: {
          name: 'renderer',
          environment: 'happy-dom',
          include: ['src/renderer/**/*.test.{js,jsx,ts,tsx}'],
          setupFiles: ['tests/setup-env.ts', 'tests/setup-renderer.ts'],
        },
      },
      {
        extends: true,
        plugins: [babel({ presets: [{
          ...compilerPreset,
          rolldown: {
            ...compilerPreset.rolldown,
            // Match the renderer build, including in Vitest's SSR environment.
            // The preset otherwise skips it and silently tests uncompiled code.
            applyToEnvironmentHook: () => true,
          },
        }] })],
        test: {
          name: 'renderer-compiled',
          environment: 'happy-dom',
          include: [
            // App/Settings regressions import these compiled consumers too. Run
            // their dedicated cases so coverage includes both execution forms.
            'src/renderer/cowork/hooks/useLogout.test.js',
            // The production build compiles the pane: its memoized handlers read state during render.
            'src/renderer/cowork/components/artifact/LiveAppPreview.test.jsx',
            'src/renderer/cowork/components/artifact/ArtifactViewerBody.liveApp.test.jsx',
            'src/renderer/cowork/components/WorkspaceSelector.test.jsx',
            'src/renderer/cowork/App.appearancePreview.test.jsx',
            'src/renderer/cowork/App.updateRestart.test.jsx',
            'src/renderer/cowork/views/settings/SettingsView.providerTestPending.test.jsx',
            'src/renderer/cowork/views/settings/SettingsView.providerTesting.test.jsx',
            'src/renderer/cowork/views/settings/useSettingsDraft.test.jsx',
            'src/renderer/cowork/views/settings/SettingsView.discardUnsaved.test.jsx',
            'src/renderer/cowork/code/useCodingCatalog.test.tsx',
            'src/renderer/cowork/code/CodeComposer.test.tsx',
            'src/renderer/cowork/code/CodeView.test.tsx',
            'src/renderer/cowork/code/NewTaskPanel.test.tsx',
            'src/renderer/cowork/code/ProjectSettingsModal.test.tsx',
            // A hosted draft keeps its live answer while the compiler reuses its views across tab switches.
            'src/renderer/cowork/factory/asks/FactoryAskCards.hostedDraft.test.tsx',
            // A row's Remove follows a store outside React, which the compiler sees only as an argument.
            'src/renderer/cowork/factory/asks/endedStart.test.tsx',
            // The Inbox's new-ask count: its update in render must settle compiled.
            'src/renderer/cowork/factory/inbox/useBelowFoldAsks.test.tsx',
            // The artifact viewer's Stats panel, its hook and the side-panel
            // switching that the panel added to the viewer.
            'src/renderer/cowork/components/artifact/stats/useArtifactStats.test.jsx',
            'src/renderer/cowork/components/artifact/stats/StatsChart.test.jsx',
            'src/renderer/cowork/components/artifact/stats/StatsPanel.test.jsx',
            'src/renderer/cowork/components/artifact/ArtifactViewerHeader.stats.test.jsx',
            'src/renderer/cowork/components/artifact/ArtifactViewer.sidePanel.test.jsx',
            'src/renderer/cowork/factory/library/usePageImages.test.tsx',
            'src/renderer/cowork/components/markdown/MarkdownEditor.test.tsx',
            // Live preview: the editor's round trips with the preview on and off,
            // and the decorations, caret and block rules it draws them with.
            'src/renderer/cowork/components/markdown/MarkdownEditor.livePreview.test.tsx',
            'src/renderer/cowork/components/markdown/livePreview/decorations.test.ts',
            'src/renderer/cowork/components/markdown/livePreview/caretSpan.test.ts',
            'src/renderer/cowork/components/markdown/livePreview/lineStyles.test.ts',
            'src/renderer/cowork/components/markdown/livePreview/inlineMarks.test.ts',
            'src/renderer/cowork/components/markdown/livePreview/blocks.test.ts',
            'src/renderer/cowork/components/markdown/livePreview/caretRules.test.ts',
            'src/renderer/cowork/components/markdown/livePreview/widgets.test.tsx',
            // The "/" menu, whose popup reads the menu's state as props through the compiler.
            'src/renderer/cowork/components/markdown/blockMenu.test.tsx',
            'src/renderer/cowork/factory/library/PageEditor.test.tsx',
          ],
          setupFiles: ['tests/setup-env.ts', 'tests/setup-renderer.ts'],
        },
      },
    ],
  },
});
