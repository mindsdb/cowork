import { useTranslation } from '../../lib/i18n';

// The voice feed (ENG-5836 P4), made visible: one line per goal of the call (main's context store, nav
// `feed`), newest last, with how it went; and what Anton told the person when no call was up
// (`kind: "tell"`). In the call's card while a call is up, and on its own in the same corner when
// there is no call but something new to see. `cards` is nav `feed`'s `cards`.

const SHOWN = 5;
const STATUS_KEY: Record<string, string> = { working: 'voiceFeed.working', done: 'voiceFeed.done', failed: 'voiceFeed.failed', asked: 'voiceFeed.asked' };
// Who served it (draft.12 tiers): on the screen, an answer from the screen, or Anton.
const TIER_KEY: Record<string, string> = { act: 'voiceFeed.tierAct', think: 'voiceFeed.tierThink', agent: 'voiceFeed.tierAgent' };

type FeedCard = { id: string; text: string; kind?: string; status?: string; tier?: string; goal_id?: string; after?: string; part?: boolean };

type VoiceFeedProps = { cards?: FeedCard[]; agentLabel?: string; standalone?: boolean };

/* A compound request's later part (`after`: the goal it follows) right under that goal: one group (draft.13). */
export function grouped(cards: FeedCard[]): FeedCard[] {
  const out: FeedCard[] = [];
  for (const c of cards) {
    const lead = c.after ? out.findIndex((x) => x.goal_id === c.after) : -1;
    if (lead < 0) { out.push(c); continue; }
    let at = lead + 1;
    while (at < out.length && out[at].after === c.after) at += 1;
    out.splice(at, 0, { ...c, part: true });
  }
  return out;
}

export default function VoiceFeed({ cards = [], agentLabel = 'Anton', standalone = false }: VoiceFeedProps) {
  const { t } = useTranslation('chat');
  const shown = grouped((Array.isArray(cards) ? cards : []).filter((c) => c && String(c.text || '').trim())).slice(-SHOWN);
  if (!shown.length) return null;
  return (
    <section className={`voice-feed${standalone ? ' voice-feed--standalone' : ''}`} aria-label={t('voiceFeed.title')}>
      {standalone && <div className="voice-feed__title">{t('voiceFeed.title')}</div>}
      <ol className="voice-feed__list">
        {shown.map((c) => (
          <li key={c.id} className={`voice-feed__item is-${c.kind === 'tell' ? 'tell' : c.status || 'working'}${c.part ? ' is-part' : ''}`}>
            <span className="voice-feed__text">{String(c.text)}</span>
            <span className="voice-feed__status">
              {c.kind === 'tell' ? t('voiceFeed.fromAnton', { agent: agentLabel }) : t(STATUS_KEY[c.status ?? 'working'] || STATUS_KEY.working)}
              {c.kind !== 'tell' && c.tier && TIER_KEY[c.tier] && <span className="voice-feed__tier"> · {t(TIER_KEY[c.tier], { agent: agentLabel })}</span>}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
