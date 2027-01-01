import { EventEmitter } from 'events';
import type { BeforeSendResponse } from 'electron';
import { describe, expect, it, vi } from 'vitest';

import {
  FACTORY_TRAY_ANTON_RESPONSE_PATH,
  FACTORY_TRAY_DELIVERY_PATH,
  FACTORY_TRAY_NOTES_PATH,
  LIBRARY_LINEAR_ROUTES,
  FACTORY_TRAY_SEND_PATH,
  FACTORY_TRAY_PREVIEW_PATH,
  trayCoordinatorPath,
  FACTORY_TRAY_SENDS_PATH,
  trayDeliveryPath,
  trayNotePath,
  trayResolvePath,
  trayTakeBackPath,
  passageWriterPath,
} from '../../shared/factory-contract';
import { FACTORY_SIGNED_IN_HEADER, WINDOW_PROOF_HEADER } from '../../shared/server-launch';
import { guardDocumentPreviewFrames, type GuardedFrame } from '../document-preview-guard';
import { createServerFrameAccess, type ServerFrameAccess } from '../server-frame-access';
import { serverTokenListener, type RequestGate, type ServerTokenListenerDeps } from '../server-token-listener';
import { documentStoreRequest, libraryDocumentScope, trayStoreRequest } from './library-document';

const SERVER_PORT = 26866;
const ORIGIN = `http://127.0.0.1:${SERVER_PORT}`;
const TOKEN = 'a1'.repeat(32);
const PROOF = 'b2'.repeat(32);
const MAIN_CONTENTS_ID = 7;

/* The window's tray calls, as the reader's tray makes them. */
const TRAY_READS = [
  ['GET', `${FACTORY_TRAY_NOTES_PATH}?page_id=pg_1`],
  ['GET', `${FACTORY_TRAY_SENDS_PATH}?page_id=pg_1`],
  /* A POST for its body alone: it writes nothing. */
  ['POST', passageWriterPath('pg_1')],
] as const;
const TRAY_WRITES = [
  ['POST', FACTORY_TRAY_ANTON_RESPONSE_PATH],
  ['POST', FACTORY_TRAY_PREVIEW_PATH],
  ['POST', FACTORY_TRAY_NOTES_PATH],
  ['DELETE', trayNotePath('tn_1')],
  ['POST', trayResolvePath('ts_1')],
  ['POST', trayTakeBackPath('ts_1')],
] as const;

describe("the window's tray routes", () => {
  it.each([...TRAY_READS.map(([method, path]) => [method, path, 'read'] as const), ...TRAY_WRITES.map(([method, path]) => [method, path, 'write'] as const)])(
    'reads %s %s as a Library %s',
    (method, path, kind) => {
      const pathname = new URL(path, ORIGIN).pathname;
      expect(trayStoreRequest(pathname, method)).toBe(kind);
      expect(documentStoreRequest(pathname, method)).toBe(kind);
    },
  );

  it.each([
    ['POST', FACTORY_TRAY_SEND_PATH],
    ['POST', trayDeliveryPath('ts_1')],
    ['POST', trayCoordinatorPath('ts_1')],
    ['GET', FACTORY_TRAY_PREVIEW_PATH],
    ['GET', passageWriterPath('pg_1')],
    ['POST', `${passageWriterPath('pg_1')}/extra`],
    ['POST', FACTORY_TRAY_DELIVERY_PATH],
    ['GET', trayNotePath('tn_1')],
    ['DELETE', FACTORY_TRAY_NOTES_PATH],
    ['POST', `${FACTORY_TRAY_SENDS_PATH}/ts_1/resolve/extra`],
    ['DELETE', `${trayNotePath('tn_1')}/extra`],
    ['POST', `${FACTORY_TRAY_SENDS_PATH}/ts_1/extra/resolve`],
    ['GET', trayTakeBackPath('ts_1')],
    ['POST', `${trayTakeBackPath('ts_1')}/extra`],
    ['PUT', FACTORY_TRAY_NOTES_PATH],
  ])('leaves %s %s alone', (method, path) => {
    expect(trayStoreRequest(path, method)).toBeNull();
  });
});

function mainFrame(): { access: ServerFrameAccess; main: GuardedFrame } {
  const contents = Object.assign(new EventEmitter(), { id: MAIN_CONTENTS_ID });
  const guard = guardDocumentPreviewFrames(contents);
  const access = createServerFrameAccess({ inProjectHtmlPreview: (frame) => guard.mayReadPreviewAssets(frame) });
  access.attachShellWindow(contents);
  const main: GuardedFrame = { frameTreeNodeId: 1, name: '', url: 'file:///app/index.html', parent: null };
  contents.emit('frame-created', {}, { frame: main });
  return { access, main };
}

/* The listener as app.ts builds it, with the main window open and the store
   `current()` names. */
function listener(current: () => { owner: string; orgId: string; storeRoot: string }, gate: RequestGate) {
  const { access, main } = mainFrame();
  const contents = new EventEmitter();
  const deps: ServerTokenListenerDeps = {
    access,
    serverPort: () => SERVER_PORT,
    token: () => TOKEN,
    windowProof: () => PROOF,
    factoryEditScope: current,
    factoryLaunchDocumentScope: () => null,
    libraryDocumentScope: libraryDocumentScope(contents, current, (scope) => scope === current()),
    canEditFactoryStore: (scope) => scope === current(),
    mainWindow: () => ({ id: MAIN_CONTENTS_ID, mainFrame: { frameTreeNodeId: 1 } }),
    viteDevPort: null,
    viteProxyPort: null,
    gate,
  };
  const listen = serverTokenListener(deps);
  const send = (method: string, path: string): BeforeSendResponse[] => {
    const responses: BeforeSendResponse[] = [];
    listen({ url: `${ORIGIN}${path}`, method, frame: main, resourceType: 'xhr', webContentsId: MAIN_CONTENTS_ID, requestHeaders: {} }, (response) => responses.push(response));
    return responses;
  };
  return { send, navigate: () => contents.emit('did-navigate') };
}

describe('the tray routes through the server token listener', () => {
  const initial = { owner: 'user', orgId: 'org-a', storeRoot: '/org-a' };
  const next = { owner: 'user', orgId: 'org-b', storeRoot: '/org-b' };
  const signedIn = { Authorization: `Bearer ${TOKEN}`, [WINDOW_PROOF_HEADER]: PROOF, [FACTORY_SIGNED_IN_HEADER]: '1' };

  const uploadRoutes = LIBRARY_LINEAR_ROUTES.map(({ method, path }) => [method, path.replace('{page_id}', 'pg_1')] as const);
  it.each([...TRAY_WRITES, ...uploadRoutes])('carries the signed-in assertion on %s %s', (method, path) => {
    const { send } = listener(() => initial, () => false);
    expect(send(method, path)).toEqual([{ requestHeaders: signedIn }]);
  });

  it('requires the signed-in document for the private chat readiness read', () => {
    expect(trayStoreRequest(FACTORY_TRAY_ANTON_RESPONSE_PATH, 'GET')).toBe('read');
    const { send } = listener(() => initial, () => false);
    expect(send('GET', FACTORY_TRAY_ANTON_RESPONSE_PATH)).toEqual([{ requestHeaders: signedIn }]);
  });

  it.each(TRAY_READS)('carries no signed-in assertion on %s %s', (method, path) => {
    const { send } = listener(() => initial, () => false);
    expect(send(method, path)).toEqual([{ requestHeaders: { Authorization: `Bearer ${TOKEN}`, [WINDOW_PROOF_HEADER]: PROOF } }]);
  });

  it.each([...TRAY_WRITES, ...uploadRoutes])('cancels a held %s %s once the store that loaded the page is gone', (method, path) => {
    let current = initial;
    const gate = vi.fn<RequestGate>(() => false);
    const { send, navigate } = listener(() => current, gate);
    expect(send('GET', TRAY_READS[0][1])[0].requestHeaders?.Authorization).toBe(`Bearer ${TOKEN}`);
    gate.mockReturnValueOnce(true);
    const held = send(method, path);
    expect(held).toEqual([]);

    current = next;
    expect(send(method, path)).toEqual([{ cancel: true }]);
    navigate();
    gate.mock.calls[1][1](true);
    expect(held).toEqual([{ cancel: true }]);
    expect(send(method, path)).toEqual([{ requestHeaders: signedIn }]);
  });

  it('adds no signed-in assertion to a send or a delivery the window makes', () => {
    const { send } = listener(() => initial, () => false);
    for (const path of [FACTORY_TRAY_SEND_PATH, trayDeliveryPath('ts_1')]) {
      expect(send('POST', path)).toEqual([{ requestHeaders: { Authorization: `Bearer ${TOKEN}`, [WINDOW_PROOF_HEADER]: PROOF } }]);
    }
  });
});

const PAGES = '/api/v1/factory/library/pages';

describe('documentStoreRequest', () => {
  it.each([
    `${PAGES}/pg_1/files/images/x.png`,
    `${PAGES}/pg_1/files/a/b/c.png`,
    `${PAGES}/pg_1/files/findings/%252e%252e/x.png`,
  ])('binds a page image read, %s, to the store that supplied the page', (path) => {
    expect(documentStoreRequest(path, 'GET')).toBe('read');
  });

  it.each([
    ['a write to the same path', `${PAGES}/pg_1/files/images/x.png`, 'POST'],
    ['a read of the image upload route', `${PAGES}/pg_1/images`, 'GET'],
    ['a read of the project image route', '/api/v1/factory/library/projects/pj_1/images', 'GET'],
    ['a project image route with no project', '/api/v1/factory/library/projects//images', 'POST'],
    ['a files route with no path', `${PAGES}/pg_1/files/`, 'GET'],
    ['a files route with no page', `${PAGES}//files/x.png`, 'GET'],
  ])('leaves %s unclassified', (_label, path, method) => {
    expect(documentStoreRequest(path, method)).toBeNull();
  });

  it.each([
    [PAGES, 'GET', 'read'],
    ['/api/v1/factory/library/folder-tree', 'GET', 'read'],
    [`${PAGES}/pg_1`, 'GET', 'read'],
    [`${PAGES}/pg_1/versions`, 'GET', 'read'],
    [`${PAGES}/pg_1/versions/3`, 'GET', 'read'],
    ['/api/v1/factory/library/preferences', 'GET', 'read'],
    ['/api/v1/factory/library/preferences', 'PATCH', 'write'],
    [`${PAGES}/pg_1/read`, 'POST', 'write'],
    [`${PAGES}/pg_1/unread`, 'POST', 'write'],
    [`${PAGES}/pg_1/delete`, 'POST', 'write'],
    [`${PAGES}/pg_1/versions`, 'POST', 'write'],
    [`${PAGES}/pg_1/versions/3/restore`, 'POST', 'write'],
    [`${PAGES}/pg_1/images`, 'POST', 'write'],
    ['/api/v1/factory/library/projects/pj_1/images', 'POST', 'write'],
  ])('keeps classifying %s %s as %s', (path, method, expected) => {
    expect(documentStoreRequest(path, method)).toBe(expected);
  });
});
