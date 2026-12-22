// Conversation-level dedup for inline skill cards.
//
// The agent refines a skill over several turns; the server re-emits a
// `response.skill_created` card whenever SKILL.md changes, so the same slug can
// appear as a Skill step in multiple messages. We want ONE card per skill, at
// the LATEST turn that produced it — earlier copies disappear and the card
// follows the conversation down to the newest version.

type SkillStep = {
  badge?: string;
  _skillKey?: string;
  data?: { slug?: string } | null;
  id?: string;
};
type Message = { steps?: readonly SkillStep[] | null };

/**
 * Scan messages in chronological order (append the live streaming message last)
 * and return, per skill key, the index of the last message containing it. The
 * renderer shows a Skill step only when its message index matches.
 *
 * Keyed by `_skillKey` (the slug), NOT `step.id`: each turn starts from a fresh
 * stream state so every turn's step shares the id `skill-<slug>` — ids are not
 * unique across messages, slugs are.
 */
export function latestSkillCardIndexByKey(messages?: readonly Message[] | null) {
  const latest = new Map<string, number>();
  (messages || []).forEach((m, i) => {
    (m?.steps || []).forEach((s) => {
      if (s?.badge !== 'Skill') return;
      const key = s._skillKey || s.data?.slug || s.id;
      if (key) latest.set(key, i);
    });
  });
  return latest;
}
