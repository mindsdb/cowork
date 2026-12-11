import { useEffect, useId, useState } from 'react';

import { fetchSkillUpdate } from '../../api';
import { DiffPatchView } from '../../code/DiffPatchView';
import { ResetSkillDialog } from '../../components/SkillAdaptDialogs';
import Button from '../../components/ui/Button';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../../components/ui/Modal';
import { builtinSkillName } from '../../lib/skillAdaptContract';
import {
  keepMySkillAndSync, resetSkillAndSync, useSkills,
  type CoworkSkill, type SkillAdaptation, type SkillAdaptationState, type SkillUpdate,
} from '../../lib/skillsStore';
import { useTranslation } from '../../../lib/i18n';

/** The user's own version of a Factory built-in. */
type AdaptedSkill = CoworkSkill & { adaptation: SkillAdaptation };

function isAdapted(skill: CoworkSkill): skill is AdaptedSkill {
  return skill.adaptation != null;
}

/* The copies that need a decision come first: Update available, then a thin
   version whose built-in changed. Each state lists its copies by name. */
const STATE_ORDER: Record<SkillAdaptationState, number> = { update_available: 0, source_changed: 1, up_to_date: 2 };

// The review shows the diff only; nothing here picks lines.
const ignoreSelection = () => {};

/* The update's hunks without the unified diff's `---` and `+++` file lines,
   because the dialog's title already names the one file, SKILL.md. The diff's
   final newline goes too: the diff view would draw it as an empty line. */
export function hunksOnly(diff: string): string {
  const lines = diff.replace(/\n$/, '').split('\n');
  const firstHunk = lines.findIndex((line) => line.startsWith('@@'));
  if (firstHunk === -1) return lines.join('\n');
  return lines.filter((line, index) => index >= firstHunk || !(line.startsWith('--- ') || line.startsWith('+++ '))).join('\n');
}

interface ReviewUpdateDialogProps {
  skill: AdaptedSkill;
  busy: boolean;
  failed: boolean;
  onKeep: () => void;
  onClose: () => void;
}

/* What changed in the built-in since the user's full copy started. The
   server keeps no diff when the version copied is gone, so the built-in's
   text now stands in for it. */
function ReviewUpdateDialog({ skill, busy, failed, onKeep, onClose }: ReviewUpdateDialogProps) {
  const { t } = useTranslation('factory');
  const titleId = useId();
  const [update, setUpdate] = useState<SkillUpdate | null>(null);
  const [readFailed, setReadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    fetchSkillUpdate(skill.label).then(
      (next) => { if (live) setUpdate(next); },
      () => { if (live) setReadFailed(true); },
    );
    return () => { live = false; };
  }, [skill.label, attempt]);
  const name = builtinSkillName(skill.label);
  return (
    <Modal open onClose={onClose} width="min(680px, 92vw)" labelledBy={titleId} dismissible={!busy}>
      <ModalHeader id={titleId} title={t('workPicks.copies.reviewTitle', { name })} onClose={onClose} />
      <ModalBody>
        <div className="work-picks-review">
          <p>{t('workPicks.copies.reviewIntro')}</p>
          {readFailed ? (
            <p role="alert">
              {t('workPicks.copies.reviewError')}{' '}
              <Button size="xs" onClick={() => { setReadFailed(false); setAttempt((count) => count + 1); }}>{t('startBox.retry')}</Button>
            </p>
          ) : !update ? (
            <p role="status">{t('workPicks.copies.reviewLoading')}</p>
          ) : update.diff !== null ? (
            <DiffPatchView patch={hunksOnly(update.diff)} onSelectionChange={ignoreSelection} />
          ) : (
            <>
              <p>{t('workPicks.copies.reviewNoDiff')}</p>
              <pre className="work-picks-review-current">{update.current}</pre>
            </>
          )}
          {failed && <p className="work-picks-error" role="alert">{t('workPicks.saveError')}</p>}
        </div>
      </ModalBody>
      <ModalFooter cancel={<Button variant="subtle" onClick={onClose} disabled={busy}>{t('workPicks.copies.close')}</Button>}>
        <Button variant="primary" onClick={onKeep} disabled={busy}>{t('workPicks.copies.keepMine')}</Button>
      </ModalFooter>
    </Modal>
  );
}

/* One of the user's copies: its name, where it stands against the built-in,
   what they can do about it, and Reset to the built-in, which asks first.
   Each write refreshes the shared skills store, so the row follows. */
function AdaptedSkillRow({ skill }: { skill: AdaptedSkill }) {
  const { t } = useTranslation('factory');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [resetting, setResetting] = useState(false);
  const name = builtinSkillName(skill.label);
  const { form, state } = skill.adaptation;

  async function run(write: () => Promise<unknown>): Promise<boolean> {
    setBusy(true);
    setFailed(false);
    try {
      await write();
      return true;
    } catch {
      setFailed(true);
      return false;
    } finally {
      setBusy(false);
    }
  }
  const keepMine = async () => {
    if (await run(() => keepMySkillAndSync(skill.label))) setReviewing(false);
  };

  const line = state === 'update_available' ? t('workPicks.copies.updateAvailableLine')
    : state === 'source_changed' ? t('workPicks.copies.sourceChangedLine')
      : form === 'thin' ? t('workPicks.copies.thinUpToDate') : t('workPicks.copies.copyUpToDate');

  return (
    <div className="work-picks-copy" role="listitem" aria-label={name}>
      <div>
        <h4>
          {name}
          {state === 'update_available' && <span className="work-picks-copy-badge">{t('workPicks.copies.updateAvailable')}</span>}
        </h4>
        <p>{line}</p>
        <button type="button" className="work-picks-copy-reset" disabled={busy} onClick={() => setResetting(true)}>
          {t('library:skills.reset.action')}
        </button>
        {failed && !reviewing && <p className="work-picks-error" role="alert">{t('workPicks.saveError')}</p>}
      </div>
      <div className="work-picks-copy-controls">
        {state === 'update_available' && <>
          <Button size="sm" disabled={busy} onClick={() => { setFailed(false); setReviewing(true); }}>{t('workPicks.copies.review')}</Button>
          <Button size="sm" disabled={busy} onClick={() => { void keepMine(); }}>{t('workPicks.copies.keepMine')}</Button>
        </>}
        {state === 'source_changed' && (
          <Button size="sm" disabled={busy} onClick={() => { void run(() => keepMySkillAndSync(skill.label)); }}>{t('workPicks.copies.gotIt')}</Button>
        )}
        {state === 'up_to_date' && <span className="work-picks-copy-current">{t('workPicks.copies.upToDate')}</span>}
      </div>
      {reviewing && (
        <ReviewUpdateDialog skill={skill} busy={busy} failed={failed}
          onKeep={() => { void keepMine(); }} onClose={() => setReviewing(false)} />
      )}
      <ResetSkillDialog
        skill={resetting ? skill : null}
        onClose={() => setResetting(false)}
        onConfirm={() => {
          setResetting(false);
          void run(() => resetSkillAndSync(skill.label));
        }}
      />
    </div>
  );
}

/* "Your copies": every Factory built-in the user adapted, whatever project
   the pane shows, read from the shared skills store. */
export function AdaptedSkillsCard() {
  const { t } = useTranslation('factory');
  const titleId = useId();
  const { skills } = useSkills();
  const adapted = (skills ?? []).filter(isAdapted)
    .sort((a, b) => STATE_ORDER[a.adaptation.state] - STATE_ORDER[b.adaptation.state] || a.label.localeCompare(b.label));
  return (
    <section className="work-picks-copies" aria-labelledby={titleId}>
      <h3 id={titleId}>{t('workPicks.copies.title')}</h3>
      {adapted.length > 0
        ? <div role="list">{adapted.map((skill) => <AdaptedSkillRow key={skill.label} skill={skill} />)}</div>
        : <p className="work-picks-copies-empty">{t('workPicks.copies.empty')}</p>}
    </section>
  );
}
