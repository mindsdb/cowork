import { useState } from 'react';
import { useTranslation } from '../../../lib/i18n';
import Ico from '../../components/Icons';
import Button from '../../components/ui/Button';
import { TEXT_SLOT, withTextSlot } from '../../lib/textSlot';
import { SAMPLE_FOLDER, setUpSampleProject } from './sampleProject';

interface ProjectChoice { id: string; name: string }

type TryState =
  | { step: 'idle' }
  | { step: 'cloning' }
  | { step: 'ready' }
  | { step: 'failed'; reason: string };

export interface TrySampleProps {
  projects: readonly ProjectChoice[];
  /** Fills the Start box with the sample's small fix on `projectId`. */
  onReady: (projectId: string) => void;
}

/** The "Try it" card under the Start box: it names the folder before anything
 *  is written, and it never starts work. */
export function TrySample({ projects, onReady }: TrySampleProps) {
  const { t } = useTranslation('factory');
  const [state, setState] = useState<TryState>({ step: 'idle' });
  const folder = <code className="factory-try__folder">{SAMPLE_FOLDER}</code>;

  async function tryIt() {
    setState({ step: 'cloning' });
    try {
      onReady(await setUpSampleProject(projects));
      setState({ step: 'ready' });
    } catch (reason) {
      setState({ step: 'failed', reason: reason instanceof Error ? reason.message : '' });
    }
  }

  const cloning = state.step === 'cloning';
  return <section className="factory-try" aria-label={t('trySample.title')}>
    <span className="factory-try__icon" aria-hidden="true">{Ico.flask(16)}</span>
    <div className="factory-try__text">
      <b>{t('trySample.title')}</b>
      {state.step === 'ready'
        ? <p role="status"><span className="factory-try__ok" aria-hidden="true">{Ico.check(14)}</span>
          {withTextSlot(t('trySample.ready', { folder: TEXT_SLOT }), folder)}</p>
        : <p aria-live="polite">{withTextSlot(t(cloning ? 'trySample.cloning' : 'trySample.body', { folder: TEXT_SLOT }), folder)}</p>}
      {state.step === 'failed' && <div className="factory-try__error" role="alert">
        <span>{t('trySample.failed')}</span>
        {state.reason && <small>{state.reason}</small>}
      </div>}
    </div>
    <Button size="sm" className="factory-try__button" disabled={cloning} onClick={() => void tryIt()}>
      {cloning && <span className="factory-try__spinner" aria-hidden="true" />}
      {t(cloning ? 'trySample.cloningButton' : state.step === 'failed' ? 'trySample.retry' : 'trySample.button')}
    </Button>
  </section>;
}
