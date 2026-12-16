import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { folderPickerDefaultPath, folderPickOptions, type FolderPickerStart } from './folder-picker';

const HOME = path.join('/Users', 'me');
const DOCUMENTS = path.join(HOME, 'Documents');
const only = (...folders: string[]) => (folder: string) => folders.includes(folder);
const start = (values: Partial<FolderPickerStart>): FolderPickerStart => ({
  lastPicked: null, lastPickWasParent: false, home: HOME, documents: DOCUMENTS, exists: () => true, ...values,
});

describe('folderPickerDefaultPath', () => {
  it('opens on the first checkout folder that exists before anything was picked in this run', () => {
    expect(folderPickerDefaultPath(start({ exists: only(path.join(HOME, 'Developer'), DOCUMENTS) })))
      .toBe(path.join(HOME, 'Developer'));
    expect(folderPickerDefaultPath(start({ exists: only(path.join(HOME, 'Projects'), path.join(HOME, 'code')) })))
      .toBe(path.join(HOME, 'Projects'));
    expect(folderPickerDefaultPath(start({ exists: only(path.join(HOME, 'src'), DOCUMENTS) })))
      .toBe(path.join(HOME, 'src'));
  });

  it('opens on Documents when no checkout folder exists under home', () => {
    expect(folderPickerDefaultPath(start({ exists: only(DOCUMENTS) }))).toBe(DOCUMENTS);
  });

  it("opens on the app's Documents folder, wherever it is, when even that is missing", () => {
    const documents = path.join('/Volumes', 'Data', 'Documents');
    expect(folderPickerDefaultPath(start({ documents, exists: () => false }))).toBe(documents);
  });

  it('opens next to the folder picked last', () => {
    const picked = path.join(HOME, 'code', 'repo');
    expect(folderPickerDefaultPath(start({ lastPicked: picked }))).toBe(path.join(HOME, 'code'));
  });

  it('opens on the folder picked last when its parent is home or above it', () => {
    const projects = path.join(HOME, 'Projects');
    expect(folderPickerDefaultPath(start({ lastPicked: projects }))).toBe(projects);
  });

  it('opens on a checkout folder, not home, after home itself was picked', () => {
    expect(folderPickerDefaultPath(start({ lastPicked: HOME, exists: only(HOME, path.join(HOME, 'code')) })))
      .toBe(path.join(HOME, 'code'));
  });

  it('opens on a checkout folder, not beside or on a last pick that was deleted since', () => {
    const picked = path.join(HOME, 'work', 'gone');
    const code = path.join(HOME, 'code');
    expect(folderPickerDefaultPath(start({ lastPicked: picked, exists: only(path.join(HOME, 'work'), code) }))).toBe(code);
    expect(folderPickerDefaultPath(start({ lastPicked: picked, lastPickWasParent: true, exists: only(code) }))).toBe(code);
  });

  it('opens on the parent folder a clone went into, not beside it', () => {
    const parent = path.join(HOME, 'Projects', 'acme');
    expect(folderPickerDefaultPath(start({ lastPicked: parent, lastPickWasParent: true }))).toBe(parent);
    expect(folderPickerDefaultPath(start({ lastPicked: parent }))).toBe(path.join(HOME, 'Projects'));
  });

  it('never opens on home after a parent pick of home', () => {
    expect(folderPickerDefaultPath(start({ lastPicked: HOME, lastPickWasParent: true, exists: only(HOME, path.join(HOME, 'Projects')) })))
      .toBe(path.join(HOME, 'Projects'));
  });
});

describe('folderPickOptions', () => {
  it('accepts a canonical project ID for a repository import', () => {
    const project = 'abcdefab-1234-4123-a001-000000000001';
    expect(folderPickOptions({ repositoryImportProjectId: project.toUpperCase() }).repositoryImportProjectId).toBe(project);
    expect(folderPickOptions({ repositoryImportProjectId: 'wrong project' }).repositoryImportProjectId).toBeUndefined();
  });

  it('keeps the texts and the parent flag a clone pick sends', () => {
    const options = { title: 'Choose where to clone api', buttonLabel: 'Clone here', message: 'Cowork makes an api folder.', parent: true };
    expect(folderPickOptions(options)).toEqual(options);
  });

  it('keeps a text of 200 characters and drops one of 201', () => {
    const longest = 'a'.repeat(200);
    expect(folderPickOptions({ title: longest, message: `${longest}b` })).toEqual({
      title: longest, buttonLabel: undefined, message: undefined, parent: undefined,
    });
  });

  it.each([
    ['no options', undefined],
    ['null', null],
    ['a string', 'Choose'],
    ['an array', ['Choose']],
  ])('reads %s as no options', (_case, value) => {
    expect(folderPickOptions(value)).toEqual({});
  });

  it('ignores values of the wrong type', () => {
    expect(folderPickOptions({ title: 42, buttonLabel: { text: 'Open' }, message: ['x'], parent: 'yes', defaultPath: '/' })).toEqual({
      title: undefined, buttonLabel: undefined, message: undefined, parent: undefined,
    });
  });
});
