import json
import os
import subprocess
import sys
import tempfile
import textwrap
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("factory_paired_contract.py")

# Stands in for vitest: one case per paired file, which passes when Cowork's
# markers folder names the same files as the paired sidecar's. A file that holds
# SKIP reports its case skipped, under the name after SKIP AS when one follows.
# In Cowork, a CRASH file exits 3 with every case passed, a NOREPORT file writes
# no report, a NOCASES file reports no case, and a DUPLICATE file adds a passing
# case of the same name after each case.
FAKE_RUNNER = textwrap.dedent("""
    import os, sys
    from pathlib import Path
    from xml.sax.saxutils import quoteattr
    report = next(a.split("=", 1)[1] for a in sys.argv[1:] if a.startswith("--outputFile.junit="))
    files = [a for a in sys.argv[1:] if not a.startswith("--")]
    def markers(root):
        folder = Path(root, "markers")
        return sorted(p.name for p in folder.iterdir()) if folder.is_dir() else []
    ours, theirs = markers("."), markers(os.environ["FACTORY_SIDECAR_CHECKOUT"])
    cases = []
    for name in files:
        text = Path(name).read_text()
        case = text.split("SKIP AS ", 1)[1].strip() if "SKIP AS " in text else "suite > markers match"
        if "SKIP" in text:
            body = "<skipped/>"
        elif ours != theirs:
            body = "<failure message='differ'>" + "cowork " + " ".join(ours) + " sidecar " + " ".join(theirs) + "</failure>"
        else:
            body = ""
        cases.append("<testcase classname=" + quoteattr(name) + " name=" + quoteattr(case) + ">" + body + "</testcase>")
        if Path("DUPLICATE").exists():
            # A passing case of the same name, after the failing one.
            cases.append("<testcase classname=" + quoteattr(name) + " name='suite &gt; markers match'></testcase>")
    if Path("NOREPORT").exists():
        sys.exit(1)
    if Path("NOCASES").exists():
        cases = []
    Path(report).write_text("<testsuites><testsuite>" + "".join(cases) + "</testsuite></testsuites>")
    sys.exit(3 if Path("CRASH").exists() else 0)
""")

IDENTITY = {
    "GIT_AUTHOR_NAME": "test", "GIT_AUTHOR_EMAIL": "test@invalid",
    "GIT_COMMITTER_NAME": "test", "GIT_COMMITTER_EMAIL": "test@invalid",
}


class Repository:
    def __init__(self, path: Path):
        self.path = path
        path.mkdir()
        self.git("init", "-q", "-b", "factory-m0")
        # Let a partial clone fetch by commit id, as GitHub does.
        self.git("config", "uploadpack.allowFilter", "true")
        self.git("config", "uploadpack.allowAnySHA1InWant", "true")

    @property
    def url(self) -> str:
        return self.path.as_uri()

    def git(self, *arguments: str) -> str:
        return subprocess.run(
            ["git", "-C", str(self.path), *arguments],
            check=True, capture_output=True, text=True, env={**os.environ, **IDENTITY},
        ).stdout.strip()

    def commit(self, files: dict[str, str | None], message: str = "change") -> str:
        for name, content in files.items():
            target = self.path / name
            if content is None:
                target.unlink()
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text(content)
        self.git("add", "-A")
        self.git("commit", "-q", "--allow-empty", "-m", message)
        return self.git("rev-parse", "HEAD")

    def branch(self, name: str, start: str) -> None:
        self.git("branch", "-f", name, start)


class InstallTest(unittest.TestCase):
    def test_installs_only_when_the_lock_changed(self):
        sys.path.insert(0, str(SCRIPT.parent))
        import factory_paired_contract as paired
        with tempfile.TemporaryDirectory() as directory:
            cowork = Path(directory)
            (cowork / "node_modules").mkdir()
            (cowork / "package-lock.json").write_text("{}\n")
            count = cowork / "count"
            original = paired.INSTALL_COMMAND
            paired.INSTALL_COMMAND = (sys.executable, "-c", f"open({str(count)!r}, 'a').write('x')")
            try:
                paired.install(cowork)
                paired.install(cowork)
                self.assertEqual(count.read_text(), "x")
                (cowork / "package-lock.json").write_text('{"changed": true}\n')
                paired.install(cowork)
                self.assertEqual(count.read_text(), "xx")
                paired.INSTALL_COMMAND = (sys.executable, "-c", "raise SystemExit(1)")
                (cowork / "package-lock.json").write_text('{"changed": 2}\n')
                with self.assertRaises(paired.Refused):
                    paired.install(cowork)
            finally:
                paired.INSTALL_COMMAND = original


class PairedContractTest(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        root = Path(self.directory.name)
        self.runner = root / "fake_runner.py"
        self.runner.write_text(FAKE_RUNNER)
        self.workspace = root / "workspace"
        self.workspace.mkdir()
        self.cowork = Repository(root / "cowork-origin")
        self.server = Repository(root / "server-origin")
        self.cowork_root = self.cowork.commit({
            "package-lock.json": "{}\n",
            "src/shared/factory-contract.test.ts": "process.env.FACTORY_SIDECAR_CHECKOUT\n",
            "src/main/other.test.ts": "process.env.FACTORY_SIDECAR_CHECKOUT\n",
            "src/plain.test.ts": "no sidecar here\n",
            "notes.txt": "one\n",
        }, "root")
        self.server_root = self.server.commit({"notes.txt": "one\n"}, "root")

    def tearDown(self):
        self.directory.cleanup()

    def run_script(self, *arguments: str) -> subprocess.CompletedProcess:
        environment = {key: value for key, value in os.environ.items() if not key.startswith("GITHUB_")}
        return subprocess.run(
            [sys.executable, str(SCRIPT), "run", "--workspace", str(self.workspace),
             "--cowork-url", self.cowork.url, "--server-url", self.server.url,
             "--test-command", f"{sys.executable} {self.runner}", "--no-install", *arguments],
            capture_output=True, text=True, env=environment,
        )

    def state(self) -> dict:
        return json.loads((self.workspace / "factory-paired-contract.json").read_text())

    def test_a_pr_behind_its_tip_passes_on_the_merge(self):
        # Another pair added marker a on both sides after this branch started.
        self.cowork.branch("feat/behind", self.cowork.commit({"notes.txt": "two\n"}))
        self.cowork.git("checkout", "-q", "factory-m0")
        self.cowork.git("reset", "-q", "--hard", self.cowork_root)
        tip = self.cowork.commit({"markers/a.md": "a\n"})
        self.server.commit({"markers/a.md": "a\n"})
        result = self.run_script("--pr-side", "cowork", "--cowork-head", "feat/behind")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("2 of 2 paired cases passed, and none failed", result.stdout)
        cowork = self.state()["sides"]["cowork"]
        self.assertEqual(cowork["kind"], "merged")
        self.assertEqual(cowork["base"], tip)
        self.assertNotIn(cowork["tested"], (tip, cowork["head"]))

    def test_a_one_sided_change_fails_without_the_half_merged_message(self):
        self.cowork.branch("feat/one-sided", self.cowork.commit({"markers/x.md": "x\n"}))
        self.cowork.git("reset", "-q", "--hard", self.cowork_root)
        result = self.run_script("--pr-side", "cowork", "--cowork-head", "feat/one-sided")
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("ERROR: Paired case failed: suite > markers match", result.stdout)
        self.assertIn("cowork x.md sidecar", result.stdout)
        self.assertNotIn("tips disagree", result.stdout)

    def test_a_half_merged_pair_fails_with_the_tips_named(self):
        server_tip = self.server.commit({"markers/b.md": "b\n"})
        self.cowork.branch("feat/unrelated", self.cowork.commit({"notes.txt": "two\n"}))
        self.cowork.git("reset", "-q", "--hard", self.cowork_root)
        result = self.run_script("--pr-side", "cowork", "--cowork-head", "feat/unrelated")
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("ERROR: The two factory-m0 tips disagree: suite > markers match", result.stdout)
        self.assertIn(f"cowork factory-m0 at {self.cowork_root} with cowork-server factory-m0 at {server_tip}", result.stdout)
        self.assertIn("Rerun this job once the other half lands", result.stdout)
        self.assertIn("On the tips:\ncowork  sidecar b.md", result.stdout)

    def test_a_pr_that_changes_nothing_reads_the_tips_as_the_merge(self):
        self.server.commit({"markers/b.md": "b\n"})
        result = self.run_script("--pr-side", "cowork", "--cowork-head", self.cowork_root)
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("tips disagree", result.stdout)
        self.assertEqual(self.state()["sides"]["cowork"]["tested"], self.cowork_root)

    def test_a_branch_its_tip_already_holds_is_tested_at_the_tip(self):
        self.cowork.branch("feat/landed", self.cowork_root)
        tip = self.cowork.commit({"notes.txt": "two\n"})
        result = self.run_script("--pr-side", "cowork", "--cowork-head", "feat/landed")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(self.state()["sides"]["cowork"]["tested"], tip)

    def test_the_pr_closing_the_gap_passes(self):
        self.server.commit({"markers/b.md": "b\n"})
        self.cowork.branch("feat/second-half", self.cowork.commit({"markers/b.md": "b\n"}))
        self.cowork.git("reset", "-q", "--hard", self.cowork_root)
        result = self.run_script("--pr-side", "cowork", "--cowork-head", "feat/second-half")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_the_same_name_branch_pairs_merged_with_its_tip(self):
        self.cowork.branch("feat/pair", self.cowork.commit({"markers/p.md": "p\n"}))
        self.cowork.git("reset", "-q", "--hard", self.cowork_root)
        self.server.branch("feat/pair", self.server.commit({"markers/p.md": "p\n"}))
        self.server.git("reset", "-q", "--hard", self.server_root)
        server_tip = self.server.commit({"other.txt": "moved\n"})
        result = self.run_script("--pr-side", "cowork", "--cowork-head", "feat/pair", "--pair-branch", "feat/pair")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        server = self.state()["sides"]["cowork-server"]
        self.assertEqual((server["kind"], server["head_ref"], server["base"]), ("merged", "feat/pair", server_tip))

    def test_without_a_same_name_branch_the_other_tip_stands_alone(self):
        self.cowork.branch("feat/alone", self.cowork.commit({"notes.txt": "two\n"}))
        result = self.run_script("--pr-side", "cowork", "--cowork-head", "feat/alone", "--pair-branch", "feat/alone")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        server = self.state()["sides"]["cowork-server"]
        self.assertEqual((server["kind"], server["tested"]), ("base", self.server_root))

    def test_a_conflicting_other_branch_is_tested_as_pushed_with_a_warning(self):
        branch_head = self.server.commit({"notes.txt": "branch\n", "markers/p.md": "p\n"})
        self.server.branch("feat/stale", branch_head)
        self.server.git("reset", "-q", "--hard", self.server_root)
        server_tip = self.server.commit({"notes.txt": "tip\n"})
        self.cowork.branch("feat/stale", self.cowork.commit({"markers/p.md": "p\n"}))
        self.cowork.git("reset", "-q", "--hard", self.cowork_root)
        result = self.run_script("--pr-side", "cowork", "--cowork-head", "feat/stale", "--pair-branch", "feat/stale")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("WARNING: cowork-server feat/stale needs factory-m0 merged in", result.stdout)
        self.assertIn(f"feat/stale at {branch_head} doesn't merge cleanly with factory-m0 at {server_tip}", result.stdout)
        self.assertIn("Conflicting files: notes.txt.", result.stdout)
        server = self.state()["sides"]["cowork-server"]
        self.assertEqual((server["kind"], server["tested"]), ("as-pushed", branch_head))

    def test_a_pr_beside_a_conflicting_branch_is_tested_as_pushed_too(self):
        # Another pair landed marker q on both tips after this pair branched.
        server_branch = self.server.commit({"notes.txt": "branch\n"})
        self.server.branch("feat/behind", server_branch)
        self.server.git("reset", "-q", "--hard", self.server_root)
        self.server.commit({"notes.txt": "tip\n", "markers/q.md": "q\n"})
        cowork_branch = self.cowork.commit({"notes.txt": "cowork branch\n"})
        self.cowork.branch("feat/behind", cowork_branch)
        self.cowork.git("reset", "-q", "--hard", self.cowork_root)
        self.cowork.commit({"markers/q.md": "q\n"})
        result = self.run_script("--pr-side", "cowork", "--cowork-head", "feat/behind", "--pair-branch", "feat/behind")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(result.stdout.count("WARNING: "), 1, result.stdout)
        self.assertIn("This job tests both branches as pushed", result.stdout)
        self.assertIn(f"cowork feat/behind as pushed at {cowork_branch}, beside the other side's branch as pushed",
                      result.stdout)
        sides = self.state()["sides"]
        self.assertEqual((sides["cowork"]["kind"], sides["cowork"]["tested"]), ("as-pushed", cowork_branch))
        self.assertEqual(sides["cowork-server"]["tested"], server_branch)

    def test_a_pr_that_conflicts_with_its_own_tip_cannot_run(self):
        self.cowork.branch("feat/conflict", self.cowork.commit({"notes.txt": "branch\n"}))
        self.cowork.git("reset", "-q", "--hard", self.cowork_root)
        self.cowork.commit({"notes.txt": "tip\n"})
        result = self.run_script("--pr-side", "cowork", "--cowork-head", "feat/conflict")
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertIn("doesn't merge cleanly with factory-m0", result.stdout)
        self.assertIn("Conflicting files: notes.txt. Merge factory-m0 into the branch", result.stdout)

    def test_a_failed_branch_lookup_does_not_read_as_no_branch(self):
        result = subprocess.run(
            [sys.executable, str(SCRIPT), "prepare", "--workspace", str(self.workspace),
             "--cowork-url", self.cowork.url, "--server-url", self.server.url + "-missing",
             "--pr-side", "cowork", "--cowork-head", self.cowork_root, "--pair-branch", "feat/x"],
            capture_output=True, text=True, env={k: v for k, v in os.environ.items() if not k.startswith("GITHUB_")},
        )
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertIn("Could not look up feat/x", result.stdout)

    def test_a_skipped_contract_case_fails_the_job(self):
        self.cowork.branch("feat/skip", self.cowork.commit({"src/shared/factory-contract.test.ts": "FACTORY_SIDECAR_CHECKOUT SKIP\n"}))
        result = self.run_script("--pr-side", "cowork", "--cowork-head", "feat/skip")
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("ERROR: Paired case skipped: suite > markers match", result.stdout)

    def test_a_skipped_case_in_another_paired_file_fails_the_job(self):
        self.cowork.branch("feat/skip", self.cowork.commit({"src/main/other.test.ts": "FACTORY_SIDECAR_CHECKOUT SKIP\n"}))
        result = self.run_script("--pr-side", "cowork", "--cowork-head", "feat/skip")
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("ERROR: Paired case skipped: suite > markers match", result.stdout)

    def test_the_case_that_waits_on_the_hosted_exit_fixture_may_skip(self):
        launcher = ("FACTORY_SIDECAR_CHECKOUT SKIP AS Claude Code on MindsHub > rejects the exited process token"
                    " over loopback within fifteen seconds\n")
        self.cowork.branch("feat/gated", self.cowork.commit({"src/main/factory/launcher.test.ts": launcher}))
        result = self.run_script("--pr-side", "cowork", "--cowork-head", "feat/gated")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("2 of 3 paired cases passed, and none failed", result.stdout)

    def test_a_run_that_fails_outside_any_case_fails_the_job(self):
        self.cowork.branch("feat/crash", self.cowork.commit({"CRASH": "\n"}))
        result = self.run_script("--pr-side", "cowork", "--cowork-head", "feat/crash")
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertIn("exited 3 with no failed case", result.stdout)

    def test_a_branch_ahead_of_its_tip_is_tested_at_its_head(self):
        head = self.cowork.commit({"notes.txt": "two\n"})
        self.cowork.branch("feat/ahead", head)
        self.cowork.git("reset", "-q", "--hard", self.cowork_root)
        result = self.run_script("--pr-side", "cowork", "--cowork-head", "feat/ahead")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(self.state()["sides"]["cowork"]["tested"], head)

    def test_a_failing_case_is_kept_beside_a_passing_case_of_the_same_name(self):
        tip = self.cowork.commit({"DUPLICATE": "\n"})
        self.cowork.branch("feat/one-sided", self.cowork.commit({"markers/x.md": "x\n"}))
        self.cowork.git("reset", "-q", "--hard", tip)
        result = self.run_script("--pr-side", "cowork", "--cowork-head", "feat/one-sided")
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("2 paired cases failed and 0 skipped, of 4.", result.stdout)
        self.assertNotIn("tips disagree", result.stdout)

    def test_a_run_that_reports_no_case_cannot_pass(self):
        self.cowork.commit({"NOCASES": "\n"})
        result = self.run_script("--pr-side", "cowork", "--cowork-head", "factory-m0")
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertIn("The test run reported no cases.", result.stdout)

    def test_a_tips_run_that_cannot_report_still_fails_the_case(self):
        tip = self.cowork.commit({"NOREPORT": "\n"})
        self.cowork.branch("feat/fix-runner", self.cowork.commit({"NOREPORT": None, "markers/x.md": "x\n"}))
        self.cowork.git("reset", "-q", "--hard", tip)
        result = self.run_script("--pr-side", "cowork", "--cowork-head", "feat/fix-runner")
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("WARNING: The failing files could not run on the integration tips", result.stdout)
        self.assertIn("ERROR: Paired case failed: suite > markers match", result.stdout)

    def test_only_runs_the_named_paired_files(self):
        result = self.run_script("--pr-side", "cowork", "--cowork-head", "factory-m0",
                                 "--only", "src/shared/factory-contract.test.ts")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("1 of 1 paired cases passed", result.stdout)
        result = self.run_script("--pr-side", "cowork", "--cowork-head", "factory-m0", "--only", "src/plain.test.ts")
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertIn("aren't paired test files here: src/plain.test.ts", result.stdout)

    def test_a_replay_at_pinned_commits_names_the_branches(self):
        # The tips as they were: the sidecar's had marker b, Cowork's didn't.
        server_then = self.server.commit({"markers/b.md": "b\n"})
        self.server.commit({"markers/c.md": "c\n"})
        branch_head = self.server.commit({"notes.txt": "branch\n"})
        self.server.git("reset", "-q", "--hard", server_then)
        self.server.commit({"notes.txt": "tip\n"})
        server_then = self.server.git("rev-parse", "HEAD")
        result = self.run_script("--pr-side", "cowork", "--cowork-head", self.cowork_root, "--cowork-base", self.cowork_root,
                                 "--server-base", server_then, "--server-head", branch_head, "--pair-branch", "feat/old")
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("WARNING: cowork-server feat/old needs factory-m0 merged in", result.stdout)
        self.assertIn("ERROR: The two factory-m0 tips disagree", result.stdout)
        server = self.state()["sides"]["cowork-server"]
        self.assertEqual((server["base_ref"], server["base"], server["head_ref"]), ("factory-m0", server_then, "feat/old"))

    def test_actions_get_annotations_and_a_summary(self):
        self.server.commit({"markers/b.md": "b\n"})
        summary = Path(self.directory.name, "summary.md")
        environment = {**os.environ, "GITHUB_ACTIONS": "true", "GITHUB_STEP_SUMMARY": str(summary)}
        result = subprocess.run(
            [sys.executable, str(SCRIPT), "run", "--workspace", str(self.workspace),
             "--cowork-url", self.cowork.url, "--server-url", self.server.url,
             "--test-command", f"{sys.executable} {self.runner}", "--no-install",
             "--pr-side", "cowork", "--cowork-head", self.cowork_root],
            capture_output=True, text=True, env=environment,
        )
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("::error title=The two factory-m0 tips disagree%3A suite > markers match::", result.stdout)
        self.assertIn("%0AOn the tips:%0A", result.stdout)
        self.assertIn("#### The two factory-m0 tips disagree", summary.read_text())

    def test_the_server_side_merges_its_own_pr(self):
        self.server.branch("feat/server", self.server.commit({"markers/s.md": "s\n"}))
        self.server.git("reset", "-q", "--hard", self.server_root)
        self.server.commit({"other.txt": "moved\n"})
        result = self.run_script("--pr-side", "cowork-server", "--server-head", "feat/server", "--pair-branch", "feat/server")
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("Paired case failed", result.stdout)
        self.assertIn("cowork  sidecar s.md", result.stdout)
        self.assertEqual(self.state()["sides"]["cowork-server"]["kind"], "merged")


if __name__ == "__main__":
    unittest.main()
