# CI and test selection

Check **PR tests** on the current merge revision. A label change can reuse a passing result for that revision. Installer and deployment jobs report separately. See the [PR workflow](../.github/workflows/pr-test-suite.yml) for the checks that ran.

## Reproducing a failure

| Failure | Local check |
| --- | --- |
| Unit tests | Run `npm test` or pass a test path after `npm test --` |
| Browser layout or accessibility | Install Chromium with `npx playwright install chromium`, then run `npm run test:fixtures`. Append `-- --grep accessibility` to select accessibility cases |
| Electron launch | Run `npm run build` before `npm run test:e2e`. This launches the actual app and needs a display |
| Document preview | Follow the [document-preview workflow](../.github/workflows/document-preview.yml). The web project needs Chromium. The Electron project needs a desktop build |
| Published installer | `npm run test:release-smoke` reads the public CDN and can download a full installer. See [release verification](desktop-releases.md#verify-a-release) |

The inline artifact fixtures use Python 3 and the server's real preview injector. Point `COWORK_SERVER_SOURCE` at a checkout of the revision pinned in the [browser-fixtures job](../.github/workflows/tests-unit.yml), or put that checkout at `../cowork-server`. Update the pin when the injector or its dependencies change.

A skipped native test leaves a gap. Use the macOS job for quarantine, case-insensitive paths and native sandbox checks. The Windows setup runner covers x64 Windows Server. Check Windows 11 separately.

## Investigating shard failures

CI combines raw V8 coverage before building the final report. Merging per-shard coverage maps can lose covered locations. To reproduce with two shards, start with an empty `unit-shard/blob` directory.

```sh
npm run test:shard -- --shard=1/2 --reporter=blob --outputFile.blob=unit-shard/blob/blob-1.json
npm run test:shard -- --shard=2/2 --reporter=blob --outputFile.blob=unit-shard/blob/blob-2.json
npm run test:merge
```

Compare results from the same commit with [coverage parity](../scripts/coverage-parity.mjs) and [JUnit comparison](../scripts/unit-shards.mjs). If shards become unbalanced, download the `unit-test-results` artifacts from several runs into separate directories under `unit-times/`. Run `npm run test:durations -- unit-times/*/vitest-results.xml` and review the updated [timings](../tests/unit-durations.json).
