import type { FactoryNotificationTarget } from './factory-notifications';

export interface FactoryNotificationStatus {
  unavailable: boolean;
  click: { id: number; target: FactoryNotificationTarget } | null;
}

export type FactoryNotificationPreferences = Record<'asks' | 'failures' | 'notes' | 'parts' | 'badge', boolean>;

export interface FactoryNotificationPreferenceState {
  scope: string;
  values: FactoryNotificationPreferences;
}

export interface FactoryNotificationBridge {
  readPreferences(): Promise<FactoryNotificationPreferenceState>;
  setPreference(scope: string, key: keyof FactoryNotificationPreferences, enabled: boolean): Promise<FactoryNotificationPreferenceState>;
  status(locale: string, handledClick?: number): Promise<FactoryNotificationStatus>;
  onChange(callback: () => void): () => void;
  openSystemSettings(): Promise<void>;
}
