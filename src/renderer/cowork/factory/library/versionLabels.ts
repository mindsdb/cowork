import { currentLocale, useTranslation } from '../../../lib/i18n';
import { agentNameOf, type NamedSession } from '../agents/agentNames';
import { dayLabel, type Translate } from '../inbox/inboxLabels';
import { useInboxSnapshot } from '../inbox/inboxSnapshot';
import type { PageVersion } from './pages';
import type { VersionEntry } from './versionEntries';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/* The time of day a stale panel's last load answered, such as "10:41 PM",
   as the Inbox writes it. */
export function clockTime(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString(currentLocale(), { hour: 'numeric', minute: '2-digit' });
}

/* When something happened: "just now" within the minute, "2 min ago" within the hour, else its day and time. `t` reads factoryLibrary. */
export function timeAgo(t: Translate, time: string, now: number, locale: string): string {
  const elapsed = now - Date.parse(time);
  if (elapsed < MINUTE) return t('common.justNow', { ns: 'app' });
  if (elapsed < HOUR) return t('history.minutesAgo', { count: Math.floor(elapsed / MINUTE) });
  return dayLabel(time, now, locale);
}

export interface VersionLabels {
  /* Who saved the version: the page's agent or another agent, "You", or "Your editor". */
  who: (version: PageVersion) => string;
  /* What the version did, such as "Add the cause" or "restored version 2",
     or null for a version that names nothing. */
  detail: (version: PageVersion) => string | null;
  /* The line under an entry's "Version N": who saved it, then what it did,
     such as "Build · Add the cause", "You · restored version 2" or, for a run
     of the user's saves, "You · edited the page". */
  byline: (entry: VersionEntry, newest: boolean) => string;
  /* A diff side's header, such as "Version 6 · Build". */
  side: (version: PageVersion) => string;
  /* When the version was saved, as `at` names its time. */
  when: (version: PageVersion, now: number) => string;
  /* An ISO time: "just now", then "1 min ago" within the hour, else as dayLabel writes it:
     "today, 9:02 PM" later the same day, "Sat, Dec 12" one to six calendar
     days back, then "Dec 5". */
  at: (time: string, now: number) => string;
}

/* The page whose versions the labels name. */
export interface VersionLabelsPage {
  /* The page's writer's name. */
  agent: string | null;
  /* The writer's session. */
  writerSessionId: string | null;
  /* The version an open edit's draft started from. The entry that holds it
     reads "You · your edit starts here", unless it is the newest entry and a
     run, which the open edit's own saves go on adding to. The version's diff
     side reads "Version 5 · you". Absent while the page shows in Read. */
  editBase?: number;
}

/* The session an `external` version names as the suspect of the outside
   edit: by its kind, else its name at capture, else its id. Null when the version names none. */
export function suspectedWriter(t: Translate, sessions: readonly NamedSession[], version: PageVersion): string | null {
  if (version.actor.kind !== 'external' || !version.actor.id) return null;
  return agentNameOf(t, sessions, { sessionId: version.actor.id, name: version.actor.name ?? '' }) || version.actor.id;
}

/* The writer's `session` versions show the writer's name. Another agent's,
   such as one started to update the page or the work item's Plan on
   its description, show that agent's label, else its launch name. */
export function useVersionLabels({ agent, writerSessionId, editBase }: VersionLabelsPage): VersionLabels {
  const { t } = useTranslation('factoryLibrary');
  const sessions = useInboxSnapshot()?.sessions ?? [];
  function who(version: PageVersion): string {
    if (version.actor.kind === 'user') return t('history.you');
    if (version.actor.kind === 'external') return t(version.actor.provider === 'linear' ? 'findingsSync.location' : 'history.editor');
    if (version.actor.kind === 'auto') return t('history.auto');
    if (version.actor.id !== writerSessionId) {
      return agentNameOf(t, sessions, { sessionId: version.actor.id, name: version.actor_name ?? '', flowAgent: version.actor_flow_agent })
        || version.actor.id || t('history.agent');
    }
    return agent || version.actor.id || t('history.agent');
  }
  function detail(version: PageVersion): string | null {
    if (version.restored_from !== null) return t('history.restored', { version: version.restored_from });
    if (version.actor.kind === 'external') {
      if (version.actor.provider === 'linear') return null;
      const writer = suspectedWriter(t, sessions, version);
      return writer ? t('history.outsideSuspected', { writer }) : t('history.outside');
    }
    return version.summary;
  }
  const at = (time: string, now: number) => timeAgo(t, time, now, currentLocale());
  return {
    who,
    detail,
    byline: ({ first, version, run }, newest) => {
      const startsEdit = editBase !== undefined && first <= editBase && editBase <= version.version;
      if (startsEdit && !(run && newest)) return t('edit.baseByline');
      const what = run ? t('history.edited') : detail(version);
      return what ? t('history.byline', { who: who(version), detail: what }) : who(version);
    },
    side: version => version.version === editBase
      ? t('edit.baseSide', { version: version.version })
      : t('history.side', { version: version.version, who: who(version) }),
    when: (version, now) => at(version.created_at, now),
    at,
  };
}
