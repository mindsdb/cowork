import { describe, expect, it } from 'vitest';

import {
  checkCodexShellCommand, CODEX_SHELL_TOOL, codexShellHookAnswer, type PlainForm, plainFormReason, plainWord, UNCHECKED_DENY,
} from './codex-shell-check';
import { CODEX_SHELL_HOOK_TIMEOUT_SECONDS } from './codex-args';
import { MAX_SHELL_DEPTH, parseShellScript } from './shell-script';

/* The plain form the check names for a command, or its verdict's kind. */
function plainForm(command: string): string {
  const verdict = checkCodexShellCommand(command);
  return verdict.kind === 'plain_form' ? verdict.form.command : verdict.kind;
}

/* The whole plain form the check names, or its verdict's kind. */
function form(command: string): PlainForm | string {
  const verdict = checkCodexShellCommand(command);
  return verdict.kind === 'plain_form' ? verdict.form : verdict.kind;
}

function hookInput(command: unknown, tool = CODEX_SHELL_TOOL, event = 'PreToolUse'): string {
  return JSON.stringify({
    session_id: 's', turn_id: 't', cwd: '/w', hook_event_name: event, model: 'm', permission_mode: 'bypassPermissions',
    tool_name: tool, tool_input: { command }, tool_use_id: 'call_1',
  });
}

/* Writes Codex splits, each `git` or `gh` by name with its command words
   right after: the rules ask about each. */
const PLAIN_WRITES = [
  'git push', 'git push origin HEAD', 'git push -u origin HEAD', 'git status && git push', 'cd /tmp && git push', 'git push;',
  'git push origin "a b" && echo ok', "git push origin 'it'\"'\"'s'", 'git send-pack origin', 'git http-push x',
  'git subtree push --prefix=lib origin main', 'gh pr merge 12 -R o/r', 'gh pr merge 12 --repo=o/r', 'gh pr comment 1 --body "it\'s ok"',
  'gh api repos/o/r/issues -f title=x', 'gh repo delete o/r --yes', 'gh issue artifact create x', 'gh run rerun 5', 'gh pr view 1 && gh pr merge 1',
];

/* Writes the rules can't ask about, and the plain form the deny names. */
const HIDDEN_WRITES: ReadonlyArray<readonly [string, string]> = [
  ['git -c http.extraheader=x push', 'git push'],
  ['git -c credential.helper= push', 'git push'],
  ['git --namespace=x push', 'git push'],
  ['git --git-dir=.git push', 'cd .git && git push'],
  ['git --git-dir /r/.git --work-tree /r push', 'cd /r/.git && git push'],
  ['git -C a --git-dir=b push', 'cd a && cd b && git push'],
  ['git --config-env k=V push', 'git push'],
  ['git -C /tmp/other push origin HEAD', 'cd /tmp/other && git push origin HEAD'],
  ['git -C a -C b push', 'cd a && cd b && git push'],
  ['git -C . --no-pager --bare push', 'cd . && git push'],
  ['git-push origin', 'git push origin'],
  ['/Applications/Xcode.app/Contents/Developer/usr/bin/git push', 'git push'],
  ['=git push', 'git push'],
  ["'git' push", 'git push'],
  ['g\\it push', 'git push'],
  ["git $'\\x70ush'", 'git push'],
  ['git\\\n push', 'git push'],
  ['$GIT push', 'git push'],
  ['"${GIT_BIN}" push origin', 'git push origin'],
  ['$(which git) push', 'git push'],
  ['`command -v gh` pr merge 1', 'gh pr merge 1'],
  ['git subtree --prefix=lib push origin main', 'git subtree push --prefix=lib origin main'],
  ['env A=b git push', 'git push'],
  ['env -u X -- git push', 'git push'],
  ['nice -n 5 git push', 'git push'],
  ['sudo -u bot git push', 'git push'],
  ['timeout 60 git push', 'git push'],
  ['timeout -s KILL 60 git push', 'git push'],
  ['time -p git push', 'git push'],
  ['exec git push', 'git push'],
  ['xargs -I{} git push {}', "git push '{}'"],
  ['command env nice git push', 'git push'],
  ['env -S "git push origin" HEAD', 'git push origin HEAD'],
  ['env --split-string="gh pr merge" 1', 'gh pr merge 1'],
  ['arch -arm64 git push', 'git push'],
  ['caffeinate -i git push', 'git push'],
  ['stdbuf -oL git push', 'git push'],
  ['gh -R other-org/other-repo pr merge 1', 'gh pr merge 1 -R other-org/other-repo'],
  ['gh pr -R o/r merge 12', 'gh pr merge 12 -R o/r'],
  ['gh --repo=o/r pr merge 12', 'gh pr merge 12 --repo=o/r'],
  ['gh -R o/r api -X POST x', 'gh api -X POST x -R o/r'],
  ['gh issue -R o/r artifact create x', 'gh issue artifact create x -R o/r'],
  ['GH_REPO=other-org/other-repo gh pr merge 1', 'gh pr merge 1 -R other-org/other-repo'],
  ['env GH_REPO=o/r gh pr merge 1', 'gh pr merge 1 -R o/r'],
  ['"gh" pr merge 1', 'gh pr merge 1'],
  ['$(which gh) pr merge 1', 'gh pr merge 1'],
  ["sh -c 'git push'", 'git push'],
  ["bash -lc 'gh pr merge 1'", 'gh pr merge 1'],
  ['zsh -o pipefail -c "git push"', 'git push'],
  ["bash -c 'sh -c \"git push\"'", 'git push'],
  ['eval "git push"', 'git push'],
  ["bash <<'X'\ngit push\nX", 'git push'],
  ['bash <<< "git push"', 'git push'],
  ['git push 2>&1', 'git push'],
  ['git push > out.txt', 'git push'],
  ['git status && git push 2>/dev/null', 'git push'],
  ['FOO=1 git push', 'git push'],
  ['A="x y" git push', 'git push'],
  ['(git push)', 'git push'],
  ['{ git push; }', 'git push'],
  ['if true; then git push; fi', 'git push'],
  ['f() { git push; }; f', 'git push'],
  ['git push origin HEAD &', 'git push origin HEAD'],
  ['git push # push it', 'git push'],
  ['echo $(git push)', 'git push'],
  ['x=$(git push)', 'git push'],
  ['cat <(gh pr merge 1)', 'gh pr merge 1'],
  ['echo ${ git push; }', 'git push'],
  ['git push origin main^', "git push origin 'main^'"],
  ['git push origin $(git branch --show-current)', 'git push origin $(git branch --show-current)'],
  ['git push origin "$BRANCH"', 'git push origin "$BRANCH"'],
  ['gh pr create --title x --body "$(cat <<\'EOF\'\nhello\nEOF\n)"', 'gh pr create --title x --body "$(cat <<\'EOF\'\nhello\nEOF\n)"'],
  /* A gh flag before or between the command words, which gh's command
     finder reads as taking the next word: the plain form puts the command
     words first, as the command gh runs. */
  ['gh --method POST api repos/o/r/issues -f title=x', 'gh api --method POST repos/o/r/issues -f title=x'],
  ['gh -X POST api repos/o/r/issues', 'gh api -X POST repos/o/r/issues'],
  ['gh --yes o/r repo delete', 'gh repo delete --yes o/r'],
  ['gh --squash 12 pr merge', 'gh pr merge --squash 12'],
  ['gh pr --body x merge 1', 'gh pr merge --body x 1'],
  ['gh issue --title t create', 'gh issue create --title t'],
  ['gh -h x issue artifact create', 'gh issue artifact create -h x'],
  ['gh --foo "$X" pr merge 1', 'gh pr merge --foo "$X" 1'],
  ['gh --foo x repo "$S" 2>&1', 'gh repo "$S" --foo x'],
  /* An empty word, which gh's command finder skips. */
  ["gh '' pr merge", "gh pr merge ''"],
  ['gh pr "" merge 1', "gh pr merge '' 1"],
  /* bash's and zsh's precommands, and zsh's grammar. */
  ['builtin command git push origin HEAD', 'git push origin HEAD'],
  ['builtin exec git push', 'git push'],
  ['true; - git push', 'git push'],
  ['repeat 1 git push origin HEAD', 'git push origin HEAD'],
  ['repeat $N { gh pr merge 1 }', 'gh pr merge 1'],
  ['{ git status } always { git push origin HEAD }', 'git push origin HEAD'],
  ['if [[ -n x ]] git push', 'git push'],
  ['while [[ -n x && x < y ]] gh pr merge 1', 'gh pr merge 1'],
  ['coproc NAME { git push; }', 'git push'],
  /* A program word the shell may split into no word. */
  ['$X git push', 'git push'],
  ['env $X gh pr merge 1', 'gh pr merge 1'],
  /* Code a builtin runs later. */
  ["trap 'git push' EXIT; true", 'git push'],
  ["trap -- 'gh pr merge 1' INT", 'gh pr merge 1'],
  ["alias p='git push'; eval p", 'git push'],
  ["alias -g M='gh pr merge 1'", 'gh pr merge 1'],
  ["functions[f]='git push'; f", 'git push'],
  ["typeset -g aliases[p]='gh pr merge 1'", 'gh pr merge 1'],
  /* The folder changes before the write in the same shell. */
  ['cd ../other && git push origin HEAD 2>&1', 'cd ../other && git push origin HEAD'],
  ['cd /path/repo && gh pr merge 1 --squash 2>&1', 'cd /path/repo && gh pr merge 1 --squash'],
  ['pushd ../other && git push 2>&1', 'pushd ../other && git push'],
  ['cd a; pushd b && git -C c push 2>&1; popd', 'cd a && pushd b && cd c && git push'],
  ['(cd a && git push 2>&1)', 'cd a && git push'],
  ['(cd a); git push 2>&1', 'git push'],
  ['cd a | git push 2>&1', 'git push'],
  ['cd a & git push 2>&1', 'git push'],
  ['cd a && cd b | git push 2>&1', 'cd a && git push'],
  ['echo $(cd a) && git push 2>&1', 'git push'],
  ['cd a && echo $(git push)', 'cd a && git push'],
  ["cd a && sh -c 'cd b; git push'", 'cd a && cd b && git push'],
  ['cd "$D" && git push 2>&1', 'cd "$D" && git push'],
  ['env -C ../x git push', 'cd ../x && git push'],
  ['env --chdir=../x gh pr merge 1', 'cd ../x && gh pr merge 1'],
  ['sudo -D ../x git push', 'cd ../x && git push'],
  ['GIT_DIR=../x/.git git push origin HEAD', 'cd ../x/.git && git push origin HEAD'],
  ['GIT_DIR=x git --git-dir=y push', 'cd y && git push'],
];

/* Commands that push nothing and write nothing to GitHub, in forms the
   rules can't split too. */
const READS = [
  'git status', 'git log --grep push', 'git log --oneline | grep push', 'echo git push', 'echo "gh pr merge 1"',
  'git subtree split --prefix=lib', 'gh pr view 12', 'gh pr list -R o/r', 'gh issue artifact -R o/r list', 'command git log',
  'env git status', 'git status 2>&1', 'git -c core.pager=cat log -1', 'git -C /tmp/other status', 'VAR=1 git status',
  '(cd /tmp && git status)', 'git diff > out.patch', 'for f in a b; do echo $f; done', 'git fetch origin 2>&1 || true',
  'git commit -m "$(cat <<\'EOF\'\nfix: then git push later\nEOF\n)"', "cat <<'EOF'\ngit push\nEOF", 'sudo -s', 'sh script.sh',
  'echo ${x:-git push}', 'git pushx', 'ghx pr merge 1', '$EDITOR $FILE', '"$PYTHON" "$SCRIPT" push', 'gh pr view "$N"',
  'gh pr list --json "$F"', 'git log "$REF"', 'command -v git', 'git -c core.editor=vim commit',
  /* A program only the shell knows whose name spells neither git nor gh. */
  '"$DOCKER" push img', '$(which docker) push img', '$X push', '"$(git rev-parse --show-toplevel)/scripts/push.sh" push',
  /* Text that names a write as data, which the shell never runs: a quoted
     here-document's body, an escaped backquote, single quotes, and grep's,
     echo's and git log's arguments. */
  'git commit -m "$(cat <<\'EOF\'\nRun `git push` after review\nEOF\n)"', "cat > notes.md <<'EOF'\nThen `gh pr merge 12` and $(git push)\nEOF",
  'git commit -m "Run \\`git push\\` after review"', "git commit -m 'Run `gh pr merge` after review'",
  'gh pr view 12 --json body --jq .body | grep -c "git push"', 'wc -c <<"EOF"\nThen `git push` and $(gh pr merge 1)\nEOF',
  "cat <<-'EOF' | wc -l\n\t`git push`\n\tEOF", 'cat > notes.md <<EOF\nRun \\`git push\\` and \\$(gh pr merge 1)\nEOF',
  'echo "run \\`git push\\` later" >> notes.md', "printf '%s\\n' 'git push' \"gh pr merge 1\" | sort", 'git log --grep="git push" --oneline 2>/dev/null',
  'grep -rn "gh pr merge" src/ | head -5',
  /* Settings from the environment that set no alias that pushes, a gh
     repository flag whose value is one word, a folder change, and zsh's
     grammar around a read. */
  `GIT_CONFIG_PARAMETERS="'core.pager=cat'" git log`, `GIT_CONFIG_PARAMETERS="'alias.lg'='log --graph'" git lg`,
  'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.lg GIT_CONFIG_VALUE_0=log git lg', 'GIT_CONFIG_VALUE_0=$V git status',
  `(export GIT_CONFIG_PARAMETERS="'alias.st=push'"); git status`, 'gh -R "$R" pr view 1', 'gh pr view 1 -R $R', 'gh --repo="$R" pr list',
  'cd src && git status 2>&1', "trap 'rm -f x' EXIT; git status", "alias ll='ls -l'", 'repeat 3 echo hi', '{ git status } always { echo done }',
  'if [[ -n x ]] git status', '$X git status', "functions[f]='git status'; f",
];

/* Reads the rules ask about in their plain form, in forms Codex doesn't
   split, often with a value only the shell knows: gh's reads in the groups
   whose every command asks, a dry-run push and a `-c` alias that names a
   read. Without the check they ran, and they still do. */
const GROUP_READS = [
  'gh auth status 2>&1', 'gh auth status >/dev/null 2>&1 && echo ok', 'gh auth status -h github.com --active 2>&1', 'gh auth status --hostname=x | cat',
  'gh api repos/{owner}/{repo}/pulls/12/comments', 'gh api "repos/o/r/pulls/$PR/comments"', 'gh api repos/o/r/pulls/12 2>&1 | jq .state',
  "gh api --paginate repos/o/r/pulls --jq '.[].number' 2>/dev/null", 'gh api -X GET search/issues -f q=x 2>&1', 'gh api -XGET x --input q.json | cat',
  'gh api -H "Accept: application/vnd.github.v3.diff" repos/o/r/pulls/12 > pr.diff', 'gh api --method=GET -F per_page=5 "repos/$O/$R/pulls" | cat',
  'gh api -i --jq "$FILTER" -H "$HEADER" repos/o/r 2>&1', 'gh -R o/r api repos/o/r 2>&1', 'PR=$(gh api repos/o/r/pulls --jq ".[0].number")',
  'gh api x{,y} 2>&1', 'gh api -- -XPOST 2>&1', 'gh repo view --json nameWithOwner --jq .nameWithOwner 2>/dev/null', 'gh repo clone o/r /tmp/r 2>&1',
  'gh repo -R o/r view 2>&1', 'gh --repo o/r release view v1 --json assets 2>&1', 'gh release ls | head -3', 'gh label list --search "$Q" 2>&1',
  'gh cache list --key x 2>&1', 'gh repo view $REPO 2>&1', 'echo $(gh repo view --json url -q .url)', 'gh api --jq "$Q" x 2>&1',
  'gh api repos/o/r/pulls?per_page=100 2>&1', 'gh api -H x* repos/o/r 2>&1', 'gh api --hostname ~ x 2>&1',
  'git push --dry-run 2>&1', 'git push -n origin HEAD 2>&1', 'git push --dry-run -u origin "feature/$NAME" 2>&1', 'git push -n --porcelain origin HEAD:main | tail -1',
  'git push -n origin "HEAD:refs/heads/$B" > out.txt', 'git push --dry-run --force-with-lease=main:abc origin main 2>&1', 'git push -n -- origin "$B" $C 2>&1',
  'git -C "$WT" push --dry-run 2>&1', 'git push -n origin "a$*" 2>&1', "git -c alias.lg='log --graph' lg", 'git -c alias.st=status st', 'git -c alias.co.command=checkout co main 2>&1',
  'git -c Alias.LG=log lg 2>&1', 'git -c alias.p=push -c alias.q=log q', 'git -c alias.p.x.command=push p', 'git -c alias.lg=log -c user.name=x lg',
];

/* Writes, or commands that may write, in the forms of GROUP_READS, and the
   plain form the deny names. A value only the shell knows that may be an
   option, or that the shell may split, makes a read a write. */
const WRITES_LIKE_READS: ReadonlyArray<readonly [string, string]> = [
  ['git push -n --no-dry-run 2>&1', 'git push -n --no-dry-run'],
  ['git push --dry-run origin main --no-dry-run 2>&1', 'git push --dry-run origin main --no-dry-run'],
  ['git push --dry 2>&1', 'git push --dry'],
  ['git push -n --repo x 2>&1', 'git push -n --repo x'],
  ['git push -o -n origin 2>&1', 'git push -o -n origin'],
  ['git push -nv 2>&1', 'git push -nv'],
  ['git push -n origin "$B" 2>&1', 'git push -n origin "$B"'],
  ['git push -n origin $B 2>&1', 'git push -n origin $B'],
  ['git push -n origin "$(git branch --show-current)" 2>&1', 'git push -n origin "$(git branch --show-current)"'],
  ['git push -n origin a$(echo x) 2>&1', 'git push -n origin a$(echo x)'],
  ["git push -n $'--no-dry-run' 2>&1", 'git push -n --no-dry-run'],
  ['git push -n {--no-dry-run,x} 2>&1', "git push -n '{--no-dry-run,x}'"],
  ['git push -n *.txt 2>&1', 'git push -n *.txt'],
  ['git push --dry-run=true 2>&1', 'git push --dry-run=true'],
  ['git push -n origin "x$@" 2>&1', 'git push -n origin "x$@"'],
  ['git push -n "a${B[@]}" 2>&1', 'git push -n "a${B[@]}"'],
  ['git push -n "a${(f)B}" 2>&1', 'git push -n "a${(f)B}"'],
  ['git push -n "a${=B}" 2>&1', 'git push -n "a${=B}"'],
  ['git push -n "a$=B" 2>&1', 'git push -n "a$=B"'],
  ['gh api -X POST x 2>&1', 'gh api -X POST x'],
  ['gh api -XPOST x 2>&1', 'gh api -XPOST x'],
  ['gh api -X=PATCH x 2>&1', 'gh api -X=PATCH x'],
  ['gh api --method=DELETE x 2>&1', 'gh api --method=DELETE x'],
  ['gh api -X get x 2>&1', 'gh api -X get x'],
  ['gh api -X GET -X POST x 2>&1', 'gh api -X GET -X POST x'],
  ['gh api -f a=b x 2>&1', 'gh api -f a=b x'],
  ['gh api x -F a=b 2>&1', 'gh api x -F a=b'],
  ['gh api --input b.json x 2>&1', 'gh api --input b.json x'],
  ['gh api -iXPOST x 2>&1', 'gh api -iXPOST x'],
  ['gh api graphql -f query=x 2>&1', 'gh api graphql -f query=x'],
  ['gh api "$URL" 2>&1', 'gh api "$URL"'],
  ['gh api x -X "$M" 2>&1', 'gh api x -X "$M"'],
  ['gh api x $FLAGS 2>&1', 'gh api x $FLAGS'],
  ['gh api --jq $Q x 2>&1', 'gh api --jq $Q x'],
  ['gh api {-XPOST,x} 2>&1', "gh api '{-XPOST,x}'"],
  ['gh api -H [-]* x 2>&1', 'gh api -H [-]* x'],
  ['gh api --jq {-XPOST,.x} x 2>&1', "gh api --jq '{-XPOST,.x}' x"],
  ['gh api -H "$@" x 2>&1', 'gh api -H "$@" x'],
  ['gh api --allow-escape-sequences -X POST x 2>&1', 'gh api --allow-escape-sequences -X POST x'],
  ['gh api -R o/r x 2>&1', 'gh api x -R o/r'],
  ['gh --foo api repo delete o/r 2>&1', 'gh repo delete --foo api o/r'],
  ['gh repo --foo view delete o/r 2>&1', 'gh repo delete --foo view o/r'],
  ['gh -R "$R" repo view 2>&1', 'gh repo view -R "$R"'],
  ['gh auth status -t 2>&1', 'gh auth status -t'],
  ['gh auth status -at 2>&1', 'gh auth status -at'],
  ['gh auth status --show-token 2>&1', 'gh auth status --show-token'],
  ['gh auth status --json hosts 2>&1', 'gh auth status --json hosts'],
  ['gh auth token 2>&1', 'gh auth token'],
  ['gh repo delete o/r --yes 2>&1', 'gh repo delete o/r --yes'],
  ['gh repo view2 2>&1', 'gh repo view2'],
  ['gh release create v1 2>&1', 'gh release create v1'],
  ['gh label create bug 2>&1', 'gh label create bug'],
  ['gh cache delete x 2>&1', 'gh cache delete x'],
  ['git -c alias.st=status push 2>&1', 'git push'],
];

/* git or gh commands whose command word only the shell knows. */
const UNKNOWN_WRITES = [
  'git $SUB', '$GIT $SUB', 'git "$(echo push)" origin', 'git $OPTS push', 'git -c alias.p=push p', 'git --config-env=alias.p=V p',
  'gh "$@"', 'gh pr "$ACTION" 1', 'gh issue artifact "$X"', 'f() { git "$@"; }; f push', "sh -c 'gh $0 merge 1' pr",
  /* A `-c` alias that may push, or whose command the check doesn't read. */
  "git -c alias.p='push origin' p 2>&1", 'git -c alias.P=push p', 'git -c alias.p=push P', 'git -c ALIAS.P.COMMAND=push p',
  "git -c alias.p='!git push' p", "git -c alias.p='-C /x push' p", "git -c alias.p=' push' p", "git -c alias.p='\"push\"' p",
  'git -c alias.p=send-pack p', 'git -c alias.s=subtree s push --prefix=lib origin main', 'git -c alias.a=b -c alias.b=push a',
  'git -c alias.log=push log', 'git -c "alias.p=$V" p', 'git -c "alias.$K=push" p', 'git -c alias.p p', 'git --config-env alias.p=V p',
  'git -c "$S" p', 'git --config-env="$K"=V p',
  /* An alias from GIT_CONFIG_PARAMETERS, or GIT_CONFIG_KEY_<n> and
     GIT_CONFIG_VALUE_<n>, set for the command, through env, or by an
     earlier command, or a value there that the check can't read. */
  'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.st GIT_CONFIG_VALUE_0=push git st origin HEAD',
  `GIT_CONFIG_PARAMETERS="'alias.st=push'" git st origin HEAD`, `GIT_CONFIG_PARAMETERS="'x.y=1' 'alias.st'='push'" git st`,
  'env GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.st GIT_CONFIG_VALUE_0=push git st', `export GIT_CONFIG_PARAMETERS="'alias.st=push'"; git st`,
  'GIT_CONFIG_KEY_0=ALIAS.ST GIT_CONFIG_VALUE_0=push; git st', 'GIT_CONFIG_KEY_0=alias.st git st', 'GIT_CONFIG_PARAMETERS=$P git st',
  'GIT_CONFIG_PARAMETERS=bogus git st', `GIT_CONFIG_PARAMETERS+=" 'alias.st=push'" git st`, 'GIT_CONFIG_KEY_0=$K GIT_CONFIG_VALUE_0=push git st',
  /* A word the shell may split, glob or turn into a flag, where it may
     move a git or gh command word. */
  'gh -R $R pr view', 'gh pr -R $R view', 'gh -R"$R" junk pr merge', 'gh --repo=$R pr view', 'gh -R o/* pr view', 'gh -$F x pr merge',
  'git -C $D status', 'git -$X a status', 'git -c $S status', 'git subtree "$S" --prefix=lib origin main', 'git subtree -P $P split',
];

describe('the Codex shell check', () => {
  it.each(PLAIN_WRITES)('leaves %j to the rules', (command) => {
    expect(checkCodexShellCommand(command)).toEqual({ kind: 'rules' });
  });

  it.each(HIDDEN_WRITES)('names the plain form of %j', (command, form) => {
    expect(plainForm(command)).toBe(form);
  });

  it.each(READS)('finds no write in %j', (command) => {
    expect(checkCodexShellCommand(command)).toEqual({ kind: 'none' });
  });

  it.each(GROUP_READS)('lets %j run: it reads, though the rules ask about its plain form', (command) => {
    expect(checkCodexShellCommand(command)).toEqual({ kind: 'none' });
  });

  it.each(WRITES_LIKE_READS)('denies %j, which may write, naming %j', (command, form) => {
    expect(plainForm(command)).toBe(form);
  });

  it.each(UNKNOWN_WRITES)('calls %j unchecked', (command) => {
    expect(checkCodexShellCommand(command)).toEqual({ kind: 'unchecked' });
  });

  it('names a plain form the rules then ask about, or the same form while it holds a value only the shell knows', () => {
    for (const [, named] of HIDDEN_WRITES) {
      const again = parseShellScript(named).commands.some((command) => command.words.some((word) => word.expands))
        ? named
        : 'rules';
      expect(plainForm(named)).toBe(again);
    }
  });

  it('reads up to 64 GIT_CONFIG_* variables of earlier commands for a git command, and calls more unchecked', () => {
    const exports = (count: number) => Array.from({ length: count }, (_, k) => `export GIT_CONFIG_KEY_${k}=a.b`).join('; ');
    expect(checkCodexShellCommand(`${exports(64)}; git status`)).toEqual({ kind: 'none' });
    expect(checkCodexShellCommand(`${exports(65)}; git status`)).toEqual({ kind: 'unchecked' });
  });

  /* Codex runs the command when the hook outlasts its timeout, so a long
     command must not take the check long. The bound is a fifth of the hook's
     timeout: a check that grew faster than the command's length would take
     many times longer on these inputs, while a busy CI runner takes about a
     second on the slowest of them. */
  it('checks a long command in time that grows with its length, well inside the hook’s timeout', () => {
    const bound = (CODEX_SHELL_HOOK_TIMEOUT_SECONDS * 1_000) / 5;
    const long = [
      `${Array.from({ length: 20_000 }, (_, k) => `cd d${k}`).join(' && ')} && git push 2>&1`,
      Array.from({ length: 20_000 }, (_, k) => `export GIT_CONFIG_KEY_${k}=a.b; git status`).join('; '),
      `git ${'-c alias.p=log '.repeat(20_000)}p`,
      `gh pr view ${'$X '.repeat(20_000)}`,
    ];
    for (const command of long) {
      const started = performance.now();
      checkCodexShellCommand(command);
      expect(performance.now() - started).toBeLessThan(bound);
    }
  });

  it('says when the shell runs the write inside another command’s word, as backquotes in a commit message', () => {
    expect(form('git commit --allow-empty -m "docs: explain `gh pr merge`"')).toEqual({ command: 'gh pr merge', nested: true, shellValue: 'none' });
    expect(form("gh pr comment 1 --body \"Please run `git push` again\"")).toEqual({ command: 'git push', nested: true, shellValue: 'none' });
    expect(form('cat > README.md <<EOF\nthen `git push origin`\nEOF')).toEqual({ command: 'git push origin', nested: true, shellValue: 'none' });
    expect(form('echo $(env A=b git push)')).toEqual({ command: 'git push', nested: true, shellValue: 'none' });
    expect(form("x=$(sh -c 'git push')")).toEqual({ command: 'git push', nested: true, shellValue: 'none' });
    for (const command of ['git push 2>&1', "sh -c 'git push'", '(git push)', '{ git push; }', 'env A=b git push']) {
      expect(form(command)).toEqual({ command: 'git push', nested: false, shellValue: 'none' });
    }
  });

  it('says what in the plain form only the shell knows: a value, or a gh body', () => {
    expect(form('git push origin "$BRANCH" 2>&1')).toEqual({ command: 'git push origin "$BRANCH"', nested: false, shellValue: 'value' });
    expect(form('git -C "$DIR" push')).toEqual({ command: 'cd "$DIR" && git push', nested: false, shellValue: 'value' });
    expect(form('GH_REPO=$R gh pr merge 1')).toEqual({ command: 'gh pr merge 1 -R $R', nested: false, shellValue: 'value' });
    expect(form('gh -R "$R" pr merge 1')).toEqual({ command: 'gh pr merge 1 -R "$R"', nested: false, shellValue: 'value' });
    const body = 'gh pr create --title x --body "$(cat <<\'EOF\'\nhello\nEOF\n)"';
    expect(form(body)).toEqual({ command: body, nested: false, shellValue: 'body' });
    expect(form('gh pr comment 1 -b "$TEXT" 2>&1')).toEqual({ command: 'gh pr comment 1 -b "$TEXT"', nested: false, shellValue: 'body' });
    expect(form('gh pr comment 1 --body="$TEXT" 2>&1')).toEqual({ command: 'gh pr comment 1 --body="$TEXT"', nested: false, shellValue: 'body' });
    expect(form('gh pr comment 1 --title "$T" --body x 2>&1')).toEqual({ command: 'gh pr comment 1 --title "$T" --body x', nested: false, shellValue: 'value' });
  });

  it('names the first hidden write of several', () => {
    expect(plainForm('git push && env A=b gh pr merge 1 && sh -c "git push origin x"')).toBe('gh pr merge 1');
  });

  it('reads as deep as MAX_SHELL_DEPTH and calls a deeper command unchecked', () => {
    expect(plainForm(`${'eval '.repeat(MAX_SHELL_DEPTH)}git push`)).toBe('git push');
    expect(checkCodexShellCommand(`${'eval '.repeat(MAX_SHELL_DEPTH + 1)}git push`)).toEqual({ kind: 'unchecked' });
    expect(checkCodexShellCommand(`echo ${'$('.repeat(MAX_SHELL_DEPTH + 1)}x${')'.repeat(MAX_SHELL_DEPTH + 1)}`)).toEqual({ kind: 'unchecked' });
  });
});

describe('plainWord', () => {
  it('leaves a word bare only when no shell reads anything in it', () => {
    expect(['push', 'a=b', 'HEAD:main', '=x', 'a b', '~/x'].map(plainWord)).toEqual(['push', 'a=b', 'HEAD:main', "'=x'", "'a b'", "'~/x'"]);
  });

  it.each(['push', 'a b', "it's", 'a"b', "a'b\"c$d`e\\f", '', '$HOME', 'main^', 'é ü', "x'", "'", "'a'", 'a\nb', 'a\tb', '~/x', '*', '=x', 'a=b'])(
    'writes %j as one plain word Codex splits',
    (text) => {
      const script = parseShellScript(`git push ${plainWord(text)}`);
      expect(script.plain).toBe(true);
      expect(script.commands).toHaveLength(1);
      expect(script.commands[0].words.map((word) => word.text)).toEqual(['git', 'push', text]);
    },
  );
});

describe('the shell check hook', () => {
  it('denies a hidden write with a reason naming its plain form', () => {
    expect(codexShellHookAnswer(hookInput('env A=b git push origin HEAD'))).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse', permissionDecision: 'deny',
        permissionDecisionReason: plainFormReason({ command: 'git push origin HEAD', nested: false, shellValue: 'none' }),
      },
    });
  });

  it('words the reason for each form, the plain form last', () => {
    const asks = 'Cowork asks the user before an agent pushes or writes to GitHub, and Codex can ask only about a plain command.';
    expect(plainFormReason({ command: 'git push', nested: false, shellValue: 'none' }))
      .toBe(`${asks} Run this as a command of its own: git push`);
    expect(plainFormReason({ command: 'git push origin "$B"', nested: false, shellValue: 'value' }))
      .toBe(`${asks} Run this as a command of its own, with each variable or $(...) written out as its value: git push origin "$B"`);
    expect(plainFormReason({ command: 'gh pr comment 1 --body "$(cat x)"', nested: false, shellValue: 'body' })).toBe(`${asks} Run this as a `
      + 'command of its own, after writing the body to a file, with --body-file <file> in place of --body: gh pr comment 1 --body "$(cat x)"');
    expect(plainFormReason({ command: 'gh pr merge', nested: true, shellValue: 'none' })).toBe(`${asks} This command runs a push or a GitHub `
      + 'write inside backquotes or $(...). If that text is only data, put it in single quotes, escape each backquote, or quote the '
      + "here-document's delimiter (<<'EOF'). To run the write, run it as a command of its own: gh pr merge");
  });

  it('lets a read, a plain write and another tool or event through', () => {
    expect(codexShellHookAnswer(hookInput('git status 2>&1'))).toBeNull();
    expect(codexShellHookAnswer(hookInput('git push origin HEAD'))).toBeNull();
    expect(codexShellHookAnswer(hookInput('env A=b git push', 'request_user_input'))).toBeNull();
    expect(codexShellHookAnswer(hookInput('env A=b git push', CODEX_SHELL_TOOL, 'PostToolUse'))).toBeNull();
  });

  it('denies an input or a command it can’t read, since Codex runs the command after a failed hook', () => {
    for (const body of ['{', '', '[]', '"x"', 'null', JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: CODEX_SHELL_TOOL }),
      hookInput(7), hookInput(['git', 'push']), hookInput(`${'eval '.repeat(MAX_SHELL_DEPTH + 1)}git push`)]) {
      expect(codexShellHookAnswer(body)).toEqual(UNCHECKED_DENY);
    }
    expect(UNCHECKED_DENY.hookSpecificOutput.permissionDecision).toBe('deny');
    expect(UNCHECKED_DENY.hookSpecificOutput.permissionDecisionReason).not.toBe('');
  });

  it('cuts a long plain form short', () => {
    const reason = plainFormReason({ command: `git push origin ${'x'.repeat(2_000)}`, nested: false, shellValue: 'none' });
    expect(reason.endsWith(`${'x'.repeat(1_000 - 'git push origin '.length)}…`)).toBe(true);
  });
});
