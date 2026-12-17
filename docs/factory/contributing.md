# Work on Factory

Factory, the Engineering Factory in Cowork, is built in three public repositories, all on their `factory-m0` branch. This page says where its code lives, how to run and test it, and the rules a Factory pull request follows. To use Factory rather than change it, start with the [getting-started guide](getting-started.md).

## Where the code lives

Every Factory pull request targets `factory-m0` in each repository it touches. A change that spans the app and its sidecar is one pull request in each repository.

| Repository | Folder | What it holds |
| :-- | :-- | :-- |
| [mindsdb/cowork](https://github.com/mindsdb/cowork/tree/factory-m0) | `src/renderer/cowork/factory/` | Factory's screens, one folder per area, such as `start`, `inbox`, `agents`, `coordinator`, `library`, `projectSettings` and `skills` |
| | `src/main/factory/` | The desktop side: it launches agents in Claude Code and Codex tabs, writes their settings and hooks, and asks the sidecar for their worktrees |
| | `src/shared/factory-*.ts` | Types that both sides share. `factory-contract.ts` types the sidecar's Factory API |
| | `src/renderer/cowork/factory/api-markers/` | One marker file per Factory API change, as [API changes](#api-changes) says |
| [mindsdb/cowork-server](https://github.com/mindsdb/cowork-server/tree/factory-m0) | `cowork/factory/` | The sidecar's Factory routes, its store, agent launches, the Library and the coordinator |
| | `cowork/factory/alembic/` | Factory's own migration lineage, as [Migrations](#migrations) says |
| | `cowork/coding/` | Projects, skills and team skill sources, which Code mode shares |
| | `cowork/skills_builtin/` | Cowork's built-in skills, Factory's among them: one for each role, such as `kickoff-ticket` for Build, and one for each kind of work |
| | `tests/factory/` | The sidecar's Factory tests |
| [mindsdb/anton](https://github.com/mindsdb/anton/tree/factory-m0) | | Anton, one of the agent harnesses Factory runs |

cowork-server's [FACTORY.md](https://github.com/mindsdb/cowork-server/blob/factory-m0/FACTORY.md) is the sidecar's own Factory guide: its records, the Library, project connections, work items and the database lineage.

## Run it from source

[FACTORY-START.md](../../FACTORY-START.md) gets you from three clones to a first agent. [FACTORY-DEV.md](../../FACTORY-DEV.md) has the rest. In short:

```sh
mkdir -p ~/factory && cd ~/factory
git clone -b factory-m0 git@github.com:mindsdb/cowork.git cowork
git clone -b factory-m0 git@github.com:mindsdb/cowork-server.git cowork-server
git clone -b factory-m0 git@github.com:mindsdb/anton.git anton
mkdir -p ~/.cowork-dev && touch ~/.cowork-dev/.env && chmod 600 ~/.cowork-dev/.env
cd cowork && make dev
```

`make dev RUN=<name>` starts a named run beside the plain one, with its own home, data folder, Keychain items and sidecar port. Start each run from its own `cowork` checkout or worktree, since a build rewrites the `dist/` folder that a running app loads from.

## Test it

- `make test` in the `cowork` checkout runs Factory's suites in both repositories. Install the app's packages with `npm ci` and the browser with `./node_modules/.bin/playwright install chromium` first.
- For one renderer file, run `npx vitest run <file>` in `cowork`.
- For one sidecar file, run `uv run --locked pytest tests/factory/<file>` in `cowork-server`. `make test/unit` runs the whole unit suite in parallel.

## Rules for a Factory pull request

### API changes

A change to the Factory API adds one marker file, `<marker>.md`, to cowork-server's `cowork/factory/api_markers/`, and a file of the same name to cowork's `src/renderer/cowork/factory/api-markers/`. Name it after the change, in lowercase words joined by hyphens, and write one or two sentences on what the change adds. Two pull requests that each add a marker merge in either order, since neither edits a shared line. The paired `factory-contract` job fails when the two folders name different markers, and **Settings › Factory › Health** names a marker that the app or the sidecar lacks.

### Built-in skills

A pull request onto `factory-m0` never raises `BUILTIN_SKILLS_VERSION` or `CODE_BUILTIN_SKILLS_VERSION` in cowork-server's `cowork/services/skills.py`. Each store records what its last seeding brought it, and it seeds again when the packaged built-ins differ from that record.

### Migrations

Factory's revisions live in `cowork/factory/alembic/versions/`. A revision keeps its id and its parent once its pull request opens, since a store that ran the branch must keep working after the merge. Two pull requests may each add a revision on the same parent. The next revision then names every head as its parent:

```sh
uv run alembic -c cowork/factory/alembic.ini merge heads -m "<what the join joins>"
```

`scripts/check_factory_lineage.py` fails a pull request that rewrites or drops a published revision, forks its base, or leaves the base's heads unjoined. It also fails when your revision and a sibling that merged meanwhile both rewrite one Factory table. Point your revision's parent at that sibling before the merge.

### Screens

When a pull request adds or changes a Factory screen, put a screenshot of the screen at the pull request's head commit in its Screenshots section, beside one of the screen before the change. No check enforces this, but reviewers look for it.
