// Schedule ideas for the empty Scheduled Tasks page (ENG-4937), as the empty
// Artifacts page offers the gallery's examples. Each opens New schedule with
// its title, prompt, cadence and time filled in, for the person to adjust.
//
// Copy lives in the `projects` catalog under `scheduleStarters.<id>`
// (title, description, prompt). `days` are JS getDay() numbers, used by a
// weekly cadence. `desktopOnly` ideas need the person's own files, which a
// hosted workspace can't reach.

export const SCHEDULE_STARTERS = [
  { id: 'competitiveIntel', icon: 'chartColumn', cadence: 'weekly', time: '09:00', days: [1] },
  { id: 'morningBriefing', icon: 'sun', cadence: 'daily', time: '07:30' },
  { id: 'pipelineWatchdog', icon: 'eye', cadence: 'weekdays', time: '09:00' },
  { id: 'priceTracking', icon: 'power', cadence: 'daily', time: '17:00' },
  { id: 'inboxBrief', icon: 'mail', cadence: 'weekdays', time: '08:00' },
  { id: 'fileOrganization', icon: 'openFolder', cadence: 'weekly', time: '18:00', days: [5], desktopOnly: true },
  { id: 'crmHygiene', icon: 'people', cadence: 'weekdays', time: '08:30' },
  { id: 'financialRollup', icon: 'table', cadence: 'weekly', time: '15:00', days: [5] },
  { id: 'teamStatus', icon: 'presentation', cadence: 'weekly', time: '09:00', days: [1] },
];

/** The ideas this surface can run: the desktop-only ones are left out on web. */
export function scheduleStarters({ isWeb = false } = {}) {
  return SCHEDULE_STARTERS.filter((starter) => !(isWeb && starter.desktopOnly));
}

/** What New schedule starts from for `starter`: copy from `t`, the rest as set. */
export function starterDraft(starter: typeof SCHEDULE_STARTERS[number], t: (key: string) => string) {
  return {
    title: t(`scheduleStarters.${starter.id}.title`),
    prompt: t(`scheduleStarters.${starter.id}.prompt`),
    cadence: starter.cadence,
    time: starter.time,
    ...(starter.days ? { days: starter.days, weekday: starter.days[0] } : {}),
  };
}
