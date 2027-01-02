import { shortWorkItemId } from '../../shared/factory-worktree';

/* The work items the canvas boards' samples draw, by ID: the sync job on
   C-Details and R13-Launch, and the flaky login test on D-NextMore. Each
   branch is named as cowork-server's branch_names.proposed_name names a
   work item's branch when no ticket names it: the prefix, `wi-` and the short
   ID, then the title's slug. */
export const SYNC_JOB_ID = '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f';
export const SYNC_JOB_BRANCH = `alex/wi-${shortWorkItemId(SYNC_JOB_ID)}-add-retry-to-the-sync-job`;
export const LOGIN_TEST_ID = '8b2d4e6f-1a3c-4e5d-8f7a-9b0c1d2e3f4a';
export const LOGIN_TEST_BRANCH = `alex/wi-${shortWorkItemId(LOGIN_TEST_ID)}-fix-the-flaky-login-test`;
