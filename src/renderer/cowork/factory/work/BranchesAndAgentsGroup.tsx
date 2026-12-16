import { useId, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { Input } from '../../components/ui/Input';
import { Section, SettingsGroup } from '../../views/settings/settingsLayout';
import { saveBranchPrefix } from './branchPrefix';

type SaveState = 'idle' | 'saving' | 'saved' | 'invalid' | 'failed';

/*
 * Settings › Factory › Work › Branches and agents. Branch prefix starts each
 * agent's branch name. The field saves when it loses focus or on Enter, and
 * shows the prefix the sidecar stored, which it trims of spaces and of a
 * leading or trailing "/". Clearing it saves "", which Cowork never fills
 * again.
 */
export function BranchesAndAgentsGroup({ prefix }: { prefix: string | null }) {
  const { t } = useTranslation('settings');
  const titleId = useId();
  const labelId = useId();
  const descriptionId = useId();
  const [value, setValue] = useState(prefix ?? '');
  const [save, setSave] = useState<SaveState>('idle');
  /* What the field holds now, read when a save answers: text typed while the
     save ran stays, and the answer then says nothing about it. */
  const current = useRef(value);
  /* The prefix the sidecar stored last. */
  const stored = useRef(prefix ?? '');
  const saving = useRef(false);
  /* A blur or Enter came while a save ran: save what the field holds once it answers. */
  const commitAgain = useRef(false);

  async function commit(): Promise<void> {
    if (saving.current) {
      commitAgain.current = true;
      return;
    }
    const submitted = current.current;
    const next = submitted.trim();
    if (next === stored.current) return;
    saving.current = true;
    setSave('saving');
    const answer = await saveBranchPrefix(next);
    saving.current = false;
    if (answer.ok) stored.current = answer.prefix;
    if (current.current !== submitted) {
      setSave('idle');
    } else if (answer.ok) {
      setValue(answer.prefix);
      current.current = answer.prefix;
      setSave('saved');
    } else {
      setSave(answer.error === 'invalid_branch_prefix' ? 'invalid' : 'failed');
    }
    if (commitAgain.current) {
      commitAgain.current = false;
      await commit();
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void commit();
  }

  /* Cowork's settings card and row: the title and its line on the left, the
     field and what its last save found on the right. */
  return <section aria-labelledby={titleId}>
    <SettingsGroup title={<span id={titleId}>{t('factoryWork.branches.title')}</span>}>
      <Section title={<span id={labelId}>{t('factoryWork.branches.prefix.label')}</span>}
        subtitle={<span id={descriptionId}>{t('factoryWork.branches.prefix.description')}</span>}>
        <form className="flex flex-col gap-1" onSubmit={submit}>
          <Input variant="mono" spellCheck={false} autoCapitalize="off" autoCorrect="off"
            value={value} aria-labelledby={labelId} aria-describedby={descriptionId} aria-invalid={save === 'invalid'}
            onChange={next => { current.current = next; setValue(next); if (save !== 'saving') setSave('idle'); }}
            onBlur={() => { void commit(); }} />
          {save === 'invalid' && <p role="alert" className="font-body text-xs text-danger m-0">{t('factoryWork.branches.prefix.invalid')}</p>}
          {save === 'failed' && <p role="alert" className="font-body text-xs text-danger m-0">{t('factoryWork.branches.prefix.saveFailed')}</p>}
          {save === 'saved' && <p role="status" className="font-body text-xs text-ink-3 m-0">{t('factoryWork.branches.prefix.saved')}</p>}
        </form>
      </Section>
    </SettingsGroup>
  </section>;
}

export function BranchPrefixReadFailed({ onRetry }: { onRetry: () => void }) {
  const { t } = useTranslation('settings');
  return <p role="alert" className="font-body text-sm text-ink-3 m-0 mb-3.5">
    {t('factoryWork.branches.prefix.readFailed')}{' '}
    <Button type="button" variant="subtle" size="xs" onClick={onRetry}>{t('factoryWork.branches.prefix.retry')}</Button>
  </p>;
}
