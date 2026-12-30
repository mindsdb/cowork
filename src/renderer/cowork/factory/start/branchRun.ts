import { BRANCH_RUN_PATH, parseBranchRunAnswer, WORK_ITEM_BRANCH_RUN_MARKER, type BranchRun } from '../../../../shared/factory-branch';
import { FactoryReadFailed, readFactoryRoute } from '../factoryRead';
import { servesFactoryApiMarker } from '../factoryVersion';
import { MalformedBody } from '../health/parseHelpers';
import { readFactoryVersion, useFactoryVersion } from '../useFactoryVersion';
import { workItemPath } from '../workItems';

/** Whether the sidecar serves the route readBranchRun reads. False until the
 * window has read its version. */
export function useBranchRunServed(): boolean {
  return servesFactoryApiMarker(useFactoryVersion().result, WORK_ITEM_BRANCH_RUN_MARKER);
}

/**
 * How far the branch step has got in each of the work item's repositories:
 * the run that goes now, or the last one. Null when the sidecar ran none since
 * it started, and when it doesn't serve the route
 * (WORK_ITEM_BRANCH_RUN_MARKER), which this then doesn't ask. A 404, as for a
 * work item that isn't the user's, and an answer out of the contract's shape
 * throw, as other Factory reads do.
 */
export async function readBranchRun(workItemId: string, signal: AbortSignal): Promise<BranchRun | null> {
  if (!servesFactoryApiMarker(await readFactoryVersion(), WORK_ITEM_BRANCH_RUN_MARKER)) return null;
  const read = await readFactoryRoute(workItemPath(BRANCH_RUN_PATH, workItemId), signal);
  if (read.kind === 'missing') throw new FactoryReadFailed('404', 404);
  const answer = parseBranchRunAnswer(read.body);
  if (!answer) throw new MalformedBody();
  return answer.run;
}
