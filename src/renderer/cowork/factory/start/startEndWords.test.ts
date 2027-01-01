import { describe, expect, it } from 'vitest';
import type { BranchRefusal } from '../../../../shared/factory-branch';
import { LAUNCH_REFUSAL_CODES, type LaunchRefusal } from '../../../../shared/factory-launch';
import type { QueuedStartHold } from '../../../../shared/factory-queued-start';
import { sharedTranslator } from '../../../lib/i18n';
import type { StartEnd } from './handoffStart';
import { endAsksForStart, endRetriesOnCard, queueHoldLine, startEndLine } from './startEndWords';
import type { HeldBy } from './startRecord';

const line = (end: StartEnd) => startEndLine(end, 'Build', 'claude_code', sharedTranslator('factory'));
const held = (by: HeldBy): StartEnd => ({ kind: 'held', held: by });
const refused = (refusal: LaunchRefusal): StartEnd => ({ kind: 'refused', refusal });
const branch = (refusal: BranchRefusal) => refused({ code: 'branch_refused', refusal });
const repo = (state: 'free' | 'taken' | 'checked_out' | 'diverged' | 'missing', name: string) => ({ resource_id: name, repo: name, state, git: null });

describe('the words of a start that ended without its agent', () => {
  it.each<[HeldBy, string]>([
    [{ by: 'repositories', status: 'remote' }, 'Clone'],
    [{ by: 'repositories', status: 'failed' }, 'project'],
    [{ by: 'checks', checks: [{ code: 'claude_version_unread', level: 'warning', detail: { reason: 'timed_out' } }] }, 'Claude Code'],
    [{ by: 'skills', gate: 'refused' }, 'A skill that Build uses keeps it from starting. Open Details to fix it.'],
    [{ by: 'skills', gate: 'warned' }, 'A skill that Build uses has a warning. Open Details to review it.'],
    [{ by: 'skills', gate: 'changed' }, 'The skill warnings changed. Review the updated warnings before starting again.'],
    [{ by: 'gate', hold: 'shell' }, 'This version of Cowork can’t start Build on this harness.'],
    [{ by: 'gate', hold: 'folder_unread' }, 'Cowork couldn’t read what Build needs to start. Try again.'],
    [{ by: 'gate', hold: 'holder_busy' }, 'Another agent is working in this branch’s folder. Start when it’s idle.'],
    [{ by: 'gate', hold: 'settings_unknown' }, 'Build didn\'t start: '],
    [{ by: 'read_failed' }, 'Cowork couldn’t read what Build needs to start. Try again.'],
    [{ by: 'not_sent' }, 'Couldn’t start this agent. Try again.'],
    [{ by: 'answer_refused' }, 'Couldn’t start this agent. Try again.'],
    [{ by: 'answer_refused', why: 'sign_in' }, 'Sign in'],
    [{ by: 'answer_refused', why: 'cost_records' }, 'couldn’t record the model and cost'],
    [{ by: 'answer_refused', why: 'go_changed' }, 'changed'],
    [{ by: 'answer_refused', why: 'worktree' }, 'worktree'],
    [{ by: 'answer_refused', why: 'start_line' }, 'start line'],
    [{ by: 'reopened' }, 'This work item’s repositories changed. Click Start to start Build on them.'],
    [{ by: 'removed' }, 'This work item’s repositories changed. Click Retry to start Build on them.'],
    [{ by: 'repositories', status: 'unselected' }, 'Select a repository for this work item first.'],
  ])('says why it held on %j', (by, words) => {
    expect(line(held(by))).toContain(words);
  });

  it.each<[HeldBy, string]>([
    [{ by: 'gate', hold: 'holder_busy' }, 'Another agent is working in this branch’s folder. Build starts when it’s idle.'],
    [{ by: 'gate', hold: 'folder_unread' }, 'Cowork couldn’t read what Build needs to start. It tries again by itself.'],
    [{ by: 'read_failed' }, 'Cowork couldn’t read what Build needs to start. It tries again by itself.'],
    [{ by: 'not_sent' }, 'Build hasn’t started yet. Cowork tries again by itself.'],
  ])('asks nothing of the person on %j while the sender tries again', (by, words) => {
    const waiting: StartEnd = { kind: 'held', held: by, again: true };
    expect(line(waiting)).toBe(words);
    expect(endAsksForStart(waiting)).toBe(true);
  });

  /* One refusal of each code. The record's type holds every code, so a new one fails the type check here. */
  const REFUSALS: Record<LaunchRefusal['code'], LaunchRefusal> = {
    setup_failed: { code: 'setup_failed', output: '', timedOut: true },
    start_answer_refused: { code: 'start_answer_refused', reason: 'ask_changed' },
    mindshub_unavailable: { code: 'mindshub_unavailable', reason: 'MindsHub is off for this organization.' },
    branch_refused: { code: 'branch_refused', refusal: { error: 'unavailable' } },
    anton_too_old: { code: 'anton_too_old', problem: 'not_installed', required: '1.2.0' },
    anton_port_name_not_supported: { code: 'anton_port_name_not_supported', port: 'WEB PORT' },
    row_pending: { code: 'row_pending', sessionId: 's1' },
    not_main_frame: { code: 'not_main_frame' },
    launch_running: { code: 'launch_running' },
    checks: { code: 'checks', checks: [{ code: 'claude_version_unread', level: 'warning', detail: { reason: 'timed_out' } }] },
    go_refused: { code: 'go_refused', go: 'go_changed' },
    go_unanswered: { code: 'go_unanswered' },
    anton_start_unconfirmed: { code: 'anton_start_unconfirmed' },
    sidecar_outdated: { code: 'sidecar_outdated' },
    launch_failed: { code: 'launch_failed', reason: 'spawn_failed' },
    spawn_checks: { code: 'spawn_checks', checks: [] },
    extra_folder_unavailable: { code: 'extra_folder_unavailable', folder: '/work/shared' },
    library_folder_overlaps_config: { code: 'library_folder_overlaps_config', overlap: { configFolder: '/Users/alex/.claude', libraryFolder: '/Users/alex' } },
    skill_unavailable: { code: 'skill_unavailable', skill: { name: 'deploy', layer: 'team', source: 'northwind/skills' } },
    worktree_busy: { code: 'worktree_busy' },
  };

  it.each(LAUNCH_REFUSAL_CODES)('says why %s started nothing, in one sentence with no code in it', code => {
    const words = line(refused(REFUSALS[code as LaunchRefusal['code']]));
    expect(words).toMatch(/^[A-Z].+/);
    expect(words).not.toMatch(/[{}]|\b[a-z]+_[a-z]|launch\.|undefined/);
  });

  it.each<[BranchRefusal, string]>([
    [{ error: 'branch_taken', repositories: [repo('free', 'app'), repo('taken', 'docs')] }, 'docs already has a branch that takes this name. Edit the name in Details.'],
    [{ error: 'branch_checked_out', repositories: [repo('checked_out', 'app')] }, 'app has the PR’s branch checked out. Switch it to another branch first.'],
    [{ error: 'branch_diverged', repositories: [repo('diverged', 'app')] }, 'Your branch in app has commits the PR doesn’t. Push them or remove them first.'],
    [{ error: 'repository_missing', repositories: [repo('missing', 'app')] }, 'app is no longer in this project'],
    [{ error: 'git_failed', failures: [{ resource_id: 'r1', repo: 'mindsdb/docs', git: 'fatal' }] }, 'Cowork couldn’t make the branch in docs.'],
    [{ error: 'git_failed', failures: [{ resource_id: 'r1', repo: 'docs', git: 'a' }, { resource_id: 'r2', repo: 'app', git: 'b' }] }, 'Cowork couldn’t make the branch in 2 repositories.'],
    [{ error: 'unavailable' }, 'Cowork couldn’t make the branch. Try again.'],
    [{ error: 'invalid_branch_name' }, 'Git can’t use this as a branch name.'],
    [{ error: 'no_repository' }, 'Add a repository to this project'],
    [{ error: 'no_repository_selected' }, 'Select a repository'],
    [{ error: 'code_worktree_unavailable' }, 'worktree'],
    [{ error: 'codex_start_line_shell' }, 'start line'],
    [{ error: 'ask_changed' }, 'changed'],
    [{ error: 'auto_declined' }, 'changed'],
  ])('says why no branch was made on %j', (refusal, words) => {
    expect(line(branch(refusal)).toLowerCase()).toContain(words.toLowerCase());
  });

  it('asks for Start, and not Retry, only where its own words do', () => {
    expect([held({ by: 'reopened' }), held({ by: 'repositories', status: 'unselected' }), branch({ error: 'no_repository_selected' }), branch({ error: 'ask_changed' }), branch({ error: 'auto_declined' }), refused(REFUSALS.start_answer_refused),
      refused(REFUSALS.go_refused), refused({ code: 'go_refused', go: 'go_auto_own_login' })].every(endAsksForStart)).toBe(true);
    expect([held({ by: 'not_sent' }), held({ by: 'removed' }), branch({ error: 'unavailable' }), refused(REFUSALS.launch_failed), refused(REFUSALS.go_unanswered)].some(endAsksForStart)).toBe(false);
  });

  it('names the card’s button Retry too, but for a launch’s refusal, which has its own there', () => {
    expect([held({ by: 'not_sent' }), held({ by: 'read_failed' }), held({ by: 'removed' }), branch({ error: 'unavailable' })].every(endRetriesOnCard)).toBe(true);
    expect([held({ by: 'reopened' }), branch({ error: 'ask_changed' }), refused(REFUSALS.launch_failed), refused(REFUSALS.start_answer_refused)].some(endRetriesOnCard)).toBe(false);
  });
});

describe('the words of a queued Start that desktop main held', () => {
  const hold = (code: QueuedStartHold['code'], fields: Partial<QueuedStartHold> = {}) =>
    queueHoldLine({ code, go: null, reason: null, checks: [], ...fields }, 'Review', 'claude_code', sharedTranslator('factory'));

  it.each(LAUNCH_REFUSAL_CODES)('says why %s held it, in one sentence with no code in it', code => {
    const words = hold(code as QueuedStartHold['code']);
    expect(words).toMatch(/^[A-Z].+/);
    expect(words).not.toMatch(/[{}]|\b[a-z]+_[a-z]|launch\.|undefined/);
  });

  it.each<[QueuedStartHold['code'], Partial<QueuedStartHold>, string]>([
    ['setup_failed', {}, 'Repository setup failed.'],
    ['checks', { checks: [{ code: 'claude_version_unread', level: 'warning', detail: { reason: 'timed_out' } }] }, 'Claude Code'],
    ['go_refused', { go: 'skill_missing' }, 'A skill that Review uses keeps it from starting. Open Details to fix it.'],
    ['branch_refused', { reason: 'unavailable' }, 'Cowork couldn’t make the branch. Try again.'],
    ['branch_refused', { reason: 'no_repository_selected' }, 'Select a repository'],
    ['branch_refused', { reason: 'invalid_branch_name' }, 'Git can’t use this as a branch name.'],
  ])("takes the words of a direct Start's refusal: %s %j", (code, fields, words) => {
    expect(hold(code, fields)).toContain(words);
  });
});
