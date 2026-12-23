// Where the live harness keeps its run folders, its built tools and the app's dev home.
// Nothing here is committed: run folders, clips and tool binaries go under the system's temp folder.
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';

/** Every run folder (pages, the terminal fixture, recordings) lives under this root. */
export const RUN_ROOT = process.env.HARNESS_RUN_ROOT || join(tmpdir(), 'cowork-voice-runs');
/** The harness's tools, built from tools/*.swift by run-set.sh. */
export const HANDS_BIN = process.env.HARNESS_HANDS || join(RUN_ROOT, 'bin', 'hands');
export const SPACE_BIN = process.env.HARNESS_SPACE || join(RUN_ROOT, 'bin', 'space');
/** The dev app's home (COWORK_DEV_HOME) the harness launches with: its per-call logs are read for attention rows. */
export const COWORK_HOME = process.env.COWORK_DEV_HOME || join(homedir(), '.cowork-dev-voice-evals');
