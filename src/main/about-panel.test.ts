import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MenuItem } from 'electron';

const app = vi.hoisted(() => ({ setAboutPanelOptions: vi.fn(), showAboutPanel: vi.fn() }));
vi.mock('electron', () => ({ app }));

import { aboutMenuItem, aboutPanelOptions } from './about-panel';

const VERSIONS = { shell: '2.26.12.28.1', uiOta: '2.26.12.29.1', server: '0.26.12.25.1', anton: null };
const LINES = 'Autonomous AI Coworker\nhttps://mindsdb.com\n\nApp shell 2.26.12.28.1\nUI 2.26.12.29.1 (OTA)\nServer 0.26.12.25.1';

describe('the About panel', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('lists the component versions in the credits on a Mac, which has its own icon', () => {
    expect(aboutPanelOptions(VERSIONS, '/assets/icon.png', 'darwin')).toEqual({
      applicationName: 'MindsHub Cowork', applicationVersion: '2026-W52', copyright: 'By MindsDB', credits: LINES,
    });
  });

  it('lists them in the credits on Windows, with the icon', () => {
    expect(aboutPanelOptions(VERSIONS, '/assets/icon.png', 'win32')).toMatchObject({ copyright: 'By MindsDB', credits: LINES, iconPath: '/assets/icon.png' });
  });

  it('lists them in the copyright text on Linux, whose dialog shows no credits', () => {
    const options = aboutPanelOptions(VERSIONS, '/assets/icon.png', 'linux');
    expect(options).toMatchObject({ copyright: `${LINES}\n\nBy MindsDB`, iconPath: '/assets/icon.png' });
    expect(options).not.toHaveProperty('credits');
  });

  it('names the bundled UI and falls back to the App shell version', () => {
    const { applicationVersion, credits } = aboutPanelOptions({ shell: '2.0.7', uiOta: null, server: null, anton: null }, '/i.png', 'darwin');
    expect(applicationVersion).toBe('2.0.7');
    expect(credits).toMatch(/\n\nApp shell 2\.0\.7\nUI 2\.0\.7 \(bundled\)$/);
  });

  it('reads the versions at the click, then shows the panel', async () => {
    const read = vi.fn(async () => VERSIONS);
    const item = aboutMenuItem(read, '/assets/icon.png');
    expect(item.label).toBe('About MindsHub Cowork');
    expect(read).not.toHaveBeenCalled();
    await item.click!({} as MenuItem, undefined, {} as KeyboardEvent);
    expect(app.setAboutPanelOptions).toHaveBeenCalledExactlyOnceWith(aboutPanelOptions(VERSIONS, '/assets/icon.png'));
    expect(app.showAboutPanel).toHaveBeenCalledOnce();
  });
});
