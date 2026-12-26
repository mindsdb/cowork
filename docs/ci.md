# CI/CD

## Unit tests

`npm test` runs the Vitest suite in one run, and `npm run test:coverage` adds coverage. CI splits the same suite into five shards. Each `unit-shard` job runs `npm run test:shard -- --shard=<n>/5` with one worker fewer than its runner's cores, Vitest's default, and writes a blob report that holds the shard's results and its raw V8 coverage. The `test` job then checks that every test file `vitest list` names ran in exactly one shard, once per project. It runs `npm run test:merge`, which merges the shards' results into one JUnit report and converts their coverage as a single run would, so the thresholds in `vitest.config.ts` judge the whole suite. The `typecheck` job runs the typecheck and the script checks once for all shards. Each shard restores Vitest's results cache, so the files that took longest last time start first.

[`tests/shard-sequencer.mjs`](../tests/shard-sequencer.mjs) splits the files by the seconds in [`tests/unit-durations.json`](../tests/unit-durations.json), longest first, onto the shard with the least time so far. A file with no recorded time counts as a median file, so a new test file runs without a refresh. Refresh the times when one shard runs much longer than the others, for example after a long test file lands. Download the `unit-test-results` artifact, the merged JUnit report, from a few recent green runs, and pass the reports to the refresher:

```sh
gh run download <run-id> -R mindsdb/cowork -n unit-test-results -D unit-times/<run-id>
npm run test:durations -- unit-times/*/vitest-results.xml
```

It keeps the median time of each file that still exists. Commit the rewritten `tests/unit-durations.json`.

A shard hands on raw V8 counts rather than an Istanbul map, because merging the shards' maps loses covered places that one run reports. [`tests/shard-coverage.mjs`](../tests/shard-coverage.mjs) explains why. To check a merged result against one run at the same commit, compare the two `coverage/coverage-final.json` files place by place, and the two JUnit reports case by case:

```sh
node scripts/coverage-parity.mjs <one-run>/coverage-final.json <merged>/coverage-final.json
node scripts/unit-shards.mjs compare-junit <one-run>/vitest-results.xml <merged>/vitest-results.xml
```

A few tests cover slightly different code from one run to the next, so two single runs can differ by a handful of places too. To run shards locally:

```sh
npm run test:shard -- --shard=1/2 --reporter=blob --outputFile.blob=unit-shard/blob/blob-1.json
npm run test:shard -- --shard=2/2 --reporter=blob --outputFile.blob=unit-shard/blob/blob-2.json
npm run test:merge
```

## Test runners

The macOS job runs the quarantine attribute and case-insensitive path tests, checks the native preview sandbox, and builds a fixed CalVer shell for the ten OTA lifecycle tests. The job checks the reported case outcomes so a skipped native assertion fails the job. Linux runs the real Electron quit test with `xvfb-run --auto-servernum -- npx playwright test e2e/quit-signals.spec.ts` after `npm ci` and `npx install-electron --no`.

The inline artifact browser fixtures load the HTML injector from a pinned public cowork-server checkout. Locally, set `COWORK_SERVER_SOURCE` to that checkout before running `npm run test:fixtures`, or put it at `../cowork-server`. The injector uses Python 3 and the server's own preview shim and PDF helpers. All three fixture variants require it. The pin is the `ref` of the `browser-fixtures` job's server checkout in `.github/workflows/tests-unit.yml`. Bump it whenever a path in that checkout's sparse list changes on cowork-server's `staging` branch, such as `cowork/services/preview_shim.*`, `cowork/services/comments_layer.py`, or `cowork/services/pdf_viewer/`.

PRs that change mobile files run the session tests on a fresh Android emulator with networking disabled. Mobile smoke builds the staging shell and verifies both APK package IDs before installing the isolated `.sessiontest` app. The restart test saves its session in one process and restores it after a force-stop. To run the same checks on a disposable offline emulator, point `ANDROID_HOME` to your SDK, sync Android with `COWORK_ENV=staging npx cap sync android` in `mobile`, then run these commands from `mobile/android`.

```sh
./gradlew -PcoworkTestApplicationId :app:assembleDebug :app:assembleDebugAndroidTest
bash run-device-tests.sh
```

## What the PR test result covers

Open **PR tests** for the result on the PR's merge revision. On an ordinary PR, a label change reuses the newest test result for the same merge revision: an earlier revision run, or an earlier label run that ran its tests fresh. A newer failed or canceled result blocks reuse, and a failed or canceled deploy or installer job does not void a passing test result. If the newest result is still running, CI waits up to 25 minutes for it before running fresh tests. The check for label events runs the verifier from the base branch, so a change to the verifier applies after it merges. New commits cancel superseded revision tests, including a label run's fresh tests while the PR still has a label. A label run on a revision that a newer commit already replaced skips its fresh tests, and its **PR tests** stays red. Forks run their own tests.

On a `staging` to `main` PR in this repository, CI can use matching staging results for the unit jobs (`typecheck`, the five `unit-shard` jobs and `test`), the Windows signing contracts, and the locked-server installer. The `typecheck` job covers the reuse-decision tests, typecheck, both setup-smoke contracts, the page signer, the inspectable-copy check, the purity guard, the translation checks, and the shard bookkeeping tests. The shards and `test` cover Vitest with coverage. The evidence step links the source run attempt and checks each expected job and runner. A later staging job that fails or is canceled, such as installer signing, does not void those results. Missing or incomplete evidence starts fresh tests immediately, and so does a staging result more than seven days old. The check runs once, when the PR event arrives. A push to `staging` usually reaches the release PR while the staging tests still run, so the release PR then runs fresh tests. Reuse applies when the release PR opens, reopens, or gets a label after the staging tests pass. PR lint compares against the merge commit's first parent. The release-server installation matrix checks live downloads, and the nginx check installs the current distribution package. The SPA wrapper resolves its transitive Python dependencies at install time. These jobs run fresh alongside the renderer build, browser fixtures, and document preview. [PR test suite](../.github/workflows/pr-test-suite.yml)

On a PR into any branch but `main`, the server installers (`release-server-install`, `locked-server-install`), the nginx check, the SPA wrapper and the Windows signing contracts each run only when the tested merge changes a file they read. The `contract-changes` job in [the unit workflow](../.github/workflows/tests-unit.yml) lists those files, and all five run when it can't read the change. They also run in each `staging` and `main` pipeline run and count toward a PR into `main`, so a break that no PR causes, such as a new certificate chain on PyPI, shows there first. Changing a PR's base starts no run, so push, or close and reopen the PR, to run the checks for its new base.

A push or an installer label change rebuilds every macOS or Linux platform whose label the PR carries and revokes an outstanding Windows signing approval. Other labels leave installer builds running. A push builds and scans the image on every PR from a feature branch in this repository, because another PR's preview can use it through a `Deploys:` line. On a PR into `factory-m0`, a push builds it only while `deploy` is on, so a PR there that a `Deploys:` line names needs its own `deploy` label. A push that builds cancels the image build and scan that an earlier commit started. A re-run of an earlier commit's run waits for the current image build and scan instead of canceling them. A new commit does not cancel a label run's build. That build finishes, and its deploy then skips because the head moved. PR environment deploys run one at a time per PR. A deploy that has started can finish, and each queued deploy checks the live PR head, the `deploy` label, and the pin labels before it updates the environment. Adding `redeploy` to a PR that carries `deploy` rebuilds the current revision and redeploys its PR environment. Removing `redeploy` starts no build or deploy, so remove it before adding it again. [PR pipeline](../.github/workflows/dev-build-deploy.yml)

## Installer build flow

> Relevant for maintainers shipping desktop releases.

Installers are built on GitHub-hosted runners (required for Apple notarization and SSL.com signing) and uploaded to S3 from a GitHub-hosted runner too.

| Flavor | Trigger | S3 destination |
| --- | --- | --- |
| **preview** | PR with `signed-macos-pkg`, or a fresh `signed-windows-ev` label applied by a maintainer with write access to the current revision | `s3://anton-installer/mindshub-cowork/{mac,windows}/previews/` |
| **stable** | Push to `staging` | `s3://anton-installer/mindshub-cowork/{mac,windows}/snapshots/` + `mindshub-cowork-staging.{pkg,exe}` + `staging.json` |
| **prod** | Push to `main` (via the CalVer release) | `s3://anton-installer/mindshub-cowork/{mac,windows}/mindshub-cowork-{version}.{pkg,exe}` + `mindshub-cowork-latest.{pkg,exe}` + `latest.json` |

## S3 layout

The bucket is **`anton-installer`** in `us-east-1`. It is **private** — no public reads, no public ACLs. Everything is served through CloudFront. AWS credentials come from the `github-cowork-installer` IAM role, which the upload job assumes over GitHub OIDC (not GitHub secrets). The role has `s3:ListBucket` and `s3:GetBucketLocation` on `arn:aws:s3:::anton-installer`, and `s3:GetObject` and `s3:PutObject` on `arn:aws:s3:::anton-installer/*`, from `templates/eks-oidc-roles/github-cowork-installer.tf` in the `mindsdb/terraform` repo. Only pull request jobs and jobs on `staging` or `main` of this repository may assume it.

```
s3://anton-installer/
  mindshub-cowork/
    mac/
      latest.json                                  # prod — manifest: version, url, size, sha256
      staging.json                                 # stable — the same, for the staging ring
      mindshub-cowork-{version}.pkg                # prod — versioned, written once
      mindshub-cowork-latest.pkg                   # prod — alias, rewritten every release
      mindshub-cowork-staging.pkg                  # stable — alias, rewritten every staging push
      previews/mindshub-cowork-{version}-preview-{sha}.pkg
      snapshots/mindshub-cowork-{version}-stable-{sha}.pkg
    windows/
      latest.json
      staging.json
      mindshub-cowork-{version}.exe
      mindshub-cowork-latest.exe
      mindshub-cowork-staging.exe
      previews/mindshub-cowork-{version}-preview-{sha}.exe
      snapshots/mindshub-cowork-{version}-stable-{sha}.exe
```

Each manifest is named after the alias it supersedes, so a consumer already reading `-latest` or `-staging` knows which one is its own. Preview builds get no manifest: they are per-pull-request, and nothing should be advertising one.

**A prod version's bytes are published once.** If a versioned key already exists with different bytes (rebuilding a version re-signs it, and signing stamps a timestamp), the release fails rather than replacing them. Cut a new version instead of republishing one. The `-latest` and `-staging` aliases are then written as server-side copies of that key, so the alias always serves the exact build the manifest names.

That rule is prod's, because prod is where a version is cut once and its URL is advertised to users. **Previews and stable snapshots overwrite.** Both are named after a commit rather than a release and get rebuilt whenever anyone re-runs the job, so create-only would answer an ordinary re-run with "cut a new version" for a key that has no version to cut. They carry the 60-second alias TTL instead of `immutable`, since advertising a key as immutable while overwriting it is what strands a stale copy at the edge.

Wherever create-only does apply, only a genuine `404` from S3 counts as "not published yet"; a `403`, a throttle or an expired token stops the release rather than being read as absence. The same rule governs the updater payloads under `updates/`, which are immutable in both channels.

**Builds without the launch guard are removed once a guarded build reaches prod.** "Published once" means a version's bytes never change, not that they stay forever. After the first prod release whose build carries the launch guard and the release fuses, the builds made before it are deleted under `mindshub-cowork/` and `anton/`: the versioned prod installers, the stable snapshots, the PR previews and the payloads under `updates/{prod,stable}/{mac,windows}/`. The manifests, the `-latest` and `-staging` aliases, every blockmap, `redirect.html` and `assets/` stay. The deletes are plain deletes, which the bucket's versioning keeps restorable for 30 days. A CloudFront invalidation follows them, so a removed key answers `403` or `404` at both download hostnames. Recovery means a newer release rather than restoring an old build, because the shell updater refuses a downgrade.

**Object headers** are set at publish time, because CloudFront otherwise applies its own one-hour default to everything:

| Object | `Cache-Control` | Why |
| --- | --- | --- |
| Prod versioned installers | `public, max-age=31536000, immutable` | The bytes never change, so a resume can trust a validator that never moves |
| `-latest` / `-staging` aliases | `public, max-age=60` | Rewritten every release; a minute bounds how long a stale edge copy outlives one |
| `previews/` and `snapshots/` builds | `public, max-age=60` | Overwritten on a re-run, so `immutable` would strand the previous bytes at the edge |
| `updates/` payloads and blockmaps | `public,max-age=31536000,immutable` | Named in a channel manifest by hash; the bytes behind that hash never change |
| `latest.json` / `staging.json` | `no-cache, no-store, must-revalidate` | A cached manifest would hide a release entirely |

Installers also carry `Content-Type: application/octet-stream` and `Content-Disposition: attachment; filename="mindshub-cowork-{version}.{pkg,exe}"`, so a file saved from the alias URL is still named after the version it actually is.

No sidecar `.sha256` files are published. The checksum lives in `latest.json`, and OS-level signature verification (Apple notarization, SSL.com EV) remains the tamper guarantee.

> **Lifecycle**: the bucket's one lifecycle rule expires noncurrent versions after 30 days, removes expired delete markers, and aborts incomplete multipart uploads after 7 days. Nothing expires a current object, so `previews/` and `snapshots/` builds stay until someone deletes them.

## Public downloads at `downloads.mindshub.ai`

End users never hit S3 directly. The `anton-installer` bucket is fronted by a CloudFront distribution aliased to **`https://downloads.mindshub.ai`** (the legacy domain `downloads.mindsdb.com` also continues to work during the transition).

**Start from the manifest, not the alias.** `latest.json` names the immutable URL for the current release and the checksum to verify it against, which is the only combination that survives an interrupted download:

```console
$ curl -sS https://downloads.mindshub.ai/mindshub-cowork/mac/latest.json
{
  "version": "2.26.8.10.1",
  "key": "mindshub-cowork/mac/mindshub-cowork-2.26.8.10.1.pkg",
  "url": "https://downloads.mindshub.ai/mindshub-cowork/mac/mindshub-cowork-2.26.8.10.1.pkg",
  "size_bytes": 220393119,
  "sha256": "…",
  "published_at": "2026-08-12T00:22:46.681Z"
}
```

The `-latest` aliases stay for the consumers that hardcode them, and still work:

- macOS: https://downloads.mindshub.ai/mindshub-cowork/mac/mindshub-cowork-latest.pkg
- Windows: https://downloads.mindshub.ai/mindshub-cowork/windows/mindshub-cowork-latest.exe

The difference matters mid-download. An alias is rewritten on every release, so a transfer interrupted across one resumes with a validator that no longer matches and gets the whole body again instead of the tail. A versioned URL is written once, so the resume succeeds, and the manifest's `sha256` is how a truncated file gets told apart from a good one.

Infrastructure:

- **CloudFront + ACM + S3 OAC** live in `terraform/newprod/us-east-1/anton/cloudfront.tf`, which also defines the bucket policy / public-access-block that keep the bucket private and reachable only via CloudFront's Origin Access Control.
- The bucket resource is in `terraform/newprod/us-east-1/anton/s3.tf`.
- The CloudFront domain name is published via `terraform/newprod/us-east-1/anton/outputs.tf` (`cloudfront_downloads_domain_name`) and consumed by the Cloudflare stack.
- DNS (`downloads.mindshub.ai` CNAME + ACM validation records) is managed in `terraform/newprod/global/cloudflare/downloads.mindshub.ai-domain.tf`. Legacy DNS (`downloads.mindsdb.com`) is in `downloads.mindsdb.com-domain.tf`.

CloudFront behavior:

- Path mapping is **1:1** — the S3 key `mindshub-cowork/mac/mindshub-cowork-latest.pkg` is reachable at `https://downloads.mindshub.ai/mindshub-cowork/mac/mindshub-cowork-latest.pkg`.
- Viewer-protocol policy is `redirect-to-https`.
- `GET /` → 302 redirect to `https://mindshub.ai` via the `downloads-root-redirect` CloudFront Function (viewer-request).
- `GET /<missing key>` (S3 403/404) → `/redirect.html`, 665 bytes of meta-refresh HTML pointing at `https://mindshub.ai`, served under a `404`. It answered `200` until ENG-1432 corrected the two `custom_error_response` blocks, which is how a missing manifest could pass a status check.
- Cache TTL: min 0, default 1 hour, max 24 hours. The default applies only to objects whose origin sends no `Cache-Control`, and min 0 is what lets `no-store` on `latest.json` be honoured. The 24-hour max caps edge retention, so `max-age=31536000` on a versioned key is a year to the browser and a day at the edge.
- Compression is enabled, but no installer content type is on CloudFront's compressible list. No query strings or cookies are forwarded, so a `?cachebust=` suffix does nothing here.

> **Check these URLs by their bytes, not their status.** A correct status still cannot tell a current object from a stale one, which is the failure an immutable key is most exposed to. And `curl --retry` fires only on a timeout or a 408/429/5xx, so it does not cover the case that actually needs waiting: a key created moments ago, shadowed by an edge that cached the `404` for it. Both checks in the release parse the body and compare a checksum, and wait in an explicit loop.

> **Cache invalidations**: the aliases carry `max-age=60`, so a stale edge copy expires in a minute and a release needs no invalidation to become visible. Versioned URLs are immutable and never need one. Nothing in the release calls for an invalidation, and the upload role holds no CloudFront permission.

The upload, download, and setup checks watch different parts of this path. [`upload-installer-to-s3.yml`](../.github/workflows/upload-installer-to-s3.yml) verifies its own work before the release goes green: it re-reads every uploaded object from S3 and compares checksums, then fetches the manifest over the CDN, checks its `sha256` against the installer the run built, and asserts the versioned URL answers a `Range` request with a `206` and a stable ETag. [`release-smoke.yml`](../.github/workflows/release-smoke.yml) then downloads the result in a real Chromium, the way a user does, and runs nightly to catch a key that was correct at publish time and has since drifted. The release runs it against the **prod channel only**, passing the version it just tagged: `staging.json` is written by a push to `staging`, so asserting it from the prod pipeline would fail a release that worked, and without the version the suite would pass just as happily against the manifest the previous release left behind. The nightly run takes both channels and pins neither.

[`macos-setup-smoke.yml`](../.github/workflows/macos-setup-smoke.yml) installs the published macOS `.pkg` and runs its own setup through Start server. It runs after each successful Stable or prod macOS upload, independently of the other platforms, and nightly at 07:30 UTC on both channels. The nightly Stable run checks out `staging`, so its harness matches the Stable package. Post-publish runs require the manifest to name that upload's URL; prod also requires the tagged release version. This detects a broken published installer but does not prevent someone downloading it before the check finishes.

Stable and prod pipelines finish their running release before starting a newer one, so a new push cannot cancel a published package's setup check. A setup failure fails `build-installers`; prod's dependent OTA UI publish and download smoke wait on that result and will skip on failure.

The check verifies the package checksum, signature, and notarization assessment, then installs it on a disposable GitHub-hosted macOS runner. It checks the installed app's fuses and entitlements, the same checks the build runs before upload. `scripts/installed-app-checks.mjs` then launches the installed app itself three times, each with a throwaway home and Chromium profile, and kills each launch and its child processes before the next. The app must exit with status 1 and the launch guard's stderr line on `--host-rules`, must never print the `-e` marker under `ELECTRON_RUN_AS_NODE=1`, and must still be running about 20 seconds after a plain launch.

The installed app keeps Node's inspector off, so Playwright can't drive it. The check copies the app with `ditto`, turns the inspector fuse back on in the copy, and re-signs the copy ad hoc without the hardened runtime. It then confirms that the copy's fuses differ from the release's in that one fuse only. Playwright opens the copy with a fresh home and browser profile. The app must report that all its data paths stay in that profile and that it cannot find an existing `uv`, including in system package-manager directories. A runner that already has `uv` fails at "Launch and isolate app"; the check does not remove shared tools or silently skip bootstrap.

The harness invokes the app's existing setup IPC without signing in or providing model credentials. It captures the real progress events and requires Install uv, Install cowork-server, Verify installation, and Start server to finish `done`, followed by a healthy server. A startup `warning`, error, cancellation, missing step, app exit, or 15-minute setup timeout fails. The installed renderer must remain bundled. Stable's filename version includes the channel and commit; the app's display version uses `git describe`, so the check correlates those forms instead of comparing them literally.

Every run retains named setup logs, step statuses, package identity, diagnostics, screenshots, and a trace in `macos-setup-<channel>` artifacts for 14 days. It does not upload the profile or credential files. A separate job sends failures to the engineering channel with the failing step and a run link, including outside a release freeze. The installed app receives no CI tokens. The notification reuses existing organization secrets; callers grant `actions: read` for the existing notifier.

Run the workflow from Actions, or after it reaches the default branch:

```bash
gh workflow run macos-setup-smoke.yml --ref staging -f channels=stable
gh workflow run macos-setup-smoke.yml --ref main -f channels=prod
```

For a historical check, select `stable` and provide `snapshot-url` plus its independently recorded `snapshot-sha256`. The URL must name a public macOS Stable snapshot. A failure keeps the failing setup step and sends the same notification. `uv-tool-list.log` also records the resolver's underlying error when an older app's Verify message omits it; `uv-version.log` records the installed uv version. Pinning the app does not pin the uv bootstrap or server packages it downloads today, so an old app may no longer reproduce an older failure. A dependency replay must be recorded separately from the ordinary user path.

This workflow does not cover authentication, chat, Windows, Linux, or every PR. Its fast failure/provenance tests run on PRs with `npm run test:macos-setup-contract`; `npm run test:macos-setup` itself refuses local execution because installing a package changes `/Applications`.

[`windows-setup-smoke.yml`](../.github/workflows/windows-setup-smoke.yml) does the same for the published Windows `.exe`. It runs after each successful Stable or prod Windows upload and nightly at 07:45 UTC on both channels, with the same manifest pinning, nightly `staging` checkout, setup verdict, artifacts (`windows-setup-<channel>`) and failure notice. It verifies the installer's timestamped MindsDB Authenticode signature before silently installing it (`/S`). It locates the app through its uninstall registration and verifies the app, its uninstaller, and every other installed `.exe` against the same publisher. It checks the release fuses, exercises the launch guard and run-as-Node fuse, and opens the signed app to confirm it shows a window. It then makes the inspectable copy for Playwright. The setup run uses a fresh profile and an allowlisted environment: the home, app-data and temp variables point into the profile, and `PATH` holds only Windows' own folders, so the runner's uv, Python and git stay invisible. Electron's `home` path follows Windows' known folder and stays the runner's; every other path the app reports must be inside the profile.

The Windows harness attaches an observer before entering the bundled setup screen, which starts installation exactly once. It supplies the renderer's onboarding consent and configured signal without saving credentials; the real installation checks, installer call and return value stay unchanged. Screenshots and traces show the actual setup UI, and `after.png` captures its success or failure before the screen advances.

After the launch checks and the copy, and before Playwright opens the copy, the check trims the runner's root store to what a fresh Windows trusts. Windows ships part of its root list and downloads the rest the first time a program verifies a chain through Windows, but Python's own TLS never asks it to. The hosted image instead holds over 500 roots, 14 of them in `LocalMachine\AuthRoot`, and turns those downloads off with the `DisableRootAutoUpdate` policy. `ON_DEMAND_ROOTS` in [`scripts/windows-setup-contract.mjs`](../scripts/windows-setup-contract.mjs) names the roots that PyPI's and GitHub's downloads verify at: GlobalSign Root CA - R3 and GlobalSign Root R46 (pypi.org, files.pythonhosted.org), and ISRG Root X1 and ISRG Root YR (raw.githubusercontent.com and GitHub's release assets). Each host sends its newer root cross-signed by the older one, so a store that holds either root verifies the chain. The check empties `LocalMachine\AuthRoot`, removes the named roots wherever they remain, and confirms `LocalMachine\AuthRoot` is empty while the downloads are still off. It then turns the downloads back on, lists each root it removed, and fails at "Trim root store" if Python's view still holds a named root. From then on, any program on the runner can download the roots it needs, as on a fresh machine, setup's own Windows downloads such as the uv installer included; `roots-trimmed.json` and `roots-after-setup.json` record which. The other preinstalled roots stay, so a new dependency on one of them would still pass here.

The harness backs up each removed root to `RUNNER_TEMP`, and an `if: always()` step restores the roots and the policy before the job ends. The runner reports the job's end over Windows TLS, so without that step the job stalls until GitHub cancels it.

Hosted runners run Windows Server, not Windows 11, and x64 only; a person's check on Windows 11 stays in the release checklist. Run it the same way as the macOS check (`gh workflow run windows-setup-smoke.yml --ref staging -f channels=stable`); a historical check takes a public Windows Stable snapshot URL and its SHA-256. Its contract tests run on PRs with `npm run test:windows-setup-contract`; `npm run test:windows-setup` refuses local execution because it installs an app and edits the machine's root stores.

## Workflow files

| Workflow | Trigger | Purpose |
| --- | --- | --- |
| [`dev-build-deploy.yml`](../.github/workflows/dev-build-deploy.yml) | Pull request | Tests, PR env, and label-gated preview installers |
| [`staging-build-deploy.yml`](../.github/workflows/staging-build-deploy.yml) | Push to `staging` | Tests, staging image + rollout, stable installers |
| [`prod-build-deploy.yml`](../.github/workflows/prod-build-deploy.yml) | Push to `main` | Tests, prod image, CalVer tag + release, prod installers, OTA UI bundle |
| [`build-deploy.yml`](../.github/workflows/build-deploy.yml) | Called | Build + push the web SPA image, then roll it out |
| [`build-installers.yml`](../.github/workflows/build-installers.yml) | Called | Both platforms' installers: build, sign, upload |
| [`pipeline-watchdog.yml`](../.github/workflows/pipeline-watchdog.yml) | Scheduled | Alerts on runs that never started (`startup_failure`) |
| [`build-macos-pkg.yml`](../.github/workflows/build-macos-pkg.yml) | Called | Build + sign + notarize `.pkg` |
| [`build-windows-installer.yml`](../.github/workflows/build-windows-installer.yml) | Called | Build + sign `.exe` |
| [`upload-installer-to-s3.yml`](../.github/workflows/upload-installer-to-s3.yml) | Called | Publish to S3, write the updater feed and `latest.json`, verify both over the CDN |
| [`release-smoke.yml`](../.github/workflows/release-smoke.yml) | Called after a prod release / nightly | Download the published installers in a real Chromium and check them |
| [`macos-setup-smoke.yml`](../.github/workflows/macos-setup-smoke.yml) | After Stable/prod macOS upload / nightly / manual | Install the published `.pkg` on a fresh profile and require every setup step through Start server to succeed |
| [`windows-setup-smoke.yml`](../.github/workflows/windows-setup-smoke.yml) | After Stable/prod Windows upload / nightly / manual | Install the published `.exe` on a fresh profile and a fresh machine's root store, and require every setup step through Start server to succeed |
| [`publish-ui.yml`](../.github/workflows/publish-ui.yml) | Push to `main` / manual | OTA UI bundle: build, sign in the `ui-signing` environment, publish |

## Required GitHub Secrets

Apple signing: `APPLE_DEV_ID_APP_CERT_B64`, `APPLE_DEV_ID_APP_CERT_PASSWORD`, `APPLE_DEV_ID_INSTALLER_CERT_B64`, `APPLE_DEV_ID_INSTALLER_CERT_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`, `APPLE_INSTALLER_IDENTITY`

Windows CI prepares the unpacked app and verifies its release fuses before handing it to the signer. A signing environment then uses a fresh runner and a reviewed tooling commit pinned by `WINDOWS_SIGNER_REVISION`. It signs the app after electron-builder writes the release fuses and asar integrity resource. NSIS embeds the signed app and uninstaller, then signs the finished installer. A separate Windows runner verifies the installed files and opens the original app before publication on every channel.

Two environments run the signing job. Each holds `WINDOWS_SIGNER_REVISION` and needs the four secrets `WINDOWS_EV_USERNAME`, `WINDOWS_EV_PASSWORD`, `WINDOWS_EV_CREDENTIAL_ID`, and `WINDOWS_EV_TOTP_SECRET`. Neither holds them yet, so the signing step reads the repository secrets `SSL_USERNAME`, `SSL_PASSWORD`, `SSL_CREDENTIAL_ID`, and `SSL_TOTP_SECRET` instead, and every workflow in the repository can read those. The step falls back one value at a time, so set all four in an environment before its next run. Once both environments hold them, remove the fallback and delete the six repository secrets: those four, `SSL_ORDER_REF`, and `WIN_CERT_SHA1`.

- `windows-signing` signs Stable and prod builds without waiting. Its deployment branch rule admits only `staging` and `main`. `main` takes changes through a pull request with one approval. `staging` takes pull requests without a required approval outside `.github/` and the other infrastructure paths, so a Stable build signs whatever merges to `staging`.
- `windows-signing-preview` signs PR previews after its required reviewer approves the run. The job signs the pull request merged into its base branch. Approve only when the run's commit is the pull request's current head and its base is `staging`. A push or an installer label change while the run waits cancels it. To sign a later push, remove `signed-windows-ev` from the pull request and apply it again.

Move `WINDOWS_SIGNER_REVISION` in both environments to a reviewed commit when a change alters what the signer runs or enforces. That covers the signing and naming scripts and what they import, and the update feed and publisher policy in `src/shared/shell-update-feed.ts` and `src/shared/windows-publisher.json`. It also covers the channel identities and Windows icons, the installer settings in `electron-builder.yml`, and the package name and the Electron and electron-builder versions in `package.json` and `package-lock.json`. Until the pin moves, the signer keeps using the tools and settings at the pinned commit.

To replay the unsigned-app regression, run the Windows setup smoke manually with the Stable channel, the historical installer URL, its recorded SHA-256, and `expect-unsigned-app` selected. The run requires the smoke to accept the installer and reject the registered app with `NotSigned`.

OTA UI publishing: `RELEASES_TOKEN` (fine-grained PAT scoped to `mindsdb/antontron-releases`), and `UI_SIGNING_KEY`, an environment secret of `ui-signing` only (the PKCS#8 PEM of the Ed25519 key whose public half is in `src/main/ui-release-public-key.ts`)

> **No AWS secrets.** The upload job assumes the `github-cowork-installer` role over GitHub OIDC. The role needs `s3:GetObject` and `s3:PutObject` on `arn:aws:s3:::anton-installer/*` — `GetObject` as well as `PutObject`, because the publish path reads a key back to check whether it already holds these bytes, and copies the versioned key onto the alias server-side.

## OTA UI publishing setup

This section covers the one-time setup for [`publish-ui.yml`](../.github/workflows/publish-ui.yml) only — it's independent of the installer flow above.

1. Create [`mindsdb/antontron-releases`](https://github.com/mindsdb/antontron-releases) as a **public** repo. It only holds release assets and `latest.json` — no source code.
2. Create the `RELEASES_TOKEN`:
   - [**GitHub → Settings → Developer settings → Fine-grained tokens**](https://github.com/settings/tokens?type=beta)
   - Name: `antontron-releases-deploy`
   - Repository access: only `mindsdb/antontron-releases`
   - Permissions: Contents (read/write), Metadata (read)
   - Save the token as `RELEASES_TOKEN` in the source repo's Settings → Secrets → Actions.
3. Enable GitHub Pages on `antontron-releases`: Settings → Pages → Source "Deploy from a branch" → Branch `gh-pages` / `/ (root)`. The `gh-pages` branch is created automatically by the first workflow run.
4. Make the Ed25519 signing key pair on a trusted machine, in a folder only you can read. This writes the private key to `ui-signing.pem` as a PKCS#8 PEM that only your account can read, refuses to overwrite an existing file, and prints the public key as base64 SPKI DER:

   ```bash
   node -e "
   const { generateKeyPairSync } = require('node:crypto');
   const fs = require('node:fs');
   const key = generateKeyPairSync('ed25519');
   fs.writeFileSync('ui-signing.pem', key.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
   console.log(key.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'));
   "
   ```

   The printed public key is one line of 60 characters that starts with `MCowBQYDK2VwAyEA`. It is not a secret: put it in `src/main/ui-release-public-key.ts` as the file's one `export const RELEASE_UI_PUBLIC_KEY = '<public key>';` line. The private key goes only into the `ui-signing` environment's `UI_SIGNING_KEY` secret.

   Create the `ui-signing` environment before the first run, limited to `main`. GitHub would otherwise create it on first use with no rules. Then store the private key in it, and only there:

   ```bash
   gh api --method PUT repos/mindsdb/cowork/environments/ui-signing \
     -F 'deployment_branch_policy[protected_branches]=false' \
     -F 'deployment_branch_policy[custom_branch_policies]=true'
   gh api --method POST repos/mindsdb/cowork/environments/ui-signing/deployment-branch-policies \
     -f name=main -f type=branch
   gh secret set UI_SIGNING_KEY --env ui-signing --repo mindsdb/cowork < ui-signing.pem
   ```

   GitHub can't give the secret back, so keep `ui-signing.pem` wherever you keep release keys.

   To rotate the key, make a new pair the same way and replace the line in `src/main/ui-release-public-key.ts` with the new public key. The signing job checks `UI_SIGNING_KEY` against the public key in the commit it signs, and it refuses to sign while the two disagree. So swap the secret for the new private key once the change reaches `main`, before the sign job of the run that push starts; the sign job waits for the installers to build. A sign job that ran while the two disagreed published nothing, so re-run it once they agree. That run ships the desktop release that trusts the new key, and then the first bundle signed with it. A shell trusts only the key it was built with. A shell that trusts only the old key therefore refuses every update signed with the new one, and keeps the UI it has, until it installs a shell that carries the new key.
5. Verify with:

```bash
curl https://mindsdb.github.io/antontron-releases/latest.json
```
