import { useEffect, useState } from 'react';
import { claudeTrustQuestionDue, dismissClaudeTrustQuestion, readClaudeTrustAnswers, targetKey } from './claudeTrust';
import { ClaudeTrustQuestion } from './ClaudeTrustQuestion';
import { useClaudeTrust, useClaudeTrustDismissals, useClaudeTrustGate } from './useClaudeTrust';

/* The keys (targetKey) of the folders a Project's Claude Code agents get, read
   once from the sidecar while `active`, with no read of Claude Code's own
   trust. Null until the read lands, when it fails, and where the trust
   question is off (useClaudeTrustGate). */
export function useClaudeTrustTargetKeys(projectId: string, active: boolean): ReadonlySet<string> | null {
  const on = useClaudeTrustGate(active) === 'on';
  const [read, setRead] = useState<{ projectId: string; keys: ReadonlySet<string> } | null>(null);
  useEffect(() => {
    if (!on) return undefined;
    const controller = new AbortController();
    readClaudeTrustAnswers({ projectId, signal: controller.signal }).then(
      (answers) => {
        if (!controller.signal.aborted) setRead({ projectId, keys: new Set(answers.targets.map(targetKey)) });
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [on, projectId]);
  return on && read?.projectId === projectId ? read.keys : null;
}

/* A Project whose settings just closed: its name, for the question's lead,
   and the folders its agents got when the settings opened
   (useClaudeTrustTargetKeys), or null when those couldn't be read. */
export interface ClaudeTrustAfterSettingsAsk {
  readonly projectId: string;
  readonly projectName: string;
  readonly before: ReadonlySet<string> | null;
}

/*
 * The Project's trust question, once its settings closed with a repository
 * or extra folder they didn't list when they opened. It opens by the
 * Repositories card's rules: only where the trust question is on
 * (useClaudeTrust), and only for a folder with no answer that the person
 * hasn't dismissed the question with (claudeTrustQuestionDue). With no
 * `before`, every unanswered folder counts as added. It reads once, decides
 * once, and calls `onDone` when it doesn't open or once it closes; closing
 * it records the dismissal, as the card's does.
 */
export function ClaudeTrustAfterSettings({ projectId, projectName, before, onDone }: ClaudeTrustAfterSettingsAsk & {
  onDone: () => void;
}) {
  const trust = useClaudeTrust(projectId, { active: true });
  const dismissals = useClaudeTrustDismissals();
  const [opens, setOpens] = useState<boolean | null>(null);
  const { load } = trust;
  if (opens === null && load.kind !== 'loading') {
    const added = load.kind === 'ready' ? load.rows.filter((row) => before === null || !before.has(targetKey(row.target))) : [];
    setOpens(claudeTrustQuestionDue(dismissals, projectId, added));
  }
  useEffect(() => {
    if (opens === false) onDone();
  }, [opens, onDone]);
  if (!opens || load.kind !== 'ready') return null;
  const { rows } = load;
  return <ClaudeTrustQuestion projectName={projectName} rows={rows} opensItself onSave={trust.save} onStale={trust.reread}
    onClose={() => {
      dismissClaudeTrustQuestion(projectId, rows);
      onDone();
    }} />;
}
