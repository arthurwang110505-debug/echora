import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import LyriclessSoundscapeStage from './LyriclessSoundscapeStage';

const THEME = {
  backgroundColor: '#07090e',
  primaryColor: '#6366f1',
  accentColor: '#62f5c4',
  secondaryColor: '#22d3ee',
};

describe('LyriclessSoundscapeStage', () => {
  it('renders an atmospheric fallback for music without synced lyrics', () => {
    const markup = renderToStaticMarkup(
      <LyriclessSoundscapeStage
        coverUrl="https://example.com/lofi-cover.jpg"
        songTitle="Midnight Lo-fi"
        songArtist="Echora Sessions"
        displayedTime={42}
        isPlaying
        theme={THEME}
      />,
    );

    expect(markup).toContain('soundscape-stage');
    expect(markup).toContain('Echora Soundscape');
    expect(markup).toContain('無同步歌詞');
    expect(markup).toContain('Midnight Lo-fi');
    expect(markup).toContain('soundscape-waveform');
    expect(markup).toContain('soundscape-backdrop-art');
    expect(markup).toContain('soundscape-is-playing');
  });

  it('draws one halo bar per spectrum bin, all pre-seeded with a resting height', () => {
    const markup = renderToStaticMarkup(
      <LyriclessSoundscapeStage songTitle="Drift" songArtist="Echora" displayedTime={0} isPlaying theme={THEME} />,
    );
    const slots = markup.match(/soundscape-halo-slot/g) ?? [];
    const bars = markup.match(/soundscape-halo-bar /g) ?? [];
    expect(slots).toHaveLength(64);
    expect(bars).toHaveLength(64);
    // The stage is server-renderable: bars must have a real --v before the first animation frame.
    expect(markup).toMatch(/--v:\s*0\.\d+/);
    expect(markup).not.toContain('NaN');
  });

  it('renders a deterministic dust field and a mirrored waveform path', () => {
    const render = () => renderToStaticMarkup(
      <LyriclessSoundscapeStage songTitle="Drift" songArtist="Echora" displayedTime={7} isPlaying theme={THEME} />,
    );
    const first = render();
    expect(first.match(/soundscape-mote/g) ?? []).toHaveLength(34);
    expect(first).toContain('soundscape-wave-line');
    expect(first).toContain('soundscape-wave-fill');
    // No Math.random in the dust, so SSR and hydration agree.
    expect(render()).toBe(first);
  });

  it('exposes a paused status when playback is stopped', () => {
    const markup = renderToStaticMarkup(
      <LyriclessSoundscapeStage
        songTitle="Quiet Jazz Room"
        songArtist="Echora Sessions"
        displayedTime={0}
        isPlaying={false}
        theme={{}}
      />,
    );

    expect(markup).toContain('按下播放，讓聲景舞台開始呼吸');
    expect(markup).toContain('soundscape-is-paused');
    expect(markup).toContain('聲景已暫停');
    expect(markup).not.toContain('soundscape-is-playing');
  });

  it('only shows the progress hairline when the track length is known', () => {
    const unknown = renderToStaticMarkup(
      <LyriclessSoundscapeStage songTitle="Drift" songArtist="Echora" displayedTime={10} isPlaying theme={THEME} />,
    );
    expect(unknown).not.toContain('soundscape-progress');

    const known = renderToStaticMarkup(
      <LyriclessSoundscapeStage songTitle="Drift" songArtist="Echora" displayedTime={90} duration={180} isPlaying theme={THEME} />,
    );
    expect(known).toContain('soundscape-progress-fill');
    expect(known).toContain('scaleX(0.5');
  });
});
