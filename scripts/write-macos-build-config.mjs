// The signed app travels in both the installer and the in-app update ZIP.
// The public client ID is sufficient for Slack apps configured for PKCE.
import { writeFileSync } from 'node:fs';

const { BUILD_KIND: buildKind, SLACK_CLIENT_ID: slackClientId } = process.env;
if (!buildKind) throw new Error('Missing macOS build kind');
if (['prod', 'stable'].includes(buildKind) && !slackClientId) throw new Error('Missing Slack client ID for macOS updates');
if (slackClientId && !/^\d+\.\d+$/.test(slackClientId)) throw new Error('Invalid Slack client ID');
writeFileSync('build-config.json', JSON.stringify({ buildKind, slackClientId }));
