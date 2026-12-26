# Local development

Start with [Run locally](../README.md#run-locally). The repository's `.env` configures Vite. Desktop runtime settings live in the selected [channel's data home](environments.md#where-each-channel-saves-its-data).

## Running two checkouts

Two dev instances share a desktop lock, database and ports by default. Give the second checkout its own home and both ports. For example, in a POSIX shell run

```sh
COWORK_DEV_HOME="$HOME/.cowork-dev-second" COWORK_SERVER_PORT=26867 VITE_RENDERER_PORT=5174 npm run dev
```

## Debugging a build

- Run `ANTON_DEVTOOLS=1 npm run dev` to open renderer DevTools at startup.
- To check the bundled renderer, set `DEV_MODE=full` in the app's runtime `.env` and restart. Remove it afterward to restore normal updates. Packaged builds ignore `DEV_MODE=live`.
- For installed builds, use an [inspectable copy](desktop-releases.md#testing-an-installed-build). Local packages can share production data.

## Testing onboarding on macOS

Quit the app first. Save any previous backup elsewhere. A new reset replaces the channel's existing backup, including its Electron profile backup. Use a test account.

1. Run `bash scripts/reset-onboarding.sh dev` to back up dev state and clear onboarding.
2. Launch the dev app, test onboarding, then quit.
3. Preserve any new work separately before running `bash scripts/restore-onboarding.sh dev`. Use the same channel for both commands.

Review the [reset](../scripts/reset-onboarding.sh) and [restore](../scripts/restore-onboarding.sh) scripts before using another channel. For startup failures involving real data, follow [data recovery](troubleshooting.md#cowork-couldnt-open-your-local-data).
