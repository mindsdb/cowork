# Desktop Python 3.12 migration

The desktop selects Python `>=3.12,<3.13` for installation, updates, repair,
rollback and the release-contract helper. This is a desktop runtime policy;
cowork-server's package compatibility range remains unchanged.

Before the normal server startup, check the managed tool environment. An
existing 3.13 installation is rebuilt using its installed server version (rcs
included) or exact server/Anton Git commits. Unknown or custom source metadata
is left alone. Automatic-update opt-out also opts out of migration. Account
files, credentials, databases and project environments are not moved by the
migration. Anton's existing Python-version check recreates project environments
when they are next opened on the new interpreter.

The server lifecycle lock covers backup, installation, interpreter verification,
health check and rollback. The prior tool environment, launcher files and release
installer's incomplete marker are copied outside uv's tools directory before
replacement. A failed install, wrong interpreter or failed server health check
stops the candidate and restores those copies. The next normal startup can use
the restored 3.13 environment, and migration is retried on a later launch.
Success requires both a Python 3.12 interpreter probe and a healthy server.

## Packaged QA before merge and release

Run on macOS (Apple Silicon and Intel) and Windows under a standard user:

- Fresh install: server and new cells report Python 3.12; install/import a package.
- Existing 3.12 installation: no environment replacement or extra installation.
- Existing healthy 3.13 installation: migrate at launch even when the server
  release is already current. Preserve stable/rc version, channel and installed
  dependency selection. Confirm the account, projects and stored connections.
- Open a project with an existing 3.13 scratchpad environment: it is rebuilt on
  3.12. Check package imports and reinstall packages if needed; this PR does not
  change Anton's scratchpad-cache migration. Project files must remain intact.
- Fail downloads or dependency preflight: restore the prior environment and all
  launchers; original 3.13 server can start. Retry online on a later launch.
- Fail server health after replacement: stop the candidate before restoring its
  environment and any database migration backup.
- Automatic updates disabled: keep the existing 3.13 installation without
  migration. An explicit custom development package is also left alone.
- Confirm normal updates, repair and rollback all request Python 3.12.
- Test a packaged build with sandboxing on: cells, connections, package installs,
  artifacts and previews; confirm private-file and server-environment denials.
  Production sandbox enablement remains a separate release decision.

## Interrupted replacements

The backup is `.cowork-python-migration-<tools-directory-name>` beside the uv
`tools` directory, under the current build channel's storage. A completed
replacement has a `committed` marker and only needs backup cleanup. An interrupted
backup without `ready` never modified the original and is discarded.

A timeout or process exit during replacement can leave an installer child alive.
An `installing` marker therefore blocks boot and automatic restoration instead of
copying over a possibly active writer. Retain the backup. For recovery, first
verify the installer process tree is stopped; only then remove the backup's
`installing` marker and restart the application. Boot restores the previous
environment locally before inspecting its metadata. Failed restoration retains
the backup and blocks startup. Verify this recovery on packaged builds.

This policy intentionally favors preserving the original installation over an
unverified automatic recovery. Review the first-launch copy cost and the manual
interruption-recovery experience before enabling the migration in a release.
