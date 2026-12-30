/* What a project upload's 200 answer says about the files it didn't save.
   cowork-server answers one result per file, and a file it refused (a
   dotfile, a failed write, a type it doesn't accept) comes back as `ok: false`
   in that list. */
import i18n, { formatList } from '../../lib/i18n';
import { refusedUploadsSentence } from './uploadFileTypes';

/**
 * One file's result in a project upload's answer.
 *
 * @typedef {object} ProjectUploadResult
 * @property {string} name The file's name as the server saved or refused it.
 * @property {boolean} ok Whether the server saved the file.
 * @property {number} [size] The saved file's size in bytes.
 * @property {string} [error] The server's reason, in English, for a refused file.
 * @property {boolean} [unsupportedType] Kept out of the request for its type.
 */

/* The server's short internal reasons, which mean nothing to a reader: those
   files are only named. Any other reason is a sentence written for the reader,
   such as why a file's type was refused, and is shown as is. */
const TERSE_ERRORS = new Set(['filename missing', 'invalid filename', 'File write failed']);

/**
 * The sentence that names the files a project upload didn't save, or '' when
 * it saved them all.
 *
 * @param {{ results?: ProjectUploadResult[] } | null | undefined} response
 * @returns {string}
 */
export function notUploadedSentence(response) {
  const results = Array.isArray(response?.results) ? response.results : [];
  const failed = results.filter((result) => result?.ok === false);
  const explained = (result) => typeof result.error === 'string' && result.error.trim() && !TERSE_ERRORS.has(result.error);
  const names = failed
    .filter((result) => !result.unsupportedType && !explained(result))
    .map((result) => result.name)
    .filter(Boolean);
  const sentences = [
    names.length ? i18n.t('messages.projectUploads.notUploaded', { ns: 'projects', files: formatList(names) }) : '',
    ...failed.filter((result) => !result.unsupportedType && explained(result)).map((result) => result.error.trim()),
    refusedUploadsSentence(failed.filter((result) => result.unsupportedType)),
  ];
  return sentences.filter(Boolean).join(' ');
}
