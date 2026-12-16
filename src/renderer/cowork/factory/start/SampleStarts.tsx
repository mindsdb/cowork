import { useEffect, useState } from 'react';
import { useTranslation } from '../../../lib/i18n';
import Ico from '../../components/Icons';
import TaskModeSamples from '../../components/taskmodes/TaskModeSamples';
import Button from '../../components/ui/Button';
import { findSampleProjects, setUpSampleProject, type SampleAccounts, type SampleGitHubAccount } from './sampleProject';
import { SMALL_FIX_EXAMPLE, STARTER_EXAMPLES, type StarterExample } from './starterExamples';
import { SampleAccount, SampleError, TrySample, type TryState } from './TrySample';

interface ProjectChoice { id: string; name: string }

export interface SampleStartsProps {
  projects: readonly ProjectChoice[];
  /** The project the Start box has picked. */
  pickedId: string | null;
  /** Picks the sample project in the Start box. */
  onOpen: (projectId: string) => void;
  /** Fills the Start box with an example on the sample project. */
  onExample: (projectId: string, example: StarterExample) => void;
}

/* The ids of the projects that hold the sample, or null until the first read
   answers. A failed first read answers none, so Try it shows and its click
   reads again and says why. A later failure keeps the last answer. */
function useSampleProjectIds(projects: readonly ProjectChoice[]) {
  const [ids, setIds] = useState<readonly string[] | null>(null);
  useEffect(() => {
    let live = true;
    findSampleProjects(projects).then(
      found => { if (live) setIds(found.map(row => row.id)); },
      () => { if (live) setIds(known => known ?? []); },
    );
    return () => { live = false; };
  }, [projects]);
  return [ids, setIds] as const;
}

/* The account the line names after a setup: the one the setup gave, else the
   one named before while the project still holds it. A setup that couldn't
   read the project's accounts keeps the line as it was. */
function namedAccount(named: SampleGitHubAccount | null, { given, held }: SampleAccounts): SampleGitHubAccount | null {
  if (given) return given;
  if (named && held && !held.includes(named.name)) return null;
  return named;
}

/** What the Start box offers under it on the sample repository: Try it until a
 *  sample project exists, then a button that picks that project, and the
 *  starter examples while it is picked. None of them starts work. */
export function SampleStarts({ projects, pickedId, onOpen, onExample }: SampleStartsProps) {
  const { t } = useTranslation('factory');
  const [ids, setIds] = useSampleProjectIds(projects);
  const [state, setState] = useState<TryState>({ step: 'idle' });
  /* The GitHub account a setup gave the sample project, which the card and
     the line above the examples name. */
  const [attached, setAttached] = useState<SampleGitHubAccount | null>(null);

  async function setUp(among: readonly ProjectChoice[], done: (projectId: string) => void, next: TryState) {
    if (state.step === 'working') return;
    setState({ step: 'working' });
    try {
      const { projectId: id, ...accounts } = await setUpSampleProject(among);
      setIds(known => (known?.includes(id) ? known : [...known ?? [], id]));
      setAttached(named => namedAccount(named, accounts));
      done(id);
      setState(next);
    } catch (reason) {
      setState({ step: 'failed', reason: reason instanceof Error ? reason.message : '' });
    }
  }

  if (ids === null) return null;
  if (ids.length === 0) {
    return <TrySample state={state.step === 'ready' ? { step: 'idle' } : state}
      onTry={() => void setUp(projects, id => onExample(id, SMALL_FIX_EXAMPLE), { step: 'ready' })} />;
  }
  const failed = state.step === 'failed' && <SampleError title={t('trySample.openFailed')} reason={state.reason} />;
  if (pickedId === null || !ids.includes(pickedId)) {
    return <div className="factory-sample-open">
      <Button size="sm" disabled={state.step === 'working'} onClick={() => void setUp(projects, onOpen, { step: 'idle' })}>
        <span className="factory-sample-open__icon" aria-hidden="true">{Ico.flask(14)}</span>{t('trySample.open')}
      </Button>
      {failed}
    </div>;
  }
  const samples = STARTER_EXAMPLES.map(example => ({ label: t(example.label), prompt: t(example.task), example }));
  return <>
    {state.step === 'ready' && <TrySample state={state} account={attached?.label} />}
    <section className="factory-examples" aria-label={t('trySample.examples.title')} aria-busy={state.step === 'working'}>
      <b>{t('trySample.examples.title')}</b>
      {state.step !== 'ready' && attached && <SampleAccount className="factory-examples__account" account={attached.label} />}
      <TaskModeSamples className="" mode={{ samplesVariant: 'rows', samples }} onPick={(prompt: string) => {
        const picked = samples.find(sample => sample.prompt === prompt);
        /* The picked project alone, so its own checkout comes back if it was removed. */
        if (picked) void setUp(projects.filter(row => row.id === pickedId), id => onExample(id, picked.example), { step: 'idle' });
      }} />
      {state.step === 'working' && <p className="factory-examples__wait" role="status">{t('trySample.preparing')}</p>}
      {failed}
    </section>
  </>;
}
