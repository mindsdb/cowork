/*
 * What state an owner's Share dialog opens on, for the sharing analytics
 * (reportSharePanelShown), and when copying the link needs a warning.
 *
 * On Web (MindsHub mode) every artifact is published from birth, restricted
 * to its owner, so copying that link from the viewer header warns first: it
 * opens for nobody else. The dialog itself shows who has access.
 */

export const SHARE_PANEL = Object.freeze({
  /** Web, Only me: "Who should see it?", the choices and Share. */
  CHOOSE: 'choose_audience',
  /** Published and reaching someone, or any published artifact on Desktop. */
  CURRENT: 'current_access',
  /** Not published yet (Desktop): the choices and Share. */
  FIRST: 'first_share',
});

type PublishState = {
  orgMode?: boolean;
  publishedUrl?: string | null;
  accessLoaded?: boolean;
  accessMode?: string | null;
  ownerOnly?: boolean | null;
};

/** Whether the link opens only for its owner right now, as far as is known. */
function ownerOnlyNow({ accessLoaded, accessMode, ownerOnly }: PublishState) {
  return accessLoaded === true && accessMode === 'restricted' && ownerOnly === true;
}

/**
 * The panel an open Share shows, from the publish controller's state; null
 * while Web still reads who can open the artifact, since either could apply.
 */
export function sharePanelFor(pub?: PublishState | null) {
  if (!pub?.publishedUrl) return SHARE_PANEL.FIRST;
  if (pub.orgMode !== true) return SHARE_PANEL.CURRENT;
  if (pub.accessLoaded !== true) return null;
  return ownerOnlyNow(pub) ? SHARE_PANEL.CHOOSE : SHARE_PANEL.CURRENT;
}

/**
 * Whether copying the link should warn first: Web, published, and known to
 * open for its owner alone. Unknown access never warns.
 */
export function copyNeedsWarning(pub?: PublishState | null) {
  return pub?.orgMode === true && !!pub.publishedUrl && ownerOnlyNow(pub);
}
