# Engineering Factory: start here

The Engineering Factory is a build of MindsHub Cowork, on the `factory-m0` branch, that starts coding agents on your work and follows them. Each agent's questions and approvals land in one Inbox, and what it writes lands in a Library you can read.

This page gets you from nothing to your first agent. [FACTORY-DEV.md](FACTORY-DEV.md) has everything else.

## What you need

- An Apple silicon Mac with the Xcode Command Line Tools, Node 22, npm, [uv](https://docs.astral.sh/uv/) and Python 3.12.
- Claude Code 2.1.337 or later, installed and signed in: `claude --version` prints the version, and `/status` in a plain `claude` session names your organization. In `~/.claude/settings.json`, set `"permissions": { "defaultMode": "default" }`, keeping the file's other settings, so your agents' permission asks reach the Inbox. It applies to every Claude Code session on your Mac.
- A MindsHub account, the one you sign in to Cowork with.
- A GitHub account with an SSH key, to clone `mindsdb/cowork` and `mindsdb/cowork-server`.

## Run it

```sh
mkdir -p ~/factory && cd ~/factory
git clone -b factory-m0 git@github.com:mindsdb/cowork.git cowork
git clone -b factory-m0 git@github.com:mindsdb/cowork-server.git cowork-server
mkdir -p ~/.cowork-dev && touch ~/.cowork-dev/.env && chmod 600 ~/.cowork-dev/.env
cd ~/factory/cowork && make dev
```

The first run installs dependencies and takes about five minutes. Sign in to MindsHub when the window opens, and pick your organization. If macOS asks for Keychain access, click "Always Allow". Quit any other `npm run dev` of Cowork first, since the two share a port.

## Your first agent

1. Make a Project. Click Projects in the side bar, then "New project". Name it, click "Choose a folder", and pick a checkout of a GitHub repository you know. Open the repository's row, type its base branch, such as `main`, and click "Create". Build needs a repository with a GitHub remote, so a local-only folder stops at the hand-off.
2. Click Factory at the top of the side bar. In the Start box, pick your Project, pick Docs under "Kind of work", and keep "Claude · your sign-in".
3. Type `Write a one-page overview of this repository for a new engineer` and click "Start".
4. The agent opens on its Terminal, inside the work item's tab, under "<work item> › Start work". Answer Claude Code's folder question with "Yes, I trust this folder". A permission Claude Code asks for shows as a card above the Terminal: answer it on the card or in the Terminal, and the first answer counts. Back shows the work item's page.
5. When the agent finishes, open the Library to read the page it wrote. Then open the Inbox and answer what the agent left there. The "Start Build?" card starts the next agent, which writes the change on its own branch, and "Not now" leaves it there.

Something didn't match? Check [FACTORY-DEV.md](FACTORY-DEV.md).
