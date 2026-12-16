import { describe, expect, it } from 'vitest';
import { parseServedModels, servedModelNames } from './servedModels';
import { hydrateMessagesFromServerEvents } from './conversationHistory';

const EVENT = { type: 'response.served_models', model: 'auto', served: 'claude-opus-5-5', also: ['claude-haiku-5-5'] };
const ROUTERS = { routerModels: ['auto'], modelProviders: { auto: 'mindshub' } };

describe('parseServedModels', () => {
  it('reads the event', () => {
    expect(parseServedModels(EVENT)).toEqual({ model: 'auto', served: 'claude-opus-5-5', also: ['claude-haiku-5-5'] });
  });

  it('drops an event without both models, and junk or repeats in also', () => {
    expect(parseServedModels({ model: 'auto' })).toBeNull();
    expect(parseServedModels({ ...EVENT, also: ['claude-opus-5-5', 3, 'x', 'x'] }).also).toEqual(['x']);
  });
});

describe('servedModelNames', () => {
  it('names the router and the models with catalog labels first', () => {
    const names = servedModelNames(parseServedModels(EVENT), { routerMeta: ROUTERS, modelLabels: { auto: 'Auto' } });
    expect(names).toEqual({ router: 'Auto', served: 'Claude Opus 5.5', also: ['Claude Haiku 5.5'] });
  });

  it('gives no label to a reply that ran on a fixed model', () => {
    const fixed = { model: 'sonnet', served: 'claude-sonnet-5-5', also: [] };
    expect(servedModelNames(fixed, { routerMeta: ROUTERS })).toBeNull();
    expect(servedModelNames(null, { routerMeta: ROUTERS })).toBeNull();
  });
});

describe('served models on reload', () => {
  it('puts them on the assistant turn from its saved events', () => {
    const [turn] = hydrateMessagesFromServerEvents([
      { role: 'assistant', id: 'a1', content: 'hi', events: [EVENT, { type: 'response.completed' }] },
    ]);
    expect(turn.servedModels).toEqual({ model: 'auto', served: 'claude-opus-5-5', also: ['claude-haiku-5-5'] });
  });

  it('adds no field when the turn sent none', () => {
    const [turn] = hydrateMessagesFromServerEvents([
      { role: 'assistant', id: 'a1', content: 'hi', events: [{ type: 'response.completed' }] },
    ]);
    expect(turn).not.toHaveProperty('servedModels');
  });
});
