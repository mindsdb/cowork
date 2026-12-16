import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import {
  isResumeEdits, isResumePreview, isResumeSignal, SESSION_RESUME_PATH, SESSION_RESUME_CONFIRM_PATH,
  SESSION_RESUME_RECEIPT_PATH, SESSION_RESUME_SIGNAL_PATH, SESSION_RESUME_MISSING_TRANSCRIPT_PATH,
  SESSION_RESUME_CONTINUATION_PATH, type ResumePreview,
} from './factory-resume';

const id = '9e4a6b1c-2d3e-4f50-8a61-7b8c9d0e1f23';
const conversation = '75ede942-5d41-457a-83bb-ac8ca2a5ec20';
const signal = { launch_seq: 7, turn_seq: 11, hook_ready: true, harness_session_id: conversation, state: 'stopped' } as const;
const agent = {
  ...signal, session_id: id, project_id: '81f989b8-03e1-4577-a3bf-6282bf80acf6', work_item_id: 'item',
  name: 'build agent', flow_agent: 'build', harness: 'claude_code', stopped_at: '2026-12-13T11:00:00Z',
  pid: null, claude_config_dir: null, codex_home: null, launch_mode: 'own_login', conversation_empty: false, input: 'Continue from your resume card.',
  note: { page_id: 'note', version: 1, markdown: '# Resume', written_at: '2026-12-13T10:59:00Z',
    writer_kind: 'external', writer_name: null, changed_since_stop: true },
} as const;
const preview: ResumePreview = { revision: 'a'.repeat(64), agent, coordinator: null };
const sidecar = process.env.FACTORY_SIDECAR_CHECKOUT;

describe('session resume wire contract', () => {
  it('rejects an unbound target, an invalid timestamp, a text override or duplicate edits', () => {
    expect(isResumePreview(preview, id)).toBe(true);
    expect(isResumePreview(preview, 'another-session')).toBe(false);
    expect(isResumePreview({ ...preview, agent: { ...agent, stopped_at: null } }, id)).toBe(false);
    expect(isResumePreview({ ...preview, agent: { ...agent, replacement: true } }, id)).toBe(false);
    expect(isResumePreview({ ...preview, agent: { ...agent, input: 'unreviewed' } }, id)).toBe(false);
    expect(isResumePreview({ ...preview, coordinator: agent }, id)).toBe(false);
    expect(isResumeEdits([{ session_id: id, markdown: '' }, { session_id: id, markdown: 'again' }])).toBe(false);
  });

  it("reads a Codex tab's Codex home as a string, null or absent, and rejects any other value", () => {
    const { codex_home: _, ...withoutHome } = agent;
    for (const target of [withoutHome, agent, { ...agent, harness: 'codex_tab', codex_home: '/Users/me/.codex' }]) {
      expect(isResumePreview({ ...preview, agent: target }, id)).toBe(true);
    }
    for (const codex_home of [7, false, {}]) expect(isResumePreview({ ...preview, agent: { ...agent, codex_home } }, id)).toBe(false);
  });

  it.skipIf(!sidecar)('accepts the paired sidecar models and resolves the same six routes', () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from cowork.factory import contract as c',
      'from cowork.factory.session_resume import ResumePreview, ResumeConfirm, ResumeReceipt, ResumeSignal, MissingTranscript',
      'preview, confirm, receipt, signal, missing = json.load(sys.stdin)',
      'for cls, body in [(ResumeConfirm, confirm), (ResumeReceipt, receipt), (ResumeSignal, signal), (MissingTranscript, missing)]:',
      '    assert cls.model_validate(body).model_dump(mode="json") == body',
      'targets = ResumePreview.model_validate(preview)',
      'assert set(type(targets.agent).model_fields) == set(preview["agent"])',
      'print(json.dumps([[c.SESSION_RESUME_PATH, c.SESSION_RESUME_CONFIRM_PATH, c.SESSION_RESUME_RECEIPT_PATH,',
      '    c.SESSION_RESUME_SIGNAL_PATH, c.SESSION_RESUME_MISSING_TRANSCRIPT_PATH, c.SESSION_RESUME_CONTINUATION_PATH], targets.model_dump(mode="json"), signal]))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000, input: JSON.stringify([
      preview, { revision: preview.revision, edits: [{ session_id: id, markdown: 'next' }], reviewed: true, missing_transcript: false, replacement_ask_id: null, coordinator_prompt: null },
      { launch_seq: 7, turn_seq: 12, native_turn_id: 'run' }, signal, { launch_seq: 7, harness_session_id: conversation },
    ]) });
    const [paths, parsed, parsedSignal] = JSON.parse(output);
    expect(paths).toEqual([SESSION_RESUME_PATH, SESSION_RESUME_CONFIRM_PATH, SESSION_RESUME_RECEIPT_PATH,
      SESSION_RESUME_SIGNAL_PATH, SESSION_RESUME_MISSING_TRANSCRIPT_PATH, SESSION_RESUME_CONTINUATION_PATH]);
    expect(isResumePreview(parsed, id)).toBe(true);
    expect(isResumeSignal(parsedSignal)).toBe(true);
  }, 30_000);
});
