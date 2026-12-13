import { execFileSync } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../server-process', () => ({ getServerOrigin: () => null, activeStoreRoot: () => null }));
import {
  HELD_CODES, hasRemoteIdentity, HOLDER_REASONS, PROPOSAL_PART_LABEL_MAX_CHARS, REFUSAL_CODES, RESERVED_PORT_NAMES, UNCOMMITTED_LIMIT, WORKTREE_AUTHORITY_PATH,
  WORKTREE_PREVIEW_PATH, WORKTREE_REACQUIRE_PATH, parseHeld, validAuthority, validPorts, validPreview, writesCode, type WorktreeOpening,
} from '../../shared/factory-worktree';
import { reacquireBody } from './launch-client';
import { parseWorktreesAnswer, prepareBody } from './worktrees';

const OLD = '0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e';
const NEW = '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f';
const opening: WorktreeOpening = { ask_id: 'ask_1', opened_seq: 7, work_item_id: '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f', flow_agent: 'build', part_label: 'a' };
const ports = { PORT: 41000, API_PORT: 49999, 'Réseau': 41001 };
const files = ['src/login.ts', 'docs/notes ü.md'];

describe('the shared worktree routes', () => {
  it('reads a busy holder’s reason when it is one it knows, absent or null, and refuses any other', () => {
    const preview = { held_by: 'build-12', holder_session_id: OLD, holder_busy: true, holder_background: false,
      holder_state_since: null, ports: {}, uncommitted: [] };
    for (const reason of [undefined, null, 'holder_codex_terminal']) {
      expect(validPreview({ ...preview, holder_reason: reason })).toBe(true);
      expect(validAuthority({ ...preview, holder_reason: reason, authorized: false })).toBe(true);
    }
    for (const reason of ['holder_codex_engine', 7, false]) expect(validPreview({ ...preview, holder_reason: reason })).toBe(false);
  });

  it('reads a port for every supported environment name and refuses a malformed allocation', () => {
    expect(validPorts(ports)).toBe(true);
    for (const invalid of [{ PORT: 40999 }, { PORT: 50000 }, { PORT: '41000' }, { 'A=B': 41000 }, [41000]]) {
      expect(validPorts(invalid)).toBe(false);
    }
  });

  const sidecar = process.env.FACTORY_SIDECAR_CHECKOUT;
  it.skipIf(!sidecar)('accepts desktop requests in the paired sidecar and parses its answers', () => {
    const prepare = prepareBody({ sessionId: NEW, workItemId: opening.work_item_id, flowAgent: opening.flow_agent, opening: {
      ask_id: opening.ask_id, opened_seq: opening.opened_seq, expected_holder_session_id: OLD, part_label: opening.part_label } }, {});
    const lines = [
      'import json, sys',
      'from inspect import signature',
      'from typing import get_args',
      'from cowork.coding.project_workspaces import PortAllocator',
      'from cowork.factory import worktree_routes as routes, branch_worktrees as wt',
      'from cowork.factory.start_box import PROPOSAL_PART_LABEL_MAX_CHARS',
      'from cowork.factory.worktree_ports import RESERVED_PORT_NAMES',
      'from cowork.factory.worktrees import PreparedFolders, RefusalCode, WorktreeEntry',
      'opening, prepare, reacquire, ports, files = json.loads(sys.argv[1])',
      'routes.PreviewRequest.model_validate(opening)',
      'routes.PrepareRequest.model_validate(prepare)',
      'routes.ReacquireRequest.model_validate(reacquire)',
      'assert set(reacquire) == set(routes.ReacquireRequest.model_fields)',
      `holder = dict(held_by="Build", holder_session_id="${OLD}", holder_busy=False, holder_background=True, holder_state_since="2026-12-07T15:00:00Z")`,
      'uncommitted = [wt.UncommittedFiles(repo="alpha-api", paths=files, more=3)]',
      'tree = WorktreeEntry(worktree_id="wt", resource_id="repo", path="/work/branch", commit="a"*40, source_dirty=False, reused=True)',
      'pool = signature(PortAllocator).parameters',
      'held = [routes.Held(error=code, held_by=None, holder_session_id=None).model_dump(mode="json") for code in get_args(wt.HeldCode)]',
      'print(json.dumps(dict(paths={r.name:"/api/v1/factory"+r.path for r in routes.router.routes}, writers=sorted(wt.WRITERS),',
      '    part_limit=PROPOSAL_PART_LABEL_MAX_CHARS, limits=[pool["first"].default,pool["last"].default],',
      '    uncommitted_limit=wt.UNCOMMITTED_LIMIT, reserved=sorted(RESERVED_PORT_NAMES), refusals=sorted(get_args(RefusalCode)), held=held,',
      '    acquired=sorted(routes.Acquired.model_fields),',
      '    preview=wt.WorktreePreview(**holder,ports=ports,uncommitted=uncommitted).model_dump(mode="json"),',
      '    authority=wt.Authority(**holder,authorized=False).model_dump(mode="json"),',
      '    reasons=get_args(wt.HolderReason),',
      '    codex_holder=wt.WorktreePreview(**{**holder, "holder_busy": True}, holder_reason="holder_codex_terminal", ports=ports,',
      '        uncommitted=[]).model_dump(mode="json"),',
      '    prepared=PreparedFolders(worktrees=[tree],setup=None,ports=ports).model_dump(mode="json"))))',
    ];
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', lines.join('\n'),
      JSON.stringify([opening, prepare, reacquireBody(OLD, NEW), ports, files])], { encoding: 'utf8', timeout: 90_000 });
    const result = JSON.parse(output);
    expect(Object.values(result.paths)).toEqual(expect.arrayContaining([WORKTREE_PREVIEW_PATH, WORKTREE_AUTHORITY_PATH, WORKTREE_REACQUIRE_PATH]));
    expect(result.writers).toEqual(['build', 'debug', 'review'].filter(writesCode));
    expect(result.part_limit).toBe(PROPOSAL_PART_LABEL_MAX_CHARS);
    expect(result.limits).toEqual([41000, 49999]);
    expect(result.uncommitted_limit).toBe(UNCOMMITTED_LIMIT);
    expect(result.reserved).toEqual(RESERVED_PORT_NAMES.map(name => name.toLowerCase()).sort());
    expect(REFUSAL_CODES).toEqual(expect.arrayContaining(result.refusals));
    expect(result.held.map(parseHeld)).toEqual(HELD_CODES.map(error => ({ error, held_by: null, holder_session_id: null })));
    expect(result.acquired).toEqual(['acquired']);
    expect(validPreview(result.preview)).toBe(true);
    expect(result.preview.uncommitted).toEqual([{ repo: 'alpha-api', paths: files, more: 3 }]);
    expect(validAuthority(result.authority)).toBe(true);
    expect(result.authority.holder_reason).toBeNull();
    expect(result.reasons).toEqual([...HOLDER_REASONS]);
    expect(validPreview(result.codex_holder)).toBe(true);
    expect(result.codex_holder).toMatchObject({ holder_busy: true, holder_reason: 'holder_codex_terminal' });
    expect(parseWorktreesAnswer(result.prepared)).toMatchObject({ ports, worktrees: [{ reused: true }] });
  }, 90_000);
});

/* A checkout with no remote runs in place, and any other gets a worktree at
   its base branch, so the Codex read before the go names the ref by this
   rule (repositoryCheckout() in HostedStartComposer.tsx). */
describe('whether a repository has a remote', () => {
  const ch = (code: number) => String.fromCharCode(code);
  const rows: [string | null, string | null][] = [
    ['acme/app', null], ['acme/app', 'https://github.com/acme/app.git'], ['acme/app', 'git@github.com:acme/app.git'], ['acme/app', ''],
    ['acme/app', '/work/app'], ['acme/app', ' /work/app'], ['acme/app', `${ch(0x85)}/work/app`], ['acme/app', `${ch(0x3000)}/work/app`],
    ['acme/app', `${ch(0xfeff)}/work/app`], ['acme/app', 'C:\\work\\app'], ['acme/app', 'c:/work'], ['acme/app', 'C:work'], ['acme/app', '   '],
    ['group/sub/app', null], ['app', null], ['', null], [null, null], ['a//b', null], ['./b', null], ['a/..', null], ['/a/b', null], ['a/b/', null],
    ['a/b c', null], [`a/b${ch(0xa0)}`, null], [`a/b${ch(0x85)}`, null], [`a/b${ch(0x2028)}`, null], [`a/b${ch(0x1c)}`, null],
    [`a/b${ch(0x1f)}`, null], [`a/b${ch(0)}`, null], [`a/b${ch(0x7f)}`, null], [`a/b${ch(0xfeff)}`, null], [`a/b${ch(0x200b)}`, null],
    ['a/b\\c', null], ['a/b:c', null], ['a/b?', null], ['a/b#', null], ['a/b@c', null], ['ünï/cödé', null],
  ];

  it('reads a row with no repository or a source on this computer as one with none', () => {
    expect(hasRemoteIdentity({ repository: 'acme/app', source_url: 'https://github.com/acme/app.git' })).toBe(true);
    expect(hasRemoteIdentity({ repository: 'acme/app', source_url: '/work/app' })).toBe(false);
    expect(hasRemoteIdentity({ repository: 'app' })).toBe(false);
    expect(hasRemoteIdentity({})).toBe(false);
  });

  const sidecar = process.env.FACTORY_SIDECAR_CHECKOUT;
  it.skipIf(!sidecar)('answers as the paired sidecar’s has_remote_identity() does', () => {
    const lines = [
      'import json, sys',
      'from types import SimpleNamespace',
      'from cowork.factory.work_item_repositories import has_remote_identity',
      'rows = json.loads(sys.argv[1])',
      'print(json.dumps([has_remote_identity(resource=SimpleNamespace(repository=r, source_url=s)) for r, s in rows]))',
    ];
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', lines.join('\n'), JSON.stringify(rows)],
      { encoding: 'utf8', timeout: 90_000 });
    expect(rows.map(([repository, source_url]) => hasRemoteIdentity({ repository, source_url }))).toEqual(JSON.parse(output));
  }, 90_000);
});
