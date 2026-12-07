"""Reconcile actual shard inventories, Vitest's blob replay and serial coverage."""

import json
from pathlib import Path
import sys


def check(condition, reason):
    if not condition:
        raise ValueError(reason)


def load(folder, name):
    return json.loads((folder / name).read_text())


def inventory(reports):
    files, cases = {}, {}
    for report in reports:
        check(report['reason'] == 'passed' and report['errors'] == 0, 'test run failed or was incomplete')
        check(report['files'], 'empty test group')
        for module in report['files']:
            file = module['project'], module['file']
            check(file not in files, f'duplicate module execution {file}')
            check(module['state'] in {'passed', 'skipped'}, f'module failed or incomplete {file}')
            files[file] = module['state']
            for case in module['cases']:
                # Vitest gives separately declared parameterized cases distinct IDs
                # even when their printable names match.
                key = (*file, case['name'], case['id'])
                check(key not in cases, f'duplicate case {key}')
                check(case['state'] in {'passed', 'skipped'}, f'case failed or incomplete {key}')
                cases[key] = case['state']
    return files, cases


def coverage(folder):
    raw = load(folder, 'coverage-final.json')
    check(raw, 'empty coverage map')
    mapped = {}
    for filename, c in raw.items():
        key = Path(filename).relative_to(Path.cwd()).as_posix()
        check(c['path'] == filename and key not in mapped, f'invalid coverage file {filename}')
        locations = {}
        for feature, shape, counts in [('statement', 'statementMap', 's'), ('function', 'fnMap', 'f'), ('branch', 'branchMap', 'b')]:
            check(c[shape].keys() == c[counts].keys(), f'incomplete {feature} coverage for {key}')
            for ix, description in c[shape].items():
                if feature == 'branch':
                    points = description['locations']
                    hits = c[counts][ix]
                    check(len(points) == len(hits), f'incomplete branch data in {key}')
                else:
                    points = [description.get('loc', description)]
                    hits = [c[counts][ix]]
                for arm, (point, count) in enumerate(zip(points, hits)):
                    # Preserve structural distinctions at identical source ranges.
                    identity = (feature, json.dumps(description, sort_keys=True), arm, json.dumps(point, sort_keys=True))
                    locations.setdefault(identity, []).append(count > 0)
        mapped[key] = locations
    return mapped


def main():
    serial, one, two, merged, manifest = map(Path, sys.argv[1:])
    cohort = json.loads(manifest.read_text())
    baseline = inventory([load(serial, 'inventory.json')])
    for path, result in [('individual shards', inventory([load(one, 'inventory.json'), load(two, 'inventory.json')])),
                         ('merged blobs', inventory([load(merged, 'inventory.json')]))]:
        for kind, expected, actual in zip(('files', 'cases'), baseline, result):
            if expected != actual:
                changed = sorted((expected.items() ^ actual.items()), key=str)
                raise ValueError(f'{path} {kind}: {len(changed)} missing, changed or additional entries; first five: {changed[:5]}')
    compiled = {file for project, file in baseline[0] if project == 'renderer-compiled'}
    check(len(compiled) == 20 and compiled == set(cohort['compiled']), 'historical compiler cohort changed')
    check(all(('renderer', f) in baseline[0] for f in compiled), 'missing uncompiled copy')
    original, candidate = coverage(serial), coverage(merged)
    check(original.keys() == candidate.keys(), 'missing or additional coverage files')
    for file, original_points in original.items():
        final_points = candidate[file]
        check(original_points.keys() == final_points.keys(), f'coverage locations differ for {file}')
        for key, prior in original_points.items():
            new = final_points[key]
            check(len(prior) == len(new) and sum(new) >= sum(prior), f'coverage regression in {file}: {key}')
    print(f"Verified {len(baseline[0])} project/files, {len(baseline[1])} cases, {len(compiled)} compiler copies, "
          f"and {len(original)} source coverage maps for {cohort['merge']}.")


if __name__ == '__main__':
    main()
