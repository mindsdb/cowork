import { describe, expect, it } from 'vitest';

import { MalformedBody } from '../health/parseHelpers';
import {
  libraryFolderFailure, parseLibraryFolder, parseLibraryFolderListing, parseRefusal, shortPagePath,
} from './libraryFolder';

const SETTING = {
  project_id: 'alpha', folder: '/Users/me/notes', saved_at: '2026-12-09T20:00:00Z',
  listed_at: '2026-12-09T20:00:01Z', over_limit_at: null, over_limit: null, file_limit: 10_000, entry_limit: 200_000,
};
const OVER_LIMIT_AT = '2026-12-09T21:00:00Z';

/* A failed call as api.js's req rejects it: an Error with the HTTP status and
   the parsed JSON body. */
function refusal(status: number, body: unknown) {
  return Object.assign(new Error('refused'), { status, code: null, body });
}

describe("the Library folder's answers", () => {
  it('reads a setting and a listing the contract names', () => {
    expect(parseLibraryFolder(SETTING)).toEqual(SETTING);
    expect(parseLibraryFolder({ ...SETTING, folder: null, saved_at: null, listed_at: null }))
      .toMatchObject({ folder: null, saved_at: null, listed_at: null });
    expect(parseLibraryFolderListing({ ...SETTING, listed: 4 })).toEqual({ ...SETTING, listed: 4 });
  });

  it.each(['markdown_files', 'entries'])('reads a setting found over the %s limit', (limit) => {
    const over = { ...SETTING, over_limit_at: OVER_LIMIT_AT, over_limit: limit };
    expect(parseLibraryFolder(over)).toEqual(over);
    expect(parseLibraryFolderListing({ ...over, listed: 0 })).toEqual({ ...over, listed: 0 });
  });

  it.each([
    ['a missing project id', { ...SETTING, project_id: undefined }],
    ['an empty folder', { ...SETTING, folder: '' }],
    ['a missing folder', { ...SETTING, folder: undefined }],
    ['a fractional limit', { ...SETTING, file_limit: 1.5 }],
    ['a negative limit', { ...SETTING, file_limit: -1 }],
    ['a missing entry limit', { ...SETTING, entry_limit: undefined }],
    ['a fractional entry limit', { ...SETTING, entry_limit: 1.5 }],
    ['a missing over-limit kind', { ...SETTING, over_limit: undefined }],
    ['an unknown over-limit kind', { ...SETTING, over_limit_at: OVER_LIMIT_AT, over_limit: 'files' }],
    ['an over-limit time without its kind', { ...SETTING, over_limit_at: OVER_LIMIT_AT }],
    ['an over-limit kind without its time', { ...SETTING, over_limit: 'entries' }],
    ['a list', [SETTING]],
  ])('refuses a setting with %s', (_label, body) => {
    expect(() => parseLibraryFolder(body)).toThrow(MalformedBody);
  });

  it('refuses a listing without its count', () => {
    expect(() => parseLibraryFolderListing(SETTING)).toThrow(MalformedBody);
  });

  it('reads each refusal with the extra its code carries', () => {
    expect(parseRefusal({ error: 'library_folder_link' })).toEqual({ error: 'library_folder_link' });
    expect(parseRefusal({ error: 'library_folder_worktrees_folder' })).toEqual({ error: 'library_folder_worktrees_folder' });
    expect(parseRefusal({ error: 'library_folder_memory_folder', project_name: 'auth' }))
      .toEqual({ error: 'library_folder_memory_folder' });
    expect(parseRefusal({ error: 'library_folder_agent_config' })).toEqual({ error: 'library_folder_agent_config' });
    expect(parseRefusal({ error: 'library_folder_in_use', project_name: 'auth', other: 1 }))
      .toEqual({ error: 'library_folder_in_use', project_name: 'auth' });
    expect(parseRefusal({ error: 'library_folder_too_large', limit: 10_000 }))
      .toEqual({ error: 'library_folder_too_large', limit: 10_000 });
    expect(parseRefusal({ error: 'library_folder_file_exists', path: 'a.md' }))
      .toEqual({ error: 'library_folder_file_exists', path: 'a.md' });
    expect(parseRefusal({ error: 'library_folder_unreadable', path: 'a.md' })).toEqual({ error: 'library_folder_unreadable' });
    expect(parseRefusal({ error: 'library_folder_unwritable' })).toEqual({ error: 'library_folder_unwritable' });
    expect(parseRefusal({ error: 'library_folder_too_many_entries', limit: 200_000 }))
      .toEqual({ error: 'library_folder_too_many_entries', limit: 200_000 });
    expect(parseRefusal({ error: 'library_folder_page_file_unkept', path: 'findings/b.md' }))
      .toEqual({ error: 'library_folder_page_file_unkept', path: 'findings/b.md' });
    expect(parseRefusal({ error: 'library_folder_images_read_only' })).toEqual({ error: 'library_folder_images_read_only' });
    expect(parseRefusal({ error: 'library_folder_images_link' })).toEqual({ error: 'library_folder_images_link' });
    expect(parseRefusal({ error: 'library_folder_images_not_a_folder' })).toEqual({ error: 'library_folder_images_not_a_folder' });
    expect(parseRefusal({ error: 'library_folder_image_exists', path: 'images/0f8e2a4c9b1d4e6f8a2c4e6b8d0f1a3c.png' }))
      .toEqual({ error: 'library_folder_image_exists', path: 'images/0f8e2a4c9b1d4e6f8a2c4e6b8d0f1a3c.png' });
    expect(parseRefusal({ error: 'library_folder_images_unreadable' })).toEqual({ error: 'library_folder_images_unreadable' });
  });

  it.each([
    ['an unknown code', { error: 'library_folder_unknown' }],
    ['a project refusal without its project', { error: 'library_folder_project_folder' }],
    ['a size refusal without its limit', { error: 'library_folder_too_large' }],
    ['a file refusal without its path', { error: 'library_folder_file_exists' }],
    ['an entry refusal without its limit', { error: 'library_folder_too_many_entries' }],
    ['an entry refusal with a fractional limit', { error: 'library_folder_too_many_entries', limit: 1.5 }],
    ['an unkept page refusal without its path', { error: 'library_folder_page_file_unkept' }],
    ['an unkept page refusal with an empty path', { error: 'library_folder_page_file_unkept', path: '' }],
    ['an image refusal without its path', { error: 'library_folder_image_exists' }],
    ['a string', 'library_folder_link'],
  ])('refuses %s', (_label, detail) => {
    expect(() => parseRefusal(detail)).toThrow(MalformedBody);
  });

  it.each([
    ['a named 409', refusal(409, { detail: { error: 'library_folder_already_set' } }),
      { kind: 'refused', refusal: { error: 'library_folder_already_set' } }],
    ['an unnamed 409', refusal(409, { detail: { error: 'conflict' } }), { kind: 'failed' }],
    ['a 409 without a body', refusal(409, null), { kind: 'failed' }],
    ['the routes\' 404 for a project that no longer exists', refusal(404, { detail: 'not_found' }), { kind: 'gone' }],
    ['a 404 from a sidecar without the routes', refusal(404, { detail: 'Not Found' }), { kind: 'failed' }],
    ['a 404 without a body', refusal(404, null), { kind: 'failed' }],
    ['a 401', refusal(401, null), { kind: 'access' }],
    ['a 403', refusal(403, null), { kind: 'access' }],
    ['a 500', refusal(500, null), { kind: 'failed' }],
    ['a network failure', new TypeError('Failed to fetch'), { kind: 'failed' }],
    ['a malformed answer', new MalformedBody(), { kind: 'failed' }],
  ])('names %s', (_label, error, failure) => {
    expect(libraryFolderFailure(error)).toEqual(failure);
  });

  it('cuts each page id in a path to pg_… and leaves other names alone', () => {
    const id = 'pg_0123456789abcdef0123456789abcdef';
    expect(shortPagePath(`findings/2026-12-04-clock-${id}.md`)).toBe('findings/2026-12-04-clock-pg_….md');
    expect(shortPagePath(`${id}/${id}.md`)).toBe('pg_…/pg_….md');
    expect(shortPagePath('notes/pg_short.md')).toBe('notes/pg_short.md');
  });
});
