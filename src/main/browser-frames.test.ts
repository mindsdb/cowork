import { describe, expect, it, vi } from 'vitest';
import { FRAMES_PHASE_MS } from '../shared/browser-contract';
import { type FakeCdpDebugger, fakeCdpDebugger, type FakeFrame, MAIN_FRAME, sentOf } from '../../tests/browser-fake-cdp';
import { type DebuggerSession, FRAME_READ_MS, FrameReads, withDebugger } from './browser-frames';
import { PAGE_READ_TIMEOUT_MS, type SecretLook } from './browser-page-script';

const STRIPE = { id: 'card', url: 'https://js.stripe.com/v3/elements-inner-card', parentId: MAIN_FRAME, remote: true };
const WIDGET = { id: 'widget', url: 'https://login.other.test/embed', parentId: MAIN_FRAME, remote: true };

describe('DebuggerSession', () => {
  it("refuses, before it reaches the debugger, a method off the allow-list, one that makes Chromium report to the protocol where no payment provider's frame is, and anything but a world's reads and its frames' owners' boxes on a frame's session", async () => {
    const dbg = fakeCdpDebugger({ frames: [WIDGET] });
    await withDebugger(dbg, async (session) => {
      for (const method of ['Runtime.enable', 'Page.enable', 'Network.enable', 'Debugger.enable', 'Runtime.callFunctionOn', 'Page.navigate']) {
        await expect(session.send(method), method).rejects.toThrow(`refused to send ${method}`);
      }
      await session.attachFrames();
      await expect(session.send('Input.dispatchKeyEvent', { type: 'keyDown' }, 'session-widget')).rejects.toThrow(/refused/);
      await expect(session.send('DOM.getNodeForLocation', { x: 1, y: 1 }, 'session-widget')).rejects.toThrow(/refused/);
    });
    expect(dbg.sent.map(([method]) => method)).toEqual(['Target.setAutoAttach']);
  });

  it("sends Page.enable, which reports a session's moves within its frames' documents, only on the session of a payment provider's frame or of one whose moves a press counts", async () => {
    const dbg = fakeCdpDebugger({ frames: [STRIPE, WIDGET] });
    await withDebugger(dbg, async (session) => {
      await session.attachFrames();
      await expect(session.send('Page.enable')).rejects.toThrow('refused to send Page.enable');
      await expect(session.send('Page.enable', {}, 'session-widget')).rejects.toThrow('refused to send Page.enable');
      await session.send('Page.enable', {}, 'session-card');
      await session.movesWithin('widget');
      await expect(session.send('Page.enable')).rejects.toThrow('refused to send Page.enable');
    });
    expect(sentOf(dbg, 'Page.enable')).toEqual([{ params: {}, sessionId: 'session-card' }, { params: {}, sessionId: 'session-widget' }]);
  });

  it('evaluates only in an isolated world this attach made, on the session that made it', async () => {
    const dbg = fakeCdpDebugger({ frames: [WIDGET] });
    await withDebugger(dbg, async (session) => {
      await expect(session.send('Runtime.evaluate', { expression: 'document.title' })).rejects.toThrow(/isolated world this attach made/);
      await session.mainFrame();
      const { executionContextId } = await session.send<{ executionContextId: number }>('Page.createIsolatedWorld', { frameId: MAIN_FRAME });
      await expect(session.send('Runtime.evaluate', { expression: '1', contextId: executionContextId })).resolves.toBeDefined();
      // The same id on another session names another world.
      await session.attachFrames();
      await expect(session.send('Runtime.evaluate', { expression: '1', contextId: executionContextId }, 'session-widget')).rejects.toThrow(/isolated world/);
    });
  });

  it('calls a function only in an isolated world this attach made, never on an object, and resolves a node only into such a world', async () => {
    const dbg = fakeCdpDebugger({ frames: [WIDGET] });
    await withDebugger(dbg, async (session) => {
      await session.mainFrame();
      const { executionContextId } = await session.send<{ executionContextId: number }>('Page.createIsolatedWorld', { frameId: MAIN_FRAME });
      await expect(session.send('Runtime.callFunctionOn', { functionDeclaration: 'function () {}' })).rejects.toThrow(/isolated world this attach made/);
      // On an object, the function runs in whatever world holds it: the page's own, for one the page handed out.
      await expect(session.send('Runtime.callFunctionOn', { functionDeclaration: 'function () {}', objectId: 'page-object', executionContextId })).rejects.toThrow(/not on an object/);
      await expect(session.send('DOM.resolveNode', { backendNodeId: 1 })).rejects.toThrow(/resolve into an isolated world this attach made/);
      await expect(session.send('DOM.resolveNode', { backendNodeId: 1, executionContextId: executionContextId + 100 })).rejects.toThrow(/resolve into an isolated world/);
      // A world of the page's session is no world of a frame's session.
      await session.attachFrames();
      await expect(session.send('DOM.resolveNode', { backendNodeId: 1, executionContextId }, 'session-widget')).rejects.toThrow(/resolve into an isolated world/);
      await expect(session.send('Runtime.callFunctionOn', { functionDeclaration: 'function () {}', executionContextId }, 'session-widget')).rejects.toThrow(/isolated world/);
      // One in this attach's world reaches the debugger.
      await session.send('Runtime.callFunctionOn', { functionDeclaration: 'function () {}', executionContextId, arguments: [] }).catch(() => {});
    });
    expect(sentOf(dbg, 'DOM.resolveNode')).toEqual([]);
    expect(sentOf(dbg, 'Runtime.callFunctionOn')).toHaveLength(1);
  });

  it("opens no world in a payment provider's frame or one inside it, in a frame whose address isn't known, or with universal access", async () => {
    const inside = { id: 'inner', url: 'https://merchant.other.test/fields', parentId: 'card', remote: true };
    const dbg = fakeCdpDebugger({ frames: [STRIPE, inside, WIDGET] });
    await withDebugger(dbg, async (session: DebuggerSession) => {
      await expect(session.send('Page.createIsolatedWorld', { frameId: 'widget' })).rejects.toThrow(/address is not known/);
      await session.mainFrame();
      await session.attachFrames();
      // The frames of another site inside the card's frame, which only its own session attaches.
      await session.attachFrames('card');
      for (const frameId of ['card', 'inner']) {
        await expect(session.send('Page.createIsolatedWorld', { frameId }, `session-${frameId}`), frameId).rejects.toThrow(/payment provider's frame/);
      }
      await expect(session.send('Page.createIsolatedWorld', { frameId: 'widget', grantUniveralAccess: true }, 'session-widget')).rejects.toThrow(/universal access/);
      await expect(session.send('Page.createIsolatedWorld', { frameId: 'widget' }, 'session-widget')).resolves.toMatchObject({ executionContextId: expect.any(Number) });
    });
    expect(sentOf(dbg, 'Page.createIsolatedWorld').map(({ params }) => params.frameId)).toEqual(['widget']);
  });

  it("opens a world in Stripe's pricing table and buy button frames, which page.json's payment-host rule leaves out by exact path, and still none in a payment provider's frame inside one", async () => {
    const table = { id: 'table', url: 'https://js.stripe.com/v3/pricing-table-app-571b0a144212181e10972b71c823806cd7d52fc3.html?prctbl_id=prctbl_1', parentId: MAIN_FRAME, remote: true };
    const button = { id: 'button', url: 'https://js.stripe.com/v3/buy-button-app-571b0a144212181e10972b71c823806cd7d52fc3.html', parentId: MAIN_FRAME, remote: true };
    const card = { id: 'card', url: 'https://js.stripe.com/v3/elements-inner-card-9f2c1d8e.html', parentId: 'table', remote: true };
    const lookalike = { id: 'lookalike', url: 'https://js.stripe.com/v3/pricing-table-app-571B0A14.html', parentId: MAIN_FRAME, remote: true };
    const dbg = fakeCdpDebugger({ frames: [table, button, card, lookalike] });
    await withDebugger(dbg, async (session: DebuggerSession) => {
      await session.mainFrame();
      await session.attachFrames();
      await session.attachFrames('table');
      for (const frameId of ['table', 'button']) {
        await expect(session.send('Page.createIsolatedWorld', { frameId }, `session-${frameId}`), frameId).resolves.toMatchObject({ executionContextId: expect.any(Number) });
      }
      for (const frameId of ['card', 'lookalike']) {
        await expect(session.send('Page.createIsolatedWorld', { frameId }, `session-${frameId}`), frameId).rejects.toThrow(/payment provider's frame/);
      }
    });
    expect(sentOf(dbg, 'Page.createIsolatedWorld').map(({ params }) => params.frameId)).toEqual(['table', 'button']);
  });

  it('auto-attaches without pausing a frame, and refuses an auto-attach that would', async () => {
    const dbg = fakeCdpDebugger();
    await withDebugger(dbg, async (session) => {
      await expect(session.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true })).rejects.toThrow(/must not pause a frame/);
      await session.attachFrames();
      await session.attachFrames();
    });
    expect(sentOf(dbg, 'Target.setAutoAttach')).toEqual([{ params: { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sessionId: undefined }]);
  });

  it("finds a frame's owner on the session of the process that holds it, and, as Chromium 157 answers, no such frame on a session outside the frame's own target, and a frame of another target on one above it or the frame's own", async () => {
    const dbg = fakeCdpDebugger({
      frames: [
        // Two frames of other sites in the page; the second holds a frame of its own site and one of yet another.
        { id: 'a', url: 'https://a.other.test/', parentId: MAIN_FRAME, remote: true },
        { id: 'b', url: 'https://b.other.test/', parentId: MAIN_FRAME, remote: true },
        { id: 'c', url: 'https://b.other.test/c', parentId: 'b' },
        { id: 'd', url: 'https://d.other.test/', parentId: 'b', remote: true },
      ],
    });
    const asked: Array<[string, string | undefined, string]> = [];
    await withDebugger(dbg, async (session) => {
      await session.mainFrame();
      await session.attachFrames();
      await session.attachFrames('b');
      for (const sessionId of [undefined, 'session-a', 'session-b', 'session-d']) {
        for (const frameId of ['b', 'c', 'd']) {
          const answer = await session.send('DOM.getFrameOwner', { frameId }, sessionId).then(() => 'found', (error: Error) => error.message);
          asked.push([frameId, sessionId, answer]);
        }
      }
    });
    const notFound = 'Frame with the given id was not found.';
    const elsewhere = 'Frame with the given id does not belong to the target.';
    expect(asked).toEqual([
      ['b', undefined, 'found'], ['c', undefined, elsewhere], ['d', undefined, elsewhere],
      ['b', 'session-a', notFound], ['c', 'session-a', notFound], ['d', 'session-a', notFound],
      ['b', 'session-b', elsewhere], ['c', 'session-b', 'found'], ['d', 'session-b', 'found'],
      ['b', 'session-d', notFound], ['c', 'session-d', notFound], ['d', 'session-d', elsewhere],
    ]);
  });
});

describe('withDebugger', () => {
  it('listens only while attached, and detaches after a failure too', async () => {
    const dbg = fakeCdpDebugger({ frames: [WIDGET] });
    await expect(withDebugger(dbg, async () => { throw new Error('gone'); })).rejects.toThrow('gone');
    expect(dbg.isAttached()).toBe(false);
    // A frame's session from an earlier attach is unknown to the next one.
    await withDebugger(dbg, async (session) => {
      await expect(session.send('Page.getFrameTree', {}, 'session-widget')).rejects.toThrow();
      await session.attachFrames();
      await expect(session.send('Page.getFrameTree', {}, 'session-widget')).resolves.toMatchObject({ frameTree: { frame: { id: 'widget' } } });
    });
    expect(dbg.detaches).toBe(2);
  });

  it('refuses while something else holds the debugger', async () => {
    const dbg = fakeCdpDebugger();
    dbg.attach();
    await expect(withDebugger(dbg, async () => 1)).rejects.toMatchObject({ code: 'page_busy' });
  });
});

describe('FrameReads.frameMasks', () => {
  const box = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
  const owner = (x: number, y: number) => ({ content: box(x, y, 200, 100), border: box(x - 2, y - 2, 204, 104) });
  const secret = { secrets: [box(5, 5, 50, 10)] };

  it("reads each frame the page's world can't search in its own world, wherever it sits, and each it searched for its own secret fields", async () => {
    const dbg = fakeCdpDebugger({
      frames: [
        // Searched by the page's world: of the page's origin, in its process.
        { id: 'same', url: 'https://a.test/inner', parentId: MAIN_FRAME, origin: 'https://a.test', owner: owner(0, 0), secrets: secret },
        // Another site's frame inside it, in its own process.
        { id: 'nested', url: 'https://forms.other.test/', parentId: 'same', remote: true, owner: owner(0, 200), secrets: secret },
        // Another origin of the same site, in the page's process.
        { id: 'sibling', url: 'https://b.a.test/', parentId: MAIN_FRAME, origin: 'https://b.a.test', owner: owner(300, 0), secrets: secret },
        // A frame its owner doesn't draw.
        { id: 'hidden', url: 'https://ads.other.test/', parentId: MAIN_FRAME, remote: true, owner: null, secrets: secret },
      ],
    });
    const masks = await withDebugger(dbg, (session) => new FrameReads(session).frameMasks());
    expect(masks).toHaveLength(3);
    expect(masks).toEqual(expect.arrayContaining([box(5, 5, 50, 10), box(305, 5, 50, 10), box(5, 205, 50, 10)]));
    const worlds = sentOf(dbg, 'Page.createIsolatedWorld').map(({ params, sessionId }) => [params.frameId, sessionId]);
    // And the page's own, which looks for the closed shadow roots it keeps.
    expect(worlds).toHaveLength(4);
    expect(worlds).toEqual(expect.arrayContaining([['same', undefined], ['sibling', undefined], ['nested', 'session-nested'], [MAIN_FRAME, undefined]]));
  });

  it("places a secret field through a frame's transform, scaled as the frame is drawn at twice or half its size, and blacks out whole a frame a transform turns", async () => {
    const field = { secrets: [box(10, 20, 50, 10)], viewport: { width: 200, height: 100 } };
    const dbg = fakeCdpDebugger({
      frames: [
        // Drawn at twice its 200 by 100 size, at (100, 0).
        { ...WIDGET, owner: { content: box(100, 0, 400, 200), border: box(100, 0, 400, 200) }, secrets: field },
        // Drawn at half its size, at (600, 0).
        { id: 'half', url: 'https://pay.other.test/', parentId: MAIN_FRAME, remote: true, owner: { content: box(600, 0, 100, 50), border: box(600, 0, 100, 50) }, secrets: field },
        // Turned a few degrees: its content quad's corners don't line up.
        { id: 'turned', url: 'https://forms.other.test/', parentId: MAIN_FRAME, remote: true, owner: { content: box(0, 300, 200, 100), border: box(-5, 295, 210, 110), quad: [0, 300, 200, 310, 195, 410, -5, 400] }, secrets: field },
      ],
    });
    const masks = await withDebugger(dbg, (session) => new FrameReads(session).frameMasks());
    expect(masks).toHaveLength(3);
    expect(masks).toEqual(expect.arrayContaining([box(120, 40, 100, 20), box(605, 10, 25, 5), box(-5, 295, 210, 110)]));
  });

  it("reads a frame the page's world searched for the secret fields of its own document alone, since that search can't reach one in a closed shadow root, and leaves its frames to their own reads", async () => {
    const dbg = fakeCdpDebugger({
      frames: [
        // Its own world finds its field, and boxes for its frames, which are read on their own.
        { id: 'same', url: 'https://a.test/inner', parentId: MAIN_FRAME, origin: 'https://a.test', owner: owner(0, 0), secrets: { secrets: [box(5, 5, 50, 10)], otherSiteFrames: [box(0, 0, 200, 100)] } },
        { id: 'deeper', url: 'https://a.test/deeper', parentId: 'same', origin: 'https://a.test', owner: owner(0, 300), secrets: secret },
      ],
    });
    const masks = await withDebugger(dbg, (session) => new FrameReads(session).frameMasks());
    expect(masks).toHaveLength(2);
    expect(masks).toEqual(expect.arrayContaining([box(5, 5, 50, 10), box(5, 305, 50, 10)]));
    const reads = sentOf(dbg, 'Runtime.evaluate').map(({ params }) => String(params.expression)).filter((expression) => expression.includes('"kind":"secretBoxes"'));
    expect(reads).toHaveLength(2);
    expect(reads.every((expression) => expression.includes('"depth":0'))).toBe(true);
  });

  it("blacks out the copies a reflection inside a frame draws of the frames in it, whole, in a frame the page's world searched too", async () => {
    const dbg = fakeCdpDebugger({
      frames: [
        { id: 'same', url: 'https://a.test/inner', parentId: MAIN_FRAME, origin: 'https://a.test', owner: owner(0, 0), secrets: { mirroredFrames: [box(0, 50, 100, 40)] } },
        { ...WIDGET, owner: owner(0, 200), secrets: { mirroredFrames: [box(100, 60, 200, 80)] } },
      ],
    });
    const masks = await withDebugger(dbg, (session) => new FrameReads(session).frameMasks());
    expect(masks).toHaveLength(2);
    expect(masks).toEqual(expect.arrayContaining([box(0, 50, 100, 40), box(100, 260, 100, 40)]));
  });

  it("blacks out whole each secret frame a frame keeps where its own world's search can't reach (a closed shadow root), placed through the frame's own view, and leaves an ordinary frame there unmasked", async () => {
    /* An owner's boxes as the session of the process that holds it gives them. */
    const at = (x: number, y: number, width: number, height: number) => ({ content: box(x, y, width, height), border: box(x, y, width, height) });
    const dbg = fakeCdpDebugger({
      frames: [
        // Another site's donation form, drawn at (0, 200), whose own world counts no frame owner: it keeps its frames in a closed shadow root.
        { id: 'donate', url: 'https://donate.other.test/wrapper', parentId: MAIN_FRAME, remote: true, owner: owner(0, 200) },
        // A vendor's card frame showing its card field and a payment provider's frame there, their owners placed in the form's own view.
        { id: 'vault', url: 'https://vault.vendor.test/card', parentId: 'donate', remote: true, holds: true, secrets: { secrets: [box(5, 2, 80, 10)] }, owner: at(10, 40, 100, 20) },
        { id: 'adyen', url: 'https://checkoutshopper-test.adyen.com/card', parentId: 'donate', remote: true, owner: at(10, 70, 100, 20) },
        // An ad there holds no secret.
        { id: 'slot', url: 'https://ads.third.test/slot', parentId: 'donate', remote: true, owner: at(120, 10, 60, 60) },
        // A frame of another origin of the page's site, in the page's process at (300, 0), that keeps a card frame so: its owner is placed in the page's view.
        { id: 'sibling', url: 'https://b.a.test/', parentId: MAIN_FRAME, origin: 'https://b.a.test', owner: owner(300, 0) },
        { id: 'card', url: 'https://vault.vendor.test/card2', parentId: 'sibling', remote: true, holds: true, secrets: { secrets: [box(5, 2, 60, 10)] }, owner: at(310, 20, 80, 20) },
      ],
    });
    const masks = await withDebugger(dbg, (session) => new FrameReads(session).frameMasks());
    expect(masks).toHaveLength(3);
    expect(masks).toEqual(expect.arrayContaining([box(10, 240, 100, 20), box(10, 270, 100, 20), box(310, 20, 80, 20)]));
    expect(sentOf(dbg, 'DOM.getFrameOwner').filter(({ params }) => ['vault', 'adyen'].includes(String(params.frameId))).map(({ sessionId }) => sessionId)).toEqual(['session-donate', 'session-donate']);
    expect(dbg.sent.filter(([, , sessionId]) => sessionId === 'session-adyen')).toEqual([]);
  });

  it("reads a frame of that frame's origin there for its own secret fields, so one its search entered is never blacked out whole, and blacks out whole the secret frame it keeps in a closed shadow root", async () => {
    const at = (x: number, y: number, width: number, height: number) => ({ content: box(x, y, width, height), border: box(x, y, width, height) });
    const dbg = fakeCdpDebugger({
      frames: [
        // Another site's donation form, at (0, 200), whose search counts and enters its one billing frame, and finds the field in it.
        { id: 'donate', url: 'https://donate.other.test/wrapper', parentId: MAIN_FRAME, remote: true, owner: owner(0, 200), secrets: { owners: 1, secrets: [box(15, 35, 50, 10)] } },
        // The billing frame, of the form's origin and in its process, holds a password field and keeps a card frame in a closed shadow root.
        { id: 'billing', url: 'https://donate.other.test/billing', parentId: 'donate', owner: at(10, 30, 180, 60), secrets: { secrets: [box(5, 5, 50, 10)] } },
        { id: 'vault', url: 'https://vault.vendor.test/card', parentId: 'billing', remote: true, holds: true, secrets: { secrets: [box(5, 2, 80, 10)] }, owner: at(10, 60, 100, 20) },
      ],
    });
    const masks = await withDebugger(dbg, (session) => new FrameReads(session).frameMasks());
    expect(masks).toEqual(expect.arrayContaining([box(15, 235, 50, 10), box(10, 260, 100, 20)]));
    expect(masks).not.toContainEqual(box(10, 230, 180, 60));
  });

  it("blacks out whole a frame another site's frame keeps in a closed shadow root for what a screenshot blacks out elsewhere, a shown secret or card field or a payment frame, at any depth, and shows a sign-in step's frame that holds a username field and no secret one", async () => {
    const at = (x: number, y: number, width: number, height: number) => ({ content: box(x, y, width, height), border: box(x, y, width, height) });
    const dbg = fakeCdpDebugger({
      frames: [
        // Another site's form at (0, 200), whose own world counts no frame owner: it keeps its frames in a closed shadow root.
        { id: 'donate', url: 'https://donate.other.test/wrapper', parentId: MAIN_FRAME, remote: true, owner: owner(0, 200) },
        // A sign-in step's frame: a username field, which marks a page read's frame secret, and no secret field yet.
        { id: 'signin', url: 'https://login.partner.test/step1', parentId: 'donate', remote: true, holds: true, owner: at(10, 5, 100, 15) },
        // A vendor's card frame showing its card field.
        { id: 'vault', url: 'https://vault.vendor.test/card', parentId: 'donate', remote: true, holds: true, secrets: { secrets: [box(5, 2, 80, 10)] }, owner: at(10, 25, 100, 15) },
        // A frame before its first document, its owner naming a payment provider's page.
        { id: 'early', url: '', parentId: 'donate', src: 'https://checkoutshopper-test.adyen.com/card', owner: at(10, 45, 100, 15) },
        // A widget whose own document shows nothing secret, holding another site's frame that shows a password field.
        { id: 'widget', url: 'https://widget.other.test/', parentId: 'donate', remote: true, owner: at(120, 5, 70, 40) },
        { id: 'auth', url: 'https://auth.third.test/', parentId: 'widget', remote: true, holds: true, secrets: { secrets: [box(1, 1, 30, 8)] }, owner: at(1, 1, 60, 30) },
        // An ad holding a helper frame it drops after the debugger lists it.
        { id: 'ad', url: 'https://ads.other.test/slot', parentId: 'donate', remote: true, owner: at(120, 60, 70, 30) },
        { id: 'helper', url: 'https://ads.third.test/helper', parentId: 'ad', remote: true, gone: true },
      ],
    });
    const masks = await withDebugger(dbg, (session) => new FrameReads(session).frameMasks());
    expect(masks).toHaveLength(3);
    expect(masks).toEqual(expect.arrayContaining([box(10, 225, 100, 15), box(10, 245, 100, 15), box(120, 205, 70, 40)]));
    expect(masks, 'the sign-in step and the ad stay shown').not.toEqual(expect.arrayContaining([box(10, 205, 100, 15)]));
  });

  it("blacks out whole a frame another site's frame keeps in a closed shadow root that holds a card field, shown or not, as the pod host does, and shows one there that holds only a hidden password field", async () => {
    const at = (x: number, y: number, width: number, height: number) => ({ content: box(x, y, width, height), border: box(x, y, width, height) });
    const dbg = fakeCdpDebugger({
      frames: [
        // Another site's billing form at (0, 200), whose own world counts no frame owner: it keeps its frames in a closed shadow root.
        { id: 'billing', url: 'https://billing.other.test/form', parentId: MAIN_FRAME, remote: true, owner: owner(0, 200) },
        // A vendor's card frame showing its card field.
        { id: 'vault', url: 'https://vault.vendor.test/card', parentId: 'billing', remote: true, holds: true, secrets: { secrets: [box(5, 2, 80, 10)] }, owner: at(10, 10, 180, 20) },
        // A third site's payment step, drawn, whose card section is collapsed: its card field is display: none.
        { id: 'step', url: 'https://pay.third.test/step', parentId: 'billing', remote: true, holds: true, cardField: true, owner: at(10, 40, 180, 20) },
        // A third site's notes frame, drawn, that holds a hidden password field and no card field.
        { id: 'notes', url: 'https://notes.third.test/', parentId: 'billing', remote: true, holds: true, owner: at(10, 70, 180, 20) },
      ],
    });
    const masks = await withDebugger(dbg, (session) => new FrameReads(session).frameMasks());
    expect(masks).toHaveLength(2);
    expect(masks).toEqual(expect.arrayContaining([box(10, 210, 180, 20), box(10, 240, 180, 20)]));
  });

  it("shows a frame another site's frame keeps in a closed shadow root while the frame it holds a card field in draws nothing, a card option not picked, and blacks it out whole once that frame draws", async () => {
    const at = (x: number, y: number, width: number, height: number) => ({ content: box(x, y, width, height), border: box(x, y, width, height) });
    const dbg = fakeCdpDebugger({
      frames: [
        // Another site's billing form at (0, 200), whose own world counts no frame owner: it keeps its frames in a closed shadow root.
        { id: 'billing', url: 'https://billing.other.test/form', parentId: MAIN_FRAME, remote: true, owner: owner(0, 200) },
        // A third site's payment step, drawn, whose card option is a vendor's frame it doesn't draw (display: none).
        { id: 'step', url: 'https://pay.third.test/step', parentId: 'billing', remote: true, owner: at(10, 10, 180, 40) },
        { id: 'option', url: 'https://vault.vendor.test/card', parentId: 'step', remote: true, holds: true, cardField: true, owner: null },
        // The same step where the person picked the card: its vendor's frame draws.
        { id: 'picked', url: 'https://pay.third.test/step?2', parentId: 'billing', remote: true, owner: at(10, 60, 180, 40) },
        { id: 'card', url: 'https://vault.vendor.test/card?2', parentId: 'picked', remote: true, holds: true, cardField: true, owner: at(5, 5, 100, 20) },
      ],
    });
    const masks = await withDebugger(dbg, (session) => new FrameReads(session).frameMasks());
    expect(masks).toEqual([box(10, 260, 180, 40)]);
  });

  it("blacks out whole a frame that keeps a secret frame where its world's search can't reach only when the debugger can't place that frame's owner, which draws, and looks no further where the search counted every frame", async () => {
    const at = (x: number, y: number, width: number, height: number) => ({ content: box(x, y, width, height), border: box(x, y, width, height) });
    const card = { secrets: [box(5, 5, 80, 10)] };
    const dbg = fakeCdpDebugger({
      frames: [
        // A billing form of another site that keeps two card options in a closed shadow root: the one not picked is display: none, so its owner lays out no box.
        { id: 'billing', url: 'https://billing.other.test/form', parentId: MAIN_FRAME, remote: true, owner: owner(0, 200) },
        { id: 'unpicked', url: 'https://vault.vendor.test/card', parentId: 'billing', remote: true, holds: true, secrets: card, owner: null },
        { id: 'picked', url: 'https://vault.vendor.test/card?2', parentId: 'billing', remote: true, holds: true, secrets: card, owner: at(10, 60, 100, 20) },
        // A pledge form whose card frame's owner the debugger finds in no process it asks.
        { id: 'pledge', url: 'https://pledge.other.test/form', parentId: MAIN_FRAME, remote: true, owner: owner(300, 0) },
        { id: 'elsewhere', url: 'https://vault.vendor.test/card?3', parentId: 'pledge', remote: true, holds: true, secrets: card, owner: at(10, 10, 100, 20), unplaced: true },
        // A checkout whose world found its one frame, of the checkout's origin, and entered it: the debugger reads nothing more there.
        { id: 'checkout', url: 'https://checkout.other.test/', parentId: MAIN_FRAME, remote: true, owner: owner(600, 0), secrets: { owners: 1, secrets: [box(5, 5, 50, 10)] } },
        { id: 'fields', url: 'https://checkout.other.test/fields', parentId: 'checkout', owner: at(0, 0, 100, 50), secrets: card },
      ],
    });
    const masks = await withDebugger(dbg, (session) => new FrameReads(session).frameMasks());
    // The billing form stays shown but for its drawn card frame; the pledge form is blacked out whole.
    expect(masks).toHaveLength(3);
    expect(masks).toEqual(expect.arrayContaining([box(10, 260, 100, 20), box(298, -2, 204, 104), box(605, 5, 50, 10)]));
    expect(sentOf(dbg, 'Page.createIsolatedWorld').map(({ params }) => params.frameId)).not.toContain('fields');
  });

  it("blacks out whole a third site's frame inside another site's frame only when the debugger finds in it what a screenshot blacks out elsewhere or a card field, or it sits on a payment provider's host, or the debugger can't look into it, so an ad's creative in its slot stays shown", async () => {
    const at = (x: number, y: number, width: number, height: number) => ({ content: box(x, y, width, height), border: box(x, y, width, height) });
    const dbg = fakeCdpDebugger({
      frames: [
        // An ad slot at (0, 0) whose own world finds one frame it can't enter, a safeframe that fills the slot, which holds the creative.
        { id: 'leader', url: 'https://googleads.g.doubleclick.net/pagead/ads', parentId: MAIN_FRAME, remote: true, owner: owner(0, 0), secrets: { owners: 1, otherSiteFrames: [box(0, 0, 200, 100)] } },
        { id: 'safeframe', url: 'https://tpc.googlesyndication.com/safeframe/container.html', parentId: 'leader', remote: true, owner: at(0, 0, 200, 100) },
        { id: 'creative', url: 'https://ads.third.test/creative', parentId: 'safeframe', remote: true, owner: at(0, 0, 200, 100) },
        // A form of another site at (300, 0) whose world finds three frames it can't enter: a payment provider's card frame, a sign-in frame showing its password field, and one whose read fails.
        { id: 'form', url: 'https://forms.other.test/', parentId: MAIN_FRAME, remote: true, owner: owner(300, 0), secrets: { owners: 3, otherSiteFrames: [box(10, 10, 100, 20), box(10, 40, 100, 20), box(10, 70, 100, 20)] } },
        { id: 'pay', url: 'https://js.stripe.com/v3/elements-inner-card', parentId: 'form', remote: true, owner: at(10, 10, 100, 20) },
        { id: 'signin', url: 'https://login.third.test/', parentId: 'form', remote: true, secrets: { secrets: [box(2, 2, 40, 10)] }, owner: at(10, 40, 100, 20) },
        { id: 'broken', url: 'https://widgets.third.test/', parentId: 'form', remote: true, throws: true, owner: at(10, 70, 100, 20) },
      ],
    });
    const masks = await withDebugger(dbg, (session) => new FrameReads(session).frameMasks());
    expect(masks).toHaveLength(3);
    expect(masks).toEqual(expect.arrayContaining([box(310, 10, 100, 20), box(310, 40, 100, 20), box(310, 70, 100, 20)]));
    expect(masks, "the ad's creative stays shown").not.toContainEqual(box(0, 0, 200, 100));
    expect(dbg.sent.filter(([, , sessionId]) => sessionId === 'session-pay')).toEqual([]);
  });

  it("blacks out whole the frames another site's frame holds that its own world found but the debugger doesn't know, as it can't look into them", async () => {
    const dbg = fakeCdpDebugger({
      frames: [
        // Its world counts two frame owners it can't enter; the debugger knows neither.
        { id: 'widget', url: 'https://widget.other.test/', parentId: MAIN_FRAME, remote: true, owner: owner(0, 0), secrets: { owners: 2, otherSiteFrames: [box(10, 10, 50, 20), box(10, 40, 50, 20)] } },
      ],
    });
    const masks = await withDebugger(dbg, (session) => new FrameReads(session).frameMasks());
    expect(masks).toEqual([box(10, 10, 50, 20), box(10, 40, 50, 20)]);
  });

  it("shows a frame of another site whose frame of its own origin, which its search entered, is gone by the time it is read, blacks out whole one there whose read fails, and still blacks out the card frame it keeps in a closed shadow root", async () => {
    const at = (x: number, y: number, width: number, height: number) => ({ content: box(x, y, width, height), border: box(x, y, width, height) });
    const dbg = fakeCdpDebugger({
      frames: [
        // A donation form of another site at (0, 200) whose helper frame of its own origin is dropped after the debugger lists it.
        { id: 'donate', url: 'https://donate.other.test/wrapper', parentId: MAIN_FRAME, remote: true, owner: owner(0, 200) },
        { id: 'helper', url: 'https://donate.other.test/helper', parentId: 'donate', owner: at(0, 0, 1, 1), gone: true },
        { id: 'vault', url: 'https://vault.vendor.test/card', parentId: 'donate', remote: true, holds: true, secrets: { secrets: [box(5, 5, 80, 10)] }, owner: at(10, 60, 100, 20) },
        // The same form at (300, 0), whose frame of its own origin draws but its world's read fails.
        { id: 'pledge', url: 'https://pledge.other.test/wrapper', parentId: MAIN_FRAME, remote: true, owner: owner(300, 0) },
        { id: 'notes', url: 'https://pledge.other.test/notes', parentId: 'pledge', owner: at(10, 10, 120, 30), throws: true },
      ],
    });
    const masks = await withDebugger(dbg, (session) => new FrameReads(session).frameMasks());
    expect(masks).toHaveLength(2);
    expect(masks).toEqual(expect.arrayContaining([box(10, 260, 100, 20), box(310, 10, 120, 30)]));
  });

  /* A frame Chromium names '' (still loading its first page, or one whose
     page answered 204 and keeps its first document) opens no world of its
     own. It is read in the world of the frame that holds its element,
     through the element, its closed shadow roots included, as the web pod
     reads it, so its secret fields are blacked out where it draws them and
     the rest of it shows, as an empty one still loading does. One whose
     first document that world can't reach (a sandboxed frame's, whose
     origin is opaque) shows when the debugger's describe finds nothing
     written there, as an empty sandboxed ad slot holds, and is blacked out
     whole otherwise. */
  it("reads a frame at no address through its first document in the world of the frame that holds it, so a card field written there, in a closed shadow root on its body too, is blacked out and the rest of it shows, as an empty one still loading does, a sandboxed one included", async () => {
    const field = { secrets: [box(5, 5, 50, 10)] };
    const dbg = fakeCdpDebugger({
      frames: [
        // Its page answered 204, and the page wrote a card field into its first document.
        { id: 'written', url: '', parentId: MAIN_FRAME, src: 'https://a.test/no-content', firstDocument: 'element', secrets: field, owner: owner(0, 0) },
        // The same, the card field in a closed shadow root on its first document's body.
        { id: 'body-root', url: '', parentId: MAIN_FRAME, src: 'https://a.test/no-content', firstDocument: 'bodyRoot', sealed: { secrets: field }, owner: owner(300, 0) },
        // A search box written into one, an empty 204 ad slot, and an ad slot still loading another site's page.
        { id: 'search', url: '', parentId: MAIN_FRAME, src: 'https://a.test/no-content', firstDocument: 'element', owner: owner(0, 200) },
        { id: 'empty', url: '', parentId: MAIN_FRAME, src: 'https://ads.other.test/no-fill', owner: owner(300, 200) },
        { id: 'loading', url: '', parentId: MAIN_FRAME, src: 'https://ads.other.test/slow', owner: owner(600, 200) },
        // A sandboxed one still loading, whose first document no world of the page reaches, and one the debugger finds written into.
        { id: 'sandboxed', url: '', parentId: MAIN_FRAME, src: 'https://ads.other.test/slow', firstDocumentUnreachable: true, owner: owner(600, 0) },
        { id: 'sandboxed-written', url: '', parentId: MAIN_FRAME, src: 'https://a.test/no-content', firstDocument: 'element', firstDocumentUnreachable: true, owner: owner(900, 0) },
      ],
    });
    const masks = await withDebugger(dbg, (session) => new FrameReads(session).frameMasks());
    expect(masks).toHaveLength(3);
    expect(masks).toEqual(expect.arrayContaining([box(5, 5, 50, 10), box(305, 5, 50, 10), box(898, -2, 204, 104)]));
    // No world opens at '': each is read in the page's own, through its element.
    expect(sentOf(dbg, 'Page.createIsolatedWorld').map(({ params }) => params.frameId)).toEqual([MAIN_FRAME]);
  });

  it("blacks out whole a frame at no address inside another site's frame whose first document that site's page wrote a card field into, read in that frame's own world through its element, and shows an ad slot there still loading, a sandboxed one included unless the debugger finds its first document written into", async () => {
    const at = (x: number, y: number, width: number, height: number) => ({ content: box(x, y, width, height), border: box(x, y, width, height) });
    const dbg = fakeCdpDebugger({
      frames: [
        // Another site's checkout at (0, 0) whose own world meets four frames it can't enter.
        { id: 'checkout', url: 'https://checkout.other.test/', parentId: MAIN_FRAME, remote: true, owner: owner(0, 0), secrets: { owners: 4, otherSiteFrames: [box(10, 10, 100, 20), box(10, 40, 100, 20), box(10, 70, 100, 20), box(110, 10, 80, 20)] } },
        // Its frame whose page answered 204, into whose first document its page wrote a card field, and an ad slot there still loading.
        { id: 'written', url: '', parentId: 'checkout', src: 'https://checkout.other.test/no-content', firstDocument: 'element', cardField: true, owner: at(10, 10, 100, 20) },
        { id: 'slot', url: '', parentId: 'checkout', src: 'https://ads.third.test/slot', owner: at(10, 40, 100, 20) },
        // A sandboxed ad slot whose ad server answered 204, whose first document the checkout's world can't reach, and one the debugger finds written into.
        { id: 'sandboxed', url: '', parentId: 'checkout', src: 'https://ads.third.test/no-fill', firstDocumentUnreachable: true, owner: at(10, 70, 100, 20) },
        { id: 'sandboxed-written', url: '', parentId: 'checkout', src: 'https://checkout.other.test/no-content', firstDocument: 'element', firstDocumentUnreachable: true, owner: at(110, 10, 80, 20) },
      ],
    });
    const masks = await withDebugger(dbg, (session) => new FrameReads(session).frameMasks());
    expect(masks).toEqual([box(10, 10, 100, 20), box(110, 10, 80, 20)]);
    // Read in the checkout's own world, on its own session; none opens at ''.
    const worlds = sentOf(dbg, 'Page.createIsolatedWorld').map(({ params, sessionId }) => [params.frameId, sessionId]);
    expect(worlds).toContainEqual(['checkout', 'session-checkout']);
    expect(worlds.map(([frameId]) => frameId)).not.toEqual(expect.arrayContaining(['written']));
    expect(worlds.map(([frameId]) => frameId)).not.toEqual(expect.arrayContaining(['slot']));
  });

  /* A frame read at its first document shows what that document held then.
     A page that commits there later, before the capture, may draw what the
     read never saw, so once the capture is taken the screenshot asks
     whether each such frame still keeps that document. */
  it("names, once the capture is taken, each frame it read at its first document that has since left it, by the border of the frame the page holds it in: one whose page committed in another process, one whose page committed in the page's own, and one inside another site's frame; and none that stays there, a sandboxed one included, nor one read in its own world", async () => {
    const at = (x: number, y: number, width: number, height: number) => ({ content: box(x, y, width, height), border: box(x, y, width, height) });
    const frames: FakeFrame[] = [
      { id: 'card', url: '', parentId: MAIN_FRAME, src: 'https://billing.other.test/card', owner: owner(0, 0) },
      { id: 'late', url: '', parentId: MAIN_FRAME, src: 'https://a.test/late', owner: owner(300, 0) },
      { id: 'slow', url: '', parentId: MAIN_FRAME, src: 'https://ads.other.test/slow', owner: owner(600, 0) },
      { id: 'sandboxed', url: '', parentId: MAIN_FRAME, src: 'https://ads.other.test/slow', firstDocumentUnreachable: true, owner: owner(900, 0) },
      // Another site's article whose own world meets one frame it can't enter: an ad slot still loading.
      { id: 'news', url: 'https://news.other.test/', parentId: MAIN_FRAME, remote: true, owner: owner(0, 200), secrets: { owners: 1, otherSiteFrames: [box(10, 10, 100, 20)] } },
      { id: 'slot', url: '', parentId: 'news', src: 'https://ads.third.test/slot', owner: at(10, 10, 100, 20) },
      { id: 'widget', url: 'https://widgets.other.test/w', parentId: MAIN_FRAME, remote: true, owner: owner(300, 200) },
    ];
    const dbg = fakeCdpDebugger({ frames });
    const named = (id: string) => frames.find((frame) => frame.id === id)!;
    const left = await withDebugger(dbg, async (session) => {
      const reads = new FrameReads(session);
      expect(await reads.frameMasks()).toEqual([]);
      expect(await reads.leftFirstDocuments()).toEqual([]);
      Object.assign(named('card'), { url: named('card').src, remote: true });
      Object.assign(named('late'), { url: named('late').src });
      Object.assign(named('slot'), { url: named('slot').src, remote: true });
      return reads.leftFirstDocuments();
    });
    expect(left).toEqual([box(-2, -2, 204, 104), box(298, -2, 204, 104), box(-2, 198, 204, 104)]);
  });

  /* A frame whose first document no world reads, as a sandboxed one keeps,
     shows when the debugger finds nothing written there, and is asked the
     same once the capture is taken. */
  it("names, once the capture is taken, a sandboxed frame it found blank at its first document that has since left it, by its own border: one in the page, and one the page wrote into its own frame still at its first document, where no world opens, so only the debugger's describe found it blank", async () => {
    const at = (x: number, y: number, width: number, height: number) => ({ content: box(x, y, width, height), border: box(x, y, width, height) });
    const frames: FakeFrame[] = [
      { id: 'sandboxed', url: '', parentId: MAIN_FRAME, src: 'https://ads.other.test/slow', firstDocumentUnreachable: true, owner: owner(0, 0) },
      // The page's own frame whose page answered 204, and a sandboxed ad slot still loading that the page wrote into its first document.
      { id: 'holder', url: '', parentId: MAIN_FRAME, origin: 'https://a.test', src: 'https://a.test/no-content', firstDocument: 'element', owner: owner(300, 0) },
      { id: 'slot', url: '', parentId: 'holder', src: 'https://ads.other.test/slot', firstDocumentUnreachable: true, owner: at(310, 10, 100, 20) },
    ];
    const dbg = fakeCdpDebugger({ frames });
    const named = (id: string) => frames.find((frame) => frame.id === id)!;
    const left = await withDebugger(dbg, async (session) => {
      const reads = new FrameReads(session);
      expect(await reads.frameMasks()).toEqual([]);
      expect(await reads.leftFirstDocuments()).toEqual([]);
      Object.assign(named('sandboxed'), { url: named('sandboxed').src, remote: true });
      Object.assign(named('slot'), { url: named('slot').src, remote: true });
      return reads.leftFirstDocuments();
    });
    expect(left).toEqual([box(-2, -2, 204, 104), box(310, 10, 100, 20)]);
    // No world opens at '': the holder's own is refused, so the slot is read through the debugger's describe alone.
    expect(sentOf(dbg, 'Page.createIsolatedWorld').map(({ params }) => params.frameId)).toEqual([MAIN_FRAME]);
  });

  it("counts a frame it read at its first document as left when the debugger can't say it is still there: the frame is gone, or the debugger let go", async () => {
    const frames: FakeFrame[] = [
      { id: 'card', url: '', parentId: MAIN_FRAME, src: 'https://billing.other.test/card', owner: owner(0, 0) },
      { id: 'slow', url: '', parentId: MAIN_FRAME, src: 'https://ads.other.test/slow', owner: owner(300, 0) },
    ];
    const dbg = fakeCdpDebugger({ frames });
    await withDebugger(dbg, async (session) => {
      const reads = new FrameReads(session);
      await reads.frameMasks();
      frames[0].gone = true;
      expect(await reads.leftFirstDocuments()).toEqual([box(-2, -2, 204, 104)]);
      dbg.detach();
      expect(await reads.leftFirstDocuments()).toEqual([box(-2, -2, 204, 104), box(298, -2, 204, 104)]);
    });
  });

  /* Auto-attach may name a frame of another site '' while its navigation
     commits. Such a frame runs in a process of its own, which holds no
     first document of the page's, so it is read in its own world, which
     reads its frame tree first, and only its secret fields are blacked
     out. */
  it("reads a frame of another site that auto-attach named at no address in its own world, as its frame tree names it, and blacks out its secret fields alone", async () => {
    const dbg = fakeCdpDebugger({ frames: [{ ...WIDGET, url: 'https://checkout.other.test/pay', attachedAt: '', owner: owner(0, 0), secrets: secret }] });
    const masks = await withDebugger(dbg, (session) => new FrameReads(session).frameMasks());
    expect(masks).toEqual([box(5, 5, 50, 10)]);
    expect(sentOf(dbg, 'Page.createIsolatedWorld').map(({ params, sessionId }) => [params.frameId, sessionId])).toContainEqual(['widget', 'session-widget']);
  });

  it("blacks out whole a payment provider's frame, which no world opens in, and keeps each mask inside its frame", async () => {
    const dbg = fakeCdpDebugger({
      frames: [
        { ...STRIPE, owner: owner(0, 0) },
        // Its world counts one frame it can't enter, which the debugger doesn't know, so it is blacked out whole where that world places it.
        { ...WIDGET, owner: owner(0, 200), secrets: { owners: 1, secrets: [box(150, 80, 100, 100)], otherSiteFrames: [box(-20, 0, 40, 40)] } },
      ],
    });
    const masks = await withDebugger(dbg, (session) => new FrameReads(session).frameMasks());
    expect(masks).toEqual([box(-2, -2, 204, 104), box(150, 280, 50, 20), box(0, 200, 20, 40)]);
    expect(sentOf(dbg, 'Page.createIsolatedWorld').map(({ params }) => params.frameId).sort()).toEqual([MAIN_FRAME, 'widget']);
  });

  it("reads Stripe's pricing table frame in its own world as any other site's frame, so it stays shown, and blacks out whole an Elements frame beside it", async () => {
    const table = { id: 'table', url: 'https://js.stripe.com/v3/pricing-table-app-571b0a144212181e10972b71c823806cd7d52fc3.html', parentId: MAIN_FRAME, remote: true, owner: owner(0, 300) };
    const dbg = fakeCdpDebugger({ frames: [{ ...STRIPE, owner: owner(0, 0) }, table] });
    const masks = await withDebugger(dbg, (session) => new FrameReads(session).frameMasks());
    expect(masks).toEqual([box(-2, -2, 204, 104)]);
    expect(sentOf(dbg, 'Page.createIsolatedWorld').map(({ params }) => params.frameId).sort()).toEqual([MAIN_FRAME, 'table']);
  });

  it("blacks out a card field the page's own frame keeps in a closed shadow root of its own document, which the page's search enters but can't see into", async () => {
    const dbg = fakeCdpDebugger({
      frames: [
        // The page's own checkout frame, in its process, whose card field sits in a closed shadow root.
        { id: 'same', url: 'https://a.test/checkout', parentId: MAIN_FRAME, origin: 'https://a.test', owner: owner(0, 0), sealed: { secrets: { secrets: [box(5, 5, 50, 10)] } } },
      ],
    });
    const masks = await withDebugger(dbg, (session) => new FrameReads(session).frameMasks());
    expect(masks).toEqual([box(5, 5, 50, 10)]);
    const described = sentOf(dbg, 'DOM.describeNode').filter(({ params }) => params.objectId === 'doc:same');
    expect(described.map(({ params, sessionId }) => [params.depth, params.pierce, sessionId])).toEqual([[-1, true, undefined]]);
  });

  it("blacks out a card field another site's frame keeps in a closed shadow root, and one the page keeps in its own, each read once the debugger hands the root to the world that reads its document", async () => {
    const dbg = fakeCdpDebugger({
      main: { sealed: { secrets: { secrets: [box(10, 400, 200, 30)] } } },
      frames: [
        // A checkout form of another site whose card field sits in a closed shadow root.
        { ...WIDGET, owner: owner(0, 0), sealed: { secrets: { secrets: [box(5, 5, 50, 10)] } } },
        // A news widget that keeps no closed root.
        { id: 'news', url: 'https://news.other.test/', parentId: MAIN_FRAME, remote: true, owner: owner(300, 0) },
      ],
    });
    const masks = await withDebugger(dbg, (session) => new FrameReads(session).frameMasks());
    expect(masks).toHaveLength(2);
    expect(masks).toEqual(expect.arrayContaining([box(5, 5, 50, 10), box(10, 400, 200, 30)]));
    // Each document described whole, closed roots included, on the session that reads it.
    const described = sentOf(dbg, 'DOM.describeNode').filter(({ params }) => String(params.objectId).startsWith('doc:'));
    expect(described.map(({ params, sessionId }) => [params.objectId, params.depth, params.pierce, sessionId])).toEqual(expect.arrayContaining([
      ['doc:widget', -1, true, 'session-widget'], ['doc:news', -1, true, 'session-news'], [`doc:${MAIN_FRAME}`, -1, true, undefined],
    ]));
    // Only the closed roots are handed over, each into the world on its own frame's session.
    const resolved = sentOf(dbg, 'DOM.resolveNode').map(({ params, sessionId }) => [params.backendNodeId, sessionId]);
    expect(resolved).toEqual(expect.arrayContaining([[7000, undefined], [7001, 'session-widget']]));
    expect(resolved).toHaveLength(2);
  });

  it("blacks out whole a frame another site's frame keeps where its search can't reach that holds a card field in a closed shadow root of its own", async () => {
    const at = (x: number, y: number, width: number, height: number) => ({ content: box(x, y, width, height), border: box(x, y, width, height) });
    const dbg = fakeCdpDebugger({
      frames: [
        // Another site's billing form at (0, 200), whose own world counts no frame owner.
        { id: 'billing', url: 'https://billing.other.test/form', parentId: MAIN_FRAME, remote: true, owner: owner(0, 200) },
        // A third site's payment step there, which keeps its card field, not shown, in a closed shadow root.
        { id: 'step', url: 'https://pay.third.test/step', parentId: 'billing', remote: true, sealed: { cardField: true }, owner: at(10, 40, 180, 20) },
        // A third site's notes frame there, which keeps nothing secret in its closed root.
        { id: 'notes', url: 'https://notes.third.test/', parentId: 'billing', remote: true, sealed: {}, owner: at(10, 70, 180, 20) },
      ],
    });
    expect(await withDebugger(dbg, (session) => new FrameReads(session).frameMasks())).toEqual([box(10, 240, 180, 20)]);
  });

  it("fails when the debugger can't place a frame's owner, other than one that draws nothing, rather than leave that frame's secret fields uncovered", async () => {
    // A payment frame in a closed shadow root whose owner the debugger can't place.
    const dbg = fakeCdpDebugger({ frames: [{ ...STRIPE, owner: owner(0, 0), unplaced: true }] });
    await expect(withDebugger(dbg, (session) => new FrameReads(session).frameMasks())).rejects.toThrow('does not belong to the target');
    // One that draws nothing, or is gone, has nothing to black out.
    const gone = fakeCdpDebugger({ frames: [{ ...STRIPE, owner: null }, { ...WIDGET, owner: owner(300, 0), gone: true }] });
    expect(await withDebugger(gone, (session) => new FrameReads(session).frameMasks())).toEqual([]);
  });

  it("blacks out the card field the page keeps in a closed shadow root of a document with more children under one element than a call can spread, beside a frame's masks", async () => {
    const dbg = fakeCdpDebugger({
      main: { described: { children: 130_000 }, sealed: { secrets: { secrets: [box(10, 400, 200, 30)] } } },
      frames: [{ ...WIDGET, owner: owner(300, 0), secrets: secret }],
    });
    const masks = await withDebugger(dbg, (session) => new FrameReads(session).frameMasks());
    expect(masks).toEqual(expect.arrayContaining([box(305, 5, 50, 10), box(10, 400, 200, 30)]));
    expect(masks).toHaveLength(2);
  });

  it(`keeps the frames' masks while the describe of the page's own document runs past FRAME_READ_MS, inside a page read's ${PAGE_READ_TIMEOUT_MS} ms, and fails once it runs past that`, async () => {
    const page = (ms: number) => fakeCdpDebugger({
      main: { described: { ms }, sealed: { secrets: { secrets: [box(10, 400, 200, 30)] } } },
      frames: [{ ...WIDGET, owner: owner(300, 0), secrets: secret }],
    });
    vi.useFakeTimers();
    try {
      const slow = withDebugger(page(FRAME_READ_MS * 2), (session) => new FrameReads(session).frameMasks());
      await vi.advanceTimersByTimeAsync(FRAME_READ_MS * 3);
      expect(await slow).toEqual(expect.arrayContaining([box(305, 5, 50, 10), box(10, 400, 200, 30)]));
      const late = withDebugger(page(PAGE_READ_TIMEOUT_MS * 2), (session) => new FrameReads(session).frameMasks()).then(() => 'masked', (error: Error) => error.message);
      await vi.advanceTimersByTimeAsync(PAGE_READ_TIMEOUT_MS + FRAME_READ_MS);
      expect(await late).toBe('the frame did not answer in time');
    } finally {
      vi.useRealTimers();
    }
  });

  it('places every mask where its frame draws once the reads are done, so a frame that moves while another frame stalls them is blacked out where it moved to', async () => {
    const dbg = fakeCdpDebugger({ frames: [{ ...STRIPE, owner: owner(0, 0) }, { ...WIDGET, owner: owner(300, 0), hangs: true }] });
    vi.useFakeTimers();
    try {
      const masks = withDebugger(dbg, (session) => new FrameReads(session).frameMasks());
      await vi.advanceTimersByTimeAsync(FRAME_READ_MS / 2);
      // An ad loads above the card frame and pushes it down.
      dbg.page.frames[1].owner = owner(0, 150);
      await vi.advanceTimersByTimeAsync(FRAME_READ_MS);
      expect(await masks).toEqual([box(-2, 148, 204, 104), box(298, -2, 204, 104)]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('FrameReads.focusRead', () => {
  const read = (dbg: FakeCdpDebugger) => withDebugger(dbg, (session) => new FrameReads(session).focusRead());
  const token = async (dbg: FakeCdpDebugger) => (await read(dbg))?.token ?? null;
  const place = async (dbg: FakeCdpDebugger) => (await read(dbg))?.place ?? 'unread';
  /* The page's world sees the focus rest on a frame element it can't read into. */
  const onFrame = { secret: false, otherSite: true, sealed: false };

  it("names the element of a payment provider's frame the focus rests in, which no world opens in, so a focus that moves from one such frame to another while a card waits changes the token", async () => {
    // The card number's frame and the security code's, each its own frame element in the page (nodes 21 and 22).
    const dbg = fakeCdpDebugger({
      main: { focus: onFrame, focused: 21 },
      frames: [{ ...STRIPE, id: 'number' }, { ...STRIPE, id: 'cvc', url: 'https://js.stripe.com/v3/elements-inner-cvc' }],
      focusedOwnerOf: 'number',
    });
    const first = await token(dbg);
    expect(first).toBe(`${MAIN_FRAME}:21`);
    expect(await token(dbg), 'the focus stays').toBe(first);
    dbg.page.frames[0].focused = 22;
    dbg.page.focusedOwnerOf = 'cvc';
    expect(await token(dbg)).toBe(`${MAIN_FRAME}:22`);
    expect(sentOf(dbg, 'Page.createIsolatedWorld').map(({ params }) => params.frameId)).toEqual([MAIN_FRAME, MAIN_FRAME, MAIN_FRAME]);
  });

  it("names the node the focus rests on in a frame of yet another site inside another site's frame, read in that frame's own world, so a focus that moves from one such frame to another changes the token", async () => {
    const dbg = fakeCdpDebugger({
      main: { focus: onFrame },
      // The widget's own world sees the focus rest on the element of one of its two frames of a third site.
      frames: [
        { ...WIDGET, focus: onFrame, focused: 31, focusedOwnerOf: 'inner-a' },
        { id: 'inner-a', url: 'https://c.test/fields', parentId: 'widget', remote: true, focused: 5 },
        { id: 'inner-b', url: 'https://c.test/fields', parentId: 'widget', remote: true, focused: 5 },
      ],
      focusedOwnerOf: 'widget',
    });
    expect(await read(dbg)).toEqual({ token: 'inner-a:5', place: 'frame', frames: [WIDGET.url, 'https://c.test/fields'] });
    dbg.page.frames[1].focusedOwnerOf = 'inner-b';
    expect(await token(dbg)).toBe('inner-b:5');
    expect(sentOf(dbg, 'Page.createIsolatedWorld').map(({ params }) => params.frameId)).toEqual(expect.arrayContaining(['inner-a', 'inner-b']));
    // A third site's frame the debugger names no frame of: the widget's element of it.
    dbg.page.frames[1].focusedOwnerOf = null;
    expect(await token(dbg)).toBe('widget:31');
  });

  it('names the frame element the focus rests on when the debugger names no frame of it, or the frame went before its world opened', async () => {
    const noFrame = fakeCdpDebugger({ main: { focus: onFrame, focused: 41 }, frames: [WIDGET], focusedOwnerOf: null });
    expect(await token(noFrame)).toBe(`${MAIN_FRAME}:41`);
    const gone = fakeCdpDebugger({ main: { focus: onFrame, focused: 42 }, frames: [WIDGET], focusedOwnerOf: 'gone' });
    expect(await token(gone)).toBe(`${MAIN_FRAME}:42`);
  });

  it('names the deepest node it reaches when the focus sits past the closed shadow roots it follows', async () => {
    const sealed = { secret: false, otherSite: false, sealed: true };
    const dbg = fakeCdpDebugger({ main: { focus: sealed, closedRoots: Array.from({ length: 12 }, () => sealed), focused: 51 } });
    expect(await token(dbg)).toBe(`${MAIN_FRAME}:51`);
    expect(sentOf(dbg, 'DOM.resolveNode').length).toBeGreaterThan(1);
  });

  it(`leaves the focus out while nothing has it, and reads nothing when the read takes longer than ${FRAME_READ_MS} ms`, async () => {
    expect(await read(fakeCdpDebugger())).toEqual({ token: null, place: 'outside', frames: [] });
    const hung = fakeCdpDebugger({ main: { focus: onFrame, focused: 61 }, frames: [{ ...WIDGET, hangs: true }], focusedOwnerOf: 'widget' });
    expect(await read(hung)).toBeNull();
  });

  /* An element the page's world sees the focus rest on that may keep a closed shadow root. */
  const sealed = { secret: false, otherSite: false, sealed: true };
  const plain = { secret: false, otherSite: false, sealed: false };

  it("says where the focus rests past what the page's world sees, for focus_on: outside a closed root, on a node inside one, or in a frame one keeps, of another site or of the page's own origin, which it names by address", async () => {
    // A host whose closed root doesn't hold the focus, and none at all.
    expect(await place(fakeCdpDebugger({ main: { focus: sealed, focused: 71 } }))).toBe('outside');
    expect(await place(fakeCdpDebugger({ main: { focus: plain, focused: 71 } }))).toBe('outside');
    // A node inside a closed root, two deep.
    const inRoot = fakeCdpDebugger({ main: { focus: sealed, closedRoots: [sealed, plain], focused: 72 } });
    expect(await read(inRoot)).toEqual({ token: `${MAIN_FRAME}:72`, place: 'closed root', frames: [] });
    // A frame of another site a closed root keeps.
    const otherSite = fakeCdpDebugger({ main: { focus: sealed, closedRoots: [onFrame] }, frames: [{ ...WIDGET, focused: 3 }], focusedOwnerOf: 'widget' });
    expect(await read(otherSite)).toEqual({ token: 'widget:3', place: 'frame', frames: [WIDGET.url] });
    // A frame of the page's own origin a closed root keeps, which the world follows into.
    const ownOrigin = fakeCdpDebugger({
      main: { focus: sealed, closedRoots: [plain], focusInFrame: 'form', focused: 73 },
      frames: [{ id: 'form', url: 'https://a.test/form?step=2', parentId: MAIN_FRAME, origin: 'https://a.test' }],
    });
    expect(await read(ownOrigin)).toEqual({ token: `${MAIN_FRAME}:73`, place: 'frame', frames: ['https://a.test/form?step=2'] });
    expect(sentOf(ownOrigin, 'Runtime.callFunctionOn').map(({ params }) => String(params.functionDeclaration))).toContainEqual(expect.stringContaining('"kind":"focusedOwner"'));
    // Its element names no frame the debugger knows: in a frame all the same, named by none.
    const unnamed = fakeCdpDebugger({ main: { focus: sealed, closedRoots: [plain], focusInFrame: '', focused: 73 } });
    expect(await read(unnamed)).toEqual({ token: `${MAIN_FRAME}:73`, place: 'frame', frames: [] });
    // A frame of another site the page's own document holds, as the world sees too.
    expect(await place(fakeCdpDebugger({ main: { focus: onFrame }, frames: [{ ...WIDGET, focused: 3 }], focusedOwnerOf: 'widget' }))).toBe('frame');
  });

  it('names each frame the focus sits in below the page, outermost first: a frame of the page\'s own origin a closed root keeps, and the frame of another site inside it that holds the focus', async () => {
    const dbg = fakeCdpDebugger({
      main: { focus: sealed, closedRoots: [onFrame] },
      frames: [
        { id: 'shell', url: 'https://a.test/shell', parentId: MAIN_FRAME, origin: 'https://a.test' },
        { ...WIDGET, parentId: 'shell', focused: 3 },
      ],
      focusedOwnerOf: 'widget',
    });
    expect(await read(dbg)).toEqual({ token: 'widget:3', place: 'frame', frames: ['https://a.test/shell', WIDGET.url] });
  });

  it('counts a focus past the closed roots it follows, or in a frame it then fails to read, as one in a frame it doesn\'t list, and names the frame it fails to read', async () => {
    expect(await read(fakeCdpDebugger({ main: { focus: sealed, closedRoots: Array.from({ length: 12 }, () => sealed), focused: 51 } }))).toEqual({ token: `${MAIN_FRAME}:51`, place: 'frame', frames: [] });
    const failing = fakeCdpDebugger({ main: { focus: sealed, closedRoots: [onFrame], focused: 74 }, frames: [{ ...WIDGET, throws: true }], focusedOwnerOf: 'widget' });
    expect(await read(failing)).toEqual({ token: `${MAIN_FRAME}:74`, place: 'frame', frames: [WIDGET.url] });
    // A payment provider's frame, where no world opens.
    const payment = fakeCdpDebugger({ main: { focus: sealed, closedRoots: [onFrame], focused: 75 }, frames: [STRIPE], focusedOwnerOf: 'card' });
    expect(await read(payment)).toEqual({ token: `${MAIN_FRAME}:75`, place: 'frame', frames: [STRIPE.url] });
  });
});

describe('FrameReads.frameSecrets', () => {
  /* What a page read's world left for the debugger: each listed frame by its place, its owner's path and its address, unread and not found secret. */
  const look = (frames: FakeFrame[], more: Partial<SecretLook> = {}): SecretLook => ({
    frames: frames.map((frame, at) => ({ at, path: frame.path!, url: frame.url, read: false, worldSecret: false })), unplaced: [], nestedUnplaced: [], unlisted: [], readUrls: [], ...more,
  });
  /* What the look decided, by place or address: true for a frame it found
     secret, false for one it looked into, with every frame inside it, and
     found clean, null for one the world read as still loading whose first
     document the page wrote into; a frame it couldn't look into is
     missing. */
  const decided = <K extends string | number>(found: ReadonlyMap<K, boolean | null>) => Object.fromEntries(found);
  const secrets = (dbg: FakeCdpDebugger, request: SecretLook, ms: number = FRAMES_PHASE_MS) =>
    withDebugger(dbg, (session) => new FrameReads(session).frameSecrets(request, Date.now() + ms));
  const worldsOf = (dbg: FakeCdpDebugger) => sentOf(dbg, 'Page.createIsolatedWorld').map(({ params, sessionId }) => [params.frameId, sessionId]);

  it("finds a card field in another site's frame on a host on no list, in a frame of the shop's own other host in the page's process, and a framed sign-in form, each in its own world, and none in an ad, a video, a chat widget, a Google sign-in button or a newsletter box", async () => {
    const frames: FakeFrame[] = [
      { id: 'vault', url: 'https://vault.vendor.test/card', parentId: MAIN_FRAME, remote: true, holds: true, path: [0] },
      { id: 'pci', url: 'https://secure.a.test/payments/card', parentId: MAIN_FRAME, origin: 'https://secure.a.test', holds: true, path: [1] },
      { id: 'signin', url: 'https://login.partner.test/frame', parentId: MAIN_FRAME, remote: true, holds: true, path: [2] },
      { id: 'ad', url: 'https://ads.other.test/banner', parentId: MAIN_FRAME, remote: true, path: [3] },
      { id: 'video', url: 'https://video.other.test/embed/7', parentId: MAIN_FRAME, remote: true, path: [4] },
      { id: 'chat', url: 'https://chat.other.test/widget', parentId: MAIN_FRAME, remote: true, path: [5] },
      { id: 'gsi', url: 'https://accounts.google.com/gsi/button', parentId: MAIN_FRAME, remote: true, path: [6] },
      { id: 'news', url: 'https://forms.other.test/newsletter', parentId: MAIN_FRAME, remote: true, path: [7] },
    ];
    const dbg = fakeCdpDebugger({ frames });
    const found = await secrets(dbg, look(frames));
    expect(decided(found.frames)).toEqual({ 0: true, 1: true, 2: true, 3: false, 4: false, 5: false, 6: false, 7: false });
    expect(worldsOf(dbg)).toEqual(expect.arrayContaining([
      [MAIN_FRAME, undefined], ['vault', 'session-vault'], ['pci', undefined], ['signin', 'session-signin'], ['gsi', 'session-gsi'], ['news', 'session-news'],
    ]));
  });

  it("finds a payment frame or a card field in a frame of yet another site inside another site's frame, through that frame's own auto-attach, and opens no world in, or attaches inside, a payment frame", async () => {
    const frames: FakeFrame[] = [
      // A donation form of another site whose card fields are a payment provider's frames.
      { id: 'donate', url: 'https://donate.other.test/form', parentId: MAIN_FRAME, remote: true, holds: null, path: [0] },
      { id: 'card', url: 'https://js.stripe.com/v3/elements-inner-card', parentId: 'donate', remote: true },
      // A checkout of another site whose card field is a vendor's frame on no list.
      { id: 'checkout', url: 'https://checkout.other.test/', parentId: MAIN_FRAME, remote: true, holds: null, path: [1] },
      { id: 'fields', url: 'https://vault.vendor.test/card', parentId: 'checkout', remote: true, holds: true },
      // An ad that holds another ad.
      { id: 'ad', url: 'https://ads.other.test/banner', parentId: MAIN_FRAME, remote: true, holds: null, path: [2] },
      { id: 'slot', url: 'https://ads.third.test/slot', parentId: 'ad', remote: true, holds: false },
      // A payment provider's frame on the page itself.
      { id: 'paypal', url: 'https://www.paypal.com/smart/buttons', parentId: MAIN_FRAME, remote: true, holds: false, path: [3] },
    ];
    const dbg = fakeCdpDebugger({ frames });
    const found = await secrets(dbg, look(frames.filter((frame) => frame.path)));
    expect(decided(found.frames)).toEqual({ 0: true, 1: true, 2: false, 3: true });
    expect(sentOf(dbg, 'Target.setAutoAttach').map(({ sessionId }) => sessionId)).toEqual(expect.arrayContaining([undefined, 'session-donate', 'session-checkout', 'session-ad']));
    for (const payment of ['session-card', 'session-paypal']) expect(dbg.sent.filter(([, , sessionId]) => sessionId === payment), payment).toEqual([]);
    expect(worldsOf(dbg).map(([frameId]) => frameId)).not.toEqual(expect.arrayContaining(['card']));
    expect(worldsOf(dbg).map(([frameId]) => frameId)).not.toEqual(expect.arrayContaining(['paypal']));
  });

  it("finds a payment frame or a card field in a frame another site's frame keeps where its own world finds none (a closed shadow root), through the frames the debugger knows in it, and none in an ad holding an ad there", async () => {
    const frames: FakeFrame[] = [
      // A donation form of another site whose world sees no frame: it keeps a vendor's card frame in a closed shadow root.
      { id: 'donate', url: 'https://donate.other.test/wrapper', parentId: MAIN_FRAME, remote: true, holds: false, path: [0] },
      { id: 'vault', url: 'https://vault.vendor.test/card', parentId: 'donate', remote: true, holds: true },
      // The same with a payment provider's frame.
      { id: 'pay', url: 'https://donate.other.test/pay', parentId: MAIN_FRAME, remote: true, holds: false, path: [1] },
      { id: 'adyen', url: 'https://checkoutshopper-test.adyen.com/card', parentId: 'pay', remote: true },
      // A billing form of another site that keeps a frame of its own origin, in its process, holding a card field.
      { id: 'billing', url: 'https://billing.other.test/', parentId: MAIN_FRAME, remote: true, holds: false, path: [2] },
      { id: 'number', url: 'https://billing.other.test/number', parentId: 'billing', holds: true },
      // An ad whose world finds nothing, holding another ad.
      { id: 'ad', url: 'https://ads.other.test/banner', parentId: MAIN_FRAME, remote: true, holds: false, path: [3] },
      { id: 'slot', url: 'https://ads.third.test/slot', parentId: 'ad', remote: true, holds: false },
    ];
    const dbg = fakeCdpDebugger({ frames });
    const found = await secrets(dbg, look(frames.filter((frame) => frame.path)));
    expect(decided(found.frames)).toEqual({ 0: true, 1: true, 2: true, 3: false });
    expect(worldsOf(dbg)).toEqual(expect.arrayContaining([['vault', 'session-vault'], ['number', 'session-billing']]));
    expect(dbg.sent.filter(([, , sessionId]) => sessionId === 'session-adyen')).toEqual([]);
  });

  it("finds a payment provider's frame still loading in a frame another site's frame keeps in a closed shadow root, by the address its owner names, and none in an ordinary frame still loading there", async () => {
    const frames: FakeFrame[] = [
      // A donation form of another site whose world sees no frame: in a closed shadow root it keeps an iframe naming a payment provider's address, still at its first about:blank.
      { id: 'donate', url: 'https://donate.other.test/wrapper', parentId: MAIN_FRAME, remote: true, holds: false, path: [0] },
      { id: 'loading', url: 'about:blank', origin: 'https://donate.other.test', parentId: 'donate', src: 'https://checkoutshopper-test.adyen.com/checkoutshopper/securedfields/card.html' },
      // The same before its first document, at '', and an object naming the provider's address relative to the form's.
      { id: 'pay', url: 'https://pay.other.test/wrapper', parentId: MAIN_FRAME, remote: true, holds: false, path: [1] },
      { id: 'early', url: '', parentId: 'pay', ownerTag: 'object', src: '//checkoutshopper-test.adyen.com/card' },
      // A news widget of another site keeping an ad still loading.
      { id: 'news', url: 'https://news.other.test/widget', parentId: MAIN_FRAME, remote: true, holds: false, path: [2] },
      { id: 'slot', url: 'about:blank', origin: 'https://news.other.test', parentId: 'news', src: 'https://ads.third.test/slot' },
    ];
    const dbg = fakeCdpDebugger({ frames });
    const found = await secrets(dbg, look(frames.filter((frame) => frame.path)));
    // A frame still loading holds no field yet: the ad is judged by its owner's address alone.
    expect(decided(found.frames)).toEqual({ 0: true, 1: true, 2: false });
    // No world opens in a frame about to show a payment provider's page.
    expect(worldsOf(dbg).map(([frameId]) => frameId)).not.toEqual(expect.arrayContaining(['loading']));
    expect(sentOf(dbg, 'DOM.getFrameOwner').filter(({ params }) => ['loading', 'early'].includes(String(params.frameId))).map(({ sessionId }) => sessionId))
      .toEqual(['session-donate', 'session-pay']);
  });

  it("finds a card field in a frame inside another site's frame as soon as its world answers, though a frame beside it never answers", async () => {
    const frames: FakeFrame[] = [
      { id: 'checkout', url: 'https://checkout.other.test/', parentId: MAIN_FRAME, remote: true, holds: null, path: [0] },
      { id: 'tracker', url: 'https://ads.third.test/pixel', parentId: 'checkout', remote: true, hangs: true },
      { id: 'fields', url: 'https://vault.vendor.test/card', parentId: 'checkout', remote: true, holds: true },
    ];
    const found = await secrets(fakeCdpDebugger({ frames }), look(frames.filter((frame) => frame.path)));
    expect(decided(found.frames)).toEqual({ 0: true });
  });

  it("leaves out a frame that holds a frame it couldn't look into, though it found nothing in the rest", async () => {
    const frames: FakeFrame[] = [
      { id: 'checkout', url: 'https://checkout.other.test/', parentId: MAIN_FRAME, remote: true, holds: null, path: [0] },
      { id: 'tracker', url: 'https://ads.third.test/pixel', parentId: 'checkout', remote: true, hangs: true },
      { id: 'video', url: 'https://video.other.test/embed', parentId: MAIN_FRAME, remote: true, path: [1] },
    ];
    vi.useFakeTimers();
    try {
      const found = secrets(fakeCdpDebugger({ frames }), look(frames.filter((frame) => frame.path)));
      await vi.advanceTimersByTimeAsync(FRAMES_PHASE_MS);
      expect(decided((await found).frames)).toEqual({ 1: false });
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves out a frame whose look into a frame inside it fails at once, and an unplaced address one of whose frames' look fails so, though it found the rest clean", async () => {
    const frames: FakeFrame[] = [
      // Another site's checkout whose world meets frames it can't enter: one clean, one whose document the debugger can't describe.
      { id: 'checkout', url: 'https://checkout.other.test/', parentId: MAIN_FRAME, remote: true, holds: null, path: [0] },
      { id: 'tracker', url: 'https://ads.third.test/pixel', parentId: 'checkout', remote: true, holds: false },
      { id: 'fields', url: 'https://forms.third.test/card', parentId: 'checkout', remote: true, holds: false, described: { throws: true } },
      { id: 'video', url: 'https://video.other.test/embed', parentId: MAIN_FRAME, remote: true, path: [1] },
      // Two frames of one address the page's DOM can't place, one of them as undescribable.
      { id: 'sealed', url: 'https://forms.other.test/card', parentId: MAIN_FRAME, remote: true, holds: false, described: { throws: true } },
      { id: 'twin', url: 'https://forms.other.test/card', parentId: MAIN_FRAME, remote: true, holds: false },
      { id: 'quiet', url: 'https://ads.other.test/x', parentId: MAIN_FRAME, remote: true, holds: false },
    ];
    const found = await secrets(fakeCdpDebugger({ frames }), look(frames.filter((frame) => frame.path), { unplaced: ['https://forms.other.test/card', 'https://ads.other.test/x'] }));
    expect(decided(found.frames)).toEqual({ 1: false });
    expect(decided(found.unplaced)).toEqual({ 'https://ads.other.test/x': false });
  });

  it("finds a card field a frame keeps in a closed shadow root of its own document, once the debugger hands that root to the frame's world, and none in a frame whose closed root holds nothing secret", async () => {
    const frames: FakeFrame[] = [
      // Another site's donation form, and the page's own checkout frame, each keeping its card field in a closed shadow root.
      { id: 'donate', url: 'https://donate.other.test/form', parentId: MAIN_FRAME, remote: true, holds: false, sealed: { holds: true }, path: [0] },
      { id: 'checkout', url: 'https://a.test/checkout', parentId: MAIN_FRAME, origin: 'https://a.test', holds: false, sealed: { holds: true }, path: [1] },
      // A news widget whose closed root holds a headline.
      { id: 'news', url: 'https://news.other.test/', parentId: MAIN_FRAME, remote: true, holds: false, sealed: {}, path: [2] },
    ];
    const dbg = fakeCdpDebugger({ frames });
    expect(decided((await secrets(dbg, look(frames))).frames)).toEqual({ 0: true, 1: true, 2: false });
    expect(sentOf(dbg, 'DOM.resolveNode').map(({ params, sessionId }) => [params.backendNodeId, sessionId])).toEqual(expect.arrayContaining([
      [7001, 'session-donate'], [7002, undefined], [7003, 'session-news'],
    ]));
  });

  it("still finds the secret field a frame keeps outside a closed shadow root when the debugger can't describe its document to find the closed roots, or that document holds more children under one element than a call can spread", async () => {
    const frames: FakeFrame[] = [
      // Another site's sign-in form, its password field in its light DOM, whose document the debugger can't describe.
      { id: 'signin', url: 'https://login.other.test/frame', parentId: MAIN_FRAME, remote: true, holds: true, described: { throws: true }, path: [0] },
      // Another site's log viewer, one row per line, which keeps its card field in a closed shadow root.
      { id: 'log', url: 'https://logs.other.test/', parentId: MAIN_FRAME, remote: true, holds: false, sealed: { holds: true }, described: { children: 130_000 }, path: [1] },
      // Another site's news widget, whose document the debugger can't describe: its light DOM holds nothing, but a closed shadow root may.
      { id: 'news', url: 'https://news.other.test/', parentId: MAIN_FRAME, remote: true, holds: false, described: { throws: true }, path: [2] },
    ];
    const dbg = fakeCdpDebugger({ frames });
    expect(decided((await secrets(dbg, look(frames))).frames)).toEqual({ 0: true, 1: true });
  });

  it("looks into a frame the page's DOM can't place by its address, among the page's own frames, or among those of a frame the read read", async () => {
    const dbg = fakeCdpDebugger({
      frames: [
        { id: 'sealed', url: 'https://vault.vendor.test/card', parentId: MAIN_FRAME, remote: true, holds: true },
        { id: 'quiet', url: 'https://ads.other.test/x', parentId: MAIN_FRAME, remote: true },
        { id: 'panel', url: 'https://a.test/panel', parentId: MAIN_FRAME, origin: 'https://a.test' },
        { id: 'login', url: 'https://login.other.test/frame#step', parentId: 'panel', remote: true, holds: true },
        // The same address directly in the page: not inside the frame read.
        { id: 'elsewhere', url: 'https://forms.other.test/quiet', parentId: MAIN_FRAME, remote: true, holds: true },
        { id: 'inside', url: 'https://forms.other.test/quiet', parentId: 'panel', remote: true },
      ],
    });
    const found = await secrets(dbg, look([], {
      // The last is a frame the debugger knows none of.
      unplaced: ['https://vault.vendor.test/card', 'https://ads.other.test/x', 'https://gone.other.test/'],
      nestedUnplaced: ['https://login.other.test/frame', 'https://forms.other.test/quiet'],
      readUrls: ['https://a.test/panel'],
    }));
    expect(decided(found.unplaced)).toEqual({ 'https://vault.vendor.test/card': true, 'https://ads.other.test/x': false });
    expect(decided(found.nestedUnplaced)).toEqual({ 'https://login.other.test/frame': true, 'https://forms.other.test/quiet': false });
  });

  it("says which secret frame the world read keeps no secret field in its own document, closed shadow roots included, as against one that keeps one there, so the read keeps only the first read", async () => {
    const frames: FakeFrame[] = [
      // The page's own account panel, which the world read, keeping its card field in a closed shadow root.
      { id: 'panel', url: 'https://a.test/panel', parentId: MAIN_FRAME, origin: 'https://a.test', holds: false, sealed: { holds: true, field: true }, path: [0] },
      // A billing frame the world read, whose card field sits in a vendor's frame inside it.
      { id: 'billing', url: 'https://a.test/billing', parentId: MAIN_FRAME, origin: 'https://a.test', holds: false, path: [1] },
      { id: 'vault', url: 'https://vault.vendor.test/card', parentId: 'billing', remote: true, holds: true },
      // Another site's sign-in form the world didn't read, its password field in a closed shadow root.
      { id: 'signin', url: 'https://login.other.test/', parentId: MAIN_FRAME, remote: true, holds: false, sealed: { holds: true, field: true }, path: [2] },
      // Two frames the world read and found secret for a payment provider's frame inside each: one keeps a card field in a closed shadow root too.
      { id: 'express', url: 'https://a.test/express', parentId: MAIN_FRAME, origin: 'https://a.test', sealed: { field: true }, path: [3] },
      { id: 'button', url: 'https://js.stripe.com/v3/express', parentId: 'express', remote: true },
      { id: 'wallet', url: 'https://a.test/wallet', parentId: MAIN_FRAME, origin: 'https://a.test', path: [4] },
      { id: 'pay', url: 'https://js.stripe.com/v3/wallet', parentId: 'wallet', remote: true },
    ];
    const listed = look(frames.filter((frame) => frame.path));
    for (const at of [0, 1, 3, 4]) listed.frames[at].read = true;
    for (const at of [3, 4]) listed.frames[at].worldSecret = true;
    const dbg = fakeCdpDebugger({ frames });
    const found = await secrets(dbg, listed);
    // The world's own marks are not looked into again.
    expect(decided(found.frames)).toEqual({ 0: true, 1: true, 2: true });
    expect([...found.fieldless].sort((a, b) => a - b)).toEqual([1, 4]);
    // Asked only of the four secret frames the world read.
    const asked = dbg.sent.filter(([method, params]) => method.startsWith('Runtime.') && String(params.expression ?? params.functionDeclaration).includes('"kind":"holdsPrivateField"'));
    expect(asked).toHaveLength(4);
    expect(worldsOf(dbg).map(([frameId]) => frameId)).not.toEqual(expect.arrayContaining(['button']));
  });

  it("doesn't count a secret frame the world read as keeping no field of its own when that read fails, the page moved its owner, or the read doesn't answer by the deadline", async () => {
    const frames: FakeFrame[] = [
      // Each found secret for a payment provider's frame inside it.
      { id: 'blank', url: 'https://a.test/blank', parentId: MAIN_FRAME, origin: 'https://a.test', described: { throws: true }, path: [0] },
      { id: 'card', url: 'https://js.stripe.com/v3/card', parentId: 'blank', remote: true },
      { id: 'moved', url: 'https://a.test/moved', parentId: MAIN_FRAME, origin: 'https://a.test', path: [5] },
      { id: 'slow', url: 'https://a.test/slow', parentId: MAIN_FRAME, origin: 'https://a.test', described: { ms: 1_000 }, path: [2] },
      { id: 'clean', url: 'https://a.test/clean', parentId: MAIN_FRAME, origin: 'https://a.test', path: [3] },
    ];
    const listed: SecretLook = { ...look([]), frames: frames.filter((frame) => frame.path).map((frame, at) => ({ at, path: frame.path!, url: frame.url, read: true, worldSecret: true })) };
    listed.frames[1].path = [1];
    const started = Date.now();
    const found = await secrets(fakeCdpDebugger({ frames }), listed, 300);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect([...found.fieldless]).toEqual([3]);
  });

  it("looks into the page's frames it doesn't list as it does a listed one, by its owner's path, and finds none in an owner that holds no frame", async () => {
    const frames: FakeFrame[] = [
      // A payment provider's frame still loading in a collapsed card option, and another site's card form there.
      { id: 'option', url: 'about:blank', origin: 'https://a.test', parentId: MAIN_FRAME, src: 'https://js.stripe.com/v3/elements-inner-card', path: [0] },
      { id: 'vault', url: 'https://vault.vendor.test/card', parentId: MAIN_FRAME, remote: true, holds: true, path: [1] },
      // A hidden check in a contact form, and a plugin's embed that holds no frame.
      { id: 'check', url: 'https://www.google.com/recaptcha/api2/anchor', parentId: MAIN_FRAME, remote: true, path: [2] },
      { id: 'plugin', url: 'https://a.test/clip.swf', parentId: MAIN_FRAME, ownerTag: 'embed', frameless: true, path: [3] },
    ];
    const found = await secrets(fakeCdpDebugger({ frames }), look([], { unlisted: frames.map((frame, at) => ({ at, path: frame.path!, url: frame.url })) }));
    expect(decided(found.unlisted)).toEqual({ 0: true, 1: true, 2: false, 3: false });
  });

  /* A frame Chromium names '' (still loading its first page, a lazy one
     not loaded yet, or one whose page answered 204 and keeps its first
     document) opens no world of its own. Its look reads that first document
     in the world of the frame that holds its element, through the element,
     the closed shadow roots there handed to that world, as the web pod's
     withFirstDocument reads it. So a card field the page wrote there, in a
     closed shadow root on its body too, makes it secret, and one that holds
     none, an empty one still loading included, is clean. Where that world
     can't reach the document (a sandboxed frame's), the look finds it clean
     when the debugger's describe finds nothing written there; where the
     page wrote into it or the frame is gone, the look decides nothing, and
     a frame the page's world read as still loading is left out. */
  it("reads a frame at no address through its first document in the world of the frame that holds it, a closed shadow root on its body included, and leaves one whose first document it can't reach out only when the page wrote into it", async () => {
    const frames: FakeFrame[] = [
      // Its page answered 204, and the page gave its first document's body a closed shadow root: with a card number, and with a search box.
      { id: 'body-root', url: '', parentId: MAIN_FRAME, src: 'https://a.test/no-content', firstDocument: 'bodyRoot', sealed: { holds: true }, path: [0] },
      { id: 'body-search', url: '', parentId: MAIN_FRAME, src: 'https://a.test/no-content', firstDocument: 'bodyRoot', path: [1] },
      // The same, the closed shadow root on an element the page wrote into the body.
      { id: 'written', url: '', parentId: MAIN_FRAME, src: 'https://a.test/no-content', firstDocument: 'element', sealed: { holds: true }, path: [2] },
      { id: 'search', url: '', parentId: MAIN_FRAME, src: 'https://a.test/no-content', firstDocument: 'element', path: [3] },
      // A lazy frame a scroll hasn't loaded yet, and one still loading another site's page at about:blank.
      { id: 'lazy', url: '', parentId: MAIN_FRAME, src: 'https://chat.other.test/widget', path: [4] },
      { id: 'blank', url: 'about:blank', origin: 'https://a.test', parentId: MAIN_FRAME, src: 'https://news.other.test/panel', path: [5] },
      // Sandboxed, so the page's world can't reach its first document: one written into, as no page's script can, and an empty one still loading.
      { id: 'sandboxed-written', url: '', parentId: MAIN_FRAME, src: 'https://a.test/no-content', firstDocument: 'element', firstDocumentUnreachable: true, path: [6] },
      { id: 'sandboxed', url: '', parentId: MAIN_FRAME, src: 'https://ads.other.test/slow', firstDocumentUnreachable: true, path: [7] },
      // The page dropped it since the read: its first document can't be described.
      { id: 'dropped', url: '', parentId: MAIN_FRAME, src: 'https://a.test/no-content', gone: true, path: [8] },
    ];
    // The page's world reads a first document with an element written into it as any other document, and the rest as still loading.
    const loading = new Set(['body-root', 'body-search', 'lazy', 'blank', 'sandboxed-written', 'sandboxed', 'dropped']);
    const listed = look(frames);
    for (const frame of listed.frames) if (loading.has(frames[frame.at].id)) frame.loading = true;
    const dbg = fakeCdpDebugger({ frames });
    expect(decided((await secrets(dbg, listed)).frames)).toEqual({ 0: true, 1: false, 2: true, 3: false, 4: false, 5: false, 6: null, 7: false, 8: null });
    // No world opens at '': each is read in the page's own world, through its element.
    expect(worldsOf(dbg).map(([frameId]) => frameId).sort()).toEqual([MAIN_FRAME, 'blank'].sort());
    const hidden = look([], { unlisted: frames.map((frame, at) => ({ at, path: frame.path!, url: frame.url, ...(loading.has(frame.id) ? { loading: true as const } : {}) })) });
    expect(decided((await secrets(fakeCdpDebugger({ frames }), hidden)).unlisted)).toEqual({ 0: true, 1: false, 2: true, 3: false, 4: false, 5: false, 6: null, 7: false, 8: null });
    // The world read none of them as still loading: the look decides each it can reach, and the empty sandboxed one.
    expect(decided((await secrets(fakeCdpDebugger({ frames }), look(frames))).frames)).toEqual({ 0: true, 1: false, 2: true, 3: false, 4: false, 5: false, 7: false });
  });

  /* Another site's frame holds a frame at no address whose first document
     its world can't reach, as a sandboxed ad slot whose ad server answered
     204 keeps: the debugger's describe of that document decides it, clean
     when nothing was written there, as the screenshot shows it, so the
     frame that holds it reads clean and a hand-over watch there may hand
     back. One written into is left out, and so is the frame that holds it. */
  it("reads another site's frame clean when a sandboxed frame at no address in it keeps its first document as it began, and leaves it out when that document was written into", async () => {
    const frames: FakeFrame[] = [
      { id: 'news', url: 'https://news.other.test/article', parentId: MAIN_FRAME, remote: true, holds: null, path: [0] },
      { id: 'slot', url: '', parentId: 'news', src: 'https://ads.third.test/no-fill', firstDocumentUnreachable: true },
      { id: 'shop', url: 'https://shop.other.test/', parentId: MAIN_FRAME, remote: true, holds: null, path: [1] },
      { id: 'shop-slot', url: '', parentId: 'shop', src: 'https://shop.other.test/no-content', firstDocument: 'element', firstDocumentUnreachable: true },
    ];
    const listed = look(frames.filter((frame) => frame.parentId === MAIN_FRAME));
    expect(decided((await secrets(fakeCdpDebugger({ frames }), listed)).frames)).toEqual({ 0: false });
  });

  it("leaves out a frame its look doesn't finish by the deadline it is given, and one whose owner the page has moved since the read", async () => {
    const frames: FakeFrame[] = [
      { id: 'slow', url: 'https://vault.vendor.test/card', parentId: MAIN_FRAME, remote: true, holds: true, hangs: true, path: [0] },
      { id: 'moved', url: 'https://login.other.test/frame', parentId: MAIN_FRAME, remote: true, holds: true, path: [5] },
      { id: 'card', url: 'https://secure.other.test/card', parentId: MAIN_FRAME, remote: true, holds: true, path: [2] },
    ];
    const dbg = fakeCdpDebugger({ frames });
    const listed = look(frames);
    listed.frames[1].path = [1];
    const started = Date.now();
    const found = await secrets(dbg, listed, 300);
    expect(Date.now() - started).toBeLessThan(FRAMES_PHASE_MS);
    expect(decided(found.frames)).toEqual({ 2: true });
    // Past the deadline already: nothing is sent.
    const late = fakeCdpDebugger({ frames });
    expect(decided((await secrets(late, look(frames), 0)).frames)).toEqual({});
    expect(late.sent).toEqual([]);
  });
});
