/*
 * The name attribute of the iframe that previews .xlsx, .docx, .pptx and .pdf
 * files. The renderer sets it on the frame, and the desktop main process reads
 * it when Electron creates the frame, so both sides import this one constant.
 * The value never changes: the renderer updates without a new shell, so an
 * installed shell keeps reading the name it was built with.
 */
export const PREVIEW_FRAME_NAME = 'cowork-document-preview';

/*
 * The name attribute of the iframe that previews a project's .html file on
 * desktop, which loads it from the server's /projects/preview-asset/ route.
 * The file's own script runs in that frame, so its requests to the server get
 * the token only to read that route. Fixed for the same reason as
 * PREVIEW_FRAME_NAME.
 */
export const PROJECT_HTML_PREVIEW_FRAME_NAME = 'cowork-project-html-preview';
