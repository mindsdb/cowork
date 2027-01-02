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
  it('binds the replacement ask and editable line to a fresh coordinator launch', async () => {
    const old = { ...coordinator, state: 'stopped' as const };
    const { launcher, launch } = host({ ok: true, agent: { ...fresh, flowAgent: 'coordinator', workItemId: null } });
    const request = answer({ ...opening, flow_agent: old.flow_agent, harness: old.harness,
      work_item_id: null, work_kind: null, expected_holder: null, part_label: null });
    expect(await launchNoteContinuation(connection, old, launcher, { ...preview, agent: old, coordinator: null }, 'My line', request,
      { ask_id: 'replace-1', project_id: old.project_id, start_line: 'My line' }))
      .toMatchObject({ sessionId: fresh.sessionId });
    expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toEqual({ revision: preview.revision,
      target_session_id: old.session_id, missing_transcript: false, replacement_ask_id: 'replace-1', start_line: 'My line' });
    expect(launch).toHaveBeenCalledExactlyOnceWith(opening.ask_id, undefined, { harness: old.harness, expectedOpenedSeq: opening.opened_seq }, connection.current);
  });

  it('surfaces a changed check for approval and launches a Codex trust step with the approved checkout', async () => {
    const old = { ...coordinator, state: 'stopped' as const };
    const approved = { ...preview, agent: old, coordinator: null };
    const warning = { code: 'codex_folder_trust_unknown' as const, level: 'warning' as const };
    const checkouts = [{ path: '/project', baseRef: 'main', includeCopy: false }];
    const replacement = { ask_id: 'replace', project_id: old.project_id, start_line: 'Start here',
      launch: { harness: 'codex_tab' as const, acknowledgedWarnings: [warning], skillWarningRevision: 'a'.repeat(64), codexCheckouts: checkouts } };
    const request = () => answer({ ...opening, flow_agent: old.flow_agent, harness: old.harness, work_item_id: null,
      work_kind: null, expected_holder: null, part_label: null });
    const { launcher, launch } = host({ ok: false, refusal: { code: 'checks', checks: [warning] } });
    expect(await launchNoteContinuation(connection, old, launcher, approved, 'Start here', request(), replacement))
      .toEqual({ ok: false, reason: 'launch_refused', refusal: { code: 'checks', checks: [warning] } });
    launch.mockResolvedValueOnce({ ok: true, agent: { ...fresh, harness: 'codex_tab', flowAgent: 'coordinator', trustStep: true } });
    expect(await launchNoteContinuation(connection, old, launcher, approved, 'Start here', request(), replacement))
      .toEqual({ ok: false, reason: 'open_terminal', session_id: fresh.sessionId });
    expect(launch).toHaveBeenLastCalledWith(opening.ask_id, undefined, { expectedOpenedSeq: opening.opened_seq, ...replacement.launch }, connection.current);
  });

  it('reopens the existing trust terminal for the same reviewed Codex replacement without asking for another go', async () => {
    const old = { ...coordinator, state: 'stopped' as const };
    const approved = { ...preview, agent: old, coordinator: null };
    const replacement = { ask_id: 'replace', project_id: old.project_id, start_line: 'Start here' };
    const trustSession = '3b2f6a9e-1c44-4d5e-9e8a-000000000002';
    const { launcher, launch } = host();
    const request = (id: string) => answer({ ...opening, flow_agent: old.flow_agent, harness: old.harness, work_item_id: null,
      work_kind: null, expected_holder: null, part_label: null, trust_session_id: id });
    expect(await launchNoteContinuation(connection, old, launcher, approved, 'Start here', request(trustSession), replacement))
      .toEqual({ ok: false, reason: 'open_terminal', session_id: trustSession });
    expect(await launchNoteContinuation(connection, old, launcher, approved, 'Start here', request('invalid'), replacement)).toBeNull();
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
