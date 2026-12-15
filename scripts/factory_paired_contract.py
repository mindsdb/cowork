"""Run Cowork's paired Factory tests on what each side's merge would produce.

A Factory change that touches both repositories ships as a pair of PRs from one
branch name, one into each repository's integration branch. A paired job tests
the two sides together. Testing each branch as pushed fails a PR that is only
behind its integration branch, so this script tests the merges instead:

prepare  clones both repositories into the workspace, merges the PR head into
         its repository's integration branch, and merges the other repository's
         branch of the same name into that repository's integration branch, or
         takes that integration branch alone when no such branch exists. When
         the other branch doesn't merge cleanly, it tests both branches as
         pushed and warns.
test     runs every Cowork test file that reads FACTORY_SIDECAR_CHECKOUT. When a
         case fails, it runs the case's file again on the two integration
         tips alone, in the same folders, and says when the tips disagree too:
         then another pair is half merged.
run      prepare, then test, for a local run at given commits.

It uses the standard library only, so a job can run it before any install.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shlex
import subprocess
import sys
import time
from dataclasses import asdict, dataclass, field
from pathlib import Path
from xml.etree import ElementTree

COWORK = "cowork"
SERVER = "cowork-server"
SIDES = (COWORK, SERVER)
DEFAULT_URLS = {
    COWORK: "https://github.com/mindsdb/cowork.git",
    SERVER: "https://github.com/mindsdb/cowork-server.git",
}
DEFAULT_BASE = "factory-m0"
STATE_FILE = "factory-paired-contract.json"
# The same files the job ran before it tested the merge.
PAIRED_MARK = "FACTORY_SIDECAR_CHECKOUT"
PAIRED_PATHSPECS = ("src/*.test.ts", "src/*.test.tsx", "src/*.test.js", "src/*.test.jsx")
# Cases that wait on a fixture this job doesn't supply. Any other case that
# skips fails the job, so a paired case can't stop running unseen.
OTHER_FIXTURE_CASES = frozenset({
    # The paired loopback runner supplies FACTORY_HOSTED_EXIT_FIXTURE.
    ("src/main/factory/launcher.test.ts",
     "Claude Code on MindsHub > rejects the exited process token over loopback within fifteen seconds"),
})
DEFAULT_TEST_COMMAND = "npm test -- --reporter=default --reporter=junit"
INSTALL_COMMAND = ("npm", "ci", "--ignore-scripts")
INSTALL_STAMP = Path("node_modules") / ".factory-paired-contract-lock"
# The merge commit is never pushed. A fixed author and date give the same
# inputs the same merge commit, so two runs that name it can be compared.
MERGE_IDENTITY = {
    "GIT_AUTHOR_NAME": "factory-paired-contract",
    "GIT_AUTHOR_EMAIL": "factory-paired-contract@invalid",
    "GIT_AUTHOR_DATE": "2000-01-01T00:00:00Z",
    "GIT_COMMITTER_NAME": "factory-paired-contract",
    "GIT_COMMITTER_EMAIL": "factory-paired-contract@invalid",
    "GIT_COMMITTER_DATE": "2000-01-01T00:00:00Z",
}
MESSAGE_LINES = 40
# A fetch that fails on the network is tried again, as actions/checkout does.
FETCH_ATTEMPTS = 3


class Refused(Exception):
    """A run that can't test the pair, with the reason to print."""


@dataclass
class Side:
    """What one repository was tested at, and how it got there."""

    repo: str
    base_ref: str
    base: str
    head_ref: str | None = None
    head: str | None = None
    tested: str = ""
    # "base": no branch, the integration tip alone. "merged": the head merged
    # into the tip. "as-pushed": the head alone, since it or the other side's
    # branch conflicts with its tip.
    kind: str = "base"
    conflicts: list[str] = field(default_factory=list)

    def describe(self) -> str:
        if self.kind == "base":
            return f"{self.repo} {self.base_ref} at {self.base}"
        if self.kind == "merged":
            return (f"{self.repo} {self.head_ref} at {self.head} merged into {self.base_ref} at {self.base},"
                    f" tested as {self.tested}")
        if self.conflicts:
            return (f"{self.repo} {self.head_ref} as pushed at {self.head}, which conflicts with {self.base_ref}"
                    f" at {self.base}")
        return f"{self.repo} {self.head_ref} as pushed at {self.head}, beside the other side's branch as pushed"


@dataclass
class State:
    pr_side: str
    sides: dict[str, Side]

    def save(self, workspace: Path) -> None:
        data = {"pr_side": self.pr_side, "sides": {name: asdict(side) for name, side in self.sides.items()}}
        (workspace / STATE_FILE).write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")

    @classmethod
    def load(cls, workspace: Path) -> State:
        path = workspace / STATE_FILE
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except FileNotFoundError as error:
            raise Refused(f"{path} is missing: run prepare first.") from error
        return cls(data["pr_side"], {name: Side(**side) for name, side in data["sides"].items()})


@dataclass(frozen=True)
class Case:
    file: str
    name: str
    # "passed", "failed" or "skipped".
    outcome: str
    message: str = ""

    @property
    def key(self) -> tuple[str, str]:
        return (self.file, self.name)


@dataclass(frozen=True)
class RunResult:
    # A list, since two cases of one file can share a name.
    cases: list[Case]
    exit_code: int


def git(directory: Path, *arguments: str, env: dict[str, str] | None = None, check: bool = True,
        attempts: int = 1) -> subprocess.CompletedProcess[str]:
    for attempt in range(attempts):
        if attempt:
            time.sleep(5 * attempt)
        result = subprocess.run(
            ["git", "-C", str(directory), *arguments],
            capture_output=True, text=True, env={**os.environ, **(env or {})},
        )
        if result.returncode == 0:
            break
    if check and result.returncode != 0:
        raise Refused(f"git {' '.join(arguments)} failed in {directory}:\n{result.stderr.strip()}")
    return result


def is_commit_id(revision: str) -> bool:
    return len(revision) == 40 and all(character in "0123456789abcdef" for character in revision)


def remote_branch(url: str, branch: str) -> str | None:
    """The branch's commit, or None when the repository has no such branch."""
    for attempt in range(FETCH_ATTEMPTS):
        if attempt:
            time.sleep(5 * attempt)
        result = subprocess.run(
            ["git", "ls-remote", "--exit-code", "--heads", url, f"refs/heads/{branch}"],
            capture_output=True, text=True,
        )
        if result.returncode in (0, 2):
            break
    if result.returncode == 2:
        return None
    if result.returncode != 0:
        # A failed lookup must not read as "no branch", or the pair tests
        # against the integration tip alone and blames the PR.
        raise Refused(f"Could not look up {branch} in {url}:\n{result.stderr.strip()}")
    return result.stdout.split()[0]


def open_clone(directory: Path, url: str) -> None:
    if (directory / ".git").exists():
        current = git(directory, "remote", "get-url", "origin").stdout.strip()
        if current != url:
            raise Refused(f"{directory} clones {current}, not {url}. Use an empty workspace.")
        return
    directory.mkdir(parents=True, exist_ok=True)
    git(directory, "init", "-q")
    git(directory, "remote", "add", "origin", url)
    # A partial clone: every commit and tree, and only the files a merge or a
    # checkout reads.
    git(directory, "config", "remote.origin.promisor", "true")
    git(directory, "config", "remote.origin.partialclonefilter", "blob:none")


def fetch(directory: Path, revision: str) -> str:
    """Fetch a branch or a full commit id with its history, and return the commit."""
    if is_commit_id(revision):
        git(directory, "fetch", "-q", "--no-tags", "--filter=blob:none", "origin", revision, attempts=FETCH_ATTEMPTS)
        return revision
    git(directory, "fetch", "-q", "--no-tags", "--filter=blob:none", "origin",
        f"+refs/heads/{revision}:refs/remotes/origin/{revision}", attempts=FETCH_ATTEMPTS)
    return git(directory, "rev-parse", f"refs/remotes/origin/{revision}^{{commit}}").stdout.strip()


def merge(directory: Path, base: str, head: str, label: str) -> tuple[str | None, list[str]]:
    """The merge commit of head into base, or None and the conflicting files."""
    # A branch the tip already holds merges to the tip, and a branch that holds
    # the tip merges to the branch, so name that commit rather than a new one.
    if git(directory, "merge-base", "--is-ancestor", head, base, check=False).returncode == 0:
        return base, []
    if git(directory, "merge-base", "--is-ancestor", base, head, check=False).returncode == 0:
        return head, []
    result = git(directory, "merge-tree", "--write-tree", "--name-only", "--no-messages", base, head, check=False)
    if result.returncode not in (0, 1):
        raise Refused(f"git merge-tree failed in {directory}:\n{result.stderr.strip()}")
    lines = result.stdout.splitlines()
    if result.returncode == 1:
        return None, sorted({line for line in lines[1:] if line})
    tree = lines[0]
    commit = git(directory, "commit-tree", tree, "-p", base, "-p", head, "-m", f"Merge {label} into {base}",
                 env=MERGE_IDENTITY).stdout.strip()
    return commit, []


def check_out(directory: Path, commit: str) -> None:
    git(directory, "checkout", "-q", "--detach", "-f", commit)
    # Keep the installs between runs; each run reinstalls only when its lock changed.
    git(directory, "clean", "-q", "-ffdx", "-e", "/node_modules", "-e", "/.venv", "-e", "/.venv-make-test")


def prepare_side(workspace: Path, repo: str, url: str, base_ref: str, base_name: str, head: str | None,
                 head_ref: str | None, is_pr: bool) -> Side:
    directory = workspace / repo
    open_clone(directory, url)
    base = fetch(directory, base_ref)
    # A base given as a commit id is the integration branch as it was then.
    side = Side(repo=repo, base_ref=base_name if is_commit_id(base_ref) else base_ref, base=base)
    if head is None:
        side.tested = base
    else:
        side.head = fetch(directory, head)
        side.head_ref = head_ref or head
        commit, conflicts = merge(directory, base, side.head, side.head_ref)
        if commit is not None:
            side.kind, side.tested = "merged", commit
        elif is_pr:
            raise Refused(
                f"{repo} {side.head_ref} at {side.head} doesn't merge cleanly with {base_ref} at {base}."
                f" Conflicting files: {', '.join(conflicts)}. Merge {base_ref} into the branch and push."
            )
        else:
            side.kind, side.tested, side.conflicts = "as-pushed", side.head, conflicts
    check_out(directory, side.tested)
    return side


def prepare(arguments: argparse.Namespace) -> State:
    workspace = Path(arguments.workspace).resolve()
    urls = {COWORK: arguments.cowork_url, SERVER: arguments.server_url}
    heads = {COWORK: arguments.cowork_head, SERVER: arguments.server_head}
    bases = {COWORK: arguments.cowork_base, SERVER: arguments.server_base}
    pr_side = arguments.pr_side
    if heads[pr_side] in (None, "none"):
        raise Refused(f"The PR's side, {pr_side}, needs a head: pass --{flag(pr_side)}-head.")
    head_refs = {side: None for side in SIDES}
    head_refs[pr_side] = arguments.pair_branch
    for side in SIDES:
        if side == pr_side:
            continue
        if heads[side] == "none":
            continue
        if heads[side] is not None:
            # A local run that pins the other side's branch names it by the pair's branch name.
            head_refs[side] = arguments.pair_branch
            continue
        # A paired change opens both PRs from one branch name, so the other
        # side's branch of that name is this PR's other half.
        if arguments.pair_branch and remote_branch(urls[side], arguments.pair_branch) is not None:
            heads[side] = head_refs[side] = arguments.pair_branch
    sides = {}
    for side in SIDES:
        head = None if heads[side] in (None, "none") else heads[side]
        sides[side] = prepare_side(workspace, side, urls[side], bases[side], arguments.base_name, head, head_refs[side],
                                   side == pr_side)
    if any(side.kind == "as-pushed" for side in sides.values()):
        # The other side's branch sits on an older tip. The PR merged with the
        # current tip would meet other pairs' changes that branch never saw,
        # so both branches are tested as pushed.
        mine = sides[pr_side]
        mine.kind, mine.tested = "as-pushed", mine.head
        check_out(workspace / pr_side, mine.head)
    state = State(pr_side, sides)
    state.save(workspace)
    report_sides(state, warn=True)
    return state


def flag(repo: str) -> str:
    return "cowork" if repo == COWORK else "server"


def report_sides(state: State, warn: bool) -> None:
    for side in state.sides.values():
        print(f"Testing {side.describe()}")
        if warn and side.conflicts:
            annotate("warning", f"{side.repo} {side.head_ref} needs {side.base_ref} merged in", (
                f"{side.repo} {side.head_ref} at {side.head} doesn't merge cleanly with {side.base_ref} at"
                f" {side.base}. Conflicting files: {', '.join(side.conflicts)}. This job tests both branches as"
                f" pushed, so a difference that another pair made on {side.base_ref} can fail it. Merge"
                f" {side.base_ref} into {side.head_ref} and push, then rerun this job."
            ))


def annotate(level: str, title: str, text: str) -> None:
    """Print a GitHub annotation in Actions, and plain text elsewhere."""
    if os.environ.get("GITHUB_ACTIONS") == "true":
        print(f"::{level} title={escape_property(title)}::{escape_data(text)}")
    else:
        print(f"{level.upper()}: {title}\n{text}\n")


def escape_data(text: str) -> str:
    return text.replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")


def escape_property(text: str) -> str:
    return escape_data(text).replace(":", "%3A").replace(",", "%2C")


def lock_digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def install(cowork: Path) -> None:
    """Install Cowork's packages unless they already match its lock."""
    digest = lock_digest(cowork / "package-lock.json")
    stamp = cowork / INSTALL_STAMP
    if stamp.is_file() and stamp.read_text(encoding="utf-8").strip() == digest:
        return
    if subprocess.run(INSTALL_COMMAND, cwd=cowork).returncode != 0:
        raise Refused(f"{' '.join(INSTALL_COMMAND)} failed in {cowork}. See the log above.")
    stamp.write_text(digest + "\n", encoding="utf-8")


def paired_files(cowork: Path) -> list[str]:
    result = git(cowork, "grep", "-l", PAIRED_MARK, "--", *PAIRED_PATHSPECS, check=False)
    if result.returncode not in (0, 1):
        raise Refused(f"git grep failed in {cowork}:\n{result.stderr.strip()}")
    files = result.stdout.split()
    if not files:
        raise Refused(f"No Cowork test file reads {PAIRED_MARK} at {git(cowork, 'rev-parse', 'HEAD').stdout.strip()}.")
    return files


def run_tests(workspace: Path, files: list[str], report: Path, arguments: argparse.Namespace) -> RunResult:
    cowork = workspace / COWORK
    if not arguments.no_install:
        install(cowork)
    command = [*shlex.split(arguments.test_command), f"--outputFile.junit={report}"]
    if arguments.max_workers:
        command.append(f"--maxWorkers={arguments.max_workers}")
    report.unlink(missing_ok=True)
    environment = {**os.environ, "FACTORY_SIDECAR_CHECKOUT": str(workspace / SERVER)}
    print(f"Running {len(files)} paired test files: {' '.join(files)}", flush=True)
    finished = subprocess.run([*command, *files], cwd=cowork, env=environment)
    return RunResult(read_report(report), finished.returncode)


def read_report(report: Path) -> list[Case]:
    try:
        root = ElementTree.parse(report).getroot()
    except (FileNotFoundError, ElementTree.ParseError) as error:
        raise Refused(f"The test run wrote no readable report at {report}: {error}") from error
    cases = []
    for element in root.iter("testcase"):
        outcome, message = "passed", ""
        for tag in ("failure", "error"):
            found = element.find(tag)
            if found is not None:
                outcome = "failed"
                message = (found.text or found.get("message") or "").strip()
                break
        else:
            if element.find("skipped") is not None:
                outcome = "skipped"
        case = Case(element.get("classname", ""), element.get("name", ""), outcome, message)
        cases.append(case)
    return cases


def short_message(message: str) -> str:
    lines = message.splitlines()
    if len(lines) <= MESSAGE_LINES:
        return message
    return "\n".join([*lines[:MESSAGE_LINES], f"... {len(lines) - MESSAGE_LINES} more lines in the log above"])


def tested_line(state: State) -> str:
    return " with ".join(side.describe() for side in state.sides.values())


def tips_line(state: State) -> str:
    return " with ".join(f"{side.repo} {side.base_ref} at {side.base}" for side in state.sides.values())


def run_on_tips(workspace: Path, state: State, files: list[str], arguments: argparse.Namespace) -> list[Case]:
    """The cases of the failing files on the two integration tips alone."""
    for side in state.sides.values():
        check_out(workspace / side.repo, side.base)
    present = [name for name in files if (workspace / COWORK / name).is_file()]
    if not present:
        return []
    print(f"Running the failing files again on {tips_line(state)}", flush=True)
    return run_tests(workspace, present, workspace / "factory-paired-contract-tips.xml", arguments).cases


def test(arguments: argparse.Namespace) -> int:
    workspace = Path(arguments.workspace).resolve()
    state = State.load(workspace)
    # prepare already warned about a side tested as pushed.
    report_sides(state, warn=False)
    files = paired_files(workspace / COWORK)
    if arguments.only:
        missing = sorted(set(arguments.only) - set(files))
        if missing:
            raise Refused(f"--only names files that aren't paired test files here: {', '.join(missing)}")
        files = [name for name in files if name in arguments.only]
    merged = run_tests(workspace, files, workspace / "factory-paired-contract.xml", arguments)
    failed = [case for case in merged.cases if case.outcome == "failed"]
    skipped = [case for case in merged.cases if case.outcome == "skipped" and case.key not in OTHER_FIXTURE_CASES]
    if not merged.cases:
        raise Refused("The test run reported no cases.")
    if merged.exit_code != 0 and not failed:
        raise Refused(f"The test run exited {merged.exit_code} with no failed case in its report. See the log above.")
    if not failed and not skipped:
        passed = sum(case.outcome == "passed" for case in merged.cases)
        print(f"{passed} of {len(merged.cases)} paired cases passed, and none failed, on {tested_line(state)}.")
        return 0
    # A case that fails on the tips, by file and name. Of two cases that share
    # a name, either failing marks the name.
    failed_on_tips: dict[tuple[str, str], Case] = {}
    if failed:
        try:
            tips = run_on_tips(workspace, state, sorted({case.file for case in failed}), arguments)
            failed_on_tips = {case.key: case for case in tips if case.outcome == "failed"}
        except Refused as refusal:
            annotate("warning", "The failing files could not run on the integration tips", (
                f"{refusal}\nSo this job can't tell whether another pair is half merged."
            ))
    lines = []
    for case in failed:
        on_tips = failed_on_tips.get(case.key)
        if on_tips is not None:
            title = f"The two {state.sides[COWORK].base_ref} tips disagree: {case.name}"
            text = (
                f"{case.file} › {case.name} fails on the merge, and it also fails on {tips_line(state)} alone,"
                f" so another pair is half merged. Rerun this job once the other half lands, or close the gap"
                f" in this PR if it is that other half. The case still fails this job.\n"
                f"On the tips:\n{short_message(on_tips.message)}\n"
                f"On the merge, {tested_line(state)}:\n{short_message(case.message)}"
            )
        else:
            title = f"Paired case failed: {case.name}"
            text = f"{case.file} › {case.name} fails on {tested_line(state)}.\n{short_message(case.message)}"
        annotate("error", title, text)
        lines.append((title, text))
    for case in skipped:
        title = f"Paired case skipped: {case.name}"
        text = f"{case.file} › {case.name} skipped on {tested_line(state)}. A paired case must run."
        annotate("error", title, text)
        lines.append((title, text))
    write_summary(state, lines)
    print(f"{len(failed)} paired cases failed and {len(skipped)} skipped, of {len(merged.cases)}.")
    return 1


def write_summary(state: State, lines: list[tuple[str, str]]) -> None:
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    if not path:
        return
    with open(path, "a", encoding="utf-8") as summary:
        summary.write(f"### Paired Factory tests\n\nTested {tested_line(state)}.\n\n")
        for title, text in lines:
            summary.write(f"#### {title}\n\n```\n{text}\n```\n\n")


def parser() -> argparse.ArgumentParser:
    root = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = root.add_subparsers(dest="command", required=True)
    for name in ("prepare", "test", "run"):
        command = commands.add_parser(name)
        command.add_argument("--workspace", default=".", help="the folder that gets cowork/ and cowork-server/")
        if name in ("prepare", "run"):
            command.add_argument("--pr-side", choices=SIDES, required=True, help="the repository that holds the PR")
            command.add_argument("--pair-branch", help="the PR's branch name, to find the other side's branch of that name")
            command.add_argument("--base-name", default=DEFAULT_BASE,
                                 help="the integration branch's name, for a base given as a commit id")
            for repo in SIDES:
                prefix = flag(repo)
                command.add_argument(f"--{prefix}-head", help=f"{repo}'s branch or full commit id to merge; none for no branch")
                command.add_argument(f"--{prefix}-base", default=DEFAULT_BASE, help=f"{repo}'s integration branch or full commit id")
                command.add_argument(f"--{prefix}-url", default=DEFAULT_URLS[repo], help=f"{repo}'s clone URL")
        if name in ("test", "run"):
            command.add_argument("--test-command", default=DEFAULT_TEST_COMMAND,
                                 help="the command that runs the files and writes the junit report")
            command.add_argument("--max-workers", type=int, help="vitest's maxWorkers, for a local run")
            command.add_argument("--no-install", action="store_true", help="skip npm ci")
            command.add_argument("--only", action="append", default=[],
                                 help="run only this paired file, as a job from before another paired file ran; repeat for more")
    return root


def main(argv: list[str] | None = None) -> int:
    arguments = parser().parse_args(argv)
    try:
        if arguments.command in ("prepare", "run"):
            prepare(arguments)
        if arguments.command in ("test", "run"):
            return test(arguments)
        return 0
    except Refused as refusal:
        annotate("error", "Paired Factory tests could not run", str(refusal))
        return 2


if __name__ == "__main__":
    sys.exit(main())
