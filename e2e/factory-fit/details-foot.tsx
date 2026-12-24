/* A hand-off's Details foot: Build's picks, then a refusal's fix or Not now,
   Start and ⋯ with the rest, in a box as wide as the Details popup
   (`width`, 900 by default). `fixes` names how many refusals show their fix (0, 1 or 2), and
   `kept=1` drops Not now, as a kept start's Details does. */
import '../../src/renderer/cowork/factory/asks/ask-cards.css';
import { RefusalCard } from '../../src/renderer/cowork/factory/launch/LaunchChecks';
import { HostedStartComposer } from '../../src/renderer/cowork/factory/start/HostedStartComposer';
import { DEFAULT_START_PICK } from '../../src/renderer/cowork/factory/start/StartPicks';

const params = new URLSearchParams(location.search);
const nothing = () => undefined;
/* Plan's suggested picks, as the board draws them: Opus 5.5 at High, with the Suggested tag on the effort. */
const PICK = { ...DEFAULT_START_PICK, harness: 'claude_code' as const, model: 'claude-opus-5-5', effort: 'high' };
const SUGGESTED = { harness: 'claude_code' as const, model: 'claude-opus-5-5', effort: 'high', ultracode: false };
const MODELS = [{ id: 'claude-opus-5-5', name: 'Opus 5.5' }];
const MODEL_META = { modelEfforts: { 'claude-opus-5-5': { efforts: ['low', 'medium', 'high', 'xhigh', 'max'] } } };
const REFUSALS = [
  { title: 'Clone this project’s repository', label: 'Project settings' },
  { title: 'Claude Code isn’t installed', label: 'Retry' },
].slice(0, Number(params.get('fixes') ?? 1));

export function DetailsFoot() {
  return <div data-testid="popup" style={{ width: Number(params.get('popup') ?? 900) }}>
    <HostedStartComposer projectId="p1" agent="Build" flowAgent="build" pick={PICK} onPick={nothing}
      ready failureMessage="Start failed." onStart={async () => undefined} models={MODELS} modelMeta={MODEL_META}
      handoff={{ flowAgent: 'start_work', canDefer: true, suggested: SUGGESTED, onNotNow: params.get('kept') === '1' ? undefined : nothing }}
      details={{ showChecks: true, lead: null, onState: nothing }}
      summary={REFUSALS.map(({ title, label }) => <RefusalCard key={title} role="note" title={title} body="Why." action={{ label, onClick: nothing }} />)} />
  </div>;
}
