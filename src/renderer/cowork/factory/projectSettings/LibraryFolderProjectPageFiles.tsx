import { TriangleAlert } from 'lucide-react';
import { useId } from 'react';

import { useTranslation } from '../../../lib/i18n';
import type { ProjectPageFileOffer, ProjectPageHandOver, ProjectPageKind } from '../../../../shared/factory-contract';
import { Icon } from '../../components/ui/Icon';
import { TEXT_SLOT, withTextSlot } from '../../lib/textSlot';
import { Radio, RadioGroup } from '../../components/ui/RadioGroup';

/* What the person picked for one offered file: make it the project's page of
   its kind, or keep it an ordinary page. */
export type ProjectPageChoice = 'make' | 'keep';

/* Each offered file's choice, by the file's path. */
export type ProjectPageChoices = Readonly<Record<string, ProjectPageChoice>>;

const PATH = 'break-all font-mono text-[12px]';

/* Each kind's name, as the dialog says it ("the project's Log"). */
const KIND_KEYS = {
  readme: 'projectSettings.libraryFolder.pages.kinds.readme',
  context: 'projectSettings.libraryFolder.pages.kinds.context',
  state: 'projectSettings.libraryFolder.pages.kinds.state',
  log: 'projectSettings.libraryFolder.pages.kinds.log',
} as const satisfies Record<ProjectPageKind, string>;

export function useKindName(): (kind: ProjectPageKind) => string {
  const { t } = useTranslation('factory');
  return (kind) => t(KIND_KEYS[kind]);
}

/* The choice each file the Save may take starts on: Keep for a file that
   holds text, since a hand-over can't be undone, and Make for an empty one,
   which loses nothing. */
export function defaultChoices(offers: readonly ProjectPageFileOffer[]): ProjectPageChoices {
  return Object.fromEntries(offers.filter((offer) => offer.may_take)
    .map((offer) => [offer.path, offer.holds_text ? 'keep' : 'make'] as const));
}

/* The Save's hand-over: each file the Save may take and the person chose to
   make the project's page, with the digest the plan read, so the Save refuses
   a file that changed since. */
export function handOverOf(offers: readonly ProjectPageFileOffer[], choices: ProjectPageChoices): ProjectPageHandOver[] {
  return offers.filter((offer) => offer.may_take && choices[offer.path] === 'make')
    .map((offer) => ({ path: offer.path, sha256: offer.sha256 }));
}

function OfferedFile({ offer, choice, onChoose, disabled }: {
  offer: ProjectPageFileOffer;
  choice: ProjectPageChoice;
  onChoose: (choice: ProjectPageChoice) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation('factory');
  const kindName = useKindName();
  const nameId = useId();
  return <div className="grid gap-1.5 rounded-lg border border-solid border-line bg-surface-2 px-3 py-2.5">
    <span id={nameId} className="flex items-center gap-2 text-ink">
      <code className={PATH}>{offer.path}</code>
      <small className="text-[11px] leading-[18.75px] text-ink-3">
        {offer.holds_text ? t('projectSettings.libraryFolder.pages.holdsText') : t('projectSettings.libraryFolder.pages.empty')}
      </small>
    </span>
    <RadioGroup value={choice} onValueChange={(value) => onChoose(value as ProjectPageChoice)} disabled={disabled}
      aria-labelledby={nameId} className="grid gap-1.5">
      <Radio value="make" size="sm" className="flex items-center gap-2">
        <span>{t('projectSettings.libraryFolder.pages.make', { kind: kindName(offer.kind) })}</span>
      </Radio>
      <Radio value="keep" size="sm" className="flex items-center gap-2">
        <span>{t('projectSettings.libraryFolder.pages.keep')}</span>
      </Radio>
    </RadioGroup>
  </div>;
}

/* A file whose kind's page somebody already wrote: the Save keeps it an
   ordinary page, and the line names the page that stays. */
function KeptFile({ offer, projectName }: { offer: ProjectPageFileOffer; projectName: string }) {
  const { t } = useTranslation('factory');
  const kindName = useKindName();
  return <div className="grid gap-1.5 rounded-lg border border-solid border-line bg-surface-2 px-3 py-2.5">
    <code className={`${PATH} text-ink`}>{offer.path}</code>
    <span className="text-[12px] leading-[18px] text-ink-3">
      {withTextSlot(
        t('projectSettings.libraryFolder.pages.kept', { project: projectName, kind: kindName(offer.kind), path: TEXT_SLOT }),
        <code className="break-words font-mono text-[12px]">{offer.project_page_path}</code>,
      )}
    </span>
  </div>;
}

/*
 * The Save dialog's list of the folder's own README.md, context.md, state.md
 * and log.md, as the sidecar's plan offers them, one of each kind: the files
 * to choose about first, in the plan's order, then the files kept. Each file
 * the Save may take asks Make it the project's {kind} or Keep it as an
 * ordinary page. A file whose kind's page somebody already wrote shows as an
 * ordinary page, with the page that stays named. While any file can be made
 * the project's page, the list says a hand-over can't be undone. With no
 * offer, it draws nothing.
 */
export function LibraryFolderProjectPageFiles({ offers, choices, onChoose, projectName, disabled }: {
  offers: readonly ProjectPageFileOffer[];
  choices: ProjectPageChoices;
  onChoose: (path: string, choice: ProjectPageChoice) => void;
  projectName: string;
  disabled?: boolean;
}) {
  const { t } = useTranslation('factory');
  if (offers.length === 0) return null;
  const listed = [...offers.filter((offer) => offer.may_take), ...offers.filter((offer) => !offer.may_take)];
  return <div className="grid gap-2">
    <p className="m-0 text-[12px] font-semibold leading-[18.75px] text-ink-3">{t('projectSettings.libraryFolder.pages.title')}</p>
    {listed.map((offer) => offer.may_take
      ? <OfferedFile key={offer.path} offer={offer} choice={choices[offer.path] ?? 'keep'} disabled={disabled}
        onChoose={(choice) => onChoose(offer.path, choice)} />
      : <KeptFile key={offer.path} offer={offer} projectName={projectName} />)}
    {offers.some((offer) => offer.may_take) && <p className="m-0 flex items-start gap-1.5 text-[12px] leading-[18px] text-warning-text">
      <Icon of={TriangleAlert} size={14} className="mt-px shrink-0" />
      <span>{t('projectSettings.libraryFolder.pages.final')}</span>
    </p>}
  </div>;
}
