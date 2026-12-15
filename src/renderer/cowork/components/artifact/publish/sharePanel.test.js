import { describe, expect, it } from 'vitest';
import { SHARE_PANEL, copyNeedsWarning, sharePanelFor } from './sharePanel';

const web = { orgMode: true, publishedUrl: 'https://x.test/a', accessLoaded: true };
const onlyMe = { ...web, accessMode: 'restricted', ownerOnly: true };

describe('sharePanelFor', () => {
  it('opens on the choices on Web when the artifact is Only me', () => {
    expect(sharePanelFor(onlyMe)).toBe(SHARE_PANEL.CHOOSE);
  });

  it('keeps the current-access panel for an artifact someone else can open', () => {
    expect(sharePanelFor({ ...web, accessMode: 'restricted', ownerOnly: false })).toBe(SHARE_PANEL.CURRENT);
    expect(sharePanelFor({ ...web, accessMode: 'public', ownerOnly: false })).toBe(SHARE_PANEL.CURRENT);
    expect(sharePanelFor({ ...web, accessMode: 'password', ownerOnly: false })).toBe(SHARE_PANEL.CURRENT);
  });

  it('decides by current access, so one shared before and now Only me gets the choices', () => {
    // The controller holds only the access now; an earlier share leaves nothing behind.
    expect(sharePanelFor({ ...onlyMe, accessEmails: [] })).toBe(SHARE_PANEL.CHOOSE);
  });

  it('does not decide while Web is still reading who can open it', () => {
    expect(sharePanelFor({ ...onlyMe, accessLoaded: false })).toBeNull();
  });

  it('never changes Desktop', () => {
    expect(sharePanelFor({ ...onlyMe, orgMode: false })).toBe(SHARE_PANEL.CURRENT);
    expect(sharePanelFor({ orgMode: false, publishedUrl: '' })).toBe(SHARE_PANEL.FIRST);
  });
});

describe('copyNeedsWarning', () => {
  it('warns on Web when the link opens only for the owner', () => {
    expect(copyNeedsWarning(onlyMe)).toBe(true);
  });

  it('does not warn when someone else can open it, or access is unknown', () => {
    expect(copyNeedsWarning({ ...onlyMe, ownerOnly: false })).toBe(false);
    expect(copyNeedsWarning({ ...onlyMe, accessMode: 'public' })).toBe(false);
    expect(copyNeedsWarning({ ...onlyMe, accessLoaded: false })).toBe(false);
    expect(copyNeedsWarning({ ...onlyMe, ownerOnly: null })).toBe(false);
  });

  it('never warns on Desktop', () => {
    expect(copyNeedsWarning({ ...onlyMe, orgMode: false })).toBe(false);
  });
});
