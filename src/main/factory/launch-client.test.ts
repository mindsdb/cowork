import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';

import {
  CODEX_HOME_MAX_CHARS, ENGINE_RECORDS_DELETED, EXTRA_FOLDER_MAX_CHARS, ERROR_CODE_HEADER, ERROR_FOLDER_HEADER, ERROR_SKILL_HEADER, ERROR_SKILL_LAYER_HEADER,
  ERROR_SKILL_SOURCE_HEADER, GO_CHECK_PATH, LAUNCH_EXTRA_FOLDERS_MAX, NEWEST_LAUNCH_SEQ_HEADER, PLUGIN_SKILL_FILES_MAX, NO_CLAUDE_TRUST, RELAUNCH_REFUSALS, type TrayReopenRequest, type FlowAgent, type GoCheckAnswer, type GoCheckPick, type RelaunchRequest, type ClaudeRelaunchAnswer, type CodexRelaunchAnswer,
  type RestorableTab,
} from '../../shared/factory-contract';
import type { LaunchAnswer, RelaunchNoReason, ResumeFailure, ResumeResult } from '../../shared/factory-launch';
import type { ReadyQueuedStart } from '../../shared/factory-queued-start';
import { FACTORY_SIGNED_IN_HEADER, WINDOW_PROOF_HEADER } from '../../shared/server-launch';
import { UI_LOCALE_HEADER } from '../../shared/i18n/locales';
import { WORKTREE_RECORDS_DELETED, WORKTREE_UNREACHABLE, type WorktreeOpening } from '../../shared/factory-worktree';
import {
  createLaunchClient, createQueuedStartClient, parseGoCheckAnswer, parseRelaunchAnswer, parseRestorableTabs, relaunchNoReason, reportMissingTranscript,
  sidecarTakesConfigDir, type SidecarTarget,
} from './launch-client';

const SESSION = '3b2f6a9e-1c44-4d5e-9e8a-6f0b2a1c7d55';
/* The line a held plan's go carries, which is the sidecar's to word. */
const GO_LINE = 'Your plan is approved. Go on to Code.';
const TARGET: SidecarTarget = {
  origin: 'http://127.0.0.1:47311',
  headers: { Authorization: 'Bearer bearer-token', 'X-Cowork-App-Secret': 'secret-1', [WINDOW_PROOF_HEADER]: 'proof' },
  generation: 'secret-1',
};

/* Its overrides may pair an agent with the wrong work item, which the parser
   must refuse. */
type GoCheckFields = Partial<GoCheckPick & { flow_agent: FlowAgent; work_item_id: string | null }>;

function yes(overrides: GoCheckFields = {}): GoCheckAnswer {
  return {
    session_id: SESSION,
    launch_seq: 41,
    name: 'start-12a',
    flow_agent: 'start_work',
    work_item_id: '00000012-0000-4000-8000-000000000012',
    harness: 'claude_code',
    launch_mode: 'own_login',
    model: 'claude-sonnet-5-5',
    effort: 'high',
    ultracode: false,
    mode: 'manual',
    permission_mode: null,
    start_line: 'Start work on work item 12 (small fix).',
    memory_md: '',
    auto_memory_directory: null,
    plugin_skills: [{ name: 'findings-format', markdown: '# Save your findings\n', files: [] }],
    sideload_locked: false,
    hooks_locked: false,
    extra_folders: [],
    claude_trust: NO_CLAUDE_TRUST,
    library_folders: [],
    read_folders: [],
    ...overrides,
  } as GoCheckAnswer;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function client(fetch: typeof globalThis.fetch, sidecar: () => SidecarTarget | null = () => TARGET) {
  return createLaunchClient({ fetch, sidecar, goCheckTimeoutMs: 50, callTimeoutMs: 50 });
}

const request = { ask_id: 'ask_1', session_id: SESSION, telemetry: 'cowork', harness_version: '2.1.336' } as const;

/* A 409 extra_folder_unavailable with these headers. */
function folderRefusal(headers: Record<string, string>): Response {
  return new Response(JSON.stringify({ detail: 'extra_folder_unavailable' }), {
    status: 409, headers: { 'Content-Type': 'application/json', ...headers },
  });
}

/* The folder as cowork-server's quote(folder, safe="") encodes it, and the
   headers no folder can be read from: none, broken percent-encoding, a
   relative path and a NUL. */
const ENCODED_FOLDER = '%2FUsers%2Fme%2FNotes%20%C3%A9t%C3%A9';
const DECODED_FOLDER = '/Users/me/Notes été';
const UNREADABLE_FOLDER_HEADERS: Record<string, string>[] = [
  {}, { [ERROR_FOLDER_HEADER]: '%2FUsers%E0%A4%A' }, { [ERROR_FOLDER_HEADER]: 'notes' }, { [ERROR_FOLDER_HEADER]: '%2FUsers%00x' },
];

/* A 409 skill_unavailable with these headers. */
function skillRefusal(headers: Record<string, string>): Response {
  return new Response(JSON.stringify({ detail: 'skill_unavailable' }), {
    status: 409, headers: { 'Content-Type': 'application/json', ...headers },
  });
}

/* The skill each layer's refusal names, its headers as cowork-server's
   quote(value, safe="") encodes them (a team source's name outside
   Latin-1 included), and the headers no skill can be read from: none, as
   from a sidecar that predates them, broken percent-encoding, a name that
   is no plugin skill name, a layer the contract doesn't list, and a team
   skill with no source, a blank one or one with a NUL. */
const NAMED_SKILLS = [
  [{ [ERROR_SKILL_HEADER]: 'kickoff-ticket', [ERROR_SKILL_LAYER_HEADER]: 'yours' }, { name: 'kickoff-ticket', layer: 'yours' }],
  [{ [ERROR_SKILL_HEADER]: 'start-work', [ERROR_SKILL_LAYER_HEADER]: 'managed' }, { name: 'start-work', layer: 'managed' }],
  [
    { [ERROR_SKILL_HEADER]: 'kickoff-ticket', [ERROR_SKILL_LAYER_HEADER]: 'team', [ERROR_SKILL_SOURCE_HEADER]: '%C3%89quipe%20plateforme%20%E2%9C%93' },
    { name: 'kickoff-ticket', layer: 'team', source: 'Équipe plateforme ✓' },
  ],
] as const;
const UNREADABLE_SKILL_HEADERS: Record<string, string>[] = [
  {},
  { [ERROR_SKILL_HEADER]: 'kickoff-ticket' },
  { [ERROR_SKILL_LAYER_HEADER]: 'yours' },
  { [ERROR_SKILL_HEADER]: 'kickoff%E0%A4%A', [ERROR_SKILL_LAYER_HEADER]: 'yours' },
  { [ERROR_SKILL_HEADER]: '..%2Fescape', [ERROR_SKILL_LAYER_HEADER]: 'yours' },
  { [ERROR_SKILL_HEADER]: 'Kickoff-Ticket', [ERROR_SKILL_LAYER_HEADER]: 'yours' },
  { [ERROR_SKILL_HEADER]: 'kickoff-ticket', [ERROR_SKILL_LAYER_HEADER]: 'built_in' },
  { [ERROR_SKILL_HEADER]: 'kickoff-ticket', [ERROR_SKILL_LAYER_HEADER]: 'team' },
  { [ERROR_SKILL_HEADER]: 'kickoff-ticket', [ERROR_SKILL_LAYER_HEADER]: 'team', [ERROR_SKILL_SOURCE_HEADER]: '%20' },
  { [ERROR_SKILL_HEADER]: 'kickoff-ticket', [ERROR_SKILL_LAYER_HEADER]: 'team', [ERROR_SKILL_SOURCE_HEADER]: 'Platform%00x' },
  { [ERROR_SKILL_HEADER]: 'kickoff-ticket', [ERROR_SKILL_LAYER_HEADER]: 'team', [ERROR_SKILL_SOURCE_HEADER]: '%E0%A4%A' },
];

describe('the go check', () => {
  it('reads all 65 pinned skills before returning the go, with Claude-only plugin namespaces', async () => {
    const skills = Array.from({ length: 65 }, (_, i) => ({ name: 'helper-' + i, markdown: '# Helper ' + i, files: [] }));
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(json(200, yes({ plugin_skills: skills.slice(0, 32), plugin_skills_next: 32 })))
      .mockResolvedValueOnce(json(200, { skills: skills.slice(32, 64), next: 64 }))
      .mockResolvedValueOnce(json(200, { skills: skills.slice(64), next: null }));
    const result = await client(fetch).goCheck(request);
    expect(result).toMatchObject({ ok: true, answer: { plugin_skills: skills } });
    for (const [index, offset] of [32, 64].entries()) {
      const [url, init] = fetch.mock.calls[index + 1];
      expect(String(url)).toBe(`${TARGET.origin}/api/v1/factory/sessions/${SESSION}/skill-files?offset=${offset}&namespace_requires=true`);
      expect(init).toMatchObject({ redirect: 'error', headers: TARGET.headers });
    }
  });

  it.each([
    { skills: [{ name: 'helper', markdown: '# ok' }], next: 1 },
    { skills: [{ name: 'findings-format', markdown: '# duplicate' }], next: null },
    { skills: [], next: null },
  ])('refuses the whole launch when a later page is inconsistent', async page => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(json(200, yes({ plugin_skills_next: 1 })))
      .mockResolvedValueOnce(json(200, page));
    expect(await client(fetch).goCheck(request)).toMatchObject({ ok: false, no: { kind: 'unanswered' } });
  });

  it('discards a continuation from a sidecar generation different from the launch', async () => {
    let target = TARGET;
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(json(200, yes({ plugin_skills_next: 1 })))
      .mockImplementationOnce(async () => {
        target = { ...TARGET, generation: 'restarted' };
        return json(200, { skills: [{ name: 'helper', markdown: '# Helper', files: [] }], next: null });
      });
    expect(await client(fetch, () => target).goCheck(request)).toMatchObject({ ok: false, no: { kind: 'unanswered' } });
  });

  it.each(['skill_cycle', 'skill_missing'] as const)('keeps the %s slug and chain from a 409 response', async detail => {
    const chain = ['build', 'shared', 'build'];
    const fetch = vi.fn(async () => new Response(JSON.stringify({ detail }), { status: 409, headers: {
      [ERROR_SKILL_HEADER]: 'build', 'X-MindsHub-Error-Skill-Chain': encodeURIComponent(JSON.stringify(chain)),
    } }));
    expect(await client(fetch).goCheck(request)).toMatchObject({ ok: false, no: { code: detail, slug: 'build', chain } });
  });

  it('answers yes for a well-formed answer from the same sidecar run', async () => {
    const fetch = vi.fn(async () => json(200, yes()));
    const result = await client(fetch).goCheck(request);
    expect(result).toEqual({ ok: true, answer: yes(), target: TARGET });
  });

  it('matches the selected harness and its launch mode on the trusted response', async () => {
    const engineAnswer = yes({ harness: 'codex_engine', launch_mode: null });
    const c = client(vi.fn(async () => json(200, engineAnswer)));
    expect(await c.goCheck({ ...request, harness: 'codex_engine' })).toMatchObject({ ok: true, answer: engineAnswer });
    expect(await c.goCheck(request)).toMatchObject({ ok: false, no: { kind: 'unanswered' } });
    const old = { ...yes(), launch_mode: undefined };
    expect(parseGoCheckAnswer(old, SESSION)?.launch_mode).toBe('own_login');
    const hosted = yes({ launch_mode: 'mindshub', project_id: 'p1' });
    expect(parseGoCheckAnswer(hosted, SESSION, 'claude_code')).toEqual(hosted);
    expect(parseGoCheckAnswer({ ...engineAnswer, launch_mode: 'mindshub', project_id: 'p1' }, SESSION, 'codex_engine')).toBeNull();
    expect(parseGoCheckAnswer(yes(), SESSION, 'codex_engine')).toBeNull();
    expect(parseGoCheckAnswer({ ...engineAnswer, launch_mode: 'own_login' }, SESSION, 'codex_engine')).toBeNull();
  });

  it("takes a sub-session's launch facts exactly with a sub-session, on a go and a relaunch", () => {
    const facts = { parent_session_id: 'p1', fork_of: HARNESS_ID, fork_config_dir: '/Users/me/.claude-work', parent_folders: ['/w/parent'], may_write: true };
    const read = (sub_session: unknown, flow_agent = 'sub_session') => [
      parseGoCheckAnswer({ ...yes(), flow_agent, sub_session }, SESSION), parseRelaunchAnswer({ ...relaunched(), flow_agent, sub_session }, SESSION),
    ];
    for (const answer of read(facts)) expect(answer?.sub_session).toEqual(facts);
    for (const answer of read({ ...facts, fork_of: null, fork_config_dir: null, parent_folders: [], may_write: false })) expect(answer).not.toBeNull();
    for (const answer of read(undefined, 'build')) expect(answer).not.toHaveProperty('sub_session');
    for (const wrong of [
      undefined, null, { ...facts, parent_session_id: '' }, { ...facts, fork_of: 'last' }, { ...facts, fork_config_dir: 'relative' },
      { ...facts, parent_folders: ['relative'] }, { ...facts, parent_folders: undefined }, { ...facts, may_write: 'yes' },
    ]) expect(read(wrong)).toEqual([null, null]);
    expect(read(facts, 'build')).toEqual([null, null]);
  });

  it.each([false, true])('keeps the hooks lock %s of a go and a relaunch', (hooks_locked) => {
    expect(parseGoCheckAnswer({ ...yes(), hooks_locked }, SESSION)).toMatchObject({ hooks_locked });
    expect(parseRelaunchAnswer({ ...relaunched(), hooks_locked }, SESSION)).toMatchObject({ hooks_locked });
  });

  it.each([false, true])('preserves the server-managed plugin key %s across checks, go, and relaunch', async enabled => {
    const field = { factory_plugin_enabled: enabled };
    const locks = { sideload_locked: false, project_folder: false, ...field };
    expect(await client(vi.fn(async () => json(200, locks))).sideload('project')).toEqual(locks);
    expect(parseGoCheckAnswer({ ...yes(), ...field }, SESSION)).toMatchObject(field);
    expect(parseRelaunchAnswer({ ...relaunched(), ...field }, SESSION)).toMatchObject(field);
  });

  it('sends the bearer token and the app secret, the body, and refuses redirects', async () => {
    const fetch = vi.fn(async () => json(200, yes()));
    await client(fetch).goCheck(request);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${TARGET.origin}${GO_CHECK_PATH}`);
    expect(init.method).toBe('POST');
    expect(init.redirect).toBe('error');
    expect(init.headers).toMatchObject(TARGET.headers);
    expect(JSON.parse(String(init.body))).toEqual(request);
  });

  /* An Anton agent's first turn runs inside the go, so the sidecar has only
     this header to say which language it answers in. */
  it("names the app's language to the sidecar, and sends no language it wasn't given", async () => {
    const fetch = vi.fn(async () => json(200, yes()));
    await client(fetch).goCheck(request, 'pt-BR');
    await client(fetch).goCheck(request, null);
    await client(fetch).goCheck(request);
    const headers = fetch.mock.calls.map((call) => (call as unknown as [string, RequestInit])[1].headers as Record<string, string>);
    expect(headers[0]).toEqual({ 'Content-Type': 'application/json', ...TARGET.headers, 'X-Cowork-Skill-Paging': '1', [UI_LOCALE_HEADER]: 'pt-BR' });
    expect(UI_LOCALE_HEADER).toBe('X-Cowork-UI-Locale');
    for (const sent of headers.slice(1)) expect(sent).toEqual({ 'Content-Type': 'application/json', ...TARGET.headers, 'X-Cowork-Skill-Paging': '1' });
  });

  it('asks nothing of a sidecar that is not protected or whose child exited', async () => {
    const fetch = vi.fn();
    const result = await client(fetch, () => null).goCheck(request);
    expect(result).toEqual({ ok: false, no: { kind: 'sidecar_untrusted' } });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    [404, 'go_not_found'],
    [409, 'go_used'],
    [409, 'go_auto_own_login'],
    [409, 'go_auto_skips_asks'],
    [409, 'mindshub_cost_records_pending'],
    [409, 'go_unsupported'],
    /* Another agent is working in one of the engine's in-place folders. */
    [409, 'folder_busy'],
    /* The coordinator's: its project is gone, or it already runs. */
    [404, 'project_not_found'],
    [409, 'coordinator_running'],
    [409, 'anton_git_source_unwritable'],
    /* The catalog of team skill sources can't be read. */
    [409, 'team_sources_unreadable'],
  ] as const)('reads a %i %s as that refusal', async (status, code) => {
    const result = await client(vi.fn(async () => json(status, { detail: code }))).goCheck(request);
    expect(result).toEqual({ ok: false, no: { kind: 'refused', code } });
  });

  it('reads the folder a 409 extra_folder_unavailable names in its percent-encoded header, and none from a header it cannot read', async () => {
    const refused = (headers: Record<string, string>) => client(vi.fn(async () => folderRefusal(headers))).goCheck(request);
    expect(await refused({ [ERROR_FOLDER_HEADER]: ENCODED_FOLDER }))
      .toEqual({ ok: false, no: { kind: 'refused', code: 'extra_folder_unavailable', folder: DECODED_FOLDER } });
    for (const headers of UNREADABLE_FOLDER_HEADERS) {
      expect(await refused(headers)).toEqual({ ok: false, no: { kind: 'refused', code: 'extra_folder_unavailable', folder: null } });
    }
  });

  it('reads the skill and layer a 409 skill_unavailable names in its percent-encoded headers, and none from headers it cannot read', async () => {
    const refused = (headers: Record<string, string>) => client(vi.fn(async () => skillRefusal(headers))).goCheck(request);
    for (const [headers, skill] of NAMED_SKILLS) {
      expect(await refused(headers)).toEqual({ ok: false, no: { kind: 'refused', code: 'skill_unavailable', skill } });
    }
    for (const headers of UNREADABLE_SKILL_HEADERS) {
      expect(await refused(headers)).toEqual({ ok: false, no: { kind: 'refused', code: 'skill_unavailable', skill: null } });
    }
  });

  it('reads a 409 whose detail the contract names nowhere as a no', async () => {
    const result = await client(vi.fn(async () => json(409, { detail: 'coordinator_busy' }))).goCheck(request);
    expect(result).toEqual({ ok: false, no: { kind: 'unavailable', reason: 'status', status: 409 } });
  });

  it('reads a 403 app_secret_required as its own no', async () => {
    const result = await client(vi.fn(async () => json(403, { detail: 'app_secret_required' }))).goCheck(request);
    expect(result).toEqual({ ok: false, no: { kind: 'app_secret_required' } });
  });

  it('reads a 404 from a sidecar without the route as a no', async () => {
    const result = await client(vi.fn(async () => json(404, { detail: 'Not Found' }))).goCheck(request);
    expect(result).toEqual({ ok: false, no: { kind: 'unavailable', reason: 'status', status: 404 } });
  });

  it('reads any other 403 as a no', async () => {
    const result = await client(vi.fn(async () => json(403, { detail: 'window_proof_required' }))).goCheck(request);
    expect(result).toEqual({ ok: false, no: { kind: 'unavailable', reason: 'status', status: 403 } });
  });

  it('reads a 5xx as unanswered, since the yes may have been written', async () => {
    const result = await client(vi.fn(async () => json(500, { detail: 'boom' }))).goCheck(request);
    expect(result).toEqual({ ok: false, no: { kind: 'unanswered', reason: 'server_error', status: 500 } });
  });

  /* The Anton go was written, and a later step failed: no recovery read can
     settle it sooner than a Retry. */
  it('reads the 503 for an Anton start the sidecar couldn’t confirm as its own no', async () => {
    const unconfirmed = await client(vi.fn(async () => json(503, { detail: 'anton_start_unconfirmed' }))).goCheck({ ...request, harness: 'anton' });
    expect(unconfirmed).toEqual({ ok: false, no: { kind: 'anton_start_unconfirmed' } });
    const other = await client(vi.fn(async () => json(503, { detail: 'go_check_late' }))).goCheck({ ...request, harness: 'anton' });
    expect(other).toEqual({ ok: false, no: { kind: 'unanswered', reason: 'server_error', status: 503 } });
  });

  it('reads a timeout as unanswered', async () => {
    const fetch = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
    }));
    const result = await client(fetch as unknown as typeof globalThis.fetch).goCheck(request);
    expect(result).toEqual({ ok: false, no: { kind: 'unanswered', reason: 'timeout', status: null } });
  });

  it('reads a refused connection as unavailable', async () => {
    const refused = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED', message: 'connect ECONNREFUSED' } });
    const result = await client(vi.fn(async () => { throw refused; })).goCheck(request);
    expect(result).toEqual({ ok: false, no: { kind: 'unavailable', reason: 'unreachable', status: null } });
  });

  it('treats a lost response after a connection was established as an indeterminate go', async () => {
    const reset = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
    const result = await client(vi.fn(async () => { throw reset; })).goCheck(request);
    expect(result).toEqual({ ok: false, no: { kind: 'unanswered', reason: 'transport', status: null } });
  });

  it('reads a redirect as unavailable', async () => {
    const redirect = Object.assign(new TypeError('fetch failed'), { cause: { message: 'unexpected redirect' } });
    const result = await client(vi.fn(async () => { throw redirect; })).goCheck(request);
    expect(result).toEqual({ ok: false, no: { kind: 'unavailable', reason: 'redirect', status: null } });
  });

  it('reads an answer it cannot parse as unanswered', async () => {
    const fetch = vi.fn(async () => new Response('not json', { status: 200 }));
    const result = await client(fetch).goCheck(request);
    expect(result).toEqual({ ok: false, no: { kind: 'unanswered', reason: 'unreadable', status: 200 } });
  });

  it('reads a yes for another session as unanswered', async () => {
    const other = yes({ session_id: '00000000-0000-4000-8000-000000000000' });
    const result = await client(vi.fn(async () => json(200, other))).goCheck(request);
    expect(result).toEqual({ ok: false, no: { kind: 'unanswered', reason: 'unreadable', status: 200 } });
  });

  /* A sidecar older than this desktop sends no Library folders field, the
     newest one it requires, which names the version mismatch; a field it
     sends wrong stays unreadable. */
  it('names a yes without a field this desktop requires a version mismatch', async () => {
    const older: Record<string, unknown> = { ...yes() };
    delete older.library_folders;
    expect(await client(vi.fn(async () => json(200, older))).goCheck(request))
      .toEqual({ ok: false, no: { kind: 'unanswered', reason: 'version_mismatch', status: 200 } });
    expect(await client(vi.fn(async () => json(200, yes({ auto_memory_directory: 'memory' })))).goCheck(request))
      .toEqual({ ok: false, no: { kind: 'unanswered', reason: 'unreadable', status: 200 } });
    expect(await client(vi.fn(async () => json(200, yes({ library_folders: ['notes'] })))).goCheck(request))
      .toEqual({ ok: false, no: { kind: 'unanswered', reason: 'unreadable', status: 200 } });
  });

  it('reads a yes as unanswered when the secret changed while the call ran', async () => {
    let target: SidecarTarget = TARGET;
    const fetch = vi.fn(async () => {
      target = { ...TARGET, generation: 'secret-2' };
      return json(200, yes());
    });
    const result = await client(fetch, () => target).goCheck(request);
    expect(result).toEqual({ ok: false, no: { kind: 'unanswered', reason: 'restarted', status: 200 } });
  });

  it('reads a yes as unanswered when the sidecar stopped while the call ran', async () => {
    let target: SidecarTarget | null = TARGET;
    const fetch = vi.fn(async () => {
      target = null;
      return json(200, yes());
    });
    const result = await client(fetch, () => target).goCheck(request);
    expect(result).toEqual({ ok: false, no: { kind: 'unanswered', reason: 'restarted', status: 200 } });
  });
});

/* Each skill's files as a go check or relaunch answer can't carry them: a
   field of the wrong type, or a list pluginSkillFilesRefusal() refuses. */
const skillWithFiles = (files: unknown) => ({ plugin_skills: [{ name: 'kickoff-ticket', markdown: '', files }] });
const BAD_SKILL_FILES: readonly (readonly [string, object])[] = [
  ['plugin skill files', skillWithFiles(null)],
  ['plugin skill files type', skillWithFiles({ path: 'references/lint.md', text: '' })],
  ['plugin skill file', skillWithFiles(['references/lint.md'])],
  ['plugin skill file path', skillWithFiles([{ path: 7, text: '' }])],
  ['plugin skill file text', skillWithFiles([{ path: 'references/lint.md', text: null }])],
  ['plugin skill file executable', skillWithFiles([{ path: 'scripts/check.sh', text: '', executable: 'yes' }])],
  ['plugin skill file executable null', skillWithFiles([{ path: 'scripts/check.sh', text: '', executable: null }])],
  ['plugin skill file path climbing out', skillWithFiles([{ path: '../escape.md', text: '' }])],
  ['plugin skill file path naming SKILL.md', skillWithFiles([{ path: 'skill.md', text: '' }])],
  ['plugin skill file paths that fold alike', skillWithFiles([{ path: 'Lint.md', text: '' }, { path: 'lint.md', text: '' }])],
  ['plugin skill file count', skillWithFiles(Array.from({ length: PLUGIN_SKILL_FILES_MAX + 1 }, (_, i) => ({ path: `f${i}.md`, text: '' })))],
];

/* A skill from a sidecar that predates `files` carries none, and a file
   from one that predates `executable` carries no bit: each reads as empty.
   A file keeps `executable` only when it is true. */
const SKILL_WITHOUT_FILES = { plugin_skills: [{ name: 'kickoff-ticket', markdown: '# Kickoff\n' }] };
const SKILL_WITH_NO_FILES = [{ name: 'kickoff-ticket', markdown: '# Kickoff\n', files: [] }];
const SKILL_WITH_SCRIPTS = skillWithFiles([
  { path: 'scripts/check.sh', text: '#!/bin/sh\n', executable: true },
  { path: 'scripts/notes.md', text: '# Notes\n', executable: false },
  { path: 'references/lint.md', text: '# Lint\n' },
]);
const SKILL_WITH_SCRIPTS_READ = [{
  name: 'kickoff-ticket', markdown: '', files: [
    { path: 'scripts/check.sh', text: '#!/bin/sh\n', executable: true },
    { path: 'scripts/notes.md', text: '# Notes\n' },
    { path: 'references/lint.md', text: '# Lint\n' },
  ],
}];

describe('parseGoCheckAnswer', () => {
  it.each([
    ['harness', { harness: 'codex_tab' }],
    ['flow_agent', { flow_agent: 'planner' }],
    ['launch_mode', { launch_mode: 'mindshub' }],
    ['launch_seq', { launch_seq: 0 }],
    ['permission_mode', { permission_mode: 'yolo' }],
    ['start_line', { start_line: 7 }],
    ['memory_md', { memory_md: null }],
    ['auto_memory_directory', { auto_memory_directory: 7 }],
    ['relative auto_memory_directory', { auto_memory_directory: 'memory' }],
    ['empty auto_memory_directory', { auto_memory_directory: '' }],
    ['auto_memory_directory with a NUL', { auto_memory_directory: '/Users/me/claude\u0000memory' }],
    ['missing auto_memory_directory', { auto_memory_directory: undefined }],
    ['ultracode', { ultracode: 'yes' }],
    ['plugin_skills', { plugin_skills: null }],
    ['plugin skill name', { plugin_skills: [{ name: '../escape', markdown: '', files: [] }] }],
    ['plugin skill markdown', { plugin_skills: [{ name: 'findings-format', markdown: 7, files: [] }] }],
    ['plugin skill twice', { plugin_skills: [{ name: 'a', markdown: '', files: [] }, { name: 'a', markdown: '', files: [] }] }],
    ['plugin skill count', { plugin_skills: Array.from({ length: 33 }, (_, i) => ({ name: `s${i}`, markdown: '', files: [] })) }],
    ['sideload_locked', { sideload_locked: 'true' }],
    ['missing sideload_locked', { sideload_locked: undefined }],
    ['hooks_locked', { hooks_locked: 'true' }],
    ['missing hooks_locked', { hooks_locked: undefined }],
    ['extra folder', { extra_folders: ['relative/notes'] }],
    ['extra folder with a NUL', { extra_folders: ['/Users/me/no\u0000tes'] }],
    ['extra folder type', { extra_folders: [7] }],
    ['extra folders', { extra_folders: null }],
    ['extra folder count', { extra_folders: Array.from({ length: 18 }, (_, i) => `/Users/me/f${i}`) }],
    ['Library folder', { library_folders: ['relative/notes'] }],
    ['Library folder with a NUL', { library_folders: ['/Users/me/no\u0000tes'] }],
    ['Library folder type', { library_folders: [7] }],
    ['Library folders', { library_folders: null }],
    ['missing library_folders', { library_folders: undefined }],
    ['plan_approved type', { plan_approved: 'yes' }],
    ['plan approval without the go’s ask-first selection', { plan_approved: true, flow_agent: 'build' }],
    ['plan approval in default mode without the go’s ask-first selection', { plan_approved: true, flow_agent: 'build', permission_mode: 'default' }],
    ['plan approval for an agent other than a Build part', { plan_approved: true, ask_first: true, flow_agent: 'review' }],
    ['plan approval in auto mode for an agent other than a Build part', { plan_approved: true, permission_mode: 'auto', flow_agent: 'review' }],
    ['read folder', { read_folders: ['relative/images'] }],
    ['read folder with a NUL', { read_folders: ['/Users/me/alpha/ima\u0000ges'] }],
    ['read folder type', { read_folders: [7] }],
    ['read folders', { read_folders: null }],
    ['read folder count', { read_folders: Array.from({ length: 5 }, (_, i) => `/Users/me/p${i}/images`) }],
  ])('refuses a bad %s', (_field, override) => {
    expect(parseGoCheckAnswer({ ...yes(), ...override }, SESSION)).toBeNull();
  });

  it('takes a Build part’s plan approval under Ask in the Inbox or in auto mode, and leaves a false one out', () => {
    const part = { ...yes(), flow_agent: 'build', ask_first: true, plan_approved: true };
    expect(parseGoCheckAnswer(part, SESSION)).toMatchObject({ ask_first: true, plan_approved: true });
    expect(parseGoCheckAnswer({ ...part, plan_approved: false }, SESSION)).not.toHaveProperty('plan_approved');
    const auto = { ...yes(), flow_agent: 'build', mode: 'auto', permission_mode: 'auto', plan_approved: true };
    const parsed = parseGoCheckAnswer(auto, SESSION);
    expect(parsed).toMatchObject({ permission_mode: 'auto', plan_approved: true });
    expect(parsed).not.toHaveProperty('ask_first');
    expect(parseGoCheckAnswer({ ...yes(), harness: 'codex_tab', launch_mode: null, model: 'gpt-6-astra', effort: 'ultra',
      flow_agent: 'build', ask_first: true, plan_approved: true }, SESSION, 'codex_tab')).toBeNull();
    expect(parseGoCheckAnswer({ ...yes(), harness: 'codex_tab', launch_mode: null, model: 'gpt-6-astra', effort: 'ultra',
      flow_agent: 'build', permission_mode: 'auto', plan_approved: true }, SESSION, 'codex_tab')).toBeNull();
  });

  it("takes every Project's Library folder on this desktop in the sidecar's order", () => {
    const listed = yes({ library_folders: ['/Users/me/notes', '/Users/me/team/notes'] });
    expect(parseGoCheckAnswer(listed, SESSION)).toEqual(listed);
    const engine = yes({ harness: 'codex_engine', launch_mode: null, model: 'gpt-6-astra', effort: 'ultra' });
    expect(parseGoCheckAnswer(engine, SESSION, 'codex_engine')?.library_folders).toEqual([]);
  });

  it.each(BAD_SKILL_FILES)('refuses a bad %s', (_field, override) => {
    expect(parseGoCheckAnswer({ ...yes(), ...override }, SESSION)).toBeNull();
  });

  it('reads a skill without files as one with none, and keeps only a true executable bit', () => {
    expect(parseGoCheckAnswer({ ...yes(), ...SKILL_WITHOUT_FILES }, SESSION)?.plugin_skills).toEqual(SKILL_WITH_NO_FILES);
    expect(parseGoCheckAnswer({ ...yes(), ...SKILL_WITH_SCRIPTS }, SESSION)?.plugin_skills).toEqual(SKILL_WITH_SCRIPTS_READ);
  });

  it("takes the Project's extra folders in their order, and reads an answer without them as none", () => {
    const listed = yes({ extra_folders: ['/Users/me/notes', '/Users/me/prompts'] });
    expect(parseGoCheckAnswer(listed, SESSION)?.extra_folders).toEqual(['/Users/me/notes', '/Users/me/prompts']);
    const older: Record<string, unknown> = { ...yes() };
    delete older.extra_folders;
    expect(parseGoCheckAnswer(older, SESSION)).toEqual(yes({ extra_folders: [] }));
  });

  /* A Project with the 16 extra folders it may save, and its own Library
     folder while Shared context is on. */
  it("takes a Project's saved extra folders and its Library folder, one more than a Project may save", () => {
    const folders = Array.from({ length: 17 }, (_, i) => `/Users/me/f${i}`);
    expect(LAUNCH_EXTRA_FOLDERS_MAX).toBe(folders.length);
    expect(parseGoCheckAnswer(yes({ extra_folders: folders }), SESSION)?.extra_folders).toEqual(folders);
    expect(parseRelaunchAnswer(relaunched({ extra_folders: folders }), SESSION)?.extra_folders).toEqual(folders);
  });

  it("takes the Project's Claude Code folder trust, reads an answer without it as none, and refuses one out of shape", () => {
    const trust = { trusted_resources: ['repo-a'], declined_resources: ['repo-b'], trusted_folders: ['/Users/me/notes'], declined_folders: ['/Users/me/scratch'] };
    expect(parseGoCheckAnswer(yes({ claude_trust: trust }), SESSION)?.claude_trust).toEqual(trust);
    const older: Record<string, unknown> = { ...yes() };
    delete older.claude_trust;
    expect(parseGoCheckAnswer(older, SESSION)?.claude_trust).toEqual(NO_CLAUDE_TRUST);
    for (const bad of [null, [], { ...trust, trusted_folders: ['notes'] }, { ...trust, declined_folders: ['/a\0b'] },
      { ...trust, trusted_resources: [''] }, { ...trust, declined_resources: 'repo-b' }]) {
      expect(parseGoCheckAnswer({ ...yes(), claude_trust: bad }, SESSION)).toBeNull();
      expect(parseRelaunchAnswer({ ...relaunched(), claude_trust: bad }, SESSION)).toBeNull();
    }
    expect(parseRelaunchAnswer(relaunched({ claude_trust: trust }), SESSION)).toEqual(relaunched({ claude_trust: trust }));
  });

  /* The sidecar leaves the field out when the list is empty. */
  it("takes the folders the agent reads, and reads an answer without them as none", () => {
    const listed = yes({ read_folders: ['/Users/me/alpha/library/images'] });
    expect(parseGoCheckAnswer(listed, SESSION)).toEqual(listed);
    const empty: Record<string, unknown> = { ...yes() };
    delete empty.read_folders;
    expect(parseGoCheckAnswer(empty, SESSION)).toEqual(yes({ read_folders: [] }));
  });

  it('takes a coordinator with no work item, and only the coordinator', () => {
    const coordinator = yes({ flow_agent: 'coordinator', work_item_id: null, name: 'coord-auth' });
    expect(parseGoCheckAnswer(coordinator, SESSION)).toEqual(coordinator);
    expect(parseGoCheckAnswer({ ...coordinator, work_item_id: '00000012-0000-4000-8000-000000000012' }, SESSION)).toBeNull();
    expect(parseGoCheckAnswer({ ...coordinator, work_item_id: undefined }, SESSION)).toBeNull();
    expect(parseGoCheckAnswer({ ...coordinator, harness: 'codex_engine', launch_mode: null }, SESSION, 'codex_engine')).toBeNull();
    for (const flowAgent of ['start_work', 'build', 'review', 'debug', 'answer', 'pr_review'] as const) {
      expect(parseGoCheckAnswer(yes({ flow_agent: flowAgent }), SESSION)?.work_item_id).toBe('00000012-0000-4000-8000-000000000012');
      expect(parseGoCheckAnswer(yes({ flow_agent: flowAgent, work_item_id: null }), SESSION)).toBeNull();
    }
  });

  it('takes the memory folder in effect, or null for none', () => {
    const folder = '/Users/me/notes/claude-memory';
    expect(parseGoCheckAnswer(yes({ auto_memory_directory: folder }), SESSION)?.auto_memory_directory).toBe(folder);
    expect(parseGoCheckAnswer(yes(), SESSION)?.auto_memory_directory).toBeNull();
  });

  it('keeps only the contract fields', () => {
    expect(parseGoCheckAnswer({ ...yes(), extra: 'x' }, SESSION)).toEqual(yes());
    const skills = [{ name: 'findings-format', markdown: '# Save', files: [{ path: 'references/lint.md', text: '# Lint', extra: 'x' }], extra: 'x' }];
    expect(parseGoCheckAnswer({ ...yes(), plugin_skills: skills }, SESSION)?.plugin_skills)
      .toEqual([{ name: 'findings-format', markdown: '# Save', files: [{ path: 'references/lint.md', text: '# Lint' }] }]);
  });

  it("keeps each skill's files in their order", () => {
    const files = [{ path: 'replaced/built-in.md', text: '# Kickoff\n' }, { path: 'references/lint.md', text: '# Lint\n' }];
    const skills = [{ name: 'kickoff-ticket', markdown: 'Follow `replaced/built-in.md`.\n', files }];
    expect(parseGoCheckAnswer({ ...yes(), plugin_skills: skills }, SESSION)?.plugin_skills).toEqual(skills);
  });
});

describe('the worktree calls', () => {
  const opening: WorktreeOpening = { ask_id: 'ask_1', opened_seq: 12, work_item_id: '00000012-0000-4000-8000-000000000012', flow_agent: 'review' };
  const holder = { held_by: 'build-12', holder_session_id: SESSION, holder_busy: false, holder_background: true, holder_state_since: '2026-12-07T15:00:00Z' };
  const preview = { ...holder, ports: { PORT: 41020 }, uncommitted: [{ repo: 'alpha-api', paths: ['src/login.ts'], more: 3 }] };

  it('reads a well-formed preview, authority and reacquisition as ok', async () => {
    const fetch = vi.fn(async () => json(200, preview));
    expect(await client(fetch).previewWorktree(opening)).toEqual({ kind: 'ok', value: preview });
    expect(fetch).toHaveBeenCalledWith(TARGET.origin + '/api/v1/factory/worktrees/preview', expect.objectContaining({ body: JSON.stringify(opening) }));
    const authority = { ...holder, authorized: false };
    expect(await client(vi.fn(async () => json(200, authority))).worktreeAuthority(SESSION)).toEqual({ kind: 'ok', value: authority });
    const reacquire = vi.fn(async () => json(200, { acquired: true }));
    expect(await client(reacquire).reacquireWorktree(SESSION, null)).toEqual({ kind: 'ok', value: true });
    expect(reacquire).toHaveBeenCalledWith(TARGET.origin + '/api/v1/factory/worktrees/reacquire', expect.objectContaining({
      body: JSON.stringify({ session_id: SESSION, expected_holder_session_id: null }),
    }));
  });

  it('reads the Held 409, a 404 and a 422 as refusals with their detail', async () => {
    const held = { error: 'worktree_held', held_by: 'build-12', holder_session_id: SESSION };
    expect(await client(vi.fn(async () => json(409, held))).previewWorktree(opening))
      .toEqual({ kind: 'refused', status: 409, error: 'worktree_held', detail: 'build-12' });
    expect(await client(vi.fn(async () => json(409, { ...held, error: 'worktree_not_available', held_by: null }))).reacquireWorktree(SESSION, null))
      .toEqual({ kind: 'refused', status: 409, error: 'worktree_not_available', detail: null });
    expect(await client(vi.fn(async () => json(404, { error: 'session_not_found' }))).worktreeAuthority(SESSION))
      .toEqual({ kind: 'refused', status: 404, error: 'session_not_found', detail: null });
    expect(await client(vi.fn(async () => json(422, { error: 'no_remote_repository', git: null }))).previewWorktree(opening))
      .toEqual({ kind: 'refused', status: 422, error: 'no_remote_repository', detail: null });
    expect(await client(vi.fn(async () => json(422, { error: 'checkout_failed', git: 'fatal: bad object' }))).previewWorktree(opening))
      .toEqual({ kind: 'refused', status: 422, error: 'checkout_failed', detail: 'fatal: bad object' });
  });

  /* As cowork-server's reacquire route answers it: only a `detail`, and
     the code in the header, which Starlette sends in lower case. */
  const recordsDeleted = (code: string, name = ERROR_CODE_HEADER) => vi.fn(async () => new Response(
    JSON.stringify({ detail: "This agent's records were deleted, so it can't continue. Start a new agent." }),
    { status: 409, headers: { 'Content-Type': 'application/json', [name]: code } },
  ));

  it("reads reacquire's 409 for an agent whose records were deleted as that refusal, under any header case", async () => {
    for (const name of [ERROR_CODE_HEADER, ERROR_CODE_HEADER.toLowerCase()]) {
      expect(await client(recordsDeleted(ENGINE_RECORDS_DELETED, name)).reacquireWorktree(SESSION, 'review-session'))
        .toEqual({ kind: 'refused', status: 409, error: 'records_deleted', detail: null });
    }
    expect(WORKTREE_RECORDS_DELETED).toEqual({ kind: 'refused', status: 409, error: ENGINE_RECORDS_DELETED, detail: null });
  });

  it('reads a 409 whose header names another code, and holds no Held body, as unreachable', async () => {
    expect(await client(recordsDeleted('git_identity_missing')).reacquireWorktree(SESSION, null)).toEqual(WORKTREE_UNREACHABLE);
    expect(await client(recordsDeleted(ENGINE_RECORDS_DELETED, 'X-MindsHub-Error')).reacquireWorktree(SESSION, null))
      .toEqual(WORKTREE_UNREACHABLE);
  });

  it.each([
    ['no sidecar', null, preview],
    ['a 5xx', 503, { error: 'busy' }],
    ['a 409 that is not Held', 409, { error: 'held_by', held_by: 'build-12', holder_session_id: SESSION }],
    ['a preview without the new holder fields', 200, { held_by: null, holder_session_id: null, holder_busy: false, ports: {}, uncommitted: [] }],
    ['a preview with a flat uncommitted list', 200, { ...preview, uncommitted: ['src/login.ts'] }],
    ['more than the listed paths a repository may carry', 200, { ...preview, uncommitted: [{ repo: 'a', paths: Array(21).fill('f'), more: 0 }] }],
  ])('reads %s as unreachable', async (_, status, body) => {
    const c = status === null ? client(vi.fn(), () => null) : client(vi.fn(async () => json(status, body)));
    expect(await c.previewWorktree(opening)).toEqual(WORKTREE_UNREACHABLE);
  });
});

describe('the engine opening', () => {
  const receipt = {
    work_item_id: '00000012-0000-4000-8000-000000000012', ask_id: 'ask_1', opened_seq: 12, flow_agent: 'start_work',
    state: 'approved', session_id: null, pick: { harness: 'codex_engine' },
  } as const;
  it('reads the exact approved opening through the window-proved signed-in route', async () => {
    const fetch = vi.fn(async () => json(200, receipt));
    expect(await client(fetch).engineOpening('00000012-0000-4000-8000-000000000012', 'ask_1', 12)).toEqual({ flowAgent: 'start_work', sessionId: null });
    expect(fetch).toHaveBeenCalledWith(TARGET.origin + '/api/v1/factory/work-items/00000012-0000-4000-8000-000000000012/launch-opening?ask_id=ask_1', expect.objectContaining({
      redirect: 'error', headers: { ...TARGET.headers, [FACTORY_SIGNED_IN_HEADER]: '1' },
    }));
    const used = client(vi.fn(async () => json(200, { ...receipt, state: 'used', session_id: SESSION })));
    expect(await used.engineOpening('00000012-0000-4000-8000-000000000012', 'ask_1', 12)).toEqual({ flowAgent: 'start_work', sessionId: SESSION });
  });
  it('only prepares an Anton go on its own approved opening', async () => {
    const c = client(vi.fn(async () => json(200, { ...receipt, pick: { harness: 'anton' } })));
    expect(await c.engineOpening('00000012-0000-4000-8000-000000000012', 'ask_1', 12, 'anton')).toEqual({ flowAgent: 'start_work', sessionId: null });
    expect(await c.engineOpening('00000012-0000-4000-8000-000000000012', 'ask_1', 12, 'codex_engine')).toBeNull();
  });

  it.each([
    [404, { detail: 'Not Found' }],
    [200, { ...receipt, pick: { harness: 'anton' }, ask_id: 'other' }],
    [200, { ...receipt, pick: { harness: 'anton' }, state: 'used', session_id: null }],
  ] as const)('keeps an unreadable Anton opening uncertain after HTTP %s', async (status, row) => {
    const c = client(vi.fn(async () => json(status, row)));
    await expect(c.engineOpening(receipt.work_item_id, receipt.ask_id, receipt.opened_seq, 'anton')).rejects.toThrow();
  });

  it('accepts a confirmed missing or superseded Anton opening', async () => {
    const missing = client(vi.fn(async () => json(404, { detail: 'launch_opening_not_found' })));
    const newer = client(vi.fn(async () => json(200, { ...receipt, pick: { harness: 'anton' }, opened_seq: 13 })));
    for (const c of [missing, newer]) {
      expect(await c.engineOpening(receipt.work_item_id, receipt.ask_id, receipt.opened_seq, 'anton')).toBeNull();
    }
  });

  it('carries validated installed and required versions and the problem for an incompatible Anton', async () => {
    const c = (headers: Record<string, string>) => client(vi.fn(async () => Response.json({ detail: 'anton_too_old' }, {
      status: 409, headers: { 'X-Cowork-Anton-Required': '2.26.12.1', ...headers },
    })));
    const go = (headers: Record<string, string>) => c(headers).goCheck({ ...request, harness: 'anton' });
    expect(await go({ 'X-Cowork-Anton-Installed': '2.26.11.1rc1', 'X-Cowork-Anton-Problem': 'too_old' })).toEqual({
      ok: false, no: { kind: 'refused', code: 'anton_too_old',
        refusal: { code: 'anton_too_old', problem: 'too_old', installed: '2.26.11.1rc1', required: '2.26.12.1' } },
    });
    expect(await go({ 'X-Cowork-Anton-Installed': '2.26.12.2', 'X-Cowork-Anton-Problem': 'missing_support' })).toEqual({
      ok: false, no: { kind: 'refused', code: 'anton_too_old',
        refusal: { code: 'anton_too_old', problem: 'missing_support', installed: '2.26.12.2', required: '2.26.12.1' } },
    });
    /* No anton-agent package: the sidecar sends no installed version. */
    expect(await go({ 'X-Cowork-Anton-Problem': 'not_installed' })).toEqual({
      ok: false, no: { kind: 'refused', code: 'anton_too_old', refusal: { code: 'anton_too_old', problem: 'not_installed', required: '2.26.12.1' } },
    });
    const unreadable: Record<string, string>[] = [
      { 'X-Cowork-Anton-Installed': 'x'.repeat(81), 'X-Cowork-Anton-Problem': 'too_old' },
      { 'X-Cowork-Anton-Problem': 'too_old' },
      { 'X-Cowork-Anton-Installed': '2.26.11.1rc1' },
      { 'X-Cowork-Anton-Installed': '2.26.11.1rc1', 'X-Cowork-Anton-Problem': 'broken' },
    ];
    for (const headers of unreadable) {
      expect(await go(headers)).toMatchObject({ ok: false, no: { kind: 'unavailable' } });
    }
  });

  it.each([{ work_item_id: '00000001-0000-4000-8000-000000000001' }, { ask_id: 'ask_2' }, { opened_seq: 13 }, { pick: {} },
    { pick: { harness: 'claude_code' } }, { flow_agent: 'coordinator' }, { state: 'open' }, { state: 'used', session_id: null }])('rejects mismatched or unapproved receipts', async fields => {
    const c = client(vi.fn(async () => json(200, { ...receipt, ...fields })));
    expect(await c.engineOpening('00000012-0000-4000-8000-000000000012', 'ask_1', 12)).toBeNull();
  });
  it.each(['answer', 'build', 'debug', 'review'] as const)('reads the approved %s hand-off for the work item', async flowAgent => {
    const c = client(vi.fn(async () => json(200, { ...receipt, flow_agent: flowAgent })));
    expect(await c.engineOpening('00000012-0000-4000-8000-000000000012', 'ask_1', 12)).toEqual({ flowAgent, sessionId: null });
  });
  it('rejects a receipt when the sidecar changes', async () => {
    let target = TARGET;
    const c = client(vi.fn(async () => { target = { ...TARGET, generation: 'rotated' }; return json(200, receipt); }), () => target);
    await expect(c.engineOpening('00000012-0000-4000-8000-000000000012', 'ask_1', 12)).rejects.toThrow();
  });
  /* A Codex engine start keeps factory-m0's read: a 404 is no opening before
     the generation check, so the launcher refuses go_changed. An Anton read
     needs the 404's detail, so a restart during it stays uncertain. */
  it.each([
    ['launch_opening_not_found', () => json(404, { detail: 'launch_opening_not_found' })],
    ['an HTML body', () => new Response('<html>404</html>', { status: 404 })],
  ] as const)('reads a Codex engine 404 with %s as no opening when the sidecar restarts during the read', async (_name, reply) => {
    const restarting = () => {
      let target = TARGET;
      return client(vi.fn(async () => { target = { ...TARGET, generation: 'rotated' }; return reply(); }), () => target);
    };
    expect(await restarting().engineOpening(receipt.work_item_id, receipt.ask_id, receipt.opened_seq)).toBeNull();
    await expect(restarting().engineOpening(receipt.work_item_id, receipt.ask_id, receipt.opened_seq, 'anton')).rejects.toThrow('Sidecar changed');
  });
});

describe('the other launch calls', () => {
  it("reads the sideload lock and the project's folder, signed in, and reads any other body as no answer", async () => {
    const fetch = vi.fn(async () => json(200, { sideload_locked: true, project_folder: false }));
    expect(await client(fetch).sideload('proj alpha')).toEqual({ sideload_locked: true, project_folder: false });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${TARGET.origin}/api/v1/factory/sideload?project_id=proj+alpha`);
    expect(init.method).toBe('GET');
    expect(init.headers).toMatchObject({ ...TARGET.headers, [FACTORY_SIGNED_IN_HEADER]: '1' });
    expect(await client(vi.fn(async () => json(200, {}))).sideload(null)).toBeNull();
    expect(await client(vi.fn(async () => json(200, { sideload_locked: true }))).sideload(null)).toBeNull();
    expect(await client(vi.fn(async () => json(200, { sideload_locked: true, project_folder: 'yes' }))).sideload(null)).toBeNull();
    expect(await client(vi.fn(async () => json(500, { sideload_locked: true, project_folder: true }))).sideload(null)).toBeNull();
    const bare = vi.fn(async () => json(200, { sideload_locked: false, project_folder: false }));
    await client(bare).sideload(null);
    expect((bare.mock.calls[0] as unknown as [string])[0]).toBe(`${TARGET.origin}/api/v1/factory/sideload`);
  });

  it('registers the token hashes with the launch seq', async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 204 }));
    const hashes = { hooks: 'a'.repeat(64), mcp: 'b'.repeat(64), telemetry: 'c'.repeat(64) };
    expect(await client(fetch).registerTokens(SESSION, 41, hashes)).toEqual({ ok: true });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${TARGET.origin}/api/v1/factory/sessions/${SESSION}/tokens`);
    expect(init.method).toBe('PUT');
    expect(init.headers).toMatchObject({ 'X-Cowork-Launch-Seq': '41', ...TARGET.headers });
    expect(JSON.parse(String(init.body))).toEqual(hashes);
  });

  it('revokes with DELETE and the launch seq', async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 204 }));
    await client(fetch).revokeTokens(SESSION, 41);
    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.method).toBe('DELETE');
    expect(init.headers).toMatchObject({ 'X-Cowork-Launch-Seq': '41' });
  });

  it('posts the launch-failed reason and the hosted-tab rows to their session paths', async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 204 }));
    const c = client(fetch);
    await c.launchFailed(SESSION, 'spawn_failed');
    await c.hostedTabExit(SESSION, { quitting: false, exit_code: 0 });
    const urls = fetch.mock.calls.map((call) => (call as unknown as [string])[0]);
    expect(urls).toEqual([
      `${TARGET.origin}/api/v1/factory/launches/${SESSION}/failed`,
      `${TARGET.origin}/api/v1/factory/hosted-tabs/${SESSION}/exit`,
    ]);
  });

  it("posts End agent to the session's end path with the confirm's ask ids, the bearer and the app secret", async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 204 }));
    expect(await client(fetch).endSession(SESSION, ['ask_1', 'ask_2'])).toEqual({ ok: true });
    expect(await client(fetch).endSession(SESSION, null)).toEqual({ ok: true });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${TARGET.origin}/api/v1/factory/sessions/${SESSION}/end`);
    expect(init).toMatchObject({ method: 'POST', redirect: 'error' });
    expect(init.headers).toEqual({ 'Content-Type': 'application/json', ...TARGET.headers });
    expect(JSON.parse(String(init.body))).toEqual({ ask_ids: ['ask_1', 'ask_2'] });
    const [, unchecked] = fetch.mock.calls[1] as unknown as [string, RequestInit];
    expect(JSON.parse(String(unchecked.body))).toEqual({ ask_ids: null });
    const close = { work_item_id: 'wi_1', launch_seq: 3 };
    expect(await client(fetch).endSession(SESSION, null, close)).toEqual({ ok: true });
    const [, closing] = fetch.mock.calls[2] as unknown as [string, RequestInit];
    expect(JSON.parse(String(closing.body))).toEqual({ ask_ids: null, close });
  });

  it.each([
    [404, { detail: 'session_not_found' }, 'not_found'],
    [409, { detail: 'close_check_changed' }, 'close_check_changed'],
    [409, { detail: 'close_end_not_due' }, 'failed'],
    [409, { detail: 'something_else' }, 'failed'],
    [422, { detail: [{ loc: ['body', 'ask_ids'] }] }, 'failed'],
    [500, { detail: 'boom' }, 'failed'],
  ] as const)('reads an end answered %i %j as %s, with its status', async (status, body, reason) => {
    const result = await client(vi.fn(async () => json(status, body))).endSession(SESSION, []);
    expect(result).toEqual({ ok: false, reason, status });
  });

  it('reads an end with no answer as failed with no status, which the launcher asks again', async () => {
    const timeout = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
    }));
    expect(await client(timeout as unknown as typeof globalThis.fetch).endSession(SESSION, [])).toEqual({ ok: false, reason: 'failed', status: null });
    expect(await client(vi.fn(), () => null).endSession(SESSION, [])).toEqual({ ok: false, reason: 'failed', status: null });
  });

  it("reads the hosted tab's 404 launch_ended apart from its other refusals", async () => {
    const spawn = {
      harness_session_id: SESSION, pid: 4242, cwd: '/w', worktree: null, extra_dirs: [], resume_effort: null, permission_pick: null, cowork_tools: 'flags',
    } as const;
    const put = (status: number, body?: unknown) => client(vi.fn(async () => (body === undefined ? new Response(null, { status }) : json(status, body))))
      .putHostedTab(SESSION, spawn);
    expect(await put(204)).toEqual({ ok: true });
    const replaced = (oldId: string) => client(vi.fn(async () => new Response(null, {
      status: 204, headers: { 'X-Factory-Replaced-Session': oldId },
    }))).putHostedTab(SESSION, spawn);
    expect(await replaced('old-coordinator')).toEqual({ ok: true, replacedSession: 'old-coordinator' });
    expect(await replaced(SESSION)).toEqual({ ok: true });
    expect(await put(404, { detail: 'launch_ended' })).toEqual({ ok: false, status: 404, launchEnded: true });
    expect(await put(404, { detail: 'launch_not_found' })).toEqual({ ok: false, status: 404, launchEnded: false });
    expect(await put(503)).toEqual({ ok: false, status: 503, launchEnded: false });
    expect(await client(vi.fn(), () => null).putHostedTab(SESSION, spawn)).toEqual({ ok: false, status: null, launchEnded: false });
  });

  describe("the Claude Code folders a spawn waits to trust", () => {
    const spawn = {
      harness_session_id: SESSION, pid: 17, cwd: '/work', worktree: null, extra_dirs: [], resume_effort: null, permission_pick: null, cowork_tools: 'flags',
    } as const;
    const trustFolders = [{ kind: 'repository', target: 'res_1', name: 'app', folder: '/work', library: false, working: true, answerable: true }] as const;
    const VERSION = `${TARGET.origin}/api/v1/factory/version`;
    /* A sidecar whose version route lists `markers`, or answers `status`. */
    const sidecar = (markers: unknown, status = 200) => vi.fn<typeof globalThis.fetch>(async (url) => (String(url) === VERSION
      ? json(status, { factory_api_version: 'abcdef012345', factory_api_markers: markers })
      : new Response(null, { status: 204 })));
    const putBody = (fetch: ReturnType<typeof sidecar>) => JSON.parse(String(fetch.mock.calls.find(([, init]) => init?.method === 'PUT')![1]!.body));
    afterEach(() => { vi.restoreAllMocks(); });

    it('sends trust_folders to a sidecar that serves the marker', async () => {
      const fetch = sidecar(['claude-folder-trust', 'claude-trust-wait']);
      expect(await client(fetch).putHostedTab(SESSION, { ...spawn, trust_folders: trustFolders }, 41)).toEqual({ ok: true });
      expect(putBody(fetch)).toEqual({ ...spawn, trust_folders: trustFolders });
      const versionCall = fetch.mock.calls.find(([url]) => String(url) === VERSION)!;
      expect(new Headers(versionCall[1]?.headers).get('Authorization')).toBe('Bearer bearer-token');
    });

    it.each([
      ['lists no such marker', sidecar(['claude-folder-trust'])],
      ['answers an integer version', vi.fn<typeof globalThis.fetch>(async (url) => (String(url) === VERSION
        ? json(200, { factory_api_version: 110 }) : new Response(null, { status: 204 })))],
      ['refuses the read', sidecar(['claude-trust-wait'], 500)],
      ['lists something that is no marker list', sidecar([7, 'claude-trust-wait'])],
    ])('leaves trust_folders off for a sidecar that %s', async (_case, fetch) => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      expect(await client(fetch).putHostedTab(SESSION, { ...spawn, trust_folders: trustFolders }, 41)).toEqual({ ok: true });
      expect(putBody(fetch)).toEqual(spawn);
    });

    it('reads the markers once more when the first read fails, and sends trust_folders once the sidecar serves the marker', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      let reads = 0;
      const fetch = vi.fn<typeof globalThis.fetch>(async (url) => {
        if (String(url) !== VERSION) return new Response(null, { status: 204 });
        reads += 1;
        return reads === 1 ? json(503, {}) : json(200, { factory_api_markers: ['claude-trust-wait'] });
      });
      expect(await client(fetch).putHostedTab(SESSION, { ...spawn, trust_folders: trustFolders }, 41)).toEqual({ ok: true });
      expect(reads).toBe(2);
      expect(putBody(fetch)).toEqual({ ...spawn, trust_folders: trustFolders });
      expect(warn.mock.calls.map(([line]) => JSON.parse(String(line)))).toContainEqual(expect.objectContaining({ event: 'factory_api_markers_unread' }));
    });

    it('reads the markers at most twice for a spawn while the sidecar answers no readable list', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const fetch = sidecar(['claude-trust-wait'], 503);
      expect(await client(fetch).putHostedTab(SESSION, { ...spawn, trust_folders: trustFolders }, 41)).toEqual({ ok: true });
      expect(fetch.mock.calls.filter(([url]) => String(url) === VERSION)).toHaveLength(2);
      expect(putBody(fetch)).toEqual(spawn);
    });

    it('reads no markers for a spawn with no list', async () => {
      const fetch = sidecar(['claude-trust-wait']);
      await client(fetch).putHostedTab(SESSION, spawn, 41);
      expect(fetch.mock.calls.map(([url]) => String(url))).not.toContain(VERSION);
    });

    it("reads a sidecar run's markers once, again after a read that failed, and again for a new run", async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      let target = TARGET;
      let fail = true;
      const fetch = vi.fn<typeof globalThis.fetch>(async () => (fail ? json(503, {}) : json(200, { factory_api_markers: ['claude-trust-wait'] })));
      const c = client(fetch, () => target);
      expect(await c.servesMarker('claude-trust-wait')).toBe('unread');
      fail = false;
      expect(await c.servesMarker('claude-trust-wait')).toBe('served');
      expect(await c.servesMarker('claude-folder-trust')).toBe('not_served');
      expect(fetch).toHaveBeenCalledTimes(2);
      target = { ...TARGET, generation: 'secret-2' };
      expect(await c.servesMarker('claude-trust-wait')).toBe('served');
      expect(fetch).toHaveBeenCalledTimes(3);
      expect(await client(fetch, () => null).servesMarker('claude-trust-wait')).toBe('unread');
    });
  });

  it("reads the session's resume signal signed in, and null for one out of shape or no answer", async () => {
    const signal = { launch_seq: 41, turn_seq: 3, harness_session_id: null, hook_ready: false, state: 'waiting_on_trust' };
    const fetch = vi.fn<typeof globalThis.fetch>(async () => json(200, signal));
    expect(await client(fetch).resumeSignal(SESSION)).toEqual(signal);
    const [url, init] = fetch.mock.calls[0];
    expect([String(url), init?.method]).toEqual([`${TARGET.origin}/api/v1/factory/sessions/${SESSION}/resume/signal`, 'GET']);
    expect(new Headers(init?.headers).get(FACTORY_SIGNED_IN_HEADER)).toBe('1');
    expect(await client(vi.fn(async () => json(200, { ...signal, state: 'waiting' }))).resumeSignal(SESSION)).toBeNull();
    expect(await client(vi.fn(async () => json(404, { detail: 'session_not_found' }))).resumeSignal(SESSION)).toBeNull();
    expect(await client(vi.fn(async () => json(503, signal))).resumeSignal(SESSION)).toBeNull();
    expect(await client(vi.fn(), () => null).resumeSignal(SESSION)).toBeNull();
  });

  it('sends a known exit alongside the original registration body for older sidecars', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(null, { status: 204 }));
    const spawn = { harness_session_id: SESSION, pid: 17, cwd: '/work', worktree: null,
      extra_dirs: [], resume_effort: null, permission_pick: null, cowork_tools: 'flags' as const };
    const knownExit = { pid: 17, quitting: false, exit_code: 1 };
    await client(fetch).putHostedTab(SESSION, { ...spawn, knownExit, project_skills_off: true }, 41);
    const init = fetch.mock.calls[0][1]!;
    expect(JSON.parse(String(init.body))).toEqual(spawn);
    expect(new Headers(init.headers).get('X-Cowork-Project-Skills-Off')).toBe('1');
    expect(new Headers(init.headers).get('X-Cowork-Known-Exit')).toBe(JSON.stringify(knownExit));
    expect(new Headers(init.headers).get('X-Cowork-Launch-Seq')).toBe('41');
  });

  it.each([41, undefined])('sends the original sequence on each hosted row write (sequence %s)', async (seq) => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(null, { status: 204 }));
    const c = client(fetch);
    await c.putHostedTab(SESSION, { harness_session_id: SESSION, pid: 17, cwd: '/work', worktree: null,
      extra_dirs: [], resume_effort: null, permission_pick: null, cowork_tools: 'flags' }, seq);
    await c.setVisible(SESSION, false, seq);
    await c.hostedTabExit(SESSION, { pid: 17, exit_code: null, quitting: true }, seq);
    const base = `${TARGET.origin}/api/v1/factory/hosted-tabs/${SESSION}`;
    expect(fetch.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
      [base, 'PUT'], [base + '/visibility', 'PUT'], [base + '/exit', 'POST'],
    ]);
    for (const [, init] of fetch.mock.calls) {
      expect(new Headers(init?.headers).get('X-Cowork-Launch-Seq')).toBe(seq === undefined ? null : '41');
    }
  });

  it('sends the approval sequence when cancelling an unanswered go check', async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 204 }));
    await client(fetch).launchFailed(SESSION, 'go_check_unanswered', 'ask_1', 12);
    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({ reason: 'go_check_unanswered', ask_id: 'ask_1', expected_opened_seq: 12 });
  });

  describe('the extra folder a launch failure names', () => {
    const VERSION = `${TARGET.origin}/api/v1/factory/version`;
    const FOLDER = '/Users/someone/work/fixtures';
    const sidecar = (markers: unknown) => vi.fn<typeof globalThis.fetch>(async (url) => (String(url) === VERSION
      ? json(200, { factory_api_version: 'abcdef012345', factory_api_markers: markers })
      : new Response(null, { status: 204 })));
    const failedBody = (fetch: ReturnType<typeof sidecar>) => JSON.parse(String(fetch.mock.calls.find(([url]) => String(url) !== VERSION)![1]!.body));
    afterEach(() => { vi.restoreAllMocks(); });

    it('sends the folder with its own reason to a sidecar that serves the marker', async () => {
      const fetch = sidecar(['sign-off-next-start']);
      await client(fetch).launchFailed(SESSION, 'extra_folder_unavailable', undefined, undefined, FOLDER);
      expect(failedBody(fetch)).toEqual({ reason: 'extra_folder_unavailable', folder: FOLDER });
    });

    it.each([
      ['a sidecar without the marker', sidecar(['claude-trust-wait']), 'extra_folder_unavailable', FOLDER],
      ['another reason', sidecar(['sign-off-next-start']), 'spawn_failed', FOLDER],
      ['a folder longer than the sidecar takes', sidecar(['sign-off-next-start']), 'extra_folder_unavailable', '/' + 'a'.repeat(EXTRA_FOLDER_MAX_CHARS)],
    ] as const)('leaves the folder off for %s, so the failure still reopens the ask', async (_case, fetch, reason, folder) => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      await client(fetch).launchFailed(SESSION, reason, undefined, undefined, folder);
      expect(failedBody(fetch)).toEqual({ reason });
    });
  });

  it('reports a failed call without throwing', async () => {
    const c = client(vi.fn(async () => { throw new TypeError('fetch failed'); }));
    expect(await c.revokeTokens(SESSION, 41)).toEqual({ ok: false, status: null });
    expect(await client(vi.fn(), () => null).launchFailed(SESSION, 'spawn_failed')).toEqual({ ok: false, status: null });
  });
});

const HARNESS_ID = '9e4a6b1c-2d3e-4f50-8a61-7b8c9d0e1f23';

function restorable(overrides: Partial<RestorableTab> = {}): RestorableTab {
  return {
    session_id: SESSION, launch_seq: 41, name: 'build-12b', flow_agent: 'build', work_item_id: '00000012-0000-4000-8000-000000000012',
    work_item_title: 'Fix the export', project_label: null, state: 'working', tab_open: true, pid: 4242,
    harness: 'claude_code', harness_session_id: HARNESS_ID, ...overrides,
  };
}

function relaunched(overrides: Partial<ClaudeRelaunchAnswer> = {}): ClaudeRelaunchAnswer {
  return {
    session_id: SESSION, launch_seq: 42, name: 'build-12b', flow_agent: 'build', work_item_id: '00000012-0000-4000-8000-000000000012', harness: 'claude_code',
    harness_session_id: HARNESS_ID, cwd: '/Users/me/wt/00000012-0000-4000-8000-000000000012', worktree: 'wt_1', extra_dirs: ['/Users/me/wt/other'], extra_folders: [],
    claude_trust: NO_CLAUDE_TRUST, library_folders: [], read_folders: [], model: 'claude-sonnet-5-5', effort: 'high', ultracode: false, resume_effort: 'high', resume_model: null, permission_pick: null,
    permission_mode: 'default', conversation_empty: false, memory_md: '# Memory\n', auto_memory_directory: null,
    plugin_skills: [{ name: 'findings-format', markdown: '# Save your findings\n', files: [] }], sideload_locked: true, hooks_locked: false, tab_open: false, ports: { PORT: 41000 },
    start_line: null, trust_step: false, ask_first: false, plan_approved: false, pick_hint: null, ...overrides,
  };
}

const relaunchBody: RelaunchRequest = { intent: 'restore', harness_version: '2.1.336', telemetry: 'cowork' };

describe('the restorable list', () => {
  it('reads the rows with the bearer and the app secret, sending no body', async () => {
    const coordinator = restorable({
      flow_agent: 'coordinator', work_item_id: null, work_item_title: null, project_label: 'alpha', pid: null, harness_session_id: null,
    });
    const fetch = vi.fn(async () => json(200, { tabs: [restorable(), coordinator] }));
    expect(await client(fetch).restorableTabs()).toEqual({ ok: true, tabs: [restorable(), coordinator] });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${TARGET.origin}/api/v1/factory/hosted-tabs/restorable`);
    expect(init).toMatchObject({ method: 'GET', redirect: 'error', body: undefined });
    expect(init.headers).toEqual(TARGET.headers);
  });

  it('opts into stopped transcript inspection only for the startup pass', async () => {
    const row = restorable({ inspect_only: true, state: 'stopped' });
    const fetch = vi.fn(async () => json(200, { tabs: [row] }));
    expect(await client(fetch).restorableTabs(true)).toEqual({ ok: true, tabs: [row] });
    expect(fetch).toHaveBeenCalledWith(TARGET.origin + '/api/v1/factory/hosted-tabs/restorable?include_stopped=true', expect.anything());
  });

  it('records a missing transcript against the recorded launch and conversation', async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 204 }));
    const row = restorable();
    expect(await reportMissingTranscript({ sidecar: () => TARGET, fetch }, row)).toBe(true);
    expect(fetch).toHaveBeenCalledWith(TARGET.origin + '/api/v1/factory/sessions/' + row.session_id + '/resume/missing-transcript',
      expect.objectContaining({ method: 'POST', headers: expect.objectContaining({ [FACTORY_SIGNED_IN_HEADER]: '1' }),
        body: JSON.stringify({ launch_seq: row.launch_seq, harness_session_id: row.harness_session_id }) }));
  });

  it('reads an empty list', async () => {
    expect(await client(vi.fn(async () => json(200, { tabs: [] }))).restorableTabs()).toEqual({ ok: true, tabs: [] });
  });

  it('keeps only the contract fields', () => {
    expect(parseRestorableTabs({ tabs: [{ ...restorable(), extra: 'x' }] })).toEqual([restorable()]);
  });

  /* An older sidecar sends no count, and a count out of shape costs only the
     quit dialog's line, never the restore. */
  it("reads a row's kept cards, and leaves a count it can't read off the row", () => {
    const kept_on_quit = { plans: 1, questions: 2, requests: 0 };
    expect(parseRestorableTabs({ tabs: [restorable({ kept_on_quit })] })).toEqual([restorable({ kept_on_quit })]);
    expect(parseRestorableTabs({ tabs: [
      { ...restorable(), kept_on_quit: { plans: 1, questions: -1, requests: 0 } },
      { ...restorable(), kept_on_quit: { plans: 1, questions: 2 } },
      { ...restorable(), kept_on_quit: { plans: 1.5, questions: 0, requests: 0 } },
      { ...restorable(), kept_on_quit: '3' },
      { ...restorable(), kept_on_quit: null },
    ] })).toEqual(Array(5).fill(restorable()));
  });

  it.each([
    ['session_id', { session_id: '../escape' }],
    ['launch_seq', { launch_seq: 0 }],
    ['name', { name: '' }],
    ['flow_agent', { flow_agent: 'planner' }],
    ['work_item_title', { work_item_title: 7 }],
    ['state', { state: 'asleep' }],
    ['interrupted_step', { interrupted_step: 'yes' }],
    ['tab_open', { tab_open: 'yes' }],
    ['pid', { pid: -1 }],
    ['harness_session_id', { harness_session_id: 'not-a-uuid' }],
  ])('refuses the whole list for one bad %s', async (_field, override) => {
    const body = { tabs: [restorable(), { ...restorable(), ...override }] };
    expect(parseRestorableTabs(body)).toBeNull();
    expect(await client(vi.fn(async () => json(200, body))).restorableTabs()).toEqual({ ok: false, status: 200 });
  });

  it('reads a refusal, no answer and no sidecar as no list', async () => {
    expect(await client(vi.fn(async () => json(404, { detail: 'Not Found' }))).restorableTabs()).toEqual({ ok: false, status: 404 });
    expect(await client(vi.fn(async () => { throw new TypeError('fetch failed'); })).restorableTabs()).toEqual({ ok: false, status: null });
    const fetch = vi.fn();
    expect(await client(fetch, () => null).restorableTabs()).toEqual({ ok: false, status: null });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("a tray send's hosted reopen", () => {
  const reopenBody: TrayReopenRequest = {
    send_id: 'ts_1', harness_version: '2.1.336', telemetry: 'cowork', notes: [{ note_id: 'tn_1', resolved_version: 3, line: 12 }],
  };
  const send = { send_id: 'ts_1', delivered: 'proposed' };

  it("posts the reopen route with the newest launch's seq, and reads the launch and the send it answers", async () => {
    const fetch = vi.fn(async () => json(200, { launch: relaunched(), send }));
    expect(await client(fetch).reopen(SESSION, reopenBody, 41)).toEqual({ ok: true, answer: relaunched(), send });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${TARGET.origin}/api/v1/factory/hosted-tabs/${SESSION}/reopen`);
    expect(init).toMatchObject({ method: 'POST', redirect: 'error' });
    expect(init.headers).toEqual({ 'Content-Type': 'application/json', ...TARGET.headers, 'X-Cowork-Skill-Paging': '1', 'X-Cowork-Launch-Seq': '41' });
    expect(JSON.parse(String(init.body))).toEqual(reopenBody);
  });

  it.each(['not_reopenable', 'reopen_unavailable', 'go_used', 'branch_not_held', 'page_check_failed'] as const)('reads a 409 %s as that refusal', async (code) => {
    expect(await client(vi.fn(async () => json(409, { detail: code }))).reopen(SESSION, reopenBody, 41))
      .toEqual({ ok: false, no: { kind: 'refused', code, status: 409 } });
  });

  it('reads the notes a 409 stale_passage names beside its detail, and none from a list it cannot read', async () => {
    const refused = (body: unknown) => client(vi.fn(async () => json(409, body))).reopen(SESSION, reopenBody, 41);
    expect(await refused({ detail: 'stale_passage', notes: ['tn_1', 'tn_2'] }))
      .toEqual({ ok: false, no: { kind: 'refused', code: 'stale_passage', status: 409, staleNoteIds: ['tn_1', 'tn_2'] } });
    for (const body of [{ detail: 'stale_passage' }, { detail: 'stale_passage', notes: [''] }, { detail: 'stale_passage', notes: [7] }]) {
      expect(await refused(body)).toEqual({ ok: false, no: { kind: 'refused', code: 'stale_passage', status: 409 } });
    }
  });

  it('reads an answer with no launch, or a launch for another session, as unanswered', async () => {
    const unreadable = { ok: false, no: { kind: 'unanswered', reason: 'unreadable', status: 200 } };
    expect(await client(vi.fn(async () => json(200, relaunched()))).reopen(SESSION, reopenBody, 41)).toEqual(unreadable);
    expect(await client(vi.fn(async () => json(200, { launch: relaunched({ session_id: '00000000-0000-4000-8000-000000000000' }), send })))
      .reopen(SESSION, reopenBody, 41)).toEqual(unreadable);
  });
});

describe('the relaunch', () => {
  it('finishes a managed sideload bundle with bare references, before returning its rewritten files', async () => {
    const first = relaunched({ plugin_skills_next: 1, sideload_locked: true });
    const helper = { name: 'helper', markdown: '# Helper', files: [] };
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(json(200, first))
      .mockResolvedValueOnce(json(200, { skills: [helper], next: null }));
    expect(await client(fetch).relaunch(SESSION, relaunchBody, 41)).toEqual({
      ok: true, answer: { ...first, plugin_skills: [...first.plugin_skills, helper], plugin_skills_next: null },
    });
    expect(String(fetch.mock.calls[1][0])).toBe(`${TARGET.origin}/api/v1/factory/sessions/${SESSION}/skill-files?offset=1`);
  });

  it.each(['mindshub', 'own_login'] as const)('sends the explicit %s choice with the window proof and returns its source project', async launch_mode => {
    const answer = relaunched({ launch_mode, project_id: 'p1' });
    const fetch = vi.fn(async () => json(200, answer));
    const body: RelaunchRequest = { ...relaunchBody, intent: 'restore', launch_mode };
    expect(await client(fetch).relaunch(SESSION, body, 41)).toEqual({ ok: true, answer });
    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.headers).toMatchObject({ [WINDOW_PROOF_HEADER]: 'proof', 'X-Cowork-App-Secret': 'secret-1' });
    expect(JSON.parse(String(init.body))).toEqual(body);
  });
  it('refuses a personal response to an explicit MindsHub retry', async () => {
    const fetch = vi.fn(async () => json(200, relaunched({ launch_mode: 'own_login', project_id: 'p1' })));
    expect(await client(fetch).relaunch(SESSION, { ...relaunchBody, launch_mode: 'mindshub' }, 41))
      .toEqual({ ok: false, no: { kind: 'unanswered', reason: 'unreadable', status: 200 } });
  });

  it("posts the body with the newest launch's seq and reads the answer", async () => {
    const fetch = vi.fn(async () => json(200, relaunched()));
    const body: RelaunchRequest = { ...relaunchBody, intent: 'resume', shell_effort_override: 'max' };
    expect(await client(fetch).relaunch(SESSION, body, 41)).toEqual({ ok: true, answer: relaunched() });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${TARGET.origin}/api/v1/factory/hosted-tabs/${SESSION}/relaunch`);
    expect(init).toMatchObject({ method: 'POST', redirect: 'error' });
    expect(init.headers).toEqual({ 'Content-Type': 'application/json', ...TARGET.headers, 'X-Cowork-Skill-Paging': '1', 'X-Cowork-Launch-Seq': '41' });
    expect(JSON.parse(String(init.body))).toEqual(body);
  });

  it.each([
    ...RELAUNCH_REFUSALS.filter(code => !['session_not_found', 'mcp_shim_unavailable', 'extra_folder_unavailable', 'skill_unavailable'].includes(code))
      .map(code => [409, code] as const),
    [404, 'session_not_found'] as const,
    [503, 'mcp_shim_unavailable'] as const,
  ])('reads a %i %s as that refusal', async (status, code) => {
    const result = await client(vi.fn(async () => json(status, { detail: code }))).relaunch(SESSION, relaunchBody, 41);
    expect(result).toEqual({ ok: false, no: { kind: 'refused', code, status } });
  });

  it('reads the folder a 409 extra_folder_unavailable names in its percent-encoded header, and none from a header it cannot read', async () => {
    const refused = (headers: Record<string, string>) => client(vi.fn(async () => folderRefusal(headers))).relaunch(SESSION, relaunchBody, 41);
    expect(await refused({ [ERROR_FOLDER_HEADER]: ENCODED_FOLDER }))
      .toEqual({ ok: false, no: { kind: 'refused', code: 'extra_folder_unavailable', status: 409, folder: DECODED_FOLDER } });
    for (const headers of UNREADABLE_FOLDER_HEADERS) {
      expect(await refused(headers)).toEqual({ ok: false, no: { kind: 'refused', code: 'extra_folder_unavailable', status: 409, folder: null } });
    }
  });

  it('reads the skill and layer a 409 skill_unavailable names in its percent-encoded headers, and none from headers it cannot read', async () => {
    const refused = (headers: Record<string, string>) => client(vi.fn(async () => skillRefusal(headers))).relaunch(SESSION, relaunchBody, 41);
    for (const [headers, skill] of NAMED_SKILLS) {
      expect(await refused(headers)).toEqual({ ok: false, no: { kind: 'refused', code: 'skill_unavailable', status: 409, skill } });
    }
    for (const headers of UNREADABLE_SKILL_HEADERS) {
      expect(await refused(headers)).toEqual({ ok: false, no: { kind: 'refused', code: 'skill_unavailable', status: 409, skill: null } });
    }
  });

  it.each([412, 428])('reads a %i as a launch seq that is not the newest', async (status) => {
    const result = await client(vi.fn(async () => json(status, { detail: 'launch_superseded' }))).relaunch(SESSION, relaunchBody, 41);
    expect(result).toEqual({ ok: false, no: { kind: 'stale_launch', status, newestSeq: null } });
  });

  it("reads the newest launch's seq a 412 names, and no seq from a header that names no positive integer", async () => {
    const stale = (seq: string) => client(vi.fn(async () => new Response(JSON.stringify({ detail: 'launch_superseded' }), {
      status: 412, headers: { 'Content-Type': 'application/json', [NEWEST_LAUNCH_SEQ_HEADER]: seq },
    }))).relaunch(SESSION, relaunchBody, 41);
    expect(await stale('42')).toEqual({ ok: false, no: { kind: 'stale_launch', status: 412, newestSeq: 42 } });
    for (const seq of ['0', '-3', '4.2', '42abc', '', '9007199254740993']) {
      expect(await stale(seq)).toEqual({ ok: false, no: { kind: 'stale_launch', status: 412, newestSeq: null } });
    }
  });

  it.each([
    [409, { detail: 'not_a_refusal' }],
    [404, { detail: 'Not Found' }],
    [403, { detail: 'app_secret_required' }],
    [422, { detail: [{ loc: ['body', 'intent'] }] }],
  ])('reads a %i %j as a relaunch nothing wrote', async (status, body) => {
    const result = await client(vi.fn(async () => json(status, body))).relaunch(SESSION, relaunchBody, 41);
    expect(result).toEqual({ ok: false, no: { kind: 'unavailable', reason: 'status', status } });
  });

  it('reads a 5xx, a timeout, a lost connection and a restart as a relaunch that may have been written', async () => {
    const c = (fetch: typeof globalThis.fetch, sidecar?: () => SidecarTarget | null) => client(fetch, sidecar).relaunch(SESSION, relaunchBody, 41);
    expect(await c(vi.fn(async () => json(500, { detail: 'boom' })))).toEqual({ ok: false, no: { kind: 'unanswered', reason: 'server_error', status: 500 } });
    const timeout = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
    }));
    expect(await c(timeout as unknown as typeof globalThis.fetch)).toEqual({ ok: false, no: { kind: 'unanswered', reason: 'timeout', status: null } });
    const reset = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
    expect(await c(vi.fn(async () => { throw reset; }))).toEqual({ ok: false, no: { kind: 'unanswered', reason: 'transport', status: null } });
    let target: SidecarTarget = TARGET;
    const restarted = vi.fn(async () => {
      target = { ...TARGET, generation: 'secret-2' };
      return json(200, relaunched());
    });
    expect(await c(restarted, () => target)).toEqual({ ok: false, no: { kind: 'unanswered', reason: 'restarted', status: 200 } });
  });

  it('reads an answer it cannot parse, or one for another session, as unanswered', async () => {
    const c = (body: unknown) => client(vi.fn(async () => json(200, body))).relaunch(SESSION, relaunchBody, 41);
    const unreadable = { ok: false, no: { kind: 'unanswered', reason: 'unreadable', status: 200 } };
    expect(await c(relaunched({ session_id: '00000000-0000-4000-8000-000000000000' }))).toEqual(unreadable);
    expect(await c({ ...relaunched(), cwd: 'relative/wt' })).toEqual(unreadable);
    expect(await c({ ...relaunched(), auto_memory_directory: '' })).toEqual(unreadable);
  });

  it('names an answer without a field this desktop requires a version mismatch, and says so in its reason', async () => {
    const older: Record<string, unknown> = { ...relaunched() };
    delete older.library_folders;
    const result = await client(vi.fn(async () => json(200, older))).relaunch(SESSION, relaunchBody, 41);
    expect(result).toEqual({ ok: false, no: { kind: 'unanswered', reason: 'version_mismatch', status: 200 } });
    if (result.ok) throw new Error('the older answer launched');
    expect(relaunchNoReason(result.no)).toBe('relaunch_unanswered_version_mismatch');
    expectTypeOf<'relaunch_unanswered_version_mismatch'>().toExtend<ResumeFailure>();
  });

  it('reads a refused connection or redirect as unavailable, and asks nothing without a sidecar', async () => {
    const refused = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED', message: 'connect ECONNREFUSED' } });
    expect(await client(vi.fn(async () => { throw refused; })).relaunch(SESSION, relaunchBody, 41))
      .toEqual({ ok: false, no: { kind: 'unavailable', reason: 'unreachable', status: null } });
    const redirect = Object.assign(new TypeError('fetch failed'), { cause: { message: 'unexpected redirect' } });
    expect(await client(vi.fn(async () => { throw redirect; })).relaunch(SESSION, relaunchBody, 41))
      .toEqual({ ok: false, no: { kind: 'unavailable', reason: 'redirect', status: null } });
    const fetch = vi.fn();
    expect(await client(fetch, () => null).relaunch(SESSION, relaunchBody, 41)).toEqual({ ok: false, no: { kind: 'sidecar_untrusted' } });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('names each no in a short reason', () => {
    expect(relaunchNoReason({ kind: 'refused', code: 'not_resumable', status: 409 })).toBe('not_resumable');
    expect(relaunchNoReason({ kind: 'stale_launch', status: 412, newestSeq: 42 })).toBe('stale_launch');
    expect(relaunchNoReason({ kind: 'sidecar_untrusted' })).toBe('sidecar_untrusted');
    expect(relaunchNoReason({ kind: 'unanswered', reason: 'timeout', status: null })).toBe('relaunch_unanswered_timeout');
    expect(relaunchNoReason({ kind: 'unavailable', reason: 'status', status: 403 })).toBe('relaunch_unavailable_status');
  });

  it('types each reason, so a Resume answers only a code the window knows', () => {
    expectTypeOf(relaunchNoReason).returns.toEqualTypeOf<RelaunchNoReason>();
    expectTypeOf<RelaunchNoReason>().toExtend<ResumeFailure>();
    expectTypeOf<'relaunch_unanswered_timeout' | 'relaunch_unavailable_status' | 'folder_unreadable'>().toExtend<ResumeFailure>();
    expectTypeOf<'relaunch_unavailable_timeout'>().not.toExtend<ResumeFailure>();
    expectTypeOf<Extract<ResumeResult, { ok: false }>['reason']>().toEqualTypeOf<ResumeFailure>();
  });
});

describe('parseRelaunchAnswer', () => {
  it('takes the coordinator with no work item, a null effort and pick, and an empty conversation', () => {
    const coordinator = relaunched({
      flow_agent: 'coordinator', work_item_id: null, worktree: null, extra_dirs: [], model: null, effort: null,
      resume_effort: null, permission_mode: null, conversation_empty: true, plugin_skills: [],
    });
    expect(parseRelaunchAnswer(coordinator, SESSION)).toEqual(coordinator);
  });

  it("takes a held plan's go, and reads one out of shape as none, so nothing types", () => {
    const go = { permission_mode: 'acceptEdits', line: GO_LINE, note: null } as const;
    expect(parseRelaunchAnswer(relaunched({ held_plan_go: go }), SESSION)).toMatchObject({ held_plan_go: go });
    expect(parseRelaunchAnswer(relaunched({ held_plan_go: { ...go, permission_mode: 'default' } }), SESSION))
      .toMatchObject({ held_plan_go: { permission_mode: 'default', line: GO_LINE, note: null } });
    for (const bad of [null, 'go', { ...go, permission_mode: 'plan' }, { ...go, permission_mode: 'bypassPermissions' },
      { ...go, line: '' }, { ...go, line: 'a\0b' }, { permission_mode: 'default' }, { ...go, note: 7 }, { ...go, note: 'a\0b' }]) {
      const answer = parseRelaunchAnswer(relaunched({ held_plan_go: bad as never }), SESSION);
      expect(answer).not.toBeNull();
      expect(answer).not.toHaveProperty('held_plan_go');
    }
    expect(parseRelaunchAnswer(relaunched(), SESSION)).not.toHaveProperty('held_plan_go');
  });

  it("takes the approval's note with a held plan's go, and reads a missing or blank one as none", () => {
    const go = { permission_mode: 'acceptEdits', line: GO_LINE } as const;
    const noteOf = (held: Record<string, unknown>) => {
      const answer = parseRelaunchAnswer(relaunched({ held_plan_go: held as never }), SESSION);
      return answer?.harness === 'claude_code' ? answer.held_plan_go?.note : undefined;
    };
    expect(noteOf({ ...go, note: 'Keep the old flag.\nShip the tests first.' })).toBe('Keep the old flag.\nShip the tests first.');
    expect(noteOf({ ...go, note: null })).toBeNull();
    expect(noteOf(go)).toBeNull();
    expect(noteOf({ ...go, note: '  \n ' })).toBeNull();
  });

  /* Auto approves a plan as shown and never holds it, so no answer names a
     go line to show untyped. A sidecar from before that change may still
     send one: it reads as nothing, and the go a held approval carries
     stays the one main types. */
  it("reads an older sidecar's untyped_plan_go as nothing, beside a held go or alone", () => {
    const line = 'Your plan is approved. Go on to Code.';
    const alone = parseRelaunchAnswer(relaunched({ permission_mode: 'plan', untyped_plan_go: line } as never), SESSION);
    expect(alone).toMatchObject({ permission_mode: 'plan' });
    expect(alone).not.toHaveProperty('untyped_plan_go');
    const go = { permission_mode: 'acceptEdits', line, note: null } as const;
    const beside = parseRelaunchAnswer(relaunched({ held_plan_go: go, untyped_plan_go: line } as never), SESSION);
    expect(beside).toMatchObject({ held_plan_go: go });
    expect(beside).not.toHaveProperty('untyped_plan_go');
  });

  it('takes the memory folder in effect, or null for none', () => {
    const folder = '/Users/me/notes/claude-memory';
    expect(parseRelaunchAnswer(relaunched({ auto_memory_directory: folder }), SESSION)?.auto_memory_directory).toBe(folder);
    expect(parseRelaunchAnswer(relaunched(), SESSION)?.auto_memory_directory).toBeNull();
  });

  it('keeps only the contract fields', () => {
    expect(parseRelaunchAnswer({ ...relaunched(), extra: 'x' }, SESSION)).toEqual(relaunched());
  });

  it.each([
    ['launch_seq', { launch_seq: 0 }],
    ['name', { name: '' }],
    ['name with a NUL', { name: 'build\u000012b' }],
    ['flow_agent', { flow_agent: 'planner' }],
    ['work_item_id', { work_item_id: 12 }],
    ['work item agent with no work item', { work_item_id: null }],
    ['coordinator with a work item', { flow_agent: 'coordinator' }],
    ['harness_session_id', { harness_session_id: 'not-a-uuid' }],
    ['harness_session_id path', { harness_session_id: `../${HARNESS_ID}` }],
    ['cwd', { cwd: 'relative/wt' }],
    ['worktree', { worktree: 1 }],
    ['extra dir', { extra_dirs: ['relative/other'] }],
    ['extra dirs', { extra_dirs: null }],
    ['model', { model: 7 }],
    ['effort', { effort: 'ultracode' }],
    ['ultracode', { ultracode: 'yes' }],
    ['resume_effort', { resume_effort: 5 }],
    ['resume_effort level', { resume_effort: 'turbo' }],
    ['resume_model', { resume_model: 5 }],
    ['permission_pick', { permission_pick: 'manual' }],
    ['permission_mode', { permission_mode: 'yolo' }],
    ['permission_pick_holds', { permission_pick_holds: 'yes' }],
    ['conversation_empty', { conversation_empty: 0 }],
    ['missing conversation_empty', { conversation_empty: undefined }],
    ['memory_md', { memory_md: null }],
    ['auto_memory_directory', { auto_memory_directory: false }],
    ['relative auto_memory_directory', { auto_memory_directory: '~/memory' }],
    ['empty auto_memory_directory', { auto_memory_directory: '' }],
    ['auto_memory_directory with a NUL', { auto_memory_directory: '/Users/me/claude\u0000memory' }],
    ['missing auto_memory_directory', { auto_memory_directory: undefined }],
    ['plugin skill name', { plugin_skills: [{ name: '../escape', markdown: '', files: [] }] }],
    ['missing sideload_locked', { sideload_locked: undefined }],
    ['hooks_locked', { hooks_locked: 1 }],
    ['missing hooks_locked', { hooks_locked: undefined }],
    ['tab_open', { tab_open: null }],
    ['missing ports', { ports: undefined }],
    ['port number', { ports: { PORT: 80 } }],
    ['port name', { ports: { 'PORT-1': 41000 } }],
    ['extra folder', { extra_folders: ['relative/notes'] }],
    ['extra folder with a NUL', { extra_folders: ['/Users/me/no\u0000tes'] }],
    ['extra folders', { extra_folders: 'not-a-list' }],
    ['extra folder count', { extra_folders: Array.from({ length: 18 }, (_, i) => `/Users/me/f${i}`) }],
    ['Library folder', { library_folders: ['~/notes'] }],
    ['Library folder with a NUL', { library_folders: ['/Users/me/no\u0000tes'] }],
    ['Library folders', { library_folders: 'not-a-list' }],
    ['missing library_folders', { library_folders: undefined }],
    ['read folder', { read_folders: ['~/alpha/images'] }],
    ['read folder with a NUL', { read_folders: ['/Users/me/alpha/ima\u0000ges'] }],
    ['read folders', { read_folders: 'not-a-list' }],
    ['read folder count', { read_folders: Array.from({ length: 5 }, (_, i) => `/Users/me/p${i}/images`) }],
  ])('refuses a bad %s', (_field, override) => {
    expect(parseRelaunchAnswer({ ...relaunched(), ...override }, SESSION)).toBeNull();
  });

  it("takes every Project's Library folder on this desktop in the sidecar's order", () => {
    const listed = relaunched({ library_folders: ['/Users/me/notes', '/Users/me/team/notes'] });
    expect(parseRelaunchAnswer(listed, SESSION)).toEqual(listed);
  });

  it.each(BAD_SKILL_FILES)('refuses a bad %s', (_field, override) => {
    expect(parseRelaunchAnswer({ ...relaunched(), ...override }, SESSION)).toBeNull();
  });

  it('reads a skill without files as one with none, and keeps only a true executable bit', () => {
    expect(parseRelaunchAnswer({ ...relaunched(), ...SKILL_WITHOUT_FILES }, SESSION)?.plugin_skills).toEqual(SKILL_WITH_NO_FILES);
    expect(parseRelaunchAnswer({ ...relaunched(), ...SKILL_WITH_SCRIPTS }, SESSION)?.plugin_skills).toEqual(SKILL_WITH_SCRIPTS_READ);
  });

  it("takes the Project's extra folders in their order, and reads an answer without them as none", () => {
    const listed = relaunched({ extra_folders: ['/Users/me/notes', '/Users/me/prompts'] });
    expect(parseRelaunchAnswer(listed, SESSION)).toEqual(listed);
    const older: Record<string, unknown> = { ...relaunched() };
    delete older.extra_folders;
    expect(parseRelaunchAnswer(older, SESSION)).toEqual(relaunched({ extra_folders: [] }));
  });

  /* The sidecar leaves the field out when the list is empty. */
  it("takes the folders the agent reads, and reads an answer without them as none", () => {
    const listed = relaunched({ read_folders: ['/Users/me/alpha/library/images'] });
    expect(parseRelaunchAnswer(listed, SESSION)).toEqual(listed);
    const empty: Record<string, unknown> = { ...relaunched() };
    delete empty.read_folders;
    expect(parseRelaunchAnswer(empty, SESSION)).toEqual(relaunched({ read_folders: [] }));
  });
});

describe('a Codex tab’s answers', () => {
  const CODEX_ID = '019a8c3e-7b2f-7d10-9c4e-2f1a6b8d0e31';
  const codexGo = (overrides: GoCheckFields = {}) => yes({ harness: 'codex_tab', launch_mode: null, model: 'gpt-6-astra', effort: 'ultra', ...overrides });
  const codexRelaunch = (overrides: Partial<CodexRelaunchAnswer> = {}): CodexRelaunchAnswer => ({
    ...relaunched(), harness: 'codex_tab', harness_session_id: null, model: 'gpt-6-astra', effort: 'ultra', resume_effort: 'ultra',
    ultracode: false, resume_model: null, permission_pick: null, permission_mode: null, start_line: null, trust_step: false,
    ask_first: true, plan_approved: false, pick_hint: null, ...overrides,
  });
  /* A body as a sidecar from before these fields sends it. */
  const without = (body: object, fields: readonly string[]) => Object.fromEntries(Object.entries(body).filter(([key]) => !fields.includes(key)));

  it('takes a codex_tab go with a Codex effort and ask_first, and a coordinator with no work item', () => {
    expect(parseGoCheckAnswer(codexGo({ ask_first: true }), SESSION, 'codex_tab')).toEqual(codexGo({ ask_first: true }));
    const coordinator = codexGo({ flow_agent: 'coordinator', work_item_id: null, name: 'coord-auth' });
    expect(parseGoCheckAnswer(coordinator, SESSION, 'codex_tab')).toEqual(coordinator);
    expect(parseGoCheckAnswer(codexGo(), SESSION)).toBeNull();
  });

  it('takes a Codex relaunch with no conversation id, or a Codex one, and its trust step, start line or pick hint', () => {
    for (const answer of [
      ...(['build', 'debug', 'review'] as const).map((flowAgent) => codexRelaunch({ flow_agent: flowAgent, plan_approved: true, harness_session_id: CODEX_ID })),
      codexRelaunch(), codexRelaunch({ harness_session_id: CODEX_ID }), codexRelaunch({ trust_step: true }),
      codexRelaunch({ start_line: 'Start work item 12.' }), codexRelaunch({ pick_hint: 'Start work item 12.' }),
    ]) expect(parseRelaunchAnswer(answer, SESSION)).toEqual(answer);
  });

  it('reads a Codex field an older sidecar leaves out as empty', () => {
    const older = without(codexRelaunch(), ['start_line', 'trust_step', 'ask_first', 'plan_approved', 'pick_hint']);
    expect(parseRelaunchAnswer(older, SESSION)).toEqual(codexRelaunch({ ask_first: false }));
    expect(parseRelaunchAnswer(without(relaunched(), ['start_line', 'trust_step', 'ask_first', 'plan_approved', 'pick_hint']), SESSION)).toEqual(relaunched());
  });

  it('reads a null Codex field as empty, plan_approved as its siblings', () => {
    const nulls = { start_line: null, trust_step: null, ask_first: null, plan_approved: null, pick_hint: null };
    expect(parseRelaunchAnswer({ ...codexRelaunch(), ...nulls }, SESSION)).toEqual(codexRelaunch({ ask_first: false }));
    expect(parseRelaunchAnswer({ ...relaunched(), ...nulls }, SESSION)).toEqual(relaunched());
  });

  it.each([
    ['trust step with a start line', { trust_step: true, start_line: 'Start.' }],
    ['ultracode', { ultracode: true }],
    ['resume_model', { resume_model: 'gpt-6-astra' }],
    ['permission_pick', { permission_pick: 'plan' }],
    ['harness_session_id', { harness_session_id: '--last' }],
    ['effort', { effort: 'minimal' }],
    ['start_line', { start_line: 7 }],
    ['harness', { harness: 'codex_engine' }],
    ['missing harness', { harness: undefined }],
    ['pick_hint', { pick_hint: 7 }],
    ['pick hint beside a conversation id', { pick_hint: 'Start.', harness_session_id: CODEX_ID }],
    ['pick hint beside a start line', { pick_hint: 'Start.', start_line: 'Start.' }],
    ['pick hint beside a trust step', { pick_hint: 'Start.', trust_step: true }],
    ['ask_first', { ask_first: 'yes' }],
    ['plan approval type', { plan_approved: 'yes' }],
    ['plan approval on the picker', { plan_approved: true, flow_agent: 'debug' }],
    ['plan approval without the go’s ask-first selection', { plan_approved: true, flow_agent: 'review', ask_first: false, harness_session_id: CODEX_ID }],
    ['plan approval for a non-writer', { plan_approved: true, flow_agent: 'start_work', harness_session_id: CODEX_ID }],
    ['plan approval on a trust step', { plan_approved: true, flow_agent: 'build', trust_step: true, harness_session_id: CODEX_ID }],
    ['plan approval with a start line', { plan_approved: true, flow_agent: 'build', start_line: 'Start.', harness_session_id: CODEX_ID }],
  ])('refuses a Codex relaunch with a bad %s', (_field, override) => {
    expect(parseRelaunchAnswer({ ...codexRelaunch(), ...override }, SESSION)).toBeNull();
  });

  it.each([
    ['start_line beside a conversation it resumes', { start_line: 'Start.' }],
    ['trust_step', { trust_step: true }],
    ['effort', { effort: 'ultra' }],
    ['null harness_session_id', { harness_session_id: null }],
    ['non-v4 harness_session_id', { harness_session_id: CODEX_ID }],
    ['pick_hint', { pick_hint: 'Start.' }],
    ['ask_first type', { ask_first: 'yes' }],
    ['plan_approved type', { plan_approved: 'yes' }],
    ['plan approval without the go’s ask-first selection', { plan_approved: true }],
    ['plan approval in default mode without the go’s ask-first selection', { plan_approved: true, permission_pick: 'default' }],
    ['plan approval for a non-writer', { plan_approved: true, ask_first: true, flow_agent: 'start_work' }],
    ['plan approval in auto mode for a non-writer', { plan_approved: true, permission_pick: 'auto', flow_agent: 'start_work' }],
  ])('refuses a Claude relaunch that carries a Codex %s', (_field, override) => {
    expect(parseRelaunchAnswer({ ...relaunched(), ...override }, SESSION)).toBeNull();
  });

  it("takes Start again's start line on a Claude Code relaunch only with an empty conversation", () => {
    const fresh = relaunched({ conversation_empty: true, start_line: 'Start work item 12.' });
    expect(parseRelaunchAnswer(fresh, SESSION)).toEqual(fresh);
    expect(parseRelaunchAnswer({ ...fresh, conversation_empty: false }, SESSION)).toBeNull();
    for (const line of ['', '  ', 'a\0b', 7]) expect(parseRelaunchAnswer({ ...fresh, start_line: line }, SESSION)).toBeNull();
  });

  it("takes the start line for an agent without Cowork's skills only beside the start line", () => {
    const fresh = relaunched({ conversation_empty: true, start_line: 'Load your Factory skills, then start work item 12.' });
    const both = { ...fresh, start_line_without_plugin: 'Start work item 12.' };
    expect(parseRelaunchAnswer(both, SESSION)).toEqual(both);
    expect(parseRelaunchAnswer({ ...fresh, start_line_without_plugin: null }, SESSION)).toEqual(fresh);
    expect(parseRelaunchAnswer({ ...relaunched(), start_line_without_plugin: 'Start work item 12.' }, SESSION)).toBeNull();
    for (const line of ['', '  ', 'a\0b', 7]) expect(parseRelaunchAnswer({ ...both, start_line_without_plugin: line }, SESSION)).toBeNull();
  });

  it("takes the resource of each relaunch folder that is a repository's worktree, and reads an answer without them as none", () => {
    const answer = relaunched();
    const named = relaunched({ worktree_resources: [{ path: answer.cwd, resource_id: 'res_1' }, { path: answer.extra_dirs[0], resource_id: 'res_2' }] });
    expect(parseRelaunchAnswer(named, SESSION)).toEqual(named);
    expect(parseRelaunchAnswer({ ...answer, worktree_resources: null }, SESSION)).toEqual(answer);
    expect(parseRelaunchAnswer(answer, SESSION)).not.toHaveProperty('worktree_resources');
    for (const resources of [
      'res_1', [{ path: 'wt/relative', resource_id: 'res_1' }], [{ path: answer.cwd, resource_id: '' }], [{ path: answer.cwd }],
      [{ path: `${answer.cwd}\0`, resource_id: 'res_1' }], [{ path: answer.cwd, resource_id: 7 }], [null],
    ]) expect(parseRelaunchAnswer({ ...answer, worktree_resources: resources }, SESSION)).toBeNull();
  });

  it('takes a Claude relaunch’s ask-first selection, and a writer’s plan approval under it', () => {
    for (const answer of [
      relaunched({ ask_first: true }), relaunched({ ask_first: true, flow_agent: 'start_work' }),
      ...(['build', 'debug', 'review'] as const).map((flowAgent) => relaunched({ flow_agent: flowAgent, ask_first: true, plan_approved: true })),
    ]) expect(parseRelaunchAnswer(answer, SESSION)).toEqual(answer);
  });

  /* A Build part whose go picked auto mode restores with the approval of
     the split plan that started it, and no Ask in the Inbox. */
  it('takes the plan approval of a Build part whose go picked auto mode', () => {
    const part = relaunched({ permission_pick: 'auto', permission_mode: 'auto', ask_first: false, plan_approved: true });
    expect(parseRelaunchAnswer(part, SESSION)).toEqual(part);
  });

  it('reads a restorable Codex row, and refuses a row with no harness', () => {
    const row = restorable({ harness: 'codex_tab', harness_session_id: null });
    expect(parseRestorableTabs({ tabs: [row] })).toEqual([row]);
    expect(parseRestorableTabs({ tabs: [{ ...restorable(), harness: undefined }] })).toBeNull();
  });
});

/* The sidecar answers 422 to a spawn record whose codex_home Python's pathlib
   doesn't read as absolute on its platform (PureWindowsPath on Windows,
   PurePosixPath elsewhere), so desktop main names a home only where it does.
   factory-contract.test.ts checks these Windows verdicts against the paired
   sidecar's own rule. */
describe('the Codex home a spawn record names', () => {
  it.each([
    /* Must be sent: a drive with a root, either separator, and a UNC share. */
    ['C:\\Users\\me\\.codex', true], ['D:/codex', true], ['c:\\codex', true], ['C:\\', true],
    ['\\\\server\\share\\codex', true], ['\\\\server\\share', true], ['//server/share/codex', true],
    /* Must stay off: a rooted path with no drive, which path.win32.isAbsolute takes, a drive-relative path, a
       relative one, a server with no share, and the device namespace, where Python 3.12 refuses some roots. */
    ['\\codex-home', false], ['/codex-home', false], ['C:codex', false], ['C:', false], ['codex', false], ['', false],
    ['\\\\server', false], ['\\\\server\\', false], ['\\\\?\\UNC\\server', false], ['\\\\.\\pipe', false],
    ['\\\\?\\C:\\codex', false], ['C:\\Users\\\0codex', false],
  ])('on Windows, names %j: %s', (home, sent) => {
    expect(sidecarTakesConfigDir(home, 'win32')).toBe(sent);
  });

  it.each(['darwin', 'linux'] as const)('on %s, names an absolute home with no NUL', (platform) => {
    for (const home of ['/Users/me/.codex', '//codex', '/']) expect(sidecarTakesConfigDir(home, platform)).toBe(true);
    for (const home of ['.codex', '~/.codex', '', 'C:\\Users\\me\\.codex', 'C:/codex', '\\\\server\\share', '/Users/me/\0codex']) {
      expect(sidecarTakesConfigDir(home, platform)).toBe(false);
    }
  });

  it.each(['win32', 'darwin'] as const)('on %s, names a home up to CODEX_HOME_MAX_CHARS', (platform) => {
    const root = platform === 'win32' ? 'C:\\' : '/';
    expect(sidecarTakesConfigDir(root + 'a'.repeat(CODEX_HOME_MAX_CHARS - root.length), platform)).toBe(true);
    expect(sidecarTakesConfigDir(root + 'a'.repeat(CODEX_HOME_MAX_CHARS - root.length + 1), platform)).toBe(false);
  });
});

describe('the queued Starts', () => {
  const QUEUED_AT = '2026-12-30T15:04:05.123456+00:00';
  const stored: LaunchAnswer = { decision: 'start', opened_seq: 7, pick: { model: null, effort: null, ultracode: false }, memory_level: null };
  const click: LaunchAnswer = { ...stored, queued_at: QUEUED_AT };
  const ready: ReadyQueuedStart = {
    ask_id: 'ask_1', queued_at: QUEUED_AT, project_id: 'proj_alpha', work_item_id: '00000012-0000-4000-8000-000000000012', work_kind: 'feature',
    flow_agent: 'review', part_label: null, answer: stored,
    accepted: { acknowledged_warnings: [], skill_warning_revision: null, codex_checkouts: [], check_context: null },
    branch_name: null, ui_locale: null, expected_holder: SESSION,
  };
  const hold = { code: 'checks', go: null, reason: null, checks: [{ code: 'claude_login', level: 'warning' }] } as never;
  const refusedConnection = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED', message: 'connect ECONNREFUSED' } });

  function queued(answer: () => Response | Promise<Response>, sidecar: () => SidecarTarget | null = () => TARGET) {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => answer());
    return { fetch, api: createQueuedStartClient({ fetch, sidecar, callTimeoutMs: 50 }) };
  }

  it('reads the list with the window proof and the signed-in account, without the rows it can’t read', async () => {
    const { fetch, api } = queued(() => json(200, { ready: [{ ...ready, holder_session_id: SESSION }, { ...ready, queued_at: null }, 'ask_2'], waiting: 2 }));
    const list = await api.list();
    expect(list?.ready.map(row => row.ask_id)).toEqual(['ask_1']);
    expect(list?.waiting).toBe(2);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(TARGET.origin + '/api/v1/factory/queued-starts', expect.objectContaining({
      method: 'GET', redirect: 'error', headers: { ...TARGET.headers, [FACTORY_SIGNED_IN_HEADER]: '1' },
    }));
  });

  it.each([[500, { ready: [], waiting: 0 }], [200, { ready: {}, waiting: 0 }], [200, { ready: [] }]])('reads no list from a %i with %j', async (status, body) => {
    expect(await queued(() => json(status, body)).api.list()).toBeNull();
  });

  it('posts the stored click to the ask’s answer route as the window does, an odd id encoded', async () => {
    const { fetch, api } = queued(() => json(200, {}));
    expect(await api.answer('ask_1', click)).toEqual({ kind: 'recorded' });
    expect(fetch).toHaveBeenLastCalledWith(TARGET.origin + '/api/v1/factory/asks/ask_1/answer', expect.objectContaining({
      method: 'POST', body: JSON.stringify(click), headers: expect.objectContaining({ [FACTORY_SIGNED_IN_HEADER]: '1', 'Content-Type': 'application/json' }),
    }));
    await api.answer('ask:1/é', click);
    expect(fetch.mock.lastCall?.[0]).toBe(
      `${TARGET.origin}/api/v1/factory/asks/~${Buffer.from('ask:1/é', 'utf8').toString('base64url')}/answer?id_encoding=base64url`);
  });

  it.each([
    [409, { reason: 'queue_waits' }, { code: 'worktree_busy' }],
    [409, { reason: 'queue_changed' }, { code: 'go_refused', go: 'go_changed' }],
    [409, { reason: 'go_changed' }, { code: 'go_refused', go: 'go_changed' }],
    [409, { reason: 'code_worktree_unavailable' }, { code: 'launch_failed', reason: 'agent_writes_code' }],
    [409, { reason: 'sign_off_required' }, { code: 'start_answer_refused', reason: 'ask_changed' }],
    [422, { detail: 'codex_start_line_shell' }, { code: 'launch_failed', reason: 'start_line_refused' }],
    [404, { detail: 'ask_not_found' }, { code: 'start_answer_refused', reason: 'ask_changed' }],
    [401, {}, { code: 'go_unanswered' }],
  ])('reads a %i with %j as a click that recorded no go', async (status, body, refusal) => {
    expect(await queued(() => json(status, body)).api.answer('ask_1', click)).toEqual({ kind: 'refused', refusal });
  });

  it('tells a click that never left from one whose answer was lost', async () => {
    const unsent = { kind: 'refused', refusal: { code: 'go_unanswered' } };
    expect(await queued(() => json(200, {}), () => null).api.answer('ask_1', click)).toEqual(unsent);
    expect(await queued(() => Promise.reject(refusedConnection)).api.answer('ask_1', click)).toEqual(unsent);
    expect(await queued(() => Promise.reject(new TypeError('terminated'))).api.answer('ask_1', click)).toEqual({ kind: 'unknown' });
    expect(await queued(() => json(503, {})).api.answer('ask_1', click)).toEqual({ kind: 'unknown' });
  });

  it('puts the hold on the queue it read, and once more without its checks when the sidecar refuses them', async () => {
    const { fetch, api } = queued(() => json(200, { held: true }));
    expect(await api.hold('ask_1', QUEUED_AT, hold)).toBe('held');
    expect(fetch).toHaveBeenCalledExactlyOnceWith(TARGET.origin + '/api/v1/factory/asks/ask_1/queued-start/hold', expect.objectContaining({
      method: 'PUT', body: JSON.stringify({ queued_at: QUEUED_AT, hold }),
    }));
    fetch.mockResolvedValueOnce(json(422, { detail: [] }));
    expect(await api.hold('ask_1', QUEUED_AT, hold)).toBe('held');
    expect(JSON.parse(String(fetch.mock.lastCall?.[1]?.body))).toEqual({ queued_at: QUEUED_AT, hold: { code: 'checks', go: null, reason: null, checks: [] } });
    expect(await queued(() => json(409, { reason: 'queue_changed' })).api.hold('ask_1', QUEUED_AT, hold)).toBe('gone');
    expect(await queued(() => json(500, {})).api.hold('ask_1', QUEUED_AT, hold)).toBe('failed');
  });

  it('cancels the queue its queued_at names, and tells a start that began from a Cancel that failed', async () => {
    const { fetch, api } = queued(() => json(200, { canceled: true }));
    expect(await api.cancel('ask_1', QUEUED_AT)).toEqual({ ok: true });
    expect(fetch.mock.lastCall?.[1]?.method).toBe('DELETE');
    const url = new URL(String(fetch.mock.lastCall?.[0]));
    expect(url.pathname).toBe('/api/v1/factory/asks/ask_1/queued-start');
    /* The offset's plus sign reaches the sidecar as one. */
    expect(url.searchParams.get('queued_at')).toBe(QUEUED_AT);
    expect(await queued(() => json(409, { reason: 'start_began' })).api.cancel('ask_1', QUEUED_AT)).toEqual({ ok: false, reason: 'began' });
    for (const answer of [() => json(409, { reason: 'queue_changed' }), () => json(404, {}), () => Promise.reject(refusedConnection)]) {
      expect(await queued(answer).api.cancel('ask_1', QUEUED_AT)).toEqual({ ok: false, reason: 'failed' });
    }
  });
});
