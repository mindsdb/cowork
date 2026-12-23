import { useEffect, useState } from 'react';

/* The bear orb's ring as a call starts and ends (the owner's reference frames).
   A call starting: twelve dashes gather into a ring (0-1.3 s), fuse into one with a glow and a small overshoot
   (1.3-1.55 s) and settle; if the call is live before they gathered, the fuse alone, in 200 ms. Once per start.
   The call over: the ring shrinks to a dot and is gone. Reduced motion: a 150 ms fade each way.
   With no call the orb has no ring, border or shadow at all (computer-widget.css, data-call="off"). */

export const BOOT_MS = 1800;
export const BOOT_GATHER_MS = 1300;
export const BOOT_QUICK_MS = 200;
export const BOOT_END_MS = 420;
export const BOOT_FADE_MS = 150;

/**
 * The ring's stage: 'none', 'gathering' (the whole boot), 'quick' (the fuse alone), 'ending' (to a dot), and `still`
 * when reduced motion makes each a fade.
 *
 * @param {boolean} on - a call is starting or on
 * @param {boolean} live - the call is live (listening, speaking, working)
 * @param {() => boolean} reducedMotion
 */
export function useOrbBoot(on, live, reducedMotion) {
  const [prevOn, setPrevOn] = useState(on);
  const [boot, setBoot] = useState({ stage: 'none', still: false, gathered: false });
  // A call starting or ending: its ring's stage, set as the change is seen.
  if (on !== prevOn) {
    setPrevOn(on);
    setBoot({ stage: on ? 'gathering' : 'ending', still: reducedMotion(), gathered: false });
  }
  // Live before the dashes gathered: they fuse now.
  if (live && boot.stage === 'gathering' && !boot.gathered && !boot.still) setBoot({ ...boot, stage: 'quick' });
  useEffect(() => {
    if (boot.stage === 'none') return undefined;
    const ms = boot.still ? BOOT_FADE_MS : { gathering: BOOT_MS, quick: BOOT_QUICK_MS, ending: BOOT_END_MS }[boot.stage];
    const done = setTimeout(() => setBoot((b) => ({ ...b, stage: 'none' })), ms);
    const gathered = boot.stage === 'gathering' ? setTimeout(() => setBoot((b) => ({ ...b, gathered: true })), BOOT_GATHER_MS) : null;
    return () => { clearTimeout(done); clearTimeout(gathered); };
  }, [boot.stage, boot.still]);
  return { stage: boot.stage, still: boot.still };
}

const DASHES = 12;
/* The order the dashes come in (spread out first: two far apart, then three, five, eight, twelve), and when each
   fades in, mid-orbit, over the first 1.1 s. */
const ORDER = [0, 6, 3, 9, 1, 7, 4, 10, 2, 8, 5, 11];
const DELAYS_MS = [60, 160, 320, 430, 520, 600, 680, 760, 840, 930, 1010, 1080];
const delayOf = (dash) => DELAYS_MS[ORDER.indexOf(dash)];

/** The boot ring: twelve dashes on an orbit that gather, and the ring they fuse into; the motion is in CSS. */
export function OrbBootRing({ stage, still }) {
  if (stage === 'none') return null;
  return (
    <svg className={`cw-boot cw-boot--${stage}${still ? ' cw-boot--still' : ''}`} data-stage={stage} viewBox="0 0 64 64" aria-hidden="true">
      {stage === 'gathering' && !still && (
        <g className="cw-boot-dashes">
          {Array.from({ length: DASHES }, (_, i) => (
            <circle key={i} className="cw-boot-dash" cx="32" cy="32" r="29" pathLength={DASHES * 10} strokeDashoffset={-i * 10} style={{ '--d': `${delayOf(i)}ms` }} />
          ))}
        </g>
      )}
      <circle className="cw-boot-ring" cx="32" cy="32" r="29" pathLength={DASHES * 10} />
    </svg>
  );
}
