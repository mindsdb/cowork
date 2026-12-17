/* A stand-in for the desktop bridge on macOS, set before platform/host reads
   it, for factory-work-items.tsx: the side bar leaves the traffic lights'
   room as the Mac app does, and the signed-in account is Alex Morgan in
   Northwind, whose initials mark a comment. The token is unsigned: only the
   page decodes it, and no request leaves the page. */

import './factory-next-agent-bridge';

/* Plan's open Start Build uses the same checked desktop launch as the
   next-agent fixture. Other work-item scenes only need the account. */
const launch = new URLSearchParams(window.location.search).get('scene') === 'plan-handoff'
  ? window.antontron.factoryLaunch : undefined;

function base64Url(value: object): string {
  return btoa(JSON.stringify(value)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
}

const TOKEN = [
  base64Url({ alg: 'none', typ: 'JWT' }),
  base64Url({
    sub: 'owner', name: 'Alex Morgan', email: 'alex@northwind.example', preferred_username: 'alex',
    activate_organization: { id: 'org-northwind', name: 'Northwind' },
  }),
  '',
].join('.');

Object.assign(window, { antontron: {
  factoryLaunch: launch,
  homeDir: '/Users/alex',
  getPlatform: () => 'darwin',
  getAccessToken: async () => TOKEN,
} });
