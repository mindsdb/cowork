import { beforeEach, describe, expect, it, vi } from 'vitest';
import { inputScreen } from '../../../tests/helpers/claudeScreens';
import { promptDigest } from '../../shared/claude-submit-text';
import { readScreenVerdict, type ScreenSnapshot } from './claude-screen';
import { createRedirectCounter } from './redirects';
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
  const typingContext = vi.fn<(id: string) => Record<string, unknown>>(() => ({ asked_since_prompt: false, recent_prompts: [] }));
  /* The agents a relaunch left waiting at their prompt, as the sidecar leaves
     one whose relaunch says no prompt follows. It refuses to preview them. */
  const idle = new Set<string>();
  const processes = new Map<string, { info: HostedAgentInfo; relaunched: boolean; resumeSeq: number }>();
  for (const who of [agent, coordinator]) {
    if (!who) continue;
    signals.set(who.session_id, { ...who });
    processes.set(who.session_id, { info: {
      running: true, sessionId: who.session_id, launchSeq: who.launch_seq, harness: 'claude_code',
    } as HostedAgentInfo, relaunched: false, resumeSeq: who.launch_seq });
  }
  const connection = { origin: 'http://127.0.0.1:26866', headers: {}, generation: 'one', storeKey: 'u/o', current: () => current };
  const confirmations: unknown[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(input.toString());
    const [, id, suffix = ''] = /\/sessions\/([^/]+)\/resume\/?(.*)/.exec(url.pathname)!;
    events.push((init?.method ?? 'GET') + ' ' + id + '/' + suffix);
    if (suffix === 'signal') return Response.json(url.searchParams.get('typing') === 'true'
      ? { ...signals.get(id), ...typingContext(id) } : signals.get(id));
    if (suffix === 'receipt') {
      const receipt = JSON.parse(String(init?.body));
      receipts.push(receipt);
      expect(receipt).toMatchObject({ launch_seq: signals.get(id)!.launch_seq, turn_seq: signals.get(id)!.turn_seq });
      const status = onReceipt(id);
      if (preview.coordinator && (id === coordinator?.session_id || id === 'new-coord') && status === 204) preview = { ...preview, revision: 'after-coord', coordinator: null };
      return new Response(null, { status });
    }
    if (suffix === 'confirm') confirmations.push(JSON.parse(String(init?.body)));
    if (suffix === 'confirm' && JSON.parse(String(init?.body)).revision !== preview.revision) return new Response(null, { status: 409 });
    if (suffix === '' && id === agent.session_id && agent.state === 'done'
      && !url.searchParams.has('missing_transcript') && url.searchParams.get('reopen') !== 'true') return new Response(null, { status: 409 });
    if (suffix === '' && idle.has(id)) return Response.json({ detail: 'not_resumable' }, { status: 409 });
    return Response.json(preview.coordinator && idle.has(preview.coordinator.session_id) ? { ...preview, coordinator: null } : preview);
  };
  const terminal = (id: string) => ({ id, inputMark: () => 0, typedSince: () => false, keyAgeMs: () => Infinity, running: () => true, write: vi.fn(async () => false) }) as unknown as TypingTerminal;
  const relaunch = vi.fn<ResumeDependencies['launcher']['relaunch']>(async (id, options) => {
    if (!options.promptFollows) idle.add(id);
    const prior = processes.get(id)!;
    processes.set(id, { ...prior, info: { ...prior.info, running: true, launchSeq: 13 }, relaunched: true, resumeSeq: 13 });
    signals.set(id, { ...signals.get(id)!, launch_seq: 13, turn_seq: 0 });
    if (id === preview.agent.session_id) preview = { ...preview, agent: { ...preview.agent, launch_seq: 13, turn_seq: 0 } };
    else if (preview.coordinator) preview = { ...preview, coordinator: { ...preview.coordinator, launch_seq: 13, turn_seq: 0 } };
    return { ok: true as const, ...(prior.info.harness === 'codex_tab' && { codexLaunchSeq: 13 }) };
  });
  const endStopped = vi.fn<ResumeDependencies['launcher']['endStopped']>(async () => 'ended');
  const deps: ResumeDependencies = {
    launcher: { resumeProcess: id => processes.get(id) ?? null, relaunch, typingTerminal: terminal, endStopped },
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
    ...resume, deps, receipts, confirmations, onReceipt, events, processes, signals, typingContext, relaunch, endStopped,
    setPreview: (newValue: ResumePreview) => { preview = newValue; },
    disconnect: () => { current = false; },
    click: () => resume.continueStoppedAgent(agent.session_id, 'v1', []),
  };
}

beforeEach(() => { vi.clearAllMocks(); });

describe("the hosted reopen's resume preview", () => {
  it("reads an Ended agent's conversation from its resume preview with reopen", async () => {
    const ended = target('ended', { state: 'done' });
    const h = harness(ended);
    expect(await h.reopenTarget('ended')).toEqual({ kind: 'target', target: ended });
    expect(h.events).toEqual(['GET ended/']);
  });

  it('reads nothing once the window lost its document, and calls that failed', async () => {
    const h = harness(target('ended', { state: 'done' }));
    h.disconnect();
    expect(await h.reopenTarget('ended')).toEqual({ kind: 'failed' });
    expect(h.events).toEqual([]);
  });

  /* A 409 is the sidecar's own answer that the writer has no preview, so
     the reopen goes on to the relaunch, whose route refuses it. Anything
     else read nothing, so the reopen can't tell whether the transcript is
     there. */
  it.each([
    ['refused', 'a 409', async () => new Response(null, { status: 409 })],
    ['failed', 'a 500', async () => new Response(null, { status: 500 })],
    ['failed', 'a lost connection', async () => { throw new TypeError('fetch failed'); }],
    ['failed', 'a body that is no preview of the writer', async () => Response.json({ revision: 'v1', agent: target('other'), coordinator: null })],
  ] as const)('reads %s from %s', async (kind, _, answer) => {
    const h = harness(target('ended', { state: 'done' }));
    const resume = createAgentResume({ ...h.deps, fetch: vi.fn<typeof fetch>(answer) });
    expect(await resume.reopenTarget('ended')).toEqual({ kind });
  });
});

describe('explicit resume from a note', () => {
  it.each([false, true])('reports whether the user reviewed the revision (%s)', async reviewed => {
    const h = harness(target('worker'));
    await h.previewStoppedAgent('worker');
    await h.continueStoppedAgent('worker', 'v1', [], undefined, reviewed);
    expect(h.confirmations).toMatchObject([{ revision: 'v1', reviewed }]);
  });

  it('confirms Replace against the stopped coordinator then launches exactly one successor with the separate start line', async () => {
    const old = target('old', { flow_agent: 'coordinator', work_item_id: null });
    const h = harness(old);
    vi.mocked(h.deps.launchContinuation).mockResolvedValue({ sessionId: 'new', launchSeq: 13, turnSeq: 0 });
    const review = await h.previewStoppedAgent('old');
    const choice = { project_id: old.project_id, ask_id: 'ask', start_line: 'User line.' };
    expect(await h.replaceCoordinator('old', 'v1', [], { ...choice, project_id: 'other' })).toMatchObject({ reason: 'stale' });
    expect(await h.replaceCoordinator('old', 'old-revision', [], choice)).toMatchObject({ reason: 'stale' });
    expect(h.events.filter(event => event.endsWith('/confirm'))).toEqual([]);
    expect(await h.replaceCoordinator('old', 'v1', [], choice)).toEqual({ ok: true });
    expect(h.confirmations).toMatchObject([{ reviewed: true }]);
    expect(h.deps.launchContinuation).toHaveBeenCalledExactlyOnceWith(expect.anything(), old, review, choice.start_line, choice);
    expect(typeStopPrompt).not.toHaveBeenCalled();
    expect(await h.replaceCoordinator('old', 'v1', [], choice)).toMatchObject({ reason: 'stale' });
  });

  it('uses a direct coordinator message as the only confirmed input in the old conversation', async () => {
    const h = harness(target('old', { flow_agent: 'coordinator', work_item_id: null }));
    await h.previewStoppedAgent('old');
    expect(await h.continueStoppedAgent('old', 'v1', [], '/compact')).toMatchObject({ reason: 'stale' });
    expect(await h.continueStoppedAgent('old', 'v1', [], 'How is Build doing?')).toEqual({ ok: true });
    expect(h.events.filter(event => event.startsWith('Enter'))).toEqual(['Enter old: How is Build doing?']);
    expect(h.deps.launchContinuation).not.toHaveBeenCalled();
  });

  it('clears a submitted coordinator prompt while its exact receipt retries in the background', async () => {
    vi.useFakeTimers();
    try {
      const h = harness(target('old', { flow_agent: 'coordinator', work_item_id: null }));
      h.onReceipt.mockReturnValue(503);
      await h.previewStoppedAgent('old');
      expect(await h.continueStoppedAgent('old', 'v1', [], 'What is blocked?')).toEqual({ ok: true });
      await vi.advanceTimersByTimeAsync(0);
      expect(h.signals.get('old')?.state).toBe('working');
      expect(h.receipts.length).toBeGreaterThan(0);
      const attempts = h.receipts.length;
      h.onReceipt.mockReturnValue(204);
      await vi.advanceTimersByTimeAsync(21_000);
      expect(h.receipts).toHaveLength(attempts + 1);
      expect(h.events.filter(event => event.startsWith('Enter'))).toEqual(['Enter old: What is blocked?']);
    } finally { vi.useRealTimers(); }
  });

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

  /* Up recalls a prompt the key log never saw, so the log can't tell what the
     line holds until a prompt hook confirms its Enter, and the screen answers
     for it once the last key had time to show. After a slash command's Enter
     the counter can't tell a picker from a prompt and leaves the line to the
     screen check, which reads the box. */
  const UP = '\x1b[A';
  const SLASH = '/review\r';
  it.each([
    ['confirmed prior Enter and dim suggestion', UP, true, '', '', true],
    ['unconfirmed prior Enter and dim suggestion', UP, false, '', '', true],
    ['unconfirmed prior Enter and visible draft', UP, false, '', 'my draft', false],
    ['confirmed prior Enter and later keystroke', UP, true, 'x', '', false],
    ['confirmed prior Enter and visible draft', UP, true, '', 'my draft', false],
    ['confirmed prior Enter and visible permission dialog', UP, true, '', 'permission', false],
    ['unconfirmed Enter after a slash command and dim suggestion', SLASH, false, '', '', true],
    ['unconfirmed Enter after a slash command and visible draft', SLASH, false, '', 'my draft', false],
  ] as const)('checks the actual Claude input before Resume on %s', async (_, before, matched, key, contents, allowed) => {
    const h = harness();
    const session = 'worker';
    const previous = 'Write the handoff note';
    const submittedAt = new Date('2026-12-13T10:58:00Z');
    let skipped = 0;
    const counter = createRedirectCounter({
      now: () => submittedAt, monotonicNow: () => skipped + performance.now(), origin: () => 'http://127.0.0.1:26866', headers: () => ({}),
      fetch: async () => Response.json({ recorded: true }), timeoutMs: 1_000,
    });
    await counter.input(session, before, { typedByCowork: false });
    await counter.input(session, previous, { typedByCowork: false });
    await counter.input(session, '\r', { typedByCowork: false });
    if (key) await counter.input(session, key, { typedByCowork: false });
    h.typingContext.mockReturnValue({ asked_since_prompt: false, recent_prompts: [{
      at: submittedAt.toISOString(), digest: promptDigest(matched ? previous : 'A different line'), queued: false, drained_at: null,
    }] });
    vi.mocked(h.deps.sleep!).mockImplementation(async ms => { skipped += ms; });
    let box = contents === 'permission' ? '' : String(contents);
    // The live 102-column Claude box drew dim words around a normal space,
    // with the cursor on the S. Only the dim attribute and the screen geometry are used.
    const screen = (): ScreenSnapshot => ({
      cols: 102, rows: [
        [], [], [], [], [], [], [{ text: '─'.repeat(85) + ' build-00000000 ─', dim: false }],
        box ? [{ text: '❯ ' + box, dim: false }] : [{ text: '❯ ', dim: false }, { text: 'Sign', dim: true },
          { text: ' ', dim: false }, { text: 'off', dim: true }],
        [{ text: '─'.repeat(102), dim: false }],
        [{ text: contents === 'permission' ? '  Esc to cancel' : '  ⏸ manual mode on · ? for shortcuts', dim: false }], [],
      ],
    });
    const verdict = readScreenVerdict(screen(), 'normal');
    expect(verdict.kind).toBe(contents === 'permission' ? 'blocked' : contents ? 'text' : 'clear');
    const write = vi.fn(async (data: string) => {
      if (data === '\r') {
        h.signals.set(session, { ...h.signals.get(session)!, turn_seq: 20, state: 'working' });
        box = '';
      } else box += data;
      return { writtenAt: new Date().toISOString() };
    });
    const terminal = {
      inputMark: () => counter.inputMark(), typedSince: (mark: number) => counter.keysSince(session, mark), keyAgeMs: () => counter.keyAgeMs(session), running: () => true,
      inputHold: async () => null, submitHeld: () => counter.submitHeld(session), editorMode: async () => 'normal' as const,
      toolPending: () => false, screen: async () => ({ kind: 'read' as const, screen: screen() }), write,
      promptInput: (context: Parameters<TypingTerminal['promptInput']>[0]) => counter.promptInput(session, { ...context, permissionMode: null }),
    };
    const typing = h.deps.launcher.typingTerminal(session)!;
    vi.spyOn(h.deps.launcher, 'typingTerminal').mockReturnValue({ ...typing, ...terminal });
    const actual = await vi.importActual<typeof import('./agent-stop')>('./agent-stop');
    vi.mocked(typeStopPrompt).mockImplementationOnce(actual.typeStopPrompt);
    await h.previewStoppedAgent(session);
    expect((await h.click()).ok).toBe(allowed);
    expect(write.mock.calls.map(([data]) => data)).toEqual(allowed ? ['Continue from your resume card.', '\r'] : []);
    expect(h.receipts).toHaveLength(allowed ? 1 : 0);
  });

  /* The box holds nothing of the user's after their key, so no unsent text stands in the way of another try. */
  it.each([['', 'terminal_busy'], ['my draft', 'unsent_text']] as const)(
    "says why it sent nothing once a key of the user's stopped its typing and the box reads %j", async (left, reason) => {
      const h = harness();
      let box = '';
      let keyed = false;
      const write = vi.fn(async () => {
        keyed = true;
        box = left;
        return { writtenAt: '2026-12-13T11:02:00Z' };
      });
      const typing = h.deps.launcher.typingTerminal('worker')!;
      vi.spyOn(h.deps.launcher, 'typingTerminal').mockReturnValue({
        ...typing, typedSince: () => keyed, inputHold: async () => null, submitHeld: () => false, editorMode: async () => 'normal',
        toolPending: () => false, promptInput: () => ({ kind: 'clear' }), screen: async () => ({ kind: 'read', screen: inputScreen(box, 80) }), write,
      });
      const actual = await vi.importActual<typeof import('./agent-stop')>('./agent-stop');
      vi.mocked(typeStopPrompt).mockImplementationOnce(actual.typeStopPrompt);
      await h.previewStoppedAgent('worker');
      expect(await h.click()).toEqual({ ok: false, reason, session_id: 'worker' });
      expect(write).toHaveBeenCalledOnce();
      expect(h.receipts).toEqual([]);
    });

  it.each([
    {},
    { asked_since_prompt: true, recent_prompts: [{ at: 'not a date' }] },
    { asked_since_prompt: false, recent_prompts: [], launch_seq: 55 },
    { asked_since_prompt: false, recent_prompts: [], turn_seq: 22 },
  ])('requires valid typing history for the confirmed launch and turn', async evidence => {
    const h = harness();
    h.typingContext.mockReturnValue(evidence);
    await h.previewStoppedAgent('worker');
    expect(await h.click()).toMatchObject({ reason: 'open_terminal' });
    expect(typeStopPrompt).not.toHaveBeenCalled();
    expect(h.receipts).toEqual([]);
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

  /* The process of a Stopped agent is gone after Cowork restarted, so Resume
     starts it again before it types. */
  function afterRestart(agent = target('worker'), coordinator: ResumeTarget | null = null) {
    const h = harness(agent, coordinator);
    for (const [id, process] of h.processes) h.processes.set(id, { ...process, info: { ...process.info, running: false } });
    return h;
  }

  it.each([
    ['a worker', target('worker')],
    ['a worker without a note', target('worker', { note: null, input: 'continue' })],
    ['an Interrupted worker', target('worker', { state: 'interrupted', note: null, input: 'continue' })],
    ['a coordinator', target('worker', { flow_agent: 'coordinator', work_item_id: null })],
  ])('starts the process of %s again after a restart, says its prompt follows, then types it once', async (_, agent) => {
    const h = afterRestart(agent);
    await h.previewStoppedAgent('worker');
    expect(await Promise.all([h.click(), h.click()])).toEqual([{ ok: true }, { ok: false, reason: 'stale' }]);
    expect(h.relaunch).toHaveBeenCalledExactlyOnceWith('worker', expect.objectContaining({ intent: 'resume', promptFollows: true }));
    expect(h.events.filter(event => event.startsWith('Enter'))).toEqual(['Enter worker: ' + agent.input]);
    expect(h.receipts).toEqual([{ launch_seq: 13, turn_seq: 1 }]);
  });

  it('starts a stopped coordinator and then its worker again after a restart, and types into each', async () => {
    const h = afterRestart(target('worker'), target('coord', { flow_agent: 'coordinator' }));
    await h.previewStoppedAgent('worker');
    expect(await h.click()).toEqual({ ok: true });
    expect(h.events.filter(event => event.startsWith('Enter') || event.endsWith('receipt'))).toEqual([
      'Enter coord: Continue from your resume card.', 'POST coord/receipt',
      'Enter worker: Continue from your resume card.', 'POST worker/receipt',
    ]);
  });

  it('types nothing after a restart once the user typed in the Terminal, says why, and lets the next click go on', async () => {
    const h = afterRestart();
    let keys = false;
    const typing = h.deps.launcher.typingTerminal;
    vi.spyOn(h.deps.launcher, 'typingTerminal').mockImplementation((id, current) => {
      const terminal = typing(id, current);
      return terminal && { ...terminal, typedSince: () => keys };
    });
    h.signals.set('worker', { ...h.signals.get('worker')!, hook_ready: false });
    vi.mocked(h.deps.sleep!).mockImplementationOnce(async () => {
      keys = true;
      h.signals.set('worker', { ...h.signals.get('worker')!, hook_ready: true });
    });
    await h.previewStoppedAgent('worker');
    expect(await h.click()).toEqual({ ok: false, reason: 'terminal_busy', session_id: 'worker' });
    expect(typeStopPrompt).not.toHaveBeenCalled();
    expect(h.receipts).toEqual([]);
    /* The box stays open on the agent, which is still Stopped, and reads its
       note again. The process now runs, so the next click only types. */
    keys = false;
    expect(await h.previewStoppedAgent('worker')).toMatchObject({ agent: { state: 'stopped', launch_seq: 13 } });
    expect(await h.click()).toEqual({ ok: true });
    expect(h.relaunch).toHaveBeenCalledOnce();
    expect(h.events.filter(event => event.startsWith('Enter'))).toHaveLength(1);
  });

  /* The worker's process starts, and its first hook reports ready after `readyAfterMs`. */
  function slowStart(readyAfterMs: number, onSleep: () => void = () => {}) {
    const h = afterRestart();
    let slept = 0;
    const start = h.relaunch.getMockImplementation()!;
    h.relaunch.mockImplementation(async (id, options) => {
      const result = await start(id, options);
      h.signals.set(id, { ...h.signals.get(id)!, hook_ready: false });
      return result;
    });
    const sleep = vi.mocked(h.deps.sleep!).getMockImplementation()!;
    vi.mocked(h.deps.sleep!).mockImplementation(async ms => {
      await sleep(ms);
      slept += ms;
      onSleep();
      if (slept >= readyAfterMs) h.signals.set('worker', { ...h.signals.get('worker')!, hook_ready: true });
    });
    return h;
  }

  it('waits past 20 seconds for the first hook of a process it started, as a long conversation reopens', async () => {
    const h = slowStart(45_000);
    await h.previewStoppedAgent('worker');
    expect(await h.click()).toEqual({ ok: true });
    expect(h.events.filter(event => event.startsWith('Enter'))).toHaveLength(1);
  });

  it('opens the Terminal when the process it started reports no hook in a minute', async () => {
    const h = slowStart(Infinity);
    await h.previewStoppedAgent('worker');
    expect(await h.click()).toEqual({ ok: false, reason: 'open_terminal', session_id: 'worker' });
    expect(typeStopPrompt).not.toHaveBeenCalled();
  });

  it('says the user typed in the Terminal when no hook came either', async () => {
    const h = slowStart(Infinity);
    const typing = h.deps.launcher.typingTerminal;
    vi.spyOn(h.deps.launcher, 'typingTerminal').mockImplementation((id, current) => {
      const terminal = typing(id, current);
      return terminal && { ...terminal, typedSince: () => true };
    });
    await h.previewStoppedAgent('worker');
    expect(await h.click()).toEqual({ ok: false, reason: 'terminal_busy', session_id: 'worker' });
  });

  it("leaves the typing to an approved plan's line when the launch takes its go", async () => {
    const h = afterRestart();
    const start = h.relaunch.getMockImplementation()!;
    h.relaunch.mockImplementation(async (id, options) => ({ ...await start(id, options), ok: true as const, heldGo: true }));
    await h.previewStoppedAgent('worker');
    expect(await h.click()).toEqual({ ok: false, reason: 'open_terminal', session_id: 'worker' });
    expect(typeStopPrompt).not.toHaveBeenCalled();
    expect(h.receipts).toEqual([]);
  });

  it('types nothing once the user stopped every agent while the process started, and lets the next click go on', async () => {
    let stop: (() => void) | null = null;
    const h = slowStart(1_000, () => { stop?.(); stop = null; });
    stop = h.cancelForStopAll;
    await h.previewStoppedAgent('worker');
    expect(await h.click()).toEqual({ ok: false, reason: 'stale' });
    expect(typeStopPrompt).not.toHaveBeenCalled();
    h.signals.set('worker', { ...h.signals.get('worker')!, hook_ready: true });
    expect(await h.previewStoppedAgent('worker')).toMatchObject({ agent: { state: 'stopped' } });
    expect(await h.click()).toEqual({ ok: true });
    expect(h.relaunch).toHaveBeenCalledOnce();
  });

  /* Stop all comes once the click's relaunch started the process. */
  function stopAllAfterStart(h: ReturnType<typeof harness>) {
    const start = h.relaunch.getMockImplementation()!;
    h.relaunch.mockImplementationOnce(async (id, options) => {
      const started = await start(id, options);
      h.cancelForStopAll();
      return started;
    });
  }

  it("ends the process a coordinator's cut-off Resume started, asking again until its screen can answer", async () => {
    const h = afterRestart(target('coord', { flow_agent: 'coordinator' }));
    stopAllAfterStart(h);
    h.endStopped.mockResolvedValueOnce('later');
    await h.previewStoppedAgent('coord');
    expect(await h.click()).toEqual({ ok: false, reason: 'stale' });
    await vi.waitFor(() => expect(h.endStopped).toHaveBeenCalledTimes(2));
    expect(h.endStopped).toHaveBeenLastCalledWith({ session_id: 'coord', launch_seq: 13 });
    expect(typeStopPrompt).not.toHaveBeenCalled();
  });

  it("leaves the process of another agent's cut-off Resume, and of a coordinator whose prompt went out before Stop all", async () => {
    const worker = afterRestart();
    stopAllAfterStart(worker);
    await worker.previewStoppedAgent('worker');
    expect(await worker.click()).toEqual({ ok: false, reason: 'stale' });
    const coordinator = afterRestart(target('coord', { flow_agent: 'coordinator' }));
    const type = vi.mocked(typeStopPrompt).getMockImplementation()!;
    vi.mocked(typeStopPrompt).mockImplementationOnce(async (...args) => {
      const typed = await type(...args);
      coordinator.cancelForStopAll();
      return typed;
    });
    await coordinator.previewStoppedAgent('coord');
    expect(await coordinator.click()).toEqual({ ok: true });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(worker.endStopped).not.toHaveBeenCalled();
    expect(coordinator.endStopped).not.toHaveBeenCalled();
  });

  it('starts neither agent once the user stopped every agent during the confirmation', async () => {
    const h = afterRestart(target('worker'), target('coord', { flow_agent: 'coordinator' }));
    await h.previewStoppedAgent('worker');
    const click = h.click();
    h.cancelForStopAll();
    expect(await click).toEqual({ ok: false, reason: 'stale' });
    expect(h.relaunch).not.toHaveBeenCalled();
  });

  it('still records the receipt of a prompt that went out before the user stopped every agent', async () => {
    const h = afterRestart();
    const type = vi.mocked(typeStopPrompt).getMockImplementation()!;
    vi.mocked(typeStopPrompt).mockImplementationOnce(async (...args) => {
      const result = await type(...args);
      h.cancelForStopAll();
      return result;
    });
    await h.previewStoppedAgent('worker');
    expect(await h.click()).toEqual({ ok: true });
    expect(h.receipts).toHaveLength(1);
  });

  it('opens a relaunched Codex terminal for manual continuation without inserting text', async () => {
    const h = harness(target('worker', { harness: 'codex_tab' }));
    const proc = h.processes.get('worker')!;
    h.processes.set('worker', { ...proc, info: { ...proc.info, harness: 'codex_tab' }, relaunched: true });
    await h.previewStoppedAgent('worker');
    expect(await h.click()).toEqual({ ok: false, reason: 'open_terminal', session_id: 'worker' });
    expect(typeStopPrompt).not.toHaveBeenCalled();
  });

  function stoppedCodex() {
    const h = harness(target('worker', { harness: 'codex_tab', hook_ready: false }));
    const info: HostedAgentInfo = { ...h.processes.get('worker')!.info, harness: 'codex_tab', running: false, resumable: true, exitCode: 1 };
    h.processes.set('worker', { info, relaunched: true, resumeSeq: 12 });
    return { h, info };
  }

  it('retries the confirmed launch even when the previous setup left an older exited terminal', async () => {
    const { h, info } = stoppedCodex();
    h.processes.set('worker', { info: { ...info, launchSeq: 11 }, relaunched: true, resumeSeq: 12 });
    await h.previewStoppedAgent('worker');
    expect(await h.click()).toEqual({ ok: false, reason: 'open_terminal', session_id: 'worker' });
    expect(h.relaunch).toHaveBeenCalledExactlyOnceWith('worker', expect.objectContaining({ seq: 12, intent: 'resume' }));
    expect(h.relaunch.mock.calls[0]![1]).not.toHaveProperty('promptFollows');
    expect(typeStopPrompt).not.toHaveBeenCalled();
  });

  it.each([
    ['an unrelated older exit', 11, false],
    ['a newer failed setup', 13, false],
    ['a newer running process', 13, true],
  ] as const)('refuses a confirmation against %s', async (_case, resumeSeq, running) => {
    const { h, info } = stoppedCodex();
    h.processes.set('worker', { info: { ...info, running, launchSeq: resumeSeq }, relaunched: true, resumeSeq });
    await h.previewStoppedAgent('worker');
    expect(await h.click()).toMatchObject({ reason: 'stale' });
    expect(h.deps.stopPrevious).not.toHaveBeenCalled();
    expect(h.relaunch).not.toHaveBeenCalled();
  });

  it.each(['before', 'after'] as const)('opens the refused Codex terminal when it exits %s registration finishes', async timing => {
    const { h, info } = stoppedCodex();
    h.relaunch.mockImplementationOnce(async () => {
      h.processes.set('worker', { info: { ...info, launchSeq: 13 }, relaunched: true, resumeSeq: 13 });
      return timing === 'before' ? { ok: false, reason: 'exited', codexLaunchSeq: 13 } : { ok: true, codexLaunchSeq: 13 };
    });
    await h.previewStoppedAgent('worker');
    expect(await h.click()).toEqual({ ok: false, reason: 'open_terminal', session_id: 'worker' });
    expect(typeStopPrompt).not.toHaveBeenCalled();
    expect(h.receipts).toEqual([]);
  });

  it.each(['old', 'new', 'disconnected', 'no spawn'] as const)('never opens the wrong Codex terminal (%s)', async scenario => {
    const { h, info } = stoppedCodex();
    h.relaunch.mockImplementationOnce(async () => {
      if (scenario === 'no spawn') return { ok: false, reason: 'files_failed' };
      const seq = scenario === 'old' ? 12 : scenario === 'new' ? 14 : 13;
      h.processes.set('worker', { info: { ...info, launchSeq: seq }, relaunched: true, resumeSeq: seq });
      if (scenario === 'disconnected') h.disconnect();
      return { ok: false, reason: 'exited', codexLaunchSeq: 13 };
    });
    await h.previewStoppedAgent('worker');
    expect(await h.click()).toMatchObject({ reason: scenario === 'old' || scenario === 'new' ? 'stale' : 'unavailable' });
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
    h.onReceipt.mockReturnValue(503);
    await h.previewStoppedAgent('worker');
    expect(await h.click()).toMatchObject({ reason: 'unavailable' });
    expect(h.events).not.toContain('Enter worker: Continue from your resume card.');
    h.onReceipt.mockReturnValue(204);
    h.setPreview({ revision: 'v2', agent, coordinator: null });
    await h.previewStoppedAgent('worker');
    expect(await h.continueStoppedAgent('worker', 'v2', [])).toEqual({ ok: true });
    expect(h.events.filter(e => e.startsWith('Enter'))).toEqual([
      'Enter coord: Continue from your resume card.', 'Enter worker: Continue from your resume card.',
    ]);
    expect(h.events.indexOf('Enter worker: Continue from your resume card.')).toBeGreaterThan(h.events.lastIndexOf('POST coord/receipt'));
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

  it('finishes an exact worker receipt after the original click times out and the row is Working', async () => {
    vi.useFakeTimers();
    try {
      const h = harness();
      h.onReceipt.mockReturnValue(503);
      await h.previewStoppedAgent('worker');
      expect(await h.click()).toMatchObject({ reason: 'unavailable' });
      const before = h.receipts.length;
      expect(h.signals.get('worker')?.state).toBe('working');
      h.onReceipt.mockReturnValue(204);
      await vi.advanceTimersByTimeAsync(21_000);
      expect(h.receipts).toHaveLength(before + 1);
      expect(h.receipts.every(receipt => JSON.stringify(receipt) === JSON.stringify(h.receipts[0]))).toBe(true);
      expect(h.events.filter(event => event.startsWith('Enter'))).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('retries a transient worker receipt on the original click so Library Send may proceed', async () => {
    const h = harness();
    h.onReceipt.mockReturnValueOnce(503);
    await h.previewStoppedAgent('worker');
    expect(await h.click()).toEqual({ ok: true });
    expect(h.receipts).toHaveLength(2);
    expect(h.receipts[0]).toEqual(h.receipts[1]);
    expect(h.events.filter(event => event.startsWith('Enter'))).toHaveLength(1);
  });

  it('requires fresh confirmation after an old coordinator receipt is permanently rejected', async () => {
    const agent = target('worker');
    const h = harness(agent, target('coord', { flow_agent: 'coordinator' }));
    h.onReceipt.mockReturnValue(503);
    await h.previewStoppedAgent('worker');
    expect(await h.click()).toMatchObject({ reason: 'unavailable' });
    h.onReceipt.mockReturnValueOnce(409).mockReturnValue(204);
    h.setPreview({ revision: 'v2', agent, coordinator: null });
    await h.previewStoppedAgent('worker');
    expect(await h.continueStoppedAgent('worker', 'v2', [])).toMatchObject({ reason: 'stale' });
    expect(h.events.filter(event => event.startsWith('Enter worker'))).toHaveLength(0);
    await h.previewStoppedAgent('worker');
    expect(await h.continueStoppedAgent('worker', 'v2', [])).toEqual({ ok: true });
    expect(h.events.filter(event => event.startsWith('Enter'))).toHaveLength(2);
  });

  it.each(['codex_engine', 'anton'] as const)('opens the %s chat after an indeterminate POST without submitting twice', async harnessName => {
    const h = harness(target('worker', { harness: harnessName }));
    vi.mocked(h.deps.deliverNonterminal).mockResolvedValue({ uncertain: true });
    await h.previewStoppedAgent('worker');
    for (let i = 0; i < 2; i++) expect(await h.click()).toEqual({ ok: false, reason: 'open_agent', session_id: 'worker' });
    expect(h.deps.deliverNonterminal).toHaveBeenCalledTimes(1);
    expect(h.receipts).toHaveLength(0);
  });

  it('carries the user-entered missing-note start lines through a coordinator-first recheck', async () => {
    const worker = target('worker', { note: null });
    const coord = target('coord', { flow_agent: 'coordinator', state: 'done', note: null });
    const h = harness(worker, coord);
    h.processes.clear();
    vi.mocked(h.deps.missingTranscript).mockResolvedValue(true);
    const launched: Array<[string, string, string | undefined]> = [];
    vi.mocked(h.deps.launchContinuation).mockImplementation(async (_connection, who, preview, line) => {
      launched.push([who.session_id, preview.revision, line]);
      const fresh = 'new-' + who.session_id;
      h.signals.set(fresh, { ...who, launch_seq: 50, turn_seq: 52, state: 'working' });
      return { sessionId: fresh, launchSeq: 50, turnSeq: 0 };
    });
    await h.previewStoppedAgent('worker');
    expect(await h.click()).toMatchObject({ reason: 'stale' });
    expect(launched).toHaveLength(0);
    expect(await h.continueStoppedAgent('worker', 'v1', [
      { session_id: 'coord', markdown: 'Review tasks' }, { session_id: 'worker', markdown: 'Finish the tests' },
    ])).toEqual({ ok: true });
    expect(launched).toEqual([['coord', 'v1', 'Review tasks'], ['worker', 'after-coord', 'Finish the tests']]);
  });

});

describe("a held plan's go typed after the start again", () => {
  it('waits for the launch the restart started, then types the line once under the turn lock', async () => {
    const h = harness();
    h.signals.set('worker', { ...h.signals.get('worker')!, launch_seq: 13, turn_seq: 0, hook_ready: false });
    const typing = h.typeWhenReady('worker', 13, 'Your plan is approved. Go on to Code.', 5_000);
    await vi.waitFor(() => expect(h.events.filter(event => event === 'GET worker/signal').length).toBeGreaterThan(0));
    expect(typeStopPrompt).not.toHaveBeenCalled();
    h.signals.set('worker', { ...h.signals.get('worker')!, hook_ready: true });
    await expect(typing).resolves.toBe(true);
    expect(h.events.filter(event => event.startsWith('Enter'))).toEqual(['Enter worker: Your plan is approved. Go on to Code.']);
  });

  it('types nothing into another launch, nor after the wait', async () => {
    const h = harness();
    h.signals.set('worker', { ...h.signals.get('worker')!, launch_seq: 14 });
    await expect(h.typeWhenReady('worker', 13, 'Go.', 5_000)).resolves.toBe(false);
    h.signals.set('worker', { ...h.signals.get('worker')!, launch_seq: 13, turn_seq: 0, hook_ready: false });
    await expect(h.typeWhenReady('worker', 13, 'Go.', 5_000)).resolves.toBe(false);
    expect(typeStopPrompt).not.toHaveBeenCalled();
  });

  it('types nothing into a launch where a turn started before its hooks reported ready, as a Chat send that settled first', async () => {
    const h = harness();
    h.signals.set('worker', { ...h.signals.get('worker')!, launch_seq: 13, turn_seq: 1, hook_ready: true });
    await expect(h.typeWhenReady('worker', 13, 'Your plan is approved. Go on to Code.', 5_000)).resolves.toBe(false);
    expect(h.typingContext).not.toHaveBeenCalled();
    expect(typeStopPrompt).not.toHaveBeenCalled();
  });

  it('types nothing once a turn started after the hooks reported ready, as a Chat send that settled before the turn lock', async () => {
    const h = harness();
    h.signals.set('worker', { ...h.signals.get('worker')!, launch_seq: 13, turn_seq: 0 });
    /* The read under the turn lock sees the turn that send started. */
    h.typingContext.mockImplementation(() => ({ asked_since_prompt: false, recent_prompts: [], turn_seq: 1 }));
    await expect(h.typeWhenReady('worker', 13, 'Your plan is approved. Go on to Code.', 5_000)).resolves.toBe(false);
    expect(h.typingContext).toHaveBeenCalledOnce();
    expect(typeStopPrompt).not.toHaveBeenCalled();
  });
});
