import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostedAgentInfo } from '../../shared/factory-launch';
import type { ResumePreview, ResumeSignal, ResumeTarget } from '../../shared/factory-resume';
import { typeStopPrompt } from './agent-stop';
import { createAgentResume, type ResumeDependencies } from './agent-resume';
import type { TypingTerminal } from './launcher';
import { createTypingTurns } from './tray-send';

vi.mock('./agent-stop', async original => ({
  ...await original<typeof import('./agent-stop')>(), typeStopPrompt: vi.fn(),
}));

function target(id: string, changes: Partial<ResumeTarget> = {}): ResumeTarget {
  return {
    session_id: id, project_id: 'my-project', work_item_id: 'work', name: id, flow_agent: 'build',
    harness: 'claude_code', state: 'stopped', stopped_at: '2026-12-13T11:00:00Z', pid: null, launch_mode: 'own_login',
    conversation_empty: false, launch_seq: 12, hook_ready: true, harness_session_id: id + '-conversation', turn_seq: 19,
    input: 'Continue from your resume card.', note: {
      page_id: id + '-note', version: 3, markdown: 'reviewed next step', written_at: '2026-12-13T10:59:00Z',
      writer_kind: 'session', writer_name: id, changed_since_stop: false,
    }, ...changes,
  };
}

function harness(agent = target('worker'), coordinator: ResumeTarget | null = null) {
  let current = true;
  let at = 0;
  let preview: ResumePreview = { revision: 'v1', agent, coordinator };
  const events: string[] = [];
  const receipts: unknown[] = [];
  const onReceipt = vi.fn<(id: string) => number>(() => 204);
  const signals = new Map<string, ResumeSignal>();
  const processes = new Map<string, { info: HostedAgentInfo; relaunched: boolean }>();
  for (const who of [agent, coordinator]) {
    if (!who) continue;
    signals.set(who.session_id, { ...who });
    processes.set(who.session_id, { info: {
      running: true, sessionId: who.session_id, launchSeq: who.launch_seq, harness: 'claude_code',
    } as HostedAgentInfo, relaunched: false });
  }
  const connection = { origin: 'http://127.0.0.1:26866', headers: {}, generation: 'one', storeKey: 'u/o', current: () => current };
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(input.toString());
    const [, id, suffix = ''] = /\/sessions\/([^/]+)\/resume\/?(.*)/.exec(url.pathname)!;
    events.push((init?.method ?? 'GET') + ' ' + id + '/' + suffix);
    if (suffix === 'signal') return Response.json(signals.get(id));
    if (suffix === 'receipt') {
      const receipt = JSON.parse(String(init?.body));
      receipts.push(receipt);
      expect(receipt).toMatchObject({ launch_seq: signals.get(id)!.launch_seq, turn_seq: signals.get(id)!.turn_seq });
      const status = onReceipt(id);
      if ((id === coordinator?.session_id || id === 'new-coord') && status === 204) preview = { ...preview, revision: 'after-coord', coordinator: null };
      return new Response(null, { status });
    }
    if (suffix === 'confirm' && JSON.parse(String(init?.body)).revision !== preview.revision) return new Response(null, { status: 409 });
    if (suffix === '' && id === agent.session_id && agent.state === 'done' && !url.searchParams.has('missing_transcript')) return new Response(null, { status: 409 });
    return Response.json(preview);
  };
  const terminal = (id: string) => ({ id, inputMark: () => 0, typedSince: () => false, running: () => true, write: vi.fn(async () => false) }) as unknown as TypingTerminal;
  const relaunch = vi.fn(async (id: string) => {
    const prior = processes.get(id)!;
    processes.set(id, { ...prior, info: { ...prior.info, running: true, launchSeq: 13 }, relaunched: true });
    signals.set(id, { ...signals.get(id)!, launch_seq: 13, turn_seq: 0 });
    if (id === preview.agent.session_id) preview = { ...preview, agent: { ...preview.agent, launch_seq: 13, turn_seq: 0 } };
    else if (preview.coordinator) preview = { ...preview, coordinator: { ...preview.coordinator, launch_seq: 13, turn_seq: 0 } };
    return { ok: true as const };
  });
  const deps: ResumeDependencies = {
    launcher: { resumeProcess: id => processes.get(id) ?? null, relaunch, typingTerminal: terminal },
    connect: () => connection, fetch: fetcher, turns: createTypingTurns(), missingTranscript: vi.fn(async () => false), stopPrevious: vi.fn(async () => true),
    deliverNonterminal: vi.fn(async () => ({})), launchContinuation: vi.fn(async () => null),
    now: () => at, sleep: vi.fn(async ms => { at += ms; }),
  };
  vi.mocked(typeStopPrompt).mockImplementation(async (term, _harness, text) => {
    const id = (term as unknown as { id: string }).id;
    events.push('Enter ' + id + ': ' + text);
    signals.set(id, { ...signals.get(id)!, turn_seq: signals.get(id)!.turn_seq + 1, state: 'working' });
    return { kind: 'entered', writtenAt: '2026-12-13T11:02:00Z' };
  });
  const resume = createAgentResume(deps);
  return {
    ...resume, deps, receipts, onReceipt, events, processes, signals, relaunch,
    setPreview: (newValue: ResumePreview) => { preview = newValue; },
    disconnect: () => { current = false; },
    click: () => resume.continueStoppedAgent(agent.session_id, 'v1', []),
  };
}

beforeEach(() => { vi.clearAllMocks(); });

describe('explicit resume from a note', () => {
  it('reads a preview silently and submits just the fixed input to the live conversation', async () => {
    const h = harness();
    expect(await h.previewStoppedAgent('worker')).toMatchObject({ agent: { note: { markdown: 'reviewed next step' } } });
    expect(h.events).toEqual(['GET worker/']);
    expect(await h.click()).toEqual({ ok: true });
    expect(h.relaunch).not.toHaveBeenCalled();
    expect(h.events.filter(event => event.startsWith('Enter'))).toEqual(['Enter worker: Continue from your resume card.']);
    expect(h.events.at(-1)).toBe('POST worker/receipt');
    expect(await h.click()).toMatchObject({ reason: 'stale' });
  });

  it.each(['stopped', 'interrupted'] as const)('continues a %s row without a note using the sidecar’s fixed input', async state => {
    const h = harness(target('worker', { state, note: null, input: 'continue' }));
    await h.previewStoppedAgent('worker');
    expect(await h.click()).toEqual({ ok: true });
    expect(h.events).toContain('Enter worker: continue');
  });

  it('records the coordinator’s new turn before the worker receives any input, including concurrent clicks', async () => {
    const h = harness(target('worker'), target('coord', { flow_agent: 'coordinator' }));
    await h.previewStoppedAgent('worker');
    const results = await Promise.all([h.click(), h.click()]);
    expect(results).toEqual([{ ok: true }, { ok: false, reason: 'stale' }]);
    expect(h.events.filter(e => e.startsWith('Enter') || e.endsWith('receipt'))).toEqual([
      'Enter coord: Continue from your resume card.', 'POST coord/receipt',
      'Enter worker: Continue from your resume card.', 'POST worker/receipt',
    ]);
  });

  it('sends nothing after an edited preview or document change', async () => {
    const h = harness();
    await h.previewStoppedAgent('worker');
    h.setPreview({ revision: 'v2', agent: target('worker'), coordinator: null });
    expect(await h.click()).toMatchObject({ reason: 'stale' });
    h.disconnect();
    expect(await h.click()).toMatchObject({ reason: 'stale' });
    expect(typeStopPrompt).not.toHaveBeenCalled();
  });

  it('keeps the confirmation silent until a new Claude launch reports its first hook', async () => {
    const h = harness();
    const proc = h.processes.get('worker')!;
    h.processes.set('worker', { ...proc, info: { ...proc.info, running: false } });
    h.signals.set('worker', { ...h.signals.get('worker')!, hook_ready: false });
    vi.mocked(h.deps.sleep!).mockImplementationOnce(async () => {
      expect(typeStopPrompt).not.toHaveBeenCalled();
      h.signals.set('worker', { ...h.signals.get('worker')!, hook_ready: true });
    });
    await h.previewStoppedAgent('worker');
    expect(await h.click()).toEqual({ ok: true });
    expect(h.deps.stopPrevious).toHaveBeenCalledOnce();
    expect(h.relaunch).toHaveBeenCalledOnce();
  });

  it('opens a relaunched Codex terminal for manual continuation without inserting text', async () => {
    const h = harness(target('worker', { harness: 'codex_tab' }));
    const proc = h.processes.get('worker')!;
    h.processes.set('worker', { info: { ...proc.info, harness: 'codex_tab' }, relaunched: true });
    await h.previewStoppedAgent('worker');
    expect(await h.click()).toEqual({ ok: false, reason: 'open_terminal', session_id: 'worker' });
    expect(typeStopPrompt).not.toHaveBeenCalled();
  });

  it('refuses a click once manual input advanced the turn or when the old process could still write', async () => {
    const h = harness();
    await h.previewStoppedAgent('worker');
    const seen = h.signals.get('worker')!;
    h.signals.set('worker', { ...seen, turn_seq: seen.turn_seq + 1 });
    expect(await h.click()).toMatchObject({ reason: 'stale' });
    h.signals.set('worker', seen);
    const proc = h.processes.get('worker')!;
    h.processes.set('worker', { ...proc, info: { ...proc.info, running: false } });
    vi.mocked(h.deps.stopPrevious).mockResolvedValue(false);
    expect(await h.click()).toMatchObject({ reason: 'unavailable' });
    expect(h.relaunch).not.toHaveBeenCalled();
    expect(typeStopPrompt).not.toHaveBeenCalled();
  });
  it('refuses a newer note that arrives while waiting for the first hook', async () => {
    const agent = target('worker');
    const h = harness(agent);
    h.signals.set('worker', { ...agent, hook_ready: false });
    vi.mocked(h.deps.sleep!).mockImplementationOnce(async () => {
      h.setPreview({ revision: 'v2', agent: { ...agent, note: { ...agent.note!, version: 4 } }, coordinator: null });
      h.signals.set('worker', { ...agent, hook_ready: true });
    });
    await h.previewStoppedAgent('worker');
    expect(await h.click()).toMatchObject({ ok: false });
    expect(typeStopPrompt).not.toHaveBeenCalled();
  });

  it('requires positive evidence at preview and confirmation when the old row was ended as transcript_missing', async () => {
    const h = harness(target('worker', { state: 'done' }));
    h.processes.delete('worker');
    expect(await h.previewStoppedAgent('worker')).toBeNull();
    vi.mocked(h.deps.missingTranscript).mockResolvedValue(true);
    expect(await h.previewStoppedAgent('worker')).toMatchObject({ agent: { replacement: true } });
    vi.mocked(h.deps.missingTranscript).mockResolvedValue(false);
    expect(await h.click()).toMatchObject({ reason: 'stale' });
    expect(h.deps.launchContinuation).not.toHaveBeenCalled();
  });

  it('acknowledges a fresh coordinator before spending the worker’s updated replacement revision', async () => {
    const h = harness(target('worker'), target('coord', { flow_agent: 'coordinator', state: 'done' }));
    h.processes.clear();
    vi.mocked(h.deps.missingTranscript).mockResolvedValue(true);
    vi.mocked(h.deps.launchContinuation).mockImplementation(async (_connection, who, preview) => {
      const fresh = 'new-' + who.session_id;
      h.events.push('launch ' + fresh + ' ' + preview.revision);
      expect(preview.agent.replacement).toBe(true);
      h.signals.set(fresh, { ...who, launch_seq: 50, turn_seq: 52, state: 'working' });
      return { sessionId: fresh, launchSeq: 50, turnSeq: 0 };
    });
    await h.previewStoppedAgent('worker');
    expect(await h.click()).toEqual({ ok: true });
    expect(h.events.filter(e => e.startsWith('launch ') || e.endsWith('receipt'))).toEqual([
      'launch new-coord v1', 'POST new-coord/receipt', 'launch new-worker after-coord', 'POST new-worker/receipt',
    ]);
    expect(typeStopPrompt).not.toHaveBeenCalled();
  });

  it('requires the coordinator’s outstanding receipt before a refreshed worker-only preview can type', async () => {
    const agent = target('worker');
    const h = harness(agent, target('coord', { flow_agent: 'coordinator' }));
    h.onReceipt.mockReturnValueOnce(503);
    await h.previewStoppedAgent('worker');
    expect(await h.click()).toMatchObject({ reason: 'unavailable' });
    expect(h.events).not.toContain('Enter worker: Continue from your resume card.');
    h.setPreview({ revision: 'v2', agent, coordinator: null });
    await h.previewStoppedAgent('worker');
    expect(await h.continueStoppedAgent('worker', 'v2', [])).toEqual({ ok: true });
    expect(h.events.filter(e => e.startsWith('Enter') || e.endsWith('receipt'))).toEqual([
      'Enter coord: Continue from your resume card.', 'POST coord/receipt', 'POST coord/receipt',
      'Enter worker: Continue from your resume card.', 'POST worker/receipt',
    ]);
  });

  it.each(['codex_engine', 'anton'] as const)('receipts the observed %s turn after its native dispatch', async harnessName => {
    const agent = target('worker', { harness: harnessName });
    const h = harness(agent);
    vi.mocked(h.deps.deliverNonterminal).mockImplementation(async () => {
      h.signals.set('worker', { ...agent, turn_seq: 20 });
      return harnessName === 'anton' ? { nativeTurnId: 'native-run' } : {};
    });
    await h.previewStoppedAgent('worker');
    expect(await h.click()).toEqual({ ok: true });
    expect(h.receipts).toEqual([{ launch_seq: 12, turn_seq: 20, ...(harnessName === 'anton' && { native_turn_id: 'native-run' }) }]);
    expect(typeStopPrompt).not.toHaveBeenCalled();
  });

});
