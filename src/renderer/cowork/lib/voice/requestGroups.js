/* ENG-5836 request groups, on the desktop. Each request is a group (a goal, then its plan and actions). One runs in
   front; an ask that is part of it joins it (related/amend), an independent one waits in a backlog of at
   most BACKLOG_CAP; older ones overflow to the store, recallable ("what else did I ask?") and never run on
   their own. When a group finishes, the person is asked once "Next: X, or something else?", never started
   on their behalf. Interrupt, reorder, drop and stop bump the epoch: work of an older epoch is stale.
   The server's route job decides which group the words join (`group`); this keeps the state and applies it. */

export const BACKLOG_CAP = 5;
/** A "Next:" question already said within this is not said again. */
export const NEXT_REPEAT_MS = 20_000;
/** A yes or no to the "Next:" question counts within this. */
export const PROMPT_ANSWER_MS = 60_000;

const YES = /^(?:yes|yeah|yep|yup|sure|ok(?:ay)?|go ahead|do it|do that|please(?: do)?|go for it|sounds good|that one)\b[ ,.!]*(?:please|thanks)?[ ,.!]*$/i;
const NO = /^(?:no|nope|nah|not now|later|something else|no thanks)\b/i;

/** "yes", "no" or "" for a short answer to the "Next:" question. */
export function shortAnswer(text) {
  const said = String(text || '').trim();
  if (said.split(/\s+/).length > 6) return '';
  return NO.test(said) ? 'no' : YES.test(said) ? 'yes' : '';
}

const short = (goal, most = 60) => {
  const g = String(goal || '').replace(/\s+/g, ' ').trim().replace(/[.?!]+$/, '');
  return g.length <= most ? g : g.slice(0, most).replace(/\s+\S*$/, '');
};
const lower = (g) => (g.slice(0, 2) === g.slice(0, 2).toUpperCase() ? g : g.charAt(0).toLowerCase() + g.slice(1));

/** The local "Next:" line, when the server's next job can't answer: '' when nothing waits. */
export function nextLine(backlog) {
  return backlog?.length ? `Next: ${lower(short(backlog[0].goal))}, or something else?` : '';
}

export function createRequestGroups({ now = () => Date.now(), store = null, cap = BACKLOG_CAP } = {}) {
  let seq = 0;
  let epoch = 1;
  let active = null;
  let backlog = [];
  let overflow = [];
  let prompted = null;
  let lastNext = { line: '', at: -Infinity };
  const make = (goal, extra = {}) => ({ id: `grp-${now().toString(36)}-${(seq += 1)}`, goal: String(goal || '').trim(), at: now(), done: 0, left: null, last: '', ...extra });
  const bump = () => { epoch += 1; return epoch; };
  const all = () => [...(active ? [active] : []), ...backlog, ...overflow];
  const find = (id) => all().find((g) => g.id === id) || null;
  const without = (id) => { backlog = backlog.filter((g) => g.id !== id); overflow = overflow.filter((g) => g.id !== id); };
  /** The oldest past the cap go to the store: recallable, never run on their own. */
  const spill = () => {
    while (backlog.length > cap) {
      const old = backlog.shift();
      overflow.push(old);
      store?.({ kind: 'group', by: 'planner', group: { id: old.id, goal: old.goal, state: 'overflow' } });
    }
  };
  const queue = (g) => { backlog.push(g); spill(); return g; };
  const statusLine = (what) => {
    if (what === 'progress' && active) return `Working on ${lower(short(active.goal))}${active.last ? `: ${active.last}` : ''}.`;
    if (what === 'overflow' && overflow.length) return `Earlier you also asked: ${overflow.map((g) => lower(short(g.goal, 40))).join('; ')}.`;
    const waiting = backlog.map((g) => lower(short(g.goal, 40)));
    const head = active ? `Now: ${lower(short(active.goal, 40))}.` : 'Nothing is running.';
    return waiting.length ? `${head} Waiting: ${waiting.join('; ')}.` : `${head} Nothing else is waiting.`;
  };

  return {
    epoch: () => epoch,
    active: () => active,
    backlog: () => backlog.slice(),
    overflow: () => overflow.slice(),
    prompted: () => (prompted && now() - prompted.at <= PROMPT_ANSWER_MS ? prompted : null),
    /** The route request's `groups` (no group's plan or actions: only what the decision needs). */
    snapshot() {
      const age = (g) => Math.round((now() - g.at) / 1000);
      return {
        active: active ? { id: active.id, goal: active.goal, status: 'running', done: active.done, left: active.left, last: active.last } : null,
        backlog: backlog.map((g) => ({ id: g.id, goal: g.goal, bg: Boolean(g.bg), age_s: age(g) })),
        overflow: overflow.length,
        epoch,
        ...(this.prompted() ? { prompted: prompted.target } : {}),
      };
    },
    /** The overflow as the route's `items` (the server names them by their goal). */
    overflowItems: () => overflow.map((g) => ({ id: g.id, goal: g.goal })),
    /** The state as a route request lists it (the suite G mirror loads the server's cases this way). */
    load(groups = {}, items = []) {
      const back = (g) => ({ id: g.id, goal: g.goal, bg: Boolean(g.bg), at: now() - 1000 * (Number(g.age_s) || 0), done: 0, left: null, last: '' });
      active = groups.active ? { ...back(groups.active), done: groups.active.done ?? 0, left: groups.active.left ?? null, last: groups.active.last ?? '' } : null;
      backlog = (groups.backlog || []).map(back);
      overflow = (items || []).filter((i) => i?.id).map((i) => back({ id: i.id, goal: i.goal || i.text }));
      epoch = Number(groups.epoch) || 1;
      prompted = groups.prompted ? { target: groups.prompted, at: now() } : null;
    },
    /** A request with nothing in front: a new group, in front now. */
    begin(goal, extra = {}) { active = make(goal, extra); prompted = null; return active; },
    /** Progress of the group in front, for the status line and the route. */
    progress(id, { done, left, last } = {}) {
      if (active?.id !== id) return;
      if (typeof done === 'number') active.done = done;
      if (typeof left === 'number') active.left = left;
      if (last) active.last = String(last).slice(0, 120);
    },
    /**
     * Applies the route's `group` decision for `said`. Returns what the caller does:
     * {run: 'start', group} | {run: 'amend', group, said} | {run: 'stop'} | {said} | {} — and `stale` (an
     * epoch bump: the work in front stops).
     */
    apply(decision, said = '') {
      const d = decision || {};
      const kind = String(d.decision || '');
      // A yes to "Next: X?" comes back as new on the prompted group.
      if (kind === 'new' && d.target && find(d.target) && !active) return this.take(d.target);
      if (kind === 'new' || kind === 'independent') {
        const parts = Array.isArray(d.split) && d.split.length ? d.split : [{ goal: said, after: null }];
        // draft.13: a compound request's parts carry their tier, and the agent part takes the first part's result (input).
        const made = parts.map((p) => make(p.goal || said, { ...(p.tier ? { tier: String(p.tier) } : {}), ...(p.input === 'result' ? { input: 'result' } : {}), ...(p.produces?.kind === 'widget' ? { produces: { kind: 'widget', title: String(p.produces.title || '').slice(0, 40) } } : {}) }));
        // A split's later part that waits on an earlier one runs after it, as part of this request.
        made.forEach((g, i) => { const after = parts[i]?.after; if (typeof after === 'number' && made[after]) g.after = made[after].id; });
        if (kind === 'new' && !active) {
          const [first, ...rest] = made;
          active = first;
          prompted = null;
          rest.forEach((g) => (g.after ? backlog.unshift(g) : queue(g)));
          return { run: 'start', group: first };
        }
        made.forEach(queue);
        return { said: `Added to the list: ${lower(short(made[0].goal, 50))}.` };
      }
      if (kind === 'related' || kind === 'amend') {
        if (!active) return this.apply({ decision: 'new' }, said);
        bump();
        active.goal = `${active.goal}; ${kind === 'amend' ? 'change: ' : 'also: '}${String(said).trim()}`.slice(0, 400);
        return { run: 'amend', group: active, said, stale: true };
      }
      if (kind === 'reorder') {
        const order = (Array.isArray(d.order) ? d.order : []).filter((id) => find(id));
        if (!order.length) return {};
        const head = find(order[0]);
        bump();
        const rest = order.slice(1).map(find).filter(Boolean);
        const others = [...(active ? [active] : []), ...backlog].filter((g) => g !== head && !rest.includes(g));
        if (head === active) { backlog = [...rest, ...others].filter((g) => g !== active); return { said: 'Reordered.' }; }
        without(head.id);
        const was = active;
        active = head;
        prompted = null;
        backlog = [...rest, ...others].filter((g) => g !== head);
        if (was && !backlog.includes(was)) backlog.unshift(was);
        spill();
        return { run: 'start', group: head, stale: Boolean(was) };
      }
      if (kind === 'drop') {
        const target = d.target ? find(d.target) : active;
        if (!target) return {};
        bump();
        if (target === active) { active = null; return { run: 'stop', said: `Dropped ${lower(short(target.goal, 50))}.`, stale: true }; }
        without(target.id);
        backlog = backlog.filter((g) => g.after !== target.id);
        return { said: `Dropped ${lower(short(target.goal, 50))}.` };
      }
      if (kind === 'stop') {
        bump();
        const had = active;
        active = null;
        return had ? { run: 'stop', stale: true } : {};
      }
      if (kind === 'status') {
        // A yes to "Next: X?" comes back as status on the prompted group (the server's confirmation).
        if (d.target && this.prompted()?.target === d.target && shortAnswer(said) === 'yes') return this.take(d.target);
        return { said: statusLine(d.what || 'list') };
      }
      return {};
    },
    /** The prompted group, in front now (the person said yes). */
    take(id) {
      const g = find(id);
      if (!g || active) return {};
      without(id);
      active = g;
      prompted = null;
      return { run: 'start', group: g };
    },
    /** The group in front finished: a part that waited on it runs next; else the "Next:" question (once). */
    finish(id) {
      if (active?.id !== id) return {};
      active = null;
      const chained = backlog.find((g) => g.after === id);
      if (chained) { without(chained.id); active = chained; return { run: 'start', group: chained }; }
      return { ask: backlog.length > 0 };
    },
    /** The "Next:" line to say (the server's, else the local one); '' when nothing waits or it was said just now. */
    nextToSay(serverSaid, recent = []) {
      if (!backlog.length || active) return '';
      const line = typeof serverSaid === 'string' ? serverSaid : nextLine(backlog);
      if (!line) return '';
      const same = (text) => String(text || '').trim().toLowerCase() === line.toLowerCase();
      if (same(lastNext.line) && now() - lastNext.at < NEXT_REPEAT_MS) return '';
      // Said just now (the call's recent lines, {text, ago_s}): not again.
      if (recent.some((r) => same(r.text) && Number(r.ago_s) * 1000 < NEXT_REPEAT_MS)) return '';
      lastNext = { line, at: now() };
      prompted = { target: backlog[0].id, at: now() };
      return line;
    },
    /** A no to the question: nothing starts; the backlog stays. */
    decline() { prompted = null; },
  };
}
