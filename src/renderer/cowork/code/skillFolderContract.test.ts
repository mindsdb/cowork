import { execFileSync } from 'node:child_process';
import { describe, expect, expectTypeOf, it } from 'vitest';

import { STANDARD_KINDS, type StandardKind } from '../../../shared/factory-contract';
import type {
  SkillLibraryItem, SkillLibrarySource, SkillSourceFolderStatus, TeamSkillFolderDocument, TeamSkillFolderFile,
  TeamSkillFolderWrite,
} from './api';
import {
  isSkillFolderRefusal, SKILL_FOLDER_REFUSAL_STATUS, SKILL_FOLDER_REFUSALS, SKILL_SOURCE_FOLDER_PATH, SKILL_SOURCE_KINDS,
  skillSourceFolderPath, TEAM_SKILL_FOLDER_PATH, TEAM_SKILL_FOLDERS_MARKER, type SkillFolderRefusal, type SkillSourceKind,
} from './skillFolderContract';
import { FACTORY_API_MARKERS } from '../factory/factoryVersion';

/* Every field of each body, so a field added or renamed on either side fails here. */
const STATUS_FIELDS = {
  source_id: true, branch: true, on_source_branch: true, uncommitted: true, uncommitted_count: true, unapplied_commit: true,
} satisfies Record<keyof SkillSourceFolderStatus, true>;
const FILE_FIELDS = { path: true, size: true, sha256: true } satisfies Record<keyof TeamSkillFolderFile, true>;
const DOCUMENT_FIELDS = {
  item_id: true, source_id: true, skill_path: true, files: true, selected_path: true, content: true, sha256: true,
} satisfies Record<keyof TeamSkillFolderDocument, true>;
const WRITE_FIELDS = { item_id: true, path: true, content: true, base_sha256: true } satisfies Record<keyof TeamSkillFolderWrite, true>;

/* Every kind of library item, in the order the sidecar's model lists them. */
const ITEM_KINDS = ['skill', 'instructions', 'workflow', 'standard'] as const satisfies readonly SkillLibraryItem['kind'][];

const SHA = 'a'.repeat(64);
/* One body of each model, as the desktop reads and sends them. */
const STATUS: SkillSourceFolderStatus = {
  source_id: 'src_3f9a1c2e', branch: 'main', on_source_branch: true, uncommitted: ['kickoff-ticket/SKILL.md'],
  uncommitted_count: 1, unapplied_commit: false,
};
const DETACHED: SkillSourceFolderStatus = { ...STATUS, branch: null, on_source_branch: false, uncommitted: [], uncommitted_count: 0 };
const DOCUMENT: TeamSkillFolderDocument = {
  item_id: 'src_3f9a1c2e:kickoff-ticket/SKILL.md', source_id: 'src_3f9a1c2e', skill_path: 'kickoff-ticket',
  files: [{ path: 'SKILL.md', size: 12, sha256: SHA }, { path: 'references/checks.md', size: 30, sha256: SHA }],
  selected_path: 'SKILL.md', content: '# Kickoff\n', sha256: SHA,
};
const WRITE: TeamSkillFolderWrite = {
  item_id: DOCUMENT.item_id, path: 'SKILL.md', content: '# Kickoff\r\n', base_sha256: SHA,
};

describe('the team skill folder contract', () => {
  it('pins each refusal code to its status', () => {
    expect(SKILL_FOLDER_REFUSAL_STATUS).toEqual({
      skill_source_not_found: 404,
      skill_source_unavailable: 409,
      skill_item_not_found: 404,
      skill_source_not_folder: 409,
      skill_folder_unavailable: 409,
      skill_folder_unreadable: 409,
      skill_folder_git_unreadable: 503,
      skill_file_not_listed: 404,
      skill_file_changed: 409,
      skill_file_invalid: 422,
      skill_file_unwritable: 409,
    });
    expect(SKILL_FOLDER_REFUSALS).toEqual(Object.keys(SKILL_FOLDER_REFUSAL_STATUS));
    expectTypeOf<SkillFolderRefusal>().toEqualTypeOf<
      'skill_source_not_found' | 'skill_source_unavailable' | 'skill_item_not_found' | 'skill_source_not_folder'
      | 'skill_folder_unavailable' | 'skill_folder_unreadable' | 'skill_folder_git_unreadable' | 'skill_file_not_listed'
      | 'skill_file_changed' | 'skill_file_invalid' | 'skill_file_unwritable'
    >();
  });

  it('tells a folder refusal from any other code', () => {
    for (const code of SKILL_FOLDER_REFUSALS) expect(isSkillFolderRefusal(code)).toBe(true);
    expect(isSkillFolderRefusal('settings_changed')).toBe(false);
    expect(isSkillFolderRefusal('toString')).toBe(false);
    expect(isSkillFolderRefusal(undefined)).toBe(false);
    expect(isSkillFolderRefusal(null)).toBe(false);
  });

  it('pins the source kinds, and types the listing field by them', () => {
    expect(SKILL_SOURCE_KINDS).toEqual(['folder', 'git']);
    expectTypeOf<SkillSourceKind>().toEqualTypeOf<'folder' | 'git'>();
    expectTypeOf<SkillLibrarySource['kind']>().toEqualTypeOf<SkillSourceKind | undefined>();
  });

  it("types a library item's `actionable` as a flag a sidecar may leave out", () => {
    expectTypeOf<SkillLibraryItem['actionable']>().toEqualTypeOf<boolean | undefined>();
  });

  it("types a library item's kinds, and which standard it is", () => {
    expectTypeOf<SkillLibraryItem['kind']>().toEqualTypeOf<typeof ITEM_KINDS[number]>();
    expectTypeOf<SkillLibraryItem['standard']>().toEqualTypeOf<StandardKind | null | undefined>();
  });

  it("pins the routes as the sidecar's coding router names them, and encodes a source id", () => {
    expect(SKILL_SOURCE_FOLDER_PATH).toBe('/skills/sources/{source_id}/folder');
    expect(TEAM_SKILL_FOLDER_PATH).toBe('/skills/library/folder');
    expect(skillSourceFolderPath('src/1 a')).toBe('/skills/sources/src%2F1%20a/folder');
  });

  it('lists the marker among the Factory API markers this build is written against', () => {
    expect(TEAM_SKILL_FOLDERS_MARKER).toBe('team-skill-folders');
    expect(FACTORY_API_MARKERS).toContain(TEAM_SKILL_FOLDERS_MARKER);
  });
});

/* FACTORY_SIDECAR_CHECKOUT names a cowork-server checkout. The run checks
   the codes and statuses against its SkillFolderRefusal and
   SKILL_FOLDER_REFUSAL_STATUS, each body against its model, the source kind
   against SkillLibrarySource's `kind`, SkillLibraryItem's `kind`, its
   `standard` as one of STANDARD_KINDS or None and its `actionable` as a flag
   that defaults to true, and the routes and their methods against the
   coding router. */
const sidecar = process.env.FACTORY_SIDECAR_CHECKOUT;

it.skipIf(!sidecar)("matches the paired sidecar's folder refusals, models, source and item kinds and routes", () => {
  const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
    'import json, sys, typing',
    'from cowork.api.v1.endpoints import coding',
    'from cowork.coding.skill_folder_contract import SKILL_FOLDER_REFUSAL_STATUS, SkillFolderRefusal',
    'from cowork.coding.skill_models import (',
    '    SkillLibraryItem, SkillLibrarySource, SkillSourceFolderStatus, TeamSkillFolderDocument, TeamSkillFolderFile,',
    '    TeamSkillFolderWrite,',
    ')',
    'actionable = SkillLibraryItem.model_fields["actionable"]',
    'payload = json.load(sys.stdin)',
    'for body in payload["statuses"]:',
    '    SkillSourceFolderStatus.model_validate(body)',
    'TeamSkillFolderDocument.model_validate(payload["document"])',
    'TeamSkillFolderWrite.model_validate(payload["write"])',
    'paths = set(payload["paths"])',
    'routes = sorted([route.path, sorted(set(route.methods) - {"HEAD"})] for route in coding.router.routes',
    '                if getattr(route, "path", None) in paths)',
    'print(json.dumps({',
    '    "refusals": {member.value: SKILL_FOLDER_REFUSAL_STATUS[member] for member in SkillFolderRefusal},',
    '    "fields": {',
    '        "status": sorted(SkillSourceFolderStatus.model_fields),',
    '        "file": sorted(TeamSkillFolderFile.model_fields),',
    '        "document": sorted(TeamSkillFolderDocument.model_fields),',
    '        "write": sorted(TeamSkillFolderWrite.model_fields),',
    '    },',
    '    "kinds": list(typing.get_args(SkillLibrarySource.model_fields["kind"].annotation)),',
    '    "item_kinds": list(typing.get_args(SkillLibraryItem.model_fields["kind"].annotation)),',
    '    "standards": [None if slot is type(None) else [member.value for member in slot]',
    '                  for slot in typing.get_args(SkillLibraryItem.model_fields["standard"].annotation)],',
    '    "actionable": [actionable.annotation.__name__, actionable.default],',
    '    "routes": routes,',
    '}))',
  ].join('\n')], {
    input: JSON.stringify({
      statuses: [STATUS, DETACHED], document: DOCUMENT, write: WRITE, paths: [SKILL_SOURCE_FOLDER_PATH, TEAM_SKILL_FOLDER_PATH],
    }),
    encoding: 'utf8',
    timeout: 25_000,
  });
  expect(JSON.parse(output)).toEqual({
    refusals: SKILL_FOLDER_REFUSAL_STATUS,
    fields: {
      status: Object.keys(STATUS_FIELDS).sort(),
      file: Object.keys(FILE_FIELDS).sort(),
      document: Object.keys(DOCUMENT_FIELDS).sort(),
      write: Object.keys(WRITE_FIELDS).sort(),
    },
    kinds: [...SKILL_SOURCE_KINDS],
    item_kinds: [...ITEM_KINDS],
    standards: [[...STANDARD_KINDS], null],
    actionable: ['bool', true],
    routes: [
      [TEAM_SKILL_FOLDER_PATH, ['GET']],
      [TEAM_SKILL_FOLDER_PATH, ['PUT']],
      [SKILL_SOURCE_FOLDER_PATH, ['GET']],
    ],
  });
}, 30_000);
