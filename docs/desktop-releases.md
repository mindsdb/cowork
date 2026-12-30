# Desktop builds and releases

## Build locally

Use the [development prerequisites](../README.md#run-locally). Check the [build kind](environments.md) before opening a local package. By default it uses production data.

| Target | Command or guide |
| --- | --- |
| Unpacked application | `npm run pack` |
| Unsigned macOS build | `npm run dist:mac:unsigned` |
| Signed macOS image | [Signing and notarization](macos-dmg-sign-notarize.md) |
| Windows installer | `npm run dist:win` |
| Linux Debian package | [Linux build and distribution](linux-deb-package.md) |

## Publish a release

1. Check the staging installer and setup jobs on the commit being promoted. A push to `staging` publishes the rolling `stable` channel.
2. Promote the reviewed changes to `main`. The [production workflow](../.github/workflows/prod-build-deploy.yml) creates the CalVer release and passes its version to the installers and renderer. Leave version selection and tagging to that workflow.
3. Confirm the installer jobs completed before checking the UI manifest. A tag can exist even if packaging failed. The UI manifest advertises the installer version, so publishing it early could direct users to an unavailable build.

Production installer URLs are immutable. If a rebuild signs different bytes, publish a new version. Only a genuine missing-object response permits first publication. Investigate permission failures before retrying. Preview and staging snapshots may change on a rebuild, so retain the original digest for historical tests.

## Verify a release

- Fetch the platform manifest from [macOS](https://downloads.mindshub.ai/mindshub-cowork/mac/latest.json) or [Windows](https://downloads.mindshub.ai/mindshub-cowork/windows/latest.json). Check the version, download the versioned URL, then compare byte count and SHA-256 against the manifest. A moving alias can change between range requests.
- Check the [UI manifest](https://mindsdb.github.io/antontron-releases/latest.json) and the App, UI and Server versions in **Settings → Updates**. To correct a bad UI bundle, publish a newer fixed release. Older manifests cannot force a downgrade.
- Check the [macOS](../.github/workflows/macos-setup-smoke.yml) and [Windows](../.github/workflows/windows-setup-smoke.yml) setup results. For a historical staging check, supply the snapshot URL and its independently recorded SHA-256. Keep the setup log and failed step with the release version.

## Signing and distribution

**Windows.** Keep the reviewed `WINDOWS_SIGNER_REVISION` in sync across `windows-signing` and `windows-signing-preview`. Update it when signing tools or verification policy change. For a preview, confirm the approval covers the current PR revision. See the [Windows installer workflow](../.github/workflows/build-windows-installer.yml) for the environment inputs.

**Storage.** The [uploader](../.github/workflows/upload-installer-to-s3.yml) assumes the installer role through GitHub OIDC. It needs read access as well as write access to verify existing objects. CloudFront serves the private bucket.

**UI bundles.** The [publishing workflow](../.github/workflows/publish-ui.yml) separates building, signing and publishing. Limit `RELEASES_TOKEN` to the [release repository](https://github.com/mindsdb/antontron-releases). Restrict the `ui-signing` environment to `main` before first use. Keep the Ed25519 private key only in the release key store and that environment's `UI_SIGNING_KEY` secret.

For rotation, coordinate the new [public key](../src/main/ui-release-public-key.ts) in the shell with the new private key in the signing environment. Switch the secret when the public key reaches `main`, before signing. The signer refuses a mismatch. Correct the pair before retrying. Older shells keep their current renderer until they install a shell that trusts the new key. See [update behavior](update-behavior.md#build-kinds).

## Testing an installed build

Release builds disable the inspector. Use [an inspectable copy](../scripts/inspectable-copy.mjs) on macOS or Windows to keep those protections on the installed app.

```sh
npm run inspectable-copy -- "/Applications/MindsHub Cowork (Staging).app" ~/cowork-qa
```

On Windows, pass the installed executable and a separate QA directory. Launch the copy with **all three** values it prints. Omitting the environment can open the real profile.

```js
const { executable, env, args } = JSON.parse(printed);
const app = await _electron.launch({ executablePath: executable, env: { ...process.env, ...env }, args });
```

Run the script again after first signing in a new test account so that profile stays pinned. The copy uses a test profile and, on macOS, an ad hoc signature. Verify Keychain access, privacy prompts, connector OAuth and auto-update with the installed app.
