import { describe, it, expect, beforeEach } from 'vitest';
import {
  captureConsoleHandoff, takeConsoleHandoff, peekConsoleHandoff, markConsoleHandoffRecorded,
  findSample, sampleId, isUntouchedSample, siteArrivalOpens, siteArrivalProps,
  parseAccountEntry, holdAccountEntry, takeAccountEntry, __resetAccountEntriesForTests,
} from './consoleHandoff';
import { noteAccountVisit, firstVisitRecorded, __resetAccountVisitForTests } from './accountVisit';
import { captureSignupWelcome, takeSignupWelcome } from './signupWelcome';
import { OWN_WORK_MODE } from '../components/taskmodes/taskModes';

const at = (search, pathname = '/') => ({ search, pathname, hash: '' });

beforeEach(() => {
  window.sessionStorage.clear();
  window.history.replaceState(null, '', '/');
});

describe('console handoff', () => {
  // The console links to these ids, from Home and from the Gallery's use cases
  // and features. Renaming a label changes its id and breaks that link, which
  // opens an empty composer.
  it.each([
    ['games', 'classic-snake-game', 'Classic snake game'],
    ['games', 'celestial-merge-2048', 'Celestial merge 2048'],
    ['visualization', 'track-monthly-kpis-across-departments', 'Track monthly KPIs across departments'],
    ['apps', 'build-a-quote-or-invoice-generator', 'Build a quote or invoice generator'],
    ['apps', 'build-study-planning-and-progress-tool', 'Build study planning and progress tool'],
    ['website', 'build-a-landing-page-for-a-product-launch', 'Build a landing page for a product launch'],
    ['spreadsheet', 'clean-up-my-spreadsheet-and-chart-it', 'Clean up my spreadsheet and chart it'],
    ['spreadsheet', 'compile-a-north-america-ai-conference-calendar', 'Compile a North America AI conference calendar'],
    ['wide-research', 'summarize-a-document-and-draft-my-reply', 'Summarize a document and draft my reply'],
    ['website', 'build-a-project-status-page', 'Build a project status page'],
    ['website', 'build-a-team-offsite-invitation-page', 'Build a team offsite invitation page'],
    ['website', 'build-a-feature-announcement-page', 'Build a feature announcement page'],
    ['wide-research', 'research-a-prospect-and-draft-outreach', 'Research a prospect and draft outreach'],
    ['spreadsheet', 'pull-key-terms-out-of-a-contract', 'Pull key terms out of a contract'],
    ['wide-research', 'coach-me-on-a-deal-from-a-call-transcript', 'Coach me on a deal from a call transcript'],
    ['wide-research', 'turn-meeting-notes-into-action-items', 'Turn meeting notes into action items'],
    ['visualization', 'build-a-project-rollout-timeline', 'Build a project rollout timeline'],
    ['visualization', 'map-a-process-as-a-diagram', 'Map a process as a diagram'],
    ['slides', 'turn-a-report-into-a-presentation', 'Turn a report into a presentation'],
    ['reports', 'a-report-that-updates-itself', 'A report that updates itself'],
    ['reports', 'find-out-why-sales-fell', 'Find out why sales fell'],
    ['email', 'find-new-leads-and-write-the-first-email', 'Find new leads and write the first email'],
    ['email', 'write-a-product-launch-in-four-emails', 'Write a product launch in four emails'],
    ['email', 'find-the-emails-nobody-answered', 'Find the emails nobody answered'],
    ['spreadsheet', 'turn-a-bank-statement-into-a-spreadsheet', 'Turn a bank statement into a spreadsheet'],
    ['wide-research', 'map-a-competitor-s-go-to-market', "Map a competitor's go-to-market"],
    ['wide-research', 'make-a-study-guide-from-course-material', 'Make a study guide from course material'],
    ['wide-research', 'build-a-ranked-lead-list', 'Build a ranked lead list'],
  ])('resolves %s/%s, which the console links to', (mode, id, label) => {
    expect(findSample(mode, id)?.sample.label).toBe(label);
  });

  // The console's Gallery shows each sample's prompt as a copy of this text,
  // and Make your own sends what Cowork holds. Editing a prompt here without
  // the console's copy shows people one prompt and sends another.
  it.each([
    ["games", "celestial-merge-2048", "Make a sliding number merge puzzle on a 4x4 grid: swipe to slide all tiles in one direction, matching tiles merge into their sum, and the goal is to reach the highest tile before the board fills up. Style the tiles as celestial bodies that evolve from asteroids to moons, planets, and blazing suns as they merge, set against a starry night sky."],
    ["games", "classic-snake-game", "Make a classic snake game: the snake moves around a grid eating food, grows longer with each bite, and dies if it hits a wall or its own body. Style it as a koi fish gliding through a tranquil Japanese zen garden viewed from above, leaving a gentle ripple trail on the water."],
    ["apps", "build-a-quote-or-invoice-generator", "Build a single-page quote and invoice generator for my business: company details at the top, line items with quantity and price, automatic totals and tax, and a clean printable layout."],
    ["visualization", "track-monthly-kpis-across-departments", "Build a KPI dashboard with monthly metrics for sales, marketing, product, and support, with trend charts. Use sample data I can replace."],
    ["website", "build-a-landing-page-for-a-product-launch", "Build a landing page for an upcoming product launch, with a hero section, feature highlights, testimonials, an FAQ, and an email signup form."],
    ["apps", "build-study-planning-and-progress-tool", "Design a study planning tool for setting learning goals, breaking them into tasks, and tracking progress."],
    ["spreadsheet", "clean-up-my-spreadsheet-and-chart-it", "I'm going to attach a spreadsheet or CSV. Clean it up (duplicates, blanks, odd dates), tell me what you changed, and chart the main trend."],
    ["wide-research", "summarize-a-document-and-draft-my-reply", "I'm going to attach a document. Summarize it, list what I need to do, and draft a reply I can send."],
    ["spreadsheet", "compile-a-north-america-ai-conference-calendar", "Help me collect upcoming AI industry conferences in North America for the rest of the year and compile them into a calendar."],
    ["wide-research", "research-a-prospect-and-draft-outreach", "Fernhill Freight is a made-up company for this example: a 900-person regional trucking and warehousing business in the US Midwest that is growing an e-commerce fulfillment line. Research what companies like it are dealing with right now, then write a one-page brief for a first conversation with their Head of Revenue Operations: what the company does, what is happening in its industry, likely priorities for this person, and two angles for a conversation. Then draft a short, personalized first email."],
    ["spreadsheet", "pull-key-terms-out-of-a-contract", "Write a realistic sample vendor services contract, then extract its key terms into a table: parties, start and end dates, renewal and notice period, payment terms, liability cap, termination rights. Flag anything unusual or one-sided. Afterwards I'll attach my own contract for the same treatment."],
    ["wide-research", "coach-me-on-a-deal-from-a-call-transcript", "Write a realistic sample sales call transcript (about a page, with speaker turns), then score the deal on budget, authority, need and timing with a quote as evidence for each, list the risks and open questions, suggest next steps, and draft the follow-up email. Afterwards I'll paste a real transcript."],
    ["wide-research", "turn-meeting-notes-into-action-items", "I'm going to paste a meeting transcript or rough notes (if I don't, use a realistic sample). Pull out decisions, action items with owners and due dates, and open questions, then draft a short recap email I can send to attendees."],
    ["visualization", "build-a-project-rollout-timeline", "Build a project rollout timeline as a swimlane Gantt chart grouped by phase, with an owner color per team and a status column. Clicking an item opens its details. Use a sample 12-week project I can replace with mine."],
    ["visualization", "map-a-process-as-a-diagram", "Build a left-to-right process diagram with two swimlanes (a person and an AI agent), steps, diamond checkpoints between steps, and details on hover. Draw every arrow from the actual positions of the shapes it connects, so each arrow starts and ends on a shape. Use a sample process I can replace with mine."],
    ["website", "build-a-project-status-page", "Build a web page with a status update for a website redesign: five milestones with owners and dates, a progress bar at 60%, and a short risks section."],
    ["website", "build-a-team-offsite-invitation-page", "Build a web page inviting the team to an offsite on Friday 4 December in Lisbon, with the agenda, travel notes and a packing list."],
    ["website", "build-a-feature-announcement-page", "Build a web page announcing a new 'shared calendars' feature, with a headline, three benefits and a short FAQ."],
    ["slides", "turn-a-report-into-a-presentation", "Write a realistic sample four-page project report, then turn it into a 10-slide presentation for a 10-minute talk, with a consistent color theme, speaker notes, and a time per slide. Afterwards I'll attach my own document."],
    ["reports", "a-report-that-updates-itself", "Build a one-page report on how the euro moved against the dollar, pound and yen over the last 12 months, from the European Central Bank's public rates. Lead with the main finding as the headline, then three large numbers with the change for each, then one chart comparing all three as % change since the start. Show when it was last updated."],
    ["reports", "find-out-why-sales-fell", "Create a realistic sample of 200 online store orders with a few problems in it, like duplicate orders and missing values. Check the data first and tell me what you fixed. Then find which region's sales fell most from one month to the next and why, and show the answer as a one-page report with a chart."],
    ["email", "find-new-leads-and-write-the-first-email", "Find three companies in the United States that announced a new warehouse or distribution center in the last 60 days, from public news. I sell Dockline, a made-up tool that books truck appointments at loading docks so drivers don't queue. For each company, say what was announced and on what date, link to the source, and write a first email under 90 words to its head of operations. Open with the news, say in one sentence what Dockline does and why it fits, and end with one easy question. Check every date against today. Start each with \"Hi there,\". Don't name or guess any person or email address, and leave out anything you can't find a source for. Make it a web page with the newest first and each email ready to copy. Don't send anything."],
    ["email", "write-a-product-launch-in-four-emails", "Write a four-email launch sequence for a made-up product: Morning Post, a coffee subscription. A bag of fresh beans arrives every month for $18, people can skip or pause any month, and the first bag is half price until the end of launch week. The readers signed up for news about it and haven't bought yet. Give each email one job: announce it, show how skipping works, answer the three questions people will ask, and remind them before the offer ends. Write each one out in full, in short paragraphs, under 120 words, plain and specific, with a greeting, a sign-off and one clear thing to click. Read them through once and fix any repeated or missing words. For each, give two subject lines, say which to test first and why, and the day to send it. Show it as a one-page preview where each email looks the way it would in an inbox and can be copied. Don't send anything."],
    ["email", "find-the-emails-nobody-answered", "Create a realistic sample of 12 sales email threads from the last three weeks, with made-up people and companies: some answered, some still moving, and five where I wrote last and have heard nothing for five days or more. Find those five, put the most urgent first, and say in one line why each matters. Then write a short follow-up for each that picks up something said in its own thread and asks for one thing. List the threads you left alone and why. Write each follow-up out in full, as an email with a greeting and a sign-off. Make it a simple web page, laid out like a short document: one section for each follow-up with its reason above it and a button to copy it, then the threads left alone as a plain list. Don't send anything."],
    ["spreadsheet", "turn-a-bank-statement-into-a-spreadsheet", "Create a realistic sample one-month bank statement, then convert it into an Excel workbook with one transaction per row (date, description, money in, money out, running balance). Check that the totals match the statement and list anything that doesn't reconcile. Afterwards I'll attach my real statement."],
    ["wide-research", "map-a-competitor-s-go-to-market", "Build a one-page competitor snapshot of Clay from public sources: what it sells and to whom, its top three competitors and how it positions against each, and the signals that someone is ready to buy. Cite a source for each part and save it as a Word document. Then tell me where a newer competitor could win against Clay and where Clay is hard to beat. Afterwards I'll describe my company so you can compare us."],
    ["wide-research", "make-a-study-guide-from-course-material", "Write a realistic sample set of lecture notes on the basics of contract law, then turn them into a study guide: key concepts, definitions in the exact wording from the notes, a glossary, and a 10-question practice quiz with answers. Save it as a document. Afterwards I'll attach my own slides."],
    ["wide-research", "build-a-ranked-lead-list", "Find 15 mid-sized companies in Germany that make industrial machinery and could need 3D-printed prototypes. Return a ranked spreadsheet with company, what they make, size, a fit score from 0 to 100, why they fit, and a source link. Don't invent contact details."],
  ])('keeps %s/%s word for word as the console Gallery shows it', (mode, id, prompt) => {
    expect(findSample(mode, id)?.sample.prompt).toBe(prompt);
  });

  it('keeps the console placement it knows, so the task can be credited to it', () => {
    window.history.replaceState(null, '', '/?from=console&mode=games&sample=celestial-merge-2048&placement=gallery');
    captureConsoleHandoff(at('?from=console&mode=games&sample=celestial-merge-2048&placement=gallery'));

    expect(window.location.search).toBe('');
    expect(takeConsoleHandoff()).toMatchObject({ entrySource: 'console', placement: 'gallery' });
  });

  // The console's landing after a fresh web sign-in carries no example, only
  // the placement, and must reach Home as that landing, not as an unknown link.
  it('keeps the sign-in landing the console sends with no example', () => {
    window.history.replaceState(null, '', '/?from=console&placement=sign-in');
    captureConsoleHandoff(at('?from=console&placement=sign-in'));

    expect(window.location.search).toBe('');
    expect(takeConsoleHandoff()).toEqual({
      entrySource: 'console', mode: null, sample: null, start: null, placement: 'sign-in', recorded: false,
    });
  });

  it('lets Home read a handoff without taking it, and note its arrival as recorded', () => {
    captureConsoleHandoff(at('?from=console&placement=sign-in'));

    expect(peekConsoleHandoff()).toMatchObject({ placement: 'sign-in', recorded: false });
    markConsoleHandoffRecorded();
    expect(peekConsoleHandoff()).toMatchObject({ placement: 'sign-in', recorded: true });
    // Still there to apply, once.
    expect(takeConsoleHandoff()).toMatchObject({ placement: 'sign-in', recorded: true });
    expect(takeConsoleHandoff()).toBeNull();
  });

  it('marks nothing when no handoff is waiting', () => {
    markConsoleHandoffRecorded();
    expect(window.sessionStorage.getItem('anton.consoleHandoff')).toBeNull();
  });

  it('drops a placement it does not know instead of storing it', () => {
    captureConsoleHandoff(at('?from=console&mode=games&sample=classic-snake-game&placement=<script>'));
    expect(window.sessionStorage.getItem('anton.consoleHandoff')).not.toContain('script');
    expect(takeConsoleHandoff().placement).toBeNull();
  });

  it('survives the login round trip: captured before the redirect, taken after it', () => {
    window.history.replaceState(null, '', '/?from=console&mode=games&sample=classic-snake-game');
    captureConsoleHandoff(at('?from=console&mode=games&sample=classic-snake-game'));
    // Keycloak returns to the bare pathname; capture on that load must not erase the stash.
    captureConsoleHandoff(at(''));

    const handoff = takeConsoleHandoff();
    expect(handoff.entrySource).toBe('console');
    expect(handoff.mode.id).toBe('games');
    expect(sampleId(handoff.sample.label)).toBe('classic-snake-game');
  });

  it('applies once', () => {
    captureConsoleHandoff(at('?from=console&mode=games&sample=classic-snake-game'));
    expect(takeConsoleHandoff()).not.toBeNull();
    expect(takeConsoleHandoff()).toBeNull();
  });

  it('strips its params from the address bar and keeps any others', () => {
    window.history.replaceState(null, '', '/?from=console&mode=games&sample=classic-snake-game&ci=1');
    captureConsoleHandoff(at('?from=console&mode=games&sample=classic-snake-game&ci=1'));
    expect(window.location.search).toBe('?ci=1');
  });

  it('degrades an unknown sample to an empty composer instead of storing it', () => {
    captureConsoleHandoff(at('?from=console&mode=games&sample=<script>'));
    expect(window.sessionStorage.getItem('anton.consoleHandoff')).not.toContain('script');
    expect(takeConsoleHandoff()).toEqual({ entrySource: 'console', mode: null, sample: null, start: null, placement: null, recorded: false });
  });

  it('carries the own-work start, which names the first onboarding step and no text', () => {
    captureConsoleHandoff(at('?from=console&start=own-work'));
    expect(takeConsoleHandoff()).toEqual({ entrySource: 'console', mode: null, sample: null, start: 'own-work', placement: null, recorded: false });
  });

  it('drops a start it does not know instead of storing it', () => {
    captureConsoleHandoff(at('?from=console&start=<script>'));
    expect(window.sessionStorage.getItem('anton.consoleHandoff')).not.toContain('script');
    expect(takeConsoleHandoff().start).toBeNull();
  });

  it('prefers a sample over a start when a link names both', () => {
    captureConsoleHandoff(at('?from=console&mode=games&sample=classic-snake-game&start=own-work'));
    const handoff = takeConsoleHandoff();
    expect(sampleId(handoff.sample.label)).toBe('classic-snake-game');
    expect(handoff.start).toBeNull();
  });

  it('strips the start param from the address bar too', () => {
    window.history.replaceState(null, '', '/?from=console&start=own-work&ci=1');
    captureConsoleHandoff(at('?from=console&start=own-work&ci=1'));
    expect(window.location.search).toBe('?ci=1');
  });

  it('reads a handoff stored without a start, as older tabs wrote it', () => {
    window.sessionStorage.setItem('anton.consoleHandoff', JSON.stringify({
      entrySource: 'console', modeId: null, sampleId: null, at: Date.now(),
    }));
    expect(takeConsoleHandoff()).toEqual({ entrySource: 'console', mode: null, sample: null, start: null, placement: null, recorded: false });
  });

  it('ignores links that are not from the console', () => {
    captureConsoleHandoff(at('?mode=games&sample=classic-snake-game'));
    expect(takeConsoleHandoff()).toBeNull();
  });

  it('expires a handoff abandoned mid-login', () => {
    captureConsoleHandoff(at('?from=console&mode=games&sample=classic-snake-game'));
    expect(takeConsoleHandoff(window.sessionStorage, Date.now() + 11 * 60 * 1000)).toBeNull();
  });

  it('treats a job the own-work mode placed as the app\'s text, and anything added as the person\'s', () => {
    const job = OWN_WORK_MODE.samples[0].prompt;
    expect(isUntouchedSample(job)).toBe(true);
    expect(isUntouchedSample(`${job} Also my notes.`)).toBe(false);
  });

  it('counts the own-work prompt earlier builds placed as app text, since drafts outlive builds', () => {
    const retired = 'I\'d like to start with something real from my work. Ask me one question about what I\'m working on, and give me two or three small examples to jump-start it, like a report to update, a spreadsheet to clean, or a thread to answer. Tell me I can attach a file, paste notes or a link, or connect Gmail, and say you\'ll take the first step once I answer.';
    expect(isUntouchedSample(retired)).toBe(true);
    expect(isUntouchedSample(`${retired} My notes.`)).toBe(false);
  });
});

// The website's sign-up buttons send what the visitor came for.
describe('website handoff', () => {
  const FULL = '?from=site&usecase=slides&start=make&landing=slides-maker&campaign=pres_q4.v2&content=ad~7';
  const land = (search) => {
    window.history.replaceState(null, '', `/${search}`);
    captureConsoleHandoff();
  };

  it('keeps the use case, start, landing page, campaign and content, and clears them from the address bar', () => {
    land(FULL);
    expect(window.location.search).toBe('');
    const handoff = takeConsoleHandoff();
    expect(handoff).toMatchObject({
      entrySource: 'site', sample: null, start: 'make', placement: null,
      landing: 'slides-maker', campaign: 'pres_q4.v2', content: 'ad~7', recorded: false,
    });
    expect(handoff.mode.id).toBe('slides');
  });

  it('leaves the sign-in code and state Keycloak added, and any other param', () => {
    land(`${FULL}&code=abc&state=xyz&ci=1`);
    expect(new URLSearchParams(window.location.search).toString()).toBe('code=abc&state=xyz&ci=1');
    expect(takeConsoleHandoff().mode.id).toBe('slides');
  });

  it('keeps a link that names only the use case', () => {
    land('?from=site&usecase=slides');
    expect(takeConsoleHandoff()).toMatchObject({
      entrySource: 'site', start: null, landing: null, campaign: null, content: null,
    });
  });

  it.each([
    ['slides', 'improve'], ['slides', 'document'],
    ['reports', 'analyze'], ['reports', 'automate'], ['reports', 'dashboard'],
    ['email', 'prospecting'], ['email', 'marketing'], ['email', 'follow-ups'],
  ])('keeps the %s %s start', (usecase, start) => {
    land(`?from=site&usecase=${usecase}&start=${start}`);
    expect(takeConsoleHandoff()).toMatchObject({ mode: { id: usecase }, start });
  });

  it.each([
    ['start', 'own-work'],
    ['start', 'MAKE'],
    ['landing', '../../etc'],
    ['landing', '<script>alert(1)</script>'],
    ['campaign', 'a'.repeat(65)],
    ['campaign', 'spring sale'],
    ['content', 'añadir'],
    ['content', ''],
  ])('drops a %s of %j and keeps the rest', (key, value) => {
    const params = new URLSearchParams('from=site&usecase=slides&start=make&landing=l&campaign=c&content=x');
    params.set(key, value);
    land(`?${params}`);
    expect(window.sessionStorage.getItem('anton.consoleHandoff')).not.toContain(value || '"content":""');
    const handoff = takeConsoleHandoff();
    expect(handoff[key]).toBeNull();
    expect(handoff.mode.id).toBe('slides');
    const kept = { start: 'make', landing: 'l', campaign: 'c', content: 'x' };
    delete kept[key];
    expect(handoff).toMatchObject(kept);
  });

  it('keeps a slug of exactly 64 characters', () => {
    land(`?from=site&usecase=slides&campaign=${'a'.repeat(64)}`);
    expect(takeConsoleHandoff().campaign).toBe('a'.repeat(64));
  });

  it.each(['unknown', 'own-work', 'examples', '', '<script>'])(
    'ignores the whole link for a use case of %j, and still clears it from the address bar',
    (usecase) => {
      land(`?from=site&usecase=${encodeURIComponent(usecase)}&start=make&campaign=c`);
      expect(window.location.search).toBe('');
      expect(window.sessionStorage.getItem('anton.consoleHandoff')).toBeNull();
      expect(takeConsoleHandoff()).toBeNull();
    },
  );

  it('ignores a link with no use case', () => {
    land('?from=site&start=make');
    expect(takeConsoleHandoff()).toBeNull();
  });

  it('lets an ignored link replace one still waiting, so the latest link decides', () => {
    land(FULL);
    land('?from=site&usecase=nope');
    expect(takeConsoleHandoff()).toBeNull();
  });

  it('survives the login round trip and applies once', () => {
    land(FULL);
    // Keycloak returns to the bare pathname.
    land('');
    expect(takeConsoleHandoff().mode.id).toBe('slides');
    expect(takeConsoleHandoff()).toBeNull();
  });

  it('expires a link abandoned mid-login', () => {
    land(FULL);
    expect(takeConsoleHandoff(window.sessionStorage, Date.now() + 11 * 60 * 1000)).toBeNull();
  });

  it('checks the stored values again when it reads them', () => {
    window.sessionStorage.setItem('anton.consoleHandoff', JSON.stringify({
      entrySource: 'site', modeId: 'slides', start: 'delete', landing: '<b>', campaign: 'ok', content: 7, at: Date.now(),
    }));
    expect(takeConsoleHandoff()).toMatchObject({ start: null, landing: null, campaign: 'ok', content: null });
    window.sessionStorage.setItem('anton.consoleHandoff', JSON.stringify({
      entrySource: 'site', modeId: 'nope', at: Date.now(),
    }));
    expect(takeConsoleHandoff()).toBeNull();
  });

  it('leaves the console link as it was: its own params only, never a use case', () => {
    land('?from=console&mode=games&sample=classic-snake-game&usecase=slides&campaign=c');
    expect(new URLSearchParams(window.location.search).toString()).toBe('usecase=slides&campaign=c');
    const handoff = takeConsoleHandoff();
    expect(handoff.entrySource).toBe('console');
    expect(handoff).not.toHaveProperty('campaign');
    expect(siteArrivalProps(handoff)).toBeNull();
  });

  it('leaves a new account\'s welcome marker for the sign-up landing to read', () => {
    window.history.replaceState(null, '', '/?welcome=1&from=site&usecase=slides&start=document');
    captureConsoleHandoff();
    captureSignupWelcome();
    expect(window.location.search).toBe('');
    expect(takeConsoleHandoff()).toMatchObject({ entrySource: 'site', start: 'document' });
    expect(takeSignupWelcome()).toEqual({ from: 'web' });
  });

  it('gives analytics the use case and the checked values', () => {
    land(FULL);
    expect(siteArrivalProps(takeConsoleHandoff())).toEqual({
      useCase: 'slides', start: 'make', landing: 'slides-maker', campaign: 'pres_q4.v2', content: 'ad~7', via: 'link',
    });
  });

  it('opens the use case in the gallery where it is offered, and on Home alone where it is not', () => {
    expect(siteArrivalOpens({ galleryOffered: true })).toBe('gallery');
    expect(siteArrivalOpens({ galleryOffered: false })).toBe('home');
  });
});

describe('the account\'s sign-up entry', () => {
  // A sign-up from a website link keeps what the visitor came for on the
  // account; it comes back as the token's signup_entry claim in any browser.
  const b64url = (obj) => btoa(JSON.stringify(obj)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const tokenFor = (sub, claims = {}) => `${b64url({ alg: 'none' })}.${b64url({ sub, ...claims })}.sig`;
  const SLIDES = 'usecase=slides&start=make&campaign=spring.launch~2';

  beforeEach(() => {
    window.localStorage.clear();
    __resetAccountVisitForTests();
    __resetAccountEntriesForTests();
  });

  const firstVisitWith = (claim, sub = 'user-new') => {
    const token = tokenFor(sub, claim === undefined ? {} : { signup_entry: claim });
    noteAccountVisit(token);
    holdAccountEntry(token);
  };

  it('reads the use case, start and campaign, each checked as a link\'s are', () => {
    expect(parseAccountEntry(SLIDES)).toEqual({ modeId: 'slides', start: 'make', campaign: 'spring.launch~2' });
    expect(parseAccountEntry('usecase=slides&start=dance&campaign=<b>')).toEqual({ modeId: 'slides', start: null, campaign: null });
  });

  it('ignores a use case Cowork doesn\'t have, and anything not a string', () => {
    expect(parseAccountEntry('usecase=time-travel&start=make')).toBeNull();
    expect(parseAccountEntry('start=make')).toBeNull();
    expect(parseAccountEntry('')).toBeNull();
    expect(parseAccountEntry(['usecase=slides'])).toBeNull();
    expect(parseAccountEntry(undefined)).toBeNull();
  });

  it('opens as a website arrival from the account on a first visit', () => {
    firstVisitWith(SLIDES);
    const entry = takeAccountEntry();
    expect(entry).toMatchObject({ entrySource: 'site', start: 'make', campaign: 'spring.launch~2', via: 'account', recorded: false });
    expect(entry.mode.id).toBe('slides');
    expect(siteArrivalProps(entry)).toEqual({
      useCase: 'slides', start: 'make', landing: null, campaign: 'spring.launch~2', content: null, via: 'account',
    });
  });

  it('applies at most once', () => {
    firstVisitWith(SLIDES);
    expect(takeAccountEntry()).not.toBeNull();
    expect(takeAccountEntry()).toBeNull();
    // A refreshed token in the same document holds nothing new.
    holdAccountEntry(tokenFor('user-new', { signup_entry: SLIDES }));
    expect(takeAccountEntry()).toBeNull();
  });

  it('holds nothing on a later visit in the same browser', () => {
    firstVisitWith(SLIDES);
    takeAccountEntry();
    firstVisitRecorded('user-new');
    __resetAccountVisitForTests(); // a new document, in a new tab
    __resetAccountEntriesForTests();
    window.sessionStorage.clear();

    firstVisitWith(SLIDES);
    expect(takeAccountEntry()).toBeNull();
  });

  it('gives way to a website link with its own values, which opens as the link', () => {
    window.history.replaceState(null, '', '/?from=site&usecase=slides&start=make&campaign=spring.launch~2');
    captureConsoleHandoff();
    firstVisitWith(SLIDES);
    expect(takeAccountEntry()).toBeNull();
    expect(takeConsoleHandoff()).toMatchObject({ start: 'make', campaign: 'spring.launch~2', via: 'link' });
  });

  it('replaces a website link it can\'t be tied to, such as another account\'s abandoned sign-up', () => {
    window.history.replaceState(null, '', '/?from=site&usecase=slides&start=improve&campaign=someone-else');
    captureConsoleHandoff();
    firstVisitWith(SLIDES);
    expect(takeConsoleHandoff()).toBeNull();
    expect(takeAccountEntry()).toMatchObject({ start: 'make', campaign: 'spring.launch~2', via: 'account' });
  });

  it('replaces a link from the same page with another campaign', () => {
    window.history.replaceState(null, '', '/?from=site&usecase=slides&start=make&campaign=someone-else');
    captureConsoleHandoff();
    firstVisitWith(SLIDES);
    expect(takeConsoleHandoff()).toBeNull();
    expect(takeAccountEntry()).toMatchObject({ start: 'make', campaign: 'spring.launch~2', via: 'account' });
  });

  it('leaves a website link alone for an account without an entry, and on a later visit', () => {
    window.history.replaceState(null, '', '/?from=site&usecase=slides&start=improve');
    captureConsoleHandoff();
    firstVisitWith(undefined);
    expect(takeAccountEntry()).toBeNull();
    expect(takeConsoleHandoff()).toMatchObject({ start: 'improve', via: 'link' });
  });

  it('holds nothing for an account with no entry, or an unknown use case', () => {
    firstVisitWith(undefined, 'user-a');
    expect(takeAccountEntry()).toBeNull();
    firstVisitWith('usecase=time-travel', 'user-b');
    expect(takeAccountEntry()).toBeNull();
  });

  it('opens only for the account it was held for', () => {
    firstVisitWith(SLIDES, 'user-a');
    // Another account signs in to the same tab before Home took A's entry.
    noteAccountVisit(tokenFor('user-b'));
    holdAccountEntry(tokenFor('user-b'));
    expect(window.sessionStorage.getItem('anton.accountEntry')).toBeNull();
    expect(takeAccountEntry()).toBeNull();
  });

  it('is refused when taken for another account than the one held for', () => {
    firstVisitWith(SLIDES, 'user-a');
    expect(takeAccountEntry(window.sessionStorage, Date.now(), 'user-b')).toBeNull();
    firstVisitWith(SLIDES, 'user-c');
    expect(takeAccountEntry()).toMatchObject({ via: 'account', campaign: 'spring.launch~2' });
  });

  it('forgets an entry older than a round trip, and never throws on a bad token', () => {
    const token = tokenFor('user-new', { signup_entry: SLIDES });
    noteAccountVisit(token);
    holdAccountEntry(token, window.sessionStorage, 1_000);
    expect(takeAccountEntry(window.sessionStorage, 1_000 + 11 * 60 * 1000)).toBeNull();
    expect(() => holdAccountEntry('not-a-token')).not.toThrow();
    expect(() => holdAccountEntry(undefined)).not.toThrow();
    window.sessionStorage.setItem('anton.accountEntry', '{nope');
    expect(takeAccountEntry()).toBeNull();
  });
});
