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
test     installs both sides, then runs every Cowork test file that reads
         FACTORY_SIDECAR_CHECKOUT. When a case fails, it runs the case's file
         again on the two integration tips alone, in the same folders, and says
         when the case fails there too: then another pair is half merged, or the
         integration branch is already broken.
run      prepare, then test, for a local run at given commits.

It changes files only in clones it made itself, and refuses any other folder that
isn't empty. Cowork-server's paired job runs `prepare`, then `test`, from the copy
on Cowork's integration branch.

It uses the standard library only, so a job can run it before any install.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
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
# The test files that check the desktop against the paired sidecar.
PAIRED_MARK = "FACTORY_SIDECAR_CHECKOUT"
PAIRED_PATHSPECS = ("src/*.test.ts", "src/*.test.tsx", "src/*.test.js", "src/*.test.jsx")
# Cases that wait on a fixture this job doesn't supply. Any other case that
# skips fails the job, so a paired case can't stop running unseen.
OTHER_FIXTURE_CASES = frozenset({
    # It reads FACTORY_HOSTED_EXIT_FIXTURE, which no CI job sets. It runs by
    # hand, against a sidecar with a stand-in token issuer and model gateway.
    ("src/main/factory/launcher.test.ts",
     "Claude Code on MindsHub > rejects the exited process token over loopback within fifteen seconds"),
})
DEFAULT_TEST_COMMAND = "npm test -- --reporter=default --reporter=junit"
INSTALL_COMMAND = ("npm", "ci", "--ignore-scripts")
INSTALL_STAMP = Path("node_modules") / ".factory-paired-contract-lock"
# The paired tests call `uv run` under a time limit of their own, so the sidecar's
# packages are downloaded and compiled before they start, never inside a case.
SYNC_COMMAND = ("uv", "sync", "--locked", "--inexact", "--compile-bytecode")
# The environment the paired tests use, as tests/paired-sidecar-environment.ts names it.
SIDECAR_ENVIRONMENT = ".venv-make-test"
# Set in each clone this script makes. Only a marked clone is checked out or cleaned.
CLONE_MARK = "factory-paired-contract.clone"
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
# A git call that fails on the network is tried again, as actions/checkout does.
FETCH_ATTEMPTS = 3
RETRY_SECONDS = 5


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
        attempts: int = 1, answers: tuple[int, ...] = (0,)) -> subprocess.CompletedProcess[str]:
    """Run git in a folder. An exit code outside `answers` is a failure, which is tried again."""
    for attempt in range(attempts):
        if attempt:
            time.sleep(RETRY_SECONDS * attempt)
        result = subprocess.run(
            ["git", "-C", str(directory), *arguments],
            capture_output=True, text=True, env={**os.environ, **(env or {})},
        )
        if result.returncode in answers:
            break
    if check and result.returncode not in answers:
        raise Refused(f"git {' '.join(arguments)} failed in {directory}:\n{result.stderr.strip()}")
    return result


def is_commit_id(revision: str) -> bool:
    return len(revision) == 40 and all(character in "0123456789abcdef" for character in revision)


def has_remote_branch(*, url: str, branch: str) -> bool:
    result = git(Path.cwd(), "ls-remote", "--exit-code", "--heads", url, f"refs/heads/{branch}",
                 check=False, attempts=FETCH_ATTEMPTS, answers=(0, 2))
    if result.returncode not in (0, 2):
        # A failed lookup must not read as "no branch", or the pair tests
        # against the integration tip alone and blames the PR.
        raise Refused(f"Could not look up {branch} in {url}:\n{result.stderr.strip()}")
    return result.returncode == 0


def is_our_clone(directory: Path) -> bool:
    # Without a .git of its own, git would read the config of a repository around the folder.
    return (directory / ".git").is_dir() and (
        git(directory, "config", "--local", "--get", CLONE_MARK, check=False).stdout.strip() == "true"
    )


def refuse_foreign_folder(*, directory: Path, url: str) -> None:
    """Refuse a folder whose files aren't this script's to discard, or that clones another URL."""
    if not directory.exists() or (directory.is_dir() and not any(directory.iterdir())):
        return
    if not is_our_clone(directory):
        raise Refused(f"{directory} isn't empty, and this script didn't make it, so it stays as it is."
                      " Pass an empty folder as --workspace.")
    # The URL as it was added. `git remote get-url` would apply a url.<base>.insteadOf setting to it.
    current = git(directory, "config", "--local", "--get", "remote.origin.url").stdout.strip()
    if current != url:
        raise Refused(f"{directory} clones {current}, not {url}. Use an empty workspace.")


def open_clone(*, directory: Path, url: str) -> None:
    if is_our_clone(directory):
        return
    directory.mkdir(parents=True, exist_ok=True)
    git(directory, "init", "-q")
    git(directory, "config", CLONE_MARK, "true")
    git(directory, "remote", "add", "origin", url)
    # A partial clone: every commit and tree, and only the files a merge or a
    # checkout reads.
    git(directory, "config", "remote.origin.promisor", "true")
    git(directory, "config", "remote.origin.partialclonefilter", "blob:none")


def fetch(*, directory: Path, revision: str) -> str:
    """Fetch a branch or a full commit id with its history, and return the commit."""
    if is_commit_id(revision):
        git(directory, "fetch", "-q", "--no-tags", "--filter=blob:none", "origin", revision, attempts=FETCH_ATTEMPTS)
        return revision
    git(directory, "fetch", "-q", "--no-tags", "--filter=blob:none", "origin",
        f"+refs/heads/{revision}:refs/remotes/origin/{revision}", attempts=FETCH_ATTEMPTS)
    return git(directory, "rev-parse", f"refs/remotes/origin/{revision}^{{commit}}").stdout.strip()


def merge(*, directory: Path, base: str, head: str, label: str) -> tuple[str | None, list[str]]:
    """The merge commit of head into base, or None and the conflicting files."""
    # A branch the tip already holds merges to the tip, and a branch that holds
    # the tip merges to the branch, so name that commit rather than a new one.
    if git(directory, "merge-base", "--is-ancestor", head, base, check=False).returncode == 0:
        return base, []
    if git(directory, "merge-base", "--is-ancestor", base, head, check=False).returncode == 0:
        return head, []
    # 1 means conflicts. The clone is partial, so a merge can download files.
    result = git(directory, "merge-tree", "--write-tree", "--name-only", "--no-messages", base, head,
                 attempts=FETCH_ATTEMPTS, answers=(0, 1))
    lines = result.stdout.splitlines()
    if result.returncode == 1:
        return None, sorted({line for line in lines[1:] if line})
    tree = lines[0]
    commit = git(directory, "commit-tree", tree, "-p", base, "-p", head, "-m", f"Merge {label} into {base}",
                 env=MERGE_IDENTITY).stdout.strip()
    return commit, []


def check_out(*, directory: Path, commit: str) -> None:
    """Put a clone at a commit, and discard every other file but its installs."""
    if not is_our_clone(directory):
        raise Refused(f"{directory} isn't a clone this script made: run prepare first.")
    # The clone is partial, so the checkout downloads the files.
    git(directory, "checkout", "-q", "--detach", "-f", commit, attempts=FETCH_ATTEMPTS)
    # Keep the installs between runs; each run reinstalls only when its lock changed.
    git(directory, "clean", "-q", "-ffdx", "-e", "/node_modules", "-e", f"/{SIDECAR_ENVIRONMENT}")


def prepare_side(*, workspace: Path, repo: str, url: str, base_ref: str, base_name: str, head: str | None,
                 head_ref: str | None, is_pr: bool) -> Side:
    directory = workspace / repo
    open_clone(directory=directory, url=url)
    base = fetch(directory=directory, revision=base_ref)
    # A base given as a commit id is the integration branch as it was then.
    side = Side(repo=repo, base_ref=base_name if is_commit_id(base_ref) else base_ref, base=base)
    if head is None:
        side.tested = base
    else:
        side.head = fetch(directory=directory, revision=head)
        side.head_ref = head_ref or head
        commit, conflicts = merge(directory=directory, base=base, head=side.head, label=side.head_ref)
        if commit is not None:
            side.kind, side.tested = "merged", commit
        elif is_pr:
            raise Refused(
                f"{repo} {side.head_ref} at {side.head} doesn't merge cleanly with {base_ref} at {base}."
                f" Conflicting files: {', '.join(conflicts)}. Merge {base_ref} into the branch and push."
            )
        else:
            side.kind, side.tested, side.conflicts = "as-pushed", side.head, conflicts
    check_out(directory=directory, commit=side.tested)
    return side


def prepare(arguments: argparse.Namespace) -> State:
    workspace = Path(arguments.workspace).resolve()
    # A prepare that refuses must not leave the last run's record for test to read.
    (workspace / STATE_FILE).unlink(missing_ok=True)
    urls = {COWORK: arguments.cowork_url, SERVER: arguments.server_url}
    heads = {COWORK: arguments.cowork_head, SERVER: arguments.server_head}
    bases = {COWORK: arguments.cowork_base, SERVER: arguments.server_base}
    pr_side = arguments.pr_side
    if heads[pr_side] in (None, "none"):
        raise Refused(f"The PR's side, {pr_side}, needs a head: pass --{flag(pr_side)}-head.")
    # Both folders are checked before either is touched.
    for side in SIDES:
        refuse_foreign_folder(directory=workspace / side, url=urls[side])
    # A head given by name is the pair's name too.
    pair_branch = arguments.pair_branch or (None if is_commit_id(heads[pr_side]) else heads[pr_side])
    head_refs = {side: None for side in SIDES}
    head_refs[pr_side] = pair_branch
    for side in SIDES:
        if side == pr_side:
            continue
        if heads[side] == "none":
            continue
        if heads[side] is not None:
            # A local run that pins the other side's branch names it by the pair's branch name.
            head_refs[side] = pair_branch
            continue
        # A paired change opens both PRs from one branch name, so the other
        # side's branch of that name is this PR's other half.
        if pair_branch and pair_branch != bases[side] and has_remote_branch(url=urls[side], branch=pair_branch):
            heads[side] = head_refs[side] = pair_branch
    sides = {}
    for side in SIDES:
        head = None if heads[side] in (None, "none") else heads[side]
        sides[side] = prepare_side(
            workspace=workspace, repo=side, url=urls[side], base_ref=bases[side], base_name=arguments.base_name,
            head=head, head_ref=head_refs[side], is_pr=side == pr_side,
        )
    if any(side.kind == "as-pushed" for side in sides.values()):
        # The other side's branch sits on an older tip. The PR merged with the
        # current tip would meet other pairs' changes that branch never saw,
        # so both branches are tested as pushed.
        mine = sides[pr_side]
        mine.kind, mine.tested = "as-pushed", mine.head
        check_out(directory=workspace / pr_side, commit=mine.head)
    state = State(pr_side, sides)
    state.save(workspace)
    report_sides(state=state, warn=True)
    return state


def flag(repo: str) -> str:
    return "cowork" if repo == COWORK else "server"


def report_sides(*, state: State, warn: bool) -> None:
    for side in state.sides.values():
        print(f"Testing {side.describe()}", flush=True)
        if warn and side.conflicts:
            annotate(level="warning", title=f"{side.repo} {side.head_ref} needs {side.base_ref} merged in", text=(
                f"{side.repo} {side.head_ref} at {side.head} doesn't merge cleanly with {side.base_ref} at"
                f" {side.base}. Conflicting files: {', '.join(side.conflicts)}. This job tests both branches as"
                f" pushed, so a difference that another pair made on {side.base_ref} can fail it, and a pass"
                f" doesn't show that the merge works. Merge {side.base_ref} into {side.head_ref} and push, then"
                f" rerun this job."
            ))


def annotate(*, level: str, title: str, text: str) -> None:
    """Print a GitHub annotation in Actions, and plain text elsewhere."""
    if os.environ.get("GITHUB_ACTIONS") == "true":
        print(f"::{level} title={escape_property(title)}::{escape_data(text)}", flush=True)
    else:
        print(f"{level.upper()}: {title}\n{text}\n", flush=True)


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


def paired_environment(workspace: Path) -> dict[str, str]:
    """The environment the sidecar's packages and the paired tests share."""
    sidecar = workspace / SERVER
    return {**os.environ, "FACTORY_SIDECAR_CHECKOUT": str(sidecar),
            "UV_PROJECT_ENVIRONMENT": str(sidecar / SIDECAR_ENVIRONMENT)}


def install_sidecar(workspace: Path) -> None:
    if subprocess.run(SYNC_COMMAND, cwd=workspace / SERVER, env=paired_environment(workspace)).returncode != 0:
        raise Refused(f"{' '.join(SYNC_COMMAND)} failed in {workspace / SERVER}. See the log above.")


def paired_files(cowork: Path) -> list[str]:
    result = git(cowork, "grep", "--no-color", "-l", PAIRED_MARK, "--", *PAIRED_PATHSPECS, check=False)
    if result.returncode not in (0, 1):
        raise Refused(f"git grep failed in {cowork}:\n{result.stderr.strip()}")
    files = result.stdout.split()
    if not files:
        raise Refused(f"No Cowork test file reads {PAIRED_MARK} at {git(cowork, 'rev-parse', 'HEAD').stdout.strip()}.")
    return files


def run_tests(*, workspace: Path, files: list[str], report: Path, arguments: argparse.Namespace) -> RunResult:
    cowork = workspace / COWORK
    if not arguments.no_install:
        install(cowork)
        install_sidecar(workspace)
    command = [*shlex.split(arguments.test_command), f"--outputFile.junit={report}"]
    if arguments.max_workers:
        command.append(f"--maxWorkers={arguments.max_workers}")
    report.unlink(missing_ok=True)
    print(f"Running {len(files)} paired test files: {' '.join(files)}", flush=True)
    finished = subprocess.run([*command, *files], cwd=cowork, env=paired_environment(workspace))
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


def difference(message: str) -> list[str]:
    """What a failure says, without what changes from run to run: the stack lines, whose numbers
    move with the test file, and the id of the process a failed command ran in."""
    return [re.sub(r"\bpid: \d+", "pid", line) for line in message.splitlines() if not line.lstrip().startswith("❯")]


def unreported(*, files: list[str], cases: list[Case]) -> list[str]:
    """The files that were asked for and ran no case, such as one no vitest project includes."""
    return sorted(set(files) - {case.file for case in cases})


def tested_line(state: State) -> str:
    return " with ".join(side.describe() for side in state.sides.values())


def tips_line(state: State) -> str:
    return " with ".join(f"{side.repo} {side.base_ref} at {side.base}" for side in state.sides.values())


def run_on_tips(*, workspace: Path, state: State, files: list[str], arguments: argparse.Namespace) -> list[Case]:
    """The cases of the failing files on the two integration tips alone."""
    for side in state.sides.values():
        check_out(directory=workspace / side.repo, commit=side.base)
    present = [name for name in files if (workspace / COWORK / name).is_file()]
    if not present:
        return []
    print(f"Running the failing files again on {tips_line(state)}", flush=True)
    tips = run_tests(workspace=workspace, files=present, report=workspace / "factory-paired-contract-tips.xml",
                     arguments=arguments)
    # A tips run that stopped early would read as tips that pass, and blame the PR.
    if tips.exit_code != 0 and not any(case.outcome == "failed" for case in tips.cases):
        raise Refused(f"The run on the tips exited {tips.exit_code} with no failed case in its report.")
    missing = unreported(files=present, cases=tips.cases)
    if missing:
        raise Refused(f"The run on the tips reported no case for {', '.join(missing)}.")
    return tips.cases


def explain_failure(*, state: State, case: Case, on_tips: Case | None) -> tuple[str, str]:
    """The title and text for a failed case, beside the same case on the tips when it fails there too."""
    if on_tips is None:
        return (f"Paired case failed: {case.name}",
                f"{case.file} › {case.name} fails on {tested_line(state)}.\n{short_message(case.message)}")
    base = state.sides[COWORK].base_ref
    as_pushed = any(side.kind == "as-pushed" for side in state.sides.values())
    where = "with both branches as pushed" if as_pushed else "on the merge"
    if difference(case.message) == difference(on_tips.message):
        advice = (f"Both runs fail with the same message. Rerun this job once the other half lands or {base} is"
                  f" fixed, or close the gap in this PR if it is that other half.")
    else:
        advice = ("The two messages differ, so this PR may add a difference of its own, which a rerun won't clear."
                  " Compare them below.")
    return (
        f"Also fails on the two {base} tips: {case.name}",
        f"{case.file} › {case.name} fails {where}, and it also fails on {tips_line(state)} alone, so either"
        f" another pair is half merged and the two tips disagree, or {base} is already broken on this case. {advice}"
        f" The case still fails this job.\n"
        f"On the tips:\n{short_message(on_tips.message)}\n"
        f"{where[0].upper()}{where[1:]}, {tested_line(state)}:\n{short_message(case.message)}",
    )


def test(arguments: argparse.Namespace) -> int:
    workspace = Path(arguments.workspace).resolve()
    state = State.load(workspace)
    # A failing run ends on the tips, so a second test starts from the recorded commits again.
    for side in state.sides.values():
        check_out(directory=workspace / side.repo, commit=side.tested)
    # prepare already warned about a side tested as pushed.
    report_sides(state=state, warn=False)
    files = paired_files(workspace / COWORK)
    if arguments.only:
        missing = sorted(set(arguments.only) - set(files))
        if missing:
            raise Refused(f"--only names files that aren't paired test files here: {', '.join(missing)}")
        files = [name for name in files if name in arguments.only]
    merged = run_tests(workspace=workspace, files=files, report=workspace / "factory-paired-contract.xml",
                       arguments=arguments)
    failed = [case for case in merged.cases if case.outcome == "failed"]
    skipped = [case for case in merged.cases if case.outcome == "skipped" and case.key not in OTHER_FIXTURE_CASES]
    if not merged.cases:
        raise Refused("The test run reported no cases.")
    if merged.exit_code != 0 and not failed:
        raise Refused(f"The test run exited {merged.exit_code} with no failed case in its report. See the log above.")
    missing = unreported(files=files, cases=merged.cases)
    if not failed and not skipped and not missing:
        passed = sum(case.outcome == "passed" for case in merged.cases)
        print(f"{passed} of {len(merged.cases)} paired cases passed, and none failed, on {tested_line(state)}.")
        return 0
    # A case that fails on the tips, by file and name. Of two cases that share
    # a name, either failing marks the name.
    failed_on_tips: dict[tuple[str, str], Case] = {}
    if failed:
        try:
            tips = run_on_tips(workspace=workspace, state=state, files=sorted({case.file for case in failed}),
                               arguments=arguments)
            failed_on_tips = {case.key: case for case in tips if case.outcome == "failed"}
        except Refused as refusal:
            annotate(level="warning", title="The failing files could not run on the integration tips", text=(
                f"{refusal}\nSo this job can't tell whether another pair is half merged."
            ))
    lines = []
    for case in failed:
        title, text = explain_failure(state=state, case=case, on_tips=failed_on_tips.get(case.key))
        annotate(level="error", title=title, text=text)
        lines.append((title, text))
    for case in skipped:
        title = f"Paired case skipped: {case.name}"
        text = f"{case.file} › {case.name} skipped on {tested_line(state)}. A paired case must run."
        annotate(level="error", title=title, text=text)
        lines.append((title, text))
    for name in missing:
        title = f"Paired file ran no case: {name}"
        text = (f"{name} reads {PAIRED_MARK}, but the test run reported no case for it on {tested_line(state)}."
                f" Check that a vitest project includes the file.")
        annotate(level="error", title=title, text=text)
        lines.append((title, text))
    write_summary(state=state, lines=lines)
    print(f"{len(failed)} paired cases failed and {len(skipped)} skipped, of {len(merged.cases)}."
          + (f" {len(missing)} paired files ran no case." if missing else ""))
    return 1


def write_summary(*, state: State, lines: list[tuple[str, str]]) -> None:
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
        # A local run names its folder. The CI steps use the job's own.
        command.add_argument("--workspace", required=name == "run", default=None if name == "run" else ".",
                             help="the folder that gets cowork/ and cowork-server/: an empty one, or one from an earlier run")
        if name in ("prepare", "run"):
            command.add_argument("--pr-side", choices=SIDES, required=True, help="the repository that holds the PR")
            command.add_argument("--pair-branch", help="the PR's branch name, to find the other side's branch of that name;"
                                                             " by default the PR's head, when it is a branch name")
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
            command.add_argument("--no-install", action="store_true", help="skip npm ci and uv sync")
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
        annotate(level="error", title="Paired Factory tests could not run", text=str(refusal))
        return 2


if __name__ == "__main__":
    sys.exit(main())
