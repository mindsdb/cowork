import { useEffect, useId, useRef, useState, type RefObject } from 'react';

import { fetchSkillUpdate, type RefusalError } from '../../api';
import { DiffPatchView } from '../../code/DiffPatchView';
import { ResetSkillDialog } from '../../components/SkillAdaptDialogs';
import Button from '../../components/ui/Button';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../../components/ui/Modal';
import { adaptRefusalKey, builtinSkillName, canAdaptSkill, TEAM_SKILL_GONE_KEY } from '../../lib/skillAdaptContract';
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

/** Re-reads the shared skills list. */
type ReloadSkills = ReturnType<typeof useSkills>['reload'];

/* The copies that need a decision come first: Update available, then a thin
   version whose built-in changed. Each state lists its copies by name. */
const STATE_ORDER: Record<SkillAdaptationState, number> = { update_available: 0, source_changed: 1, up_to_date: 2 };

/* What the pane does with a request about one copy that failed:
   - access: the sidecar refused this window (401, 403), so it says to reopen
     the settings in the signed-in window, as the pane's other rows do;
   - stale: the copy changed elsewhere (404, 409), so the list is read again
     and the row's actions follow it;
   - retryable: no answer or a server failure (500 and up), which a later try
     can fix, so only these offer Retry;
   - refused: any other refusal, which a retry gets again. */
type CopyFailure = 'access' | 'stale' | 'retryable' | 'refused';

/** A failed request's HTTP status, as api.js's responseError sets it;
 *  undefined when no answer came back. */
function refusalStatus(cause: unknown): number | undefined {
  return cause instanceof Error && 'status' in cause && typeof cause.status === 'number' ? cause.status : undefined;
}

function copyFailure(cause: unknown): CopyFailure {
  const status = refusalStatus(cause);
  if (status === undefined || status >= 500) return 'retryable';
  if (status === 401 || status === 403) return 'access';
  if (status === 404 || status === 409) return 'stale';
  return 'refused';
}

/** The refusal's code, as api.js's responseError sets it: the body's code,
 *  else the X-MindsHub-Error-Code header's. */
function refusalCode(cause: unknown): string | null {
  if (!(cause instanceof Error)) return null;
  const { code, header_code: headerCode } = cause as Partial<RefusalError>;
  return code ?? headerCode ?? null;
}

/** The catalog key of an adapt refusal's own sentence (adaptRefusalKey),
 *  such as a team copy whose source's clone is gone, or null for any other
 *  failure. The sentences live in the library namespace. */
function adaptRefusal(cause: unknown): string | null {
  const key = adaptRefusalKey(refusalCode(cause), refusalStatus(cause));
  return key === null ? null : `library:${key}`;
}

/** The sentence of a team copy whose source's clone is gone, as adaptRefusal
 *  names it. It says to reconnect the source in Project settings. */
const TEAM_SKILL_GONE = `library:${TEAM_SKILL_GONE_KEY}`;

/** Opens Project settings at Skills, where the person reconnects a team
 *  source; null where the pane can open none. */
type OpenProjectSettings = (() => void) | null;

/* Open Project settings after the sentence that says to reconnect the
   source there, where the pane can open them. */
function ReconnectButton({ error, onOpenProjectSettings }: { error: string | null; onOpenProjectSettings: OpenProjectSettings }) {
  const { t } = useTranslation('factory');
  if (error !== TEAM_SKILL_GONE || !onOpenProjectSettings) return null;
  return <>
    {' '}
    <Button size="xs" onClick={onOpenProjectSettings}>{t('library:skills.team.status.openSettings')}</Button>
  </>;
}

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
  /** The Keep mine write's error, as a catalog key. */
  writeError: string | null;
  reload: ReloadSkills;
  onOpenProjectSettings: OpenProjectSettings;
  /** Where focus goes when the dialog goes away. */
  finalFocus: () => boolean | HTMLElement | null;
  onKeep: () => void;
  onClose: () => void;
}

/* What changed in the built-in since the user's full copy started. The
   server keeps no diff when the version copied is gone, so the built-in's
   text now stands in for it. */
function ReviewUpdateDialog({
  skill, busy, writeError, reload, onOpenProjectSettings, finalFocus, onKeep, onClose,
}: ReviewUpdateDialogProps) {
  const { t } = useTranslation('factory');
  const titleId = useId();
  const [update, setUpdate] = useState<SkillUpdate | null>(null);
  const [readFailure, setReadFailure] = useState<CopyFailure | null>(null);
  /* The read's adapt refusal sentence (adaptRefusal), shown in place of the
     dialog's own words. */
  const [readRefusal, setReadRefusal] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    fetchSkillUpdate(skill.label).then(
      (next) => { if (live) setUpdate(next); },
      (cause: unknown) => {
        if (!live) return;
        const failure = copyFailure(cause);
        setReadFailure(failure);
        setReadRefusal(adaptRefusal(cause));
        if (failure === 'stale') void reload({ afterCurrent: true });
      },
    );
    return () => { live = false; };
  }, [skill.label, attempt, reload]);
  const name = builtinSkillName(skill.label);
  return (
    <Modal open onClose={onClose} width="min(680px, 92vw)" labelledBy={titleId} dismissible={!busy} finalFocus={finalFocus}>
      <ModalHeader id={titleId} title={t('workPicks.copies.reviewTitle', { name })} onClose={onClose} />
      <ModalBody>
        <div className="work-picks-review">
          <p>{t('workPicks.copies.reviewIntro')}</p>
          {readFailure === 'access' ? (
            <p role="alert">{t('workPicks.accessError')}</p>
          ) : readFailure ? (
            <p role="alert">
              {readRefusal ? t(readRefusal, { name }) : t('workPicks.copies.reviewError')}
              <ReconnectButton error={readRefusal} onOpenProjectSettings={onOpenProjectSettings} />
              {readFailure === 'retryable' && <>
                {' '}
                <Button size="xs" onClick={() => { setReadFailure(null); setAttempt((count) => count + 1); }}>{t('startBox.retry')}</Button>
              </>}
            </p>
          ) : !update ? (
            <p role="status">{t('workPicks.copies.reviewLoading')}</p>
          ) : update.diff !== null ? (
            <DiffPatchView patch={hunksOnly(update.diff)} />
          ) : (
            <>
              <p>{t('workPicks.copies.reviewNoDiff')}</p>
              <pre className="work-picks-review-current">{update.current}</pre>
            </>
          )}
          {writeError && <p className="work-picks-error" role="alert">
            {t(writeError, { name })}
            <ReconnectButton error={writeError} onOpenProjectSettings={onOpenProjectSettings} />
          </p>}
        </div>
      </ModalBody>
      <ModalFooter cancel={<Button variant="subtle" onClick={onClose} disabled={busy}>{t('workPicks.copies.close')}</Button>}>
        <Button variant="primary" onClick={onKeep} disabled={busy}>{t('workPicks.copies.keepMine')}</Button>
      </ModalFooter>
    </Modal>
  );
}

interface AdaptedSkillRowProps {
  skill: AdaptedSkill;
  reload: ReloadSkills;
  /** The card's heading, where focus goes once a Reset takes the row away. */
  cardHeading: RefObject<HTMLHeadingElement | null>;
  /** A Reset finished; the card says so in its status line. */
  onResetDone: (name: string) => void;
  /** A write was saved. */
  onChanged?: () => void;
  onOpenProjectSettings: OpenProjectSettings;
}

/* One of the user's copies: its name, where it stands against the built-in,
   what they can do about it, and Reset to the built-in, which asks first.
   Each write refreshes the shared skills store, so the row follows. */
function AdaptedSkillRow({ skill, reload, cardHeading, onResetDone, onChanged, onOpenProjectSettings }: AdaptedSkillRowProps) {
  const { t } = useTranslation('factory');
  const [busy, setBusy] = useState(false);
  const [writeError, setWriteError] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [resetting, setResetting] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const resetButton = useRef<HTMLButtonElement>(null);
  const reviewButton = useRef<HTMLButtonElement>(null);
  /* Whether the dialog that closes next was answered (Reset confirmed, Keep
     mine kept), so focus moves on, or dismissed, so it goes back to the
     button that opened it. */
  const answered = useRef(false);
  const name = builtinSkillName(skill.label);
  const { form, state } = skill.adaptation;

  async function run(write: () => Promise<unknown>): Promise<boolean> {
    setBusy(true);
    setWriteError(null);
    try {
      await write();
      onChanged?.();
      return true;
    } catch (cause) {
      /* A stale copy reads the list again, and the row follows it. An adapt
         refusal says its own sentence, stale or not. */
      const failure = copyFailure(cause);
      const refusal = adaptRefusal(cause);
      if (failure === 'stale') void reload({ afterCurrent: true });
      if (refusal) setWriteError(refusal);
      else if (failure !== 'stale') setWriteError(failure === 'access' ? 'workPicks.accessError' : 'workPicks.saveError');
      return false;
    } finally {
      setBusy(false);
    }
  }
  /* Keep mine and Got it take their own button away, so focus moves to the
     row's name. */
  const keep = async () => {
    if (await run(() => keepMySkillAndSync(skill.label))) heading.current?.focus();
  };
  const keepInReview = async () => {
    if (!await run(() => keepMySkillAndSync(skill.label))) return;
    answered.current = true;
    setReviewing(false);
  };
  const confirmReset = async () => {
    answered.current = true;
    setResetting(false);
    if (await run(() => resetSkillAndSync(skill.label))) onResetDone(name);
  };
  const open = (show: (next: boolean) => void) => {
    answered.current = false;
    setWriteError(null);
    show(true);
  };

  const line = state === 'update_available' ? t('workPicks.copies.updateAvailableLine')
    : state === 'source_changed' ? t('workPicks.copies.sourceChangedLine')
      : form === 'thin' ? t('workPicks.copies.thinUpToDate') : t('workPicks.copies.copyUpToDate');

  return (
    <div className="work-picks-copy" role="listitem" aria-label={name}>
      <div>
        <h4 ref={heading} tabIndex={-1}>
          {name}
          {state === 'update_available' && <span className="work-picks-copy-badge">{t('workPicks.copies.updateAvailable')}</span>}
        </h4>
        <p>{line}</p>
        <button ref={resetButton} type="button" className="work-picks-copy-reset" disabled={busy} onClick={() => open(setResetting)}
          aria-label={t('workPicks.copies.resetNamed', { name })}>
          {t('library:skills.reset.action')}
        </button>
        {writeError && !reviewing && <p className="work-picks-error" role="alert">
          {t(writeError, { name })}
          <ReconnectButton error={writeError} onOpenProjectSettings={onOpenProjectSettings} />
        </p>}
      </div>
      <div className="work-picks-copy-controls">
        {state === 'update_available' && <>
          <Button ref={reviewButton} size="sm" disabled={busy} onClick={() => open(setReviewing)}
            aria-label={t('workPicks.copies.reviewNamed', { name })}>{t('workPicks.copies.review')}</Button>
          <Button size="sm" disabled={busy} onClick={() => { void keep(); }}
            aria-label={t('workPicks.copies.keepMineNamed', { name })}>{t('workPicks.copies.keepMine')}</Button>
        </>}
        {state === 'source_changed' && (
          <Button size="sm" disabled={busy} onClick={() => { void keep(); }}
            aria-label={t('workPicks.copies.gotItNamed', { name })}>{t('workPicks.copies.gotIt')}</Button>
        )}
        {state === 'up_to_date' && <span className="work-picks-copy-current">{t('workPicks.copies.upToDate')}</span>}
      </div>
      {reviewing && (
        <ReviewUpdateDialog skill={skill} busy={busy} writeError={writeError} reload={reload}
          onOpenProjectSettings={onOpenProjectSettings}
          finalFocus={() => (answered.current ? heading.current : reviewButton.current)}
          onKeep={() => { void keepInReview(); }} onClose={() => setReviewing(false)} />
      )}
      <ResetSkillDialog
        skill={resetting ? skill : null}
        finalFocus={() => (answered.current ? cardHeading.current : resetButton.current)}
        onClose={() => setResetting(false)}
        onConfirm={() => { void confirmReset(); }}
      />
    </div>
  );
}

/* "Your copies": every Factory built-in the user adapted, whatever project
   the pane shows, read from the shared skills store. Only a loaded list
   decides that something is absent (SkillCatalogueStatus): the card waits or
   offers Retry until then. A sidecar that offers no adapting (no skill with
   `canAdapt` or `adaptation`) shows no card at all. `onChanged` hears each
   saved Keep mine, Got it and Reset, after which a copy's layer may differ.
   `onOpenProjectSettings` backs the Open Project settings button that
   follows a team copy's gone-clone sentence; without it, the sentence shows
   alone. */
export function AdaptedSkillsCard({ onChanged, onOpenProjectSettings = null }: {
  onChanged?: () => void;
  onOpenProjectSettings?: OpenProjectSettings;
} = {}) {
  const { t } = useTranslation('factory');
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [resetDone, setResetDone] = useState('');
  const { skills, catalogueStatus, reload } = useSkills();
  const listed = skills ?? [];
  if (catalogueStatus === 'loaded' && !listed.some((skill) => canAdaptSkill(skill) || isAdapted(skill))) return null;
  const adapted = listed.filter(isAdapted)
    .sort((a, b) => STATE_ORDER[a.adaptation.state] - STATE_ORDER[b.adaptation.state] || a.label.localeCompare(b.label));
  return (
    <section className="work-picks-copies" aria-labelledby={titleId}>
      <h3 id={titleId} ref={heading} tabIndex={-1}>{t('workPicks.copies.title')}</h3>
      {adapted.length > 0 ? (
        <div role="list">
          {adapted.map((skill) => (
            <AdaptedSkillRow key={skill.label} skill={skill} reload={reload} cardHeading={heading} onChanged={onChanged}
              onOpenProjectSettings={onOpenProjectSettings}
              onResetDone={(name) => setResetDone(t('library:skills.toast.reset', { name }))} />
          ))}
        </div>
      ) : catalogueStatus === 'error' ? (
        <p className="work-picks-copies-empty" role="alert">
          {t('workPicks.copies.loadError')}{' '}
          <Button size="xs" onClick={() => { void reload(); }}>{t('startBox.retry')}</Button>
        </p>
      ) : catalogueStatus === 'loaded' ? (
        <p className="work-picks-copies-empty">{t('workPicks.copies.empty')}</p>
      ) : (
        <p className="work-picks-copies-empty" role="status">{t('workPicks.copies.loading')}</p>
      )}
      <p className="work-picks-copies-status" role="status">{resetDone}</p>
    </section>
  );
}
