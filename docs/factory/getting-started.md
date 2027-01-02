# Get started with Factory

Factory is the Engineering Factory mode of MindsHub Cowork. You describe a piece of work, and Factory starts coding agents on it, one step at a time. For most kinds of work, that is Plan, then Build or Debug, then Review. Each agent's questions and approvals wait for you in one Inbox, and the pages the agents write land in a Library you can read and annotate. This guide takes you from installing the Preview build to a first fix on a sample repository, then to your team's skills and standards, and then to your own code.

To build Factory from source instead, start at [FACTORY-START.md](../../FACTORY-START.md). To change Factory itself, read [Work on Factory](contributing.md).

The screenshots mark each control you use with an amber ring and a number, in the order you click.

## In short

1. **Get the app.** Download the macOS installer from the [Installers built comment](https://github.com/mindsdb/cowork/pull/1714#issuecomment-7802972860) on cowork#1714, install it, and sign in to MindsHub.
2. **Have your tools ready:** a Mac with Apple silicon, and Claude Code and the GitHub CLI, both signed in. [What you need](#what-you-need) says why.
3. **Run a first task.** Open **Factory**, connect GitHub, click **Try it**, and answer the asks in the Inbox. Steps [3](#3-open-factory) to [8](#8-see-the-result) walk through it.
4. **Add your team's skills.** Your team keeps its skills in a Git repository, often with its standards. Ask a teammate for its URL, and add it as a team source in your project's **Project settings**, as [step 10](#10-add-your-teams-skills) shows.
5. **Use your team's standards.** When the team source holds your team's coding standards, writing register or review rules, switch them on beside its skills. Import a file of your own in **Settings** only to use it in place of the team's. [Step 11](#11-use-your-teams-standards) shows both.
6. **Try more examples.** The [sample's README](https://github.com/mindsdb/factory-sample#the-examples) holds one example for each kind of work.

## Contents

- [What you need](#what-you-need)
- [1. Install the Preview build](#1-install-the-preview-build)
- [2. Sign in](#2-sign-in)
- [3. Open Factory](#3-open-factory)
- [4. Connect GitHub and Linear](#4-connect-github-and-linear)
- [5. Try it on a sample](#5-try-it-on-a-sample)
- [6. Start your first task](#6-start-your-first-task)
- [7. Answer the asks](#7-answer-the-asks)
- [8. See the result](#8-see-the-result)
- [9. Try more examples](#9-try-more-examples)
- [10. Add your team's skills](#10-add-your-teams-skills)
- [11. Use your team's standards](#11-use-your-teams-standards)
- [12. Choose who runs each kind of work](#12-choose-who-runs-each-kind-of-work)
- [13. Talk to the coordinator](#13-talk-to-the-coordinator)
- [14. Work on your own repository](#14-work-on-your-own-repository)
- [What of your own setup reaches an agent](#what-of-your-own-setup-reaches-an-agent)
- [When something goes wrong](#when-something-goes-wrong)

## What you need

- **A Mac with Apple silicon.** Factory's agents run in terminal tabs that need one. On any other computer, Start stays off with "Terminal tabs need a Mac with Apple silicon".
- **Claude Code**, installed, signed in, and on your shell's `PATH`. In a new terminal, `claude --version` prints its version. Use version 2.1.337 or later, since Cowork follows older versions less fully. Factory's Claude agents run your own Claude Code, on your own plan. A work item's **Mode** says how Factory starts each one. **Manual** starts it in Claude Code's default permission mode, so its permission asks come to Factory's Inbox, and **Auto** starts it in Claude Code's auto mode, which decides the asks it can. Your Claude Code settings stay as you set them.
- **A MindsHub account.** The Preview build signs in to MindsHub's staging service.
- **A GitHub account.** An agent can push a branch and open a draft pull request only on a repository where your account has write access.
- **The GitHub CLI, `gh`**, signed in with `gh auth login`. GitHub can refuse Cowork's own GitHub connection, for example in an organization that hasn't approved it. Then a Claude Code or Codex agent pushes with your own `git` and opens the draft pull request with `gh`, and each command asks you first. [Step 4](#4-connect-github-and-linear) says more.

## 1. Install the Preview build

Each build of the `factory-m0` branch updates one comment on [cowork#1714](https://github.com/mindsdb/cowork/pull/1714), headed **Installers built**, with the installers it built. The comment keeps the newest installer of each platform and names the commit it came from. That pull request stays open as a draft and never merges, and the comment stays in place.

1. Open the [Installers built comment](https://github.com/mindsdb/cowork/pull/1714#issuecomment-7802972860).
2. In the **macOS installer (.pkg)** row, click the `downloads.mindshub.ai` link. The file's name reads like `mindshub-cowork-2.26.12.14.1-preview-cda5937.pkg`.
3. Open the file, and follow the installer.

The installer adds **MindsHub Cowork (Preview)** to your Applications. It keeps its data in `~/.cowork-preview`, apart from any other Cowork on your Mac.

## 2. Sign in

1. Open **MindsHub Cowork (Preview)**. On **Get started**, click **Sign in**, or **Create a free account** if you have no account yet.
2. Finish in your browser. Meanwhile the app reads "TESTING LINK…", or "FINISH SIGN-UP IN YOUR BROWSER" after **Create a free account**.
3. If you belong to more than one organization, **Choose an organization** asks which one this computer works in. Pick it, and click **Continue**.
4. After **You're all set!**, the first launch shows **LOADING WORLD** while it installs what Cowork runs on: the Xcode Command Line Tools, git, uv and Cowork's own local service. It ends with **SETUP COMPLETE!** and opens the app.

![The Get started screen, with Sign in marked 1](images/02-sign-in.png)

## 3. Open Factory

The app opens in Cowork mode. Click **Factory** in the **Cowork | Code | Factory** switch at the top of the side bar. If the side bar is folded, press ⌘B to open it.

Factory opens on **New work item**. Factory's side bar holds **New** (⌘N), which opens that page again, then **Inbox** (⌘1), **Agents** (⌘2), **Library** (⌘3), **Coordinator**, **Projects** and **Connectors**.

![Factory's first page, with the Factory switch marked 1 and the Try it button marked 2](images/03-open-factory.png)

## 4. Connect GitHub and Linear

Connect GitHub before you try the sample. When you have exactly one GitHub account, the sample project gets it by itself.

1. Click **Connectors** in Factory's side bar. With no connections yet, the **Connectors Directory** opens by itself. Otherwise, click **Connect** at the top of the page.
2. Pick **GitHub**. Picking a connector also adds a task, such as **Connect GitHub**, under **Recent tasks** in Cowork's side bar. You can leave it there.
3. In the **Connect** form, click **Authorize with GitHub**, and finish in your browser.
4. If your team tracks its work in Linear, connect **Linear** the same way. If the directory doesn't list it, type `Linear` in its search box. The form reads "Waiting for Linear sign-in…" until you finish in your browser. Then, on a project's page in Cowork, in the **Connections** card, pick the Linear connection and enter the **Linear team key**: for ENG-123, enter ENG.

![The Connectors Directory, with GitHub marked 1](images/04-connect-github.png)

![The Connect form, with Authorize with GitHub marked 1](images/04b-authorize-github.png)

With GitHub connected, an agent can push a branch and open a draft pull request, each time only after you click **Allow once**. With Linear connected, you can paste a Linear issue's link in New work item, or type the bare id of a ticket in the project's team, such as ENG-123. The work item links the ticket and takes its title, and a title Cowork can't read right away fills in later. If you rename the work item, your name stays. If Cowork can't find or check an id, the box says so and makes nothing, and a second click on **Create** makes the work item without that link. An agent can also make tickets, each after you approve it.

**If GitHub refuses the connection.** GitHub can refuse Cowork's GitHub connection, for example when your organization hasn't approved it, or when your account can't write to the repository. The draft PR ask then ends with "No PR opened:" and the reason, such as "the … organization on GitHub hasn't let this project's GitHub connection in". A Claude Code or Codex agent then does the same work with your own tools in its terminal. It asks to run `git push`, then `gh pr create --draft`, and each command waits for your **Allow once**. Sign in to `gh` with `gh auth login` before you start. A pull request opened this way doesn't show on the work item, so the agent gives you its link. An owner of the organization can approve the connection on GitHub, which fixes it for good.

## 5. Try it on a sample

The sample is the public [mindsdb/factory-sample](https://github.com/mindsdb/factory-sample) repository. It holds a few small Python programs, each with a planted bug and a test that fails until the bug is fixed.

1. Click **New** at the top of Factory's side bar. Under the box, on the **Try it on a sample** card, click **Try it**.
2. Cowork clones the sample into `~/factory-sample`, and makes a project named `factory-sample` on it. It fills the box with `Fix slugify in sample.py so that python3 -m unittest passes.`
3. If you connected one GitHub account, the card says that Cowork added it to the sample project.

Nothing starts yet. Under the text, the box shows its project, its kind of work, such as **Kind: Small fix**, what it **Runs on**, and its **Mode**.

![New work item filled with the small fix, with the project chip marked 1 and Create marked 2](images/05-start-box.png)

If `~/factory-sample` already holds a clone of the sample, Try it reuses that clone. To start clean, move an older clone aside first.

## 6. Start your first task

1. Click **Create**. Cowork makes the work item and opens its page, and no agent works on it yet. In the background, Create also starts the project's **coordinator**, an agent that watches the project's work items, answers your questions and prepares new work.
2. Answer Claude Code's folder question. The first time Claude Code opens a folder, it asks "Quick safety check" in its Terminal, with **No, exit** selected. Click **Coordinator** in the side bar, then **Terminal**. Press the Down arrow to select **Yes, I trust this folder and its repository**, and press Return. Until you do, the agent's row reads "Answer the trust prompt in its terminal". Claude Code can ask again for each new folder, such as a new worktree, and the next agent's Terminal works the same way. A folder that Claude Code already trusts gets no question.

![The coordinator's Terminal, with Claude Code's folder question and "Yes, I trust this folder and its repository" marked 1](images/06-trust-prompt.png)

The work item's page shows a card headed **Plan**, with the kind of work and the picks that Plan runs on. Meanwhile the coordinator reads the repository, and writes what it found and the picks it suggests into the work item's description. When you're ready, check the card's **Kind** row, and click **Start** (⌘↵). Plan starts. You don't have to wait for the coordinator: Start works as soon as the card shows its picks.

![Plan's card, with the Kind row marked 1 and Start marked 2](images/07-start-work.png)

## 7. Answer the asks

Each question or approval waits for you in three places: the **Inbox** (⌘1) under **Needs you**, the work item's own page, and a bar at the top of the agent's page, headed "1 needs you". Answer it in any one of them. For a small fix, the asks come in this order:

| The ask | What it asks you | What to click |
| :-- | :-- | :-- |
| **Run …?** | To let Plan run a command that reads the code, such as `python3 -m unittest` | **Allow once**, or **Deny** |
| Plan's sign-off | To accept Plan's draft of the fix | **Review and sign off** (⌘↵) opens the draft in Details with **Sign off** focused. Read it, then press ⌘↵ or click **Sign off**, or **Send back** with what to change. |
| **Start Build?** | To start the next agent, with the picks Plan suggests | **Start**, or **Not now** |
| **Build's plan is ready** | To accept Build's own plan for the change | **Approve build plan**. **Details** also holds **Keep planning**. |
| **Write to …?** | To let Build edit a file in its worktree | **Allow once**, or **Deny** |
| **Run …?** | To let Build run the tests and commit | **Allow once**, or **Deny** |
| Build's sign-off | To accept the finished change | **Sign off**, or **Send back** |
| **Push … and open a draft PR on … into …?** | To push the branch and open a draft pull request | **Allow once** (⌘↵), or **Deny** |
| **Start Review?** | To start Review on the change | **Start**, or **Not now** |

Review then asks the same way: to run commands, to approve its fix plan with **Approve fix plan**, to push when it has fixes, and to sign off.

![Plan's sign-off, opened from Review and sign off, with Sign off focused and marked 1 and Send back marked 2](images/08-plan-sign-off.png)

![Plan's command ask, with Allow once marked 1 and Deny marked 2](images/09-run-ask.png)

Now and then an ask shows only in the agent's **Terminal**, as Claude Code's own "Do you want to proceed?" prompt. That happens when Factory can't show the agent's request as a card, such as a draft PR call with a wrong field. The ask's **1 ask** chip then opens that Terminal. Press Return on **1. Yes**, or pick **3. No**. A draft PR still waits for its own **Allow once** card after that, so nothing reaches GitHub from the Terminal's answer.

Nothing reaches GitHub until you click **Allow once** on the draft PR ask.

![The draft PR ask, with Allow once marked 1 and Deny marked 2](images/10-draft-pr-ask.png)

Only members of the mindsdb organization on GitHub can push to the sample. For anyone else, the push is refused with "Not pushed: this project’s GitHub connection can’t push to mindsdb/factory-sample". So on the sample, click **Deny** unless you're a member. The fix stays on its branch, in a worktree on your Mac. On a repository you can push to, the same ask opens a real draft pull request.

## 8. See the result

- **The Inbox** (⌘1) shows the work item's row, its asks, and what needs you.
- **The work item's page** shows each agent and its state. Build writes a note on what it changed into the work item's description.
- **Agents** (⌘2) shows each agent's **Chat**, **Terminal** and **Messages**, and the skills it loaded at launch.
- **The Library** (⌘3) holds the pages the agents write, by kind: **Findings**, **Plans**, **Answers** and **Project notes**.
- **GitHub** shows the draft pull request, on a repository you can push to. The work item's **PR** row names it with its CI state, such as "#10 · draft · CI passing".

Review doesn't ask anyone on GitHub to review the pull request, so ask your reviewers yourself. When Review signs off, the work item's page reads "Review is signed off. Close the work item when you're ready." Click **Close** when you're done with it.

To comment on a Library page, select some text, in Read or in Edit, and press ⌘⇧N or click **Note** in the bar that shows at the selection. Type your note, and click **Add note**. Your notes collect in the page's tray, under **Comments and notes**. The tray's **Send to** button sends them to the agent that wrote the page, either to discuss them or to make a new work item from them. A page that you added yourself has no agent behind it, so its notes go to the coordinator.

![A Library page with a line selected, with the Note button marked 1](images/11-library-note.png)

![The page's tray with one note, with Send to Coordinator marked 1](images/11b-library-send.png)

## 9. Try more examples

Once the sample project exists, a **Starter examples** list takes the card's place under the box in New work item. Each example fills the box with a kind of work and its text on the sample project. Click **Create**, then **Start** on the work item's page:

![The Starter examples list in New work item, with Fix a small bug marked 1](images/18-starter-examples.png)


- **Fix a small bug**, the small fix from [step 5](#5-try-it-on-a-sample).
- **Add a feature**, a search command for a small notes program.
- **Ask a question**, about how the sample handles accented letters.
- **Review a pull request**, on an open pull request in the sample.
- **Debug a failing test**, in a reading-time module.

The sample's [README](https://github.com/mindsdb/factory-sample#the-examples) has every example, with what each one shows you and how to tell that it worked. It also has examples without a button: work started from a Linear issue, a note on a Library page, a question for the coordinator, a message passed to a running agent, and two work items that the coordinator talks to at once.

## 10. Add your team's skills

Each Factory agent loads a built-in skill for its role, such as Plan or Build. A team source adds your team's own skills to a project, from a Git repository or a Git folder on your Mac that holds `SKILL.md` files. A team skill can also replace a built-in one. The same source can hold your team's standards and instruction files.

Factory's side bar has no entry for Project settings. To open them, click **Cowork** in the switch, then **Projects**, then your project's name. On the project's **Repositories** card, click **Project settings**.

![The project's page in Cowork, with the Repositories card's Project settings button marked 1](images/12-project-settings.png)

1. Under **Skills**, in **Team sources**, click **Add a source**.
2. In **Git URL or folder**, paste the repository's URL, or click **Choose folder…** and pick a Git folder on your Mac. **Name** is optional. **Branch** starts at `main`; change it to follow another branch.
3. Click **Add source**. The source's row shows its revision, and then one row for each item it holds, with the item's kind and its own switch.
4. Switch on the items this project should use, or turn on the switch on the source's own row to switch on all of them. Then click **Save changes**.

![The Add a source dialog, with Git URL or folder marked 1, Branch marked 2 and Add source marked 3](images/13-add-source.png)

![A team source's items, with one item's switch marked 1 and Save changes marked 2](images/14-source-items.png)

A source lists three kinds of items: skills, standards, and instruction files such as `AGENTS.md` or `CLAUDE.md`. It doesn't list the repository's GitHub workflow files, which no Factory agent loads. Your team's skills repository says which items to switch on.

When a team skill replaces a built-in one, the next agent's ask says so under its picks, for example "Build runs the team's build (replaces the built-in)."

A switched-on instruction file reaches every agent in the project, on every harness, the coordinator too. If you switched on an `AGENTS.md` before you updated Cowork, only agents on **Codex · MindsHub** loaded it then. Every agent loads it now, with no new click, so read it again, and switch it off if it's meant for Codex alone. Where an instruction file conflicts with one of your own rules or standards, agents follow yours.

When the source's branch moves on, its row shows **Update available**. Click **Show changes** to read what changed, and **Apply** to take it. An update reaches every project that uses the source. An agent that is already running keeps the skills it started with. New standards and instruction files reach it when its text is next built:

- **Claude Code and Codex on your own sign-in, and Claude · MindsHub**: at the agent's next start or relaunch.
- **Codex · MindsHub**: when the agent's runtime next opens.
- **Anton**: at the agent's next turn.

**Save changes** refuses a standard or an instruction file that agents can't load, and the message names the file. **Apply** refuses one only when the update changes it, so an old file in one project never holds back the update for the others. A file can hold up to 96,000 bytes of UTF-8 text, and a project's instruction files can hold up to 120,000 bytes together. If Cowork can't read a switched-on file in a source it still has, the agent starts anyway and tells you which file is missing before it changes anything. If the source itself is gone from this Mac, its files are left out with no message, so reconnect it in Code's Skills Library. If Cowork can't read its list of sources, no agent in the project starts until it can.

## 11. Use your team's standards

Standards are Markdown files that agents load at every start, beside their skills. There are three:

- **Coding standards**: Build, Review, Debug and PR review load it.
- **Writing register**: every agent loads it, the coordinator too.
- **Review rules**: Review and PR review load it.

### Switch on the team's copies

A team source supplies a standard when its repository holds one of these files, with exactly this name, in a `standards` folder at its top level:

- `standards/coding-standards.md`
- `standards/writing-register.md`
- `standards/review-rules.md`

Each one has a row under the source in **Team sources**. Switch it on and click **Save changes**, as [step 10](#10-add-your-teams-skills) shows. The switch covers this project only, so do it in each project that should use the team's standards. A project takes one standard of each kind, so if two sources both hold coding standards, switch on one of them.

### Use a copy of your own

Import a file only when you want your own text in place of the team's. Open **Settings**, and under **Factory**, click **Standards and learning**. Under **Your standards**, click **Import a file** on the standard you want, and pick the file. The row then shows the file's name and size, such as "coding-standards.md · 3,548 bytes". A standard can hold up to 96,000 bytes. Cowork keeps its own copy, so click **Re-import** after the file changes. **Edit** changes Cowork's copy, and **Clear** removes it.

![Standards and learning, with Coding standards' Import a file button marked 1 and Writing register's marked 2](images/15-standards.png)

Your own copy belongs to you, not to a project: one copy on your Mac serves every project. It wins over the team's copy of the same kind, and the team's row in **Team sources** then says **Your own copy is used**. If you imported your team's file before team sources could supply it, agents still load that import, and the team's later updates don't reach them. Click **Clear** on it, and agents load the team's copy from their next start in each project that switches it on.

A teammate's own writing register replaces the team's whole file. Put the rules that every agent must follow in an instruction file such as `AGENTS.md`, which no import replaces.

### Choose the Claude Code memory folder

**Standards and learning** also holds the **Claude Code memory folder**, where Claude Code agents load and save their auto memory. By default, each repository keeps its own. To share one folder across your projects, click **Choose** and pick it. Codex and Anton agents don't load this memory.

## 12. Choose who runs each kind of work

Open **Settings**, and under **Factory**, click **Kinds of work**. Each kind of work has a row that shows its stages and whether it **Starts in** Manual or Auto. Click a kind to open its page. The top of the page holds Plan's harness, model and effort, and **Starts in**. **Starts in** counts only while **Mode for new work items**, on the **Work** page under **Factory**, is Manual, and the **Mode** you last picked for a work item in the project comes before it. Under the picks, each stage has a card with the skill it runs and its steps. **Change** picks another skill for the stage, and **Add a step** adds a step of your own, which can wait for your approval. To undo your changes, open the **⋯** menu and click **Reset** for that kind. To change the picks for one project only, open its Project settings, and in the **Factory** section, click **Edit for this project** next to **Kinds of work**.

![Small fix's page in Kinds of work, with its harness pick marked 1 and its Starts in pick marked 2](images/16-kinds-of-work.png)

A harness is the agent program that runs the work, and who pays for it:

- **Claude · your sign-in** runs your own Claude Code in a terminal, on your own plan. Every kind that runs on Claude ships on it.
- **Claude · MindsHub** runs Claude Code on your MindsHub credits.
- **Codex · MindsHub** runs Codex on MindsHub's models and your MindsHub credits, with nothing to install. PR review, Tests and Dependency update ship on it.
- **Codex · your sign-in** runs your own Codex, on your ChatGPT plan or key.
- **Anton** runs MindsHub's own agent. General ships on it. It asks before each write outside Cowork that it can recognize, such as a message it sends, and not before a change to your project's files. A few writes go out with no card, such as a `git push`, or one from a program Anton doesn't know that has a sign-in of its own. Anton's [write check](https://github.com/mindsdb/anton/blob/main/docs/docs/developer/write-check.md#what-it-cant-hold) lists what it can't hold. When nobody answers a card within five minutes, Anton doesn't make the write. **More time** on the card gives you five more. In **Auto** too, you start each Anton agent yourself and answer its cards.

**Manual** needs you at every ask. **Auto** answers the asks it can for agents that run on MindsHub: Build, Debug and Review plans and sign-offs, the next agent's start, and a question that comes with a suggested answer. In the Inbox, Auto never answers Plan's sign-off or a command ask, and never answers for an agent on your own sign-in. On any sign-in, each Claude Code agent of an Auto work item also starts in Claude Code's auto mode, which decides the asks it can, so a command it approves runs without reaching the Inbox. Anything that reaches other people, such as a pull request, always needs you.

## 13. Talk to the coordinator

Each project has one coordinator. Click **Coordinator** in Factory's side bar to open its page, with its **Chat**, **Terminal** and **Messages**. Type in **Ask the coordinator** to ask it anything about the project's work, for example `What's open in this project, and what waits on me?`. It proposes changes to the project's work items, and a proposal waits for your approval.

![The coordinator's page, with its Ask the coordinator box marked 1](images/17-coordinator.png)

Entering Factory starts your current project's coordinator, with no click, and stays on New work item. Picking a project in New work item does the same for that project. A stopped coordinator resumes by itself. A new coordinator starts by itself only when it runs on MindsHub. On your own sign-in, its page waits until you click **Start the coordinator**. **Create** in New work item also starts or resumes it when the work begins with Plan. A coordinator that you closed with **Leave it stopped** stays stopped until you create such a work item, send it something from the Library, or restart it.

A **Replace the coordinator?** card opens when the coordinator compacts its context, a second start finds it running, or it asks to be replaced. **Replace** starts a new coordinator from the old one's note, and your work items don't change. **Keep this one** keeps it. You can ask the coordinator to propose its replacement at any time.

### Group your work by initiative

An initiative is a larger effort that several work items belong to. Each project's **Context** page has an **Initiatives** heading for them. To add one, open your project's **Context** page in the Library, click **Edit**, add one line per initiative under **Initiatives**, and click **Save**.

A line names the initiative and says how its work items are told apart: a Linear project, a branch, or a repository. It can also point at a rules page in the Library. For example:

```markdown
- **Payments**: work items in the Linear project "Payments", on the main branch of acme/api. Rules: projects/payments/context.md
```

At the start of each turn, the coordinator reads these lines. On the **State** page, it lists the open work items under one heading per initiative, and the items that match none under "Other". Each **Log** line names its item's initiative. The coordinator reads the lines as plain text, so write them in plain words.

You can also ask the coordinator to add an initiative, and it adds a line only when you name one. **Rules**, **People** and **Initiatives** on the Context page are yours to write. The coordinator keeps **Repositories** equal to the project's repositories by itself.

### Agents talk to each other

Agents send each other messages, and only the coordinator writes to you. Each agent's page has a **Messages** tab beside **Chat**, **Terminal** and **History**, headed "Messages between … and the other agents". You can read the messages there, and they never approve anything for you. To tell a running agent something, ask the coordinator to pass it on. For example, while Build runs the sample's small fix, type this in **Ask the coordinator**:

`Tell Build to also add a test that slugify("  Hello   World  ") returns "hello-world", and to tell you when it passes.`

The coordinator messages Build, and Build's **Messages** tab lists the message. When Build answers, the coordinator posts the answer in its Chat. An idle Claude Code agent wakes to read a message. An agent on another harness reads it when its next turn starts.

The coordinator talks to every work item in the project. With two work items open, ask it to tell each one's running agent what the other one changes, and whether they touch the same files. It messages each work item's agent, and answers you with a table of both work items and their files. The sample's [README](https://github.com/mindsdb/factory-sample#run-two-work-items-with-one-coordinator) walks through it.

![The coordinator's answer about two work items, with both items that need you marked 1, the table of each item's files marked 2 and the Load panel's two running agents marked 3](images/20-coordinator-two-items.png)

Each work item's agent gets the coordinator's message in its **Messages** tab:

![A Plan's Messages tab, with the tab marked 1 and the coordinator's message marked 2](images/19-agent-messages.png)

## 14. Work on your own repository

1. Click **Projects** in Factory's side bar, then **New project**. Factory works in the new project once you create it.
2. Name the project, click **Choose a folder**, and pick a checkout of one of your GitHub repositories.
3. Open the repository's row, type its base branch, such as `main`, and click **Create**.
4. Click **Cowork** in the switch, then **Projects**, then the project's name, and find the **Connections** card on its page. Under **GitHub**, pick your GitHub connection for the repository, and click **Save changes**. If your team has a team source, add it as [step 10](#10-add-your-teams-skills) shows.
5. Click **Factory** in the switch. Click **New**, describe the work, and click **Create**. Then click **Start** on the work item's page.

Build, Debug and Review need a repository with a GitHub remote. A folder with no remote, or a project with no repository, such as **general**, stops before Build.

Project settings has more rows under **Factory**:

- **Library folder** keeps the project's Library pages as Markdown files in a folder you pick. You can't change or clear it once you save it, so pick with care.
- **Extra folders** lets every agent in the project read and write folders beyond its worktree.
- **Shared context** lets agents read the project's pages and the notes and findings of its other agents. It is on unless you switch it off.

## What of your own setup reaches an agent

Factory's own parts reach agents on every harness: your standards, the skills, standards and instruction files a project switches on from a team source, and Factory's built-in skills. Your own Claude Code and Codex setup reaches only the harnesses that run on your own sign-in:

- **Claude · your sign-in** runs your own `claude` with your own `~/.claude` folder. It loads your `CLAUDE.md`, your `settings.json` with its permissions and hooks, your MCP servers, your plugins and your skills.
- **Claude · MindsHub** runs Claude Code on Cowork's own config folder, so nothing in your `~/.claude` reaches it.
- **Codex · your sign-in** runs your own `codex` with your `~/.codex` folder, and loads your `config.toml`, `AGENTS.md`, MCP servers and skills. A top-level `profile`, or `approval_policy = "untrusted"`, in `config.toml` stops it from starting.
- **Codex · MindsHub** runs on Cowork's own Codex folder.
- **Anton** loads none of your Claude Code or Codex setup.

So put a rule that every agent must follow in your team source's `AGENTS.md`, and not only in your own `CLAUDE.md` ([Use your team's standards](#11-use-your-teams-standards)). Your own writing register reaches every agent too, but it replaces your team's whole file, so start it from the team's text. Every tool of a GitHub or Linear MCP server asks you first, reads included.

## When something goes wrong

| What you see | What to do |
| :-- | :-- |
| "Terminal tabs need a Mac with Apple silicon" | Factory's agents run only on a Mac with Apple silicon. |
| "Claude Code isn't installed on this computer" | Install Claude Code, check that `claude --version` works in a new terminal, then retry. |
| "Finish Claude Code’s setup in its terminal" | A **Claude · MindsHub** agent runs Claude Code in Cowork's own config folder, so Claude Code's first-run setup waits there once. Open the agent's **Terminal**, and finish the setup. |
| "Answer the trust prompt in its terminal" | Open the agent's **Terminal**, select **Yes, I trust this folder and its repository**, and press Return. |
| "Failed: trust not accepted" | The agent ended because you answered **No, exit**. Start the work again, and answer **Yes, I trust this folder and its repository**. |
| "Build, Debug and Review need a repository with a remote." | The work item's project has no GitHub repository, as with **General**. Start the work on the sample project or on your own. |
| "Cowork can’t use … as this project’s Location." | Pick another folder for **New project**. Cowork refuses a folder that is, holds or sits inside one of these: a folder with your agents' settings or keys, such as `~/.ssh` or `~/.claude`, a folder with Cowork's own data, or another project's folder. |
| "… has no GitHub connection." | On the project's page in Cowork, in the **Connections** card, pick your GitHub connection for the repository, and click **Save changes**. |
| "No PR opened: the … organization on GitHub hasn’t let this project’s GitHub connection in." | An owner of the organization approves the connection on GitHub. Until then, sign in to `gh`, and allow the agent's `git push` and `gh pr create --draft` asks, as [step 4](#4-connect-github-and-linear) says. |
| "Not pushed: this project’s GitHub connection can’t push to …" | Your GitHub account needs write access to the repository. On the sample, that is expected unless you're a mindsdb member. |
| "Hit a usage limit" | Your plan's limit ran out. The agent may go on by itself at the reset, or the row names a time to try again. |
| "Codex doesn’t trust Cowork’s hooks yet" | In the agent's Codex terminal, pick **Trust all and continue**, or trust the hooks in `/hooks`. Then click **Start** again. |
| No Factory notifications | macOS asks to allow them at the first one. To allow them later, open System Settings, then Notifications, then MindsHub Cowork (Preview). |
