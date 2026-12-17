/*
 * The editor of a team skill from a folder source: one file of the skill's
 * folder in the folder's working tree, with a picker for its other files.
 * It reads through the team skill folder read, never the Skills Library's
 * content read, which reads the clone at the applied revision, and saves
 * through the folder write with the hash of the text it read, so the
 * sidecar refuses a save over a change made on disk since (Changed on disk,
 * with Reload). The editor joins lines with the file's own line break and
 * puts back its byte order mark (markdownEditorText), so a save writes back
 * the file's bytes except where the user typed. Agents keep running the
 * source's applied revision until Project settings applies a commit.
 */
import { Suspense, useCallback, useEffect, useId, useRef, useState } from 'react';

import { useTranslation } from '../../lib/i18n';
import { codingApi, type SkillLibraryItem, type TeamSkillFolderDocument } from '../code/api';
import '../code/skill-detail.css';
import { ConfirmModal } from '../components/ConfirmModal';
import MarkdownEditor from '../components/markdown/LazyMarkdownEditor';
import { joinFileText, splitFileText, type EditorText } from '../components/markdown/markdownEditorText';
import Alert from '../components/ui/Alert';
import Button from '../components/ui/Button';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../components/ui/Modal';
import Select from '../components/ui/Select';
import {
  RETRY_CAN_LAND, reasonText, teamSkillFolderFailure, writeTeamSkillFile, type TeamSkillFolderFailure,
} from './teamSkillFolder';

export interface TeamSkillEditorProps {
  /* The team skill, from a folder source. */
  item: SkillLibraryItem;
  onClose: () => void;
  /* A save that failed after the editor closed or opened another file, so
     the editor can no longer show it: the page shows the sentence. */
  onLostSave: (message: string) => void;
}

/* One file as the folder read answered it, or as the last save answered. */
interface OpenFile {
  readonly document: TeamSkillFolderDocument;
  /* The text the editor opened with, and the file's line break and byte
     order mark, which every save puts back. */
  readonly file: EditorText;
  /* The read that opened it, which names the editor's document. */
  readonly read: number;
}

interface Failure {
  readonly failure: TeamSkillFolderFailure;
  /* The failure's own reason, which `other` shows. */
  readonly reason: string;
}

type Body =
  | { readonly kind: 'loading' }
  /* `path` is the file the read asked for, which Retry asks for again. */
  | { readonly kind: 'failed'; readonly path: string | undefined } & Failure
  | { readonly kind: 'open'; readonly open: OpenFile };

type SaveState =
  | { readonly kind: 'idle' }
  /* `content` is the file's whole text the write sends. */
  | { readonly kind: 'saving'; readonly content: string }
  | { readonly kind: 'saved' }
  /* The file on disk no longer hashes to the text the editor read. */
  | { readonly kind: 'changed' }
  | { readonly kind: 'failed' } & Failure;

/* An action the user asked for while the text holds changes no save has
   sent, which waits for their word that the changes may go. */
type Discarding = { readonly kind: 'close' } | { readonly kind: 'switch'; readonly path: string };

export function TeamSkillEditor({ item, onClose, onLostSave }: TeamSkillEditorProps) {
  const { t } = useTranslation('library');
  const { t: tArtifacts } = useTranslation('artifacts');
  const titleId = useId();
  const [body, setBody] = useState<Body>({ kind: 'loading' });
  const [save, setSave] = useState<SaveState>({ kind: 'idle' });
  /* The editor's text, without the byte order mark. */
  const [text, setText] = useState('');
  /* The file's whole text on disk, as last read or written. */
  const [baseline, setBaseline] = useState('');
  const [discarding, setDiscarding] = useState<Discarding | null>(null);
  /* The newest read. A read or a save that answers after a newer read
     started, or after the editor closed, which counts as one, answers a
     file the editor no longer shows. */
  const reads = useRef(0);

  /* Reads `path`, or SKILL.md, for the read `ticket`. Neither answer rejects. */
  const fetchFile = useCallback((path: string | undefined, ticket: number) => (
    codingApi.teamSkillFolder(item.id, path).then(
      (document) => {
        if (ticket !== reads.current) return;
        const file = splitFileText(document.content);
        setBody({ kind: 'open', open: { document, file, read: ticket } });
        setText(file.text);
        setBaseline(document.content);
      },
      (reason: unknown) => {
        if (ticket !== reads.current) return;
        setBody({ kind: 'failed', path, failure: teamSkillFolderFailure(reason), reason: reasonText(reason) });
      },
    )
  ), [item.id]);

  /* The editor opens on SKILL.md; its body starts as `loading`. */
  useEffect(() => {
    void fetchFile(undefined, ++reads.current);
    return () => { reads.current += 1; };
  }, [fetchFile]);

  /* Opens `path` in place of the file the editor shows, dropping its text. */
  const read = (path?: string) => {
    const ticket = ++reads.current;
    setBody({ kind: 'loading' });
    setSave({ kind: 'idle' });
    setDiscarding(null);
    return fetchFile(path, ticket);
  };

  const open = body.kind === 'open' ? body.open : null;
  const content = open ? joinFileText({ ...open.file, text }) : '';
  /* What the folder holds, or will once the save on its way lands. */
  const onDisk = save.kind === 'saving' ? save.content : baseline;
  const dirty = open !== null && content !== onDisk;

  const failureText = (failure: Failure): string => (
    failure.failure === 'other' ? failure.reason : t(`skills.team.refusal.${failure.failure}`)
  );

  const saveFile = async () => {
    if (open === null || save.kind === 'saving' || !dirty) return;
    const ticket = open.read;
    const path = open.document.selected_path;
    const sent = content;
    setSave({ kind: 'saving', content: sent });
    try {
      const written = await writeTeamSkillFile({
        item_id: item.id, path, content: sent, base_sha256: open.document.sha256,
      });
      if (ticket !== reads.current) return;
      /* The write answers the file as it reads it after the write. Text other
         than the save's means another writer replaced the file meanwhile, so
         the editor keeps the hash it read, and the next save is refused
         rather than written over that change. */
      if (written.content !== sent) {
        setSave({ kind: 'changed' });
        return;
      }
      /* The editor keeps its text, which may hold more typing than the save sent. */
      setBody({ kind: 'open', open: { ...open, document: written } });
      setBaseline(sent);
      setSave({ kind: 'saved' });
    } catch (reason) {
      const failure: Failure = { failure: teamSkillFolderFailure(reason), reason: reasonText(reason) };
      if (ticket !== reads.current) {
        onLostSave(t('skills.team.editor.lostSave', { file: path, skill: item.name, reason: failureText(failure) }));
        return;
      }
      setSave(failure.failure === 'skill_file_changed' ? { kind: 'changed' } : { kind: 'failed', ...failure });
    }
  };

  const requestClose = () => {
    if (dirty) setDiscarding({ kind: 'close' });
    else onClose();
  };
  const pickFile = (path: string) => {
    if (open === null || path === open.document.selected_path) return;
    if (dirty) setDiscarding({ kind: 'switch', path });
    else void read(path);
  };
  const discard = () => {
    const action = discarding;
    setDiscarding(null);
    if (action?.kind === 'close') onClose();
    else if (action?.kind === 'switch') void read(action.path);
  };

  const statusWords = save.kind === 'saving' ? tArtifacts('revisionBar.saving')
    : save.kind === 'failed' ? t('skills.team.editor.notSaved', { reason: failureText(save) })
      : dirty ? tArtifacts('revisionBar.unsaved')
        : save.kind === 'saved' ? tArtifacts('revisionBar.saved') : null;
  const selectedPath = open?.document.selected_path ?? '';
  const loading = <div className="code-skill-detail__state" role="status">{t('skills.team.editor.loading')}</div>;

  return (
    <>
      <Modal open onClose={requestClose} size="lg" labelledBy={titleId} height="min(760px, 88vh)">
        <ModalHeader
          id={titleId}
          title={item.name}
          subtitle={open ? t('skills.team.editor.subtitle', { source: item.source_name, folder: open.document.skill_path }) : item.source_name}
          onClose={requestClose}
        />
        <ModalBody padding="0" background="var(--bg)" style={{ display: 'flex', flexDirection: 'column', overflowY: 'hidden' }}>
          <div className="code-skill-detail__document-bar">
            {open && open.document.files.length > 1 ? (
              <Select
                value={selectedPath}
                onValueChange={pickFile}
                options={open.document.files.map((file) => ({ value: file.path, label: file.path }))}
                variant="unstyled"
                size="sm"
                menuLabel={t('skills.team.editor.files')}
                ariaLabel={t('skills.team.editor.fileLabel')}
                className="code-skill-detail__file-picker"
              />
            ) : <code>{selectedPath}</code>}
            {/* The save state is a polite live text of its own, in the bar
                from the start, so a screen reader reads its first words. */}
            <span className="ml-auto flex items-center gap-2 font-body text-[12px] text-ink-3">
              <span aria-live="polite">{statusWords}</span>
              {save.kind === 'failed' && RETRY_CAN_LAND.has(save.failure) && (
                <Button size="sm" variant="subtle" onClick={() => { void saveFile(); }}>{t('skills.team.editor.retry')}</Button>
              )}
            </span>
          </div>
          {save.kind === 'changed' && (
            <Alert
              variant="warning"
              title={t('skills.team.editor.changedOnDisk')}
              actions={<Button size="sm" onClick={() => { void read(selectedPath); }}>{t('skills.team.editor.reload')}</Button>}
              className="m-3"
            >
              {t('skills.team.editor.changedOnDiskDetail', { file: selectedPath })}
            </Alert>
          )}
          {body.kind === 'loading' ? loading : body.kind === 'failed' ? (
            <div className="code-skill-detail__state is-error">
              <Alert variant="danger">{failureText(body)}</Alert>
              {RETRY_CAN_LAND.has(body.failure) && (
                <Button size="sm" variant="subtle" onClick={() => { void read(body.path); }}>{t('skills.team.editor.retry')}</Button>
              )}
            </div>
          ) : (
            <Suspense fallback={loading}>
              <MarkdownEditor
                docKey={`${item.id}:${body.open.document.selected_path}:${body.open.read}`}
                initialText={body.open.file.text}
                separator={body.open.file.separator}
                onChange={setText}
                onSave={() => { void saveFile(); }}
                ariaLabel={t('skills.team.editor.editorLabel', { file: body.open.document.selected_path })}
                focusOnOpen
                className="min-h-0 flex-1"
              />
            </Suspense>
          )}
        </ModalBody>
        <ModalFooter cancel={<Button variant="subtle" onClick={requestClose}>{t('skills.team.editor.close')}</Button>}>
          <Button variant="primary" onClick={() => { void saveFile(); }} disabled={!dirty || save.kind === 'saving'}>
            {t('skills.team.editor.save')}
          </Button>
        </ModalFooter>
      </Modal>
      <ConfirmModal
        open={discarding !== null}
        title={t('skills.team.editor.discard.title', { file: selectedPath })}
        message={t('skills.team.editor.discard.message')}
        confirmLabel={t('skills.team.editor.discard.confirm')}
        destructive
        onClose={() => setDiscarding(null)}
        onConfirm={discard}
      />
    </>
  );
}
