export const STATIC_CREDENTIAL_KEYS = [
  'GOOGLE_DRIVE_CLIENT_ID',
  'GOOGLE_DRIVE_CLIENT_SECRET',
  'GOOGLE_CALENDAR_CLIENT_ID',
  'GOOGLE_CALENDAR_CLIENT_SECRET',
  'GMAIL_CLIENT_ID',
  'GMAIL_CLIENT_SECRET',
  'GOOGLE_ADS_CLIENT_ID',
  'GOOGLE_ADS_CLIENT_SECRET',
  'GOOGLE_ANALYTICS_CLIENT_ID',
  'GOOGLE_ANALYTICS_CLIENT_SECRET',
  'GOOGLE_PICKER_API_KEY',
  'LINEAR_CLIENT_ID',
  'LINEAR_CLIENT_SECRET',
  'GITHUB_CLIENT_ID',
  'GITHUB_CLIENT_SECRET',
  'SUPABASE_CLIENT_ID',
  'SUPABASE_CLIENT_SECRET',
  'POSTHOG_CLIENT_ID',
  'HUBSPOT_CLIENT_ID',
  'HUBSPOT_CLIENT_SECRET',
  'NOTION_CLIENT_ID',
  'SLACK_CLIENT_ID',
  'SLACK_CLIENT_SECRET',
] as const;

const secretNames = new Set<string>(STATIC_CREDENTIAL_KEYS.filter(
  (name) => name.endsWith('_CLIENT_SECRET') || name === 'GOOGLE_PICKER_API_KEY',
));

/** Take private connector settings out of the new child's environment before spawn. */
export function takeConnectorSecrets(env: NodeJS.ProcessEnv): Record<string, string> {
  const secrets: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    const canonical = name.toUpperCase();
    if (!secretNames.has(canonical)) continue;
    if (value !== undefined && (name === canonical || secrets[canonical] === undefined)) {
      secrets[canonical] = value;
    }
    delete env[name];
  }
  return secrets;
}
