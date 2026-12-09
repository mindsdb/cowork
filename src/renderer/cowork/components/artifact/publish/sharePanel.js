/*
 * Which Share panel an owner sees, and when copying the link needs a warning.
 *
 * On Web (MindsHub mode) every artifact is published from birth, set to Only
 * me. A panel that led with that link invited owners to send a link nobody
 * else can open, so an artifact that is Only me now opens on the choices
 * instead ("choose"), the same list as Desktop's first share, and copying its
 * link from the viewer header warns first. Any artifact someone else can open
 * keeps the panel it had.
 */

export const SHARE_PANEL = Object.freeze({
  /** Web, Only me: "Who should see it?", the choices and Share. */
  CHOOSE: 'choose_audience',
  /** Published and reaching someone, or any published artifact on Desktop. */
  CURRENT: 'current_access',
  /** Not published yet (Desktop): the choices and Share. */
  FIRST: 'first_share',
});

/** Whether the link opens only for its owner right now, as far as is known. */
function ownerOnlyNow({ accessLoaded, accessMode, ownerOnly }) {
  return accessLoaded === true && accessMode === 'restricted' && ownerOnly === true;
}

/**
 * The panel an open Share shows, from the publish controller's state; null
 * while Web still reads who can open the artifact, since either could apply.
 *
 * @param {{ orgMode: boolean, publishedUrl?: string, accessLoaded?: boolean, accessMode?: string, ownerOnly?: boolean | null }} pub
 */
export function sharePanelFor(pub) {
  if (!pub?.publishedUrl) return SHARE_PANEL.FIRST;
  if (pub.orgMode !== true) return SHARE_PANEL.CURRENT;
  if (pub.accessLoaded !== true) return null;
  return ownerOnlyNow(pub) ? SHARE_PANEL.CHOOSE : SHARE_PANEL.CURRENT;
}

/**
 * Whether copying the link should warn first: Web, published, and known to
 * open for its owner alone. Unknown access never warns.
 */
export function copyNeedsWarning(pub) {
  return pub?.orgMode === true && !!pub.publishedUrl && ownerOnlyNow(pub);
}
