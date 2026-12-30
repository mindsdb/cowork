// `<SkillDetail>`: one skill, opened from a row on the Skills page, laid out
// like every detail page: the name as the title with the description under it
// and the actions at the right; one quiet line of facts (Project, Shared with,
// Always on, Owner, Updated); then the instructions in a <PromptBlock>, in the
// Library's reader (sanitized, with no charts or forms, and Mermaid drawn in a
// sandboxed frame).
//
// The audience is said once, in the properties line: "Everyone at ‹org›",
// "Only me", or for a list a compact "Platform, Ana López +2" that
// opens the full list.
//
// SkillsView owns every action and permission: it passes the actions, the
// notes and, outside MindsHub mode, the sharing control in as slots, so this
// file only lays them out.

import { Popover } from '@base-ui/react/popover';
import Ico from './Icons';
import { Button, Tooltip } from './ui';
import { Fact, Facts, PageHeader, StatusDot } from './collection';
import PromptBlock from './PromptBlock';
import { AudienceList, personNotLoaded, useRecipientItems } from './RecipientRows';
import { projectLabelByName } from '../lib/projectLabel';
import { localDate, relativeAge } from '../lib/formatTime';
import {
  alwaysOnBadge,
  alwaysOnBadgeHint,
  onlyMeTitle,
  canEditSkill,
  everyoneAtLabel,
  isOrgSharingOn,
  isSkillAlwaysOn,
  namesDefaultTeam,
  skillAccess,
  skillOwnerEmail,
  withoutDefaultTeam,
} from '../lib/orgSharing';
import { useKnownPeople, useMindsHubTeams } from '../hooks/useOrgSharing';
import { isSharedSkill } from '../lib/skillSharing';
import { formatList, useTranslation } from '../../lib/i18n';
import { popupPadding } from './ui/popupPadding';

const NO_IDS = [];
// How many names the compact audience spells out before "+N".
const NAMES_SHOWN = 2;

/* Who owns an org skill: "You" for the caller's own (the server names only
   their address), else the owner named from their id. */
function OwnerValue({ skill }) {
  const { t } = useTranslation('library');
  const email = skillOwnerEmail(skill);
  const ownerId = typeof skill?.owner?.id === 'string' && skill.owner.id ? skill.owner.id : null;
  const known = useKnownPeople(!email && ownerId ? [ownerId] : NO_IDS);
  if (email && canEditSkill(skill)) return <span title={email}>{t('skillDetail.you')}</span>;
  if (email) return <span className="truncate" title={email}>{email}</span>;
  const person = known.people[0];
  if (!person) return <span className="text-ink-3">{t('skillDetail.unknown')}</span>;
  if (person.pending) return <span className="text-ink-3">{t('recipients.loading')}</span>;
  if (person.failed) return <span className="text-ink-3">{personNotLoaded()}</span>;
  const name = person.name || person.email;
  if (!name) return <span className="text-ink-3">{t('skillDetail.unknown')}</span>;
  return <span className="truncate" title={person.email || name}>{name}</span>;
}

/**
 * Who a skill reaches, said once and briefly: "Everyone at ‹org›", "Only
 * me", or the first names of a list with "+N", which opens the whole list.
 */
function AudienceValue({ skill, orgName, teamsState: teamsProp }) {
  const { t } = useTranslation('library');
  const sharedWithLabel = t('recipients.sharedWith');
  const access = skillAccess(skill);
  const ownTeams = useMindsHubTeams(!teamsProp);
  const teamsState = teamsProp || ownTeams;
  const teams = teamsState.teams || NO_IDS;
  const everyone = access.orgAllowed || namesDefaultTeam(access.allowedTeamIds, teams);
  const teamIds = withoutDefaultTeam(access.allowedTeamIds, teams);
  // Named exactly as the full list's rows name them.
  const listed = useRecipientItems(
    { teamIds: everyone ? NO_IDS : teamIds, userIds: everyone ? NO_IDS : access.allowedUserIds },
    { teamsState, orgName },
  );

  if (everyone) return <span className="truncate">{everyoneAtLabel(orgName)}</span>;
  if (teamIds.length === 0 && access.allowedUserIds.length === 0) return <span>{onlyMeTitle()}</span>;

  const names = listed.map((item) => item.primary);
  const rest = names.length - NAMES_SHOWN;
  // A cut list ends in "+N", so only a whole one reads as a sentence list.
  const compact = rest > 0 ? `${names.slice(0, NAMES_SHOWN).join(', ')} +${rest}` : formatList(names);

  return (
    <Popover.Root>
      <Popover.Trigger
        aria-label={t('skillDetail.audienceAriaLabel', { names: compact })}
        className="inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1 rounded-md border-0 bg-transparent p-0 font-body text-13 leading-[20px] text-ink-2 hover:text-ink hover:underline hover:decoration-line hover:underline-offset-[3px] focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2"
        data-testid="skill-audience-summary"
      >
        <span className="truncate">{compact}</span>
        <span aria-hidden="true" className="inline-flex shrink-0 text-ink-4">{Ico.chevDown(12)}</span>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="bottom" align="start" sideOffset={6} collisionPadding={popupPadding()} style={{ zIndex: 90 }}>
          <Popover.Popup
            aria-label={sharedWithLabel}
            className="flex max-h-[min(360px,70vh)] flex-col overflow-hidden rounded-xl bg-surface font-body outline-none"
            style={{ width: 'min(320px, 92vw)', boxShadow: 'var(--sh-popup)' }}
          >
            <div className="section-label px-4 pt-3 pb-1">{sharedWithLabel}</div>
            <div className="min-h-0 overflow-y-auto px-2 pb-2">
              <AudienceList
                orgAllowed={access.orgAllowed}
                teamIds={access.allowedTeamIds}
                userIds={access.allowedUserIds}
                orgName={orgName}
                teamsState={teamsState}
                label={sharedWithLabel}
                limit={50}
                flush={false}
              />
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

/**
 * @param {{
 *   skill: object,
 *   projects?: Array<object>,
 *   capabilities?: import('../lib/sharingContract').SharingCapabilities | null,
 *   orgName?: string | null,
 *   teamsState?: object | null,
 *   enabled: boolean,
 *   disabledForEveryone?: boolean,
 *   actions?: import('react').ReactNode,
 *   notes?: import('react').ReactNode,
 *   sharingControl?: import('react').ReactNode,
 *   canEdit?: boolean,
 *   onBack?: () => void,
 *   onEdit?: () => void,
 * }} props
 */
export default function SkillDetail({
  skill, projects = [], capabilities = null, orgName = null, teamsState = null, enabled = true, disabledForEveryone = false,
  actions = null, notes = null, sharingControl = null, canEdit = false, onBack, onEdit,
}) {
  const { t } = useTranslation('library');
  const sharedWithLabel = t('recipients.sharedWith');
  const project = projectLabelByName(projects, skill.projects?.[0] || skill.project) || t('skillDetail.allProjects');
  // Sharing in MindsHub mode is on where `capabilities`
  // (useSharingCapabilities' answer) says so.
  const orgSharingOn = isOrgSharingOn(capabilities);
  const alwaysOn = orgSharingOn && isSkillAlwaysOn(skill);
  const age = relativeAge(skill.updatedAt);
  const updated = localDate(skill.updatedAt, { dateStyle: 'medium', timeStyle: 'short' });
  const showAudience = orgSharingOn && !skill.isBuiltin;
  // Without sharing in MindsHub mode a skill is shared with everyone or
  // nobody; one that offers no control (someone else's) still says so.
  const sharedWithEveryone = !orgSharingOn && !sharingControl && isSharedSkill(skill);
  const showOwner = orgSharingOn && !skill.isBuiltin && (skillOwnerEmail(skill) || skill.owner?.id);

  return (
    <>
      <PageHeader
        crumbs={[{ label: t('skills.title'), onClick: onBack }]}
        title={skill.label}
        subtitle={(
          <div className="flex flex-col gap-2">
            {skill.description && <p className="m-0 select-text">{skill.description}</p>}
            <Facts label={t('skillDetail.details')} testId="skill-properties">
              {/* Off for everyone, by an editor, is said to every viewer; else
                  the caller's own off. */}
              {(disabledForEveryone || !enabled) && (
                <Fact><StatusDot>{t(disabledForEveryone ? 'skillDetail.disabledForEveryone' : 'skillDetail.disabled')}</StatusDot></Fact>
              )}
              <Fact label={t('skillDetail.project')} testId="skill-meta-project">
                <span className="truncate select-text">{project}</span>
              </Fact>
              {showAudience && (
                <Fact label={sharedWithLabel} testId="skill-meta-audience">
                  <AudienceValue skill={skill} orgName={orgName} teamsState={teamsState} />
                </Fact>
              )}
              {sharingControl && (
                <Fact label={sharedWithLabel} testId="skill-meta-sharing">{sharingControl}</Fact>
              )}
              {sharedWithEveryone && (
                <Fact label={sharedWithLabel} testId="skill-meta-sharing">{t('skillDetail.everyone')}</Fact>
              )}
              {alwaysOn && (
                <Fact testId="skill-meta-always-on">
                  <Tooltip content={alwaysOnBadgeHint()}>
                    <span tabIndex={0} className="inline-flex items-center gap-1.5 rounded text-accent focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2">
                      <span aria-hidden="true" className="inline-block h-[6px] w-[6px] rounded-full bg-accent" />
                      {alwaysOnBadge()}
                    </span>
                  </Tooltip>
                </Fact>
              )}
              {skill.isBuiltin && <Fact testId="skill-meta-builtin">{t('skillDetail.builtIn')}</Fact>}
              {showOwner && (
                <Fact label={t('skillDetail.owner')} testId="skill-meta-owner"><OwnerValue skill={skill} /></Fact>
              )}
              {age && (
                <Fact label={t('skillDetail.updated')} testId="skill-meta-updated">
                  <span title={updated || undefined}>{age}</span>
                </Fact>
              )}
            </Facts>
          </div>
        )}
        actions={actions && (
          <div role="group" aria-label={t('skillDetail.actions')} className="flex flex-wrap items-center gap-2">{actions}</div>
        )}
      />
      <div className="flex flex-col gap-6 max-sm:gap-4">
        {notes}
        <PromptBlock
          title={t('skillDetail.instructions')}
          text={skill.declarative}
          id={`skill-${skill.label}`}
          reader
          empty={(
            <div className="flex flex-col items-start gap-3" data-testid="skill-instructions-empty">
              <p className="m-0 text-base text-ink-3">{t('skillDetail.noInstructions')}</p>
              {canEdit && onEdit && (
                <Button size="sm" onClick={onEdit}>
                  {Ico.edit(14)}
                  {t('skillDetail.addInstructions')}
                </Button>
              )}
            </div>
          )}
        />
      </div>
    </>
  );
}
