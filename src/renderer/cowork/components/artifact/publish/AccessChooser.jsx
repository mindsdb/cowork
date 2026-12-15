// AccessChooser — the "Who can access your app" picker.
//
// One controlled component for every publish surface (the viewer's Share
// menu, which the Artifacts page and the chat card open too: ENG-4687), so
// the access logic, and its validation, lives in exactly one place. The
// chosen access is a card that opens the others in a dropdown; skinned with
// the app's `--accent` / `--surface` / `--line` tokens.
//
// The choices, private → public (AUDIENCE_CHOICE, the same values a skill's
// audience uses): Only me, Everyone at ‹org› (sharing in MindsHub mode, or
// on Desktop for an organization: `orgAudience`), Specific teams and people
// (or, without sharing, Specific people by email), Password protected,
// Public, and Public website (MindsHub mode, where the caller offers it:
// `website`). The chosen one's field (the password, the recipients) unfolds
// under the card.
//
// Controlled via a single `value` draft + `onChange`:
//   const [draft, setDraft] = useState(accessDraftFromArtifact(artifact));
//   <AccessChooser value={draft} onChange={setDraft} />
//   // on confirm: publish(buildAccessPayload(draft))

import { useRef, useState, useInsertionEffect } from 'react';
import { Popover } from '@base-ui/react/popover';
import Ico from '../../Icons';
import { Tooltip } from '../../ui';
import RecipientField from '../../RecipientField';
import { isEmailShaped } from '../../../lib/emailAddress';
import { PLATFORM_UI } from '../../../../lib/deployment';
import i18n, { useTranslation } from '../../../../lib/i18n';
import { getOrgMode } from '../../../../lib/orgMode';
import { hasSharedPublishToken } from '../../../../lib/sharedPublishToken';
import AudiencePanel, { everyoneOption, onlyMeOption, specificOption } from '../../AudiencePanel';
import {
  AUDIENCE_CHOICE,
  everyoneAtDesc,
  onlyMeDesc,
  onlyMeTitle,
  SHARED_KIND,
  specificDesc,
  specificTitle,
  everyoneAtLabel,
  isOrgAudienceOn,
  isOrgSharingOn,
  isOwnerOnlyAccess,
  namesDefaultTeam,
  orgShareLockReason,
  withoutDefaultTeam,
} from '../../../lib/orgSharing';
import OrgAlsoHasAccessNote from './OrgAlsoHasAccessNote';
import {
  desktopRestrictedAccessRequest,
  orgRestrictedAccessRequest,
  readArtifactAudience,
  withNotifyRequest,
} from '../../../lib/sharingContract';

// Shared class strings for the bare-input shell (a bordered row wrapping an
// unstyled <input>), so the password field and any future inputs stay in sync.
const INPUT_SHELL = 'flex items-center gap-[6px] bg-surface-2 border border-solid border-line rounded-card-row pt-0 pr-2 pb-0 pl-[10px]';
const BARE_INPUT = 'flex-1 min-w-0 bg-transparent border-0 [outline:none] text-ink font-[family-name:var(--font-mono)] text-[13px] py-[9px] px-0';

// ── Access-draft helpers (the contract between UI and the publish API) ──

// A new share starts from Only me, so a link nobody chose access for opens to
// its owner alone. A shared-token deployment has no Only me
// (DEFAULT_MODES), so nothing is picked and Share waits for a choice.
// `preselect: false` leaves nothing picked either.
export function newAccessDraft({ preselect = true } = {}) {
  return {
    mode: preselect && !SHARED_TOKEN_PUBLISH ? AUDIENCE_CHOICE.PRIVATE : '',
    password: '', emailsText: '', teamIds: [], userIds: [],
  };
}

// Seed a draft from an artifact's current (owner-side) access state, so
// re-opening the chooser pre-selects what's already live.
//
// The wire format has four modes (website only in MindsHub mode); the chooser has more. "Only me" is
// `restricted` with nothing selected, and with sharing on (`orgSharing`)
// "Everyone at ‹org›" is `restricted` with `org_allowed`, or naming the
// org's default team, which the server maps to everyone (`teams` is what
// `useMindsHubTeams` returns, to know which team that is). Any other list is
// "Specific teams and people".
//
// An access that has `org_allowed` AND lists reads as Everyone: that is who
// can open it. The lists stay on the draft, so switching to "Specific teams
// and people" shows them, but Everyone sends `org_allowed` alone, so updating
// as Everyone drops them.
//
// An artifact that doesn't know who it reaches (a MindsHub mode card of a
// restricted artifact, readArtifactAudience's null) gives a draft with
// nothing picked and nobody listed, which `isAccessDraftValid` refuses: no
// save is built from it.
export function accessDraftFromArtifact(artifact, { orgSharing = false, orgAudience = false, teams = [] } = {}) {
  // Nothing is live on an unpublished artifact, so outside MindsHub mode it
  // starts from a new draft, whatever access an earlier publish left on it.
  if (!artifact?.publishedUrl && !getOrgMode()) return newAccessDraft();
  const audience = readArtifactAudience(artifact);
  if (!audience) return { mode: '', password: '', emailsText: '', teamIds: [], userIds: [] };
  const serverMode = artifact?.accessMode || (artifact?.accessProtected ? 'password' : 'public');
  // Desktop's Everyone sends `org_allowed` alone, so an access that also lists
  // emails (an earlier checkbox allowed both) reads as that list with the
  // organization kept: picking Everyone then is a change that drops them.
  const desktop = !getOrgMode();
  const everyone = orgSharing || (orgAudience && audience.emails.length === 0);
  let mode = serverMode;
  let keepOrgAllowed = false;
  if (serverMode === 'restricted') {
    if (isOwnerOnlyAccess(artifact)) mode = AUDIENCE_CHOICE.PRIVATE;
    else if (everyone && (audience.orgAllowed || namesDefaultTeam(audience.teamIds, teams))) mode = AUDIENCE_CHOICE.ORG;
    else {
      mode = AUDIENCE_CHOICE.SPECIFIC;
      // A Desktop list must not drop the organization's access when it is
      // saved. MindsHub mode's payload never reads this, so a draft there
      // must stay as invalid as before.
      keepOrgAllowed = desktop && audience.orgAllowed === true;
    }
  }
  return {
    mode,
    password: artifact?.accessPassword || '',
    // People outside the org (or, without sharing in MindsHub mode, everyone
    // listed).
    emailsText: audience.emails.join(', '),
    // The default team stands for "Everyone at ‹org›", never a team row.
    teamIds: withoutDefaultTeam(audience.teamIds, teams),
    // People in the org, by MindsHub user id.
    userIds: audience.userIds,
    ...(keepOrgAllowed ? { keepOrgAllowed: true } : {}),
  };
}

// Loose-but-practical email shape check. Splits on whitespace, commas and
// semicolons; trims, lowercases, de-dupes; partitions valid vs invalid.
export function parseEmailList(raw) {
  const parts = (raw || '').split(/[\s,;]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
  const seen = new Set();
  const valid = [];
  const invalid = [];
  for (const p of parts) {
    if (seen.has(p)) continue;
    seen.add(p);
    (isEmailShaped(p) ? valid : invalid).push(p);
  }
  return { valid, invalid };
}

// Whether the draft can be submitted: public, Only me and Everyone always;
// password needs a non-empty secret; "Specific …" needs at least one
// recipient (teams and people count only with sharing in MindsHub mode,
// where the field can show them) and no malformed address.
export function isAccessDraftValid(draft, { orgSharing = false } = {}) {
  if (!draft) return false;
  if (draft.mode === AUDIENCE_CHOICE.PUBLIC) return true;
  // Nothing to fill in: each is a complete selection on its own.
  if (draft.mode === AUDIENCE_CHOICE.PRIVATE || draft.mode === AUDIENCE_CHOICE.ORG
    || draft.mode === AUDIENCE_CHOICE.WEBSITE) return true;
  if (draft.mode === AUDIENCE_CHOICE.PASSWORD) return (draft.password || '').trim().length > 0;
  if (draft.mode === AUDIENCE_CHOICE.SPECIFIC) {
    const { valid, invalid } = parseEmailList(draft.emailsText);
    if (invalid.length) return false;
    // An empty list is an unfinished selection rather than a silent private
    // publish: "Only me" is its own option.
    return valid.length > 0 || draft.keepOrgAllowed === true || (orgSharing
      && ((draft.teamIds || []).length > 0 || (draft.userIds || []).length > 0));
  }
  return false;
}

// Turn a draft into the `access` payload a save sends (lib/sharingContract's
// ArtifactAccessPayload). `owner_only` is derived, never stored on the draft.
//
// In MindsHub mode (`orgMode`) the access route reads a restricted audience
// the way skills name it, and only so: `org_allowed`, `allowed_team_ids`,
// `allowed_user_ids` (people in the org) and `allowed_emails` (people outside
// it). It refuses `emails` with a 400, so every MindsHub mode save sends these
// names, whatever sharing allows. Everyone at ‹org› sends `org_allowed`
// and empty lists. Desktop's `/publish` reads outside emails as `emails`.
//
// `notify` (`{ userIds, emails }`, when given) becomes `notify: { user_ids,
// emails }` on a restricted payload: exactly the individuals this save adds,
// whom the person chose to tell by email. Absent when they chose not to, or
// were never asked; the server forwards it to MindsHub, which emails those
// listed.
//
// A mode this chooser doesn't know saves as Only me, never as Public: an
// unexpected value must not widen who can open the link. On Desktop that
// includes Everyone at ‹org› unless the panel offers it (`orgAudience`): a
// stale draft must not open the artifact to an organization the person
// can't see, such as a pasted key's.
export function buildAccessPayload(draft, { orgMode = false, orgAudience = false, notify } = {}) {
  return withNotifyRequest(
    orgMode ? buildOrgAccessPayload(draft) : buildBaseAccessPayload(draft, { orgAudience }),
    notify,
  );
}

/**
 * The individuals a draft lists that the saved access doesn't: people in the
 * org (`userIds`, sharing in MindsHub mode only) and emails. Teams,
 * everyone at the org, a password and public never count. Only a "Specific …" draft adds anyone.
 */
export function addedIndividuals(draft, saved, { orgSharing = false } = {}) {
  if (draft?.mode !== AUDIENCE_CHOICE.SPECIFIC) return { userIds: [], emails: [] };
  const savedEmails = new Set(parseEmailList(saved?.emailsText).valid);
  const savedUsers = new Set(saved?.userIds || []);
  return {
    userIds: orgSharing ? [...new Set(draft.userIds || [])].filter((id) => !savedUsers.has(id)) : [],
    emails: parseEmailList(draft.emailsText).valid.filter((e) => !savedEmails.has(e)),
  };
}

function passwordPayload(draft) {
  return { mode: 'password', password: (draft.password || '').trim() };
}

const NOBODY = Object.freeze({ orgAllowed: false, teamIds: [], userIds: [], emails: [] });

function buildOrgAccessPayload(draft) {
  switch (draft?.mode) {
    case AUDIENCE_CHOICE.PUBLIC:
      return { mode: 'public' };
    // The mode alone: cowork-server refuses any other field with it.
    case AUDIENCE_CHOICE.WEBSITE:
      return { mode: AUDIENCE_CHOICE.WEBSITE };
    case AUDIENCE_CHOICE.PASSWORD:
      return passwordPayload(draft);
    case AUDIENCE_CHOICE.ORG:
      return orgRestrictedAccessRequest({ ...NOBODY, orgAllowed: true, ownerOnly: false });
    case AUDIENCE_CHOICE.SPECIFIC: {
      const { valid } = parseEmailList(draft.emailsText);
      const teamIds = [...(draft.teamIds || [])];
      const userIds = [...new Set(draft.userIds || [])];
      return orgRestrictedAccessRequest({
        orgAllowed: false,
        teamIds,
        userIds,
        emails: valid,
        ownerOnly: valid.length + teamIds.length + userIds.length === 0,
      });
    }
    // Only me, and any mode this chooser doesn't know.
    default:
      return orgRestrictedAccessRequest({ ...NOBODY, ownerOnly: true });
  }
}

function buildBaseAccessPayload(draft, { orgAudience = false } = {}) {
  const mode = draft?.mode === AUDIENCE_CHOICE.ORG && !orgAudience ? AUDIENCE_CHOICE.PRIVATE : draft?.mode;
  switch (mode) {
    case AUDIENCE_CHOICE.PUBLIC:
      return { mode: 'public' };
    case AUDIENCE_CHOICE.PASSWORD:
      return passwordPayload(draft);
    case AUDIENCE_CHOICE.ORG:
      return desktopRestrictedAccessRequest({ emails: [], ownerOnly: false, orgAllowed: true });
    case AUDIENCE_CHOICE.SPECIFIC: {
      const { valid } = parseEmailList(draft.emailsText);
      const keepOrg = draft.keepOrgAllowed === true;
      return desktopRestrictedAccessRequest({ emails: valid, ownerOnly: valid.length === 0 && !keepOrg, orgAllowed: keepOrg });
    }
    // Only me, and any mode this chooser doesn't know. `owner_only` is
    // load-bearing: `restricted` with neither emails nor an org would
    // otherwise be read as an empty selection and degrade to public.
    default:
      return desktopRestrictedAccessRequest({ emails: [], ownerOnly: true });
  }
}

// ── Presentation ───────────────────────────────────────────────────────

// Single source of truth for the access option copy. PublishMenu imports this
// for its summary card, so the wording can't drift between the picker and the
// "currently published as" view.
// A deployment that publishes with one shared token (`hasSharedPublishToken`)
// sends links to its own publisher, which may put a sign-in in front of them,
// so Public and Password say only what a visitor needs. Every other build
// publishes to MindsHub with the person's own key, where links reach the
// internet.
const SHARED_TOKEN_PUBLISH = !PLATFORM_UI && hasSharedPublishToken();

const accessText = (key) => i18n.t(`publish.access.${key}`, { ns: 'artifacts' });

/* Titles and descriptions are getters, so each read follows the current
   language. */
export const ACCESS_LABELS = {
  public: {
    icon: Ico.globe,
    get title() { return accessText('publicTitle'); },
    get desc() { return accessText(SHARED_TOKEN_PUBLISH ? 'publicDescShared' : 'publicDesc'); },
  },
  // MindsHub mode only: served at the artifact's own address, without the shell.
  website: {
    icon: Ico.globe,
    get title() { return accessText('websiteTitle'); },
    get desc() { return accessText('websiteDesc'); },
  },
  password: {
    icon: Ico.lock,
    get title() { return accessText('passwordTitle'); },
    get desc() { return accessText(SHARED_TOKEN_PUBLISH ? 'passwordDescShared' : 'passwordDesc'); },
  },
  // Restricted, to an audience the artifact doesn't know.
  restricted: {
    icon: Ico.people,
    get title() { return accessText('restrictedTitle'); },
    get desc() { return accessText('restrictedDesc'); },
  },
  // Without sharing in MindsHub mode: people by email.
  specificPeople: {
    icon: Ico.people,
    get title() { return accessText('specificTitle'); },
    get desc() { return accessText('specificDesc'); },
  },
  // With sharing in MindsHub mode.
  specific: {
    icon: Ico.people,
    get title() { return specificTitle(); },
    get desc() { return specificDesc(SHARED_KIND.ARTIFACT); },
  },
  org: {
    icon: Ico.building,
    get title() { return everyoneAtLabel(null); },
    get desc() { return everyoneAtDesc(); },
  },
  private: {
    icon: Ico.lock,
    get title() { return onlyMeTitle(); },
    get desc() { return onlyMeDesc(SHARED_KIND.ARTIFACT); },
  },
};

/** The label for an artifact's access as the summary card shows it. */
export function accessSummaryLabel(artifact, { orgSharing = false, orgAudience = false, orgName = null } = {}) {
  const mode = artifact?.accessMode;
  if (mode !== 'restricted') return ACCESS_LABELS[mode] || ACCESS_LABELS.public;
  // An audience the artifact doesn't know is neither Only me nor a list.
  const audience = readArtifactAudience(artifact);
  if (!audience) return ACCESS_LABELS.restricted;
  // A restricted publish with no recipients and no org grants access to the
  // owner alone; saying "people you list" there would be a lie.
  if (artifact.ownerOnly) return ACCESS_LABELS.private;
  if (!orgSharing) {
    // Desktop reads org_allowed alone as Everyone, as its draft does; with
    // emails it is a list the organization can also open.
    if (orgAudience && audience.orgAllowed && audience.emails.length === 0) {
      return { ...ACCESS_LABELS.org, title: everyoneAtLabel(orgName) };
    }
    return ACCESS_LABELS.specificPeople;
  }
  const lists = audience.teamIds.length + audience.userIds.length + audience.emails.length;
  if (audience.orgAllowed && lists === 0) return { ...ACCESS_LABELS.org, title: everyoneAtLabel(orgName) };
  return ACCESS_LABELS.specific;
}

// Order runs private → public, so the least exposing choice is the one the
// eye lands on first. A shared-token deployment offers no "Only me": a
// publisher reached with one shared publish token (cowork-server's
// COWORK_PUBLISH_TOKEN) has no owner to let in, so it answers an owner-only
// upload with a 400. Everyone at ‹org› shows with sharing on in MindsHub
// mode, or with Desktop's organization audience.
const SHARED_TOKEN_MODES = [AUDIENCE_CHOICE.ORG, AUDIENCE_CHOICE.SPECIFIC, AUDIENCE_CHOICE.PASSWORD, AUDIENCE_CHOICE.PUBLIC, AUDIENCE_CHOICE.WEBSITE];
const DEFAULT_MODES = SHARED_TOKEN_PUBLISH ? SHARED_TOKEN_MODES : [AUDIENCE_CHOICE.PRIVATE, ...SHARED_TOKEN_MODES];

// `modes` lets a caller restrict the offered set (e.g. [PASSWORD, PUBLIC]);
// defaults to every mode this build offers. `value`/`onChange` are the
// controlled draft.
// `sharing` turns on sharing in MindsHub mode when its capabilities say so:
// `{ capabilities, teams, orgName }`, where `capabilities` is what
// `useSharingCapabilities` reads, `teams` is what `useMindsHubTeams`
// returns and `orgName` is what `useSharingOrgName` returns. Off, there is
// no "Everyone", and "Specific people" takes emails only. On Desktop for an
// organization `sharing.capabilities.orgAudience` turns on Everyone alone;
// "Specific people" still takes emails only. Without
// `canShareArtifactsOrg` "Everyone" is grayed with the role hint, or with
// "Couldn't reach MindsHub" while MindsHub couldn't be asked.
// The chosen access shows as a card that opens the others in a dropdown,
// which closes on a pick: the same control for the first share and for a
// change (ENG-4687; the first share's list of every option is gone).
// `showEditor` false leaves out the field the choice unfolds (the password,
// the people), for a card that only shows and switches, and `chosenDesc`
// replaces the chosen option's line on the card (who is on a list, rather
// than what a list is).
// `website` offers "Public website" (the caller decides: MindsHub mode, the
// deployment allows it, a static artifact). A draft that already is a website
// lists the card whatever `website` says, so a published website still shows
// its access; once another card is picked it is not offered again.
export function AccessChooser({
  value,
  onChange,
  modes = DEFAULT_MODES,
  onSubmit,
  sharing = null,
  // The chooser's accessible name; "Who can access your app" by default.
  ariaLabel,
  showEditor = true,
  chosenDesc = '',
  website = false,
  // `listed` shows every choice as a card, Only me last, instead of the
  // dropdown card, so no choice hides behind the one already picked.
  listed = false,
  // An element the people field's suggestions must stop above, such as the
  // panel's footer, so its Share button stays in view.
  menuBoundaryRef = null,
}) {
  const { t } = useTranslation('artifacts');
  const draft = value;
  // Several patches can land in one event, so each builds on the last rather
  // than on this render's draft.
  const latest = useRef(draft);
  useInsertionEffect(() => {
    latest.current = draft;
  });
  const set = (patch) => {
    latest.current = { ...latest.current, ...patch };
    onChange?.(latest.current);
  };
  const capabilities = sharing?.capabilities ?? null;
  const orgSharing = isOrgSharingOn(capabilities);
  const everyoneOffered = isOrgAudienceOn(capabilities);
  const orgName = everyoneOffered ? sharing.orgName ?? null : null;

  const recipients = {
    value: {
      teamIds: orgSharing ? draft.teamIds || [] : [],
      userIds: orgSharing ? draft.userIds || [] : [],
      emails: parseEmailList(draft.emailsText).valid,
    },
    onChange: (next) => set(orgSharing
      ? { teamIds: next.teamIds, userIds: next.userIds, emailsText: next.emails.join(', ') }
      : { emailsText: next.emails.join(', ') }),
    allowExternal: true,
    emailsOnly: !orgSharing,
    orgName,
    teamsState: orgSharing ? sharing.teams || null : null,
    menuBoundaryRef,
  };

  const specificPeople = ACCESS_LABELS.specificPeople;
  // The password unfolds under its own card, as the recipients do under
  // "Specific …", rather than after the last option.
  const passwordField = (
    <div className={INPUT_SHELL}>
      <input
        type={draft._reveal ? 'text' : 'password'}
        value={draft.password}
        onChange={(e) => set({ password: e.target.value })}
        onKeyDown={(e) => { if (e.key === 'Enter' && isAccessDraftValid(draft)) onSubmit?.(); }}
        autoFocus
        placeholder={t('publish.addPassword')}
        className={BARE_INPUT}
      />
      <Tooltip content={draft._reveal ? t('publish.hide') : t('publish.show')}>
        <button type="button" onClick={() => set({ _reveal: !draft._reveal })}
          aria-label={draft._reveal ? t('publish.hidePassword') : t('publish.showPassword')}
          className="bg-transparent border-0 cursor-pointer text-ink-4 inline-flex p-1">
          {draft._reveal ? Ico.eyeOff(16) : Ico.eye(16)}
        </button>
      </Tooltip>
    </div>
  );
  // "Only me" is its own option rather than an empty "Specific people", so
  // the choice a person made is the choice they see selected.
  const options = [
    modes.includes(AUDIENCE_CHOICE.PRIVATE) && onlyMeOption(SHARED_KIND.ARTIFACT),
    everyoneOffered && modes.includes(AUDIENCE_CHOICE.ORG)
      && everyoneOption({ orgName, lockReason: orgShareLockReason(capabilities, SHARED_KIND.ARTIFACT) }),
    modes.includes(AUDIENCE_CHOICE.SPECIFIC) && (orgSharing
      ? specificOption(SHARED_KIND.ARTIFACT)
      : { value: AUDIENCE_CHOICE.SPECIFIC, icon: specificPeople.icon(16), title: specificPeople.title, desc: specificPeople.desc }),
    modes.includes(AUDIENCE_CHOICE.PASSWORD) && {
      value: AUDIENCE_CHOICE.PASSWORD, icon: Ico.lock(16), title: ACCESS_LABELS.password.title, desc: ACCESS_LABELS.password.desc,
      editor: draft.mode === AUDIENCE_CHOICE.PASSWORD ? passwordField : null,
    },
    modes.includes(AUDIENCE_CHOICE.PUBLIC) && { value: AUDIENCE_CHOICE.PUBLIC, icon: Ico.globe(16), title: ACCESS_LABELS.public.title, desc: ACCESS_LABELS.public.desc },
    modes.includes(AUDIENCE_CHOICE.WEBSITE) && (website || draft.mode === AUDIENCE_CHOICE.WEBSITE) && {
      value: AUDIENCE_CHOICE.WEBSITE, icon: ACCESS_LABELS.website.icon(16), title: ACCESS_LABELS.website.title, desc: ACCESS_LABELS.website.desc,
    },
  ].filter(Boolean);

  if (listed) {
    return (
      <AudiencePanel
        ariaLabel={ariaLabel ?? t('publish.whoCanAccess')}
        value={draft.mode}
        onValueChange={(m) => set({ mode: m })}
        options={[
          ...options.filter((option) => option.value !== AUDIENCE_CHOICE.PRIVATE),
          ...options.filter((option) => option.value === AUDIENCE_CHOICE.PRIVATE),
        ]}
        specificValue={AUDIENCE_CHOICE.SPECIFIC}
        recipients={recipients}
      >
        {draft.keepOrgAllowed && <OrgAlsoHasAccessNote />}
      </AudiencePanel>
    );
  }

  return (
    <AccessDropdown
      options={options}
      value={draft.mode}
      onValueChange={(m) => set({ mode: m })}
      chosenDesc={chosenDesc}
      ariaLabel={ariaLabel ?? t('publish.whoCanAccess')}
      editor={showEditor ? (
        options.find((option) => option.value === draft.mode)?.editor
        ?? (draft.mode === AUDIENCE_CHOICE.SPECIFIC ? (
          <>
            <RecipientField {...recipients} />
            {draft.keepOrgAllowed && <OrgAlsoHasAccessNote />}
          </>
        ) : null)
      ) : null}
    />
  );
}

/* The chosen access as a card that opens the options in a dropdown. The
   options are the same cards, as radios, with the same lock hints; picking
   one closes it. The field the choice needs (password, people) sits under
   the card. */
function AccessDropdown({ options, value, onValueChange, editor, chosenDesc = '', ariaLabel }) {
  const { t } = useTranslation('artifacts');
  const whoCanAccess = ariaLabel ?? t('publish.whoCanAccess');
  const [open, setOpen] = useState(false);
  // Arrow keys move through the options without picking: the radio group
  // checks each one it lands on, and a pick closes the dropdown (and, on the
  // summary, starts a change). Enter or a click picks.
  const [highlighted, setHighlighted] = useState(null);
  // The key behind the radio group's change, if any: its change details do
  // not say whether an arrow key or a click made it.
  const keyRef = useRef('');
  const changeOpen = (next) => {
    setOpen(next);
    if (!next) setHighlighted(null);
  };
  const pick = (m) => {
    changeOpen(false);
    if (m !== value) onValueChange(m);
  };
  const chosen = options.find((option) => option.value === value) || null;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Popover.Root open={open} onOpenChange={changeOpen}>
        <Popover.Trigger
          className="flex w-full min-w-0 cursor-pointer items-center gap-[10px] rounded-card border border-solid border-line
            bg-surface-2 py-[10px] px-3 text-left font-body text-ink outline-none
            [transition:border-color_var(--dur-hover)_ease,box-shadow_var(--dur-hover)_ease]
            hover:border-line-2 focus-visible:border-accent focus-visible:shadow-[var(--ring)]
            data-[popup-open]:border-accent"
          aria-label={chosen ? `${whoCanAccess}: ${chosen.title}` : whoCanAccess}
          data-testid="access-dropdown"
        >
          <span className="inline-grid h-[30px] w-[30px] shrink-0 place-items-center rounded-card-row border border-solid border-line bg-surface text-ink-3">
            {chosen?.icon}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-semibold text-ink">{chosen?.title || whoCanAccess}</span>
            {(chosenDesc || chosen?.desc) && (
              <span className="mt-px block truncate text-[11.5px] text-ink-3">{chosenDesc || chosen.desc}</span>
            )}
          </span>
          <span className={`inline-flex shrink-0 text-ink-3 transition-transform duration-hover${open ? ' rotate-180' : ''}`}>
            {Ico.chevDown(14)}
          </span>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner side="bottom" align="start" sideOffset={6} style={{ zIndex: 95, width: 'var(--anchor-width)' }}>
            <Popover.Popup
              onKeyDownCapture={(event) => { keyRef.current = event.key; }}
              onPointerDownCapture={() => { keyRef.current = ''; }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && highlighted) {
                  event.preventDefault();
                  pick(highlighted);
                }
              }}
              className="max-h-[var(--available-height,_360px)] overflow-y-auto rounded-[12px] border border-solid border-line
                bg-surface p-2 shadow-sh-popup outline-none [transform-origin:var(--transform-origin)]
                data-[open]:animate-scale-in data-[closed]:animate-scale-out"
            >
              <AudiencePanel
                ariaLabel={whoCanAccess}
                value={highlighted ?? value}
                onValueChange={(m) => {
                  if (keyRef.current.startsWith('Arrow')) setHighlighted(m);
                  else pick(m);
                }}
                options={options.map(({ editor: _editor, ...option }) => option)}
              />
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
      {editor && <div data-testid="access-editor">{editor}</div>}
    </div>
  );
}

export default AccessChooser;
