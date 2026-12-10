// A path into the build's public folder, such as `logos/slack.svg`, resolved
// against the app's base. A bare relative path resolves against the page: the
// web app's nested routes (`/scheduled/<id>`) would ask for
// `/scheduled/logos/slack.svg` and 404. URLs with a scheme or a leading slash
// pass through.
export function publicAsset(path: string, base: string = import.meta.env.BASE_URL): string {
  if (!path || /^([a-z][a-z0-9+.-]*:|\/)/i.test(path)) return path;
  return `${base.endsWith('/') ? base : `${base}/`}${path}`;
}
