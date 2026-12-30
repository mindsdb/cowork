"""Require the assigned cases to pass on the runner that can exercise them."""

import argparse
from xml.etree import ElementTree


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("report")
    parser.add_argument("--case", action="append", default=[], help="required case title (may be repeated)")
    parser.add_argument("--all", type=int, help="minimum number of cases, all of which must pass")
    args = parser.parse_args()
    if (args.all is None and not args.case) or (args.all is not None and args.all < 1):
        parser.error("specify --case or a positive --all count")
    cases = ElementTree.parse(args.report).findall(".//testcase")
    selected = []
    for title in args.case:
        # Node reports the title alone. Vitest and Playwright add the suite
        # with their respective separators when the test belongs to a suite.
        matches = [
            case for case in cases
            if case.get("name") == title or case.get("name", "").endswith((" > " + title, " › " + title))
        ]
        if len(matches) != 1:
            raise SystemExit(f"{args.report}: expected one {title!r}, found {len(matches)}")
        selected.extend(matches)
    if args.all is not None:
        if len(cases) < args.all:
            raise SystemExit(f"{args.report}: expected at least {args.all} cases, found {len(cases)}")
        selected = cases
    for case in selected:
        if any(case.find(tag) is not None for tag in ("skipped", "failure", "error")):
            raise SystemExit(f"{args.report}: required case did not pass: {case.get('name')}")
        print(f"Passed: {case.get('name')}")


if __name__ == "__main__":
    main()
