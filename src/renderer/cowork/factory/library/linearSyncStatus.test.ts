import { expect, it } from 'vitest';
import en from '../../../../shared/i18n/locales/en/factoryLibrary.json';
import i18n from '../../../lib/i18n';
import type { Translate } from '../inbox/inboxLabels';
import { linearSyncStatus, type LinearSyncInput } from './linearSyncStatus';

const t: Translate = (key, vars) => i18n.t(key, { ns: 'factoryLibrary', ...vars });
const NOW = Date.parse('2026-12-24T12:00:00Z');
const synced = { state: 'synced' as const, last_synced_at: '2026-12-24T11:58:00Z', error: null, error_image: null };
const read = (input: LinearSyncInput) => {
  const { word, click, tip } = linearSyncStatus(input);
  return [word, click, tip(t, NOW)];
};

it.each<[string, Omit<LinearSyncInput, 'kind'>, unknown[]]>([
  ['synced', { sync: synced }, ['synced', null, 'Synced 2 min ago']],
  ['synced, with no time stored', { sync: { ...synced, last_synced_at: null } }, ['synced', null, null]],
  ['an open conflict', { sync: { ...synced, state: 'conflict' } }, ['synced', null, 'Synced 2 min ago']],
  ['pending', { sync: { ...synced, state: 'pending' } }, ['syncing', null, null]],
  ['no answer yet', { sync: null }, ['syncing', null, null]],
  ['an action that answers a failure', { sync: { ...synced, state: 'unavailable', error: 'linear_failed' }, busy: true }, ['syncing', null, null]],
  ['stopped', { sync: { ...synced, state: 'stopped' } }, ['off', null, 'Sync is off']],
  ['an edit of an older version', { sync: { ...synced, common_version: 3 }, editBase: 2 },
    ['outdated', null, 'Linear has a newer version. Save to keep yours beside it.']],
  ['an edit of the same version', { sync: { ...synced, common_version: 3 }, editBase: 3 }, ['synced', null, 'Synced 2 min ago']],
  ['an edit of a page whose sync is off', { sync: { ...synced, state: 'stopped', common_version: 3 }, editBase: 2 }, ['off', null, 'Sync is off']],
  ['a failure with no way to send', { sync: { ...synced, state: 'unavailable', error: 'linear_connection_missing' }, blocked: true },
    ['failed', null, 'Linear isn’t connected.']],
  ['a failed read of a page that synced', { sync: synced, failure: { key: 'linearUpload.readError', image: null } },
    ['failed', 'retry', 'Couldn’t read the Linear connection or destination. Click to retry.']],
  ['Linear out of reach before any sync', { sync: { ...synced, state: 'unavailable', error: 'linear_connection_missing', destination: null } },
    ['off', null, 'Linear isn’t connected.']],
])('reads %s the same on both kinds of document', (_, input, expected) => {
  expect(read({ kind: 'page', ...input })).toEqual(expected);
  expect(read({ kind: 'findings', ...input })).toEqual(expected);
});

it('sends a page that changed after its approval back to its preview, and offers a findings document its consent', () => {
  const sync = { ...synced, state: 'needs_consent' as const, error: 'preview_changed' };
  expect(read({ kind: 'page', sync })).toEqual(['failed', 'review', 'The page changed after you approved the upload. Click to review and upload.']);
  expect(read({ kind: 'page', sync, blocked: true })).toEqual(['failed', null, 'The page changed after you approved the upload.']);
  expect(read({ kind: 'findings', sync: { ...sync, error: null } })).toEqual(['off', null, 'Sync is off']);
});

it.each(['page', 'findings'] as const)('asks for no click when an action fails on a %s whose sync is off, since a retry would do nothing', kind => {
  const failure = { key: 'linearUpload.connection', image: null } as const;
  expect(read({ kind, sync: { ...synced, state: 'stopped' }, failure })).toEqual(['failed', null, 'Linear isn’t connected.']);
});

/* Only a reason that another try alone can settle asks for the click. The others say what to do first. */
it.each<[string, string, boolean, string, boolean]>([
  ['missing_connection', 'linearUpload.connection', true, 'linearUpload.connection', true],
  ['linear_connection_missing', 'linearUpload.connection', true, 'linearUpload.connection', true],
  ['linear_connection_unusable', 'linearUpload.connection', true, 'linearUpload.connection', true],
  ['connection_ambiguous', 'linearUpload.connectionAmbiguous', false, 'linearUpload.connectionAmbiguous', false],
  ['team_missing', 'linearUpload.teamMissing', false, 'linearUpload.teamMissing', false],
  ['team_unknown', 'linearUpload.destinationChanged', false, 'linearUpload.teamUnknown', false],
  ['destination_changed', 'linearUpload.destinationChanged', false, 'findingsSync.destinationChanged', false],
  ['out_of_scope', 'linearUpload.destinationChanged', false, 'findingsSync.destinationChanged', false],
  ['document_unavailable', 'linearUpload.documentGone', false, 'findingsSync.documentUnavailable', true],
  ['too_large', 'linearUpload.pageTooLarge', false, 'linearUpload.pageTooLarge', false],
  ['page_file_too_large', 'linearUpload.pageTooLarge', false, 'linearUpload.pageTooLarge', false],
  ['empty_document', 'linearUpload.emptyPage', false, 'linearUpload.emptyPage', false],
  ['disk_full', 'linearUpload.diskFull', false, 'linearUpload.diskFull', false],
  ['page_file_missing', 'linearUpload.fileMissing', false, 'linearUpload.fileMissing', false],
  ['page_file_unreadable', 'linearUpload.fileUnreadable', false, 'linearUpload.fileUnreadable', false],
  ['conflict_changed', 'findingsSync.stale', false, 'findingsSync.stale', false],
  ['linear_failed', 'linearUpload.readError', true, 'linearUpload.readError', true],
  ['a code from a newer sidecar', 'linearUpload.readError', true, 'linearUpload.readError', true],
])('gives %s its own reason, and asks for a click only where one can help', (error, page, pageClick, findings, findingsClick) => {
  const sync = { ...synced, state: 'unavailable' as const, error };
  const text = (key: string, click: boolean) => t(key) + (click ? ' Click to retry.' : '');
  expect(read({ kind: 'page', sync })).toEqual(['failed', 'retry', text(page, pageClick)]);
  expect(read({ kind: 'findings', sync })).toEqual(['failed', 'retry', text(findings, findingsClick)]);
});

it.each([['image_upload_failed', 'didn’t upload. Click to retry.'], ['image_unavailable', 'or is over 10 MB.'],
  ['unsupported_image', 'from the project’s Library folder.']])('names the image of %s', (error, end) => {
  const [, , tip] = read({ kind: 'page', sync: { ...synced, state: 'unavailable', error, error_image: 'images/flow.png' } });
  expect(tip).toMatch(/^“images\/flow\.png”/);
  expect(tip).toSatisfy((text: string) => text.endsWith(end));
});

it('has a word for every state', () => {
  for (const word of ['synced', 'syncing', 'outdated', 'failed', 'off'] as const) expect(en.linearSync[word]).toBeTruthy();
});
