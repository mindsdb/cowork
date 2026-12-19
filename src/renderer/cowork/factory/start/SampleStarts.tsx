import { useEffect, useId, useState } from 'react';
import { useTranslation } from '../../../lib/i18n';
import TaskModeSamples from '../../components/taskmodes/TaskModeSamples';
import {
  findSampleProjects, setUpSampleProject, type ProjectChoice, type SampleAccounts, type SampleGitHubAccount,
} from './sampleProject';
import { SMALL_FIX_EXAMPLE, STARTER_EXAMPLES, type StarterExample } from './starterExamples';
import { SampleAccount, SampleError, TrySample, type TryState } from './TrySample';

/** What a click here does to the Start box once the sample is set up, which
 *  can wait on a fetch from GitHub: it fills the box with an example on the
 *  sample project. It answers whether it changed the box. It leaves
 *  the box as it is when the draft changed after the click, as when the user
 *  typed or picked another project, and while a start is under way. */
export type AfterSampleSetUp = (projectId: string) => boolean;

export interface SampleStartsProps {
  projects: readonly ProjectChoice[];
  /** The project the Start box has picked. */
  pickedId: string | null;
  /** Takes the Start box's draft at a click on Try it or an example. */
  onExample: (example: StarterExample) => AfterSampleSetUp;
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

/* Says the sample is being set up. The status line stays in the page and only
   its text comes and goes, since many screen readers skip what a live region
   holds when it appears. */
function WaitLine({ working }: { working: boolean }) {
  const { t } = useTranslation('factory');
  return <p className="factory-examples__wait" role="status">{working && <span>{t('trySample.preparing')}</span>}</p>;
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
 *  sample project exists, then the starter examples, whatever project the box
 *  has picked. An example moves the box to the sample project. None of them
 *  starts work. */
export function SampleStarts({ projects, pickedId, onExample }: SampleStartsProps) {
  const { t } = useTranslation('factory');
  const [ids, setIds] = useSampleProjectIds(projects);
  const [state, setState] = useState<TryState>({ step: 'idle' });
  const titleId = useId();
  /* The GitHub account a setup gave the sample project, which the card and
     the line above the examples name. */
  const [attached, setAttached] = useState<SampleGitHubAccount | null>(null);
  /* The example whose pick is setting the sample up, which its row shows. */
  const [picking, setPicking] = useState<string | null>(null);

  /* `next` shows only when the click changed the box. */
  async function setUp(among: readonly ProjectChoice[], after: AfterSampleSetUp, next: TryState) {
    if (state.step === 'working') return;
    setState({ step: 'working' });
    try {
      const { projectId: id, ...accounts } = await setUpSampleProject(among);
      setIds(known => (known?.includes(id) ? known : [...known ?? [], id]));
      setAttached(named => namedAccount(named, accounts));
      setState(after(id) ? next : { step: 'idle' });
    } catch (reason) {
      setState({ step: 'failed', reason: reason instanceof Error ? reason.message : '' });
    }
  }

  if (ids === null) return null;
  if (ids.length === 0) {
    return <TrySample state={state.step === 'ready' ? { step: 'idle' } : state}
      onTry={() => void setUp(projects, onExample(SMALL_FIX_EXAMPLE), { step: 'ready' })} />;
  }
  const working = state.step === 'working';
  const failed = state.step === 'failed' && <SampleError title={t('trySample.openFailed')} reason={state.reason} />;
  /* The examples run in the picked project when it holds the sample, and
     otherwise in the first project that does, named ones first, which the line
     under the title names. */
  const onSample = pickedId !== null && ids.includes(pickedId);
  const runsIn = onSample ? pickedId : ids[0];
  const runsInName = onSample ? null : projects.find(row => row.id === runsIn)?.name ?? null;
  const samples = STARTER_EXAMPLES.map(example => ({ label: t(example.label), prompt: t(example.task), example }));
  return <>
    {state.step === 'ready' && <TrySample state={state} account={attached?.label} />}
    <section className="factory-examples" aria-labelledby={titleId}>
      <b id={titleId}>{t('trySample.examples.title')}</b>
      {runsInName && <p className="factory-examples__project">{t('trySample.examples.runsIn', { project: runsInName })}</p>}
      {state.step !== 'ready' && attached && <SampleAccount className="factory-examples__account" account={attached.label} />}
      <TaskModeSamples className="" mode={{ samplesVariant: 'rows', samples }} onPick={(prompt: string) => {
        const picked = samples.find(sample => sample.prompt === prompt);
        /* That project alone, so its own checkout comes back if it was removed. */
        if (!picked) return;
        setPicking(prompt);
        void setUp(projects.filter(row => row.id === runsIn), onExample(picked.example), { step: 'idle' }).finally(() => setPicking(null));
      }} busyPrompt={working ? picking : null} />
      <WaitLine working={working} />
      {failed}
    </section>
  </>;
}
