# Linux Debian package

`npm run dist:linux` builds a `.deb` for the **host architecture** via
electron-builder into `release/`, named `mindshub-cowork_<version>_<arch>.deb`.

## Build on Linux only, one arch per host

The deb target must be built on a Linux host (CI runner, VM, or container),
and only for that host's architecture:

- Cross-building from macOS appears to succeed but fpm falls back to BSD `ar`
  and emits corrupt ~96-byte archives.
- Cross-building the other Linux arch breaks native modules: `keytar`
  (keychain-service) must be compiled/rebuilt for the target arch, which
  node-gyp can't cross-compile. CI therefore runs one job per arch
  (`ubuntu-latest` for amd64, `ubuntu-24.04-arm` for arm64) — see
  `.github/workflows/build-linux-deb.yml`.

To build from a Mac, use a container (arm64 on Apple Silicon):

```bash
docker run --rm \
  -v "$PWD":/work -v /work/node_modules -v /work/release \
  -v "$PWD/release-linux":/out \
  -w /work node:20-bullseye \
  bash -c 'npm ci && npm run dist:linux -- --config.directories.output=/out'
```

The anonymous volumes keep the container's Linux `node_modules` and build
output from clobbering the host's.

## Package behavior

- Installs to `/opt/MindsHub Cowork/`, with `mindshub-cowork` on `PATH` via
  `update-alternatives`, plus a desktop entry and hicolor icon.
- Declares `git` and `curl` as dependencies: `curl` for the first-run `uv`
  bootstrap (`curl | sh`), and `git` for the per-task worktrees coding mode
  creates inside a project folder. Neither is guaranteed on a minimal Debian.
  `libsecret-1-0` (keytar's runtime dependency) is part of
  electron-builder's default deb depends and is kept in the list.
- The deb itself is unsigned, unlike the signed mac/windows installers. Prod
  releases are also published to a signed apt repository (below), whose
  signed index carries each deb's SHA256, so apt checks the bytes it installs.
  The direct download still works, installed with
  `sudo apt install ./mindshub-cowork-<version>-<arch>.deb`.

## Install from the apt repository

Every prod release is added to an apt repository at
`https://downloads.mindshub.ai/mindshub-cowork/apt`, suite `stable`,
component `main`, for amd64 and arm64. apt picks the machine's architecture.
These are the commands `scripts/apt-repo/test-repo.sh` runs as its client on
clean Debian 12 and Ubuntu 24.04.

```bash
sudo install -d -m 0755 /etc/apt/keyrings
curl -fsSL https://downloads.mindshub.ai/mindshub-cowork/apt/mindshub-cowork.gpg \
  | sudo tee /etc/apt/keyrings/mindshub-cowork.gpg >/dev/null
echo "deb [signed-by=/etc/apt/keyrings/mindshub-cowork.gpg] https://downloads.mindshub.ai/mindshub-cowork/apt stable main" \
  | sudo tee /etc/apt/sources.list.d/mindshub-cowork.list >/dev/null
sudo apt update
sudo apt install mindshub-cowork
```

On a system that prefers deb822 sources, write
`/etc/apt/sources.list.d/mindshub-cowork.sources` instead of the `.list` file:

```text
Types: deb
URIs: https://downloads.mindshub.ai/mindshub-cowork/apt
Suites: stable
Components: main
Signed-By: /etc/apt/keyrings/mindshub-cowork.gpg
```

The key signs only this repository: `signed-by` keeps apt from trusting it for
any other source. Check it before the first `apt update`:

```bash
gpg --show-keys /etc/apt/keyrings/mindshub-cowork.gpg
```

The fingerprint must read `<added with the pinned key>`. The armored copy is at
`https://downloads.mindshub.ai/mindshub-cowork/apt/mindshub-cowork.asc`.

After that, `sudo apt upgrade` (or `sudo apt install mindshub-cowork`) takes
each new release.

- **Already installed from a downloaded .deb:** add the key and the source as
  above. The package name is the same, so `sudo apt update && sudo apt upgrade`
  moves the existing install onto the repository.
- **Roll back:** every published version stays in the repository.
  `apt list -a mindshub-cowork` lists them, and
  `sudo apt install --allow-downgrades mindshub-cowork=<version>` installs one.
- **Graphical upgrades:** Software Updater, GNOME Software and KDE Discover
  upgrade through PackageKit or aptdaemon, which name no installing user. The
  postinst then cannot move the bundled OAuth client IDs into the user's home,
  so they stay in `/opt` and the app logs a failed cleanup on each launch
  (the "KNOWN LIMITATION" in `build/deb-scripts/postinst.sh`). `sudo apt
  upgrade` names the user and is not affected.

## Publishing the apt repository

`.github/workflows/publish-apt-repo.yml` runs in `prod-build-deploy.yml` after
`build-installers`, with the two versioned download URLs. Only the alert job
`notify` waits on it, so a failed apt publish alerts the channel but never
holds the UI bundle or the release smoke. It has three jobs, so the signing key
never shares a runner with cloud credentials:

- `prepare` (upload role, no key) checks its inputs
  (`scripts/apt-repo/check-inputs.sh`), reads the published `dists/stable/`,
  downloads the two debs from their versioned S3 keys and builds the next
  index (`scripts/apt-repo/build-index.sh`). Every earlier version stays in
  the index. A version that is not above every published one, or a published
  version with other bytes, stops it. Only a missing `InRelease` (a genuine
  404) starts the repository from empty.
- `sign` (environment `apt-publish`, no cloud credentials, nothing installed)
  signs `Release` with `scripts/apt-repo/sign-release.sh`, which refuses any
  key but the one pinned in `build/apt/mindshub-cowork.asc`.
- `upload` (upload role, no key) copies the debs into
  `pool/main/m/mindshub-cowork/`, then uploads the `by-hash` files, the
  `Packages` files, and `Release`, `Release.gpg` and `InRelease` last. It then
  checks through downloads.mindshub.ai that `InRelease` is this run's and
  verifies against the pinned key, that every new `by-hash` file has its hash,
  and that every new deb has its size. Before writing anything it checks that
  the published `InRelease` is still the one `prepare` read. Nothing is ever
  deleted.

`Release` sets `Acquire-By-Hash: yes` and lists SHA256 only, so apt fetches
each index by its hash. A CDN copy of `Packages` or `InRelease` that is up to
60 seconds old therefore never causes a "Hash Sum mismatch": the old and the
new index files both stay at their own hash paths.

A failed publish can be retried with "Re-run failed jobs" while no later
release has published: a deb already in the pool with the same bytes is
skipped. Once a later release has published, `upload` refuses rather than
roll the index back to the older release (`check-inputs.sh --base`), and
nothing needs rerunning: users already get the newer release. A PR that changes the tools runs
`scripts/apt-repo/test-repo.sh` in CI (`apt-repo-test.yml`).

### Signing key setup

Do these in order. The environment and its branch policy come first: a run
that names an environment that does not exist yet creates it with no branch
policy.

1. Create the `apt-publish` environment, admitting the `main` branch only:

   ```bash
   gh api -X PUT repos/mindsdb/cowork/environments/apt-publish \
     -F 'deployment_branch_policy[protected_branches]=false' \
     -F 'deployment_branch_policy[custom_branch_policies]=true'
   gh api -X POST repos/mindsdb/cowork/environments/apt-publish/deployment-branch-policies \
     -f name=main -f type=branch
   gh api repos/mindsdb/cowork/environments/apt-publish/deployment-branch-policies
   ```

   The last command must list `main` and nothing else.

2. Create the key, signing only, with no passphrase (the environment secret is
   its protection, as for the UI bundle key; `sign-release.sh` fails on a key
   that asks for one), expiring in two years. Use a throwaway `GNUPGHOME` so
   the key never lands in a personal keyring:

   ```bash
   export GNUPGHOME="$(mktemp -d)"
   gpg --batch --pinentry-mode loopback --passphrase '' \
     --quick-gen-key 'MindsHub Cowork apt repository' rsa4096 sign 2y
   gpg --list-keys --with-colons | awk -F: '$1 == "fpr" { print $10; exit }'
   ```

3. Store the private key as the environment secret, without writing it to a
   file:

   ```bash
   gpg --armor --export-secret-keys <fingerprint> \
     | gh secret set APT_SIGNING_KEY --env apt-publish --repo mindsdb/cowork
   ```

   Keep one more copy in the team's password manager, never in a repository.
   A GitHub secret can't be read back, and extending the key needs it; without
   that copy the only way on is a replacement, which breaks every user's setup.

4. Commit the public key as `build/apt/mindshub-cowork.asc`
   (`gpg --armor --export <fingerprint>`) and its fingerprint in the install
   steps above, then delete the keyring with `rm -rf "$GNUPGHOME"`. Until that
   file exists the sign job fails and the repository is not published; the
   rest of the release is unaffected.

### Renewal and replacement

The key expires two years after it is made. Whoever owns it extends it about
a month before then; once it has expired, apt refuses the repository with
`EXPKEYSIG` until users fetch the extended key.

- **Extend** (same key, same fingerprint): import the password manager's copy
  into a throwaway `GNUPGHOME`, run `gpg --quick-set-expire <fingerprint> 2y`,
  then repeat steps 3 and 4 with the extended key, saving the new copy too.
  The next prod release publishes it at `mindshub-cowork.gpg`. Users fetch it again with the `curl` line above;
  nothing else changes for them.
- **Replace** (the key leaked or was lost): make a new key (steps 2 to 4).
  Releases are then signed with the new key only, so every user sees
  `NO_PUBKEY` on `apt update` until they fetch the new key with the `curl`
  line above. Say so in the release notes.

## CI

`.github/workflows/build-linux-deb.yml` builds each arch natively and is
wired into the same orchestrators as mac/windows: label a PR
`build-linux-deb` to build `preview` (one label, both arches — the upload job
publishes into the production installer bucket, so it opts in like the signed
mac/windows installers do), pushes to `staging` build `stable` (against the
staging server ref and API), releases build `prod` with the CalVer tag baked
in. Uploads go through
`upload-installer-to-s3.yml` with
platforms `linux-amd64` / `linux-arm64` — one call per arch, because the
uploader's stable/prod alias objects (`mindshub-cowork-staging.deb`,
`mindshub-cowork-latest.deb`) are keyed only by platform prefix and the two
architectures would otherwise overwrite each other.

As with local Windows/macOS builds, `server-credentials.json` (Google OAuth
client IDs baked in by CI) is absent locally, so local debs skip the bundled
credentials — the runtime treats that as dev mode.
