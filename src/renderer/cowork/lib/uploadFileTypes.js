/* Files the server is sure to refuse, caught before their bytes go up. The
   server stays the authority: it accepts office documents, data files, common
   images and any UTF-8 text, and answers 415 for the rest. A text file can
   have any extension, so this list names only the types the server refuses
   whatever their content. */
import i18n, { formatList } from '../../lib/i18n';

// Exactly the server's list; a test checks it against the copy in
// __fixtures__/upload_refused_extensions.json, which says where the server's is.
export const REFUSED_EXTENSIONS = new Set([
  'svg', 'svgz',
  'zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar', 'iso', 'dmg', 'pkg', 'deb', 'rpm', 'apk', 'jar',
  'exe', 'dll', 'so', 'dylib', 'msi', 'com', 'scr',
]);

/** @param {string | undefined} name */
export function isRefusedUploadName(name) {
  const match = /\.([^./\\]+)$/.exec(String(name || ''));
  return !!match && REFUSED_EXTENSIONS.has(match[1].toLowerCase());
}

/**
 * Splits files into those worth sending and those the server would refuse.
 *
 * @template {{ name?: string }} F
 * @param {Iterable<F> | ArrayLike<F> | null | undefined} files
 * @returns {{ allowed: F[], refused: F[] }}
 */
export function splitRefusedUploads(files) {
  const allowed = [];
  const refused = [];
  for (const file of Array.from(files || [])) (isRefusedUploadName(file?.name) ? refused : allowed).push(file);
  return { allowed, refused };
}

/**
 * The sentence naming files refused for their type, or '' when there are none.
 *
 * @param {Array<{ name?: string }>} refused
 */
export function refusedUploadsSentence(refused) {
  const names = refused.map((file) => file?.name).filter(Boolean);
  if (!names.length) return '';
  return i18n.t('messages.projectUploads.unsupportedType', { ns: 'projects', files: formatList(names) });
}
