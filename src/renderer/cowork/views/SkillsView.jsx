import { useCallback, useEffect, useRef, useState } from 'react';
import { SharingSectionTitle } from '../components/SharingSectionTitle';
import { AccessTag } from '../components/AccessTag';
import { projectLabelByName } from '../lib/projectLabel';
import Ico from '../components/Icons';
import {
  PageHeader, FilterRow, SearchInput, SortPill, CollectionState,
  ListGroup, ListItem, useCollectionShortcut,
} from '../components/collection';
import { Menu, Badge, Button, Field, Select, Tooltip } from '../components/ui';
import { ConfirmModal } from '../components/ConfirmModal';
import { Switch } from '../components/ui/Switch';
import { useToastManager } from '../components/ui/Toast';
import { Modal, ModalHeader, ModalBody, ModalFooter } from '../components/ui/Modal';
import OverflowMenu from '../components/OverflowMenu';
import { fetchProjects, uploadSkillFile } from '../api';
import {
  useSkills, saveSkillAndSync, deleteSkillAndSync, resetSkillAndSync, setSkillSharingAndSync, setSkillEnabledForMeAndSync,
} from '../lib/skillsStore';
import { builtinSkillName, canAdaptSkill } from '../lib/skillAdaptContract';
import { AdaptSkillDialog, ResetSkillDialog } from '../components/SkillAdaptDialogs';
import { LoadStatus, RetryAlert } from '../components/LoadStatus';
import { useSkillSharing } from './useSkillSharing';
import SkillShareButton from '../components/share/SkillShareDialog';
import SkillDetail from '../components/SkillDetail';
import SkillModal, { skillFieldStyle } from '../components/SkillModal';
import { ShareStateLabel, shareStateIcon } from '../components/ShareStateLabel';
import {
  alwaysOnBadge,
  alwaysOnBadgeHint,
  canEditSkill,
  groupSkillsByOwner,
  isOrgSharingOn,
  isOwnSkill,
  isSkillAlwaysOn,
  skillAccess,
  skillAudienceChoice,
  SHARED_KIND,
  skillOwnerEmail,
} from '../lib/orgSharing';
import { LOAD_STATUS } from '../lib/sharingContract';
import { relativeAge } from '../lib/formatTime';
import SharedResourceAttribution from '../components/SharedResourceAttribution';
import {
  canUseSharedResource,
  sharedResourceAttribution,
} from '../lib/sharedResourceAccess';
import {
  skillSharingCreateHint,
  skillSharingLabel,
  skillSharingOptions,
  SKILL_SHARING_PRIVATE,
  canShareSkill,
  isOwnSharedSkill,
  isSharedSkill,
  sharedFromValue,
  sharingValue,
} from '../lib/skillSharing';
import i18n, { useTranslation } from '../../lib/i18n';
import { useRequestedSkill } from '../factory/skills/skillsLibraryRequest';
import { useSkillLayers } from '../factory/skills/useSkillLayers';
import { SKILL_DEPENDENCIES_MARKER, SKILL_STAGE_STEPS_MARKER } from '../../../shared/factory-contract';
import { servesFactoryApiMarker } from '../factory/factoryVersion';
import { useFactoryVersion } from '../factory/useFactoryVersion';
import {
  replacedByManagedLabel, replacedByTeamLabels, replacedByYoursLabels, teamSkillClaimsFactoryName,
} from '../factory/skills/skillLayerLabels';
import { useOpenFactoryProjectSettingsIfMounted } from '../factory/projectSettings/FactoryProjectSettings';
import { skillRowLayer, skillRowTitle } from './skillRowLayer';
import { SkillScopeContext } from '../code/useSkillLibrary';
import { shortRevision } from '../lib/gitRevision';
import { useTeamSkills } from './useTeamSkills';
import { searchTeamSkillGroups, teamSkillCount } from './teamSkillGroups';
import { TeamSkillEditor } from './TeamSkillEditor';
import { TeamSkillFolderLine, TeamSkillSourceGoneLine } from './TeamSkillFolderLine';
import { SkillDetailModal } from '../code/SkillDetailModal';
import { useSourceFolderStatus } from './useSourceFolderStatus';
import { codingApi } from '../code/api';
import { parseSkillContent } from '../code/skillContent';
import { declaredStageSteps } from '../factory/skills/skillDependencies';
import { ADAPT_FORMS } from '../lib/skillAdaptContract';
import { productName } from '../../lib/deploymentBrand';
import { host } from '../../platform/host';

const tr = (key, vars) => i18n.t(key, { ns: 'library', ...vars });

function sharedByEmail(skill) {
  return isOwnSkill(skill) ? null : skillOwnerEmail(skill);
}

function SkillMenu({ items, ...props }) {
  return items.length > 0 ? <OverflowMenu items={items} {...props} /> : null;
}

/* The same sentence cowork-server answers when it refuses a change to a skill
   someone else shares with the caller. */
const sharedSkillNote = () => tr('skills.sharedSkillNote');

/* Why Edit or Uninstall is disabled, shown beside the menu item. Only an
   explicit `shared: true` names sharing. A built-in offers neither. */
function lockedActionHint(skill) {
  if (isSharedSkill(skill)) return tr('skills.lockedHint.sharedWithYou');
  return tr('skills.lockedHint.adminOrCreator');
}

// The detail view's note for a skill the caller can't edit.
function readOnlyNote(skill) {
  if (skill.isBuiltin) return tr('skills.readOnly.builtin');
  if (isSharedSkill(skill)) return sharedSkillNote();
  return tr('skills.readOnly.other');
}

/* The on/off switch, on a row and in the detail header. Its label and
   tooltip say what flipping it does; where it is locked, the tooltip says
   why. */

/* A skill anyone else sees, and every built-in, has a switch "just
   for me": it turns the skill on or off in the caller's own tasks and leaves
   everyone else's alone. Only an editor turns it off for everyone, from the
   menu, and then the personal switch rests off and locked. */

/* Whether the skill's switch is the caller's own. The caller's own private
   skill keeps the one global switch, since nobody else uses it; so does a
   skill from a server that doesn't say who sees it. */
export function usesPersonalSwitch(skill) {
  return skill?.isBuiltin === true || skill?.visibleToOthers === true;
}

/* Whether the ⋯ menu offers "Disable/Enable for everyone": an editor's skill
   that someone else sees. Never a built-in. */
function offersEveryoneToggle(skill) {
  return !skill?.isBuiltin && skill?.visibleToOthers === true && skill?.canDisableForEveryone === true;
}

function SkillEnabledControl({ skill, checked, personal = false, disabledForEveryone = false, onChange, size = 'sm' }) {
  const { t } = useTranslation('library');
  if (personal) {
    if (disabledForEveryone) {
      return (
        <Switch
          size={size}
          checked={false}
          aria-label={t('skills.switch.onForMe')}
          title={t('skills.switch.disabledForEveryoneHint')}
          disabled
          onCheckedChange={() => {}}
        />
      );
    }
    const label = checked ? t('skills.switch.offForMe') : t('skills.switch.onForMe');
    return (
      <Switch
        size={size}
        checked={checked}
        aria-label={label}
        title={label}
        onCheckedChange={onChange}
      />
    );
  }
  const canDisable = canUseSharedResource(skill, 'canDisable');
  const label = checked ? t('skills.switch.off') : t('skills.switch.on');
  const title = !canDisable
    ? t('skills.switch.noPermission')
    : isOwnSharedSkill(skill) ? t('skills.switch.ownSharedHint', { label }) : label;
  return (
    <Switch
      size={size}
      checked={checked}
      aria-label={label}
      title={title}
      disabled={!canDisable}
      onCheckedChange={(next) => { if (canDisable) onChange(next); }}
    />
  );
}

// The small tile before a skill's name.
function SkillTile() {
  return (
    <span
      aria-hidden="true"
      className="inline-grid h-6 w-6 shrink-0 place-items-center rounded-md border border-solid border-line bg-surface-2 font-mono text-sm font-semibold text-ink-3"
    >{Ico.cube(12)}</span>
  );
}

/* The badge of a packaged built-in that the user's own copy (`by` yours) or
   the organization's managed skill (`by` managed) replaces. Yours adds the
   link that opens the copy; the managed skill's row sits beside this one, so
   it needs none. The link sits above the row's stretched title button, as
   the Always on badge's tooltip does, so a click on it opens the copy rather
   than this row. */
function ReplacedBuiltIn({ by, onOpenYours }) {
  if (by === 'managed') return <Badge variant="muted" size="sm">{replacedByManagedLabel()}</Badge>;
  return <ReplacedLine labels={replacedByYoursLabels()} onOpen={onOpenYours} />;
}

/* A replaced built-in's badge, then, when `onOpen` is set, the link that
   opens the skill that replaces it ("Open yours", "Open the team’s"). */
function ReplacedLine({ labels, onOpen }) {
  return (
    <>
      <Badge variant="muted" size="sm">{labels.row}</Badge>
      {onOpen && (
        <button
          type="button"
          onClick={onOpen}
          className="relative z-10 m-0 cursor-pointer border-0 bg-transparent p-0 font-body text-sm text-accent hover:underline focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2"
        >{labels.action}</button>
      )}
    </>
  );
}

/* A kit row: tile, name, one line of description, then a row of badges (its
   Factory skill's layer, who it reaches, Always on, who shared it). Project
   and last update sit at the right; the switch, Share and the overflow menu
   after them. Share and the menu show on hover or focus, and always on a
   touch screen. `title` and `layer` come from skillRowTitle and
   skillRowLayer. A packaged built-in that the user's own copy or the
   organization's managed skill replaces shows muted, with "Replaced by
   yours" or "Replaced by your organization’s" in place of Built-in. Yours
   adds, when `onOpenYours` is set, an "Open yours" link that opens the
   copy. A built-in that a team skill replaces in Factory's picked Project
   shows muted too, with "Replaced in auth by factory-skills" and, when
   `onOpenTeam` is set, "Open the team’s", which opens the team skill. */
function SkillRow({ skill, title, layer, onOpenYours = null, onOpenTeam = null, onClick, projects = [], capabilities = null, orgName = null, teams = [], actions = null, disabled = false, disabledForEveryone = false }) {
  const { t } = useTranslation('library');
  const age = relativeAge(skill.updatedAt);
  // Project label, not slug (ENG-1676); unscoped skills apply everywhere.
  const project = projectLabelByName(projects, skill.projects?.[0] || skill.project);
  /* Sharing in MindsHub mode is on where `capabilities`
     (useSharingCapabilities' answer) says so. A skill someone else owns then names them; the
     caller's own skills need no byline. */
  const orgSharingOn = isOrgSharingOn(capabilities);
  const sharedBy = orgSharingOn ? sharedByEmail(skill) : null;
  const author = orgSharingOn ? null : sharedResourceAttribution(skill)?.createdBy;
  /* `shared: true` marks the creator's own shared skill and one someone else
     shares alike; the detail view's actions tell the two apart. */
  const shared = !orgSharingOn && isSharedSkill(skill);
  // Who it reaches, as an artifact's tag says it (ENG-5106). Built-ins are
  // everyone's and say so with their own badge.
  const audience = orgSharingOn && !skill.isBuiltin ? skillAudienceChoice(skill, { teams }) : null;
  const reach = audience ? skillAccess(skill) : null;
  const alwaysOn = orgSharingOn && isSkillAlwaysOn(skill);
  const replaced = layer.kind === 'replaced' || layer.kind === 'team';
  const layerLabel = layer.kind === 'label' ? layer.label : null;
  /* A replaced built-in shares its bare name with the skill that replaces
     it, so its name carries its "Replaced by" line too. */
  const teamLabels = layer.kind === 'team' ? replacedByTeamLabels(layer.project, layer.source) : null;
  const replacedLine = teamLabels ? teamLabels.row
    : layer.kind !== 'replaced' ? null
      : layer.by === 'managed' ? replacedByManagedLabel() : replacedByYoursLabels().row;
  const hasBadges = disabled || disabledForEveryone || skill.isBuiltin || layerLabel || shared || alwaysOn || sharedBy;
  return (
    <ListItem
      as="article"
      aria-label={replacedLine ? t('skills.replacedRowName', { name: title, line: replacedLine }) : title}
      leading={<SkillTile skill={skill} />}
      /* The muted row's name in --ink-3. Its description keeps every row's
         --ink-3, so muted text stays above 4.5:1 contrast. */
      title={replaced ? <span className="text-ink-3">{title}</span> : title}
      // Who can use it, beside its name as on a project (ENG-5106).
      badges={audience ? (
        <AccessTag
          choice={audience}
          teamIds={reach.allowedTeamIds}
          userIds={reach.allowedUserIds}
          orgName={orgName}
          kind={SHARED_KIND.SKILL}
          testId="skill-access-tag"
        />
      ) : undefined}
      description={skill.description || skill.declarative?.slice(0, 120) || '—'}
      onActivate={() => onClick(skill)}
      meta={(
        <>
          <span className="inline-flex min-w-0 items-center gap-1">
            {Ico.folder(12)}
            <span className="truncate">{project || t('skillDetail.allProjects')}</span>
          </span>
          {author && <span className="max-w-[160px] truncate" title={author}>{author}</span>}
          {age && <span className="whitespace-nowrap">{t('skills.updatedAge', { age })}</span>}
        </>
      )}
      actions={actions}
    >
      {hasBadges && (
        <div className="mt-1 flex min-w-0 flex-wrap items-center gap-1.5" data-testid="skill-badges">
          {disabledForEveryone
            ? <Badge variant="muted" size="sm">{t('skillDetail.disabledForEveryone')}</Badge>
            : disabled && <Badge variant="muted" size="sm">{t('skillDetail.disabled')}</Badge>}
          {teamLabels ? <ReplacedLine labels={teamLabels} onOpen={onOpenTeam} />
            : replaced ? <ReplacedBuiltIn by={layer.by} onOpenYours={onOpenYours} />
            : layerLabel ? <Badge variant="muted" size="sm">{layerLabel}</Badge>
              : skill.isBuiltin && <Badge variant="muted" size="sm">{t('skillDetail.builtIn')}</Badge>}
          {shared && <Badge variant="muted" size="sm">{t('share.shared')}</Badge>}
          {alwaysOn && (
            <Tooltip content={alwaysOnBadgeHint()}>
              <span className="relative z-10 inline-flex"><Badge variant="accent" size="sm">{alwaysOnBadge()}</Badge></span>
            </Tooltip>
          )}
          {sharedBy && <span className="max-w-[240px] truncate font-body text-xs text-ink-4" title={sharedBy}>{t('skills.sharedBy', { email: sharedBy })}</span>}
        </div>
      )}
    </ListItem>
  );
}

/* A team skill's row: tile, name, one line of description, and the Team
   badge under it; the picked Project at the right, then the row's Edit or
   Adapt button (`action`, or null for none). It has no switch, since the
   Project settings switch a team skill on or off for a Project. A team
   skill whose adapted copy is in effect (`entry.adaptedCopy`) shows muted,
   as a replaced built-in does, with "Replaced by yours" in place of Team
   and, when `onOpenYours` is set, "Open yours", which opens the copy. Its
   group gives it no Edit or Adapt. `codeProjectName` is the picked
   Factory Project's own name (codingApi.project): a Code project has no
   slug or display_name split, so it is the name its creator typed. */
function TeamSkillRow({ entry, codeProjectName, action, onOpenYours = null }) {
  const { t } = useTranslation('library');
  const { item } = entry;
  const replaced = entry.adaptedCopy !== null;
  const yoursLabels = replaced ? replacedByYoursLabels() : null;
  return (
    <ListItem
      as="article"
      aria-label={yoursLabels ? t('skills.replacedRowName', { name: item.name, line: yoursLabels.row }) : item.name}
      leading={<SkillTile />}
      title={replaced ? <span className="text-ink-3">{item.name}</span> : item.name}
      description={item.description || '—'}
      meta={codeProjectName ? (
        <span className="inline-flex min-w-0 items-center gap-1" data-testid="team-skill-project">
          {Ico.folder(12)}
          <span className="truncate">{codeProjectName}</span>
        </span>
      ) : undefined}
      actions={action ?? undefined}
    >
      <div className="mt-1 flex min-w-0 flex-wrap items-center gap-1.5" data-testid="skill-badges">
        {yoursLabels ? <ReplacedLine labels={yoursLabels} onOpen={onOpenYours} />
          : <Badge variant="muted" size="sm">{t('skills.team.chip')}</Badge>}
      </div>
    </ListItem>
  );
}

/* One team source bound to Factory's picked Project: its name, branch and
   short revision, its count, then its team skills switched on there. The
   status line (`statusLine`, or null for none) is the first line inside
   the box. A source whose copy can't be read shows one line that says so,
   with "Open Project settings", in place of the status line and the rows.
   `editOrAdaptAction(item, source)` gives each row's Edit or Adapt button,
   or null. `openAdaptedCopy(copy)` gives the "Open yours" action of a row
   whose adapted copy is in effect, or null. */
function TeamSkillGroup({ group, statusLine = null, codeProjectName, onOpenProjectSettings, editOrAdaptAction, openAdaptedCopy }) {
  const { t } = useTranslation('library');
  const { source, entries } = group;
  const revision = source.current_revision ? shortRevision(source.current_revision) : null;
  return (
    <ListGroup
      aria-label={t('skills.team.groupLabel', { source: source.name })}
      title={(
        <span className="inline-flex min-w-0 items-center gap-2">
          <span className="inline-flex text-ink-4" aria-hidden="true">{Ico.link(14)}</span>
          <span className="shrink-0">{source.name}</span>
          {/* Code mode's source title: the branch and short revision beside the name. */}
          <small className="truncate font-mono text-[11px] font-normal text-ink-4" data-testid="team-source-revision">
            {revision ? `${source.branch} · ${revision}` : source.branch}
          </small>
        </span>
      )}
      meta={entries.length > 0 ? <span data-testid="section-count">{t('skills.count', { count: entries.length })}</span> : undefined}
    >
      {entries.length > 0 ? (
        <>
          {statusLine}
          {entries.map((entry) => (
            <TeamSkillRow
              key={entry.item.id}
              entry={entry}
              codeProjectName={codeProjectName}
              action={entry.adaptedCopy ? null : editOrAdaptAction(entry.item, source)}
              onOpenYours={entry.adaptedCopy ? openAdaptedCopy(entry.adaptedCopy) : null}
            />
          ))}
        </>
      ) : <TeamSkillSourceGoneLine onOpenProjectSettings={onOpenProjectSettings} />}
    </ListGroup>
  );
}

// Share and the overflow menu: shown on hover or keyboard focus within the
// row, and always where there is no hover (touch).
const REVEAL_ACTIONS = 'flex items-center gap-1 opacity-0 transition-opacity duration-hover group-hover/item:opacity-100 group-focus-within/item:opacity-100 [@media(hover:none)]:opacity-100';

// Page margin of the row group, shared with its loading skeleton so loading
// does not shift the layout.
const LIST_CLASS = 'mx-8 max-sm:mx-3.5 mb-[60px]';

/* Whether the person opened or folded the Built-in section: true, false, or
   null when they never chose (the page then decides, see builtinOpen). Storage
   may be missing or refuse (a private window); that reads as no choice. */
const BUILTIN_OPEN_KEY = 'anton:skills-builtin-open';
function readBuiltinOpen() {
  try {
    const stored = localStorage.getItem(BUILTIN_OPEN_KEY);
    return stored === 'true' ? true : stored === 'false' ? false : null;
  } catch {
    return null;
  }
}
function writeBuiltinOpen(open) {
  try {
    localStorage.setItem(BUILTIN_OPEN_KEY, open ? 'true' : 'false');
  } catch {
    // Not remembered; the section still opens.
  }
}

/* The built-in skills, last on the page and folded by default: a header
   "Built-in · N" that opens and closes the rows. */
function BuiltinSection({ count, open, onToggle, children }) {
  const { t } = useTranslation('library');
  const listId = 'skills-builtin-list';
  return (
    <section aria-label={t('skillDetail.builtIn')} className="grid min-w-0 grid-cols-1 gap-2">
      <h2 className="m-0 flex min-h-8 items-center px-1">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          onClick={onToggle}
          className="inline-flex min-w-0 cursor-pointer items-center gap-2 rounded-md border-0 bg-transparent p-0 font-body text-base font-semibold text-ink focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2"
        >
          <span className="inline-flex text-ink-4" aria-hidden="true">{Ico.cube(14)}</span>
          <span>{t('skillDetail.builtIn')}</span>
          <span className="text-sm font-normal text-ink-4">
            · <span data-testid="section-count">{count}</span>
          </span>
          <span
            aria-hidden="true"
            className={`inline-flex text-ink-4 transition-transform duration-hover ${open ? 'rotate-180' : ''}`}
          >{Ico.chevDown(12)}</span>
        </button>
      </h2>
      {open && <ListGroup id={listId}>{children}</ListGroup>}
    </section>
  );
}

function UploadSkillModal({ open, onClose, onSaved, onError, canShare = false }) {
  const { t } = useTranslation('library');
  const [dragging, setDragging] = useState(false);
  const [file, setFile]         = useState(null);
  const [busy, setBusy]         = useState(false);
  const [sharing, setSharing]   = useState(SKILL_SHARING_PRIVATE);
  const inputRef                = useRef(null);

  const [seenOpen, setSeenOpen] = useState(open);
  if (seenOpen !== open) {
    setSeenOpen(open);
    if (!open) { setFile(null); setBusy(false); setSharing(SKILL_SHARING_PRIVATE); }
  }

  const pickFile = (f) => { if (f) setFile(f); };

  const upload = async () => {
    if (!file) return;
    setBusy(true);
    try {
      const saved = await uploadSkillFile(file, canShare ? { shared: sharedFromValue(sharing) } : {});
      onClose();
      await onSaved(saved, { shared: canShare && sharedFromValue(sharing) });
    } catch (err) {
      onError?.(err.message || t('skills.upload.failed'));
    } finally {
      setBusy(false);
    }
  };

  const onDrop = (e) => {
    e.preventDefault();
    setDragging(false);
    pickFile(e.dataTransfer.files[0]);
  };

  return (
    <Modal open={open} onClose={onClose} width="min(549px, 92vw)" labelledBy="upload-skill-title" dismissible={!busy}>
      <ModalHeader id="upload-skill-title" title={t('skills.upload.title')} subtitle={t('skills.upload.subtitle')} onClose={onClose} />
      <ModalBody padding="20px">
        <div className="flex flex-col gap-4">

          {/* Drop zone */}
          <div
            onClick={() => !file && !busy && inputRef.current?.click()}
            onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
            className="h-[160px] rounded-card flex flex-col items-center justify-center gap-3 py-6 [transition:border-color_var(--dur-hover)_ease,background_var(--dur-hover)_ease]"
            style={{
              border: `1px dashed ${dragging ? 'var(--accent)' : file ? 'var(--accent)' : 'var(--line-2)'}`,
              background: dragging ? 'var(--accent-bg)' : file ? 'var(--accent-bg)' : 'var(--surface-2)',
              cursor: file ? 'default' : 'pointer',
            }}
          >
            {file ? (
              <>
                <span className="text-accent">{Ico.upload(32)}</span>
                <span className="text-base font-[family-name:var(--font-body)] text-ink-2 font-medium">
                  {file.name}
                </span>
                <span className="text-sm font-[family-name:var(--font-body)] text-ink-4">
                  {t('skills.upload.sizeKb', { size: (file.size / 1024).toFixed(1) })}
                </span>
                <Button
                  variant="subtle"
                  onClick={(e) => { e.stopPropagation(); setFile(null); }}
                >
                  {t('recipients.removeTooltip')}
                </Button>
              </>
            ) : (
              <>
                <span className="text-ink-4">{Ico.upload(32)}</span>
                <span className="text-base font-[family-name:var(--font-body)] text-ink-3">
                  {t('skills.upload.dropHint')}
                </span>
              </>
            )}
            <input
              ref={inputRef}
              type="file"
              accept=".md,.skill,.zip"
              className="hidden"
              onChange={(e) => { pickFile(e.target.files[0]); e.target.value = ''; }}
            />
          </div>

          {/* File requirements */}
          <div className="text-sm leading-[16px] text-ink-3 font-[family-name:var(--font-body)]">
            <div className="font-medium mb-1">{t('skills.upload.requirements')}</div>
            <ul className="m-0 pl-5">
              <li>{t('skills.upload.requirementMd')}</li>
              <li>{t('skills.upload.requirementZip')}</li>
            </ul>
          </div>

          {canShare && (
            <Field label={skillSharingLabel()} help={skillSharingCreateHint()}>
              <Select
                ariaLabel={skillSharingLabel()}
                value={sharing}
                onValueChange={setSharing}
                disabled={busy}
                style={{ ...skillFieldStyle, height: 34 }}
                options={skillSharingOptions()}
              />
            </Field>
          )}

        </div>
      </ModalBody>
      <ModalFooter cancel={<Button variant="subtle" onClick={onClose} disabled={busy}>{t('skillModal.cancel')}</Button>}>
        {file && (
          <Button variant="primary" disabled={busy} onClick={upload}>
            {!busy && Ico.upload(14)}
            {busy ? t('skills.upload.uploading') : t('skills.upload.upload')}
          </Button>
        )}
      </ModalFooter>
    </Modal>
  );
}

function CreateSkillDropdown({ onWrite, onUpload, onCowork }) {
  const { t } = useTranslation('library');
  const items = [
    { id: 'write',  label: t('skills.create.write'), icon: Ico.edit(14),    onClick: onWrite },
    { id: 'cowork', label: t('skills.create.cowork', { product: productName('Cowork') }), icon: Ico.sparkle(14), onClick: () => onCowork?.(t('skills.create.coworkPrefill')) },
    { id: 'upload', label: t('skills.create.upload'), icon: Ico.upload(14),  onClick: onUpload },
  ];
  const trigger = (
    <Button
      variant="primary"
      style={{ display: 'inline-flex', alignItems: 'center', gap: 8, paddingRight: 10 }}
    >
      {Ico.plus(14)}
      <span>{t('skills.create.button')}</span>
      <span className="inline-flex text-inherit opacity-70">{Ico.chevDown(12)}</span>
    </Button>
  );
  return <Menu trigger={trigger} items={items} align="end" width={220} />;
}

/* Cowork's Skills page. `pickedProjectId` is Factory's picked Project, or
   null for none; the page shows that Project's team skills. Its reads of
   Code mode's skill library run in the account's skill scope
   (`skillScopeKey`, App's codeSkillScopeKey); without one, or with the
   signed-out key App passes while no account is signed in, the page reads
   no team skill. */
export default function SkillsView({ skillScopeKey = null, ...props }) {
  const accountScope = skillScopeKey && skillScopeKey !== 'signed-out' ? skillScopeKey : null;
  return (
    <SkillScopeContext.Provider value={accountScope ?? 'signed-out'}>
      <SkillsPage {...props} teamReadable={accountScope !== null} />
    </SkillScopeContext.Provider>
  );
}

function SkillsPage({ onCreateWithCowork, onTryInChat, factoryEnabled = false, pickedProjectId = null, teamReadable }) {
  const { t } = useTranslation('library');
  const sortOptions = [
    { id: 'name',   label: t('skills.sort.name') },
    { id: 'recent', label: t('skills.sort.recent') },
  ];
  // Skills come from the shared store so saves/deletes here sync the composer
  // "/" menu (and skill-card saves sync back to this page) with no reload.
  const { skills, reload, canShare }  = useSkills();
  /* Each Factory skill's layer, for a new Project and every Project in one
     read. Web never shows the Factory, so it never reads; useSkillLayers
     answers `unavailable` on a sidecar without this build's Factory API.
     Until it is ready, `layers` is null and every row looks as before. */
  const { load: layersLoad, reload: reloadLayers } = useSkillLayers({ projectId: null, enabled: !host.isWeb });
  const { result: factoryVersion } = useFactoryVersion({ enabled: factoryEnabled && !host.isWeb });
  const factoryReferences = servesFactoryApiMarker(factoryVersion, SKILL_DEPENDENCIES_MARKER);
  const supportsStageSteps = servesFactoryApiMarker(factoryVersion, SKILL_STAGE_STEPS_MARKER);
  const layers = layersLoad.status === 'ready' ? layersLoad.layers : null;
  /* The team sources bound to Factory's picked Project. Web never reads
     them, and a sidecar without the team skill folders marker answers
     `off`, so the page keeps its look. */
  const team = useTeamSkills({ projectId: pickedProjectId, enabled: teamReadable && !host.isWeb });
  /* The Project whose answer decides a built-in's "Replaced in" line. */
  const layerProjectId = team.status === 'ready' ? team.projectId : null;
  const [projects, setProjects]       = useState([]);
  const [selected, setSelected]       = useState(null);
  const [modalSkill, setModalSkill]   = useState(null); // null = closed, undefined = new, skill = edit
  // The built-in whose Adapt dialog is open, and once it continues, the form
  // the editor adapts it in ('thin' | 'copy').
  const [adapting, setAdapting]       = useState(null);
  const [adaptForm, setAdaptForm]     = useState(null);
  /* The team library item the editor adapts, or null for a built-in. */
  const [adaptTeamItemId, setAdaptTeamItemId] = useState(null);
  /* A Git URL source's team skill whose Adapt dialog is open, with the
     forms it offers. */
  const [teamAdapting, setTeamAdapting] = useState(null);
  /* A folder source's team skill whose editor is open, with its source. */
  const [editingTeamItem, setEditingTeamItem] = useState(null);
  /* A Git URL source's team skill whose read-only view is open, from a
     replaced built-in's "Open the team’s". */
  const [viewingTeamItem, setViewingTeamItem] = useState(null);
  // The adapted skill awaiting the "Reset to the built-in" confirmation.
  const [resetting, setResetting]     = useState(null);
  /* The label an adapt just saved under: once the editor has closed and the
     reload has made yours editable, focus moves to the detail's Edit button,
     since the Adapt button that opened the editor is gone. */
  const focusEditFor = useRef(null);
  const editButtonRef = useRef(null);
  /* A request from Factory opens the skill, and its Adapt dialog when the
     request asks and the skill can be adapted. */
  const openRequested = useCallback((skill, request) => {
    setSelected(skill);
    if (request.adapt && canAdaptSkill(skill)) setAdapting(skill);
  }, []);
  useRequestedSkill(openRequested);
  const [uploadOpen, setUploadOpen]   = useState(false);
  const toastManager = useToastManager();
  const [search, setSearch]           = useState('');
  const [sortBy, setSortBy]           = useState('name');
  // Rows by default: skills are a catalogue you scan and manage. Phones get
  // rows too.
  // Skill awaiting the remove confirmation.
  const [removing, setRemoving]       = useState(null);
  /* "Who can use it" changes still in flight: skill label → the value each
     one asks for. A skill reopened while its change runs shows that value,
     held, rather than the list's older one. */
  const [pendingSharing, setPendingSharing] = useState(() => new Map());
  const searchRef = useRef(null);
  useCollectionShortcut(searchRef);
  /* On/off changes in flight: skill label → the value asked for, so a
     switch moves at once and moves back on a refusal. `enabledPending` holds
     the skill's own `enabled` (everyone's), `forMePending` the caller's own
     setting. */
  const [enabledPending, setEnabledPending] = useState(() => new Map());
  const [forMePending, setForMePending] = useState(() => new Map());
  // Skill awaiting the "Disable for everyone" confirmation.
  const [disablingForEveryone, setDisablingForEveryone] = useState(null);
  // The person's own choice for the Built-in section, remembered; null until
  // they make one (see builtinOpen below).
  const [builtinChoice, setBuiltinChoice] = useState(readBuiltinOpen);

  // type: 'success' | 'error' (mapped to the shared Toast's 'danger').
  const showToast = (msg, type = 'error') => toastManager.add({ title: msg, type: type === 'error' ? 'danger' : type });

  // Sharing inside the org (useSkillSharing): off on every other build.
  const sharing = useSkillSharing({ showToast, reloadSkills: reload });
  const {
    capabilities: sharingCapabilities, orgSharingOn, orgName, teamsState,
    canOpenShare, hidesOwnerActions, readOnlyOrgNote, shareState,
  } = sharing;
  const sharingStatus = sharing.status;
  const selectedSharedBy = sharedByEmail(selected);

  useEffect(() => {
    fetchProjects().then(setProjects);
    reload();
  }, []);

  /* Re-points the skill open now, not the one this render saw: a request from
     Factory that opens another skill in the same render has already moved the
     selection. */
  useEffect(() => {
    if (!Array.isArray(skills)) return;
    setSelected((current) => {
      if (!current) return current;
      return skills.find((skill) => skill.label === current.label) ?? current;
    });
  }, [skills]);

  /* The open skill always mirrors the shared catalogue. Mutation endpoints
     serialize a skill separately from the list, and a response that omits
     `capabilities` reads as a denial on hosted Cowork, so adopting one would
     lock the creator out of the skill they just saved. The effect above
     re-points `selected` at the reloaded entry; a save response only names
     the skill for the toast. A save, an edit (its Projects included), an
     adapt and an upload can each change which layer wins a Factory name, so
     the layers are read again. */
  const onSkillSaved = (saved, {
    shared = false, stoppedSharing = false, sharedWithAudience = false, updatedSharing = false, adapted = false,
  } = {}) => {
    reloadLayers();
    const label = saved?.label;
    if (adapted && label) focusEditFor.current = label;
    if (sharedWithAudience) showToast(t('skills.toast.createdShared', { name: label }), 'success');
    else if (updatedSharing) showToast(t('skills.toast.savedUpdatedSharing', { name: label }), 'success');
    else if (shared) showToast(t('skills.toast.savedSharedEveryone', { name: label }), 'success');
    else if (stoppedSharing) showToast(t('skills.toast.savedStoppedSharing', { name: label }), 'success');
    else showToast(t('skills.toast.saved', { name: label }), 'success');
  };

  const onSkillUploaded = async (saved, options) => {
    const refreshed = await reload({ afterCurrent: true });
    // An upload bypasses the store, so re-point the open skill from the list
    // this reload verified rather than from the upload response.
    const fresh = refreshed?.ok && Array.isArray(refreshed.skills)
      ? refreshed.skills.find((skill) => skill.label === saved?.label)
      : null;
    if (fresh) {
      setSelected((current) => (current?.label === fresh.label ? fresh : current));
    }
    onSkillSaved(saved, options);
  };

  const remove = (skill) => {
    if (canUseSharedResource(skill, 'canDelete')) setRemoving(skill);
  };

  /* Runs after the dialog closes. The reload inside the reset re-points the
     open skill at the restored built-in through the effect above, and the
     built-in wins its name again, so the layers are read again. */
  const confirmReset = async (skill) => {
    try {
      await resetSkillAndSync(skill.label);
      reloadLayers();
      showToast(t('skills.toast.reset', { name: builtinSkillName(skill.label) }), 'success');
    } catch (err) {
      showToast(err.message || t('skills.toast.resetFailed'));
    }
  };

  /* Runs after the dialog closes, so the page stays usable while it settles.
     A removed copy of a Factory skill no longer wins its name, so the layers
     are read again. */
  const confirmRemove = async (skill) => {
    try {
      await deleteSkillAndSync(skill.label);
      reloadLayers();
      setSelected((current) => (
        current?.label === skill.label ? null : current
      ));
      showToast(t('skills.toast.removed', { name: skill.label }), 'success');
    } catch (err) {
      showToast(err.message || t('skills.toast.removeFailed'));
    }
  };

  /* Applies on change, like the enabled switch: the control moves at once,
     and a refusal moves it back and shows the server's sentence. The reload
     inside the write re-points the open skill through the effect above. */
  const changeSharing = async (skill, value) => {
    const targetLabel = skill.label;
    const shared = sharedFromValue(value);
    if (sharingValue(skill) === value) return;
    const setShared = (next) => setSelected((current) => (
      current?.label === targetLabel ? { ...current, shared: next } : current
    ));
    setPendingSharing((current) => new Map(current).set(targetLabel, value));
    setShared(shared);
    try {
      await setSkillSharingAndSync(targetLabel, shared);
      showToast(shared ? t('skills.toast.sharedEveryone', { name: targetLabel }) : t('skills.toast.stoppedSharing', { name: targetLabel }), 'success');
    } catch (err) {
      setShared(!shared);
      showToast(err.message || t('share.changeFailed'));
    } finally {
      setPendingSharing((current) => {
        const next = new Map(current);
        next.delete(targetLabel);
        return next;
      });
    }
  };

  const patchOpen = (label, patch) => setSelected((current) => (
    current?.label === label ? { ...current, ...patch } : current
  ));
  const settle = (setPending, label) => setPending((current) => {
    const copy = new Map(current);
    copy.delete(label);
    return copy;
  });
  /* On/off requests can overlap when a switch is flipped quickly. Each one
     gets a number, and per skill and setting only the latest settles the
     switch, moves it back or says it failed; an earlier one's answer is
     ignored. `base` is what a failure of the latest moves back to: the value
     the last request to succeed set, else the one before the first. */
  const toggleRequests = useRef({ enabled: new Map(), forMe: new Map() });
  const toggleSeq = useRef(0);
  const beginToggle = (kind, label, current) => {
    const requests = toggleRequests.current[kind];
    const seq = ++toggleSeq.current;
    const inFlight = requests.get(label);
    requests.set(label, { seq, base: inFlight ? inFlight.base : current });
    const isLatest = () => requests.get(label)?.seq === seq;
    return {
      isLatest,
      succeeded: (value) => {
        const latest = requests.get(label);
        if (latest) latest.base = value;
      },
      base: () => requests.get(label)?.base ?? current,
      finish: () => { if (isLatest()) requests.delete(label); },
    };
  };

  /* Turns a skill on or off for everyone: its own `enabled`. The switch
     moves at once; a refusal moves it back and shows the server's sentence.
     The reload inside the save re-points the open skill through the effect
     above; adopting the response here would trade the catalog entry for a
     serializer that need not carry capabilities. True once it is saved, and
     only for the latest request on the skill. The user's own copy of a
     Factory skill wins its name only while it is on, so a saved change reads
     the layers again. */
  const writeEnabled = async (skill, next) => {
    const targetLabel = skill.label;
    const request = beginToggle('enabled', targetLabel, isEnabledForEveryone(skill));
    setEnabledPending((current) => new Map(current).set(targetLabel, next));
    patchOpen(targetLabel, { enabled: next });
    try {
      await saveSkillAndSync({ label: targetLabel, enabled: next }, true);
      reloadLayers();
      request.succeeded(next);
      return request.isLatest();
    } catch (err) {
      if (!request.isLatest()) return false;
      patchOpen(targetLabel, { enabled: request.base() });
      showToast(err.message || t('skills.toast.updateFailed'));
      return false;
    } finally {
      if (request.isLatest()) {
        request.finish();
        settle(setEnabledPending, targetLabel);
      }
    }
  };
  /* The switch on the caller's own private skill, which nobody else uses. */
  const setSkillEnabled = async (skill, next) => {
    if (!canUseSharedResource(skill, 'canDisable')) return;
    await writeEnabled(skill, next);
  };
  /* "Disable/Enable for everyone" from the menu of a skill others see. */
  const setEnabledForEveryone = async (skill, next) => {
    if (!offersEveryoneToggle(skill)) return;
    if (await writeEnabled(skill, next)) {
      showToast(next ? t('skills.toast.onForEveryone', { name: skill.label }) : t('skills.toast.offForEveryone', { name: skill.label }), 'success');
    }
  };
  /* The switch "just for me" on a skill others see, or a built-in: the
     same optimistic move and rollback, through the caller's own setting.
     An organization's managed skill turned off for the caller gives its
     name to the layers below, so a saved change reads the layers again. */
  const setSkillEnabledForMe = async (skill, next) => {
    const targetLabel = skill.label;
    const request = beginToggle('forMe', targetLabel, isEnabledForMe(skill));
    setForMePending((current) => new Map(current).set(targetLabel, next));
    patchOpen(targetLabel, { enabledForMe: next });
    try {
      await setSkillEnabledForMeAndSync(skill.slug || targetLabel, next);
      reloadLayers();
      request.succeeded(next);
    } catch (err) {
      if (!request.isLatest()) return;
      patchOpen(targetLabel, { enabledForMe: request.base() });
      showToast(err.message || t('skills.toast.updateFailed'));
    } finally {
      if (request.isLatest()) {
        request.finish();
        settle(setForMePending, targetLabel);
      }
    }
  };
  const isEnabledForEveryone = (skill) => enabledPending.get(skill.label) ?? skill.enabled ?? true;
  const isEnabledForMe = (skill) => forMePending.get(skill.label) ?? skill.enabledForMe ?? true;
  /* Whether Anton uses the skill in the caller's tasks: on for everyone and
     on for them. A change in flight to a private skill's switch shows as
     asked, since turning it on clears the caller's own off too. */
  const isEnabled = (skill) => {
    if (!usesPersonalSwitch(skill) && enabledPending.has(skill.label)) return enabledPending.get(skill.label);
    return isEnabledForEveryone(skill) && isEnabledForMe(skill);
  };
  /* An editor turned it off for everyone; every viewer is told. */
  const isDisabledForEveryone = (skill) => usesPersonalSwitch(skill) && !isEnabledForEveryone(skill);

  const mindsHubNotice = sharing.unreachableMessage && (
    <RetryAlert variant="warning" message={sharing.unreachableMessage} onRetry={sharing.retryMindsHub} />
  );
  const enabledControl = (skill, size) => {
    const personal = usesPersonalSwitch(skill);
    return (
      <SkillEnabledControl
        size={size}
        skill={skill}
        personal={personal}
        checked={personal ? isEnabledForMe(skill) : isEnabled(skill)}
        disabledForEveryone={isDisabledForEveryone(skill)}
        onChange={(next) => (personal ? setSkillEnabledForMe(skill, next) : setSkillEnabled(skill, next))}
      />
    );
  };
  /* "Disable for everyone" asks first; "Enable for everyone" just does it. */
  const everyoneMenuItems = (skill) => {
    if (!offersEveryoneToggle(skill)) return [];
    return isEnabledForEveryone(skill)
      ? [{ id: 'disable-everyone', label: t('skills.menu.disableEveryone'), icon: Ico.powerOff(14), onClick: () => setDisablingForEveryone(skill) }]
      : [{ id: 'enable-everyone', label: t('skills.menu.enableEveryone'), icon: Ico.power(14), onClick: () => setEnabledForEveryone(skill, true) }];
  };
  /* The last item of an editor's menu: Uninstall, or for the caller's own
     version of a built-in, Reset to the built-in, which asks first. */
  const dropMenuItem = (skill) => (skill.adaptation ? {
    id: 'reset', label: t('skills.reset.action'), icon: Ico.undo(14), danger: true,
    disabled: !canUseSharedResource(skill, 'canDelete'),
    hint: !canUseSharedResource(skill, 'canDelete') ? lockedActionHint(skill) : undefined,
    title: !canUseSharedResource(skill, 'canDelete') ? t('skills.menu.noResetPermission') : undefined,
    onClick: () => { if (canUseSharedResource(skill, 'canDelete')) setResetting(skill); },
  } : {
    id: 'uninstall', label: t('skills.menu.uninstall'), icon: Ico.trash(14), danger: true,
    disabled: !canUseSharedResource(skill, 'canDelete'),
    hint: !canUseSharedResource(skill, 'canDelete') ? lockedActionHint(skill) : undefined,
    title: !canUseSharedResource(skill, 'canDelete') ? t('skills.menu.noUninstallPermission') : undefined,
    onClick: () => remove(skill),
  });
  /* The skill's menu: Try in chat, on or off for everyone where the caller
     edits a skill others see, Adapt on a built-in the caller can adapt, then
     Edit and Uninstall (or Reset) where they apply. */
  const skillMenuItems = (skill) => [
    ...(skill.factoryOnly === true ? [] : [{
      id: 'try', label: t('skills.menu.tryInChat'), icon: Ico.chats(14),
      onClick: () => onTryInChat?.(`/${skill.label}`, skill.projects?.[0]),
    }]),
    ...everyoneMenuItems(skill),
    ...(canAdaptSkill(skill) ? [{
      id: 'adapt', label: t('skills.adapt.button'), icon: Ico.copy(14), onClick: () => setAdapting(skill),
    }] : []),
    ...(hidesOwnerActions(skill) ? [] : [
      ...(canAdaptSkill(skill) ? [] : [{
        id: 'edit', label: t('skills.menu.edit'), icon: Ico.edit(14),
        disabled: !canUseSharedResource(skill, 'canEdit'),
        hint: !canUseSharedResource(skill, 'canEdit') ? lockedActionHint(skill) : undefined,
        title: !canUseSharedResource(skill, 'canEdit') ? t('skills.menu.noEditPermission') : undefined,
        onClick: () => startEdit(skill),
      }]),
      { divider: true },
      dropMenuItem(skill),
    ]),
  ];
  /* "Share" or "Shared", with who in the tooltip. */
  const shareMenu = (skill, trigger, tooltip = shareState(skill).hint) => (
    <SkillShareButton
      skill={skill}
      capabilities={sharingCapabilities}
      orgName={orgName}
      onSave={(access) => sharing.saveAccess(skill, access)}
      trigger={trigger}
      tooltip={tooltip}
    />
  );
  const rowActions = (skill) => {
    const menuItems = skillMenuItems(skill);
    return <>
      {enabledControl(skill)}
      <div className={REVEAL_ACTIONS} data-testid="skill-row-actions">
        {canOpenShare(skill) && (() => {
          const state = shareState(skill);
          // Shared: the word says so; private: just the icon, like the menu.
          return shareMenu(skill, state.shared ? (
            <Button size="xxs" variant="subtle" aria-label={t('skills.sharedAriaLabel', { name: skill.label })}>
              <ShareStateLabel state={state} size={12} />
            </Button>
          ) : (
            <Button icon size="xxs" variant="subtle" aria-label={t('share.shareNamed', { name: skill.label })}>
              {shareStateIcon(state.kind, 14)}
            </Button>
          ), state.shared ? state.hint : t('share.share'));
        })()}
        {menuItems.length > 0
          ? <SkillMenu label={t('skills.moreActionsFor', { name: skill.label })} title={t('skills.moreActions')} items={menuItems} />
          /* A row with no actions, such as a packaged built-in, keeps the
             menu trigger's 22 px (Button xxs icon), so its switch lines up
             with the other rows'. */
          : <span aria-hidden="true" data-testid="skill-row-menu-space" className="size-[22px] shrink-0" />}
      </div>
    </>;
  };

  const startNew  = () => setModalSkill(undefined);
  const startEdit = (skill) => {
    if (canUseSharedResource(skill, 'canEdit')) setModalSkill(skill);
  };
  /* The Adapt dialog's Continue: the editor opens on the built-in in the
     chosen form. */
  const startAdapt = (form) => {
    const skill = adapting;
    setAdapting(null);
    if (!skill) return;
    setAdaptForm(form);
    setModalSkill(skill);
  };
  const closeModal = () => {
    setModalSkill(null);
    setAdaptForm(null);
    setAdaptTeamItemId(null);
  };
  /* The team Adapt dialog's Continue: the editor opens on the team skill.
     A full copy starts from the team's whole text and its step declaration
     as agents run them, read from the source's clone at its applied
     revision. A thin version reads that text only for the steps it
     inherits, where the sidecar supports them. A failed read stays in the
     dialog. */
  const startTeamAdapt = async (form) => {
    const item = teamAdapting?.item;
    if (!item) return;
    // A thin version starts with no text, and shows the steps it inherits once the user edits them.
    const document = form === 'copy' || supportsStageSteps
      ? (await codingApi.skillDocument(item.id)).content.replaceAll('\r\n', '\n') : '';
    const content = form === 'copy' ? document : '';
    const factorySteps = await declaredStageSteps(document);
    setTeamAdapting(null);
    setAdaptTeamItemId(item.id);
    setAdaptForm(form);
    setModalSkill({ label: item.name, description: item.description || '', declarative: parseSkillContent(content).body, factorySteps });
  };
  const editsSelected = selected && !hidesOwnerActions(selected) && !canAdaptSkill(selected)
    && canUseSharedResource(selected, 'canEdit');
  useEffect(() => {
    const label = focusEditFor.current;
    if (label === null || modalSkill !== null) return;
    // The user moved on to another skill or the list: nothing to focus.
    if (selected?.label !== label) focusEditFor.current = null;
    else if (editsSelected) {
      focusEditFor.current = null;
      editButtonRef.current?.focus();
    }
  }, [modalSkill, selected, editsSelected]);

  // ── List ──────────────────────────────────────────────────────────────────
  const filtered = (skills ?? []).filter((s) => {
    if (search) {
      const q = search.toLowerCase();
      const project = (s.projects?.[0] || s.project || '').toLowerCase();
      if (!s.label?.toLowerCase().includes(q) && !s.description?.toLowerCase().includes(q) && !project.includes(q)) return false;
    }
    return true;
  });

  const teamGroups = team.status === 'ready' ? team.groups : [];
  const shownTeamGroups = searchTeamSkillGroups(teamGroups, search.toLowerCase());
  const teamTotal = teamSkillCount(teamGroups);
  const teamShown = teamSkillCount(shownTeamGroups);
  const total = (skills ?? []).length + teamTotal;
  const shown = filtered.length + teamShown;
  /* The folder sources' status, read for the groups the page shows. */
  const folderSourceIds = teamGroups.filter((group) => group.source.kind === 'folder').map((group) => group.source.id);
  const folderStatus = useSourceFolderStatus(folderSourceIds);
  const openProjectSettings = useOpenFactoryProjectSettingsIfMounted();
  /* Project settings at Skills, where Apply takes a commit. Once they
     close, the page reads the library, the Project and the folders again. */
  const openSkillSettings = openProjectSettings && team.status === 'ready' ? () => openProjectSettings(team.projectId, {
    workspace: 'cowork',
    section: 'skills',
    onClose: () => {
      team.retry();
      folderStatus.refresh();
    },
  }) : null;
  /* A team row's Edit button for a folder source, whose working tree Cowork
     edits, or Adapt for a Git URL source. Adapt offers both forms only when
     the picked Project's layer answer gives the Factory name to this
     source's skill, and only Full copy for any other skill, and while that
     read hasn't answered. A source that doesn't say its kind gets neither,
     and so does an item the sidecar marks as not actionable, whose folder
     the sidecar can't walk, so either action could only fail. */
  const editOrAdaptAction = (item, source) => {
    if (item.actionable === false) return null;
    if (source.kind === 'folder') {
      return (
        <Button size="xs" variant="default" aria-label={t('skills.team.editLabel', { name: item.name })}
          onClick={() => setEditingTeamItem({ item, source })}>{Ico.edit(12)}{t('skills.team.edit')}</Button>
      );
    }
    if (source.kind !== 'git') return null;
    const claims = layers !== null && team.status === 'ready'
      && teamSkillClaimsFactoryName(item.name, source.id, layers, team.projectId);
    return (
      <Button size="xs" variant="default" aria-label={t('skills.adapt.title', { name: item.name })}
        onClick={() => setTeamAdapting({ item, source, forms: claims ? ADAPT_FORMS : ['copy'] })}
      >{Ico.copy(12)}{t('skills.adapt.button')}</Button>
    );
  };
  /* The group's status line: a folder source's folder status, or a Git URL
     source's fetched update. */
  const sourceStatusLine = (source) => (
    <TeamSkillFolderLine
      source={source}
      read={source.kind === 'folder' ? folderStatus.reads.get(source.id) : undefined}
      onOpenProjectSettings={openSkillSettings}
      onRetry={folderStatus.refresh}
    />
  );
  /* "Open the team’s" on a built-in a team skill replaces: the team skill of
     that source under the built-in's name, in its editor for a folder
     source, or read-only for a Git URL source, or for a folder source's
     item the editor can't open (not actionable). Null when the page
     doesn't list it. */
  const openTeams = (skill, sourceId) => {
    const name = builtinSkillName(skill.label);
    const group = teamGroups.find((candidate) => candidate.source.id === sourceId);
    const item = group?.entries.find((candidate) => candidate.item.name === name)?.item;
    if (!group || !item) return null;
    return group.source.kind === 'folder' && item.actionable !== false
      ? () => setEditingTeamItem({ item, source: group.source })
      : () => setViewingTeamItem(item);
  };
  /* "Open yours" on a team skill whose adapted copy is in effect: the
     person's own skill that the copy is, by its name (the copy's `path`),
     in the page's detail view. Null when the page doesn't list it. */
  const openAdaptedCopy = (copy) => {
    const own = (skills ?? []).find((candidate) => !candidate.isBuiltin && candidate.label === copy.path);
    return own ? () => setSelected(own) : null;
  };
  /* The team groups, before the person's own skills. With no picked
     Project, a line says to pick one in their place. */
  const teamSection = team.status === 'noProject' ? (
    <p className="m-0 px-1 font-body text-[12px] text-ink-3">{t('skills.team.pickProject')}</p>
  ) : team.status === 'ready' ? (
    <>
      {team.error && <RetryAlert variant="warning" message={t('skills.team.loadFailed', { error: team.error })} onRetry={team.retry} />}
      {shownTeamGroups.map((group) => (
        <TeamSkillGroup
          key={group.source.id}
          group={group}
          statusLine={sourceStatusLine(group.source)}
          codeProjectName={team.projectName}
          onOpenProjectSettings={openSkillSettings}
          editOrAdaptAction={editOrAdaptAction}
          openAdaptedCopy={openAdaptedCopy}
        />
      ))}
    </>
  ) : null;

  // By the name each row shows, so a built-in sorts by its bare name.
  const sorted = [...filtered].sort((a, b) => {
    if (sortBy === 'name') return (skillRowTitle(a, layers) || '').localeCompare(skillRowTitle(b, layers) || '');
    if (sortBy === 'recent') {
      return (b.updatedAt ? Date.parse(b.updatedAt) : 0) - (a.updatedAt ? Date.parse(a.updatedAt) : 0);
    }
    return 0;
  });

  // Without sharing in MindsHub mode the list is flat, built-ins folded away
  // at the end.
  const ownSkills = sorted.filter((skill) => !skill.isBuiltin);
  const builtinSkills = sorted.filter((skill) => skill.isBuiltin);
  // Folded by default, so the person's own skills lead; open when the built-ins
  // are all there is (ENG-5106), so the page isn't a lone folded header. The
  // whole list decides, not a search. A choice the person made wins.
  const onlyBuiltins = (skills ?? []).length > 0 && (skills ?? []).every((skill) => skill.isBuiltin);
  const builtinOpen = builtinChoice ?? onlyBuiltins;
  const toggleBuiltin = () => {
    writeBuiltinOpen(!builtinOpen);
    setBuiltinChoice(!builtinOpen);
  };
  /* "Open yours" on a packaged built-in opens the user's own copy: the
     skill that isn't a built-in under the same bare name. */
  const openYours = (skill) => {
    const name = builtinSkillName(skill.label);
    const copy = (skills ?? []).find((candidate) => !candidate.isBuiltin && candidate.label === name);
    return copy ? () => setSelected(copy) : null;
  };
  const skillRow = (skill) => {
    const layer = skillRowLayer(skill, layers, layerProjectId);
    return (
      <SkillRow
        key={skill.label}
        skill={skill}
        title={skillRowTitle(skill, layers)}
        layer={layer}
        onOpenYours={layer.kind === 'replaced' && layer.by === 'yours' ? openYours(skill) : null}
        onOpenTeam={layer.kind === 'team' ? openTeams(skill, layer.sourceId) : null}
        onClick={setSelected}
        projects={projects}
        capabilities={sharingCapabilities}
        orgName={orgName}
        teams={teamsState.teams}
        actions={rowActions(skill)}
        disabled={!usesPersonalSwitch(skill) && skill.enabled === false}
        disabledForEveryone={isDisabledForEveryone(skill)}
      />
    );
  };

  return (
    <div className="scroll-clean titlebar-fade titlebar-fade--page flex-1 overflow-y-auto pb-10">
      {selected ? (
        // ── Detail view ────────────────────────────────────────────────────
        <>
          <PageHeader
            crumbs={[{ label: t('skills.title'), onClick: () => setSelected(null) }]}
            current={selected.label}
          />
          <SkillDetail
            skill={selected}
            projects={projects}
            capabilities={sharingCapabilities}
            orgName={orgName}
            teamsState={orgSharingOn ? teamsState : null}
            enabled={isEnabled(selected)}
            disabledForEveryone={isDisabledForEveryone(selected)}
            canEdit={editsSelected}
            onEdit={() => startEdit(selected)}
            actions={(
              <>
                {canOpenShare(selected) && shareMenu(selected, (
                  <Button variant="default">
                    <ShareStateLabel state={shareState(selected)} />
                  </Button>
                ))}
                {canAdaptSkill(selected) && (
                  <Button variant="default" onClick={() => setAdapting(selected)} aria-label={t('skills.adapt.title', { name: builtinSkillName(selected.label) })}>
                    {Ico.copy(14)}
                    {t('skills.adapt.button')}
                  </Button>
                )}
                {editsSelected && (
                  <Button ref={editButtonRef} variant="default" onClick={() => startEdit(selected)} aria-label={t('skills.editNamed', { name: selected.label })}>
                    {Ico.edit(14)}
                    {t('skills.menu.edit')}
                  </Button>
                )}
                {enabledControl(selected, 'md')}
                <SkillMenu items={skillMenuItems(selected)} />
              </>
            )}
            notes={(
              <div className="flex flex-col gap-2 empty:hidden">
                {!orgSharingOn && <SharedResourceAttribution resource={selected} />}
                {orgSharingOn && !canEditSkill(selected) && !selected.isBuiltin && !canAdaptSkill(selected) && (
                  <p className="m-0 text-sm text-ink-3" role="note">
                    {selectedSharedBy ? t('skills.sharedByPrefix', { email: selectedSharedBy }) : ''}
                    {readOnlyOrgNote(selected)}
                  </p>
                )}
                {!orgSharingOn && !canUseSharedResource(selected, 'canEdit') && !canAdaptSkill(selected) && (
                  <p className="m-0 text-sm text-ink-3" role="note">
                    {readOnlyNote(selected)}
                  </p>
                )}
                {!orgSharingOn && isOwnSharedSkill(selected) && (
                  <p className="m-0 text-sm text-ink-3" role="note">
                    {t('skillModal.ownSharedChangeNote')}
                  </p>
                )}
              </div>
            )}
            sharingControl={!orgSharingOn && canShareSkill(selected) ? (
              <Select
                ariaLabel={skillSharingLabel()}
                options={skillSharingOptions()}
                value={pendingSharing.get(selected.label) ?? sharingValue(selected)}
                onValueChange={(value) => changeSharing(selected, value)}
                disabled={pendingSharing.has(selected.label)}
                size="sm"
                width={260}
                menuMinWidth={300}
              />
            ) : null}
          />
        </>
      ) : (
        // ── List ───────────────────────────────────────────────────────────
        <>
          {/* Same header as Projects, Tasks and Artifacts: title, subtitle
              and the primary action, then the search/sort toolbar. */}
          <PageHeader
            title={t('skills.title')}
            subtitle={t('skills.subtitle', { product: productName('Cowork') })}
            actions={<CreateSkillDropdown onWrite={startNew} onUpload={() => setUploadOpen(true)} onCowork={onCreateWithCowork} />}
          />

          {(skills === null || total > 0) && (
            <FilterRow
              search={<SearchInput inputRef={searchRef} value={search} onChange={setSearch} placeholder={t('skills.searchPlaceholder')} />}
              sort={<SortPill value={sortBy} onChange={setSortBy} options={sortOptions} />}
              counts={skills === null || total === 0 ? null : (
                search.trim()
                  ? t('skills.countFiltered', { shown, total })
                  : t('skills.count', { count: total })
              )}
            />
          )}
          {mindsHubNotice && <div className={`${LIST_CLASS} mb-4`}>{mindsHubNotice}</div>}
          {sharingStatus === LOAD_STATUS.ERROR ? (
            <div className={LIST_CLASS}>
              <LoadStatus status={sharingStatus} what={t('skills.sharingSettings')} onRetry={sharing.retry} />
            </div>
          ) : (
            <CollectionState
              loading={skills === null || sharingStatus === LOAD_STATUS.LOADING}
              total={total}
              shown={shown}
              query={search}
              onClear={() => setSearch('')}
              skeleton="group"
              skeletonClassName={LIST_CLASS}
              empty={{
                icon: Ico.cube(20),
                title: t('skills.empty.title'),
                description: t('skills.empty.description', { product: productName('Cowork') }),
                action: { label: t('skills.empty.action'), onClick: startNew },
                className: 'mx-8 max-sm:mx-3.5 mb-8',
              }}
            >
              {orgSharingOn ? (
                <div className={`${LIST_CLASS} flex flex-col gap-6`}>
                  {/* Only the sections that hold a skill; an empty list keeps
                      CollectionState's one empty state. */}
                  {teamSection}
                  {groupSkillsByOwner(sorted).filter((group) => group.id !== 'builtin').map((group) => (
                    <ListGroup
                      key={group.id}
                      aria-label={group.title}
                      title={<SharingSectionTitle section={group} />}
                      description={<span data-testid="section-count">{group.skills.length}</span>}
                    >
                      {group.skills.map(skillRow)}
                    </ListGroup>
                  ))}
                  {builtinSkills.length > 0 && (
                    <BuiltinSection count={builtinSkills.length} open={builtinOpen} onToggle={toggleBuiltin}>
                      {builtinSkills.map(skillRow)}
                    </BuiltinSection>
                  )}
                </div>
              ) : (
                <div className={`${LIST_CLASS} flex flex-col gap-6`}>
                  {teamSection}
                  {ownSkills.length > 0 && <ListGroup>{ownSkills.map(skillRow)}</ListGroup>}
                  {builtinSkills.length > 0 && (
                    <BuiltinSection count={builtinSkills.length} open={builtinOpen} onToggle={toggleBuiltin}>
                      {builtinSkills.map(skillRow)}
                    </BuiltinSection>
                  )}
                </div>
              )}
            </CollectionState>
          )}
        </>
      )}
      <UploadSkillModal
        open={uploadOpen}
        onClose={() => setUploadOpen(false)}
        onSaved={onSkillUploaded}
        onError={showToast}
        canShare={canShare}
      />
      <ConfirmModal
        open={!!removing}
        title={removing ? t('skills.remove.title', { name: removing.label }) : ''}
        message={removing && isOwnSharedSkill(removing) ? t('skills.remove.ownSharedNote') : undefined}
        confirmLabel={t('recipients.removeTooltip')}
        destructive
        onClose={() => setRemoving(null)}
        onConfirm={() => { const skill = removing; setRemoving(null); if (skill) confirmRemove(skill); }}
      />
      <ConfirmModal
        open={!!disablingForEveryone}
        title={disablingForEveryone ? t('skills.disableEveryone.title', { name: disablingForEveryone.label }) : ''}
        message={t('skills.disableEveryone.message')}
        confirmLabel={t('skills.menu.disableEveryone')}
        destructive
        onClose={() => setDisablingForEveryone(null)}
        onConfirm={() => {
          const skill = disablingForEveryone;
          setDisablingForEveryone(null);
          if (skill) setEnabledForEveryone(skill, false);
        }}
      />
      {adapting && (
        <AdaptSkillDialog skill={adapting} onClose={() => setAdapting(null)} onContinue={startAdapt} />
      )}
      {teamAdapting && (
        <AdaptSkillDialog skill={{ label: teamAdapting.item.name }} origin="team" sourceName={teamAdapting.source.name}
          forms={teamAdapting.forms} onClose={() => setTeamAdapting(null)} onContinue={startTeamAdapt} />
      )}
      {editingTeamItem && (
        <TeamSkillEditor key={editingTeamItem.item.id} item={editingTeamItem.item} source={editingTeamItem.source}
          onOpenProjectSettings={openSkillSettings}
          onClose={() => setEditingTeamItem(null)} onLostSave={(message) => showToast(message)} />
      )}
      <SkillDetailModal item={viewingTeamItem} onClose={() => setViewingTeamItem(null)} />
      <ResetSkillDialog
        skill={resetting}
        onClose={() => setResetting(null)}
        onConfirm={(skill) => { setResetting(null); confirmReset(skill); }}
      />
      <SkillModal
        open={modalSkill !== null}
        onClose={closeModal}
        onSaved={onSkillSaved}
        onError={showToast}
        // The skill saved and only its sharing failed: its layer may have changed.
        onPartialSave={() => { reloadLayers(); return reload({ afterCurrent: true }); }}
        initial={modalSkill ?? null}
        adapt={adaptForm}
        adaptTeamItemId={adaptTeamItemId}
        factoryReferences={factoryReferences}
        supportsStageSteps={supportsStageSteps}
        // A saved adapt moves focus itself, to the Edit button above.
        finalFocus={() => focusEditFor.current === null}
        projects={projects}
        canShare={canShare}
        capabilities={sharingCapabilities}
        orgName={orgName}
      />
    </div>
  );
}
