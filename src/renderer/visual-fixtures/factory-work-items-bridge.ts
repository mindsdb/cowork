/* A stand-in for the desktop bridge on macOS, set before platform/host reads
   it, for factory-work-items.tsx: the side bar leaves the traffic lights'
   room as the Mac app does, and the signed-in account is Alex Morgan in
   Northwind, whose initials mark a comment. The token is unsigned: only the
   page decodes it, and no request leaves the page. */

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
  homeDir: '/Users/alex',
  getPlatform: () => 'darwin',
  getAccessToken: async () => TOKEN,
} });
