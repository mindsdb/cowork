// `<RecipientField>`: who to share with, the way Google Drive's share
// dialog asks: a search input on top and, once it is clicked or
// focused, a dropdown anchored right under it that lists everyone it could
// add, grouped: the caller's Teams, then the People in ‹org›. The recipients
// picked so far sit below as a list of rows (`<RecipientRow>`), newest on
// top, each with its own remove ×.
//
// Recipients come in three kinds, kept apart in `value`:
//   - teams (`teamIds`): the caller's own MindsHub teams, the org's default
//     team left out ("Everyone at ‹org›" is that choice);
//   - people in the org (`userIds`): from the org's directory, read once
//     per session (`useOrgDirectory`) and named afterwards by `useKnownPeople`;
//   - outside emails (`emails`): only with `allowExternal`.
// With `emailsOnly` (no org) it is just addresses, with no dropdown.
//
// Typing filters the lists locally (name, email or team name; case and
// accents ignored), with no request per keystroke; a truncated directory says
// how many it shows.
//
// A typed or pasted email is matched against the loaded directory: a match is
// that person, anything else becomes "Invite …" when outside emails are
// allowed and is reported as not in the org when they aren't. Until the
// directory can say so (a list over a minute old is read again, a truncated
// one asks MindsHub), the menu offers "Add …" with no claim about the org
// either way, and an address waits ("Checking…") rather than becoming an
// outside email. `useRecipientTokens` owns those rules. cowork-server's
// artifact access route (`PUT /artifacts/workspace/…/access`) refuses the
// caller's own address as well.
//
// ↑/↓ move across both groups, Enter / Tab / comma add the highlighted (or
// top) row, Escape closes; the input keeps the focus, so one can keep typing
// and adding. A paste of several addresses adds each.
//
// The dropdown is portalled to the body and placed under the input with
// fixed coordinates, so it floats over whatever is below (a popover's
// footer, the rest of a form) rather than pushing it down or being clipped
// by a scrolling panel. It stays in the React tree of the field, so the
// Share popover around it counts a press inside it as inside.

import { useEffect, useId, useLayoutEffect, useRef, useState, useInsertionEffect } from 'react';
import { createPortal } from 'react-dom';
import Ico from './Icons';
import { openExternal } from '../../platform/host';
import { MINDS_MEMBERS_URL } from '../../lib/mindsUrls';
import {
  filterPeople,
  filterTeams,
  mindsHubFailureText,
  mindsHubRetryHelps,
  orgNameOrGeneric,
  recipientSummary,
  shareableTeams,
} from '../lib/orgSharing';
import { isEmailShaped } from '../lib/emailAddress';
import { useKnownPeople, useMindsHubTeams, useOrgDirectory } from '../hooks/useOrgSharing';
import { useRecipientTokens } from '../hooks/useRecipientTokens';
import { LOAD_STATUS } from '../lib/sharingContract';
import { useAccountUser } from '../hooks/useAccountUser';
import { useConsoleLink } from '../hooks/useConsoleLink';
import { RecipientRow, RecipientTile, recipientItems } from './RecipientRows';
import i18n, { formatList, useTranslation } from '../../lib/i18n';

const SEPARATORS = /[\s,;]+/;
// The dropdown's tallest, and the least room below the input before it opens
// above instead.
const MENU_MAX_HEIGHT = 320;
const MENU_MIN_BELOW = 200;
// With a boundary (a panel's footer) the list stays under the field and
// shrinks to fit above it: flipping up at 200px moved it from above to below
// as the panel grew. It goes above only when about two rows don't fit.
const MENU_MIN_BELOW_BOUNDED = 96;
const MENU_GAP = 4;

const EMPTY_VALUE = Object.freeze({ teamIds: [], userIds: [], emails: [] });
const SKELETON_TILE = 'inline-grid shrink-0 place-items-center w-[28px] h-[28px] rounded-full';

/* What the field says when a MindsHub read got no answer, by why
   (mindsHubFailureText): an outage, a refusal, and a throttle, which reads
   MINDSHUB_THROTTLED. Retry shows unless MindsHub refused. */
const failedText = (group) => ({
  unreachable: i18n.t(`recipients.${group}.unreachable`, { ns: 'library' }),
  refused: i18n.t(`recipients.${group}.refused`, { ns: 'library' }),
});
const DIRECTORY_FAILED = () => failedText('directoryFailed');
const TEAMS_FAILED = () => failedText('teamsFailed');
const NAMES_FAILED = () => failedText('namesFailed');

/* A Retry link inside the field's notes. `keepFocus` keeps the input focused
   when it sits in the dropdown. */
function RetryLink({ onClick, keepFocus = false }) {
  const { t } = useTranslation('library');
  return (
    <button
      type="button"
      onMouseDown={keepFocus ? (e) => e.preventDefault() : undefined}
      onClick={onClick}
      className="shrink-0 bg-transparent border-0 cursor-pointer p-0 font-body text-xs font-semibold text-accent"
    >{t('recipients.retry')}</button>
  );
}

/* A gray placeholder row while the directory loads. */
function SkeletonRow({ width }) {
  return (
    <li role="presentation" aria-hidden="true" data-testid="recipient-skeleton" className="flex items-center gap-2.5 py-2 px-2">
      <span className={`${SKELETON_TILE} bg-surface-2 animate-pulse`} />
      <span className="flex min-w-0 flex-1 flex-col gap-1.5">
        <span className="h-[9px] rounded-full bg-surface-2 animate-pulse" style={{ width }} />
        <span className="h-[8px] rounded-full bg-surface-2 animate-pulse" style={{ width: `calc(${width} * 1.4)` }} />
      </span>
    </li>
  );
}

/** Where the dropdown goes: under the input, or above when there's no room.
    `boundaryRef`, when given, is an element the dropdown must stop above
    (a panel's footer, so its buttons stay in view). */
function useMenuPosition(anchorRef, open, boundaryRef = null) {
  const [position, setPosition] = useState(null);
  useLayoutEffect(() => {
    if (!open) { setPosition(null); return undefined; }
    const place = () => {
      const anchor = anchorRef.current;
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      const viewport = window.innerHeight || document.documentElement.clientHeight || 0;
      const boundaryTop = boundaryRef?.current?.getBoundingClientRect().top;
      const floor = typeof boundaryTop === 'number' && boundaryTop > rect.bottom ? Math.min(viewport, boundaryTop) : viewport;
      const below = floor - rect.bottom - MENU_GAP - 12;
      const above = rect.top - MENU_GAP - 12;
      const flip = below < (boundaryRef?.current ? MENU_MIN_BELOW_BOUNDED : MENU_MIN_BELOW) && above > below;
      setPosition({
        left: rect.left,
        width: rect.width,
        ...(flip ? { bottom: viewport - rect.top + MENU_GAP } : { top: rect.bottom + MENU_GAP }),
        maxHeight: boundaryRef?.current
          ? Math.max(0, Math.min(MENU_MAX_HEIGHT, flip ? above : below))
          : Math.max(160, Math.min(MENU_MAX_HEIGHT, flip ? above : below)),
      });
    };
    place();
    window.addEventListener('resize', place);
    // Capture: any scrolling ancestor (a popover's body, a modal) moves the input.
    window.addEventListener('scroll', place, true);
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : null;
    if (observer && anchorRef.current) observer.observe(anchorRef.current);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      observer?.disconnect();
    };
  }, [open, anchorRef, boundaryRef]);
  return position;
}

/**
 * @param {{
 *   value: { teamIds?: string[], userIds?: string[], emails?: string[] },
 *   onChange: (next: { teamIds: string[], userIds: string[], emails: string[] }) => void,
 *   allowExternal?: boolean,
 *   emailsOnly?: boolean,
 *   orgName?: string | null,
 *   teamsState?: { status: string, reachable: boolean, failure?: import('../lib/sharingContract').MindsHubFailure | null, teams: Array<{ id: string, display_name: string, is_default?: boolean }> } | null,
 *   label?: string,
 *   autoFocus?: boolean,
 *   menuBoundaryRef?: import('react').RefObject<HTMLElement | null> | null,
 *   showList?: boolean,
 * }} props
 *
 * `showList` false leaves out the rows of who is picked and their summary,
 * for a caller that lists them itself (the Share dialog's people with
 * access); the field then only adds.
 */
export function RecipientField({
  value,
  onChange,
  allowExternal = false,
  emailsOnly = false,
  orgName = null,
  teamsState: teamsProp = null,
  label,
  autoFocus = false,
  menuBoundaryRef = null,
  showList = true,
}) {
  const { t } = useTranslation('library');
  const consoleLink = useConsoleLink();
  const teamIds = value?.teamIds || EMPTY_VALUE.teamIds;
  const userIds = value?.userIds || EMPTY_VALUE.userIds;
  const emails = value?.emails || EMPTY_VALUE.emails;
  // Several additions can land from one paste, so each builds on the last
  // rather than on this render's value.
  const latest = useRef({ teamIds, userIds, emails });
  useInsertionEffect(() => {
    latest.current = { teamIds, userIds, emails };
  });
  const emit = (patch) => {
    latest.current = { ...latest.current, ...patch };
    onChange(latest.current);
  };

  const ownTeams = useMindsHubTeams(!emailsOnly && !teamsProp);
  const teamsState = teamsProp || ownTeams;
  const directory = useOrgDirectory(!emailsOnly);
  const known = useKnownPeople(emailsOnly ? EMPTY_VALUE.userIds : userIds);
  const org = orgNameOrGeneric(orgName);
  // The person signed in, whom the directory leaves out.
  const accountUser = useAccountUser();
  const ownEmail = (accountUser?.email || '').toLowerCase();

  const anchorRef = useRef(null);
  const inputRef = useRef(null);
  const menuRef = useRef(null);
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [focused, setFocused] = useState(false);
  const [active, setActive] = useState(-1);
  const listId = useId();
  const optionId = (i) => `${listId}-opt-${i}`;
  const query = text.trim();

  const resolver = useRecipientTokens({
    directory,
    emailsOnly,
    allowExternal,
    ownEmail,
    org,
    latest,
    emit,
    remember: known.remember,
    showText: (next) => {
      setText(next);
      setActive(-1);
    },
    reopen: () => {
      if (typeof document !== 'undefined' && document.activeElement === inputRef.current) setOpen(true);
    },
  });
  const {
    directoryReady, directoryStale, directoryPeople, isEmail, isOwnEmail, findByEmail, notAdded, held,
  } = resolver;
  const resolveTokens = resolver.resolve;

  // ── What the menu offers ──
  const typedEmail = query.toLowerCase();
  const typedIsEmail = isEmail(typedEmail);
  const matchedPerson = typedIsEmail ? findByEmail(typedEmail) : null;
  // Whether "nobody in the org has this address" is known yet.
  const emailAnswered = resolver.isAnswered(typedEmail, matchedPerson);
  const teamsReady = teamsState.status === LOAD_STATUS.READY && teamsState.reachable;
  const ownShareable = teamsReady ? shareableTeams(teamsState.teams) : [];
  const teamOptions = emailsOnly ? [] : filterTeams(ownShareable, query).filter((t) => !teamIds.includes(t.id));
  let peopleOptions = [];
  if (!emailsOnly) {
    const seen = new Set(userIds);
    /* Pasted lists aren't filtered: they are added on their own. A typed
       address MindsHub named past a truncated list's end is offered too. */
    const local = SEPARATORS.test(query) ? [] : filterPeople(directoryPeople, query);
    for (const person of matchedPerson ? [...local, matchedPerson] : local) {
      if (seen.has(person.id)) continue;
      seen.add(person.id);
      peopleOptions.push(person);
    }
  }
  const typedIsOwn = typedIsEmail && isOwnEmail(typedEmail);
  /* The row that adds the typed address. Unanswered, it checks first (add()
     starts the read or the lookup), so it is offered where only the org may
     be named too. */
  const canInvite = typedIsEmail && !emails.includes(typedEmail) && (emailsOnly
    || (directoryReady && !matchedPerson && !typedIsOwn && (allowExternal || !emailAnswered)));
  const options = [
    ...teamOptions.map((team) => ({ kind: 'team', key: `team:${team.id}`, team })),
    ...peopleOptions.map((person) => ({ kind: 'person', key: `person:${person.id}`, person })),
    ...(canInvite ? [{ kind: 'invite', key: `invite:${typedEmail}`, email: typedEmail }] : []),
  ];
  const current = active >= 0 && active < options.length ? active : (query && options.length ? 0 : -1);

  // Rows under the lists: loading, a failure, nothing found.
  const directoryLoading = !emailsOnly
    && (directory.status === LOAD_STATUS.LOADING || directory.status === LOAD_STATUS.IDLE);
  const teamsLoading = !emailsOnly && !teamsProp && teamsState.status !== LOAD_STATUS.READY;
  const nothingFound = !emailsOnly && !!query && options.length === 0 && !directoryLoading
    && directory.status !== LOAD_STATUS.ERROR && !(typedIsEmail && !allowExternal);
  const teamsUnreachable = !emailsOnly && teamsState.status === LOAD_STATUS.READY && !teamsState.reachable;
  // The directory answered but offers nobody: say so under its title rather
  // than drop the group, which reads as "people aren't supported here".
  const peopleEmpty = !emailsOnly && !query && directoryReady && peopleOptions.length === 0;
  const anyAdded = teamIds.length > 0 || userIds.length > 0 || emails.length > 0;
  // Nobody else in the org at all: once someone is added the note only covers them.
  const nobodyElseHidden = peopleEmpty && directoryPeople.length === 0 && anyAdded;
  // Nothing left to suggest after an add: the menu stays shut rather than
  // cover the people just added with a note. Typing opens it again.
  const menuIdle = peopleEmpty && anyAdded && options.length === 0 && !teamsLoading && !teamsUnreachable;
  const menuOpen = open && !emailsOnly ? !menuIdle : open && options.length > 0;
  // A typed email nobody in the org has, where only the org may be named.
  const showOrgOnlyHint = !emailsOnly && !allowExternal && typedIsEmail && emailAnswered && !matchedPerson && !typedIsOwn;
  const position = useMenuPosition(anchorRef, menuOpen, menuBoundaryRef);

  // Keep the highlighted row in view as the arrows move it.
  useEffect(() => {
    if (!menuOpen || current < 0) return;
    const el = menuRef.current?.querySelector(`[id="${optionId(current)}"]`);
    el?.scrollIntoView?.({ block: 'nearest' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, menuOpen]);

  // ── Adding and removing ──
  const resetInput = () => {
    setText('');
    setActive(-1);
    resolver.clearNotAdded();
  };

  const add = (option, { close = false } = {}) => {
    if (!option) return;
    if (option.kind === 'team') {
      if (!latest.current.teamIds.includes(option.team.id)) emit({ teamIds: [...latest.current.teamIds, option.team.id] });
    } else if (option.kind === 'person') {
      known.remember([option.person]);
      if (!latest.current.userIds.includes(option.person.id)) emit({ userIds: [...latest.current.userIds, option.person.id] });
    } else if (option.kind === 'invite') {
      /* An old directory may just not know them yet, and a truncated one may
         stop before them: check first. */
      if (!emailsOnly && (directoryStale || directory.truncated)) {
        resolveTokens([option.email]);
        if (close) setOpen(false);
        return;
      }
      if (!latest.current.emails.includes(option.email)) emit({ emails: [...latest.current.emails, option.email] });
    }
    resetInput();
    // A click closes the menu so the recipient just added is in view (typing
    // or a click on the input opens it again). Enter keeps it open, so the
    // keyboard can add several in a row.
    if (close) setOpen(false);
  };

  /** Adds what Enter / Tab / comma means right now; false when nothing. */
  const commit = () => {
    if (active >= 0 && options[active]) { add(options[active]); return true; }
    if (!query) return false;
    const tokens = query.split(SEPARATORS).filter(Boolean);
    if (tokens.length > 1) { resolveTokens(tokens); return true; }
    if (typedIsEmail) { commitEmail(); return true; }
    if (options[current]) { add(options[current]); return true; }
    return false;
  };

  /** The typed text is one address: add whoever it names. */
  const commitEmail = () => {
    const invite = options.find((o) => o.kind === 'invite');
    if (matchedPerson && !userIds.includes(matchedPerson.id)) add({ kind: 'person', person: matchedPerson });
    else if (invite) add(invite);
    else if (matchedPerson || emails.includes(typedEmail)) resetInput();
    else resolveTokens([query]);
  };

  const removeTeam = (id) => emit({ teamIds: latest.current.teamIds.filter((t) => t !== id) });
  const removeUser = (id) => emit({ userIds: latest.current.userIds.filter((u) => u !== id) });
  const removeEmail = (email) => emit({ emails: latest.current.emails.filter((e) => e !== email) });

  const onKeyDown = (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setOpen(true);
      if (options.length) setActive((i) => ((i < 0 ? current : i) + 1) % options.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setOpen(true);
      if (options.length) setActive((i) => { const from = i < 0 ? current : i; return from <= 0 ? options.length - 1 : from - 1; });
    } else if (e.key === 'Enter') {
      e.preventDefault();
      commit();
    } else if (e.key === 'Tab') {
      if (e.shiftKey) return;
      if ((query || active >= 0) && commit()) e.preventDefault();
    } else if (e.key === ',' || e.key === ';') {
      if (!query) return;
      e.preventDefault();
      commit();
    } else if (e.key === 'Escape') {
      if (menuOpen) { e.preventDefault(); e.stopPropagation(); }
      setOpen(false);
      setActive(-1);
    }
  };

  const onPaste = (e) => {
    const pasted = e.clipboardData?.getData('text') || '';
    const tokens = `${text} ${pasted}`.split(SEPARATORS).filter(Boolean);
    // One plain word or address pastes into the box like any text.
    if (tokens.length <= 1 || !tokens.some((t) => isEmailShaped(t))) return;
    e.preventDefault();
    resolveTokens(tokens);
  };

  // ── The list ──
  // Newest first: keys already shown keep their place, new ones go on top.
  const items = recipientItems({ teamIds, userIds, emails }, { teamsState, people: known.people, orgName, emailsOnly });
  const quietFocus = useRef(false);
  const listRef = useRef(null);
  const keys = items.map((item) => item.key);
  const [shownOrder, setShownOrder] = useState(keys);
  const present = new Set(keys);
  const kept = shownOrder.filter((k) => present.has(k));
  const keptSet = new Set(kept);
  const order = [...keys.filter((k) => !keptSet.has(k)), ...kept];
  if (order.length !== shownOrder.length || order.some((k, i) => k !== shownOrder[i])) setShownOrder(order);
  const byKey = new Map(items.map((item) => [item.key, item]));
  const rows = order.map((k) => byKey.get(k));
  const newest = rows[0]?.key;
  // An addition shows at the top, so the list scrolls back there.
  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = 0;
  }, [newest]);
  const removeItem = (item) => {
    const id = item.key.slice(2);
    if (item.key.startsWith('t:')) removeTeam(id);
    else if (item.key.startsWith('u:')) removeUser(id);
    else removeEmail(id);
    // The row and its × go; the focus lands back on the input, quietly.
    quietFocus.current = true;
    inputRef.current?.focus();
    quietFocus.current = false;
  };

  const fieldLabel = label || (emailsOnly
    ? t('recipients.label.emails')
    : (allowExternal ? t('recipients.label.external') : t('recipients.label.org')));
  const placeholder = emailsOnly
    ? t('recipients.placeholder.emails')
    : (allowExternal ? t('recipients.placeholder.external') : t('recipients.placeholder.org'));
  const summary = recipientSummary({ teamIds, userIds, emails }, { orgName, emailsOnly, allowExternal });

  // ── The dropdown ──
  const groupHeader = (key, title) => (
    <li key={key} role="presentation" className="px-2 pt-2 pb-1 font-body text-sm font-medium text-ink-4">{title}</li>
  );
  const optionRow = (option, i) => {
    const selected = i === current;
    const rowProps = {
      id: optionId(i),
      role: 'option',
      'aria-selected': selected,
      // mousedown, not click: the input's blur would close the list first.
      onMouseDown: (e) => { e.preventDefault(); add(option, { close: true }); },
      onMouseMove: () => { if (active !== i) setActive(i); },
      className: `flex min-w-0 cursor-pointer items-center gap-2.5 rounded-lg py-1.5 px-2 font-body ${selected ? 'bg-surface-2' : ''}`,
    };
    if (option.kind === 'team') {
      return (
        <li key={option.key} {...rowProps}>
          <RecipientTile item={{ kind: 'team' }} />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-13 font-medium leading-[18px] text-ink" title={option.team.display_name}>{option.team.display_name}</span>
            <span className="truncate text-sm leading-[16px] text-ink-3">{t('recipients.team')}</span>
          </span>
        </li>
      );
    }
    if (option.kind === 'person') {
      const { name, email } = option.person;
      return (
        <li key={option.key} {...rowProps}>
          <RecipientTile item={{ kind: 'person', person: option.person }} />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-13 font-medium leading-[18px] text-ink" title={name || email}>{name || email}</span>
            {name && email && <span className="truncate text-sm leading-[16px] text-ink-3" title={email}>{email}</span>}
          </span>
        </li>
      );
    }
    // Known to be outside the org: the address, and that picking it shares
    // rather than adds them to the org. Not checked yet: Add, no claim.
    const outside = !emailsOnly && emailAnswered;
    if (outside) {
      const note = t('recipients.outsideAccess', { org });
      return (
        <li key={option.key} {...rowProps} aria-label={`${option.email}, ${note}`}>
          <RecipientTile item={{ kind: 'outside' }} />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-13 font-medium leading-[18px] text-ink" title={option.email}>{option.email}</span>
            {/* Wraps rather than truncates: the point of the row is in this line. */}
            <span className="break-words text-sm leading-[16px] text-ink-3">{note}</span>
          </span>
        </li>
      );
    }
    return (
      <li key={option.key} {...rowProps}>
        <RecipientTile item={{ kind: 'email' }} />
        <span className="min-w-0 flex-1 truncate text-13 text-ink" title={option.email}>
          {t('recipients.add', { email: option.email })}
        </span>
      </li>
    );
  };

  const listChildren = [];
  options.forEach((option, i) => {
    const prev = options[i - 1];
    if (!prev || prev.kind !== option.kind) {
      if (option.kind === 'team') listChildren.push(groupHeader('h-team', t('recipients.teams')));
      if (option.kind === 'person') listChildren.push(groupHeader('h-person', t('recipients.peopleIn', { org })));
    }
    listChildren.push(optionRow(option, i));
  });
  // Placeholders where a group is still on its way, under that group's title.
  const skeletons = (key, title, widths) => [
    groupHeader(`${key}-h`, title),
    ...widths.map((w, i) => <SkeletonRow key={`${key}-${i}`} width={w} />),
  ];
  if (teamsLoading && !query) listChildren.unshift(...skeletons('st', t('recipients.teams'), ['38%']));
  if (directoryLoading) listChildren.push(...skeletons('sp', t('recipients.peopleIn', { org }), ['42%', '30%', '36%']));
  if (peopleEmpty && !nobodyElseHidden) {
    listChildren.push(groupHeader('h-person-empty', t('recipients.peopleIn', { org })));
    listChildren.push(
      <li key="person-empty" role="presentation" className="px-2 py-1.5 font-body text-xs text-ink-3">
        {directoryPeople.length === 0 ? (
          <>
            {t('recipients.noOneElse', { org })}
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => { openExternal(consoleLink(MINDS_MEMBERS_URL)); }}
              className="bg-transparent border-0 cursor-pointer p-0 font-body text-xs font-semibold text-accent"
            >{t('recipients.invitePeople')}</button>
          </>
        ) : t('recipients.everyoneInOrgAdded', { org })}
      </li>,
    );
  }

  let footer = null;
  if (!emailsOnly && directory.status === LOAD_STATUS.ERROR) {
    footer = (
      <div role="alert" className="flex items-center justify-between gap-3 py-2 px-2 font-body text-xs text-ink-3">
        <span className="min-w-0">{mindsHubFailureText(directory.failure, DIRECTORY_FAILED())}</span>
        {mindsHubRetryHelps(directory.failure) && <RetryLink onClick={directory.retry} keepFocus />}
      </div>
    );
  }
  const statusLine = typedIsOwn ? t('recipients.thatsYou')
    : showOrgOnlyHint ? t('recipients.onlyPeopleIn', { org })
    : nothingFound ? t('recipients.noMatches')
      : (!query && !peopleEmpty && !directoryLoading && !teamsLoading && options.length === 0 && directory.status !== LOAD_STATUS.ERROR && !teamsUnreachable)
        ? t('recipients.everyoneAdded')
        : null;
  const truncatedNote = !emailsOnly && directoryReady && directory.truncated
    ? t('recipients.truncated', { count: directory.people.length })
    : null;

  const menu = menuOpen && (
    <div
      ref={menuRef}
      data-testid="recipient-menu"
      // A press anywhere in the menu (its scrollbar too) keeps the input focused.
      onMouseDown={(e) => e.preventDefault()}
      className="flex flex-col overflow-hidden rounded-[var(--r-lg)] border border-solid border-line bg-surface font-body shadow-sh-popup"
      style={{
        position: 'fixed',
        zIndex: 1000,
        left: position?.left ?? 0,
        top: position?.top,
        bottom: position?.bottom,
        width: position?.width || undefined,
        maxHeight: position?.maxHeight ?? MENU_MAX_HEIGHT,
        visibility: position ? 'visible' : 'hidden',
      }}
    >
      <div className="min-h-0 flex-1 overflow-y-auto p-1">
        {listChildren.length > 0 && (
          <ul id={listId} role="listbox" /* ds-ignore: inline token combobox (paste, separators, focus stays in the input); ui/Combobox is a trigger-and-popup picker */ aria-label={t('recipients.suggestions')} className="m-0 flex list-none flex-col p-0">
            {listChildren}
          </ul>
        )}
        {teamsUnreachable && !query && (
          <div role="status" className="py-2 px-2 font-body text-xs text-ink-3">{mindsHubFailureText(teamsState.failure, TEAMS_FAILED())}</div>
        )}
        {statusLine && (
          <div role="status" className="py-2 px-2 font-body text-xs text-ink-3">{statusLine}</div>
        )}
        {footer}
      </div>
      {truncatedNote && (
        <div className="shrink-0 border-t border-b-0 border-x-0 border-solid border-line py-2 px-3 font-body text-sm text-ink-3" role="note">
          {truncatedNote}
        </div>
      )}
    </div>
  );

  return (
    <div className="flex min-w-0 flex-col">
      <div
        ref={anchorRef}
        // In the tones of the cards and switches beside it (the access card,
        // viewer analytics), so it reads as a field to use, not a disabled one.
        className="flex h-[36px] min-w-0 items-center gap-2 rounded-card-row border border-solid bg-surface-2 pl-2.5 pr-2"
        style={{
          borderColor: focused ? 'var(--accent)' : 'var(--line)',
          transition: 'border-color var(--dur-hover) ease',
        }}
      >
        <span aria-hidden="true" className="inline-flex shrink-0 text-ink-3">{Ico.search(14)}</span>
        <input /* ds-ignore: borderless input inside the field's own search chrome */
          ref={inputRef}
          role="combobox"
          aria-label={fieldLabel}
          aria-autocomplete="list"
          aria-expanded={menuOpen && options.length > 0}
          aria-controls={listId}
          aria-activedescendant={menuOpen && current >= 0 && options[current] ? optionId(current) : undefined}
          autoComplete="off"
          autoFocus={autoFocus}
          value={text}
          placeholder={placeholder}
          onChange={(e) => {
            setText(e.target.value);
            setOpen(true);
            setActive(-1);
            if (notAdded.length) resolver.clearNotAdded();
            if (held) resolver.release();
          }}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          onFocus={() => { setFocused(true); if (!emailsOnly && !quietFocus.current) setOpen(true); }}
          onClick={() => setOpen(true)}
          onBlur={() => {
            setFocused(false);
            setOpen(false);
            setActive(-1);
            // An address typed and left is added rather than lingering.
            if (typedIsEmail && (emailsOnly || allowExternal)) commitEmail();
          }}
          className="min-w-0 flex-1 bg-transparent border-0 [outline:none] p-0 font-body text-sm text-ink placeholder:text-ink-3"
        />
      </div>

      {menu && typeof document !== 'undefined' ? createPortal(menu, document.body) : null}

      {notAdded.length > 0 && (
        <span className="mt-1.5 font-body text-xs text-danger" role="alert">
          {t('recipients.notAdded', { list: formatList(notAdded.map((n) => `${n.raw} (${n.reason})`)) })}
        </span>
      )}
      {known.failure && (
        <span className="mt-1.5 font-body text-xs text-ink-3" role="status">
          {mindsHubFailureText(known.failure, NAMES_FAILED())}
          {mindsHubRetryHelps(known.failure) && (
            <>
              {' '}
              <RetryLink onClick={known.retry} />
            </>
          )}
        </span>
      )}
      {showList && rows.length > 0 && (
        <ul
          ref={listRef}
          aria-label={t('recipients.ariaLabel')}
          className="m-0 mt-2 flex min-w-0 max-h-[206px] list-none flex-col overflow-y-auto rounded-card-row border border-solid border-line bg-surface py-0.5 px-0"
        >
          {rows.map((item) => <RecipientRow key={item.key} item={item} onRemove={() => removeItem(item)} />)}
        </ul>
      )}
      {(showList || held) && (
        <span className="mt-1.5 font-body text-xs leading-snug text-ink-3" data-testid="recipient-summary" aria-live="polite">{held ? t('recipients.checking') : summary}</span>
      )}
    </div>
  );
}

export default RecipientField;
