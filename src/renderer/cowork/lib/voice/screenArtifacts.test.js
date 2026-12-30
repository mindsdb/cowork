import { describe, expect, it } from 'vitest';
import {
  MAX_ARTIFACT_EXCERPT_CHARS, artifactExcerpt, artifactsOnScreen, changeArtifactOnScreen, describeArtifacts, htmlText,
  showArtifactOnScreen,
} from './screenArtifacts';

describe('artifacts on screen, for the voice operator', () => {
  it('reads each open artifact while it is shown, the latest first, and forgets one once closed', () => {
    const closeA = showArtifactOnScreen(() => ({ title: 'A', type: 'md', text: 'a' }));
    const closeB = showArtifactOnScreen(() => ({ title: 'B', type: 'html', text: 'b' }));
    expect(artifactsOnScreen().map((a) => a.title)).toEqual(['B', 'A']);
    closeB();
    expect(artifactsOnScreen().map((a) => a.title)).toEqual(['A']);
    closeA();
    expect(artifactsOnScreen()).toEqual([]);
  });

  it('skips a reader that fails or has nothing', () => {
    const closeA = showArtifactOnScreen(() => { throw new Error('gone'); });
    const closeB = showArtifactOnScreen(() => null);
    expect(artifactsOnScreen()).toEqual([]);
    closeA();
    closeB();
  });

  it('keeps a bounded excerpt, in lines the server never cuts', () => {
    const excerpt = artifactExcerpt('word '.repeat(2000));
    expect(excerpt.length).toBe(MAX_ARTIFACT_EXCERPT_CHARS);
    const lines = describeArtifacts([{ title: 'Long', type: 'txt', text: 'word '.repeat(2000) }]);
    expect(lines[0]).toBe('Open artifact: "Long" (txt). The start of its visible text:');
    expect(Math.max(...lines.slice(1).map((l) => l.length))).toBeLessThanOrEqual(202);
    expect(describeArtifacts([{ title: 'Chart', type: 'png', text: '' }])).toEqual(['Open artifact: "Chart" (png). No text of it can be read.']);
  });

  it("says when an artifact's text is still being read, so the operator can ask again", () => {
    expect(describeArtifacts([{ title: 'Report', type: 'html', text: '', reading: true }]))
      .toEqual(['Open artifact: "Report" (html). Its text is still being read: ask again in a moment.']);
    expect(describeArtifacts([{ title: 'Report', type: 'html', text: 'Q3', reading: true }]))
      .toEqual(['Open artifact: "Report" (html). The start of its visible text:', '| Q3']);
  });

  it("reads an HTML document's visible text without its scripts or styles", () => {
    expect(htmlText('<html><head><style>p{}</style></head><body><h1>Hi</h1><script>steal()</script><p>there</p></body></html>').replace(/\s+/g, ' ').trim())
      .toBe('Hi there');
  });
});

// A change asked for by voice goes to the artifact on screen the way its
// "Ask for a change" box asks: the latest opened one that takes changes.
describe('changes asked for by voice', () => {
  it('goes to the latest artifact that takes changes, and says so in the snapshot', async () => {
    const asked = [];
    const closeA = showArtifactOnScreen(() => ({ title: 'A', text: 'a' }), (r) => { asked.push(['A', r]); return 'A changed'; });
    const closeB = showArtifactOnScreen(() => ({ title: 'B', text: 'b' }));
    expect(artifactsOnScreen().map((a) => [a.title, Boolean(a.changeable)])).toEqual([['B', false], ['A', true]]);
    expect(describeArtifacts(artifactsOnScreen()).join('\n')).toMatch(/"A"\. It takes changes: change_artifact asks for one\./);
    expect(describeArtifacts(artifactsOnScreen())[0]).not.toMatch(/takes changes/);
    await expect(changeArtifactOnScreen('  make the title blue ')).resolves.toBe('A changed');
    expect(asked).toEqual([['A', 'make the title blue']]);
    closeA();
    closeB();
  });

  it('passes over one that takes no changes right now, and says when none does', async () => {
    const close = showArtifactOnScreen(() => ({ title: 'A' }), () => null);
    await expect(changeArtifactOnScreen('bigger')).rejects.toThrow('No artifact on screen takes changes right now.');
    close();
    await expect(changeArtifactOnScreen('bigger')).rejects.toThrow('No artifact on screen');
  });

  it('asks for the words first, and passes on why an artifact refused', async () => {
    const close = showArtifactOnScreen(() => ({ title: 'A' }), () => { throw new Error('unsaved edits'); });
    await expect(changeArtifactOnScreen('  ')).rejects.toThrow('Say what to change.');
    await expect(changeArtifactOnScreen('bigger')).rejects.toThrow('unsaved edits');
    close();
  });

  it('says where a video is, its scene and selection, and how to scope a change (ENG-6072)', () => {
    const lines = describeArtifacts([{
      title: 'Promo', changeable: true,
      video: { time: 12.3, duration: 46, paused: true, scene: 'Features', selection: { start: 12, end: 15 } },
    }]);
    expect(lines[0]).toBe('Open artifact: "Promo" (video), paused at 0:12 of 0:46, in the scene "Features". The person selected 0:12–0:15 on its timeline.');
    expect(lines[1]).toContain('"At 0:12–0:15:"');
    const playing = describeArtifacts([{ title: 'Promo', video: { time: 3, duration: 46, paused: false, scene: null, selection: null } }]);
    expect(playing).toEqual(['Open artifact: "Promo" (video), playing at 0:03 of 0:46.']);
  });
});
