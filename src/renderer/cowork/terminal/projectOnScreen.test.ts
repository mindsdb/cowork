import { describe, expect, it } from 'vitest';
import { projectOnScreen, type ScreenPlace } from './projectOnScreen';

const general = { id: 'general', name: 'General', path: '/Users/me/General' };
const api = { id: 'api', name: 'api', path: '/Users/me/work/api' };
const web = { id: 'web', name: 'web', path: '/Users/me/work/web' };
type Project = typeof general;

const place = (over: Partial<ScreenPlace<Project>>): ScreenPlace<Project> => ({
  mode: 'cowork', codeSession: null, factoryProjectId: null, taskProject: null, projects: [general, api, web], selected: general, ...over,
});

describe('projectOnScreen', () => {
  it("reads the Code task's project in Code, else its folder, else the selection", () => {
    expect(projectOnScreen(place({ mode: 'code', codeSession: { project_id: 'api', source_path: '/elsewhere' } }))).toBe(api);
    expect(projectOnScreen(place({ mode: 'code', codeSession: { project_id: null, project_name: 'scratch', source_path: '/tmp/scratch' } })))
      .toEqual({ path: '/tmp/scratch', name: 'scratch' });
    expect(projectOnScreen(place({ mode: 'code', codeSession: null, taskProject: web }))).toBe(general);
  });

  it('reads the project Factory came from in Factory', () => {
    expect(projectOnScreen(place({ mode: 'factory', factoryProjectId: 'web' }))).toBe(web);
    expect(projectOnScreen(place({ mode: 'factory', factoryProjectId: 'gone' }))).toBe(general);
  });

  it("reads the Cowork task's project on a task, else the Projects page's selection", () => {
    expect(projectOnScreen(place({ taskProject: api }))).toBe(api);
    expect(projectOnScreen(place({}))).toBe(general);
    expect(projectOnScreen(place({ selected: null }))).toBeNull();
  });
});
