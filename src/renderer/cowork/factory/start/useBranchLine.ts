import { useEffect, useEffectEvent, useRef, useState } from 'react';
import {
  branchRefusalHoldsStart,
  makesBranch,
  type BranchCheckAnswer,
  type BranchRefusal,
  type BranchTarget,
} from '../../../../shared/factory-branch';
import type { FlowAgent, WorkKind } from '../../../../shared/factory-contract';
import { factoryLaunch } from '../../../platform/host';
import { useInboxSnapshot } from '../inbox/inboxSnapshot';

/* How long an edit of the name rests before the ask checks it. */
export const BRANCH_CHECK_DEBOUNCE_MS = 400;

const UNAVAILABLE: BranchCheckAnswer = { ok: false, error: 'unavailable' };

export interface BranchLine {
  /* False for an agent that makes no branch, and before the ask names its
     work item: nothing shows, and nothing changes Start. */
  readonly active: boolean;
  /* The name the field shows: the work item's own branch, else the user's
     edit, else the check's proposed name. */
  readonly name: string;
  /* False once the work item has its own branch, which the sidecar keeps. */
  readonly editable: boolean;
  /* The user cleared the name. */
  readonly empty: boolean;
  /* The check of the name the field shows, or null while it runs. */
  readonly check: BranchCheckAnswer | null;
  /* The branch route's refusal at the last Start, while the name is the one
     it refused. A refusal that holds Start lasts until a check that began
     after it answers; Git's words for a failure last until the next Start or
     edit. */
  readonly refusal: BranchRefusal | null;
  readonly startOff: boolean;
  /* What the launch sends desktop main, which makes the branch before the go
     check. */
  readonly target: BranchTarget | undefined;
  edit(name: string): void;
  /* The branch route refused the last Start, for the line the window shows
     now. */
  refused(refusal: BranchRefusal): void;
  /* A new Start begins: the last Start's refusal no longer describes it. */
  clearRefusal(): void;
}

/*
 * The branch line's state on a next-agent ask for Build or Debug, or for Fix
 * my PR's Review, which takes the PR's branch (makesBranch). The ask
 * checks the name when it opens, when a Project changes, when the window
 * comes back into focus (unless a check still runs), when the work item's
 * title changes while the user has typed no name, since the proposed name
 * comes from the title, after each edit has rested for BRANCH_CHECK_DEBOUNCE_MS, and after each Start the branch route
 * refused, as that Start may have made the branch in some repositories. An
 * edit that rests while a check runs waits for it, so checks never stack in
 * the sidecar. A check answers only the name it asked about, so an answer for
 * an older edit never turns Start on or off. A Start's refusal holds until a
 * check that began after it answers, so adding a repository after a
 * no_repository refusal turns Start back on. Start stays off for a taken
 * name, a name Git refuses, an empty name, a missing repository, a PR branch
 * checked out in a folder or with commits the PR lacks, and a Project with no
 * repository. A remote the check couldn't reach leaves Start on,
 * since Start checks again; so does a check that got no answer. With
 * `checking` false, as on a card that shows nothing, the line checks nothing:
 * no Git, and no GitHub call for the prefix.
 *
 * With `starting`, a start of the ask runs, and the branch route checks each
 * remote itself. A line that holds no answer yet, as on a card that opens then,
 * makes its one check, so it shows the name the branch gets. Any other check
 * waits for the start to end, and a check made while it ran goes again then,
 * as the start may have changed what it read.
 */
export function useBranchLine(workItemId: string | null | undefined, flowAgent: FlowAgent, workKind: WorkKind | null | undefined,
  checking = true, starting = false): BranchLine {
  const kind = workKind ?? null;
  const active = Boolean(workItemId) && makesBranch(flowAgent, kind);
  const [typed, setTyped] = useState<string | null>(null);
  /* `order` stamps each check as it begins and each refusal as it lands. */
  const [checked, setChecked] = useState<{ key: string; order: number; answer: BranchCheckAnswer } | null>(null);
  const [launchRefusal, setLaunchRefusal] = useState<{ key: string; order: number; refusal: BranchRefusal } | null>(null);
  const [refresh, setRefresh] = useState(0);
  const order = useRef(0);
  /* The check that runs now, so a focus or an edit doesn't stack another Git
     call behind it in the sidecar. */
  const running = useRef<object | null>(null);
  /* An edit rested while a check ran: check again once it answers. */
  const queued = useRef(false);
  /* A check came due while a start ran: check again once the start ends. */
  const dueAfterStart = useRef(false);
  const requested = typed === null ? null : typed.trim();
  const inboxSnapshot = useInboxSnapshot();
  const title = inboxSnapshot?.work_items.find(item => item.id === workItemId)?.title ?? null;
  /* A name proposed for an older title answers another key, so it neither
     shows nor goes with a Start. */
  const key = JSON.stringify([workItemId ?? null, flowAgent, kind, requested, typed === null ? title : null]);
  /* The key the last render committed, which a refusal that lands after an
     await reads: the Start box's work item exists only once its click's
     create answered, so the line the click began with named none. */
  const committedKey = useRef(key);
  useEffect(() => { committedKey.current = key; }, [key]);
  const empty = requested === '';

  useEffect(() => {
    const again = () => setRefresh(value => value + 1);
    const focused = () => { if (!running.current) again(); };
    window.addEventListener('focus', focused);
    window.addEventListener('anton:projects-changed', again);
    return () => {
      window.removeEventListener('focus', focused);
      window.removeEventListener('anton:projects-changed', again);
    };
  }, []);

  /* Whether the running start holds a check back, which then goes once the
     start ends. */
  const heldByStart = useEffectEvent(() => {
    if (starting) dueAfterStart.current = true;
    return starting && checked?.key === key;
  });
  useEffect(() => {
    if (starting || !dueAfterStart.current) return;
    dueAfterStart.current = false;
    setRefresh(value => value + 1);
  }, [starting]);

  useEffect(() => {
    if (!checking || !active || !workItemId || empty) return;
    let live = true;
    const target: BranchTarget = { workItemId, flowAgent, ...(kind && { workKind: kind }), name: requested };
    const timer = setTimeout(() => {
      if (running.current) {
        queued.current = true;
        return;
      }
      if (heldByStart()) return;
      const run = {};
      running.current = run;
      const stamp = ++order.current;
      const settle = (answer: BranchCheckAnswer) => {
        if (running.current === run) running.current = null;
        if (live) setChecked({ key, order: stamp, answer });
        if (queued.current) {
          queued.current = false;
          setRefresh(value => value + 1);
        }
      };
      factoryLaunch.checkBranch(target).then(settle, () => settle(UNAVAILABLE));
    }, typed === null ? 0 : BRANCH_CHECK_DEBOUNCE_MS);
    return () => { live = false; clearTimeout(timer); };
  }, [checking, active, workItemId, flowAgent, kind, requested, key, empty, typed, refresh]);

  const check = checked?.key === key ? checked.answer : null;
  const current = launchRefusal?.key === key ? launchRefusal : null;
  const superseded = current !== null && checked?.key === key && checked.order > current.order;
  const refusal = current && !(superseded && branchRefusalHoldsStart(current.refusal)) ? current.refusal : null;
  const own = check?.ok === true && check.check.own;
  let name: string;
  if (own) name = check.check.name;
  else if (typed !== null) name = typed;
  else name = check?.ok ? check.check.name : '';
  const startOff = active && (empty
    || (check?.ok === true && !check.check.startable)
    || (check?.ok === false && check.error === 'invalid_branch_name')
    || (refusal !== null && branchRefusalHoldsStart(refusal)));
  const sent = own ? name : name.trim() || null;
  return {
    active,
    name,
    editable: !own,
    empty,
    check,
    refusal,
    startOff,
    target: active && workItemId ? { workItemId, flowAgent, ...(kind && { workKind: kind }), name: sent } : undefined,
    edit: setTyped,
    refused: (next) => {
      setLaunchRefusal({ key: committedKey.current, order: ++order.current, refusal: next });
      setRefresh(value => value + 1);
    },
    clearRefusal: () => setLaunchRefusal(null),
  };
}
