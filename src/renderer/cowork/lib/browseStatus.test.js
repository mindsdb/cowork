import { beforeEach, describe, expect, it, vi } from 'vitest';

const fetchBrowseStatus = vi.fn();
vi.mock('../api', () => ({ fetchBrowseStatus: (...args) => fetchBrowseStatus(...args) }));

import { READ_TIMEOUT_MS, decisionsModelLine, decisionsSettingsKey, readBrowseStatus } from './browseStatus';
import i18n from '../../lib/i18n';

const AVAILABLE = { enabled: true, available: true, status: 'running' };
const line = (key) => i18n.t(`settingsTools:browser.${key}`, { lng: 'en' });

function refusal(status) {
  return Object.assign(new Error(`API /browse/status returned ${status}`), { status });
}

describe('readBrowseStatus', () => {
  beforeEach(() => {
    fetchBrowseStatus.mockReset();
  });

  it("answers with the server's answer", async () => {
    fetchBrowseStatus.mockResolvedValue(AVAILABLE);
    await expect(readBrowseStatus()).resolves.toEqual(AVAILABLE);
  });

  it('answers a 404 as a server without the browser does', async () => {
    fetchBrowseStatus.mockRejectedValue(refusal(404));
    await expect(readBrowseStatus()).resolves.toEqual({ enabled: true, available: false, status: 'unavailable' });
  });

  it.each([
    ['an offline read', () => new Error('offline')],
    ['a server that could not confirm the browser', () => refusal(424)],
    ['a MindsHub outage', () => refusal(503)],
    ['a read aborted at the time limit', () => new DOMException('The operation was aborted.', 'AbortError')],
  ])('rejects %s with its error', async (_name, failure) => {
    const error = failure();
    fetchBrowseStatus.mockRejectedValue(error);
    await expect(readBrowseStatus()).rejects.toBe(error);
  });

  it('asks api.js to abort a read with no answer at the time limit', async () => {
    fetchBrowseStatus.mockResolvedValue(AVAILABLE);
    await readBrowseStatus();
    expect(fetchBrowseStatus).toHaveBeenCalledWith({ timeoutMs: READ_TIMEOUT_MS });
  });

  it('waits longer than the server waits on the browser router', () => {
    // cowork-server's services/browser.py waits up to 15 s on the router, so the limit must be longer.
    expect(READ_TIMEOUT_MS).toBe(20_000);
  });
});

/* Settings and the web pane's note both take their decisions line from here.
   The web browser asks Jev unless the organization's own model picks its
   steps; the desktop's names a model only when the status does. Only the web
   browser asks that model again once a turn ends, so only the web line says
   what that sends. */
describe('decisionsModelLine', () => {
  const web = (key) => `${line(key)} ${line('webTurnEndLine')}`;

  it.each([
    ['own', {}, web('ownDecisionsLine')],
    ['mindshub', {}, web('webJevLine')],
    [null, {}, web('webJevLine')],
    [undefined, {}, web('webJevLine')],
    ['unknown', {}, web('unconfirmedDecisionsLine')],
    ['own', { inApp: true }, line('ownDecisionsLine')],
    ['mindshub', { inApp: true }, line('webJevLine')],
    [null, { inApp: true }, ''],
    [undefined, { inApp: true }, ''],
    ['unknown', { inApp: true }, ''],
  ])('gives %s %o its line', (decisionsModel, where, expected) => {
    expect(decisionsModelLine(decisionsModel, where)).toBe(expected);
  });

  /* After a turn that used the web browser, the agent asks the same model
     whether the task is done with the browser, and sends it the turn's
     request and final answer, each cut short, and every open tab. */
  it("says the web browser's model also gets the turn's request, its final answer and the open tabs", () => {
    expect(line('webTurnEndLine')).toBe(
      "After a turn that used the browser, the same model also gets the first 1,500 characters of that turn's request, the first 2,000 characters of its final answer, and each open tab's address and title.",
    );
  });
});

/* App's + menu hook and Settings ask the status again when a save changes
   what picks the browser's steps, and only then. */
describe('decisionsSettingsKey', () => {
  const saved = {
    planningProvider: 'minds-cloud', jevDecisionsEnabled: true, decisionModelUrl: '', decisionModelApiKey: '', browserEnabled: true,
  };

  it.each([
    ['the LLM provider', { planningProvider: 'anthropic' }],
    ['the Jev switch', { jevDecisionsEnabled: false }],
    ["the organization's decision model endpoint", { decisionModelUrl: 'https://decide.example.test/d' }],
    ["the organization's decision model key", { decisionModelApiKey: '***' }],
  ])('changes with %s', (_name, change) => {
    expect(decisionsSettingsKey({ ...saved, ...change })).not.toBe(decisionsSettingsKey(saved));
  });

  it('stays the same for a setting that picks no step', () => {
    expect(decisionsSettingsKey({ ...saved, browserEnabled: false, greeting: 'Hi' })).toBe(decisionsSettingsKey(saved));
  });
});
