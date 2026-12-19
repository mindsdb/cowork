import { describe, expect, it } from 'vitest';
import { displayFolder, folderChoices, folderName, shellName, tabLabel } from './userTerminalLabels';

const HOME = '/Users/me';

describe('terminal labels', () => {
  it('labels a tab "shell · folder", with the home folder as ~, unless renamed', () => {
    expect(tabLabel({ name: null, shell: '/bin/zsh', folder: '/Users/me/Projects/cowork' }, HOME)).toBe('zsh · cowork');
    expect(tabLabel({ name: null, shell: '/opt/homebrew/bin/bash', folder: HOME }, HOME)).toBe('bash · ~');
    expect(tabLabel({ name: 'auth', shell: '/bin/zsh', folder: '/tmp' }, HOME)).toBe('auth');
    expect(shellName('/bin/zsh')).toBe('zsh');
    expect(folderName('/', HOME)).toBe('/');
    expect(folderName('/tmp/', HOME)).toBe('tmp');
  });

  it('writes a folder as a prompt does', () => {
    expect(displayFolder('/Users/me/Projects/cowork', HOME)).toBe('~/Projects/cowork');
    expect(displayFolder(HOME, HOME)).toBe('~');
    expect(displayFolder('/Users/meg/x', HOME)).toBe('/Users/meg/x');
    expect(displayFolder('/tmp', HOME)).toBe('/tmp');
  });

  it('lists this project, every other project and Home, each folder once', () => {
    const projects = Array.from({ length: 8 }, (_, i) => ({ path: `/Users/me/p${i}` }));
    const choices = folderChoices({ path: '/Users/me/p0' }, [...projects, { path: HOME }, { path: null }, { path: 'relative' }], HOME);
    expect(choices.map((c) => [c.label, c.hint])).toEqual([
      ['p0', 'project'], ['p1', null], ['p2', null], ['p3', null], ['p4', null], ['p5', null], ['p6', null], ['p7', null], ['', 'home'],
    ]);
    expect(folderChoices(null, [], HOME)).toEqual([{ folder: HOME, label: '', hint: 'home' }]);
  });

  it('adds the parent folder to projects whose folders share a name, this project included', () => {
    const projects = [{ path: '/Users/me/oss/api/' }, { path: '/Users/me/web' }, { path: '/Users/me/work/api' }];
    const choices = folderChoices({ path: '/Users/me/work/api' }, projects, HOME);
    expect(choices.map((c) => [c.folder, c.label, c.hint])).toEqual([
      ['/Users/me/work/api', 'work/api', 'project'],
      ['/Users/me/oss/api/', 'oss/api', null],
      ['/Users/me/web', 'web', null],
      [HOME, '', 'home'],
    ]);
  });

  it('writes the whole path for projects whose name and parent folder both match', () => {
    const projects = [{ path: '/Users/me/b/work/api' }, { path: '/Users/me/oss/api' }, { path: '/opt/a/work/api' }];
    const choices = folderChoices({ path: '/Users/me/a/work/api' }, projects, HOME);
    expect(choices.map((c) => [c.label, c.hint])).toEqual([
      ['~/a/work/api', 'project'],
      ['~/b/work/api', null],
      ['oss/api', null],
      ['/opt/a/work/api', null],
      ['', 'home'],
    ]);
  });
});
