import { describe, expect, it, vi } from 'vitest';
import type { HostedAgentInfo, LaunchResult } from '../../shared/factory-launch';
import type { ResumePreview, ResumeTarget } from '../../shared/factory-resume';
import { FACTORY_SIGNED_IN_HEADER } from '../../shared/server-launch';
import type { StopConnection } from './agent-stop';
import type { FactoryLauncher } from './launcher';
import { launchNoteContinuation } from './resume-delivery';

const connection: StopConnection = { origin: 'http://127.0.0.1:26866', headers: { 'X-Cowork-Window-Proof': 'window' },
  generation: 'local', current: () => true };
const writer: ResumeTarget = {
  session_id: 'build-1', project_id: 'project', work_item_id: 'work-item', name: 'Build', flow_agent: 'build',
  harness: 'claude_code', state: 'stopped', stopped_at: '2026-12-09T20:00:00Z', hook_ready: false, harness_session_id: null,
  launch_seq: 7, turn_seq: 8, pid: null, launch_mode: 'own_login', conversation_empty: false, replacement: true,
  input: 'Continue from your resume card.', note: { page_id: 'page', markdown: 'Reviewed work', version: 2,
    written_at: '2026-12-10T20:45:00Z', writer_kind: 'user', writer_name: 'Ada', changed_since_stop: true },
};
const coordinator: ResumeTarget = { ...writer, session_id: 'coordinator-1', flow_agent: 'coordinator',
  name: 'Coordinator', harness: 'codex_tab', replacement: undefined, state: 'done', work_item_id: null };
const preview: ResumePreview = { revision: 'version-2', agent: writer, coordinator };
const fresh: HostedAgentInfo = { sessionId: 'build-2', launchSeq: 40, harness: 'claude_code', name: 'Build',
  flowAgent: 'build', workItemId: 'work-item', cliVersion: null, model: null, effort: null, ultracode: false,
  permissionMode: null, cwd: '/workspace', commit: null, running: true, exitCode: null };
const opening = { ask_id: 'ask-new', opened_seq: 30, flow_agent: 'build', harness: 'claude_code',
  work_item_id: writer.work_item_id, work_kind: 'feature', expected_holder: writer.session_id, part_label: 'client' };

function host(result: LaunchResult = { ok: true, agent: fresh }) {
  const launch = vi.fn<FactoryLauncher['launch']>().mockResolvedValue(result);
  return { launch, launcher: { launch } as unknown as FactoryLauncher };
}
const answer = (value: unknown) => vi.fn<typeof fetch>().mockResolvedValue(Response.json(value));

describe('fresh hosted continuation from the reviewed note', () => {
  const stoppedCoordinator = { ...coordinator, state: 'stopped' as const };
  const bound = { ...preview, agent: stoppedCoordinator, coordinator: null };
  const accepted = { acknowledged_warnings: [], skill_warning_revision: null, codex_checkouts: [] };
  const replacement = { project_id: coordinator.project_id, ask_id: 'replace-1', session_id: coordinator.session_id, harness: 'codex_tab' as const,
    page_id: 'page', version: 2, accepted };
  const coordinatorOpening = (extra = {}) => answer({ ...opening, flow_agent: 'coordinator', harness: 'codex_tab', work_item_id: null,
    work_kind: null, expected_holder: null, part_label: null, ...extra });

  it('binds the replacement ask to the note version it lists and sends no start line', async () => {
    const { launcher, launch } = host({ ok: true, agent: { ...fresh, harness: 'codex_tab', flowAgent: 'coordinator', workItemId: null } });
    const request = coordinatorOpening();
    expect(await launchNoteContinuation(connection, stoppedCoordinator, launcher, bound, undefined, request, replacement))
      .toMatchObject({ sessionId: fresh.sessionId });
    expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toEqual({ revision: preview.revision, target_session_id: coordinator.session_id,
      missing_transcript: false, replacement_ask_id: 'replace-1', note_page_id: 'page', note_version: 2 });
    expect(launch).toHaveBeenCalledExactlyOnceWith(opening.ask_id, undefined,
      { harness: 'codex_tab', expectedOpenedSeq: opening.opened_seq, acknowledgedWarnings: [] }, connection.current);
  });

  it.each([
    ['another page', { note: { ...writer.note!, page_id: 'other' } }],
    ['a newer version', { note: { ...writer.note!, version: 3 } }],
    ['another session', { session_id: 'coordinator-2' }],
    ['another harness', { harness: 'claude_code' as const }],
  ])('starts nothing when the preview holds %s', async (_case, change) => {
    const { launcher, launch } = host();
    const request = coordinatorOpening();
    const agent = { ...stoppedCoordinator, ...change };
    expect(await launchNoteContinuation(connection, agent, launcher, { ...bound, agent }, undefined, request, replacement)).toBeNull();
    expect(request).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
  });

  it('starts nothing for a replacement that carries a start line', async () => {
    const { launcher, launch } = host();
    const request = coordinatorOpening();
    expect(await launchNoteContinuation(connection, stoppedCoordinator, launcher, bound, 'Typed text', request, replacement)).toBeNull();
    expect(request).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
  });

  it('answers stale on the sidecar\'s 409, as while the same Replace\'s launch is pending', async () => {
    const { launcher, launch } = host();
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ detail: 'replacement_pending' }, { status: 409 }));
    expect(await launchNoteContinuation(connection, stoppedCoordinator, launcher, bound, undefined, request, replacement))
      .toEqual({ ok: false, reason: 'stale' });
    expect(launch).not.toHaveBeenCalled();
  });

  it('launches with the accepted warnings it knows, the skill revision and the expanded checkouts', async () => {
    const warning = { code: 'codex_folder_trust_unknown' as const, level: 'warning' as const };
    const withChecks = { ...replacement, accepted: {
      acknowledged_warnings: [warning, { code: 'a_newer_shells_warning', level: 'warning' as const }, { code: 'codex_missing', level: 'refusal' as const }],
      skill_warning_revision: 'a'.repeat(64), codex_checkouts: [{ path: '~/project', base_ref: 'main', include_copy: false }] } };
    const { launcher, launch } = host({ ok: false, refusal: { code: 'checks', checks: [warning] } });
    const expand = vi.fn((checkouts: readonly { path: string; baseRef: string | null; includeCopy: boolean }[]) =>
      checkouts.map(checkout => ({ ...checkout, path: checkout.path.replace('~', '/home/ada') })));
    expect(await launchNoteContinuation(connection, stoppedCoordinator, launcher, bound, undefined, coordinatorOpening(), withChecks, expand))
      .toEqual({ ok: false, reason: 'launch_refused', refusal: { code: 'checks', checks: [warning] } });
    expect(launch).toHaveBeenCalledExactlyOnceWith(opening.ask_id, undefined, { harness: 'codex_tab', expectedOpenedSeq: opening.opened_seq,
      acknowledgedWarnings: [warning], skillWarningRevision: 'a'.repeat(64),
      codexCheckouts: [{ path: '/home/ada/project', baseRef: 'main', includeCopy: false }] }, connection.current);
  });

  it('answers open_terminal for the same Replace\'s open trust dialog without asking for another go', async () => {
    const trustSession = '3b2f6a9e-1c44-4d5e-9e8a-000000000002';
    const { launcher, launch } = host();
    expect(await launchNoteContinuation(connection, stoppedCoordinator, launcher, bound, undefined,
      coordinatorOpening({ trust_session_id: trustSession }), replacement)).toEqual({ ok: false, reason: 'open_terminal', session_id: trustSession });
    expect(await launchNoteContinuation(connection, stoppedCoordinator, launcher, bound, undefined,
      coordinatorOpening({ trust_session_id: 'invalid' }), replacement)).toBeNull();
    expect(launch).not.toHaveBeenCalled();
  });

  it('launches the writer with the exact trusted opening, current folder holder and part', async () => {
    const { launcher, launch } = host();
    const request = answer(opening);
    expect(await launchNoteContinuation(connection, writer, launcher, preview, undefined, request)).toEqual({
      sessionId: fresh.sessionId, launchSeq: fresh.launchSeq, turnSeq: 0,
    });
    expect(request).toHaveBeenCalledWith(connection.origin + '/api/v1/factory/sessions/build-1/resume/continuation',
      expect.objectContaining({ method: 'POST', redirect: 'error',
        headers: { ...connection.headers, [FACTORY_SIGNED_IN_HEADER]: '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ revision: preview.revision, target_session_id: writer.session_id, missing_transcript: true }) }));
    expect(launch).toHaveBeenCalledExactlyOnceWith(opening.ask_id, undefined, {
      harness: writer.harness, expectedOpenedSeq: opening.opened_seq,
      branchApproval: 'approved', branch: { workItemId: writer.work_item_id, workKind: 'feature', flowAgent: 'build', name: null },
      worktree: { workItemId: writer.work_item_id, flowAgent: 'build', expectedHolder: writer.session_id, partLabel: 'client' },
    }, connection.current);
  });

  it.each(['pr_fix', 'pr_review'])('requests the existing branch only for a branch-owning Review on %s', async workKind => {
    const review = { ...writer, flow_agent: 'review' as const };
    const { launcher, launch } = host();
    const request = answer({ ...opening, flow_agent: 'review', work_kind: workKind });
    await launchNoteContinuation(connection, review, launcher, { ...preview, agent: review }, undefined, request);
    expect(launch).toHaveBeenCalledTimes(1);
    const options = launch.mock.calls[0][2];
    expect(options?.branch).toEqual(workKind === 'pr_fix'
      ? { workItemId: writer.work_item_id, flowAgent: 'review', workKind, name: null } : undefined);
  });

  it('opens a completed coordinator through the reviewed writer without acquiring a writer folder', async () => {
    const { launcher, launch } = host({ ok: true, agent: { ...fresh, sessionId: 'coordinator-2', harness: 'codex_tab',
      flowAgent: 'coordinator', workItemId: null } });
    const request = answer({ ...opening, flow_agent: coordinator.flow_agent, harness: coordinator.harness,
      work_item_id: null, work_kind: null, expected_holder: null, part_label: null });
    const reviewed = { ...preview, agent: { ...writer, replacement: undefined } };
    expect(await launchNoteContinuation(connection, coordinator, launcher, reviewed, undefined, request)).toEqual({
      sessionId: 'coordinator-2', launchSeq: 40, turnSeq: 0,
    });
    expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toEqual({
      revision: preview.revision, target_session_id: coordinator.session_id, missing_transcript: false,
    });
    expect(launch).toHaveBeenCalledExactlyOnceWith(opening.ask_id, undefined, { expectedOpenedSeq: 30, harness: 'codex_tab' }, connection.current);
  });

  it('sends the explicit start line for a reviewed replacement without a note', async () => {
    const { launcher } = host();
    const noNote = { ...writer, note: null };
    const request = answer(opening);
    expect(await launchNoteContinuation(connection, noNote, launcher, { ...preview, agent: noNote }, '  User line  ', request))
      .toMatchObject({ sessionId: fresh.sessionId });
    expect(JSON.parse(String(request.mock.calls[0][1]?.body)).start_line).toBe('  User line  ');
  });

  it.each([
    { note: null }, { replacement: false }, { project_id: 'elsewhere' }, { session_id: 'outside-preview' },
    { harness: 'codex_engine' }, { harness: 'anton' }, { harness: 'codex_tab', replacement: true },
  ] satisfies Partial<ResumeTarget>[])('skips a target outside the reviewed note continuation: %j', async overrides => {
    const { launcher, launch } = host();
    const request = answer(opening);
    expect(await launchNoteContinuation(connection, { ...writer, ...overrides }, launcher, preview, undefined, request)).toBeNull();
    expect(request).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
  });

  it.each([
    { ask_id: '' }, { opened_seq: 0 }, { opened_seq: 2.5 }, { opened_seq: '30' },
    { work_item_id: 'other-item' }, { work_kind: 'unknown-kind' }, { harness: 'codex_tab' }, { flow_agent: 'debug' },
    { expected_holder: 'another-writer' }, { part_label: 4 },
  ])('refuses a malformed or mismatched opening: %j', async fields => {
    const { launcher, launch } = host();
    expect(await launchNoteContinuation(connection, writer, launcher, preview, undefined, answer({ ...opening, ...fields }))).toBeNull();
    expect(launch).not.toHaveBeenCalled();
  });

  it.each([{ value: null }, { value: [] }, { value: 'unexpected' }])('handles an incomplete answer without a launch: %j', async ({ value }) => {
    const { launcher, launch } = host();
    expect(await launchNoteContinuation(connection, writer, launcher, preview, undefined, answer(value))).toBeNull();
    expect(launch).not.toHaveBeenCalled();
  });

  it('keeps the opening unused after store changes and refusals', async () => {
    let current = false;
    const scoped = { ...connection, current: () => current };
    const { launcher, launch } = host();
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(null, { status: 409 }))
      .mockResolvedValueOnce(new Response('invalid json')).mockImplementationOnce(async () => {
        current = false;
        return Response.json(opening);
      });
    expect(await launchNoteContinuation(scoped, writer, launcher, preview, undefined, request)).toBeNull();
    expect(request).not.toHaveBeenCalled();
    current = true;
    for (let i = 0; i < 3; i++) expect(await launchNoteContinuation(scoped, writer, launcher, preview, undefined, request)).toBeNull();
    expect(request).toHaveBeenCalledTimes(3);
    expect(launch).not.toHaveBeenCalled();
  });

  it.each([
    { ok: false, refusal: { code: 'launch_running' } },
    { ok: true, agent: { ...fresh, trustStep: true } },
    { ok: true, agent: { ...fresh, launchSeq: undefined } },
    { ok: true, agent: { ...fresh, sessionId: writer.session_id } },
    { ok: true, agent: { sessionId: 'engine', harness: 'codex_engine', flowAgent: 'build', workItemId: 'work-item' } },
  ] satisfies LaunchResult[])('keeps the receipt pending when launch has not supplied a fresh hosted turn: %j', async result => {
    expect(await launchNoteContinuation(connection, writer, host(result).launcher, preview, undefined, answer(opening))).toBeNull();
  });

  it('drops an otherwise successful launch when the store changed during startup', async () => {
    let current = true;
    const { launcher, launch } = host();
    launch.mockImplementationOnce(async () => { current = false; return { ok: true, agent: fresh }; });
    expect(await launchNoteContinuation({ ...connection, current: () => current }, writer, launcher, preview, undefined, answer(opening))).toBeNull();
  });
});
