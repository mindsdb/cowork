import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
import textwrap
import unittest
from pathlib import Path
from unittest import mock

import factory_paired_contract as paired

SCRIPT = Path(__file__).with_name("factory_paired_contract.py")

# Stands in for vitest: one case per paired file, which passes when Cowork's
# markers folder names the same files as the paired sidecar's. A file that holds
# SKIP reports its case skipped, under the name after SKIP AS when one follows.
# In Cowork, a CRASH file exits 3 with every case passed, a NOREPORT file writes
# no report, a NOCASES file reports no case, a DUPLICATE file adds a passing
# case of the same name after each case, and an IGNORED file holds the name of a
# paired file that no case is reported for. A test file that holds BROKEN AT fails
# whatever the sidecar holds, on a stack line with the number after it and with the
# process id vitest prints for a failed command.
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
    ignored = Path("IGNORED").read_text().strip() if Path("IGNORED").exists() else None
    for name in files:
        if name == ignored:
            continue
        text = Path(name).read_text()
        case = text.split("SKIP AS ", 1)[1].strip() if "SKIP AS " in text else "suite > markers match"
        if "SKIP" in text:
            body = "<skipped/>"
        elif "BROKEN AT " in text:
            body = "<error message='broken'>broken on its own\\n ❯ line " + text.split("BROKEN AT ", 1)[1].strip()
            body += "\\nSerialized Error: { status: 1, pid: " + str(os.getpid()) + ", path: 'uv' }</error>"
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

    def environment(self, **extra: str) -> dict[str, str]:
        return {**{key: value for key, value in os.environ.items() if not key.startswith("GITHUB_")}, **extra}

    def command(self, *arguments: str, cwd: Path | None = None, **extra: str) -> subprocess.CompletedProcess:
        return subprocess.run([sys.executable, str(SCRIPT), *arguments], cwd=cwd, capture_output=True, text=True,
                              env=self.environment(**extra))

    def urls(self) -> list[str]:
        return ["--cowork-url", self.cowork.url, "--server-url", self.server.url]

    def fake_tests(self) -> list[str]:
        return ["--test-command", f"{sys.executable} {self.runner}", "--no-install"]

    def run_script(self, *arguments: str) -> subprocess.CompletedProcess:
        return self.command("run", "--workspace", str(self.workspace), *self.urls(), *self.fake_tests(), *arguments)

    def in_process(self, *arguments: str) -> tuple[int, str]:
        """Run the script here, so a test can replace its wait between tries."""
        output = io.StringIO()
        with mock.patch.object(paired, "RETRY_SECONDS", 0), mock.patch.dict(os.environ, self.environment(), clear=True), \
                contextlib.redirect_stdout(output):
            code = paired.main(list(arguments))
        return code, output.getvalue()

    def stub(self, name: str, script: str) -> Path:
        """A folder to put first on PATH, with one command in it."""
        folder = Path(self.directory.name, f"stub-{name}")
        folder.mkdir(exist_ok=True)
        target = folder / name
        target.write_text(f"#!{sys.executable}\n" + textwrap.dedent(script))
        target.chmod(0o755)
        return folder

    def one_sided(self) -> None:
        self.cowork.branch("feat/one-sided", self.cowork.commit({"markers/x.md": "x\n"}))
        self.cowork.git("reset", "-q", "--hard", self.cowork_root)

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
        self.assertNotIn("Also fails on the two", result.stdout)

    def test_a_half_merged_pair_fails_with_the_tips_named(self):
        server_tip = self.server.commit({"markers/b.md": "b\n"})
        self.cowork.branch("feat/unrelated", self.cowork.commit({"notes.txt": "two\n"}))
        self.cowork.git("reset", "-q", "--hard", self.cowork_root)
        result = self.run_script("--pr-side", "cowork", "--cowork-head", "feat/unrelated")
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("ERROR: Also fails on the two factory-m0 tips: suite > markers match", result.stdout)
        self.assertIn("either another pair is half merged and the two tips disagree, or factory-m0 is already broken",
                      result.stdout)
        self.assertIn("Both runs fail with the same message.", result.stdout)
        self.assertIn(f"cowork factory-m0 at {self.cowork_root} with cowork-server factory-m0 at {server_tip}", result.stdout)
        self.assertIn("Rerun this job once the other half lands", result.stdout)
        self.assertIn("On the tips:\ncowork  sidecar b.md", result.stdout)
        self.assertIn("On the merge, cowork feat/unrelated at", result.stdout)

    def test_a_pr_with_a_difference_of_its_own_in_a_half_merged_case_is_told_so(self):
        self.server.commit({"markers/b.md": "b\n"})
        self.one_sided()
        result = self.run_script("--pr-side", "cowork", "--cowork-head", "feat/one-sided")
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("The two messages differ, so this PR may add a difference of its own", result.stdout)
        self.assertNotIn("Rerun this job once", result.stdout)
        self.assertIn("On the tips:\ncowork  sidecar b.md", result.stdout)
        self.assertIn("cowork x.md sidecar b.md", result.stdout)

    def test_a_case_broken_on_the_tip_compares_by_its_message_not_its_line_or_process(self):
        tip = self.cowork.commit({"src/main/other.test.ts": "FACTORY_SIDECAR_CHECKOUT BROKEN AT 10\n"})
        self.cowork.branch("feat/moves-lines", self.cowork.commit({"src/main/other.test.ts": "FACTORY_SIDECAR_CHECKOUT BROKEN AT 12\n"}))
        self.cowork.git("reset", "-q", "--hard", tip)
        result = self.run_script("--pr-side", "cowork", "--cowork-head", "feat/moves-lines")
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("or factory-m0 is already broken on this case. Both runs fail with the same message.", result.stdout)

    def test_a_failing_case_is_matched_on_the_tips_by_its_file_too(self):
        # Both files have a case of one name. Only other.test.ts fails on the tips.
        broken = "FACTORY_SIDECAR_CHECKOUT BROKEN AT 10\n"
        tip = self.cowork.commit({"src/main/other.test.ts": broken})
        self.cowork.branch("feat/breaks-one", self.cowork.commit({"src/shared/factory-contract.test.ts": broken}))
        self.cowork.git("reset", "-q", "--hard", tip)
        result = self.run_script("--pr-side", "cowork", "--cowork-head", "feat/breaks-one")
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("ERROR: Paired case failed: suite > markers match\nsrc/shared/factory-contract.test.ts", result.stdout)
        self.assertIn("tips: suite > markers match\nsrc/main/other.test.ts", result.stdout)
        self.assertEqual(result.stdout.count("ERROR: "), 2)

    def test_a_pr_that_changes_nothing_reads_the_tips_as_the_merge(self):
        self.server.commit({"markers/b.md": "b\n"})
        result = self.run_script("--pr-side", "cowork", "--cowork-head", self.cowork_root)
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("Also fails on the two factory-m0 tips", result.stdout)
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
        self.assertIn("and a pass doesn't show that the merge works", result.stdout)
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
        code, output = self.in_process("prepare", "--workspace", str(self.workspace), "--cowork-url", self.cowork.url,
                                       "--server-url", self.server.url + "-missing", "--pr-side", "cowork",
                                       "--cowork-head", self.cowork_root, "--pair-branch", "feat/x")
        self.assertEqual(code, 2, output)
        self.assertIn("Could not look up feat/x", output)

    def test_a_dropped_connection_is_tried_again(self):
        # Each network call fails once: the lookup, each fetch, and each checkout.
        failed = Path(self.directory.name, "failed")
        stub = self.stub("git", f"""
            import os, sys
            from pathlib import Path
            call = " ".join(sys.argv[1:])
            failed = Path({str(failed)!r})
            seen = failed.read_text().splitlines() if failed.exists() else []
            if any(word in sys.argv for word in ("ls-remote", "fetch", "checkout")) and call not in seen:
                failed.write_text("\\n".join([*seen, call]))
                sys.exit("connection reset")
            os.environ["PATH"] = os.environ["PATH"].split(os.pathsep, 1)[1]
            os.execvp("git", ["git", *sys.argv[1:]])
        """)
        with mock.patch.dict(os.environ, {"PATH": f"{stub}{os.pathsep}{os.environ['PATH']}"}):
            code, output = self.in_process("prepare", "--workspace", str(self.workspace), *self.urls(),
                                           "--pr-side", "cowork", "--cowork-head", self.cowork_root, "--pair-branch", "feat/x")
        self.assertEqual(code, 0, output)
        calls = failed.read_text()
        for word in ("ls-remote", "fetch", "checkout"):
            self.assertIn(word, calls)

    def test_a_branch_name_alone_pairs_with_the_other_sides_branch(self):
        self.one_sided()
        self.server.branch("feat/one-sided", self.server.commit({"markers/x.md": "x\n"}))
        self.server.git("reset", "-q", "--hard", self.server_root)
        result = self.run_script("--pr-side", "cowork", "--cowork-head", "feat/one-sided")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(self.state()["sides"]["cowork-server"]["head_ref"], "feat/one-sided")
        result = self.run_script("--pr-side", "cowork", "--cowork-head", "feat/one-sided", "--server-head", "none")
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)

    def test_the_merge_keeps_the_tip_as_its_first_parent(self):
        self.cowork.branch("feat/behind", self.cowork.commit({"notes.txt": "two\n"}))
        self.cowork.git("reset", "-q", "--hard", self.cowork_root)
        tip = self.cowork.commit({"other.txt": "moved\n"})
        self.run_script("--pr-side", "cowork", "--cowork-head", "feat/behind")
        side = self.state()["sides"]["cowork"]
        parents = subprocess.run(["git", "-C", str(self.workspace / "cowork"), "rev-parse", f"{side['tested']}^1", f"{side['tested']}^2"],
                                 check=True, capture_output=True, text=True).stdout.split()
        self.assertEqual(parents, [tip, side["head"]])

    def test_a_second_test_runs_the_recorded_commits_again(self):
        self.one_sided()
        prepared = self.command("prepare", "--workspace", str(self.workspace), *self.urls(), "--pr-side", "cowork",
                                "--cowork-head", "feat/one-sided")
        self.assertEqual(prepared.returncode, 0, prepared.stdout + prepared.stderr)
        for _ in range(2):
            result = self.command("test", "--workspace", str(self.workspace), *self.fake_tests())
            self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
            self.assertIn("2 paired cases failed and 0 skipped, of 2.", result.stdout)

    def test_a_prepare_that_refuses_leaves_nothing_for_test_to_read(self):
        prepare = ["prepare", "--workspace", str(self.workspace), *self.urls(), "--pr-side", "cowork", "--cowork-head"]
        self.assertEqual(self.command(*prepare, self.cowork_root).returncode, 0)
        self.cowork.branch("feat/conflict", self.cowork.commit({"notes.txt": "branch\n"}))
        self.cowork.git("reset", "-q", "--hard", self.cowork_root)
        self.cowork.commit({"notes.txt": "tip\n"})
        self.assertEqual(self.command(*prepare, "feat/conflict").returncode, 2)
        result = self.command("test", "--workspace", str(self.workspace), *self.fake_tests())
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertIn("run prepare first", result.stdout)

    def test_cowork_servers_job_steps_run_in_its_own_folder(self):
        # The two commands in cowork-server's dev-build-deploy.yml, which runs this script from Cowork's factory-m0.
        self.server.branch("feat/server", self.server.commit({"markers/s.md": "s\n"}))
        head = self.server.git("rev-parse", "feat/server")
        self.server.git("reset", "-q", "--hard", self.server_root)
        prepared = self.command("prepare", "--pr-side", "cowork-server", "--server-head", head, "--pair-branch", "feat/server",
                                *self.urls(), cwd=self.workspace)
        self.assertEqual(prepared.returncode, 0, prepared.stdout + prepared.stderr)
        result = self.command("test", *self.fake_tests(), cwd=self.workspace)
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("cowork  sidecar s.md", result.stdout)

    def test_a_run_never_touches_a_folder_it_did_not_make(self):
        # A cowork-server checkout, whose Python package is the folder cowork/.
        checkout = Path(self.directory.name, "checkout")
        package = checkout / "cowork" / "schemas.py"
        package.parent.mkdir(parents=True)
        package.write_text("my edit\n")
        result = self.command("run", "--workspace", str(checkout), *self.urls(), *self.fake_tests(), "--pr-side", "cowork-server",
                              "--server-head", "factory-m0")
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertIn("isn't empty, and this script didn't make it", result.stdout)
        self.assertEqual([path.name for path in checkout.rglob("*")], ["cowork", "schemas.py"])
        self.assertEqual(package.read_text(), "my edit\n")

    def test_a_run_never_touches_a_developers_own_clones(self):
        # Two clones from the URLs the script uses. The sidecar's comes second, so Cowork's folder must stay absent too.
        clones = Path(self.directory.name, "clones")
        clones.mkdir()
        for folder, url in (("cowork-server", self.server.url), ("cowork", self.cowork.url)):
            subprocess.run(["git", "clone", "-q", url, str(clones / folder)], check=True, capture_output=True)
            (clones / folder / "notes.txt").write_text("my edit\n")
            (clones / folder / "draft.md").write_text("my new file\n")
            before = sorted(path.relative_to(clones) for path in clones.rglob("*") if ".git" not in path.parts)
            result = self.command("run", "--workspace", str(clones), *self.urls(), *self.fake_tests(), "--pr-side", "cowork",
                                  "--cowork-head", "factory-m0")
            self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
            self.assertEqual(sorted(path.relative_to(clones) for path in clones.rglob("*") if ".git" not in path.parts), before)
            self.assertEqual((clones / folder / "notes.txt").read_text(), "my edit\n")
            branch = subprocess.run(["git", "-C", str(clones / folder), "branch", "--show-current"], check=True,
                                    capture_output=True, text=True).stdout.strip()
            self.assertEqual(branch, "factory-m0")

    def test_a_run_names_its_folder(self):
        result = self.command("run", *self.urls(), *self.fake_tests(), "--pr-side", "cowork", "--cowork-head", "factory-m0",
                              cwd=self.workspace)
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertIn("the following arguments are required: --workspace", result.stderr)
        self.assertEqual(list(self.workspace.iterdir()), [])

    def test_a_workspace_from_an_earlier_run_starts_clean_and_keeps_its_installs(self):
        self.assertEqual(self.run_script("--pr-side", "cowork", "--cowork-head", "factory-m0").returncode, 0)
        cowork, server = self.workspace / "cowork", self.workspace / "cowork-server"
        for folder in (cowork / "markers", cowork / "node_modules", server / ".venv-make-test"):
            folder.mkdir()
            (folder / "left.md").write_text("left\n")
        # The last run's report must not stand in for one this run never wrote.
        self.cowork.branch("feat/silent", self.cowork.commit({"NOREPORT": "\n"}))
        self.cowork.git("reset", "-q", "--hard", self.cowork_root)
        result = self.run_script("--pr-side", "cowork", "--cowork-head", "feat/silent")
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertIn("The test run wrote no readable report", result.stdout)
        self.assertFalse((cowork / "markers").exists())
        self.assertTrue((cowork / "node_modules" / "left.md").exists())
        self.assertTrue((server / ".venv-make-test" / "left.md").exists())

    def test_a_workspace_that_clones_another_url_is_refused(self):
        self.assertEqual(self.run_script("--pr-side", "cowork", "--cowork-head", "factory-m0").returncode, 0)
        result = self.run_script("--pr-side", "cowork", "--cowork-head", "factory-m0", "--server-url", self.cowork.url)
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertIn(f"clones {self.server.url}, not {self.cowork.url}", result.stdout)

    def test_a_developers_git_settings_change_nothing(self):
        # insteadOf rewrites the URL git reports, and color.ui colors what grep prints.
        root = Path(self.directory.name).as_uri()
        settings = {"GIT_CONFIG_COUNT": "2", "GIT_CONFIG_KEY_0": f"url.{root}/.insteadOf", "GIT_CONFIG_VALUE_0": "short:",
                    "GIT_CONFIG_KEY_1": "color.ui", "GIT_CONFIG_VALUE_1": "always"}
        for _ in range(2):
            result = self.command("run", "--workspace", str(self.workspace), "--cowork-url", "short:cowork-origin",
                                  "--server-url", "short:server-origin", *self.fake_tests(), "--pr-side", "cowork",
                                  "--cowork-head", "factory-m0", **settings)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertIn("2 of 2 paired cases passed", result.stdout)

    def test_the_sidecars_packages_are_installed_before_each_test_run(self):
        # The stand-ins record each call, its folder and the uv environment it was given.
        log = Path(self.directory.name, "calls")
        record = f"""
            import os, sys
            from pathlib import Path
            with open({str(log)!r}, "a") as calls:
                print(Path(sys.argv[0]).name, *sys.argv[1:], "in", Path.cwd().name, os.environ.get("UV_PROJECT_ENVIRONMENT"), file=calls)
            if sys.argv[1] == "ci":
                Path("node_modules").mkdir(exist_ok=True)
        """
        path = os.pathsep.join([str(self.stub("npm", record)), str(self.stub("uv", record)), os.environ["PATH"]])
        self.runner.write_text(
            f"import os\nprint('tests', os.environ['UV_PROJECT_ENVIRONMENT'], file=open({str(log)!r}, 'a'))\n" + FAKE_RUNNER
        )
        self.one_sided()
        result = self.command("run", "--workspace", str(self.workspace), *self.urls(),
                              "--test-command", f"{sys.executable} {self.runner}", "--pr-side", "cowork",
                              "--cowork-head", "feat/one-sided", PATH=path, UV_PROJECT_ENVIRONMENT="/my/own/.venv")
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        environment = self.workspace.resolve() / "cowork-server" / ".venv-make-test"
        sync = f"uv sync --locked --inexact --compile-bytecode in cowork-server {environment}"
        self.assertEqual(log.read_text().splitlines(), [
            "npm ci --ignore-scripts in cowork /my/own/.venv", sync, f"tests {environment}", sync, f"tests {environment}",
        ])

    def test_a_failed_sidecar_install_stops_the_job_before_any_case(self):
        path = os.pathsep.join([str(self.stub("npm", "from pathlib import Path; Path('node_modules').mkdir(exist_ok=True)")),
                                str(self.stub("uv", "raise SystemExit(1)")), os.environ["PATH"]])
        result = self.command("run", "--workspace", str(self.workspace), *self.urls(), "--pr-side", "cowork",
                              "--test-command", f"{sys.executable} {self.runner}", "--cowork-head", "factory-m0", PATH=path)
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertIn("uv sync --locked --inexact --compile-bytecode failed", result.stdout)
        self.assertNotIn("Running 2 paired test files", result.stdout)

    def test_a_commit_with_no_paired_file_is_refused(self):
        self.cowork.branch("feat/none", self.cowork.commit({
            "src/shared/factory-contract.test.ts": "nothing\n", "src/main/other.test.ts": "nothing\n",
        }))
        result = self.run_script("--pr-side", "cowork", "--cowork-head", "feat/none")
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertIn("No Cowork test file reads FACTORY_SIDECAR_CHECKOUT", result.stdout)

    def test_every_kind_of_paired_test_file_runs(self):
        self.cowork.branch("feat/kinds", self.cowork.commit({
            f"src/renderer/deep/kind.test.{kind}": "FACTORY_SIDECAR_CHECKOUT\n" for kind in ("tsx", "js", "jsx")
        }))
        result = self.run_script("--pr-side", "cowork", "--cowork-head", "feat/kinds")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("5 of 5 paired cases passed", result.stdout)

    def test_a_paired_file_that_runs_no_case_fails_the_job(self):
        self.cowork.branch("feat/ignored", self.cowork.commit({"IGNORED": "src/main/other.test.ts\n"}))
        result = self.run_script("--pr-side", "cowork", "--cowork-head", "feat/ignored")
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("ERROR: Paired file ran no case: src/main/other.test.ts", result.stdout)
        self.assertIn("0 paired cases failed and 0 skipped, of 1. 1 paired files ran no case.", result.stdout)

    def test_a_tips_run_that_stops_early_is_not_read_as_passing_tips(self):
        for name, expected in (("CRASH", "exited 3 with no failed case"), ("IGNORED", "reported no case for src/main/other.test.ts")):
            with self.subTest(name):
                self.cowork.git("reset", "-q", "--hard", self.cowork_root)
                tip = self.cowork.commit({name: "src/main/other.test.ts\n"})
                self.cowork.branch("feat/fix-runner", self.cowork.commit({name: None, "markers/x.md": "x\n"}))
                self.cowork.git("reset", "-q", "--hard", tip)
                result = self.run_script("--pr-side", "cowork", "--cowork-head", "feat/fix-runner")
                self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
                self.assertIn("WARNING: The failing files could not run on the integration tips", result.stdout)
                self.assertIn(expected, result.stdout)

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

    def test_only_that_one_case_of_that_one_file_may_skip(self):
        allowed = "Claude Code on MindsHub > rejects the exited process token over loopback within fifteen seconds"
        for file, case in (("src/main/factory/launcher.test.ts", "another case"), ("src/main/other.test.ts", allowed)):
            with self.subTest(file):
                self.cowork.git("reset", "-q", "--hard", self.cowork_root)
                self.cowork.branch("feat/skip", self.cowork.commit({file: f"FACTORY_SIDECAR_CHECKOUT SKIP AS {case}\n"}))
                self.cowork.git("reset", "-q", "--hard", self.cowork_root)
                result = self.run_script("--pr-side", "cowork", "--cowork-head", "feat/skip")
                self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
                self.assertIn(f"ERROR: Paired case skipped: {case}", result.stdout)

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
        self.assertNotIn("Also fails on the two", result.stdout)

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
        self.assertIn("ERROR: Also fails on the two factory-m0 tips", result.stdout)
        self.assertIn("fails with both branches as pushed, and it also fails on", result.stdout)
        self.assertIn("With both branches as pushed, cowork feat/old as pushed at", result.stdout)
        self.assertNotIn("on the merge", result.stdout.lower())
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
        self.assertIn("::error title=Also fails on the two factory-m0 tips%3A suite > markers match::", result.stdout)
        self.assertIn("%0AOn the tips:%0A", result.stdout)
        self.assertIn("#### Also fails on the two factory-m0 tips", summary.read_text())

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
