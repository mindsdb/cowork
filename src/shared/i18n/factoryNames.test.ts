import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SUPPORTED_LOCALES, type SupportedLocale } from './locales';

/* One name for each agent, approval and state across Factory: the words its
   naming table retired stay out of every Factory catalog and Settings'
   Factory section, in every locale,
   so a string that brings one back, English left in a translation included,
   fails here. Each locale also keeps out its own old words for those names,
   so a rename done in English alone fails too. */

const FACTORY_NAMESPACES = ['factory', 'factoryAgents', 'factoryInbox', 'factoryLibrary', 'factorySkills'] as const;

const RETIRED: readonly RegExp[] = [
  /\bRerun\b/,
  /\bStart again\b/i,
  /\bYour sign-off\b/,
  /\bstart(s|ed|ing)? (new )?work\b(?! item)/i,
  /\bStart box\b/i,
  /\b(your|the) go\b/i,
  /\bRight panel\b/i,
  /\bSide panel\b/i,
  /\bShow details\b/i,
  /\bSplit to the right\b/i,
  /\bwait(s|ing)? (on|for) you\b/i,
  /\bwait(s|ing)? to trust\b/i,
  /\bStop now\b/,
  /\bForce stop\b/i,
  /\bStopping…/,
  /\b(Start|Revise) plan\b/,
];

/* What the retired names read in each locale before the rename: the step and
   ask kind "Your sign-off", the trust step's "Start again", the action
   "Start work", in the forms a button and a sentence give it, the "Start
   box", its name left in English included, and "your go", and the buttons
   "Stop now" and "Force stop" with the line "Stopping…", which Pause and Stop
   replaced, and the first agent's name "Plan". Only words no current string uses for another meaning are here,
   which leaves out each locale's plain verb for starting again, and a
   sentence that says an agent stops now where the button read the same. */
const RETIRED_TRANSLATIONS: Readonly<Record<SupportedLocale, readonly RegExp[]>> = {
  en: [],
  es: [/^Tu aprobación$/, /Volver a iniciar/, /[Ii]nicia de nuevo/, /\b(inici|empez|empiez|comenz|comienz)\w* (a |el |un )?trabaj/i,
    /cuadro (de inicio|Start)/i, /autorización/, /\b(te (está )?espera(n|ndo)?|espera(n|ndo)? por ti|esperándote)(?!\p{L})/iu,
    /\bDetener ahora\b/, /\bForzar (la )?detención/i, /\bDeteniendo…/, /Planificación/, /^(Iniciar|Corregir) planificación/],
  'pt-BR': [/^Sua aprovação$/, /[Ii]nicie (de novo|novamente)/, /\b(inici|começ|comec)\w* (a |o |um )?(novo )?trabalh/i,
    /caixa (de início|Start)/i, /autorização/, /\b(aguarda(m|ndo)?|espera(m|ndo)? por) você/i,
    /\bParar agora\b/, /\bForçar (a )?parada\b/i, /\bParando…/, /Planejamento/, /^(Iniciar|Refazer) planejamento/],
  de: [/^Ihre Freigabe$/, /Erneut starten/, /[Ss]tarten Sie (dann )?erneut/, /(?<!\p{L})Arbeit (zu )?(starten|beginnen)/u, /mit der Arbeit (zu )?beginnen/,
    /Start-?(dialog|feld|box)/i, /Freigabe (des|für den|für seinen) Scope/, /\bwart(et|en) (weiterhin |weiter |noch )?auf (Sie|dich)\b/i,
    /\bJetzt stoppen\b/, /\bStopp erzwingen\b/, /\bWird gestoppt…/, /Planung/],
  fr: [/^(Votre|Ta) validation$/, /[Dd]émarrez de nouveau/, /\b(démarr|commenc|lanc)\w* (à |le |un )?travail(?!ler)/i,
    /zone (de démarrage|Start)/i, /votre accord/, /accord sur (le|son) plan/, /\bvous attend(ent)?\b/i, /en attente de vous\b/i,
    /Arrêter maintenant/, /Forcer l[’']arrêt/i, /Arrêt en cours…/, /^Planification$/, /«\sPlanification\s»/],
  it: [/^La tua approvazione$/, /[Aa]vvia di nuovo/, /\b(avvi|inizi|cominci)\w* (a |il |un )?(nuovo )?lavor/i,
    /(finestra|riquadro) (di avvio|Start)/i, /via libera/, /tua conferma/, /\bti (sta )?aspetta(no|ndo)?\b/i, /\baspetta te\b/i, /in attesa di te\b/i,
    /^Interrompi( tutti)?$/, /\bInterrompi ora\b/, /\bForza (l[’'])?interruzione\b/i, /\bInterruzione in corso…/, /Pianificazione/, /^(Avvia|Rivedi) pianificazione/],
  ja: [/^あなたの承認$/, /もう一度開始すると/, /作業(を)?(開始|始め)/, /(開始|スタート|Start) ?ボックス/, /あなたの許可/, /あなたの対応待ち/, /あなた(の対応|の判断)?を待/, /(?<!あなたの)応答を待っています/,
    /^今すぐ停止$/, /「今すぐ停止」/, /強制停止/, /(?<!一時)停止中…/, /「計画」/, /^計画(を開始|をやり直す)$/],
  ko: [/^(사용자|내) 승인$/, /작업(을)? 시작/, /(시작|Start) ?상자/, /(내 응답|사용자 확인) 대기/, /(사용자를|(?<!사용자의 )응답을|사용자의 결정을) 기다/,
    /^지금 중지$/, /지금 중지[’'”]?를/, /강제 중지/, /(?<!일시 )중지 중…/, /기획/],
  'zh-CN': [/^你的(确认|签核)$/, /重新开始/, /开始(新)?工作(?!项)/, /开始处理/, /(启动|“开始”|Start) ?框/, /你同意/, /等待?你(处理|回应)/,
    /^立即停止$/, /“立即停止”/, /强制停止/, /正在停止…/, /“规划”/, /^(开始|修改)?规划$/],
};

/* The strings where "Plan" is no agent: a writer's plan ask, a Library page of
   kind Plan, and a subscription plan. */
const OTHER_PLANS = [
  'factory:asks.details.plan', 'factory:asks.kinds.plan_review', 'factory:asks.states.planRevised', 'factoryLibrary:kind.plans',
  'settings:probe.planLimit', 'settings:probe.planLimitFunds',
];

type Catalog = { [key: string]: string | Catalog };

function catalog(locale: string, namespace: string): Catalog {
  return JSON.parse(readFileSync(join(__dirname, 'locales', locale, `${namespace}.json`), 'utf8')) as Catalog;
}

function strings(node: Catalog, prefix = ''): [string, string][] {
  return Object.entries(node).flatMap(([key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    return typeof value === 'string' ? [[path, value] as [string, string]] : strings(value, path);
  });
}

function value(node: Catalog, path: string): string {
  const found = path.split('.').reduce<string | Catalog | undefined>(
    (at, key) => (at && typeof at === 'object' ? at[key] : undefined), node);
  if (typeof found !== 'string') throw new Error(`no string at ${path}`);
  return found;
}

describe('Factory names', () => {
  it('names the way from a new work item to its first agent as the boards do', () => {
    const factory = catalog('en', 'factory');
    const inbox = catalog('en', 'factoryInbox');
    expect(value(factory, 'startBox.title')).toBe('New work item');
    expect(value(factory, 'startBox.create')).toBe('Create');
    expect(value(factory, 'startBox.start')).toBe('Start');
    expect(value(factory, 'capture.addAndOpen')).toBe('Add and open');
    expect(value(inbox, 'agents.start_work')).toBe('Scope');
    // The to-do has no key of its own for Start.
    expect(inbox.keys).not.toHaveProperty('startTodo');
  });

  it.each(SUPPORTED_LOCALES)('%s: no Factory string uses a retired word', locale => {
    const settings = catalog(locale, 'settings').factoryWork;
    if (typeof settings !== 'object') throw new Error('no settings:factoryWork');
    const scanned: [string, Catalog][] = [
      ...FACTORY_NAMESPACES.map(namespace => [`${namespace}:`, catalog(locale, namespace)] as [string, Catalog]),
      ['settings:factoryWork.', settings],
    ];
    const retired = [...RETIRED, ...RETIRED_TRANSLATIONS[locale]];
    const hits = scanned.flatMap(([prefix, node]) => strings(node)
      .filter(([, text]) => retired.some(word => word.test(text)))
      .map(([key, text]) => `${prefix}${key} = ${text}`));
    expect(hits).toEqual([]);
  });

  it('names the first agent Scope, and only a plan "Plan"', () => {
    const named = [...FACTORY_NAMESPACES, 'library', 'settings'].flatMap(namespace => strings(catalog('en', namespace))
      .filter(([, text]) => /\bPlan\b(?! mode)/.test(text))
      .map(([key]) => `${namespace}:${key}`));
    expect(named.sort()).toEqual([...OTHER_PLANS].sort());
    const inbox = catalog('en', 'factoryInbox');
    expect(value(inbox, 'steps.plan')).toBe('Build plan');
    expect(value(catalog('en', 'factory'), 'asks.plan.approveBuild')).toBe('Approve build plan');
  });

  it.each(SUPPORTED_LOCALES)('%s: each name differs from the name it could be taken for', locale => {
    const factory = catalog(locale, 'factory');
    const inbox = catalog(locale, 'factoryInbox');
    // The first agent's name, apart from the page that creates a work item.
    expect(value(inbox, 'agents.start_work')).not.toBe(value(factory, 'startBox.title'));
    // Build's step, apart from the first agent, and no plan step spelled with the agent's word.
    expect(value(inbox, 'steps.plan')).not.toBe(value(inbox, 'agents.start_work'));
    for (const step of ['steps.plan', 'steps.fix_plan']) {
      expect(value(inbox, step)).not.toContain(value(inbox, 'agents.start_work'));
    }
    // History's answer to a plan, apart from its answer to finished work.
    expect(value(factory, 'history.answers.plan_accepted')).not.toBe(value(factory, 'history.answers.sign_off'));
    // An agent's Pause and Stop, and the words its chip reads while it pauses, once it paused and once it stopped.
    const agents = catalog(locale, 'factoryAgents');
    expect(value(agents, 'row.pause')).not.toBe(value(agents, 'row.stop'));
    const words = [value(inbox, 'agentStates.pausing'), value(inbox, 'agentStates.paused'), value(inbox, 'workStates.stopped')];
    expect(new Set(words).size).toBe(words.length);
  });

  it.each(SUPPORTED_LOCALES)('%s: one thing reads one name wherever it shows', locale => {
    const factory = catalog(locale, 'factory');
    const inbox = catalog(locale, 'factoryInbox');
    // The page for a new work item, on its tab, on the keys sheet and on the tray's button, which opens it.
    expect(value(inbox, 'keys.newWorkItem')).toBe(value(factory, 'startBox.title'));
    expect(value(catalog(locale, 'factoryLibrary'), 'trayDelivery.start')).toBe(value(factory, 'startBox.title'));
    // The first agent, on its card and page and as a writer in the Library.
    expect(value(catalog(locale, 'factoryLibrary'), 'writers.start_work')).toBe(value(inbox, 'agents.start_work'));
    // A finished stage or agent and a finished work item, and a wait on the user, wherever each shows.
    expect(value(inbox, 'workStates.done')).toBe(value(inbox, 'state.done'));
    expect(value(factory, 'asks.autoTag.waits')).toBe(value(inbox, 'workStates.needs_you'));
    // Stop, on an agent's row and where its line offers it, with Ctrl+C included.
    const stop = value(catalog(locale, 'factoryAgents'), 'row.stop');
    expect(value(factory, 'stop.actions.stop_now')).toBe(stop);
    expect(value(factory, 'stop.actions.force_stop')).toBe(stop);
    // The sentences that send the user to Pause or Stop name the button.
    const pause = value(catalog(locale, 'factoryAgents'), 'row.pause');
    for (const key of ['end.keepsGoing', 'end.runsAgain']) expect(value(catalog(locale, 'factoryAgents'), key)).toContain(pause);
    expect(value(factory, 'agent.chatView.lines.wrapUp')).toContain(pause);
    expect(value(factory, 'stop.lines.stop_wrap_up_typed_not_sent')).toContain(stop);
    // Review's and Debug's plan step.
    expect(value(inbox, 'steps.plan_fix')).toBe(value(inbox, 'steps.fix_plan'));
    // The tray's closed-work-item line names a work item, not a task.
    const library = catalog(locale, 'factoryLibrary');
    for (const group of ['reopenOff', 'reopenOffAlone']) {
      expect(value(library, `traySent.${group}.work_item_closed`).toLocaleLowerCase(locale))
        .toContain(value(library, 'workItem').toLocaleLowerCase(locale));
    }
    const harness = value(catalog(locale, 'factoryAgents'), 'filters.harness').toLocaleLowerCase(locale);
    for (const key of ['trayDelivery.harnessMissing', 'traySent.reopenOff.harness_missing', 'traySent.reopenOffAlone.harness_missing']) {
      expect(value(library, key).toLocaleLowerCase(locale)).toContain(harness);
    }
  });
});
