<!-- gh 2.108.0 owns this text: the headings, descriptions and Aliases
blocks of `gh help reference` from gh 2.108.0, with the flag lines left
out. The machine it came from also listed `gh co` (a user alias) and
`gh stack` (an installed extension); they are not gh's own, so they are
left out too. Refresh it from a new gh with `gh help reference`, keeping
the same lines, and rerun ask-rules.test.ts. -->
# gh reference
## gh agent-task <command>

Work with agent tasks (preview)

Aliases

gh agent-tasks, gh agent, gh agents
### gh agent-task create [<task description>] [flags]

Create an agent task (preview)
### gh agent-task list [flags]

List agent tasks (preview)
### gh agent-task view [<session-id> | <pr-number> | <pr-url> | <pr-branch>] [flags]

View an agent task session (preview)
## gh alias <command>

Create command shortcuts
### gh alias delete {<alias> | --all} [flags]

Delete set aliases
### gh alias import [<filename> | -] [flags]

Import aliases from a YAML file
### gh alias list

List your aliases

Aliases

gh alias ls
### gh alias set <alias> <expansion> [flags]

Create a shortcut for a gh command
## gh api <endpoint> [flags]

Make an authenticated GitHub API request
## gh attestation [subcommand]

Work with artifact attestations

Aliases

gh at
### gh attestation download [<file-path> | oci://<image-uri>] [--owner | --repo] [flags]

Download an artifact's attestations for offline use
### gh attestation trusted-root [--tuf-url <url> --tuf-root <file-path>] [--verify-only] [flags]

Output trusted_root.jsonl contents, likely for offline verification
### gh attestation verify [<file-path> | oci://<image-uri>] [--owner | --repo] [flags]

Verify an artifact's integrity using attestations
## gh auth <command>

Authenticate gh and git with GitHub
### gh auth login [flags]

Log in to a GitHub account
### gh auth logout [flags]

Log out of a GitHub account
### gh auth refresh [flags]

Refresh stored authentication credentials
### gh auth setup-git [flags]

Setup git with GitHub CLI
### gh auth status [flags]

Display active account and authentication state on each known GitHub host
### gh auth switch [flags]

Switch active GitHub account
### gh auth token [flags]

Print the authentication token gh uses for a hostname and account
## gh browse [<number> | <path> | <commit-sha>] [flags]

Open repositories, issues, pull requests, and more in the browser
## gh cache <command>

Manage GitHub Actions caches
### gh cache delete [<cache-id> | <cache-key> | --all] [flags]

Delete GitHub Actions caches
### gh cache list [flags]

List GitHub Actions caches

Aliases

gh cache ls
## gh codespace

Connect to and manage codespaces

Aliases

gh cs
### gh codespace code [flags]

Open a codespace in Visual Studio Code
### gh codespace cp [-e] [-r] [-- [<scp flags>...]] <sources>... <dest>

Copy files between local and remote file systems
### gh codespace create [flags]

Create a codespace
### gh codespace delete [flags]

Delete codespaces
### gh codespace edit [flags]

Edit a codespace
### gh codespace jupyter [flags]

Open a codespace in JupyterLab
### gh codespace list [flags]

List codespaces

Aliases

gh codespace ls, gh cs ls
### gh codespace logs [flags]

Access codespace logs
### gh codespace ports [flags]

List ports in a codespace
#### gh codespace ports forward <remote-port>:<local-port>... [flags]

Forward ports
#### gh codespace ports visibility <port>:{public|private|org}...

Change the visibility of the forwarded port
### gh codespace rebuild [flags]

Rebuild a codespace
### gh codespace ssh [<flags>...] [-- <ssh-flags>...] [<command>]

SSH into a codespace
### gh codespace stop [flags]

Stop a running codespace
### gh codespace view [flags]

View details about a codespace
## gh completion -s <shell>

Generate shell completion scripts
## gh config <command>

Manage configuration for gh
### gh config clear-cache

Clear the cli cache
### gh config get <key> [flags]

Print the value of a given configuration key
### gh config list [flags]

Print a list of configuration keys and values

Aliases

gh config ls
### gh config set <key> <value> [flags]

Update configuration with a value for the given key
## gh copilot [flags] [args]

Run the GitHub Copilot CLI (preview)
## gh discussion <command>

Work with GitHub Discussions (preview)
### gh discussion comment {<number> | <discussion-url> | <comment-id> | <comment-url>} [flags]

Add, edit, or delete a comment or a reply on a discussion (preview)
### gh discussion create [flags]

Create a new discussion (preview)
### gh discussion edit {<number> | <discussion-url>} [flags]

Edit a discussion (preview)
### gh discussion list [flags]

List discussions in a repository (preview)

Aliases

gh discussion ls
### gh discussion view {<number> | <discussion-url> | <comment-id> | <comment-url>} [flags]

View a discussion (preview)
## gh event <command>

Listen to GitHub events (preview)

### gh event listen [flags]

Wait for events on a specific resource

### gh event subscription <command>

Manage event subscriptions (preview)

#### gh event subscription create [flags]

Create an event subscription (preview)

#### gh event subscription delete <id>

Delete an event subscription (preview)

#### gh event subscription list [flags]

List event subscriptions (preview)

Aliases

gh event subscription ls

#### gh event subscription view <id> [flags]

View an event subscription (preview)

## gh extension

Manage gh extensions

Aliases

gh extensions, gh ext
### gh extension browse [flags]

Enter a UI for browsing, adding, and removing extensions
### gh extension create [<name>] [flags]

Create a new extension
### gh extension exec <name> [args]

Execute an installed extension
### gh extension install <repository> [flags]

Install a gh extension from a repository
### gh extension list

List installed extension commands

Aliases

gh ext ls, gh extension ls, gh extensions ls
### gh extension remove <name>

Remove an installed extension

Aliases

gh ext uninstall, gh extension uninstall, gh extensions uninstall
### gh extension search [<query>] [flags]

Search extensions to the GitHub CLI
### gh extension upgrade {<name> | --all} [flags]

Upgrade installed extensions
## gh gist <command>

Manage gists
### gh gist clone <gist> [<directory>] [-- <gitflags>...]

Clone a gist locally
### gh gist create [<filename>... | <pattern>... | -] [flags]

Create a new gist

Aliases

gh gist new
### gh gist delete {<id> | <url>} [flags]

Delete a gist
### gh gist edit {<id> | <url>} [<filename>] [flags]

Edit one of your gists
### gh gist list [flags]

List your gists

Aliases

gh gist ls
### gh gist rename {<id> | <url>} <old-filename> <new-filename>

Rename a file in a gist
### gh gist view [<id> | <url>] [flags]

View a gist
## gh gpg-key <command>

Manage GPG keys
### gh gpg-key add [<key-file>] [flags]

Add a GPG key to your GitHub account
### gh gpg-key delete <key-id> [flags]

Delete a GPG key from your GitHub account
### gh gpg-key list

Lists GPG keys in your GitHub account

Aliases

gh gpg-key ls
## gh issue <command>

Manage issues
### gh issue artifact <command>

Work with issue artifacts (preview)
#### gh issue artifact create {<issue-number> | <issue-url>} [<file>[#<name>] | <url>]... [flags]

Create issue artifacts (preview)

Aliases

gh issue artifact new
#### gh issue artifact delete {<issue> <artifact-number>... | <artifact-url>...} [flags]

Delete issue artifacts (preview)
#### gh issue artifact download {<issue> [<artifact-number>...] | <artifact-url>...} [flags]

Download issue artifacts (preview)
#### gh issue artifact edit {<issue> <artifact-number> | <artifact-url>} [flags]

Edit an issue artifact (preview)
#### gh issue artifact list {<issue-number> | <issue-url>} [flags]

List artifacts on an issue (preview)

Aliases

gh issue artifact ls
#### gh issue artifact view {<issue> <artifact-number> | <artifact-url>} [flags]

View an issue artifact (preview)
### gh issue close {<number> | <url>} [flags]

Close issue
### gh issue comment {<number> | <url>} [flags]

Add a comment to an issue
### gh issue create [flags]

Create a new issue

Aliases

gh issue new
### gh issue delete {<number> | <url>} [flags]

Delete issue
### gh issue develop {<number> | <url>} [flags]

Manage linked branches for an issue
### gh issue edit {<numbers> | <urls>} [flags]

Edit issues
### gh issue list [flags]

List issues in a repository

Aliases

gh issue ls
### gh issue lock {<number> | <url>} [flags]

Lock issue conversation
### gh issue pin {<number> | <url>}

Pin an issue
### gh issue reopen {<number> | <url>} [flags]

Reopen issue
### gh issue status [flags]

Show status of relevant issues
### gh issue transfer {<number> | <url>} <destination-repo>

Transfer issue to another repository
### gh issue unlock {<number> | <url>}

Unlock issue conversation
### gh issue unpin {<number> | <url>}

Unpin an issue
### gh issue view {<number> | <url>} [flags]

View an issue
## gh label <command>

Manage labels
### gh label clone <source-repository> [flags]

Clones labels from one repository to another
### gh label create <name> [flags]

Create a new label
### gh label delete <name> [flags]

Delete a label from a repository
### gh label edit <name> [flags]

Edit a label
### gh label list [flags]

List labels in a repository

Aliases

gh label ls
## gh licenses

View third-party license information
## gh org <command>

Manage organizations
### gh org list [flags]

List organizations for the authenticated user.

Aliases

gh org ls
## gh pr <command> [flags]

Manage pull requests
### gh pr checkout [<number> | <url> | <branch>] [flags]

Check out a pull request in git

Aliases

gh pr co
### gh pr checks [<number> | <url> | <branch>] [flags]

Show CI status for a single pull request
### gh pr close {<number> | <url> | <branch>} [flags]

Close a pull request
### gh pr comment [<number> | <url> | <branch>] [flags]

Add a comment to a pull request
### gh pr create [flags]

Create a pull request

Aliases

gh pr new
### gh pr diff [<number> | <url> | <branch>] [flags]

View changes in a pull request
### gh pr edit [<number> | <url> | <branch>] [flags]

Edit a pull request
### gh pr list [flags]

List pull requests in a repository

Aliases

gh pr ls
### gh pr lock {<number> | <url>} [flags]

Lock pull request conversation
### gh pr merge [<number> | <url> | <branch>] [flags]

Merge a pull request
### gh pr ready [<number> | <url> | <branch>] [flags]

Mark a pull request as ready for review
### gh pr reopen {<number> | <url> | <branch>} [flags]

Reopen a pull request
### gh pr revert {<number> | <url> | <branch>} [flags]

Revert a pull request
### gh pr review [<number> | <url> | <branch>] [flags]

Add a review to a pull request
### gh pr status [flags]

Show status of relevant pull requests
### gh pr unlock {<number> | <url>}

Unlock pull request conversation
### gh pr update-branch [<number> | <url> | <branch>] [flags]

Update a pull request branch
### gh pr view [<number> | <url> | <branch>] [flags]

View a pull request
## gh preview <command>

Execute previews for gh features
### gh preview prompter [prompt type]

Execute a test program to preview the prompter
## gh project <command>

Work with GitHub Projects.
### gh project close [<number>] [flags]

Close a project
### gh project copy [<number>] [flags]

Copy a project
### gh project create [flags]

Create a project
### gh project delete [<number>] [flags]

Delete a project
### gh project edit [<number>] [flags]

Edit a project
### gh project field-create [<number>] [flags]

Create a field in a project
### gh project field-delete [flags]

Delete a field in a project
### gh project field-list [<number>] [flags]

List the fields in a project
### gh project item-add [<number>] [flags]

Add a pull request or an issue to a project
### gh project item-archive [<number>] [flags]

Archive an item in a project
### gh project item-create [<number>] [flags]

Create a draft issue item in a project
### gh project item-delete [<number>] [flags]

Delete an item from a project by ID
### gh project item-edit [<number>] [flags]

Edit an item in a project
### gh project item-list [<number>] [flags]

List the items in a project
### gh project link [<number>] [flags]

Link a project to a repository or a team
### gh project list [flags]

List the projects for an owner

Aliases

gh project ls
### gh project mark-template [<number>] [flags]

Mark a project as a template
### gh project unlink [<number>] [flags]

Unlink a project from a repository or a team
### gh project view [<number>] [flags]

View a project
## gh release <command>

Manage releases
### gh release create [<tag>] [<filename>... | <pattern>...]

Create a new release

Aliases

gh release new
### gh release delete <tag> [flags]

Delete a release
### gh release delete-asset <tag> <asset-name> [flags]

Delete an asset from a release
### gh release download [<tag>] [flags]

Download release assets
### gh release edit <tag>

Edit a release
### gh release list [flags]

List releases in a repository

Aliases

gh release ls
### gh release upload <tag> <files>... [flags]

Upload assets to a release
### gh release verify [<tag>] [flags]

Verify the attestation for a release
### gh release verify-asset [<tag>] <file-path> [flags]

Verify that a given asset originated from a release
### gh release view [<tag>] [flags]

View information about a release
## gh repo <command>

Manage repositories
### gh repo archive [<repository>] [flags]

Archive a repository
### gh repo autolink <command>

Manage autolink references
#### gh repo autolink create <keyPrefix> <urlTemplate> [flags]

Create a new autolink reference

Aliases

gh repo autolink new
#### gh repo autolink delete <id> [flags]

Delete an autolink reference
#### gh repo autolink list [flags]

List autolink references for a GitHub repository

Aliases

gh repo autolink ls
#### gh repo autolink view <id> [flags]

View an autolink reference
### gh repo clone <repository> [<directory>] [-- <gitflags>...]

Clone a repository locally
### gh repo create [<name>] [flags]

Create a new repository

Aliases

gh repo new
### gh repo delete [<repository>] [flags]

Delete a repository
### gh repo deploy-key <command>

Manage deploy keys in a repository
#### gh repo deploy-key add <key-file> [flags]

Add a deploy key to a GitHub repository
#### gh repo deploy-key delete <key-id>

Delete a deploy key from a GitHub repository
#### gh repo deploy-key list [flags]

List deploy keys in a GitHub repository

Aliases

gh repo deploy-key ls
### gh repo edit [<repository>] [flags]

Edit repository settings
### gh repo fork [<repository>] [-- <gitflags>...] [flags]

Create a fork of a repository
### gh repo gitignore <command>

List and view available repository gitignore templates
#### gh repo gitignore list

List available repository gitignore templates

Aliases

gh repo gitignore ls
#### gh repo gitignore view <template>

View an available repository gitignore template
### gh repo license <command>

Explore repository licenses
#### gh repo license list

List common repository licenses

Aliases

gh repo license ls
#### gh repo license view {<license-key> | <spdx-id>} [flags]

View a specific repository license
### gh repo list [<owner>] [flags]

List repositories owned by user or organization

Aliases

gh repo ls
### gh repo read-dir [<path>] [flags]

List a directory in a repository (preview)
### gh repo read-file <path> [flags]

Read a file from a repository (preview)
### gh repo rename [<new-name>] [flags]

Rename a repository
### gh repo set-default [<repository>] [flags]

Configure default repository for this directory
### gh repo sync [<destination-repository>] [flags]

Sync a repository
### gh repo unarchive [<repository>] [flags]

Unarchive a repository
### gh repo view [<repository>] [flags]

View a repository
## gh ruleset <command>

View info about repo rulesets

Aliases

gh rs
### gh ruleset check [<branch>] [flags]

View rules that would apply to a given branch
### gh ruleset list [flags]

List rulesets for a repository or organization

Aliases

gh rs ls, gh ruleset ls
### gh ruleset view [<ruleset-id>] [flags]

View information about a ruleset
## gh run <command>

View details about workflow runs
### gh run cancel [<run-id>] [flags]

Cancel a workflow run
### gh run delete [<run-id>]

Delete a workflow run
### gh run download [<run-id>] [flags]

Download artifacts generated by a workflow run
### gh run list [flags]

List recent workflow runs

Aliases

gh run ls
### gh run rerun [<run-id>] [flags]

Rerun a run
### gh run view [<run-id>] [flags]

View a summary of a workflow run
### gh run watch <run-id> [flags]

Watch a run until it completes, showing its progress
## gh search <command>

Search for repositories, issues, and pull requests
### gh search code <query> [flags]

Search within code
### gh search commits [<query>] [flags]

Search for commits
### gh search issues [<query>] [flags]

Search for issues
### gh search prs [<query>] [flags]

Search for pull requests
### gh search repos [<query>] [flags]

Search for repositories
## gh secret <command>

Manage GitHub secrets
### gh secret delete <secret-name> [flags]

Delete secrets

Aliases

gh secret remove
### gh secret list [flags]

List secrets

Aliases

gh secret ls
### gh secret set <secret-name> [flags]

Create or update secrets
## gh skill <command>

Install and manage agent skills (preview)

Aliases

gh skills
### gh skill install <repository> [<skill[@version]>] [flags]

Install agent skills from a GitHub repository (preview)

Aliases

gh skill add, gh skills add
### gh skill list [flags]

List installed skills (preview)

Aliases

gh skill ls, gh skills ls
### gh skill preview <repository> [<skill>] [flags]

Preview a skill from a GitHub repository (preview)

Aliases

gh skill show, gh skills show
### gh skill publish [<directory>] [flags]

Validate and publish skills to a GitHub repository (preview)
### gh skill search <query> [flags]

Search for skills across GitHub (preview)
### gh skill update [<skill>...] [flags]

Update installed skills to their latest versions (preview)
## gh ssh-key <command>

Manage SSH keys
### gh ssh-key add [<key-file>] [flags]

Add an SSH key to your GitHub account
### gh ssh-key delete <id> [flags]

Delete an SSH key from your GitHub account
### gh ssh-key list

Lists SSH keys in your GitHub account

Aliases

gh ssh-key ls
## gh status [flags]

Print information about relevant issues, pull requests, and notifications across repositories
## gh variable <command>

Manage GitHub Actions variables
### gh variable delete <variable-name> [flags]

Delete variables

Aliases

gh variable remove
### gh variable get <variable-name> [flags]

Get variables
### gh variable list [flags]

List variables

Aliases

gh variable ls
### gh variable set <variable-name> [flags]

Create or update variables
## gh workflow <command>

View details about GitHub Actions workflows
### gh workflow disable [<workflow-id> | <workflow-name>]

Disable a workflow
### gh workflow enable [<workflow-id> | <workflow-name>]

Enable a workflow
### gh workflow list [flags]

List workflows

Aliases

gh workflow ls
### gh workflow run [<workflow-id> | <workflow-name>] [flags]

Run a workflow by creating a workflow_dispatch event
### gh workflow view [<workflow-id> | <workflow-name> | <filename>] [flags]

View the summary of a workflow
