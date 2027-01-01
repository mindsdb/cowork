import { useState } from 'react';
import { pickNotice, type ComposerNotice } from './composerNotices';


/**
 * Chooses the one notice the composer lip shows. Candidates arrive in
 * priority order; the first one the user has not dismissed wins, and "+N"
 * steps through the rest.
 *
 * A dismissal lasts only while its notice is present. Once an error clears,
 * the same message failing again is a new occurrence and shows again.
 * Switching task (`scope`) clears dismissals and the stepped-to notice.
 */
export function useComposerNotice(candidates: Array<ComposerNotice | null | undefined>, scope: string | null) {
  const present = candidates.filter((notice): notice is ComposerNotice => !!notice);
  const presentKeys = present.map((notice) => notice.key).join('\n');
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set());
  // A step holds only for the task and notice set it was taken against: a
  // new or resolved notice changes the order, so the top one leads again.
  // Deriving this during render, instead of resetting it in an effect, keeps
  // a late effect from undoing a step the user took after the change.
  const [stepped, setStepped] = useState<{ key: string; keys: string; scope: string | null } | null>(null);
  const steppedTo = stepped && stepped.keys === presentKeys && stepped.scope === scope ? stepped.key : null;
  const [seen, setSeen] = useState({ scope, presentKeys });
  if (seen.scope !== scope) {
    setSeen({ scope, presentKeys });
    setDismissed(new Set());
  } else if (seen.presentKeys !== presentKeys) {
    setSeen({ scope, presentKeys });
    const keys = new Set(presentKeys.split('\n'));
    setDismissed((current) => {
      const kept = [...current].filter((key) => keys.has(key));
      return kept.length === current.size ? current : new Set(kept);
    });
  }

  const visible = present.filter((notice) => !dismissed.has(notice.key));
  const notice = visible.find((candidate) => candidate.key === steppedTo) || pickNotice(present, dismissed);
  const index = notice ? visible.indexOf(notice) : -1;
  return {
    notice,
    /** The other notices, next first, as they wait behind the one shown. */
    behind: index < 0 ? [] : [...visible.slice(index + 1), ...visible.slice(0, index)],
    show: (key: string) => {
      if (visible.some((candidate) => candidate.key === key)) setStepped({ key, keys: presentKeys, scope });
    },
    dismiss: (key: string) => setDismissed((current) => new Set(current).add(key)),
  };
}
