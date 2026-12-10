/* Vitest's V8 coverage, for a suite split into shards (`--shard`).

   Stock V8 coverage converts each project's raw V8 counts to Istanbul maps once,
   after every test file has run, and then merges the projects' maps in memory.
   A shard that converts its own share and lets `--merge-reports` merge the
   shards' maps reports fewer covered places than one run of the whole suite.
   The renderer and renderer-compiled projects transform the same source file
   two ways, so their maps hold different locations. Istanbul's merge credits a
   location that only one map holds with the hits of the nearest location
   around it in the other map. Many locations end at column Infinity (the end
   of the line), and a blob report writes Infinity as null, which Istanbul no
   longer reads as a location. So after the round trip that credit is gone, and
   the shards' merge misses the hits one map earns from the other.

   So a shard keeps its raw V8 counts, merged per project and environment as
   the stock provider merges them, and hands them to the blob report instead of
   a map. `--merge-reports` then feeds every shard's counts to the stock
   provider, which converts and reports them as one run would, thresholds
   included. A run without `--shard` is stock V8 coverage.

   Select it on the command line, for the shards and the merge alike:
     --coverage.provider=custom --coverage.customProviderModule=tests/shard-coverage.mjs */
import { fileURLToPath } from 'node:url';
import v8 from '@vitest/coverage-v8';

async function createProvider() {
  const { mergeProcessCovs } = await import('@bcoe/v8-coverage');
  const { V8CoverageProvider } = await import('@vitest/coverage-v8/dist/provider.js');

  class ShardCoverageProvider extends V8CoverageProvider {
    async generateCoverage(options) {
      if (!this.ctx.config.shard) return super.generateCoverage(options);
      const parts = [];
      let merged = { result: [] };
      await this.readCoverageFiles({
        onFileRead(coverage) {
          // The stock provider's merge, including its repair of a lost startOffset.
          merged = mergeProcessCovs([merged, coverage]);
          for (const result of merged.result) {
            if (!result.startOffset) {
              result.startOffset = coverage.result.find((r) => r.url === result.url)?.startOffset || 0;
            }
          }
        },
        onFinished: async (project, environment) => {
          const result = merged.result.filter((r) => this.isIncluded(fileURLToPath(r.url)));
          parts.push({ projectName: project.name, environment, coverage: { result } });
          merged = { result: [] };
        },
        onDebug: { enabled: false },
      });
      return parts;
    }

    async reportCoverage(coverage, options) {
      // A shard reports nothing: its counts go to the blob report.
      if (!this.ctx.config.shard) return super.reportCoverage(coverage, options);
      await this.cleanAfterRun();
    }

    /* Called by `--merge-reports` with each blob's coverage: the parts above. */
    async mergeReports(shards) {
      // The blobs' module graphs come back with a blank transform for each
      // module, and converting counts needs the code that ran.
      for (const project of this.ctx.projects) {
        for (const environment of Object.values(project.vite.environments)) environment.moduleGraph.invalidateAll();
      }
      await this.clean(true);
      shards.forEach((parts, index) => {
        if (!Array.isArray(parts)) {
          throw new Error('A blob report holds no shard coverage. Run each shard with --shard and this provider.');
        }
        for (const { projectName, environment, coverage } of parts) {
          this.onAfterSuiteRun({ coverage, environment, projectName, testFiles: [`shard ${index + 1}`] });
        }
      });
      const coverageMap = await this.generateCoverage({ allTestsRun: true });
      await this.reportCoverage(coverageMap, { allTestsRun: true });
    }
  }

  return new ShardCoverageProvider();
}

export default {
  startCoverage: v8.startCoverage,
  takeCoverage: v8.takeCoverage,
  stopCoverage: v8.stopCoverage,
  getProvider: createProvider,
};
