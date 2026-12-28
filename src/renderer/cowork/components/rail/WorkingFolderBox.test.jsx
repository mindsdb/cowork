import { describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';

const live = vi.hoisted(() => ({ props: null }));
vi.mock('./WorkingFolderLive', () => ({ WorkingFolderLive: (props) => { live.props = props; return null; } }));
vi.mock('./SharedLiveApps', () => ({ SharedLiveApps: () => null }));
vi.mock('../../../lib/liveApps', () => ({ useLiveApps: () => false }));

import { WorkingFolderBox } from './WorkingFolderBox';

describe('WorkingFolderBox', () => {
  it('forwards onShowArtifact to the list', () => {
    const onShowArtifact = vi.fn();
    render(<WorkingFolderBox project={{ id: 'p1', name: 'p' }} onShowArtifact={onShowArtifact} />);
    expect(live.props.onShowArtifact).toBe(onShowArtifact);
  });
});
