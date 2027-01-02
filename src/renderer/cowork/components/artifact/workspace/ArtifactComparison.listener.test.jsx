import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { previewListenerPossible, previewListenerUsable } from '../../../../lib/previewListener';
import { createDraftLink } from '../../../lib/artifactWorkspaceApi';
import { inlineHtmlFromApi } from '../../../lib/inlineHtmlAssets';
import { ArtifactComparison } from './ArtifactComparison';

vi.mock('../../../../platform/host', () => ({
  host: {
    isMac: () => false,
    getApiOrigin: () => 'http://127.0.0.1:4000',
    forgetPreviewListener: vi.fn(),
  },
}));
vi.mock('../../../../lib/previewListener', () => ({
  previewListenerPossible: vi.fn(),
  previewListenerUsable: vi.fn(),
}));
vi.mock('../../../lib/artifactWorkspaceApi', () => ({ createDraftLink: vi.fn() }));
vi.mock('../../../lib/inlineHtmlAssets', () => ({ inlineHtmlFromApi: vi.fn() }));

const DRAFT_URL = '/api/v1/artifacts/drafts/p/a/deck.html';
const COMPARISON = {
  kind: 'agent',
  before: { id: 'before', number: 4, path: 'deck.html', content: '<html><body><h1>Before</h1></body></html>' },
  after: { id: 'after', number: 5, path: 'deck.html', content: '<html><body><h1>After</h1></body></html>' },
};

beforeEach(() => {
  vi.clearAllMocks();
  previewListenerPossible.mockReturnValue(true);
  previewListenerUsable.mockResolvedValue(true);
  createDraftLink.mockResolvedValue({ url: 'http://a1.localhost:41000/_t/c/deck.html' });
  inlineHtmlFromApi.mockImplementation(async (html) => html);
});

function Comparison({ comparison }) {
  return (
    <ArtifactComparison
      comparison={comparison}
      contentType="html"
      baseUrl={DRAFT_URL}
      busy={false}
      onClose={vi.fn()}
      onAccept={vi.fn()}
      onReject={vi.fn()}
    />
  );
}

describe('ArtifactComparison listener link', () => {
  it('asks for a link only while an HTML comparison is open', async () => {
    const view = render(<Comparison comparison={null} />);
    await act(async () => {});
    expect(previewListenerUsable).not.toHaveBeenCalled();
    expect(createDraftLink).not.toHaveBeenCalled();

    view.rerender(<Comparison comparison={COMPARISON} />);
    const frame = await screen.findByTitle('Artifact before Revision 4');
    expect(createDraftLink).toHaveBeenCalledWith('p', 'a');
    expect(frame.getAttribute('srcdoc')).toContain('<base href="http://a1.localhost:41000/_t/c/">');
  });
});
