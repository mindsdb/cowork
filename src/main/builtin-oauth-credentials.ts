import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { getServerPort } from './server-process';
import { authHeader } from './server-auth';

/** A pre-Slack installer has no Slack Keychain entries after a ZIP update.
 * Slack's public-client flow uses the same client ID and a PKCE verifier. */
export async function fetchBuiltinOAuthCredentials(engine: string): Promise<Response> {
  const response = await fetch(
    `http://127.0.0.1:${getServerPort()}/api/v1/connectors/oauth/${engine}/credentials`,
    { headers: authHeader() },
  );
  if (engine !== 'slack' || process.platform !== 'darwin' || response.status !== 422 || !process.resourcesPath) {
    return response;
  }

  try {
    const config = JSON.parse(await readFile(join(process.resourcesPath, 'build-config.json'), 'utf8'));
    if (typeof config.slackClientId === 'string' && /^\d+\.\d+$/.test(config.slackClientId)) {
      return Response.json({ client_id: config.slackClientId, client_secret: '' });
    }
  } catch {
    // Older bundles and development launches can lack the packaged configuration.
  }
  return response;
}
