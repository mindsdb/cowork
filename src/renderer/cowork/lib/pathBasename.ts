/* A path's last part, split on / or \ and ignoring trailing separators:
   "/Users/me/api/" reads "api". A path with no part, such as "/", reads as
   itself. */
export function pathBasename(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) || path;
}
