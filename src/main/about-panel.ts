/* The About item of the app's menu bar: in the app menu on a Mac, and in the
 * Help menu elsewhere, where the bar has no app menu.
 *
 * The headline is the release week of the newest hot-updated component (UI,
 * server and agent). The App shell shows separately, since it updates through
 * a different channel. The Settings → Updates panel shows the same versions. */
import { app, type AboutPanelOptionsOptions, type MenuItemConstructorOptions } from 'electron';
import { SKEW_WARN_DAYS, unifiedVersion } from '../shared/version';

export interface AboutVersions {
  shell: string;
  /* The OTA bundle the window loaded, or null when it loaded the bundled one. */
  uiOta: string | null;
  server: string | null;
  anton: string | null;
}

export function aboutPanelOptions(
  { shell, uiOta, server, anton }: AboutVersions, iconPath: string, platform: NodeJS.Platform = process.platform,
): AboutPanelOptionsOptions {
  const unified = unifiedVersion([uiOta || shell, server, anton]);
  const lines = [
    `App shell ${shell}`,
    `UI ${uiOta ? `${uiOta} (OTA)` : `${shell} (bundled)`}`,
  ];
  if (server) lines.push(`Server ${server}`);
  if (anton) lines.push(`Agent ${anton}`);
  if (unified && unified.skewDays >= SKEW_WARN_DAYS) {
    lines.push(`⚠ components out of sync (${unified.skewDays} days apart)`);
  }
  const copyright = 'By MindsDB';
  const credits = `Autonomous AI Coworker\nhttps://mindsdb.com\n\n${lines.join('\n')}`;
  return {
    applicationName: 'MindsHub Cowork',
    applicationVersion: unified ? unified.label : shell,
    /* Linux's About dialog shows no credits, so its copyright text holds them. */
    ...(platform === 'linux' ? { copyright: `${credits}\n\n${copyright}` } : { copyright, credits }),
    /* A Mac takes the icon from the app bundle. */
    ...(platform === 'darwin' ? {} : { iconPath }),
  };
}

export function aboutMenuItem(readVersions: () => Promise<AboutVersions>, iconPath: string): MenuItemConstructorOptions {
  return {
    label: 'About MindsHub Cowork',
    click: async () => {
      app.setAboutPanelOptions(aboutPanelOptions(await readVersions(), iconPath));
      app.showAboutPanel();
    },
  };
}
