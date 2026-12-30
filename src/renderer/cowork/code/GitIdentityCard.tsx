import { useState } from 'react';

import Alert from '../components/ui/Alert';
import Button from '../components/ui/Button';
import Input from '../components/ui/Input';
import { useTranslation } from '../../lib/i18n';


/** What Review › Deliver needs to ask for a Git identity and retry the commit. */
export interface GitIdentitySetup {
  /** Prefilled from the signed-in account; the user can change either. */
  name: string;
  email: string;
  /** Saves the identity, then retries the commit that stopped. Throws to show a message. */
  onSubmit: (name: string, email: string) => Promise<void>;
}


export function looksLikeEmail(value: string): boolean {
  const trimmed = value.trim();
  const at = trimmed.indexOf('@');
  return at > 0 && at < trimmed.length - 1 && !/\s/.test(trimmed);
}


/**
 * Shown when a commit stopped because Git has no author identity on this
 * computer (a fresh Windows account has none and Git for Windows cannot guess
 * an email). Saving writes only what Git lacks and reruns the same commit.
 */
export function GitIdentityCard({ setup, busy = false }: { setup: GitIdentitySetup; busy?: boolean }) {
  const { t } = useTranslation('code');
  const [name, setName] = useState(setup.name);
  const [email, setEmail] = useState(setup.email);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [prefill, setPrefill] = useState({ name: setup.name, email: setup.email });
  if (prefill.name !== setup.name || prefill.email !== setup.email) {
    setPrefill({ name: setup.name, email: setup.email });
    setName(setup.name);
    setEmail(setup.email);
  }
  const ready = Boolean(name.trim()) && looksLikeEmail(email);
  const disabled = busy || saving;

  const save = async () => {
    setSaving(true);
    setError('');
    try {
      await setup.onSubmit(name.trim(), email.trim());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('gitIdentity.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="code-git-identity" aria-labelledby="code-git-identity-title">
      <div className="code-git-identity__intro">
        <div className="code-field-label" id="code-git-identity-title">{t('gitIdentity.title')}</div>
        <p>{t('gitIdentity.body')}</p>
      </div>
      <div className="code-git-identity__form">
        <Input value={name} onChange={setName} placeholder={t('gitIdentity.namePlaceholder')} aria-label={t('gitIdentity.nameAriaLabel')} disabled={disabled} />
        <Input value={email} onChange={setEmail} placeholder="you@example.com" type="email" aria-label={t('gitIdentity.emailAriaLabel')} disabled={disabled} />
        <Button size="sm" variant="primary" disabled={!ready || disabled} onClick={() => void save()}>
          {saving ? t('gitIdentity.saving') : t('gitIdentity.save')}
        </Button>
      </div>
      {error && <Alert variant="danger">{error}</Alert>}
    </section>
  );
}
