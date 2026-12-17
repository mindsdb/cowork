/*
 * How every surface takes an image the user pastes or drops: a Library
 * page's editor, a work item's description, the Start box, an agent's
 * terminal and its Chat tab. Each reads the event's files here, refuses an
 * image over LIBRARY_MAX_FILE_BYTES before it sends anything, stores the
 * rest under `images/` in the project's Library folder, and shows the words
 * this module gives it.
 */
import { LIBRARY_MAX_FILE_BYTES } from '../../../../shared/factory-contract';
import { currentLocale, sharedTranslator } from '../../../lib/i18n';
import { isWebAddress } from '../../components/markdown/markdownCommands';
import { extractClipboardFiles } from '../../lib/useFileDrop';
import { LibraryHttpError, uploadPageImage, uploadProjectImage } from './pages';
import { saveFailure } from './usePageSave';

/* What a paste's clipboard or a drop's transfer gives an image surface. The
   rule is the same on every surface. */
export type TransferImages =
  /* No file, or a paste whose text beside its files is what the user
     copied, as a spreadsheet's cells beside a picture of them: the
     surface's own paste or drop takes it. */
  | { kind: 'none' }
  /* At least one image to store, in the transfer's order. `others` are the
     files beside them that are no image, which the surface refuses as
     unsupported. */
  | { kind: 'images'; images: readonly File[]; others: readonly File[] }
  /* Files and no image among them: the surface refuses them as
     unsupported and adds nothing. */
  | { kind: 'notImages'; files: readonly File[] };

/* Whether a paste or a drop brought the image, which picks its words. */
export type ImageAction = 'paste' | 'drop';

/* Whether a file may be an image the Library stores. A file with no type,
   as a drop from Finder can give, goes to the sidecar, which reads its
   bytes and refuses it with 415 when they are no image. */
function mayBeImage(file: File): boolean {
  return file.type === '' || file.type.startsWith('image/');
}

function sortFiles(files: readonly File[]): TransferImages {
  const images = files.filter(mayBeImage);
  const others = files.filter(file => !mayBeImage(file));
  if (images.length > 0) return { kind: 'images', images, others };
  return others.length > 0 ? { kind: 'notImages', files: others } : { kind: 'none' };
}

/* Whether the clipboard holds text the surface's own paste keeps instead of
   its files: `text/plain` with a line that names neither a file nor the
   `src` of an <img> in the HTML, or `text/html` with text outside its <img>
   elements, as a spreadsheet's copy of its cells holds beside a picture of
   them. Finder's copy of a file adds the file's name as text, and Firefox's
   copy of an image adds the image's address, which its HTML's <img> also
   holds. Safari's copy of an image adds only the image's web address as
   text, with no HTML. A browser's image copy otherwise holds only an <img>.
   The HTML is parsed in a document that never joins the page, so nothing
   in it loads or runs. */
function clipboardHoldsText(data: DataTransfer, files: readonly File[]): boolean {
  const html = data.getData('text/html');
  const body = html.trim() === '' ? null : new DOMParser().parseFromString(html, 'text/html').body;
  const names = new Set(files.map(file => file.name));
  for (const img of body?.querySelectorAll('img') ?? []) {
    const src = img.getAttribute('src')?.trim();
    if (src) names.add(src);
  }
  const lines = data.getData('text/plain').split(/\r\n|[\r\n]/).map(line => line.trim()).filter(line => line !== '');
  if (!body && files.length === 1 && lines.length === 1 && isWebAddress(lines[0])) return false;
  if (lines.some(line => !names.has(line))) return true;
  if (!body) return false;
  for (const hidden of body.querySelectorAll('script, style, template')) hidden.remove();
  return (body.textContent ?? '').trim() !== '';
}

/* The files of a paste, read while its event runs, since the clipboard's
   items are gone after it. Files win over the text a browser's or Finder's
   copy carries beside them, and text the user copied beside them wins over
   the files (clipboardHoldsText). Files read once each, by name and size. */
export function pastedImageFiles(clipboard: DataTransfer | null): TransferImages {
  if (!clipboard) return { kind: 'none' };
  const files = extractClipboardFiles(clipboard);
  if (files.length === 0 || clipboardHoldsText(clipboard, files)) return { kind: 'none' };
  return sortFiles(files);
}

/* Whether a paste's files are all images by their type, the only paste a
   surface takes. A Finder copy of any other file, alone or beside an image,
   goes on to the surface's own paste, which writes the files' names. */
export function pastesOnlyImages(found: TransferImages): found is Extract<TransferImages, { kind: 'images' }> {
  return found.kind === 'images' && found.others.length === 0
    && found.images.every(file => file.type.startsWith('image/'));
}

/* The files of a drop, read while its event runs. A drop that carries files
   always gives them, whatever text comes with them, since a surface's own
   drop of a file would read its bytes as text. A drop of text or of the
   editor's own selection carries no file and gives none. Directories are
   skipped. */
export function droppedImageFiles(transfer: DataTransfer | null): TransferImages {
  return sortFiles(transfer ? extractClipboardFiles(transfer) : []);
}

/* Whether the Library refuses the image for its size. The sidecar refuses
   one over LIBRARY_MAX_FILE_BYTES with 413 only after it took the whole
   body, so the window never sends it. */
export function overImageLimit(file: Blob): boolean {
  return file.size > LIBRARY_MAX_FILE_BYTES;
}

/* Why the Library didn't store an image. `too_large`: it is over
   LIBRARY_MAX_FILE_BYTES. `unsupported`: it is no PNG, JPEG, GIF or WebP.
   `failed`: any other failure, which `reason` names in the user's words, or
   null when nothing named it. */
export type ImageRefusal =
  | { ok: false; refusal: 'too_large' | 'unsupported' }
  | { ok: false; refusal: 'failed'; reason: string | null };

/* What a page's editor made of one image: stored, with `link` the link the
   page writes to it, relative to the page's folder, or refused. */
export type PageImageUploadResult = { ok: true; link: string } | ImageRefusal;

/* What a surface with no page made of one image: stored, with `link` as a
   work item's note page writes it and `absolutePath` its file on this
   computer, or refused. */
export type ProjectImageResult = { ok: true; link: string; absolutePath: string } | ImageRefusal;

/* The Library's words, in the language of the moment. */
const libraryWords = sharedTranslator('factoryLibrary');

/* The sidecar's 409 codes for the project's images folder, and for its own
   Library folder that holds that images folder, each with its words under
   edit.image. */
const IMAGES_FOLDER_REFUSALS: ReadonlyMap<string, string> = new Map([
  ['images_folder_link', 'folderLink'],
  ['images_folder_read_only', 'folderReadOnly'],
  ['images_folder_not_a_folder', 'folderNotAFolder'],
  ['images_folder_missing', 'folderMissing'],
]);

/* An upload's failure, other than the two refusals it names, in a save's
   words, and the images folder's refusals in words of their own. The
   sidecar's own 404 `not_found` names the page or the project that holds
   the image, and any other 404 comes from a sidecar older than the route. */
function failedUpload(error: unknown, holder: 'page' | 'project'): ImageRefusal {
  const http = error instanceof LibraryHttpError ? error : null;
  const folder = http?.code ? IMAGES_FOLDER_REFUSALS.get(http.code) : undefined;
  let reason: string;
  if (folder) reason = libraryWords('edit.image.' + folder);
  else if (http?.status === 404 && http.reason === 'not_found' && holder === 'project') reason = libraryWords('imageIntake.projectGone');
  else if (http?.status === 404 && http.reason !== 'not_found') reason = libraryWords('edit.reasons.outdated');
  else reason = libraryWords('edit.reasons.' + saveFailure(error));
  return { ok: false, refusal: 'failed', reason };
}

/* Stores an image pasted or dropped into a page's editor in the page's
   project Library folder. An image over the limit is refused unsent. */
export async function uploadPastedImage(pageId: string, file: File): Promise<PageImageUploadResult> {
  if (overImageLimit(file)) return { ok: false, refusal: 'too_large' };
  try {
    const answer = await uploadPageImage(pageId, file);
    return answer.ok ? { ok: true, link: answer.image.link } : answer;
  } catch (error) {
    return failedUpload(error, 'page');
  }
}

/* Stores an image pasted or dropped where no page exists yet, such as the
   Start box, an agent's terminal or its Chat tab, in the project's Library
   folder. An image over the limit is refused unsent. The answer never
   rejects: every failure reads as a refusal. */
export async function storeProjectImage(projectId: string, file: File): Promise<ProjectImageResult> {
  if (overImageLimit(file)) return { ok: false, refusal: 'too_large' };
  try {
    const answer = await uploadProjectImage(projectId, file);
    return answer.ok ? { ok: true, link: answer.image.link, absolutePath: answer.image.absolute_path } : answer;
  } catch (error) {
    return failedUpload(error, 'project');
  }
}

/* A size in bytes as the window names it: whole kilobytes under one
   megabyte, at least 1, and megabytes with at most one decimal once the
   kilobytes round to 1024, both counted in 1024s. */
export interface ImageSize {
  unit: 'kilobytes' | 'megabytes';
  /* The amount in that unit, in the locale's digits. */
  value: string;
}

const KILOBYTE = 1024;
const MEGABYTE = 1024 * 1024;

/* `rounding` is `up` for a refused image's size, so a size over the limit
   never reads as the limit itself. */
export function imageSize(bytes: number, locale: string, rounding: 'nearest' | 'up' = 'nearest'): ImageSize {
  const round = rounding === 'up' ? Math.ceil : Math.round;
  const kilobytes = Math.max(1, round(bytes / KILOBYTE));
  const format = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format;
  if (kilobytes < 1024) return { unit: 'kilobytes', value: format(kilobytes) };
  return { unit: 'megabytes', value: format(round(bytes * 10 / MEGABYTE) / 10) };
}

/* The alt text of an image's Markdown link: its file name without the
   extension, with each backslash, square bracket, backtick, angle bracket
   and inline mark that pairs up (`*`, `_`, `~`, `$`) escaped, so the name
   can't end the alt text, escape what follows, or open a code span, a tag
   or emphasis that runs into the next link. Each line break reads as a
   space, since a link's text holds no blank line. A name with nothing left
   is "image". */
export function imageAltText(name: string): string {
  const stem = name.replace(/\.[^.]*$/, '');
  if (stem.trim() === '') return 'image';
  return stem.replace(/\r\n|[\r\n\u2028\u2029]/g, ' ').replace(/[\\[\]`<>*_~$]/g, '\\$&');
}

/* The Markdown link a text writes to a stored image: `![alt](link)`, with
   the alt text imageAltText() makes of the image's file name. */
export function imageLink(name: string, link: string): string {
  return `![${imageAltText(name)}](${link})`;
}

/* The words an editor shows around an image it takes. */
export interface ImagePhrases {
  /* Shows where the image goes while it uploads. */
  saving: string;
  /* The refusal of an image over LIBRARY_MAX_FILE_BYTES, which names its size in bytes. */
  tooLarge(size: number): string;
  /* The refusal of a file the Library can't store as a PNG, JPEG, GIF or WebP. */
  unsupported: string;
  /* Any other failure, with its reason, or null when nothing named one. */
  failed(reason: string | null): string;
  /* The refusal of an image inside code, which uploads nothing. */
  inCode: string;
  /* The block under a stored image's link: its file name and its size in bytes. */
  stored(name: string, size: number): string;
}

/* The words every surface shows, which say an image "can be added". The
   terminal and the Chat tab say when the agent can't take an image, and
   the Start box asks before a change of project drops the links to images
   saved in the old one. */
export interface ImageWords extends ImagePhrases {
  /* The agent isn't at its prompt, so the image's path isn't typed. */
  notAtPrompt: string;
  /* The agent stopped while the image uploaded, so nothing is typed. */
  agentGone: string;
  projectChange: ProjectChangeWords;
}

/* The Start box's question before a change of project drops the links to
   images saved in the old one. */
export interface ProjectChangeWords {
  title: string;
  /* `count` images, saved in the project named `project`. */
  body(count: number, project: string): string;
  confirm: string;
  cancel: string;
}

/* A size in the window's words: kilobytes under one megabyte, else
   megabytes, rounded as imageSize() says. */
function sizeWords(bytes: number, rounding?: 'up'): string {
  const { unit, value } = imageSize(bytes, currentLocale(), rounding);
  return libraryWords('edit.image.' + unit, { size: value });
}

function failedWords(named: string | null): string {
  return libraryWords('edit.image.failed', { reason: named ?? libraryWords('edit.reasons.unknown') });
}

/* The words around an image pasted into a Library page, which say images
   "paste into a page". */
export function pastedImagePhrases(): ImagePhrases {
  return {
    saving: libraryWords('edit.image.saving'),
    tooLarge: bytes => libraryWords('edit.image.tooLarge', {
      size: sizeWords(bytes, 'up'), limit: sizeWords(LIBRARY_MAX_FILE_BYTES),
    }),
    unsupported: libraryWords('edit.image.unsupported'),
    failed: failedWords,
    inCode: libraryWords('edit.image.inCode'),
    stored: (name, bytes) => libraryWords('edit.image.pasted', { name, size: sizeWords(bytes) }),
  };
}

/* The words of every other paste and drop, in the language of the moment. */
export function imageWords(): ImageWords {
  return {
    saving: libraryWords('edit.image.saving'),
    tooLarge: bytes => libraryWords('imageIntake.tooLarge', {
      size: sizeWords(bytes, 'up'), limit: sizeWords(LIBRARY_MAX_FILE_BYTES),
    }),
    unsupported: libraryWords('imageIntake.unsupported'),
    failed: failedWords,
    inCode: libraryWords('imageIntake.inCode'),
    stored: (name, bytes) => libraryWords('imageIntake.added', { name, size: sizeWords(bytes) }),
    notAtPrompt: libraryWords('imageIntake.notAtPrompt'),
    agentGone: libraryWords('imageIntake.agentGone'),
    projectChange: {
      title: libraryWords('imageIntake.projectChange.title'),
      body: (count, project) => libraryWords('imageIntake.projectChange.body', { count, project }),
      confirm: libraryWords('imageIntake.projectChange.confirm'),
      cancel: libraryWords('imageIntake.projectChange.cancel'),
    },
  };
}

/* The editor that takes an image: a Library page's own, or a work item's
   description, its note. */
export type ImageEditor = 'page' | 'note';

/* An editor's words for one paste or drop: a paste into a Library page
   keeps the page's words, and a drop, or anything a description takes,
   says the image "can be added". */
export function editorImagePhrases(editor: ImageEditor, action: ImageAction): ImagePhrases {
  return editor === 'page' && action === 'paste' ? pastedImagePhrases() : imageWords();
}

/* The line that says why an image wasn't stored. */
export function imageRefusalText(
  result: ImageRefusal, file: File, phrases: Pick<ImagePhrases, 'tooLarge' | 'unsupported' | 'failed'>,
): string {
  switch (result.refusal) {
    case 'too_large': return phrases.tooLarge(file.size);
    case 'unsupported': return phrases.unsupported;
    case 'failed': return phrases.failed(result.reason);
  }
}
