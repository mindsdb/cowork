import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from xml.etree import ElementTree


class RequiredNativeResultsTest(unittest.TestCase):
    def check_report(self, cases, *arguments):
        suite = ElementTree.Element("testsuite")
        for title, outcome in cases:
            case = ElementTree.SubElement(suite, "testcase", name=title)
            if outcome:
                ElementTree.SubElement(case, outcome)
        with tempfile.TemporaryDirectory() as directory:
            report = Path(directory, "results.xml")
            ElementTree.ElementTree(suite).write(report, encoding="utf-8")
            return subprocess.run(
                [sys.executable, Path(__file__).with_name("check-native-results.py"), report, *arguments],
                capture_output=True, text=True,
            )

    def test_recognizes_each_reporters_title(self):
        cases = [("one", None), ("suite > two", None), ("suite › three", None)]
        result = self.check_report(cases, "--case", "one", "--case", "two", "--case", "three", "--all", "3")
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_missing_partial_and_ambiguous_titles_fail(self):
        for titles in ([], ["would not pass"], ["first > pass", "second › pass"]):
            with self.subTest(titles=titles):
                result = self.check_report([(name, None) for name in titles], "--case", "pass")
                self.assertIn("expected one 'pass'", result.stderr)
                self.assertNotEqual(result.returncode, 0)

    def test_present_required_case_must_pass(self):
        for outcome in ("skipped", "failure", "error"):
            with self.subTest(outcome=outcome):
                result = self.check_report([("suite › case", outcome)], "--case", "case")
                self.assertIn("required case did not pass", result.stderr)
                self.assertNotEqual(result.returncode, 0)

    def test_checking_the_entire_suite_rejects_a_missing_case_or_an_extra_skip(self):
        result = self.check_report([("one", None)], "--all", "2")
        self.assertIn("expected at least 2", result.stderr)
        self.assertNotEqual(result.returncode, 0)
        result = self.check_report([("one", None), ("other", "skipped")], "--case", "one", "--all", "2")
        self.assertIn("required case did not pass: other", result.stderr)
        self.assertNotEqual(result.returncode, 0)
