# Engineering Factory: start here

The Engineering Factory is a build of MindsHub Cowork, on the `factory-m0` branch, that starts coding agents on your work and follows them. Each agent's questions and approvals land in one Inbox, and what it writes lands in a Library you can read.

This page gets you from nothing to your first agent, on a build you make from source. To use Factory without building it, install the Preview build and follow the [getting-started guide](docs/factory/getting-started.md) instead. [FACTORY-DEV.md](FACTORY-DEV.md) has everything else, and [Work on Factory](docs/factory/contributing.md) has the rules for a Factory pull request.

## What you need

- An Apple silicon Mac with the Xcode Command Line Tools, or a 64-bit Linux desktop, with Node 22, npm, [uv](https://docs.astral.sh/uv/) and Python 3.12.
- Claude Code 2.1.337 or later, installed and signed in: `claude --version` prints the version, and `/status` in a plain `claude` session names your organization. A work item's Mode says how Factory starts its Claude Code agents. Manual starts each one in Claude Code's default permission mode, so its permission asks reach the Inbox, and Auto starts it in Claude Code's auto mode, which decides the asks it can. Your Claude Code settings stay as you set them.
- A MindsHub account, the one you sign in to Cowork with.
- A GitHub account with an SSH key to clone Cowork, cowork-server and Anton.

## Run it

```sh
mkdir -p ~/factory && cd ~/factory
git clone -b factory-m0 git@github.com:mindsdb/cowork.git cowork
git clone -b factory-m0 git@github.com:mindsdb/cowork-server.git cowork-server
git clone -b factory-m0 git@github.com:mindsdb/anton.git anton
mkdir -p ~/.cowork-dev && touch ~/.cowork-dev/.env && chmod 600 ~/.cowork-dev/.env
cd ~/factory/cowork && make dev
```

The first run installs dependencies and takes about five minutes. Sign in to MindsHub when the window opens, and pick your organization. If macOS asks for Keychain access, click "Always Allow". Quit any other `npm run dev` of Cowork first, since the two share a port.

## Your first agent

After you sign in, the app opens on Cowork the first time, with its side bar folded. Press ⌘B to open the side bar, click "Factory" in the **Cowork | Code | Factory** switch, and Factory opens on New work item. The quickest first agent runs on a sample repository:

1. Under the box, click "Try it" on the "Try it on a sample" card. Cowork clones the public `mindsdb/factory-sample` repository into `~/factory-sample`, makes a `factory-sample` Project on it, and fills the box with a small fix: `Fix slugify in sample.py so that python3 -m unittest passes.` If you have exactly one GitHub account on github.com in Connect Apps and Data, Cowork also adds it to the Project, so the Project's agents and tasks reach GitHub with it. The card names that account, and you can change it in Project settings. Nothing starts yet. Once that Project exists, the starter examples take the card's place, whatever Project the box has picked. Each example clones the sample back into `~/factory-sample` if you removed it, and also brings an unchanged clone of the sample up to date from GitHub, while a clone you changed, or one in a folder not named `factory-sample`, stays as it is.
2. Keep "Claude · your sign-in", and click "Create". The work item opens on its page, with Plan's card. Click "Start" on the card, and Plan starts.
3. The agent opens on its Chat, inside the work item's tab, under "<work item> › Plan". Claude Code asks in the Terminal whether to trust the folder the agent works in, and the Chat reads "Waiting to trust" with that folder's name, with Answer and Open Terminal beside it. Answer opens the Project's trust question: choose Trust, then save, and Cowork starts the agent again in its Terminal. Or click Open Terminal and answer "Yes, I trust this folder". A permission Claude Code asks for shows as a card under the tabs, above the Chat or the Terminal: answer it on the card or in the Terminal, and the first answer counts. Back shows the work item's page.
4. When the agent finishes, open the Inbox and answer what the agent left there. The "Start Build?" card starts the next agent, which writes the fix on its own branch, and "Not now" leaves it there. Unless you are a MindsDB member, you can't push to `mindsdb/factory-sample`, even with your GitHub account on the Project, so no pull request opens there. If an ask to push the branch, open a draft PR or post a review shows, choose "Deny": the fix stays on its branch in `~/factory-sample`, and the sample's pull request stays unreviewed.

Once the sample Project exists, New work item lists five starter examples under its box: a small fix, a feature, a question, a pull request review, and a failing test to debug. Each one fills the box with its kind of work and its text on the sample Project, and makes nothing until you click "Create". A pick from another Project moves the box to the sample Project. While the box is on another Project, a line under the examples' title names the Project they run in.

To start on your own code, make a Project. Click Projects in Factory's side bar, then "New project". Name it, click "Choose a folder", and pick a checkout of a GitHub repository you know. Open the repository's row, type its base branch, such as `main`, and click "Create". Build needs a repository with a GitHub remote, so a local-only folder stops at the hand-off. Then pick your Project and a kind of work in New work item, such as Docs with `Write a one-page overview of this repository for a new engineer`, and click "Create", then "Start" on the work item's page. When the agent finishes, the Library holds the page it wrote.

Something didn't match? Check [FACTORY-DEV.md](FACTORY-DEV.md).
