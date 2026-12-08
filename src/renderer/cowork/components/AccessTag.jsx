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

export function AccessTag({ choice, teamIds = [], userIds = [], orgName = null, kind, testId }) {
  if (!choice || !ICONS[choice]) return null;
  return (
    <Tooltip content={hintFor(choice, { teamIds, userIds, orgName, kind })}>
      {/* Above a row's own click target, so the hover reaches the tag. */}
      <span className="relative z-10 inline-flex">
        <Badge variant="default" size="sm" icon={ICONS[choice](12)} data-testid={testId} data-access={choice}>
          {audienceChoiceLabel(choice, orgName)}
        </Badge>
      </span>
    </Tooltip>
  );
}

export default AccessTag;
