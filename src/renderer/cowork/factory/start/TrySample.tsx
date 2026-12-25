import { useTranslation } from '../../../lib/i18n';
import Ico from '../../components/Icons';
import Button from '../../components/ui/Button';
import { TEXT_SLOT, withTextSlot } from '../../lib/textSlot';
import { SAMPLE_FOLDER } from './sampleProject';

export type TryState =
  | { step: 'idle' }
  | { step: 'working' }
  | { step: 'ready' }
  | { step: 'failed'; reason: string };

export interface TrySampleProps {
  state: TryState;
  /** Sets the sample up. The Ready card has no button, so it passes none. */
  onTry?: () => void;
  /** The GitHub account the setup gave the sample project, which the Ready card names. */
  account?: string | null;
}

/** Why the sample couldn't be set up or opened. */
export function SampleError({ title, reason }: { title: string; reason: string }) {
  return <div className="factory-try__error" role="alert">
    <span>{title}</span>
    {reason && <small>{reason}</small>}
  </div>;
}

/** The GitHub account the setup gave the sample project, and where to change it. */
export function SampleAccount({ account, className }: { account: string; className?: string }) {
  const { t } = useTranslation('factory');
  return <p className={className}>{t('trySample.account', { account })}</p>;
}

/** The "Try it" card under the Start box: it names the folder before anything
 *  is written, and it never starts work. */
export function TrySample({ state, onTry, account }: TrySampleProps) {
  const { t } = useTranslation('factory');
  const folder = <code className="factory-try__folder">{SAMPLE_FOLDER}</code>;
  const cloning = state.step === 'working';
  return <section className="factory-try" aria-label={t('trySample.title')}>
    <span className="factory-try__icon" aria-hidden="true">{Ico.flask(16)}</span>
    <div className="factory-try__text">
      <b>{t('trySample.title')}</b>
      {state.step === 'ready'
        ? <p role="status"><span className="factory-try__ok" aria-hidden="true">{Ico.check(14)}</span>
          {withTextSlot(t('trySample.ready', { folder: TEXT_SLOT }), folder)}</p>
        : <p aria-live="polite">{withTextSlot(t(cloning ? 'trySample.cloning' : 'trySample.body', { folder: TEXT_SLOT }), folder)}</p>}
      {state.step === 'ready' && account && <SampleAccount account={account} />}
      {state.step === 'failed' && <SampleError title={t('trySample.failed')} reason={state.reason} />}
    </div>
    {onTry && <Button size="sm" className="factory-try__button" disabled={cloning} onClick={onTry}>
      {cloning && <span className="factory-try__spinner" aria-hidden="true" />}
      {t(cloning ? 'trySample.cloningButton' : state.step === 'failed' ? 'trySample.retry' : 'trySample.button')}
    </Button>}
  </section>;
}
