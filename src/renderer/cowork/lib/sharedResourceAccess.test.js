import { describe, expect, it } from 'vitest';

import {
  OTHER_ACTOR_LABEL,
  UNKNOWN_ACTOR_LABEL,
  actorLabel,
  canRunProject,
  canUseSharedResource,
  canWriteProjectFiles,
  findDefaultProject,
  findPersonalProject,
  isPersonalProject,
  isReservedProject,
  isReservedProjectName,
  isUndeletableProject,
  sharedResourceAttribution,
} from './sharedResourceAccess';

describe('shared resource access', () => {
  it('honours explicit server capability decisions', () => {
    const resource = { capabilities: { canEdit: false, canDelete: true } };
    expect(canUseSharedResource(resource, 'canEdit', false)).toBe(false);
    expect(canUseSharedResource(resource, 'canDelete', true)).toBe(true);
  });

  it('fails closed without a capability in web mode and preserves desktop', () => {
    expect(canUseSharedResource({}, 'canEdit', true)).toBe(false);
    expect(canUseSharedResource({}, 'canEdit', false)).toBe(true);
  });

  it('reserves only General in hosted Cowork while preserving desktop default', () => {
    expect(isReservedProjectName('general', true)).toBe(true);
    expect(isReservedProjectName('default', true)).toBe(false);
    expect(isReservedProjectName('default', false)).toBe(true);
  });

  it('prefers an actor email, the only actor the server names', () => {
    expect(actorLabel({ userId: 'user-1', email: 'member@example.com' }))
      .toBe('member@example.com');
  });

  it('never shows the raw user id of an actor the server did not name', () => {
    const id = '6f0d2e4a-4d4a-4d0e-93f6-9c4a1f2b7e10';
    expect(actorLabel({ userId: id, email: null })).toBe(OTHER_ACTOR_LABEL);
    expect(actorLabel({ user_id: id })).toBe(OTHER_ACTOR_LABEL);
    expect(actorLabel({ userId: id, email: '' })).not.toContain(id);
  });

  it('labels an actor with neither an email nor an id as unknown', () => {
    expect(actorLabel({})).toBe(UNKNOWN_ACTOR_LABEL);
    expect(actorLabel({ userId: null, email: null })).toBe(UNKNOWN_ACTOR_LABEL);
  });

  it('reports no actor at all as empty so attribution can drop out', () => {
    expect(actorLabel(null)).toBe('');
    expect(actorLabel(undefined)).toBe('');
    expect(sharedResourceAttribution({
      attribution: { createdBy: null, lastModifiedBy: null, lastModifiedAt: null },
    })).toBeNull();
  });

  it('normalises nested attribution', () => {
    expect(sharedResourceAttribution({
      attribution: {
        createdBy: { userId: 'creator' },
        lastModifiedBy: { userId: 'editor', email: 'editor@example.com' },
        lastModifiedAt: '2026-08-29T10:00:00Z',
      },
    })).toEqual({
      createdBy: OTHER_ACTOR_LABEL,
      lastModifiedBy: 'editor@example.com',
      lastModifiedAt: '2026-08-29T10:00:00Z',
    });
  });

  it('resolves snake_case attribution the same as camelCase', () => {
    expect(sharedResourceAttribution({
      attribution: {
        created_by: { user_id: 'creator', email: 'creator@example.com' },
        last_modified_by: { user_id: 'editor', email: 'editor@example.com' },
        last_modified_at: '2026-08-29T10:00:00Z',
      },
    })).toEqual({
      createdBy: 'creator@example.com',
      lastModifiedBy: 'editor@example.com',
      lastModifiedAt: '2026-08-29T10:00:00Z',
    });
  });

  it('finds the default project by is_default before the name general', () => {
    const own = { name: '_general-abc', is_default: true };
    const org = { name: 'general' };
    expect(findDefaultProject([org, own])).toBe(own);
    expect(findDefaultProject([org])).toBe(org);
    expect(findDefaultProject([{ name: 'other' }])).toBeNull();
    expect(findDefaultProject(null)).toBeNull();
  });

  /* ENG-5823: the default is whichever private project the person picked;
     until then (or on an older server) their built-in project. Never the
     org's General while either exists. */
  it('prefers the picked default, then the built-in project, then general', () => {
    const org = { name: 'general', is_default: false, is_personal: false };
    const personal = { name: '_general-abc', is_personal: true, is_default: false };
    const picked = { name: 'research', is_personal: false, is_default: true };
    expect(findDefaultProject([org, personal, picked])).toBe(picked);
    expect(findDefaultProject([org, personal])).toBe(personal);
    // An older server: no is_personal, the slug says it.
    expect(findDefaultProject([org, { name: '_general-xyz' }])).toEqual({ name: '_general-xyz' });
  });

  it('puts copies in the built-in project, whatever the default', () => {
    const personal = { name: '_general-abc', is_personal: true };
    const picked = { name: 'research', is_default: true };
    expect(findPersonalProject([{ name: 'general' }, picked, personal])).toBe(personal);
    expect(findPersonalProject([{ name: 'general' }])).toEqual({ name: 'general' });
  });

  it('knows the built-in project by is_personal, or by its slug on an older server', () => {
    expect(isPersonalProject({ name: '_general-abc', is_personal: true })).toBe(true);
    expect(isPersonalProject({ name: '_general-abc' })).toBe(true);
    expect(isPersonalProject({ name: '_general-abc', is_personal: false })).toBe(false);
    expect(isPersonalProject({ name: 'general' })).toBe(false);
    expect(isPersonalProject(null)).toBe(false);
  });

  it('reserves only the org General; the built-in project is renamable but not deletable', () => {
    const personal = { name: '_general-abc', is_personal: true, is_default: true };
    expect(isReservedProject(personal)).toBe(false);
    expect(isUndeletableProject(personal)).toBe(true);
    expect(isReservedProject({ name: 'general' })).toBe(true);
    expect(isUndeletableProject({ name: 'general' })).toBe(true);
    // A picked default can be deleted: the built-in project takes over.
    expect(isUndeletableProject({ name: 'research', is_default: true })).toBe(false);
    expect(isReservedProject({ name: 'reports' })).toBe(false);
    expect(isReservedProject(null)).toBe(false);
  });
});

// A viewer of a shared project (ENG-5283) starts no task in it and writes none
// of its files. An older server sends neither key, and its projects stay usable.
describe('project viewer capabilities', () => {
  it.each([
    [{ canRun: false, canWriteFiles: false }, false, false],
    [{ canRun: true, canWriteFiles: true }, true, true],
    [{ canRun: true, canWriteFiles: false }, true, false],
    [{ canEditInstructions: true }, true, true],
    [undefined, true, true],
  ])('capabilities %j: runs %s, writes files %s', (capabilities, runs, writes) => {
    const project = { id: 'p', name: 'planning', capabilities };
    expect(canRunProject(project)).toBe(runs);
    expect(canWriteProjectFiles(project)).toBe(writes);
  });
});
