/*
 * The dialog Settings › Standards and learning opens on one standard: Edit
 * opens its text in the Markdown editor, and Re-import shows the file picked
 * beside the text agents load now. Nothing changes until Save, and the
 * dialog stays open on a refusal so its text isn't lost.
 */
import { Suspense, useId, useRef, useState } from 'react';

import { useTranslation } from '../../../lib/i18n';
import MarkdownEditor from '../../components/markdown/LazyMarkdownEditor';
import { joinFileText, splitFileText } from '../../components/markdown/markdownEditorText';
import Button from '../../components/ui/Button';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../../components/ui/Modal';
import { LibraryDiff } from '../library/LibraryDiff';
import { StandardNoticeText, type StandardNotice } from './StandardNotice';

/* Edit: the standard's text, to change by hand. Re-import: a file's text to
   take in place of the standard's, with the file's name. */
export type StandardDialogOpen =
  | { readonly mode: 'edit'; readonly name: string; readonly text: string }
  | { readonly mode: 'reimport'; readonly name: string; readonly text: string; readonly fileName: string; readonly fileText: string };

interface StandardDialogProps {
  open: StandardDialogOpen;
  /* Saves the text, with the file's name for a re-import or null for an edit,
     and answers the notice to show, or null once it is saved. */
  onSave: (text: string, sourceName: string | null) => Promise<StandardNotice | null>;
  onClose: () => void;
}

export function StandardDialog({ open, onSave, onClose }: StandardDialogProps) {
  const { t } = useTranslation('factory');
  const titleId = useId();
  const [file] = useState(() => splitFileText(open.mode === 'edit' ? open.text : open.fileText));
  const draft = useRef(file.text);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<StandardNotice | null>(null);

  async function save() {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    const text = open.mode === 'edit' ? joinFileText({ ...file, text: draft.current }) : open.fileText;
    const next = await onSave(text, open.mode === 'edit' ? null : open.fileName);
    setBusy(false);
    if (next) setNotice(next);
    else onClose();
  }

  const title = open.mode === 'edit'
    ? t('standards.dialog.editTitle', { name: open.name })
    : t('standards.dialog.reimportTitle', { name: open.name });

  return (
    <Modal open onClose={busy ? undefined : onClose} size="lg" labelledBy={titleId} height="80vh">
      <ModalHeader id={titleId} title={title} onClose={busy ? undefined : onClose}
        subtitle={open.mode === 'reimport' ? t('standards.dialog.reimportLead', { file: open.fileName }) : undefined} />
      <ModalBody style={{ display: 'flex', flexDirection: 'column', gap: 12, minHeight: 0, flex: 1 }}>
        {open.mode === 'edit' ? (
          <Suspense fallback={null}>
            <MarkdownEditor docKey="standard" initialText={file.text} separator={file.separator}
              onChange={(text) => { draft.current = text; }} onSave={() => void save()}
              ariaLabel={t('standards.dialog.editorLabel', { name: open.name })} focusOnOpen className="min-h-0 flex-1" />
          </Suspense>
        ) : (
          <div className="min-h-0 flex-1">
            <LibraryDiff before={{ label: t('standards.dialog.now'), text: open.text }}
              after={{ label: open.fileName, text: file.text }} />
          </div>
        )}
        {notice && <StandardNoticeText notice={notice} />}
      </ModalBody>
      <ModalFooter cancel={<Button variant="subtle" disabled={busy} onClick={onClose}>{t('standards.dialog.cancel')}</Button>}>
        <Button variant="primary" disabled={busy} onClick={() => void save()}>
          {busy ? t('standards.dialog.saving') : t('standards.dialog.save')}
        </Button>
      </ModalFooter>
    </Modal>
  );
}
