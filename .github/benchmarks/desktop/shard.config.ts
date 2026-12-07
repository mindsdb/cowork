// Loaded only by the two partial runs. The merge loads the original config
// and applies all original per-file/global thresholds to the complete result.
import base from './vitest.config';

export default {
  ...base,
  test: {
    ...base.test,
    coverage: { ...base.test.coverage, cleanOnRerun: false, thresholds: undefined, reporter: [] },
  },
};
