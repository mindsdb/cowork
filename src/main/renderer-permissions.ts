import type { WebContents } from 'electron';
import { isSelfReload } from './external-url';

/** Scope notifications and voice input to the app, not its embedded pages.
    `others` names the app's other windows of its own (the "Talk to your Mac"
    widget), whose top frames may use the microphone too. */
export function registerRendererPermissions(renderer: WebContents, others: () => Array<WebContents | null> = () => []): void {
  const isAppFrame = (requester: WebContents | null, details: {
    isMainFrame: boolean;
    requestingUrl?: string;
  }) => {
    if (!requester || !details.isMainFrame) return false;
    if (requester !== renderer && !others().includes(requester)) return false;
    return !requester.isDestroyed() && isSelfReload(details.requestingUrl, requester.getURL());
  };
  renderer.session.setPermissionCheckHandler((requester, permission, _origin, details) => {
    if (permission === 'media' || permission === 'notifications') return isAppFrame(requester, details);
    // Before this gate Electron allowed checks by default. Keep that behaviour
    // for unrelated permissions, including clipboard writes; their requests
    // still follow the existing deny policy below.
    return true;
  });
  renderer.session.setPermissionRequestHandler((requester, permission, callback, details) => callback(
    isAppFrame(requester, details)
      && ['media', 'audioCapture', 'notifications'].includes(permission),
  ));
}
