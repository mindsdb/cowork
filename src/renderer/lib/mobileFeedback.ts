import { isMobileShell } from './mobileShell';

type HapticBridge = { Capacitor?: { Plugins?: { Haptics?: {
  impact: (options: { style: 'LIGHT' }) => Promise<void>;
} } } };

// Older shells and devices without a motor must navigate just as quickly.
export async function tapFeedback() {
  if (!isMobileShell) return;
  try {
    await (window as HapticBridge).Capacitor?.Plugins?.Haptics?.impact({ style: 'LIGHT' });
  } catch {
    // Feedback is optional, including when a native plugin is unavailable.
  }
}
