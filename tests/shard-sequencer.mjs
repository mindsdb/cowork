/* Splits the suite into `--shard` parts of about equal recorded time, so the
   CI shards finish together. Vitest's own split counts files, and the files
   range from a tenth of a second to minutes.

   Each test file goes to one shard with all its projects' runs, by
   assignShards in scripts/unit-shards.mjs over the seconds recorded in
   tests/unit-durations.json (`npm run test:durations` refreshes them). Every
   shard computes the same split from the same files, so each file runs in
   exactly one shard; the merge job checks that with
   `node scripts/unit-shards.mjs check`. Order within a run stays Vitest's own. */
import { relative } from 'node:path';
import { BaseSequencer } from 'vitest/node';
import { assignShards, readRecordedDurations } from '../scripts/unit-shards.mjs';

export default class DurationSequencer extends BaseSequencer {
  async shard(specs) {
    const { index, count } = this.ctx.config.shard;
    const pathOf = (spec) => relative(this.ctx.config.root, spec.moduleId).split('\\').join('/');
    const runs = new Map();
    for (const spec of specs) runs.set(pathOf(spec), (runs.get(pathOf(spec)) ?? 0) + 1);
    const files = [...runs].map(([path, count]) => ({ path, runs: count }));
    const shardOf = assignShards(files, readRecordedDurations(), count);
    return specs.filter((spec) => shardOf.get(pathOf(spec)) === index - 1);
  }
}
