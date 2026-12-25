import type { CodingEvent, CodingSession } from './api';
import type { RecreationPlan } from './useRecreationPlan';
import { isActiveStatus } from './presentation';
import i18n from '../../lib/i18n';
import { budgetPeriodOf, budgetScopeOf, type BudgetPeriod, type BudgetScope } from '../lib/budgetScope';
import { formatResetTime } from '../lib/usageWarnings';


export interface FailureRecovery {
  // `budgetScope` is only read by budget_exceeded, which names whose budget is spent and who can raise it.
  title: (modelName: string, budgetScope: BudgetScope, budgetPeriod: BudgetPeriod, allowanceWindow: string) => string;
  body: (budgetScope: BudgetScope, budgetModelLabel: string | null, resetTime: string | null, walletEmpty: boolean) => string;
  // What the body says to someone who can't take the step (add funds, or turn
  // on balance use): it asks an admin, or the plan's owner, to.
  bodyMember?: (resetTime: string | null, walletEmpty: boolean) => string;
  addCredits?: boolean;
  // A spent budget: credits do not lift it, so the action opens Budgets instead.
  viewBudgets?: boolean;
  // A limit on the whole organization does not lift on another model.
  hideModelChoice?: boolean;
  // The turn stopped, but only until a short limit lifts. It reads as a wait,
  // not as a failure of the product.
  temporary?: boolean;
  // The billing_opened trigger for "Add credits", in the vocabulary chat mode
  // already reports, so a Code Mode click lands in the same series.
  billingTrigger?: BillingTrigger;
  // Balance use beyond the plan is off: the action opens that Billing setting.
  turnOnBalanceUse?: boolean;
}

export type BillingTrigger =
  | 'usage_notice'
  | 'token_limit'
  | 'included_allowance_exhausted'
  | 'free_serving_paused'
  | 'window_allowance_exhausted'
  | 'model_not_in_tier'
  | 'balance_use_off';

export const FAILURE_RECOVERY: Partial<Record<string, FailureRecovery>> = {
  insufficient_credits: {
    title: (modelName) => i18n.t('composerNotices.insufficientCredits.title', { ns: 'code', model: modelName }),
    body: () => i18n.t('composerNotices.insufficientCredits.body', { ns: 'code' }),
    bodyMember: () => i18n.t('composerNotices.insufficientCredits.bodyMember', { ns: 'code' }),
    addCredits: true,
    billingTrigger: 'token_limit',
  },
  model_authentication_failed: {
    title: () => i18n.t('composerNotices.authFailed.title', { ns: 'code' }),
    body: () => i18n.t('composerNotices.authFailed.body', { ns: 'code' }),
  },
  model_unavailable: {
    title: (modelName) => i18n.t('composerNotices.modelUnavailable.title', { ns: 'code', model: modelName }),
    body: () => i18n.t('composerNotices.modelUnavailable.body', { ns: 'code' }),
  },
  // Zero data retention rules the model out; no credit or sign-in lifts it.
  zdr_restricted: {
    title: (modelName) => i18n.t('composerNotices.zdrRestricted.title', { ns: 'code', model: modelName }),
    body: () => i18n.t('composerNotices.zdrRestricted.body', { ns: 'code' }),
  },
  rate_limited: {
    title: () => i18n.t('composerNotices.rateLimited.title', { ns: 'code' }),
    body: () => i18n.t('composerNotices.rateLimited.body', { ns: 'code' }),
    hideModelChoice: true,
    temporary: true,
  },
  included_allowance_exhausted: {
    title: () => i18n.t('composerNotices.allowanceExhausted.title', { ns: 'code' }),
    body: () => i18n.t('composerNotices.allowanceExhausted.body', { ns: 'code' }),
    bodyMember: () => i18n.t('composerNotices.allowanceExhausted.bodyMember', { ns: 'code' }),
    addCredits: true,
    billingTrigger: 'included_allowance_exhausted',
  },
  free_air_daily_spend_fuse_exceeded: {
    title: () => i18n.t('composerNotices.freeAirPaused.title', { ns: 'code' }),
    body: () => i18n.t('composerNotices.freeAirPaused.body', { ns: 'code' }),
    bodyMember: () => i18n.t('composerNotices.freeAirPaused.bodyMember', { ns: 'code' }),
    addCredits: true,
    billingTrigger: 'free_serving_paused',
  },
  // A plan window is used up and the wallet is empty. The window rolls rather
  // than resets, so the wait is until more is available, or until the time the
  // event gives.
  window_allowance_exhausted: {
    title: (_modelName, _scope, _period, allowanceWindow) =>
      i18n.t('composerNotices.windowExhausted.title', { ns: 'code', window: allowanceWindow }),
    body: (_scope, _model, resetTime) => (resetTime
      ? i18n.t('composerNotices.windowExhausted.bodyUntil', { ns: 'code', time: resetTime })
      : i18n.t('composerNotices.windowExhausted.body', { ns: 'code' })),
    bodyMember: (resetTime) => (resetTime
      ? i18n.t('composerNotices.windowExhausted.bodyUntilMember', { ns: 'code', time: resetTime })
      : i18n.t('composerNotices.windowExhausted.bodyMember', { ns: 'code' })),
    addCredits: true,
    billingTrigger: 'window_allowance_exhausted',
  },
  // The plan does not cover this model and the wallet is empty: credits pay
  // for it at API rates, or a model the plan covers runs now.
  model_not_in_tier: {
    title: (modelName) => i18n.t('composerNotices.insufficientCredits.title', { ns: 'code', model: modelName }),
    body: () => i18n.t('composerNotices.insufficientCredits.body', { ns: 'code' }),
    bodyMember: () => i18n.t('composerNotices.insufficientCredits.bodyMember', { ns: 'code' }),
    addCredits: true,
    billingTrigger: 'model_not_in_tier',
  },
  // Credits do not lift it, but MindsHub Air may still run free.
  budget_exceeded: {
    title: (_modelName, budgetScope, budgetPeriod) =>
      i18n.t('composerNotices.budgetExceeded.title', { ns: 'code', scope: budgetScope, period: budgetPeriod }),
    body: (budgetScope, budgetModelLabel) => i18n.t('composerNotices.budgetExceeded.body', {
      ns: 'code', scope: budgetScope, hasModel: budgetModelLabel ? 'true' : 'other', model: budgetModelLabel || '',
    }),
    viewBudgets: true,
  },
};


// Plan stops made only because balance use beyond the plan is off (ENG-4707).
export const BALANCE_OFF_RECOVERY: Partial<Record<string, FailureRecovery>> = {
  window_allowance_exhausted: {
    title: (_modelName, _scope, _period, allowanceWindow) =>
      i18n.t('composerNotices.windowBalanceOff.title', { ns: 'code', window: allowanceWindow }),
    body: (_scope, _model, resetTime, walletEmpty) => (resetTime
      ? i18n.t(walletEmpty ? 'composerNotices.windowBalanceOff.bodyUntilFunds' : 'composerNotices.windowBalanceOff.bodyUntil', { ns: 'code', time: resetTime })
      : i18n.t(walletEmpty ? 'composerNotices.windowBalanceOff.bodyFunds' : 'composerNotices.windowBalanceOff.body', { ns: 'code' })),
    bodyMember: (resetTime, walletEmpty) => (resetTime
      ? i18n.t(walletEmpty ? 'composerNotices.windowBalanceOff.bodyUntilFundsMember' : 'composerNotices.windowBalanceOff.bodyUntilMember', { ns: 'code', time: resetTime })
      : i18n.t(walletEmpty ? 'composerNotices.windowBalanceOff.bodyFundsMember' : 'composerNotices.windowBalanceOff.bodyMember', { ns: 'code' })),
    turnOnBalanceUse: true,
    billingTrigger: 'balance_use_off',
  },
  model_not_in_tier: {
    title: (modelName) => i18n.t('composerNotices.notInTierBalanceOff.title', { ns: 'code', model: modelName }),
    body: (_scope, _model, _reset, walletEmpty) =>
      i18n.t(walletEmpty ? 'composerNotices.notInTierBalanceOff.bodyFunds' : 'composerNotices.notInTierBalanceOff.body', { ns: 'code' }),
    bodyMember: (_reset, walletEmpty) =>
      i18n.t(walletEmpty ? 'composerNotices.notInTierBalanceOff.bodyFundsMember' : 'composerNotices.notInTierBalanceOff.bodyMember', { ns: 'code' }),
    turnOnBalanceUse: true,
    billingTrigger: 'balance_use_off',
  },
};


const RECOVERABLE_RUNS = ['interrupted', 'failed', 'recovering'];
const ACTIVE_RUNS = ['queued', 'preparing', 'ready', 'running', 'awaiting_approval'];


/** A task on this computer whose workspace could not be prepared. */
export function taskNeverStarted(session: CodingSession): boolean {
  return (session.run_status === 'failed' || session.run_status === 'interrupted')
    && session.computer_is_local !== false
    && !session.workspace_path;
}


/** Whether the last turn ended on a failure that has not been superseded by new work. */
export function turnEndedOnFailure(session: CodingSession): boolean {
  const recoverable = RECOVERABLE_RUNS.includes(session.run_status || '');
  if (session.task_mode === 'plan' && session.status === 'completed') return false;
  if (ACTIVE_RUNS.includes(session.run_status || '')) return false;
  if (isActiveStatus(session.status) || (session.status === 'ready' && !recoverable)) return false;
  return recoverable || session.status === 'failed' || session.status === 'interrupted';
}


export interface TurnFailure {
  code: string;
  recovery: FailureRecovery;
  detail: string;
  budgetScope: BudgetScope;
  budgetPeriod: BudgetPeriod;
  // A per-model budget's alias; null for a budget on every model.
  budgetModel: string | null;
  // Which plan window a window stop names ('5h', '7d'); null when unsent.
  allowanceWindow: string | null;
  // When a spent window frees up, as the gate's ISO string; null when unsent.
  resetAt: string | null;
}


/**
 * An account or model limit that stopped the last turn. It is about the next
 * send rather than the transcript, so it belongs beside the composer.
 */
export function accountFailure(
  session: CodingSession,
  latestSession: CodingEvent | undefined,
  latestError: CodingEvent | undefined,
  recovering = false,
): TurnFailure | null {
  if (recovering || session.run_status === 'recovering' || !turnEndedOnFailure(session)) return null;
  const failure = failureEvent(latestSession, latestError);
  const code = failure?.data.code;
  if (typeof code !== 'string') return null;
  const balanceOff = failure?.data.balance_use === 'off' ? BALANCE_OFF_RECOVERY[code] : undefined;
  const recovery = balanceOff || FAILURE_RECOVERY[code];
  if (!recovery) return null;
  const window = failure?.data.window;
  const resetAt = failure?.data.reset_at;
  return {
    code,
    recovery,
    detail: failureDetail(session, failure),
    budgetScope: budgetScopeOf(failure?.data.budget_scope),
    budgetPeriod: budgetPeriodOf(failure?.data.budget_period),
    budgetModel: typeof failure?.data.budget_model === 'string' && failure.data.budget_model ? failure.data.budget_model : null,
    allowanceWindow: window === '5h' || window === '7d' ? window : null,
    resetAt: typeof resetAt === 'string' && resetAt ? resetAt : null,
  };
}


function failureEvent(latestSession: CodingEvent | undefined, latestError: CodingEvent | undefined): CodingEvent | undefined {
  return latestSession?.data.status === 'failed' && typeof latestSession.data.code === 'string' ? latestSession : latestError;
}


function failureDetail(session: CodingSession, failure: CodingEvent | undefined): string {
  const technical = typeof failure?.data.detail === 'string' ? failure.data.detail : '';
  return technical || session.last_error || failure?.text || '';
}


export type NoticeTone = 'neutral' | 'warning' | 'danger';

export interface ComposerNotice {
  key: string;
  tone: NoticeTone;
  icon: 'clock' | 'warning' | 'refresh';
  title: string;
  body?: string;
  detail?: string;
  chooseModel?: boolean;
  addCredits?: boolean;
  viewBudgets?: boolean;
  billingTrigger?: BillingTrigger;
  /** Opens Billing at the "Use my balance beyond my plan" setting. */
  turnOnBalanceUse?: boolean;
  /** With turnOnBalanceUse, Add credits is offered too, under this trigger. */
  fundsTrigger?: BillingTrigger;
  /** The remote run stopped but kept its work; Reopen task restores it. */
  reopen?: boolean;
  reopening?: boolean;
  /** The task reads only until the user lets it change the folder. */
  allowWrites?: boolean;
  /** Task controls cannot change while a turn runs. */
  actionDisabled?: boolean;
  /** A decision waits further up the conversation; Show scrolls to it. */
  showDecision?: boolean;
  /** Queued follow-ups take the lip's place instead of a line of text. */
  queue?: boolean;
  /** A plan the lip may offer: the usage warning's upgrade, already allowed for this session. */
  upgradeTier?: 'plus' | 'pro';
  /** Settings > Usage, from a usage warning. */
  viewUsage?: boolean;
  dismissible?: boolean;
}


/** Only one notice shows at a time; the first present candidate wins. */
export function pickNotice(candidates: Array<ComposerNotice | null | undefined>, dismissed: ReadonlySet<string>): ComposerNotice | null {
  return candidates.find((notice): notice is ComposerNotice => !!notice && !dismissed.has(notice.key)) || null;
}


// A model id such as "gpt" can lead a title; titles still read as sentences.
function sentenceCase(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}


export function failureNotice(
  failure: TurnFailure | null,
  modelName: string,
  // Catalog label for a model alias; the alias itself when the catalog has none.
  labelFor: (id: string) => string = (id) => id,
  // The usage read shows an empty balance, so a balance-off stop needs funds too (ENG-4707).
  walletEmpty = false,
  // A member who can't add funds is asked to get an admin to, with no Add
  // credits; one who can't change the plan, to get its owner to turn on balance use.
  { asksAdmin = false, asksOwner = false }: { asksAdmin?: boolean; asksOwner?: boolean } = {},
): ComposerNotice | null {
  if (!failure) return null;
  const { recovery } = failure;
  const fundsToo = !!recovery.turnOnBalanceUse && walletEmpty;
  const member = asksAdmin && (!!recovery.addCredits || fundsToo);
  const ownerAsked = asksOwner && !!recovery.turnOnBalanceUse;
  return {
    key: `failure:${failure.code}`,
    tone: recovery.temporary ? 'warning' : 'danger',
    icon: recovery.temporary ? 'clock' : 'warning',
    title: sentenceCase(recovery.title(
      modelName || i18n.t('composerNotices.thisModel', { ns: 'code' }), failure.budgetScope, failure.budgetPeriod, failure.allowanceWindow || 'other',
    )),
    body: (member || ownerAsked) && recovery.bodyMember
      ? recovery.bodyMember(formatResetTime(failure.resetAt) || null, fundsToo && asksAdmin)
      : recovery.body(failure.budgetScope, failure.budgetModel ? labelFor(failure.budgetModel) : null, formatResetTime(failure.resetAt) || null, fundsToo),
    detail: failure.detail,
    chooseModel: !recovery.hideModelChoice,
    addCredits: member ? false : recovery.addCredits || fundsToo || undefined,
    // Add credits beside the setting reports under the stop's own trigger.
    fundsTrigger: fundsToo && !member ? failure.code as BillingTrigger : undefined,
    viewBudgets: recovery.viewBudgets,
    billingTrigger: recovery.billingTrigger,
    turnOnBalanceUse: ownerAsked ? undefined : recovery.turnOnBalanceUse,
  };
}


/**
 * A remote run that stopped with its work preserved, such as when the task
 * computer went offline. Account and model limits speak for themselves.
 */
export function recoveryNotice(
  session: CodingSession,
  latestSession: CodingEvent | undefined,
  latestError: CodingEvent | undefined,
  recovering = false,
  recreation: RecreationPlan = null,
): ComposerNotice | null {
  if (!RECOVERABLE_RUNS.includes(session.run_status || '') || isActiveStatus(session.status)) return null;
  if (taskNeverStarted(session)) {
    const notice: ComposerNotice = {
      key: 'recovery:not-started',
      tone: 'danger',
      icon: 'warning',
      title: i18n.t('composerNotices.notStarted.title', { ns: 'code' }),
    };
    if (recreation === 'loading') return notice;
    if (recreation === 'error') return { ...notice, body: i18n.t('codeView.recoveryOptionsFailed', { ns: 'code' }) };
    if (recreation) {
      return { ...notice, body: i18n.t('recovery.subtitle', { ns: 'code' }), reopen: true };
    }
    return {
      ...notice,
      body: i18n.t('composerNotices.notStarted.body', { ns: 'code' }),
      detail: failureDetail(session, failureEvent(latestSession, latestError)),
    };
  }
  if (accountFailure(session, latestSession, latestError, recovering)) return null;
  if (recovering || session.run_status === 'recovering') {
    return { key: 'recovery:reopening', tone: 'neutral', icon: 'refresh', title: i18n.t('composerNotices.reopening.title', { ns: 'code' }), body: i18n.t('composerNotices.reopening.body', { ns: 'code' }), reopen: true, reopening: true };
  }
  return {
    key: 'recovery:paused',
    tone: 'warning',
    icon: 'refresh',
    title: i18n.t('composerNotices.paused.title', { ns: 'code' }),
    body: session.computer_status === 'offline'
      ? i18n.t('composerNotices.paused.offlineBody', { ns: 'code' })
      : i18n.t('composerNotices.paused.interruptedBody', { ns: 'code' }),
    detail: failureDetail(session, failureEvent(latestSession, latestError)),
    reopen: true,
  };
}


/** The agent waits on a decision that has scrolled out of view. */
export function waitingNotice(): ComposerNotice {
  return { key: 'waiting', tone: 'neutral', icon: 'clock', title: i18n.t('composerNotices.waiting.title', { ns: 'code' }), showDecision: true };
}


export function queueNotice(session: CodingSession): ComposerNotice | null {
  return session.queued_instructions?.length ? { key: 'queue', tone: 'neutral', icon: 'clock', title: '', queue: true } : null;
}


/**
 * A task on a folder with no commit to review or undo against starts with a
 * read-only sandbox. Full access never had one, and older servers omit the flag.
 */
export function writesNotice(session: CodingSession): ComposerNotice | null {
  if (session.writes_allowed !== false || session.permission_mode === 'full_access') return null;
  return {
    key: 'writes-held',
    tone: 'warning',
    icon: 'warning',
    title: '',
    body: i18n.t('composerNotices.writesHeld.body', { ns: 'code' }),
    allowWrites: true,
    actionDisabled: isActiveStatus(session.status),
    dismissible: true,
  };
}


export function messageNotice(kind: 'error' | 'workspace', message: string): ComposerNotice | null {
  if (!message) return null;
  return kind === 'error'
    ? { key: `error:${message}`, tone: 'danger', icon: 'warning', title: '', body: message, dismissible: true }
    : { key: `workspace:${message}`, tone: 'warning', icon: 'warning', title: '', body: message, dismissible: true };
}

type ReleaseState = Pick<CodingSession, 'archived' | 'workspace_released_at' | 'workspace_kept_reason' | 'workspace_restore_error'>;

/**
 * What the task view says about a workspace put away to save disk: a failed
 * rebuild first, since it needs the user, then that it is put away, then why
 * an archived task kept its workspace. Older servers send none of these.
 */
export function releaseNotice(session: ReleaseState): ComposerNotice | null {
  if (session.workspace_restore_error) {
    return {
      key: `release-error:${session.workspace_restore_error}`,
      tone: 'danger',
      icon: 'warning',
      title: i18n.t('composerNotices.restoreError.title', { ns: 'code' }),
      body: i18n.t('composerNotices.restoreError.body', { ns: 'code', error: session.workspace_restore_error }),
      dismissible: false,
    };
  }
  if (session.workspace_released_at) {
    return {
      key: `released:${session.workspace_released_at}`,
      tone: 'warning',
      icon: 'warning',
      title: '',
      body: i18n.t('composerNotices.released.body', { ns: 'code' }),
      dismissible: true,
    };
  }
  if (session.archived && session.workspace_kept_reason) {
    return {
      key: `kept:${session.workspace_kept_reason}`,
      tone: 'warning',
      icon: 'warning',
      title: '',
      body: i18n.t('composerNotices.kept.body', { ns: 'code', reason: session.workspace_kept_reason }),
      dismissible: true,
    };
  }
  return null;
}


/** A warning from the chat composer's usage rule (`deriveComposerWarning`). */
export interface UsageWarning {
  kind: string;
  tone?: string;
  title: string;
  body?: string;
  dismissKey?: string;
  actions?: Array<{ key: string; tier?: string | null }>;
}

const WAIT_KINDS = new Set(['free_used', 'window_on_wallet', 'window_exhausted', 'window_low']);

/**
 * The composer's usage warning as a lip line, said before a Code task stops
 * and by the same rule and copy as the chat composer's banner. `canUpgrade`
 * says whether this session may buy the plan a warning offers; an upgrade it
 * may not buy is left out.
 */
export function usageNotice(
  warning: UsageWarning | null | undefined,
  canUpgrade: (tier: string) => boolean = () => false,
): ComposerNotice | null {
  if (!warning) return null;
  const keys = new Set((warning.actions || []).map((action) => action.key));
  const offered = (warning.actions || []).find((action) => action.key === 'upgrade' && action.tier && canUpgrade(action.tier));
  return {
    key: `usage:${warning.dismissKey ?? warning.kind}`,
    tone: warning.tone === 'danger' ? 'danger' : warning.tone === 'warning' ? 'warning' : 'neutral',
    icon: WAIT_KINDS.has(warning.kind) ? 'clock' : 'warning',
    title: warning.title,
    body: warning.body || undefined,
    addCredits: keys.has('addFunds') || undefined,
    billingTrigger: keys.has('addFunds') ? 'usage_notice' : keys.has('turnOnBalanceUse') ? 'balance_use_off' : undefined,
    turnOnBalanceUse: keys.has('turnOnBalanceUse') || undefined,
    upgradeTier: offered ? (offered.tier as 'plus' | 'pro') : undefined,
    viewUsage: keys.has('viewUsage') || undefined,
    dismissible: true,
  };
}
