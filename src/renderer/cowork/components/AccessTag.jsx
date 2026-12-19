// Who can see something, as a tag: the one an artifact wears (Only you,
// Restricted, Everyone at ‹org›), shared by projects and skills (ENG-4943,
// ENG-5106). A restricted tag names who it reaches on hover when its
// teams and people are known (the owner's view), and says only that it is
// restricted otherwise.
//
//   <AccessTag choice={AUDIENCE_CHOICE.SPECIFIC} teamIds={…} userIds={…} orgName="Acme" kind={SHARED_KIND.SKILL} />

import Ico from './Icons';
import { Badge, Tooltip } from './ui';
import { AudienceHint, audienceChoiceLabel } from './artifacts/ArtifactStatus';
import { AUDIENCE_CHOICE, everyoneAtDesc, onlyMeDesc, restrictedDesc } from '../lib/orgSharing';

const ICONS = {
  [AUDIENCE_CHOICE.PRIVATE]: Ico.user,
  [AUDIENCE_CHOICE.SPECIFIC]: Ico.people,
  [AUDIENCE_CHOICE.ORG]: Ico.building,
};

function hintFor(choice, { teamIds, userIds, orgName, kind }) {
  if (choice === AUDIENCE_CHOICE.ORG) return everyoneAtDesc();
  if (choice === AUDIENCE_CHOICE.PRIVATE) return onlyMeDesc(kind);
  if (teamIds.length === 0 && userIds.length === 0) return restrictedDesc();
  return <AudienceHint audience={{ teamIds, userIds }} orgName={orgName} />;
}

/**
 * `label`, `icon` and `hint` replace the choice's own (a project's tag reads
 * "Shared · 2" with a lock on "Only you", ENG-5823). With `onClick` the tag
 * is a button (the project header's opens Share); `testId` then marks it.
 * `hintOpen` / `onHintOpenChange` hold its hover open, for a hint a click
 * also shows (the default project's: why it can't be shared).
 */
export function AccessTag({
  choice, teamIds = [], userIds = [], orgName = null, kind, testId, label = null, icon = null, hint = null, onClick = null, size = 'sm',
  hintOpen, onHintOpenChange,
}) {
  if (!choice || !ICONS[choice]) return null;
  const badge = (
    <Badge
      variant="default"
      size={size}
      icon={icon || ICONS[choice](12)}
      data-testid={onClick ? undefined : testId}
      data-access={choice}
    >
      {label || audienceChoiceLabel(choice, orgName)}
    </Badge>
  );
  return (
    <Tooltip
      content={hint ?? hintFor(choice, { teamIds, userIds, orgName, kind })}
      open={hintOpen}
      onOpenChange={onHintOpenChange}
      closeOnClick={onHintOpenChange ? false : undefined}
    >
      {/* Above a row's own click target, so the hover reaches the tag. */}
      <span className="relative z-10 inline-flex">
        {onClick ? (
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onClick(e); }}
            data-testid={testId}
            data-access={choice}
            className="inline-flex cursor-pointer rounded-full border-0 bg-transparent p-0 text-inherit hover:opacity-80 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent [-webkit-app-region:no-drag]"
          >
            {badge}
          </button>
        ) : badge}
      </span>
    </Tooltip>
  );
}

export default AccessTag;
